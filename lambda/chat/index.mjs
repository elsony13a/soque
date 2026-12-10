// ============================================================
// Souqy — support chat WebSocket API (API Gateway WebSocket + Lambda)
// ------------------------------------------------------------
// Routes:  $connect  $disconnect  sendMessage  $default
//
// $connect verifies the Cognito ID token BEFORE the socket is accepted,
// so every connection is a signed-in user. The token arrives in the query
// string because a browser WebSocket cannot send an Authorization header:
//
//     wss://<api-id>.execute-api.<region>.amazonaws.com/prod?token=<idToken>
//
// Every message is now written to DynamoDB before it is fanned out, so a
// thread survives a reload and the staff console can list conversations.
// The staff console adds four actions on the SAME route (sendMessage /
// $default): listConversations, getMessages, openConversation, and the
// existing sendMessage / typing. "Staff" is read from the cognito:groups
// the token carried at connect, never from the browser.
//
// Rooms:
//   - "user:<sub>"      the caller's own support thread (joined at connect)
//   - "support"         the shared queue: any signed-in user may write,
//                       only staff connections are joined to it. It also
//                       carries the one-line "inbox" preview each new buyer
//                       message sends to every staff connection.
//   - anything else     allowed only when a membership row exists in the table
//                       (pk = "member#<roomId>", sk = "user#<userId>"), which is
//                       what a merchant <-> buyer thread writes when it is opened
//
// Staff join a buyer's thread by opening it (openConversation), so a buyer
// message reaches the team as an ordinary fan-out to that room. Nothing is
// copied into a second room: one row per message, one source of truth.
//
// One DynamoDB table holds everything (no GSI, no schema change):
//   conn#<connectionId> / meta            { userId, username, groups, rooms[], ttl }
//   conn#<connectionId> / room#<roomId>   { roomId, ttl }        (rooms joined later)
//   room#<roomId>       / conn#<connId>   { userId, username, ttl }
//   room#<roomId>       / msg#<ts>#<id>   { userId, name, text, ts, side, ttl }
//   inbox               / conv#<roomId>   { roomId, userId, name, lastText, lastTs, lastSide, ttl }
//   member#<roomId>     / user#<userId>   { addedAt }            (written elsewhere)
//
// Wire format (browser <-> server), see frontend/assets/js/chat.js:
//   client -> { action: "sendMessage", roomId, message, clientId }
//   client -> { action: "typing", roomId }
//   client -> { action: "ping" }
//   server -> { type: "ready", roomId, userId }
//   server -> { type: "message", roomId, from, userId, name, text, ts, clientId, id }
//   server -> { type: "typing", roomId, value: true, name }
//   server -> { type: "ack", clientId, ts }
//   server -> { type: "pong" }
//   server -> { type: "error", message }
//
// Staff console only (frontend/assets/js/support.js):
//   client -> { action: "listConversations", requestId }
//   server -> { type: "conversations", requestId, items: [Conversation] }
//   client -> { action: "getMessages", roomId, limit, requestId }
//   server -> { type: "history", requestId, roomId, items: [StoredMessage] }
//   client -> { action: "openConversation", roomId, requestId }
//   server -> { type: "opened", requestId, roomId }
//   server -> { type: "inbox", roomId, userId, name, preview, ts }   (to the support room)
//
// Conversation = { roomId, userId, name, lastText, lastTs, lastSide }
// StoredMessage = { id, userId, name, text, ts, side }
// side is "buyer" or "staff". The "message" frame keeps from:"user" exactly as
// before, so the buyer widget is untouched; the console tells the two apart by
// comparing userId with its own sub.
// ============================================================
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, PutCommand, GetCommand, DeleteCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ApiGatewayManagementApiClient, PostToConnectionCommand } from "@aws-sdk/client-apigatewaymanagementapi";
import { CognitoJwtVerifier } from "aws-jwt-verify";
import { randomUUID } from "node:crypto";

const TABLE = process.env.CHAT_TABLE;
const TTL_HOURS = Number(process.env.TTL_HOURS || 24);
// Connections are disposable and expire in a day. A message is not: it gets its
// own window so the inbox has a history to list. Same "ttl" attribute, same table.
const MESSAGE_TTL_HOURS = Number(process.env.MESSAGE_TTL_HOURS || 720); // 30 days
const MAX_MESSAGE = Number(process.env.MAX_MESSAGE || 1000);
const HISTORY_LIMIT = Number(process.env.HISTORY_LIMIT || 50);
const HISTORY_MAX = Number(process.env.HISTORY_MAX || 200);
const CONVERSATION_LIMIT = Number(process.env.CONVERSATION_LIMIT || 50);
const STAFF_GROUPS = ["admins", "returns-team", "support-team"];
const SUPPORT_ROOM = "support";
const INBOX_PK = "inbox";
// A buyer thread. Staff may open/read/reply in these without a membership row.
const USER_ROOM = /^user:([^:\s]{1,128})$/;
const PREVIEW_CHARS = 140;
// LOCAL TESTING ONLY: skip signature verification against a fake token.
// Never set this in AWS — the token would not be checked at all.
const DEV_AUTH = process.env.AUTH_DEV_MODE === "true";

const ddb = DynamoDBDocumentClient.from(
  new DynamoDBClient(process.env.DYNAMO_ENDPOINT ? { endpoint: process.env.DYNAMO_ENDPOINT } : {}),
  { marshallOptions: { removeUndefinedValues: true } }
);

// WS_ENDPOINT exists for local testing (a stand-in for the management API). In AWS
// the endpoint is derived from the request that delivered the message.
function management(event) {
  const domain = event.requestContext.domainName;
  const stage = event.requestContext.stage;
  return new ApiGatewayManagementApiClient({
    endpoint: process.env.WS_ENDPOINT || `https://${domain}/${stage}`,
  });
}

const verifier = DEV_AUTH
  ? null
  : CognitoJwtVerifier.create({
      userPoolId: process.env.USER_POOL_ID,
      tokenUse: "id",
      clientId: process.env.CLIENT_ID,
    });

function decodePart(token) {
  return JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
}

async function identity(token) {
  if (!token) return null;
  if (DEV_AUTH) {
    const p = decodePart(token);
    if (!p.sub) return null;
    if (p.exp && p.exp * 1000 < Date.now()) return null;
    return { sub: p.sub, username: p["cognito:username"] || p.sub, name: p.name || p.email || p.sub, groups: p["cognito:groups"] || [] };
  }
  const p = await verifier.verify(token);
  return { sub: p.sub, username: p["cognito:username"] || p.sub, name: p.name || p.email || p.sub, groups: p["cognito:groups"] || [] };
}

const isStaff = (groups) => (groups || []).some((g) => STAFF_GROUPS.includes(g));

const nowSec = () => Math.floor(Date.now() / 1000);
const messageTtl = () => nowSec() + MESSAGE_TTL_HOURS * 3600;
const isExpired = (row) => !!row.ttl && row.ttl < nowSec();

async function post(client, connectionId, payload) {
  try {
    await client.send(new PostToConnectionCommand({ ConnectionId: connectionId, Data: JSON.stringify(payload) }));
    return true;
  } catch (e) {
    // 410 GoneException: the browser is gone, so drop the row instead of retrying forever
    if (e.name === "GoneException" || e.statusCode === 410) {
      await ddb.send(new DeleteCommand({ TableName: TABLE, Key: { pk: `conn#${connectionId}`, sk: "meta" } })).catch(() => {});
      return false;
    }
    console.error("post failed", connectionId, e.name, e.message);
    return false;
  }
}

async function roomConnections(roomId) {
  const out = [];
  let ExclusiveStartKey;
  do {
    const res = await ddb.send(new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: "pk = :pk",
      ExpressionAttributeValues: { ":pk": `room#${roomId}` },
      ExclusiveStartKey,
    }));
    (res.Items || []).forEach((i) => out.push({ connectionId: i.sk.replace("conn#", ""), userId: i.userId, username: i.username }));
    ExclusiveStartKey = res.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return out;
}

/* ============================================================
   Storage: one row per message, one row per conversation
   ============================================================ */

// pk = room#<roomId>, sk = msg#<iso ts>#<id>. The timestamp leads the sort key
// so a Query returns a thread in order; the random tail keeps two messages
// written in the same millisecond apart.
async function saveMessage(roomId, msg) {
  const id = `${msg.ts}#${randomUUID().replace(/-/g, "").slice(0, 10)}`;
  await ddb.send(new PutCommand({
    TableName: TABLE,
    Item: {
      pk: `room#${roomId}`, sk: `msg#${id}`, id,
      roomId, userId: msg.userId, name: msg.name, text: msg.text, ts: msg.ts, side: msg.side,
      ttl: messageTtl(),
    },
  }));
  return id;
}

// pk = inbox, sk = conv#<roomId>: what the conversation list reads, one Query
// for the whole list. The condition stops an older message from overwriting a
// newer preview when two arrive out of order.
async function touchConversation(roomId, msg) {
  try {
    await ddb.send(new PutCommand({
      TableName: TABLE,
      Item: {
        pk: INBOX_PK, sk: `conv#${roomId}`,
        roomId, userId: msg.userId, name: msg.name,
        lastText: msg.text.slice(0, PREVIEW_CHARS), lastTs: msg.ts, lastSide: msg.side,
        ttl: messageTtl(),
      },
      ConditionExpression: "attribute_not_exists(lastTs) OR lastTs < :ts",
      ExpressionAttributeValues: { ":ts": msg.ts },
    }));
  } catch (e) {
    if (e.name !== "ConditionalCheckFailedException") throw e;
  }
}

async function readConversations() {
  const rows = [];
  let ExclusiveStartKey;
  do {
    const res = await ddb.send(new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: "pk = :pk",
      ExpressionAttributeValues: { ":pk": INBOX_PK },
      ExclusiveStartKey,
    }));
    (res.Items || []).forEach((i) => rows.push(i));
    ExclusiveStartKey = res.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return rows
    .filter((r) => USER_ROOM.test(String(r.roomId || "")) && !isExpired(r))
    .sort((a, b) => String(b.lastTs || "").localeCompare(String(a.lastTs || "")))
    .slice(0, CONVERSATION_LIMIT);
}

async function readHistory(roomId, limit) {
  const res = await ddb.send(new QueryCommand({
    TableName: TABLE,
    KeyConditionExpression: "pk = :pk AND begins_with(sk, :msg)",
    ExpressionAttributeValues: { ":pk": `room#${roomId}`, ":msg": "msg#" },
    ScanIndexForward: false,
    Limit: limit,
  }));
  return (res.Items || [])
    .filter((i) => !isExpired(i))
    .reverse()
    .map((i) => ({ id: i.id || String(i.sk).replace("msg#", ""), userId: i.userId, name: i.name, text: i.text, ts: i.ts, side: i.side }));
}

/* ============================================================
   Routes
   ============================================================ */

async function onConnect(event) {
  const token = (event.queryStringParameters || {}).token;
  let user;
  try { user = await identity(token); } catch (e) { user = null; }
  if (!user) {
    // a non-2xx answer refuses the handshake, so an unauthenticated socket never exists
    console.warn("rejected connection: no verified identity");
    return { statusCode: 401, body: "unauthorized" };
  }

  const connectionId = event.requestContext.connectionId;
  const rooms = [`user:${user.sub}`];
  if (isStaff(user.groups)) rooms.push(SUPPORT_ROOM);

  const ttl = Math.floor(Date.now() / 1000) + TTL_HOURS * 3600;
  await ddb.send(new PutCommand({
    TableName: TABLE,
    Item: { pk: `conn#${connectionId}`, sk: "meta", userId: user.sub, username: user.username, groups: user.groups, rooms, connectedAt: new Date().toISOString(), ttl },
  }));
  for (const roomId of rooms) {
    await ddb.send(new PutCommand({
      TableName: TABLE,
      Item: { pk: `room#${roomId}`, sk: `conn#${connectionId}`, userId: user.sub, username: user.username, ttl },
    }));
  }

  await post(management(event), connectionId, { type: "ready", roomId: rooms[0], userId: user.sub });
  return { statusCode: 200, body: "connected" };
}

async function onDisconnect(event) {
  const connectionId = event.requestContext.connectionId;
  const me = await ddb.send(new GetCommand({ TableName: TABLE, Key: { pk: `conn#${connectionId}`, sk: "meta" } }));
  for (const roomId of (me.Item && me.Item.rooms) || []) {
    await ddb.send(new DeleteCommand({ TableName: TABLE, Key: { pk: `room#${roomId}`, sk: `conn#${connectionId}` } })).catch(() => {});
  }
  // rooms this connection joined later (a staff member opening a conversation)
  const joined = await ddb.send(new QueryCommand({
    TableName: TABLE,
    KeyConditionExpression: "pk = :pk AND begins_with(sk, :room)",
    ExpressionAttributeValues: { ":pk": `conn#${connectionId}`, ":room": "room#" },
  }));
  for (const row of joined.Items || []) {
    await ddb.send(new DeleteCommand({ TableName: TABLE, Key: { pk: `room#${row.roomId}`, sk: `conn#${connectionId}` } })).catch(() => {});
    await ddb.send(new DeleteCommand({ TableName: TABLE, Key: { pk: `conn#${connectionId}`, sk: `room#${row.roomId}` } })).catch(() => {});
  }
  await ddb.send(new DeleteCommand({ TableName: TABLE, Key: { pk: `conn#${connectionId}`, sk: "meta" } })).catch(() => {});
  return { statusCode: 200, body: "disconnected" };
}

async function memberOf(roomId, userId) {
  const row = await ddb.send(new GetCommand({ TableName: TABLE, Key: { pk: `member#${roomId}`, sk: `user#${userId}` } }));
  return !!row.Item;
}

/* ---------------- staff-only actions ---------------- */

async function onListConversations(client, connectionId, body) {
  const rows = await readConversations();
  await post(client, connectionId, {
    type: "conversations",
    requestId: body.requestId,
    items: rows.map((r) => ({ roomId: r.roomId, userId: r.userId, name: r.name, lastText: r.lastText, lastTs: r.lastTs, lastSide: r.lastSide })),
  });
  return { statusCode: 200, body: "conversations" };
}

async function onGetMessages(client, connectionId, body, me) {
  const roomId = String(body.roomId || "");
  // a buyer may read only their own thread; staff may read any buyer thread
  const mine = roomId === `user:${me.Item.userId}`;
  if (!USER_ROOM.test(roomId) || (!mine && !isStaff(me.Item.groups))) {
    await post(client, connectionId, { type: "error", requestId: body.requestId, message: "You are not part of that conversation." });
    return { statusCode: 403, body: "not a member" };
  }
  const asked = Number(body.limit) || HISTORY_LIMIT;
  const limit = Math.max(1, Math.min(HISTORY_MAX, Math.floor(asked)));
  const items = await readHistory(roomId, limit);
  await post(client, connectionId, { type: "history", requestId: body.requestId, roomId, items });
  return { statusCode: 200, body: "history" };
}

// Joining the room is what makes a buyer message reach this staff member: the
// normal fan-out then delivers it, and a reply goes back the same way.
async function onOpenConversation(client, connectionId, body, me) {
  const roomId = String(body.roomId || "");
  if (!USER_ROOM.test(roomId)) {
    await post(client, connectionId, { type: "error", requestId: body.requestId, message: "That is not a support conversation." });
    return { statusCode: 400, body: "bad room" };
  }
  const ttl = me.Item.ttl || Math.floor(Date.now() / 1000) + TTL_HOURS * 3600;
  await ddb.send(new PutCommand({
    TableName: TABLE,
    Item: { pk: `room#${roomId}`, sk: `conn#${connectionId}`, userId: me.Item.userId, username: me.Item.username, ttl },
  }));
  // so $disconnect knows which room rows this connection added
  await ddb.send(new PutCommand({
    TableName: TABLE,
    Item: { pk: `conn#${connectionId}`, sk: `room#${roomId}`, roomId, ttl },
  }));
  await post(client, connectionId, { type: "opened", requestId: body.requestId, roomId });
  return { statusCode: 200, body: "opened" };
}

/* ---------------- the message route ---------------- */

async function onMessage(event) {
  const connectionId = event.requestContext.connectionId;
  const client = management(event);

  let body;
  try { body = JSON.parse(event.body || "{}"); } catch (e) { body = null; }
  if (!body || !body.action) {
    await post(client, connectionId, { type: "error", message: "Send { action } as JSON." });
    return { statusCode: 400, body: "bad payload" };
  }

  if (body.action === "ping") {
    await post(client, connectionId, { type: "pong" });
    return { statusCode: 200, body: "pong" };
  }

  const me = await ddb.send(new GetCommand({ TableName: TABLE, Key: { pk: `conn#${connectionId}`, sk: "meta" } }));
  if (!me.Item) {
    await post(client, connectionId, { type: "error", message: "This connection is no longer signed in." });
    return { statusCode: 401, body: "unknown connection" };
  }

  // the role comes from the token stored at connect, never from the payload
  const staff = isStaff(me.Item.groups);

  // getMessages carries its own check (a buyer may read their own thread)
  if (body.action === "getMessages") return onGetMessages(client, connectionId, body, me);

  if (body.action === "listConversations" || body.action === "openConversation") {
    if (!staff) {
      console.warn("staff action refused", { userId: me.Item.userId, action: body.action });
      await post(client, connectionId, { type: "error", requestId: body.requestId, message: "The support inbox is for staff accounts." });
      return { statusCode: 403, body: "not staff" };
    }
    if (body.action === "listConversations") return onListConversations(client, connectionId, body);
    return onOpenConversation(client, connectionId, body, me);
  }

  const roomId = String(body.roomId || "");
  if (!roomId) {
    await post(client, connectionId, { type: "error", message: "A room is required." });
    return { statusCode: 400, body: "no room" };
  }

  // membership is decided here, never by the browser
  const ownRoom = roomId === `user:${me.Item.userId}`;
  const buyerThread = staff && USER_ROOM.test(roomId);
  const allowed = ownRoom || buyerThread || roomId === SUPPORT_ROOM || (await memberOf(roomId, me.Item.userId));
  if (!allowed) {
    console.warn("room refused", { userId: me.Item.userId, roomId });
    await post(client, connectionId, { type: "error", message: "You are not part of that conversation." });
    return { statusCode: 403, body: "not a member" };
  }

  if (body.action === "typing") {
    const peers = await roomConnections(roomId);
    await Promise.all(peers
      .filter((p) => p.connectionId !== connectionId)
      .map((p) => post(client, p.connectionId, { type: "typing", roomId, value: true, name: me.Item.username })));
    return { statusCode: 200, body: "typing" };
  }

  if (body.action !== "sendMessage") {
    await post(client, connectionId, { type: "error", message: `Unknown action "${body.action}".` });
    return { statusCode: 400, body: "unknown action" };
  }

  const text = String(body.message || "").trim().slice(0, MAX_MESSAGE);
  if (!text) {
    await post(client, connectionId, { type: "error", message: "The message was empty." });
    return { statusCode: 400, body: "empty" };
  }

  const ts = new Date().toISOString();
  const side = staff ? "staff" : "buyer";
  const sender = { userId: me.Item.userId, name: me.Item.username };

  // store first: a message that reached nobody is still in the thread
  const id = await saveMessage(roomId, { ...sender, text, ts, side });
  if (USER_ROOM.test(roomId)) {
    await touchConversation(roomId, { ...sender, text, ts, side });
  }

  const peers = await roomConnections(roomId);
  const delivered = await Promise.all(peers.map((p) => post(client, p.connectionId, {
    type: "message", roomId, from: "user", userId: sender.userId, name: sender.name, text, ts, clientId: body.clientId, id,
  })));
  await post(client, connectionId, { type: "ack", clientId: body.clientId, ts });

  // A buyer writing in their own thread moves the staff inbox. Only a preview
  // goes to the support room, and only to staff who do not already have the
  // conversation open (they got the message itself above).
  if (USER_ROOM.test(roomId) && !staff) {
    const already = new Set(peers.map((p) => p.connectionId));
    const queue = await roomConnections(SUPPORT_ROOM);
    await Promise.all(queue
      .filter((q) => !already.has(q.connectionId))
      .map((q) => post(client, q.connectionId, {
        type: "inbox", roomId, userId: sender.userId, name: sender.name, preview: text.slice(0, PREVIEW_CHARS), ts,
      })));
  }

  console.log("message", { roomId, side, userId: sender.userId, connections: peers.length, delivered: delivered.filter(Boolean).length });
  return { statusCode: 200, body: "sent" };
}

export const handler = async (event) => {
  const route = event.requestContext && event.requestContext.routeKey;
  try {
    if (route === "$connect") return await onConnect(event);
    if (route === "$disconnect") return await onDisconnect(event);
    if (route === "sendMessage") return await onMessage(event);
    if (route === "$default") return await onMessage(event);
    return { statusCode: 400, body: `unknown route ${route}` };
  } catch (e) {
    console.error("chat handler", route, e);
    return { statusCode: 500, body: "server error" };
  }
};

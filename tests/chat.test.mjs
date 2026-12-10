// ============================================================
// lambda/chat — local test of the buyer wire format and the staff inbox
// ------------------------------------------------------------
// Runs the real handler against two local stand-ins (tests/fake-aws.mjs):
// a DynamoDB speaking the SDK's JSON protocol and a management API that
// records the frames the Lambda posts back. No AWS account, no network.
//
//   bash tests/run-chat.sh          (installs lambda/chat deps once)
//
// What this cannot check: real Cognito token verification (AUTH_DEV_MODE
// decodes instead of verifying), API Gateway routing and the $connect
// handshake status codes, DynamoDB TTL actually deleting rows, and
// multi-region/limits behaviour. See the note for the manual AWS checks.
// ============================================================
import { startFakeDynamo, startFakeWs } from "./fake-aws.mjs";

const TABLE = "souqy-chat-test";
const ddbSrv = await startFakeDynamo();
const wsSrv = await startFakeWs();

Object.assign(process.env, {
  CHAT_TABLE: TABLE,
  AUTH_DEV_MODE: "true",
  TTL_HOURS: "24",
  MESSAGE_TTL_HOURS: "2",
  MAX_MESSAGE: "40",
  DYNAMO_ENDPOINT: ddbSrv.url,
  WS_ENDPOINT: wsSrv.url,
  AWS_ACCESS_KEY_ID: "test",
  AWS_SECRET_ACCESS_KEY: "test",
  AWS_REGION: "us-east-1",
});

const { handler } = await import("../lambda/chat/index.mjs");

let pass = 0, fail = 0;
const t = (name, ok, extra = "") => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  " + extra}`); };
const eq = (name, got, want) => t(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------- fake Cognito ID tokens ---------------- */
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
function tokenFor(sub, groups = [], name) {
  return `${b64({ alg: "none", typ: "JWT" })}.${b64({
    sub,
    "cognito:username": `${sub}@example.com`,
    name: name || sub,
    "cognito:groups": groups,
    exp: Math.floor(Date.now() / 1000) + 3600,
  })}.sig`;
}

/* ---------------- event helpers (what API Gateway sends) ---------------- */
const ctx = (routeKey, connectionId) => ({
  requestContext: { routeKey, connectionId, domainName: "localhost", stage: "prod" },
});
let seq = 0;
async function connect(sub, groups = [], name) {
  const connectionId = `${sub}-${++seq}`;
  const res = await handler({ ...ctx("$connect", connectionId), queryStringParameters: { token: tokenFor(sub, groups, name) } });
  return { connectionId, res };
}
// a named route in AWS
const send = (connectionId, payload) => handler({ ...ctx("sendMessage", connectionId), body: JSON.stringify(payload) });
// anything without its own route falls to $default, which is where the console's actions land
const call = (connectionId, payload) => handler({ ...ctx("$default", connectionId), body: JSON.stringify(payload) });
const disconnect = (connectionId) => handler(ctx("$disconnect", connectionId));

/* ============================================================
   1. connect
   ============================================================ */
const anon = await handler({ ...ctx("$connect", "anon-1"), queryStringParameters: {} });
eq("connect without a token is refused (401 handshake)", anon.statusCode, 401);

const buyer1 = await connect("buyer1", [], "Ibrahim");
eq("buyer connect -> 200", buyer1.res.statusCode, 200);
eq("ready frame unchanged", wsSrv.last(buyer1.connectionId), { type: "ready", roomId: "user:buyer1", userId: "buyer1" });
const conn1 = ddbSrv.get(TABLE, `conn#${buyer1.connectionId}`, "meta");
eq("buyer joined only their own room", conn1.rooms, ["user:buyer1"]);
t("connection row carries a ttl", typeof conn1.ttl === "number" && conn1.ttl > Math.floor(Date.now() / 1000));
eq("room row written", !!ddbSrv.get(TABLE, "room#user:buyer1", `conn#${buyer1.connectionId}`), true);

const staff = await connect("sam", ["support-team"], "Sam");
const staffConn = ddbSrv.get(TABLE, `conn#${staff.connectionId}`, "meta");
eq("staff joined their own room and the support queue", staffConn.rooms, ["user:sam", "support"]);
eq("staff is in the support room row", !!ddbSrv.get(TABLE, "room#support", `conn#${staff.connectionId}`), true);

const buyer2 = await connect("buyer2", [], "Mona");

/* ============================================================
   2. a buyer message is stored, acked, and reaches the team
   ============================================================ */
wsSrv.clearAll();
const sent1 = await send(buyer1.connectionId, { action: "sendMessage", roomId: "user:buyer1", message: "Where is my order?", clientId: "u-1" });
eq("buyer sendMessage -> 200", sent1.statusCode, 200);
const ack1 = wsSrv.ofType(buyer1.connectionId, "ack")[0];
eq("ack still carries only type, clientId and ts", Object.keys(ack1).sort(), ["clientId", "ts", "type"]);
eq("ack echoes the clientId", ack1.clientId, "u-1");

const echo = wsSrv.ofType(buyer1.connectionId, "message")[0];
eq("buyer gets the message frame back", echo.type, "message");
eq("buyer frame keeps from:\"user\"", echo.from, "user");
eq("buyer frame fields are the old ones plus an id", Object.keys(echo).sort(),
  ["clientId", "from", "id", "name", "roomId", "text", "ts", "type", "userId"]);
eq("buyer frame text and sender", [echo.text, echo.userId, echo.name], ["Where is my order?", "buyer1", "buyer1@example.com"]);

const stored = ddbSrv.where(TABLE, (r) => r.pk === "room#user:buyer1" && String(r.sk).startsWith("msg#"));
eq("one message row stored in the buyer's room", stored.length, 1);
eq("stored message fields", [stored[0].userId, stored[0].name, stored[0].text, stored[0].side], ["buyer1", "buyer1@example.com", "Where is my order?", "buyer"]);
t("stored message sort key leads with the timestamp", /^msg#\d{4}-\d\d-\d\dT[\d:.]+Z#/.test(stored[0].sk), stored[0].sk);
t("message ttl uses MESSAGE_TTL_HOURS, not TTL_HOURS",
  Math.abs(stored[0].ttl - (Math.floor(Date.now() / 1000) + 2 * 3600)) < 15, String(stored[0].ttl));

const conv1 = ddbSrv.get(TABLE, "inbox", "conv#user:buyer1");
eq("conversation row created for the inbox", [conv1.roomId, conv1.userId, conv1.lastText, conv1.lastSide], ["user:buyer1", "buyer1", "Where is my order?", "buyer"]);

const preview = wsSrv.ofType(staff.connectionId, "inbox")[0];
eq("staff gets an inbox preview", [preview.type, preview.roomId, preview.preview, preview.userId], ["inbox", "user:buyer1", "Where is my order?", "buyer1"]);
eq("the preview uses preview:, not text: (so the buyer widget ignores it)", preview.text, undefined);
eq("staff did not get the message itself (not joined yet)", wsSrv.ofType(staff.connectionId, "message").length, 0);

await sleep(5);
wsSrv.clearAll();
await send(buyer2.connectionId, { action: "sendMessage", roomId: "user:buyer2", message: "I want to return an item", clientId: "u-2" });

/* ============================================================
   3. staff listConversations
   ============================================================ */
await call(staff.connectionId, { action: "listConversations", requestId: "r1" });
const convs = wsSrv.ofType(staff.connectionId, "conversations")[0];
t("conversations frame arrives", !!convs, JSON.stringify(wsSrv.frames(staff.connectionId)));
eq("conversations echo the requestId", convs.requestId, "r1");
eq("both buyer threads are listed, newest first", convs.items.map((c) => c.roomId), ["user:buyer2", "user:buyer1"]);
eq("each row carries the last message and its time", Object.keys(convs.items[0]).sort(), ["lastSide", "lastText", "lastTs", "name", "roomId", "userId"]);
eq("last message preview", [convs.items[0].lastText, convs.items[0].lastSide], ["I want to return an item", "buyer"]);

wsSrv.clearAll();
await send(buyer1.connectionId, { action: "sendMessage", roomId: "user:buyer1", message: "Still waiting", clientId: "u-3" });
await call(staff.connectionId, { action: "listConversations", requestId: "r2" });
eq("a new message moves that thread to the top", wsSrv.ofType(staff.connectionId, "conversations")[0].items.map((c) => c.roomId), ["user:buyer1", "user:buyer2"]);

/* ============================================================
   4. staff getMessages
   ============================================================ */
wsSrv.clearAll();
await call(staff.connectionId, { action: "getMessages", roomId: "user:buyer1", limit: 10, requestId: "h1" });
const history = wsSrv.ofType(staff.connectionId, "history")[0];
eq("history echoes room and requestId", [history.roomId, history.requestId], ["user:buyer1", "h1"]);
eq("history is the stored thread in order", history.items.map((m) => m.text), ["Where is my order?", "Still waiting"]);
eq("history item shape", Object.keys(history.items[0]).sort(), ["id", "name", "side", "text", "ts", "userId"]);

wsSrv.clearAll();
await call(staff.connectionId, { action: "getMessages", roomId: "user:buyer1", limit: 1, requestId: "h2" });
eq("limit returns the newest N", wsSrv.ofType(staff.connectionId, "history")[0].items.map((m) => m.text), ["Still waiting"]);

/* ============================================================
   5. staff opens a conversation, then replies
   ============================================================ */
wsSrv.clearAll();
const opened = await call(staff.connectionId, { action: "openConversation", roomId: "user:buyer1", requestId: "o1" });
eq("openConversation -> 200", opened.statusCode, 200);
eq("opened frame", wsSrv.ofType(staff.connectionId, "opened")[0], { type: "opened", requestId: "o1", roomId: "user:buyer1" });
eq("staff joined the buyer's room", !!ddbSrv.get(TABLE, "room#user:buyer1", `conn#${staff.connectionId}`), true);
eq("the join is recorded on the connection so $disconnect can undo it", !!ddbSrv.get(TABLE, `conn#${staff.connectionId}`, "room#user:buyer1"), true);

wsSrv.clearAll();
await send(buyer1.connectionId, { action: "sendMessage", roomId: "user:buyer1", message: "Hello?", clientId: "u-4" });
const live = wsSrv.ofType(staff.connectionId, "message")[0];
t("after opening, the buyer's next message reaches staff live", !!live, JSON.stringify(wsSrv.frames(staff.connectionId)));
eq("live frame text", live && live.text, "Hello?");
eq("staff gets no duplicate inbox ping for the open thread", wsSrv.ofType(staff.connectionId, "inbox").length, 0);

wsSrv.clearAll();
const reply = await send(staff.connectionId, { action: "sendMessage", roomId: "user:buyer1", message: "It ships tomorrow.", clientId: "s-1" });
eq("staff reply -> 200", reply.statusCode, 200);
const toBuyer = wsSrv.ofType(buyer1.connectionId, "message")[0];
t("the buyer receives the staff reply", !!toBuyer, JSON.stringify(wsSrv.frames(buyer1.connectionId)));
eq("staff reply carries the staff name and id", [toBuyer.name, toBuyer.userId], ["sam@example.com", "sam"]);
const replyRow = ddbSrv.where(TABLE, (r) => r.pk === "room#user:buyer1" && String(r.sk).startsWith("msg#")).pop();
eq("the reply is stored with side staff", replyRow.side, "staff");
eq("the conversation preview now shows the staff reply", ddbSrv.get(TABLE, "inbox", "conv#user:buyer1").lastSide, "staff");
eq("staff does not ping the support queue for their own reply", wsSrv.ofType(staff.connectionId, "inbox").length, 0);

/* ============================================================
   6. who may do what
   ============================================================ */
wsSrv.clearAll();
const noStaff = await call(buyer1.connectionId, { action: "listConversations", requestId: "x1" });
eq("a buyer cannot list conversations (403)", noStaff.statusCode, 403);
eq("... and is told so", wsSrv.ofType(buyer1.connectionId, "error")[0].message, "The support inbox is for staff accounts.");
eq("... and receives no conversation data", wsSrv.ofType(buyer1.connectionId, "conversations").length, 0);

wsSrv.clearAll();
await call(buyer1.connectionId, { action: "openConversation", roomId: "user:buyer2", requestId: "x2" });
eq("a buyer cannot open another buyer's thread", wsSrv.ofType(buyer1.connectionId, "opened").length, 0);
eq("... and is not joined to it", ddbSrv.get(TABLE, "room#user:buyer2", `conn#${buyer1.connectionId}`), null);

wsSrv.clearAll();
const peek = await call(buyer1.connectionId, { action: "getMessages", roomId: "user:buyer2", requestId: "x3" });
eq("a buyer cannot read another buyer's history (403)", peek.statusCode, 403);
eq("... and gets no history frame", wsSrv.ofType(buyer1.connectionId, "history").length, 0);

wsSrv.clearAll();
await call(buyer1.connectionId, { action: "getMessages", roomId: "user:buyer1", requestId: "x4" });
eq("a buyer may read their own thread", wsSrv.ofType(buyer1.connectionId, "history")[0].items.length, 4);

wsSrv.clearAll();
const cross = await send(buyer1.connectionId, { action: "sendMessage", roomId: "user:buyer2", message: "hi", clientId: "u-9" });
eq("a buyer still cannot write in another buyer's room (403)", cross.statusCode, 403);
eq("... refused with the old error text", wsSrv.ofType(buyer1.connectionId, "error")[0].message, "You are not part of that conversation.");

/* ============================================================
   7. the buyer widget's own rules are unchanged
   ============================================================ */
wsSrv.clearAll();
await send(buyer1.connectionId, { action: "ping" });
eq("ping -> pong", wsSrv.last(buyer1.connectionId), { type: "pong" });
const pongAnon = await handler({ ...ctx("sendMessage", "no-such-connection"), body: JSON.stringify({ action: "ping" }) });
eq("ping answers before the connection is looked up (unchanged)", pongAnon.statusCode, 200);

wsSrv.clearAll();
await send(buyer1.connectionId, { action: "sendMessage", roomId: "user:buyer1", message: "   ", clientId: "u-5" });
eq("an empty message is refused", wsSrv.ofType(buyer1.connectionId, "error")[0].message, "The message was empty.");

wsSrv.clearAll();
await send(buyer1.connectionId, { action: "sendMessage", roomId: "user:buyer1", message: "x".repeat(60), clientId: "u-6" });
const cut = wsSrv.ofType(buyer1.connectionId, "message")[0];
eq("MAX_MESSAGE still truncates", cut.text.length, 40);

wsSrv.clearAll();
await send(buyer1.connectionId, { action: "sendMessage", clientId: "u-7" });
eq("a message with no room is refused", wsSrv.ofType(buyer1.connectionId, "error")[0].message, "A room is required.");

wsSrv.clearAll();
await send(buyer1.connectionId, { action: "dance" , roomId: "user:buyer1" });
eq("an unknown action is still an error", wsSrv.ofType(buyer1.connectionId, "error")[0].message, 'Unknown action "dance".');

wsSrv.clearAll();
const beforeTyping = ddbSrv.where(TABLE, (r) => String(r.sk).startsWith("msg#")).length;
await send(buyer1.connectionId, { action: "typing", roomId: "user:buyer1" });
eq("typing reaches the staff member in the room", wsSrv.ofType(staff.connectionId, "typing")[0].name, "buyer1@example.com");
eq("typing writes no message row", ddbSrv.where(TABLE, (r) => String(r.sk).startsWith("msg#")).length, beforeTyping);

/* ============================================================
   8. history survives a reload and old rows expire
   ============================================================ */
ddbSrv.putRaw(TABLE, {
  pk: "room#user:buyer1", sk: "msg#2000-01-01T00:00:00.000Z#expired", id: "2000-01-01T00:00:00.000Z#expired",
  roomId: "user:buyer1", userId: "buyer1", name: "buyer1@example.com", text: "too old", ts: "2000-01-01T00:00:00.000Z",
  side: "buyer", ttl: Math.floor(Date.now() / 1000) - 60,
});
wsSrv.clearAll();
await call(staff.connectionId, { action: "getMessages", roomId: "user:buyer1", limit: 50, requestId: "h3" });
const texts = wsSrv.ofType(staff.connectionId, "history")[0].items.map((m) => m.text);
t("an expired row is not served even before DynamoDB deletes it", texts.indexOf("too old") === -1, JSON.stringify(texts));
eq("the rest of the thread is intact", texts.slice(0, 2), ["Where is my order?", "Still waiting"]);

/* ============================================================
   9. a dead connection does not break the thread
   ============================================================ */
await call(staff.connectionId, { action: "openConversation", roomId: "user:buyer2", requestId: "o2" });
wsSrv.markGone(buyer2.connectionId);
wsSrv.clearAll();
const toDead = await send(staff.connectionId, { action: "sendMessage", roomId: "user:buyer2", message: "Are you still there?", clientId: "s-2" });
eq("a reply to an offline buyer is stored and acked (200)", toDead.statusCode, 200);
eq("the dead connection row is cleaned up on 410", ddbSrv.get(TABLE, `conn#${buyer2.connectionId}`, "meta"), null);
eq("the message is still in the thread", ddbSrv.get(TABLE, "inbox", "conv#user:buyer2").lastText, "Are you still there?");
wsSrv.clearAll();
await call(staff.connectionId, { action: "getMessages", roomId: "user:buyer2", requestId: "h4" });
eq("... and the buyer will see it when they reopen the inbox", wsSrv.ofType(staff.connectionId, "history")[0].items.map((m) => m.text), ["I want to return an item", "Are you still there?"]);

/* ============================================================
   10. disconnect cleans up both kinds of room row
   ============================================================ */
await disconnect(staff.connectionId);
eq("connection row deleted", ddbSrv.get(TABLE, `conn#${staff.connectionId}`, "meta"), null);
eq("room row from connect deleted", ddbSrv.get(TABLE, "room#support", `conn#${staff.connectionId}`), null);
eq("room row joined later deleted (buyer1)", ddbSrv.get(TABLE, "room#user:buyer1", `conn#${staff.connectionId}`), null);
eq("room row joined later deleted (buyer2)", ddbSrv.get(TABLE, "room#user:buyer2", `conn#${staff.connectionId}`), null);
eq("its own marker rows deleted", ddbSrv.where(TABLE, (r) => r.pk === `conn#${staff.connectionId}`).length, 0);

console.log(`\n${pass} passed, ${fail} failed`);
await ddbSrv.close();
await wsSrv.close();
process.exit(fail ? 1 : 0);

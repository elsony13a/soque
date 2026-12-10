# Souqy chat — WebSocket backend

The support chat widget in `frontend/assets/js/chat.js` talks to this stack, and the
staff inbox in `frontend/assets/js/support.js` (`#/admin/support`) talks to the same one.
It is one API Gateway **WebSocket** API, one Lambda and one DynamoDB table.

```
buyer widget ──wss──┐
                    ├─▶ API Gateway (WebSocket) ─▶ Lambda (index.mjs) ─▶ DynamoDB
staff inbox ───wss──┘                                  │                 (connections, rooms,
                                                       │                  messages, inbox)
                                                       └─▶ PostToConnection back to the room
```

Every message is written to the table **before** it is fanned out, so a thread survives a
reload and the staff inbox can list conversations. One row per message, one row per
conversation, no copy in a second room.

## Deploy

```bash
sam build --template lambda/chat/template.yaml
sam deploy --guided --template lambda/chat/template.yaml \
  --parameter-overrides UserPoolId=<your-pool-id> UserPoolClientId=<your-app-client-id>
```

The stack prints `ChatWebSocketUrl`, for example
`wss://abc123.execute-api.us-east-1.amazonaws.com/prod`. Paste it into
`frontend/config.js`:

```js
CHAT_WS_URL: "wss://abc123.execute-api.us-east-1.amazonaws.com/prod"
```

Until that value is set the widget shows a "not switched on" banner and the rest of the
site works normally — no connection attempts, no console errors.

Deploying by hand in the console instead? `SUPPORT-INBOX-NOTES.md` at the repo root has
the exact steps (replace `index.mjs`, add one environment variable, change nothing else).

**Do not** set `AUTH_DEV_MODE` on the deployed function. It exists so the handler can be
exercised offline (see *Local testing*), and it skips token verification.

## Routes

The API has four routes; the route selection expression is `$request.body.action`, so any
action without its own route lands on `$default`. **The staff actions ride the existing
routes**: nothing new to create in API Gateway.

| Route | What it does |
| --- | --- |
| `$connect` | Verifies the Cognito **ID token** from the query string. A non-2xx answer refuses the handshake, so an unauthenticated socket never exists. Records the connection and joins it to `user:<sub>` (and to `support` for staff groups). |
| `$disconnect` | Removes the connection, every room row it was in, and the rooms it joined later. |
| `sendMessage` | `ping`, `typing`, `sendMessage`, and the four staff actions below. Membership and staff role are checked here, for every frame. |
| `$default` | Same handler, so a malformed frame is never silent. |

The browser cannot set an `Authorization` header on a WebSocket, so the token travels in
the query string:

```
wss://<api-id>.execute-api.<region>.amazonaws.com/prod?token=<idToken>
```

API Gateway logs the query string if access logging is on. If that matters to you, turn
access logging off for this stage or shorten the ID token lifetime.

## Rooms and membership

| Room id | Who is in it | Who may write |
| --- | --- | --- |
| `user:<cognito sub>` | that buyer, plus any staff connection that opened the thread | the buyer, and staff |
| `support` | staff connections (`admins`, `returns-team`, `support-team`) | any signed-in user — a buyer writes into the queue but is not joined to it, so they never read other buyers' messages. Staff connections receive the one-line `inbox` preview here. |
| `<anything else>` | whoever has a membership row | members, and staff for `user:` rooms |

A membership row is what opens a merchant ↔ buyer thread. Write it from the backend when
the thread is created:

```js
// pk = member#<roomId>, sk = user#<userId>
await ddb.send(new PutCommand({
  TableName: process.env.CHAT_TABLE,
  Item: { pk: `member#order-${orderId}`, sk: `user#${buyerId}`, addedAt: new Date().toISOString() },
}));
```

Nothing in the current backend writes these rows yet: today the widget only uses the
user's own support thread. Adding order threads is a backend change, not a widget change.

## Who counts as staff

`isStaff()` reads `cognito:groups` from the **ID token that was verified at `$connect`** and
stored on the connection row. The browser never sends a role, and a client cannot claim one:
the only way to appear as staff is a token signed by your user pool that carries one of
`admins`, `returns-team`, `support-team`. Adding a user to a group takes effect on their next
connection (the widget and the inbox both reconnect on reload).

## How a buyer message reaches the team

The team does **not** read a mirrored copy of the conversation. A staff member joins the
buyer's room when they open the conversation (`openConversation`), and after that the
ordinary room fan-out delivers the buyer's messages to that staff connection and the staff
reply back to the buyer. One stored copy, one delivery path.

The `support` room carries a single extra frame per new buyer message — `{ type: "inbox",
roomId, userId, name, preview, ts }` — so the conversation list can move without polling.
It is a notification, not the message: it uses `preview` rather than `text`, which is why the
buyer widget ignores it, and it is not sent to staff who already have that thread open.

## Table layout (single table, `pk` + `sk`, no GSI)

| pk | sk | Contents |
| --- | --- | --- |
| `conn#<connectionId>` | `meta` | `userId`, `username`, `groups`, `rooms[]`, `connectedAt`, `ttl` |
| `conn#<connectionId>` | `room#<roomId>` | `roomId`, `ttl` — rooms joined after connect (a staff member opening a thread) |
| `room#<roomId>` | `conn#<connectionId>` | `userId`, `username`, `ttl` |
| `room#<roomId>` | `msg#<iso ts>#<id>` | `userId`, `name`, `text`, `ts`, `side`, `ttl` |
| `inbox` | `conv#<roomId>` | `roomId`, `userId`, `name`, `lastText`, `lastTs`, `lastSide`, `ttl` |
| `member#<roomId>` | `user#<userId>` | `addedAt` (written by the backend, not by this Lambda) |

`side` is `buyer` or `staff` (the stored row, and `lastSide` on the conversation). The
`message` frame keeps `from: "user"` exactly as it always was; the console tells the two
sides apart by comparing `userId` with its own sub.

Reading a thread is one Query: `pk = room#<roomId>` and `begins_with(sk, "msg#")`, newest
first. The timestamp leads the sort key so the order is the message order, and the random
tail keeps two messages written in the same millisecond apart. Listing conversations is one
Query on `pk = inbox`, sorted by `lastTs` in the Lambda.

### TTL

`ttl` is a DynamoDB TTL attribute (the table already has it enabled).

- **Connections** live `TTL_HOURS` (24 h) — a crashed browser does not leave rows behind, and
  stale connections are also deleted when a fan-out returns `410 Gone`.
- **Messages and conversations** live `MESSAGE_TTL_HOURS` (720 h = 30 days). A 24-hour window
  would delete the history the inbox exists to show, so they get their own window on the same
  attribute. Reads also skip rows whose `ttl` has passed, because DynamoDB deletes them lazily
  (usually within 48 h).

## Wire format

Buyer widget ↔ server (unchanged, see `frontend/assets/js/chat.js`):

```json
{ "action": "sendMessage", "roomId": "user:abc", "message": "Where is my order?", "clientId": "u-1" }
{ "action": "typing", "roomId": "user:abc" }
{ "action": "ping" }
```

```json
{ "type": "ready",   "roomId": "user:abc", "userId": "abc" }
{ "type": "message", "roomId": "user:abc", "from": "user", "userId": "abc", "name": "ibrahim", "text": "…", "ts": "2026-12-07T17:00:00.000Z", "clientId": "u-1", "id": "2026-12-07T17:00:00.000Z#9f3c1a7b20" }
{ "type": "typing",  "roomId": "user:abc", "value": true, "name": "ibrahim" }
{ "type": "ack",     "clientId": "u-1", "ts": "…" }
{ "type": "pong" }
{ "type": "error",   "message": "You are not part of that conversation." }
```

The only addition is `id` on the `message` frame (the stored message id). Nothing was
renamed or removed, so an old widget keeps working.

Staff inbox ↔ server (new; every one of these needs a staff token):

```json
{ "action": "listConversations", "requestId": "r-1" }
{ "action": "getMessages", "roomId": "user:abc", "limit": 50, "requestId": "r-2" }
{ "action": "openConversation", "roomId": "user:abc", "requestId": "r-3" }
{ "action": "sendMessage", "roomId": "user:abc", "message": "It ships tomorrow.", "clientId": "s-1" }
```

```json
{ "type": "conversations", "requestId": "r-1", "items": [
  { "roomId": "user:abc", "userId": "abc", "name": "ibrahim", "lastText": "Where is my order?", "lastTs": "2026-12-09T15:02:11.000Z", "lastSide": "buyer" } ] }
{ "type": "history", "requestId": "r-2", "roomId": "user:abc", "items": [
  { "id": "2026-12-09T15:02:11.000Z#9f3c1a7b20", "userId": "abc", "name": "ibrahim", "text": "Where is my order?", "ts": "2026-12-09T15:02:11.000Z", "side": "buyer" } ] }
{ "type": "opened", "requestId": "r-3", "roomId": "user:abc" }
{ "type": "inbox", "roomId": "user:abc", "userId": "abc", "name": "ibrahim", "preview": "Where is my order?", "ts": "2026-12-09T15:02:11.000Z" }
{ "type": "error", "requestId": "r-2", "message": "The support inbox is for staff accounts." }
```

`getMessages` is the one staff action a buyer may also call, and only for their own
`user:<sub>` room — the widget does exactly that on every `ready`, then merges the result
with its local copy, so a reply that arrived while the tab was closed shows up. Messages are capped at `MAX_MESSAGE` (1000) characters, history at
`HISTORY_MAX` (200) rows, and the conversation list at `CONVERSATION_LIMIT` (50) threads.

## Environment

| Variable | Default | Meaning |
| --- | --- | --- |
| `CHAT_TABLE` | — | the table from the stack |
| `USER_POOL_ID` | — | Cognito pool the ID token must come from |
| `CLIENT_ID` | — | app client id (token audience) |
| `TTL_HOURS` | `24` | how long a connection row lives |
| `MESSAGE_TTL_HOURS` | `720` | how long a message and a conversation row live |
| `MAX_MESSAGE` | `1000` | maximum characters in one message |
| `HISTORY_LIMIT` | `50` | messages returned when the client asks for no limit |
| `HISTORY_MAX` | `200` | the most `getMessages` will ever return |
| `CONVERSATION_LIMIT` | `50` | conversations returned by `listConversations` |
| `DYNAMO_ENDPOINT` | — | local DynamoDB only |
| `WS_ENDPOINT` | — | local stand-in for the management API |
| `AUTH_DEV_MODE` | unset | **local testing only**: decode the token without verifying it |

`TTL_HOURS`, `USER_POOL_ID`, `CLIENT_ID`, `MAX_MESSAGE` and `CHAT_TABLE` mean what they
meant before. `MESSAGE_TTL_HOURS` is the only new one and it has a default.

## Local testing

`index.mjs` is plain ESM with no API Gateway types, so it can be called with a fake event:

```js
import { handler } from "./index.mjs";

const res = await handler({
  requestContext: { routeKey: "$connect", connectionId: "c1", domainName: "localhost", stage: "prod" },
  queryStringParameters: { token: "<id token>" },
});
```

`bash tests/run-chat.sh` from the repo root does exactly that, 75 checks deep: it starts
`tests/fake-aws.mjs` (a DynamoDB that speaks the SDK's wire protocol, and a management API
that records the frames the Lambda posts) and drives the real handler — buyer send, storage,
ack, inbox preview, conversation list, history, opening a thread, a staff reply, every
refusal, the buyer widget's old wire format, TTL, expired rows, a dead connection and
`$disconnect` cleanup.

`tests/chat-widget.test.html` is the browser half: open it and it plays the server's frames at
`frontend/assets/js/chat.js` to check the history merge (25 checks, no AWS, no socket).

What that cannot check: real Cognito token verification (`AUTH_DEV_MODE` decodes instead),
API Gateway routing and handshake status codes, DynamoDB TTL actually deleting rows, and
anything about limits or concurrency. Those need the deployed stack.

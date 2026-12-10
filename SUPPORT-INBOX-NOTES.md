# Support inbox — what changed and how to deploy it

The buyer chat already worked. This adds the team side: every message is now stored and the
staff console lists conversations and replies over the same socket.

**Follow-up in this zip:** the buyer widget now loads its own thread on connect, so a staff
reply sent while the buyer's tab was closed is there when they open the widget again. That
is one extra request on the existing `getMessages` action and one extra frame type to read;
the buyer's send format, routes and env vars are unchanged.

## Changed files

| File | What changed |
| --- | --- |
| `lambda/chat/index.mjs` | Messages are stored before the fan-out. Four staff actions added (`listConversations`, `getMessages`, `openConversation`, plus `sendMessage`/`typing` for a buyer thread). `$disconnect` also removes rooms joined later. New env var `MESSAGE_TTL_HOURS`. |
| `lambda/chat/template.yaml` | One line: `MESSAGE_TTL_HOURS: "720"` (SAM path only; skip it if you deploy by hand). |
| `lambda/chat/README.md` | Rewritten: table layout, rooms, staff rules, wire format, env vars, local test. |
| `frontend/assets/js/support.js` | **New.** The staff socket (connect, keepalive, backoff, request/response, events). |
| `frontend/assets/css/support.css` | **New.** Two-column inbox layout. Everything else reuses the design system. |
| `frontend/assets/js/chat.js` | **Follow-up.** On `ready` it asks `getMessages` for its own room and merges the result with the localStorage copy. Also: the day divider follows the messages instead of a hard-coded "Today". |
| `frontend/assets/js/admin.js` | New `Support inbox` tab: conversation list, thread, reply box, live updates. Nav, role gate and tab rules now include `support-team`. |
| `frontend/assets/js/api.js` | `Auth.user` gained `support: true` for the `support-team` group (one line, next to `admin`/`team`). |
| `frontend/index.html` | Loads `support.css` and `support.js`. |
| `tests/chat.test.mjs` | **New.** 75 checks against the real handler. |
| `tests/fake-aws.mjs` | **New.** Local DynamoDB + local WebSocket management API for those tests. |
| `tests/run-chat.sh` | **New.** `bash tests/run-chat.sh`. |
| `tests/chat-widget.test.html` | **New.** The widget merge test, in a browser, no AWS (open it, read the PASS/FAIL list). |
| `README.md` | Support chat section, route table, tests, next steps. |

Not touched: `frontend/assets/js/chat.js`, `frontend/config.js`, the backend, the order
worker, `db/`.

## The design choice: staff join the buyer's room

You gave two options. The team reads the buyer's own room instead of a mirrored copy:

- A staff member **opens** a conversation → the Lambda adds their connection to
  `room#user:<sub>` → the ordinary fan-out delivers the buyer's messages to them, and their
  reply goes back to the buyer the same way.
- One row per message, one delivery path, no second copy that can drift or be missed.
- So the list can move without polling, the `support` room gets one extra frame per buyer
  message: `{ type: "inbox", roomId, preview, ts }`. It is a notification, not the message
  (it uses `preview`, not `text`, so the buyer widget ignores it), and staff who already
  have that thread open do not get it — they got the real message instead.

Mirroring would have meant two copies of every message, dedupe on the client, and a second
place for a conversation to live. This way the buyer's room is the only source of truth.

## New WebSocket actions

All four ride the **existing** `sendMessage` / `$default` route (the API's route selection
expression is `$request.body.action`), so there is nothing new to create in API Gateway.

| Client → server | Server → client |
| --- | --- |
| `{ action: "listConversations", requestId }` | `{ type: "conversations", requestId, items: [{ roomId, userId, name, lastText, lastTs, lastSide }] }` |
| `{ action: "getMessages", roomId, limit, requestId }` | `{ type: "history", requestId, roomId, items: [{ id, userId, name, text, ts, side }] }` |
| `{ action: "openConversation", roomId, requestId }` | `{ type: "opened", requestId, roomId }` |
| `{ action: "sendMessage", roomId, message, clientId }` | `{ type: "ack", clientId, ts }` (unchanged) |
| — | `{ type: "inbox", roomId, userId, name, preview, ts }` pushed to staff |

Staff is decided inside the Lambda from `cognito:groups` on the verified token stored at
`$connect` (`admins`, `returns-team`, `support-team`). A buyer calling a staff action gets
`{ type: "error", message: "The support inbox is for staff accounts." }`; a buyer asking for
another buyer's thread is refused the same way `sendMessage` always refused it.

The buyer wire format is unchanged apart from one added field: `message` frames now also
carry `id` (the stored message id). Same routes, same env vars, `MAX_MESSAGE` and `TTL_HOURS`
still mean what they meant.

## Deploy the Lambda by hand (console)

Nothing to create: same function, same table, same routes, same IAM role.

1. **Lambda → your chat function → Code.** Upload or paste the new `lambda/chat/index.mjs`
   (the file must keep the `.mjs` name so the runtime treats it as an ES module). Deploy.
2. **Configuration → Environment variables → Edit.** Add
   `MESSAGE_TTL_HOURS = 720`. Leave `CHAT_TABLE`, `USER_POOL_ID`, `CLIENT_ID`, `TTL_HOURS`,
   `MAX_MESSAGE` exactly as they are. Save.
3. **DynamoDB.** No change. Same table, same `pk`/`sk`, and the `ttl` attribute is already
   enabled — messages and conversations are just new keys in it. No GSI, no new table.
4. **API Gateway.** No change. Do not touch the routes or the deployment.
5. **IAM.** No change (DynamoDB CRUD on the table, `execute-api:ManageConnections`).
6. **Cognito.** If you want a role that is not `admins` or `returns-team`, create the group
   `support-team` and add the staff user to it. A user gets a new group in their token on
   their next sign-in.
7. **Frontend (Vercel).** Upload the new build: `index.html`, `assets/js/admin.js`,
   `assets/js/api.js`, `assets/js/chat.js`, `assets/css/support.css` and
   `assets/js/support.js` are the only files that changed (or push the whole `frontend/`).
8. **Test it.** Open the site in two browsers: buyer in one (the chat widget), staff in the
   other (`#/admin/support`). Send from the buyer → the conversation appears in the list,
   open it, reply → the buyer sees the reply in the widget. Reload the staff page: the thread
   is still there, which is the point of storing it.

Buyers reconnect on their own (the widget retries); a staff member reloads the admin page.

## What I checked, and what needs AWS

Verified locally (`bash tests/run-chat.sh`, 75 checks, all passing):

- a buyer message is stored in `room#user:<sub>` and acked, and the buyer still receives the
  same `message` frame it always did (field for field);
- staff get the `inbox` preview, the conversation list (newest first, with the last message
  and its time), the thread history in order, and live delivery once they open a thread;
- a staff reply is stored with `side: "staff"`, reaches the buyer, and updates the preview;
- a buyer is refused `listConversations`, `openConversation`, another buyer's history and
  another buyer's room; a buyer can read their own thread;
- `ping`/`pong`, empty messages, `MAX_MESSAGE` truncation, unknown actions and typing all
  behave as before; typing writes no row;
- `MESSAGE_TTL_HOURS` (not `TTL_HOURS`) sets the message and conversation TTL, and rows whose
  `ttl` has passed are skipped on read;
- a reply to a buyer whose socket is gone is still stored and acked, and the dead connection
  row is cleaned up on `410 Gone`;
- `$disconnect` removes both kinds of room row.

Checked in a browser — `tests/chat-widget.test.html`, 25 checks, `chat.js` with a stubbed
socket and a seeded localStorage:

- on `ready` the widget sends exactly one `getMessages` for its own room, with a limit;
- the staff reply that arrived while the tab was closed appears in the thread, once;
- a message the device already had is not duplicated, even when the server's timestamp is
  800 ms off the local one, and a repeat history frame changes nothing;
- a message that never left stays with its retry, the local "Reconnected" note survives;
- the thread is in time order, with one day divider per day ("7 Dec", then "Today");
- one unseen staff message shows on the unread badge, opening the panel clears it;
- `sendMessage` still goes out with the same fields, the sender's own echo is still ignored,
  a live staff message still arrives, and a refused history fetch does not toast the buyer.

Also checked by hand in a headless browser: the Support tab at 1280px and 390px, with data
and empty, the buyer/staff bubble sides, the reply box and the five-tab admin nav.

Could not check without the real stack: Cognito signature verification (the local test
decodes the token instead of verifying it), the `$connect` handshake as API Gateway runs it,
DynamoDB TTL actually deleting rows, the real fan-out through the management API, and any
concurrency or limit behaviour under load.

## Still open (not built)

- **The widget keeps its own copy too.** `localStorage` is still the offline fallback and the
  server thread is merged over it on each connect, so the two can only disagree while the
  socket is down.
- **A message stuck in `sending` during a reconnect** is kept as a local copy and could show
  twice until the next merge replaces it. Rare, and it heals itself.
- **Unread counts are per session.** The list shows what arrived while the tab was open; there
  is no stored "read" marker, so a reload starts from zero.
- **The conversation list is capped** at 50 threads and history at 200 messages per open
  (`CONVERSATION_LIMIT`, `HISTORY_MAX`). Fine at this size; a bigger store wants paging and a
  GSI on `lastTs` instead of sorting in the Lambda.
- **One Query per buyer message** for the staff fan-out (`room#support`). Cheap now; if the
  team grows, cache the staff connection ids.

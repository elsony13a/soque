# Souqy: Jumia-style marketplace on AWS

Fullstack project: React-free vanilla frontend (S3 + CloudFront), Node/Express backend in Docker (ECS behind ALB), RDS MySQL 8.0, DynamoDB, Cognito, S3 media, SQS + Lambda.

```
frontend/   static site (index.html, config.js, assets/css, assets/js)
backend/    Express API + Dockerfile
db/         schema.sql, seed.sql
lambda/     order-worker (SQS -> SES invoice email)
docker-compose.yml   local test (MySQL + DynamoDB local + backend)
```

## Request flow
Browser -> Route 53 -> CloudFront (+WAF) -> S3 (frontend + product images).
Browser -> `/api/*` -> CloudFront behavior -> ALB -> ECS (backend).
Login: browser talks to Cognito directly, gets an ID token, sends `Authorization: Bearer` to the API. The backend verifies the signature (aws-jwt-verify). Group `merchants` = seller.
Catalog, stock, orders: RDS. Cart, reviews: DynamoDB. Images: browser uploads to S3 with a presigned URL, served through CloudFront.
Payment: order created (stock reserved, 15 min) -> payment gateway -> gateway calls `/api/webhooks/payment` (HMAC signed, idempotent) -> order paid -> message to SQS -> Lambda sends invoice email.

## What the backend already does right
- Stock is decremented at order creation with `UPDATE ... WHERE stock >= qty` in one transaction (no overselling).
- Prices come from RDS, never from the cart or the browser.
- Webhook: signature check + `payment_events` primary key = idempotency.
- Unpaid orders expire after 15 minutes and stock returns.
- Merchants can only edit their own products. Only buyers can review.
- Basic rate limit in the app (real limit = WAF rate-based rule).

## Step 0: try the UI now (no AWS)
The frontend is plain files: serve `frontend/` with any static server (`python3 -m http.server 5173 --directory frontend`) and point it at a running backend.
- `frontend/config.js` -> `API_URL`: leave it empty when `/api/*` is rewritten to the backend on the same origin (Vercel, or CloudFront with an `/api/*` behavior); set it to the ALB or CloudFront URL to call the backend directly.
- `COGNITO_REGION` and `COGNITO_CLIENT_ID` are needed for sign-in. Sign-up, sign-in and the email confirmation code go straight to Cognito from the browser.
- The site needs the backend for everything: categories, products, prices, reviews and the cart all come from `/api/...`. There is no offline demo mode.

## Frontend (merged design, wired to the real API)
`frontend/assets/css/tokens.css` is the single source of design tokens; `base.css`, `components.css` and `pages.css` are the approved design system, `app.css` adds only what the live app needs (real `<img>` media, image fallbacks, skeleton bits).

| Page | Route | Endpoints it calls |
| --- | --- | --- |
| Home (hero, flash sale, categories, catalogue grid) | `#/` | `GET /api/categories`, `GET /api/products`, `GET /api/products/:id/reviews` (ratings on cards) |
| Category / search / sort / load more | `#/list/:slug`, `#/search/:q` | `GET /api/products?category=&q=&sort=&page=` |
| Product | `#/p/:id` | `GET /api/products/:id`, `GET /api/products/:id/reviews`, `POST /api/products/:id/reviews` |
| Account (Cognito) | `#/account` | Cognito `SignUp` / `InitiateAuth` / `ConfirmSignUp`, `GET /api/cart` |
| Cart drawer + cart page | drawer on any page, `#/cart` | `GET /api/cart`, `PUT /api/cart` (whole cart: `{ items: [{ productId, qty }] }`) |
| Checkout | `#/checkout` | `POST /api/orders` -> redirect to the gateway `paymentUrl` |
| Payment gateway (mock) | `pay-mock.html?order=&amount=` | `POST /api/dev/mock-pay`, then `GET /api/orders/:id` to confirm |
| My orders | `#/orders` | `GET /api/orders` |
| Returns | `#/returns` | `GET /api/returns`, `POST /api/returns`, `POST /api/returns/:id/upload-url` (x5), then `PUT /api/returns/:id` with `photoKeys` |
| Seller centre | `#/sell` | `GET /api/merchant/application`, `POST /api/merchant/application`, `GET /api/merchant/products`, `GET /api/merchant/orders`, `GET /api/merchant/returns` |
| Seller: products | `#/sell/products`, `#/sell/products/new`, `#/sell/products/:id/edit` | `GET/POST /api/merchant/products`, `PUT /api/merchant/products/:id`, `POST /api/merchant/upload-url` |
| Ops: merchant applications | `#/admin/merchants` | `GET /api/admin/merchant-applications`, `POST /api/admin/merchant-applications/:id` |
| Ops: product review | `#/admin/products` | `GET /api/admin/products`, `POST /api/admin/products/:id/review` |
| Ops: returns queue | `#/admin/returns` | `GET /api/returns/queue`, `POST /api/returns/:id/decision`, `POST /api/returns/:id/received`, `POST /api/returns/:id/retry-refund` |
| Support chat | widget on every page | WebSocket at `config.js` -> `CHAT_WS_URL` (see `lambda/chat/README.md`) |
| Ops: support inbox | `#/admin/support` | the same WebSocket (`listConversations`, `getMessages`, `openConversation`, `sendMessage`) |

Sort values are the ones `server.js` accepts: `price_asc`, `price_desc`, `new` (anything else = default order). The API returns 24 products per page, so the grid offers "Load more" while a full page comes back.
Adding to the cart calls `GET /api/cart` then `PUT /api/cart` with `{ items: [{ productId, qty }] }`; the header badge shows the real count.
The wishlist (heart) is stored on the device in `localStorage` — the backend has no wishlist endpoint yet.

Every page is wired to the real endpoints above. Three rules the frontend follows:
- **The server owns money.** The cart is written with a whole-cart `PUT`, then read back, so subtotal and total are always the numbers the backend computed. Checkout sends `{ name, phone, address }` to `POST /api/orders` and follows the `paymentUrl` the backend returns; the page never marks an order paid itself.
- **`pay-mock.html` is only the stand-in gateway.** It posts to `/api/dev/mock-pay`, which is the same endpoint the backend redirects to, and it shows an honest "gateway switched off" state when `ENABLE_MOCK_PAY` is false (404). Nothing in it can create a paid order.
- **No mock data.** Missing pieces degrade to a real empty or error state (no photo, no orders yet, application pending) instead of placeholder content. Product images come from the backend `imageUrl()`; when `CDN_DOMAIN` is empty that helper returns the bare S3 key, and the frontend shows a "No photo" tile rather than a broken image.

### Support chat (`lambda/chat`)
The widget (`frontend/assets/js/chat.js`) is driven only by `config.js` -> `CHAT_WS_URL`. With it empty the widget shows "chat is not switched on" and the rest of the site works normally; with it set it connects with the Cognito ID token in the query string, reconnects with exponential backoff (0.8s doubling, capped at 15s, 25% jitter, 8 tries), sends a 25s keepalive with a 10s pong watchdog, and shows unread counts and typing both ways. On every connect it also fetches its own stored thread (`getMessages`) and merges it with the `localStorage` copy, so a reply that arrived while the tab was closed is there when the widget opens.

`lambda/chat/` is the WebSocket API behind it: `index.mjs` (handlers), `package.json` (`aws-jwt-verify`), `template.yaml` (SAM: API Gateway WebSocket API, the function, the DynamoDB table, stage `prod`, output `ChatWebSocketUrl`) and `README.md` (deploy steps, routes, room model, wire format, env vars). `$connect` verifies the ID token and refuses the handshake without a valid one; `$disconnect` removes the connection; `sendMessage` checks room membership before fanning out. Deploy it, then paste the stack's `ChatWebSocketUrl` into `config.js`.

### Support inbox (`#/admin/support`)
Every message is stored in the same DynamoDB table (`room#<roomId>` / `msg#<ts>#<id>`), so a thread survives a reload and the team can list conversations. The inbox is the team side of the same socket: a conversation list with the last message and its time, the open thread, and a reply box that updates live. Staff accounts (`admins`, `returns-team`, `support-team`) see the tab; the role is read from the verified Cognito token inside the Lambda, never from the browser. A staff member joins the buyer's room when they open the thread, so a buyer message reaches the team through the ordinary room fan-out and nothing is copied into a second room. Messages live `MESSAGE_TTL_HOURS` (30 days), connections `TTL_HOURS` (24 h). See `lambda/chat/README.md` and `SUPPORT-INBOX-NOTES.md`.

## Step 1: build by hand in the Console (order matters)
1. **VPC**: use the default VPC, or 2 public + 2 private subnets. Security groups: `alb-sg` (80/443 from anywhere), `ecs-sg` (8080 from alb-sg), `rds-sg` (3306 from ecs-sg only).
2. **RDS MySQL 8.0** (db.t3.micro/t4g.micro, private, no public access, `rds-sg`). Database `souqy`. Then load `db/schema.sql` and `db/seed.sql` (from a temporary EC2 / CloudShell VPC environment / or the mysql client through a bastion: `mysql -h <endpoint> -u souqy -p souqy < db/schema.sql`, then `< db/seed.sql`). Put the DB password in **Secrets Manager**.
3. **DynamoDB**: table `souqy-carts` (partition key `userId`, String), turn on TTL attribute `ttl`. Table `souqy-reviews` (partition `productId` String, sort `userId` String). On-demand capacity.
4. **Cognito**: User pool (sign-in with email, self-registration on, email verification). App client **without secret**, enable `ALLOW_USER_PASSWORD_AUTH` and `ALLOW_REFRESH_TOKEN_AUTH`. Create group `merchants`; add your test seller user to it.
5. **S3**: bucket `souqy-frontend` (private) and bucket `souqy-media` (private). On `souqy-media` add CORS: allow `PUT` and `GET` from your frontend origin, header `Content-Type`.
6. **CloudFront**: one distribution. Origin 1 = S3 frontend (Origin Access Control), default behavior. Origin 2 = S3 media with behavior `/products/*`. Origin 3 = the ALB (add it after step 8) with behavior `/api/*` (cache disabled, forward all headers/`Authorization`, all methods). Default root object `index.html`. Then **Route 53** alias to it, ACM certificate in us-east-1, then **WAF** web ACL attached to the distribution (managed rules + a rate-based rule).
7. **SQS**: queue `souqy-orders` + dead-letter queue `souqy-orders-dlq` (max receives 3).
8. **ECR + ECS**: build and push `backend/` image. ECS cluster, Fargate task definition (port 8080), service in private subnets (or public with `ecs-sg` while learning), behind an **ALB** (target group health check `/health`). Task role permissions: DynamoDB on the 2 tables, `sqs:SendMessage`, `s3:PutObject` on `souqy-media/products/*`. Execution role: ECR pull, logs, Secrets Manager read.
9. **Lambda** `souqy-order-worker` from `lambda/order-worker/index.mjs` (Node 20, handler `index.handler`), env `FROM_EMAIL`. Role: `ses:SendEmail`, SQS read. Trigger: SQS queue with "report batch item failures". Verify the sender (and your test recipient) in **SES** (sandbox).
10. **Frontend**: fill `frontend/config.js` (`API_URL` = your CloudFront domain, Cognito region and client id), upload `frontend/*` to `souqy-frontend`, invalidate CloudFront.

### Backend environment variables (ECS task definition)
```
DB_HOST DB_USER DB_PASSWORD(secret) DB_NAME=souqy DB_SSL=true
COGNITO_USER_POOL_ID COGNITO_CLIENT_ID
CART_TABLE=souqy-carts REVIEWS_TABLE=souqy-reviews
MEDIA_BUCKET=souqy-media CDN_DOMAIN=<cloudfront domain>
ORDERS_QUEUE_URL PAYMENT_WEBHOOK_SECRET(secret) AWS_REGION
CORS_ORIGIN=https://<your frontend domain>
ENABLE_MOCK_PAY=true      # learning only: lets the checkout page simulate the gateway (checkout batch)
```
Never set `AUTH_MODE=dev` on AWS.

## Step 2: test the full flow
1. Sign up a buyer, confirm the email code, login.
2. Add products, checkout, click **Pay now** on the mock page. Order becomes `paid`, you get an SES email, stock is lower in RDS.
3. Click Pay twice or send the same webhook twice: nothing changes the second time.
4. As merchant: add a product with an image (check it lands in `souqy-media` and loads from CloudFront), see the paid order.

## Local test (optional)
`docker compose up --build`, then set `API_URL: "http://localhost:8080"` and use header-based dev login by calling the API with curl:
`curl -H "x-dev-user: alice" localhost:8080/api/cart`. (The UI uses Cognito, so the full UI needs the AWS Cognito pool.)

## Real payment gateway (Egypt)
Replace the mock with Paymob / Fawry / Meeza: create the payment session inside `POST /api/orders`, return the gateway's hosted-page URL as `paymentUrl`, and adapt the webhook parsing + signature check to the gateway's format (keep the `payment_events` idempotency table). Stripe does not support Egyptian merchants.

## Phase 2: merchant approval, admin review, returns (added Dec 4)
Build the buyer part first (Steps 1-2 above). Phase 2 is additive: re-run `db/schema.sql` (safe to run twice; existing products become `approved`), deploy the new backend image, replace the frontend files.

**Roles = Cognito groups, checked on the server from the verified JWT** (hiding buttons in the UI is not security):
`merchants`, `admins`, `returns-team`. Create the 3 groups; add your own user to `admins` and a second test user to `returns-team`. Nobody can pick a role at signup.

**Flow 1: becoming a merchant.** User signs up normally -> `#/sell` form (`POST /api/merchant/apply`) -> admin sees it in `#/admin` (Seller applications) -> Approve calls Cognito `AdminAddUserToGroup` -> the user logs out/in to get the group in the token. Ban = `POST /api/admin/merchants/:id/ban`: hides all his products at once and blocks him on the next request (checked in RDS, no waiting for token expiry).

**Flow 2: product review.** Merchant creates a product -> `status='pending'`, `active=false`. Every buyer query has `status='approved'` (list, detail, cart, order stock update). Editing title/description/image sends it back to `pending` (otherwise approve-then-swap would bypass the review). Admin approves or rejects (reject needs a comment the merchant sees).
Images: merchant gets a **presigned POST** (S3 enforces max 5 MB and the exact content type) to the private prefix `pending/<merchantId>/...`. CloudFront serves only `/products/*`, so pending images are not public. Admin sees them through a 5-minute presigned GET. On approve the backend copies the image to `products/<merchantId>/...` and deletes the private one.

**Flow 3: returns.** Buyer (own paid order, inside `RETURN_WINDOW_DAYS`=14) requests a return with a reason and up to 5 photos -> photos go by presigned POST to the separate **returns bucket** -> returns team approves/rejects -> item arrives -> team marks it received and chooses `resellable` yes/no -> stock goes back **only if resellable** (once: guarded by the status transition) -> refund through the gateway with the idempotency key `refund-return-<id>` (stored in the row, so a retry can never refund twice) -> SQS -> Lambda emails the buyer. Refund failed? `retry-refund` re-sends the same key. The merchant can add a note on a return but does not decide.
States: `requested -> approved | rejected -> refund_pending -> refunded | refund_failed`. This is implemented in the backend with DB guards. **Step Functions is not in this version** (see below).

### Extra Console steps for phase 2
1. Cognito: groups `admins`, `returns-team` (and `merchants` from before).
2. S3: new private bucket `souqy-returns`, CORS allow `POST` from your frontend origin; lifecycle rule: expire objects after 90 days. On `souqy-media` CORS also allow `POST`; add a lifecycle rule to delete `pending/` objects older than 30 days; make sure the CloudFront behavior for media is only `/products/*`.
3. ECS task role adds: `s3:PutObject` on `souqy-media/pending/*` and `souqy-returns/*`; `s3:GetObject` on both; `s3:PutObject`, `s3:DeleteObject` on `souqy-media/products/*` and `s3:DeleteObject` on `souqy-media/pending/*`; `cognito-idp:AdminAddUserToGroup` and `AdminRemoveUserFromGroup` on the user pool ARN (scope it to the pool, nothing else).
4. Env vars: `RETURNS_BUCKET=souqy-returns`, `RETURN_WINDOW_DAYS=14`, `REFUND_MODE=mock` (real gateway: implement `backend/src/refund.js`).
5. Lambda `souqy-order-worker`: no change in setup, it now also emails `return.refunded`.

### Not built yet in phase 2 (do after the buyer part works)
- **Customer-service chat**: the WebSocket API Gateway + Lambda + DynamoDB table exist in `lambda/chat/`, and the team side is `#/admin/support` (see above). What is still yours to do: deploy the stack, paste `ChatWebSocketUrl` into `config.js`, create the `support-team` group if you want a role that is not `admins`/`returns-team`, and add your staff users to it.
- **Step Functions for returns**: the DB state machine above is the logic; Step Functions would add timeouts (e.g. buyer never ships the item in 7 days) and visible execution history. Good second pass once the flow works.
- Real refund call (needs your gateway account), Rekognition moderation on images, merchant payouts.

## Tests
`bash tests/run-chat.sh` runs `tests/chat.test.mjs`: the real chat Lambda against a local DynamoDB stand-in and a local stand-in for the WebSocket management API (`tests/fake-aws.mjs`). It installs `lambda/chat`'s own dependencies the first time. 75 checks: buyer message stored + acked + previewed to staff, conversation list, history, opening a thread, staff reply reaching the buyer, every refusal (buyer vs staff, buyer vs another buyer's thread), the buyer widget's unchanged wire format, `MAX_MESSAGE`, the message TTL, expired rows and `$disconnect` cleanup. No AWS account needed; real Cognito verification, API Gateway routing and DynamoDB TTL deletion are NOT exercised. `tests/chat-widget.test.html` is the browser half — open it in a browser and it plays the server's frames at `chat.js` to check the history merge (25 checks).

`bash tests/run-local.sh` starts a real MySQL 8 server (set `MYSQL_HOME` to an unpacked MySQL 8.0 generic binary tarball, or have `mysqld` in PATH), loads `db/schema.sql` (twice, it must be re-runnable) and `db/seed.sql`, starts the real backend with `AUTH_MODE=dev` and runs `tests/phase2.test.mjs` (66 checks: roles, review flow, returns, ban, no double restock/refund) and `tests/buyer.test.mjs` (catalog, search, cart to order transaction, stock reservation, payment webhook idempotency, order expiry). The cart uses `tests/fake-dynamo.mjs`, an in-memory stand-in, not real DynamoDB. It does not touch AWS: S3 uploads/copies, Cognito group changes, real DynamoDB, SQS and the real gateway are NOT exercised.

## MySQL notes
- Needs MySQL 8.0.16+ (CHECK constraints, `DEFAULT (JSON_ARRAY())` needs 8.0.13+). RDS MySQL 8.0 is fine.
- Env: `DB_HOST`, `DB_PORT` (3306), `DB_USER` (souqy), `DB_PASSWORD`, `DB_NAME` (souqy). `DB_SSL=true` turns on TLS (RDS accepts it without extra files here).
- Search is `LIKE '%text%'` (case-insensitive with the utf8mb4_unicode_ci collation). The Postgres trigram index is gone; fine for a few thousand products, use OpenSearch or a FULLTEXT index later.
- Postgres partial unique indexes became generated columns (`merchant_applications.pending_user_id`, `returns.active_item_id`) with a UNIQUE index.
- `returns.photo_keys` is a JSON column. All times are UTC.

## Not done yet (next steps)
- **Needs your AWS account:** deploy the updated `lambda/chat` (SAM, or replace `index.mjs` in the console and add `MESSAGE_TTL_HOURS`), paste its `ChatWebSocketUrl` into `config.js`, create the S3 buckets/prefixes and CORS rules, set the ECS env vars, create the Cognito groups `merchants`, `admins`, `returns-team`, and implement the real gateway call in `backend/src/refund.js` (it is a stub; `REFUND_MODE=mock` logs instead).
- `ENABLE_MOCK_PAY=true` is for learning only: with it off, `POST /api/orders` still returns a `paymentUrl`, so a real gateway has to be wired before you take money.
- Not built: coupons, shipping cost, seller payouts, Rekognition moderation, Step Functions for return timeouts, CloudFront signed URLs. Search is `LIKE` (OpenSearch later). SQS is used only for invoices.
- After the Console pass: Terraform + GitHub Actions pipeline.

import express from "express";
import cors from "cors";
import crypto from "node:crypto";
import { randomUUID } from "node:crypto";
import { GetCommand, PutCommand, DeleteCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { cfg } from "./config.js";
import { pool, q, asJson } from "./db.js";
import { ddb, s3, publishOrderEvent, imageUrl } from "./aws.js";
import { authenticate, requireUser, requireMerchant } from "./auth.js";
import { router as phase2 } from "./phase2.js";
import { rateLimit } from "./ratelimit.js";

const app = express();
app.set("trust proxy", true); // behind the ALB
app.use(cors({ origin: cfg.corsOrigin }));
// Keep the raw body: the webhook signature is computed over the exact bytes
app.use(express.json({ limit: "200kb", verify: (req, _res, buf) => { req.rawBody = buf; } }));
app.use(rateLimit({ max: 200 }));
app.use(authenticate);

// The merchant may only reference keys inside their own private prefix (pending/<their id>/...)
const ownKey = (req, k) => (k && String(k).startsWith(`pending/${req.user.id}/`) ? String(k) : null);
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);
const toProduct = (r) => ({
  id: r.id, title: r.title, description: r.description, category: r.category_name,
  merchant: r.merchant_name, price: r.price_cents / 100,
  oldPrice: r.old_price_cents ? r.old_price_cents / 100 : null,
  discount: r.old_price_cents && r.old_price_cents > r.price_cents
    ? Math.round((1 - r.price_cents / r.old_price_cents) * 100) : 0,
  stock: r.stock, image: imageUrl(r.image_key), active: !!r.active,
});
const PRODUCT_SQL = `SELECT p.*, c.name AS category_name FROM products p LEFT JOIN categories c ON c.id = p.category_id`;

// ---------- health (ALB target group health check) ----------
app.get("/health", (_req, res) => res.json({ ok: true }));

// ---------- catalog (RDS) ----------
app.get("/api/categories", wrap(async (_req, res) => {
  res.json((await q("SELECT id, name, slug, icon FROM categories ORDER BY id")).rows);
}));

app.get("/api/products", wrap(async (req, res) => {
  const { q: text, category, sort, page = 1 } = req.query;
  const where = ["p.active = TRUE", "p.status = 'approved'"]; const params = [];
  // MySQL's default collation is case-insensitive, so LIKE behaves like ILIKE did
  if (text) { params.push(`%${String(text).replace(/[\\%_]/g, "\\$&")}%`); where.push(`p.title LIKE ?`); }
  if (category) { params.push(String(category)); where.push(`c.slug = ?`); }
  const order = { price_asc: "p.price_cents ASC", price_desc: "p.price_cents DESC", new: "p.created_at DESC" }[sort] || "p.id ASC";
  const limit = 24, offset = (Math.max(1, Number(page)) - 1) * limit;
  const rows = await q(`${PRODUCT_SQL} WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT ${limit} OFFSET ${offset}`, params);
  res.json(rows.rows.map(toProduct));
}));

app.get("/api/products/:id", wrap(async (req, res) => {
  const r = await q(`${PRODUCT_SQL} WHERE p.id = ? AND p.active AND p.status = 'approved'`, [req.params.id]);
  if (!r.rows[0]) return res.status(404).json({ error: "not found" });
  res.json(toProduct(r.rows[0]));
}));

// ---------- reviews (DynamoDB: pk = product id, sk = user id) ----------
app.get("/api/products/:id/reviews", wrap(async (req, res) => {
  const out = await ddb.send(new QueryCommand({
    TableName: cfg.reviewsTable, KeyConditionExpression: "productId = :p",
    ExpressionAttributeValues: { ":p": String(req.params.id) }, Limit: 50, ScanIndexForward: false,
  }));
  const items = out.Items || [];
  const avg = items.length ? items.reduce((s, i) => s + i.rating, 0) / items.length : 0;
  res.json({ average: Math.round(avg * 10) / 10, count: items.length, items });
}));

app.post("/api/products/:id/reviews", requireUser, wrap(async (req, res) => {
  const rating = Number(req.body.rating);
  if (!(rating >= 1 && rating <= 5)) return res.status(400).json({ error: "rating 1-5" });
  // Only buyers can review: the user must have a paid order containing this product
  const bought = await q(
    `SELECT 1 FROM orders o JOIN order_items i ON i.order_id = o.id
     WHERE o.user_id = ? AND o.status = 'paid' AND i.product_id = ? LIMIT 1`, [req.user.id, req.params.id]);
  if (!bought.rowCount) return res.status(403).json({ error: "only buyers can review" });
  await ddb.send(new PutCommand({ TableName: cfg.reviewsTable, Item: {
    productId: String(req.params.id), userId: req.user.id, userName: req.user.name || req.user.email,
    rating, comment: String(req.body.comment || "").slice(0, 500), createdAt: new Date().toISOString(),
  }}));
  res.status(201).json({ ok: true });
}));

// ---------- cart (DynamoDB: one item per user, stores only product id + qty) ----------
app.get("/api/cart", requireUser, wrap(async (req, res) => {
  const c = await ddb.send(new GetCommand({ TableName: cfg.cartTable, Key: { userId: req.user.id } }));
  const lines = c.Item?.items || [];
  if (!lines.length) return res.json({ items: [], total: 0 });
  // Price and stock always come from RDS, never from the cart
  const r = await q(`${PRODUCT_SQL} WHERE p.id IN (?) AND p.active AND p.status = 'approved'`, [lines.map((l) => Number(l.productId))]);
  const byId = new Map(r.rows.map((p) => [p.id, toProduct(p)]));
  const items = lines.filter((l) => byId.has(l.productId)).map((l) => ({ ...byId.get(l.productId), qty: l.qty }));
  res.json({ items, total: items.reduce((s, i) => s + i.price * i.qty, 0) });
}));

app.put("/api/cart", requireUser, wrap(async (req, res) => {
  const items = (req.body.items || []).slice(0, 50)
    .map((i) => ({ productId: Number(i.productId), qty: Math.min(99, Math.max(1, Number(i.qty))) }))
    .filter((i) => Number.isInteger(i.productId) && Number.isInteger(i.qty));
  await ddb.send(new PutCommand({ TableName: cfg.cartTable, Item: {
    userId: req.user.id, items, updatedAt: new Date().toISOString(),
    ttl: Math.floor(Date.now() / 1000) + 30 * 86400, // DynamoDB TTL cleans old carts
  }}));
  res.json({ ok: true });
}));

// ---------- orders (RDS transaction) ----------
// Stock is reserved HERE (not on add-to-cart) with an atomic conditional UPDATE.
app.post("/api/orders", requireUser, wrap(async (req, res) => {
  const { address, phone } = req.body;
  if (!address || !phone) return res.status(400).json({ error: "address and phone required" });
  const cart = await ddb.send(new GetCommand({ TableName: cfg.cartTable, Key: { userId: req.user.id } }));
  const lines = cart.Item?.items || [];
  if (!lines.length) return res.status(400).json({ error: "cart is empty" });

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    let total = 0; const done = [];
    for (const l of lines.sort((a, b) => a.productId - b.productId)) { // fixed order avoids deadlocks
      const u = await client.query(
        `UPDATE products SET stock = stock - ? WHERE id = ? AND active AND status = 'approved' AND stock >= ?`, [l.qty, l.productId, l.qty]);
      if (!u.rowCount) { await client.query("ROLLBACK"); return res.status(409).json({ error: "out of stock", productId: l.productId }); }
      const pr = (await client.query(`SELECT id, merchant_id, title, price_cents FROM products WHERE id = ?`, [l.productId])).rows[0];
      total += pr.price_cents * l.qty; done.push({ ...pr, qty: l.qty });
    }
    const o = await client.query(
      `INSERT INTO orders (user_id, user_email, total_cents, address, phone, expires_at)
       VALUES (?,?,?,?,?, DATE_ADD(NOW(3), INTERVAL ? MINUTE))`,
      [req.user.id, req.user.email, total, address, phone, Number(cfg.reservationMinutes)]);
    const orderId = o.insertId;
    const expiresAt = (await client.query(`SELECT expires_at FROM orders WHERE id = ?`, [orderId])).rows[0].expires_at;
    for (const d of done) await client.query(
      `INSERT INTO order_items (order_id, product_id, merchant_id, title, unit_price_cents, qty) VALUES (?,?,?,?,?,?)`,
      [orderId, d.id, d.merchant_id, d.title, d.price_cents, d.qty]);
    await client.query("COMMIT");
    await ddb.send(new DeleteCommand({ TableName: cfg.cartTable, Key: { userId: req.user.id } }));
    // A real gateway (Paymob / Fawry) would be called here to create the payment session.
    // The mock gateway just gives the frontend a URL to simulate paying.
    res.status(201).json({
      orderId, total: total / 100, expiresAt,
      paymentUrl: `/pay-mock.html?order=${orderId}&amount=${total / 100}`,
    });
  } catch (e) { await client.query("ROLLBACK").catch(() => {}); throw e; }
  finally { client.release(); }
}));

app.get("/api/orders", requireUser, wrap(async (req, res) => {
  const r = await q(
    `SELECT o.id, o.status, o.total_cents, o.created_at, o.expires_at, o.paid_at,
            JSON_ARRAYAGG(JSON_OBJECT('id', i.id, 'title', i.title, 'qty', i.qty, 'price', i.unit_price_cents / 100.0)) AS items
     FROM orders o JOIN order_items i ON i.order_id = o.id
     WHERE o.user_id = ? GROUP BY o.id ORDER BY o.id DESC LIMIT 50`, [req.user.id]);
  res.json(r.rows.map((o) => ({ ...o, items: asJson(o.items), total: o.total_cents / 100 })));
}));

// ---------- payment webhook ----------
// The gateway calls this (server to server). The browser is never trusted to say "paid".
// Body: { eventId, orderId, status: "paid" | "failed" }  Header: x-signature = HMAC-SHA256(rawBody, secret)
app.post("/api/webhooks/payment", wrap(async (req, res) => {
  const sig = String(req.headers["x-signature"] || "");
  const expected = crypto.createHmac("sha256", cfg.webhookSecret).update(req.rawBody || "").digest("hex");
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected)))
    return res.status(401).json({ error: "bad signature" });
  const { eventId, orderId, status } = req.body;
  if (!eventId || !orderId || !["paid", "failed"].includes(status)) return res.status(400).json({ error: "bad payload" });

  const client = await pool.connect();
  let order = null;
  try {
    await client.query("BEGIN");
    // Idempotency: the same event delivered twice is processed once
    try {
      await client.query(`INSERT INTO payment_events (event_id, order_id, status) VALUES (?,?,?)`, [eventId, orderId, status]);
    } catch (e) {
      if (e.code === "ER_DUP_ENTRY") { await client.query("COMMIT"); return res.json({ ok: true, duplicate: true }); }
      throw e;
    }
    const o = await client.query(`SELECT * FROM orders WHERE id = ? FOR UPDATE`, [orderId]);
    if (!o.rowCount) { await client.query("ROLLBACK"); return res.status(404).json({ error: "order not found" }); }
    if (o.rows[0].status === "pending") {
      if (status === "paid") {
        await client.query(`UPDATE orders SET status='paid', paid_at=NOW(3) WHERE id=?`, [orderId]);
        order = o.rows[0];
      } else {
        await client.query(`UPDATE orders SET status='cancelled' WHERE id=?`, [orderId]);
        await client.query(`UPDATE products p JOIN order_items i ON i.product_id=p.id SET p.stock = p.stock + i.qty WHERE i.order_id=?`, [orderId]);
      }
    }
    await client.query("COMMIT");
  } catch (e) { await client.query("ROLLBACK").catch(() => {}); throw e; }
  finally { client.release(); }
  // After commit: ask the Lambda worker (via SQS) to send the invoice email
  if (order) await publishOrderEvent("order.paid", { orderId: order.id, email: order.user_email, total: order.total_cents / 100 });
  res.json({ ok: true });
}));

// LEARNING ONLY: simulates the gateway calling the webhook. Enable with ENABLE_MOCK_PAY=true, never in real production.
if (process.env.ENABLE_MOCK_PAY === "true") {
  app.post("/api/dev/mock-pay", wrap(async (req, res) => {
    const body = JSON.stringify({ eventId: `mock-${req.body.orderId}-${req.body.status}`, orderId: Number(req.body.orderId), status: req.body.status });
    const sig = crypto.createHmac("sha256", cfg.webhookSecret).update(body).digest("hex");
    const r = await fetch(`http://127.0.0.1:${cfg.port}/api/webhooks/payment`, { method: "POST", headers: { "Content-Type": "application/json", "x-signature": sig }, body });
    res.status(r.status).json(await r.json());
  }));
}

// Release stock of unpaid orders that passed their deadline (runs inside the container every minute)
setInterval(async () => {
  try {
    const due = await q(`SELECT id FROM orders WHERE status='pending' AND expires_at < NOW(3)`);
    const released = [];
    for (const { id } of due.rows) {
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        // The status guard makes the release happen once even if two containers run this job
        const u = await c.query(`UPDATE orders SET status='cancelled' WHERE id=? AND status='pending'`, [id]);
        if (u.rowCount) { await c.query(`UPDATE products p JOIN order_items i ON i.product_id=p.id SET p.stock = p.stock + i.qty WHERE i.order_id=?`, [id]); released.push(id); }
        await c.query("COMMIT");
      } catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; } finally { c.release(); }
    }
    if (released.length) console.log("expired orders released:", released);
  } catch (e) { console.error("expiry job", e.message); }
}, Number(process.env.EXPIRY_JOB_MS || 60000)).unref();

// ---------- merchant / admin / returns: see phase2.js (merchant product list + upload-url live there) ----------
app.use("/api", phase2);

app.post("/api/merchant/products", requireMerchant, wrap(async (req, res) => {
  const b = req.body;
  if (!b.title || !(b.price > 0)) return res.status(400).json({ error: "title and price required" });
  const r = await q(
    `INSERT INTO products (merchant_id, merchant_name, category_id, title, description, price_cents, old_price_cents, stock, pending_image_key, status, active)
     VALUES (?,?,?,?,?,?,?,?,?,'pending',FALSE)`,   // never visible to buyers until an admin approves
    [req.user.id, req.merchant.storeName, b.categoryId || null, String(b.title).slice(0, 200), String(b.description || "").slice(0, 4000),
     Math.round(b.price * 100), b.oldPrice ? Math.round(b.oldPrice * 100) : null, Math.max(0, Number(b.stock) || 0), ownKey(req, b.imageKey)]);
  res.status(201).json({ id: r.insertId, status: "pending" });
}));

app.put("/api/merchant/products/:id", requireMerchant, wrap(async (req, res) => {
  const b = req.body;
  // Changing title, description or image needs a new review (otherwise approve-then-swap would bypass it). Price and stock do not.
  const needsReview = b.title != null || b.description != null || b.imageKey != null;
  const r = await q(
    `UPDATE products SET title=COALESCE(?,title), description=COALESCE(?,description),
       price_cents=COALESCE(?,price_cents), stock=COALESCE(?,stock), active=COALESCE(?,active),
       pending_image_key=COALESCE(?,pending_image_key),
       status = CASE WHEN ? THEN 'pending' ELSE status END,
       review_comment = CASE WHEN ? THEN NULL ELSE review_comment END
     WHERE id=? AND merchant_id=?`,   // merchant can only touch their own products
    [b.title ?? null, b.description ?? null,
     b.price ? Math.round(b.price * 100) : null, b.stock ?? null, b.active ?? null, ownKey(req, b.imageKey),
     needsReview ? 1 : 0, needsReview ? 1 : 0, req.params.id, req.user.id]);
  if (!r.rowCount) return res.status(404).json({ error: "not found" });
  const st = (await q(`SELECT status FROM products WHERE id=?`, [req.params.id])).rows[0];
  res.json({ ok: true, status: st.status });
}));

app.get("/api/merchant/orders", requireMerchant, wrap(async (req, res) => {
  const r = await q(
    `SELECT o.id, o.status, o.created_at, o.address, i.title, i.qty, i.unit_price_cents / 100.0 AS price
     FROM order_items i JOIN orders o ON o.id = i.order_id
     WHERE i.merchant_id = ? AND o.status = 'paid' ORDER BY o.id DESC LIMIT 100`, [req.user.id]);
  res.json(r.rows);
}));

app.use((err, _req, res, _next) => { console.error(err); res.status(500).json({ error: "server error" }); });
app.listen(cfg.port, () => console.log(`souqy backend on :${cfg.port} (auth=${cfg.authMode})`));

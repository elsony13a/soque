// Phase 2: merchant approval, product review (admin), returns. Mounted from server.js.
import { Router } from "express";
import { randomUUID } from "node:crypto";
import { cfg } from "./config.js";
import { pool, q, asJson } from "./db.js";
import { presignedUpload, presignedGet, publishImage, setCognitoGroup, imageUrl, publishOrderEvent, startReturnsExecution, sendReviewDecision, sendPickupDecision } from "./aws.js";
import { requireUser, requireMerchant, requireAdmin, requireReturnsTeam, GROUPS } from "./auth.js";
import { refundViaGateway } from "./refund.js";

const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);
const IMG = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const MAX_IMG = 5 * 1024 * 1024;
const text = (v, n) => String(v ?? "").trim().slice(0, n);
export const router = Router();

// ---------------- merchant application ----------------
// A user can NOT make themselves a merchant. They apply; an admin approves; only then the Cognito group is added.
router.post("/merchant/apply", requireUser, wrap(async (req, res) => {
  if (req.user.groups.includes(GROUPS.merchant)) return res.status(409).json({ error: "already a merchant" });
  const b = req.body;
  const storeName = text(b.storeName, 80), info = text(b.businessInfo, 1000), reg = text(b.commercialReg, 60);
  if (!storeName || !info || !reg) return res.status(400).json({ error: "storeName, businessInfo and commercialReg are required" });
  try {
    const r = await q(`INSERT INTO merchant_applications (user_id, username, email, store_name, business_info, commercial_reg)
      VALUES (?,?,?,?,?,?)`, [req.user.id, req.user.username, req.user.email, storeName, info, reg]);
    res.status(201).json({ id: r.insertId, status: "pending" });
  } catch (e) {
    if (e.code === "ER_DUP_ENTRY") return res.status(409).json({ error: "you already have a pending application" });
    throw e;
  }
}));

router.get("/merchant/application", requireUser, wrap(async (req, res) => {
  const r = await q(`SELECT id, store_name, status, review_comment, created_at, reviewed_at FROM merchant_applications
                     WHERE user_id = ? ORDER BY id DESC LIMIT 1`, [req.user.id]);
  res.json(r.rows[0] || null);
}));

router.get("/admin/merchant-applications", requireAdmin, wrap(async (req, res) => {
  const status = ["pending", "approved", "rejected"].includes(req.query.status) ? req.query.status : "pending";
  res.json((await q(`SELECT id, user_id, username, email, store_name, business_info, commercial_reg, status, review_comment, reviewed_by, created_at, reviewed_at FROM merchant_applications WHERE status = ? ORDER BY id LIMIT 100`, [status])).rows);
}));

router.post("/admin/merchant-applications/:id/review", requireAdmin, wrap(async (req, res) => {
  const { decision } = req.body; const comment = text(req.body.comment, 500);
  if (!["approve", "reject"].includes(decision)) return res.status(400).json({ error: "decision: approve | reject" });
  if (decision === "reject" && !comment) return res.status(400).json({ error: "a comment is required when rejecting" });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const a = await client.query(`SELECT * FROM merchant_applications WHERE id=? AND status='pending' FOR UPDATE`, [req.params.id]);
    if (!a.rowCount) { await client.query("ROLLBACK"); return res.status(404).json({ error: "no pending application with this id" }); }
    const app = a.rows[0];
    await client.query(`UPDATE merchant_applications SET status=?, review_comment=?, reviewed_by=?, reviewed_at=NOW(3) WHERE id=?`,
      [decision === "approve" ? "approved" : "rejected", comment || null, req.user.id, req.params.id]);
    if (decision === "approve") {
      await client.query(`INSERT INTO merchants (user_id, store_name) VALUES (?,?)
        ON DUPLICATE KEY UPDATE store_name = VALUES(store_name)`, [app.user_id, app.store_name]);
      await setCognitoGroup(app.username, GROUPS.merchant, true); // if this throws, the whole transaction rolls back
    }
    await client.query("COMMIT");
    res.json({ ok: true, note: decision === "approve" ? "the user must log out and in again to get the merchant role in the token" : undefined });
  } catch (e) { await client.query("ROLLBACK").catch(() => {}); throw e; }
  finally { client.release(); }
}));

router.post("/admin/merchants/:userId/ban", requireAdmin, wrap(async (req, res) => {
  const reason = text(req.body.reason, 500); const ban = req.body.banned !== false;
  if (ban && !reason) return res.status(400).json({ error: "reason required" });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const m = await client.query(`UPDATE merchants SET banned=?, ban_reason=? WHERE user_id=?`, [ban, ban ? reason : null, req.params.userId]);
    if (!m.rowCount) { await client.query("ROLLBACK"); return res.status(404).json({ error: "merchant not found" }); }
    // Banning hides every product of this merchant at once. Unbanning only brings back the approved ones.
    if (ban) await client.query(`UPDATE products SET active=FALSE WHERE merchant_id=?`, [req.params.userId]);
    else await client.query(`UPDATE products SET active=TRUE WHERE merchant_id=? AND status='approved'`, [req.params.userId]);
    await client.query("COMMIT");
    res.json({ ok: true, banned: ban });
  } catch (e) { await client.query("ROLLBACK").catch(() => {}); throw e; }
  finally { client.release(); }
}));

router.get("/admin/merchants", requireAdmin, wrap(async (_req, res) => {
  res.json((await q(`SELECT m.*, (SELECT count(*) FROM products p WHERE p.merchant_id = m.user_id) AS products FROM merchants m ORDER BY approved_at DESC LIMIT 200`)).rows);
}));

// ---------------- product images: presigned POST to a PRIVATE prefix ----------------
router.post("/merchant/upload-url", requireMerchant, wrap(async (req, res) => {
  if (!cfg.mediaBucket) return res.status(501).json({ error: "MEDIA_BUCKET not configured" });
  const type = String(req.body.contentType || "");
  if (!IMG[type]) return res.status(400).json({ error: "jpeg/png/webp only" });
  const key = `pending/${req.user.id}/${randomUUID()}.${IMG[type]}`;      // NOT served by CloudFront
  const post = await presignedUpload(cfg.mediaBucket, key, type, MAX_IMG);  // S3 enforces size and type
  res.json({ url: post.url, fields: post.fields, key });
}));

// Merchant sees their own products with status and the admin's comment. Pending images are shown with a short private link.
router.get("/merchant/products", requireMerchant, wrap(async (req, res) => {
  const r = await q(`SELECT p.*, c.name AS category_name FROM products p LEFT JOIN categories c ON c.id=p.category_id WHERE p.merchant_id=? ORDER BY p.id DESC`, [req.user.id]);
  res.json(await Promise.all(r.rows.map(async (p) => ({
    id: p.id, title: p.title, price: p.price_cents / 100, stock: p.stock, status: p.status, reviewComment: p.review_comment, active: !!p.active,
    image: p.image_key ? imageUrl(p.image_key) : p.pending_image_key && cfg.mediaBucket ? await presignedGet(cfg.mediaBucket, p.pending_image_key) : null,
  }))));
}));

// ---------------- admin: product review ----------------
router.get("/admin/products", requireAdmin, wrap(async (req, res) => {
  const status = ["pending", "approved", "rejected"].includes(req.query.status) ? req.query.status : "pending";
  const r = await q(`SELECT p.*, c.name AS category_name FROM products p LEFT JOIN categories c ON c.id=p.category_id WHERE p.status=? ORDER BY p.id LIMIT 100`, [status]);
  res.json(await Promise.all(r.rows.map(async (p) => ({
    id: p.id, title: p.title, description: p.description, category: p.category_name, merchantId: p.merchant_id, merchant: p.merchant_name,
    price: p.price_cents / 100, stock: p.stock, status: p.status, reviewComment: p.review_comment,
    image: p.pending_image_key && cfg.mediaBucket ? await presignedGet(cfg.mediaBucket, p.pending_image_key) : imageUrl(p.image_key),
  }))));
}));

router.post("/admin/products/:id/review", requireAdmin, wrap(async (req, res) => {
  const { decision } = req.body; const comment = text(req.body.comment, 500);
  if (!["approve", "reject"].includes(decision)) return res.status(400).json({ error: "decision: approve | reject" });
  if (decision === "reject" && !comment) return res.status(400).json({ error: "a comment is required when rejecting" });
  const cur = await q(`SELECT id, merchant_id, status, pending_image_key FROM products WHERE id=?`, [req.params.id]);
  const p = cur.rows[0];
  if (!p) return res.status(404).json({ error: "not found" });
  if (p.status !== "pending") return res.status(409).json({ error: `product is already ${p.status}` });
  if (decision === "approve") {
    let newKey = null;
    if (p.pending_image_key && cfg.mediaBucket) {          // move the image to the public prefix BEFORE flipping the status
      newKey = `products/${p.merchant_id}/${p.pending_image_key.split("/").pop()}`;
      await publishImage(cfg.mediaBucket, p.pending_image_key, newKey);
    }
    const ok = await q(`UPDATE products SET status='approved', active=TRUE, image_key=COALESCE(?,image_key), pending_image_key=NULL,
       review_comment=?, reviewed_by=?, reviewed_at=NOW(3)
       WHERE id=? AND status='pending' AND NOT EXISTS (SELECT 1 FROM merchants m WHERE m.user_id = products.merchant_id AND m.banned)`,
       [newKey, comment || null, req.user.id, p.id]);
    if (!ok.rowCount) return res.status(409).json({ error: "product changed or the merchant is banned" });
  } else {
    await q(`UPDATE products SET status='rejected', review_comment=?, reviewed_by=?, reviewed_at=NOW(3) WHERE id=? AND status='pending'`, [comment, req.user.id, p.id]);
  }
  res.json({ ok: true });
}));

// ---------------- returns: buyer ----------------
router.post("/returns", requireUser, wrap(async (req, res) => {
  const orderItemId = Number(req.body.orderItemId); const reason = text(req.body.reason, 1000);
  const photos = Math.min(5, Math.max(0, Number(req.body.photoCount) || 0));
  const types = Array.isArray(req.body.photoTypes) ? req.body.photoTypes : [];
  if (!Number.isInteger(orderItemId) || !reason) return res.status(400).json({ error: "orderItemId and reason required" });
  // Server decides eligibility: own order, paid, inside the return window. The browser decides nothing.
  const it = await q(`SELECT i.id, i.order_id, i.product_id, i.merchant_id, i.qty, i.unit_price_cents, o.status, o.paid_at, o.user_id
     FROM order_items i JOIN orders o ON o.id = i.order_id WHERE i.id = ?`, [orderItemId]);
  const i = it.rows[0];
  if (!i || i.user_id !== req.user.id) return res.status(404).json({ error: "order item not found" });
  if (i.status !== "paid") return res.status(409).json({ error: "only paid orders can be returned" });
  if (Date.now() - new Date(i.paid_at).getTime() > cfg.returnWindowDays * 86400000) return res.status(409).json({ error: `return window (${cfg.returnWindowDays} days) has passed` });
  let id;
  try {
    const r = await q(`INSERT INTO returns (order_id, order_item_id, user_id, merchant_id, product_id, qty, reason, refund_cents, refund_key)
       VALUES (?,?,?,?,?,?,?,?,'tmp')`, [i.order_id, i.id, req.user.id, i.merchant_id, i.product_id, i.qty, reason, i.unit_price_cents * i.qty]);
    id = r.insertId;
    await q(`UPDATE returns SET refund_key = ? WHERE id = ?`, [`refund-return-${id}`, id]); // one key per return, forever
  } catch (e) { if (e.code === "ER_DUP_ENTRY") return res.status(409).json({ error: "this item already has a return request" }); throw e; }
  // Photos go straight to the separate RETURNS bucket with presigned POST (size/type enforced by S3)
  const uploads = [];
  if (photos && cfg.returnsBucket) for (let n = 0; n < photos; n++) {
    const type = IMG[types[n]] ? types[n] : "image/jpeg";
    const key = `returns/${id}/${randomUUID()}.${IMG[type]}`;
    const post = await presignedUpload(cfg.returnsBucket, key, type, MAX_IMG);
    uploads.push({ key, url: post.url, fields: post.fields });
  }
  // Slice 2: the returns workflow starts here. The MySQL row above is the source of truth
  // for the page; the execution only moves the return through its later steps, so a
  // failure to start it is logged and never turns a created return into an error. The
  // execution ARN is recorded in DynamoDB by startReturnsExecution, no schema change needed.
  await startReturnsExecution({ returnId: id, orderId: i.order_id, amountCents: i.unit_price_cents * i.qty });
  res.status(201).json({ id, status: "requested", uploads });
}));

// After the browser uploaded, it confirms the keys. We only accept keys under this return's own prefix.
router.post("/returns/:id/photos", requireUser, wrap(async (req, res) => {
  const keys = (req.body.keys || []).map(String).filter((k) => k.startsWith(`returns/${req.params.id}/`)).slice(0, 5);
  const r = await q(`UPDATE returns SET photo_keys=?, updated_at=NOW(3) WHERE id=? AND user_id=? AND status='requested'`, [JSON.stringify(keys), req.params.id, req.user.id]);
  if (!r.rowCount) return res.status(404).json({ error: "not found or no longer editable" });
  res.json({ ok: true, count: keys.length });
}));

router.get("/returns", requireUser, wrap(async (req, res) => {
  const r = await q(`SELECT r.id, r.order_id, r.status, r.reason, r.team_note, r.refund_cents, r.created_at, i.title FROM returns r JOIN order_items i ON i.id=r.order_item_id
     WHERE r.user_id=? ORDER BY r.id DESC LIMIT 50`, [req.user.id]);
  res.json(r.rows.map((x) => ({ ...x, refund: x.refund_cents / 100 })));
}));

// ---------------- returns: merchant input (they can comment, they do not decide) ----------------
router.get("/merchant/returns", requireMerchant, wrap(async (req, res) => {
  const r = await q(`SELECT r.id, r.order_id, r.status, r.reason, r.merchant_note, r.resellable, r.refund_ref, r.created_at, i.title, r.qty FROM returns r JOIN order_items i ON i.id=r.order_item_id
     WHERE r.merchant_id=? ORDER BY r.id DESC LIMIT 100`, [req.user.id]);
  res.json(r.rows);
}));
router.put("/merchant/returns/:id/note", requireMerchant, wrap(async (req, res) => {
  const r = await q(`UPDATE returns SET merchant_note=?, updated_at=NOW(3) WHERE id=? AND merchant_id=? AND status IN ('requested','approved')`,
    [text(req.body.note, 1000), req.params.id, req.user.id]);
  if (!r.rowCount) return res.status(404).json({ error: "not found" });
  res.json({ ok: true });
}));

// The seller confirms the returned item reached them, and says whether it can be sold again.
// Only the seller who owns the return: a different seller gets 403, never a silent no-op.
router.post("/merchant/returns/:id/received", requireMerchant, wrap(async (req, res) => {
  if (typeof req.body.resellable !== "boolean") return res.status(400).json({ error: "resellable: true | false" });
  const own = (await q(`SELECT id, merchant_id, status FROM returns WHERE id=?`, [req.params.id])).rows[0];
  if (!own) return res.status(404).json({ error: "not found" });
  if (own.merchant_id !== req.user.id) return res.status(403).json({ error: "this return belongs to another seller" });
  const done = await markReturnReceived(Number(req.params.id), {
    resellable: req.body.resellable, note: text(req.body.note, 500), by: "merchant",
  });
  // Already closed: the team got there first, or the refund already ran. The seller needs to
  // know that, not an error to decode.
  if (!done) {
    const now = (await q(`SELECT status FROM returns WHERE id=?`, [req.params.id])).rows[0];
    return res.json({ ok: true, alreadyClosed: true, status: (now && now.status) || own.status });
  }
  res.json(done);
}));

// ---------------- returns: review team ----------------
router.get("/team/returns", requireReturnsTeam, wrap(async (req, res) => {
  const allowed = ["requested", "approved", "rejected", "refund_pending", "refunded", "refund_failed"];
  const status = allowed.includes(req.query.status) ? req.query.status : "requested";
  const r = await q(`SELECT r.id, r.order_id, r.order_item_id, r.user_id, r.merchant_id, r.product_id, r.qty, r.reason, r.photo_keys, r.status, r.team_note, r.merchant_note, r.resellable, r.refund_cents, r.refund_key, r.refund_ref, r.created_at, r.updated_at, i.title FROM returns r JOIN order_items i ON i.id=r.order_item_id WHERE r.status=? ORDER BY r.id LIMIT 100`, [status]);
  res.json(await Promise.all(r.rows.map(async (x) => ({
    ...x, photo_keys: asJson(x.photo_keys), refund: x.refund_cents / 100,
    photos: cfg.returnsBucket ? await Promise.all(asJson(x.photo_keys).map((k) => presignedGet(cfg.returnsBucket, k))) : [],
  }))));
}));

// Step 1: approve or reject the request. Approved = the buyer ships the item back.
router.post("/team/returns/:id/decision", requireReturnsTeam, wrap(async (req, res) => {
  const { decision } = req.body; const note = text(req.body.note, 500);
  if (!["approve", "reject"].includes(decision)) return res.status(400).json({ error: "decision: approve | reject" });
  if (decision === "reject" && !note) return res.status(400).json({ error: "a note is required when rejecting" });
  const r = await q(`UPDATE returns SET status=?, team_note=?, updated_at=NOW(3) WHERE id=? AND status='requested'`,
    [decision === "approve" ? "approved" : "rejected", note || null, req.params.id]);
  if (!r.rowCount) return res.status(409).json({ error: "return is not in 'requested' state" });
  // Slice 2: wake the workflow. The status above is already written, so a missing token
  // (execution timed out, never started, or already decided) is logged, not returned.
  try {
    await sendReviewDecision(Number(req.params.id), decision === "approve" ? "approved" : "rejected", note);
  } catch (e) { console.error("[workflow] sendTaskSuccess failed", req.params.id, e.name, e.message); }
  res.json({ ok: true });
}));

// Step 2: the item arrived and was inspected. Restock ONLY if resellable. Then refund.
// The item is back. One transition, one guard, two callers: the seller from the seller centre,
// or the review team from the queue. Whoever gets here first moves the return to
// refund_pending, restocks when the item is resellable, and answers the workflow's pickup
// token. The second caller finds status != 'approved' and changes nothing, so the stock can
// never be added twice.
async function markReturnReceived(id, { resellable, note, by }) {
  const noteColumn = by === "merchant" ? "merchant_note" : "team_note";
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const r = await client.query(`UPDATE returns SET status='refund_pending', resellable=?, ${noteColumn}=COALESCE(?,${noteColumn}), updated_at=NOW(3)
       WHERE id=? AND status='approved'`, [resellable, note || null, id]);
    if (!r.rowCount) { await client.query("ROLLBACK"); return null; }
    const ret = (await client.query(`SELECT product_id, qty FROM returns WHERE id=?`, [id])).rows[0];
    if (resellable) await client.query(`UPDATE products SET stock = stock + ? WHERE id = ?`, [ret.qty, ret.product_id]);
    await client.query("COMMIT");
  } catch (e) { await client.query("ROLLBACK").catch(() => {}); throw e; }
  finally { client.release(); }
  // The workflow's WaitForPickup is holding a token for this return; answering it lets the
  // execution continue (Restock marker -> Refund marker -> Done, or straight to Refund).
  // No token = that wait already timed out or was answered; MySQL is correct either way.
  let workflow = "closed";
  try {
    if (await sendPickupDecision(id, { resellable, note: note || "" })) workflow = "resumed";
  } catch (e) { console.error("[workflow] sendTaskSuccess (pickup) failed", id, e.name, e.message); }
  return { ...(await runRefund(id)), workflow };
}

router.post("/team/returns/:id/received", requireReturnsTeam, wrap(async (req, res) => {
  if (typeof req.body.resellable !== "boolean") return res.status(400).json({ error: "resellable: true | false" });
  const done = await markReturnReceived(Number(req.params.id), {
    resellable: req.body.resellable, note: text(req.body.note, 500), by: "team",
  });
  if (!done) return res.status(409).json({ error: "return is not in 'approved' state" });
  res.json(done);
}));

// Retry for a refund that failed or timed out. Same idempotency key, so it can never refund twice.
router.post("/team/returns/:id/retry-refund", requireReturnsTeam, wrap(async (req, res) => {
  res.json(await runRefund(Number(req.params.id)));
}));

async function runRefund(id) {
  const r = await q(`SELECT * FROM returns WHERE id=? AND status IN ('refund_pending','refund_failed')`, [id]);
  const ret = r.rows[0];
  if (!ret) return { ok: false, error: "nothing to refund" };
  try {
    const g = await refundViaGateway({ idempotencyKey: ret.refund_key, amountCents: ret.refund_cents, orderId: ret.order_id });
    await q(`UPDATE returns SET status='refunded', refund_ref=?, updated_at=NOW(3) WHERE id=?`, [g.refundId, id]);
    const u = await q(`SELECT user_email FROM orders WHERE id=?`, [ret.order_id]);
    await publishOrderEvent("return.refunded", { returnId: id, orderId: ret.order_id, email: u.rows[0]?.user_email, amount: ret.refund_cents / 100 }).catch(() => {});
    return { ok: true, status: "refunded", refundRef: g.refundId };
  } catch (e) {
    console.error("refund failed", id, e.message);
    await q(`UPDATE returns SET status='refund_failed', updated_at=NOW(3) WHERE id=?`, [id]);
    return { ok: false, status: "refund_failed", error: "gateway error, use retry-refund" };
  }
}

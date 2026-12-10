// Integration test for phase 2 against a REAL backend process + a MySQL. Run: see README ("Tests").
// Needs env: API (default http://127.0.0.1:8080) and DB_* for the direct SQL setup (fake paid orders).
import mysql from "../backend/node_modules/mysql2/promise.js";
const API = process.env.API || "http://127.0.0.1:18080";
const conn = await mysql.createConnection({ host: process.env.DB_HOST || "127.0.0.1", port: +(process.env.DB_PORT || 3306), user: "souqy", password: "souqy", database: "souqy", timezone: "Z" });
await conn.query("SET time_zone = '+00:00'");
// tiny pg-like helper: db.query(sql, params) -> { rows }; "returning id" inserts give rows[0].id from insertId
const db = { async query(sql, params) {
  const [res] = await conn.query(sql, params);
  return Array.isArray(res) ? { rows: res } : { rows: [{ id: res.insertId }], affected: res.affectedRows };
} };
let pass = 0, fail = 0;
const call = async (method, path, user, role, body) => {
  const r = await fetch(API + path, { method, headers: { "Content-Type": "application/json", ...(user ? { "x-dev-user": user } : {}), ...(role ? { "x-dev-role": role } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { s: r.status, j: await r.json().catch(() => ({})) };
};
const t = (name, ok, extra = "") => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  " + extra}`); };
const eq = (name, got, want) => t(name, got === want, `got ${got}, want ${want}`);

// ---- merchant application ----
let r = await call("POST", "/api/merchant/apply", "shop1", "", { storeName: "Shop One", businessInfo: "phones, Cairo", commercialReg: "CR-123" });
eq("apply as normal user -> 201", r.s, 201); const appId = r.j.id;
eq("second pending application -> 409", (await call("POST", "/api/merchant/apply", "shop1", "", { storeName: "x", businessInfo: "y", commercialReg: "z" })).s, 409);
eq("apply with missing fields -> 400", (await call("POST", "/api/merchant/apply", "u2", "", { storeName: "x" })).s, 400);
eq("not yet merchant: cannot create product -> 403", (await call("POST", "/api/merchant/products", "shop1", "", { title: "t", price: 5 })).s, 403);
eq("normal user cannot review applications -> 403", (await call("POST", `/api/admin/merchant-applications/${appId}/review`, "shop1", "", { decision: "approve" })).s, 403);
eq("merchant role is not admin -> 403", (await call("GET", "/api/admin/merchant-applications", "shop1", "merchant")).s, 403);
eq("reject without comment -> 400", (await call("POST", `/api/admin/merchant-applications/${appId}/review`, "boss", "admin", { decision: "reject" })).s, 400);
eq("admin approves -> 200", (await call("POST", `/api/admin/merchant-applications/${appId}/review`, "boss", "admin", { decision: "approve" })).s, 200);
eq("approve twice -> 404", (await call("POST", `/api/admin/merchant-applications/${appId}/review`, "boss", "admin", { decision: "approve" })).s, 404);
eq("merchants row created", (await db.query("select count(*) c from merchants where user_id='shop1'")).rows[0].c, 1);

// ---- product review ----
const before = (await call("GET", "/api/products")).j.length;
r = await call("POST", "/api/merchant/products", "shop1", "merchant", { title: "Shop One Phone", price: 100, stock: 5, categoryId: 1 });
eq("merchant creates product -> 201 pending", r.j.status, "pending"); const pid = r.j.id;
eq("pending product not in public list", (await call("GET", "/api/products")).j.length, before);
eq("pending product detail -> 404 for buyers", (await call("GET", `/api/products/${pid}`)).s, 404);
eq("pending product found by search -> not visible", (await call("GET", "/api/products?q=Shop%20One")).j.length, 0);
eq("normal user cannot list admin queue -> 403", (await call("GET", "/api/admin/products", "bob", "")).s, 403);
r = await call("GET", "/api/admin/products?status=pending", "boss", "admin"); eq("admin sees pending product", r.j.some((p) => p.id === pid), true);
eq("reject without comment -> 400", (await call("POST", `/api/admin/products/${pid}/review`, "boss", "admin", { decision: "reject" })).s, 400);
eq("admin rejects with comment -> 200", (await call("POST", `/api/admin/products/${pid}/review`, "boss", "admin", { decision: "reject", comment: "blurry photo" })).s, 200);
eq("rejected still hidden", (await call("GET", `/api/products/${pid}`)).s, 404);
eq("merchant sees the rejection comment", (await call("GET", "/api/merchant/products", "shop1", "merchant")).j.find((p) => p.id === pid).reviewComment, "blurry photo");
eq("review twice -> 409", (await call("POST", `/api/admin/products/${pid}/review`, "boss", "admin", { decision: "approve" })).s, 409);
r = await call("PUT", `/api/merchant/products/${pid}`, "shop1", "merchant", { description: "better description" });
eq("merchant edits rejected product -> back to pending", r.j.status, "pending");
eq("admin approves -> 200", (await call("POST", `/api/admin/products/${pid}/review`, "boss", "admin", { decision: "approve" })).s, 200);
eq("approved product visible to buyers", (await call("GET", `/api/products/${pid}`)).s, 200);
r = await call("PUT", `/api/merchant/products/${pid}`, "shop1", "merchant", { price: 120, stock: 10 });
eq("price/stock edit keeps approved", r.j.status, "approved");
r = await call("PUT", `/api/merchant/products/${pid}`, "shop1", "merchant", { title: "Sneaky new title" });
eq("title edit after approval -> pending again", r.j.status, "pending");
eq("... and hidden again from buyers", (await call("GET", `/api/products/${pid}`)).s, 404);
eq("other merchant cannot edit it (404: not theirs)", (await call("PUT", `/api/merchant/products/${pid}`, "shop2", "merchant", { stock: 1 })).s, 404);
await call("POST", `/api/admin/products/${pid}/review`, "boss", "admin", { decision: "approve" });

// image keys: merchant cannot point to someone else's / public keys
await call("PUT", `/api/merchant/products/${pid}`, "shop1", "merchant", { imageKey: "products/other/evil.png" });
eq("foreign image key ignored", (await db.query("select pending_image_key k from products where id=?", [pid])).rows[0].k, null);
r = await call("POST", "/api/merchant/upload-url", "shop1", "merchant", { contentType: "image/png" });
t("upload-url returns presigned POST with size condition", r.s === 200 && r.j.url && r.j.fields && r.j.key.startsWith("pending/shop1/") && /content-length-range/.test(Buffer.from(r.j.fields.Policy || r.j.fields.policy, "base64").toString()), JSON.stringify(r.j).slice(0, 200));
eq("upload-url rejects pdf -> 400", (await call("POST", "/api/merchant/upload-url", "shop1", "merchant", { contentType: "application/pdf" })).s, 400);

// ---- returns ----
await db.query("update products set stock=10 where id=?", [pid]);
const mkOrder = async (user, paidDaysAgo, qty = 2) => {
  const o = await db.query(`insert into orders (user_id,user_email,status,total_cents,address,phone,expires_at,paid_at) values (?,CONCAT(?,'@x.com'),'paid',?,'addr','010',NOW(3),DATE_SUB(NOW(3), INTERVAL ? DAY))`, [user, user, 12000 * qty, paidDaysAgo]);
  const i = await db.query(`insert into order_items (order_id,product_id,merchant_id,title,unit_price_cents,qty) values (?,?,'shop1','Shop One Phone',12000,?)`, [o.rows[0].id, pid, qty]);
  return { orderId: o.rows[0].id, itemId: i.rows[0].id };
};
const stock = async () => (await db.query("select stock from products where id=?", [pid])).rows[0].stock;
const A = await mkOrder("bob", 1), B = await mkOrder("bob", 1, 1), OLD = await mkOrder("bob", 20);
eq("return for someone else's item -> 404", (await call("POST", "/api/returns", "carol", "", { orderItemId: A.itemId, reason: "x" })).s, 404);
eq("return after window -> 409", (await call("POST", "/api/returns", "bob", "", { orderItemId: OLD.itemId, reason: "late" })).s, 409);
eq("return without reason -> 400", (await call("POST", "/api/returns", "bob", "", { orderItemId: A.itemId })).s, 400);
r = await call("POST", "/api/returns", "bob", "", { orderItemId: A.itemId, reason: "screen cracked", photoCount: 2, photoTypes: ["image/jpeg", "image/png"] });
eq("buyer requests return -> 201", r.s, 201); const rid = r.j.id; eq("two presigned photo uploads returned", r.j.uploads.length, 2);
eq("duplicate return for same item -> 409", (await call("POST", "/api/returns", "bob", "", { orderItemId: A.itemId, reason: "again" })).s, 409);
eq("photo keys outside this return are dropped", (await call("POST", `/api/returns/${rid}/photos`, "bob", "", { keys: [r.j.uploads[0].key, "returns/999/x.jpg", "../../etc"] })).j.count, 1);
eq("buyer cannot decide (not team) -> 403", (await call("POST", `/api/team/returns/${rid}/decision`, "bob", "", { decision: "approve" })).s, 403);
eq("admin is not returns team -> 403", (await call("POST", `/api/team/returns/${rid}/decision`, "boss", "admin", { decision: "approve" })).s, 403);
eq("merchant adds a note", (await call("PUT", `/api/merchant/returns/${rid}/note`, "shop1", "merchant", { note: "box was sealed when shipped" })).s, 200);
eq("other merchant cannot add note -> 404", (await call("PUT", `/api/merchant/returns/${rid}/note`, "shop2", "merchant", { note: "hi" })).s, 404);
eq("cannot mark received before approval -> 409", (await call("POST", `/api/team/returns/${rid}/received`, "tina", "returns", { resellable: true })).s, 409);
eq("team approves -> 200", (await call("POST", `/api/team/returns/${rid}/decision`, "tina", "returns", { decision: "approve", note: "send it back" })).s, 200);
eq("decide twice -> 409", (await call("POST", `/api/team/returns/${rid}/decision`, "tina", "returns", { decision: "reject", note: "x" })).s, 409);
const s0 = await stock();
r = await call("POST", `/api/team/returns/${rid}/received`, "tina", "returns", { resellable: true, note: "like new" });
eq("received + resellable -> refunded", r.j.status, "refunded");
eq("stock restocked by qty (2)", await stock(), s0 + 2);
eq("received twice -> 409, no double restock", (await call("POST", `/api/team/returns/${rid}/received`, "tina", "returns", { resellable: true })).s, 409);
eq("stock unchanged after second click", await stock(), s0 + 2);
eq("retry-refund on refunded -> nothing to refund", (await call("POST", `/api/team/returns/${rid}/retry-refund`, "tina", "returns")).j.ok, false);
const row = (await db.query("select status,refund_cents,refund_key,refund_ref,resellable from returns where id=?", [rid])).rows[0];
t("refund row: amount 24000, idempotency key, ref saved", row.refund_cents === 24000 && row.refund_key === `refund-return-${rid}` && !!row.refund_ref, JSON.stringify(row));
eq("buyer sees refunded return", (await call("GET", "/api/returns", "bob", "")).j[0].status, "refunded");
// not resellable path
r = await call("POST", "/api/returns", "bob", "", { orderItemId: B.itemId, reason: "damaged" }); const rid2 = r.j.id;
await call("POST", `/api/team/returns/${rid2}/decision`, "tina", "returns", { decision: "approve" });
const s1 = await stock();
r = await call("POST", `/api/team/returns/${rid2}/received`, "tina", "returns", { resellable: false, note: "broken" });
eq("not resellable -> refunded", r.j.status, "refunded"); eq("not resellable -> NO restock", await stock(), s1);
// rejected path can be requested again? (rejected frees the unique slot)
const C = await mkOrder("dave", 1, 1);
r = await call("POST", "/api/returns", "dave", "", { orderItemId: C.itemId, reason: "changed mind" });
eq("reject without note -> 400", (await call("POST", `/api/team/returns/${r.j.id}/decision`, "tina", "returns", { decision: "reject" })).s, 400);
eq("team rejects with note", (await call("POST", `/api/team/returns/${r.j.id}/decision`, "tina", "returns", { decision: "reject", note: "outside policy" })).s, 200);
eq("after rejection the buyer may request again", (await call("POST", "/api/returns", "dave", "", { orderItemId: C.itemId, reason: "new reason" })).s, 201);
eq("unpaid order cannot be returned", await (async () => { const o = await db.query(`insert into orders (user_id,status,total_cents,address,phone,expires_at) values ('eve','pending',1,'a','1',NOW(3))`); const i = await db.query(`insert into order_items (order_id,product_id,merchant_id,title,unit_price_cents,qty) values (?,?,'shop1','t',1,1)`, [o.rows[0].id, pid]); return (await call("POST", "/api/returns", "eve", "", { orderItemId: i.rows[0].id, reason: "x" })).s; })(), 409);

// ---- ban ----
eq("ban without reason -> 400", (await call("POST", "/api/admin/merchants/shop1/ban", "boss", "admin", {})).s, 400);
eq("admin bans merchant", (await call("POST", "/api/admin/merchants/shop1/ban", "boss", "admin", { reason: "counterfeit goods" })).s, 200);
eq("banned merchant's products vanish from buyers", (await call("GET", `/api/products/${pid}`)).s, 404);
eq("banned merchant is blocked immediately -> 403", (await call("GET", "/api/merchant/products", "shop1", "merchant")).s, 403);
eq("admin cannot approve a banned merchant's pending product", await (async () => { await db.query("update products set status='pending' where id=?", [pid]); return (await call("POST", `/api/admin/products/${pid}/review`, "boss", "admin", { decision: "approve" })).s; })(), 409);
eq("unban -> 200", (await call("POST", "/api/admin/merchants/shop1/ban", "boss", "admin", { banned: false })).s, 200);
eq("anonymous gets 401 on admin route", (await call("GET", "/api/admin/products")).s, 401);
eq("buyer catalog unchanged: seed products still visible", (await call("GET", "/api/products")).j.length, before);

console.log(`\n${pass} passed, ${fail} failed`); await conn.end(); process.exit(fail ? 1 : 0);

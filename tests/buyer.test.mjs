// Buyer-side checks on MySQL: catalog, search, orders list (JSON aggregation), payment webhook idempotency, stock restore.
import mysql from "../backend/node_modules/mysql2/promise.js";
import crypto from "node:crypto";
const API = process.env.API || "http://127.0.0.1:18080";
const conn = await mysql.createConnection({ host: process.env.DB_HOST || "127.0.0.1", port: +(process.env.DB_PORT || 3306), user: "souqy", password: "souqy", database: "souqy", timezone: "Z" });
await conn.query("SET time_zone = '+00:00'");
let pass = 0, fail = 0;
const eq = (n, g, w) => { const ok = JSON.stringify(g) === JSON.stringify(w); ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"}  ${n}${ok ? "" : `  got ${JSON.stringify(g)}, want ${JSON.stringify(w)}`}`); };
const get = async (p, u) => { const r = await fetch(API + p, { headers: u ? { "x-dev-user": u } : {} }); return { s: r.status, j: await r.json() }; };
const hook = async (body) => { const raw = JSON.stringify(body); const sig = crypto.createHmac("sha256", process.env.PAYMENT_WEBHOOK_SECRET || "change-me").update(raw).digest("hex");
  const r = await fetch(API + "/api/webhooks/payment", { method: "POST", headers: { "Content-Type": "application/json", "x-signature": sig }, body: raw }); return { s: r.status, j: await r.json() }; };

let r = await get("/api/categories"); eq("categories: 8 rows", r.j.length, 8); eq("category shape", Object.keys(r.j[0]), ["id", "name", "slug", "icon"]);
r = await get("/api/products"); eq("products: 12 seed rows", r.j.length, 12);
eq("product shape", Object.keys(r.j[0]), ["id", "title", "description", "category", "merchant", "price", "oldPrice", "discount", "stock", "image", "active"]);
eq("price in EGP and discount computed", [r.j[0].price, r.j[0].oldPrice, r.j[0].discount, r.j[0].active], [8999, 10999, 18, true]);
eq("search is case-insensitive", (await get("/api/products?q=SMART")).j.map((p) => p.title).sort(), ["Smart Watch Series 5", "Smartphone X12 128GB Dual SIM"]);
eq("search with % does not match everything", (await get("/api/products?q=%25")).j.length, 0);
eq("category filter", (await get("/api/products?category=gaming")).j.length, 1);
eq("sort price_asc first is cheapest", (await get("/api/products?sort=price_asc")).j[0].price, 249);
eq("product by id", (await get("/api/products/1")).j.id, 1);
eq("missing product 404", (await get("/api/products/9999")).s, 404);
eq("arabic text roundtrip works in search", (await get("/api/products?q=" + encodeURIComponent("موبايل"))).j.length, 0);

// order with two items, paid via webhook, then a second order that fails and gives stock back
await conn.query("UPDATE orders SET status='cancelled' WHERE status='pending'"); // leftovers from the other test file must not feed the expiry job
await conn.query("UPDATE products SET stock=10 WHERE id IN (1,2)");
const mk = async (u) => { const [o] = await conn.query("INSERT INTO orders (user_id,user_email,total_cents,address,phone,expires_at) VALUES (?,?,?,?,?,DATE_ADD(NOW(3), INTERVAL 30 MINUTE))", [u, u + "@x.com", 1000, "a", "1"]);
  await conn.query("UPDATE products SET stock=stock-1 WHERE id IN (1,2)"); await conn.query("INSERT INTO order_items (order_id,product_id,merchant_id,title,unit_price_cents,qty) VALUES (?,1,'seed','Phone',500,1),(?,2,'seed','Tablet',500,1)", [o.insertId, o.insertId]); return o.insertId; };
const stock = async () => (await conn.query("SELECT stock FROM products WHERE id IN (1,2) ORDER BY id"))[0].map((x) => x.stock);
const o1 = await mk("ann");
eq("webhook bad signature -> 401", (await (await fetch(API + "/api/webhooks/payment", { method: "POST", headers: { "Content-Type": "application/json", "x-signature": "00" }, body: "{}" })).status), 401);
eq("webhook paid -> 200", (await hook({ eventId: "e1", orderId: o1, status: "paid" })).j, { ok: true });
eq("same event twice -> duplicate", (await hook({ eventId: "e1", orderId: o1, status: "paid" })).j, { ok: true, duplicate: true });
eq("unknown order -> 500 (FK violation, same as the Postgres build)", (await hook({ eventId: "e2", orderId: 99999, status: "paid" })).s, 500);
r = await get("/api/orders", "ann");
eq("orders list: status/total/items shape", [r.j[0].status, r.j[0].total, r.j[0].items.length, Object.keys(r.j[0].items[0]).sort()], ["paid", 10, 2, ["id", "price", "qty", "title"]]);
eq("orders: item price is a number", typeof r.j[0].items[0].price, "number");
eq("paid_at set (ISO string)", /^\d{4}-\d\d-\d\dT/.test(r.j[0].paid_at), true);
const o2 = await mk("bob"); eq("stock reserved", await stock(), [8, 8]);
eq("webhook failed -> 200", (await hook({ eventId: "e3", orderId: o2, status: "failed" })).j, { ok: true });
eq("stock restored once", await stock(), [9, 9]);
eq("failed order is cancelled", (await conn.query("SELECT status FROM orders WHERE id=?", [o2]))[0][0].status, "cancelled");
eq("late 'paid' for a cancelled order changes nothing", (await hook({ eventId: "e4", orderId: o2, status: "paid" })).j, { ok: true });
eq("still cancelled", (await conn.query("SELECT status FROM orders WHERE id=?", [o2]))[0][0].status, "cancelled");

// ---- real order flow: cart (fake dynamo) -> POST /api/orders (MySQL transaction) -> mock pay -> orders list ----
const send = async (m, p, u, body) => { const r = await fetch(API + p, { method: m, headers: { "Content-Type": "application/json", "x-dev-user": u }, body: body ? JSON.stringify(body) : undefined }); return { s: r.status, j: await r.json() }; };
await conn.query("UPDATE products SET stock=5 WHERE id IN (3,4)");
eq("cart put", (await send("PUT", "/api/cart", "dan", { items: [{ productId: 3, qty: 2 }, { productId: 4, qty: 1 }] })).j, { ok: true });
r = await send("GET", "/api/cart", "dan"); eq("cart total from MySQL prices", r.j.total, 1299 * 2 + 1599);
eq("order without address -> 400", (await send("POST", "/api/orders", "dan", {})).s, 400);
r = await send("POST", "/api/orders", "dan", { address: "Ismailia", phone: "0100" });
eq("order created 201", [r.s, r.j.total, typeof r.j.orderId, /^\d{4}-/.test(r.j.expiresAt), r.j.paymentUrl.startsWith("/pay-mock.html?order=")], [201, 4197, "number", true, true]);
const oid = r.j.orderId;
eq("stock reserved atomically", (await conn.query("SELECT stock FROM products WHERE id IN (3,4) ORDER BY id"))[0].map((x) => x.stock), [3, 4]);
eq("cart cleared after order", (await send("GET", "/api/cart", "dan")).j, { items: [], total: 0 });
eq("expires_at about 15 min ahead (RESERVATION_MINUTES)", await (async () => { const [[x]] = await conn.query("SELECT TIMESTAMPDIFF(MINUTE, NOW(3), expires_at) m FROM orders WHERE id=?", [oid]); return x.m >= 13 && x.m <= 15; })(), true);
eq("pending order listed", (await get("/api/orders", "dan")).j[0].status, "pending");
eq("mock pay -> 200", (await send("POST", "/api/dev/mock-pay", "dan", { orderId: oid, status: "paid" })).j, { ok: true });
eq("order paid", (await get("/api/orders", "dan")).j[0].status, "paid");
await send("PUT", "/api/cart", "eli", { items: [{ productId: 3, qty: 99 }] });
r = await send("POST", "/api/orders", "eli", { address: "a", phone: "1" });
eq("out of stock -> 409 and nothing changes", [r.s, r.j.productId, (await conn.query("SELECT stock FROM products WHERE id=3"))[0][0].stock], [409, 3, 3]);
// expiry job logic: an expired pending order is released within a few seconds (EXPIRY_JOB_MS=5000 in tests, 60000 by default)
const o3 = await mk("cat"); await conn.query("UPDATE orders SET expires_at = DATE_SUB(NOW(3), INTERVAL 1 MINUTE) WHERE id=?", [o3]);
await new Promise((res) => setTimeout(res, 12000));
eq("expiry job cancelled the order", (await conn.query("SELECT status FROM orders WHERE id=?", [o3]))[0][0].status, "cancelled");
eq("expiry job gave the stock back", await stock(), [9, 9]);
console.log(`\n${pass} passed, ${fail} failed`); await conn.end(); process.exit(fail ? 1 : 0);

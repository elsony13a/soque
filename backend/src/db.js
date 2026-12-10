import mysql from "mysql2/promise";
import { cfg } from "./config.js";

// MySQL pool. All timestamps are stored and read as UTC.
const raw = mysql.createPool({
  ...cfg.db,
  waitForConnections: true,
  connectionLimit: 10,
  timezone: "Z",
  charset: "utf8mb4",
  // TINYINT(1) (BOOLEAN) comes back as true/false like it did with Postgres
  typeCast: (field, next) => {
    if (field.type === "TINY" && field.length === 1) { const v = field.string(); return v === null ? null : v === "1"; }
    return next();
  },
});
raw.on("connection", (c) => c.query("SET time_zone = '+00:00'"));

// Same shape the code used with pg: { rows, rowCount, insertId }
const run = (conn) => async (sql, params) => {
  const [res] = await conn.query(sql, params);
  if (Array.isArray(res)) return { rows: res, rowCount: res.length };
  return { rows: [], rowCount: res.affectedRows, insertId: res.insertId };
};
export const q = run(raw);
export const pool = {
  async connect() {
    const conn = await raw.getConnection();
    return { query: run(conn), release: () => conn.release() };
  },
};
// JSON columns come back parsed on MySQL 8; be safe if a driver returns a string
export const asJson = (v) => (typeof v === "string" ? JSON.parse(v) : v);

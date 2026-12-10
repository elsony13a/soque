// Minimal in-memory stand-in for DynamoDB (GetItem/PutItem/DeleteItem/Query) so the cart + order tests run offline.
// Not DynamoDB: it only exists so tests can exercise the MySQL order transaction. Use DynamoDB Local for the real thing.
import http from "node:http";
const tables = {};
const keyOf = (k) => JSON.stringify(k);
http.createServer((req, res) => {
  let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
    const op = String(req.headers["x-amz-target"] || "").split(".")[1]; const j = JSON.parse(b || "{}");
    const t = (tables[j.TableName] ||= new Map()); let out = {};
    if (op === "PutItem") { const hk = Object.keys(j.Item)[0]; t.set(keyOf(j.Item.userId || j.Item[hk]), j.Item); }
    else if (op === "GetItem") { const it = t.get(keyOf(j.Key.userId)); if (it) out = { Item: it }; }
    else if (op === "DeleteItem") t.delete(keyOf(j.Key.userId));
    else if (op === "Query") out = { Items: [], Count: 0 };
    res.setHeader("Content-Type", "application/x-amz-json-1.0"); res.end(JSON.stringify(out));
  });
}).listen(Number(process.env.FAKE_DYNAMO_PORT || 8000), "127.0.0.1", () => console.log("fake dynamo up"));

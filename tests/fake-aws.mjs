// ============================================================
// Local stand-ins for the two AWS services lambda/chat talks to.
// ------------------------------------------------------------
// Not DynamoDB and not API Gateway: two small HTTP servers that speak
// just enough of each wire protocol for the real AWS SDK (v3) inside
// index.mjs to work unchanged.
//
//   startFakeDynamo()  PutItem / GetItem / DeleteItem / Query, keyed by
//                      (pk, sk), with Limit, ScanIndexForward and the one
//                      ConditionExpression the chat code uses.
//   startFakeWs()      POST /<stage>/@connections/<id> records the frame
//                      for that connection; 410 for a connection marked gone.
//
// Use DynamoDB Local (docker-compose.yml) when you want the real thing.
// ============================================================
import http from "node:http";

/* ---------------- DynamoDB JSON (typed) <-> plain JS ---------------- */
export function toJs(v) {
  if (v === null || typeof v !== "object") return v;
  if ("S" in v) return v.S;
  if ("N" in v) return Number(v.N);
  if ("BOOL" in v) return v.BOOL;
  if ("NULL" in v) return null;
  if ("L" in v) return v.L.map(toJs);
  if ("M" in v) return Object.fromEntries(Object.entries(v.M).map(([k, x]) => [k, toJs(x)]));
  if ("SS" in v) return new Set(v.SS);
  if ("NS" in v) return new Set(v.NS.map(Number));
  return v;
}

const keyOf = (pk, sk) => `${pk}\u0000${sk}`;

/* plain JS -> DynamoDB JSON (typed) */
export function fromJs(v) {
  if (v === null) return { NULL: true };
  if (typeof v === "string") return { S: v };
  if (typeof v === "number") return { N: String(v) };
  if (typeof v === "boolean") return { BOOL: v };
  if (Array.isArray(v)) return { L: v.map(fromJs) };
  if (v instanceof Set) return { SS: [...v].map(String) };
  if (typeof v === "object") return { M: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fromJs(x)])) };
  return { S: String(v) };
}

export function startFakeDynamo() {
  /** tableName -> Map<keyOf, typed item> */
  const tables = new Map();
  const table = (name) => {
    if (!tables.has(name)) tables.set(name, new Map());
    return tables.get(name);
  };

  function itemKeys(item) {
    const js = Object.fromEntries(Object.entries(item).map(([k, v]) => [k, toJs(v)]));
    return { pk: js.pk, sk: js.sk, js };
  }

  // The chat code only ever uses these two key-condition shapes:
  //   pk = :pk
  //   pk = :pk AND begins_with(sk, :prefix)
  function keyCondition(expr, values) {
    const e = String(expr || "");
    const pkName = (e.match(/pk\s*=\s*(:\w+)/) || [])[1];
    const prefixName = (e.match(/begins_with\(\s*sk\s*,\s*(:\w+)\s*\)/) || [])[1];
    const pkValue = pkName ? values[pkName] : undefined;
    const prefix = prefixName ? values[prefixName] : undefined;
    if (pkValue === undefined) throw new Error(`fake dynamo: unsupported KeyConditionExpression: ${e}`);
    return (row) => row.pk === pkValue && (prefix === undefined || String(row.sk).startsWith(prefix));
  }

  // attribute_not_exists(lastTs) OR lastTs < :ts — the out-of-order preview guard
  function conditionPasses(expr, values, existing) {
    const e = String(expr || "").trim();
    if (!e) return true;
    if (/^attribute_not_exists\(lastTs\)\s+OR\s+lastTs\s*<\s*(:\w+)$/i.test(e)) {
      const ts = values[e.split(/\s*<\s*/)[1].trim()];
      if (!existing || existing.lastTs === undefined) return true;
      return String(existing.lastTs) < String(ts);
    }
    throw new Error(`fake dynamo: unsupported ConditionExpression: ${e}`);
  }

  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const op = String(req.headers["x-amz-target"] || "").split(".")[1];
      let j = {};
      try { j = JSON.parse(body || "{}"); } catch (e) { j = {}; }
      const rows = table(j.TableName);
      const reply = (obj, status = 200) => {
        res.statusCode = status;
        res.setHeader("Content-Type", "application/x-amz-json-1.0");
        res.end(JSON.stringify(obj));
      };
      const fail = (name, message) => {
        res.statusCode = 400;
        res.setHeader("Content-Type", "application/x-amz-json-1.0");
        res.setHeader("x-amzn-errortype", name);
        res.end(JSON.stringify({ __type: `com.amazonaws.dynamodb.v20120810#${name}`, message }));
      };

      try {
        const values = j.ExpressionAttributeValues
          ? Object.fromEntries(Object.entries(j.ExpressionAttributeValues).map(([k, v]) => [k, toJs(v)]))
          : {};

        if (op === "PutItem") {
          const { pk, sk, js } = itemKeys(j.Item);
          const existing = rows.get(keyOf(pk, sk));
          const existingJs = existing ? Object.fromEntries(Object.entries(existing).map(([k, v]) => [k, toJs(v)])) : undefined;
          if (j.ConditionExpression && !conditionPasses(j.ConditionExpression, values, existingJs)) {
            return fail("ConditionalCheckFailedException", "The conditional request failed");
          }
          rows.set(keyOf(pk, sk), j.Item);
          return reply({});
        }

        if (op === "GetItem") {
          const { pk, sk } = itemKeys(j.Key);
          const hit = rows.get(keyOf(pk, sk));
          return reply(hit ? { Item: hit } : {});
        }

        if (op === "DeleteItem") {
          const { pk, sk } = itemKeys(j.Key);
          rows.delete(keyOf(pk, sk));
          return reply({});
        }

        if (op === "Query") {
          const match = keyCondition(j.KeyConditionExpression, values);
          const all = [...rows.values()].map((item) => {
            const { js } = itemKeys(item);
            return { item, js };
          });
          let hits = all.filter((r) => match(r.js));
          hits.sort((a, b) => String(a.js.sk).localeCompare(String(b.js.sk)));
          if (j.ScanIndexForward === false) hits.reverse();
          let start = 0;
          if (j.ExclusiveStartKey) {
            const startKey = keyOf(toJs(j.ExclusiveStartKey.pk), toJs(j.ExclusiveStartKey.sk));
            start = hits.findIndex((r) => keyOf(r.js.pk, r.js.sk) === startKey) + 1;
          }
          const page = typeof j.Limit === "number" ? hits.slice(start, start + j.Limit) : hits.slice(start);
          const out = { Items: page.map((r) => r.item), Count: page.length, ScannedCount: page.length };
          const more = hits.length > start + page.length;
          if (more && page.length) {
            const last = page[page.length - 1];
            out.LastEvaluatedKey = { pk: last.item.pk, sk: last.item.sk };
          }
          return reply(out);
        }

        return fail("ValidationException", `fake dynamo: unsupported operation ${op}`);
      } catch (e) {
        return fail("ValidationException", e.message);
      }
    });
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        url: `http://127.0.0.1:${port}`,
        // test helpers: read the table the way a human would
        get(tableName, pk, sk) {
          const hit = table(tableName).get(keyOf(pk, sk));
          return hit ? Object.fromEntries(Object.entries(hit).map(([k, v]) => [k, toJs(v)])) : null;
        },
        all(tableName) {
          return [...table(tableName).values()].map((item) =>
            Object.fromEntries(Object.entries(item).map(([k, v]) => [k, toJs(v)]))
          );
        },
        where(tableName, fn) { return this.all(tableName).filter(fn); },
        // write a row straight into the store, for rows the handler would never produce
        putRaw(tableName, obj) {
          table(tableName).set(keyOf(obj.pk, obj.sk), Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, fromJs(v)])));
        },
        count(tableName) { return table(tableName).size; },
        close() { return new Promise((r) => server.close(r)); },
      });
    });
  });
}

export function startFakeWs() {
  /** connectionId -> string[] of raw frame bodies */
  const frames = new Map();
  const gone = new Set();

  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const m = req.url.match(/\/@connections\/([^/?#]+)/);
      if (!m) { res.statusCode = 404; return res.end("{}"); }
      const id = decodeURIComponent(m[1]);
      if (gone.has(id)) {
        res.statusCode = 410;
        res.setHeader("Content-Type", "application/json");
        res.setHeader("x-amzn-errortype", "GoneException");
        return res.end(JSON.stringify({ message: "Gone" }));
      }
      if (!frames.has(id)) frames.set(id, []);
      frames.get(id).push(body);
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/json");
      res.end("{}");
    });
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        // the stage is part of the endpoint the Lambda builds, exactly as in AWS
        url: `http://127.0.0.1:${port}/prod`,
        frames(id) { return (frames.get(id) || []).map((f) => { try { return JSON.parse(f); } catch (e) { return f; } }); },
        ofType(id, type) { return this.frames(id).filter((f) => f && f.type === type); },
        last(id) { const all = this.frames(id); return all[all.length - 1]; },
        clear(id) { frames.set(id, []); },
        clearAll() { frames.clear(); },
        markGone(id) { gone.add(id); },
        close() { return new Promise((r) => server.close(r)); },
      });
    });
  });
}

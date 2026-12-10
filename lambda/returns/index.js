/* ============================================================
   returns-workflow — one Lambda for every state of the returns
   Step Functions machine.

   The state machine passes event.step and this router decides what
   to do, so a single upload covers the whole workflow instead of one
   function per state.

   Scope: no MySQL, no Stripe, no VPC. This function is deliberately
   NOT in the VPC, so it cannot reach RDS. Every MySQL write (the real
   restock, the status changes, the refund) stays in the backend; each
   step here records the return's status in DynamoDB so the execution
   can be watched in the console.
   ============================================================ */
"use strict";

const { DynamoDBClient, UpdateItemCommand, PutItemCommand, GetItemCommand, DeleteItemCommand } = require("@aws-sdk/client-dynamodb");
const { SFNClient, SendTaskSuccessCommand } = require("@aws-sdk/client-sfn");

const TABLE = process.env.FLOW_TABLE || "souqy-returns-flow";
const REFUND_MODE = process.env.REFUND_MODE || "mock";
const TTL_DAYS = Number(process.env.FLOW_TTL_DAYS || 30);

// The SDK is part of the Node 22 runtime, so the zip carries no node_modules.
const ddb = new DynamoDBClient({});
const sfn = new SFNClient({});

// One status word per step. The item keeps the last one it reached.
const STATUS = {
  requested: "requested",
  waitForReview: "waiting_for_review",
  approved: "approved",
  rejected: "rejected",
  waitForPickup: "waiting_for_pickup",
  pickupTimedOut: "pickup_timed_out",
  restock: "restocked",
  refund: "refunded"
};

const ttl = () => Math.floor(Date.now() / 1000) + TTL_DAYS * 86400;

function need(value, name) {
  if (value === undefined || value === null || value === "") {
    const err = new Error(`${name} is required`);
    err.statusCode = 400;
    throw err;
  }
  return value;
}

// pk return#<id> / sk status  ->  the return's current state.
async function writeStatus(returnId, step, note) {
  const updatedAt = new Date().toISOString();
  const values = {
    ":status": { S: STATUS[step] || step },
    ":step": { S: step },
    ":updatedAt": { S: updatedAt },
    ":ttl": { N: String(ttl()) }
  };
  let expression = "SET #status = :status, #step = :step, updatedAt = :updatedAt, #ttl = :ttl";
  if (note) {
    expression += ", note = :note";
    values[":note"] = { S: String(note).slice(0, 1000) };
  }
  await ddb.send(new UpdateItemCommand({
    TableName: TABLE,
    Key: { pk: { S: `return#${returnId}` }, sk: { S: "status" } },
    UpdateExpression: expression,
    ExpressionAttributeNames: { "#status": "status", "#step": "step", "#ttl": "ttl" },
    ExpressionAttributeValues: values
  }));
  return { status: STATUS[step] || step, updatedAt };
}

// pk return#<id> / sk task#<kind>  ->  a token the execution is waiting on.
// kind is "review" or "pickup": two different waits, two different rows, same partition.
async function saveTaskToken(returnId, kind, taskToken) {
  const createdAt = new Date().toISOString();
  await ddb.send(new PutItemCommand({
    TableName: TABLE,
    Item: {
      pk: { S: `return#${returnId}` },
      sk: { S: `task#${kind}` },
      taskToken: { S: taskToken },
      createdAt: { S: createdAt },
      ttl: { N: String(ttl()) }
    }
  }));
  return { storedAt: createdAt };
}

async function readTaskToken(returnId, kind) {
  const res = await ddb.send(new GetItemCommand({
    TableName: TABLE,
    Key: { pk: { S: `return#${returnId}` }, sk: { S: `task#${kind}` } },
    ConsistentRead: true
  }));
  const token = res.Item && res.Item.taskToken && res.Item.taskToken.S;
  if (!token) {
    const err = new Error(`no task#${kind} token stored for return ${returnId}. The execution probably already timed out.`);
    err.statusCode = 404;
    throw err;
  }
  return token;
}

async function clearTaskToken(returnId, kind) {
  await ddb.send(new DeleteItemCommand({
    TableName: TABLE,
    Key: { pk: { S: `return#${returnId}` }, sk: { S: `task#${kind}` } }
  }));
}

const steps = {
  // 1. The return was requested. The backend starts the execution from POST /api/returns.
  async requested(event) {
    const saved = await writeStatus(event.returnId, "requested", "workflow started");
    console.log("requested", event.returnId, saved.status);
    return saved;
  },

  // 2. Store the task token, then return. The state machine keeps the execution
  //    open until someone sends that token back with SendTaskSuccess.
  async waitForReview(event) {
    need(event.taskToken, "taskToken");
    const saved = await saveTaskToken(event.returnId, "review", event.taskToken);
    console.log("waiting for review", event.returnId);
    return { waiting: true, ...saved };
  },

  // 3a. The team approved. The buyer now has to ship the item back.
  async approved(event) {
    const note = event.review && event.review.note;
    const saved = await writeStatus(event.returnId, "approved", note);
    console.log("approved", event.returnId);
    return saved;
  },

  // 3b. The team rejected. The workflow ends here.
  async rejected(event) {
    const note = (event.review && event.review.note) || "rejected";
    const saved = await writeStatus(event.returnId, "rejected", note);
    console.log("rejected", event.returnId);
    return saved;
  },

  // 4. The second human wait: the item has to arrive. Same pattern as the review,
  //    a different row: return#<id> / task#pickup. The backend answers it from
  //    POST /api/team/returns/:id/received, with { resellable, note }.
  async waitForPickup(event) {
    need(event.taskToken, "taskToken");
    const saved = await saveTaskToken(event.returnId, "pickup", event.taskToken);
    await writeStatus(event.returnId, "waitForPickup", "waiting for the item to arrive");
    console.log("waiting for pickup", event.returnId);
    return { waiting: true, ...saved };
  },

  // 5. Nobody answered inside the pickup window, or the answer had no resellable
  //    field. Record it; the state machine then fails the execution.
  async pickupTimedOut(event) {
    const saved = await writeStatus(event.returnId, "pickupTimedOut", "no pickup answer: window closed or no resellable field");
    console.log("pickup timed out", event.returnId);
    return saved;
  },

  // 6. Status marker only. The real restock is UPDATE products SET stock = stock + ?
  //    in the backend, inside the transaction that flips the return to refund_pending,
  //    and only when resellable is true. It never runs here: no second restock path.
  async restock(event) {
    const saved = await writeStatus(event.returnId, "restock", "marker only: MySQL restock happens in the backend");
    console.log("restock (marker)", event.returnId);
    return { restocked: true, stubbed: true, ...saved };
  },

  // 7. Status marker only: the backend calls the gateway with returns.refund_key as
  //    the idempotency key (REFUND_MODE=mock today). THE REAL STRIPE (OR PAYMOB)
  //    REFUND GOES IN THE BACKEND, not here, because it needs the idempotency key
  //    and the database row.
  async refund(event) {
    const amountCents = Number(event.amountCents || 0);
    if (REFUND_MODE !== "mock") {
      throw new Error("REFUND_MODE is not mock, but no gateway is wired in yet");
    }
    const refundRef = `MOCK-REFUND-${event.returnId}-${Date.now()}`;
    const saved = await writeStatus(event.returnId, "refund", `mock refund ${refundRef}`);
    console.log("refund (marker)", event.returnId, refundRef, amountCents);
    return { refundRef, amountCents, mock: true, ...saved };
  },

  // 8. Console-only helper: stands in for the support team's Approve / Reject.
  //    The site does this through POST /api/team/returns/:id/decision; nothing else
  //    wakes the execution.
  async sendReview(event) {
    const decision = event.decision === "rejected" ? "rejected" : "approved";
    const token = await readTaskToken(event.returnId, "review");
    const output = JSON.stringify({
      decision,
      note: event.note || `decided from the console by ${event.by || "the support team"}`
    });
    await sfn.send(new SendTaskSuccessCommand({ taskToken: token, output }));
    await clearTaskToken(event.returnId, "review");
    console.log("review sent", event.returnId, decision);
    return { sent: true, decision };
  },

  // 9. Console-only helper: stands in for the team marking the item received.
  //    The site does this through POST /api/team/returns/:id/received, which also
  //    does the MySQL restock and refund. This step only answers the token, so use
  //    it to test the state machine, not to finish a real return.
  async sendPickup(event) {
    if (typeof event.resellable !== "boolean") {
      const err = new Error("resellable must be true or false");
      err.statusCode = 400;
      throw err;
    }
    const token = await readTaskToken(event.returnId, "pickup");
    const output = JSON.stringify({
      resellable: event.resellable,
      note: event.note || `pickup answered from the console by ${event.by || "the support team"}`
    });
    await sfn.send(new SendTaskSuccessCommand({ taskToken: token, output }));
    await clearTaskToken(event.returnId, "pickup");
    console.log("pickup sent", event.returnId, event.resellable);
    return { sent: true, resellable: event.resellable };
  }
};

exports.handler = async (event, context) => {
  const step = event && event.step;
  const run = steps[step];
  if (!run) {
    const err = new Error(`unknown step: ${step}. Expected one of ${Object.keys(steps).join(", ")}`);
    err.statusCode = 400;
    throw err;
  }
  need(event.returnId, "returnId");
  const result = await run(event, context);
  return { step, returnId: event.returnId, ...result };
};

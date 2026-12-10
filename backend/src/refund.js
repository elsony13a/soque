import { cfg } from "./config.js";

// Asks the payment gateway to refund. The idempotencyKey makes a repeated call (double click, retry after a timeout)
// refund ONCE. With a real gateway (Paymob / Fawry) call its refund API here and send the key in the request
// (or use it as your own unique reference), then return the gateway's refund id.
const seen = new Map(); // mock gateway memory (learning only)
export async function refundViaGateway({ idempotencyKey, amountCents, orderId }) {
  if (cfg.refundMode !== "mock") throw new Error("REFUND_MODE is not mock: implement the real gateway call in src/refund.js");
  if (seen.has(idempotencyKey)) return { refundId: seen.get(idempotencyKey), duplicate: true };
  const refundId = `mock-refund-${orderId}-${Date.now()}`;
  seen.set(idempotencyKey, refundId);
  return { refundId, duplicate: false };
}

// Lambda triggered by SQS. Sends an invoice email through SES.
// Env: FROM_EMAIL (verified in SES). In the SES sandbox, the recipient must be verified too.
import { SESClient, SendEmailCommand } from "@aws-sdk/client-ses";
const ses = new SESClient({});

export const handler = async (event) => {
  const failures = [];
  for (const rec of event.Records) {
    try {
      const msg = JSON.parse(rec.body);
      if (!msg.email) continue;
      if (msg.type === "return.refunded") {
        await ses.send(new SendEmailCommand({
          Source: process.env.FROM_EMAIL, Destination: { ToAddresses: [msg.email] },
          Message: { Subject: { Data: `Souqy refund for order #${msg.orderId}` },
            Body: { Text: { Data: `Your return #${msg.returnId} was accepted.\nRefunded: ${msg.amount} EGP to your original payment method.` } } },
        }));
        continue;
      }
      if (msg.type !== "order.paid") continue;
      await ses.send(new SendEmailCommand({
        Source: process.env.FROM_EMAIL,
        Destination: { ToAddresses: [msg.email] },
        Message: {
          Subject: { Data: `Souqy invoice for order #${msg.orderId}` },
          Body: { Text: { Data: `Thank you for your order #${msg.orderId}.\nTotal paid: ${msg.total} EGP.\nWe will notify you when it ships.` } },
        },
      }));
    } catch (e) {
      console.error("failed", rec.messageId, e);
      failures.push({ itemIdentifier: rec.messageId }); // only this message goes back to the queue (then DLQ)
    }
  }
  return { batchItemFailures: failures };
};

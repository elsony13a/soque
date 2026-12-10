import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, PutCommand, DeleteCommand } from "@aws-sdk/lib-dynamodb";
import { S3Client } from "@aws-sdk/client-s3";
import { SQSClient, SendMessageCommand } from "@aws-sdk/client-sqs";
import { SFNClient, StartExecutionCommand, SendTaskSuccessCommand } from "@aws-sdk/client-sfn";
import { cfg } from "./config.js";

// On ECS/EC2 the credentials come from the task/instance IAM role. No keys in code.
export const ddb = DynamoDBDocumentClient.from(
  new DynamoDBClient({ region: cfg.region, endpoint: cfg.dynamoEndpoint }),
  { marshallOptions: { removeUndefinedValues: true } }
);
export const s3 = new S3Client({ region: cfg.region });
const sqs = new SQSClient({ region: cfg.region });

export async function publishOrderEvent(type, payload) {
  if (!cfg.ordersQueueUrl) { console.log("[sqs disabled]", type, payload); return; }
  await sqs.send(new SendMessageCommand({
    QueueUrl: cfg.ordersQueueUrl,
    MessageBody: JSON.stringify({ type, ...payload }),
  }));
}
// ---------- Returns workflow (Step Functions) ----------
// The state machine lives outside this app and its name is the account owner's, so the
// ARN comes from STATE_MACHINE_ARN. Everything here fails soft: a return must never be
// lost because the workflow is misconfigured or temporarily unavailable.
const sfn = new SFNClient({ region: cfg.region, endpoint: cfg.sfnEndpoint });

// Starts the execution for a newly created return. Returns the execution ARN, or null
// when the workflow is off (STATE_MACHINE_ARN empty) or the call failed.
export async function startReturnsExecution({ returnId, orderId, amountCents }) {
  if (!cfg.stateMachineArn) { console.log("[workflow off] return", returnId); return null; }
  let executionArn;
  try {
    const r = await sfn.send(new StartExecutionCommand({
      stateMachineArn: cfg.stateMachineArn,
      // Unique per attempt: Step Functions rejects a repeated execution name for 90 days.
      name: `return-${returnId}-${Date.now()}`,
      input: JSON.stringify({ returnId, orderId, amountCents }),
    }));
    executionArn = r.executionArn;
    console.log("[workflow started]", returnId, executionArn);
  } catch (e) {
    console.error("[workflow start failed]", returnId, e.name, e.message);
    return null;
  }
  // Where the execution is recorded: DynamoDB, next to the review token (return#<id> /
  // task#review), not a column on `returns`. The workflow's own rows already live in this
  // table, so pointing a return at its execution needs no MySQL schema change.
  try {
    await ddb.send(new PutCommand({
      TableName: cfg.flowTable,
      Item: {
        pk: `return#${returnId}`,
        sk: "execution",
        executionArn,
        createdAt: new Date().toISOString(),
      },
    }));
  } catch (e) {
    // The execution is already running. Losing the pointer costs a lookup in the console,
    // it is not a reason to fail a return the buyer already created.
    console.error("[workflow] arn not stored", returnId, e.name, e.message);
  }
  return executionArn;
}

// pk return#<id> / sk task#<kind> -> a token the execution is waiting on. kind is
// "review" (WaitForReview) or "pickup" (WaitForPickup): two separate waits, two rows in
// the same partition. The returns Lambda writes the row; this app only reads and clears it.
export async function readFlowToken(returnId, kind = "review") {
  const r = await ddb.send(new GetCommand({
    TableName: cfg.flowTable,
    Key: { pk: `return#${returnId}`, sk: `task#${kind}` },
    ConsistentRead: true,
  }));
  return (r.Item && r.Item.taskToken) || null;
}

export async function clearFlowToken(returnId, kind = "review") {
  await ddb.send(new DeleteCommand({
    TableName: cfg.flowTable,
    Key: { pk: `return#${returnId}`, sk: `task#${kind}` },
  }));
}

// Releases the review token so the Choice state routes to Approved or Rejected.
// true = the execution was resumed, false = there was nothing waiting (already decided,
// timed out, or the workflow never started for this return).
export async function sendReviewDecision(returnId, decision, note) {
  const token = await readFlowToken(returnId);
  if (!token) { console.log("[workflow] no review token for return", returnId); return false; }
  await sfn.send(new SendTaskSuccessCommand({
    taskToken: token,
    output: JSON.stringify({ decision, note: note || "" }),
  }));
  await clearFlowToken(returnId);
  console.log("[workflow] review sent", returnId, decision);
  return true;
}

// Releases the pickup token so the workflow can continue: its Choice reads `resellable`
// and routes to Restock -> Refund -> Done, or straight to Refund -> Done. true = the
// execution resumed, false = nothing was waiting (the pickup window closed, the return
// was finished before this patch, or the workflow never got that far). The caller has
// already done the MySQL work, so a false here costs the execution, never the return.
export async function sendPickupDecision(returnId, { resellable, note }) {
  const token = await readFlowToken(returnId, "pickup");
  if (!token) { console.log("[workflow] no pickup token for return", returnId); return false; }
  await sfn.send(new SendTaskSuccessCommand({
    taskToken: token,
    output: JSON.stringify({ resellable: !!resellable, note: note || "" }),
  }));
  await clearFlowToken(returnId, "pickup");
  console.log("[workflow] pickup sent", returnId, resellable);
  return true;
}

export const imageUrl = (key) =>
  !key ? null : key.startsWith("http") ? key : cfg.cdnDomain ? `https://${cfg.cdnDomain}/${key}` : key;

// ---------- Phase 2 helpers ----------
import { GetObjectCommand, CopyObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { createPresignedPost } from "@aws-sdk/s3-presigned-post";
import { CognitoIdentityProviderClient, AdminAddUserToGroupCommand, AdminRemoveUserFromGroupCommand } from "@aws-sdk/client-cognito-identity-provider";

const cognitoIdp = new CognitoIdentityProviderClient({ region: cfg.region });

// Presigned POST: unlike a presigned PUT URL, S3 itself enforces the size and the content type.
export async function presignedUpload(bucket, key, contentType, maxBytes) {
  return createPresignedPost(s3, {
    Bucket: bucket, Key: key, Expires: 300,
    Fields: { "Content-Type": contentType },
    Conditions: [["content-length-range", 1, maxBytes], ["eq", "$Content-Type", contentType]],
  });
}
// Short-lived private link (admin / team review of images that are not public)
export const presignedGet = (bucket, key, seconds = 300) =>
  getSignedUrl(s3, new GetObjectCommand({ Bucket: bucket, Key: key }), { expiresIn: seconds });

// On approval: copy from the private prefix to the public prefix (CloudFront serves only /products/*), then delete the private copy.
export async function publishImage(bucket, fromKey, toKey) {
  await s3.send(new CopyObjectCommand({ Bucket: bucket, Key: toKey, CopySource: `${bucket}/${fromKey}` }));
  await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: fromKey }));
}

export async function setCognitoGroup(username, group, add = true) {
  if (cfg.authMode === "dev") { console.log("[cognito disabled in dev]", add ? "add" : "remove", username, group); return; }
  const Cmd = add ? AdminAddUserToGroupCommand : AdminRemoveUserFromGroupCommand;
  await cognitoIdp.send(new Cmd({ UserPoolId: cfg.userPoolId, Username: username, GroupName: group }));
}

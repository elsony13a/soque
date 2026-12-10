export const cfg = {
  port: process.env.PORT || 8080,
  region: process.env.AWS_REGION || "us-east-1",
  // RDS MySQL
  db: {
    host: process.env.DB_HOST || "localhost",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "souqy",
    password: process.env.DB_PASSWORD || "souqy",
    database: process.env.DB_NAME || "souqy",
    ssl: process.env.DB_SSL === "true" ? { rejectUnauthorized: false } : false,
  },
  // Cognito
  userPoolId: process.env.COGNITO_USER_POOL_ID || "",
  clientId: process.env.COGNITO_CLIENT_ID || "",
  // DynamoDB tables (cart + reviews)
  cartTable: process.env.CART_TABLE || "souqy-carts",
  reviewsTable: process.env.REVIEWS_TABLE || "souqy-reviews",
  dynamoEndpoint: process.env.DYNAMO_ENDPOINT || undefined, // only for local dev
  // S3 (product images) + CloudFront domain that serves them
  mediaBucket: process.env.MEDIA_BUCKET || "",
  cdnDomain: process.env.CDN_DOMAIN || "", // e.g. d123.cloudfront.net
  // Separate PRIVATE bucket for return photos (lifecycle rule deletes them after ~90 days)
  returnsBucket: process.env.RETURNS_BUCKET || "",
  // Returns workflow (Step Functions). Empty = the workflow is off and returns behave exactly as before.
  // The state machine name is yours, so the ARN is configuration, never hardcoded here.
  stateMachineArn: process.env.STATE_MACHINE_ARN || "",
  // DynamoDB table the workflow stores its task tokens in (written by the returns Lambda)
  flowTable: process.env.FLOW_TABLE || "souqy-returns-flow",
  sfnEndpoint: process.env.SFN_ENDPOINT || undefined, // local dev only, same idea as dynamoEndpoint
  returnWindowDays: Number(process.env.RETURN_WINDOW_DAYS || 14),
  // Refund gateway. "mock" = learning only. Replace with a real Paymob/Fawry call in src/refund.js
  refundMode: process.env.REFUND_MODE || "mock",
  // SQS queue for post-payment work (invoice, email)
  ordersQueueUrl: process.env.ORDERS_QUEUE_URL || "",
  // Payment gateway webhook
  webhookSecret: process.env.PAYMENT_WEBHOOK_SECRET || "change-me",
  // Origins allowed by CORS (the CloudFront domain of the frontend)
  corsOrigin: (process.env.CORS_ORIGIN || "*").split(","),
  // "cognito" in AWS. "dev" only for local testing (never in production)
  authMode: process.env.AUTH_MODE || "cognito",
  reservationMinutes: Number(process.env.RESERVATION_MINUTES || 15),
};

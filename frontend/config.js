// Where the frontend talks to the backend.
//
// The site is served as static files and /api/* is rewritten to the ALB (Vercel rewrite, or a
// CloudFront behavior), so an empty API_URL keeps every call on the same origin:
//   fetch("/api/products")  ->  Vercel rewrite  ->  http://<alb-dns>/api/products
// Set it to the ALB DNS (or a CloudFront domain in front of it) to call the backend
// directly, which is what you need when you open the files from anywhere else.
window.CFG = {
  API_URL: "",              // e.g. "https://souqy-alb-1234567890.us-east-1.elb.amazonaws.com"
  COGNITO_REGION: "us-east-1",
  COGNITO_CLIENT_ID: "5fcvbikkhg9ldqk0bbvg1escm7",    // App client ID (no secret), USER_PASSWORD_AUTH enabled
  CURRENCY: "EGP",

  // Support chat. Empty = the widget shows "not switched on" and the rest of the site
  // works normally. Point it at the WebSocket API you deploy from lambda/chat:
  //   "wss://abc123.execute-api.us-east-1.amazonaws.com/prod"
  CHAT_WS_URL: "wss://wmn5ir5cf7.execute-api.us-east-1.amazonaws.com/production"
};

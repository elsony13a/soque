locals {
  lambda_dir = "${path.module}/../lambda"
}

# ---------------- returns Lambda (writes the task tokens, answers nothing itself) ----------------
data "archive_file" "returns" {
  type        = "zip"
  source_dir  = "${local.lambda_dir}/returns"
  output_path = "${path.module}/returns.zip"
}

resource "aws_lambda_function" "returns" {
  function_name    = "returnslambda"
  role             = aws_iam_role.returns_lambda.arn
  runtime          = "nodejs20.x"
  handler          = "index.handler"
  filename         = data.archive_file.returns.output_path
  source_code_hash = data.archive_file.returns.output_base64sha256
  timeout          = 30
  memory_size      = 256

  environment {
    variables = {
      FLOW_TABLE    = aws_dynamodb_table.returns_flow.name
      REFUND_MODE   = var.refund_mode
      FLOW_TTL_DAYS = "30"
    }
  }

  depends_on = [aws_cloudwatch_log_group.returns_lambda]
}

# ---------------- order worker (SQS -> SES invoice) ----------------
# The code is in lambda/order-worker/index.mjs (same file the console has). It needs a
# verified SES sender in FROM_EMAIL. Left off by default because an empty FROM_EMAIL
# makes every send fail; set order_worker_from_email and deploy_order_worker = true.
data "archive_file" "order_worker" {
  count = var.deploy_order_worker ? 1 : 0

  type        = "zip"
  source_dir  = "${local.lambda_dir}/order-worker"
  output_path = "${path.module}/order-worker.zip"
}

resource "aws_lambda_function" "order_worker" {
  count = var.deploy_order_worker ? 1 : 0

  function_name    = "${var.project}-order-worker"
  role             = aws_iam_role.order_worker[0].arn
  runtime          = "nodejs20.x"
  handler          = "index.handler"
  filename         = data.archive_file.order_worker[0].output_path
  source_code_hash = data.archive_file.order_worker[0].output_base64sha256
  timeout          = 30
  memory_size      = 256

  environment {
    variables = {
      FROM_EMAIL = var.order_worker_from_email
    }
  }

  depends_on = [aws_cloudwatch_log_group.order_worker]
}

resource "aws_lambda_event_source_mapping" "order_worker" {
  count = var.deploy_order_worker ? 1 : 0

  event_source_arn = aws_sqs_queue.orders.arn
  function_name    = aws_lambda_function.order_worker[0].arn
  batch_size       = 10
  # the handler returns batchItemFailures, so only the failed message goes back to the queue
  function_response_types = ["ReportBatchItemFailures"]
}

# ---------------- support chat: WebSocket API + Lambda ----------------
# index.mjs imports aws-jwt-verify, which is NOT in the Lambda runtime. Run
# `npm ci --omit=dev` inside lambda/chat before `terraform plan`, otherwise the zip is
# built without node_modules and every $connect fails with "Cannot find module".
data "archive_file" "chat" {
  type        = "zip"
  source_dir  = "${local.lambda_dir}/chat"
  output_path = "${path.module}/chat.zip"
}

resource "aws_lambda_function" "chat" {
  function_name    = "${var.project}-chat"
  role             = aws_iam_role.chat.arn
  runtime          = "nodejs20.x"
  handler          = "index.handler"
  filename         = data.archive_file.chat.output_path
  source_code_hash = data.archive_file.chat.output_base64sha256
  timeout          = 10
  memory_size      = 256

  environment {
    variables = {
      CHAT_TABLE        = aws_dynamodb_table.chat.name
      USER_POOL_ID      = aws_cognito_user_pool.main.id
      CLIENT_ID         = aws_cognito_user_pool_client.web.id
      TTL_HOURS         = "24"
      MESSAGE_TTL_HOURS = "720"
      MAX_MESSAGE       = "1000"
    }
  }

  depends_on = [aws_cloudwatch_log_group.chat]
}

resource "aws_apigatewayv2_api" "chat" {
  name                       = "${var.project}-chat"
  protocol_type              = "WEBSOCKET"
  route_selection_expression = "$request.body.action"
}

resource "aws_apigatewayv2_integration" "chat" {
  api_id             = aws_apigatewayv2_api.chat.id
  integration_type   = "AWS_PROXY"
  integration_method = "POST"
  integration_uri    = aws_lambda_function.chat.invoke_arn
}

resource "aws_apigatewayv2_route" "connect" {
  api_id    = aws_apigatewayv2_api.chat.id
  route_key = "$connect"
  target    = "integrations/${aws_apigatewayv2_integration.chat.id}"
}

resource "aws_apigatewayv2_route" "disconnect" {
  api_id    = aws_apigatewayv2_api.chat.id
  route_key = "$disconnect"
  target    = "integrations/${aws_apigatewayv2_integration.chat.id}"
}

resource "aws_apigatewayv2_route" "send_message" {
  api_id    = aws_apigatewayv2_api.chat.id
  route_key = "sendMessage"
  target    = "integrations/${aws_apigatewayv2_integration.chat.id}"
}

resource "aws_apigatewayv2_route" "default" {
  api_id    = aws_apigatewayv2_api.chat.id
  route_key = "$default"
  target    = "integrations/${aws_apigatewayv2_integration.chat.id}"
}

resource "aws_apigatewayv2_deployment" "chat" {
  api_id = aws_apigatewayv2_api.chat.id

  triggers = {
    redeploy = sha1(jsonencode([
      aws_apigatewayv2_route.connect.id,
      aws_apigatewayv2_route.disconnect.id,
      aws_apigatewayv2_route.send_message.id,
      aws_apigatewayv2_route.default.id,
    ]))
  }

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_apigatewayv2_stage" "chat" {
  api_id        = aws_apigatewayv2_api.chat.id
  name          = var.chat_stage_name
  deployment_id = aws_apigatewayv2_deployment.chat.id
}

resource "aws_lambda_permission" "chat" {
  statement_id  = "AllowWebSocketInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.chat.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.chat.execution_arn}/*"
}

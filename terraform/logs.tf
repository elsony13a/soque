resource "aws_cloudwatch_log_group" "backend" {
  name              = "/ecs/${var.project}-backend"
  retention_in_days = var.log_retention_days
}

resource "aws_cloudwatch_log_group" "returns_lambda" {
  name              = "/aws/lambda/${var.project}-returns"
  retention_in_days = var.log_retention_days
}

resource "aws_cloudwatch_log_group" "order_worker" {
  name              = "/aws/lambda/${var.project}-order-worker"
  retention_in_days = var.log_retention_days
}

resource "aws_cloudwatch_log_group" "chat" {
  name              = "/aws/lambda/${var.project}-chat"
  retention_in_days = var.log_retention_days
}

resource "aws_cloudwatch_log_group" "sfn" {
  name              = "/aws/vendedlogs/states/${var.project}-returns"
  retention_in_days = var.log_retention_days
}

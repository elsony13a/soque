resource "aws_sqs_queue" "orders" {
  name                       = var.orders_queue_name
  visibility_timeout_seconds = 60
  message_retention_seconds  = 345600 # 4 days
  receive_wait_time_seconds  = 0
}

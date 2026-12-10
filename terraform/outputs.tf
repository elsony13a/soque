# القيم اللي لازم تنقلها للتطبيق بعد الـapply.
# من غيرهم الموقع هيبقى بيحاور عناوين ميتة.

output "alb_dns_name" {
  description = "حط القيمة دي في vercel.json مكان الـALB القديم (destination في الـrewrite)."
  value       = aws_lb.main.dns_name
}

output "api_base_url" {
  description = "نفس العنوان بشكل كامل، للاختبار: curl <api_base_url>/health"
  value       = "http://${aws_lb.main.dns_name}"
}

output "cognito_user_pool_id" {
  description = "في frontend/config.js (COGNITO_POOL_ID) وفي env الباك اند COGNITO_USER_POOL_ID."
  value       = aws_cognito_user_pool.main.id
}

output "cognito_client_id" {
  description = "في frontend/config.js (COGNITO_CLIENT_ID) وفي env الباك اند COGNITO_CLIENT_ID."
  value       = aws_cognito_user_pool_client.web.id
}

output "cognito_region" {
  value = var.aws_region
}

output "ecr_repository_url" {
  description = "الـpipeline بيبني ويـpush هنا."
  value       = aws_ecr_repository.app.repository_url
}

output "ecs_cluster_name" {
  value = aws_ecs_cluster.main.name
}

output "ecs_service_name" {
  value = aws_ecs_service.app.name
}

output "state_machine_arn" {
  value = aws_sfn_state_machine.returns.arn
}

output "returns_lambda_name" {
  value = aws_lambda_function.returns.function_name
}

output "media_bucket" {
  value = aws_s3_bucket.media.bucket
}

output "media_bucket_domain" {
  description = "لو فعّلت media_bucket_public_read، ده اللي يتحط في CDN_DOMAIN."
  value       = "${aws_s3_bucket.media.bucket}.s3.${var.aws_region}.amazonaws.com"
}

output "returns_bucket" {
  value = aws_s3_bucket.returns.bucket
}

output "orders_queue_url" {
  value = aws_sqs_queue.orders.url
}

output "chat_websocket_url" {
  description = "في frontend/config.js (CHAT_WS_URL)."
  value       = "wss://${aws_apigatewayv2_api.chat.id}.execute-api.${var.aws_region}.amazonaws.com/${var.chat_stage_name}"
}

output "db_endpoint" {
  description = "عنوان RDS: منه تجيب الـDB_HOST لو حبيت تحطه بنفسك، والـenv بياخده أوتوماتيك."
  value       = aws_db_instance.main.address
}

output "db_name" {
  value = aws_db_instance.main.db_name
}

output "db_username" {
  value = aws_db_instance.main.username
}

output "next_steps" {
  description = "اللي بعد الـapply، بالترتيب."
  value = join("\n", [
    "1. شغّل db/schema.sql و db/seed.sql على الداتابيز (الطريقة في README-AR.md).",
    "2. ابني الصورة واعمل push على ECR، أو شغّل الـpipeline.",
    "3. حدّث vercel.json بالـalb_dns_name واعمل deploy للفرونت.",
    "4. حدّث frontend/config.js بالـcognito_user_pool_id و cognito_client_id و chat_websocket_url.",
    "5. اعمل user من الكونسول وضيفه على group admins.",
  ])
}

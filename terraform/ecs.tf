locals {
  backend_image = "${aws_ecr_repository.app.repository_url}:${var.image_tag}"

  # Every variable the backend reads (backend/src/config.js). A missing one silently
  # changes behaviour: no STATE_MACHINE_ARN turns the returns workflow off, no
  # ORDERS_QUEUE_URL stops the invoice email, no CORS_ORIGIN blocks the site.
  backend_env = [
    { name = "PORT", value = "8080" },
    { name = "AWS_REGION", value = var.aws_region },
    { name = "DB_HOST", value = aws_db_instance.main.address },
    { name = "DB_PORT", value = "3306" },
    { name = "DB_NAME", value = var.db_name },
    { name = "DB_USER", value = var.db_username },
    { name = "DB_SSL", value = "true" },
    { name = "AUTH_MODE", value = "cognito" },
    { name = "COGNITO_USER_POOL_ID", value = aws_cognito_user_pool.main.id },
    { name = "COGNITO_CLIENT_ID", value = aws_cognito_user_pool_client.web.id },
    { name = "CART_TABLE", value = aws_dynamodb_table.carts.name },
    { name = "REVIEWS_TABLE", value = aws_dynamodb_table.reviews.name },
    { name = "MEDIA_BUCKET", value = aws_s3_bucket.media.bucket },
    { name = "CDN_DOMAIN", value = local.cdn_domain },
    { name = "RETURNS_BUCKET", value = aws_s3_bucket.returns.bucket },
    { name = "FLOW_TABLE", value = aws_dynamodb_table.returns_flow.name },
    { name = "STATE_MACHINE_ARN", value = aws_sfn_state_machine.returns.arn },
    { name = "ORDERS_QUEUE_URL", value = aws_sqs_queue.orders.url },
    { name = "ENABLE_MOCK_PAY", value = var.enable_mock_pay ? "true" : "false" },
    { name = "REFUND_MODE", value = var.refund_mode },
    { name = "CORS_ORIGIN", value = var.frontend_origin },
    { name = "RETURN_WINDOW_DAYS", value = tostring(var.return_window_days) },
    { name = "RESERVATION_MINUTES", value = tostring(var.reservation_minutes) },
  ]

  backend_secrets = [
    { name = "DB_PASSWORD", valueFrom = aws_secretsmanager_secret.db_password.arn },
    { name = "PAYMENT_WEBHOOK_SECRET", valueFrom = aws_secretsmanager_secret.webhook.arn },
  ]
}

resource "aws_ecs_cluster" "main" {
  name = var.ecs_cluster_name
}

resource "aws_ecs_task_definition" "app" {
  family                   = "${var.project}-backend"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = var.task_cpu
  memory                   = var.task_memory
  execution_role_arn       = aws_iam_role.ecs_execution.arn
  task_role_arn            = aws_iam_role.ecs_task.arn

  container_definitions = jsonencode([{
    name      = "souqy-backend"
    image     = local.backend_image
    essential = true

    portMappings = [{
      containerPort = 8080
      protocol      = "tcp"
    }]

    environment = local.backend_env
    secrets     = local.backend_secrets

    logConfiguration = {
      logDriver = "awslogs"
      options = {
        "awslogs-group"         = aws_cloudwatch_log_group.backend.name
        "awslogs-region"        = var.aws_region
        "awslogs-stream-prefix" = "backend"
      }
    }
  }])
}

resource "aws_ecs_service" "app" {
  name            = var.ecs_service_name
  cluster         = aws_ecs_cluster.main.id
  task_definition = aws_ecs_task_definition.app.arn
  desired_count   = var.desired_count
  launch_type     = "FARGATE"

  # Public subnet + public IP = no NAT gateway. Inbound is still only the ALB.
  network_configuration {
    subnets          = aws_subnet.public[*].id
    security_groups  = [aws_security_group.ecs.id]
    assign_public_ip = true
  }

  load_balancer {
    target_group_arn = aws_lb_target_group.app.arn
    container_name   = "souqy-backend"
    container_port   = 8080
  }

  deployment_minimum_healthy_percent = 0
  deployment_maximum_percent         = 200

  # No ignore_changes on task_definition: when the pipeline pushes a new image tag the
  # task definition becomes a new revision and this service has to follow it, otherwise
  # the deploy is green and the old container keeps running.
  depends_on = [aws_lb_listener.http]
}

variable "aws_region" {
  description = "AWS region for the whole stack."
  type        = string
  default     = "us-east-1"
}

variable "project" {
  description = "Name prefix used for resources and tags."
  type        = string
  default     = "souqy"
}

# ---------------- network ----------------
variable "vpc_cidr" {
  description = "CIDR block for the new VPC."
  type        = string
  default     = "10.20.0.0/16"
}

variable "public_subnet_count" {
  description = "Number of public subnets (one per AZ). Two is the minimum for RDS and the ALB."
  type        = number
  default     = 2
}

# ---------------- images / containers ----------------
variable "ecr_repository_name" {
  description = "ECR repository name. The pipeline pushes here."
  type        = string
  default     = "soque"
}

variable "image_tag" {
  description = "Tag the task definition uses. The pipeline overrides it with the git SHA."
  type        = string
  default     = "latest"
}

variable "ecs_cluster_name" {
  description = "ECS cluster name."
  type        = string
  default     = "souqy-cluster"
}

variable "ecs_service_name" {
  description = "ECS service name."
  type        = string
  default     = "souqy-backend"
}

variable "task_cpu" {
  description = "Fargate task CPU units."
  type        = string
  default     = "512"
}

variable "task_memory" {
  description = "Fargate task memory in MB."
  type        = string
  default     = "1024"
}

variable "desired_count" {
  description = "How many backend tasks to run."
  type        = number
  default     = 1
}

# ---------------- database ----------------
variable "db_identifier" {
  description = "RDS instance identifier."
  type        = string
  default     = "souqy-db"
}

variable "db_name" {
  description = "MySQL database name."
  type        = string
  default     = "souqy"
}

variable "db_username" {
  description = "MySQL master username."
  type        = string
  default     = "souqy"
}

variable "db_instance_class" {
  description = "RDS instance class (Free Tier: db.t3.micro)."
  type        = string
  default     = "db.t3.micro"
}

variable "db_allocated_storage" {
  description = "RDS storage in GB (Free Tier: 20)."
  type        = number
  default     = 20
}

variable "db_publicly_accessible" {
  description = "Give RDS a public endpoint so you can load db/schema.sql from your laptop. Keep false once the schema is loaded."
  type        = bool
  default     = false
}

variable "db_skip_final_snapshot" {
  description = "true = terraform destroy deletes the database with no snapshot. Keep false unless you are throwing the data away."
  type        = bool
  default     = false
}

# ---------------- app config ----------------
variable "frontend_origin" {
  description = "The Vercel origin allowed by CORS and by the S3 upload policies."
  type        = string
  default     = "https://frontend-nu-three-eyxvghjulw.vercel.app"
}

variable "enable_mock_pay" {
  description = "ENABLE_MOCK_PAY in the container: lets the checkout page simulate the gateway."
  type        = bool
  default     = true
}

variable "refund_mode" {
  description = "REFUND_MODE in the container and in the returns Lambda. Must be exactly mock until a real gateway is wired in src/refund.js."
  type        = string
  default     = "mock"
}

variable "return_window_days" {
  description = "RETURN_WINDOW_DAYS for buyer returns."
  type        = number
  default     = 14
}

variable "reservation_minutes" {
  description = "RESERVATION_MINUTES: how long an unpaid order holds stock."
  type        = number
  default     = 15
}

# ---------------- storage / messaging ----------------
variable "orders_queue_name" {
  description = "SQS queue the backend publishes paid orders to. Your existing queue is elsony-queue; the Lambda trigger uses this name."
  type        = string
  default     = "elsony-queue"
}

variable "media_bucket_public_read" {
  description = "Serve product images straight from S3. Off by default because the account may block public buckets; see the README for the one-line switch."
  type        = bool
  default     = false
}

# ---------------- lambdas / chat ----------------
variable "deploy_order_worker" {
  description = "Set true only after lambda/order-worker/index.js exists (export it from the old Lambda in the console first)."
  type        = bool
  default     = false
}

variable "order_worker_from_email" {
  description = "FROM_EMAIL for souqy-order-worker. Must be a verified SES identity."
  type        = string
  default     = ""
}

variable "chat_stage_name" {
  description = "Stage name of the chat WebSocket API."
  type        = string
  default     = "prod"
}

variable "log_retention_days" {
  description = "CloudWatch log retention for every log group."
  type        = number
  default     = 14
}

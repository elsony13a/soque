# Nothing hardcoded: both secrets are generated here, stored in Secrets Manager, and the
# container reads them with `secrets`/`valueFrom`, so they never appear in the task
# definition, in the repo, or in `terraform plan` output.

resource "random_password" "db" {
  length           = 24
  special          = true
  override_special = "!#%*+-_=?"
}

resource "aws_secretsmanager_secret" "db_password" {
  name                    = "${var.project}/db-password"
  recovery_window_in_days = 0
}

resource "aws_secretsmanager_secret_version" "db_password" {
  secret_id     = aws_secretsmanager_secret.db_password.id
  secret_string = random_password.db.result
}

resource "random_password" "webhook" {
  length  = 40
  special = false
}

resource "aws_secretsmanager_secret" "webhook" {
  name                    = "${var.project}/payment-webhook-secret"
  recovery_window_in_days = 0
}

resource "aws_secretsmanager_secret_version" "webhook" {
  secret_id     = aws_secretsmanager_secret.webhook.id
  secret_string = random_password.webhook.result
}

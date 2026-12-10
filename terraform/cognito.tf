resource "aws_cognito_user_pool" "main" {
  name = "${var.project}-users"

  # The site signs in with email only (the pool must not expect a username).
  username_attributes      = ["email"]
  auto_verified_attributes = ["email"]

  username_configuration {
    case_sensitive = false
  }

  schema {
    name                = "email"
    attribute_data_type = "String"
    required            = true
    mutable             = true

    string_attribute_constraints {
      min_length = 5
      max_length = 254
    }
  }

  password_policy {
    minimum_length                   = 8
    require_lowercase                = true
    require_uppercase                = true
    require_numbers                  = true
    require_symbols                  = false
    temporary_password_validity_days = 7
  }

  admin_create_user_config {
    allow_admin_create_user_only = false
  }

  mfa_configuration = "OFF"

  account_recovery_setting {
    recovery_mechanism {
      name     = "verified_email"
      priority = 1
    }
  }
}

resource "aws_cognito_user_pool_client" "web" {
  name         = "${var.project}-web"
  user_pool_id = aws_cognito_user_pool.main.id

  # The frontend calls Cognito directly with USER_PASSWORD_AUTH; a client secret would
  # break that, and a static site cannot keep one anyway.
  generate_secret = false

  explicit_auth_flows = [
    "ALLOW_USER_PASSWORD_AUTH",
    "ALLOW_USER_SRP_AUTH",
    "ALLOW_REFRESH_TOKEN_AUTH",
  ]

  prevent_user_existence_errors = "ENABLED"
  enable_token_revocation       = true
}

# Roles the backend checks from the verified ID token: auth.js GROUPS.
resource "aws_cognito_user_group" "admins" {
  name         = "admins"
  user_pool_id = aws_cognito_user_pool.main.id
  description  = "Full admin: merchant applications, product review, bans"
}

resource "aws_cognito_user_group" "merchants" {
  name         = "merchants"
  user_pool_id = aws_cognito_user_pool.main.id
  description  = "Sellers: their own products, orders and returns"
}

resource "aws_cognito_user_group" "returns_team" {
  name         = "returns-team"
  user_pool_id = aws_cognito_user_pool.main.id
  description  = "Reviews return requests and confirms received items"
}

resource "aws_cognito_user_group" "support_team" {
  name         = "support-team"
  user_pool_id = aws_cognito_user_pool.main.id
  description  = "Support inbox"
}

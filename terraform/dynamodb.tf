# carts: one item per user
resource "aws_dynamodb_table" "carts" {
  name         = "${var.project}-carts"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "userId"

  attribute {
    name = "userId"
    type = "S"
  }
}

# reviews: partition = product id, sort = user id (one review per buyer per product)
resource "aws_dynamodb_table" "reviews" {
  name         = "${var.project}-reviews"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "productId"
  range_key    = "userId"

  attribute {
    name = "productId"
    type = "S"
  }

  attribute {
    name = "userId"
    type = "S"
  }
}

# The Step Functions task tokens live here: pk = return#<id>, sk = task#review | task#pickup.
# The returns Lambda writes the rows, the backend reads and clears them.
resource "aws_dynamodb_table" "returns_flow" {
  name         = "${var.project}-returns-flow"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "pk"
  range_key    = "sk"

  attribute {
    name = "pk"
    type = "S"
  }

  attribute {
    name = "sk"
    type = "S"
  }

  ttl {
    attribute_name = "ttl"
    enabled        = true
  }
}

# Support chat: connections and messages, same shape as lambda/chat/template.yaml.
resource "aws_dynamodb_table" "chat" {
  name         = "${var.project}-chat"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "pk"
  range_key    = "sk"

  attribute {
    name = "pk"
    type = "S"
  }

  attribute {
    name = "sk"
    type = "S"
  }

  ttl {
    attribute_name = "ttl"
    enabled        = true
  }
}

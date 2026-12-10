locals {
  account_id          = data.aws_caller_identity.current.account_id
  media_bucket_name   = "${var.project}-media-${local.account_id}"
  returns_bucket_name = "${var.project}-returns-${local.account_id}"

  # The frontend builds product image URLs from this. Empty means "No photo" in the UI.
  cdn_domain = var.media_bucket_public_read ? "${local.media_bucket_name}.s3.${var.aws_region}.amazonaws.com" : ""
}

# ---------------- product images ----------------
resource "aws_s3_bucket" "media" {
  bucket = local.media_bucket_name
}

resource "aws_s3_bucket_public_access_block" "media" {
  bucket = aws_s3_bucket.media.id

  block_public_acls       = true
  block_public_policy     = !var.media_bucket_public_read
  ignore_public_acls      = true
  restrict_public_buckets = !var.media_bucket_public_read
}

resource "aws_s3_bucket_cors_configuration" "media" {
  bucket = aws_s3_bucket.media.id

  cors_rule {
    allowed_methods = ["PUT", "POST", "GET"]
    allowed_origins = [var.frontend_origin, "http://localhost:8080", "http://127.0.0.1:8080"]
    allowed_headers = ["*"]
    expose_headers  = ["ETag"]
    max_age_seconds = 3000
  }
}

resource "aws_s3_bucket_policy" "media_public_read" {
  count = var.media_bucket_public_read ? 1 : 0

  bucket = aws_s3_bucket.media.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "PublicReadProducts"
      Effect    = "Allow"
      Principal = "*"
      Action    = "s3:GetObject"
      Resource  = "${aws_s3_bucket.media.arn}/products/*"
    }]
  })

  depends_on = [aws_s3_bucket_public_access_block.media]
}

# ---------------- return photos (private) ----------------
resource "aws_s3_bucket" "returns" {
  bucket = local.returns_bucket_name
}

resource "aws_s3_bucket_public_access_block" "returns" {
  bucket = aws_s3_bucket.returns.id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_cors_configuration" "returns" {
  bucket = aws_s3_bucket.returns.id

  cors_rule {
    allowed_methods = ["PUT", "POST"]
    allowed_origins = [var.frontend_origin, "http://localhost:8080", "http://127.0.0.1:8080"]
    allowed_headers = ["*"]
    expose_headers  = ["ETag"]
    max_age_seconds = 3000
  }
}

# Return photos are evidence, not content: they expire after ~90 days.
resource "aws_s3_bucket_lifecycle_configuration" "returns" {
  bucket = aws_s3_bucket.returns.id

  rule {
    id     = "expire-return-photos"
    status = "Enabled"

    filter {}

    expiration {
      days = 90
    }
  }
}

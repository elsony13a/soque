terraform {
  required_version = ">= 1.5.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.60"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
    archive = {
      source  = "hashicorp/archive"
      version = "~> 2.4"
    }
  }

  # State بعيد: لو شغال من GitHub Actions لازم S3 + DynamoDB lock.
  # انسخ الملف ده لـ terraform/backend.tf بعد ما تعمل الـbucket والـtable.
  # لو شغال من جهازك بس، سيبها معلّقة.
  #
  # backend "s3" {
  #   bucket         = "souqy-tfstate-073276525471"
  #   key            = "souqy/terraform.tfstate"
  #   region         = "us-east-1"
  #   dynamodb_table = "souqy-tf-lock"
  #   encrypt        = true
  # }
}

provider "aws" {
  region = var.aws_region

  default_tags {
    tags = {
      Project   = var.project
      ManagedBy = "terraform"
    }
  }
}

data "aws_caller_identity" "current" {}
data "aws_availability_zones" "available" {
  state = "available"
}

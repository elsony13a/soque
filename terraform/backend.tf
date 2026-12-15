terraform {
  backend "s3" {
    bucket         = "souqy-tfstate-073276525471"
    key            = "souqy/terraform.tfstate"
    region         = "us-east-1"
    dynamodb_table = "souqy-tf-lock"
    encrypt        = true
  }
}
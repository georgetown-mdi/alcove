# The AWS provider reads its credentials from the environment (AWS_PROFILE),
# and refuses any account but the one named in terraform.tfvars.

provider "aws" {
  region              = "us-west-2"
  allowed_account_ids = [var.account_id]

  default_tags {
    tags = {
      "alcove:root" = "account"
    }
  }
}

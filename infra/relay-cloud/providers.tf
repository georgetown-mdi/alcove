# The AWS provider reads its credentials from the environment (AWS_PROFILE or
# the AWS_* variables) and refuses any account but the one named in
# terraform.tfvars. The relay apply role can change or delete only a resource
# tagged alcove:root = relay (infra/account/README.md, Relay apply role).

provider "aws" {
  region              = "us-west-2"
  allowed_account_ids = [var.account_id]

  default_tags {
    tags = {
      "alcove:root" = "relay"
    }
  }
}

# The Cloudflare provider; it reads CLOUDFLARE_API_TOKEN from the environment.

provider "cloudflare" {}

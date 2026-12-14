# Every account-specific value is a variable with no default, so a missing
# terraform.tfvars fails the plan rather than falling back to a guess.

variable "account_id" {
  type        = string
  description = "The member account every resource in this root is in. The provider refuses credentials for any other account."

  validation {
    condition     = can(regex("^[0-9]{12}$", var.account_id))
    error_message = "account_id must be a 12-digit AWS account id."
  }
}

variable "state_bucket_name" {
  type        = string
  description = "The S3 bucket that holds the state of every root: this one, infra/hosted and infra/relay. Bucket names are global, so the name is chosen once and never changed."
}

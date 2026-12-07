# Every account-specific value is a variable with no default, so a missing
# terraform.tfvars fails the plan rather than falling back to a guess.

variable "cloudflare_zone_id" {
  type        = string
  description = "The Cloudflare zone every name in this root is in. Its settings apply to every name in the zone, not only these."
}

variable "public_names" {
  type        = map(string)
  description = "The fully qualified name Cloudflare serves each deployment on, keyed production and staging."

  validation {
    condition     = toset(keys(var.public_names)) == toset(["production", "staging"])
    error_message = "public_names must have exactly the keys production and staging."
  }
}

variable "cloudflare_account_id" {
  type        = string
  description = "The Cloudflare account the Pages projects are in: the deploy workflows' CLOUDFLARE_ACCOUNT_ID secret."
}

variable "pages_project_name" {
  type        = string
  description = "The Cloudflare Pages project the hosted site is uploaded to: the deploy workflow's CLOUDFLARE_PAGES_PROJECT variable."
}

variable "site_pages_project_name" {
  type        = string
  description = "The Cloudflare Pages project the project site is uploaded to: site_deploy.yaml's CLOUDFLARE_SITE_PAGES_PROJECT variable."
}

variable "site_name" {
  type        = string
  description = "The name the project site is served on: the zone apex."
}

variable "demo_pages_project_name" {
  type        = string
  description = "The Cloudflare Pages project the demo site is uploaded to: the deploy workflow's CLOUDFLARE_DEMO_PAGES_PROJECT variable."
}

variable "demo_name" {
  type        = string
  description = "The name the demo site is served on."
}

variable "dns_only_names" {
  type        = set(string)
  description = "The names in the zone whose address records this root does not declare: the relay host's DNS-only names, each one a name on a certificate the relay host renews. Each gets the zone's no-mail records, and an _acme-challenge CNAME into the challenge zone once acme_challenge_domain is set."
}

# Empty by default, so a plan works before the domain is registered. A CNAME
# into an unregistered domain lets whoever registers it obtain certificates for
# the delegated names, so no record exists until this is set.
variable "acme_challenge_domain" {
  type        = string
  default     = ""
  description = "The registered domain whose Cloudflare zone holds the relay host's ACME DNS-01 challenge records, and nothing else. Empty declares no _acme-challenge CNAME. Set it only after the domain is registered and its zone added."
}

variable "second_zone_id" {
  type        = string
  default     = ""
  description = "The id of a second Cloudflare zone this root declares settings and records in (README.md, The second zone). Empty declares nothing in it. Set it only once the zone is in the project's account. Its settings apply to every name in that zone."
}

variable "second_zone_apex" {
  type        = string
  default     = ""
  description = "The second zone's apex name. Required when second_zone_id is set."
}

variable "second_zone_public_names" {
  type        = map(string)
  default     = {}
  description = "The fully qualified names in the second zone the web application is also served on, keyed production and staging as public_names is. Required when second_zone_id is set."

  validation {
    condition     = length(var.second_zone_public_names) == 0 || toset(keys(var.second_zone_public_names)) == toset(["production", "staging"])
    error_message = "second_zone_public_names must be empty or have exactly the keys production and staging."
  }
}

variable "second_zone_demo_name" {
  type        = string
  default     = ""
  description = "The name in the second zone the demo site is also served on. Required when second_zone_id is set."
}

variable "second_zone_dnssec" {
  type        = bool
  default     = false
  description = "Whether this root turns DNSSEC on in the second zone and manages it. Set it only once the zone is in the project's account, then publish the DS record (README.md, The second zone)."
}

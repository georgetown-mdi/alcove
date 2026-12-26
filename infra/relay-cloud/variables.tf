# Every account-specific value but second_zone is a variable with no default, so
# a missing terraform.tfvars fails the plan rather than reaching a wrong account.

locals {
  relay_name_keys = toset(["turn", "signal", "relay", "registrar"])
}

variable "account_id" {
  type        = string
  description = "The AWS member account every AWS resource in this root is in. The provider refuses credentials for any other account."

  validation {
    condition     = can(regex("^[0-9]{12}$", var.account_id))
    error_message = "account_id must be a 12-digit AWS account id."
  }
}

variable "cloudflare_zone_id" {
  type        = string
  description = "The Cloudflare zone the relay's four names are in: the zone infra/hosted's cloudflare_zone_id names."
}

variable "relay_names" {
  type        = map(string)
  description = "The relay host's four DNS-only names, fully qualified, keyed turn, signal, relay and registrar: the names in infra/hosted's dns_only_names."

  validation {
    condition     = toset(keys(var.relay_names)) == local.relay_name_keys
    error_message = "relay_names must have exactly the keys turn, signal, relay and registrar."
  }
}

variable "relay_record_ids" {
  type        = map(string)
  description = "The Cloudflare record id of each relay name's existing A record, keyed as relay_names, so the first plan imports the records instead of creating them."

  validation {
    condition     = toset(keys(var.relay_record_ids)) == local.relay_name_keys
    error_message = "relay_record_ids must have exactly the keys turn, signal, relay and registrar."
  }
}

variable "second_zone" {
  type = object({
    zone_id     = string
    relay_names = map(string)
  })
  default     = null
  description = "A second Cloudflare zone the relay's names are also in: its id, infra/hosted's second_zone_id, and the four fully qualified names, keyed as relay_names. Unset declares nothing in it."

  validation {
    condition     = var.second_zone == null ? true : can(regex("^[0-9a-f]{32}$", var.second_zone.zone_id))
    error_message = "second_zone.zone_id must be a Cloudflare zone id, 32 lowercase hex characters. Leave second_zone out to declare no second zone."
  }

  validation {
    condition     = var.second_zone == null ? true : toset(keys(var.second_zone.relay_names)) == local.relay_name_keys
    error_message = "second_zone.relay_names must have exactly the keys turn, signal, relay and registrar."
  }
}

variable "relay_record_address" {
  type        = string
  description = "The IPv4 address the relay's names resolve to, in both zones, normally this root's relay_address output."

  validation {
    condition     = can(cidrnetmask("${var.relay_record_address}/32"))
    error_message = "relay_record_address must be an IPv4 address."
  }
}

variable "alarm_email" {
  type        = string
  description = "The address the alarm topic emails. AWS sends it a confirmation link, and the topic emails it nothing until the link is followed."
}

variable "ssh_source_cidrs" {
  type        = list(string)
  description = "The IPv4 CIDR blocks admitted to TCP 22: the owner's address only. Empty opens no port 22; the host is administered over SSM."
}

variable "registrar_port" {
  type        = number
  description = "The registrar's own port, ALCOVE_RELAY_REGISTRAR_PORT in the host's relay.env (8443 where unset; relay.env.example sets 8444). Opened only to registrar_port_source_cidrs."

  validation {
    condition     = var.registrar_port != 8443
    error_message = "registrar_port cannot be 8443: the broker holds 8443 on this host (infra/broker/README.md)."
  }
}

variable "registrar_port_source_cidrs" {
  type        = list(string)
  description = "The IPv4 CIDR blocks admitted to registrar_port: the operator's addresses still configured with the registrar's own port. Empty opens no rule for it; a client configured with the registrar's name reaches it on 443."
}

variable "network_out_alarm_bytes" {
  type        = number
  description = "The alcove-relay-network-out threshold: the largest hourly NetworkOut sum of the relay instance in the last full month (infra/relay/README.md, The alarms)."
}

variable "demo_box" {
  type        = bool
  default     = false
  description = "Whether the demo SFTP server's instance is declared. Set it to true only once infra/account, with the role alcove-demo-instance, is applied: a plan fails without that role. Setting it back to false deletes the instance."
}

variable "relay_total_quota" {
  type        = number
  description = "ALCOVE_RELAY_TOTAL_QUOTA in the host's relay.env. The full-relay alarm fires at it, and the tokenless-enrollment alarm above 30 times it (infra/relay/README.md, The alarms)."
}

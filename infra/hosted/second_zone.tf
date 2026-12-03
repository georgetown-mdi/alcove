# The second zone's baseline: the zone settings, www redirect, no-mail records,
# CAA and DNSSEC that cloudflare.tf and zone.tf declare for the first zone.
# Empty second_zone_id declares none of it.

locals {
  second_zone_enabled = var.second_zone_id != ""
  second_zone_www     = "www.${var.second_zone_apex}"

  second_zone_mail_refusing_names = local.second_zone_enabled ? toset([var.second_zone_apex, local.second_zone_www]) : toset([])

  # The first zone's issuers: Google Trust Services for Cloudflare's edge and
  # Pages certificates, and Let's Encrypt for the relay host's names, which
  # renew from it once they are in this zone (README.md, The second zone).
  second_zone_caa_issuers = local.second_zone_enabled ? toset(["letsencrypt.org", "pki.goog"]) : toset([])
}

resource "cloudflare_zone_setting" "second_zone_ssl" {
  count = local.second_zone_enabled ? 1 : 0

  zone_id    = var.second_zone_id
  setting_id = "ssl"
  value      = "strict"

  lifecycle {
    precondition {
      condition     = var.second_zone_apex != ""
      error_message = "second_zone_apex must be set when second_zone_id is."
    }
  }
}

resource "cloudflare_zone_setting" "second_zone_always_use_https" {
  count = local.second_zone_enabled ? 1 : 0

  zone_id    = var.second_zone_id
  setting_id = "always_use_https"
  value      = "on"
}

resource "cloudflare_zone_setting" "second_zone_hsts" {
  count = local.second_zone_enabled ? 1 : 0

  zone_id    = var.second_zone_id
  setting_id = "security_header"
  value = {
    strict_transport_security = {
      enabled            = true
      max_age            = 15552000
      include_subdomains = false
      preload            = false
      nosniff            = false
    }
  }
}

resource "cloudflare_zone_setting" "second_zone_min_tls_version" {
  count = local.second_zone_enabled ? 1 : 0

  zone_id    = var.second_zone_id
  setting_id = "min_tls_version"
  value      = "1.2"
}

# As www in zone.tf: the edge answers every request with the redirect below,
# and 100:: is the IPv6 discard prefix.
resource "cloudflare_dns_record" "second_zone_www" {
  count = local.second_zone_enabled ? 1 : 0

  zone_id = var.second_zone_id
  name    = local.second_zone_www
  type    = "AAAA"
  content = "100::"
  proxied = true
  ttl     = 1

  lifecycle {
    prevent_destroy = true
  }
}

# The second zone's entry point for the redirect phase: every redirect rule
# for that zone belongs in this resource.
resource "cloudflare_ruleset" "second_zone_redirects" {
  count = local.second_zone_enabled ? 1 : 0

  zone_id = var.second_zone_id
  name    = "Zone redirects"
  kind    = "zone"
  phase   = "http_request_dynamic_redirect"

  rules = [
    {
      ref         = "www_to_apex"
      description = "www to the apex, same path and query"
      expression  = "(http.host eq \"${local.second_zone_www}\")"
      action      = "redirect"
      action_parameters = {
        from_value = {
          status_code           = 301
          preserve_query_string = true
          target_url = {
            expression = "concat(\"https://${var.second_zone_apex}\", http.request.uri.path)"
          }
        }
      }
    },
  ]
}

resource "cloudflare_dns_record" "second_zone_null_mx" {
  for_each = local.second_zone_mail_refusing_names

  zone_id  = var.second_zone_id
  name     = each.value
  type     = "MX"
  content  = "."
  priority = 0
  ttl      = 1
}

resource "cloudflare_dns_record" "second_zone_spf" {
  for_each = local.second_zone_mail_refusing_names

  zone_id = var.second_zone_id
  name    = each.value
  type    = "TXT"
  content = "v=spf1 -all"
  ttl     = 1
}

resource "cloudflare_dns_record" "second_zone_dmarc" {
  count = local.second_zone_enabled ? 1 : 0

  zone_id = var.second_zone_id
  name    = "_dmarc.${var.second_zone_apex}"
  type    = "TXT"
  content = "v=DMARC1; p=reject"
  ttl     = 1
}

resource "cloudflare_dns_record" "second_zone_caa" {
  for_each = local.second_zone_caa_issuers

  zone_id = var.second_zone_id
  name    = var.second_zone_apex
  type    = "CAA"
  ttl     = 1
  data = {
    flags = 0
    tag   = "issue"
    value = each.value
  }
}

# Off by default: this root manages the zone's DNSSEC only once the zone is in
# the project's account, and the DS record is published after that (README.md,
# The second zone). Turning it off follows the order in README.md, DNSSEC.
resource "cloudflare_zone_dnssec" "second_zone" {
  count = local.second_zone_enabled && var.second_zone_dnssec ? 1 : 0

  zone_id = var.second_zone_id
  status  = "active"

  lifecycle {
    prevent_destroy = true
  }
}

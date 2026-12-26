# The second zone's site names: the web application's two public names, the
# project site at the apex and the demo site, each a proxied record to the same
# pages.dev name as its first-zone counterpart and a custom domain of the same
# Pages project. Empty second_zone_id declares none of it.

locals {
  second_zone_public_names = local.second_zone_enabled ? var.second_zone_public_names : {}
}

resource "cloudflare_dns_record" "second_zone_public_name" {
  for_each = local.second_zone_public_names

  zone_id = var.second_zone_id
  name    = each.value
  type    = "CNAME"
  content = local.pages_names[each.key]
  proxied = true
  ttl     = 1

  lifecycle {
    prevent_destroy = true
  }
}

resource "cloudflare_pages_domain" "second_zone_public_name" {
  for_each = local.second_zone_public_names

  account_id   = var.cloudflare_account_id
  project_name = cloudflare_pages_project.hosted.name
  name         = each.value
}

# A CNAME at the apex is served by Cloudflare's CNAME flattening.
resource "cloudflare_dns_record" "second_zone_site_name" {
  count = local.second_zone_enabled ? 1 : 0

  zone_id = var.second_zone_id
  name    = var.second_zone_apex
  type    = "CNAME"
  content = cloudflare_pages_project.site.subdomain
  proxied = true
  ttl     = 1

  lifecycle {
    prevent_destroy = true

    precondition {
      condition = length(var.second_zone_public_names) > 0 && alltrue([
        for name in concat([var.second_zone_apex, var.second_zone_demo_name], values(var.second_zone_public_names)) : name != ""
      ])
      error_message = "Set second_zone_apex, second_zone_demo_name, and both names in second_zone_public_names with second_zone_id: at least one is empty."
    }
  }
}

resource "cloudflare_pages_domain" "second_zone_site" {
  count = local.second_zone_enabled ? 1 : 0

  account_id   = var.cloudflare_account_id
  project_name = cloudflare_pages_project.site.name
  name         = var.second_zone_apex
}

# No name points at the demo project's staging alias, as in the first zone.
resource "cloudflare_dns_record" "second_zone_demo_name" {
  count = local.second_zone_enabled ? 1 : 0

  zone_id = var.second_zone_id
  name    = var.second_zone_demo_name
  type    = "CNAME"
  content = cloudflare_pages_project.demo.subdomain
  proxied = true
  ttl     = 1

  lifecycle {
    prevent_destroy = true
  }
}

resource "cloudflare_pages_domain" "second_zone_demo" {
  count = local.second_zone_enabled ? 1 : 0

  account_id   = var.cloudflare_account_id
  project_name = cloudflare_pages_project.demo.name
  name         = var.second_zone_demo_name
}

# The relay host's four names, DNS-only: TURN over TLS and the front's
# TLS-ALPN-01 validations are answered at the name's own address. The records
# already exist in the zone, so the first plan imports them. Their address
# comes from relay_record_address, not the Elastic IP, so a client is moved to
# this root's instance only by a reviewed change of that variable.

import {
  for_each = var.relay_record_ids

  to = cloudflare_dns_record.relay_name[each.key]
  id = "${var.cloudflare_zone_id}/${each.value}"
}

resource "cloudflare_dns_record" "relay_name" {
  for_each = var.relay_names

  zone_id = var.cloudflare_zone_id
  name    = each.value
  type    = "A"
  content = var.relay_record_address
  proxied = false
  ttl     = 1

  lifecycle {
    prevent_destroy = true
  }
}

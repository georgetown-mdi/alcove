#!/bin/bash
# Obtain or renew the relay's certificate by ACME TLS-ALPN-01 or DNS-01, as
# ALCOVE_RELAY_ACME_CHALLENGE in acme.env names, then run the deploy hook.
# Idempotent: an ACME client that finds a certificate with life left in it does
# nothing, and the hook then re-owns what is already there and leaves the relay
# running.
#
# TLS-ALPN-01 needs no credential on the host: the 443 front passes the
# authority's validation to lego's listener on loopback (front.conf.tmpl), so
# it is lego only. DNS-01 takes the client and the DNS provider as two
# variables and the provider's credential from acme.env; it is the default
# where ALCOVE_RELAY_ACME_CHALLENGE is unset, so an acme.env written before the
# variable existed renews as it did. Neither is HTTP-01, which would need a
# listener on 80 that exists only to answer the challenge.
#
# A real Let's Encrypt certificate has been issued through this script, by
# DNS-01 through Cloudflare, on the 2026-09-03/04 live run (infra/relay/README.md,
# Design records and tests). TLS-ALPN-01 has not yet issued one on the host.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ETC=/etc/alcove-relay
ENV_FILE="${ALCOVE_RELAY_ENV_FILE:-$ETC/relay.env}"
ACME_ENV="${ALCOVE_RELAY_ACME_ENV:-$ETC/acme.env}"
ACME_HOME="${ALCOVE_RELAY_ACME_HOME:-$ETC/acme}"

die() { printf 'ABORTING: %s\n' "$*" >&2; exit 1; }
log() { printf '[%s] %s\n' "$(date -u +%FT%TZ)" "$*" >&2; }

[ -f "$ENV_FILE" ] || die "no $ENV_FILE; this host has not been installed as a relay"
# shellcheck disable=SC1090
. "$ENV_FILE"
[ -f "$ACME_ENV" ] || die "no $ACME_ENV; copy certs/env.example there, chmod 600, and fill it in"
# Plain (non-exporting) source for this script's own reads below (EMAIL,
# PROVIDER, CLIENT): a `set +a` after an export-all source does not un-export
# variables already exported, so the DNS provider credential would otherwise
# stay in the environment of everything that runs after this point, including
# deploy-hook.sh, which needs no credential. Measured 2026-09-03: a subshell
# opened after `set -a; . "$ACME_ENV"; set +a` still sees the credential. The
# export-all sourcing below is scoped to a subshell around only the ACME
# client invocation instead, so the credential never outlives that command.
# shellcheck disable=SC1090
. "$ACME_ENV"

REALM="${ALCOVE_RELAY_REALM:-}"
[ -n "$REALM" ] || die "ALCOVE_RELAY_REALM is unset in $ENV_FILE"
EMAIL="${ALCOVE_RELAY_ACME_EMAIL:-}"
[ -n "$EMAIL" ] || die "ALCOVE_RELAY_ACME_EMAIL is unset in $ACME_ENV; the authority requires a contact"
PROVIDER="${ALCOVE_RELAY_DNS_PROVIDER:-cloudflare}"
CLIENT="${ALCOVE_RELAY_ACME_CLIENT:-lego}"
CHALLENGE="${ALCOVE_RELAY_ACME_CHALLENGE:-dns-01}"
# The listener the front passes a validation to (render-front.sh,
# ACME_TLS_PORT). install.sh's first issuance, before the front runs, names
# :443 instead.
TLS_ADDRESS="${ALCOVE_RELAY_ACME_TLS_ADDRESS:-127.0.0.1:444}"
case "$CHALLENGE" in
  tls-alpn-01)
    [ "$CLIENT" = lego ] \
      || die "ALCOVE_RELAY_ACME_CHALLENGE is tls-alpn-01 in $ACME_ENV, which this script drives through lego only; set ALCOVE_RELAY_ACME_CLIENT=lego, or ALCOVE_RELAY_ACME_CHALLENGE=dns-01"
    VIA="by TLS-ALPN-01 on $TLS_ADDRESS"
    ;;
  dns-01) VIA="by DNS-01 through $PROVIDER" ;;
  *) die "ALCOVE_RELAY_ACME_CHALLENGE is '$CHALLENGE' in $ACME_ENV; set it to tls-alpn-01 or dns-01" ;;
esac
# Per-client behavior: README.md, Certificates, Delegated renewal.
CHALLENGE_DOMAIN="${ALCOVE_RELAY_ACME_CHALLENGE_DOMAIN:-}"

# The registrar's own name and the WebSocket relay's, where the host's 443
# front routes each, are further names on the same certificate. The realm
# stays the first, which names the client's stored files. A certificate issued
# before a name was set does not cover it until a forced renewal
# (ALCOVE_RELAY_RENEW_FORCE=1) reissues it; verify.sh's probe of that service
# fails until then.
#
# acme.sh gets --challenge-alias after every -d, so each name is paired with
# the alias however acme.sh matches the two.
ACMESH_ALIAS=()
[ -z "$CHALLENGE_DOMAIN" ] || ACMESH_ALIAS=(--challenge-alias "$CHALLENGE_DOMAIN")
LEGO_DOMAINS=(--domains "$REALM")
ACMESH_DOMAINS=(-d "$REALM" ${ACMESH_ALIAS[@]+"${ACMESH_ALIAS[@]}"})
NAMES="$REALM"
for name in "${ALCOVE_RELAY_REGISTRAR_NAME:-}" "${ALCOVE_RELAY_WEBSOCKET_NAME:-}"; do
  if [ -n "$name" ] && [ "$name" != "$REALM" ]; then
    LEGO_DOMAINS+=(--domains "$name")
    ACMESH_DOMAINS+=(-d "$name" ${ACMESH_ALIAS[@]+"${ACMESH_ALIAS[@]}"})
    NAMES="$NAMES and $name"
  fi
done
case "${ALCOVE_RELAY_RENEW_FORCE:-}" in
  '') RENEW_DAYS=30; ACMESH_FORCE=() ;;
  1) RENEW_DAYS=365; ACMESH_FORCE=(--force) ;;
  *) die "ALCOVE_RELAY_RENEW_FORCE is '${ALCOVE_RELAY_RENEW_FORCE}'; set it to 1 to force a renewal, or leave it unset" ;;
esac

install -d -m 700 "$ACME_HOME"

case "$CLIENT" in
  lego)
    command -v lego >/dev/null 2>&1 || die "lego is not installed; see Certificates in infra/relay/README.md"
    # lego v5's `run` covers both the first issuance and every later renewal:
    # it reads the stored certificate and renews only when due (--renew-days),
    # so the timer needs no branch and no state of its own. Measured against
    # lego v5.4.1: the v4 top-level flags moved under `run`, and the v4
    # `renew` command is gone.
    if [ -f "$ACME_HOME/certificates/$REALM.crt" ]; then
      log "renewing the certificate for $NAMES $VIA (renew-days $RENEW_DAYS; no-op outside the window)"
    else
      log "issuing a first certificate for $NAMES $VIA"
    fi
    if [ "$CHALLENGE" = tls-alpn-01 ]; then
      LEGO_SOLVER=(--tls --tls.address "$TLS_ADDRESS")
    else
      LEGO_SOLVER=(--dns "$PROVIDER")
    fi
    # For DNS-01 the provider credential must reach lego's process
    # environment: a plain `.` sets shell variables the client never sees, so
    # export-all around a second sourcing, scoped to this subshell, the client
    # invocation alone. Measured 2026-09-03 (lego saw no token without it).
    (
      if [ "$CHALLENGE" = dns-01 ]; then
        set -a
        # shellcheck disable=SC1090
        . "$ACME_ENV"
        set +a
      fi
      lego run --accept-tos --email "$EMAIL" "${LEGO_SOLVER[@]}" "${LEGO_DOMAINS[@]}" \
        --path "$ACME_HOME" --renew-days "$RENEW_DAYS"
    )
    SRC_CRT="$ACME_HOME/certificates/$REALM.crt"
    SRC_KEY="$ACME_HOME/certificates/$REALM.key"
    ;;
  acme.sh)
    command -v acme.sh >/dev/null 2>&1 || die "acme.sh is not installed; see Certificates in infra/relay/README.md"
    (
      set -a
      # shellcheck disable=SC1090
      . "$ACME_ENV"
      set +a
      acme.sh --home "$ACME_HOME" --issue --server letsencrypt --dns "dns_$PROVIDER" "${ACMESH_DOMAINS[@]}" \
        --accountemail "$EMAIL" ${ACMESH_FORCE[@]+"${ACMESH_FORCE[@]}"}
    ) || [ $? -eq 2 ] # 2 is acme.sh for "not due for renewal"
    SRC_CRT="$ACME_HOME/$REALM/fullchain.cer"
    SRC_KEY="$ACME_HOME/$REALM/$REALM.key"
    ;;
  *)
    die "ALCOVE_RELAY_ACME_CLIENT is '$CLIENT'; this script drives lego or acme.sh"
    ;;
esac

[ -s "$SRC_CRT" ] && [ -s "$SRC_KEY" ] || die "$CLIENT reported success but left no certificate at $SRC_CRT"

ALCOVE_RELAY_CERT_SOURCE="$SRC_CRT" ALCOVE_RELAY_KEY_SOURCE="$SRC_KEY" "$HERE/deploy-hook.sh"

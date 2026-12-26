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
# DNS-01 through Cloudflare, on the 2026-09-03/04 live run
# (docs/notes/standing-relay-record.md). A forced Let's Encrypt staging issuance
# of every name by TLS-ALPN-01 passed on the host on 2026-12-21.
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

spelled() { printf '%s' "${1%.}" | tr '[:upper:]' '[:lower:]'; }
# The names render-front.sh takes. An ACME client splits a name at a comma and
# issues for a non-ASCII one in its xn-- form, so the certificate never lists
# either as written, and each run would order again.
is_dns_name() {
  local LC_ALL=C
  [[ "$1" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]]
}

# The registrar's names, the WebSocket relay's and TURN's further ones are on
# the same certificate as the realm. The realm stays the first, as given, since
# it names the client's stored files. lego reissues on every run whose names the
# certificate does not cover, due or not; acme.sh only on the first such run.
NAMES=("$REALM")
LISTED="$REALM"
REALM_SPELLED="$(spelled "$REALM")"
is_dns_name "$REALM_SPELLED" || die "ALCOVE_RELAY_REALM is '$REALM' in $ENV_FILE, which is not a DNS name; correct it there and run renew.sh again"
[ "$CLIENT" != lego ] || [ "$REALM" = "$REALM_SPELLED" ] || die "ALCOVE_RELAY_REALM is '$REALM' in $ENV_FILE, and lego gets no certificate for a name written that way; write it as $REALM_SPELLED there and run renew.sh again"
INVALID=()
read -r -d '' -a FURTHER <<< "${ALCOVE_RELAY_REGISTRAR_NAME:-} ${ALCOVE_RELAY_WEBSOCKET_NAME:-} ${ALCOVE_RELAY_TURN_NAMES:-}" || true
for given in ${FURTHER[@]+"${FURTHER[@]}"}; do
  # The form a certificate holds a name in: lego gets no certificate for one
  # spelled any other way.
  name="$(spelled "$given")"
  if ! is_dns_name "$name"; then
    INVALID+=("$given")
  elif [ "$name" != "$REALM_SPELLED" ]; then
    NAMES+=("$name")
    LISTED="$LISTED and $name"
  fi
done
INVALID_REPORT="$ENV_FILE lists ${INVALID[*]:-}, which is not a DNS name, so the certificate is ordered without it. Correct it there and run renew.sh again: put spaces, not commas, between names, and write a name with letters outside a-z in its xn-- form"
[ "${#INVALID[@]}" -eq 0 ] || log "$INVALID_REPORT"
RENEW_WINDOW=30
case "${ALCOVE_RELAY_RENEW_FORCE:-}" in
  '') RENEW_DAYS="$RENEW_WINDOW"; ACMESH_FORCE=() ;;
  1) RENEW_DAYS=365; ACMESH_FORCE=(--force) ;;
  *) die "ALCOVE_RELAY_RENEW_FORCE is '${ALCOVE_RELAY_RENEW_FORCE}'; set it to 1 to force a renewal, or leave it unset" ;;
esac

install -d -m 700 "$ACME_HOME"

case "$CLIENT" in
  lego)
    command -v lego >/dev/null 2>&1 || die "lego is not installed; see Certificates in infra/relay/README.md"
    SRC_CRT="$ACME_HOME/certificates/$REALM.crt"
    SRC_KEY="$ACME_HOME/certificates/$REALM.key"
    if [ "$CHALLENGE" = tls-alpn-01 ]; then
      LEGO_SOLVER=(--tls --tls.address "$TLS_ADDRESS")
    else
      LEGO_SOLVER=(--dns "$PROVIDER")
    fi
    ;;
  acme.sh)
    command -v acme.sh >/dev/null 2>&1 || die "acme.sh is not installed; see Certificates in infra/relay/README.md"
    ;;
  *)
    die "ALCOVE_RELAY_ACME_CLIENT is '$CLIENT'; this script drives lego or acme.sh"
    ;;
esac

# Sets SRC_CRT and SRC_KEY for acme.sh, which stores a certificate with its
# default ECC key in <realm>_ecc/ and leaves an older RSA one in <realm>/. A
# failed order leaves <realm>_ecc/ with no certificate.
find_certificate() {
  [ "$CLIENT" = acme.sh ] || return 0
  local dir="$ACME_HOME/${REALM}_ecc"
  [ -s "$dir/fullchain.cer" ] || dir="$ACME_HOME/$REALM"
  SRC_CRT="$dir/fullchain.cer"
  SRC_KEY="$dir/$REALM.key"
}

# issue <name>...: runs the client for these names, a no-op where the stored
# certificate covers them and is not due.
#
# lego v5's `run` covers both the first issuance and every later renewal: it
# reads the stored certificate and renews only when due (--renew-days), so the
# timer needs no branch and no state of its own. Measured against lego v5.4.1:
# the v4 top-level flags moved under `run`, and the v4 `renew` command is gone.
#
# For DNS-01 the provider credential must reach the client's process
# environment: a plain `.` sets shell variables the client never sees, so
# export-all around a second sourcing, scoped to this subshell, the client
# invocation alone. Measured 2026-09-03 (lego saw no token without it).
issue() {
  local name
  local -a domains=()
  if [ "$CLIENT" = lego ]; then
    for name; do domains+=(--domains "$name"); done
    (
      if [ "$CHALLENGE" = dns-01 ]; then
        set -a
        # shellcheck disable=SC1090
        . "$ACME_ENV"
        set +a
      fi
      lego run --accept-tos --email "$EMAIL" "${LEGO_SOLVER[@]}" "${domains[@]}" \
        --path "$ACME_HOME" --renew-days "$RENEW_DAYS" ${LEGO_FLAGS[@]+"${LEGO_FLAGS[@]}"}
    )
  else
    for name; do domains+=(-d "$name"); done
    (
      set -a
      # shellcheck disable=SC1090
      . "$ACME_ENV"
      set +a
      acme.sh --home "$ACME_HOME" --issue --server letsencrypt --dns "dns_$PROVIDER" "${domains[@]}" \
        --accountemail "$EMAIL" ${ACMESH_FORCE[@]+"${ACMESH_FORCE[@]}"}
    ) || [ $? -eq 2 ] # 2 is acme.sh for "not due for renewal"
  fi
}

# split_names: sorts the listed names into HELD, those the stored certificate
# covers, and MISSING.
split_names() {
  local covered name
  find_certificate
  HELD=()
  MISSING=()
  covered="$(openssl x509 -noout -text -in "$SRC_CRT" 2>/dev/null | tr ',' '\n' | sed -n 's/^[[:space:]]*DNS://p' | tr '\n' ' ')" || true
  for name in "${NAMES[@]}"; do
    case " $covered" in
      *" $(spelled "$name") "*) HELD+=("$name") ;;
      *) MISSING+=("$name") ;;
    esac
  done
}

# acme.sh saves the names before it orders, so after a failed order it takes
# them as unchanged and skips. Force it while the certificate lacks one.
find_certificate
if [ "$CLIENT" = acme.sh ] && [ -f "$SRC_CRT" ]; then
  split_names
  [ "${#MISSING[@]}" -eq 0 ] || ACMESH_FORCE=(--force)
fi

LEGO_FLAGS=()
if [ -f "$SRC_CRT" ]; then
  log "renewing the certificate for $LISTED $VIA (renew-days $RENEW_DAYS; no-op outside the window)"
else
  log "issuing a first certificate for $LISTED $VIA"
fi
STATUS=0
issue "${NAMES[@]}" || STATUS=$?

# An authority issues for every name in one order or for none, so a name just
# added that fails would also stop the renewal of the names the certificate
# has. After such a failure those are renewed without it.
split_names
if [ "$STATUS" != 0 ]; then
  # Nothing to fall back to: no certificate, or one that already has every name.
  [ "${#HELD[@]}" -gt 0 ] && [ "${#MISSING[@]}" -gt 0 ] || exit "$STATUS"
  if [ "$CLIENT" = lego ]; then
    log "could not add ${MISSING[*]}; renewing the certificate for ${HELD[*]} alone, where it is due"
    # lego waits up to 8 minutes before a due renewal, which would run into the
    # unit's 10-minute bound after the first attempt.
    LEGO_FLAGS=(--no-random-sleep)
    issue "${HELD[@]}"
  # The window is checked here because acme.sh reissues whenever its last
  # attempt named other names, due or not, which would use up the authority's
  # weekly limit on duplicate certificates.
  elif openssl x509 -noout -checkend $((RENEW_WINDOW * 86400)) -in "$SRC_CRT" >/dev/null 2>&1; then
    log "could not add ${MISSING[*]}; the certificate for ${HELD[*]} is not due and stays"
  else
    log "could not add ${MISSING[*]}; renewing the certificate for ${HELD[*]} alone"
    issue "${HELD[@]}"
  fi
fi

# The second run above can be the first to store a certificate in <realm>_ecc/.
find_certificate
[ -s "$SRC_CRT" ] && [ -s "$SRC_KEY" ] || die "$CLIENT reported success but left no certificate at $SRC_CRT"

ALCOVE_RELAY_CERT_SOURCE="$SRC_CRT" ALCOVE_RELAY_KEY_SOURCE="$SRC_KEY" "$HERE/deploy-hook.sh"

if [ "${#MISSING[@]}" -gt 0 ]; then
  [ "$STATUS" != 0 ] \
    || die "$CLIENT reported success, but the certificate at $SRC_CRT does not hold ${MISSING[*]}, which $ENV_FILE names. The output of $CLIENT is above; run renew.sh again, or take the name out of $ENV_FILE"
  if [ "$CHALLENGE" = dns-01 ]; then
    REMEDY="Check that the DNS provider credential in $ACME_ENV covers each missing name's zone"
  else
    REMEDY="Check that each missing name's DNS record holds this host's address with no proxy in front"
  fi
  die "the certificate does not cover ${MISSING[*]}, which $ENV_FILE names: $CLIENT could not issue for every name (its output is above). It still covers ${HELD[*]}. $REMEDY and run renew.sh again, or take the name out of $ENV_FILE"
fi
[ "${#INVALID[@]}" -eq 0 ] || die "$INVALID_REPORT"

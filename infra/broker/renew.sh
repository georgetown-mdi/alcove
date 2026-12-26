#!/bin/bash
# Renew the broker's certificate by ACME TLS-ALPN-01 or DNS-01, as the relay's
# acme.env names (README.md, Certificates), then
# restart each running unit whose inputs are newer than its start
# (unit-state.sh), whether or not the renewal succeeded; a failed renewal still
# exits non-zero after that. --no-restart, which install.sh passes, renews only.
#
#   renew.sh [--no-restart]
set -euo pipefail

NO_RESTART=0
if [ "$#" -eq 1 ] && [ "$1" = --no-restart ]; then
  NO_RESTART=1
elif [ "$#" -ne 0 ]; then
  printf 'usage: renew.sh [--no-restart]\n' >&2
  exit 2
fi

# Literal paths, as in install.sh; ALCOVE_BROKER_INSTALL_ROOT prefixes them for
# scripts/broker-front.test.mjs.
ROOT="${ALCOVE_BROKER_INSTALL_ROOT:-}"
ETC="$ROOT/etc/alcove-broker"
UNIT_DIR="$ROOT/etc/systemd/system"
ENV_FILE="$ETC/broker.env"
ACME_HOME="$ETC/acme"
TLS="$ETC/tls"
DAYS="${ALCOVE_BROKER_RENEW_DAYS:-30}"
STAGED=()

die() { printf 'ABORTING: %s\n' "$*" >&2; exit 1; }
log() { printf '[%s] %s\n' "$(date -u +%FT%TZ)" "$*" >&2; }

# The lock install.sh holds when it runs this script, on the descriptor it
# passes; opening the file again would wait on install.sh itself.
LOCK_FD="${ALCOVE_BROKER_LOCK_FD:-}"
if [ -z "$LOCK_FD" ]; then
  (umask 077 && : >> "$ETC/lock")
  exec 9>> "$ETC/lock"
  LOCK_FD=9
fi
if ! flock -n "$LOCK_FD"; then
  log "waiting for another install.sh or renew.sh run to finish"
  flock "$LOCK_FD"
fi
# After the lock, so a run waiting on install.sh reads the copy it installs.
# shellcheck source=unit-state.sh
. "$(dirname "$0")/unit-state.sh"

spelled() { printf '%s' "${1%.}" | tr '[:upper:]' '[:lower:]'; }
# The names render-config.sh takes. An ACME client splits a name at a comma and
# issues for a non-ASCII one in its xn-- form, so the certificate never lists
# either as written, and each run would order again.
is_dns_name() {
  local LC_ALL=C
  [[ "$1" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]]
}

# issue <name>...: runs lego for these names, a no-op where the stored
# certificate covers them and is not due. It and split_names use
# renew_certificate's locals.
issue() {
  local name
  local -a domains=()
  for name; do domains+=(--domains "$name"); done
  (
    if [ "$challenge" = dns-01 ]; then
      set -a
      # shellcheck disable=SC1090
      . "$acme_env"
      set +a
    fi
    # shellcheck disable=SC2086
    lego run --accept-tos --email "$email" "${solver[@]}" "${domains[@]}" \
      --path "$ACME_HOME" --renew-days "$DAYS" ${lego_flags[@]+"${lego_flags[@]}"} ${ALCOVE_BROKER_LEGO_EXTRA:-}
  )
}

# split_names <certificate> <name>...: sorts the names into held, those the
# certificate covers, and missing.
split_names() {
  local covered name
  covered="$(openssl x509 -noout -text -in "$1" 2>/dev/null | tr ',' '\n' | sed -n 's/^[[:space:]]*DNS://p' | tr '\n' ' ')" || true
  shift
  for name; do
    case " $covered" in
      *" $(spelled "$name") "*) held+=("$name") ;;
      *) missing+=("$name") ;;
    esac
  done
}

renew_certificate() {
  [ -f "$ENV_FILE" ] || die "no $ENV_FILE; copy broker.env.example there and set ALCOVE_BROKER_NAME"
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  local -a listed names invalid=()
  read -r -d '' -a listed <<< "${ALCOVE_BROKER_NAME:-}" || true
  [ "${#listed[@]}" -gt 0 ] || die "ALCOVE_BROKER_NAME is unset in $ENV_FILE; refusing to guess a name"
  # The first name names lego's stored files.
  local given name first
  first="$(spelled "${listed[0]}")"
  is_dns_name "$first" || die "the first name in ALCOVE_BROKER_NAME is '${listed[0]}' in $ENV_FILE, which is not a DNS name; correct it there and run install.sh again"
  [ "${listed[0]}" = "$first" ] || die "the first name in ALCOVE_BROKER_NAME is '${listed[0]}' in $ENV_FILE, and lego gets no certificate for a name written that way; write it as $first there and run install.sh again"
  names=("$first")
  for given in ${listed[@]+"${listed[@]:1}"}; do
    # The form a certificate holds a name in: lego gets no certificate for one
    # spelled any other way.
    name="$(spelled "$given")"
    if ! is_dns_name "$name"; then
      invalid+=("$given")
    elif [ "$name" != "$first" ]; then
      names+=("$name")
    fi
  done
  local invalid_report="$ENV_FILE lists ${invalid[*]:-}, which is not a DNS name, so the certificate is ordered without it. Correct it there and run install.sh again: put spaces, not commas, between names, and write a name with letters outside a-z in its xn-- form"
  [ "${#invalid[@]}" -eq 0 ] || log "$invalid_report"
  local acme_env="${ALCOVE_BROKER_ACME_ENV:-/etc/alcove-relay/acme.env}"

  [ -f "$acme_env" ] || die "no $acme_env; copy infra/relay/certs/env.example there at mode 600 and fill it in"
  # Plain source for this script's own reads: an export-all source here would
  # leave the provider credential in the environment of systemctl.
  # shellcheck disable=SC1090
  . "$acme_env"
  local email="${ALCOVE_RELAY_ACME_EMAIL:-}" provider="${ALCOVE_RELAY_DNS_PROVIDER:-cloudflare}"
  local challenge="${ALCOVE_RELAY_ACME_CHALLENGE:-dns-01}" via
  local -a solver
  [ -n "$email" ] || die "ALCOVE_RELAY_ACME_EMAIL is unset in $acme_env"
  case "${ALCOVE_RELAY_ACME_CLIENT:-lego}" in
    lego) ;;
    *) die "ALCOVE_RELAY_ACME_CLIENT is '$ALCOVE_RELAY_ACME_CLIENT' in $acme_env; this script drives lego only" ;;
  esac
  # A TLS-ALPN-01 validation reaches lego through the relay's 443 front, which
  # passes it to this address (infra/relay/render-front.sh, ACME_TLS_PORT).
  case "$challenge" in
    tls-alpn-01)
      solver=(--tls --tls.address 127.0.0.1:444)
      via="by TLS-ALPN-01"
      ;;
    dns-01)
      solver=(--dns "$provider")
      via="by DNS-01 through $provider"
      ;;
    *) die "ALCOVE_RELAY_ACME_CHALLENGE is '$challenge' in $acme_env; set it to tls-alpn-01 or dns-01" ;;
  esac
  command -v lego >/dev/null 2>&1 || die "lego is not installed; see Certificates in infra/relay/README.md"

  install -d -m 700 "$ACME_HOME"
  install -d -m 755 "$TLS"

  local crt="$ACME_HOME/certificates/${names[0]}.crt" key="$ACME_HOME/certificates/${names[0]}.key"
  local -a held=() missing=() lego_flags=()
  log "renewing the certificate for ${names[*]} $via (no-op outside the window, renew-days $DAYS)"
  if ! issue "${names[@]}"; then
    # An authority issues for every name in one order or for none, so a name
    # just added that fails would also stop the renewal of the names the
    # certificate has. After such a failure those are renewed without it.
    split_names "$crt" "${names[@]}"
    [ "${#held[@]}" -gt 0 ] && [ "${#missing[@]}" -gt 0 ] \
      || die "lego did not renew the certificate for ${names[*]}; its output is above"
    log "could not add ${missing[*]}; renewing the certificate for ${held[*]} alone, where it is due"
    # lego waits up to 8 minutes before a due renewal, which would run into the
    # unit's 10-minute bound after the first attempt.
    lego_flags=(--no-random-sleep)
    issue "${held[@]}" || die "lego did not renew the certificate for ${held[*]}; its output is above"
  fi
  [ -s "$crt" ] && [ -s "$key" ] || die "lego reported success but left no certificate at $crt"

  if cmp -s "$crt" "$TLS/fullchain.pem" && cmp -s "$key" "$TLS/privkey.pem"; then
    log "the certificate is unchanged"
  else
    local staged_key staged_crt
    trap 'rm -f "${STAGED[@]}"' EXIT
    staged_key="$(mktemp "$TLS/.privkey.pem.XXXXXX")"
    STAGED+=("$staged_key")
    staged_crt="$(mktemp "$TLS/.fullchain.pem.XXXXXX")"
    STAGED+=("$staged_crt")
    install -m 600 "$key" "$staged_key"
    install -m 644 "$crt" "$staged_crt"
    go_live "$staged_key" "$TLS/privkey.pem" "$staged_crt" "$TLS/fullchain.pem"
    log "installed a new certificate"
  fi
  if [ "${#missing[@]}" -gt 0 ]; then
    local remedy="Check that each missing name's DNS record holds this host's address with no proxy in front"
    [ "$challenge" != dns-01 ] \
      || remedy="Check that the DNS provider credential in $acme_env covers each missing name's zone"
    die "the certificate does not cover ${missing[*]}, which $ENV_FILE names: lego could not issue for every name (its output is above). It still covers ${held[*]}. $remedy and run renew.sh again, or take the name out of $ENV_FILE"
  fi
  [ "${#invalid[@]}" -eq 0 ] || die "$invalid_report"
}

if [ "$NO_RESTART" = 1 ]; then
  renew_certificate
  exit 0
fi

# In a subshell, so a failed renewal stops the renewal and not the restarts.
set +e
(
  set -e
  renew_certificate
)
RENEWED=$?
set -e
restart_stale_units
[ "$RENEWED" = 0 ] || exit "$RENEWED"

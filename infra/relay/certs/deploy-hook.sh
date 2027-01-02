#!/bin/bash
# Put the ACME client's certificate where the relay's 443 front and the
# registrar read it, owned by the account that runs this hook, root, and
# restart each that is running and started before either file was written.
#
# The owner is required, not tidiness. The front's nginx master reads the key
# as root with every capability dropped, so it reads only a key root owns, and
# fails to start on any other; the registrar reads it through systemd, as root.
#
# Restart rather than reload: whether the front re-reads its certificate on a
# signal is a question nobody has driven against the real server, so this does
# the thing that certainly works. A restart drops every connection through 443,
# TURN allocations in flight among them, and renew.sh calls this hook daily
# whether or not the client renewed, so the files are written only when the
# certificate or key differs from the deployed copy in content or owner. The
# comparison reads the files, not the ACME client's exit status or output, so it
# is the same for lego and acme.sh.
#
# Whether to restart is decided from the files' times and the services' starts
# (unit-state.sh), so a restart that was not made, because the run stopped first
# or systemd did not take the request, is made by the next run. This starts no
# service that is down. One that a failed restart left down is started by its
# unit's Restart=always, and reads the files when it starts.
#
# A real Let's Encrypt certificate has been deployed through this script, on
# the 2026-09-03/04 live run (docs/notes/standing-relay-record.md).
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ETC=/etc/alcove-relay
ENV_FILE="${ALCOVE_RELAY_ENV_FILE:-$ETC/relay.env}"
DEST="${ALCOVE_RELAY_CERT_DIR:-$ETC/certs}"

die() { printf 'ABORTING: %s\n' "$*" >&2; exit 1; }
log() { printf '[%s] %s\n' "$(date -u +%FT%TZ)" "$*" >&2; }

[ -f "$ENV_FILE" ] || die "no $ENV_FILE; this host has not been installed as a relay"
# shellcheck disable=SC1090
. "$ENV_FILE"

SRC_CRT="${ALCOVE_RELAY_CERT_SOURCE:-}"
SRC_KEY="${ALCOVE_RELAY_KEY_SOURCE:-}"
[ -s "$SRC_CRT" ] || die "ALCOVE_RELAY_CERT_SOURCE names no certificate"
[ -s "$SRC_KEY" ] || die "ALCOVE_RELAY_KEY_SOURCE names no private key"

# install.sh puts infra/broker/unit-state.sh beside this hook.
# shellcheck source=../../broker/unit-state.sh
. "$HERE/unit-state.sh"

OWNER_UID="$(id -u)"
OWNER_GID="$(id -g)"

same_file() { [ -f "$2" ] && cmp -s "$1" "$2" && [ "$(stat -c %u "$2")" = "$OWNER_UID" ]; }
CHANGED=yes
if same_file "$SRC_CRT" "$DEST/fullchain.pem" && same_file "$SRC_KEY" "$DEST/privkey.pem"; then
  CHANGED=
fi

install -d -m 755 "$DEST"
if [ -n "$CHANGED" ]; then
  STAGED_KEY= STAGED_CRT=
  trap 'rm -f "$STAGED_KEY" "$STAGED_CRT"' EXIT
  STAGED_KEY="$(mktemp "$DEST/.privkey.pem.XXXXXX")"
  STAGED_CRT="$(mktemp "$DEST/.fullchain.pem.XXXXXX")"
  install -m 600 "$SRC_KEY" "$STAGED_KEY"
  install -m 644 "$SRC_CRT" "$STAGED_CRT"
  go_live "$STAGED_KEY" "$DEST/privkey.pem" "$STAGED_CRT" "$DEST/fullchain.pem"
else
  chmod 600 "$DEST/privkey.pem"
  chmod 644 "$DEST/fullchain.pem"
fi
chown "$OWNER_UID:$OWNER_GID" "$DEST/privkey.pem" "$DEST/fullchain.pem"
log "certificate deployed to $DEST, key owned by uid $OWNER_UID"

# restart_due UNIT: UNIT is running and started before a deployed file was written.
restart_due() {
  systemctl is-active --quiet "$1" \
    && started_before "$1" "$DEST/fullchain.pem" "$DEST/privkey.pem"
}

# Nothing has started yet on a first install; install.sh starts it afterwards.
STATUS=0
if restart_due alcove-relay-front.service; then
  if systemctl try-restart alcove-relay-front.service; then
    log "alcove-relay-front.service restarted onto the new certificate"
  else
    STATUS=1
    log "alcove-relay-front.service did not restart onto the new certificate; journalctl -u alcove-relay-front.service"
  fi
elif [ -z "$CHANGED" ]; then
  if systemctl is-active --quiet alcove-relay-front.service; then
    log "certificate and key unchanged; alcove-relay-front.service left running"
  else
    log "certificate and key unchanged; alcove-relay-front.service is not running and was not started"
  fi
fi
# The registrar reads the same certificate at start.
if restart_due alcove-relay-registrar.service; then
  systemctl try-restart alcove-relay-registrar.service ||
    log "alcove-relay-registrar.service did not restart onto the new certificate; journalctl -u alcove-relay-registrar.service"
fi
exit "$STATUS"

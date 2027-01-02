#!/bin/bash
# Ask the deployed relay, over the network, whether it is doing its job.
#
# Driven end to end against a real relay from install.sh's own end-of-install
# run on 2026-09-03/04: 6 pass / 0 fail / 0 unclear
# (docs/notes/standing-relay-record.md). The exit statuses and message strings the
# probes below key on are what that run measured against a live coturn instance,
# not documented shapes assumed in advance; the UDP 3478 probe's statuses were
# measured against coturn 4.19.2 in a dev container. Fix what a later run gets
# wrong rather than loosening a probe until it passes.
#
# Twelve probes, in the order a failure matters. A service with several names
# in relay.env is probed in full at its first, and once more at each further
# one, dialed by that name unless ALCOVE_RELAY_VERIFY_CONNECT is set, so a name
# with no DNS record here, no route or no certificate fails:
#
#   traffic budget
#                 where relay.env sets one: the service that keeps the count is
#                 running and the relays have taken its last pause or resume. A
#                 pause is not a failure. In one, the UDP 3478 Allocate and the
#                 allocation, internal-peer, secrets table and WebSocket relay
#                 probes are skipped, and said so, since the relays refuse or
#                 ignore them; the rest still run, and decide the exit status
#   handshake     a real TLS handshake on 443/tcp, which fails unless the
#                 certificate verifies for the relay's realm, and that
#                 certificate's issuer and expiry
#   TLS floor     a TLS 1.0 and a TLS 1.1 handshake on 443/tcp, each of which
#                 the front must refuse
#   client address
#                 a STUN Binding through the front, which coturn must answer
#                 with this client's address rather than a loopback one: the
#                 address a browser is told it connected from, and Firefox
#                 gathers no relay candidate when it is loopback
#   TURN names    each name ALCOVE_RELAY_TURN_NAMES lists: a STUN Binding through
#                 the front, under a certificate that verifies for the name
#   UDP 3478      a STUN Binding, which coturn must answer, and a TURN Allocate
#                 with no credential, which it must refuse with error 401 in an
#                 answer holding no SOFTWARE attribute
#   front routes  each name ALCOVE_RELAY_FRONT_ROUTES routes, answered on 443
#                 with a certificate that verifies for it
#   allocation    a real TURN allocation through that handshake, with a
#                 credential minted for this run
#   internal-peer the same client asking to reach the cloud metadata endpoint and
#                 an RFC1918 address, which the relay must refuse
#   secrets table two keys registered for this run both allocate, a key never
#                 registered is refused, a credential keyed with a registered
#                 key's 32 decoded bytes rather than its 64 hex characters is
#                 refused (docs/spec/RELAY_CREDENTIALS.md, Relay credential derivation),
#                 and a revoked key's new allocation is refused
#   registrar     where the host holds a registrar token: a call without the
#                 token, or with a wrong one, is refused and writes nothing, and
#                 a registration and a revocation with it reach the mapping and
#                 the table, through the front where the registrar has a name
#                 of its own. Where enrollment without a token is on, such an
#                 enrollment from loopback naming another key for the
#                 registered id is answered 409, and one naming its key 200.
#                 At each further name, a registration with no token is
#                 refused. Skipped, and said so, where the host holds no
#                 token
#   WebSocket relay
#                 where relay.env names one: two sockets through the front, at
#                 the relay's name, pair under a key registered for this run,
#                 and one message and the close cross from one to the other;
#                 then the front upgrades 8 sockets from this host's address
#                 and one from 127.0.0.1, and closes a ninth from the first,
#                 writing a refusal line naming the first address to its
#                 journal. At each further name, two sockets pair. Skipped,
#                 and said so, where the host names none
#
# internal-peer is the one that cannot be inferred from allocation: a relay that
# allocates is working, and a relay that allocates toward its own VPC and the
# metadata endpoint is a proxy into the deployment. It passes only on an observed
# refusal. A probe that could not be asked at all reports UNCLEAR and fails the
# script, because an unanswered question is not a pass.
#
# ALCOVE_RELAY_BUDGET_ROOT, which relay_budget.py reads, is for
# scripts/relay-verify.test.mjs.
#
# Meant to run at install and on alcove-relay-verify.timer.
set -uo pipefail

ETC=/etc/alcove-relay
ENV_FILE="${ALCOVE_RELAY_ENV_FILE:-$ETC/relay.env}"
# mint-credential.sh is a sibling of this script wherever it sits, which is what
# install.sh and the unit files both mean by /opt/alcove-relay.
HERE="$(cd "$(dirname "$0")" && pwd)"
IMAGE="${ALCOVE_RELAY_IMAGE:-localhost/alcove-relay:installed}"

die() { printf 'ABORTING: %s\n' "$*" >&2; exit 1; }

# coreutils timeout on the relay host. Where there is none -- macOS, where this
# script's test suite also runs -- perl's alarm, which the command it execs
# inherits and dies of.
if command -v timeout >/dev/null 2>&1; then
  bounded() { timeout "$@"; }
else
  bounded() { perl -e 'alarm shift; exec { $ARGV[0] } @ARGV or die "$ARGV[0]: $!\n"' "$@"; }
fi

[ -f "$ENV_FILE" ] || die "no $ENV_FILE; this host has not been installed as a relay"
# shellcheck disable=SC1090
. "$ENV_FILE"
REALM="${ALCOVE_RELAY_REALM:-}"
[ -n "$REALM" ] || die "ALCOVE_RELAY_REALM is unset in $ENV_FILE"

# Where every probe connects; the name each asks for stays the one it checks.
# The timer-driven run leaves it at the default, the public name, because it
# should fail if the public path, the one a partner uses, is what broke. The
# OpenTofu-managed EC2 instance reaches its own public address: this script run
# on it against the public names passed on 2026-12-14. The hand-built instance
# before it was refused there on 2026-09-03. install.sh's end-of-install run
# sets the instance's private address.
CONNECT="${ALCOVE_RELAY_VERIFY_CONNECT:-$REALM}"

# The runtime install.sh chose and recorded. A host installed by hand may carry
# no record of it, so fall back to whichever is on PATH rather than assuming one:
# the probes below run the relay's own image, and the wrong binary is a run that
# never happens rather than a question answered.
RUNTIME="${ALCOVE_RELAY_RUNTIME:-}"
if [ -z "$RUNTIME" ]; then
  for candidate in podman docker; do
    if command -v "$candidate" >/dev/null 2>&1; then
      RUNTIME="$candidate"
      break
    fi
  done
fi
[ -n "$RUNTIME" ] || die "no container runtime on this host and ALCOVE_RELAY_RUNTIME is unset in $ENV_FILE; the allocation probes run the relay's image"
command -v "$RUNTIME" >/dev/null 2>&1 || die "ALCOVE_RELAY_RUNTIME names $RUNTIME, which is not on PATH"

# The wait budget the handshake retry below spends, validated up front: the
# loop's deadline is shell arithmetic, which reads a non-numeric value as a
# variable name or an expression rather than refusing it. Mirrors the
# case-statement validation this reference already uses for its other knobs
# (ALCOVE_RELAY_RUNTIME in install.sh).
WAIT="${ALCOVE_RELAY_VERIFY_WAIT:-30}"
case "$WAIT" in
  ''|*[!0-9]*) die "ALCOVE_RELAY_VERIFY_WAIT is '$WAIT'; set it to a non-negative integer of seconds" ;;
esac

NAME_REMEDY="check that the name's DNS record holds this host's address, run /opt/alcove-relay/certs/renew.sh if the certificate does not cover it, and run install.sh again after a change to relay.env"

PASS=0; FAIL=0; UNCLEAR=0
report() {
  case "$1" in
    pass)    printf '  PASS     %s\n' "$2"; PASS=$((PASS + 1)) ;;
    fail)    printf '  FAIL     %s\n' "$2"; FAIL=$((FAIL + 1)) ;;
    unclear) printf '  UNCLEAR  %s\n' "$2"; UNCLEAR=$((UNCLEAR + 1)) ;;
  esac
  [ -n "${3:-}" ] && printf '           %s\n' "$3"
  return 0
}

printf 'Alcove relay verification: %s\n' "$REALM"
[ "$CONNECT" = "$REALM" ] || printf '(connecting via %s)\n' "$CONNECT"
printf '\n'

# --- the traffic budget -------------------------------------------------------
PAUSED=0
if [ -z "${ALCOVE_RELAY_DAILY_BUDGET_GB:-}" ]; then
  printf '  SKIP     the relays have no daily traffic budget (no ALCOVE_RELAY_DAILY_BUDGET_GB)\n'
else
  BUDGET_STATUS=0
  BUDGET="$(bounded 30 python3 -B "$HERE/relay_budget.py" status 2>&1)" || BUDGET_STATUS=$?
  case "$BUDGET_STATUS" in
    0) report pass "the daily traffic budget is in force" "$BUDGET" ;;
    3) PAUSED=1
       printf '  PAUSED   the relays are paused at the daily traffic budget, so exchanges that need them fail\n           %s\n' "$BUDGET" ;;
    *) report fail "the daily traffic budget is not in force" \
         "$(printf '%s' "$BUDGET" | tr '\n' ' ' | cut -c1-200); journalctl -u alcove-relay-budget.service" ;;
  esac
fi
skip_paused() { printf '  SKIP     %s not probed: the relays are paused\n' "$1"; }

# --- wait for the relay -------------------------------------------------------
# install.sh restarts coturn, then the 443 front, and runs this script about a
# second later; coturn was measured accepting 1.3 s after a restart
# (2026-09-03). The front completes a TURN client's TLS handshake itself, so
# retry one for the realm until the front is up, then the client-address
# probe's Binding until coturn answers it. The certificate is checked by the
# probe below.
DEADLINE=$((SECONDS + WAIT))
until echo | bounded 5 openssl s_client -connect "$CONNECT:443" -servername "$REALM" >/dev/null 2>&1; do
  if [ "$SECONDS" -ge "$DEADLINE" ]; then
    report fail "no TLS handshake through $CONNECT:443 after ${WAIT}s" "set ALCOVE_RELAY_VERIFY_WAIT to wait longer"
    break
  fi
  sleep 1
done

# --- handshake ---------------------------------------------------------------
# Which certificate the relay serves, read out of an s_client transcript that
# carries it.
certificate_report() {
  local transcript="$1"
  local subject issuer
  subject="$(printf '%s' "$transcript" | sed -n 's/^subject=//p' | head -1)"
  issuer="$(printf '%s' "$transcript" | sed -n 's/^issuer=//p' | head -1)"
  if [ -z "$subject" ] || [ -z "$issuer" ]; then
    report unclear "could not read the certificate $REALM:443 serves" \
      "$(printf '%s' "$transcript" | tr '\n' ' ' | cut -c1-160)"
    return 0
  fi
  # A self-signed certificate is what the demo box carried, and werift refuses to
  # gather a relay candidate against a chain it cannot verify
  # (docs/notes/webrtc-relay-deployment.md): every party would silently fail to
  # relay rather than report a certificate problem.
  if [ "$subject" = "$issuer" ]; then
    report fail "the certificate is self-signed" "subject and issuer are both $subject"
  else
    report pass "the certificate is issued by $issuer"
  fi
  if printf '%s' "$transcript" | openssl x509 -noout -checkend 604800 >/dev/null 2>&1; then
    report pass "the certificate is valid for at least another 7 days"
  else
    report fail "the certificate expires within 7 days" "alcove-relay-cert.timer should have renewed it"
  fi
}

if ! HS="$(echo | bounded 20 openssl s_client -connect "$CONNECT:443" -servername "$REALM" \
  -verify_hostname "$REALM" -verify_return_error 2>&1)"; then
  # -verify_return_error ends the handshake on an unverifiable chain before
  # s_client prints the certificate, so an untrusted or self-signed one -- the
  # case the diagnostics below exist for -- is exactly the case they would have
  # nothing to read. Ask a second time without it, for the diagnosis only: the
  # handshake that decides this probe is the verifying one above.
  UNVERIFIED="$(echo | bounded 20 openssl s_client -connect "$CONNECT:443" -servername "$REALM" 2>&1)" || true
  certificate_report "$UNVERIFIED"
  report fail "TLS handshake on $REALM:443" "$(printf '%s' "$HS" | tr '\n' ' ' | cut -c1-160)"
else
  report pass "TLS handshake on $REALM:443"
  certificate_report "$HS"
fi

# --- TLS floor -------------------------------------------------------------------
# The front takes TLS 1.2 and 1.3 (ssl_protocols in front.conf.tmpl). The client
# is the relay image's openssl at security level 0, because at its default level
# OpenSSL 3 sends no TLS 1.0 or 1.1 ClientHello at all ("no protocols
# available"), which the probe reports as unclear. A
# refusal is the front's protocol_version alert; a completed handshake prints a
# "New, TLSv..." line. Measured 2026-11-29 against the front and the coturn
# 4.19.1 image: the alert at ssl_protocols TLSv1.2 TLSv1.3.
for floor in "1:TLS 1.0" "1_1:TLS 1.1"; do
  version="${floor%%:*}"
  label="${floor#*:}"
  FLOOR="$(bounded 30 "$RUNTIME" run --rm --network host --entrypoint openssl "$IMAGE" \
    s_client -connect "$CONNECT:443" -servername "$REALM" "-tls$version" -cipher 'DEFAULT:@SECLEVEL=0' \
    </dev/null 2>&1)"
  if printf '%s' "$FLOOR" | grep -q 'alert protocol version'; then
    report pass "the front refused a $label handshake on $REALM:443"
  elif printf '%s' "$FLOOR" | grep -q '^New, [^(]'; then
    report fail "the front completed a $label handshake on $REALM:443" \
      "$(printf '%s' "$FLOOR" | grep -m 1 'Protocol *:' | sed 's/^ *//')"
  else
    report unclear "could not ask the front for a $label handshake on $REALM:443" \
      "$(printf '%s' "$FLOOR" | tr '\n' ' ' | cut -c1-160)"
  fi
done

# --- client address -------------------------------------------------------------
# coturn takes a TURN client's address from the PROXY header the front's TURN
# server sends, which names the address the front's first server read from
# its own. A loopback answer means a hop lost it: coturn sees the front, and
# reports it to every client as the address that client connected from.
# Exit 3 is a connection the front took and closed unanswered, which is what a
# coturn still starting behind it gives, so only that is retried.
while :; do
  MAPPED="$(bounded 30 python3 -B "$HERE/stun-binding.py" "$CONNECT" 443 "$REALM" 2>&1)"
  MAPPED_STATUS=$?
  [ "$MAPPED_STATUS" = 3 ] && [ "$SECONDS" -lt "$DEADLINE" ] || break
  sleep 1
done
case "$MAPPED_STATUS" in
  0) report pass "coturn answered a Binding through the front with this client's address" "$MAPPED" ;;
  5) report fail "coturn answered a Binding through the front with a loopback address" \
       "$MAPPED; the front's TURN server did not pass the client's address in its PROXY header" ;;
  *) report unclear "could not ask coturn for this client's address through the front" \
       "$(printf '%s' "$MAPPED" | tr '\n' ' ' | cut -c1-160)" ;;
esac

# --- the relay's further TURN names ---------------------------------------------
# The front sends every name no route claims to coturn, so what can fail here
# is the name's DNS record and the certificate. Exit 5 is a loopback client
# address, which the probe above judges.
read -r -d '' -a TURN_NAMES <<< "${ALCOVE_RELAY_TURN_NAMES:-}" || true
for name in ${TURN_NAMES[@]+"${TURN_NAMES[@]}"}; do
  name="$(printf '%s' "${name%.}" | tr '[:upper:]' '[:lower:]')"
  TURN_NAME_STATUS=0
  TURN_NAME_OUT="$(bounded 30 python3 -B "$HERE/stun-binding.py" "${ALCOVE_RELAY_VERIFY_CONNECT:-$name}" 443 "$name" 2>&1)" || TURN_NAME_STATUS=$?
  case "$TURN_NAME_STATUS" in
    0|5) report pass "coturn answered a Binding through the front at $name, under a certificate for it" "$TURN_NAME_OUT" ;;
    *) report fail "coturn did not answer a Binding through the front at $name, under a certificate for it" \
         "$(printf '%s' "$TURN_NAME_OUT" | tr '\n' ' ' | cut -c1-160); $NAME_REMEDY" ;;
  esac
done

# --- UDP 3478 -------------------------------------------------------------------
# Sent to coturn itself, since the front passes no UDP (README.md, STUN over
# UDP). Exit 5 is a loopback client address, which is right where CONNECT is one.
UDP_STATUS=0
UDP_OUT="$(bounded 30 python3 -B "$HERE/stun-binding.py" --udp "$CONNECT" 3478 2>&1)" || UDP_STATUS=$?
UDP_DETAIL="$(printf '%s' "$UDP_OUT" | tr '\n' ' ' | cut -c1-160)"
case "$UDP_STATUS" in
  0|5) report pass "coturn answered a STUN Binding on UDP 3478" "$UDP_DETAIL" ;;
  3|4) report fail "coturn gave no usable answer to a STUN Binding on UDP 3478" \
         "$UDP_DETAIL; check that the firewall admits UDP 3478, and journalctl -u alcove-relay.service" ;;
  *) report unclear "could not ask coturn for a STUN Binding answer on UDP 3478" "$UDP_DETAIL" ;;
esac
# In a pause coturn runs stun-only and ignores an Allocate.
if [ "$PAUSED" = 1 ]; then
  skip_paused "the refusal of an Allocate with no credential on UDP 3478 was"
else
  UDP_STATUS=0
  UDP_OUT="$(bounded 30 python3 -B "$HERE/stun-binding.py" --udp "$CONNECT" 3478 --allocate 2>&1)" || UDP_STATUS=$?
  UDP_DETAIL="$(printf '%s' "$UDP_OUT" | tr '\n' ' ' | cut -c1-160)"
  case "$UDP_STATUS" in
    0) report pass "an Allocate with no credential on UDP 3478 was refused, in an answer with no SOFTWARE attribute" ;;
    6) report fail "the answer to an Allocate on UDP 3478 has a SOFTWARE attribute" \
         "$UDP_DETAIL; check that /etc/alcove-relay/turnserver.conf does not set software-attribute" ;;
    7) report fail "an Allocate with no credential on UDP 3478 was NOT refused" \
         "check that /etc/alcove-relay/turnserver.conf sets use-auth-secret" ;;
    *) report unclear "could not tell whether an Allocate with no credential on UDP 3478 was refused" "$UDP_DETAIL" ;;
  esac
fi

# --- front routes ----------------------------------------------------------------
# Each name ALCOVE_RELAY_FRONT_ROUTES routes must reach a service that presents
# a certificate verifying for that name. One the front did not route is
# answered with the realm's certificate and fails here.
read -r -d '' -a FRONT_ROUTES <<< "${ALCOVE_RELAY_FRONT_ROUTES:-}" || true
for route in ${FRONT_ROUTES[@]+"${FRONT_ROUTES[@]}"}; do
  IFS=, read -r -a ROUTE_NAMES <<< "${route%%=*}"
  ROUTE_TARGET="$CONNECT"
  for name in ${ROUTE_NAMES[@]+"${ROUTE_NAMES[@]}"}; do
    if ROUTE_HS="$(echo | bounded 20 openssl s_client -connect "${ROUTE_TARGET:-$name}:443" -servername "$name" \
      -verify_hostname "$name" -verify_return_error 2>&1)"; then
      report pass "the front routes $name to a service holding a certificate for it"
    else
      report fail "the front did not reach a service holding a certificate for $name" \
        "$(printf '%s' "$ROUTE_HS" | tr '\n' ' ' | cut -c1-160)"
    fi
    ROUTE_TARGET="${ALCOVE_RELAY_VERIFY_CONNECT:-}"
  done
done

# --- keys for this run --------------------------------------------------------
# Two exchanges registered under fixed ids, so a run that died before its cleanup
# is replaced rather than accumulated by the next one.
VERIFY_A=alcove-verify-a
VERIFY_B=alcove-verify-b
VERIFY_R=alcove-verify-registrar
VERIFY_W=alcove-verify-websocket
KEY_A="$(openssl rand -hex 32)"
KEY_B="$(openssl rand -hex 32)"
KEY_R="$(openssl rand -hex 32)"
KEY_W="$(openssl rand -hex 32)"
KEY_UNREGISTERED="$(openssl rand -hex 32)"
# Cleanup revokes each id, which removes its row and its mapping in one
# transaction; an id already gone is not a failure.
cleanup() {
  local id out status
  for id in "$VERIFY_A" "$VERIFY_B" "$VERIFY_R" "$VERIFY_W"; do
    status=0
    out="$("$HERE/revoke-exchange.sh" "$id" 2>&1)" || status=$?
    case "$status" in
      0|3) ;;
      *) printf 'WARNING: could not revoke %s, so the key this run registered for it may still be in the secrets table; run revoke-exchange.sh %s once the table can be written: %s\n' "$id" "$id" "$(printf '%s' "$out" | tr '\n' ' ')" >&2 ;;
    esac
  done
  return 0
}
trap cleanup EXIT
TABLE_READY=1
# The ids are under verify.sh's reserved prefix, which register-exchange.sh
# refuses from any other caller.
register() {
  local out
  if ! out="$(printf '%s\n' "$2" | ALCOVE_RELAY_VERIFY_RUN=1 "$HERE/register-exchange.sh" "$1" none 2>&1)"; then
    report fail "could not register $1 for this run" "$(printf '%s' "$out" | tr '\n' ' ')"
    TABLE_READY=0
  fi
}
if [ "$PAUSED" = 0 ]; then
  register "$VERIFY_A" "$KEY_A"
  register "$VERIFY_B" "$KEY_B"
fi

# The recipe mint-credential.sh uses, over a key given here. The key reaches
# python3 on stdin, never its command line, since a registered key does not
# lapse. With hex the key is the 32 bytes the hex decodes to, which coturn must
# refuse.
hmac_sha1_base64() {
  printf '%s\n%s' "$3" "$2" | python3 -c '
import base64, hashlib, hmac, sys
key, _, message = sys.stdin.buffer.read().partition(b"\n")
if sys.argv[1] == "hex":
    key = bytes.fromhex(key.decode("ascii"))
sys.stdout.write(base64.b64encode(hmac.new(key, message, hashlib.sha1).digest()).decode("ascii"))
' "$1"
}
mint() { hmac_sha1_base64 text "$1" "$2"; }
mint_over_decoded_bytes() { hmac_sha1_base64 hex "$1" "$2"; }
run_user() { printf '%s:%s' "$(( $(date -u +%s) + 600 ))" "$1"; }

# --- a credential for this run ----------------------------------------------
# From the static secret where the host holds one, so that path stays driven;
# from the first registered key where it does not.
TURN_USER=""; TURN_CRED=""
SECRET_FILE="${ALCOVE_RELAY_SECRET_FILE:-$ETC/static-auth-secret}"
if [ "$PAUSED" = 1 ]; then
  :
elif [ -f "$SECRET_FILE" ]; then
  if CRED_OUT="$("$HERE/mint-credential.sh" verify 600 2>&1)"; then
    TURN_USER="$(printf '%s' "$CRED_OUT" | sed -n 's/^username:  *//p' | head -1)"
    TURN_CRED="$(printf '%s' "$CRED_OUT" | sed -n 's/^credential:  *//p' | head -1)"
  else
    report unclear "could not mint a credential to verify with" \
      "$(printf '%s' "$CRED_OUT" | tr '\n' ' ' | cut -c1-160)"
  fi
elif [ "$TABLE_READY" = 1 ]; then
  TURN_USER="$(run_user verify)"
  TURN_CRED="$(mint "$TURN_USER" "$KEY_A")"
fi

# One TURNS client run through the image, which is where turnutils_uclient lives.
# Host networking so it reaches the relay the way a party does. podman and docker
# take the run flags the same way. Under podman every container lifecycle event
# is a journal entry stamped with podman's command line, which carries the
# credential after -w: measured on a Fedora 42 host, each run's credentials
# reached the journal, and podman's global --events-backend=none left none
# there. docker records no such entry.
RUNTIME_FLAGS=()
[ "$RUNTIME" != podman ] || RUNTIME_FLAGS=(--events-backend=none)
uclient() {
  local peer="$1" user="${2:-$TURN_USER}" cred="${3:-$TURN_CRED}" extra="${4:-}"
  # The trailing argument is the TCP connect target; coturn's own 401 challenge
  # carries the realm it authenticates against (turnserver.conf's REALM), so
  # swapping this address does not change what realm the exchange below
  # authenticates under.
  bounded 60 "$RUNTIME" ${RUNTIME_FLAGS[@]+"${RUNTIME_FLAGS[@]}"} run --rm --network host --entrypoint turnutils_uclient "$IMAGE" \
    ${extra:+"$extra"} -t -S -p 443 -u "$user" -w "$cred" -e "$peer" -n 2 -c -v "$CONNECT" 2>&1
}

# Measured 2026-09-03 against coturn 4.17.2: a successful run through this
# image's turnutils_uclient emits none of 'allocate success', 'relay address',
# or 'allocated' -- it ends with "Total transmit time is N" and a clean close.
allocated() {
  printf '%s' "$1" | grep -qi 'allocate.*success\|relay address\|allocated\|total transmit time'
}

if [ "$PAUSED" = 1 ]; then
  skip_paused "a TURN allocation and the refusals of internal peers and TCP relaying were"
elif [ -n "$TURN_USER" ] && [ -n "$TURN_CRED" ]; then
  # A peer this box can actually reach. Without one the probe covers the
  # allocation and not the data leg, which it says rather than implies.
  PEER="${ALCOVE_RELAY_VERIFY_PEER:-}"
  if [ -n "$PEER" ]; then
    OUT="$(uclient "$PEER")"
    if printf '%s' "$OUT" | grep -qi 'success\|total transmit time'; then
      report pass "a TURN allocation carried data to $PEER"
    else
      report fail "no allocation carried data to $PEER" "$(printf '%s' "$OUT" | tr '\n' ' ' | cut -c1-200)"
    fi
  else
    OUT="$(uclient 203.0.113.9)"
    if allocated "$OUT"; then
      report pass "the relay allocated (no ALCOVE_RELAY_VERIFY_PEER set, so no data leg was exercised)"
    else
      report fail "no allocation success or transmit-time close was observed" "$(printf '%s' "$OUT" | tr '\n' ' ' | cut -c1-200)"
    fi
  fi

  # The refusal, once per denied class that a leaked credential would reach.
  # Measured 2027-01-01 against coturn 4.19.2, over UDP: the client prints
  # "channel bind: error 403 ()" and exits 255. A bare 403 also occurs in the
  # ports, channel numbers and times of a run that sent.
  for internal in 169.254.169.254 10.0.0.1; do
    OUT="$(uclient "$internal")"
    if printf '%s' "$OUT" | grep -qF 'error 403 ('; then
      report pass "an allocation toward $internal was refused"
    elif printf '%s' "$OUT" | grep -qi 'allocate.*success.*permission.*success\|total transmit time'; then
      report fail "an allocation toward $internal was NOT refused" \
        "denied-peer-ip in turnserver.conf is not doing its job"
    else
      report unclear "could not tell whether $internal was refused" \
        "$(printf '%s' "$OUT" | tr '\n' ' ' | cut -c1-200)"
    fi
  done

  # A TCP relay allocation (RFC 6062, the client's -T) is refused. Passes only on
  # the transport refusal; any other failure shape is unclear.
  # Measured 2026-11-29 against coturn 4.19.1: the client prints "INFO error 442 ()" and exits 255.
  OUT="$(uclient 203.0.113.9 "$TURN_USER" "$TURN_CRED" -T)"
  if allocated "$OUT"; then
    report fail "a TCP relay allocation was NOT refused" \
      "no-tcp-relay in turnserver.conf is not doing its job"
  elif printf '%s' "$OUT" | grep -qF 'INFO error 442 ('; then
    report pass "a TCP relay allocation was refused"
  else
    report unclear "could not tell whether a TCP relay allocation was refused" \
      "$(printf '%s' "$OUT" | tr '\n' ' ' | cut -c1-200)"
  fi
else
  report unclear "no credential, so no allocation and no refusal was probed"
fi

# --- the secrets table ---------------------------------------------------------
# Measured 2026-11-29 against coturn 4.19.1: a credential under no registered
# secret is answered 401 on every retry, and over TURNS turnutils_uclient gives
# up after 30 retries with "Cannot complete Allocation" and exit status 255.
expect_allocates() {
  local label="$1" out
  out="$(uclient 203.0.113.9 "$2" "$3")"
  if allocated "$out"; then
    report pass "$label allocated"
  else
    report fail "$label did not allocate" "$(printf '%s' "$out" | tr '\n' ' ' | cut -c1-200)"
  fi
}
expect_refused() {
  local label="$1" out
  out="$(uclient 203.0.113.9 "$2" "$3")"
  if allocated "$out"; then
    report fail "$label was NOT refused"
  elif printf '%s' "$out" | grep -q 'Cannot complete Allocation'; then
    report pass "$label was refused"
  else
    report unclear "could not tell whether $label was refused" "$(printf '%s' "$out" | tr '\n' ' ' | cut -c1-200)"
  fi
}

if [ "$PAUSED" = 1 ]; then
  skip_paused "coturn's use of the secrets table was"
elif [ "$TABLE_READY" = 1 ]; then
  U="$(run_user verify-a)"
  expect_allocates "a credential under registered key A" "$U" "$(mint "$U" "$KEY_A")"
  U="$(run_user verify-unregistered)"
  expect_refused "a credential under a key never registered" "$U" "$(mint "$U" "$KEY_UNREGISTERED")"
  U="$(run_user verify-b)"
  expect_refused "a credential keyed with key B's 32 decoded bytes" "$U" "$(mint_over_decoded_bytes "$U" "$KEY_B")"
  expect_allocates "the same username's credential keyed with key B's 64 hex characters" "$U" "$(mint "$U" "$KEY_B")"
  if REV_OUT="$("$HERE/revoke-exchange.sh" "$VERIFY_A" 2>&1)"; then
    # Measured: a new allocation is refused within about 200 ms of the delete.
    sleep 1
    U="$(run_user verify-a-revoked)"
    expect_refused "a new allocation under revoked key A" "$U" "$(mint "$U" "$KEY_A")"
  else
    report fail "could not revoke key A" "$(printf '%s' "$REV_OUT" | tr '\n' ' ' | cut -c1-160)"
  fi
else
  report unclear "no key was registered, so the secrets table was not probed"
fi

# --- the registrar ---------------------------------------------------------------
# Configured when the host holds the relay-owner token. Every request goes over
# HTTPS -- to the registrar's own name on 443, through the front, where the host
# routes one, and otherwise to the realm's name on the registrar's port -- and
# the token and key reach curl on stdin, never its command line. Judged by the
# status code and by reading the mapping and the table back, never by the
# response text. A proxy in the environment is bypassed: the probe tests the
# address it names.
REGISTRAR_TOKEN_FILE="${ALCOVE_RELAY_REGISTRAR_TOKEN_FILE:-$ETC/registrar-token}"
read -r -d '' -a REGISTRAR_NAMES <<< "${ALCOVE_RELAY_REGISTRAR_NAME:-}" || true
if [ "${#REGISTRAR_NAMES[@]}" -gt 0 ]; then
  REGISTRAR_HOST="${REGISTRAR_NAMES[0]}"
  REGISTRAR_PORT=443
else
  REGISTRAR_HOST="$REALM"
  REGISTRAR_PORT="${ALCOVE_RELAY_REGISTRAR_PORT:-8443}"
fi
# The registrar answers with a failure once its table has been locked for 10 s
# (BUSY_TIMEOUT_SECONDS in relay_table.py), well inside the limit given here.
registrar_status() {
  local method="$1" token="$2" body="$3" target="${4:-$CONNECT}"
  {
    printf 'url = "https://%s:%s/exchanges/%s"\n' "$REGISTRAR_HOST" "$REGISTRAR_PORT" "$VERIFY_R"
    printf 'request = "%s"\n' "$method"
    printf 'header = "Alcove-Relay-Verify-Run: 1"\n'
    [ -z "$token" ] || printf 'header = "Authorization: Bearer %s"\n' "$token"
    if [ -n "$body" ]; then
      printf 'header = "Content-Type: application/json"\n'
      printf 'data = "%s"\n' "${body//\"/\\\"}"
    fi
  } | bounded 30 curl -sS -K - --noproxy '*' --connect-to "$REGISTRAR_HOST:$REGISTRAR_PORT:$target:$REGISTRAR_PORT" \
    -o /dev/null -w '%{http_code}' 2>/dev/null
}
# 0 when the mapping points the id at this run's key and the table lists it, 3
# when neither holds it, and anything else when the two disagree or the table
# cannot be read.
registrar_read_back() {
  (
    # shellcheck source=exchange-keys.sh
    . "$HERE/exchange-keys.sh"
    printf '%s\n' "$KEY_R" | relay_table status "$VERIFY_R" 2>/dev/null
  )
}
expect_status() {
  local label="$1" want="$2" got="$3" target="${4:-$CONNECT}"
  if [ "$got" = "$want" ]; then
    report pass "$label was answered $want"
  elif [ -z "$got" ] || [ "$got" = 000 ]; then
    report unclear "$label got no answer from $target:$REGISTRAR_PORT" "is alcove-relay-registrar.service running? journalctl -u alcove-relay-registrar.service"
  else
    report fail "$label was answered $got, not $want"
  fi
}

if [ ! -f "$REGISTRAR_TOKEN_FILE" ]; then
  printf '  SKIP     the registrar is not configured on this host (no %s)\n' "$REGISTRAR_TOKEN_FILE"
else
  REGISTRAR_TOKEN="$(tr -d '[:space:]' < "$REGISTRAR_TOKEN_FILE")"
  REGISTER_BODY="{\"key\": \"$KEY_R\", \"maxAgeDays\": 1}"
  STATUS="$(registrar_status PUT "$REGISTRAR_TOKEN" "$REGISTER_BODY")"
  expect_status "a registration with the token" 200 "$STATUS"
  REGISTERED=0; registrar_read_back || REGISTERED=$?
  if [ "$STATUS" = 200 ]; then
    if [ "$REGISTERED" -eq 0 ]; then
      report pass "the registration is in the mapping and the secrets table"
    else
      report fail "the registrar answered 200, but the mapping and the secrets table do not both hold the key"
    fi
  fi
  # The refused calls name another key, so one that wrote would move the
  # mapping off this run's key.
  OTHER_BODY="{\"key\": \"$(openssl rand -hex 32)\", \"maxAgeDays\": 1}"
  expect_status "a registration with no token" 401 "$(registrar_status PUT "" "$OTHER_BODY")"
  expect_status "a registration with a wrong token" 401 "$(registrar_status PUT "$(openssl rand -hex 32)" "$OTHER_BODY")"
  expect_status "a revocation with no token" 401 "$(registrar_status DELETE "" "")"
  for name in ${REGISTRAR_NAMES[@]+"${REGISTRAR_NAMES[@]}"}; do
    [ "$name" != "$REGISTRAR_HOST" ] || continue
    STATUS="$(REGISTRAR_HOST="$name"; registrar_status PUT "" "$OTHER_BODY" "${ALCOVE_RELAY_VERIFY_CONNECT:-$name}")"
    if [ "$STATUS" = 401 ]; then
      report pass "a registration with no token at $name was answered 401"
    elif [ -z "$STATUS" ] || [ "$STATUS" = 000 ]; then
      report fail "the registrar did not answer at $name, under a certificate for it" "$NAME_REMEDY"
    else
      report fail "a registration with no token at $name was answered $STATUS, not 401"
    fi
  done
  # Where enrollment without a token is on, it cannot take an id another key
  # holds, and repeating the held key changes nothing. Each counts against the
  # rate limit for this host's own address. Sent to loopback, directly or with
  # the front's PROXY header naming it, because the registrar admits a verify
  # id without a token only from this host.
  ENROLL_OTHER_BODY="{\"key\": \"$(openssl rand -hex 32)\", \"maxAgeDays\": null}"
  ENROLL_OWN_BODY="{\"key\": \"$KEY_R\", \"maxAgeDays\": null}"
  if [ "${ALCOVE_RELAY_REGISTRAR_TOKENLESS_ENROLLMENT:-off}" = on ] && [ "$REGISTERED" -eq 0 ]; then
    expect_status "an enrollment without a token naming another key" 409 \
      "$(registrar_status POST "" "$ENROLL_OTHER_BODY" 127.0.0.1)" 127.0.0.1
    expect_status "an enrollment without a token naming the registered key" 200 \
      "$(registrar_status POST "" "$ENROLL_OWN_BODY" 127.0.0.1)" 127.0.0.1
  fi
  READ_BACK=0; registrar_read_back || READ_BACK=$?
  if [ "$READ_BACK" -eq "$REGISTERED" ]; then
    report pass "the refused calls left the mapping and the secrets table unchanged"
  else
    report fail "a refused call changed the mapping or the secrets table"
  fi
  if [ "$REGISTERED" -eq 0 ]; then
    STATUS="$(registrar_status DELETE "$REGISTRAR_TOKEN" "")"
    expect_status "a revocation with the token" 200 "$STATUS"
    READ_BACK=0; registrar_read_back || READ_BACK=$?
    if [ "$READ_BACK" -eq 3 ]; then
      report pass "the revocation removed the key from the mapping and the secrets table"
    else
      report fail "after the revocation the mapping or the secrets table still holds the key"
    fi
  fi
fi

# --- the WebSocket relay ---------------------------------------------------------
# Configured where relay.env names the relay. Both sockets go through the front
# on 443 under the relay's name, and the key reaches the probe on stdin.
read -r -d '' -a WEBSOCKET_NAMES <<< "${ALCOVE_RELAY_WEBSOCKET_NAME:-}" || true
WEBSOCKET_NAME="${WEBSOCKET_NAMES[0]:-}"
WEBSOCKET_NAME="${WEBSOCKET_NAME%.}"
# front.conf.tmpl's limit_conn_zone for the WebSocket relay server, whose
# refusal line names the zone and the client's address.
WEBSOCKET_ZONE=alcove_websocket_relay
FRONT_UNIT=alcove-relay-front.service
# 0 when the front's journal since $1 holds a refusal line for the zone with a
# non-empty client address, which it leaves in REFUSAL_CLIENT; 1 when it holds
# none after 10 s of reads; 2 when it cannot be read. The front counts the
# address its PROXY header names, which is the probe's own only when nothing
# translates it on the way, so the line is not matched to the probe's address.
REFUSAL_CLIENT=
refusal_logged() {
  local journal attempt
  for attempt in 1 2 3 4 5 6 7 8 9 10; do
    journal="$(bounded 10 journalctl -q -u "$FRONT_UNIT" --since "$1" --no-pager -o cat 2>&1)" || return 2
    REFUSAL_CLIENT="$(grep -F "limiting connections by zone \"$WEBSOCKET_ZONE\"" <<<"$journal" \
      | sed -n 's/.*client: \([^,[:space:]][^,[:space:]]*\),.*/\1/p' | head -n 1)"
    [ -z "$REFUSAL_CLIENT" ] || return 0
    [ "$attempt" = 10 ] || sleep 1
  done
  return 1
}
# pair_websockets <target> <name>: pairs two sockets under this run's key and
# reports it, leaving the probe's exit status in WS_STATUS.
pair_websockets() {
  local hint="is alcove-relay-websocket.service running? journalctl -u alcove-relay-websocket.service"
  [ "$2" = "$WEBSOCKET_NAME" ] || hint="at $2: $NAME_REMEDY"
  WS_STATUS=0
  WS_OUT="$(printf '%s\n' "$KEY_W" | bounded 60 python3 -B "$HERE/websocket-pair.py" "$1" 443 "$2" "$VERIFY_W" 2>&1)" || WS_STATUS=$?
  WS_DETAIL="$(printf '%s' "$WS_OUT" | tr '\n' ' ' | cut -c1-200)"
  case "$WS_STATUS" in
    0) report pass "two sockets paired at the WebSocket relay through the front and a message crossed" "$WS_DETAIL" ;;
    5) report fail "the front did not serve a certificate for $2" "$WS_DETAIL; $NAME_REMEDY" ;;
    4|6) report fail "the WebSocket relay did not pair two sockets and forward a message at $2" "$WS_DETAIL" ;;
    *) report unclear "could not ask the WebSocket relay through the front" \
         "$WS_DETAIL; $hint" ;;
  esac
}
if [ -z "$WEBSOCKET_NAME" ]; then
  printf '  SKIP     the WebSocket relay is not configured on this host (no ALCOVE_RELAY_WEBSOCKET_NAME)\n'
elif [ "$PAUSED" = 1 ]; then
  skip_paused "the WebSocket relay was"
elif ! WS_REG_OUT="$(printf '%s\n' "$KEY_W" | ALCOVE_RELAY_VERIFY_RUN=1 "$HERE/register-exchange.sh" "$VERIFY_W" none 2>&1)"; then
  report unclear "could not register $VERIFY_W, so the WebSocket relay was not probed" \
    "$(printf '%s' "$WS_REG_OUT" | tr '\n' ' ' | cut -c1-160)"
else
  for name in "${WEBSOCKET_NAMES[@]}"; do
    name="${name%.}"
    [ "$name" = "$WEBSOCKET_NAME" ] || pair_websockets "${ALCOVE_RELAY_VERIFY_CONNECT:-$name}" "$name"
  done
  pair_websockets "$CONNECT" "$WEBSOCKET_NAME"
  # The front holds 8 WebSocket relay sockets from each client address. This
  # host reaches it from two: the address it connects to CONNECT from, and
  # 127.0.0.1. Asked only once two sockets have paired, since a socket the
  # front admits must reach the relay to be answered.
  if [ "$WS_STATUS" != 0 ]; then
    report unclear "the front's bound on WebSocket relay sockets for each client address was not probed, since the relay did not pair two sockets"
  else
    LIMIT_SINCE="$(date '+%Y-%m-%d %H:%M:%S')"
    LIMIT_OUT="$(bounded 60 python3 -B "$HERE/websocket-address-limit.py" "$CONNECT" 443 "$WEBSOCKET_NAME" 127.0.0.1 2>&1)"
    LIMIT_STATUS=$?
    LIMIT_DETAIL="$(printf '%s' "$LIMIT_OUT" | tr '\n' ' ' | cut -c1-200)"
    case "$LIMIT_STATUS" in
      0) report pass "the front admitted 8 WebSocket relay sockets from one client address and one from another, and closed a ninth from the first" "$LIMIT_DETAIL" ;;
      6) report fail "the front closed a WebSocket relay socket it should have admitted" \
           "$LIMIT_DETAIL; if the closed socket is the one from the second address, the front counts every client as one address" ;;
      7) report fail "the front did not close a ninth WebSocket relay socket from one client address" "$LIMIT_DETAIL" ;;
      4|5) report fail "the front's WebSocket relay server did not upgrade the per-address probe's sockets" "$LIMIT_DETAIL" ;;
      *) report unclear "could not ask the front's bound on WebSocket relay sockets for each client address" "$LIMIT_DETAIL" ;;
    esac
    if [ "$LIMIT_STATUS" = 0 ]; then
      REFUSED_ADDRESS="$(printf '%s\n' "$LIMIT_OUT" | sed -n 's/.*, and closed a ninth from \([^ ]*\) unanswered$/\1/p' | tail -n 1)"
      REFUSAL_LOGGED=0; refusal_logged "$LIMIT_SINCE" || REFUSAL_LOGGED=$?
      case "$REFUSAL_LOGGED" in
        0) if [ -n "$REFUSED_ADDRESS" ] && [ "$REFUSED_ADDRESS" != "$REFUSAL_CLIENT" ]; then
             report pass "the front logged its refusal of the ninth WebSocket relay socket, naming $REFUSAL_CLIENT" \
               "the probe's own address was $REFUSED_ADDRESS; the front counts the address its PROXY header names"
           else
             report pass "the front logged its refusal of the ninth WebSocket relay socket, naming $REFUSAL_CLIENT"
           fi ;;
        1) report fail "the front closed the ninth WebSocket relay socket${REFUSED_ADDRESS:+ from $REFUSED_ADDRESS} but logged no refusal" \
             "no 'limiting connections by zone \"$WEBSOCKET_ZONE\"' line naming a client in journalctl -u $FRONT_UNIT since $LIMIT_SINCE; is limit_conn_log_level in /etc/alcove-relay/front.conf at the error_log level or above?" ;;
        *) report unclear "could not read the front's journal for its refusal of the ninth WebSocket relay socket" "journalctl -u $FRONT_UNIT failed" ;;
      esac
    fi
  fi
fi

printf '\n%s pass, %s fail, %s unclear\n' "$PASS" "$FAIL" "$UNCLEAR"
if [ "$FAIL" -gt 0 ] || [ "$UNCLEAR" -gt 0 ]; then exit 1; fi
exit 0

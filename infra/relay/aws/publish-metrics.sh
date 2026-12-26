#!/bin/bash
# Publish the registrar's and the WebSocket relay's counts, coturn's open
# allocations, and the days left on the certificates this host serves, to
# CloudWatch, for the relay's alarms (README.md, Monitoring).
#
#   publish-metrics.sh [--heartbeat]
#
# The registrar writes each count since its start to its counters file
# (README.md, The registrar, What it counts), and the WebSocket relay writes
# its own (README.md, The WebSocket relay). A run publishes how much each
# count rose since the last publish, under the namespace Alcove/Relay in
# ALCOVE_RELAY_METRICS_REGION, then records the counts it published. A count
# that did not rise is not published. The first run that reads a file records
# its counts and publishes none, so counts from before the install do not land
# in one sum. A failed publish records nothing, so the next run publishes the
# same rise.
#
# The registrar's file is read strictly: a malformed one stops the run. The
# WebSocket relay's never does: a count it lacks, or a record of its counts
# that lacks one, is passed over with a line naming the file, and the rest are
# published, so a file an older relay wrote, or none, holds nothing up.
#
# relay_certificate_days_left and, where broker.env names a broker,
# broker_certificate_days_left are read from a TLS handshake on loopback, not
# from a file, so a renewal the service did not take shows too. Each is
# published once a UTC day, in a call before the counts'. A service whose unit
# systemd has disabled or masked, and that is not running, is switched off on
# purpose and is not read. An address that cannot be read is tried again by the
# next run and never stops a run; meanwhile the lowest of the others is
# published, once that day.
#
# open_allocations is how many allocations coturn has open now, from its metrics
# endpoint on loopback, published in a call of its own by each run that reads
# one or more. It is not read while alcove-relay.service is switched off.
#
# The first run of each UTC day that reads the registrar's counts and coturn's
# open allocations, with that day's certificates read, also publishes one
# heartbeat datapoint, in the same aws call as any rise. A run with nothing left
# to publish starts no aws process. --heartbeat publishes one heartbeat and
# nothing else, recording nothing: install.sh's test publish.
#
# relays_paused is 1 while the relays are paused at the daily traffic budget and
# 0 once they are not (README.md, The traffic budget). It is published in a call
# of its own, once at each change, and again by the next run where that failed.
# ALCOVE_RELAY_BUDGET_ROOT prefixes the pause file's path for
# scripts/relay-metrics.test.mjs.
set -euo pipefail

ENV_FILE="${ALCOVE_RELAY_ENV_FILE:-/etc/alcove-relay/relay.env}"
COUNTERS_FILE="${ALCOVE_RELAY_COUNTERS_FILE:-/var/lib/alcove-relay/registrar-counters}"
WEBSOCKET_COUNTERS_FILE="${ALCOVE_RELAY_WEBSOCKET_COUNTERS_FILE:-/var/lib/alcove-relay-websocket/counters}"
STATE_FILE="${ALCOVE_RELAY_METRICS_STATE_FILE:-/var/lib/alcove-relay-metrics/published}"
WEBSOCKET_STATE_FILE="$STATE_FILE-websocket"
PAUSED_STATE_FILE="$STATE_FILE-relays-paused"
PAUSED_FILE="${ALCOVE_RELAY_BUDGET_ROOT:-}/var/lib/alcove-relay-budget/paused"
CERTIFICATES_STATE_FILE="$STATE_FILE-certificates"
BROKER_ENV_FILE="${ALCOVE_BROKER_ENV_FILE:-/etc/alcove-broker/broker.env}"
# Where this host's two TLS fronts listen. Loopback, so a reading depends on
# neither DNS nor whether the host reaches its own public address.
RELAY_CERTIFICATE_ADDRESS="${ALCOVE_RELAY_CERTIFICATE_ADDRESS:-127.0.0.1:443}"
BROKER_CERTIFICATE_ADDRESS="${ALCOVE_BROKER_CERTIFICATE_ADDRESS:-127.0.0.1:8443}"
# coturn's metrics endpoint, as turnserver.conf.tmpl sets it.
TURN_METRICS_URL=http://127.0.0.1:9641/metrics
# The instance role's PutMetricData permission names this namespace
# (aws/provision.md, The instance role).
NAMESPACE=Alcove/Relay
COUNTS=(tokenless_enrollments rate_limit_refusals client_cap_refusals tokenless_ceiling_refusals busy_refusals)
WEBSOCKET_COUNTS=(websocket_pairing_cap_refusals websocket_upgrade_cap_refusals)
HEARTBEAT_DATUM="MetricName=publisher_heartbeat,Value=1,Unit=Count"

die() { printf 'publish-metrics: %s\n' "$*" >&2; exit 1; }
note() { printf 'publish-metrics: %s\n' "$*" >&2; }

HEARTBEAT_ONLY=0
if [ "$#" -eq 1 ] && [ "$1" = --heartbeat ]; then
  HEARTBEAT_ONLY=1
elif [ "$#" -ne 0 ]; then
  printf 'usage: publish-metrics.sh [--heartbeat]\n' >&2
  exit 2
fi

[ -f "$ENV_FILE" ] || die "no $ENV_FILE"
# shellcheck disable=SC1090
. "$ENV_FILE"
[ -n "${ALCOVE_RELAY_METRICS_REGION:-}" ] \
  || die "ALCOVE_RELAY_METRICS_REGION is unset in $ENV_FILE; set it to the region the relay's alarms are in"

if [ "$HEARTBEAT_ONLY" = 1 ]; then
  command -v aws >/dev/null 2>&1 \
    || die "no aws command on PATH, so nothing can be published; install the AWS CLI version 2, or leave ALCOVE_RELAY_METRICS_REGION unset"
  aws cloudwatch put-metric-data --region "$ALCOVE_RELAY_METRICS_REGION" \
    --namespace "$NAMESPACE" --metric-data "$HEARTBEAT_DATUM" \
    || die "CloudWatch refused or did not answer a test publish to $NAMESPACE in $ALCOVE_RELAY_METRICS_REGION; check the instance role's permission (aws/provision.md, The instance role)"
  printf 'publish-metrics: published a heartbeat to %s in %s\n' "$NAMESPACE" "$ALCOVE_RELAY_METRICS_REGION" >&2
  exit 0
fi

PAUSED=0
[ ! -e "$PAUSED_FILE" ] || PAUSED=1
PUBLISHED_PAUSED=0
[ ! -f "$PAUSED_STATE_FILE" ] || PUBLISHED_PAUSED="$(cat "$PAUSED_STATE_FILE")"
if [ "$PAUSED" != "$PUBLISHED_PAUSED" ]; then
  aws cloudwatch put-metric-data --region "$ALCOVE_RELAY_METRICS_REGION" \
    --namespace "$NAMESPACE" --metric-data "MetricName=relays_paused,Value=$PAUSED,Unit=Count" \
    || die "CloudWatch refused or did not answer the publish of relays_paused=$PAUSED; the next run publishes it again"
  mkdir -p "$(dirname "$PAUSED_STATE_FILE")"
  printf '%s\n' "$PAUSED" > "$PAUSED_STATE_FILE"
  note "published relays_paused=$PAUSED to $NAMESPACE in $ALCOVE_RELAY_METRICS_REGION"
fi

REGISTRAR_READ=1
if [ ! -f "$COUNTERS_FILE" ]; then
  note "no $COUNTERS_FILE, so the registrar has written no counts; none of its counts are published"
  REGISTRAR_READ=0
fi

# field <text> <name> <pattern> <file> <what the value must be>: the value of
# the one name=value line in a file's text. A missing, repeated or malformed
# line stops the run naming the file and the field, never the value.
field() {
  local text="$1" name="$2" pattern="$3" source="$4" expected="$5" lines value
  lines="$(printf '%s\n' "$text" | grep -c "^$name=" || true)"
  [ "$lines" = 1 ] || die "$source has $lines lines for $name, not 1"
  value="$(printf '%s\n' "$text" | sed -n "s/^$name=//p")"
  [[ "$value" =~ $pattern ]] || die "$source has a $name that is not $expected"
  printf '%s' "$value"
}

# optional_field <text> <name> <pattern>: the value of the one name=value line
# in a file's text, or nothing where that line is missing, repeated or
# malformed. It never stops the run.
optional_field() {
  local text="$1" name="$2" pattern="$3" lines value
  lines="$(printf '%s\n' "$text" | grep -c "^$name=" || true)"
  [ "$lines" = 1 ] || return 0
  value="$(printf '%s\n' "$text" | sed -n "s/^$name=//p")"
  if [[ "$value" =~ $pattern ]]; then printf '%s' "$value"; fi
  return 0
}

STARTED_PATTERN='^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$'
COUNT_PATTERN='^[0-9]{1,18}$'
HEARTBEAT_PATTERN='^([0-9]{4}-[0-9]{2}-[0-9]{2})?$'
TODAY="$(date -u +%F)"

# coreutils timeout, or perl's alarm where there is none, as in verify.sh.
if command -v timeout >/dev/null 2>&1; then
  bounded() { timeout "$@"; }
else
  bounded() { perl -e 'alarm shift; exec { $ARGV[0] } @ARGV or die "$ARGV[0]: $!\n"' "$@"; }
fi

# days_left <address> <name>: the whole days until the certificate served at
# the address for the name expires, below 0 once it has, or nothing where none
# could be read.
days_left() {
  local served end
  served="$(bounded 10 openssl s_client -connect "$1" -servername "$2" </dev/null 2>/dev/null)" || true
  end="$(printf '%s\n' "$served" | openssl x509 -noout -enddate 2>/dev/null)" || return 0
  python3 -I -c 'import ssl, sys, time
print(int((ssl.cert_time_to_seconds(sys.argv[1]) - time.time()) // 86400))' "${end#notAfter=}" 2>/dev/null || true
}

# switched_off <unit>: systemd has the unit disabled or masked and it is not
# running, so its service was switched off on purpose. Anything else, no answer
# included, reads as switched on, so a certificate is never passed over on a
# failed question.
switched_off() {
  case "$(bounded 10 systemctl is-enabled "$1" 2>/dev/null || true)" in
    disabled|masked|masked-runtime) ;;
    *) return 1 ;;
  esac
  case "$(bounded 10 systemctl is-active "$1" 2>/dev/null || true)" in
    inactive|failed) return 0 ;;
  esac
  return 1
}

CERTIFICATES_READ=1
CERTIFICATES_LAST=""
[ ! -f "$CERTIFICATES_STATE_FILE" ] || CERTIFICATES_LAST="$(head -c 4096 "$CERTIFICATES_STATE_FILE")"
CERTIFICATES_RECORD=()
CERTIFICATES_DATA=()
CERTIFICATES_SUMMARY=""

# certificate <metric> <unit> <address> <name> [<unit> <address> <name>...]:
# the least days left over the services that present the certificate and are
# not switched off, unless it was published today. Where one cannot be read,
# the least of the others is published once that day, recorded apart so later
# runs still try.
certificate() {
  local metric="$1" least="" unread=0 record="$1" days
  shift
  if [ "$(optional_field "$CERTIFICATES_LAST" "$metric" "$HEARTBEAT_PATTERN")" = "$TODAY" ]; then
    CERTIFICATES_RECORD+=("$metric=$TODAY")
    return 0
  fi
  while [ "$#" -ge 3 ]; do
    if ! switched_off "$1"; then
      days="$(days_left "$2" "$3")"
      if [ -z "$days" ]; then
        note "could not read a certificate for $3 at $2, so the day's heartbeat is not published until a run can"
        unread=1
        CERTIFICATES_READ=0
      elif [ -z "$least" ] || [ "$days" -lt "$least" ]; then
        least="$days"
      fi
    fi
    shift 3
  done
  if [ "$unread" = 1 ]; then
    record="${metric}_partial"
    if [ "$(optional_field "$CERTIFICATES_LAST" "$record" "$HEARTBEAT_PATTERN")" = "$TODAY" ]; then
      CERTIFICATES_RECORD+=("$record=$TODAY")
      return 0
    fi
  fi
  [ -n "$least" ] || return 0
  CERTIFICATES_RECORD+=("$record=$TODAY")
  CERTIFICATES_DATA+=("MetricName=$metric,Value=$least,Unit=Count")
  CERTIFICATES_SUMMARY="$CERTIFICATES_SUMMARY $metric=$least"
}

# The registrar reads the relay's certificate itself, at its start, so it can
# serve an older one than the front does. A service's names are on one
# certificate, so it is asked for its first.
read -r -d '' REGISTRAR_NAME _ <<< "${ALCOVE_RELAY_REGISTRAR_NAME:-}" || true
certificate relay_certificate_days_left \
  alcove-relay-front.service "$RELAY_CERTIFICATE_ADDRESS" "${ALCOVE_RELAY_REALM:-}" \
  alcove-relay-registrar.service "127.0.0.1:${ALCOVE_RELAY_REGISTRAR_PORT:-8443}" \
  "${REGISTRAR_NAME:-${ALCOVE_RELAY_REALM:-}}"
if [ -f "$BROKER_ENV_FILE" ]; then
  # shellcheck disable=SC1090
  read -r -d '' BROKER_NAME _ <<< "$(. "$BROKER_ENV_FILE"; printf '%s' "${ALCOVE_BROKER_NAME:-}")" || true
  if [ -n "$BROKER_NAME" ]; then
    certificate broker_certificate_days_left \
      alcove-broker-tls.service "$BROKER_CERTIFICATE_ADDRESS" "$BROKER_NAME"
  fi
fi
if [ "${#CERTIFICATES_DATA[@]}" -gt 0 ]; then
  aws cloudwatch put-metric-data --region "$ALCOVE_RELAY_METRICS_REGION" \
    --namespace "$NAMESPACE" --metric-data "${CERTIFICATES_DATA[@]}" \
    || die "CloudWatch refused or did not answer the publish of$CERTIFICATES_SUMMARY; the next run publishes it again"
  mkdir -p "$(dirname "$CERTIFICATES_STATE_FILE")"
  printf '%s\n' "${CERTIFICATES_RECORD[@]}" > "$CERTIFICATES_STATE_FILE"
  note "published$CERTIFICATES_SUMMARY to $NAMESPACE in $ALCOVE_RELAY_METRICS_REGION"
fi

# open_allocations: the sum of coturn's turn_total_allocations samples, one for
# each kind of client socket. coturn names the series before it has a sample, so
# the series alone is 0; without it, nothing is printed.
open_allocations() {
  bounded 10 curl -sf "$TURN_METRICS_URL" 2>/dev/null | awk '
    $1 == "#" && $2 == "TYPE" && $3 == "turn_total_allocations" { named = 1 }
    /^turn_total_allocations[{ ]/ { open += $NF }
    END { if (named) printf "%d", open }' || true
}

ALLOCATIONS_READ=1
if ! switched_off alcove-relay.service; then
  ALLOCATIONS="$(open_allocations)"
  if [ -z "$ALLOCATIONS" ]; then
    note "could not read coturn's open allocations at $TURN_METRICS_URL, so the day's heartbeat is not published until a run can"
    ALLOCATIONS_READ=0
  elif [ "$ALLOCATIONS" -gt 0 ]; then
    aws cloudwatch put-metric-data --region "$ALCOVE_RELAY_METRICS_REGION" \
      --namespace "$NAMESPACE" --metric-data "MetricName=open_allocations,Value=$ALLOCATIONS,Unit=Count" \
      || die "CloudWatch refused or did not answer the publish of open_allocations=$ALLOCATIONS; the next run reads the count again"
    note "published open_allocations=$ALLOCATIONS to $NAMESPACE in $ALCOVE_RELAY_METRICS_REGION"
  fi
fi

DATA=()
SUMMARY=""
# The UTC day of the last heartbeat published, empty before the first.
HEARTBEAT=""

record() {
  local dir tmp
  dir="$(dirname "$STATE_FILE")"
  mkdir -p "$dir"
  tmp="$(mktemp "$dir/.published.XXXXXX")"
  {
    printf 'started=%s\n' "$STARTED"
    for i in "${!COUNTS[@]}"; do printf '%s=%s\n' "${COUNTS[$i]}" "${NOW[$i]}"; done
    printf 'heartbeat=%s\n' "$HEARTBEAT"
  } > "$tmp"
  mv "$tmp" "$STATE_FILE"
}

if [ "$REGISTRAR_READ" = 1 ]; then
  # One read, so every field comes from the same version of a file the
  # registrar replaces whole.
  CURRENT="$(head -c 4096 "$COUNTERS_FILE")"
  STARTED="$(field "$CURRENT" started "$STARTED_PATTERN" "$COUNTERS_FILE" "a UTC time")"
  # NOW[i] is the count named COUNTS[i]: bash 3.2, the test platform's, has no
  # associative arrays.
  NOW=()
  for name in "${COUNTS[@]}"; do
    NOW+=("$(field "$CURRENT" "$name" "$COUNT_PATTERN" "$COUNTERS_FILE" "a whole number")")
  done

  if [ ! -f "$STATE_FILE" ]; then
    record
    note "recorded the counts since $STARTED; later rises are published"
  else
    LAST="$(head -c 4096 "$STATE_FILE")"
    REMEDY="delete it, and the next run records the counts again"
    LAST_STARTED="$(field "$LAST" started "$STARTED_PATTERN" "$STATE_FILE" "a UTC time; $REMEDY")"
    HEARTBEAT="$(field "$LAST" heartbeat "$HEARTBEAT_PATTERN" "$STATE_FILE" "a UTC date; $REMEDY")"
    for i in "${!COUNTS[@]}"; do
      name="${COUNTS[$i]}"
      last=0
      # A changed start means the registrar restarted and its counts began again at 0.
      if [ "$LAST_STARTED" = "$STARTED" ]; then
        last="$(field "$LAST" "$name" "$COUNT_PATTERN" "$STATE_FILE" "a whole number; $REMEDY")"
      fi
      now="${NOW[$i]}"
      if [ "$((10#$now))" -lt "$((10#$last))" ]; then
        last=0
      fi
      rise=$((10#$now - 10#$last))
      if [ "$rise" -gt 0 ]; then
        DATA+=("MetricName=$name,Value=$rise,Unit=Count")
        SUMMARY="$SUMMARY $name=$rise"
      fi
    done
    if [ "${#DATA[@]}" -eq 0 ] && [ "$LAST_STARTED" != "$STARTED" ]; then
      record
    fi
  fi
fi

# The WebSocket relay's counts, with a record of their own beside the
# registrar's. WEBSOCKET_NOW[i] is the count named WEBSOCKET_COUNTS[i], empty
# where the file lacks it; an empty count in the record is taken afresh.
WEBSOCKET_STARTED=""
WEBSOCKET_NOW=()
WEBSOCKET_RECORD=0

record_websocket() {
  local dir tmp
  dir="$(dirname "$WEBSOCKET_STATE_FILE")"
  mkdir -p "$dir"
  tmp="$(mktemp "$dir/.published-websocket.XXXXXX")"
  {
    printf 'started=%s\n' "$WEBSOCKET_STARTED"
    for i in "${!WEBSOCKET_COUNTS[@]}"; do
      printf '%s=%s\n' "${WEBSOCKET_COUNTS[$i]}" "${WEBSOCKET_NOW[$i]}"
    done
  } > "$tmp"
  mv "$tmp" "$WEBSOCKET_STATE_FILE"
}

if [ -f "$WEBSOCKET_COUNTERS_FILE" ]; then
  WEBSOCKET_READABLE=1
  WEBSOCKET_CURRENT="$(head -c 4096 "$WEBSOCKET_COUNTERS_FILE" 2>/dev/null)" || WEBSOCKET_READABLE=0
  if [ "$WEBSOCKET_READABLE" = 1 ]; then
    WEBSOCKET_STARTED="$(optional_field "$WEBSOCKET_CURRENT" started "$STARTED_PATTERN")"
  fi
  if [ "$WEBSOCKET_READABLE" = 0 ]; then
    note "$WEBSOCKET_COUNTERS_FILE could not be read, so none of its counts are published"
  elif [ -z "$WEBSOCKET_STARTED" ]; then
    note "$WEBSOCKET_COUNTERS_FILE has no single started line holding a UTC time, so none of its counts are published"
  else
    WEBSOCKET_LAST=""
    if [ -f "$WEBSOCKET_STATE_FILE" ]; then
      WEBSOCKET_LAST="$(head -c 4096 "$WEBSOCKET_STATE_FILE")"
    fi
    LAST_WEBSOCKET_STARTED="$(optional_field "$WEBSOCKET_LAST" started "$STARTED_PATTERN")"
    if [ "$LAST_WEBSOCKET_STARTED" != "$WEBSOCKET_STARTED" ]; then
      WEBSOCKET_RECORD=1
    fi
    for name in "${WEBSOCKET_COUNTS[@]}"; do
      now="$(optional_field "$WEBSOCKET_CURRENT" "$name" "$COUNT_PATTERN")"
      WEBSOCKET_NOW+=("$now")
      if [ -z "$now" ]; then
        note "$WEBSOCKET_COUNTERS_FILE has no single $name line holding a whole number, so that count is not published"
        continue
      fi
      # With no record of the relay's counts, they are recorded, not published.
      [ -n "$LAST_WEBSOCKET_STARTED" ] || continue
      last=0
      # A changed start means the relay restarted and its counts began again at 0.
      if [ "$LAST_WEBSOCKET_STARTED" = "$WEBSOCKET_STARTED" ]; then
        last="$(optional_field "$WEBSOCKET_LAST" "$name" "$COUNT_PATTERN")"
        if [ -z "$last" ]; then
          WEBSOCKET_RECORD=1
          continue
        fi
      fi
      if [ "$((10#$now))" -lt "$((10#$last))" ]; then
        last=0
      fi
      rise=$((10#$now - 10#$last))
      if [ "$rise" -gt 0 ]; then
        DATA+=("MetricName=$name,Value=$rise,Unit=Count")
        SUMMARY="$SUMMARY $name=$rise"
      fi
    done
    if [ -z "$LAST_WEBSOCKET_STARTED" ]; then
      note "recorded the WebSocket relay's counts since $WEBSOCKET_STARTED; later rises are published"
    fi
  fi
elif [ -n "${ALCOVE_RELAY_WEBSOCKET_NAME:-}" ]; then
  note "no $WEBSOCKET_COUNTERS_FILE, so the WebSocket relay has written no counts; none of its counts are published"
fi

HEARTBEAT_NEXT="$HEARTBEAT"
if [ "$REGISTRAR_READ" = 1 ] && [ "$CERTIFICATES_READ" = 1 ] && [ "$ALLOCATIONS_READ" = 1 ] \
  && [ "$HEARTBEAT" != "$TODAY" ]; then
  DATA+=("$HEARTBEAT_DATUM")
  SUMMARY="$SUMMARY heartbeat"
  HEARTBEAT_NEXT="$TODAY"
fi

if [ "${#DATA[@]}" -eq 0 ]; then
  if [ "$WEBSOCKET_RECORD" = 1 ]; then
    record_websocket
  fi
  exit 0
fi

aws cloudwatch put-metric-data --region "$ALCOVE_RELAY_METRICS_REGION" \
  --namespace "$NAMESPACE" --metric-data "${DATA[@]}" \
  || die "CloudWatch refused or did not answer the publish of$SUMMARY; the next run publishes it again"
if [ "$REGISTRAR_READ" = 1 ]; then
  HEARTBEAT="$HEARTBEAT_NEXT"
  record
fi
if [ -n "$WEBSOCKET_STARTED" ]; then
  record_websocket
fi
note "published$SUMMARY to $NAMESPACE in $ALCOVE_RELAY_METRICS_REGION"

#!/bin/bash
# Show what the relay is doing: its alarms, traffic, cost, and what its host
# sees. Run it from your own machine. infra/relay/PLAYBOOK.md says what the
# answers mean and what to do about them.
#
#   AWS_PROFILE=<profile> AWS_REGION=<region> infra/relay/aws/diagnose.sh
#
# Read-only. It reads EC2 and CloudWatch, and runs one script on the host that
# starts, stops, writes and changes nothing there. It prints facts and names no
# cause. It finds the instance by the tag alcove:root = relay and the instance
# profile alcove-relay-instance, which the demo box does not have, so this file
# names no account, instance or address.
#
# Its output names client addresses: keep it out of this public repository.
#
# The host part runs in a Session Manager session, not through Run Command,
# which keeps each command's output, the client addresses with it, for up to
# 30 days.
#
# A step that fails says so and the later ones still run. Exit status: 0 when
# every step was read, 1 when one was not, 2 on a usage error.
set -uo pipefail

# Data transfer out to the internet, us-west-2, read from AWS's pricing API on
# 2026-12-20.
PRICE_PER_GB=0.09

usage() {
  cat <<'EOF'
usage: AWS_PROFILE=<profile> AWS_REGION=<region> diagnose.sh

Prints the relay's alarms, traffic, cost, services, traffic budget,
connections, registrar answers, counts, keys and failed logins. Read-only: it
changes nothing in AWS or on the host. Needs aws, jq and the Session Manager
plugin.
What the answers mean: infra/relay/PLAYBOOK.md
EOF
}

# How long the host may take to answer: its own limit of 240 seconds, and 30
# more. ALCOVE_DIAGNOSE_HOST_SECONDS is for scripts/relay-diagnose.test.mjs.
HOST_SECONDS="${ALCOVE_DIAGNOSE_HOST_SECONDS:-270}"

case "${1:-}" in
  '') ;;
  -h|--help) usage; exit 0 ;;
  *) usage >&2; exit 2 ;;
esac
REGION="${AWS_REGION:-${AWS_DEFAULT_REGION:-}}"
if [ -z "$REGION" ]; then
  printf 'AWS_REGION is not set. Set it to the region the relay runs in.\n\n' >&2
  usage >&2
  exit 2
fi
export AWS_REGION="$REGION" AWS_PAGER=""
for tool in aws jq base64; do
  command -v "$tool" >/dev/null 2>&1 || {
    printf '%s is not installed. Install it and run this again.\n' "$tool" >&2
    exit 2
  }
done

WORK="$(mktemp -d)" || exit 1
SESSION=
session_open() { [ -n "$SESSION" ] && kill -0 "$SESSION" 2>/dev/null; }
# Ends the session this script opened. Closing its input ends it; one that has
# not ended five seconds later is killed, the plugin the AWS CLI started first.
end_session() {
  exec 3>&-
  for _ in 1 2 3 4 5; do
    session_open || return 0
    sleep 1
  done
  { pkill -KILL -P "$SESSION"; kill -KILL "$SESSION"; wait "$SESSION"; } 2>/dev/null
}
trap '! session_open || end_session; rm -rf "$WORK"' EXIT
FAILED=0

section() { printf '\n== %s\n' "$1"; }
# what failed, what to do; the command's own first line of error between them.
failed() {
  FAILED=$((FAILED + 1))
  printf 'NOT READ: %s\n' "$1"
  (
    export LC_ALL=C
    grep -m 1 '[^[:space:]]' "$WORK/error" 2>/dev/null | cut -c1-300 | sed 's/^/  /'
  )
  printf '  %s\n' "$2"
}

printf 'The relay, read %s. Keep this output private: it names client addresses.\n' \
  "$(date -u +%FT%TZ)"

if ! aws sts get-caller-identity > /dev/null 2> "$WORK/error"; then
  section "Sign-in"
  failed "AWS did not accept a sign-in, so nothing below could be read." \
    "Sign in for the profile in AWS_PROFILE (aws sso login), check this machine is online, and run this again."
  exit 1
fi

# --- AWS ----------------------------------------------------------------------
section "Alarms (times UTC)"
if aws cloudwatch describe-alarms --alarm-name-prefix alcove-relay --output json \
  > "$WORK/alarms" 2> "$WORK/error"; then
  jq -r '
    if (.MetricAlarms | length) == 0 then "no alarm is named alcove-relay-* in this region"
    else .MetricAlarms | sort_by(.StateValue != "ALARM", .AlarmName)[]
      | "\(.StateValue)\t\(.AlarmName)\tsince \((.StateTransitionedTimestamp // .StateUpdatedTimestamp)[:16])"
    end' "$WORK/alarms" 2> "$WORK/error" \
    || failed "the alarms CloudWatch sent." "Read them in the CloudWatch console."
else
  failed "the alarms." "Check that the profile may read CloudWatch in $REGION."
fi

section "Instance"
INSTANCE=
STATE=
if aws ec2 describe-instances \
  --filters Name=tag:alcove:root,Values=relay \
  Name=instance-state-name,Values=pending,running,stopping,stopped \
  --output json > "$WORK/instances" 2> "$WORK/error"; then
  # More than one only while a relaunch is under way: the running one, newest first.
  read -r INSTANCE STATE <<EOF
$(jq -r '[.Reservations[].Instances[]
      | select(.IamInstanceProfile.Arn // "" | endswith(":instance-profile/alcove-relay-instance"))]
    | sort_by(.LaunchTime) | sort_by(.State.Name == "running")
    | last // empty | "\(.InstanceId) \(.State.Name)"' "$WORK/instances")
EOF
  if [ -n "$INSTANCE" ]; then
    printf '%s is %s\n' "$INSTANCE" "$STATE"
  else
    : > "$WORK/error"
    failed "no instance in $REGION has the tag alcove:root = relay and the instance profile alcove-relay-instance." \
      "Check that AWS_PROFILE and AWS_REGION name the relay's account and region."
  fi
else
  failed "the instance." "Check that the profile may read EC2 in $REGION."
fi

metric() {
  aws cloudwatch get-metric-statistics --namespace AWS/EC2 --metric-name "$1" \
    --dimensions "Name=InstanceId,Value=$INSTANCE" --start-time "$START" --end-time "$END" \
    --period 300 --statistics Sum --output json > "$WORK/$1" 2> "$WORK/error"
}

section "Traffic, the last 24 hours (UTC)"
START="$(jq -n -r 'now - 86400 | floor | todate')"
END="$(jq -n -r 'now | floor | todate')"
if [ -z "$INSTANCE" ]; then
  : > "$WORK/error"
  failed "the traffic and its cost, with no instance to ask about." "Fix the step above first."
elif metric NetworkOut && metric NetworkIn; then
  jq -r -n --slurpfile out "$WORK/NetworkOut" --slurpfile in "$WORK/NetworkIn" \
    --argjson price "$PRICE_PER_GB" '
    def money: (. * 100 | round) as $c
      | if $c == 0 then "under $0.01"
        else "$\($c / 100 | floor).\($c % 100 | tostring | if length == 1 then "0" + . else . end)" end;
    def tenths: . * 10 | round | "\(. / 10 | floor).\(. % 10)";
    def mb: . / 1e6 | tenths | "\(.) MB";
    def ratio($i): if $i > 0 then . / $i | tenths else "-" end;
    def total: map(.sum) | add // 0;
    def seconds: .[:19] + "Z" | fromdate;
    def daily: . / 1e9 * $price | "\(money) a day";
    ($in[0].Datapoints | map({key: .Timestamp, value: .Sum}) | from_entries) as $received
    | ($out[0].Datapoints | sort_by(.Timestamp)
        | map({time: .Timestamp, sum: .Sum, received: ($received[.Timestamp] // 0)})) as $rows
    | if ($rows | length) == 0 then
        "no traffic was recorded: the instance is stopped, or started minutes ago"
      else
        "hour\tout\tin\tout for each byte in",
        ($rows | group_by(.time[:13])[]
          | (map(.received) | add) as $i
          | "\(.[0].time[:13]):00\t\(total | mb)\t\($i | mb)\t\(total | ratio($i))"),
        ($rows | (map(.received) | add) as $i
          | "24 hours\t\(total | mb)\t\($i | mb)\t\(total | ratio($i))"),
        ($rows | max_by(.sum)
          | "busiest five minutes: \(.time[:16]), \(.sum | mb) out, \(.received | mb) in"),
        "",
        "COST, traffic out only, at $\($price) a GB:",
        ($rows | map(select((.time | seconds) >= now - 3900))) as $recent
        | if ($recent | length) == 0 then
            "  no traffic was recorded in the last hour"
          else
            ($recent | .[-12:] | "  the last hour, if it went on:            \(total / length * 288 | daily)"),
            ($recent | last | "  the newest five minutes, if they went on: \(.sum * 288 | daily) (\(.time[:16]))")
          end,
        ($rows | "  the last 24 hours:                       \(total / 1e9 * $price | money)")
      end' || { : > "$WORK/error"; failed "the traffic figures CloudWatch sent." "Read NetworkOut for $INSTANCE in the CloudWatch console."; }
else
  failed "the traffic and its cost." "Check that the profile may read CloudWatch in $REGION."
fi

# --- the host -----------------------------------------------------------------
# Runs as root on the host and only reads. Each read is bounded, since a relay
# under load is slow to answer. ALCOVE_DIAGNOSE_ROOT prefixes the paths for
# scripts/relay-diagnose.test.mjs.
cat > "$WORK/host" <<'EOF'
export TZ=UTC LC_ALL=C
ROOT="${ALCOVE_DIAGNOSE_ROOT:-}"
section() { printf '\n== %s\n' "$1"; }
journal() { nice -n 19 timeout 40 journalctl -u "$1" --since -24h --no-pager -q -o short-iso; }
# Takes a read's exit status and what it read. The script outside counts the
# marker lines and does not print them.
check_read() {
  case "$1" in
    0) return ;;
    124) echo "NOT READ: $2 took too long to read, so what is shown above is incomplete." ;;
    *) echo "NOT READ: $2 could not be read, so what is shown above is incomplete." ;;
  esac
  echo alcove-diagnose-unread
}
# The name=value lines in the first 4096 bytes of a counters file; fails where
# it holds anything else. The service's account can replace the file, so what
# was opened is checked. O_NONBLOCK: opening a FIFO does not wait for a writer.
counters() {
  timeout 20 python3 -I - "$1" 2>/dev/null <<'PY'
import os, re, stat, sys
file = os.open(sys.argv[1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
if not stat.S_ISREG(os.fstat(file).st_mode):
    sys.exit(1)
data = os.read(file, 4097)
*lines, rest = data[:4096].split(b"\n")
counts = [line for line in lines if re.fullmatch(rb"[a-z0-9_]+=.*", line)]
sys.stdout.buffer.write(b"".join(line + b"\n" for line in counts))
sys.exit(0 if counts and counts == lines and not rest and len(data) <= 4096 else 1)
PY
}
echo alcove-diagnose-begin

section "Services"
for unit in alcove-relay alcove-relay-front alcove-relay-websocket alcove-relay-registrar \
  alcove-relay-budget alcove-broker alcove-broker-tls; do
  printf '%s\t%s, %s at boot, since %s\n' "$unit" \
    "$(systemctl is-active "$unit.service" 2>/dev/null)" \
    "$(systemctl is-enabled "$unit.service" 2>/dev/null)" \
    "$(systemctl show "$unit.service" -p StateChangeTimestamp --value)"
done
for unit in alcove-host-pull alcove-relay-verify; do
  printf '%s\tdaily timer %s\n' "$unit" "$(systemctl is-active "$unit.timer" 2>/dev/null)"
done
failed_units="$(timeout 20 systemctl list-units --failed --plain --no-legend 2>/dev/null)"
units_read=$?
[ "$units_read" != 0 ] || printf 'failed units: %s\n' \
  "$(printf '%s\n' "${failed_units:-none}" | awk '{print $1}' | paste -sd ' ' -)"
check_read "$units_read" "the list of failed units"

section "Daily traffic budget"
if grep -q '^ALCOVE_RELAY_DAILY_BUDGET_GB=.' "$ROOT/etc/alcove-relay/relay.env" 2>/dev/null; then
  budget="$(ALCOVE_RELAY_BUDGET_ROOT="$ROOT" timeout 20 \
    python3 -B "$ROOT/opt/alcove-relay/relay_budget.py" status 2>/dev/null)"
  budget_read=$?
  # An answer was read whatever it says: its exit status is the relays' state.
  if [ -n "$budget" ]; then
    printf '%s\n' "$budget"
    budget_read=0
  fi
  check_read "$budget_read" "the traffic budget"
else
  echo "none is set"
fi

section "Client connections now, by address (the 20 sent the most)"
registrar_port="$(sed -n 's/^ALCOVE_RELAY_REGISTRAR_PORT=\([0-9][0-9]*\)$/\1/p' \
  "$ROOT/etc/alcove-relay/relay.env" 2>/dev/null | head -1)"
timeout 20 ss -Htin state established \
  "( sport = :443 or sport = :8443 or sport = :${registrar_port:-8443} )" \
  | awk '
    /^[^ \t]/ { peer = $4; sub(/:[0-9]+$/, "", peer); gsub(/^\[|\]$/, "", peer)
      sub(/^::ffff:/, "", peer); skip = (peer ~ /^127\./ || peer == "::1")
      if (!skip) { count[peer]++; total++ }; next }
    skip { next }
    { for (i = 1; i <= NF; i++) {
        if ($i ~ /^bytes_acked:/) sent[peer] += substr($i, 13)
        if ($i ~ /^bytes_received:/) got[peer] += substr($i, 16) } }
    END {
      for (p in count) { addresses++; printf "1\t%d\t%d open\t%.1f MB out\t%.1f MB in\t%s\n",
        sent[p], count[p], sent[p] / 1e6, got[p] / 1e6, p }
      printf "0\t0\t%d open in all, from %d addresses\n", total, addresses }' \
  | sort -t "$(printf '\t')" -k1,1n -k2,2nr | head -21 | cut -f 3-
check_read "${PIPESTATUS[0]}" "the connections"

section "Registrar answers by hour, the last 24 hours (UTC)"
journal alcove-relay-registrar.service | awk '
  / (\(other method\)|[A-Z]+) (\/exchanges\/[^ ]+|\(path withheld\)) [0-9][0-9][0-9]$/ {
    hour = substr($1, 1, 13); seen[hour] = 1; codes[$NF] = 1; n[hour, $NF]++ }
  / credential issuance: .*outcome=(registered|replaced) / {
    hour = substr($1, 1, 13); seen[hour] = 1; keys[hour]++ }
  END {
    for (hour in seen) {
      line = hour ":00"
      for (code = 100; code < 600; code++) if ((hour, code) in n) line = line "\t" code " x " n[hour, code]
      print line "\tnew keys " keys[hour] + 0; any = 1 }
    if (!any) print "none" }' | sort
check_read "${PIPESTATUS[0]}" "the registrar's journal"

section "Counts since each service started"
for file in alcove-relay/registrar-counters alcove-relay-websocket/counters; do
  case "$file" in
    alcove-relay/*) echo "-- the registrar" ;;
    *) echo "-- the WebSocket relay" ;;
  esac
  counters "$ROOT/var/lib/$file"
  check_read "$?" "/var/lib/$file"
done

section "Keys held"
timeout 20 python3 - "$ROOT/var/lib/alcove-relay/turndb" 2>/dev/null <<'PY'
import sqlite3, sys
table = sqlite3.connect("file:%s?mode=ro" % sys.argv[1], uri=True)
count = lambda query: table.execute(query).fetchone()[0]
print("%d in all, %d of them enrolled without a token" % (
    count("SELECT count(*) FROM turn_secret"),
    count("SELECT count(*) FROM alcove_exchange WHERE fixed_lapse_at IS NOT NULL")))
PY
check_read "$?" "the table of keys"

section "Failed relay logins by hour, the last 24 hours (UTC)"
journal alcove-relay.service | awk '
  /credentials of user .* are wrong/ { n[substr($1, 1, 13)]++ }
  END { for (hour in n) { print hour ":00\t" n[hour]; any = 1 }; if (!any) print "none" }' | sort
check_read "${PIPESTATUS[0]}" "the relay's journal"

section "Connections the host itself opened, by program and remote port"
listeners="$(timeout 20 ss -Hltn)"
listeners_read=$?
listening="$(printf '%s\n' "$listeners" | awk '{ sub(/.*:/, "", $4); print $4 }' | sort -u | tr '\n' ' ')"
timeout 20 ss -Htnp state established | awk -v listening="$listening" '
  BEGIN { split(listening, ports, " "); for (i in ports) ours[ports[i]] = 1 }
  { here = $3; sub(/.*:/, "", here); there = $4; sub(/.*:/, "", there)
    if (here in ours || $4 ~ /^(127\.|\[::1\]|\[::ffff:127\.)/) next
    program = "no program named"
    if (match($0, /\(\("[^"]+"/)) program = substr($0, RSTART + 3, RLENGTH - 4)
    n[program "\tport " there]++ }
  END { for (key in n) { print key "\t" n[key]; any = 1 }; if (!any) print "none" }' | sort
check_read "${PIPESTATUS[0]}" "the connections the host opened"
[ "$listeners_read" = 0 ] || {
  echo "NOT READ: the ports the host listens on, so the list above can include its clients."
  echo alcove-diagnose-unread
}

section "Programs holding UDP sockets"
timeout 20 ss -Huanp | awk '
  { program = "no program named"
    if (match($0, /\(\("[^"]+"/)) program = substr($0, RSTART + 3, RLENGTH - 4)
    n[program]++ }
  END { for (program in n) print program "\t" n[program] }' | sort
check_read "${PIPESTATUS[0]}" "the UDP sockets"
echo alcove-diagnose-end
EOF

if [ "$STATE" = stopped ]; then
  section "The host"
  : > "$WORK/error"
  failed "the server is off, so the part that reads the host did not run." \
    "The instance $INSTANCE is stopped, and nothing on it can be read until it is started. infra/relay/PLAYBOOK.md says how."
elif [ -z "$INSTANCE" ] || [ "$STATE" != running ]; then
  section "The host"
  : > "$WORK/error"
  failed "the host, which is ${STATE:-not found}." "Nothing on it runs, or can be read, until it is started."
else
  # The session runs as an account that may use sudo. base64 keeps the script
  # in one word through the session's shells.
  COMMAND="sudo -n timeout 240 bash -c 'echo $(base64 < "$WORK/host" | tr -d '\n') | base64 -d | bash'"
  # The plugin ends the session when its input ends, so it gets a pipe that
  # stays open and empty until this script closes descriptor 3.
  mkfifo "$WORK/input" || exit 1
  aws ssm start-session --target "$INSTANCE" --document-name AWS-StartNonInteractiveCommand \
    --parameters "$(jq -n --arg command "$COMMAND" '{command: [$command]}')" \
    < "$WORK/input" > "$WORK/session" 2> "$WORK/error" &
  SESSION=$!
  exec 3> "$WORK/input"
  DEADLINE=$((SECONDS + HOST_SECONDS))
  while session_open && [ "$SECONDS" -lt "$DEADLINE" ]; do sleep 1; done
  WHY="its answer did not arrive whole."
  if session_open; then
    WHY="it did not finish answering within $HOST_SECONDS seconds."
    end_session
  fi
  # Every control byte but tab and newline goes, the 8-bit ones (200 to 237)
  # too. LC_ALL=C: what is left need not be text in this machine's locale.
  LC_ALL=C tr -d '\000-\010\013-\037\177-\237' < "$WORK/session" > "$WORK/answer"
  LC_ALL=C sed -n '/^alcove-diagnose-begin$/,/^alcove-diagnose-end$/p' "$WORK/answer" \
    | LC_ALL=C grep -v '^alcove-diagnose-'
  FAILED=$((FAILED + $(LC_ALL=C grep -c '^alcove-diagnose-unread' "$WORK/answer")))
  if ! LC_ALL=C grep -q '^alcove-diagnose-end' "$WORK/answer"; then
    section "The host"
    [ -s "$WORK/error" ] \
      || LC_ALL=C grep -v '^alcove-diagnose-' "$WORK/answer" | tail -1 > "$WORK/error"
    failed "the host, or part of it: $WHY" \
      "Check that the Session Manager plugin is installed here, then run this again. If it still does not answer, restart or stop the instance from the EC2 console; infra/relay/PLAYBOOK.md says how."
  fi
fi

if [ "$FAILED" -gt 0 ]; then
  printf '\n%d of the steps above could not be read.\n' "$FAILED"
  exit 1
fi

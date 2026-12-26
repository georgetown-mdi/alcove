#!/bin/bash
# Start the relay server after a shutoff alarm stopped it
# (infra/relay/README.md, The alarms).
#
#   turn-on.sh [--yes]            start the server
#   turn-on.sh --restore [--yes]  a day later, put the declared threshold back
#
# An alarm acts only as it enters ALARM, and the one-day alarm stays there while
# the last day's traffic is over its threshold, so a server simply started again
# is not stopped by it. This raises that threshold to the last day's traffic
# plus the declared amount, waits until the alarm reads OK, and only then starts
# the server.
#
# The bound: the server can send about $1 of traffic at first, and more as the
# old traffic ages out of the day, up to the raised threshold. After one shutoff
# and one restart that is about $2 in the following day. Each further restart
# within the day raises it by about $1. The one-hour alarm allows less at first
# where the server sent traffic in the last hour and that alarm is not already in
# ALARM.
#
# Traffic sent in the minutes before an alarm acts is on top: at the server's
# full speed $4.33 and $5.01 in two measured runs, or about $18 with the worst
# timing, by arithmetic. Relayed traffic alone adds about $4 at the relays' own
# limits where the host has no daily traffic budget; with one, the relays pause
# before an alarm acts. A pause outlasts a stop and a start, so the server can
# start with its relays still paused (infra/relay/README.md, The traffic
# budget). A stopped server's last figures never reach CloudWatch, so the cost
# printed here can be low (infra/relay/PLAYBOOK.md, What it costs).
#
# The declared amount is the one-hour alarm's threshold, which nothing here
# changes. AWS_PROFILE and AWS_REGION come from the environment. Needs the AWS
# CLI and jq.
set -euo pipefail
export AWS_PAGER=""

DAY_ALARM=alcove-relay-shutoff-day
HOUR_ALARM=alcove-relay-shutoff-hour
DOLLARS_PER_GB=0.09
OK_CHECKS=60
OK_CHECK_SECONDS=10

die() { printf 'ABORTING: %s\n' "$*" >&2; exit 1; }
say() { printf '%s\n' "$*"; }
usage() { printf 'usage: %s [--restore] [--yes]\n' "$(basename "$0")" >&2; }

# A byte count as its size and its cost: "11.0 GB ($0.99)".
traffic() {
  jq -nr --argjson bytes "$1" --argjson price "$DOLLARS_PER_GB" '
    def fixed($places): pow(10; $places) as $unit
      | (. * $unit | round | tostring)
      | (if length <= $places then "0" * ($places + 1 - length) + . else . end)
      | .[:-$places] + "." + .[-$places:];
    ($bytes / 1e9) as $gb
    | "\($gb | fixed(1)) GB ($\($gb * $price | fixed(2)))"'
}

RESTORE=no
YES=no
for arg in "$@"; do
  case "$arg" in
    --restore) RESTORE=yes ;;
    --yes) YES=yes ;;
    -h | --help) usage; exit 0 ;;
    *) usage; exit 2 ;;
  esac
done

confirm() {
  [ "$YES" = no ] || return 0
  local answer=""
  printf '%s [y/N] ' "$1"
  read -r answer || true
  case "$answer" in
    y | Y | yes | Yes | YES) ;;
    *) say "Nothing was changed."; exit 1 ;;
  esac
}

command -v aws >/dev/null || die "the AWS CLI is not installed. Nothing was changed."
command -v jq >/dev/null || die "jq is not installed. Nothing was changed."

# The demo box has the same tag, so the relay is told apart by its instance
# profile (infra/relay-cloud/instance.tf).
INSTANCES="$(aws ec2 describe-instances --output json --filters \
  "Name=tag:alcove:root,Values=relay" \
  "Name=instance-state-name,Values=pending,running,stopping,stopped" \
  | jq -c '[.Reservations[].Instances[]
      | select(.IamInstanceProfile.Arn // "" | endswith(":instance-profile/alcove-relay-instance"))
      | {id: .InstanceId, state: .State.Name}]')" \
  || die "could not list the account's instances. Nothing was changed. Check AWS_PROFILE and AWS_REGION, and sign in again if the session has expired."
case "$(jq length <<<"$INSTANCES")" in
  1) ;;
  0) die "no instance tagged alcove:root = relay has the instance profile alcove-relay-instance. Nothing was changed. Check that AWS_PROFILE and AWS_REGION name the relay's account and region." ;;
  *) die "more than one instance tagged alcove:root = relay has the instance profile alcove-relay-instance. Nothing was changed. Remove the one that is not the relay, or its tag." ;;
esac
INSTANCE="$(jq -r '.[0].id' <<<"$INSTANCES")"
STATE="$(jq -r '.[0].state' <<<"$INSTANCES")"

alarms() {
  aws cloudwatch describe-alarms --output json \
    --alarm-names "$DAY_ALARM" "$HOUR_ALARM"
}

# One field of the alarm $2 in the describe-alarms answer $1; empty where the
# alarm or the field is missing.
field() {
  jq -r --arg name "$2" \
    "[.MetricAlarms[]? | select(.AlarmName == \$name)][0] | $3 // empty" <<<"$1"
}

ALARMS="$(alarms)" || die "could not read the shutoff alarms. Nothing was changed."
for name in "$DAY_ALARM" "$HOUR_ALARM"; do
  [ -n "$(field "$ALARMS" "$name" .AlarmName)" ] \
    || die "the alarm $name does not exist, so nothing would stop the server again. Nothing was changed. Apply infra/relay-cloud, then run this again."
done
WATCHED="$(field "$ALARMS" "$DAY_ALARM" '(.Dimensions[]? | select(.Name == "InstanceId") | .Value)')"
[ "$WATCHED" = "$INSTANCE" ] \
  || die "the alarm $DAY_ALARM watches another instance, not the relay, so nothing would stop the server again. Nothing was changed. Apply infra/relay-cloud, then run this again."
[ "$(field "$ALARMS" "$DAY_ALARM" '(.ActionsEnabled | tostring)')" = true ] \
  || die "the actions of the alarm $DAY_ALARM are switched off, so nothing would stop the server again. Nothing was changed. Apply infra/relay-cloud, then run this again."
[ -n "$(field "$ALARMS" "$DAY_ALARM" '(.AlarmActions[]? | select(endswith(":ec2:stop")))')" ] \
  || die "the alarm $DAY_ALARM has no action that stops the server, so nothing would stop it again. Nothing was changed. Apply infra/relay-cloud, then run this again."

DECLARED="$(field "$ALARMS" "$HOUR_ALARM" '(.Threshold | floor)')"
CURRENT="$(field "$ALARMS" "$DAY_ALARM" '(.Threshold | floor)')"
ALARM_STATE="$(field "$ALARMS" "$DAY_ALARM" .StateValue)"
HOUR_STATE="$(field "$ALARMS" "$HOUR_ALARM" .StateValue)"

# The last day's bytes, then the last hour's, with the five minutes that hour
# began in.
TRAFFIC="$(aws cloudwatch get-metric-statistics --output json \
  --namespace AWS/EC2 --metric-name NetworkOut \
  --dimensions "Name=InstanceId,Value=$INSTANCE" \
  --start-time "$(jq -nr 'now - 86400 | floor | todate')" \
  --end-time "$(jq -nr 'now | floor | todate')" \
  --period 300 --statistics Sum \
  | jq -r 'def total: map(.Sum) | add // 0 | floor;
      .Datapoints
      | "\(total) \(map(select((.Timestamp[:19] + "Z" | fromdate) > now - 3900)) | total)"')" \
  || die "could not read the server's traffic. Nothing was changed."
read -r SENT SENT_HOUR <<<"$TRAFFIC"

# Writes the alarm back as read, with another threshold. A put replaces the
# whole alarm, so it takes every field the installed CLI accepts in one.
set_threshold() {
  local accepted alarm
  accepted="$(aws cloudwatch put-metric-alarm --generate-cli-skeleton input)" \
    || return 1
  alarm="$(jq -c --arg name "$DAY_ALARM" --argjson threshold "$1" \
    --argjson accepted "$accepted" '
      .MetricAlarms[] | select(.AlarmName == $name)
      | with_entries(select(.key as $key | $accepted | has($key)))
      | .Threshold = $threshold' <<<"$ALARMS")" || return 1
  aws cloudwatch put-metric-alarm --cli-input-json "$alarm"
}

say "Recorded as sent in the last day: $(traffic "$SENT"). A stopped server's last figures are never recorded, so the AWS bill can be higher."

if [ "$RESTORE" = yes ]; then
  if [ "$CURRENT" = "$DECLARED" ]; then
    say "The one-day threshold is already the declared $(traffic "$DECLARED"). Nothing was changed."
    exit 0
  fi
  [ "$SENT" -le "$DECLARED" ] \
    || die "that is over the declared $(traffic "$DECLARED"), so putting it back now would stop the server. Nothing was changed. Run this again once the last day's traffic is under it."
  confirm "Put the one-day threshold back from $(traffic "$CURRENT") to $(traffic "$DECLARED")?"
  set_threshold "$DECLARED" \
    || die "could not change the alarm $DAY_ALARM. Its threshold is still $(traffic "$CURRENT"). Run this again."
  say "The one-day threshold is back to $(traffic "$DECLARED")."
  exit 0
fi

ACTION="start the server"
# What a failure to ready the alarm leaves behind.
LEFT="This did not start the server."
case "$STATE" in
  stopped) ;;
  pending | running)
    if [ "$ALARM_STATE" = OK ]; then
      say "The server is already $STATE, and the one-day alarm is watching it. Nothing was changed."
      if [ "$CURRENT" != "$DECLARED" ]; then
        say "The one-day threshold is still raised to $(traffic "$CURRENT"). A day after it was raised, run: $0 --restore"
      fi
      exit 0
    fi
    say "The server is already $STATE, but the one-day alarm reads $ALARM_STATE and would not stop it."
    ACTION="leave the server running"
    LEFT="The server is still running, and the one-day alarm is not ready to stop it. To stop it yourself, run: aws ec2 stop-instances --instance-ids $INSTANCE"
    ;;
  *) die "the server is $STATE. Nothing was changed. Run this again in a few minutes." ;;
esac

RAISED=$((SENT + DECLARED))
# An alarm already in ALARM does not act, so the one-hour alarm limits this
# start only from another state.
if [ "$HOUR_STATE" != ALARM ] && [ "$SENT_HOUR" -gt 0 ]; then
  ROOM=$((DECLARED > SENT_HOUR ? DECLARED - SENT_HOUR : 0))
  say "This allows $(traffic "$ROOM") more at first. The one-hour alarm sets that: the server sent $(traffic "$SENT_HOUR") in the last hour, and the alarm stops it above $(traffic "$DECLARED") in an hour."
  say "Waiting until that traffic is over an hour old gives the full $(traffic "$DECLARED")."
else
  say "This allows $(traffic "$DECLARED") more at first. The one-day alarm sets that."
fi
say "It allows up to $(traffic "$RAISED") in the following day before the server is stopped again."
confirm "Set the one-day threshold to $(traffic "$RAISED") and $ACTION?"

set_threshold "$RAISED" \
  || die "could not change the alarm $DAY_ALARM. Run this again. $LEFT"

say "Waiting for the one-day alarm to read OK."
checks=0
until [ "$(field "$(alarms)" "$DAY_ALARM" .StateValue)" = OK ]; do
  checks=$((checks + 1))
  [ "$checks" -lt "$OK_CHECKS" ] \
    || die "the alarm $DAY_ALARM did not read OK within $((OK_CHECKS * OK_CHECK_SECONDS / 60)) minutes. The threshold stays at $(traffic "$RAISED"). Run this again; if it fails again, read the alarm's history in the CloudWatch console. $LEFT"
  sleep "$OK_CHECK_SECONDS"
done

if [ "$STATE" = stopped ]; then
  aws ec2 start-instances --instance-ids "$INSTANCE" >/dev/null \
    || die "the alarm is ready, but AWS did not start the server. Run this again."
fi
aws ec2 wait instance-running --instance-ids "$INSTANCE" \
  || die "AWS accepted the start, but the server is not running yet. Run this again to check it."
say "The server is running."
if [ "$RAISED" != "$DECLARED" ]; then
  say "Once a day has passed, after $(jq -nr 'now + 86400 | strftime("%Y-%m-%d %H:%M UTC")'), run: $0 --restore"
  say "Until then, the weekly drift check of infra/relay-cloud fails, and an apply of it puts the declared threshold back early, which can stop the server."
fi

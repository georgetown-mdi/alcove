#!/bin/bash
# Start the demo box, wait for it, and print the address it came back on. It has
# no DNS name, and the address changes on every start.
#
# The demo box has the demo SFTP server (provision.md, The demo box). It is not
# the relay, which has a dedicated instance and is never stopped between
# exchanges.
#
# Safe to run twice. An instance that is already running is waited for and
# reported, not started again.
#
# Run on 2026-10-13 against the earlier, hand-made demo box. The lookup by tag
# has not run against a live account.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ENV_FILE="${ALCOVE_DEMO_ENV:-$HERE/env}"

die() { printf 'ABORTING: %s\n' "$*" >&2; exit 1; }
log() { printf '[%s] %s\n' "$(date -u +%FT%TZ)" "$*" >&2; }

[ -f "$ENV_FILE" ] || die "no $ENV_FILE; copy env.example beside this script, chmod 600, and fill it in"
# shellcheck disable=SC1090
. "$ENV_FILE"

for required in ALCOVE_DEMO_REGION ALCOVE_DEMO_PROFILE; do
  eval "value=\${$required:-}"
  [ -n "$value" ] || die "$required is unset in $ENV_FILE"
done

aws_demo() {
  aws --profile "$ALCOVE_DEMO_PROFILE" --region "$ALCOVE_DEMO_REGION" "$@"
}

# The demo box, by the tags infra/relay-cloud gives it. The relay has no Name.
INSTANCE="$(aws_demo ec2 describe-instances --filters \
  "Name=tag:alcove:root,Values=relay" "Name=tag:Name,Values=sftp-demo" \
  "Name=instance-state-name,Values=pending,running,stopping,stopped" \
  --query 'Reservations[].Instances[].InstanceId' --output text)" \
  || die "could not list the instances in $ALCOVE_DEMO_REGION; check the profile, and sign in again if its session has expired"
case "$INSTANCE" in
  "") die "no instance named sftp-demo in $ALCOVE_DEMO_REGION; check that the profile is the workload account's, and that infra/relay-cloud is applied with demo_box = true" ;;
  *[[:space:]]*) die "more than one instance is named sftp-demo; refusing to guess which to start" ;;
esac

state() {
  aws_demo ec2 describe-instances --instance-ids "$INSTANCE" \
    --query 'Reservations[0].Instances[0].State.Name' --output text
}

BEFORE="$(state)" || die "could not read $INSTANCE in $ALCOVE_DEMO_REGION"
case "$BEFORE" in
  running)
    log "$INSTANCE is already running"
    ;;
  stopped)
    log "starting $INSTANCE"
    aws_demo ec2 start-instances --instance-ids "$INSTANCE" >/dev/null
    ;;
  pending)
    log "$INSTANCE is already starting"
    ;;
  *)
    die "$INSTANCE is '$BEFORE'; start it by hand or wait for it to settle"
    ;;
esac

log "waiting for it to run"
aws_demo ec2 wait instance-running --instance-ids "$INSTANCE"

PUBLIC_IP="$(aws_demo ec2 describe-instances --instance-ids "$INSTANCE" \
  --query 'Reservations[0].Instances[0].PublicIpAddress' --output text)"
[ -n "$PUBLIC_IP" ] && [ "$PUBLIC_IP" != "None" ] \
  || die "the instance is running but has no public address"
log "$INSTANCE is running on $PUBLIC_IP"
printf '%s\n' "$PUBLIC_IP"

#!/bin/bash
# Start the demo box, wait for it, and print the address it came back on. It has
# no DNS name, and the address changes on every start.
#
# The demo box carries the demo SFTP server. It is not the relay: the relay has a
# dedicated instance provisioned from this directory's reference (../README.md),
# and these two scripts must never be pointed at it -- stopping a relay drops
# every allocation on it, and a relay that is stopped between exchanges is not a
# standing relay.
#
# Safe to run twice. An instance that is already running is waited for and
# reported, not started again.
#
# Run against the live account on 2026-10-13.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ENV_FILE="${ALCOVE_DEMO_ENV:-$HERE/env}"

die() { printf 'ABORTING: %s\n' "$*" >&2; exit 1; }
log() { printf '[%s] %s\n' "$(date -u +%FT%TZ)" "$*" >&2; }

[ -f "$ENV_FILE" ] || die "no $ENV_FILE; copy env.example beside this script, chmod 600, and fill it in"
# shellcheck disable=SC1090
. "$ENV_FILE"

for required in ALCOVE_DEMO_INSTANCE_ID ALCOVE_DEMO_REGION ALCOVE_DEMO_PROFILE; do
  eval "value=\${$required:-}"
  [ -n "$value" ] || die "$required is unset in $ENV_FILE; refusing to guess which instance to start"
done

aws_demo() {
  aws --profile "$ALCOVE_DEMO_PROFILE" --region "$ALCOVE_DEMO_REGION" "$@"
}

state() {
  aws_demo ec2 describe-instances --instance-ids "$ALCOVE_DEMO_INSTANCE_ID" \
    --query 'Reservations[0].Instances[0].State.Name' --output text
}

BEFORE="$(state)" || die "could not read $ALCOVE_DEMO_INSTANCE_ID in $ALCOVE_DEMO_REGION"
case "$BEFORE" in
  running)
    log "$ALCOVE_DEMO_INSTANCE_ID is already running"
    ;;
  stopped)
    log "starting $ALCOVE_DEMO_INSTANCE_ID"
    aws_demo ec2 start-instances --instance-ids "$ALCOVE_DEMO_INSTANCE_ID" >/dev/null
    ;;
  pending)
    log "$ALCOVE_DEMO_INSTANCE_ID is already starting"
    ;;
  *)
    die "$ALCOVE_DEMO_INSTANCE_ID is '$BEFORE'; start it by hand or wait for it to settle"
    ;;
esac

log "waiting for it to run"
aws_demo ec2 wait instance-running --instance-ids "$ALCOVE_DEMO_INSTANCE_ID"

PUBLIC_IP="$(aws_demo ec2 describe-instances --instance-ids "$ALCOVE_DEMO_INSTANCE_ID" \
  --query 'Reservations[0].Instances[0].PublicIpAddress' --output text)"
[ -n "$PUBLIC_IP" ] && [ "$PUBLIC_IP" != "None" ] \
  || die "the instance is running but has no public address"
log "$ALCOVE_DEMO_INSTANCE_ID is running on $PUBLIC_IP"
printf '%s\n' "$PUBLIC_IP"

#!/bin/bash
# Stop the demo box.
#
# The demo box has the demo SFTP server (provision.md, The demo box) and nothing
# that has to be reachable between demonstrations. It is not the relay.
#
# Safe to run twice. An instance that is already stopped is reported and left
# alone.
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
  *[[:space:]]*) die "more than one instance is named sftp-demo; refusing to guess which to stop" ;;
esac

BEFORE="$(aws_demo ec2 describe-instances --instance-ids "$INSTANCE" \
  --query 'Reservations[0].Instances[0].State.Name' --output text)" \
  || die "could not read $INSTANCE in $ALCOVE_DEMO_REGION"

case "$BEFORE" in
  stopped)
    log "$INSTANCE is already stopped"
    exit 0
    ;;
  stopping)
    log "$INSTANCE is already stopping; waiting"
    ;;
  running|pending)
    log "stopping $INSTANCE"
    aws_demo ec2 stop-instances --instance-ids "$INSTANCE" >/dev/null
    ;;
  *)
    die "$INSTANCE is '$BEFORE'; stop it by hand or wait for it to settle"
    ;;
esac

aws_demo ec2 wait instance-stopped --instance-ids "$INSTANCE"
log "$INSTANCE is stopped. Only its root volume still bills"

#!/bin/sh
# Dispatch between the two roles this image serves. `serve` (as the first
# argument) starts the web console server; any other argument
# vector runs the headless CLI, byte-for-byte as the CLI-only image did, so
# existing `docker run ghcr.io/georgetown-mdi/alcove <cli-args>` callers are unaffected.
#
# `exec` replaces this shell with node so node becomes PID 1 and receives
# container signals (SIGTERM/SIGINT) directly -- the server's graceful shutdown
# and the CLI's interrupt handling both depend on that.
set -e

# The heap limit, IMAGE_HEAP_LIMIT_MIB in
# packages/cli-contract/src/failureCauses.ts, which a unit test holds equal to
# this value; it reaches the CLI's main thread and its PSI worker alike, and,
# for `serve`, each CLI process the console starts, which it passes
# NODE_OPTIONS to. Set through NODE_OPTIONS, ahead of any the container was
# started with, because a flag on the command line would override an
# operator's own --max-old-space-size.
export NODE_OPTIONS="--max-old-space-size=19075${NODE_OPTIONS:+ $NODE_OPTIONS}"

if [ "$1" = "serve" ]; then
  shift
  exec node /app/apps/console/dist/console-server/main.mjs "$@"
fi

exec node --expose-gc /app/apps/cli/dist/index.js "$@"

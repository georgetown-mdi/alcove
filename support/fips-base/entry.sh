#!/bin/sh
# Names the module the build read, then runs the -fips image's own entrypoint.
set -e
. /etc/alcove/fips-module.env
export FIPS_MODULE_NAME FIPS_MODULE_VERSION
exec /app/docker-entrypoint-fips.sh "$@"

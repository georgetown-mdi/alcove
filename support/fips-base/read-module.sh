#!/bin/sh
# Writes the name, version, package and sha256 of this image's FIPS module to
# the file named by its one argument, as shell assignments. Dockerfile.fips and
# the Dockerfile beside this one both run it at build time.
set -eu
out="$1"
so=/usr/lib64/ossl-modules/fips.so
if [ ! -f "$so" ]; then
  echo "This base image has no $so. Install its vendor's FIPS provider package in the base image, then build again." >&2
  exit 1
fi
sha256="$(sha256sum "$so" | cut -d' ' -f1)"
package="$(rpm -qf "$so")" || {
  echo "$so belongs to no installed package. Install its vendor's FIPS provider package in the base image, then build again." >&2
  exit 1
}
if ! command -v openssl >/dev/null; then
  if command -v dnf >/dev/null; then dnf install -y openssl; else microdnf install -y openssl; fi
fi
if [ "$(sha256sum "$so" | cut -d' ' -f1)" != "$sha256" ]; then
  echo "Installing the openssl command replaced $so, so the module it reports is not the base image's. Install openssl in the base image, then build again." >&2
  exit 1
fi
# Asked by path and with no configuration, so the answer is about $so whatever
# else the base's environment points OpenSSL at.
# Asked by path and with no configuration, so the answer is about $so whatever
# else the base's environment points OpenSSL at.
providers="$(OPENSSL_CONF=/dev/null openssl list -providers \
  -provider-path "$(dirname "$so")" -provider fips)" || {
  echo "The base image's FIPS provider did not load. Reinstall its vendor's FIPS provider package in the base image, then build again." >&2
  exit 1
}
printf '%s\n' "$providers"
# A provider's block starts at a line holding its identifier alone.
field() {
  printf '%s\n' "$providers" | awk -v key="$1:" '
    NF == 1 && index($1, ":") == 0 { seen = ($1 == "fips"); next }
    seen && $1 == key { sub(/^[ \t]*[a-z]+:[ \t]*/, ""); print; exit }'
}
name="$(field name)"
version="$(field version)"
status="$(field status)"
if [ "$status" != active ] || [ -z "$name" ] || [ -z "$version" ]; then
  echo "The base image's FIPS provider is not active: status '$status', name '$name', version '$version'. Reinstall its vendor's FIPS provider package in the base image, then build again." >&2
  exit 1
fi
# A shell reads the file back, so each value is single-quoted, and a quote in one
# is written as '\''.
quoted() {
  rest="$1"
  done_part=
  while :; do
    case "$rest" in
    *\'*)
      done_part="$done_part${rest%%\'*}'\\''"
      rest="${rest#*\'}"
      ;;
    *) break ;;
    esac
  done
  printf "'%s'" "$done_part$rest"
}
mkdir -p "$(dirname "$out")"
printf 'FIPS_MODULE_NAME=%s\nFIPS_MODULE_VERSION=%s\nFIPS_MODULE_PACKAGE=%s\nFIPS_MODULE_SHA256=%s\n' \
  "$(quoted "$name")" "$(quoted "$version")" "$(quoted "$package")" "$(quoted "$sha256")" > "$out"
cat "$out"

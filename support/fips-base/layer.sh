#!/bin/sh
# Runs in the Dockerfile's final stage: picks the Node, and makes the account
# and folders the image needs.
set -eu
if ! grep -qF /etc/alcove/fips-module.env /app/docker-entrypoint-fips.sh; then
  echo "The Alcove image this build uses cannot name your base image's FIPS module. Set the build argument ALCOVE_IMAGE to a newer -fips release, then build again." >&2
  exit 1
fi
. /etc/alcove/fips-module.env

# A Node 26 or later linked to the base's OpenSSL is used as it is. Any other
# base gets the Alcove image's Node, whose own OpenSSL loads the base's module.
own="$(command -v node || true)"
major=0
if [ -n "$own" ]; then major="$(node -p 'process.versions.node.split(".")[0]')"; fi
mkdir -p /opt/alcove-node
if [ "$major" -ge 26 ] && ldd "$(readlink -f "$own")" | grep -q 'libcrypto\.so'; then
  mkdir -p /opt/alcove-node/bin
  ln -s "$own" /opt/alcove-node/bin/node
  echo "Node: the base image's own $(node --version), linked to its OpenSSL"
else
  cp -a /tmp/alcove-node/. /opt/alcove-node/
  chown -R 0:0 /opt/alcove-node
  if ! /opt/alcove-node/bin/node --version >/dev/null 2>&1; then
    if command -v dnf >/dev/null; then
      dnf install -y libatomic && dnf clean all
    else
      microdnf install -y libatomic && microdnf clean all
    fi
  fi
  version="$(/opt/alcove-node/bin/node --version)" || {
    echo "The Alcove image's Node does not start on this base image. Add the library the error above names to the base image, or use a newer base image, then build again." >&2
    exit 1
  }
  echo "Node: the Alcove image's $version"
fi
# The install above must leave the base's module as it was.
if ! echo "$FIPS_MODULE_SHA256  /usr/lib64/ossl-modules/fips.so" | sha256sum -c -; then
  echo "Installing libatomic changed the base image's FIPS module. Install libatomic in the base image, then build again." >&2
  exit 1
fi

grep -q '^[^:]*:[^:]*:1000:' /etc/passwd || echo 'node:x:1000:1000::/home/node:/sbin/nologin' >> /etc/passwd
grep -q '^[^:]*:[^:]*:1000:' /etc/group || echo 'node:x:1000:' >> /etc/group
/opt/alcove-node/bin/node /tmp/clear-setuid.mjs /
mkdir -p /work /run/alcove/sftp-credentials /home/node
chown -R 1000:1000 /run/alcove
chmod -R 700 /run/alcove
chown -R 1000:0 /work /home/node
chmod -R g=u /work /home/node

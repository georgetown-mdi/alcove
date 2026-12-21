# The single home of the relay's 443 front image pin.
#
# The front's two units name the locally built
# `localhost/alcove-relay-front:installed` tag that install.sh builds from this
# file, so this digest has one copy here. It is the nginx image the broker's
# TLS front pins (infra/broker/Dockerfile), registry-qualified and pinned to its
# multi-arch index digest; the docker ecosystem entry for /infra/relay/front in
# .github/dependabot.yml raises a bump. The front uses nginx's stream module
# with ssl_preread, which install.sh's `nginx -t` in this image requires.
FROM docker.io/library/nginx:1.31-alpine@sha256:25a0ee122bb000ec1286aa01f6dd34c8e01fb1a2c730e723398c513093cdc2c8

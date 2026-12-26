#!/bin/bash
# Print front.conf.tmpl with this host's routes written into its maps, for
# install.sh to check and write over /etc/alcove-relay/front.conf.
#
# A route sends one TLS server name to one port on 127.0.0.1: each of the
# registrar's names (ALCOVE_RELAY_REGISTRAR_NAME) to the registrar's front port
# (ALCOVE_RELAY_REGISTRAR_FRONT_PORT), with the PROXY header naming the
# client, each of the WebSocket relay's names (ALCOVE_RELAY_WEBSOCKET_NAME) to
# the front's WebSocket relay server, which terminates its TLS and passes it to
# the relay's port (ALCOVE_RELAY_WEBSOCKET_PORT), and each name in a name=port
# or name,name=port route of ALCOVE_RELAY_FRONT_ROUTES to its port, through the
# front's route hop. Every other connection, one for a name in
# ALCOVE_RELAY_TURN_NAMES among them, goes to the front's TURN server and on to
# coturn, except a TLS-ALPN-01 validation, which the template itself sends to
# the ACME client.
# A route never names another host, so the front reaches nothing but this
# host's own loopback services.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ENV_FILE="${ALCOVE_RELAY_ENV_FILE:-/etc/alcove-relay/relay.env}"
TMPL="${ALCOVE_RELAY_FRONT_TEMPLATE:-$HERE/front.conf.tmpl}"

die() { printf 'ABORTING: %s\n' "$*" >&2; exit 1; }
# Not ${1,,}: the tests run this under macOS's bash 3.2, which lacks it.
lowercase() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }

[ -f "$ENV_FILE" ] || die "no $ENV_FILE; copy relay.env.example, fill it in, and run install.sh"
# shellcheck disable=SC1090
. "$ENV_FILE"

# nginx's map matches server names whatever their case, so every name is
# compared here in lowercase, without the one trailing dot that makes a DNS
# name absolute.
REALM="${ALCOVE_RELAY_REALM:-}"
REALM="${REALM%.}"
REALM="$(lowercase "$REALM")"
[ -n "$REALM" ] || die "ALCOVE_RELAY_REALM is unset in $ENV_FILE; refusing to guess a realm"

ROUTES=()
ROUTE_HOPS=()
REGISTRAR_ROUTES=()
WEBSOCKET_ROUTES=()
SEEN=" $REALM "
# Each loopback port a route, the registrar, the WebSocket relay, the front's
# own servers, coturn or the ACME client takes, and what takes it: two
# services cannot both listen on one. The first two are the ports
# front.conf.tmpl's TURN server and route hop listen on, the third coturn's
# tcp-proxy-port in turnserver.conf.tmpl, the fourth the ACME client's
# TLS-ALPN-01 listener's in certs/renew.sh and infra/broker/renew.sh. The
# front's WebSocket relay server listens on the fifth only where the host
# names the relay.
TURN_PORT=5347
HOP_PORT=5348
COTURN_PORT=5350
ACME_TLS_PORT=444
WEBSOCKET_TLS_PORT=5351
PORT_NUMBERS=("$TURN_PORT" "$HOP_PORT" "$COTURN_PORT" "$ACME_TLS_PORT")
PORT_OWNERS=("the front's TURN server" "the front's route hop" "coturn" "the ACME client's TLS-ALPN-01 listener")
read -r -d '' -a WEBSOCKET_NAMES <<< "$(lowercase "${ALCOVE_RELAY_WEBSOCKET_NAME:-}")" || true
WEBSOCKET_PORT="${ALCOVE_RELAY_WEBSOCKET_PORT:-8446}"
if [ "${#WEBSOCKET_NAMES[@]}" -gt 0 ]; then
  PORT_NUMBERS+=("$WEBSOCKET_TLS_PORT")
  PORT_OWNERS+=("the front's WebSocket relay server")
fi
claim_port() {
  local name="$1" port="$2" source="$3" i
  for i in ${PORT_NUMBERS[@]+"${!PORT_NUMBERS[@]}"}; do
    [ "${PORT_NUMBERS[$i]}" != "$port" ] \
      || die "$source routes $name to port $port, which ${PORT_OWNERS[$i]} also uses; give each its own port"
  done
  PORT_NUMBERS+=("$port")
  PORT_OWNERS+=("$name")
}
# Lowercase DNS names only, so a value cannot end the map entry it is written
# into and one name has one spelling.
check_name() {
  [[ "$1" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]] \
    || die "$2 names '$1', which is not a lowercase DNS name"
}
# TURN's further names need no route, since the front sends every name no route
# claims to coturn, but no route may take one.
TURN_NAMES=" "
read -r -d '' -a FURTHER_TURN_NAMES <<< "$(lowercase "${ALCOVE_RELAY_TURN_NAMES:-}")" || true
for name in ${FURTHER_TURN_NAMES[@]+"${FURTHER_TURN_NAMES[@]}"}; do
  check_name "${name%.}" ALCOVE_RELAY_TURN_NAMES
  TURN_NAMES="$TURN_NAMES${name%.} "
done
# add_service <port> <source> <map> <name>...: routes each name to the one
# service at the port. The map picks the route: "registrar" for the
# registrar's, from 443 straight to its port, "websocket" for the WebSocket
# relay's, through the front's WebSocket relay server to its port, "hop"
# through the route hop. Only the first name claims the port, so a second
# service claiming it is refused.
add_service() {
  local port="$1" source="$2" map="$3" name claimed=
  shift 3
  for name; do
    add_route "${name%.}" "$port" "$source" "$map" "$claimed"
    claimed=1
  done
}
add_route() {
  local name="$1" port="$2" source="$3" map="$4" claimed="$5"
  check_name "$name" "$source"
  case "$name" in
    default|include|hostnames|volatile)
      die "$source names '$name', which nginx's map reads as a keyword rather than a server name" ;;
  esac
  [[ "$port" =~ ^[1-9][0-9]{0,4}$ ]] && [ "$port" -le 65535 ] \
    || die "$source routes $name to '$port', which is not a port number"
  [ "$port" != 443 ] || die "$source routes $name to port 443, the front's own"
  if [ "$name" = "$REALM" ]; then
    die "$source routes the realm $REALM elsewhere; the realm's name is coturn's"
  fi
  case "$TURN_NAMES" in
    *" $name "*) die "$source routes $name elsewhere; ALCOVE_RELAY_TURN_NAMES gives that name to coturn" ;;
  esac
  case "$SEEN" in
    *" $name "*) die "$source routes $name, which another route already claims" ;;
  esac
  SEEN="$SEEN$name "
  [ -n "$claimed" ] || claim_port "$name" "$port" "$source"
  if [ "$map" = registrar ]; then
    REGISTRAR_ROUTES+=("    $name 127.0.0.1:$port;")
  elif [ "$map" = websocket ]; then
    WEBSOCKET_ROUTES+=("    $name 127.0.0.1:$WEBSOCKET_TLS_PORT;")
  else
    ROUTE_HOPS+=("    $name 127.0.0.1:$HOP_PORT;")
    ROUTES+=("    $name 127.0.0.1:$port;")
  fi
}

# The registrar listens on its port on every address wherever the host holds
# its token, or has a name, so that port is taken either way; with a name it
# also listens on its front port on loopback.
read -r -d '' -a REGISTRAR_NAMES <<< "$(lowercase "${ALCOVE_RELAY_REGISTRAR_NAME:-}")" || true
REGISTRAR_PORT="${ALCOVE_RELAY_REGISTRAR_PORT:-8443}"
REGISTRAR_FRONT_PORT="${ALCOVE_RELAY_REGISTRAR_FRONT_PORT:-8445}"
REGISTRAR_TOKEN_FILE="${ALCOVE_RELAY_REGISTRAR_TOKEN_FILE:-/etc/alcove-relay/registrar-token}"
if [ "${#REGISTRAR_NAMES[@]}" -gt 0 ] || [ -f "$REGISTRAR_TOKEN_FILE" ]; then
  [[ "$REGISTRAR_PORT" =~ ^[1-9][0-9]{0,4}$ ]] && [ "$REGISTRAR_PORT" -le 65535 ] \
    || die "ALCOVE_RELAY_REGISTRAR_PORT is '$REGISTRAR_PORT', which is not a port number"
  claim_port "the registrar (ALCOVE_RELAY_REGISTRAR_PORT)" "$REGISTRAR_PORT" ALCOVE_RELAY_REGISTRAR_PORT
fi
if [ "${#REGISTRAR_NAMES[@]}" -gt 0 ]; then
  [ "$REGISTRAR_FRONT_PORT" != "$REGISTRAR_PORT" ] \
    || die "ALCOVE_RELAY_REGISTRAR_FRONT_PORT is $REGISTRAR_FRONT_PORT, the registrar's own port (ALCOVE_RELAY_REGISTRAR_PORT); give it another"
  add_service "$REGISTRAR_FRONT_PORT" ALCOVE_RELAY_REGISTRAR_NAME registrar "${REGISTRAR_NAMES[@]}"
fi
if [ "${#WEBSOCKET_NAMES[@]}" -gt 0 ]; then
  add_service "$WEBSOCKET_PORT" ALCOVE_RELAY_WEBSOCKET_NAME websocket "${WEBSOCKET_NAMES[@]}"
fi
read -r -d '' -a PAIRS <<< "${ALCOVE_RELAY_FRONT_ROUTES:-}" || true
for pair in ${PAIRS[@]+"${PAIRS[@]}"}; do
  case "$pair" in
    *=*)
      IFS=, read -r -a PAIR_NAMES <<< "${pair%%=*}"
      add_service "${pair#*=}" ALCOVE_RELAY_FRONT_ROUTES hop "${PAIR_NAMES[@]:-}" ;;
    *) die "ALCOVE_RELAY_FRONT_ROUTES holds '$pair'; write each route as name=port, or name,name=port for one service under several names" ;;
  esac
done

FOUND=0
FOUND_HOPS=0
FOUND_REGISTRAR=0
FOUND_WEBSOCKET=0
WEBSOCKET_SERVER=none
while IFS= read -r line || [ -n "$line" ]; do
  if [ "$line" = "  # __WEBSOCKET_SERVER_BEGIN__" ]; then
    WEBSOCKET_SERVER=open
  elif [ "$line" = "  # __WEBSOCKET_SERVER_END__" ]; then
    [ "$WEBSOCKET_SERVER" = open ] || die "$TMPL has a __WEBSOCKET_SERVER_END__ line with no __WEBSOCKET_SERVER_BEGIN__ before it"
    WEBSOCKET_SERVER=closed
  elif [ "$WEBSOCKET_SERVER" = open ]; then
    [ "${#WEBSOCKET_NAMES[@]}" -eq 0 ] || printf '%s\n' "${line//__WEBSOCKET_PORT__/$WEBSOCKET_PORT}"
  elif [ "$line" = "    __WEBSOCKET_ROUTE__" ]; then
    FOUND_WEBSOCKET=1
    [ "${#WEBSOCKET_ROUTES[@]}" -eq 0 ] || printf '%s\n' "${WEBSOCKET_ROUTES[@]}"
  elif [ "$line" = "    __ROUTES__" ]; then
    FOUND=1
    [ "${#ROUTES[@]}" -eq 0 ] || printf '%s\n' "${ROUTES[@]}"
  elif [ "$line" = "    __ROUTE_HOPS__" ]; then
    FOUND_HOPS=1
    [ "${#ROUTE_HOPS[@]}" -eq 0 ] || printf '%s\n' "${ROUTE_HOPS[@]}"
  elif [ "$line" = "    __REGISTRAR_ROUTE__" ]; then
    FOUND_REGISTRAR=1
    [ "${#REGISTRAR_ROUTES[@]}" -eq 0 ] || printf '%s\n' "${REGISTRAR_ROUTES[@]}"
  else
    printf '%s\n' "$line"
  fi
done < "$TMPL"
[ "$FOUND" = 1 ] || die "$TMPL has no __ROUTES__ line for the routes"
[ "$FOUND_HOPS" = 1 ] || die "$TMPL has no __ROUTE_HOPS__ line for the routes' way to the route hop"
[ "$FOUND_REGISTRAR" = 1 ] || die "$TMPL has no __REGISTRAR_ROUTE__ line for the registrar's route"
[ "$FOUND_WEBSOCKET" = 1 ] || die "$TMPL has no __WEBSOCKET_ROUTE__ line for the WebSocket relay's route"
[ "$WEBSOCKET_SERVER" = closed ] || die "$TMPL has no __WEBSOCKET_SERVER_BEGIN__ and __WEBSOCKET_SERVER_END__ lines around the WebSocket relay's server"

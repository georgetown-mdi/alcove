#!/bin/bash
set -Eeuo pipefail # Exit on error (inherited by functions/subshells), undefined
IFS=$'\n\t'        # vars, and pipeline failures; stricter word splitting.

# Hostname-gated egress lane for the Alcove dev container, applied on start
# AFTER init-firewall.sh. Both profiles run it; the allowlist baked into the
# image is what differs.
#
# init-firewall.sh matches destination IPs, which two kinds of destination
# cannot be expressed as. AWS is one: EC2 in us-west-2 alone publishes 169
# shared-tenant prefixes, and admitting them admits every other tenant's
# instance. A name whose address rotates per lookup is the other: an Azure Front
# Door host resolved once at container start misses on most later requests. So
# this script adds a second lane without touching the first: a tinyproxy CONNECT
# proxy bound to loopback, default-deny, admitting a destination by HOSTNAME from
# /usr/local/share/alcove-egress-allowlist plus ALCOVE_EGRESS_EXTRA_HOSTS,
# and an iptables OUTPUT rule that lets the tinyproxy uid -- and nothing else in
# the container -- reach ports 443 and 22 on an address outside the IP
# allowlist.
#
# Everything init-firewall.sh admitted stays admitted, directly. Both profiles
# send every ssh connection through this lane, by the ssh_config drop-in
# .devcontainer/ssh_config. The default profile sets no proxy variables, so its
# HTTPS clients take the lane only when pointed at it; the infra profile sets
# them globally and exempts the IP-admitted hosts through NO_PROXY, so the
# workflow runs there byte-identically and only a NEW destination takes the
# proxy.
#
# Fail closed. If the allowlist does not parse, the proxy does not start, or any
# verification below fails, the trap tears the proxy and the uid rule back out
# and the script exits non-zero, leaving egress exactly what init-firewall.sh
# left it -- never wider.

PROXY_PORT=8888
PROXY_URL="http://127.0.0.1:$PROXY_PORT"
PROXY_USER=tinyproxy
CONF_DIR=/etc/alcove-egress-proxy
CONF_FILE="$CONF_DIR/tinyproxy.conf"
FILTER_FILE="$CONF_DIR/filter"
LOG_FILE=/var/log/alcove-egress-proxy.log
PID_FILE=/run/alcove-egress-proxy.pid
ALLOWLIST_FILE=/usr/local/share/alcove-egress-allowlist
HOSTS_FILE=/etc/hosts
HOSTS_MARK='# alcove-egress-proxy pin'

# The one firewall rule this script adds, written once so the insert, the
# existence check, and the delete cannot drift from each other. The port bound
# is what limits the lane's width: tinyproxy's ConnectPort governs CONNECT
# tunnels only, while the same proxy also serves absolute-URI HTTP requests,
# which would otherwise reach any port on an admitted host.
UID_RULE=(-p tcp -m multiport --dports 22,443 -m owner --uid-owner "$PROXY_USER" -j ACCEPT)

# Undo everything this script added. Called by fail() and before a fresh start,
# so re-running the script is idempotent rather than cumulative, and so calling
# it twice on one failure is harmless.
teardown() {
  if [ -f "$PID_FILE" ]; then
    kill "$(cat "$PID_FILE")" 2>/dev/null || true
  fi
  pkill -x tinyproxy 2>/dev/null || true
  # tinyproxy removes its own PID file on a clean shutdown; give it the moment
  # to do so before forcing the issue, so the log does not collect a warning
  # about a file this function deleted underneath it.
  for _ in $(seq 1 20); do
    pgrep -x tinyproxy >/dev/null 2>&1 || break
    sleep 0.1
  done
  rm -f "$PID_FILE"
  # Delete every copy of the uid rule, however many earlier runs left.
  while iptables -C OUTPUT "${UID_RULE[@]}" 2>/dev/null; do
    iptables -D OUTPUT "${UID_RULE[@]}"
  done
  # Remove the address pins. Docker bind-mounts /etc/hosts, so the file is
  # rewritten in place rather than replaced by a rename (sed -i).
  if grep -qF -- "$HOSTS_MARK" "$HOSTS_FILE" 2>/dev/null; then
    local kept
    # The trailing x stops $(...) from stripping the file's final blank lines.
    kept=$(
      grep -vF -- "$HOSTS_MARK" "$HOSTS_FILE" || true
      printf x
    )
    printf '%s' "${kept%x}" >"$HOSTS_FILE"
  fi
}

# The single failure exit. bash runs no ERR trap for a bare `exit` inside an
# `if` or a loop, so a script that exited on its own after a state change would
# leave the proxy running and the widened firewall rule in place while reporting
# failure. Every failure after the first mutating command below goes through
# here instead, which tears both back out.
fail() {
  trap - ERR
  echo "ERROR: $*" >&2
  teardown
  exit 1
}

trap 'fail "init-egress-proxy failed (rc=$?) -- removing the proxy and its firewall rule; egress stays exactly what init-firewall.sh left"' ERR

# The proxy widens nothing on its own: it is only reachable because of the uid
# rule below, which is only safe on top of a built firewall. Refuse to run
# against an unconfigured one rather than adding a rule to a permissive chain.
# This is the last check before the first mutating command, so it is also the
# last one that can exit without tearing anything down.
if [ "$(iptables -S OUTPUT | head -n1)" != "-P OUTPUT DROP" ]; then
  echo "ERROR: OUTPUT policy is not DROP -- run init-firewall.sh first"
  exit 1
fi

teardown

# A pattern is a hostname, optionally with `*` wildcards in its FIRST label
# only. The shapes rejected here are the ones that read as narrow and match
# wide: a bare `*`, a wildcard in a later label (`a.*.com`), a wildcard label
# sitting straight on a TLD (`*.com`), a pattern with no dot, and anything
# carrying a character a hostname cannot hold -- a space, a slash, a comment
# marker that survived stripping.
valid_pattern() {
  local pattern=$1 first rest
  [[ "$pattern" == *.* ]] || return 1
  first=${pattern%%.*}
  rest=${pattern#*.}
  [[ "$rest" != *'*'* ]] || return 1
  [[ "$first" =~ ^[a-z0-9*]([a-z0-9*-]*[a-z0-9*])?$ ]] || return 1
  [[ "$rest" =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)*[a-z][a-z0-9-]*[a-z0-9]$ ]] || return 1
  if [[ "$first" == *'*'* ]]; then
    [[ "$rest" == *.* ]] || return 1
  fi
  return 0
}

# A dotted-quad IPv4 address with no leading zeros, which the resolver would
# read as octal.
IPV4_OCTET='(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])'
IPV4_RE="^($IPV4_OCTET\\.){3}$IPV4_OCTET\$"

if [ ! -r "$ALLOWLIST_FILE" ]; then
  fail "$ALLOWLIST_FILE is missing or unreadable"
fi

# ALCOVE_EGRESS_EXTRA_HOSTS is comma-separated. An entry is a pattern, or
# `name=IPv4`: a name to admit and to pin to that address in /etc/hosts, for a
# host the container's DNS does not resolve (README.md, Lab hosts over SSH).
# A pinned name takes no wildcard. Pins are tab-separated `address name` lines.
invalid=0
extra_patterns=
pins=
probe_names=
while read -r entry; do
  [ -n "$entry" ] || continue
  if [[ "$entry" == *=* ]]; then
    name=${entry%%=*}
    addr=${entry#*=}
    if ! valid_pattern "$name" || [[ "$name" == *'*'* ]] || ! [[ "$addr" =~ $IPV4_RE ]]; then
      echo "ERROR: rejected ALCOVE_EGRESS_EXTRA_HOSTS entry '$entry' (name=address: a hostname with no '*', and an IPv4 address)"
      invalid=$((invalid + 1))
      continue
    fi
    previous=$(awk -F '\t' -v name="$name" '$2 == name { print $1; exit }' <<<"$pins")
    if [ -n "$previous" ] && [ "$previous" != "$addr" ]; then
      echo "ERROR: ALCOVE_EGRESS_EXTRA_HOSTS pins $name to both $previous and $addr"
      invalid=$((invalid + 1))
      continue
    fi
    pins+="$addr"$'\t'"$name"$'\n'
  else
    name=$entry
  fi
  extra_patterns+="$name"$'\n'
  [[ "$name" == *'*'* ]] || probe_names+="$name"$'\n'
done < <(printf '%s\n' "${ALCOVE_EGRESS_EXTRA_HOSTS:-}" | tr ',' '\n' |
  sed -e 's/#.*$//' -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')

# Strip comments and surrounding whitespace, drop blank lines.
patterns=$(
  {
    cat "$ALLOWLIST_FILE"
    printf '%s' "$extra_patterns"
  } | sed -e 's/#.*$//' -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e '/^$/d' | sort -u
)
if [ -z "$patterns" ]; then
  fail "assembled allowlist is empty"
fi

while read -r pattern; do
  if ! valid_pattern "$pattern"; then
    echo "ERROR: rejected allowlist pattern '$pattern' (a hostname, with '*' only inside its first label)"
    invalid=$((invalid + 1))
  fi
done <<<"$patterns"
if [ "$invalid" -ne 0 ]; then
  fail "$invalid invalid pattern(s); refusing to start the proxy"
fi

mkdir -p "$CONF_DIR"
chmod 0755 "$CONF_DIR"
printf '%s\n' "$patterns" >"$FILTER_FILE"
chmod 0644 "$FILTER_FILE"

# Appended in place, for the reason teardown rewrites in place, and marked so
# teardown removes exactly these lines.
if [ -n "$pins" ]; then
  [ -z "$(tail -c 1 "$HOSTS_FILE")" ] || echo >>"$HOSTS_FILE"
  while IFS=$'\t' read -r addr name; do
    printf '%s\t%s\t%s\n' "$addr" "$name" "$HOSTS_MARK" >>"$HOSTS_FILE"
    echo "init-egress-proxy: pinned $name to $addr"
  done < <(printf '%s' "$pins" | sort -u)
fi

# Created here rather than left to tinyproxy so it is world-readable: the node
# user reads it to see which host a refused request named.
install -o "$PROXY_USER" -g "$PROXY_USER" -m 0644 /dev/null "$LOG_FILE"

# FilterDefaultDeny turns the filter file into a whitelist; FilterType fnmatch
# makes each line an anchored glob rather than an unanchored regular
# expression, which is what keeps `example.com` from admitting
# `notexample.com`. Filtering is on the host (FilterURLs is left at its default
# of No), because every destination here arrives as CONNECT, where the proxy
# sees the host and nothing else. ConnectPort keeps CONNECT tunnels to 443 for
# HTTPS and 22 for SSH; it does not reach the absolute-URI HTTP requests
# tinyproxy also serves, so it is a second layer over the port bound carried by
# UID_RULE rather than the width control itself.
cat >"$CONF_FILE" <<EOF
User $PROXY_USER
Group $PROXY_USER
Port $PROXY_PORT
Listen 127.0.0.1
Allow 127.0.0.1
Timeout 600
MaxClients 100
PidFile "$PID_FILE"
LogFile "$LOG_FILE"
DefaultErrorFile "/usr/share/tinyproxy/default.html"
LogLevel Notice
DisableViaHeader Yes
Filter "$FILTER_FILE"
FilterDefaultDeny Yes
FilterType fnmatch
ConnectPort 443
ConnectPort 22
EOF
chmod 0644 "$CONF_FILE"

echo "init-egress-proxy: starting tinyproxy on $PROXY_URL with $(printf '%s\n' "$patterns" | wc -l | tr -d ' ') allowed host patterns"
tinyproxy -c "$CONF_FILE"

# tinyproxy daemonizes, so the port is not necessarily bound when it returns.
# Whether the port answers is the wrong question: a foreign process that bound
# 8888 first answers a bare TCP connect just as well, and tinyproxy -- which
# cannot then bind -- is not running at all. What the rule below widens egress
# for is the proxy's uid, so what has to be true is that THIS run's tinyproxy is
# alive under it. The pid file is the trustworthy channel for that: it lives in
# root-only /run, teardown above deleted any earlier one, and tinyproxy writes
# it only after it has the socket and has dropped to $PROXY_USER. The port probe
# is the other half: together they answer "this run's proxy is up AND 8888 is
# open", which is the pair the rule below is safe under.
proxy_uid=$(id -u "$PROXY_USER")
proxy_pid=
for _ in $(seq 1 50); do
  if [ -s "$PID_FILE" ]; then
    candidate=$(cat "$PID_FILE" 2>/dev/null || true)
    if [ -n "$candidate" ] &&
      [ "$(cat "/proc/$candidate/comm" 2>/dev/null || true)" = tinyproxy ] &&
      [ "$(awk '$1 == "Uid:" { print $2 }' "/proc/$candidate/status" 2>/dev/null || true)" = "$proxy_uid" ] &&
      [ "$(awk '$1 == "State:" { print $2 }' "/proc/$candidate/status" 2>/dev/null || true)" != Z ] &&
      nc -z -w 2 127.0.0.1 "$PROXY_PORT" 2>/dev/null; then
      proxy_pid=$candidate
      break
    fi
  fi
  sleep 0.2
done
if [ -z "$proxy_pid" ]; then
  fail "no live tinyproxy of this run's own (uid $proxy_uid, pid file $PID_FILE) is listening on $PROXY_URL"
fi

# The one rule that widens egress, and it widens it for one uid on two ports.
# Inserted at the head of OUTPUT so it precedes both the ipset match and the
# catch-all REJECT; every other rule init-firewall.sh installed is untouched, so
# a process that is not the proxy still reaches only the IP allowlist.
iptables -I OUTPUT 1 "${UID_RULE[@]}"

# --- Verification -----------------------------------------------------------
#
# Each probe below asserts one half of the claim this script makes, and a
# failure trips the ERR trap, which removes the proxy and the uid rule. The
# claim is not "the proxy runs" but "the proxy admits the allowlist, refuses
# everything else, and is the only route to a non-allowlisted address".

# Echoes `reached <status>` when the request got an HTTP response from the
# origin server, `filtered` when the proxy itself answered 403 (the CONNECT was
# denied), or `error <detail>` for anything else -- a proxy 5xx, a TLS failure,
# a timeout. Keeping those three apart is the point: a tinyproxy 403 must never
# be read as "reached AWS".
#
# The `filtered` test is "the transfer failed AND 403 appears in what curl
# said", rather than a match on curl's sentence, which differs between versions
# ("Received HTTP code 403 from proxy after CONNECT" against "CONNECT tunnel
# failed, response 403"). A 403 from the ORIGIN cannot be confused with it: that
# is a completed transfer, which the first branch has already taken.
via_proxy() {
  local url=$1 out rc=0
  out=$(curl --proxy "$PROXY_URL" --connect-timeout 10 --max-time 30 \
    -sS -o /dev/null -w '%{http_code}' "$url" 2>&1) || rc=$?
  if [ "$rc" -eq 0 ]; then
    printf 'reached %s' "$out"
  elif [[ "$out" == *403* ]]; then
    printf 'filtered'
  else
    printf 'error rc=%s %s' "$rc" "${out//$'\n'/ }"
  fi
}

# Echoes the proxy's first answer to a raw `CONNECT host:port`: `filtered` (a
# 403), `status <rest>` (any other status line), `no-answer` (none within 5 s),
# or `unexpected <line>`. The proxy refuses a filtered host before it resolves
# or dials it, so its 403 is immediate, while an admitted host it is still
# dialing (a powered-off guest) gives no status line within the bound. The
# calibration probe below checks the first claim at every start.
connect_probe() {
  local host=$1 port=$2 line= rc=0
  exec 3<>"/dev/tcp/127.0.0.1/$PROXY_PORT"
  printf 'CONNECT %s:%s HTTP/1.1\r\nHost: %s:%s\r\n\r\n' "$host" "$port" "$host" "$port" >&3
  IFS= read -r -t 5 line <&3 || rc=$?
  exec 3>&-
  line=${line%$'\r'}
  if [[ "$line" =~ ^HTTP/1\.[01]\ 403([^0-9]|$) ]]; then
    printf 'filtered'
  elif [[ "$line" =~ ^HTTP/1\.[01]\  ]]; then
    printf 'status %s' "${line#HTTP/1.? }"
  elif [ -z "$line" ] && [ "$rc" -gt 128 ]; then
    printf 'no-answer'
  else
    printf 'unexpected %s' "${line:-(closed with no status line)}"
  fi
}

# Echoes `reached <status>` or `refused <detail>` for a request that bypasses
# the proxy entirely, so the firewall is what answers.
direct() {
  local url=$1 out rc=0
  out=$(curl --noproxy '*' --connect-timeout 10 --max-time 20 \
    -sS -o /dev/null -w '%{http_code}' "$url" 2>&1) || rc=$?
  if [ "$rc" -eq 0 ]; then
    printf 'reached %s' "$out"
  else
    printf 'refused rc=%s %s' "$rc" "${out//$'\n'/ }"
  fi
}

expect() { # $1 = label, $2 = observed, $3 = required prefix
  if [[ "$2" == "$3"* ]]; then
    echo "Proxy verification passed - $1: $2"
  else
    fail "Proxy verification failed - $1: expected '$3...', got '$2'"
  fi
}

# Whether the assembled filter admits a host, under the same fnmatch semantics
# tinyproxy applies: `==` inside [[ ]] is glob matching against an unquoted
# right-hand side, and every pattern reaching here has already been checked into
# the hostname shape valid_pattern accepts.
filter_admits() {
  local host=$1 pattern
  while read -r pattern; do
    if [[ "$host" == $pattern ]]; then
      return 0
    fi
  done <<<"$patterns"
  return 1
}

# The probes below run against the hosts the assembled filter actually admits,
# so one script verifies the default profile's narrow lane and the infra
# profile's wide one. At least one must run, checked after the block: a lane
# that asserted nothing positive would start just as happily with a filter that
# admits nothing at all.
positive_probes=0

# For a host whose ORIGIN need not answer at `/` -- Playwright's hosts serve only
# their own version and metadata paths -- the assertion is "the proxy did not refuse it",
# which is the half this configuration owns. A proxy 5xx from an origin that
# does not answer is a pass; only a 403 from tinyproxy is a failure.
probe_admitted() {
  local host=$1 result
  result=$(via_proxy "https://$host/")
  if [ "$result" = filtered ]; then
    fail "Proxy verification failed - the filter refuses allowlisted host $host"
  fi
  positive_probes=$((positive_probes + 1))
  echo "Proxy verification passed - $host is admitted by the filter: $result"
}

if filter_admits sts.us-west-2.amazonaws.com; then
  expect "an allowlisted AWS endpoint is reachable through the proxy" \
    "$(via_proxy https://sts.us-west-2.amazonaws.com/)" reached
  expect "the same AWS endpoint is refused when the proxy is bypassed" \
    "$(direct https://sts.us-west-2.amazonaws.com/)" refused
  positive_probes=$((positive_probes + 1))
fi

# No matching "refused when bypassed" assertion for these two. They are Azure
# Front Door names, and an edge address one answers with can be an address
# update.code.visualstudio.com or marketplace.visualstudio.com resolved to at
# start, which puts it in the IP allowlist. Reaching one directly is therefore
# possible and is not a failure of this lane; it is the shared-CDN residual
# README.md states for every allowlisted host.
for host in cdn.playwright.dev playwright.download.prss.microsoft.com; do
  if filter_admits "$host"; then
    probe_admitted "$host"
  fi
done

# ssh run the way this script runs it -- root, no key, the system config --
# must take the drop-in's ProxyCommand; the drop-in assertion is fatal. GitHub's
# publickey refusal then proves the connection. Any other outcome falls back to
# the proxy's own answer for github.com:22: a 403 fails, and anything else
# passes with a warning, since GitHub's sshd not answering is not this lane's
# fault. Host-key checking is off and nothing usable is sent.
ssh_settings=$(ssh -G git@github.com 2>&1) || fail "Proxy verification failed - ssh -G git@github.com failed: ${ssh_settings//$'\n'/ }"
if ! grep -q "^proxycommand nc -X connect -x 127\\.0\\.0\\.1:$PROXY_PORT " <<<"$ssh_settings"; then
  fail "Proxy verification failed - the ssh drop-in is not in force: ssh -G git@github.com names no ProxyCommand through $PROXY_URL"
fi
github_ssh=$(timeout 30 ssh -T -o BatchMode=yes -o ConnectTimeout=15 \
  -o IdentityAgent=none -o IdentitiesOnly=yes -o StrictHostKeyChecking=no \
  -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR git@github.com </dev/null 2>&1) || true
if [[ "$github_ssh" == *'Permission denied (publickey)'* || "$github_ssh" == *'successfully authenticated'* ]]; then
  positive_probes=$((positive_probes + 1))
  echo "Proxy verification passed - SSH to github.com connects through the lane: ${github_ssh%%$'\n'*}"
else
  github_connect=$(connect_probe github.com 22)
  if [ "$github_connect" = filtered ]; then
    fail "Proxy verification failed - the lane refuses github.com on port 22: $github_connect"
  fi
  positive_probes=$((positive_probes + 1))
  echo "Proxy verification passed - github.com is admitted by the filter on port 22: $github_connect"
  echo "init-egress-proxy: warning -- GitHub's sshd did not answer through the lane; ssh said: ${github_ssh//$'\n'/ }" >&2
fi

if [ "$positive_probes" -eq 0 ]; then
  fail "no allowlisted host this script knows how to probe is in the assembled filter"
fi

expect "an unlisted host is refused by the proxy" \
  "$(via_proxy https://example.com/)" filtered
expect "the AWS customer-instance namespace is refused by the proxy" \
  "$(via_proxy https://ec2-1-2-3-4.us-west-2.compute.amazonaws.com/)" filtered
expect "an unlisted host is refused at CONNECT on port 22" \
  "$(connect_probe example.com 22)" filtered

# Every host named in ALCOVE_EGRESS_EXTRA_HOSTS must be admitted by the
# assembled filter, or the variable is silently doing nothing. The probe is a
# CONNECT to its SSH port, asserting only that the proxy did not refuse it: an
# upstream that refuses or is unreachable (a 5xx), or no answer within the
# bound (a powered-off host, about 5 s each), passes. A pattern with a
# wildcard names no host to probe and is skipped.
while read -r name; do
  [ -n "$name" ] || continue
  result=$(connect_probe "$name" 22)
  case $result in
  filtered | unexpected*)
    fail "Proxy verification failed - ALCOVE_EGRESS_EXTRA_HOSTS host $name is $result"
    ;;
  esac
  echo "Proxy verification passed - added host $name is admitted by the filter: $result"
done < <(printf '%s' "$probe_names" | sort -u)

# Reading the chain needs root, which the node user has for these two scripts
# and nothing else, so the script that holds it prints the result.
echo "init-egress-proxy: OUTPUT chain now in force (the uid rule is this script's only addition):"
iptables -S OUTPUT | sed 's/^/  /'

trap - ERR
echo "init-egress-proxy: complete -- hostname-gated egress on $PROXY_URL, refusals logged to $LOG_FILE"

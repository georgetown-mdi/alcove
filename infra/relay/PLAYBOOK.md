# The relay playbook

Open this page when a relay alarm email or an AWS abuse notice arrives.

One AWS server runs the relays and the coordination service for the hosted web
application. Two limits hold the cost without you:

- **At 10 GB in 24 hours, $0.90, the relays pause.** Everything else keeps
  running. A flood through the relays ends here.
- **At 11 GB, about $1, the server stops itself.** The stop takes some minutes
  to act, so a flood that does not use the relays costs more, about $18 at
  worst ([What it costs](#what-it-costs)).

Take the time to look before you act.

## First five minutes

1. **Write down the time in UTC** and start a private log, on paper or in a
   local file outside this checkout. This repository is public.
2. **Run the diagnosis** from your own machine. It changes nothing:

   ```sh
   export AWS_PROFILE=<member-account profile> AWS_REGION=us-west-2
   infra/relay/aws/diagnose.sh
   ```

   If it says AWS did not accept a sign-in, run `aws sso login` and try again.
   `NOT READ` at a counts file means the file is missing or is not what the
   service writes. Go on with the rest of the answers.
3. **Read the COST lines.** "The last hour, if it went on" is the one to judge
   by. The newest five minutes jump around: one large exchange can make them
   look alarming. A quiet relay reads `under $0.01 a day`.
4. **Find your row:**
   - The email names `alcove-relay-relays-paused`:
     [the relays paused themselves](#the-relays-paused-themselves).
   - The email names `alcove-relay-shutoff-day` or `alcove-relay-shutoff-hour`:
     [the server shut itself off](#the-server-shut-itself-off).
   - The email names `alcove-relay-certificate-expiry` or
     `alcove-relay-broker-certificate-expiry`:
     [a certificate is not renewing](#a-certificate-is-not-renewing).
   - The email names `alcove-relay-full`:
     [the relay is full](#the-relay-is-full).
   - Anything else: [what you see, what it is, what to do](#what-you-see-what-it-is-what-to-do).
5. **Act, or close it.** If the row says there is nothing to do, write that in
   the log and stop.

With only a phone: if the cost is climbing and you cannot run anything, stop
the server from the EC2 console ([response 6](#6-stop-the-server)). Do not
start it from there.

## The relays paused themselves

**What it means.** The server sent 10 GB in 24 hours, its
[traffic budget](README.md#the-traffic-budget), so it paused the relays. A
second email comes when they start again.

**What users see.** Exchanges that need a relay fail, and relayed exchanges in
progress were cut. Exchanges that connect directly keep working.

**What to do.** Usually nothing: the relays start again by themselves once the
last 24 hours' traffic falls to 5 GB, about a day after a flood.

- Run `diagnose.sh`. `Daily traffic budget` gives the count and what ends the
  pause. `alcove-relay-websocket` reads `inactive`, which is expected.
- Look at the hours that sent the most, and compare them with
  [the table](#what-you-see-what-it-is-what-to-do). Ordinary use can do this: the
  third of the largest exchanges in a day passes 10 GB.
- **If the cost line is still high,** the traffic is not the relays'. Find its row
  in the table before the server reaches 11 GB and stops itself.
- **If it keeps happening,**
  [turning enrollment without a token
  off](#4-turn-enrollment-without-a-token-off) stops traffic from runs with no
  token, but takes the relays from new browser runs for as long as it is off.

### Resume the relays early

Wait if you can. The one-day alarm still counts what was sent, so only about
1 GB is left before it stops the whole server. If a relayed exchange cannot
wait, [as root on the host](#a-root-shell-on-the-host):

```sh
systemctl stop alcove-relay-budget.service
rm /var/lib/alcove-relay-budget/count
systemctl start alcove-relay-budget.service
```

The count starts again at 0. Raising the budget does not do this: that ends a
pause only at half the new figure.

**Check:** within a minute `/opt/alcove-relay/relay_budget.py status` prints a
count and no pause, and `systemctl is-active alcove-relay-websocket.service`
says `active`. If it does not, run
`systemctl start alcove-relay-websocket.service`.

## The server shut itself off

**What it means.** The server sent more than 11 GB, about $1 of traffic, within
a day or within an hour. The alarm stopped it, and traffic charges have
stopped with it.

**What users see.** No new exchange that uses the project's coordination
service or relays can start. That includes every browser-to-browser exchange
in the hosted web application, because the coordination service is on the same
server.

**Before you turn it on.** Nothing is urgent: the server costs nothing in
traffic while it is off.

- Run `diagnose.sh`. Its traffic and cost figures still work. It ends with
  `NOT READ: the server is off, so the part that reads the host did not run.`
  That is expected.
- Look at the hours that sent the most, and at bytes out against bytes in.
  Compare them with [the table](#what-you-see-what-it-is-what-to-do).
- The relays pause at 10 GB, so something else probably sent the rest: a flood
  of STUN requests, or of the coordination service, or a program on the host.
  Relayed traffic alone reaches 11 GB only if the budget was not in force or
  someone resumed the relays early.

**Turn it on** with the script, which tells you what it allows and asks first:

```sh
infra/relay/aws/turn-on.sh
```

Run `diagnose.sh` again a few minutes later, when the host can answer. The
relays may still be paused; they
[start again by themselves](#the-relays-paused-themselves). **A day later**, put
the normal limit back:

```sh
infra/relay/aws/turn-on.sh --restore
```

**Do not start it from the AWS console.** The one-day alarm acts only when it
changes to ALARM. It stays in ALARM until the old traffic is over a day old, so
it does not stop the server a second time. Only the one-hour alarm is left:
steady use could cost about $11 a day at 5 GB an hour, and up to about $24 a
day just under the one-hour limit.

**Do not set the alarm to OK by hand.** It trips again within about two minutes
and stops the server.

**If it trips a second time,** leave it off until you know the cause.

**After a flood, to bring back only the coordination service,** turn the server
on. If `diagnose.sh` says the relays are paused, that is done. If not, run [response 5](#5-stop-the-relays-keep-the-coordination-service) at
once.

## A certificate is not renewing

The email names one of two alarms:

- **`alcove-relay-certificate-expiry`:** the relay's certificate, which the
  relays and the registrar present.
- **`alcove-relay-broker-certificate-expiry`:** the coordination server's.

The certificate being served has under 21 days left. Its renewal runs every day
from 30 days before the expiry, so either about nine runs in a row have failed,
or one worked and the service still serves the old certificate. Nothing is
broken yet. No second email comes, so fix it now. At the expiry, exchanges
that need the relay fail, or, for the coordination server, no new exchange that
uses the project's coordination service can start, which includes every
browser-to-browser exchange in the hosted web application.

Run these [as root on the host](#a-root-shell-on-the-host).

1. **Read why.** For the coordination server, the unit is
   `alcove-broker-cert.service`:

   ```sh
   journalctl -u alcove-relay-cert.service --since -3days
   systemctl list-timers alcove-relay-cert.timer alcove-broker-cert.timer
   ```

2. **Fix the cause.**
   - **The authority could not validate a name.** It connects to each name on
     port 443. Check that the name's DNS record holds this server's address
     with no proxy, and that `alcove-relay-front.service` is running. The
     coordination server's name is validated through that front too.
   - **The log ends with "the certificate does not cover" and a name.** The
     other names renewed. That name was added and could not be issued: correct
     its DNS record as above, or take the name out of the file the message
     gives. This alone does not cause the email.
   - **The log ends by saying the file lists a name that is not a DNS name.** The
     other names renewed. Correct the name in the file the message gives. This
     alone does not cause the email.
   - **The log says that about the realm, or the first name in
     `ALCOVE_BROKER_NAME`, or that lego gets no certificate for it as written.**
     Nothing renewed, and this does cause the email. Correct it in the file the
     message gives. Put spaces, not commas, between names.
   - **The run ended with no output from the renewal.** Another daily job held
     the maintenance lock for two hours
     ([README.md, The daily schedule](README.md#the-daily-schedule)).
   - **The timer is not listed.** Run the install script again:
     `/opt/alcove-broker/src/infra/relay/install.sh`, or
     `/opt/alcove-broker/src/infra/broker/install.sh`.
   - **The authority refused for too many certificates.** Wait until the time
     its message gives. Do not force a renewal.
   - **The runs succeeded.** The service did not take the new certificate. Go
     to step 4.
3. **Renew.** The unit for the coordination server is again
   `alcove-broker-cert.service`. The command waits for the run to end, and
   fails if the renewal does:

   ```sh
   systemctl start alcove-relay-cert.service
   ```

4. **Check what is served.** For the coordination server, use port 8443 and its
   name:

   ```sh
   openssl s_client -connect 127.0.0.1:443 -servername <relay name> </dev/null 2>/dev/null | openssl x509 -noout -enddate
   ```

   If it is still the old date, restart the service. This cuts the connections
   through it. For the relay's certificate:

   ```sh
   systemctl restart alcove-relay-front.service
   systemctl try-restart alcove-relay-registrar.service
   ```

   For the coordination server's:

   ```sh
   systemctl restart alcove-broker-tls.service
   ```

The alarm returns to OK at the next day's reading, normally just after 00:00
UTC. If it does not, the registrar may still serve the old certificate: restart
it as in step 4.

An OK is not proof of the fix while a service cannot be read, since the reading
then comes from the others. Where
`journalctl -u alcove-relay-metrics.service --since -1day` shows
`could not read a certificate`, bring that service back. The publisher's next
run that reads every service of that certificate publishes its days left again,
and the alarm follows that reading.

## The relay is full

The email names `alcove-relay-full`.

**What it means.** The TURN relay has as many relayed connections open as its
quota allows, 40 by default. Each party of a relayed exchange takes one.

**What users see.** A new exchange that needs the TURN relay cannot use it until
a connection closes. Relayed exchanges in progress, and exchanges that connect
directly, keep working.

**What to do.** Run these [as root on the host](#a-root-shell-on-the-host).

1. **Read the count now,** and again 15 minutes later. Add up the numbers:

   ```sh
   curl -s http://127.0.0.1:9641/metrics | grep '^turn_total_allocations'
   ```

   If it falls, it was ordinary use: a connection closes at most 10 minutes
   after its client goes. If this happens often, the quota is too low for the
   use the relay gets.
2. **If it stays at the quota,** look at the last hour's traffic in
   `diagnose.sh`. Where the server is sending much more than in a quiet hour,
   with bytes in about equal to bytes out, it can still be ordinary use: new
   exchanges take the place of finished ones. Wait, and read the count again.
   Where it is sending little, something is holding the connections. They do
   not end by themselves, because a client that keeps asking keeps its
   connection, even after its key is revoked. First stop new ones:
   - If you know the exchange, [revoke it](#2-revoke-an-exchange).
   - If you do not, and `diagnose.sh` shows new keys rising,
     [turn enrollment without a token off](#4-turn-enrollment-without-a-token-off).
   - If one address stands out in the connection table, [block
     it](#3-block-an-address).
   - If step 1 shows a count on a `protocol="udp"` line, those clients are not
     in the connection table, which lists TCP connections only. This lists them.
     It prints each request to keep a connection open, and runs for 10 minutes
     because a client may send only one in that time:

     ```sh
     timeout 600 tcpdump -nn -q -i any -c 500 'udp dst port 3478 and udp[8:2] = 4'
     ```

     The client is the address before the `>`, without its last number, which is
     the port. If one address stands out, [block it](#3-block-an-address), with
     two differences. Leave out `ss -K -tn`, which ends TCP connections only. For
     the check, use the two `iptables -S` commands alone: `diagnose.sh` never
     lists this address, so its absence there shows nothing.
3. **Free the relay.** This closes every relayed connection through coturn:

   ```sh
   systemctl restart alcove-relay.service
   ```

   - **Users lose:** the TURN relay's exchanges in progress, which are cut. New
     ones can start at once.
   - **Check:** the count in step 1 is far below the quota, or the command
     prints nothing, which means none is open.
   - **Undo:** none to run.
4. **If it fills again,** the client still has a registered key. Keys enrolled
   without a token before you turned that off work for up to 81 minutes. Restart
   again after that.

The alarm returns to OK by itself once the count is below the quota.

## What it costs

Traffic out costs $0.09 a GB.

| GB out in an hour | dollars a day, if it went on |
| --- | --- |
| 0.46 | $0.99, the shutoff's 11 GB spread over a day |
| 1 | $2.16 |
| 5 | $10.80 |
| 11 | $23.76 |

- **Through the relays,** abuse costs about $0.94 a day. They pause within
  seconds of 10 GB, at about 10.5 GB. That is arithmetic, not a measurement.
- **Any other way,** it costs about $1 before the server stops, plus whatever
  it sends in the minutes before the alarm acts. CloudWatch gets the traffic
  figures every five minutes.
- **How fast the relays can send** is held by their own limits:
  80 MB a second through coturn
  ([webrtc-relay-deployment.md](../../docs/notes/webrtc-relay-deployment.md#aggregate-counters-proposed-and-the-egress-alarm))
  and 48 MB a second through the WebSocket relay
  ([WEBSOCKET_RELAY.md, Quotas](../../docs/spec/WEBSOCKET_RELAY.md#quotas)).
  Together that is about 7.7 GB a minute, $0.69, which fills the budget in
  about 80 seconds. With no budget in force it is about $4 in six minutes.
  This is arithmetic, not a measurement.
- **The server's full speed is higher.** Reaching it takes someone running code
  on the host, or a flood of some other kind. Measured 2026-12-20 over a
  private network, two throwaway servers of this size sent about 34 GB a
  minute, $3.08. The 11 GB one-day alarm stopped them after about 75 to 80
  seconds, at 48 GB and 56 GB: $4.33 and $5.01.
- **The worst timing costs more.** In that test the traffic figures arrived
  about a minute into the flood. A flood that starts just after a report can
  run about six minutes first, about $18 at that speed. That is arithmetic:
  neither that timing nor whether the server holds the speed past 80 seconds
  has been measured.
- **The cost lines can read low after a shutoff.** A stopped server's last
  figures never reach CloudWatch: in that test it recorded 15 GB and 20 GB.
  `diagnose.sh` and `turn-on.sh` print what it recorded. The AWS bill is the
  true figure.
- **After a restart,** `turn-on.sh` allows about $1 more at first, or less where
  the server sent traffic in the last hour, and about $2 in the following day.

## What you see, what it is, what to do

| What `diagnose.sh` shows | What it is | What to do |
| --- | --- | --- |
| `Daily traffic budget` says the relays are paused | The server sent 10 GB in 24 hours | [The relays paused themselves](#the-relays-paused-themselves), then the row below that fits the traffic |
| Short bursts, about 3 bytes out for each byte in, many registrar 401s, no new keys | Web scanning | [Nothing](#1-nothing) |
| Keys held or new keys, and bytes in about equal to bytes out | Ordinary heavy use | Do not block it. The largest measured exchange moves 4.5 GB, about $0.41. If it runs an hour, the cost line projects about $10 a day. Look again in an hour before you act |
| The same shape, with new keys rising hour after hour and no matching use of the web application | Strangers using the relay | [Turn enrollment without a token off](#4-turn-enrollment-without-a-token-off). Block an address that stands out |
| Traffic far above normal, with one address far ahead in the connection table | A flood from one address | [Block it](#3-block-an-address) |
| The same, with many addresses | A flood from many | [Stop the relays](#5-stop-the-relays-keep-the-coordination-service). If it goes on, [stop the server](#6-stop-the-server) |
| The same, with few or no connections listed | Possibly a UDP flood. The table lists TCP connections only | [Find the senders](#finding-udp-senders), then treat it as one address or many |
| Failed relay logins, 93 in all, between 09:00 and 11:00 UTC or just after a restart | The daily `verify.sh` testing the relay | Nothing |
| Failed relay logins at other times, or many more of them | Someone guessing credentials | Nothing, unless the cost is rising too. Then block the address |
| Traffic out with almost nothing in, or a program or connection that is not in [the normal list](#what-is-normal-on-the-host) | Signs that someone else runs code on the host | [Stop the server](#6-stop-the-server). Then follow [Stop or roll back the relay host](../../docs/INCIDENT_RESPONSE.md#stop-or-roll-back-the-relay-host): replace the host, do not clean it |

### What is normal on the host

- **Connections the host itself opened:** only the AWS Session Manager agent, to
  port 443. Its program names are cut short, such as `ssm-agent-worke` and
  `ssm-session-wor`.
- **Programs holding UDP sockets:** only `chronyd`, `systemd-network` and
  `turnserver`.

### An AWS abuse notice

1. Run `diagnose.sh`, find the row above, and act on it.
2. Reply to that same email with the subject unchanged, within the deadline the
   notice states. Say what you found and what you did so that it does not
   happen again.

AWS's guidance: [reports of abuse](https://repost.aws/knowledge-center/aws-abuse-report)
and [questions about notices](https://repost.aws/articles/ARi420OrIGR0y_9pOOker1QQ/abuse-notice-faqs).

### A root shell on the host

`diagnose.sh` prints the instance id. From your own machine:

```sh
aws ssm start-session --target <instance id>
sudo -i
```

If the host does not answer, restart it from the EC2 console (Instance state,
Reboot instance). That clears any address you blocked. If it still does not
answer, [stop the server](#6-stop-the-server).

### Finding UDP senders

As root on the host. This prints up to 500 packets, or stops after 20 seconds.
The sender is the address before the `>`:

```sh
timeout 20 tcpdump -nn -q -i any -c 500 udp
```

### By alarm

What each alarm adds to the table. The thresholds, and how each is derived, are
in [the README](README.md#the-alarms). Commands here run as root on the host
unless they say otherwise.

- **`alcove-relay-network-out`.** One hour sent more than any hour of the month
  the threshold came from. Use the table. The relay logs no successful session
  and no byte count, so its journal cannot tie traffic to an exchange.
- **`alcove-relay-full`.** See [the relay is full](#the-relay-is-full). A relay
  still full at 11:00 UTC sends a second email, because the count is not read
  from 08:00 to 11:00.
- **`alcove-relay-relays-paused`.** See
  [the relays paused themselves](#the-relays-paused-themselves). In the OK
  state, they have started again. The email can come late: a notice that could
  not be sent between 08:00 and 11:00 UTC waits until 11:00. A server replaced
  during a pause leaves this alarm on until its own next pause ends. To clear
  it, once `diagnose.sh` shows no pause:

  ```sh
  aws cloudwatch put-metric-data --region us-west-2 --namespace Alcove/Relay --metric-data MetricName=relays_paused,Value=0,Unit=Count
  ```

- **`alcove-relay-tokenless-enrollments`, and the refusal alarms
  `rate-limit`, `client-cap` and `tokenless-ceiling`.** Many new keys, or a
  client past a registrar limit. The registrar logs no address. An address that
  stays in the connection table while the counts rise is the likeliest source:
  block it. An office or a campus can share an address. If the enrollments come
  from many addresses, or the ceiling refused any, turn enrollment without a
  token off.
- **`alcove-relay-busy-refusals`.** Every registrar connection slot was taken.
  Each connection lasts at most 3 seconds, so the source shows only while it
  goes on. Block the address holding the most connections. An office or a campus
  can share an address.
- **`alcove-relay-websocket-pairing-cap-refusals` and
  `alcove-relay-websocket-upgrade-cap-refusals`.** The WebSocket relay was
  full. Its counts are under `-- the WebSocket relay` in the diagnosis, and the
  registrar's are under `-- the registrar`. The WebSocket relay logs no address,
  but the front names each address past one of its limits for one address, with
  the limit's zone: `alcove_websocket_relay` is 8 connections to the WebSocket
  relay, `alcove_route_hop` 32 to the coordination server, and
  `alcove_front_client` 64 to port 443 in all:

  ```sh
  journalctl -u alcove-relay-front.service --since -1h | grep 'limiting connections by zone'
  ```

  Block an address that holds many connections. An office or a campus can share
  an address. If none stands out, it is use by many people past the cap. A
  higher `RELAY_MAX_PAIRINGS` and a larger server answer that, and it can wait
  until morning.
- **`alcove-account-estimated-charges`.** The account's bill, not only the
  relay's. From your own machine, list the month by type of use:

  ```sh
  aws ce get-cost-and-usage --time-period Start=<first of the month>,End=<tomorrow> \
    --granularity MONTHLY --metrics UnblendedCost --group-by Type=DIMENSION,Key=USAGE_TYPE
  ```

  Data transfer out is the relay's traffic: use the table. Anything else is not
  the relay.
- **`alcove-relay-certificate-expiry` and
  `alcove-relay-broker-certificate-expiry`.** See
  [a certificate is not renewing](#a-certificate-is-not-renewing).
- **`alcove-relay-publisher-heartbeat`.** For two days the server has not
  reported all its counts and the days left on its certificates, so the alarms
  on them may not fire. Expected if the server is off. Switching a service off
  on purpose does not cause it: a certificate is not read from a unit that is
  disabled or masked and is not running, so response 5, which disables and stops
  the registrar and coturn, leaves this alarm OK. A unit only stopped is still
  read.
  Otherwise the last lines here name the cause:

  ```sh
  journalctl -u alcove-relay-metrics.service --since -3days
  systemctl list-timers alcove-relay-metrics.timer
  ```

  The cause is one of five: CloudWatch refused the counts, a counts file
  cannot be read, there is none because the registrar is not running, a
  certificate could not be read because the service at the address the line
  names does not answer, or coturn did not answer with its open allocations.
  After
  the fix, run `systemctl start alcove-relay-metrics.service`. The alarm
  returns to OK at the next day's heartbeat.

## Responses

Least disruptive first. Commands run
[as root on the host](#a-root-shell-on-the-host) unless they say otherwise.

**Where these have been run.** None has been run on the production host.

- **In a container** with the relay's real install: 2, 3 for an IPv4 address,
  4, 5, and their undo commands.
- **On AWS, on a throwaway server:** the steps `turn-on.sh` takes. The script
  itself, with `--restore`, has run only against a stand-in for AWS.
- **In Docker, not on the relay host,** on 2027-01-01, against the pinned
  coturn image: a restart closed every connection, though not through
  `systemctl`.
- **Not run:** the rest of [the relay is full](#the-relay-is-full),
  [resuming the relays early](#resume-the-relays-early),
  the steps for [a certificate that is not renewing](#a-certificate-is-not-renewing), `ip6tables`, the `tcpdump` command, the root shell commands, the
  `aws ce` command, `aws ec2 stop-instances` as written in 6, the
  reboot from the EC2 console, and a block across a reboot of the host.

### 1. Nothing

Scanning and ordinary use cost cents, and the shutoff limits the rest. Blocking
a scanner achieves nothing, because another takes its place. Blocking a user
breaks their exchange. Write down what you saw and when you will look again.

### 2. Revoke an exchange

Only when you know which exchange it is. The registrar's journal names each one
as it enrolls:

```sh
journalctl -u alcove-relay-registrar.service --since -1h | grep 'credential issuance:'
/opt/alcove-relay/revoke-exchange.sh <exchange-id>
```

- **Users lose:** new relayed connections for that one exchange. A relayed
  connection already open is not cut, so block its address as well.
- **Check:** it prints `revoked exchange`. A second run says the id is not
  registered.
- **Undo:** none to run. A browser enrolls its key again at its next run, so
  this alone does not keep anyone out. A key registered by hand is registered
  again with `register-exchange.sh`.
- **Lasts:** through a reboot and the daily jobs, until the key is enrolled
  again.

### 3. Block an address

```sh
iptables -I INPUT -s <address> -j DROP
iptables -I OUTPUT -d <address> -j DROP
```

Then end the connections it already has open. The block only stalls those:

```sh
ss -K -tn state established dst <address>
```

For an IPv6 address, use `ip6tables` in the first two, and write the address in
the third as `'[<address>]'`, quotes and brackets included.

Never block `127.0.0.1` or the server's own address. The services on the server
reach each other there, so a block can take all of them down.

- **Users lose:** everything on this server, for everyone behind that address.
  An office or a campus can share one.
- **Check:** `iptables -S INPUT` and `iptables -S OUTPUT` each list the rule,
  and `diagnose.sh` no longer lists the address.
- **Undo:** the same two lines with `-D` in place of `-I`. Repeat until
  `iptables -S` no longer lists the address.
- **Lasts:** through a docker restart, which the daily OS update can cause.
  Assume a reboot or a stop of the server clears it.

### 4. Turn enrollment without a token off

```sh
sed -i 's/^ALCOVE_RELAY_REGISTRAR_TOKENLESS_ENROLLMENT=.*/ALCOVE_RELAY_REGISTRAR_TOKENLESS_ENROLLMENT=off/' /etc/alcove-relay/relay.env
systemctl restart alcove-relay-registrar.service
```

- **Users lose:** the project's relay, for new browser runs. Those still try to
  connect directly, and fail where a network blocks that. Keys already enrolled
  work for up to 81 minutes.
- **Check:** `grep TOKENLESS /etc/alcove-relay/relay.env` says `off`,
  `systemctl is-active alcove-relay-registrar.service` says `active`, and
  `diagnose.sh` shows no new keys in the hours after.
- **Undo:** the same two commands with `on` at the end of the new value.
- **Lasts:** through a restart and the daily jobs. The setting is in a file the
  installer leaves alone.

### 5. Stop the relays, keep the coordination service

Relayed traffic alone needs no stop: the relays pause at the traffic budget and
STUN keeps running. Use this when `diagnose.sh` shows no budget in force, or to
keep them off for longer.

Between 08:00 and 11:00 UTC, first run
`systemctl is-active alcove-host-pull.service`. If it says `activating`, a daily
job is running, and stopping the relays during one has not been tested: wait
for it to end, or stop the server instead.

Run both lines, in this order:

```sh
systemctl disable --now alcove-host-pull.timer alcove-relay-verify.timer
systemctl disable --now alcove-relay-websocket.service alcove-relay-registrar.service alcove-relay.service
```

A plain `systemctl stop` does not hold. The daily verification starts the relay
again, and the daily host pull enables and restarts all three. Leave
`alcove-relay-front.service` running: the coordination service is behind it.

- **Users lose:** the project's relay. Parties that use it also lose its STUN
  server, which is the same service, so some exchanges that would connect
  directly fail too. Runs that do not use the project's relay are unaffected.
- **Check:** `diagnose.sh` shows the three services `inactive, disabled at
  boot`, both daily timers `inactive`, and `alcove-relay-front` and
  `alcove-broker` `active`.
- **Undo:**

  ```sh
  systemctl enable --now alcove-relay.service alcove-relay-registrar.service alcove-relay-websocket.service
  systemctl enable --now alcove-relay-verify.timer alcove-host-pull.timer
  ```

  During a pause this brings back STUN and the registrar, and the relays when
  the pause ends.

- **Lasts:** through a reboot and the daily jobs, until you undo it. Until then
  the host takes no new commits from `main`.
- **Alarms:** no CloudWatch alarm goes red for this. The publisher does not
  read the disabled registrar's certificate, and still reads the front's.

### 6. Stop the server

From your own machine, with the instance id `diagnose.sh` prints, or from the
EC2 console (Instance state, Stop instance; never Terminate):

```sh
aws ec2 stop-instances --instance-ids <instance id>
```

- **Users lose:** the relays and the coordination service, as when
  [the server shuts itself off](#the-server-shut-itself-off).
- **Check:** `diagnose.sh` says the instance is `stopped`.
- **Undo:** `infra/relay/aws/turn-on.sh`, and `--restore` a day later. Not the
  console.
- **Lasts:** until you start it. The address, the journal and the keys survive.
  Firewall rules do not, so add any block again after the start.

## While it is going on

- **Reduce the harm first,** then look for the cause.
- **Change one thing at a time,** and check it before the next.
- **Log each action** with its UTC time, the command, and what you saw.
- **Set a time to look again.** The traffic figures arrive every five minutes,
  so 15 minutes is soon enough to see whether a change worked.
- **Hand over with the log.** Say what is in force, what you were about to try,
  and when to look next.
- **Call the co-owner** when you cannot sign in, when the host looks
  compromised, when the shutoff trips a second time, when you cannot meet an
  AWS deadline, or when you are too tired to go on.

More on this: [Google's chapter on incident response](https://sre.google/sre-book/incident-response/).

## Evidence and privacy

- **Save the diagnosis before you stop anything.** What is connected at this
  moment is gone after a stop:

  ```sh
  infra/relay/aws/diagnose.sh > <a file outside this checkout>
  ```

- **Leave the journal on the host.** [PRIVACY.md](../../PRIVACY.md#hosted-web-application)
  says nothing copies it elsewhere. It survives a stop, and it is kept for
  about 90 days, less if it reaches its size limits. Write down the times that
  matter, not the lines.
- **Addresses are personal to users.** Keep them out of this repository, its
  issues and its pull requests. Keep the saved diagnosis and your log private.
- **Delete what you saved** when the matter is closed or within 90 days,
  whichever comes first.
- **Do not turn on coturn's `verbose` setting.** It logs each session's address
  and byte counts, which
  [the README](README.md#what-a-relay-from-this-template-logs-keeps-and-does)
  says this relay does not keep.

## Telling users

When a response takes the service away from users, tell them as
[Tell users](../../docs/INCIDENT_RESPONSE.md#tell-users) describes. Name the
service, when it stopped, and what to do meanwhile. Name no address and no
exchange.

## What else goes red while the server is off

These are expected. Do not chase them.

| What | When |
| --- | --- |
| The `nightly_relay_deployment.yaml` workflow | Daily at 11:23 UTC while the server is off. With response 5 in force, once `main` has held commits the host has not taken for 48 hours |
| The `alcove-relay-publisher-heartbeat` alarm | After two days off |
| The weekly drift check of `infra/relay-cloud` | From `turn-on.sh` until `turn-on.sh --restore` |

Do not apply `infra/relay-cloud` before `--restore`. It puts the normal limit
back early, which can stop the server.

## Closing it

1. Undo every block and stop, and run the check for each.
2. Run `turn-on.sh --restore` if you used `turn-on.sh` and a day has passed.
3. Run `diagnose.sh` once more. Every service is `active`, but for
   `alcove-relay-websocket` while the relays are paused, and the cost is back to
   normal.
4. Record what happened, what it cost, and what would have made it quicker. Put
   it on the private project board, with no addresses.
5. Correct this page where it was wrong or slow, including the list of what has
   been run.
6. Raise a threshold only by [the README's rule](README.md#the-alarms) for it,
   never to quiet an alarm.
7. Delete the evidence you saved when the matter is closed or within 90 days,
   whichever comes first.

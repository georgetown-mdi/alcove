# The Alcove standing relay: a reference for a dedicated instance

Everything needed to bring up a self-hosted TURN relay that carries an Alcove
WebRTC exchange for a party on a network that blocks UDP or admits only TCP/443:
a digest-pinned coturn image, a hardened configuration, the systemd unit that
supervises it, a front that holds 443 and routes each connection by the name
it asks for, an ACME renewal that keeps its certificate current, scripts that
register and revoke each exchange's relay key, an optional HTTPS registrar that
enrolls an exchange under the relay-owner token, or without one where the
operator turns that on, and rotates or revokes it under
a proof of holding its key, a sweep that revokes
lapsed keys, an optional [WebSocket relay](#the-websocket-relay) behind the
same front for a network that stops TURN, and a verification script that asks
the deployed relay whether it is doing its job.

The relay runs on a **dedicated instance**, provisioned from this reference
rather than configured by hand. On AWS, the OpenTofu root
[`infra/relay-cloud`](../relay-cloud/README.md) declares the instance and its
cloud resources, and [`aws/provision.md`](aws/provision.md) holds the host-side
steps. The same root declares the separate demo box, which has the demo SFTP
server and is not this; the two `demo-*.sh` scripts stop and start it
([The demo box](aws/provision.md#the-demo-box)).

## What the relay sees

**The relay sees no exchange data.** It forwards the encrypted WebRTC channel.
A TURN server forwards DTLS without terminating it, so what passes through it is
ciphertext: it sees addresses, timing, and volume, and no exchange data at any
point. That is not a design intention -- it was measured. An interception point
sitting on the relay path read only the STUN and TURN envelope, about 13 KB each
way, while both parties still resolved the correct intersection (see
[the deployment record](../../docs/notes/webrtc-relay-deployment.md), question 1,
and [SECURITY_DESIGN.md](../../docs/SECURITY_DESIGN.md#channel-security) for the
posture the measurement confirms).

Where the [WebSocket relay](#the-websocket-relay) is installed, it forwards an
exchange's messages outside WebRTC, without reading them. They are encrypted
under the two parties' shared secret, apart from the key-exchange messages that
set up that encryption, which hold no exchange data. It sees the exchange id and
the role each party presents, and the size and timing of each message, from which
set sizes can be worked out
([LINKAGE_MESSAGES.md](../../docs/spec/LINKAGE_MESSAGES.md#single-pass-messages-in-parts)).

**The relay does handle connection data, which is personal data.** It handles
the IP address of each client, and its logs keep some of these addresses for
about 90 days. It also keeps the exchange id and the relay key of each
registered exchange.
[The next section](#what-a-relay-from-this-template-logs-keeps-and-does) lists
what it logs and keeps, and for how long.

The consequence for an agency reviewing a deployment: whoever hosts the relay
handles this connection data and cannot read the exchange's data. A party that
will not accept a relay it does not operate can run this one itself, which is
the whole reason a self-hosted reference exists beside the managed option.

## What a relay from this template logs, keeps, and does

For an operator to give a partner's security team. It covers a relay installed
from this directory unmodified. A changed setting, and anything the host adds,
such as log forwarding or backups, is the operator's to state.

- **coturn logs no successful session** and no byte or packet count, and no
  line for a STUN Binding it answers over UDP. It logs a failed login with the
  credential's username, a refused peer address, and a socket error with the
  client's address and port
  ([measured](../../docs/notes/webrtc-relay-deployment.md#what-the-relay-host-keeps);
  [the UDP Binding](../../docs/notes/webrtc-relay-deployment.md#the-stun-listener-on-the-private-address)).
  Setting: `log-file=stdout` and no `verbose` in
  [`turnserver.conf.tmpl`](turnserver.conf.tmpl). Check:
  [`scripts/relay-logging-posture.test.mjs`](../../scripts/relay-logging-posture.test.mjs).
- **coturn's metrics endpoint** answers on the host's loopback only, with
  totals since coturn started and the allocations open now. Its labels hold no
  username, address or port. coturn keeps them in memory, so a restart clears
  them. Setting: the `prometheus` lines in `turnserver.conf.tmpl`. Check:
  `scripts/relay-logging-posture.test.mjs`.
- **The relay's table of keys**, on every host, keeps one row for each
  exchange: its exchange id and its relay key. A row registered with a number
  of days lapses that many days after it was registered. A row registered
  with `none` from `register-exchange.sh`, or with `"maxAgeDays": null`
  through the registrar, lasts until it is revoked or replaced. A row
  enrolled without a token always lapses 70 minutes after it was enrolled.
  The sweep runs every ten minutes and deletes the rows that have lapsed, so
  a row is gone within about 11 minutes of its lapse. Until then its key
  still works. The sweep writes to the journal one line for each row it
  deletes, which names the row's exchange id, and a count of the rows it
  deleted. Setting: `install.sh` turns on `alcove-relay-sweep.timer`, which
  runs the sweep in `relay_table.py`. Check:
  [`scripts/relay-exchange-keys.test.mjs`](../../scripts/relay-exchange-keys.test.mjs).
- **The registrar**, where the host runs one, logs one line for each request
  and one for each key it registers or revokes, with no IP address, key or
  token. The line for a key names the exchange id. The line for a request
  names it too, when the request's path is a well-formed exchange path. For
  a row enrolled without a token, it holds in memory, and writes nowhere,
  the address that enrolled the row, with the row's exchange id. That
  address is an IPv4 address, or the /48 that holds an IPv6 address. It
  drops the address when it revokes the row or when it restarts. After the
  row lapses, it drops the address by the time it next adds a row enrolled
  without a token. It keeps counts of enrollments and refusals, with no
  exchange id and no address, in `/var/lib/alcove-relay/registrar-counters`.
  Setting: a file at `/etc/alcove-relay/registrar-token` turns the registrar
  on, and `ALCOVE_RELAY_REGISTRAR_TOKENLESS_ENROLLMENT=on` in `relay.env`
  turns on enrollment without a token, which is off by default. Check:
  [`scripts/relay-registrar.test.mjs`](../../scripts/relay-registrar.test.mjs) and
  [`scripts/relay-registrar-tokenless.test.mjs`](../../scripts/relay-registrar-tokenless.test.mjs).
- **The WebSocket relay**, where `relay.env` sets
  `ALCOVE_RELAY_WEBSOCKET_NAME`, logs to the journal a line at each start, a
  warning when it cannot read the relay's table of keys, and a warning when
  an exchange's key is not usable, which names that exchange's id. In a
  minute in which it refused connections at its limits, it logs how many,
  with no exchange id and no address. Its other lines, a warning when a hello
  could not be checked, a warning when it cannot write its counts file, and
  an error when it refuses to start, name no exchange id and no client
  address. It keeps no key. It reads the table
  and does not write to it, and it opens no connection of its own. It keeps
  two counts in `/var/lib/alcove-relay-websocket/counters`. Setting:
  `ALCOVE_RELAY_WEBSOCKET_NAME` in `relay.env`. Check:
  [`scripts/relay-websocket.test.mjs`](../../scripts/relay-websocket.test.mjs)
  for the setting and the counts file, and
  [`packages/websocket-relay/test/relay.test.ts`](../../packages/websocket-relay/test/relay.test.ts)
  for what it logs.
- **The traffic budget**, where `relay.env` sets
  `ALCOVE_RELAY_DAILY_BUDGET_GB`, keeps how many bytes the host sent in each
  five minutes of the last 24 hours, in `/var/lib/alcove-relay-budget/count`,
  with no address and no exchange id. It logs the 24-hour total each time the
  relays pause or start again, and `verify.sh` and `install.sh` print it at each
  run. Setting: `ALCOVE_RELAY_DAILY_BUDGET_GB`.
  Check: [`scripts/relay-budget.test.mjs`](../../scripts/relay-budget.test.mjs).
- **The 443 front** writes no access log; its error log keeps warnings and
  above, which can name a client's address. Setting: `access_log off` and
  `error_log /dev/stderr warn` in [`front.conf.tmpl`](front.conf.tmpl). Check:
  [`scripts/relay-front.test.mjs`](../../scripts/relay-front.test.mjs).
- **Every line is kept** in the host's journal and deleted about 90 days after
  the newest entry in its file, or sooner at journald's default size limits.
  The active file is archived daily, but a file can span more than a day: on
  the project's host, measured on 2026-10-09, the archived files each span 1
  to 8 days. An archived file is deleted whole.
  Setting: [`journald-alcove-relay.conf`](journald-alcove-relay.conf),
  installed by `install.sh`. Check: `scripts/relay-logging-posture.test.mjs`.
- **The relay refuses to reach private, loopback and link-local addresses**,
  the cloud metadata endpoint among them, **except its own host's private
  address**. Through the relay, a UDP service on the host can be reached at the
  host's private or public address, unless it listens on loopback only. Keep
  every UDP service you add to the host listening on loopback only. Setting: the
  `denied-peer-ip` lines in `turnserver.conf.tmpl`. Check, for the addresses it
  refuses: `scripts/relay-front.test.mjs`, and `verify.sh` against the running
  relay daily.
- **443 refuses TLS below 1.2.** Setting: `ssl_protocols` in
  `front.conf.tmpl`. Check: `scripts/relay-front.test.mjs`, and `verify.sh`
  daily.

Turning on coturn's `verbose` for an incident adds each session's client
address and byte counts, and this section does not describe that relay.

## Design records and tests

What of this reference has run, where and when, and what has not yet, is in
[`docs/notes/standing-relay-record.md`](../../docs/notes/standing-relay-record.md).
A claim beyond that record is one to check in your own environment.

The measurement this reference implements, and the shapes it rules out, are in
[`docs/notes/webrtc-relay-deployment.md`](../../docs/notes/webrtc-relay-deployment.md);
the delivery decision is in
[`docs/notes/standing-relay-delivery.md`](../../docs/notes/standing-relay-delivery.md).
Neither is restated here.

Nothing in this directory runs coturn in CI. Tests under `scripts/` drive
`certs/deploy-hook.sh`, `relay_table.py`, the key scripts, the sweep, the
registrar, `verify.sh`'s cleanup and registrar probe, and `render-config.sh`
against a fixture host whose `turndb` is a real SQLite file holding coturn's
`turn_secret` table. `scripts/relay-websocket.test.mjs` runs the WebSocket
relay itself against such a file, for `websocket-pair.py`. `scripts/relay-host-schedule.test.mjs` holds every daily
timer on the host to [the daily schedule](#the-daily-schedule) and each daily
unit's `ExecStart` to the maintenance lock's shape.
`scripts/relay-turn-secret-schema.test.mjs` holds that
table's shape to the pinned image: where docker or podman answers, the image's
own `turnadmin` creates a table, `relay_table.py` reads its row and writes its
own, and `turnadmin` lists the result; where neither answers, the test is
reported as skipped rather than passed. None of it is a build input. The one
other repository-level coupling is the docker Dependabot entry for
`/infra/relay`, which raises a base image bump as a pull request.

## Order of operations

1. Hold an elastic address, create the DNS A record for the relay's name, and
   one for the registrar's name and the WebSocket relay's where each gets one,
   and launch the instance. A name added later is
   [Adding a name](#adding-a-name). On the project's AWS account,
   [`infra/relay-cloud`](../relay-cloud/README.md) declares all three, and
   [`aws/provision.md`](aws/provision.md) holds the host-side steps. A host
   that runs the WebSocket relay also needs Node and the signed archive's
   tree, which [The WebSocket relay](#the-websocket-relay) names.
2. Put `/etc/alcove-relay/relay.env` on the host from
   [`relay.env.example`](relay.env.example) and set the realm, and the names
   [the 443 front](#the-443-front) routes. Write the realm in lower case with no
   trailing dot: lego gets no certificate for a name written otherwise, so every
   `renew.sh` run fails (measured 2026-12-26, lego 5.4.1 against Pebble). To
   hold down the traffic bill, set `ALCOVE_RELAY_DAILY_BUDGET_GB` too, 10 on the
   project's host ([The traffic budget](#the-traffic-budget)). Every script
   refuses to run without `relay.env`; nothing defaults to a hostname.
3. Put `/etc/alcove-relay/acme.env` from [`certs/env.example`](certs/env.example)
   at mode 600, with the ACME contact and challenge ([Certificates](#certificates)).
4. Run `install.sh` as root. It adds [`/swapfile`](#os-updates) where it is not
   set up, installs a container runtime, builds the image,
   creates the data directory for the secrets table, obtains a certificate,
   renders the configuration, installs the unit and the three timers, on
   Amazon Linux 2023 the [OS update](#os-updates) timer, where `relay.env`
   names a metrics region the [counts publisher](#monitoring)'s timer,
   starts the [traffic budget](#the-traffic-budget) where `relay.env` sets
   one, starts the relay, starts the registrar where the host holds its token,
   starts the WebSocket relay where `relay.env` names it, and runs
   `verify.sh`.
5. Read `verify.sh`'s output. A relay that starts and cannot allocate looks
   identical from the console.
6. Per exchange: `register-exchange.sh <exchange-id> <max-age-days|none>`
   with the exchange's relay key on standard input, and
   `revoke-exchange.sh <exchange-id>` when it ends -- see [Per-exchange keys](#per-exchange-keys) -- or the same through
   [the registrar](#the-registrar). The parties mint their own credentials from
   that key.

`install.sh` is idempotent. Run it again after an edit to the template, the unit,
or the Dockerfile and it converges. A re-run that stops partway through moving a
host from the layout where coturn terminates TLS to the one where the front does
can leave the front or coturn unable to start, until `install.sh` is run again to
completion.

These steps bring up a new host. On the project's host, later commits of
`main` reach the relay through [the host pull](../host-pull/README.md), which
runs this directory's `install.sh`, and so `verify.sh`, from each new commit's
tree, and rolls back to the previous commit when either fails. The pull is
opt-in: a host built from this reference without it takes a later commit only
when its operator runs `install.sh` from that commit's checkout. A host that
runs the WebSocket relay instead follows
[`infra/broker/README.md`, Taking a later commit](../broker/README.md#taking-a-later-commit),
leaving out the broker's restart and `install.sh` where it runs no broker: the
WebSocket relay runs from the signed archive's tree, which a checkout does not
change.

## The files

| path | what it is |
| --- | --- |
| `Dockerfile` | The base image pin, and nothing else. One line of instruction: `coturn/coturn` at a tag and its multi-arch index digest. The single home of that digest -- every other file names the locally built `localhost/alcove-relay:installed` tag, so a base move is exactly one edit. Its comment carries the fallback if the community image stops publishing |
| `turnserver.conf.tmpl` | The hardened coturn configuration, with `__PLACEHOLDER__` values. coturn's TURN listener is its `tcp-proxy-port`, plain TURN over TCP on loopback, port 5350, behind [the 443 front](#the-443-front), which terminates TLS; it also answers [STUN over UDP](#stun-over-udp) on port 3478 of the private address. It sets `no-tcp-relay`, because the exchange never asks for a TCP relay transport to a peer, and `verify.sh` probes that such an allocation is refused. What each setting was measured to do is in [coturn's settings](#coturns-settings). Tracked; the rendered file is not |
| `front.conf.tmpl`, `render-front.sh` | [The 443 front](#the-443-front)'s nginx configuration and the script that writes this host's routes into it. `install.sh` checks the result with `nginx -t` before it writes `/etc/alcove-relay/front.conf` |
| `front/Dockerfile`, `alcove-relay-front.container`, `alcove-relay-front-docker.service` | The front's nginx image pin, and its unit on a podman host and on a docker host, paired as the relay's two units are. Both run `alcove-relay-front.service` from the tag `install.sh` builds, with the relay's certificate mounted |
| `stun-binding.py` | One STUN Binding over TLS or UDP, printing the client address the server answers with, or with `--udp --allocate` one TURN Allocate with no credential, printing how it was answered. `verify.sh` runs the Binding through the front and fails on a loopback answer, and runs both UDP requests at port 3478 |
| `render-config.sh` | Substitutes the template at mode 600. Run at install and again on every start, because a stopped and started instance comes back on a different address and a stale `external-ip` advertises a candidate nobody can reach. The cloud seam is one variable: an executable printing `<public>/<private>`. While the relays are paused it adds `stun-only` ([The traffic budget](#the-traffic-budget)) |
| `alcove-relay.container` | The Quadlet unit for a podman host, installed at `/etc/containers/systemd/`. systemd is the only supervisor; there is no container daemon under it |
| `alcove-relay-docker.service` | The same container on a docker host: a plain systemd unit running `docker run` in the foreground, installed as `/etc/systemd/system/alcove-relay.service`. Same image, mounts, and flags as the Quadlet unit -- the two are edited together |
| `alcove-relay-verify.service`, `.timer` | The daily verification. A standing relay is idle between exchanges, so nothing else notices it stopped carrying allocations until a partner is waiting on one |
| `alcove-relay-os-update.service`, `.timer` | The daily OS update on Amazon Linux 2023. See [OS updates](#os-updates) |
| `install.sh` | The whole install, idempotent |
| `relay_table.py` | The one write path to the secrets table: register, revoke, and sweep, each one SQLite transaction, as the relay image's account. Everything below that touches the table calls it. See [Per-exchange keys](#per-exchange-keys) |
| `register-exchange.sh`, `revoke-exchange.sh`, `exchange-keys.sh` | Add and remove one exchange's relay key, through `relay_table.py`; the third is the shared part both source, and `sweep-exchanges.sh` and `verify.sh` too. See [Per-exchange keys](#per-exchange-keys) |
| `import-legacy-mapping.sh` | Carries the text mapping an install from before the secrets table's own mapping kept into the table, and deletes it once the table reads back every row; `install.sh` runs it. See [Per-exchange keys](#per-exchange-keys), The mapping |
| `sweep-exchanges.sh`, `alcove-relay-sweep.service`, `.timer` | Revokes every exchange whose registration has lapsed, every ten minutes. See [Per-exchange keys](#per-exchange-keys), Lifetime |
| `registrar.py`, `alcove-relay-registrar.service` | The optional HTTPS registrar, which registers and revokes through `relay_table.py`: it enrolls an exchange for a caller holding the relay-owner token, or for any caller where enrollment without a token is on, and rotates or revokes it for a caller proving it holds the exchange's key. See [The registrar](#the-registrar) |
| `alcove-relay-websocket.service` | The optional [WebSocket relay](#the-websocket-relay) on `127.0.0.1`, from the signed archive's tree, as the relay image's account; `install.sh` fills in that account and the relay's port and starts it only where `relay.env` names the relay |
| `websocket-pair.py` | Two sockets at the WebSocket relay over TLS, paired under one exchange's key and passing one message and the close; `verify.sh` runs it through the front |
| `websocket-address-limit.py` | Eight sockets at the WebSocket relay over TLS from one address and one from another, all upgraded, and a ninth from the first, closed unanswered; `verify.sh` runs it through the front to check its bound for each client address |
| `relay_budget.py`, `alcove-relay-budget.service` | [The traffic budget](#the-traffic-budget): counts what the host sends and pauses the relays. `relay_budget.py status` prints the count; it exits 0 when the relays may run, 3 when they are paused, and 1 when the count is not being kept or the relays have not taken the last change |
| `verify.sh` | Twelve probes of the running relay, run by `install.sh` and daily; its header states what each one asks, when one is skipped, and what counts as a pass |
| `mint-credential.sh` | One time-limited credential under the static secret, on a host that holds one: `<expiry>:<name>` as the username, the base64 HMAC-SHA1 of it as the password |
| `relay.env.example` | The host's one configuration file, copied to `/etc/alcove-relay/relay.env` |
| `certs/` | ACME renewal by TLS-ALPN-01 or DNS-01: the timer and its unit, `renew.sh`, the deploy hook, and the example of `acme.env` |
| `aws/` | The AWS-specific half: instance provisioning, the IMDSv2 external-address helper, the relay's counts publisher, and the demo box's stop/start scripts |
| `aws/publish-metrics.sh`, `aws/alcove-relay-metrics.service`, `.timer` | Publishes the registrar's and the WebSocket relay's counts, coturn's open allocations, and once a day the days left on the relay's and the broker's certificates, to CloudWatch, on a timer every 5 minutes outside the host's busy hours, where `relay.env` names a region. See [Monitoring](#monitoring) |
| `PLAYBOOK.md` | What to do when an alarm email or an AWS abuse notice arrives: how to tell what is happening, what it costs, and each response with its undo |
| `aws/diagnose.sh` | Prints the relay's alarms, traffic and cost, and what its host sees, run from the owner's machine. It changes nothing. [The playbook](PLAYBOOK.md) says what its answers mean |
| `aws/turn-on.sh` | Starts the server after a shutoff alarm stopped it, run from the owner's machine. See [The alarms](#the-alarms), Starting the server after a shutoff |

## coturn's settings

Measured 2026-11-29 against coturn 4.19.1, the release before the pinned 4.19.2, on a Docker host, not on
the relay host: the template rendered by `render-config.sh`, coturn started
with the unit's container flags on a bridge network, and the front from
`render-front.sh` sharing its network namespace. How the run was set up, and
the per-session byte counts it measured, are in
[the deployment record](../../docs/notes/webrtc-relay-deployment.md#per-session-byte-accounting).

- **DTLS.** coturn starts no DTLS listener unless `dtls` is set (its `--help`:
  "DTLS is not started by default"). coturn rejects a `no-dtls` line, `WARNING Bad
  configuration format: no-dtls`, so the template sets none. TLS
  is the front's: coturn holds no certificate and logs that it cannot start a
  TLS or DTLS listener for want of one.
- **The admin CLI.** coturn opens no CLI listener unless `cli` is set and
  `cli-password` is not empty. A `no-cli` line logs `ERROR no-cli
  option is deprecated, see --cli`, so the template sets none. With a
  template listening on loopback alone and setting `no-udp`,
  the only TCP sockets coturn's account (uid 65534) listens on, read from
  `/proc/net/tcp` in the running container, are `127.0.0.1:5350`, one per
  relay thread; it holds no UDP socket until an allocation opens one. The
  template's listeners, STUN included, are in [STUN over UDP](#stun-over-udp). With
  `cli` and `cli-password` added, `127.0.0.1:5766` appears among them; with
  `cli` alone coturn logs `Empty cli-password, and so telnet cli interface is
  disabled!` and opens none.
- **The log file.** `log-file=stdout` takes effect when it is the template's
  first setting: coturn writes its lines to stdout, which the unit's
  `journald` log driver sends to the journal, and `/var/tmp` contains only the
  pid file. coturn also writes a
  line it logs before reading `log-file` to a file it opens under `/var/tmp`;
  with `no-dtls` above it, the rejection opened `/var/tmp/turn_1_<date>.log`.
  A bad line placed after `log-file` opened none, so the template sets it
  first and `scripts/relay-logging-posture.test.mjs` fails if it is not.
- **`simple-log`.** It sets how a log file is named and rotated, and with
  `log-file=stdout` there is no file: removing it changed neither what coturn
  wrote nor what `/var/tmp` held, so the template does not set it.
- **The metrics endpoint.** Measured 2026-12-25 on coturn 4.19.2 built from
  its release source in a dev container, not on the pinned image: with
  `prometheus-address=127.0.0.1` it listens on `127.0.0.1:9641` alone, and the
  host's own address refuses the port; without that line coturn's default is
  every address. `turn_total_allocations` read 3 with 3 allocations open and 40
  with 40, at which coturn refused the next with error 486. With none opened
  since the start, and under `stun-only`, it names the series and gives no
  number. The pinned image has the endpoint: the run that published its digest
  built coturn with it and started the image with `--prometheus`.
- **The TLS floor** is the front's, below 1.2 refused; see
  [The 443 front](#the-443-front), TLS for TURN.

## STUN over UDP

coturn answers STUN Binding requests on UDP 3478 of the instance's private
address, which the cloud firewall admits from any IPv4 address
([aws/provision.md, Ports](aws/provision.md#ports)).
A party asks it for its public address before it connects. The CLI's WebRTC
stack asks a STUN server over UDP only
([WEBRTC_STACK.md](../../docs/spec/WEBRTC_STACK.md)), so the TURNS listener on
443 does not serve that purpose.
A web application build can name it as its default relay's STUN url
(`VITE_DEFAULT_RELAY_STUN_URL`, [docs/DEPLOYMENT.md, The default relay](../../docs/DEPLOYMENT.md#the-default-relay)).

- **What it learns.** Each request tells the relay the address and port it
  came from, which is the party's public address, and that a session is
  starting. A Binding request takes no credential, so the relay cannot tell
  which exchange asked.
- **In a pause** at [the traffic budget](#the-traffic-budget) coturn still
  answers a Binding, over UDP 3478 and through the front, because this host can
  be the only STUN server a client asks. It makes no allocation.
- **The daily check.** `verify.sh` sends a Binding and a TURN Allocate with
  no credential to UDP 3478. It fails when the Binding gets no answer, when
  the Allocate succeeds, or when the Allocate's answer has a SOFTWARE
  attribute, and passes the Allocate only on error 401. In a pause it sends
  the Binding alone. Both requests were run on 2026-12-25 against coturn
  4.19.2 built from its release tag in a dev container, and again there with
  `aux-server` in the template. On 2027-01-01 an Allocate with no credential
  was sent to the pinned image with `aux-server`, in Docker, not on the relay
  host: it got error 401, in an answer with no SOFTWARE attribute. On the
  project's relay host, in a pause on 2026-12-25, a Binding sent to UDP 3478
  from outside was answered; the Allocate was not run there.
- **The settings.** `aux-server`, naming the private address and port 3478,
  with `listening-port=3478` and `no-udp` not set. UDP cannot pass through the
  443 front, which names a TCP client's address in a PROXY header and has no
  such header for UDP, so coturn listens on the private address itself. A
  second `listening-ip` there would also open the proxy port on it, over TCP.
  `no-software-attribute` keeps coturn's name and version out of each answer.
- **What listens where.** On the private address, UDP 3478 and no TCP port.
  On loopback, UDP 3478, and TCP on the proxy port, 5350, and on the metrics
  endpoint's 9641. coturn opens nothing on 3479.
- **What is answered.** A Binding over UDP 3478 and through the front, and an
  allocation through the front, where a wrong credential gets error 401.
  Over UDP 3478, answers to requests without a credential are not rate limited.
- **Allocation over UDP.** coturn accepts a TURN allocation over UDP 3478 made
  with a valid credential, so a party holding one can allocate over plain UDP.
  The template sets its quotas, peer denials, and lifetime once, not for each
  listener.
- **Measurement.** The date, image, set-up, and results, and the other ways of
  listening on the private address:
  [the deployment record](../../docs/notes/webrtc-relay-deployment.md#the-stun-listener-on-the-private-address).
- **What a Binding answer contains.** Over UDP 3478, XOR-MAPPED-ADDRESS, the
  address the request came from, and FINGERPRINT, a checksum, and no other
  attribute. Measured 2027-01-01 on the pinned image with `aux-server`, in
  Docker, not on the relay host.

## Per-exchange keys

Each exchange has its own relay key, derived from the exchange's shared secret
([RELAY_CREDENTIALS.md, Relay credential derivation](../../docs/spec/RELAY_CREDENTIALS.md#relay-credential-derivation)).
The relay holds one row per registered exchange in coturn's `turn_secret` table,
in the SQLite file `/var/lib/alcove-relay/turndb` (mounted at
`/var/lib/coturn/turndb`), and accepts a credential minted under any row.

Run both scripts as root on the relay host, from `/opt/alcove-relay`, or call
[the registrar](#the-registrar), which writes through the same code:

```sh
register-exchange.sh <exchange-id> <max-age-days|none>   # the key on standard input
revoke-exchange.sh <exchange-id>
```

- **The arguments.** The exchange id is 1 to 128 of `[A-Za-z0-9._-]`, not
  starting with `-`. An id containing a run of 64 hex characters of either
  case is refused, so a key passed in the id's place is never registered or
  journaled, and so is an id starting with `alcove-verify-`, which `verify.sh`
  registers and revokes on every run. max-age-days is a whole number of days
  from 1 to 36500, or `none` for a row that never lapses -- see Lifetime below;
  it is required, so a registration never clears a lapse by leaving it out.
  Either script refuses a malformed argument and names it, without printing the
  value.
- **The key.** 64 lowercase hex characters, the form coturn keys its HMAC with,
  read from standard input: typed at a terminal, where it is not echoed, or
  piped. It is never an argument, so it does not reach the process table, the
  shell's history, or a `sudo` log:

  ```sh
  printf '%s\n' "$KEY" | /opt/alcove-relay/register-exchange.sh exchange-1 90
  ```

- **Registering.** Adds the key's row and maps the exchange to it. An exchange
  already registered has its prior row deleted in the same transaction, so the
  relay holds only its current key from the moment the call returns -- register
  again after each [rotation](../../docs/spec/SHARED_SECRET_ROTATION.md).
  Registering the key an exchange already holds renews its row: the new
  registration time and the call's max-age-days. A key another exchange holds
  is refused. The message states the resulting lapse.
- **Revoking.** Deletes the exchange's row and its mapping in one transaction,
  whether by `revoke-exchange.sh`, the registrar, or the sweep. Measured
  2026-11-29 against coturn 4.19.1, what a revoke does and does not do:
  - A new allocation under the key is refused within about 200 ms, with no
    restart.
  - An allocation already open is NOT cut. Its client keeps it for as long as
    it keeps refreshing: refreshes under a revoked key and an expired credential
    went on succeeding until the client exited, twenty minutes past the
    credential's expiry, or fourteen with `stale-nonce=60`, and coturn accepted
    every forced re-authentication after a stale nonce, with the default nonce lifetime and with
    `stale-nonce=60` alike. Neither a revoke nor a credential's expiry ends a
    client that keeps refreshing, and a shorter `stale-nonce` does not help.
  - `turnserver.conf.tmpl` sets `max-allocate-lifetime=600`, the longest
    lifetime one allocate or refresh is granted. That bounds only a client that
    stops refreshing: coturn closed such an allocation 600 s after its last
    refresh.
  - A restart of coturn, `systemctl restart alcove-relay.service`, ends every
    open allocation, those in use included. Measured 2027-01-01 on the pinned
    image in Docker, not on the relay host and not through `systemctl`: of 36
    allocations whose clients went on refreshing across a restart, 18 over UDP
    and 18 over TCP, none survived, and a new one was granted over each. The
    restart does not keep a client out. One whose key was revoked before it was refused, and one whose
    key was still registered opened a new allocation, so revoke first, then
    restart.
- **Lifetime.** A row registered with max-age-days lapses that many days after
  its registration, and the sweep -- `sweep-exchanges.sh`, or
  `alcove-relay-sweep.timer` every ten minutes -- revokes it within about
  eleven minutes. A lapsed row still authenticates until the sweep deletes
  it. Registering
  the exchange's next key, or its current key again, replaces the row and
  restarts the count, so each run's registration is the renewal and an exchange
  that keeps running is never swept. max-age-days is the managed-exchange
  record's `tokenMaxAgeDays`
  ([MANAGED_EXCHANGE_RECORD.md, Persisted across runs](../../docs/spec/MANAGED_EXCHANGE_RECORD.md#persisted-across-runs)): each successful run stamps the stored secret's
  `expires` that many days out and rotates the secret, and the relay forgets
  the exchange's key at the same bound after which the record's secret lapses
  and a re-invite is needed. Its ceiling, 36500, is `@alcove/connection-settings`'s
  `MAX_TOKEN_MAX_AGE_DAYS` (`packages/connection-settings/src/connection.ts`). The
  record's policy is off by default; a row registered with `none`, like a record
  with no policy, has no lapse and lives until it is revoked or replaced. There
  is no relay-side setting for the lapse, except for a row
  [the registrar](#the-registrar) enrolls without a token: it lapses at a
  time the registrar fixes, which a later registration under a proof does
  not move.
- **The mapping.** `turn_secret` is keyed by realm and key and holds no exchange
  id, so `relay_table.py` keeps a second table in the same file,
  `alcove_exchange`: the exchange id, the realm, the key, the Unix time of the
  registration, max-age-days (empty for no lapse), and, for a row enrolled
  without a token, the Unix time it lapses (`fixed_lapse_at`; such a row also
  holds a max-age-days of 1, so the sweep of an install that does not read
  that column, as after a rollback, still revokes it within a day). coturn
  reads neither the
  table nor anything else it does not know. One file means a register, revoke,
  or sweep is one SQLite transaction across the row and the mapping: it lands
  whole or not at all, and its result is the write's own, with nothing read
  back. `install.sh` carries a mapping an earlier install kept in
  `/etc/alcove-relay/exchange-keys` into the table once, through
  `import-legacy-mapping.sh`, and deletes that file, which holds every key in
  plaintext, once the table, read back, accounts for each of its rows: each
  exchange carried in reads back, no key in the file is listed without an
  exchange mapping it, or mapped without being listed, and a key the table
  maps is mapped to the row's own exchange. If the import fails, the file is
  kept unchanged and `install.sh` stops. If the import lands but the table
  does not account for a row, the file is moved to `exchange-keys.imported`
  and `install.sh` warns, naming the exchange ids; remove a key listed with
  no exchange mapping it with `forget-key`, delete from
  `exchange-keys.imported` a row whose key another exchange holds (a key maps
  to one exchange only; register that exchange again with a key of its own
  if it is still in use), and run `install.sh` again. A file is imported
  once only: every later run checks `exchange-keys.imported` the same way,
  never imports it again, and deletes it once the table accounts for it, so
  an exchange revoked or swept since stays revoked, and a row removed from
  the file is not carried in. Deleting either file deletes
  `exchange-keys.lock` beside it too; a kept or moved file keeps the lock.
- **How they reach the table.** `relay_table.py`, on the host's own `python3`
  and its `sqlite3` module, opens `/var/lib/alcove-relay/turndb` as the relay
  image's account -- a script run as root drops to the account that owns the
  file first -- so every file SQLite creates beside it is one coturn can use. No
  container runtime is involved. It never creates `turndb`: coturn does at its
  first start, and until then every call exits 1 naming the file. A table that
  cannot be written -- read-only, unopenable, locked past 10 s -- exits 1 with
  SQLite's own reason, having changed nothing. A row no exchange maps -- one
  added by hand -- is removed by value, the key on standard input:
  `printf '%s\n' "$KEY" | python3 /opt/alcove-relay/relay_table.py forget-key`,
  with `relay.env`'s variables in the environment. It removes the row and any
  mapping of the key in `ALCOVE_RELAY_REALM`, in one transaction, and like
  every command that needs the realm exits 2 naming the variable when it is
  unset. An `alcove-verify-` row
  the import skips -- a verify run that died before cleaning up -- gets no
  mapping, so if an earlier install already wrote its key into the table
  that key stays until it is removed with `forget-key`, the key taken from
  the legacy file, which `install.sh` keeps until then.
- **A replaced `turndb` needs a restart.** coturn holds the file open. A
  `turndb` deleted or replaced under a running coturn -- by hand, or a restore
  from backup -- leaves the server reading the file it opened while every write
  lands in the new one: a revoke reports success while the key still
  allocates, and a registration does not allocate. After touching the file,
  `systemctl restart alcove-relay.service`.

**The static secret is optional.** A host holding
`/etc/alcove-relay/static-auth-secret` renders it beside the table, and coturn
accepts a credential under the static secret or any row -- measured, so a
relay can move to per-exchange keys with its static secret still set, while
credentials from `mint-credential.sh` keep working. To finish the move, delete
the file and restart `alcove-relay.service`. `install.sh` keeps a secret it
finds and mints none.

## The registrar

An HTTPS service beside coturn that enrolls, rotates, and revokes an exchange's
key, so a browser inviter can register the key it rotates to at the end of
each run without shell access to the relay host. It is optional: `install.sh`
runs it only on a host holding `/etc/alcove-relay/registrar-token`. To turn it
on:

```sh
(umask 077; openssl rand -hex 32 > /etc/alcove-relay/registrar-token)
/opt/alcove-relay/install.sh   # or the checkout's install.sh
```

Give the token to the relay's operator, who needs it only to enroll an
exchange and to recover one, and never puts it in a served bundle. To turn the
registrar off, delete the file and run `install.sh` again. To replace the
token, overwrite the file and
`systemctl restart alcove-relay-registrar.service`.

The registrar's HTTP contract is
[RELAY_REGISTRAR.md](../../docs/spec/RELAY_REGISTRAR.md): the two credentials,
the calls and their answers, the bounds on a connection, the operator's
recovery route, and enrollment without a token with its limits. The bullets
below are the host's side.

- **Enrollment without a token.** The registrar can enroll an exchange for a
  caller holding no token, such as a browser party whose operator gave it none.
  It is off unless `relay.env` sets
  `ALCOVE_RELAY_REGISTRAR_TOKENLESS_ENROLLMENT=on`, and it reads the setting at
  start: to turn it off, set it to `off` and
  `systemctl restart alcove-relay-registrar.service`.
  `ALCOVE_RELAY_REGISTRAR_TOKENLESS_CEILING` sets the most such rows it holds
  at once, 1800 where unset. The limits on this enrollment, and where 70 and
  1800 come from, are in
  [RELAY_REGISTRAR.md](../../docs/spec/RELAY_REGISTRAR.md#enrollment-without-a-token).
- **Where it listens.** HTTPS on `ALCOVE_RELAY_REGISTRAR_PORT` in `relay.env`,
  on every address, with the relay's own certificate from
  `/etc/alcove-relay/certs`; the certificate deploy hook restarts it when the
  certificate changes. The port is 8443 where unset; `relay.env.example` sets
  8444, because the broker's TLS front holds 8443 on a host that runs it. An
  existing host's registrar port is whatever its `relay.env` sets. Where
  `ALCOVE_RELAY_REGISTRAR_NAME` gives it a name of its own, it also listens
  on `127.0.0.1` at `ALCOVE_RELAY_REGISTRAR_FRONT_PORT` (8445 where unset),
  and [the 443 front](#the-443-front) passes a connection asking for that
  name there, so its address is `https://<that name>`, on 443. Each
  connection on that port starts with the front's PROXY protocol (version 1)
  header naming the client's address, which the registrar reads before the
  TLS handshake, within the connection's 3 s
  ([RELAY_REGISTRAR.md, Bounds on a connection](../../docs/spec/RELAY_REGISTRAR.md#bounds-on-a-connection)).
  A connection that does
  not start with a well-formed one is closed unanswered and writes nothing,
  including the header's `UNKNOWN` form, which names no client and which
  nginx does not send for a TCP connection. The port listens on
  loopback only, so only a process on the host can name an address there.
  The certificate is issued for the name beside the realm. It answers at more
  than one name where the variable lists several
  ([Adding a name](#adding-a-name)).
- **Who must reach it.** Every machine that registers: the machine
  `alcove relay enroll` runs on, and every CLI or browser that runs an
  exchange through this relay, since each run registers its rotated key. At
  the registrar's own name, that is outbound TCP to 443, the port TURNS uses,
  so a network that allows only 443 out both relays and registers. At the
  realm's name and the registrar's port, each machine also needs that port
  open outbound, and the instance's security group must admit it: on the
  project's host, the relay root's `registrar_port_source_cidrs`
  ([aws/provision.md](aws/provision.md), Ports); the CLI's failure names the
  host and port it could not reach
  ([docs/CLI.md](../../docs/CLI.md#registering-the-relay-key-at-your-relay)).
  An exchange configured with that address keeps it until its configuration
  names the registrar's own name, so close the port only once none does.
- **How it reaches the table, and as whom.** In-process, through
  `relay_table.py`, so the table and mapping have one write path. It runs as the
  relay image's uid and gid, which `install.sh` reads from the image and fills
  into the unit, with no capability and no container runtime; the token and
  certificate under the root-only `/etc/alcove-relay` reach it as systemd
  credentials (`LoadCredential=`). The unit carries a full systemd sandbox --
  read-only system and no home, a private `/tmp` and `/dev`, no kernel,
  cgroup, clock, or hostname writes, the `@system-service` system calls, and
  write access to `/var/lib/alcove-relay` alone -- and the sweep's unit the
  same with no network. `/etc/alcove-relay` is hidden from both units
  (`InaccessiblePaths=`) as a second layer behind the root-only directory,
  since the relay image's account owns the rendered `turnserver.conf` there;
  systemd reads `relay.env` and the credential sources before it sets up that
  view. It is `python3` from the distribution (3.9 or later, the standard
  library only), which Amazon Linux 2023 ships.
- **What it logs.** One line per request to the journal (`journalctl -u
  alcove-relay-registrar.service`), naming the method, the status, and the
  path, and the result of each write: a registration as one
  `credential issuance:` line naming the exchange, the time, the outcome and
  whether the token, a proof, or no credential made it, in the format
  [the deployment record](../../docs/notes/webrtc-relay-deployment.md#what-the-relay-host-keeps)
  states. The path is logged only when it is
  `/exchanges/<exchange-id>` with a well-formed id, and the method only when
  it is a standard one; any other path or method, and any part of a malformed
  request line, is replaced by a fixed placeholder, since it could hold a key
  sent in the wrong place. Neither the token, a key, nor the caller's address
  is logged. The rate limit and the cap on each client
  ([RELAY_REGISTRAR.md, Enrollment without a token](../../docs/spec/RELAY_REGISTRAR.md#enrollment-without-a-token))
  hold each address that enrolled without a token in the registrar's memory, and
  neither writes it anywhere. An entry that has ended is dropped only when a
  later enrollment without a token arrives, so on a registrar that receives
  none the address stays in memory until one does or the registrar restarts.

### What it counts

The registrar counts the enrollments without a token it wrote, the 429s it
answered at the rate limit (`rate_limit_refusals`) and at the cap on each
client (`client_cap_refusals`), the 503s it answered at
[the ceiling](../../docs/spec/RELAY_REGISTRAR.md#enrollment-without-a-token) (`tokenless_ceiling_refusals`),
and the connections it accepted with all 32 connection slots taken, each
answered 503 or closed unanswered (`busy_refusals`,
[RELAY_REGISTRAR.md, Bounds on a connection](../../docs/spec/RELAY_REGISTRAR.md#bounds-on-a-connection)).
It writes the counts to
`/var/lib/alcove-relay/registrar-counters` (beside the secrets table), for
the relay's monitoring to read:

```
started=2026-10-15T12:00:00Z
updated=2026-10-15T12:34:50Z
tokenless_enrollments=12
rate_limit_refusals=3
client_cap_refusals=0
tokenless_ceiling_refusals=0
busy_refusals=0
```

Each count is the total since the registrar started, at `started`; a reader
takes the difference between two reads, and a changed `started` means the
counts began again at 0. The file is written at start, then at most every 10
s (`COUNTERS_WRITE_SECONDS`), and only when a count changed, replaced whole
so a reader never sees half a file; `updated` is the time of the last write.
A file, rather than a count of journal lines, because journald drops a
unit's lines past its rate limit (`RateLimitBurst` in `journald.conf`), and
a flood of enrollments is what would reach it, and because reading it costs
one small read on an instance with no memory to spare. A failure to write it
goes to the registrar's journal, and the registrar goes on serving.

## The 443 front

One listener holds 443/tcp on every address: nginx's stream module in a
container of its own, `alcove-relay-front.service`. It reads the server name
from a connection's TLS ClientHello. A connection for the registrar or a
routed service passes on, its bytes unchanged, to that service on loopback,
which presents its own certificate. A connection for the WebSocket relay has
its TLS terminated by the front, which passes the upgrade to the relay on
loopback. Every other connection is TURN: the front
terminates its TLS under the relay's certificate and passes plain TURN over
TCP to coturn on loopback, which opens no TLS listener and holds no key.

- **The rule.** By server name (SNI), from `relay.env`:

  | the connection asks for | it goes to |
  | --- | --- |
  | a name in `ALCOVE_RELAY_REGISTRAR_NAME` | the registrar, on `127.0.0.1` at `ALCOVE_RELAY_REGISTRAR_FRONT_PORT`, with a PROXY header naming the client |
  | a name in `ALCOVE_RELAY_WEBSOCKET_NAME` | the front's WebSocket relay server on `127.0.0.1:5351`, which terminates the TLS, then the WebSocket relay on `127.0.0.1` at `ALCOVE_RELAY_WEBSOCKET_PORT`, with no PROXY header |
  | a name in `ALCOVE_RELAY_FRONT_ROUTES` (`name=port`, or `name,name=port` for one service under several names) | that port on `127.0.0.1`, through the route hop |
  | the realm, a name in `ALCOVE_RELAY_TURN_NAMES`, any other name, no name, or bytes that are not TLS | the front's TURN server on `127.0.0.1:5347`, then coturn's proxy port, `127.0.0.1:5350` |

  One rule comes before the server name: a connection offering ALPN
  `acme-tls/1` alone, the offer RFC 8737 has the authority make for a
  TLS-ALPN-01 validation, goes through the route hop to the ACME client's
  listener on `127.0.0.1:444`, whatever name it asks for
  ([Certificates](#certificates)). Nothing listens there between renewals,
  so the front closes such a connection then.

  TURN takes every connection no route claims, so a TURN client reaches
  coturn whatever name it sends, or none; one that sends bytes that are not
  TLS fails the TURN server's handshake. A route names a port on `127.0.0.1`
  and never another host. `render-front.sh` compares names in lowercase, as
  nginx's map matches them, and refuses a route for the realm or a further TURN
  name, a name two routes claim, a name that is not a lowercase DNS name, a
  name nginx's map reads as a keyword (`default`, `include`, `hostnames`, `volatile`), port
  443, and a port another route, the registrar, the front's own servers,
  coturn or the ACME client's listener already uses; `install.sh`
  runs it before it installs or restarts anything. `install.sh` then builds
  the front's image and checks the rendered configuration with `nginx -t`
  before it installs the scripts under `/opt` or renders coturn's
  configuration, so a front that fails either leaves coturn as it was. A
  first install has no certificate yet at that point, so it checks against a
  throwaway one.
- **Three servers, and a fourth for the WebSocket relay.** The client's address is needed in two places: the
  registrar's rate limit counts by it, and coturn reports it to a TURN client
  as the address the client connected from. A browser that is told a
  loopback address there may refuse the allocation: Firefox 157 gathered no
  relay candidate on 2026-10-14, while Chrome ignored the address. The front
  can hand the address on only as a PROXY protocol header, which nginx sends
  for a whole server block or not at all. So:
  - the server on 443 sends the header on every connection, by server name
    to the registrar's front port, which reads it, or to one of the two
    servers below;
  - the TURN server, on `127.0.0.1:5347`, reads the header, takes the
    client's address from it (`set_real_ip_from 127.0.0.1`, nginx's stream
    realip module), terminates the TLS, and sends coturn a header of its own
    naming that address. coturn reads it on its `tcp-proxy-port`, which
    refuses a connection that opens without one;
  - the route hop, on `127.0.0.1:5348`, reads and drops the header and
    passes the connection, TLS unopened, to the routed service or the ACME
    client's listener, neither of which sees it;
  - where `relay.env` names the WebSocket relay, the WebSocket relay
    server, on `127.0.0.1:5351`, reads the header, terminates the TLS at
    the TURN server's settings, and passes the connection to the relay with
    no header ([The WebSocket relay](#the-websocket-relay), Quotas).
    `render-front.sh` leaves it out of a host that names no relay.

  The ports 5347, 5348 and 5351 are fixed in `front.conf.tmpl` and
  `render-front.sh` (`TURN_PORT`, `HOP_PORT`, `WEBSOCKET_TLS_PORT`), 5350 in
  `turnserver.conf.tmpl` and `render-front.sh` (`COTURN_PORT`), and 444 in
  `front.conf.tmpl`, `render-front.sh` (`ACME_TLS_PORT`), `certs/renew.sh` and
  `infra/broker/renew.sh`; `scripts/relay-front.test.mjs` holds them equal.
- **TLS for TURN.** The TURN server serves `/etc/alcove-relay/certs`, the
  certificate the deploy hook writes ([Certificates](#certificates)),
  mounted read-only into the front's container. It takes TLS 1.2 and 1.3,
  the registrar's floor too, and on TLS 1.2 only ECDHE suites with AES-GCM
  or ChaCha20-Poly1305 (`ssl_protocols`, `ssl_ciphers` in
  `front.conf.tmpl`); TLS 1.3's suites are OpenSSL's defaults.
  The TURN server and the WebSocket relay server make a full handshake for
  every connection and resume no session (`ssl_session_tickets off`,
  `ssl_session_cache off`).
  **Dated, 2026-10-14:** TLS for TURN is the front's, at the settings above.
  coturn opens no TLS listener and `turnserver.conf.tmpl` sets no TLS
  option, so nothing coturn does or ignores sets the relay's TLS floor.
  `verify.sh` asks the front for a TLS 1.0 and a TLS 1.1 handshake and passes
  only on its `protocol_version` alert. Its client is the relay image's
  openssl at security level 0, because at its default level OpenSSL 3 sends
  neither and fails with `no protocols available`, which the probe reports
  as unclear. Measured 2026-11-29 on a Docker host, against the front and
  coturn 4.19.1: both refused (`tlsv1 alert protocol version ... SSL alert
  number 70`), and 1.2 and 1.3 completed.
- **Why the server name.** The alternatives weighed against it, a test of the
  first bytes and ALPN, are in
  [the deployment record](../../docs/notes/webrtc-relay-deployment.md#one-listener-on-443),
  and so are those weighed against the hops.
- **What the services see.** The registrar takes the client's address from
  the PROXY header, and coturn from the TURN server's. A connection through
  the route hop arrives at its service from `127.0.0.1`, so the broker
  front's access log lines for a connection through 443 name that address.
  So does every connection the WebSocket relay takes. `verify.sh` asks
  coturn, through the front, which address it sees, and fails on a loopback
  one.
- **Bounds.** A connection's first bytes must arrive within 10 s
  (`preread_timeout`), the TURN server's TLS handshake must finish within 10 s
  (`ssl_handshake_timeout`), and the service behind must accept within 5 s.
  An established connection idle for 900 s is closed, longer than coturn's
  `max-allocate-lifetime` of 600 s, so an allocation its client refreshes is
  not cut. Each server applies the same bounds, except that the WebSocket
  relay server closes a connection idle for 300 s, ten times the relay's
  30 s ping ([The WebSocket relay](#the-websocket-relay), Its route).
- **Connections and memory.** One worker (`worker_processes 1`) holds at
  most 1024 connections at once (`worker_connections`), a client's side and
  the service's side of each hop counting one. A TURN client counts four
  (the server on 443's two sides, the TURN server's two sides), and so does
  a client of a routed service (the server on 443's two sides, the route
  hop's two sides), or of the WebSocket relay (the server on 443's two
  sides, the WebSocket relay server's two sides). A registrar client counts
  two. So 1024 is 256 TURN
  clients, six times coturn's `total-quota` of 40 allocations, 256 clients
  of routed services, the 256 WebSocket clients the broker's front
  admits (`worker_connections 1024` in `infra/broker/nginx.conf.tmpl`, four
  per client), 256 sockets of the WebSocket relay, above the 72 it holds at
  once (48 awaiting a hello and 12 pairings of two, `docs/spec/WEBSOCKET_RELAY.md`),
  or 512 registrar clients. That is the bound on the front's
  memory: each TURN client holds the TURN server's TLS session and a buffer
  each way on two hops, which the host run reads under load
  (below). The instance has no headroom (a full `npm ci` there
  OOM-killed coturn). On the project's host, without a registrar and without
  the TURN server, the front's cgroup measured 8.08 MB, with no
  out-of-memory kill.
  `install.sh` adds disk swap for dnf's runs; see [OS updates](#os-updates).
  These are working values in `front.conf.tmpl`, raised on request.
- **Measuring the front's memory.** On a docker host the container's cgroup
  is `/sys/fs/cgroup/system.slice/docker-<id>.scope/`, `<id>` being
  `docker inspect -f '{{.Id}}' alcove-relay-front`. Read `memory.current` and
  `memory.peak` there, with `docker stats --no-stream alcove-relay-front`,
  idle and while a batch of `stun-binding.py --hold` probes holds connections
  open through the front, and `free -m` before and after. The front holds at
  most 64 of those probes from one client address (One client address's share,
  below), so a larger batch needs more than one address.
- **One client address's share.** The 1024 connections are shared by
  TURN, the registrar, the WebSocket relay and every routed service, so the
  server on 443 holds at most 64 connections from one client address at once,
  every service counted together (`limit_conn alcove_front_client` in
  `front.conf.tmpl`). It counts each connection as it opens, before reading
  its first bytes.
  - **The share.** At the most a client counts, four, 64 connections are 256 of
    the 1024, a quarter. That leaves about 190 clients at four each for every
    other address: nginx takes about five of the 1024 for itself.
  - **Ordinary use.** A party starting an exchange can hold four connections
    at once: one each to the signaling server, TURN, the WebSocket relay and,
    briefly, the registrar. So 64 is 16 parties starting together behind one
    address, or 12 where each opens a second TURN connection because its
    machine is on two networks. That is the 64 taken alone: where parties use
    the WebSocket relay, its limit of 8 below is reached first, at the 9th
    party.
  - **Two smaller limits inside it.** The WebSocket relay server holds at most
    8 ([The WebSocket relay](#the-websocket-relay), Quotas), and the route hop
    at most 32, every routed service counted together. Each is keyed on the
    address the PROXY header from 443 names.
  - **Past a limit.** The front closes the further connection unanswered and
    writes a `limiting connections by zone` line at `warn` that names the
    limit's zone (`alcove_front_client`, `alcove_websocket_relay` or
    `alcove_route_hop`) and the client's address.

  64, 32 and 8 are working values, raised on request; raise 64 with
  `worker_connections` in view, so that one address's share stays a small part.
  Each limit is for one address, not for all addresses together.
- **What it logs.** No access log: one line per connection would record which
  client asked for which service. Its error log, warnings and above, goes to
  the journal. When coturn, a routed service or the WebSocket relay's
  server refuses a connection, does not accept it within 5 s, or resets it,
  the line nginx writes there names
  the client's address beside the service's loopback port, which identifies
  the service the client asked for. On the project's relay host, with one
  hop, coturn resetting a connection whose credential or allocation it
  refused, or a probe that sent no server name, an ALPN offer or bytes that
  were not TLS, each wrote such a line (`recv() failed (104: Connection reset
  by peer) while proxying and reading from upstream`), and so did each socket
  the WebSocket relay's server refused under its bound for each client
  address, one line per socket (measured 2026-10-25). Which address the
  TURN server's and the route hop's lines name is not yet measured.
  The WebSocket relay's server also writes its own line for each socket it
  refuses under that bound, at `warn` (`limit_conn_log_level`): `limiting
  connections by zone "alcove_websocket_relay"`, naming the client's
  address, the one the PROXY header from 443 names, as `client:`.
  `verify.sh` checks for it (its header, WebSocket relay), and found it on
  the project's relay host on 2026-12-25.
- **The broker.** The broker's TLS front ([infra/broker](../broker/README.md))
  listens on 8443 and presents its own certificate, so on a host that runs it,
  `ALCOVE_RELAY_FRONT_ROUTES="signal.example.org=8443"` answers it on 443
  under its own name. The registrar then needs another port, such as the 8444
  `relay.env.example` sets.
- **The WebSocket relay.** Under a name of its own, with its TLS terminated
  by the front rather than passed through, since the relay has no
  certificate: [The WebSocket relay](#the-websocket-relay).

What was measured on the project's relay host, and what has not been, a
relayed exchange from a 443-only client among it, is in
[the deployment record](../../docs/notes/webrtc-relay-deployment.md#one-listener-on-443),
with the alternative if the front fails a TURN client: a second public
address on the instance.

## The WebSocket relay

The WebSocket relay ([`packages/websocket-relay`](../../packages/websocket-relay/README.md))
is the path an exchange takes for two parties whose network stops TURN but
passes a WebSocket on 443. Each party opens one socket at `wss://<name>/relay` and
proves it holds the exchange's relay key; the relay pairs the two sockets of
one exchange and forwards their frames unread. Its wire and bounds are in
[WEBSOCKET_RELAY.md](../../docs/spec/WEBSOCKET_RELAY.md), the design in
[web-websocket-transport.md](../../docs/notes/web-websocket-transport.md).
`install.sh` runs it where `relay.env` sets `ALCOVE_RELAY_WEBSOCKET_NAME`, and
stops and disables it where that is unset.

- **Its name.** A DNS name of its own, whose record points at this host and
  is DNS-only; nothing defaults it. It cannot be the realm or the
  registrar's name. The relay's certificate is issued for it beside the
  realm ([Certificates](#certificates)). The variable takes several names,
  each of which the relay answers at ([Adding a name](#adding-a-name)).
- **Its route.** The front sends a connection asking for the name to its
  WebSocket relay server, which terminates the TLS at the TURN server's
  settings and passes the connection to the relay on `127.0.0.1` at
  `ALCOVE_RELAY_WEBSOCKET_PORT`, 8446 where unset
  ([The 443 front](#the-443-front)). The relay terminates no TLS and listens
  on loopback alone. The front's WebSocket relay server closes an
  established connection idle for 300 s, the timeout
  [WEBSOCKET_RELAY.md, Keepalive](../../docs/spec/WEBSOCKET_RELAY.md#keepalive)
  sets the relay's ping against; the relay pings each socket every 30 s, so
  a pairing whose parties are silent stays open until the relay's own idle
  bound.
- **Its keys.** It reads the exchange keys from the secrets table coturn
  reads ([Per-exchange keys](#per-exchange-keys)), read-only, so an exchange
  `register-exchange.sh` or [the registrar](#the-registrar) enrolled is
  admitted here as by coturn, and a revoked or swept one is not. It opens no
  connection of its own.
- **The unit.** `alcove-relay-websocket.service` runs
  `/usr/local/bin/node services/websocket-relay.mjs` as the relay image's
  account, which owns the table, from the tree at `/opt/alcove-broker/src`:
  the signed archive ([docs/RELEASES.md](../../docs/RELEASES.md#the-broker-core-build))
  that [`infra/broker/README.md`, Install](../broker/README.md#install),
  steps 1 and 4 to 6, verifies and unpacks, and which
  [the host pull](../host-pull/README.md) keeps at `main` on the project's
  host. `install.sh` checks for that file and for `/usr/local/bin/node` where
  the name is set, and stops before it changes anything when either is
  missing. After the start it waits up to 120 s, each probe at most 2 s, for
  the relay to answer a plain request on `/relay` with `404`.
- **One process.** The file holds the relay with every module it uses beside
  Node's own, so the unit runs `node` and nothing else, under
  `MemoryMax=129M`. What that uses and what was measured:
  [webrtc-relay-deployment.md, The WebSocket relay's unit](../../docs/notes/webrtc-relay-deployment.md#the-websocket-relays-unit).
- **The sandbox.** The broker's ([`infra/broker/README.md`,
  Exposure](../broker/README.md#exposure)): no capability, connections to and
  from loopback alone (`IPAddressDeny=any`, `IPAddressAllow=localhost`), and
  the whole file system read-only except a private `/tmp` and its own state
  directory, `/var/lib/alcove-relay-websocket` (`StateDirectory=`, mode 700),
  where it keeps its counters file.
  `/etc/alcove-relay` is hidden from it (`InaccessiblePaths=`):
  the relay image's account owns the rendered `turnserver.conf`, which holds
  coturn's static authentication secret where the host keeps one, and the
  relay reads nothing there. `install.sh` refuses an image that reports uid
  0, so the relay never runs as root. `systemd-analyze security` has not
  been run on it.
- **Quotas.** The relay's own, each on an exchange's key
  ([WEBSOCKET_RELAY.md, Quotas](../../docs/spec/WEBSOCKET_RELAY.md#quotas)).
  It counts nothing by client address, and every connection reaches it from
  `127.0.0.1`: the front sends it no PROXY header, because the relay, a Node
  HTTP server, answers an upgrade that opens with one `400` (measured against
  the standalone runner on 2026-10-19). So the front sets the bound for
  each client address: its WebSocket relay server holds at most 8
  connections from one address at once (`limit_conn` in
  `front.conf.tmpl`), counted by the address it takes from the PROXY header
  from 443. It closes a further connection from that address before
  answering it, so that party sees a closed connection, not a `503`. Each
  refusal writes a `limiting connections by zone` line naming the client's
  address, and the 443 server a reset line naming it beside the relay
  server's loopback port ([What it logs](#the-443-front)).
  `verify.sh` checks the bound from two addresses. The 8 is a working
  value, raised on request. These connections also count toward the 64 that
  one address may hold on 443 ([The 443 front](#the-443-front), One client
  address's share).
- **Logs.** Its standard output and error go to the journal, under the
  retention `journald-alcove-relay.conf` sets: the line
  `alcove-websocket-relay <port>` at each start, and on its error stream a
  warning when the key table cannot be read and the faults
  [WEBSOCKET_RELAY.md, The key table](../../docs/spec/WEBSOCKET_RELAY.md#the-key-table)
  names, each limited to one a minute; a fault about one exchange's key
  names that exchange's id. Once a minute in which it refused any, it also
  writes how many hellos it refused at its pairing cap (4008) and upgrades
  at its cap on sockets awaiting a hello (503), with their totals since it
  started
  ([WEBSOCKET_RELAY.md, Quotas](../../docs/spec/WEBSOCKET_RELAY.md#quotas));
  that line names no exchange and no address.
- **What it counts.** The same two totals, in
  `/var/lib/alcove-relay-websocket/counters` (`--counters-file`), for the
  relay's monitoring to read
  ([Publishing the registrar's counts](#publishing-the-registrars-counts)):

  ```
  started=2026-11-06T12:00:00Z
  updated=2026-11-06T12:34:50Z
  websocket_pairing_cap_refusals=3
  websocket_upgrade_cap_refusals=0
  ```

  Each count is the total since the relay started, at `started`, as in the
  registrar's file ([The registrar](#the-registrar), What it counts). The
  file is written at start, then at most every 10 s
  (`RELAY_COUNTERS_WRITE_INTERVAL_MS` in
  `packages/websocket-relay/src/countersFile.ts`) and only when a count
  changed, replaced whole. A failure to write it goes to the relay's journal
  once until a write succeeds, and the relay goes on serving.
- **Memory.** The unit sets a resource limit on the relay and systemd
  restarts it on failure. On the project's host, the relay's
  resident set peaked at about 81 MB and its cgroup at about 94 MiB through
  `verify.sh` on 2026-10-19. The resident set falls once the relay is idle,
  because the kernel swaps part of it, so the peak is the figure. In the
  development container its resident set peaked at 77 MB on one pairing at
  its full byte rate
  ([web-websocket-transport.md, S3](../../docs/notes/web-websocket-transport.md#the-spikes)).
- **Restarts.** Every `install.sh` run on a host that names the relay
  restarts it, the host pull's among them, and a certificate change restarts
  the front; either drops the pairings in progress. A pause at
  [the traffic budget](#the-traffic-budget) stops it, and nothing starts it
  until the pause ends.
- **`verify.sh`.** Registers `alcove-verify-websocket` under a key of its
  own and runs `websocket-pair.py` through the front at the relay's name:
  the two sockets must pair and one message and the close must cross. Once
  they have, it runs `websocket-address-limit.py` through the front from
  two addresses, the one it connects from and `127.0.0.1`: 8 sockets from
  the first and one from the second must be upgraded, and a ninth from the
  first closed unanswered. The front's journal
  (`journalctl -u alcove-relay-front.service`) must then hold a refusal
  line naming a client address, written since the probe started, in one of
  ten reads a second apart, each bounded at 10 s. The run's key is revoked
  on exit.

## The traffic budget

`ALCOVE_RELAY_DAILY_BUDGET_GB` in `relay.env` is how many GB the host may send
in 24 hours before its relays pause. The broker, STUN, the registrar and the
front keep running, so exchanges that connect directly keep working. The
[shutoff alarms](#the-alarms), at 11 GB, stop the whole server. The project's
host uses 10 GB, $0.90. Unset, there is no budget.

- **What counts.** Everything the host sends on the interfaces that hold its
  default route, not the relays' traffic alone: without `verbose`, coturn's
  byte counts take in a session only once it finishes.
  `alcove-relay-budget.service` reads the kernel's counters
  every 2 seconds. It saves the count every 10 seconds, and a reboot forgets
  only what was sent since the last save.
- **The pause.** At the budget it stops the WebSocket relay and restarts coturn
  under `stun-only`, which answers STUN and ignores every TURN request.
  Relayed exchanges in progress are cut, and new ones that need a relay fail.
  The pause is the file `/var/lib/alcove-relay-budget/paused`, which
  `render-config.sh` and the WebSocket relay's unit both read, so a reboot,
  `install.sh` or the host pull leaves the relays paused.
- **The end.** The relays start again once the 24-hour count falls to half the
  budget. Traffic leaves the count 24 hours after it was sent, so a flood's
  pause lasts about a day. At 10 GB, half leaves room for one exchange of the
  largest size measured, 4.5 GB. A relay an operator disabled stays off.
- **If the WebSocket relay does not start again,** the service writes that to
  its journal and does not retry. `relay_budget.py status` still exits 0; the
  daily `verify.sh` fails. Start it by hand:
  `systemctl start alcove-relay-websocket.service`.
- **After changing the setting,** run `install.sh`. Raising the budget during a
  pause ends the pause only once the count is at half the new figure. Clearing
  the setting ends it at that run.
- **How far past it.** At the relays' own limits, 128 MB a second, 2 seconds is
  0.26 GB. With the restart, a 10 GB budget ends at about 10.5 GB, $0.94
  (arithmetic, not measured). A budget of 11 GB or more does not act before the
  shutoff alarms do. Those alarms read AWS's own count, and in the one run on the
  project's relay host this service's count was the lower of the two
  ([the record](../../docs/notes/standing-relay-record.md#the-traffic-budget)).
- **What it does not stop.** A flood of STUN requests, or of the front, the
  broker or the registrar, goes on through a pause and still reaches the
  shutoff alarms.
- **What users see in a pause.** An exchange that needs a relay fails until the
  pause ends. One that connects directly keeps working.
- **A lost count.** Where the count file is missing or damaged, the count starts
  at 0 and a pause ends. The shutoff alarms do not depend on it. A disk too full
  to create the pause file leaves the relays running, and the unit tries again
  until it can; the shutoff alarms still stop the server.
- **The unit** runs as root, because it stops and starts the relays through
  systemd, which is as much as root can do. It holds no capability and reads
  nothing a client sent. Its first run restarts coturn, so `install.sh` fails
  where the unit cannot. If the service stops, the relays stay as they are and
  the daily `verify.sh` fails.

[The playbook](PLAYBOOK.md#the-relays-paused-themselves) has what to do in a
pause, and how to end one early.

## Supervision and the container runtime

One service name, `alcove-relay.service`, whichever runtime the host carries:
the verification timer requires it by that name. Which file defines it is what `install.sh` decides, and it decides
once per host -- the runtime is recorded in `relay.env` and read back on every
later run, so a converge does not move a running relay from one supervisor to the
other.

| The host has | The unit | The supervisor |
| --- | --- | --- |
| podman | `alcove-relay.container`, at `/etc/containers/systemd/` | podman's systemd generator: daemonless, and systemd is the only supervisor |
| docker | `alcove-relay-docker.service`, installed as `/etc/systemd/system/alcove-relay.service` | systemd, over a foreground `docker run`; the unit `Requires=docker.service` |

**Amazon Linux 2023 is a docker host.** It publishes no `podman` package and
carries no EPEL, so `dnf install podman` fails there with no match, while `dnf
install docker` installs Docker Engine. That is measured on the arm64 AMI
[`aws/provision.md`](aws/provision.md) prescribes, and it is why the docker path
is a tracked unit rather than a documented equivalence. `install.sh` still
prefers podman wherever the distribution carries it.

**Under podman, a container's command line reaches the journal.** Each
container lifecycle event (create, start, died, remove, and the rest) is a
journal entry that journald stamps with podman's command line, and where
`containers.conf` sets `log_driver = "journald"`, Fedora's default, conmon sends
the container's output there too. Measured on Fedora 42: a key on a `podman
run` command line reached the journal on every run, and a credential on
`turnutils_uclient`'s did the same. Nothing here puts a key on a container's
command line -- `relay_table.py` runs no container:
`scripts/relay-exchange-keys.test.mjs` checks that its import statements name
exactly the modules it uses today, that it imports `os` only by that name and
takes no name from it with `from os import`, and that it holds no `getattr` on
`os`, `__import__`, or `importlib`, though not a name reached some other way
off `os` or code a string builds and `eval` runs -- and `verify.sh` passes
podman's global `--events-backend=none` to every `turnutils_uclient` run. A run
by hand whose command line or output carries a key or a credential takes the
same flags, `podman --events-backend=none run --log-driver=none ...`, which
were measured to leave none in the journal while the caller still reads the
output. docker journaled neither.

The two unit files carry the same image, the same read-only mounts, and the same
container flags. `alcove-relay-docker.service`'s header holds the
directive-to-flag mapping between them, and an edit to one is an edit to both.

Host networking is a requirement of the protocol rather than a convenience. TURN
hands out a relayed transport address, and bridge networking or published ports
rewrite the address the client is told to use; the relay range is also wide
enough that publishing it is not a port list.

## The daily schedule

Every daily job on the relay host runs between 08:00 and 11:00 UTC: 04:00 to
07:00 Eastern and 01:00 to 04:00 Pacific in daylight time, an hour earlier in
winter. The jobs run one after another, each from a fixed start and stopped at
its maximum run time:

| job | timer | start (UTC) | maximum | busy (UTC) | may restart |
| --- | --- | --- | --- | --- | --- |
| the relay's certificate renewal | `alcove-relay-cert.timer` | 08:00, plus up to 5 min | 10 min | 08:00 to 08:15 | `alcove-relay-front.service` and `alcove-relay-registrar.service`, each where it is running and started before the deployed certificate or key was written ([Certificates](#certificates)) |
| the broker's certificate renewal | `alcove-broker-cert.timer` | 08:15, plus up to 5 min | 10 min | 08:15 to 08:30 | `alcove-broker.service`, `alcove-broker-tls.service` and the timer, where their inputs changed ([`infra/broker/README.md`](../broker/README.md)) |
| the OS update | `alcove-relay-os-update.timer` | 08:30 | 60 min | 08:30 to 09:30 | `docker.service`, and with it `alcove-relay.service`, `alcove-relay-front.service` and `alcove-broker-tls.service`, where a package's update restarts it ([OS updates](#os-updates)) |
| the host pull | `alcove-host-pull.timer` | 09:30 | 60 min | 09:30 to 10:30 | `alcove-broker.service`, then what both install scripts restart, on a day `main` moved ([`infra/host-pull/README.md`](../host-pull/README.md)) |
| the verification | `alcove-relay-verify.timer` | 10:30 | 30 min | 10:30 to 11:00 | nothing |

- **The order.** The certificate renewals come first and the OS update before
  the host pull, whose unit is also ordered `After=` it. The verification runs
  last, after every job that can restart a service, so it checks what they
  left. After a hold that spans several start times, the jobs run in whatever
  order they get the lock, and the next day's verification checks the result.
  The lapse sweep, every ten minutes, keeps its own schedule and takes no
  lock: it restarts nothing.
- **The starts.** The two renewals keep up to 5 minutes of randomized delay,
  because Let's Encrypt asks clients to randomize their renewal time; every
  other job starts on the minute.
- **The maximums.** The pull's hour is the bound `pull.sh`'s own timeouts are
  sized to (its header). The OS update's hour is more than twice the 23-minute
  upgrade measured under [OS updates](#os-updates). The verification's 30
  minutes are a working value. `verify.sh`'s own time limits, were each reached,
  sum to about 25 minutes with every option on and two names for each service
  (`scripts/relay-verify-time.test.mjs`, which fails past the unit's maximum),
  and each service's [further name](#adding-a-name) adds a minute or less. The
  renewals' 10 minutes are a working value, not a measured one: neither
  `renew.sh` bounds its ACME client.
- **What counts as a refusal.** The verification asks the relay to reach two
  internal addresses, and passes each only where the client prints coturn's
  `error 403 (`. A run that sent fails, and output that shows neither is
  reported as unclear, which fails the verification too.
- **A host that was down** at a job's start runs the renewals and the
  verification when it boots, under the lock below; the OS update and the pull
  skip the day.

**The maintenance lock.** Each daily job's unit takes
`/run/alcove-maintenance/lock` in its own `ExecStart`, before the job acts, and
holds it until the job ends, so no two jobs, and no job and a host hand-off,
run at once. The lock file is in `/run/alcove-maintenance`, a directory only
root can enter (mode 0700, owned by root), so no account but root can open the
lock, and none can hold it. A file directly under `/run` would not do: `flock`
creates it readable by everyone, and any account can hold a lock on a file it
can read. The tmpfiles entry `infra/tmpfiles.d/alcove-maintenance.conf` makes the
directory at every boot, and each `install.sh` that installs a locked unit
(the relay's, the broker's and the host pull's) installs it as
`/etc/tmpfiles.d/alcove-maintenance.conf` and runs `systemd-tmpfiles --create`
on it, so the directory exists before any unit runs. Every unit's `ExecStart`
has the same shape:

    /usr/bin/flock -o -w 7200 /run/alcove-maintenance/lock /usr/bin/timeout -k 30 <maximum - 30> <command>

- **The wait.** A job waits up to two hours for the lock. When it is still held
  then, `flock` exits 1 without running the job and the unit fails, so a
  skipped renewal, update or verification shows as a failed unit
  (`systemctl --failed`), not as a success.
- **The maximum.** Holding the lock, `timeout` sends the job TERM 30 seconds
  before its maximum and KILL at it. `-o` keeps the job from inheriting the
  lock, so a process it leaves behind does not hold it.
- **The start timeout.** Each unit sets `TimeoutStartSec=infinity`: the wait and
  `timeout` already bound the run, and a finite start timeout would have to
  cover both.
- **By hand.** To run a command under the lock, as root:
  `flock /run/alcove-maintenance/lock <command>`. A daily job's unit started
  while the lock is held waits for it like a scheduled run, and fails the same
  way.

## Certificates

Let's Encrypt, on a systemd timer, driven through `lego` (default, v5 or
later -- `renew.sh` drives the v5 `run` flag shape, which a v4 binary
rejects) or `acme.sh`. `ALCOVE_RELAY_ACME_CHALLENGE` in `acme.env` names the
challenge:

- **`tls-alpn-01`**, which `certs/env.example` sets. The authority opens a
  TLS connection to each name on 443 offering ALPN `acme-tls/1`, and
  [the 443 front](#the-443-front) passes it to lego's listener on
  `127.0.0.1:444`, which listens only for the length of the run. The host
  holds no DNS credential, so whoever takes it over cannot repoint a name in
  the zone. Who can answer a validation for the host's names is whatever
  holds 443 (the front) or port 444, which is below 1024: root, the front
  (`alcove-relay-front`) and, under podman, coturn (`alcove-relay`), whose
  process holds `CAP_NET_BIND_SERVICE` there and not under docker. This takes
  the place of the trust DNS-01 puts in its credential's root-only file. Each name must resolve to this host
  with no proxy in front, since the authority validates at the name's address.
  lego only: `renew.sh` refuses it with acme.sh.
- **`dns-01`**, the default where the variable is unset, so an `acme.env`
  written before it existed renews as it did. The client writes a TXT record
  through the DNS provider, with the credential `acme.env` holds (**DNS-01**,
  below).

Neither is HTTP-01, which would need a second service on 80 whose only job
is to answer the challenge.

- **A first install.** The front starts only once a certificate exists, so
  `install.sh`'s first issuance has lego listen on 443 itself
  (`ALCOVE_RELAY_ACME_TLS_ADDRESS=:443`, which `renew.sh` reads). Every
  later run goes through the front.
- **The broker's name.** [`infra/broker`](../broker/README.md)'s `renew.sh`
  reads the same `acme.env` and under `tls-alpn-01` has lego listen on the
  same `127.0.0.1:444`, so the front passes its validation the same way.
  The two timers' runs take [the maintenance lock](#the-daily-schedule), so
  they never hold the port at once. A run by hand outside the lock while
  the other renews fails to listen; run it under the lock.

The certificate names the realm, and beside it each name in
`ALCOVE_RELAY_REGISTRAR_NAME`, `ALCOVE_RELAY_WEBSOCKET_NAME` and
`ALCOVE_RELAY_TURN_NAMES`, since the registrar presents the same certificate
under its own names and the front presents it under the WebSocket relay's.
`renew.sh` reissues a certificate that lacks one of them on its next run, due or
not, unless the entry is not a DNS name ([Adding a name](#adding-a-name)).
`ALCOVE_RELAY_RENEW_FORCE=1 /opt/alcove-relay/certs/renew.sh` reissues one that
has them all, by widening lego's window to 365 days or passing acme.sh `--force`. Each forced renewal
counts against Let's Encrypt's limit of five duplicate certificates a week.

### Adding a name

Each service here, and [the broker](../broker/README.md#adding-a-name), answers
at more than one name, so a host can move to a new one while the clients that
hold the old one keep working. The realm stays one name and does not change: a
registered key belongs to it, and coturn names it to every client, whichever
name the client dialed. A credential does not depend on the dialed name either.
Measured 2026-12-26 with coturn 4.19.2 behind this front, the same username and
password allocated at the realm's name and at a further one.

1. **Create the DNS record.** An A record for the new name with this host's
   address, DNS-only, with no proxy in front. Go on once it resolves
   (`dig +short <new name>`), since the authority validates the name there. A
   CAA record on the new name's domain, if there is one, must allow
   `letsencrypt.org`.
2. **Add it to the list** in `/etc/alcove-relay/relay.env`, after the names
   already there. The lists are quoted, with spaces or line breaks between the
   names:

   ```sh
   ALCOVE_RELAY_TURN_NAMES="turn.example.net"
   ALCOVE_RELAY_REGISTRAR_NAME="registrar.example.org registrar.example.net"
   ALCOVE_RELAY_WEBSOCKET_NAME="relay.example.org relay.example.net"
   ALCOVE_RELAY_FRONT_ROUTES="signal.example.org,signal.example.net=8443"
   ```

   `ALCOVE_RELAY_TURN_NAMES` holds only the relay's names beside the realm. A
   routed service's names share one `name,name=port` entry, with commas and no
   spaces; the service has its own list too, `ALCOVE_BROKER_NAME` for the broker.
3. **Renew, then install**, as root. The renewal needs no force, and reaches
   the authority before the front routes the name:

   ```sh
   flock /run/alcove-maintenance/lock /opt/alcove-relay/certs/renew.sh
   flock /run/alcove-maintenance/lock /opt/alcove-broker/src/infra/relay/install.sh
   ```

   Both restart services, which cuts the connections through them. For a routed
   service's new name, renew that service's own certificate between the two, as
   [the broker's steps](../broker/README.md#adding-a-name) do: `install.sh` ends
   with `verify.sh`, which checks the certificate at every routed name. On a host
   installed from a checkout, `install.sh` is that checkout's.
4. **Check** with `/opt/alcove-relay/verify.sh`. It connects to each name in
   `ALCOVE_RELAY_TURN_NAMES`, and to each name after the first of the registrar,
   the WebSocket relay and a route, at the address its own DNS record gives, and
   to the first of each at the realm's address. `install.sh`'s own run connects
   to every name at this host.

**A name that fails to issue.** The authority issues for every name in one order
or for none. When the new name fails, `renew.sh` renews the names the stored
certificate has, if it is due, deploys it, and then fails naming each name the
certificate lacks. So the services keep a current certificate, and
`alcove-relay-cert.service` stays failed until the name issues or is out of
`relay.env`. Under DNS-01, a name issues only where the provider credential in
`acme.env` covers its zone. Of two names added at once, one that fails keeps the
other off the certificate. `verify.sh` fails too, and with it `install.sh` and
the host pull.

**An entry that is not a DNS name**, such as two names joined by a comma or a
name with letters outside a-z, is left out of the order. `renew.sh` renews and
deploys for the others, and then fails naming the entry. The authority can issue
for such an entry under another spelling, which `renew.sh` would not find on the
certificate, so each daily run would issue again, past the limit of five
duplicate certificates a week. The realm and the first name in
`ALCOVE_BROKER_NAME` are the exception: where either is not a DNS name,
`renew.sh` stops before it orders, and nothing renews.

**Taking a name out.** lego keeps every name the stored certificate has when it
renews, listed or not (measured 2026-12-26, v5.4.1). Removing a name from the
list stops its route, but it stays on the certificate, and each renewal still
validates it: leave its DNS record in place. A run of lego with
`--force-cert-domains` reissued for the listed names alone; `renew.sh` does not
pass it.

**The production host renews by TLS-ALPN-01.** Its `acme.env` sets
`ALCOVE_RELAY_ACME_CHALLENGE=tls-alpn-01` and holds no DNS provider or
credential, and no DNS token for the relay exists. On 2026-12-21 a forced
issuance of all four names (the realm, the registrar's, the WebSocket
relay's and the broker's) against Let's Encrypt's staging directory passed
through the front, both renewals ran, and the host's Cloudflare token was
deleted. The first production issuance by TLS-ALPN-01 is each timer's next
renewal.

**Proving a host before it renews by TLS-ALPN-01.** Install a commit whose
front passes the validation (the `$alcove_acme_or_hop` map in
`/etc/alcove-relay/front.conf`), then prove every name the host renews with a
forced issuance against Let's Encrypt's staging directory, as root, under the
maintenance lock so neither timer holds the listener. Its account key and
certificate stay in a scratch directory, removed afterwards, so none of it
touches the host's certificates:

```sh
flock /run/alcove-maintenance/lock \
  lego run --accept-tos --email <contact> --tls --tls.address 127.0.0.1:444 \
    --server https://acme-staging-v02.api.letsencrypt.org/directory \
    --path /root/acme-staging-proof --domains <realm> --domains <registrar name> \
    --domains <WebSocket relay name> --domains <broker name>
rm -r /root/acme-staging-proof
```

Once it passes, set `ALCOVE_RELAY_ACME_CHALLENGE=tls-alpn-01` in `acme.env`,
delete its provider and credential lines, and revoke the DNS token at the
provider.

**DNS-01.** The provider is a variable, and the credential lives in
`/etc/alcove-relay/acme.env` at mode 600. `certs/env.example` has the
Cloudflare shape, commented out; another provider is that provider's
variables in the same file. A Cloudflare token that can edit the zone holding
the relay's names can also repoint every other name in it, since Cloudflare
scopes a DNS grant to a zone, not a record; prefer TLS-ALPN-01 wherever every
name can use it.

Two services read the certificate: [the 443 front](#the-443-front), which
terminates TLS for TURN and the WebSocket relay, and
[the registrar](#the-registrar). coturn and the WebSocket relay read none.

**The deploy hook gives the files to root.** The front's nginx master reads
the key as root with every capability dropped, so it can read only a key root
owns, and a front that cannot read it does not start. The registrar's unit
reads it through systemd, as root. `install.sh` converges the same ownership on
every run, certificate already present or not.

The hook **restarts** the front and the registrar rather than reloading them.
Whether a signal makes nginx re-read its certificate is a question nobody has
driven against the real front, so the hook does the thing that certainly
works. A restart of the front drops every connection through 443, TURN
allocations in flight among them, so the hook restarts a service only for
files written since it started, and the timer runs in
[the daily schedule](#the-daily-schedule) for the day there are any:

- **The files.** The hook writes the certificate and key only when one differs
  from the copy already in `/etc/alcove-relay/certs` in content or owner. On
  most days the ACME client renews nothing, and the files keep the time they
  were last written.
- **The restarts.** It restarts each of the two services that is running and
  started before either file was written. So a restart that was not made,
  because the run stopped first or systemd did not take the request, is made by
  the next run of the hook. The hook starts no service that is down. One that a
  failed restart left down is started again by its unit's `Restart=always`, and
  reads the files when it starts.
- **A failed restart.** When the front does not restart, the hook still
  restarts the registrar if it is due, then fails, and
  `alcove-relay-cert.service` with it. A registrar that does not restart is
  named in that unit's journal, and the run does not fail for it.

**A renewal that stops working** emails the owner. On a host that publishes to
CloudWatch, [an alarm](#the-alarms) fires once the certificate being served, the
relay's or the broker's, has under 21 days left. Both renewals start at 30
days, so by then about nine daily runs have failed, or a service did not take
the new certificate. What to do is in
[the playbook](PLAYBOOK.md#a-certificate-is-not-renewing). A host with no
`ALCOVE_RELAY_METRICS_REGION` sends no email: there, a failed renewal shows in
`systemctl --failed`, and `verify.sh` fails once the relay's certificate is
within 7 days of its expiry.

## OS updates

On Amazon Linux 2023, `install.sh` installs `alcove-relay-os-update.timer`,
which upgrades the host to the newest distribution release unattended. On any
other distribution it installs neither unit and says so; set up that
distribution's own automatic updates there.

**When.** Every day at 08:30 UTC, for at most an hour, after both certificate
renewals and before the host pull ([The daily schedule](#the-daily-schedule)),
so a package's restart does not land with a certificate's or an install's. A
host that is down at that time skips the day rather than updating at boot.

**What it updates.** It runs `dnf -y upgrade --releasever=latest`: every
installed package, to its version in the newest Amazon Linux 2023 release, so
the host stays on one published package set. Nothing outside dnf is touched:
the relay and front images are pinned in their Dockerfiles and move by
`install.sh`, and Node on a host that also runs the broker is the tarball under
`/usr/local/lib/nodejs` ([`infra/broker/README.md`](../broker/README.md)),
which dnf does not manage.

**The release.** Amazon Linux 2023 locks dnf to the release the host was
launched from, so a plain `dnf upgrade` reads only that release's
repository. The unit passes `--releasever=latest` to upgrade to the newest
release, which moves that lock forward, so `install.sh`'s `dnf install` calls
and any run by hand follow it. To see the repository the unit reads, run
`dnf -v --releasever=latest repolist` on the host and read each repository's
URL.

**What restarts.** The unit restarts no service by name and never reboots.

- A package's own install scripts may restart that package's service. Where a
  Docker update restarts `docker.service`, systemd restarts every unit that
  `Requires=` it with it: `alcove-relay.service`, `alcove-relay-front.service`,
  and on a host that also runs the broker, `alcove-broker-tls.service`. Those
  restarts drop the allocations and WebSockets in flight.
- A new kernel, and a new library under a process that is still running, take
  effect only at the next reboot or restart of that process.
  `dnf needs-restarting -r` says whether a reboot is pending; the reboot is the
  operator's to schedule.

**The verification.** The unit runs no verification of its own: the daily
verification runs after it and the host pull, at 10:30 UTC, and checks what
both left. A failed upgrade fails `alcove-relay-os-update.service`
(`journalctl -u alcove-relay-os-update.service`), and a relay it broke fails
`alcove-relay-verify.service`.

**The swapfile.** dnf needs more memory than the instance has: on the
project's host with only Amazon Linux 2023's zram swap, reading the newest
release's package metadata ran out of memory, and the out-of-memory killer
stopped the relay and the broker. So `install.sh`, on every distribution, adds
a disk swapfile before it installs anything:

- `/swapfile`, 2048 MB when `/` has at least 4096 MB free and 1024 MB when it
  has at least 2560 MB, leaving room for dnf's downloads. With less free, it
  adds none and warns, naming the free space; the daily upgrade on that host
  can run out of memory.
- Made with `fallocate`, or with `dd` where `swapon` refuses the fallocated
  file, at mode 600, enabled with `swapon -p 10`, and listed in `/etc/fstab` as
  `/swapfile none swap defaults,pri=10 0 0`. Priority 10 is below zram's 100,
  so zram fills first and the disk takes the overflow. `vm.swappiness` is left
  as the distribution sets it.
- Where `/swapfile` exists or `/etc/fstab` names it, `install.sh` adds
  nothing but a missing `/etc/fstab` line for a file that is in use as swap,
  and logs its `swapon --show` line, or warns when it is not in use.

**Measured.** On the project's host, with a 1024 MB swapfile, on
2026-10-13:

- The upgrade, run through `alcove-relay-os-update.service`, took 23 min 17 s
  of dnf for 92 package upgrades and a new kernel, with no out-of-memory kill
  and the verification passing after it. Swap in use peaked at 601 MB in total;
  over the run zram sat full at 411 MB and the swapfile reached 192 MB at its
  own peak. Sampled from outside, the relay refused one connection, at the
  Docker package's restart (What restarts, above).
- A dry run before it, reading the newest release's metadata, peaked higher:
  740 MB of swap in total, zram full and the swapfile reaching 328 MB. Some of
  the relay's answers from outside took 3 to 7 seconds; none failed.
- `systemctl show -p MemoryPeak` prints nothing on Amazon Linux 2023's
  systemd 252. To see what a run uses, read `memory.current` and
  `memory.swap.current` under
  `/sys/fs/cgroup/system.slice/alcove-relay-os-update.service/` while it runs;
  the measured upgrade peaked at 141 MB of memory and 285 MB of swap there.

## Monitoring

CloudWatch alarms email the owner when the relay's traffic, the account's
spend, the registrar's enrollments without a token, its refusals, or the
WebSocket relay's refusals at its caps rise past a threshold
derived below, when coturn has as many allocations open as it allows, when
the relays pause at [the traffic
budget](#the-traffic-budget) and when they start again, when the relay's or
the broker's certificate nears its expiry unrenewed, and when the publisher
of those counts stops publishing. The
relay's alarms and their topic are declared in
[`infra/relay-cloud`](../relay-cloud/README.md)'s `alarms.tf` and created by
its apply. The billing alarm and its topic are made by hand in the management
account ([aws/provision.md](aws/provision.md), Alarms).

### Publishing the registrar's counts

`aws/publish-metrics.sh`, run by `alcove-relay-metrics.timer`, reads the
counters file the registrar writes ([The registrar](#the-registrar), What it
counts), and the one the WebSocket relay writes
([The WebSocket relay](#the-websocket-relay), What it counts), and publishes
how much each count rose since its last publish, as a metric of the same
name in the namespace `Alcove/Relay`, with `aws cloudwatch put-metric-data`
under the instance role, in one call a run. The pause, the certificates'
days left, and the open allocations, below, are published in calls of their
own.

- **The WebSocket relay's file never stops a run.** A count that file
  lacks, or holds in a form other than a whole number, is not published, and
  the run writes a line naming the file and the count and publishes the
  rest; a file with no valid `started` publishes none of its counts. So a
  file an older relay wrote, holding fewer counts, holds up neither the
  registrar's counts nor its own others. A count that appears in it later,
  or that the publisher's record of the relay's counts lacks, is recorded
  that run and published from the next. Where the file is missing, the run
  writes a line only where `relay.env` sets `ALCOVE_RELAY_WEBSOCKET_NAME`.
  The registrar's file is read strictly: a missing, repeated or malformed
  count stops the run, naming the file and the count.

- **Where.** Only where `relay.env` sets `ALCOVE_RELAY_METRICS_REGION`;
  `install.sh` leaves the timer disabled elsewhere. The instance role needs
  `cloudwatch:PutMetricData` in the namespace `Alcove/Relay`
  ([aws/provision.md](aws/provision.md), The instance role).
- **When.** Every 5 minutes, except in hours 08 to 10 UTC, when the daily
  jobs run ([The daily schedule](#the-daily-schedule)): dnf alone ran this
  instance out of memory before it had disk swap. A rise in those hours is
  published by the 11:00 run, so that datapoint can hold three hours of
  counts, which [the enrollment alarm](#the-alarms) allows for.
- **No maintenance lock.** The publisher is not a daily job and restarts
  nothing, so it does not take [the maintenance
  lock](#the-daily-schedule); the timer keeps it out of the jobs' hours, and
  a run held behind a job would fail after two hours.
- **The pause.** `relays_paused` is 1 while the relays are paused at [the
  traffic budget](#the-traffic-budget) and 0 once they are not, published once
  at each change, in a call of its own. The budget's service starts the
  publisher at each change, in the jobs' hours too. Where that publish fails,
  the timer's next run repeats it; one that fails between 08:00 and 11:00 UTC
  waits until 11:00.
- **The open allocations.** `open_allocations` is how many allocations coturn
  has open, read from its metrics endpoint on loopback
  ([coturn's settings](#coturns-settings)), and published by each run that
  reads one or more. A relay that fills and empties between two runs is not
  seen. While `alcove-relay.service` is switched off on purpose, by the rule
  for a certificate's service below, it is not read. Where it cannot be read
  otherwise, the run writes a line, publishes the rest, and leaves the day's
  heartbeat to a run that can.
- **The certificates.** `relay_certificate_days_left` and
  `broker_certificate_days_left` are the whole days until the certificate
  expires, below 0 once it has, published once each UTC day by the first run
  that reads them.
  - **Read as served.** The run makes a TLS handshake on loopback: with the
    443 front and the registrar for the relay's certificate, taking the
    lesser, and with the broker's front on 8443. So the number falls whether
    the renewal failed or a service did not take the new certificate.
  - **A service switched off on purpose is not read:** one whose unit
    `systemctl is-enabled` reports `disabled` or `masked` and that is not
    running, with `systemctl is-active` reporting `inactive` or `failed`
    (`alcove-relay-front.service`, `alcove-relay-registrar.service`,
    `alcove-broker-tls.service`). So a host with no registrar token, or with
    [the playbook's response 5](PLAYBOOK.md#5-stop-the-relays-keep-the-coordination-service)
    in force, has the relay's read from the front alone. The heartbeat goes on
    where the registrar has run before and left its counters file; a host whose
    registrar never ran sends none (below). A unit stopped but not disabled is
    read, and so is one disabled but still running, and one `systemctl` gives
    no such answer for. A certificate that no service left on presents is not
    published, so its alarm keeps its last state.
  - **No broker.** Where `/etc/alcove-broker/broker.env` is missing or names
    no broker, only the relay's is read.
  - **One that cannot be read,** because its service is down for example,
    gets a line naming it, and that day's heartbeat waits for it. Each later
    run tries again. Meanwhile the lowest of the other readings of that
    certificate is published, once that day; it can be higher than what the
    unread service would have answered. The counts are published all the same.
- **The heartbeat.** The first run of each UTC day that reads the
  registrar's counters file and the open allocations, once that day's
  certificates are read, also publishes `publisher_heartbeat`, value 1, in
  the same call as any rise, so [an alarm](#the-alarms) can tell a publisher
  that fails from a quiet relay. A run that fails, finds no registrar
  counters file, or could not read a certificate or the open allocations sends
  none; all but the first still publish what they did read.
- **At install.** Where it enables the timer, `install.sh` first runs
  `publish-metrics.sh --heartbeat`, one test publish of a heartbeat, and stops
  naming the cause where there is no `aws` command or CloudWatch refuses it.
- **What it costs.** A run where no count rose and no allocation is open, past
  the day's first, reads a few small files and starts no `aws` process. A run
  that publishes starts one for each call, one after another,
  for a few seconds, niced, idle-class for I/O, and stopped after 2 minutes;
  its peak memory on the project's host is not yet measured.
- **What it keeps.** The registrar's counts it last published and the UTC
  day of the last heartbeat, in `/var/lib/alcove-relay-metrics/published`,
  the WebSocket relay's in `published-websocket` beside it, the last
  `relays_paused` in `published-relays-paused`, and the day each
  certificate's days left were last published, in full or without an unread
  service, in `published-certificates`.
  The first
  run that reads a counters file records its counts and publishes none of
  them; a changed `started` in a counters file counts that file's counts
  from 0; a failed publish keeps both old records, so the next run publishes
  the rise, and the heartbeat, again. A run writes one line to `journalctl
  -u alcove-relay-metrics.service` when it publishes, records the first
  counts, fails, finds no counters file, cannot read a certificate or the open
  allocations, or passes over a count of the WebSocket relay's file, and none on a run where nothing was published.

### The alarms

Each alarm notifies an SNS topic the owner's email subscribes to:
`alcove-relay-alarms` in the instance's region, and `alcove-billing-alarms`
in us-east-1, the one region AWS publishes billing metrics in. The relay root
declares every alarm below but the billing alarm, with its topic, and takes
the thresholds that depend on the account and the host from its variables
([infra/relay-cloud/README.md, Variables](../relay-cloud/README.md#variables)).
The billing alarm and `alcove-billing-alarms` are made by hand in the
management account. For every
alarm in the table but `alcove-relay-relays-paused` and the two certificate
alarms, missing data is not breaching: the publisher sends nothing on a quiet
run.

| alarm | metric, statistic and period | fires when it exceeds |
| --- | --- | --- |
| `alcove-account-estimated-charges`, us-east-1 | `AWS/Billing` `EstimatedCharges`, `Currency=USD`, maximum over 6 hours | the last full month's bill times 31, divided by that month's days |
| `alcove-relay-network-out` | `AWS/EC2` `NetworkOut` of the relay instance, sum over 1 hour | the largest hourly sum in the last full month |
| `alcove-relay-tokenless-enrollments` | `Alcove/Relay` `tokenless_enrollments`, sum over 6 hours | 30 times `ALCOVE_RELAY_TOTAL_QUOTA` |
| `alcove-relay-rate-limit-refusals`, `alcove-relay-client-cap-refusals`, `alcove-relay-tokenless-ceiling-refusals` | `Alcove/Relay` `rate_limit_refusals`, `client_cap_refusals` and `tokenless_ceiling_refusals` in turn, sum over 1 hour | 0 |
| `alcove-relay-busy-refusals` | `Alcove/Relay` `busy_refusals`, sum over 1 hour | 0 |
| `alcove-relay-websocket-pairing-cap-refusals`, `alcove-relay-websocket-upgrade-cap-refusals` | `Alcove/Relay` `websocket_pairing_cap_refusals` and `websocket_upgrade_cap_refusals` in turn, sum over 1 hour | 0 |
| `alcove-relay-full` | `Alcove/Relay` `open_allocations`, maximum over 10 minutes | fires at `ALCOVE_RELAY_TOTAL_QUOTA` |
| `alcove-relay-relays-paused`, which also notifies when it ends | `Alcove/Relay` `relays_paused`, maximum over 1 minute; missing data leaves the alarm as it was | 0 |
| `alcove-relay-certificate-expiry`, `alcove-relay-broker-certificate-expiry` | `Alcove/Relay` `relay_certificate_days_left` and `broker_certificate_days_left` in turn, minimum over 1 minute; missing data leaves the alarm as it was | fires below 21 |
| `alcove-relay-shutoff-day`, which also stops the server | `AWS/EC2` `NetworkOut` of the relay instance, sum over 1 day | 11,000,000,000 bytes |
| `alcove-relay-shutoff-hour`, which also stops the server | `AWS/EC2` `NetworkOut` of the relay instance, sum over 1 hour | 11,000,000,000 bytes |

`alcove-relay-publisher-heartbeat` watches the publisher itself:
`Alcove/Relay` `publisher_heartbeat`, sum over 1 day, firing when two
consecutive days hold no datapoint. For it alone, missing data is breaching.

How each threshold is derived:

- **Spend.** A month spending at the last full month's daily rate stays
  under it, even at 31 days. It fires only once this month's total passes a
  full 31-day month at that rate, so a month spending faster than the last
  trips it before the month ends, not early in it. The 6 hours
  are an arbitrary working value longer than the
  billing metric's update interval.
- **Traffic.** No hour of the last full month sent as many bytes. Read it
  from the instance's own `NetworkOut` history, at a 1-hour period.
- **Shutoff.** 11 GB is $0.99 of traffic at $0.09 a GB, the price of data out
  to the internet in us-west-2 (AWS's pricing API, 2026-12-20). It is about
  two and a half of the largest measured exchange, 4.5 GB
  ([webrtc-relay-deployment.md](../../docs/notes/webrtc-relay-deployment.md)).
  The one-hour alarm has the same amount. It is there for a server started
  from the AWS console while the one-day alarm is still in ALARM. It can also
  stop a server `turn-on.sh` started, sooner than the one-day alarm would,
  because it counts what the server sent in the hour before.
- **Relay full.** At `ALCOVE_RELAY_TOTAL_QUOTA` open allocations coturn refuses
  every new one, and it logs no such refusal, so the count is the one sign.
  Two allocations to an exchange, 20 relayed exchanges at once reach the
  default 40, each lingering up to 10 minutes after its client goes, so
  ordinary use can fire it. The quota bounds how many are open, not how long
  one is held. The period is two of the publisher's intervals, so one late
  run does not return the alarm to OK. The publisher does not run from 08:00
  to 11:00 UTC, so a relay still full then sends a second email after 11:00.
  Change the threshold with the quota.
- **Relays paused.** The metric is 1 or 0, so above 0 is a pause. The
  publisher sends one datapoint at each change, so missing data has to leave
  the alarm as it was, and the 0 at the end returns it to OK, which sends the
  second notice. A host replaced during a pause never sends that 0:
  [the playbook](PLAYBOOK.md#by-alarm) has the command that does.
- **Certificates.** Both renewals run daily and start 30 days before expiry
  (`RENEW_DAYS` in `certs/renew.sh`, `ALCOVE_BROKER_RENEW_DAYS` in the
  broker's), so a certificate still served with under 21 days left has missed
  about nine renewals in a row. One or two failures, such as an outage at the
  authority, send nothing, and the owner has about three weeks to act. 21 is
  an arbitrary working value between the two. A failed renewal unit has no
  alarm of its own, since the days left show it in time.
  - **One email.** The alarm sends one email as it fires, and no other while
    the days run down. It returns to OK at the next day's reading.
  - **Missing data** leaves it as it was, because the publisher sends one
    datapoint a day. A publisher that stops, or cannot read a certificate,
    sends no heartbeat, so the heartbeat alarm below fires instead.
- **Enrollments.** At `ALCOVE_RELAY_TOTAL_QUOTA` allocations, two to an
  exchange, each held about 600 s, the relay at full use starts
  `ALCOVE_RELAY_TOTAL_QUOTA` x 3 exchanges an hour, each enrolled once
  ([RELAY_REGISTRAR.md, Enrollment without a token](../../docs/spec/RELAY_REGISTRAR.md#enrollment-without-a-token),
  The ceiling). More enrollments than that are more exchanges than the relay
  could carry if every one relayed. A 6-hour sum holds at most 6 hours of
  enrollments plus the longest gap between the publisher's runs, 07:55 to
  11:00 UTC (3 hours 5 minutes), which the 11:00 run publishes as one
  datapoint: under 9 hours 5 minutes in all, which is under 10 hours. So the
  threshold is 10 hours at full use, 30 times the quota, and ordinary
  enrollments in the jobs' hours do not trip it at 11:00. The cost is slower
  detection: an hourly sum would fire within the hour enrollments pass full
  use, while this one fires up to 6 hours later, and only once they average
  five thirds of full use over the 6 hours. Change the threshold with the
  quota.
- **Heartbeat.** A working publisher puts one heartbeat in each UTC day,
  whatever the relay's traffic, at the day's first run, normally 00:00 UTC,
  or 11:00 or later where the runs before the skipped hours failed or could
  not read a certificate or the open allocations. Two days
  rather than one, so the day in progress, before its first run, is not taken
  for a publisher that fails. It fires within about three days of the
  publisher's last success.
- **Refusals.** Each bound the registrar refuses at is sized to admit
  legitimate use ([RELAY_REGISTRAR.md, Enrollment without a token](../../docs/spec/RELAY_REGISTRAR.md#enrollment-without-a-token)),
  so a refusal is a client past it. A ceiling refusal also refuses
  every other new enrollment without a token. A busy refusal means 32
  connections were open at once. A run sends a few requests, each on a
  connection closed once answered, so legitimate use is not expected to
  reach that (an estimate, not measured); while it lasts, other clients are
  refused too.
- **WebSocket relay refusals.** A refusal at the pairing cap turned away a
  hello that would have started a pairing, and that party has no path
  through this relay; one at the cap on sockets awaiting a hello turned away
  an upgrade. The caps were set for the host's memory, not measured against
  use, and every rendezvous that lists the relay counts toward the pairing
  cap ([WEBSOCKET_RELAY.md, Quotas](../../docs/spec/WEBSOCKET_RELAY.md#quotas)),
  so a refusal is either use past a cap or a cap held, and either is the
  owner's to see.
- **Again after the default.** Where the month a baseline came from preceded
  the web app's default use of this relay, record both baselines again a
  month after that default reached production, since it changes the relay's
  normal traffic and spend.
- **The spend baseline.** November 2026, 7.91 USD, which gives a threshold of
  8.18 USD, rounded up to the cent, set on 2026-12-27. A month slightly
  dearer than November can exceed it and fire the alarm with nothing wrong.

#### Starting the server after a shutoff

A shutoff alarm stops the whole server, so no new web exchange can start until
the owner starts it again. Start it with `turn-on.sh`, not from the AWS
console:

```sh
export AWS_PROFILE=<member-account profile> AWS_REGION=us-west-2
infra/relay/aws/turn-on.sh
```

It needs the AWS CLI and `jq`. It prints what the last day's traffic cost and
what this start allows, and asks before it changes anything.

- **Why not the console.** An alarm acts only as it enters ALARM, and the
  one-day alarm stays in ALARM while the last day's traffic is over its
  threshold. It does not stop a server started in that time. The script raises
  the threshold to the last day's traffic plus the declared 11 GB, waits until
  the alarm reads OK, and only then starts the server.
- **What a restart can cost.** About $1 of traffic at first, and more as the
  old traffic ages out of the day, up to the raised threshold. After one
  shutoff and one restart, that is about $2 in the following day. Each further
  restart within the day raises the limit by about $1.
- **Less at first, within an hour.** Where the server sent traffic in the last
  hour and the one-hour alarm is not in ALARM, that alarm stops the server once
  the hour's total passes 11 GB. The script prints the smaller amount. Waiting
  until that traffic is over an hour old gives the full 11 GB.
- **The relays can start paused.** A pause at [the traffic
  budget](#the-traffic-budget) outlasts the stop, and ends once the last 24
  hours' count falls to half the budget. The rest of the server works.
- **Traffic past the threshold.** CloudWatch gets the instance's traffic every
  five minutes and evaluates the one-day alarm about every minute, so the
  server sends for some minutes more before it stops. That traffic is on top
  of the amounts above. Measured 2026-12-20 over a private network, two servers
  of this size sending at full speed sent 48 GB and 56 GB, $4.33 and $5.01 at
  $0.09 a GB, before the one-day alarm stopped them. With worse timing it could
  be about $18, by arithmetic. CloudWatch never gets a stopped server's last
  figures, so what the script prints can be too low. More, and what the relays'
  own limits allow: [PLAYBOOK.md, What it costs](PLAYBOOK.md#what-it-costs).
- **A day later,** run `infra/relay/aws/turn-on.sh --restore`, which puts the
  declared threshold back. It refuses while the last day's traffic is still
  over that threshold, since that would stop the server.
- **Until it is restored,** the weekly drift check of `infra/relay-cloud`
  fails, as the reminder. An apply of that root also puts the declared
  threshold back, and stops the server if the last day's traffic is over it.

### When an alarm fires

Open [the playbook](PLAYBOOK.md). It starts with
`aws/diagnose.sh`, and has what each alarm means, what to do
about it, and how to undo that. For a full relay, the response that frees it is
a restart of coturn ([Per-exchange keys](#per-exchange-keys), Revoking), which
[the playbook](PLAYBOOK.md#the-relay-is-full) gives with what to do before it.

## Portability

The core of this directory is cloud-neutral. Moving it to Azure, to another
provider, or on-prem changes six things and nothing else:

- **The external address.** `render-config.sh` calls whatever
  `ALCOVE_RELAY_EXTERNAL_IP_HELPER` names and requires only that it print
  `<public>/<private>` on one line. `aws/external-ip.sh` reads IMDSv2; another
  cloud is a sibling of that file, and a host with a static pair is two lines of
  `printf`.
- **The firewall.** Admit what
  [aws/provision.md, Ports](aws/provision.md#ports) admits and nothing more:
  TCP 443, UDP 3478 and the UDP relay range, plus TCP 8443, 22 and the
  registrar's own port only where the host uses them.
- **The addresses the new network serves from inside.** The `denied-peer-ip`
  list in `turnserver.conf.tmpl` does not include a provider's own service
  address outside the private and link-local ranges, or a shared range such as
  100.64.0.0/10. Add a line for each that applies, in the form
  `denied-peer-ip=100.64.0.0-100.127.255.255`.
- **The DNS-01 provider**, where a host renews by DNS-01. Two variables in
  `acme.env`.
- **OS updates.** [The update unit](#os-updates) is
  installed only on Amazon Linux 2023; elsewhere the distribution's own
  automatic updates take its place.
- **Monitoring.** [The counts publisher](#monitoring) calls CloudWatch, and
  runs only where `ALCOVE_RELAY_METRICS_REGION` is set; elsewhere leave it
  unset and read the counters file with that provider's own tooling.
  [The traffic budget](#the-traffic-budget) needs no cloud service; without
  the publisher, a pause shows only in the journal and in `verify.sh`.

The image, the rest of the configuration, the units, the credential model, and
the verification are the same everywhere. Neither `install.sh`'s `dnf` lines nor
the `aws/` directory is reached by anything else here, but for the publisher's
timer, which stays disabled without that setting; on a distribution without
`dnf`, install podman or docker with that distribution's own package manager and
`install.sh` uses what it finds.

## What is not tracked

The tooling is here; nothing that carries a secret, identifies an account, or is
a rendered artifact is. Each path is ignored by this directory's `.gitignore`,
and every script refuses to run rather than defaulting to a value it was not
given.

| path | what goes there |
| --- | --- |
| `/etc/alcove-relay/static-auth-secret` | Optional. The static secret `mint-credential.sh` signs under, mode 600. It never appears on a unit's `ExecStart` line, in a tracked file, or in the journal |
| `/etc/alcove-relay/registrar-token` | Optional. The relay-owner token, mode 600, which enrolls an exchange at the registrar and is the operator's recovery route there; the registrar runs only where it exists |
| `/etc/alcove-relay/turnserver.conf` | The rendered configuration, mode 600, because it can hold that secret. Rendered from the tracked template on every start |
| `/var/lib/alcove-relay/turndb` | The secrets table and the exchange mapping beside it, owned by the container's uid, in a mode-700 directory of that account's |
| `/etc/alcove-relay/certs/` | The certificate and private key the ACME hook deploys. The key is mode 600 and owned by root |
| `/etc/alcove-relay/relay.env` | The realm, the port range, the quotas, and the external-address helper. Copy [`relay.env.example`](relay.env.example) |
| `/etc/alcove-relay/acme.env` | The ACME contact, client and challenge, and under DNS-01 the provider and its credential ([Certificates](#certificates)). Copy [`certs/env.example`](certs/env.example) |
| `aws/env` | The AWS profile and region the demo box's scripts use. Copy [`aws/env.example`](aws/env.example) |

Not to be confused with [`hosted/`](../hosted/README.md), the OpenTofu root
for the project's hosted web application environments.

---
title: "WebRTC Relay and Deployment Shape"
---

# The WebRTC relay, and the shape that deploys it

_Status: measured, with a recommendation and a proposed epic, and the
recommendation is now deployed and verified -- a relayed exchange has been driven
against the standing relay it recommended. This note stays the measurement
record. It records what TURN over TLS on 443 carried on two restrictive network
classes, what a per-exchange provisioned deployment costs and leaves behind, how
a self-hosted relay compares with a managed one, which shape the evidence
favours, and what the standing deployment of that shape then carried. Nothing
here is normative: the transport's ICE rules are in
[WEBRTC_TRANSPORT.md](../spec/WEBRTC_TRANSPORT.md#ice), the confidentiality
argument in
[CHANNEL_SECURITY.md](../spec/CHANNEL_SECURITY.md#which-channels-request-it),
and the posture in
[SECURITY_DESIGN.md](../SECURITY_DESIGN.md#channel-security). See
[docs/notes/README.md](README.md)._

## What was measured, and on what

Two substrates, because the first host to hold the measurement had no cloud
credentials.

- **A local Docker substitute**, for the first question only. coturn serving
  TURNS on 443/tcp, an nginx TLS front over this repository's own web-app image
  with the broker at `/api`, a TLS-terminating inspecting proxy for the second
  class, and both parties in this repository's own container image. Network
  classes were applied with `iptables` inside the restricted party's container,
  where a cloud network ACL would sit.
- **AWS**, for the second and third questions, and for a re-measurement of the
  first over a real internet path: two instances (the owner's ceiling), a
  restricted subnet whose network ACL denies UDP outright, a services subnet
  holding coturn, the web app with its broker, and the inspecting proxy, a
  publicly resolvable name per service, and a real certificate from a public
  authority.

**What the substitute cannot show, said plainly.** No field round-trip times, no
real NAT, no public certificate authority, no cost, and no address a party
outside the host can reach. The last of those turned out to matter: the
substitute's negative result for a CLI-to-browser exchange did not survive the
move to a real network, and the revision is recorded below rather than smoothed
over.

## Question 1: does TURN over TLS on 443 carry a restrictive network

Relay is forced by network shape in every row, because no configuration
forces it: a relay is the fallback for a run whose direct path fails.

Two classes, as scoped: **class A**, UDP blocked outright; **class B**, TCP/443
only, through an inspecting proxy.

### On the local substitute

| class | pair | completed | selected pair |
| --- | --- | --- | --- |
| A | CLI to CLI | yes, 3 of 3 | local `relay` over TURNS (TLS 1.3), remote `host` |
| A | CLI to browser | no; ICE never completes, the CLI exits at its 30 s channel budget | none |
| A | CLI to browser, CLI unrestricted (control) | yes | `host` to `host` and `srflx` |
| B, proxy CA untrusted on the CLI host | CLI to CLI | no; the run dies at the intercepted signaling WebSocket in 0.3 s | none gathered |
| B, proxy CA trusted on the CLI host | CLI to CLI | yes | local `relay` allocated through the proxy, remote `host` |

Three independent witnesses agree the class-A exchange was relayed: coturn's
per-session relayed byte counts, the restricted party's own socket table (only
the TURN host and the broker, both on 443), and a throwaway `getStats()`
instrument whose nominated pair is `relay` to `host` with all three
host-involving pairs failed. Both parties resolved the correct intersection.

Two consequences the substitute determined on its own merits. **werift verifies
the TURN server's certificate**: with the interception CA untrusted it gathers no
relay candidate at all, so TURNS through an inspecting proxy requires that CA on
the CLI host. And **an interception point at the relay reads the STUN and TURN
envelope only**, about 13 KB up and 11.5 KB down, while the linkage still
resolves correctly.

### Re-measured over a real internet path

The same exchange, restricted CLI on one instance and partner on another host,
through coturn on a public address with a public certificate.

| class | relay | completed exchanges | interrupted on purpose | rendezvous to data channel |
| --- | --- | --- | --- | --- |
| A | self-hosted coturn | 7 | 0 | 8.49 to 8.69 s |
| B | self-hosted coturn | 3 | 2 | 8.24 to 8.84 s |
| A | managed vendor | 1 | 0 | 15.27 s |
| B | managed vendor | 1 | 0 | 14.33 s |

Class A is a network ACL denying UDP in both directions and admitting TCP/443 to
the service addresses. Class B is the same ACL plus a route sending the services
subnet through the proxy's interface; the interception is confirmed per class
switch by reading the issuer of the certificate the restricted box is served,
which is the public authority under class A and the proxy's own CA under class
B. On class B the proxy read 13.2 KB up and 11.7 KB down of relay traffic in the
clear and the linkage still came out correct, which reproduces the substitute's
result on a real path.

### The consequence

**TURNS on 443 carried a real exchange for a CLI party on both classes**,
including through TLS interception once the proxy's CA was trusted on the CLI
host. On that evidence a DTLS-terminating WebSocket relay is not needed for the
CLI half: no network measured here forced one. Whether such a relay is built
anyway, and the application-layer wrap it would require, is a direction this
measurement does not decide; it removes the forcing case, not the option.

### The browser qualification, revised

The substitute measured a CLI-to-browser exchange failing on both classes, and
attributed it to the browser's offer: an mDNS-obscured host candidate that
werift does not resolve, plus a server-reflexive UDP address unreachable from a
UDP-blocked party, with no third option because the web client configures a
fixed STUN pair and no TURN entry. Three controls excluded the harness.

**On AWS the same attempt completed.** A restricted CLI on class A accepted a
browser party's invitation and the browser reported the exchange complete with
two matched records. The browser's selected pair was its own server-reflexive
UDP candidate to the CLI's relay candidate on the public coturn, nominated and
carrying about 11.8 KB each way; coturn logged the allocation over TLS 1.3 on
443 and a channel binding to the browser's reflexive address.

So the substitute's failure was a property of the substitute: its relay's
address was not reachable from the browser. The finding that survives is
narrower and still real.

- A browser with no TURN entry **can** reach a CLI party whose relay address is
  publicly reachable, because the browser sends UDP to the relayed transport
  address and the CLI never needs a candidate of the browser's.
- That path costs the browser outbound UDP to an arbitrary high port. A browser
  on a network of either class measured here has no candidate the CLI can use
  and no relay of its own, so **a browser-side TURN entry is still required
  before any restrictive-network claim about CLI-to-web is complete**. What is
  not yet measured is the case with the restriction on the browser's side.

_Superseded: the web app has a browser-side TURN entry, each exchange's TURN
server urls ([WEB_APP.md](../WEB_APP.md#connection-settings)). This record
proposed it as a scope call, since the web client's ICE list has disclosure
consequences of its own._

## Question 2: what "exchange-provisioned" means

Two shapes, both stood up on the account. Six ephemeral cycles, then one shared
box carrying seven exchanges.

| shape | provisioned | to first frame | cost per exchange | cycles | orphans after the last cycle | the interrupted cycle |
| --- | --- | --- | --- | --- | --- | --- |
| ephemeral, per exchange | one services instance, two elastic addresses, a second network interface, one security group, one TURN secret, one certificate, two DNS records | 94 s, over a 94 to 129 s range | about $0.002 per cycle | 6 | zero of every type | left nothing: zero of every type after its teardown |
| shared, per-exchange credentials | the same box, stood up once; per exchange only a freshly minted time-limited TURN credential | 8.6 s, plus 12 s of amortised bring-up | about $0.0001 | 7 exchanges on one box | no services instance and no addresses after teardown | one exchange interrupted mid-channel; the box carried the next one unchanged |

**Cost is computed, not measured.** Cost Explorer returned $0 with no
per-service grouping for the run's day and marked the figure estimated, which is
its published lag rather than the run's spend, and the account's month-to-date
read $0 in the closing inventory. Every figure above is arithmetic over
published on-demand rates this credential could not confirm through the pricing
API. Behind them: a services box at $0.0084/hour, a restricted box at
$0.0042/hour, a public address at $0.005/hour whether attached
or not, and a gp3 volume at $0.08/GiB-month. The ephemeral figure assumes the
measured cycle length of about five and a half minutes end to end, first API
call to post-teardown sweep, and counts the services instance, its two elastic
addresses, and its root volume; the shared figure assumes the box's 87 s
bring-up divided across the seven exchanges it carried plus each exchange's own
8.6 s.

The per-exchange arithmetic flatters the shared shape: a shared box is paid for
while it idles. At the same rates a services box holding one elastic address
continuously is about $9.80 a month whether it carries one exchange or a
thousand, and that, not the per-exchange cent, is the figure a deployment
decision turns on.

### Provisioning, phase by phase

Seconds. The last column is the CLI's own rendezvous-to-data-channel window,
read from the two log lines that bracket it.

| cycle | API create to running | running to SSH | SSH to TLS on both addresses | of which engine install | of which image load | rendezvous to data channel |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 19 | 23 | 46 | 13 | 11 | 8.559 |
| 2 | 19 | 21 | 46 | 13 | 11 | 8.587 |
| 3 | 19 | 22 | 79 | 51 | 11 | 8.521 |
| 4 | 20 | 22 | 46 | 14 | 12 | 8.697 |
| 5 | 22 | 26 | 51 | 13 | 12 | 8.493 |
| 6 | 19 | 21 | 46 | 14 | 12 | 8.240 |
| shared | 19 | 20 | 48 | 14 | 11 | 8.592 |

**Image delivery is what fills the dominant phase.** Bringing the services up
takes about twice as long as launching the instance, and installing the
container engine plus loading the image from an attached volume is 24 to 26 s of
that 46 s, roughly 30 percent of a whole 86 s bring-up, and 62 s of the one
120 s outlier where the package install ran long. That phase is an artifact of
the measurement's constraints, not of the shape: the credential could neither
bake a machine image nor pull from a registry. **A real deployment replaces it
with a baked image or a registry pull and pays neither the volume nor the
load**, which would take the ephemeral bring-up from about 90 s toward about
60 s. It does not remove the instance-launch and SSH-readiness phases, which are
40 s together and are the floor a per-exchange instance cannot go below.

### Three findings about the ephemeral shape

1. **A per-exchange DNS name runs against the partner's negative cache.** The
   zone used here answers with a 1800 s negative-cache TTL, so a name minted for
   one exchange can be shadowed by a stale non-existence answer at a partner's
   resolver for half an hour after it is created. The run did not have to
   observe this, because it reused one fixed name per service, re-pointed each
   cycle at a 60 s record TTL, and pinned the partner to the addresses the cycle
   had allocated. That mitigation is exactly what a real deployment cannot do:
   it has no channel to hand a partner an address out of band. A per-exchange
   name is therefore not a free naming choice, and a stable name with a
   rewritten address is the shape that works.
2. **A certificate cannot be minted per exchange from a public authority.** The
   run issued one certificate covering both service names and reused it across
   every cycle, because the authority used caps duplicate certificates at five a
   week and a sixth cycle would have failed. The ephemeral shape therefore
   already had to cache a long-lived credential across exchanges, which is a
   finding about the shape rather than an implementation detail. A per-exchange
   certificate needs a private authority whose root the partner already trusts,
   or a wildcard, or a name that does not change.
3. **Teardown of the per-exchange resources was clean; teardown of the
   surrounding fixture was not.** All seven cycles left zero instances, volumes,
   addresses, network interfaces, security groups, DNS records, and local
   certificates, including the cycle interrupted by killing the restricted party
   while its data channel was open. The one-time network fixture underneath them
   is where teardown needed a retry: a subnet, a route table, and the VPC did not
   delete on the first sweep, were reported loudly with their ids retained, and
   deleted on a second run. None of the three bills. The account's final
   inventory is byte-identical to the pre-run baseline.

## Question 3: self-hosted or managed

| option | class A | class B | setup | cost | credential and expiry |
| --- | --- | --- | --- | --- | --- |
| coturn on EC2 | carried | carried | one instance, one config file, one certificate, colocated with the broker | about $0.002 per ephemeral cycle, or about $9.80 a month held continuously, plus each address while unattached | REST-style: username is a Unix expiry joined to a fixed name, password is the base64 HMAC-SHA1 of that username under a static secret, minted per exchange with a one-hour expiry; the static secret itself minted per cycle |
| coturn on Fargate | not measured | not measured | not measured | not measured | not measured |
| a managed vendor's TURN service | carried | carried, with the limit below | a zone, a key, and one API call per exchange; no server to run | not on this account's bill; the vendor's own charge was not measured | one POST per exchange with a requested lifetime, returning a username and password valid for 600 s |

Fargate was never reachable: the credential the run used is denied the container
service outright, so the row is unmeasured rather than negative.

**Two operational catches, both predicted and both confirmed.**

The first is the credential path. No configuration field names an
ICE-provisioning endpoint returning time-limited STUN and TURN credentials
([EXCHANGE_REFERENCE.md](../EXCHANGE_REFERENCE.md#connectionturn)). So the
managed credential had to be minted out of band, per exchange, and written into
a static `turn` entry before the exchange started. That is the whole
awkwardness, and it is what prices wiring the provisioning call: without it,
using a managed relay means a script that mints a credential and rewrites a
config file between every exchange. _Superseded: a `turn` entry can name a
provider, and a CLI run mints its credential
([RELAY_CREDENTIALS.md](../spec/RELAY_CREDENTIALS.md#provider-minted-credentials))._

The second is the port. The vendor's credential response advertises STUN and
TURN on 3478 and TURNS on 5349, and **does not list 443 at all**. Both classes
here were carried on `turns:...:443?transport=tcp`, which the vendor answers
even though it does not advertise it. A deployment that took the vendor's URL
list at face value would configure 5349 and be blocked by exactly the networks
the relay exists for. The port that works has to be chosen and re-checked,
because nothing in the vendor's own response asserts it.

**The posture.** A TURN relay forwards DTLS without terminating it, so a managed
relay sees addresses, timing, and volume, and never exchange data. That is the
statement in [SECURITY_DESIGN.md](../SECURITY_DESIGN.md#channel-security), and
this run measured it rather than assuming it: an interception point sitting on
the relay path read only the STUN and TURN envelope while the linkage resolved
correctly on both sides. The consequence for the deployment is that a managed
relay is an acceptable option and must not become the only one: **the shape must
let an operator point at a self-hosted relay instead**, which is what the
existing `turn` entry already allows and what the recommendation below keeps.

## The recommendation

**A shared, long-lived relay and coordination deployment with per-exchange
credentials, self-hosted coturn as the default and a managed vendor as a
supported alternative.**

The ephemeral shape works, and its failure mode is not the one that was
expected. Teardown is not the problem: seven cycles, two of them interrupted
mid-exchange, left nothing behind. The problem is that a per-exchange service
needs a per-exchange identity, and identity is the part that does not provision
in a minute. A name minted per exchange meets a half-hour negative cache at the
partner's resolver, and a certificate minted per exchange meets a public
authority's duplicate limit within a week of ordinary use. Both were worked
around here only by giving the partner its addresses out of band, which a real
deployment cannot do. Against that, the shape costs 90 to 130 seconds before the
first frame, against 9 seconds on a box that is already up, and buys an
isolation the DTLS layer already provides: the relay cannot read the exchange
whether it was created for this exchange or has been running for a year. The
shared shape's real cost is idle time, roughly ten dollars a month at the
smallest instance size, which is a price worth paying for two minutes of latency
and a solved naming problem.

Per-exchange credentials carry the isolation that matters. A TURN credential
minted per exchange with a short expiry, over a per-deployment static secret,
was measured on both classes. Its expiry bounds the window in which a leaked
credential can open an allocation, which coturn 4.19.1 refuses once the expiry
has passed; an allocation opened within that window lasts as long as its
holder refreshes it, within the relay's quotas ([Quotas against one
exchange](#quotas-against-one-exchange)), since coturn accepts the refreshes
under the expired credential ([RELAY_CREDENTIALS.md](../spec/RELAY_CREDENTIALS.md#relay-credential-derivation)).

Ephemeral provisioning stays worth revisiting for one case this run did not
need: a deployment that must hold no address between exchanges. If it is
revisited, the first thing to fix is image delivery, and the naming and
certificate findings above are its design constraints, not details.

### What the standing deployment carried

The recommended shape is built, and the standing relay
([standing-relay-delivery.md](standing-relay-delivery.md)) carries a relayed
exchange. A CLI party with all outbound and inbound UDP dropped -- only loopback
allowed, so its only possible transport is TURN over TLS on 443 -- completed a
mutually-authenticated exchange over ten matched records against it, under a
per-exchange HMAC-SHA1 credential on a one-hour expiry. Host conntrack witnessed
that party's entire data-channel traffic crossing the relay, about 29 KB up and
36 KB down on 443.

Two operational findings came out of the bring-up.

- **The relay's own logs did not witness the bytes.** No per-session
  relayed-byte summary appeared in coturn's container logs, only a connection
  reset on teardown, which is why the figures above come from host conntrack
  accounting. At the reference's log settings coturn writes no line for a
  successful allocation at all
  ([What the relay host keeps](#what-the-relay-host-keeps)). The accounting
  is a configuration setting, not a build option: the pinned image writes a
  byte count for each session under `verbose`
  ([Per-session byte accounting](#per-session-byte-accounting)).
- **One credential username across back-to-back exchanges exhausts the
  allocation quota.** coturn's per-username quota interacts with the roughly
  eight-minute allocation linger a relayed run leaves behind, so reusing a
  username across rapid consecutive exchanges gets new allocations rejected
  mid-stream. Minting a fresh per-exchange credential name, which
  `mint-credential.sh` already does, avoids it.

### Does the coordination server leave the web app's deployment

**Yes, under this recommendation, in principle and not yet as scheduled work.**
A shared relay deployment is a service that has to exist and be addressed
independently of the web app; once that service exists, the peer-coordination
broker belongs beside it rather than mounted inside the app the browser loads
its code from. The broker is already a workspace of its own with a standalone
entry point, so nothing has to be extracted for that to be possible.

The bring-up stood the broker up by deploying the web app's own image and using
its mounted signaling path. A later measurement exercised the standalone entry
point. On 2026-10-03 the broker workspace's standalone entry point ran on the
standing relay instance beside coturn under systemd, behind an nginx TLS front
at its own name on port 8443, because coturn listens on 443. A browser inviter
built with `VITE_SIGNALING_SERVER_URL`, a CLI-to-CLI exchange and an
invite/accept pair each completed one exchange through it, and that deployment
was removed.

**The standalone broker is deployed as a standing service.** On 2026-10-05/06
the same shape went back onto the relay instance to stay, and its URL, at the
standing name on 8443, is the one the web app's build names. Its units, the
front's configuration and the certificate renewal are tracked in
[infra/broker/](../../infra/broker/README.md). What that deployment measured:

- **Reach.** From an outside machine with certificate verification on,
  `/api/health` through the front answered `200`, a signaling WebSocket opened,
  and `/` answered `404`.
- **An exchange.** A CLI invite/accept pair completed one exchange through it.
  Both parties ran on one machine with the built-in STUN default, so the run
  says nothing about the relay path.
- **Renewal.** One forced renewal through the installed script changed the
  served certificate and restarted the front; a run through the renewal unit
  outside the window left the certificate and the front as they were.
- **Memory.** The deployment cost the instance about 50 MB of available memory
  and about 105 MB more swap in use. coturn did not restart and no process was
  OOM-killed. A few minutes after start the broker used 54 to 62 MB and the
  front 8 to 13 MB.
- **Unit exposure.** `systemd-analyze security` scored the broker's unit as
  first deployed 8.6, EXPOSED. On 2026-10-08 a sandboxing set applied as a
  drop-in scored 1.3, OK, with the broker answering `/api/health` and a CLI
  invite/accept exchange completing through the front; the tracked unit
  contains that set ([infra/broker/README.md, Exposure](../../infra/broker/README.md#exposure)).
  `MemoryDenyWriteExecute=yes` aborted node in V8, so it is left out. On
  2026-10-09 (systemd 252) the tracked unit, deployed, scored the same 1.3, OK,
  as `nobody`; the same sandbox under a dedicated system user, `alcove-broker`,
  scored 0.9, SAFE, with the broker answering `/api/health` and a WebSocket
  upgrade and no restarts, and the tracked unit runs as that user.
  `DynamicUser=yes` stopped npm starting without a home directory
  (`uv_os_homedir returned ENOENT`); with `HOME` and `RuntimeDirectory=` set it
  also scored 0.9, SAFE, but left its runtime directory behind owned by the
  released uid, so the static user was chosen. The unit then ran `npm start`,
  and stopping it left it `failed` (npm exits 143 on SIGTERM) until
  `SuccessExitStatus=143` was set; the built file exits 0 on SIGTERM, so the
  tracked unit does not set it.
- **Logging.** The front's access log records the request path without its
  query string from 2026-10-07 on
  ([SERVICE_FACT_SHEET.md](../SERVICE_FACT_SHEET.md#coordination-server)), and a test over the
  tracked configuration fails if it would log the query string again.

The deployment did not measure a renewal fired by the timer that changes the
certificate, a reboot, repeated crashes, sustained memory pressure, a
connection idle for ten minutes, a browser acceptor, a network admitting TCP to
443 only, or a scheduled liveness probe.

Two operational facts came with the 2026-10-03 run. The relay instance, at
the smallest size, carried coturn, the broker and nginx with no
headroom. A full-workspace `npm ci` on it OOM-killed coturn (restarted by systemd in about
8 s), so any install there must be scoped to the broker workspace or built
elsewhere.

The web app runs no broker and no other runtime service: the hosted app is a
static site with no server framework
([web-server-runtime-role.md](web-server-runtime-role.md)).

### One listener on 443

_Status: installed on the project's relay host and measured there on 2026-10-12, without a registrar and without a relayed exchange from a 443-only client. The TURN server that terminates TLS in the front (The client's address at coturn, below) and the registrar behind the front were measured there on 2026-12-25. A relayed exchange from a 443-only browser, and one from a 443-only CLI, completed on local containers on 2026-12-25, not on the project's host._

With coturn on 443, the registrar and the broker's front, each on a port of
its own, are out of reach of a network admitting outbound TCP to 443 only: the
2026-10-03 restricted CLI exited 73 on the registrar. The owner chose one
proxy on 443 (2026-10-04). The reference builds it as
[the 443 front](../../infra/relay/README.md#the-443-front): nginx's stream
module reads each connection's TLS server name and passes the connection,
unopened, to the registrar under a name of its own or a routed service such
as the broker's front; every other connection is TURN, whose TLS the front
terminates before it passes plain TURN to coturn on loopback.

The rule, and what was weighed:

- **First bytes.** A STUN header and a TLS record differ in their first byte,
  but the relay serves TURN over TLS only, so every connection on 443 starts
  with a TLS record and the test separates nothing here.
- **ALPN.** It would let the registrar keep the realm's name, but only if no
  TURN client offers `http/1.1` or `h2`, which is not measured for Chrome,
  Firefox or werift.
- **Server name, chosen.** A name per service, with coturn taking every
  connection no route claims, so a TURN client that sends the realm, another
  name or none still reaches coturn.
- **A second public address.** coturn on one address and the nginx front on
  the other, about $3.60 a month, with no proxy on the TURN path. It is the
  fallback if TURN clients fail through the front.

**The client's address at coturn.** The front puts a proxy between coturn
and the client. Passing TLS through to coturn's own TLS listener, coturn saw
`127.0.0.1` as every client's address and reported it to the client in
XOR-MAPPED-ADDRESS, on a Binding and on a successful Allocate (measured
through the front on the project's host, 2026-10-14). Firefox 157 rejected
that Allocate answer and gathered no relay candidate; Chrome ignored the
address and relayed. What was weighed:

- **A second public address** for coturn on 443, with no proxy on the TURN
  path: about $3.60 a month, the fallback named above.
- **nginx's transparent proxying** (`proxy_bind $remote_addr transparent`),
  which makes the client's address the source of the connection to coturn.
  It needs a network capability for nginx's workers and policy routing on
  the host (nginx's `proxy_bind` documentation; not driven here), against a
  front that drops every capability but three.
- **A PROXY header to coturn, chosen.** coturn 4.19.1, the release before the pinned 4.19.2, has
  `tcp-proxy-port`. Driven in Docker (2026-11-29), it took a PROXY v1 header
  on that port and used the header's source as the client's address, and
  refused a connection without one; but the port speaks plain TCP, not TLS,
  needs plain TCP enabled, and coturn's TLS listener stopped once it was set.
  So the front terminates TLS for TURN under the relay's certificate, in a
  server that takes the client's address from the header the server on 443
  sent (nginx's stream realip module) and sends coturn a header of its own
  naming it. coturn opens no TLS listener and holds no key, and the TLS
  floor is the front's to state.

**The client's address at the registrar.** Enrollment without a token is
bounded by a rate limit for each client address
([the registrar](../spec/RELAY_REGISTRAR.md#enrollment-without-a-token)),
so the registrar needs the address the front sees. What was weighed:

- **A limit in the front** (nginx's `limit_req`) is HTTP-level, and the
  front passes TLS through unopened, so it cannot read a request. A limit on
  connections per address would count TURN clients and every request alike.
- **A PROXY protocol header on the registrar's route only.** nginx's stream
  module sends the header for a whole server block, so one server on 443
  cannot send it to the registrar and not to coturn's TLS listener, which is
  not configured to read one.
- **nginx's `pass` directive**, which hands a connection to another of
  nginx's own listeners with its address, would let a second server send the
  header to the registrar alone. Whether it carries the bytes `ssl_preread`
  has already read is not measured here, since no nginx runs in the
  development container.
- **Two hops, chosen.** The server on 443 sends the header on every
  connection, to the registrar's loopback port, to the TURN server above,
  which reads it, or to a route hop on loopback that drops it before each
  routed service. Each piece is a directive nginx has long had
  (`proxy_protocol on`, `listen ... proxy_protocol`, `set_real_ip_from`),
  and `install.sh`'s `nginx -t` checks the configuration before it goes
  live. The cost is a second proxy hop on every TURN connection, each one
  counting four of `worker_connections` rather than two, and the TURN
  server's TLS sessions in the front's memory.

Measured on the project's relay host on 2026-10-12, with the front routing
`signal.data-bridge.org` to the broker's front on 8443 and every other
connection to coturn on `127.0.0.1:5349` (the host runs no registrar and no
registrar name is set):

- **Install.** One coturn restart; the front's image built and `nginx -t`
  passed before coturn's configuration changed; the front held 443 with no
  restart and dropped every capability but `NET_BIND_SERVICE`, `SETUID` and
  `SETGID`.
- **`verify.sh` through the front.** 13 checks passed, none failed: the TLS
  handshake and its issuer and validity, the front routing the broker's name to
  a certified service, a relay allocation, the refusals of internal addresses
  and of a TCP allocation, and the per-exchange key checks (an allocation for a
  registered key and for a hex key, refusals of an unregistered key, a 32-byte
  key and a revoked key). The registrar check was skipped.
- **Reach.** The realm's name and `signal.data-bridge.org` each presented their
  own certificate; no server name, and an ALPN offer of `http/1.1`, reached
  coturn; bytes that were not TLS were closed without an answer. The
  broker answered `/api/health` on 443 with 200 and a signaling WebSocket
  opened there.
- **TURN through the front.** A TURN allocation through the front succeeded
  with coturn seeing the client as `127.0.0.1`.
- **Memory.** The front's cgroup was 8.08 MB (1.3 MiB in `docker stats`);
  `free` reported 117 MB available after against 137 MB before, mostly page
  cache; swap used rose 12 MB; no out-of-memory kill. coturn's cgroup stayed at
  5.6 to 6.5 MB.
- **The error log.** Past start-up, five lines named a client's address, each
  `recv() failed (104: Connection reset by peer) while proxying and reading
  from upstream` with coturn's port as the upstream: coturn resetting
  connections whose credential or allocation it refused, and the probes that
  sent no server name, an ALPN offer or bytes that were not TLS.

Measured there on 2026-12-25, with the front's two hops:

- the registrar behind the front at a name of its own: `OPTIONS` calls and
  `verify.sh`'s registration by `PUT` were answered through the front;
- a STUN Binding through the TURN server: coturn answered with the client's
  own address;
- a routed service through the route hop: one address was held to 32
  connections to the broker;
- a relayed exchange between a web application browser limited to relay
  candidates and a CLI party: the browser reached the relay over TLS on 443,
  and neither party's network was limited to 443.

Not measured, and so owed before the front is called deployed:

- the client's own address in the answer to a TURN allocation through the
  TURN server;
- the registrar reading the client's address from the first hop's PROXY
  header;
- a relayed exchange through the front from a browser and from the CLI, each
  on a network admitting outbound TCP to 443 only, which needs a registrar to
  register the exchange's key. On local containers, with the repository's front
  and a registrar behind it, both completed over TURN over TLS, each with the
  other party on an open network (2026-12-25,
  [NETWORK_REQUIREMENTS.md](../NETWORK_REQUIREMENTS.md#behind-an-http-proxy-or-with-only-tcp-443-out)).

### The STUN listener on the private address

STUN over UDP needs coturn on the private address, since the front passes no
UDP. Four ways of putting it there were measured on 2026-12-25 on the pinned
coturn 4.19.2 image, with the front in front of it, with Docker on an arm64
Mac, not on the relay host. Every one answered a STUN Binding over UDP 3478,
and none listened on TCP 3478 or 3479.

| on the private address | TCP listener there | through the front | allocation over UDP 3478 |
| --- | --- | --- | --- |
| a second `listening-ip` | the proxy port, 5350, ten sockets | answered | accepted |
| a second `listening-ip`, with `no-tcp` | none | failed: `no-tcp` drops the loopback proxy listener too | accepted |
| `aux-server` | none | answered | accepted |
| a second coturn, STUN only | none | answered | not answered |

The template uses `aux-server`: one coturn, no TCP listener on the private
address, and allocation over UDP as with a second `listening-ip`. In the run
coturn had the template rendered by `render-config.sh` and the unit's container
flags, the front shared its network namespace, and both were on an internal
Docker network. With `aux-server`:

- coturn's TCP listeners were on loopback alone, on the proxy port, 5350, and
  the metrics endpoint's 9641. Its UDP listeners were on port 3478 of loopback
  and of the private address, and it opened nothing on 3479.
- A Binding over UDP 3478, a Binding and an allocation through the front, and
  an allocation over UDP 3478 with a valid credential were answered. A wrong
  credential through the front got error 401.
- Under `stun-only`, the pause at the traffic budget, both Bindings were
  answered and no allocation was made.
- coturn took `no-software-attribute` with no warning, and wrote no log line
  for a Binding it answered over UDP.

### The WebSocket relay's unit

`alcove-relay-websocket.service` runs the relay as one process, `node` on the
built file `services/websocket-relay.mjs` ([`infra/relay/README.md`, The
WebSocket relay](../../infra/relay/README.md#the-websocket-relay)), and
`alcove-broker.service` runs the broker the same way. Memory on the project's
host is one reason. Idle resident memory, summed over each form's processes,
one start of each in the development container on 2026-12-23 (arm64, Node
26.13.0), read 6 s after the start:

| service | form | processes | resident |
| --- | --- | --- | --- |
| WebSocket relay | the built file | 1 | 66 MB |
| WebSocket relay | `node --import tsx` on its source | 2 | 113 MB |
| broker | the built file | 1 | 66 MB |
| broker | `node --import tsx` on its source | 2 | 114 MB |
| broker | `npm start` | 4 | 206 MB |

The sum counts a page two processes share twice.

The relay unit's `MemoryMax=129M` dates from the `node --import tsx` form. That
form's resident set peaked at about 81 MB on the project's host, through
`verify.sh` on 2026-10-19, and its cgroup at about 94 MiB. The built file has
not been measured there.

## The proposed epic

**A proposal for the owner to ratify.** Nothing in this section is filed,
scoped, or scheduled by this record.

`Done is: an alcove exchange reaches its peer-coordination and relay endpoints at a deployment separate from the web app's, with credentials minted per exchange, and a CLI party on a UDP-blocked network completes an exchange with a browser party through it.`

Candidate members, by title:

- **Encrypt the web PeerJS path once web has an authenticated handshake.** The
  measurement removes the forcing case rather than the item: no class measured
  here forced a DTLS-terminating relay for a CLI party, so the wrap is not on
  the critical path, and it stays scoped to whenever such a relay exists.
- **Evaluate replacing the vendored peerjs-server with a first-party two-peer
  rendezvous broker.** What the broker must be depends on where it is deployed,
  and this record answers that half: beside the relay, addressed independently
  of the web app.
- **Provision an ephemeral peer-coordination server per exchange.** Measured
  here rather than resolved on paper. The evidence recommends against it as the
  default and records the three findings any later attempt has to design around.
- **Drive a real TURN relay through the CLI WebRTC transport.** Discharged: the
  standing relay now carries a byte-witnessed relayed exchange for a UDP-blocked
  CLI party
  ([What the standing deployment carried](#what-the-standing-deployment-carried)),
  the "configured but unproven" limit that shipped in
  [CLI.md](../CLI.md#webrtc-exchanges) and
  [EXCHANGE_REFERENCE.md](../EXCHANGE_REFERENCE.md#connectionturn) is corrected
  to match. What remains is the field: a real-NAT path and a browser party against the
  standing instance.
- **New, and the one this record most motivates: give the web client a TURN
  entry.** Until the browser can offer a relay candidate of its own, no
  restrictive-network claim about a CLI-to-web exchange is complete, and the
  case with the restriction on the browser's side is unmeasured. The web
  client's ICE list is a disclosure decision as well as a connectivity one, so
  the item is a scope call before it is an implementation. _Superseded: the
  entry is built ([WEB_APP.md](../WEB_APP.md#connection-settings)); this record
  has no measurement with the restriction on the browser's side._
- **New, conditional on the coordination server leaving: remove the web app's
  server framework.** Done once the broker was deployed elsewhere; see
  [web-server-runtime-role.md](web-server-runtime-role.md).

## Logging and data handling

_Status: the logging settings, the registrar's line and the journal's age
limit are in the reference, and what coturn writes at those settings and under
`verbose` was measured on 2026-11-29 against the pinned image (4.19.1, arm64;
UDP client transport, and TLS through the 443 front for the refused peer and
`--Verbose`). The Prometheus endpoint is a 2026-10-05 reading of 4.18.0. The
count of open allocations and the egress alarm are built, and the other
counters below are proposed. Per-session logging stays off; abuse is detected from first-party and aggregate
signals instead._

### What the relay sees

- The client's and the peer's IP addresses and ports, for every allocation,
  permission and channel binding.
- Timing: when an allocation opens, refreshes and closes.
- Byte and packet counts on each allocation.
- The credential's username, `<unix-expiry>:<name>`, which names a time and a
  fixed label, not a party ([README.md, Per-exchange keys](../../infra/relay/README.md#per-exchange-keys)).
- No exchange content: the channel is DTLS end to end and the relay forwards it
  without terminating it ([Question 3](#question-3-self-hosted-or-managed)).

### What the relay host keeps

**coturn.** At the template's settings (`log-file=stdout`, no `verbose`),
coturn 4.19.1 writes no line for a successful allocation: not at
allocation, during the relay, or at expiry. No line it writes includes a byte
count or a packet count, and only a socket error names a client's address: a
connection to the listener without a PROXY header also writes a `proxy protocol
violated` line, whose `remote` address is the connector on the relay host's own
loopback.
What it does write:

- its start-up lines, and process-level lines on the first client request
  since start, holding no client data: over UDP `stateless-nonce: listener fast-path
  challenge active` and then an SQLite user-database error, and over TLS only the
  second;
- an authentication failure, one `ERROR` line for each failed request, naming
  the credential's username and nothing else about the client
  (`ERROR credentials of user <1791212081:alcove> are wrong (message integrity
  does not match any auth secret)`). A client that retries for 15 s writes 31
  such lines, so a client sending bad credentials in a loop fills the journal
  and shows the usernames it tried, which is the disk-fill and the
  username-harvest vector; the journal's age limit below does not bound its
  size;
- a refused peer, one `ERROR` line naming the peer address a client asked to
  reach inside a denied range, without a port, the range, and the relay thread
  and session id (`ERROR A peer IP 10.1.2.3 denied in the range:
  10.0.0.0-10.255.255.255 in server 7 (session 007000000000000001)`). That is
  a party's private host candidate, so this line does name an address about a
  party, and the denial cannot be kept without it being logged at these
  settings. It names no client address and no username;
- a socket error on a client's connection, one `ERROR` line naming the
  client's address and port as coturn sees it (`ERROR socket error: Broken
  pipe <address>:<port> (TLS/TCP socket, session ...)`, on the project's host
  on 2026-10-14, when coturn saw the 443 front's `127.0.0.1`). coturn takes
  that address from the front's PROXY header, so the line names the client's
  own address.

A quota refusal (error 486, allocation quota reached) writes no line. With
`log-file=stdout` as the template's first setting coturn writes no log file:
`/var/tmp` held only the pid file (measured 2026-11-29). A line coturn logs
before it reads `log-file` also goes to a file it opens under `/var/tmp`: with
a `no-dtls` line above `log-file`, its rejection opened
`/var/tmp/turn_1_<date>.log` (README.md,
[coturn's settings](../../infra/relay/README.md#coturns-settings)). The lines go to the journal through the unit's `journald` log driver.
`log-min-level` (debug, info, warning or error) exists and the template does not
set it. `scripts/relay-logging-posture.test.mjs` holds the template to these
settings; it cannot see a coturn release change what they write, so a
base-image bump repeats the measurement.

**With `verbose`.** coturn adds, for each session, the username and realm on
nearly every line, the allocation lifetime, each permitted peer's IP address and
port, and `usage:` and `peer usage:` lines at close carrying packet and byte
counts for the client side and the peer side. Over UDP the client's IP address and
port are written once, in the `closed (2nd stage)` line at close; over TCP or TLS a
`socket closed remotely` line names them too, at the same close. An allocation
still open has not yet had its client address written; every failed
authentication also writes that line, so each failed attempt's client address is
kept. `--Verbose` adds function traces and the size of each packet, about 22
lines a second when no client is connected, and no further identifying field.

**Prometheus.** Measured on 2026-10-05 against coturn 4.18.0. The image has the
endpoint built in, off by default; the template enables it on loopback, and
the counts publisher reads `turn_total_allocations` from it
([README.md, Monitoring](../../infra/relay/README.md#monitoring)). Enabled on loopback, the default `/metrics` body
holds no IP address, no port and no username; its only label values are the
realm, the allocation `type` and the failure `cause`. On 4.19.1,
`turn_total_allocations` also has `protocol` and `family` labels, and there is a
series `turn_unauthenticated_401_would_drop_responses` (measured 2026-11-29).
`turn_auth_credential_failures{cause}` equals the count of authentication-failure
`ERROR` lines. `turn_total_allocations` is a gauge of the allocations open now,
not a count of those made. The traffic series (`turn_traffic_*` and
`turn_total_traffic_*`) appear only after a session finishes. No series counts
distinct clients. `--prometheus-username-labels` adds the full username as a
`user` label on the eight `turn_traffic_*` series.

**The registrar.** One line a request (method, path, status), the path only in
its `/exchanges/<exchange-id>` form, and one line a write. A registration --
an enrollment, a rotation, a renewal, or a re-registration by the relay-owner
token -- is the issuance event: it is what makes the relay accept the
credentials both parties mint for that exchange. Its line is:

```
credential issuance: exchange=<exchange-id> time=<YYYY-MM-DDTHH:MM:SSZ> outcome=<registered|replaced|renewed|unchanged|revoked> authority=<relay-owner-token|proof|none>
```

`time` is the registrar's clock in UTC when it processed the request; `outcome` is what the
write did, `unchanged` for an enrollment repeating the key the exchange holds;
`authority` is the credential that authorized it, `none` for an enrollment
without a token. A revocation writes the same
line with `outcome=revoked`. No registrar line names the
caller's address, the key, the token, or the proof. The rate limit on
enrollment without a token holds each enrolling address in the registrar's
memory, as does the cap on each client's rows, and neither writes it
anywhere. An entry is dropped once its window (600 s) or its row (70 minutes)
has ended and a later enrollment without a token arrives; on a
registrar that receives none, it stays until one does or the registrar
restarts.
`scripts/relay-registrar.test.mjs` holds the format, the outcomes, and the
absence of any address, key, token or proof in the whole journal across
registrations, revocations, refusals and a connection error.

### Per-session byte accounting

**It is configuration, not a build option.** The pinned image
(`coturn/coturn:4.19.1`, the release before the 4.19.2 `infra/relay/Dockerfile` pins) writes each
session's packet and byte counts once `verbose` is set, and the relay can
keep running that image as
[standing-relay-delivery.md](standing-relay-delivery.md) decides.
The template does not set `verbose`: what else it writes is under What the
relay host keeps, and turning it on is the decision in
[Verbose logging for incident response](#verbose-logging-for-incident-response).

Measured 2026-11-29 on a Docker host, not the relay host. The template was
rendered by `render-config.sh` and coturn started with the unit's container
flags (`--read-only --tmpfs /var/tmp --cap-drop ALL --cap-add
NET_BIND_SERVICE`), on a bridge network instead of host networking, behind the
443 front rendered by `render-front.sh` in the pinned nginx image, sharing
coturn's network namespace. The log was read with `docker logs`, which contains
all of coturn's stdout, and `/var/tmp` was listed in the running container. The
image's `turnutils_uclient` relayed through the front to `turnutils_peer` on
another container:

```
turnutils_uclient -t -S -p 443 -u <username> -w <credential> -e <peer> -r 3480 -n 500 -l 1000 -m 1 <relay>
start_mclient: tot_send_bytes ~ 1000000, tot_recv_bytes ~ 1000000
```

At the template's settings, in three runs, the sessions wrote nothing but
one `ERROR socket error: Connection reset by peer <client>:<port> (TCP socket,
session 003000000000000001)`. With `verbose` appended and the same client, each
session that relayed the messages ended on a refresh to lifetime 0 and wrote:

```
INFO usage: realm=<relay.probe.test>, username=<1795995389:probe>, rp=508, rb=503008, sp=508, sb=502524 (session 000000000000000001)
INFO peer usage: realm=<relay.probe.test>, username=<1795995389:probe>, rp=500, rb=500000, sp=500, sb=502000 (session 000000000000000001)
```

`rp` and `rb` are packets and bytes received, `sp` and `sb` sent: the peer
side's 500 packets and 500,000 bytes are the client's 500 messages of 1,000
bytes. The client and its teardown were the same in both, so the bring-up's
missing line came from the log settings, not from how its log was captured or
how its sessions ended. The lines come at a session's close; what coturn
reports while a long session is open is unmeasured (below).

### Retention and who reads it

- **Retention.** An entry is deleted about 90 days after the newest entry in its file. `install.sh` installs a
  journald drop-in,
  [`journald-alcove-relay.conf`](../../infra/relay/journald-alcove-relay.conf),
  the one place the period is set: it keeps the journal on disk
  (`Storage=persistent`, under `/var/log/journal`), deletes archived journal
  files holding entries older than 90 days (`MaxRetentionSec`), and archives the active file
  after one day (`MaxFileSec`), since the age limit applies to archived files
  only. A file is deleted whole, so an entry outlives 90 days by up to the span
  of its file; on the reference host, measured 2026-10-09, archived files each
  span 1 to 8 days. It applies to the host's whole journal, coturn's and the registrar's
  lines alike, so the reference deployment runs the relay on a host of its own.
  The size limits are journald's defaults (not set in the drop-in, not
  measured), so a flood of lines can drop entries sooner.
  `journalctl --disk-usage` shows what the journal holds.
- **Who reads it.** Whoever can read the relay host's journal: root and the
  accounts the host grants journal access, which on the reference deployment is
  the relay operator alone. Nothing in the reference ships a log off the host.

### Quotas against one exchange

The values `render-config.sh` substitutes by default, reviewed against the
largest exchange the specification sizes. `max-bps` is bytes a second for one
session, each direction separately (coturn's help text, below).

**What one exchange moves.** A PSI round moves `49 * (2*D_recv + D_send)` bytes,
at 49 bytes an encrypted element: the receiver's set once each way and the
sender's once
([TERMS_EXCHANGE.md](../spec/TERMS_EXCHANGE.md#role-resolution-and-work-minimization)). At
the largest exchange measured, on P-256, 7,700,000 records a side over four linking keys
([WEBRTC_TRANSPORT.md](../spec/WEBRTC_TRANSPORT.md#a-round-between-two-hosts)),
with one distinct value a record:

- a round's larger direction, sender to receiver: `49 * 2 * 7,700,000` =
  754,600,000 bytes;
- a round, both directions: `49 * 3 * 7,700,000` = 1,131,900,000 bytes;
- four rounds: about 4,527,600,000 bytes, before the lists of matched records.

The largest single frame either party sends is `MAX_WEBRTC_FRAME_BYTES`,
268,435,456 bytes, and the clean close waits 5 min for the last frames to
drain ([WEBRTC_TRANSPORT.md](../spec/WEBRTC_TRANSPORT.md#budgets)). The small
exchanges the relay has carried move tens of kilobytes.

| setting | value | what one exchange needs | outcome |
| --- | --- | --- | --- |
| `user-quota` | 6 | one allocation a party; each party mints its own username, and two parties on one relay at most two. It bounds the allocations one username has open at once, not how long each is held | kept |
| `total-quota` | 40 | two allocations an exchange at most, so 20 concurrent relayed exchanges, each lingering up to `max-allocate-lifetime` after its run; held under the 49-port relay range in `relay.env.example`. It too bounds how many are open at once, not how long: an allocation whose client keeps refreshing stays open until coturn restarts ([README.md, Per-exchange keys](../../infra/relay/README.md#per-exchange-keys), Revoking) | kept |
| `max-bps` | 2,000,000 | bytes a second a session, each direction: the largest frame takes 268,435,456 / 2,000,000 = 134 s, inside the 300 s close drain, and a round's larger direction 754,600,000 / 2,000,000 = 377 s | kept |
| `max-allocate-lifetime` | 600 s | a lifetime between refreshes, not a bound on the exchange: the 7,700,000-record exchange ran 25 minutes on a LAN, so relayed it needs its client to refresh, which RFC 8656 provides for; that werift and the browser do so past 600 s is unmeasured | kept |

**The `max-bps` unit.** coturn's help text defines it as the default maximum
bytes-per-second a TURN session may handle, input and output streams treated
separately, so 2,000,000 limits each direction of one session to 2 MB/s. The
unit is from the help text; no throughput was measured against the limit.
`relay.env.example` states the same unit.

### Aggregate counters (proposed) and the egress alarm

**Open allocations, built:** the counts publisher sends coturn's
`turn_total_allocations`, and the alarm `alcove-relay-full` fires when it
reaches `total-quota`
([infra/relay/README.md](../../infra/relay/README.md#the-alarms)).

**Counters, proposed: coturn's Prometheus endpoint, on loopback, with
per-username labels off**, read on the host by a timer that records the
aggregate values -- allocations an interval, bytes relayed, authentication
failures -- and nothing per session. Against a host-side counter (packet
counters on 443 and the relay port range): those give bytes but not
allocations or authentication failures, and a distinct-client count from the
host would mean keeping addresses. coturn's documentation is not vendored in
this repository or reachable from the development container; the choice rests
on the endpoint coturn's help text describes (port 9641, path `/metrics`, an
option for username labels). Of its series (above), none carries an address
or, with labels off, a username, and none counts distinct clients, so that
counter is dropped rather than taken from addresses. Bytes relayed appear only once a
session finishes, so a long-lived session is not counted until it closes.

**Egress alarm, built: `alcove-relay-network-out`, a CloudWatch alarm on the
instance's `NetworkOut` sum over one hour, notifying the relay owner through an
SNS topic.** It fires above the largest hourly sum in the last full month, and
two more alarms on the same metric stop the server above 11 GB in an hour or a
day ([infra/relay/README.md](../../infra/relay/README.md#the-alarms)). The PSI
traffic of the largest exchange above is 4.5 GB, before relay framing and the
lists of matched records, so one exchange can trip the first alarm. At
`total-quota` 40 and 2,000,000 bytes a second an allocation, the most the
relay forwards is 80 MB a second, about 288 GB an hour, past the 11 GB alarms
within the first period.
The metric is the instance's own, aggregate, with no per-session content.

### Verbose logging for incident response

If a customer's incident-response requirement asks for session records, the
setting is coturn's `verbose`, turned on for that deployment only. The fields it
adds are listed under What the relay host keeps. It writes the client address
and byte counts for each session, so the journal's retention (about 90 days after the newest entry in a file)
then bounds how long those are held, and a shorter period is a deployment's own
change to the drop-in.

## What remains unmeasured

| question | the one thing that would determine it |
| --- | --- |
| Real partner and agency networks | a run from a machine on one, which the owner scoped as a follow-on rather than a blocker |
| A restrictive-network browser's registrar path (the browser itself is measured) | on 2026-10-03 a staging web-app browser with outbound UDP refused, TCP admitted only to 443 of the relay and the app, accepted a CLI invitation naming the standing relay and completed over a relayed pair (local relay, relayProtocol tls), with the CLI unrestricted and with the CLI blocked the same way, relay-to-relay. The blocked CLI exited 73 because the registrar on 8443 was unreachable; what remains is the registrar on 443 through [the 443 front](#one-listener-on-443) on the project's host. On local containers a 443-only browser and a 443-only CLI, each with the other party on an open network, completed through the front with a registrar behind it (2026-12-25) |
| The standing relay across real NAT | a relayed exchange between two parties on separate networks, rather than the two on the relay host the bring-up ran |
| A browser party against the standing relay | the same relayed exchange with a browser on one side of it |
| coturn on Fargate | a credential granted the container service; the one used here is denied it outright |
| Whether the account's real cost matches the computed figure | reading Cost Explorer a day later, once its lag has passed |
| The managed vendor's own charge | the vendor's bill, which never appears on this account |
| The standing broker across repeated crashes and memory pressure | a repeatedly killed broker and an exchange under memory pressure, each observed on the standing deployment ([Does the coordination server leave the web app's deployment](#does-the-coordination-server-leave-the-web-apps-deployment)). On 2026-12-25 it answered on 443 after a reboot of the host |
| A relayed exchange longer than `max-allocate-lifetime` | a browser's relayed run past 600 s, which shows whether the browser refreshes its allocation; every relayed run measured here took seconds. werift's refreshes, past the relay's stale nonce, were measured against a local coturn 4.19.1 for 1,640 s, and past the TURN credential's expiry for 1,240 s ([WEBRTC_STACK.md](../spec/WEBRTC_STACK.md#the-behavioural-assumptions), [RELAY_CREDENTIALS.md](../spec/RELAY_CREDENTIALS.md#relay-credential-derivation)) |
| Whether coturn reports usage or metrics mid-session for a long or high-volume allocation | one relayed session longer than `max-allocate-lifetime`, with its usage and `/metrics` read while it is open; the host run's sessions were short |
| Published rates | a credential with pricing-API access; no rate behind any figure here was confirmed from AWS's own API |

## Stated limits

- **The services box is colocated.** The relay, the web app with its broker, and
  the class-B inspecting proxy shared one instance, because the owner's ceiling
  is two instances and the restricted party held the other. An instance-level
  failure would take relay, signaling, and interception together, and a real
  deployment separates them. Nothing measured here depends on their separation.
- **Class B did not cover the managed relay's path.** The interception is a
  route sending the services subnet through the proxy, and the vendor's relay
  address is not in that subnet: the network ACL admitted it on 443 directly,
  out through the internet gateway. The managed relay's class-B row is therefore
  measured as UDP-blocked and TCP/443-only, **without** an inspecting proxy on
  the relay path. Only the signaling path was intercepted in that row. The
  self-hosted rows carry the full class, relay included.
- **The network ACL pinned one vendor address.** The vendor's name resolved to a
  single address, which the ACL then named; a real restrictive network cannot
  pin a managed relay that way, and a vendor whose address set rotates would
  need a broader rule.
- **Question 1's substitute.** Its CLI-to-CLI results are corroborated by the
  AWS runs. Its CLI-to-browser negative result is superseded by them, as above.
- **Two rows in the raw results are harness defects, not network results.** The
  first cycle's first two attempts failed because the CLI was invoked with the
  wrong argument shape and exited before opening a socket. They appear in the
  per-exchange record as failures and are not class-A failures.
- **The CLI reports no candidate pair.** It calls the statistics API nowhere, so
  every candidate-pair fact here comes from the relay's own logs, the restricted
  party's socket table, or a throwaway instrument. The remote party's selected
  candidate was never read on any row.
- **A relayed exchange does not exit when it finishes.** On both substrates the
  process wrote its result and then held for minutes; on AWS the harness stopped
  it after a 90 s grace on eleven runs, so every completed row records a killed
  process rather than a clean exit. The exchanges themselves completed and both
  sides resolved the correct intersection. This is a CLI behaviour the
  measurement exposed and is filed separately, not a property of any shape here.
- **Every cost figure is computed from published rates**, not read from a bill.
- **The exchange measured is small.** Two matched records over a dozen linkage
  keys, tens of kilobytes on the wire. Nothing here bounds a relay's behaviour
  under a large exchange.

## Addendum, 2026-09-22: where the credential derivation landed

The per-exchange credential this record recommends has a specified derivation:
each party derives a relay key from the exchange's shared secret and mints its
time-limited relay credentials from that key
([RELAY_CREDENTIALS.md](../spec/RELAY_CREDENTIALS.md#relay-credential-derivation)). The
invitation may name the inviter's relay, addresses only, and the accepting
party relays through it; each party's own relay is the fallback where the
invitation names none
([RELAY_CREDENTIALS.md](../spec/RELAY_CREDENTIALS.md#the-invitations-relay-locator)). The relay's
per-exchange key table, with registering and revoking a key, follows it.

_Superseded: the next step named here was the browser's own TURN entry, which
[The browser qualification, revised](#the-browser-qualification-revised) found
required before any restrictive-network claim about a CLI-to-web exchange is
complete. It is built ([WEB_APP.md](../WEB_APP.md#connection-settings))._

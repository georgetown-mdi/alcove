---
title: "WebRTC Transport"
---

# WebRTC transport

The `webrtc` channel's wire: how the two parties find each other through the
PeerJS broker, the signaling envelopes they exchange, the framing on the data
channel, and what a clean close has to do before it tears the channel down.
Also the [delivery contract and terminal errors](#message-delivery-and-teardown)
of every channel.

Two implementations speak this wire and must agree on every line of it: the web
app, which runs the PeerJS client in the browser (`apps/web/src/psi/`), and the
CLI, which drives werift's `RTCPeerConnection` directly instead of running
PeerJS. The CLI's framing and bounded reassembly are Alcove's own
(`packages/webrtc/src/peerjsWire.ts` and `webrtcInboundBounds.ts`);
the werift socket and the broker client stay with the CLI transport
(`apps/cli/src/connection/webrtc/`). None of it is
Alcove's own protocol to define -- it is PeerJS 1.5.5's, measured on the wire
and recorded here because a second implementation has to match it exactly. The
same protocol also frames the chunked data transfer over the established
connection, so signaling and data transport are not independently separable. The
library choice and the alternatives weighed are in
[cli-webrtc-stack.md](../notes/cli-webrtc-stack.md); the internal assumptions that
pin the libraries are in [WEBRTC_STACK.md](WEBRTC_STACK.md).

It does not cover the rendezvous peer-id derivation (see
[KEY_EXCHANGE.md](KEY_EXCHANGE.md#webrtc-rendezvous-peer-id-derivation), which is
normative for it), the inbound reassembly bound (see
[TRANSPORT_BOUNDS.md](TRANSPORT_BOUNDS.md)) and the AEAD envelope (see
[CHANNEL_SECURITY.md](CHANNEL_SECURITY.md)), or the operator-facing configuration (see
[EXCHANGE_REFERENCE.md](../EXCHANGE_REFERENCE.md#connectionserver) and
[CLI.md](../CLI.md#webrtc-exchanges)).

## Roles

The two parties take fixed, asymmetric roles, named by `connection.role`:

| `role` | Rendezvous | Handshake role |
| ------ | ---------- | -------------- |
| `acceptor` | Dials: creates the data channel, sends the `OFFER`, and offers again on an `EXPIRE` until answered | `initiator` |
| `inviter` | Listens: waits for an `OFFER`, answers it, and takes the channel the remote created | `responder` |

Each party registers with the broker under the id its own role derives and
addresses the id the other's derives, so neither has to be told the other's
address. Both parties must therefore hold different roles; two parties holding
the same one collide at the broker (below).

The handshake role is fixed by the rendezvous role rather than negotiated
separately: the parties already had to disagree about which end they are in
order to meet at all.

Both implementations resolve this table identically or a CLI party and a browser
party cannot complete a handshake with each other, so the pairing -- together
with the request-encryption flag each side sends, `true` from either rendezvous side (see
[Application-layer encryption](#application-layer-encryption)) -- is pinned by
the cross-application conformance vectors at
[`packages/testkit/vectors/webrtc-interop-vectors.json`](../../packages/testkit/vectors/webrtc-interop-vectors.json),
which each application's own suite asserts its own side against. See
[KEY_EXCHANGE.md](KEY_EXCHANGE.md#webrtc-rendezvous-peer-id-derivation) for what the
file records.

## Broker socket

The client opens

```
<ws|wss>://<host>:<port><path>/peerjs?key=<key>&id=<id>&token=<token>&version=1.5.5
```

`version` is the PeerJS client version the client reports (1.5.5). The broker
does not read it ([Compatibility of the broker socket](#compatibility-of-the-broker-socket)).
`token` is a fresh per-registration random value; it is what distinguishes a
genuine id collision (two parties, two tokens, answered with `ID-TAKEN`) from a
reconnect of the same client (same id and token, which the broker adopts
silently and answers with no `OPEN`).

The query string contains the rendezvous identifier. The standalone broker's TLS front writes each request's path but never its query string to its access log, and its error log, limited to emergencies (nginx's `emerg` level), writes no line for a refused, reset, timed-out, too-large or buffered request, as [SERVICE_FACT_SHEET.md](../SERVICE_FACT_SHEET.md#coordination-server) states. A stated limit remains: an emergency error about a request can still write its request line, query string included.

The CLI resolves the omitted parts of `connection.server` to the same defaults a
PeerJS client applies, except `secure`, which a browser client takes from the
page it was served over and the CLI has no page for:

| Field | Default |
| ----- | ------- |
| `port` | 443 when `secure`, 80 otherwise |
| `path` | `/` |
| `key` | `peerjs` |
| `secure` | `true` |

Those defaults are one implementation's, not the wire's: a browser peer resolves
an absent `path` to the broker mount the web app dials by default (`/api/`)
rather than to `/`.
An invitation endpoint therefore holds the mount point resolved -- `alcove
invite` records the path it will itself dial, `/` included, even where the
`ws:`/`wss:` URL wrote none -- so a locator crossing between the two
applications leaves no field for the consumer to fill in the mount point from a
default the producer does not share.

The port, and with it the scheme, is not resolved the same way: the endpoint
includes `port` only when the connection names one, and an omitted port stays
omitted on the wire rather than being filled from the producer's own default.
The consumer resolves it from its own side instead -- a browser acceptor fills
an absent port from the page's own protocol, and PeerJS infers `secure` from
that same resolved scheme -- so an http-served page (local dev) resolves a
different socket than the CLI's own `wss://` default for a bare-host endpoint,
while a production `https` deployment agrees with it. This is a remaining
consumer-side default, not a gap this endpoint closes. Both mint directions are
pinned by the cross-application conformance vectors (see
[KEY_EXCHANGE.md](KEY_EXCHANGE.md#webrtc-rendezvous-peer-id-derivation)).

The address is built through the URL API, with `path` assigned as a pathname
rather than concatenated, so the scheme's default port is left implicit in it.
`host` and `path` are refused for shape before anything is dialed, because both
are partner-supplied when the connection came from an invitation endpoint and
each can otherwise contain the delimiters that move a URL's authority:

| Field | Refused |
| ----- | ------- |
| `host` | any of `@ / ? # \`, whitespace, or a control character (U+0000 to U+001F, U+007F), and any value that does not parse as a bare authority (one contributing userinfo, a port, or a path of its own); a port equal to the scheme's default, or an empty one, is refused too, and a bracketed IPv6 literal is a bare authority |
| `path` | a value not beginning with `/`, or containing any of `@ ? # \` or whitespace |

`key` takes no equivalent rule: an invitation endpoint is a strict
`host`/`port`/`path` allowlist and has none, and the value is encoded as a
query parameter rather than interpolated. The finished address is checked
against the configured host once more before the socket is constructed, so an
address naming another authority opens nothing.

The web app's acceptor and the console's accept apply the same two rules --
one implementation, shared from `@alcove/connection-settings` -- to the `host` and `path` of
the invitation endpoint, so `alcove accept`, the web app and the console give
one verdict on it; the web app refuses before it constructs a peer. The rule
judges the host an acceptance writes or a run dials; an acceptance that keeps
its existing configuration keeps that configuration's server and takes from the
invitation's endpoint only its relay, so the host rule has nothing to judge
there. `alcove
invite` applies the `host` rule to the host its invitation names, before the
invitation exists. The web app needs the rules for a
different reason than the CLI: the PeerJS client assembles its
address by concatenating scheme, `host`, `:`, `port`, `path` and `peerjs?key=`,
so a delimiter in either field is read as part of the address rather than as a
value inside it. What each shape does to the assembled address is measured
against the real client in real Chromium
(`apps/web/test/browser/webrtcEndpointAuthority.test.ts`):

| Endpoint field | What the delimiter does to the dialed address |
| -------------- | --------------------------------------------- |
| `host` with `@` | the named host becomes userinfo, and the dial reaches the name after the `@` |
| `host` with whitespace | a tab or newline is deleted and a space percent-encoded, so the dial reaches a third name that is neither |
| `host` with `/ ? # \` | the dial keeps the named host, dropping the endpoint's own port and mount point |
| `path` with `@ ? # \` or whitespace | the dial keeps the named host; the rest of the address is reshaped |
| `path` without a leading `/` | the client inserts one, so the mount point is whatever follows |

A control character in `host` is refused because the browser client cannot dial
it. A parse of the host alone drops one at the end, but the address the client
builds puts the port after it and does not parse, so without the refusal the web
app would take consent and then could not dial
(`apps/web/test/unit/psi/openedCoordinationAddress.test.ts`).

Not one of the shapes in the table fails closed on its own: every one assembles
an address the browser accepts, so the refusal is the whole of what stands
between a partner's delimiter and the socket. The browser has no equivalent of the CLI's
second check on the finished address either, since the client builds that
address and opens it internally with no point in between for the app to read it
back. What the acceptor relies on instead is that its dial path resolves the
endpoint through that refusal, which the same file measures by driving the dial
path with each shape and requiring that no peer is ever constructed.

Both rules are a denylist of delimiters rather than an allowlist of host
spellings, and a mapped separator passes: a `host` holding U+3002, U+FF61, or
U+FF0E -- the alternative label separators the URL parser folds onto `.` --
contains none of the refused characters, so the browser dials the mapped name.
That name is one the endpoint itself spells, since the partner chooses the
endpoint host outright, and the CLI's bare-authority check accepts the same
mapped host, so the two consumers agree on the server a locator names.

The server stamps `src` itself from the connecting client's id, so an outbound
frame contains only `type`, `payload`, and `dst`. Heartbeats (`HEARTBEAT`, no
payload) go up every 5 s.

The vendored broker holds frames addressed to a peer that has not registered.
It delivers every held frame at once if the peer registers within about 5 s of
the first being queued. Otherwise it drops them and sends each sender one
`EXPIRE` whose `src` is the absent peer, 5 to 6 s after that first frame. A
frame past one of its hold bounds -- among them eight absent destinations per
sender -- is not held and is answered with `EXPIRE` at once
([SIGNALING_SERVER_BOUNDS.md](SIGNALING_SERVER_BOUNDS.md#web-signaling-surface-bounds), "Relay queue bounds").
It reports nothing about a frame it has handed to the peer's socket, so an
offer delivered to a partner whose socket then drops before it answers is lost
with no `EXPIRE`.

- The CLI acceptor sends its `OFFER` once, and sends it again, with the
  candidates already sent, when an `EXPIRE` arrives before it is answered, or
  once the unreported-offer re-send budget (table below) passes with neither
  an `EXPIRE` nor an answer, for an offer lost unreported. An `EXPIRE` sends
  the offer again no sooner than the minimum offer re-send interval (table
  below) after the last send: every `EXPIRE` arriving inside that interval is
  answered by one send, with its candidates, when the interval ends. It never
  repeats an offer the broker may still hold: PeerJS 1.5.5, given a second `OFFER` for a
  `connectionId` it already holds, closes that connection -- emitting no
  `close` while it is not yet open -- and builds a new one. A browser
  inviter's app has already taken the first, so it closes the new one as it is
  handed out ([Connections a browser peer is offered](#connections-a-browser-peer-is-offered)),
  and the data channel opens on neither.
- An `EXPIRE` after the acceptor's offer is answered is ignored; the
  channel-open budget bounds a partner that left after answering.
- A CLI inviter takes no action on an `EXPIRE`. It sends only in reply to an
  `OFFER`, so an `EXPIRE` means the acceptor it answered has left the broker.
  When that acceptor returns it offers under a new `connectionId`, which the
  inviter meets in a new connection attempt (below).
- A browser acceptor dials again, after a delay, when PeerJS reports the
  `EXPIRE` as `peer-unavailable`, under a new `connectionId` each time. Its
  overall limit reports the inviter as absent when it is spent between
  attempts, or cuts short an attempt the inviter has not answered after an
  earlier `peer-unavailable`. An attempt that spends its whole open timeout is
  a path failure instead (`dialInviterWithRetry`,
  `apps/web/src/psi/transport/rendezvous.ts`).

Message types acted on: `OPEN`, `OFFER`, `ANSWER`, `CANDIDATE`, `LEAVE`,
`EXPIRE` (by the acceptor, as above), `ERROR`, `ID-TAKEN`, `INVALID-KEY`. Two
of them hold operator meaning: `ID-TAKEN` is an id the broker still holds for
an earlier run, another run of this side, or the symmetric-role
misconfiguration (both parties set the same `role`), and an `ERROR` whose
payload names an invalid key is the wrong `server.key`.

A browser run removes the rendezvous peer ids from a coordination server's error only in its message and stack: a field the server adds to an ERROR frame, or a frame whose `__proto__` key replaces the error's prototype, brings an id the server put there into the run's error report, and an ERROR frame whose message or name cannot be turned into text and that has no stack fails the registration with a `TypeError` in place of the server's refusal; only a coordination server can do either, and it already holds the ids.

### Connections a browser peer is offered

A CLI party acts on a signaling frame only when its `src` is the id the other
role derives, and on none once its channel has opened or its run has failed
(`onBrokerMessage`, `apps/cli/src/connection/webrtc/weriftPeer.ts`). A browser
party's PeerJS client instead builds a connection for every `OFFER` that
reaches its registration, whatever its `src`: a data connection of the class the
offer's `serialization` names, or a media connection where the offer's `type` is
`media`. The browser app therefore holds a registered peer's inbound connections
to the one its run takes (`apps/web/src/psi/transport/inboundConnections.ts`),
and closes every other one as PeerJS hands it out, before its channel can open:

- An inviter takes the first connection offered from the acceptor's derived id
  with `serialization` `binary` while its run waits for one. It closes one from
  any other id, one of any other serialization, one offered while no run
  waits, and every one after it has taken its own.
- An acceptor dials and takes no inbound connection, so it closes every one.
- Both close every media connection from the time they register. No Alcove party
  offers one, and PeerJS keeps no connection that has been closed.

The connection a run takes is the one the
[inbound bounds](TRANSPORT_BOUNDS.md#webrtc-data-channel-inbound-bound) are
installed on. Reaching a party's registration takes
the id derived from the invitation secret, so, like the CLI's `src` check, this
is depth beside the key exchange rather than the primary control.

**When a browser run leaves the server.** A browser run over WebRTC, one-off or
recurring, closes its coordination server socket when the first frame arrives on
its data channel, and keeps the channel (`openPeerRunConnection`,
`apps/web/src/psi/transport/runConnection.ts`). From then on no message from the
server reaches the run, and an ICE candidate this party gathers is not sent.

Nothing later in a run needs the server. The key exchange and the data exchange
use the one channel, and a channel that ends is not opened again. The run then
fails with the same error whether or not either party is still registered, and
the next run registers anew.

Stated limit: until its first inbound frame, a message from the coordination
server can still close a browser run's channel, and the run then fails.

### Compatibility of the broker socket

The project's broker keeps the wire of every supported release, the rule of
[RELEASES.md](../RELEASES.md#compatibility-policy), Project-run services. That wire
is the one above, and it is neither negotiated nor read by version:

- **No version is read.** The broker takes `id`, `token` and `key` from the query
  and no other member (`_onSocketConnection` in
  `packages/peerjs-broker/src/contrib/services/webSocketServer/index.ts`), so a
  registration that names another `version`, or none, is answered `OPEN` like any
  other (`packages/peerjs-broker/test/signalingServer.test.ts`).
- **The messages are PeerJS's.** The broker sends `OPEN`, `ID-TAKEN` and `ERROR`,
  reads `HEARTBEAT` without forwarding it, routes `OFFER`, `ANSWER`, `CANDIDATE`,
  `LEAVE` and `EXPIRE`, and sends `LEAVE` and `EXPIRE` itself when a destination
  cannot be reached or a frame cannot be queued
  (`MessageType` in `packages/peerjs-broker/src/contrib/enums.ts`). A broker that
  changed one, or the query above, would break the browser party, which runs the
  PeerJS client unchanged.
- **The bounds are part of the wire kept.** The handshake parameter lengths and the
  inbound frame size ([SIGNALING_SERVER_BOUNDS.md](SIGNALING_SERVER_BOUNDS.md)) are
  not tightened below what a supported release sends.
- **The peer ids are opaque to it.** The labels that derive them
  (`alcove-webrtc-peerid-v2:*`, [KEY_EXCHANGE.md](KEY_EXCHANGE.md#webrtc-rendezvous-peer-id-derivation))
  are the clients'; the broker holds an id as an opaque string, checking its
  length and whether another token holds it.

### The browser party's own signaling address

A browser party resolves one address for the signaling server its own
deployment uses. It comes from the deployment's build setting
`VITE_SIGNALING_SERVER_URL`, never from an invitation:

| Setting | Address |
| ------- | ------- |
| unset or blank | the page's own host and port, path `/api/`, `wss` when the page is `https` |
| a `ws:` or `wss:` URL | that URL's host, port and path, the path ending in `/`, `wss` for `wss:` |

The setting is refused when the app loads if it is not a `ws:` or `wss:` URL,
or names a user name, password, query or fragment, or a host or path the
delimiter rules above refuse. It is also refused when the app loads if its
scheme does not match the page's: `wss:` under an `https` page, `ws:` under an
`http` page. `localhost` is resolved to `127.0.0.1` in either case.

A new invitation names the coordination server in its Connection settings,
which starts from the deployment's address. The address entered is held to
the rule the published file's reader applies
(`publishedSignalingServerURL` in `@alcove/webrtc`) with the page's scheme, a port from
1 to 65535, a host of at most 256 characters (`MAX_ENDPOINT_HOST_LENGTH`, the
invitation endpoint's bound) with no label, the text between two dots, over
63, and no character the URL parser stores percent-escaped, such as a
space in the path; an address failing it, and a blank one, is refused when
entered. The invitation's address states the port, the scheme's default
included. A web app's `http:` or `https:` address is refused,
since the hosted build's `_headers` gives its published file
([below](#the-published-coordination-server)) no `Access-Control-Allow-Origin`
header for a page on another origin to read it under.

Settings the earlier Relay server page stored in the browser are not read: a
new invitation names the deployment's coordination server, no relay of its
own, and the default relay switched off, unless its own Connection settings
say otherwise.

An inviter registers at the endpoint its invitation names. A saved exchange's
later runs register at the endpoint the inviter's record stored from that
invitation, after the validation an acceptor's dial applies (below). A
re-invite from the record names the endpoint the record stored
([MANAGED_EXCHANGE_RECORD.md](MANAGED_EXCHANGE_RECORD.md#role-a-local-side-field-not-the-document)),
which the operator changes on the exchange's page. A change to the browser
setting therefore moves no invitation already created and no saved exchange.

An accepting party never dials its own deployment's address. A fresh accept
dials the endpoint its invitation names, from any deployment, and a saved
exchange's later runs dial the endpoint the acceptor's record stored from that
invitation, so two parties on different deployments keep reaching each other
on every run. Both dials put the endpoint through the same validation before
anything is dialled: the invitation endpoint schema, the host and path
delimiter rules above, a missing port taken as 443 under an `https` page and
80 otherwise, and a missing path taken as `/api/`; the scheme is the page's.
A stored endpoint that fails it refuses the run before any connection
([MANAGED_EXCHANGE_RECORD.md](MANAGED_EXCHANGE_RECORD.md#role-a-local-side-field-not-the-document)).

The endpoint an invitation names holds the address's `host` and `path`, and
names no scheme: an acceptor resolves the scheme from its own page, and an
omitted port from that scheme's default. With neither setting set, the
endpoint names the `port` only when the page's is not the scheme's default.
With the build setting or the browser setting set, the endpoint always names
the `port`, the scheme's default included, so the port an acceptor dials never
depends on its own page.

The console build (`VITE_DEPLOYMENT_PROFILE=console`) resolves no signaling
address, whatever either setting holds, and offers no browser setting: its
server serves no signaling and its origin is loopback. It refuses a webrtc
mint only for an exchange run in the browser tab, before any token is built
(`NoSignalingAddressError`, `apps/web/src/psi/invitation.ts`). A webrtc
invitation it mints for an exchange the CLI runs names the coordination server
set on the console ([CONSOLE.md](../CONSOLE.md#running-a-webrtc-exchange);
[SERVER_JOB_CONNECTIONS.md, The coordination server](SERVER_JOB_CONNECTIONS.md#the-coordination-server)),
and its SFTP and shared-folder invitations name no signaling address.

### The published coordination server

The hosted build writes one more static file, `/alcove.json`, naming the
coordination server its browser parties use, so a CLI given the app's address
can dial the same one. It is generated from `VITE_SIGNALING_SERVER_URL`, served
by the static host like any other file, and holds one field:

```json
{
  "signaling_server": "wss://signal.example.org:8443/api/"
}
```

- **What the build writes.** The setting's `ws:` or `wss:` URL, its path ending
  in `/`, never a server an invitation's Connection settings name, so a CLI
  given the app's address dials the build's server. The build
  fails when the setting is one the reader below would refuse. The console
  build writes no such file. The web app's dev server
  (`vite dev`) serves the same document, naming `VITE_SIGNALING_SERVER_URL`
  when it is set and otherwise the page origin's `/api/`, the server its own
  page dials.
- **Who reads it.** `alcove invite` given an `http:` or `https:` web app
  address, and the console's job server given one as the coordination server
  to set (`apps/console/src/jobs/signalingServer.ts`). Both read it through `@alcove/webrtc`'s
  `resolveWebAppSignalingServer`; the job server answers with its own
  refusals ([SERVER_JOB_CONNECTIONS.md, The coordination server](SERVER_JOB_CONNECTIONS.md#the-coordination-server)).
  The CLI requests `/alcove.json` at the address's own
  origin before the invitation is created, follows no redirect, and reads at
  most 4096 bytes, parsed under the bounded JSON parser. The request has a
  15-second budget.
- **What it accepts.** An object whose `signaling_server` is a `ws:` or `wss:`
  URL of at most 2048 characters naming a host, with no user name, password,
  query, fragment or percent-escape, and no host or path the delimiter rules
  above refuse. Other fields are ignored. The scheme must match the address's:
  `wss:` for an `https:` address, `ws:` for an `http:` one, the rule the web app
  applies to its own setting.
- **What it does with it.** The CLI dials that server and the invitation's
  endpoint names it, exactly as when the server's URL is given directly. The
  accept link it prints stays on the address the operator gave.
- **The CLI's refusals.** A 3xx, a 4xx other than 408 and 429, an answer over the size
  bound, and an answer that is not such a document (a static host's page
  fallback included) are usage errors (exit 64). An unreachable app, no answer
  within the budget, 408, 429 or 5xx, and a connection that fails while the
  answer is read are transport failures (exit 69). Each
  names the address and says what to give instead: the coordination server's
  own `wss://` URL, or `channel: webrtc` in `alcove.yaml`. All land before the
  invitation is created.

### When a CLI inviter gives out its invitation

An online `alcove invite` over this channel prints its invitation, or saves it to
a file ([CLI.md](../CLI.md#offline-invitation)), only once the
coordination server has answered the first registration with `OPEN`. A server
that refuses or does not answer fails the run with no invitation printed or
saved. A connection attempt after the first registers again and does neither.
The invitation's lifetime starts just before that registration, so what the
registration takes, at most its budget ([Budgets](#budgets)), comes out of it.

### Connection attempts

A CLI party waits for its partner in connection attempts. Each is a fresh
broker registration under the party's derived id and a fresh peer connection,
built, when the run presents a TURN credential it mints, with a credential
minted as the attempt starts. The connection attempt budget (table below)
bounds each. An attempt that ends with no partner is torn down -- its socket
and its peer connection closed -- and the next begins at once, until the
partner arrives or the rendezvous budget ends. Everything above holds within
one attempt, and nothing carries from one attempt to the next. The
measurements behind the budgets here are in
[docs/notes/cli-webrtc-attempt-cycle.md](../notes/cli-webrtc-attempt-cycle.md).

- **How the wait is divided.** Every attempt but the last runs the attempt budget. The last runs to the end of the rendezvous budget, taking a remainder of up to half an attempt budget rather than leaving it to an attempt of its own, so a wait at the default rendezvous budget is one attempt. The rendezvous budget is checked only as an attempt starts, and a registration after the first, or a retry of a first one, waits for `OPEN` no longer than the time left in it. A first registration has the whole broker registration budget, so under a rendezvous budget below that one it can complete after the rendezvous budget ends, up to the broker registration budget from the start of the wait, and an `OFFER` delivered with that `OPEN` engages the partner, who then gets the channel-open budget.
- **Where an attempt ends.** The attempt budget runs from the registration. Reached while the partner has not sent its session description, it ends the attempt, or on the last one fails the wait with the rendezvous budget's expiry. A partner that has sent its description is not cut off: the attempt continues for the channel-open budget from that point, and a channel still unopened then ends the attempt the same way, the last one failing with a message naming the description that arrived. The channel-open budget runs from the exchange of both descriptions whether or not the attempt budget has been reached: for the acceptor, from applying the inviter's answer; for the inviter, from sending its answer, not from the partner's data channel appearing, which werift reports only as the channel opens. On an attempt that another follows, that expiry, or the peer connection reporting `failed`, logs the ICE diagnosis below at info and starts the next attempt, so a long wait does not end on one negotiation that found no path; on the last attempt either fails the wait with that diagnosis.
- **The acceptor's quiet period.** In the last part of an attempt that another follows (the attempt offer quiet period, table below) the acceptor sends no `OFFER`, neither on an `EXPIRE` nor on the unreported-offer re-send. A browser inviter's app takes the first offer handed to it, so an offer delivered as the attempt ends would be answered after this side had torn that connection down. The browser would then fail at its own channel-open bound, and its app, having taken the first connection, would close the one the next attempt's offer builds, so that attempt would not connect either. The quiet period is above the broker's hold of an offer for an absent peer plus the partner's answer, so an offer a partner can take is answered inside the attempt that made it. The last attempt of a wait offers to its end. The quiet period is the acceptor's alone: an inviter answers an `OFFER` that arrives in the same part of its attempt, and a partner that has sent its description by the bound gets the channel-open budget, as above, rather than being torn down.
- **Connection ids.** Each attempt's acceptor offers under a new `connectionId`, and each side drops an `ANSWER` or `CANDIDATE` naming a `connectionId` other than the one it holds. One naming none, or reaching an inviter that has not answered yet, is taken as current.
- **A partner that starts over.** An inviter that has answered and receives an `OFFER` naming a new `connectionId` ends its attempt, since the acceptor has abandoned the connection it answered, and the next attempt answers that offer. The broker delivered it, so it sends no `EXPIRE` and holds nothing for the new registration, and a browser acceptor never sends an offer again: its dial fails at its own 30 s open timeout and is not retried, since it retries only on `peer-unavailable`. An `OFFER` repeating the current `connectionId` is re-answered. No floor applies: a partner re-offering under new connection ids sets the attempt cadence, and each restart costs one credential mint, one broker registration and, when relayed, one relay allocation held until it expires. The parties' agreement, not a minimum interval, bounds it.
- **A broker socket that drops.** The registered socket closing or failing before the partner has sent its session description ends the attempt as reaching its budget does, logging at info, and the next begins at once; on the last attempt the next runs to the end of the rendezvous budget, so the wait still fails only there, with the rendezvous budget's expiry. The next registration may meet the broker still holding the dropped socket's id, which the ID-taken retry below waits out. A drop once the partner has sent its description, a refusal or `ERROR` from the broker, and a frame that breaches a bound fail the wait. No floor applies here either: a broker that drops every socket once registered sets the attempt cadence until the rendezvous budget ends.
- **Re-registering the same id.** The broker frees an id within milliseconds of a clean close. It holds the id of a socket that vanished without closing until its 90 s liveness timeout ([SIGNALING_SERVER_BOUNDS.md](SIGNALING_SERVER_BOUNDS.md#web-signaling-surface-bounds)), so an attempt after one whose network dropped can be refused. A registration answered `ID-TAKEN` is therefore tried again, a run's first one included, on either side and in both applications, after a wait of 0.5 s that doubles to at most 10 s, for the ID-taken retry window (table below) or until the rendezvous budget ends, whichever is first. Still refused then, the wait fails, naming another run of the same role as the likely holder, or, for a first registration, that both parties may have set the same `role`. A registration already under way when the window ends is waited for, so the wait can fail up to one broker registration budget after the window.
- **Two secrets, and an id still held.** An acceptor waiting under its current and its previous secret ([KEY_EXCHANGE.md](KEY_EXCHANGE.md#webrtc-rendezvous-peer-id-derivation), While the acceptor holds a previous secret) tries a registration answered `ID-TAKEN` again under either secret, beside its wait under the other.
- **A browser's retry of a held id.** Each try is a new PeerJS peer under the same id. An acceptor's wait for the partner, and a scheduled saved exchange's wait on either side, is counted from the first refusal, so the retry does not lengthen it; any other inviter's wait is counted from its registration. A browser run registers once otherwise and has no other retry.
- **A registration that fails.** A registration after the first whose socket fails, closes, or is not confirmed within the broker registration budget or the time left in the rendezvous budget, whichever is shorter, with no refusal from the broker, is tried again on the same schedule until the rendezvous budget ends. The first failure logs at info, and later ones in the same wait log at debug level. Still failing then, the wait fails with that registration's own failure, not the rendezvous budget's expiry, since the signaling server is what kept the partner out. A registration whose wait for `OPEN` the time left in the rendezvous budget cut short, and that the server never confirms, is the exception: the wait fails with the rendezvous budget's expiry. A first registration that fails this way fails at once: it has not yet shown the configured server reachable. A CLI retry of a first registration answered `ID-TAKEN` that fails this way is tried again as a later registration is, since the refusal showed the server reachable; a browser's fails the wait. Where the time left in the rendezvous budget cut a browser's retry short and the server never confirmed it, the wait fails with the refusal, not with the budget's expiry, and the try is no path failure ([Falling back to the WebSocket relay](#falling-back-to-the-websocket-relay)). A registration whose socket failed on a certificate that did not verify on this host is the exception: first or later, it fails the wait at once as an authentication failure (exit 77 in the CLI), naming the certificate problem and the trust-store remedy, since every later dial meets the same certificate until the host's trust changes. A failure on a run configured for an environment proxy, where no certificate check is made, is retried like any other.
- **What the operator sees.** The no-stun-url warning, and the line naming the TURN urls `allowed_relays` left out, are each given once per run, by an acceptor waiting under both its current and its previous secret too. A run whose first registration is answered `ID-TAKEN` says so once, at the first refusal under either secret: that the server still holds a connection for this side, that it tries again for up to 2 minutes, and what else can hold the id. The CLI gives it as a warning and as the `coordinationIdHeld` event ([CLI_EVENTS.md](CLI_EVENTS.md#warning-sources)); a browser run shows it on its page until the server admits a registration it had refused, under either secret, and no longer than the wait for the partner. A later registration's refusal gives no such line. An attempt that starts with a new relay credential logs why it starts and the new credential's expiry. The reason is the one the attempt before it ended on: its budget reached with the partner absent, stated with the wait so far in whole minutes, or in whole seconds and at least one under a minute; the partner's new connection; the broker socket dropping; or the channel-open budget passing or the peer connection reporting `failed`. Any other attempt logs its start, with the same reason, at debug level only.
- **A stated limit: a partner that starts over past the deadline.** On the last attempt, once the rendezvous budget has ended, a partner that starts over under a new `connectionId` while the attempt waits out the channel-open budget ends the wait as `partner-never-arrived`: the attempt that would answer its offer does not start past the rendezvous budget.
- **A stated limit: a data channel that closes before it opens.** A party whose data channel closes before it opens, as when werift refuses a DTLS certificate the description did not name, fails the wait at once while its partner, whose peer connection reports `failed`, starts its next attempt and waits out its attempts or the whole bound.

### Falling back to the WebSocket relay

A CLI run that lists WebSocket relays races the connection attempts above
against them, on the relay client of
[WEBSOCKET_RELAY.md](WEBSOCKET_RELAY.md#the-client). A browser run
that lists them races its listen or dial against them the same way, on the
same client,
so a CLI party and a browser party follow one set of rules on the wire. Which
relays a run lists, and the exchange id it proves to each under:
[RELAY_CREDENTIALS.md](RELAY_CREDENTIALS.md#the-invitations-relay-locator). A run that lists none
dials no relay socket and opens WebRTC alone.

- **Parked as the rendezvous starts.** The run dials every relay it lists, in parallel, as its first registration starts, and holds its start on each.
- **What sends the start.** This side sends its start on the first of these: the channel-open budget expiring on any attempt, the last or not; the peer connection reporting `failed`, or its data channel closing before it opens; a registration with the coordination server failing with no refusal from it, or the registered socket dropping once the partner has sent its description; and the partner's start arriving on any relay. A certificate that did not verify on this host is not one of them, and fails the run as above whatever the relays are doing. Any other failure of the wait before one of these fails the run and closes every relay socket.
- **Where the start goes.** The inviter sends its start on one paired relay: the first the partner's start arrived on, else the first paired in the run's list order, else the first to pair. If that relay fails, it sends its start on the next by the same rule. If that relay's pairing ends while the partner's start waits on another relay, it closes that relay, as the relay client closes an unused socket, and sends its start on the one holding the partner's start. It moves its start the same way where that relay is still paired but the inviter's start has gone unanswered on that pairing for 5 seconds (`RELAY_REDIAL_INTERVAL_MS`), at that moment or when the partner's start arrives on another relay after it; until then it stays, since a partner answering on both relays at once may already have opened on the first. While no other relay holds the partner's start, its start stays on the relay whose pairing ended, which may pair again; but where that pairing ended because the partner did not answer ([WEBSOCKET_RELAY.md](WEBSOCKET_RELAY.md#a-partner-that-does-not-answer)), it moves the same way to any other relay that is paired. Stated limit: the move closes the first relay for good, so where the relay it moved to then closes this side's socket with a code it does not dial again on ([WEBSOCKET_RELAY.md](WEBSOCKET_RELAY.md#the-client)), and no other path opens, the run fails though the live partner might have met it on the first. Stated limit: where the first relay takes 5 seconds or longer to carry the inviter's start to a live partner and the partner's start back, the inviter can move as the partner opens there, and the run fails. The acceptor sends its start on every relay that is paired or pairs later, and keeps the one the inviter's start arrives on. Only one relay at a time holds the inviter's start, so both parties end on one relay.
- **WebRTC after the start.** Sending the start does not stop the WebRTC wait: its attempts go on until the partner's start arrives, which abandons it at once. A WebRTC wait that fails once this side has sent its start leaves the exchange to the relays.
- **The first path to open.** A data channel that opens first closes every relay socket, with 1000 where this side's start was not sent on it and with 4000 where it was, as the relay client closes an unused socket. A relay that opens first, both starts having crossed it, closes every other relay socket and abandons WebRTC, and a data channel that opens after that is closed unused.
- **When both fail.** The run fails once the WebRTC wait has ended and every relay has failed. It fails with a CLI run's failure to read its key store before a dial, where its wait on a relay ended with the store unreadable ([WEBSOCKET_RELAY.md](WEBSOCKET_RELAY.md#a-partner-that-does-not-answer)); otherwise with the failure of a relay whose partner did not answer this side's start, where there is one, since the partner was looked for there last; otherwise with the WebRTC failure, or, where the partner's start abandoned WebRTC, with the failure of the first relay this side started on. Every other failure is logged at info level before it. A relay that ends because another CLI run replaced the shared secret ends the run at once with that failure.
- **What the operator sees.** The run logs at info level when it sends its start, and which path carries the exchange: the WebRTC connection, or the WebSocket relay at its url.
- **A browser run.** Its WebRTC wait is one attempt, and the first path failure ends it. The failures that send its start are the channel-open bound expiring, on the inviter's open or on the acceptor's dial attempt; the channel failing before it opens, as on ICE failure; a registration with the coordination server failing or not confirmed within its bound with no refusal from it; and the coordination server's socket dropping during the inviter's wait for the partner's connection or the acceptor's dial. A browser does not say why a WebSocket failed, so a coordination server certificate it refused is one of these and leaves the exchange to the relays. Chromium reports no ICE failure for a party that gathered no candidate, so such a party's start waits for the channel-open bound. A browser run states the path that carries the exchange in a notice on the run, shown as information rather than as a warning, and logs the rest of the lines above, each relay's refusal included, to the browser's console.
- **A stated limit: the partner's start is the relay's word.** Nothing authenticates the start a relay passes on, so any relay the run lists can end the WebRTC wait by sending one, and one both parties dial can move onto itself an exchange whose WebRTC path would have opened ([WEBSOCKET_RELAY.md](WEBSOCKET_RELAY.md#pairing-and-the-start)).
- **A stated limit.** The two parties can take different paths when a data channel opens on one side as the partner's start abandons WebRTC on the other. Each then fails on its own path, the WebRTC side when the partner's peer connection closes and the relay side when the partner closes its relay socket, and running the exchange again recovers.

## Negotiation envelope

- **`OFFER`** payload: the SDP under `sdp`, a `type` of `data`, a
  `connectionId`, and the DataConnection's `metadata`, `label`, `reliable`, and
  `serialization`. `serialization` is critical rather than a preference: the
  receiving PeerJS peer selects its DataConnection subclass from it, so a
  mismatch is a protocol break. It is `binary` (BinaryPack).
- **`ANSWER`** payload: `sdp`, `type`, and `connectionId` only -- no `label`,
  `reliable`, or `serialization`.
- **`CANDIDATE`** payload: the candidate object under `candidate`, plus `type`
  and `connectionId`.

The `connectionId` is PeerJS's `dc_<random>` DataConnection id. A party echoes
the id it adopted from an offer on every frame it sends afterwards, so an
adopted id is bounded: at most 64 characters from `[A-Za-z0-9_-]`. An offered id
outside that shape is not a PeerJS peer's and is ignored, the receiver keeping
the id it generated.

Candidates must be queued until this side's own description has been put on the
broker. Both stacks fire candidates during `setLocalDescription`, before the
description can have reached the broker, and a PeerJS peer discards a candidate
it cannot yet apply -- silently, from the sender's side.

The CLI holds a remote candidate that arrives before the remote description,
within the cap in [Budgets](#budgets), and hands every held candidate to the
ICE agent once the description is applied, without waiting for any of them to
be applied first, and an inviter sends its answer without waiting for them
either. A candidate arriving after the description is handed over as it
arrives, independently of the others. werift spends 10 s on the mDNS lookup
of a browser's `.local` host candidate that no host answers for, and whether
`addIceCandidate` waits on that lookup depends on the release: 0.26.0's
settles in about 2 ms, while 0.25.0's waited the whole 10 s
([WEBRTC_STACK.md](WEBRTC_STACK.md#the-behavioural-assumptions)). Not
waiting keeps a release that waits on the lookup from delaying every
candidate behind it, and the answer, by that much.

## Framing

PeerJS's chunking is a convention inside BinaryPack messages, not a protocol of
its own. Each datagram is a BinaryPack-packed object; a truthy `__peerData`
marks it as either a chunk envelope or the close sentinel.

- A chunk envelope holds the message id (`__peerData`, starting at 1 and
  incremented for each message sent in chunks; a message sent whole takes no
  id), the chunk index, the chunk bytes, and the total chunk count. Chunks
  accumulate by id until the count matches the total.
- The chunking threshold is 16300 bytes, well under the SCTP ceiling.
- The browser delivers an assembled chunked frame as a `Uint8Array` and an
  unchunked one as an `ArrayBuffer`; a consumer must normalize both.

The inbound path is bounded before anything is reassembled. Both parties refuse
an envelope whose message id is not an integer, whose count is not a positive
integer, whose index is outside that count, or whose chunk bytes are not binary.
`MAX_WEBRTC_FRAME_BYTES`, the chunk-count cap, and the structural scan that goes
with them are specified in
[TRANSPORT_BOUNDS.md](TRANSPORT_BOUNDS.md#webrtc-data-channel-inbound-bound).

### Outbound encoding

Both parties encode an outbound frame with Alcove's own BinaryPack encoder
(`encodeBinaryPackValue`, `packages/webrtc/src/binaryPackEncode.ts`)
rather than with `peerjs-js-binarypack`'s `pack`. It walks a frame's arrays and
objects with an explicit stack, so a frame's element count is bounded by memory;
the library's own packer descends one call frame per element and overflows the
sender's stack at roughly 7,800 matched records, well below what the inbound
bounds admit. The CLI calls it from its wire module; the browser installs it over
the PeerJS data connection's own encode step, leaving PeerJS's chunking and
buffering in place
(`apps/web/src/psi/transport/iterativePacking.ts`).

The wire is unchanged. The encoder emits the bytes the pinned packer emits,
marker for marker, for every value kind Alcove sends:

- null and undefined (`0xc0`), booleans (`0xc2`/`0xc3`).
- Integers on the packer's own ladder -- fixint, then the first unsigned or
  signed marker whose range holds the value -- and non-integral numbers as the
  packer's `double` (`0xcb`), whose exponent and fraction come from a logarithm
  and a truncating multiply rather than from the IEEE-754 bits.
- Strings as UTF-8 under `0xb0 + n` / `0xd8` / `0xd9`, byte arrays
  (`Uint8Array`, `ArrayBuffer`, any typed-array view) under `0xa0 + n` / `0xda`
  / `0xdb`.
- Arrays under `0x90 + n` / `0xdc` / `0xdd` and plain objects as maps under
  `0x80 + n` / `0xde` / `0xdf`, keys packed as strings in `Object.keys` order.

Above the count a 16-bit header can declare, the wider `array32` and `map32`
headers appear; the inbound scan and `unpack` already read both, so a frame
larger than the previous ceiling needs no negotiation. Any other value kind --
a `Date`, a `Map`, a class instance, a number outside the integer range -- is
refused with a `usage`-kind `ConnectionError` rather than guessed at, since a
guess that misses is a silently corrupt frame. Two more frame shapes are refused
so that no frame is written the packer would not have written whole: a value
that holds itself, which the packer meets as a stack overflow and the encoder as
a container already on the walk from the root, and an object with an own
`constructor` or `hasOwnProperty` key, each of which shadows a check the packer
makes -- it reads `value.constructor` to pick the kind and calls
`value.hasOwnProperty(key)` for each key of a map. The encoder refuses that
shadow outright, which is wider than the packer: the packer throws on all but
one of these shapes, and on the one it survives -- an own `hasOwnProperty` that
answers false for every key -- it writes a map header it fills with nothing.

### Lists of matched records

The lists naming matched records that a cascade sends -- each round's
association table and original-index list, each with the sending party's
grouping after it, and after the last round each party's mapped-element list,
the list it returns with the partner's rows, and its payload rows -- go in
parts on WebRTC as on file-sync, each part its own frame inside the
application-layer AEAD envelope (see
[Application-layer encryption](#application-layer-encryption)) and sized to the
partner's data-channel bound
([LINKAGE_MESSAGES.md, A list of matched records is sent in parts](LINKAGE_MESSAGES.md#a-list-of-matched-records-is-sent-in-parts)).
No list is bounded by one frame. One part's body holds at most 267,532,399
bytes under envelope version 2 and 267,532,635 under version 1, what one part
of a PSI set holds at `MAX_WEBRTC_FRAME_BYTES` with the application envelope
([LINKAGE_MESSAGES.md, The part size](LINKAGE_MESSAGES.md#a-psi-set-is-sent-in-parts)). A part
of any list but the payload rows is refused past the byte bound LINKAGE_MESSAGES.md
derives from the agreed terms and this party's own round, before its body is
read; the
data channel has reassembled the part by then, up to `MAX_WEBRTC_FRAME_BYTES`,
since no receive on this transport reads a frame under a tighter bound.

### Outbound pacing

The CLI hands a frame to the data channel a window at a time rather than all at
once:

- It stops handing over datagrams while the channel's `bufferedAmount` is at or
  above **1 MiB**, and resumes when the channel's `bufferedamountlow` event
  reports it at **256 KiB**.
- A send waiting on the window also re-reads the channel every **250 ms**, so
  it does not depend on that event firing.
- A frame larger than the window goes out over as many windows as it needs.
  Frames go out whole and in the order they were sent, one after another.

All three values are arbitrary working values, raised or lowered on request.
The window keeps the send path from depending on how werift handles an
unpaced burst, which differs between releases; the measurements on each
release and the re-check on a werift bump are in
[WEBRTC_STACK.md](WEBRTC_STACK.md#upgrading-the-cli-webrtc-peer-werift).

A send waiting on the window ends when the data channel leaves `open`, when the
peer connection fails or closes (a `disconnected` it recovers from does not end the wait), or when the connection closes, and the send
then fails with a transport error; nothing more of its frame is handed over.
The partner may hold the datagrams that went before, so a send cut after one of
them counts as one that may have arrived, and a payload cut so is owed an
exchange record. One cut with none of its datagrams handed over is owed none
([EXCHANGE_RECORD.md](EXCHANGE_RECORD.md#when-a-record-is-owed)).
Otherwise a send whose frame has not all been handed over fails once the
parked-receive budget below has elapsed from the send's start (1 h, or
`inactivity_timeout_ms`): the library bounds every send's hand-off by that value, and
the failure tears the connection down without sending the close sentinel. The
browser peer leaves pacing to PeerJS.

### The main thread on an open channel

The CLI's peer runs on the process's main thread, and it answers its partner's
ICE consent checks from that thread's event loop. Work that holds the thread
therefore counts against the thirty seconds or so in which an unanswered
partner calls the connection lost, and the two parties' holds add up
([WEBRTC_STACK.md](WEBRTC_STACK.md#the-behavioural-assumptions)).

- The PSI masking runs in a worker thread, off that event loop.
- A cascade or count-only round builds its set, a cascade round resolves its
  matches, and the single-pass replay walks each key's records, resolves their
  matches and builds its table, in paced stretches. So do the `many-to-many`
  closure check under either strategy and the check of the list the partner
  returns under a `many-to-many` cascade (`resolveRunGroupedReturn`). The pacer
  reads the clock every **1,024** records or pairs and yields to the event loop at the first such reading after
  **50 ms** of work (`packages/large-collections/src/eventLoop.ts`), so a stretch
  is meant to hold the thread for 50 ms plus the time of 1,024 records. Both
  values are arbitrary working values. Measured 2027-01-02 on the replay over 10
  keys with one record in 1,000 matched, the longest hold was 98 ms at 1,000,000
  records a side and 470 ms at 8,000,000. A paced pass stops at a yield once the
  connection has ended, with the error that ended it; only the check of the
  returned list runs to its end, so that a fault in the list is reported as the
  partner's.
- Some passes are not paced, and the time of each grows with the matched pairs,
  or with the records times the linkage keys. The longest ones are named here,
  not all of them. With the records times the keys: the index each single-pass
  party builds over its own values before the first masking
  (`getDistinctValuesAndIndices`). With the pairs: the rank check and the sorts
  inside each round's resolution (`roundCandidatePairSweep`), the two sorts and
  the count at the start of the `many-to-many` closure check, the copy and the
  sort at the start of the check of the returned list under `many-to-many`,
  building the cascade's table and its blocks, the sort that turns the
  single-pass receiver's table round for the sender and the copies made around it, the single-pass
  sender's check of the table it receives, and the check of the finished table
  before the payload (`assertMatchedPairsWellFormed`). The holds measured are in
  [The passes that are not paced](#the-passes-that-are-not-paced).
- Encoding and decoding a frame, and checking and sorting a round's matched
  positions, are not paced either: each is bounded by one frame or one index
  list. At 7,700,000 records a side the longest such hold measured was about 10 s
  on one host and about 12 s between two
  ([A round between two hosts](#a-round-between-two-hosts)), encoding and
  decoding the lists of matched records the parties exchange after the last
  round.
- The PSI sender's round start, from its `linking key N / M` line to its
  setup's encryption, is the paced set build followed by two unpaced steps:
  finishing the set, and copying its values to the PSI worker. Measured on one
  host over loopback (10 CPUs, 23 GiB, Linux arm64, Node v26.10.0), as the
  longest hold the sender's lag probe recorded from `linking key 1 / 4` to the
  end of that key's encryption, against the longest on the open channel for
  either party:

  | Records a side | Round start | Open channel, inviter and acceptor | Wall |
  | --- | --- | --- | --- |
  | 1,000,000 | under 1,000 ms | 1,355 ms and 1,168 ms | 229 s |
  | 2,000,000, first run | 425 ms | 3,251 ms and 3,005 ms | 401 s |
  | 2,000,000, second run | 533 ms | 2,437 ms and 2,484 ms | 379 s |
  | 4,000,000 | 347 ms | 7,011 ms and 8,328 ms | 888 s |

  The 1,000,000 run's probe recorded holds over 1 s only; the others recorded
  holds over 200 ms. At every size the longest hold on the open channel came
  after the last round, not at a round start.

### The passes that are not paced

Measured 2027-01-02 in a development container shared with other work (10 CPUs,
23 GiB, Linux arm64, Node v26.15.1). In the whole runs, under `many-to-many`,
every row held one shared value, and in the single-pass ones each party had an
event loop of its own in one process, over an in-memory channel:

| Run | Pairs | Longest hold | Where |
| --- | --- | --- | --- |
| Cascade, one party, its PSI round and its partner's messages simulated | 9,000,000 | 0.8 to 0.9 s in three runs | copying and sorting the returned list |
| Single-pass, receiver | 9,000,000 | 2.1 to 4.7 s in seven runs | sorting the table into the sender's row order and sending it |
| Single-pass, sender | 9,000,000 | 0.9 s | reading and checking the table it receives |

One function called directly:

| Function | Input | Time |
| --- | --- | --- |
| `getDistinctValuesAndIndices` | 1,000,000 records, 10 keys, every value distinct | 5.4 to 5.9 s in three runs |
| `resolveRunGroupedReturn`, paced | 4,000,000 pairs, two records a side on each matched value | 1.1 s, its longest hold 0.3 s |
| `assertMatchedPairsWellFormed` | 9,000,000 pairs, all on one local record | 1.6 s |
| `assertMatchedPairsWellFormed` | 9,000,000 pairs, one-to-one | 0.4 s |

### A round between two hosts

On 2026-10-03 two `alcove exchange` parties, one on each of two hosts on one
LAN, ran a cascade over `channel: webrtc` at 7,700,000 records a side through
the repository's broker, on commit 85704c19c. Both exited 0 with the expected
result. Each first-round set was past one frame, so it went in
[parts](LINKAGE_MESSAGES.md#a-psi-set-is-sent-in-parts); the logs do not state how
many. The same round with both parties on one host is in
[LINKAGE_MEMORY.md](LINKAGE_MEMORY.md#the-receive-ceiling).

- **Hosts.** The inviter, PSI sender, on a Linux container (Intel i3-14100,
  6 CPUs, 29 GiB); the acceptor, PSI receiver, on macOS (Apple M1 Max,
  10 CPUs, 32 GiB, on Wi-Fi). Node v26.8.2 on both.
- **Path.** Each party logged its data channel as opened over a host
  candidate pair, local host to remote host, across the LAN. No STUN or TURN
  path was exercised.
- **Round-trip time**, sender to receiver over 20 pings: 37 ms on average,
  211 ms at most.
- **Rounds.** The first round took 9 min 32 s and each later one about
  4 min 20 s; the fourth key's start to the connection's close took about
  6 min.

| Party | Wall time | Peak RSS | Longest main-thread hold on the open channel |
| --- | --- | --- | --- |
| Inviter, PSI sender, Linux | 1,488,196 ms | 15,325,048,832 bytes | 12,131 ms |
| Acceptor, PSI receiver, macOS | 1,486,794 ms | 17,052,188,672 bytes | 10,278 ms |

Peak RSS includes the party's PSI worker. Both longest holds came in the last
70 s of the run, after the fourth key's sets, and both are under the stress
test's 15,000 ms bound (`MAX_CONNECTED_LOOP_LAG_MS`), the sender's by under
3 s.

Both peaks are at or under the figures the stress test admits a host on at
this size, 15,353,800,000 bytes for the sender and 17,202,600,000 for the
receiver ([A party's memory](#a-partys-memory)), and are among the points
those figures are fitted to.

`apps/cli/test/stress/webrtcCompletion.stress.test.ts` drives the run in its
one-party-per-host mode, each host running its own party against the other.

### A party's memory

Measured 2026-10-08 on commit aa35fa977, on a Linux container rather than the
development container named elsewhere in this document (Intel Core i3-14100,
6 CPUs, 29 GiB, no swap, Ubuntu 24.04, Node v26.8.2): both parties on that
host over loopback, one run at a time, three runs at each size, driven by
`apps/cli/test/stress/webrtcCompletion.stress.test.ts` with
`ALCOVE_STRESS_COMPLETION_LOG_DIR` set, so that each party's memory was
sampled every 200 ms (`apps/cli/test/stress/peakMemoryReport.mjs`). A sample
states the process's resident set, the main thread's `process.memoryUsage()`
and each PSI worker's V8 heap in use. What no V8 heap counts is the rest: the
native PSI engine's allocations, the worker's external memory, memory the
allocator keeps after it is freed, and the process's code. In every run the
inviter was the PSI sender, and both parties exited 0 with the expected
result. The one-minute load average was 1.5 to 4.0 at the start of these nine
runs and 3.6 to 5.6 at their end; with the three runs on 1a0504a44 below, the
start range is 1.32 to 4.0.

Peak RSS is the process's high-water mark (`process.resourceUsage().maxRSS`),
PSI worker included. The components, in GB, are those of the sample with the
highest resident set in the run with the highest peak, which was within
0.17 GB of that peak: the main thread's V8 heap, the main thread's
ArrayBuffers, the PSI worker's V8 heap, and the rest. The sampler took 62% to
71% of the samples a 200 ms period gives, fewest at the largest size, so a
short rise can fall between samples; the peak RSS cannot. Where the peak fell
is read off the party's log lines around that sample, each logged when its
step ends.

| Records a side | Role | Peak RSS, highest of three | Lowest of three | Where | Main heap | Main ArrayBuffers | Worker | Rest |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 500,000 | sender | 1,278,431,232 | 1,181,716,480 | fourth key, end of its set's encryption | 0.48 | 0.04 | 0.03 | 0.72 |
| 500,000 | receiver | 1,628,418,048 | 1,570,697,216 | first key, the match | 0.36 | 0.08 | 0.41 | 0.73 |
| 1,000,000 | sender | 2,234,875,904 | 2,211,237,888 | first key, just after its encryption of the partner's set | 0.73 | 0.31 | 0.01 | 1.10 |
| 1,000,000 | receiver | 2,850,832,384 | 2,577,211,392 | first key, the match | 0.66 | 0.18 | 1.16 | 0.80 |
| 2,000,000 | sender | 4,104,716,288 | 4,072,054,784 | first key, end of its encryption of the partner's set | 1.33 | 0.30 | 1.58 | 0.73 |
| 2,000,000 | receiver | 4,781,133,824 | 4,507,717,632 | first key, the match | 1.30 | 0.37 | 1.21 | 1.90 |

Where the memory goes:

- **The first key holds the peak** in 17 of the 18 runs: the sender's at the
  end of its encryption of the receiver's set, the receiver's during the
  match. The one exception, a 500,000-record sender, peaked at the end of its
  own set's encryption in the fourth key, at 1,278,431,232 bytes against
  1,181,716,480 and 1,232,269,312 in the first key for the other two.
- **The main thread's heap** at the peak was 0.35 to 0.48 GB at 500,000
  records, 0.66 to 0.73 GB at 1,000,000 and 1.30 to 1.44 GB at 2,000,000.
  The history of what moved the peak is in
  [webrtc-memory-measurements.md](../notes/webrtc-memory-measurements.md).
- **The receiver's peak varies most.** Its three 1,000,000-record runs span
  273,620,992 bytes, the sender's 23,638,016. The worker's heap at the
  receiver's peak was 0.59 to 1.16 GB at 1,000,000 records, depending on
  how far into the match the peak fell.
- **The transport's buffers are small beside it.** The main thread's
  ArrayBuffers were at most 0.61 GB at a peak. They were highest just after
  the sender's encryption of the receiver's set left the worker for the
  channel: 295 to 315 bytes a record, measured on the P-256 suite, where an
  encoded element was 35 bytes; on the P-384 suite it is 49
  ([LINKAGE_MEMORY.md](LINKAGE_MEMORY.md#the-memory-ceiling-and-the-csv-intake-cap)).
  They hold the PSI sets the main thread passes between the worker and the
  channel, both directions' framing copies, and werift's datagrams. Of
  those, the send window stops handing datagrams to werift at 1 MiB buffered
  ([Outbound pacing](#outbound-pacing)); encoding a frame into its chunk
  datagrams holds one more copy of the frame, and reassembling one holds the
  chunks' slices beside the joined frame until it completes, two copies
  (measured on a 35 MB frame).
- **The PSI round**, the worker and the rest together, was at most 3.11 GB
  at a peak, the 2,000,000 receiver's during the first key's match.

**The figure.** The stress test weighs a party at a fixed part plus a cost a
record, per PSI role (`WEBRTC_PARTY_MEMORY`,
`apps/cli/test/stress/webrtcCompletion.stress.test.ts`), and a run of both
parties on one host at the sum of the two:

| Role | Fixed part | Bytes a record |
| --- | --- | --- |
| Sender | 308,000,000 | 1,954 |
| Receiver | 740,000,000 | 2,138 |

The cost a record is the least-squares slope of peak RSS against the records
a side over thirteen peaks a role, rounded to a byte: the nine runs above,
the three 1,000,000-record runs on 1a0504a44, and the round between two hosts
at 7,700,000 ([A round between two hosts](#a-round-between-two-hosts)). The
fixed part is the least that puts all thirteen peaks at or under the line,
rounded up to a megabyte. A 1,000,000-record run on 1a0504a44 sets it for
both roles, so the receiver's figure there is 27,520 bytes over its highest
peak.

The two-host round was measured on 2026-10-03 on commit 85704c19c, before
80452d2c3 moved the peak, and has not been measured since. It stays among
the fitted points: fitted to the twelve 2026-10-08 runs alone, the figures
at 7,700,000 records fall 2.4% (sender) and 3.8% (receiver) under its peaks,
and the receiver's peak at 1,000,000 records did not fall with that commit.

Against the highest of all thirteen fitted peaks a role at each size, which
at 1,000,000 records includes the three runs on 1a0504a44 on 2026-10-08, so
those two rows are not the highest-of-three peaks in the first table:

| Records a side | Sender figure | Over the peak | Receiver figure | Over the peak |
| --- | --- | --- | --- | --- |
| 500,000 | 1,285,000,000 | 0.5% | 1,809,000,000 | 11% |
| 1,000,000 | 2,262,000,000 | 0.04% | 2,878,000,000 | 0.001% |
| 2,000,000 | 4,216,000,000 | 2.7% | 5,016,000,000 | 4.9% |
| 7,700,000, two hosts, 2026-10-03 | 15,353,800,000 | 0.19% | 17,202,600,000 | 0.88% |

The round at 7,700,000 with both parties on one macOS host
([LINKAGE_MEMORY.md](LINKAGE_MEMORY.md#the-receive-ceiling)) peaked at 12,180,897,792
bytes (sender) and 13,268,779,008 (receiver), under both figures and not
among the fitted points. A file-sync party's figure on the P-256 suite these
peaks were measured on, the CLI's round budget of `271,000,000 + 1,176 * n`
bytes plus 754 bytes a record, is 8% to 24% under every fitted receiver peak, and from 4.6% over to 3.3% under the fitted sender peaks.

The role is decided at the terms exchange, after the gate: with equal record
counts the inviter resolves as the PSI sender. Each run checks the role each
party logs against the one it was weighed at.

**The CLI's own check.** The pre-contact check and the partner's-round check
([FILE_SYNC_MEMORY.md, Memory a PSI round needs](FILE_SYNC_MEMORY.md#memory-a-psi-round-needs))
weigh the PSI round, `358,000,000 + 307 * n` bytes, and this party's input,
80 MB and 240 bytes a record, with only a share of the 80 MB under 250,000
records, figures measured on file-sync runs
([FILE_SYNC_MEMORY.md, The input beside the round](FILE_SYNC_MEMORY.md#the-input-beside-the-round)).
No WebRTC peak has been fitted on the P-384 suite, nor with the parsed records
and their cleaned values held as bytes, as the CLI holds them; the peaks above
are of builds that held them as strings on the main thread's heap, which takes
more. A set of one part is copied to the PSI worker over WebRTC and moved to it
over file-sync
([FILE_SYNC_MEMORY.md, The hand-off to the worker](FILE_SYNC_MEMORY.md#the-hand-off-to-the-worker)),
which the figures do not count. The channel's own buffers,
above, are outside the check, so a WebRTC party can run out of memory with no
warning. The round's figure alone sizes the PSI worker's heap ceiling.

### A connection that ends during a round

The exchange reads the connection's terminal state
(`MessageConnection.terminated`). A half-close counts as ended even while
frames the partner sent before it remain to be read, because nothing can be
sent after it.

- A paced pass stops at its next yield with the error that ended the
  connection, so a party whose partner is lost while it builds or resolves a
  round fails within one stretch.
- A crypto step does not start once the connection has ended: the party fails
  at once with the error that ended it.
- A crypto step already handed to the PSI worker stops at its next chunk
  or response piece boundary, so the party logs a warning naming the loss
  when it happens and fails with the connection's error within one masking
  chunk during encryption, or one response piece during the match -- for a
  match whose response is one piece, the whole match. A count-only round's
  search, which follows the last piece, stops at its next report, about once
  a second. A native call cannot be interrupted, so the
  worker looks for the stop between calls
  ([THIRD_PARTY_CODE.md](THIRD_PARTY_CODE.md#the-vendored-openminedpsijs-addon)
  states the stop mechanism). A browser party without `SharedArrayBuffer`
  runs the step to its end before failing.

In the PSI phase, where the partner's abort had arrived before the end, the
run ends on that abort in place of the connection's error
([TRANSPORT_BOUNDS.md, A message too large to join](TRANSPORT_BOUNDS.md#a-message-too-large-to-join)).

Measured at 4,000,000 records a side on the host above, with the acceptor
killed 2 s after the inviter's `linking key 1 / 4`, during its set build: the
inviter exited 69 1.7 s later.

## Message delivery and teardown

Each channel passes messages through a common transport contract, stated here
for every channel. A completed send does not mean the peer has received the
message; there is no end-to-end delivery acknowledgement at this layer. Every
channel must guarantee that the final frame of an exchange survives a clean
connection close, in one of two ways:

- **A durable send with a draining close.** The file-based channels, SFTP and
  shared folder, work this way
  ([FILE_SYNC.md](FILE_SYNC.md#message-delivery-and-teardown)).
- **A delivering close.** WebRTC works this way ([The clean
  close](#the-clean-close)), and so does the [WebSocket
  relay](WEBSOCKET_RELAY.md#close). A send hands the message to the data channel
  or the relay's socket and returns before it is on the wire, so the final frame
  is protected by the close: a clean close must not tear the connection down
  until what was handed over has reached the peer. A close caused by an error
  discards buffered outbound writes.

A clean close over WebRTC or the WebSocket relay must not be replaced by an
abrupt teardown that bypasses it.

Any new channel added to the project must provide one of these two: a durable
send with a draining close, or a clean close that delivers. A transport that
does neither silently drops the final frame of an exchange. The same rule is
recorded for implementors in the `Connection` and `TransportHooks` interface
documentation in the library.

Inbound, a frame that has already arrived and been buffered is handed to a
waiting `receive()` before any terminal error is reported, whether the
connection ended in a clean half-close or an abnormal drop. An errored close
discards pending outbound writes, never a received frame in the inbound queue.
This is behavior of the shared message queue above every channel, recorded in
the `TransportControls` interface documentation.

Each transport wires its own terminal events to the queue's controls. WebRTC and
the [WebSocket relay](WEBSOCKET_RELAY.md#the-client) are the close-capable
channels, WebRTC in an implementation for each application
(`apps/web/src/psi/transport/peerMessageConnection.ts` and
`apps/cli/src/connection/webrtc/webrtcMessageConnection.ts`) and the relay in
one for both (`packages/relay/src/websocketRelayClient.ts`): each maps the
peer's clean close to `finish()` (the clean half-close, which drains a queued
final frame before the close is reported) and an error to `fail()` (the abnormal
drop). The file-based channels report only `fail()`. Teardown stays driven
through the queue's `finish()`/`fail()` controls, not a shared
`Connection.close` event: a broadcast event reaches only a listener already
attached, so a close with no listener would drop a frame.

### Error handling

As the communication channels in use guarantee message correctness, any message
that fails to validate indicates a deviation from the protocol and results in
program termination.

Terminal failures are tagged with a `ConnectionErrorKind` (the kinds and their
meanings are documented on that type in the library) so a consumer can branch on
the cause. An intentional local close is reported as `"closed"` (nothing went
wrong on this side), while a clean remote close, a dropped link, and a peer
timeout are all reported as `"transport"` (the link ended; a retry is
reasonable). A partner that deviates from the protocol is reported as
`"protocol"` -- a message that fails to validate, a value outside the range the
agreed terms fix, or a payload disclosure other than the one consented to --
which is terminal. The rationale for that taxonomy is in [the
`ConnectionErrorKind` taxonomy
note](../notes/connection-error-kind-taxonomy.md).

## The clean close

The close sentinel is a `__peerData` close object sent through the same
reliable, ordered channel, which necessarily places it behind every frame
already handed to `send`. The *peer* closes on receipt.

Queuing the sentinel is not delivering the frames in front of it. PeerJS's own
clean close returns the moment the sentinel is queued, with the final frame
still in the sender's outbound buffer -- measured in Chromium at 8.4 MB of a 16
MiB frame still buffered when the close returned, and the peer reading that
frame 1.3 s later. A close that returns there has reported delivery for bytes
that have not left. Both implementations therefore wait, each on the strongest
signal its stack exposes, and the wait is the delivery guarantee rather than
hygiene.

**The web app** waits for the peer to close the data channel. The peer does that
on reading the sentinel, and the ordered channel places the sentinel behind
every frame already handed to `send`, so the local channel's `close` event is
the peer's receipt of the final frame. That event is the peer's and not this
side's: PeerJS leaves the local channel open on a flushing close (measured:
still `open` after an eight-second window against a peer patched not to close,
with `bufferedAmount` having reached zero early in it). Nothing is torn down
afterwards -- a browser peer has no reason to, and no SCTP-level drain to do
better with.

**The CLI** cannot leave the connection standing, so it drains to
acknowledgement and then tears down:

1. Wait until the peer has acknowledged every byte already handed to the
   channel, then
2. send the sentinel, wait until it has been transmitted (not acknowledged -- a
   peer closes on reading it and stops acknowledging at exactly that point),
   then
3. close the data channel, wait for that close to complete, and only then tear
   down.

Step 2 sends the sentinel only while the channel is still open and the link
still connected: a send on a channel that has left `open` is queued and never
delivered.

A step 1 that ends without the acknowledgement -- on the close drain budget, or
on the link going -- still runs steps 2 and 3 and tears down, and the close then
rejects with a `transport` error naming which of the two it was, rather than
reporting a clean close. A run whose exchange completed shows it to the operator
as a warning that the partner may not have the last message; its exit status
is unchanged.

Step 3 is what the partner's own wait ends on, and it runs on both halves of a
clean close -- the one this side asks for and the one it answers on reading the
peer's sentinel. The channel's close is the whole of the delivery signal a
browser partner gets: PeerJS takes a receipt off its channel closing, never off
anything sent back to it. A peer connection torn down under a still-open channel
reaches that partner as no close at all -- and as no sentinel either, since
handing the sentinel to the wire is not the peer having it -- leaving it to wait
out ICE. Waiting for the channel's close to complete is the confirmation that
everything ahead of it arrived. The wait is bounded, and it ends early when the
peer connection is already no longer up -- which covers a partner detected as
gone before the close began. It is not the usual reading of a partner that
vanishes: werift takes the connection to `failed` about thirty seconds after a
peer disappears, so a partner lost during the teardown itself costs the whole
ceiling. On the way werift reports `disconnected`, which the partner's packets
arriving again undo; they do not undo `failed`. The channel can also open while
werift still reports `connecting`. So once the channel is open the CLI treats
`failed` and `closed` as the partner lost and every other state as still up;
`apps/cli/test/unit/connection/webrtcPostOpenLoss.test.ts` drives the states on
a loopback pair, and `apps/cli/test/integration/webrtc/pathSilence.test.ts` an
exchange that continues across `disconnected`.

The condition in step 1 is the SCTP association's send and unacknowledged queues
both being empty. It is not the channel's `bufferedAmount`: that
counter reaches zero while chunks are still unacknowledged, and a close gated on
it loses them -- measured at roughly one frame in three over a loopback channel
with no packet loss at all. This is the acknowledgement the flushing-close half
of the delivery contract requires; "flush the local buffer" is not sufficient on
this transport (see
[Message delivery and teardown](#message-delivery-and-teardown)).

Every wait above also ends when there is nothing live left to deliver over, so a
partner that crashed produces a teardown rather than a wait as long as the
ceiling. For the web that is the peer connection reaching `failed` (ICE gave up
on the peer) or `closed` (this side tore its own link down); a transient
`disconnected` is not terminal, because the frame is still in flight while ICE
recovers.

A teardown on this side reaches the wait as the channel closing, not as a state
change -- closing a peer connection fires no state event, measured on Chromium,
the one engine the browser suite drives -- and the channel closing is otherwise
the peer's receipt. The web wait therefore reads the link at that event rather
than taking the close at face value.

A dead link is not the whole reading, because the peer's close ends this side's
link too: PeerJS closes this side's peer connection as its handling of the
peer's in-band close sentinel, in the same call, before the channel's `closing`
fires. Both parties closing a healthy exchange therefore each reach `closing` on
a link of their own closing, which is the signature of a teardown on the one
ending that lost nothing -- measured on a real pair in Chromium. What separates
the two is whether the end was PeerJS's own doing. PeerJS clears `open` whenever
it itself ends the connection -- reading the peer's close sentinel, this side's
own close call, or its own cleanup on a signaling leave naming this peer, an
inbound OFFER echoing the live connection, ICE reaching failed or closed, or a
send error. So a cleared flag at `closing` means a PeerJS-mediated end and
is treated as the peer's close. Only an end that bypasses PeerJS -- this side's
raw peer-connection teardown -- reports the loss. A partner who ends the link
through signaling (a relayed leave) mid-drain is therefore also treated as the
receipt; the close remains no proof of delivery. So the no-live-peer exit is
taken for a channel that starts closing on a link already gone with no peer
close in hand; a link the peer's own close ended is the peer's receipt.

A CLI partner reaches the same reading by the other route. It closes the data
channel rather than ending the link through signaling, so the channel starts
closing on a link that is still up and that PeerJS has not ended -- a live link
with no teardown of this side's behind it, which the reading takes as the peer's
close. Both routes are measured: the browser pair in
`apps/web/test/browser/webrtcCloseDelivery.test.ts`, and the CLI-to-browser pair
by the live leg.

A partner that closes FIRST leaves no wait to take at all: PeerJS ends the
connection on reading the sentinel, so this side's own close finds it already
ended and starts no drain. The operator is told nothing, which is what the
peer's close means here too. A connection that ended any other way is reported
([A connection that ends before the close](#a-connection-that-ends-before-the-close)).

A completed `close` arriving with no `closing` before it is still read as the
peer's, because a link state read after a close has completed no longer says
whether the link died before the close or in answer to it, and a doubt invented
about a healthy exchange is the worse error. The reading is therefore inert on a
stack that never fires `closing`: every close is treated as the peer's there,
the pre-reading behavior -- the stated limit of this discrimination. The
healthy-exchange reading also assumes the engine dispatches the channel's
`closing` as a queued task after the synchronous close call, as spec-conforming
engines do and as Chromium, the one engine the browser suite drives, measures;
an engine dispatching it synchronously inside the peer connection's close would
report a spurious loss on every healthy exchange there.

The web wait also ends when the run itself is cancelled. Up to the ceiling the
wait's length is the peer's to choose -- it holds the wait simply by keeping ICE
alive and never reading the sentinel -- so an operator who cancels does not spend
it. Nor does the drain gate what the run already has: the web app reports its
result and its downloads first and drains afterwards, so a peer that never reads
the sentinel delays neither.

Exactly one exit of the web wait gives a delivery signal: the peer's own close.
Every other exit leaves the partner's copy in doubt on a run whose result this
side has already reported, so the web app raises a non-fatal warning on each of
them. The run's result stands either way; what the operator is told is that the
partner may not have taken the final frame, and to check that their exchange
finished.

The wording follows the exit, because the exits do not mean the same thing:

| Exit | What the operator is told |
| ---- | ------------------------- |
| The peer closed the channel | Nothing -- that close is the delivery signal |
| The ceiling ran out | The partner never confirmed taking the final message within the wait, so their exchange may have ended without it |
| Nothing live is left to deliver over -- the peer connection failed, this side tore it down, the channel was already out of `open`, or the connection [ended before the close](#a-connection-that-ends-before-the-close) with the last message unconfirmed | The connection closed before the partner could confirm, so they may or may not have received it |
| The run was cancelled while the wait stood | The same wording as a connection that closed: the cancel cuts the wait rather than letting it run out, and what the partner got is as unknowable either way. A cancelled run's notice is withheld anyway (below), so this is what the exit means rather than what an operator reads |

The notice is best-effort in two ways. It reaches the operator only when the
drain ends while the run is still on screen, so an operator who leaves as the
results render is told nothing. And it speaks for a run that succeeded here, so a
run that already failed or was cancelled drains the same close silently -- it has
told the operator something stronger already.

A close signal is not proof the partner's application read what was behind it: a
peer that closes without draining its inbound queue is indistinguishable from one
that read everything. The partner's peer connection torn down by their page
rather than by reading the sentinel resets its stream gracefully -- measured in
Chromium, and pinned in `apps/web/test/browser/webrtcCloseDelivery.test.ts` -- so
that teardown arrives here as the same close. The state of the link, read
together with whether the peer's own close accounts for it, is what tells a
close apart from a teardown, and only this side's link is visible here: it
separates a teardown of this side's that the peer had no part in (above) and can
say nothing about the partner's. That is also why the cancellation is an exit of
its own rather than whatever the teardown behind it does to the channel: a cancel
folded into an exit of the link's would report the link's story for a wait the
operator cut.

What no close can cover is a sender whose stack goes away before its bytes do:
tearing the peer connection down as the close returns delivered nothing at all
-- measured at zero frames of two received, four rounds out of four. A browser
tab closed the instant the results appear does the same thing to a frame still
buffered. Waiting narrows that window to the delivery itself rather than
leaving it open for the length of the transfer, and a teardown that lands inside
it while this page keeps running is reported as the loss it is rather than as a
delivery.

### A connection that ends before the close

A run writes its results between its last message and its close, and the
connection can end in that window. The close then has nothing to wait on, and
reports the last message as unconfirmed, as a link lost during the wait is
reported, unless one of these holds:

- **The partner's close sentinel was read.** A partner that completed the
  exchange closes only after reading everything this side sent.
- **The partner's answer showed it.** In the payload swap and the signed-receipt
  swap the handshake initiator sends first, and the responder sends its own
  message only after reading the initiator's. So an initiator that has the answer
  has nothing unconfirmed, however the connection ends. The responder sends the
  last message of every exchange and gets no answer to it.
- **The CLI only: the partner had acknowledged every byte** when the connection
  ended, the condition step 1 of its close waits for. Queues that cannot be
  read at that point show no acknowledgement. This is the data channel's own
  acknowledgement, which a WebSocket relay connection does not have.

A channel that closes with no sentinel read confirms nothing here, although the
web app's wait takes such a close as the receipt: ahead of this side's own
sentinel, the partner's close answers nothing.

**A stated limit: a partner that stopped its own run.** A partner that fails or
is cancelled after sending its last message and before reading this side's closes
with the same sentinel as one that finished, so the close reports nothing. Nor
does the CLI's over a data channel where the partner's program ended after its
connection had acknowledged the bytes and before it read them.

### What each side's wait costs, measured

The two waits above are specified against what each stack exposes, not against a
duration. What they cost when a CLI party and a browser party close the same
healthy exchange is measured by the live leg
([docs/TESTING.md](../TESTING.md#live-webrtc-leg)), which prints both numbers on
every run. The leg gates on the browser party's exit, read against which party
closed first, rather than on either duration, and holds that party's wait under a ceiling set between the two
outcomes it separates: a wait the partner's close ends costs milliseconds, and
one left to end on ICE giving up costs 15 s or more. The durations stay a
tracked limit -- read across runs, with any tighter bound a later decision taken
against the spread rather than against one measurement.

| Side | What it waits for | Measured |
| ---- | ----------------- | -------- |
| The CLI party | The data channel's own close completing, once the peer has the frames ahead of it | under 100 ms |
| The browser party | The peer to close the data channel | under 50 ms, ending on the peer's close |

Conditions, over ten runs: two parties on one machine over a loopback host
candidate, six records between them, Chromium against the shipped CLI
transport, in the development container. The browser party usually reaches its
close first here, so the CLI party's number is usually the half that answers a
sentinel; the half that sends one adds the drain to acknowledgement and the
sentinel ahead of the same channel close, and moves with the data still
unacknowledged on a wide-area link and a real dataset. Neither moves the browser
party's number, which is not a function of the data. Both are round-trip waits
between two processes on one machine, so both rise with load on it -- a
contended container has put either several times higher.

So a completed CLI-to-browser exchange leaves the browser operator no notice
about a partner who may not have taken the final frame: the CLI party's close
either ends the wait or precedes it, and neither is a doubt.

## ICE

A configured `iceServers` list holding a `stun` url replaces the built-in STUN
default rather than adding to it. A run uses the list's first STUN url and its
first TURN url, and no other. Where the list holds no STUN url, a first TURN url
that is a `turn:` url over UDP stands in for STUN, at the same host and port,
and a first TURN url that is a `turns:` url or sets `transport=tcp` leaves the
default in use. An empty or absent list means "use the default"; it does not mean
"no STUN". The consequences for an operator -- what the default discloses, and
the unreachable-entry idiom for gathering host candidates only -- are in
[STUN, and what it discloses](../CLI.md#stun-and-what-it-discloses).

Every run gathers host, server-reflexive and relay candidates, so ICE can pair
a direct or server-reflexive path and falls back to a relay where none works.

A `turn` entry gives relay candidates only where the transport keeps it, and
the connection schema accepts no url the transport would drop, and refuses a
few it would keep (a repeated `transport` parameter, whose first occurrence the
transport reads) rather than rest on which occurrence is read. The transport
reads a turn url's `transport` parameter itself and refuses the whole entry
over a value it does not support, continuing without it, so the run loses
that relay with nothing stated. So the schema accepts a url that leaves `transport` unset or
sets it to lowercase `tcp`, and `udp` on a `turn:` url; every other value --
another protocol, an uppercase spelling, an empty one, or `udp` on a `turns:`
url -- is refused at parse. A url setting the parameter more than once is held
to the same rule at every occurrence, rather than resting on the transport
reading the first. Which values the transport keeps is measured per form in
`apps/cli/test/integration/webrtc/webrtcTurnUrlTransport.test.ts`, which
the grammar in `packages/connection-settings/src/connection.ts` is drawn from.

The connection schema's webrtc member is a strict object: a key it does not
define is refused at parse, naming the key in the snake_case the document
writes, rather than stripped. A dropped `allowed_relays` would leave a run
that named the relays it may use contacting every relay it lists, with
nothing stating that it had -- the reason `authentication` is strict as well
(`packages/connection-settings/src/connection.ts`).

A CLI rendezvous that fails with both parties present -- the peer connection
reporting `failed`, or the channel-open budget running out -- fails with the
[`no-direct-connection`](CLI_EVENTS.md#the-failure-cause) cause, whose
`relay` states what the run had of a relay, and names which of the two it was
as the first link of its cause chain. Beneath that it reports the
candidate types this side gathered, the types the partner sent, and how many
candidate pairs were tried, each on a labelled cause link of its own, so a
relay that was never gathered is distinguishable from one that was and still
found no path. A rendezvous whose budget runs out after an earlier attempt
reached the partner fails with the same cause and that attempt's report, whose
first link adds that the wait then ended. One whose budget runs out with no
attempt having reached the partner, or that ends on the partner's `LEAVE` or on
the data channel closing before it opened, reports no candidate detail. What an operator does with that answer is in [CLI.md](../CLI.md#webrtc-exchanges).

`connection.provider_options` is inert on this channel: no transport on either
side reads it, so no key in it reaches the PeerJS client, the peer connection,
or the ICE configuration above, and the only honored form of the map is the SFTP
channel's, filtered through a default-deny allowlist
([EXCHANGE_REFERENCE.md](../EXCHANGE_REFERENCE.md#connectionprovider_options)).
`npm run check:webrtc-provider-options-unread` holds that claim: it scans the
CLI's and web app's WebRTC sources for a read of the option and fails the moment
one appears. That allowlist rather than a verbatim passthrough is what a
consumer here would be held to, since an opaque map reaching the broker or peer
options could otherwise move where this side connects.

## Application-layer encryption

The `webrtc` channel states `request_encryption: true` from the CLI and from
the web peer, so every exchange is wrapped: every frame after the key exchange
is an AEAD envelope. The rationale is in
[CHANNEL_SECURITY.md](CHANNEL_SECURITY.md#which-channels-request-it).

## Budgets

Every value below is a ceiling, not a wait: each returns as soon as its
condition holds.

| Budget | Default | What it bounds |
| ------ | ------- | -------------- |
| Broker registration | 30 s | Opening the signaling socket and receiving `OPEN` |
| Rendezvous | 10 min | Both parties finding each other; human-timescale, because one operator may start well before the other. A CLI party waits it out in connection attempts |
| Connection attempt | 10 min | One CLI connection attempt's wait for the partner's session description, from its registration; the last attempt of a wait runs up to half as long again. At most a quarter of a minted relay credential's one-hour lifetime; a partner met at the end of the longest attempt has about 42 minutes of the credential left, three quarters of the lifetime less the ID-taken retry window, the broker registration and the channel-open budgets |
| Attempt offer quiet period | 30 s | The end of a CLI connection attempt that another follows, in which the acceptor sends no offer; above the broker's 5 to 6 s hold of an offer plus the time a partner takes to answer it |
| ID-taken retry window | 2 min | How long a registration that is answered `ID-TAKEN` is tried again, on either side and in both applications, not counting a registration already under way at its end; above the broker's 90 s liveness timeout for a socket that vanished without closing |
| Minimum offer re-send interval | 10 s | The least time between two sends of the CLI acceptor's offer on an `EXPIRE`; above the broker's 5 to 6 s hold, so a copy sent on an `EXPIRE` is never held beside the one before it |
| Unreported offer re-send | 30 s | How long the CLI acceptor waits after sending its offer for an answer or an `EXPIRE` before sending it again; far above the broker's 5 to 6 s report of an undelivered frame, so the copy it replaces is no longer held |
| Channel open | 30 s | The data channel opening once both descriptions are exchanged; reaching it means the peer is present but no candidate pair worked. On a run that lists WebSocket relays, its first expiry, on any attempt of a CLI run, also sends this side's start there ([Falling back to the WebSocket relay](#falling-back-to-the-websocket-relay)). An arbitrary working value: no time for a channel to open was measured on either runtime |
| Parked receive | 1 h | Peer silence on an open channel, each frame that arrives restarting it; through the PSI phase the partner's still-working frames restart it ([The wait through a partner's PSI step](#the-wait-through-a-partners-psi-step)) |
| Partner silence | 2 min (`PARTNER_SILENCE_BOUND_MS`) | A parked receive with nothing arriving, each part of a frame restarting it, from the partner's first still-working frame to the end of this party's PSI phase. A working value measured only in part in a real browser ([The wait through a partner's PSI step](#the-wait-through-a-partners-psi-step)) |
| Still-working interval | 30 s (`STILL_WORKING_INTERVAL_MS`) | The longest this party goes without sending through its PSI phase. A working value measured only in part in a real browser ([The wait through a partner's PSI step](#the-wait-through-a-partners-psi-step)) |
| Partner progress gap | 15 s (`PARTNER_PROGRESS_MIN_GAP_MS`) | The least time between two deliveries of the partner's progress figure to the application, whatever rate the partner sends at. A working value: half the interval, so a partner sending one frame per interval is never held back |
| Close drain | 5 min | The clean close's wait above -- the CLI's acknowledgement drain, the web's wait for the peer's close -- sized from the largest admissible frame and the measured send rate |
| Sentinel hand-off | 2 s | Getting the close sentinel itself onto the wire |
| Channel close | 2 s | The data channel's own close completing on a clean close -- the peer answering the stream reset. A partner that goes during the teardown spends it whole, ICE being slower than this to call the link dead; reaching it closes the session anyway |
| ICE statistics | 2 s | Collecting the candidate report a failure or an open channel is described by; expiring costs the description, not the outcome |
| Transport teardown | 6 min | The whole close of this transport at the run's own teardown point, above the sum of the close drain, sentinel hand-off, channel close and ICE statistics budgets in this table |
| Signaling certificate check | 5 s | The handshake that answers whether a `wss://` socket that failed before registering failed on its certificate; a socket that drops after registering is not asked about, having completed that handshake already, and neither is one that went through the network's proxy, whose dial the handshake does not follow |

The teardown ceiling is the run's, not this transport's: it is applied at the channel-independent point where a run closes what it opened, and every channel declares a value there above its own teardown budgets (the file-based channels' is in [FILE_SYNC_RUN.md](FILE_SYNC_RUN.md)). The close runs after the run's terminal event, so reaching the ceiling stops the wait and states the elapsed time and the resource kinds still holding the process on the operator log at error level, never on the event stream, which ends at that terminal event ([CLI_EVENTS.md](CLI_EVENTS.md#terminal-event-guarantees)); it changes no exit code. Nothing local is inside it: the result, the exchange record and the receipt are written and awaited before cleanup begins, each with no budget of its own where it goes to a path. The one local wait that is bounded is a result streamed to stdout, whose drain and its outcome are in [CLI_EVENTS.md](CLI_EVENTS.md#error-categories).

Once the run's own work and its teardown are finished, the process returns within **3 s**. A clean event loop exits at once and says nothing -- measured from the command settling to natural exit, a completed two-party `filedrop` exchange drained in 0-1 ms across ten party-runs -- and a loop still held at the budget names the resource kinds still armed on stderr and exits with the status the run already resolved. The handle that held it is not released or swept: a run that reports what held it is how the next one is found. A run that failed on the progress timeout ([SINGLE_PASS_CEILING.md](SINGLE_PASS_CEILING.md#the-single-pass-dataset-ceiling-receiver-memory-and-masking-compute), "The progress timeout") with its PSI worker still inside its call exits at the budget with no such line, since its error has already reported what holds it.

`connection.options.peer_timeout_ms`, when set, replaces the rendezvous budget,
and `connection.options.inactivity_timeout_ms` the parked-receive budget: the
first bounds the partner's arrival, the second a present partner's silence. An
online `alcove invite` sets the rendezvous budget itself, to the time left until
the invitation expires or a shorter `--accept-timeout`. No setting reaches the
channel-open budget. Once both descriptions are exchanged
the partner is present, so a channel that still does not open is a network path
failure rather than a late partner, and it is held to the fixed ceiling above
whatever the two settings around it are.

An interrupt (SIGINT or SIGTERM) does not wait any of them out. The run passes
the transport an abort signal, and the rendezvous fails and tears down the
broker socket and the peer connection on it, so a party that interrupts while
waiting for its partner exits at once rather than at the end of the rendezvous
budget.

A configured relay leaves no timer behind on this side. werift keeps a TURN
allocation alive by re-sending refresh on a timer armed from the lifetime the
relay granted, and tearing the peer connection down disarms it, so a relayed
run returns as an unrelayed one does
([WEBRTC_STACK.md](WEBRTC_STACK.md#the-behavioural-assumptions)). The
relay holds each allocation until the lifetime it granted ends, about 600 s,
since no teardown releases it: a CLI wait of several connection attempts leaves
one or two at a time while attempts run the 10-minute attempt budget, and
otherwise one for each attempt started within that lifetime, as when a partner
restarting under new connection ids starts them sooner.

Three CLI bounds are memory rather than time, all on inbound signaling: a
signaling frame is refused above 256 KiB of UTF-8 before it is parsed; at
most 128 remote candidates are held per connection while that connection's
remote description is not yet applied; and at most 128 remote candidates are
applied per connection attempt, the held ones included. A candidate past
either candidate cap is dropped silently. A candidate counts against the
applied cap from the moment it is handed to the ICE agent until the agent
settles it, so a burst of candidates the agent will reject, arriving in
one tick, can hold the budget until they settle.

A signaling frame over 256 KiB, or one that is not text, ends the signaling
socket as a `transport` failure. The CLI checks that cap on a frame already
received whole; [PARSED_INPUT_BOUNDS.md](PARSED_INPUT_BOUNDS.md) states the
memory one such frame costs.

The browser peer holds its own signaling intake to the first two bounds: a
frame over 256 KiB of UTF-8 is refused unparsed, the peer reporting a
`server-error` naming the limit and leaving the signaling server; and at most
128 messages held for a connection not yet set up are kept, surplus dropped
silently, counted across every pending connection id together where the
CLI's held-candidate cap above is per connection. The two apps define both
values separately.

The browser peer has no counterpart to the CLI's cap on applied candidates:
PeerJS hands every `CANDIDATE` it reads to the peer connection's
`addIceCandidate` as it arrives, and capping that means wrapping a PeerJS
internal, so it is a stated limit rather than a bound. Each candidate is held
to the signaling frame bound; how many are applied is left to the browser's
own ICE agent.

### The wait through a partner's PSI step

A partner computing a PSI step sends no PSI frame until the step ends. So that
a step of any length is waited through, and a partner that stops is found
within minutes, each party sends still-working frames through its PSI phase
([LINKAGE_MESSAGES.md](LINKAGE_MESSAGES.md#the-still-working-frame)), and the waiting party
ends the run when they stop.

- **Where it applies.** The web and CLI WebRTC transports and both WebSocket
  relay clients. The file-sync channels send none, and a file-sync run's wait
  through a partner step is set from the two parties' counts
  ([FILE_SYNC_RUN.md](FILE_SYNC_RUN.md#the-wait-through-a-partners-psi-step)).
- **Sending.** A party sends one when its PSI phase starts, before its PSI
  engine is built, and then whenever the still-working interval, 30 s, passes
  with nothing sent. Every send through the phase goes through one queue, so a
  still-working send never overlaps another. It stops, once a send in flight
  settles, when the phase ends, on success, failure or cancellation, or when
  the party sends an abort. Each frame after the first states the party's
  progress through its crypto operation in flight, read when the frame is sent
  ([LINKAGE_MESSAGES.md](LINKAGE_MESSAGES.md#the-still-working-frame)).
- **Showing the partner's figure.** The partner's figure reaches the
  application only while the party waits in a receive, and at most once per
  15 s, whatever rate the partner sends at. A frame with no figure, a data
  frame, and the end of the receive each clear a figure shown, so a figure is
  never left on screen after the wait. A figure read from the queue while the
  party computes is kept, and shown when the party next waits if nothing else
  is queued by then.
- **Waiting.** The partner's first still-working frame arms the partner-silence
  bound, 2 min, on a parked receive: a receive with nothing arriving for that
  long ends the run with the `partner-stopped-responding` cause ([CLI_EVENTS.md](CLI_EVENTS.md)),
  "Your partner stopped responding during matching: nothing arrived from them
  for 2 minutes." Each frame and each part of a frame being reassembled
  restarts it, so a large frame on a slow link is not cut off. The end of this
  party's own PSI phase clears it.
- **The whole-frame budget still runs.** The parked-receive budget, 1 h or
  `inactivity_timeout_ms`, bounds each whole frame beside the silence bound, so
  a relay that trickles bytes cannot hold a run open past it. A still-working
  frame is a frame, so it restarts that budget. `inactivity_timeout_ms` does
  not change the silence bound.
- **Unread frames.** A party running its own operation does not receive, so the
  partner's still-working frames queue. On each interval the party reads and
  drops the still-working frames at the head of the queue, stopping at the
  first other frame. Behind a data frame they wait until the party reads that
  frame, charged against the inbound queue's message-count and byte bounds
  like any frame ([TRANSPORT_BOUNDS.md](TRANSPORT_BOUNDS.md#webrtc-data-channel-inbound-bound)).
- **A stated limit: the still-working timer does not observe the PSI engine.**
  A partner whose PSI worker hangs ends its own run after 10 minutes with no
  progress ([SINGLE_PASS_CEILING.md](SINGLE_PASS_CEILING.md#the-single-pass-dataset-ceiling-receiver-memory-and-masking-compute),
  "The progress timeout"). A partner without that limit, such as one on an older
  version, or one whose step reports progress and never ends, holds the waiting
  party with no upper bound. Each still-working frame restarts the whole-frame
  budget, and the silence bound never fires while they arrive.
- **A stated limit: a refusal the drain reads is raised at the next read.** Such
  a refusal is a malformed frame of one of the still-working frame's lengths,
  the older-version reading, or a forged, replayed or altered envelope of one
  of those lengths.
  The party raises it at its next receive, not when the drain reads it, and
  carries on with its own step until then.
- **Through the WebSocket relay.** A still-working frame is a message to the
  relay, so the PSI phase never comes near the relay's idle bound
  ([WEBSOCKET_RELAY.md](WEBSOCKET_RELAY.md#quotas)).
- **Working values.** The interval and the bound are measured only in part in a
  real browser, by one run on 2026-11-09 at 2^23 elements a side with one tab
  hidden in Chromium
  ([psi-step-liveness.md](../notes/psi-step-liveness.md#the-interval-and-the-bound)).
  - Measured: the hidden tab's still-working frames reached the partner 30.0 to
    31.0 s apart, and the largest gap between any two arriving frames was
    50.6 s. No freeze or discard of the tab showed while frames arrived. The
    tab crashed at 5,645 s, near the end of its second operation.
  - Not measured: the gap between frames as the tab sent them, and the browser
    main thread's longest hold.

  The bound allows the interval, a 12 s CLI hold on each side, and up to 60 s
  of hidden-tab timer delay.

What ends the wait on a partner that has gone is whichever comes first:

- **The transport's own detection of a partner that closed or was lost.**
  - On the web transport a partner page's teardown arrives as an immediate
    channel close ([The clean close](#the-clean-close)), which fails the waiting
    receive with the catalog's `partner-connection-closed` cause. A partner that
    crashes or loses its network is reported when ICE fails: PeerJS emits a
    `negotiation-failed` error and then closes the connection, and on a
    connection that was open that error fails the wait with the same cause. How
    long Chromium takes to report it mid-exchange is not measured.
  - On the CLI the peer connection reaching `failed` or `closed` fails the
    connection with that cause too, about 30 s after a partner disappears
    (measured, [WEBRTC_STACK.md](WEBRTC_STACK.md#the-behavioural-assumptions)).
  - Through the WebSocket relay, a partner whose socket ends closes this side
    with 4000 at once, and a lost socket is dropped 90 to 120 s after its last
    answer ([WEBSOCKET_RELAY.md](WEBSOCKET_RELAY.md#keepalive)).
- **The partner-silence bound**, once armed, on a partner still connected whose
  frames stop.
- **The parked-receive budget**, with the catalog's `inactivity-limit-reached`
  cause (`No message arrived from your partner within 1 hour, so they appear to
  have gone silent.`), on a partner that sent no still-working frame or once
  this party's phase has ended. On the CLI the remedy names
  `inactivity_timeout_ms`, and a send's hand-off refusal under the same budget
  adds `(the limit inactivity_timeout_ms sets)`.

## See also

- [KEY_EXCHANGE.md](KEY_EXCHANGE.md#webrtc-rendezvous-peer-id-derivation) - the
  normative rendezvous peer-id derivation both implementations reproduce.
- [TRANSPORT_BOUNDS.md](TRANSPORT_BOUNDS.md#webrtc-data-channel-inbound-bound) -
  the inbound reassembly bound.
- [CHANNEL_SECURITY.md](CHANNEL_SECURITY.md) - the AEAD envelope.
- [FILE_SYNC.md](FILE_SYNC.md#message-delivery-and-teardown) - how the
  file-based channels meet the delivery contract.
- [WEBRTC_STACK.md](WEBRTC_STACK.md) and
  [DEPENDENCY_PINS.md](DEPENDENCY_PINS.md#how-these-packages-are-versioned) - how `peerjs` and `werift` are
  versioned and upgraded, the behavioural assumptions they rest on, and how to re-verify them.
- [cli-webrtc-stack.md](../notes/cli-webrtc-stack.md) - the library decision and
  the alternatives weighed.

---
title: "Alcove Deployment"
---

# Alcove deployment

This document is for system administrators and IT staff who run a service of their own for Alcove exchanges. It covers the deployment and operation of the supporting services those exchanges use and how large an exchange each approach can run.

The network links each role opens are in [Network and firewall requirements](NETWORK_REQUIREMENTS.md). Docker deployment of the CLI, with [restricting the container's outbound network access](RUNNING_THE_CONTAINER.md#restricting-the-containers-outbound-network-access), Kubernetes and Helm, is in [Running the container](RUNNING_THE_CONTAINER.md). This document does not cover the communication protocol those services support (see [COMMUNICATION.md](COMMUNICATION.md)) or the CLI commands used against them (see [CLI.md](CLI.md)).

## How large an exchange can be

Each figure below is a fixed limit or a measured run recorded in the specification, linked beside it. The times are for whole runs on the machines the sources name; yours will differ with the hardware, the network between the parties, and the number of linkage keys.

### In the browser

- **The input file is at most 200 MiB.** That held 3.18 million rows of a six-column identifier file and 6.22 million rows of a two-column one in the measured runs ([The memory ceiling, and the CSV intake cap](spec/LINKAGE_MEMORY.md#the-memory-ceiling-and-the-csv-intake-cap)).
- **A set the browser receives holds at most 8,388,608 values**, about one per record for each linkage key. Your partner's run refuses to send a larger set, before sending it, and names the remedies: split the input, or run the exchange with the command line app ([The receive ceiling](spec/LINKAGE_MEMORY.md#the-receive-ceiling)).
- **The largest browser round measured to completion is 8,388,608 records a side, with the browser in either role.** The round took about 4.2 hours with the browser as the starter and about 4 hours as the joiner, one run each, using four workers on a 6-CPU Linux machine in headless Chrome ([What a browser tab can match](spec/LINKAGE_MEMORY.md#what-a-browser-tab-can-match)). A browser on a Mac uses one worker, which takes longer: about 5.7 hours as the starter, measured in one run on the same Linux machine. An exchange runs one such round for each linkage key, over the records an earlier key has not matched. No larger round was measured.

A command line party exchanging with a browser partner is held to the browser's limits above.

### Command line app over WebRTC

Two command line parties, measured to completion; the runs at 1 to 4 million records and the two-machine run used four linkage keys ([The main thread on an open channel](spec/WEBRTC_TRANSPORT.md#the-main-thread-on-an-open-channel), [The receive ceiling](spec/LINKAGE_MEMORY.md#the-receive-ceiling), [A round between two hosts](spec/WEBRTC_TRANSPORT.md#a-round-between-two-hosts)). All of them used the earlier P-256 matching, and none was measured with the current P-384 matching, which takes longer:

| Records a side | Where the parties ran | Whole run | Peak memory a party |
| --- | --- | --- | --- |
| 1,000,000 | one machine | 229 s, about 4 minutes | not recorded |
| 2,000,000 | one machine | 379 s and 401 s in two runs, under 7 minutes | not recorded |
| 4,000,000 | one machine | 888 s, about 15 minutes | not recorded |
| 7,700,000 | one machine | 1,178,964 ms, about 20 minutes | 12.2 GB and 13.3 GB |
| 7,700,000 | two machines on one local network | 1,486,794 ms and 1,488,196 ms, about 25 minutes | 15.3 GB and 17.1 GB |

### Command line app over SFTP or a shared folder

- **A set holds at most 16,777,216 values**, the protocol's maximum ([Round set size limits](spec/FILE_SYNC_MEMORY.md#round-set-size-limits)). A single-pass exchange is held to its own limits instead ([The limits over file-sync](spec/SINGLE_PASS_CEILING.md#the-single-pass-dataset-ceiling-receiver-memory-and-masking-compute)), which no run past 16,777,216 values has measured.
- **Measured to completion at that maximum, 16,777,216 records a side**, one party on each of two machines on one local network, one reaching the folder directly and the other over SFTP: about 64 minutes (3,826,025 ms and 3,760,626 ms), with a peak memory of 29.9 GB and at least 22.5 GB a party ([Measured runs at 2^24](spec/FILE_SYNC_MEMORY.md#measured-runs-at-224)). These runs used the earlier P-256 matching. No run at this size was measured with the current P-384 matching, which takes longer.
- **Preparing the input** at that size, from reading the file to the start of the first round, took within 27 s per million records on one 10-CPU machine ([Preparing the input at 2^24](spec/FILE_SYNC_MEMORY.md#preparing-the-input-at-224)).
- **Memory is checked before the run contacts anyone.** Matching and holding the input need about 1.2 GB for 1,000,000 records, and about 3.4 GB for 4,000,000. A run with less than that warns, naming the need and what the run has, and goes on; one whose input the heap limit cannot hold stops with exit 64 ([Memory for a large exchange](CLI.md#memory-for-a-large-exchange)).
- **Smaller sizes over SFTP or a shared folder are not measured** as whole runs. Each round waits on the partner's files, so the folder's polling interval and sync delay add to every round ([`poll_interval_ms`](EXCHANGE_REFERENCE.md#connectionoptions)).

## STUN/TURN

Alcove does not bundle a STUN or TURN server. A deployment needing NAT traversal for WebRTC either points at a commercial ICE-credential service (Twilio Network Traversal Service and equivalents return time-limited credentials on demand; see [COMMUNICATION.md#stunturn](COMMUNICATION.md#stunturn)) or operates a relay of its own.

For the self-hosted case, [`infra/relay/`](../infra/relay/README.md) is a reference deployment of coturn on a dedicated instance: a digest-pinned image, a hardened configuration, the unit that supervises it, ACME certificate renewal, scripts that register and revoke each exchange's relay key, and a verification script. Its README is the operational document -- what to launch, what to open, and the order of operations -- and [standing-relay-record.md](notes/standing-relay-record.md) states how far the reference is verified. Treat it as a starting point to verify in your own environment rather than a validated configuration.

The reference relay authenticates against a table of per-exchange keys ([Per-exchange keys](../infra/relay/README.md#per-exchange-keys)):

- **One key per exchange.** Each exchange's relay key, derived from its shared secret ([RELAY_CREDENTIALS.md](spec/RELAY_CREDENTIALS.md#relay-credential-derivation)), is a row the relay's operator adds with `register-exchange.sh` and removes with `revoke-exchange.sh`, on the relay host or through the optional HTTPS [registrar](../infra/relay/README.md#the-registrar), which writes the table through the same code. The registrar enrolls an exchange for a caller holding the relay-owner token, or, where the operator turns enrollment without a token on, for any caller under a per-address rate limit; it rotates or revokes it for a caller proving it holds the key the exchange has registered. The relay reads the table per request, so neither needs a restart.
- **What revoking stops.** New allocations under the key. An allocation already open is not cut: a client that keeps refreshing keeps it, past the revoke and past its credential's expiry, and one that stops refreshing loses it within the relay's `max-allocate-lifetime`. The measurements are under Revoking in [Per-exchange keys](../infra/relay/README.md#per-exchange-keys).
- **How long a row lives.** A row registered with a max age in days -- the managed-exchange record's `tokenMaxAgeDays` ([MANAGED_EXCHANGE_RECORD.md](spec/MANAGED_EXCHANGE_RECORD.md#persisted-across-runs)) -- lapses that many days after its registration, and a sweep on the relay every ten minutes revokes it. Each run registers the exchange's next key, which replaces the row and restarts the count, so the relay forgets an exchange after the same number of days of inactivity (no successful run) as the record's shared secret, and a re-invite is needed. A row registered without one lives until it is revoked or replaced. The relay has no setting of its own for this, except for a row the registrar enrolled without the relay-owner token, which lapses a time the registrar fixes after its enrollment ([RELAY_CREDENTIALS.md, Enrolling without a token](spec/RELAY_CREDENTIALS.md#enrolling-without-a-token)).
- **The static secret during a migration.** A relay may keep its single static secret set beside the table: coturn accepts a credential under either, so credentials issued under the static secret keep working until the operator removes it.

A relay forwards the encrypted WebRTC channel without terminating it. The same reference can run a [WebSocket relay](../infra/relay/README.md#the-websocket-relay) behind its 443 front, for two parties whose network stops TURN but passes a WebSocket on 443; it admits the exchanges the same key table holds and forwards their messages unread. No commercial service runs this relay, so a party that will not accept another's runs its own from this reference. When a run uses it: [COMMUNICATION.md](COMMUNICATION.md#websocket-relay). What a TURN or WebSocket relay's operator can observe: [PRIVACY.md](../PRIVACY.md#what-supporting-services-can-observe).

## WebSocket-to-TCP proxy

A WebSocket-to-TCP proxy is required only when a browser-based party needs to reach an SFTP server, because browser runtimes cannot open raw TCP connections (see [COMMUNICATION.md#websocket-to-tcp-proxy](COMMUNICATION.md#websocket-to-tcp-proxy)). The CLI does not need this proxy.

The SFTP relay (`packages/sftp-relay`) is that proxy. The operator of an SFTP server runs it in front of that one server: it forwards each WebSocket from an allowed web application to the server, and SSH runs end to end through it. Its wire, close codes and bounds are in [SFTP_RELAY.md](spec/SFTP_RELAY.md).

The hosted web app runs every SFTP exchange through it, as inviter or acceptor, one-off or saved. The browser dials the relay's `wss://` url from one of three places:

- **Its own setting.** A user sets the url once on the exchange's SFTP card, and that browser keeps it. An invitation the browser creates names it.
- **The invitation.** An accepting browser with no setting of its own dials the relay the invitation names. A command-line inviter names it from [`connection.sftp_relay`](EXCHANGE_REFERENCE.md#connectionsftp_relay) or `alcove invite --sftp-relay`.
- **The saved exchange.** A saved exchange keeps the relay its runs dial ([MANAGED_EXCHANGE.md](MANAGED_EXCHANGE.md#an-exchange-run-over-sftp)).

What the relay's operator can observe is in [PRIVACY.md](../PRIVACY.md#what-supporting-services-can-observe).

The relay opens its own TCP connection to the server for each browser party, so the server sees every relayed party, and every client that passes the `Origin` check, as coming from the relay host's address. A source-based control on the server, such as an auto-ban, a per-source penalty, or a firewall rule admitting only partners, then acts on the relay as a whole: a ban of that address stops every browser party, and allow-listing it ([checklist item 5](#shared-folder-checklist)) exempts every client that reaches the relay.

OpenSSH 9.8 and later applies such a per-source penalty by default: after a few failed sign-ins from one address it refuses every connection from that address for a while, so one relayed party's mistyped password stops the others. To keep it from acting on the relay, name the relay's address in the server's `sshd_config`:

```text
PerSourcePenaltyExemptList <relay address>
```

- **What it does.** The server never refuses the relay's address for failed sign-ins, and still penalizes every other address.
- **What it gives up.** The server no longer slows password guessing that comes through the relay. Prefer keys over passwords for the accounts reached through it, and limit connections per client at the web server in front of the relay, which sees each client's own address.

Without the line, a run a person starts in the web app waits and connects again a few times before it fails ([SFTP_CONNECTION.md](spec/SFTP_CONNECTION.md#sftp-host-key-verification)), and a scheduled run is tried again inside its window.

### The relay's reference configuration

Three settings make a deployment:

- **The target.** `--target host:port` names the SFTP server as the relay's host reaches it. Every connection goes there, and nothing a browser sends changes it. A second SFTP server needs a second relay.
- **The allowlist.** `--allowed-origin` names the origin of a web application whose pages may use the relay, once for each, such as `https://alcove.example.org`; for a browser party on the project's hosted web app, the origin that party opens it at: `https://psi.alcoveproject.org` for the public deployment. An upgrade from any other origin, or with none, is refused before the relay opens a connection to the server. The relay refuses to start on an entry not written as a browser sends it, and names the form it expects.
- **TLS in front.** The relay terminates no TLS. Put it behind a reverse proxy that does, on 443, so a browser dials `wss://`.

Each release publishes the image at `docker.io/gumdi/alcove-sftp-relay` and `ghcr.io/georgetown-mdi/alcove-sftp-relay`, the same image under the same digest, signed and attested like the Alcove images. The command below names the Docker Hub copy; if your network cannot reach Docker Hub, use the ghcr.io name instead. Verify the version you pull with the commands in [VERIFYING_A_RELEASE.md](VERIFYING_A_RELEASE.md#sftp-relay-image), then run it with the two settings:

```sh
docker run -d --name alcove-sftp-relay --restart unless-stopped \
  -p 127.0.0.1:8080:8080 \
  docker.io/gumdi/alcove-sftp-relay:X.Y.Z \
  --target sftp.internal.example.org:22 \
  --allowed-origin https://alcove.example.org
```

To run a commit no release has published, build the image from a checkout, `docker build -f packages/sftp-relay/Dockerfile -t alcove-sftp-relay .`, and run `alcove-sftp-relay` in place of the published reference.

The `-p` binding publishes the relay on the host's loopback only, for the reverse proxy beside it. The relay prints `alcove-sftp-relay 8080` once it is listening, and exits 64 on a missing or malformed setting.

The reverse proxy forwards the `/sftp` upgrade, passing the browser's `Origin` header through unchanged, as nginx does by default:

```nginx
# server{} context, inside the TLS server block for the relay's name.
location = /sftp {
    proxy_pass          http://127.0.0.1:8080;
    proxy_http_version  1.1;
    proxy_set_header    Upgrade    $http_upgrade;
    proxy_set_header    Connection "upgrade";
    proxy_set_header    Host       $host;
}
```

What the `Origin` check does and does not do:

- **It stops other pages.** A page from another origin cannot use the relay from a visitor's browser.
- **It is not authentication.** A client that is not a browser can send any `Origin`, so the relay exposes the SSH port to anyone who can reach the relay, about as widely as publishing that port would. The SFTP server's own authentication is the gate.
- **Per-address limits are the front's.** Behind the reverse proxy the relay sees only the proxy's address, so a limit on connections from one address belongs at the proxy, as for the [coordination server](#hardening-the-coordination-server).

The relay's container needs to reach the SFTP server and nothing else; [Restricting the container's outbound network access](RUNNING_THE_CONTAINER.md#restricting-the-containers-outbound-network-access) shows how to hold a container to one endpoint.

### What the SFTP server must accept from a browser

The browser's SSH client offers fewer algorithms than the command line app. It offers these:

- **Key exchange:** `ecdh-sha2-nistp256`, `ecdh-sha2-nistp384`, or `ecdh-sha2-nistp521`. A server offering only `curve25519-sha256` or a Diffie-Hellman group cannot take a browser party.
- **Host key:** `ssh-ed25519`; `ecdsa-sha2-nistp256`, `-nistp384`, or `-nistp521`; or an RSA key signing with `rsa-sha2-512` or `rsa-sha2-256`.
- **Cipher:** `aes256-gcm@openssh.com` or `aes256-ctr`.
- **Message authentication:** HMAC-SHA-512 or HMAC-SHA-256, in either the plain or the `-etm@openssh.com` form.

A server that offers none of these key exchanges, or none of these ciphers, ends the run before sign-in. The lists and how each was verified are in [COMPLIANCE_CRYPTOGRAPHY.md](COMPLIANCE_CRYPTOGRAPHY.md#cryptographic-algorithm-inventory).

The browser signs in one of two ways, so the account must accept the one each run uses:

- **A one-off run** signs in with the account's password, typed for that run. A server that accepts only keys refuses it.
- **A saved exchange** signs in with an ECDSA P-256 key the browser makes for it. The server's administrator adds the `authorized_keys` line the web app shows ([MANAGED_EXCHANGE.md](MANAGED_EXCHANGE.md#an-exchange-run-over-sftp)).

### Limits of the browser path

- **A dropped session ends the exchange.** A browser party opens one SSH session and keeps it for the whole exchange. It does not open a new one if that session drops. A server that closes every session after a fixed time shorter than the exchange ends that party's run. So does a restart of the relay. The browser still sends the idle heartbeat ([An idle timeout is already handled](#an-idle-timeout-is-already-handled)). The settings [`max_reconnect_attempts`](EXCHANGE_REFERENCE.md#setting-max_reconnect_attempts) and [`connection_per_poll`](EXCHANGE_REFERENCE.md#sftp-only-options) have no effect on a browser party.
- **The server sees the relay's address.** Source-based controls on the server act on the relay host as a whole, as [the relay section](#websocket-to-tcp-proxy) says.
- **The invitation sets the file handling.** A browser party that accepts an invitation runs in one directory or two, and keeps the files or deletes them as read, as the invitation says. On an object-store front-end that needs retain mode ([Object-store and managed SFTP front-ends](#object-store-and-managed-sftp-front-ends)), a browser party that invites turns on **Keep every exchange file** when creating the invitation.

## Coordination server

The coordination server is a PeerJS-compatible server that runs as a service of its own: the standalone server in `packages/peerjs-broker` (`npm start -w packages/peerjs-broker`), on a host of its own. The web application serves no coordination server. The public PeerJS service (`api.peerjs.com`) is also usable for evaluation but routes connection-establishment metadata through a third party.

To name the coordination server the web application's browser parties use, set `VITE_SIGNALING_SERVER_URL` when building the web application:

```sh
VITE_SIGNALING_SERVER_URL=wss://signaling.example.org/api/ npm run build -w apps/web
```

- The value is a `ws:` or `wss:` URL whose path is the server's mount; the server's mount and how to set it: [packages/peerjs-broker/README.md](../packages/peerjs-broker/README.md).
- The hosted build, `npm run build -w apps/web`, refuses to run without it. In the deploy workflow the repository variable `VITE_SIGNALING_SERVER_URL` is required for the deploy build; pull-request builds use a placeholder.
- The development server and the console builds keep a default: unset or blank, the browser parties dial the web application's own origin at `/api/`, which the development server (`npm run dev` from the repository root) forwards to a broker it starts.
- The URL's scheme must match the deployment's: `wss:` for one served over `https`, `ws:` for one served over `http`. A mismatch is refused when the app loads.
- Every invitation a browser on the deployment creates names that server, and its inviter registers there, so a party accepting a fresh invitation dials it from whatever deployment they open it in. A saved exchange's later runs do the same: each party's record keeps the server its invitation named, so the two parties' deployments need not name the same server.
- A user can name another coordination server in an invitation's Connection settings ([WEB_APP.md](WEB_APP.md#connection-settings)). That invitation names it instead, and both parties reach it. The build's value is where the field starts, and the build still requires it.
- The value is fixed at build time, so changing it means rebuilding and redeploying; an invitation already sent keeps naming the server it was created with, as does a saved exchange until its inviter re-invites from it.
- The hosted build also publishes it as a static file, `/alcove.json`, which `alcove invite` reads when given the web application's address, so a CLI inviter dials the same server ([WEBRTC_TRANSPORT.md](spec/WEBRTC_TRANSPORT.md#the-published-coordination-server)). The file names the build's value, never an exchange's own server.

How the address is resolved, and what the invitation endpoint states: [WEBRTC_TRANSPORT.md](spec/WEBRTC_TRANSPORT.md#the-browser-partys-own-signaling-address).

## The default relay

A web application build can name a TURN relay for its browser exchanges, so a party on a network that blocks direct paths still connects. `VITE_DEFAULT_RELAY_MODE` sets whether the build offers it switched off until the user turns it on, or turns it on in every browser exchange. Set two variables when building, both or neither:

```sh
VITE_DEFAULT_RELAY_TURN_URL=turns:relay.example.org:443?transport=tcp \
VITE_DEFAULT_RELAY_REGISTRAR_URL=https://registrar.example.org \
VITE_SIGNALING_SERVER_URL=wss://signaling.example.org/api/ npm run build -w apps/web
```

- **`VITE_DEFAULT_RELAY_TURN_URL`** is one `turn:` or `turns:` url, in the grammar of [`connection.turn`](EXCHANGE_REFERENCE.md#connectionturn).
- **`VITE_DEFAULT_RELAY_REGISTRAR_URL`** is the `https://` address of that relay's [registrar](../infra/relay/README.md#the-registrar), which must take an enrollment without a token ([RELAY_REGISTRAR.md](spec/RELAY_REGISTRAR.md#enrollment-without-a-token), [RELAY_CREDENTIALS.md](spec/RELAY_CREDENTIALS.md#enrolling-at-a-default-relay)).
- **`VITE_DEFAULT_RELAY_MODE`** is `opt-in`, the value when it is unset, or `on`. Both modes cover the relay's TURN url, its WebSocket relay url, and its STUN url alike.
  - **`opt-in`:** a browser exchange uses the relay only where the user turned on **Use this site's relay server** in its Connection settings, which starts off ([WEB_APP.md](WEB_APP.md#connection-settings)); where the invitation it accepts names the relay, whichever site or command-line party made that invitation; or where the exchange's own TURN server urls name the relay's TURN url, which the run then enrolls for as it does for an invitation's. An accepting run takes each of the relay's urls only where the invitation names that url. When a run's connection does not open while the relay is off, and the exchange's Allowed relays keep it, the failure message says how to turn it on for that exchange. The start page refuses a full invitation link made on [the demo site](#the-demo-site), saying to open the link itself, and takes the same invitation's bare code.
  - **`on`:** every browser exchange uses the relay, and Connection settings offer no switch.
- **What each run does.** Right before it connects, each browser run that uses the relay, and whose allowed relays do not leave out its TURN url, enrolls the exchange's relay key at the registrar and lists the relay once enrolled ([RELAY_CREDENTIALS.md](spec/RELAY_CREDENTIALS.md#enrolling-at-a-default-relay)). A run whose enrollment fails says so and connects with its other relays. A run that does not use the relay neither enrolls there nor lists it.
- **`VITE_DEFAULT_RELAY_WEBSOCKET_URL`**, optional and set only beside the two above, is the `wss://` address of the relay host's [WebSocket relay](../infra/relay/README.md#the-websocket-relay), in the grammar of [`connection.websocket_relay`](EXCHANGE_REFERENCE.md#connectionwebsocket_relay). That relay admits the keys the registrar enrolls. Every browser invitation created with the relay in use names it, with the registrar, where the exchange's own Connection settings name no WebSocket relay. A browser run that uses it enrolls at the registrar, for it alone where the run's allowed relays leave out the TURN url, and dials it as a fallback for when no WebRTC path opens ([WEBRTC_TRANSPORT.md](spec/WEBRTC_TRANSPORT.md#falling-back-to-the-websocket-relay)).
- **`VITE_DEFAULT_RELAY_STUN_URL`**, optional and set only beside the TURN url and the registrar, is one `stun:` or `stuns:` url of a STUN server on the relay host, in the grammar of [`connection.stun`](EXCHANGE_REFERENCE.md#connectionstun), such as `stun:relay.example.org:3478`. A browser run that uses the relay lists it wherever its allowed relays keep the TURN url, whether or not its enrollment confirms, and leaves it out where they do not, even where the invitation names it. An invitation names it, after the inviter's own STUN urls, wherever it names the TURN url. A party that lists it asks that server for its public address in place of the default STUN server ([WEB_APP.md](WEB_APP.md#connection-settings)), so the relay's operator learns that address. Set it only once the relay answers STUN there: a party that reaches none of the STUN servers it lists learns no public address of its own.
- **What each invitation names.** Every browser invitation created with the relay in use names the relay and its registrar, after the inviter's own relay, without contacting the registrar; one created with it switched off names neither. A command-line partner accepting it lists the relay beside its own, and enrolls the key at the registrar before it connects when it allocates on the relay's TURN url or dials its WebSocket relay url under the id derived from the secret ([the stated limit](spec/RELAY_CREDENTIALS.md#the-invitations-relay-locator)).
- **What the relay's operator learns** is in [PRIVACY.md](../PRIVACY.md#what-supporting-services-can-observe). A deployment that names a default relay states it in its privacy statement, as [PRIVACY.md](../PRIVACY.md#hosted-web-application) does for the project's.
- **A misconfiguration stops the build.** The TURN url or the registrar set without the other, the WebSocket relay or the STUN url set without both, a value that is not a url of its kind, or a mode other than `opt-in` or `on`, is refused by the build and by the page at load.
- **Unset,** the build names no default relay, and each run lists any relay the invitation or the exchange's own Connection settings name, and the default STUN server only where neither names a STUN server ([WEB_APP.md](WEB_APP.md#connection-settings)).

### Hardening the coordination server

The coordination server relays setup messages and never sees exchange data (see [SECURITY_DESIGN.md](SECURITY_DESIGN.md#channel-security)), so the exposure on its WebSocket upgrade surface is resource exhaustion and nuisance. The standalone coordination server enforces these guards itself, unconditionally:

- A slow, partial, or idle upgrade handshake (a "slowloris" that dribbles, stalls, or connects and sends nothing) is bounded by connection-level timeouts and closed server-side. These bounds cover the window before a request has wholly arrived; bounding the connection past that point is the deployment's, below.
- Each signaling message is size-capped.
- A client that registers but sends no heartbeat is reaped within seconds, well before the liveness timeout that governs an established peer; a real peer, which heartbeats within seconds of connecting, is never cut short.
- A registered client holds one connection at a time. A peer that connects again under credentials it has already registered attaches to that registration, and the connection it displaces is closed.
- The hold-for-reconnect message queues are bounded in count and depth, so a client cannot drive unbounded memory by addressing messages to many made-up recipients.

The constant values are in [SIGNALING_SERVER_BOUNDS.md](spec/SIGNALING_SERVER_BOUNDS.md#web-signaling-surface-bounds).

Three further protections are the reverse proxy's responsibility, because only the proxy sees the real client origin and address, and only the proxy stands between a slow reader and the application:

- **Response-drain limits.** A client that asks for a response and stops reading it holds the connection, and the bytes queued for it, as long as it likes. The application does not bound that; its connection timeouts cover only the window before a request has arrived. A reverse proxy that buffers the response releases the application's connection at the proxy's pace, and the proxy's own send and read timeouts close a client that has stopped reading. Confirm those timeouts and response buffering are on before exposing a deployment publicly.
- **Origin / cross-site enforcement.** The application does not restrict the WebSocket upgrade by Origin, because it is not configured with its public origin. A cross-site connection gains nothing an unauthenticated script does not already have. To restrict the upgrade by Origin, do it at the reverse proxy.
- **Per-address rate limiting.** Behind a proxy the application sees only the proxy's address, so per-address limits on connections or registrations belong at the proxy or hosting layer. The in-application reaper clears sockets that register and go silent, but a flood that keeps each socket alive with heartbeats meets only the global registered-client cap, shared across all clients.

A deployment with no reverse proxy gets the in-application guards above but none of these three. Run the coordination server behind a reverse proxy.

The Origin and rate-limiting controls scope to the `/api/peerjs` upgrade path; a drain limit is configured with the proxy's own timeout and buffering settings. The following nginx reference shows where each of the two scoped controls goes; the rate and connection limits are illustrative starting points to tune to your load, not recommended values:

```nginx
# http{} context: per-client-address shared-memory zones.
limit_req_zone  $binary_remote_addr  zone=alcove_sig_req:10m   rate=10r/s;
limit_conn_zone $binary_remote_addr  zone=alcove_sig_conn:10m;

# Optional Origin allowlist (a browser always sends Origin on a WS upgrade).
map $http_origin $alcove_origin_ok {
    default                        0;
    "https://alcove.example.org"  1;   # replace with your public origin(s)
}

# server{} context: scope the controls to the signaling upgrade location. The `^~`
# prefix makes this match win over the catch-all `location /` and stops a later
# regex location from taking precedence and silently dropping these limits.
location ^~ /api/peerjs {
    if ($alcove_origin_ok = 0) { return 403; }   # remove to skip Origin checks

    limit_req   zone=alcove_sig_req burst=20 nodelay;   # new-connection rate per address
    limit_conn  alcove_sig_conn 32;                     # connections per address with a request in progress

    proxy_pass          http://alcove_app;              # your upstream
    proxy_http_version  1.1;
    proxy_set_header    Upgrade    $http_upgrade;
    proxy_set_header    Connection "upgrade";
    proxy_set_header    Host       $host;
}
```

`limit_conn` in an `http` block counts a connection while a request on it is in progress, which for a WebSocket is until it closes, and not every open connection: one that has sent no request is not counted. When nginx's `worker_connections` run out, it closes idle connections to make room for new ones (measured on nginx 1.31.10).

The controls belong in front of the standalone broker. Behind a load balancer, nginx sees the balancer's address rather than the client's, so recover the real client address from `X-Forwarded-For` (nginx's `real_ip` module, with `set_real_ip_from` scoped to the balancer's subnets -- not the whole VPC, which would let any host in it forge `X-Forwarded-For`). Before exposing a deployment publicly, confirm the limits suit your load, recover the real client address if you run load-balanced, and keep the Origin allowlist only with your public origins in it.

## The project's hosted web deployment

The project runs a public deployment of the web application at `psi.alcoveproject.org`, suitable for real exchanges and operated on a best-effort basis with no uptime commitment; [SHARED_RESPONSIBILITY.md](SHARED_RESPONSIBILITY.md#responsibility-split-hosted-web-application) states what operating it takes on. Its `staging` builds are served at `staging.alcoveproject.org`, and [the demo site](#the-demo-site) at `demo.alcoveproject.org`. An agency deploying the web application itself serves the same static build from a host of its own and owns every setting described here.

- **The site** is served by a Cloudflare Pages project with no Git source: GitHub Actions builds it and uploads each build. The Pages project, its custom domains, and the zone settings are declared in the [OpenTofu root](../infra/hosted/README.md), which a workflow applies on a merge into `staging`, once the maintainer approves the run.
- **The coordination server, the TURN relay, the WebSocket relay and the registrar are outside Cloudflare.** `signal.alcoveproject.org`, `turn.alcoveproject.org`, `relay.alcoveproject.org` and `registrar.alcoveproject.org` are DNS-only records in the `alcoveproject.org` zone, pointing at one host the project runs, which runs the broker, its nginx TLS front, the relay (coturn), the WebSocket relay and the relay's registrar. The relay's OpenTofu root, [`infra/relay-cloud`](../infra/relay-cloud/README.md), declares the four records, and the four of the [earlier names](NETWORK_REQUIREMENTS.md#the-projects-coordination-server-and-relays).
- **One listener on port 443, the relay's 443 front, routes each connection by the server name it asks for:** to the broker's front unopened; to coturn, terminating the TURN client's TLS itself and passing coturn the client's address; or to the WebSocket relay at `relay.alcoveproject.org`, terminating the TLS itself and passing the relay no client address ([infra/relay/README.md](../infra/relay/README.md#the-websocket-relay)). The broker's front also answers on 8443.
- **The relays pause once the host has sent 10 GB in 24 hours.** Exchanges that need a relay fail until the last 24 hours' traffic falls to 5 GB, about a day after a burst; exchanges that connect directly keep working ([infra/relay/README.md](../infra/relay/README.md#the-traffic-budget)).
- **The host stops itself once it has sent about $1 of traffic in a day,** and no new exchange that uses its coordination server or relays can start until the maintainer turns it back on ([infra/relay/README.md](../infra/relay/README.md#starting-the-server-after-a-shutoff)).
- **The sites are served on `alcoveproject.org`, and their `data-bridge.org` names redirect.** `data-bridge.org`, `www.data-bridge.org`, `psi.data-bridge.org`, `staging.data-bridge.org` and `demo.data-bridge.org` serve no page: Cloudflare answers every request on them with a permanent redirect to the same path and query on the matching `alcoveproject.org` name. The coordination server and the relays answer at names in both domains ([The project's coordination server and relays](NETWORK_REQUIREMENTS.md#the-projects-coordination-server-and-relays)). Both zones are in the project's Cloudflare account, and their settings and records are declared in the same [OpenTofu root](../infra/hosted/README.md#the-second-zone). The `alcoveproject.org` zone is on the Free plan with DNSSEC on, and Google Trust Services issued the certificates its apex and site names serve, Let's Encrypt the one `www` serves (measured 2026-12-14). Read by the maintainer in the Cloudflare dashboard on 2026-12-14, it has no Logpush job in the project's account, and its Web Analytics had real user measurements enabled, excluding visitor data in the EU, which the maintainer turned off ([PRIVACY.md](../PRIVACY.md#hosted-web-application)).
- **The units and configuration** for the broker and its front are in [`infra/broker/`](../infra/broker/README.md), and the relay's in [`infra/relay/`](../infra/relay/README.md).
- **How each site is deployed** -- the upload workflows, the GitHub environments, secrets and variables they read, the zone settings, and the project site -- is the maintainer's runbook in [infra/hosted/README.md](../infra/hosted/README.md#deploying-to-cloudflare-pages).

### Headers, caching, and the fallback document

The build writes a `_headers` file with four security headers under `/*` and the `/assets/*` cache rule. It writes no `_redirects` and no `404.html` at the site's root, so Pages answers an unmatched path with the root `index.html` ([notes/hosted-static-build.md](notes/hosted-static-build.md#no-catch-all-rewrite)); a missing file under `/assets/` alone gets a 404, from `assets/404.html`. The console server applies the same headers to every response it returns.

| Header | Effect |
| ------ | ------ |
| `Referrer-Policy: no-referrer` | Keeps the invitation token out of the `Referer` header on older clients; the token rides in the URL fragment |
| `X-Frame-Options: DENY` and Content-Security-Policy `frame-ancestors 'none'` | Deny framing, for legacy and modern clients |
| Content-Security-Policy `script-src`, `object-src 'none'` and `base-uri 'none'` | Run only the app's own scripts and its one inline script, load no plugin content, and allow no `<base>` element; why `script-src` admits `'wasm-unsafe-eval'`: [SECURITY_DESIGN.md](SECURITY_DESIGN.md#the-shipped-script-policy) |
| `X-Content-Type-Options: nosniff` | Stops MIME-sniffing away from a declared `Content-Type` |

`Strict-Transport-Security` is not among them. On the names Cloudflare proxies (the production, staging, demo and project sites) it comes from the zone's HSTS setting ([infra/hosted/README.md](../infra/hosted/README.md#custom-domains-and-zone-settings)). The coordination server, relay, WebSocket relay and registrar names are DNS-only, and their TLS fronts send no HSTS header. Two more behaviors of Pages:

- **Every response includes `access-control-allow-origin: *`.** Pages adds it, and `_headers` does not remove it. The site serves public static files and no response depends on a credential. On the project's `pages.dev` names, Pages also adds `x-robots-tag: noindex`; it does not add it on the custom domains (measured on the deployment).
- **A missing `/assets/` file answers 404 with `Cache-Control: no-store`,** not the `/assets/*` rule's one-year `immutable` one (measured on the Pages emulator, 2026-12-28). Neither Cloudflare's cache nor a browser's keeps that answer, so a file asked for during a deploy, before it is in place, is served once it is there ([notes/hosted-static-build.md](notes/hosted-static-build.md#a-missing-asset-is-a-404)). A host other than Pages needs the same: a root document answered there with a long lifetime can be kept under the file's address, and the page that needs the file then stays blank. A build file has an `ETag` and is answered 304 when a request names it; the root document has none (measured 2026-12-25 on `psi.alcoveproject.org`).

### What the deployment logs

Each log the project's hosted deployment keeps, its fields, and how long it is kept are in [PRIVACY.md](../PRIVACY.md#hosted-web-application); which service runs where is in [The project's hosted web deployment](#the-projects-hosted-web-deployment).

### The demo site

The demo site, at `demo.alcoveproject.org`, is a second deployment of the web application, in a Cloudflare Pages project of its own, declared in the same [OpenTofu root](../infra/hosted/README.md) and uploaded beside the site ([infra/hosted/README.md](../infra/hosted/README.md#the-demo-sites-upload)).

- **What its build sets:** `VITE_SIGNALING_SERVER_URL`, `VITE_DEFAULT_RELAY_TURN_URL`, `VITE_DEFAULT_RELAY_REGISTRAR_URL`, `VITE_DEFAULT_RELAY_WEBSOCKET_URL`, and `VITE_DEFAULT_RELAY_STUN_URL` from the same repository variables as the site's build, so its invitations and its `/alcove.json` name the same coordination server as production and it names the project's relay as [the default relay](#the-default-relay). It sets `VITE_DEFAULT_RELAY_MODE=on`, so every browser exchange on it uses that relay.
- **Where data can flow by default:** a browser exchange on the demo site uses the project's coordination server, lists the project's TURN relay, enrolls at its registrar, and connects to the project's WebSocket relay; it asks the relay's STUN server for its public address where the build names that server, and Google's STUN server where it does not; the pages come from Cloudflare. [PRIVACY.md](../PRIVACY.md#hosted-web-application) states what each of those services can observe.

## Diagnosing web connection failures

By default the web client logs PeerJS connection activity at errors-only, so a normal exchange prints no connection-diagnostic detail to the browser console; PeerJS's more verbose levels print peer ids, which the app keeps out of its logs ([SECURITY_DESIGN.md](SECURITY_DESIGN.md#console-and-log-hygiene)).

To diagnose a failing rendezvous or connect against a deployed client without a redeploy, raise that verbosity for a single browser, from the devtools console:

```js
localStorage.setItem("alcove:diagnostics", "1");  // then reload the page
```

With the flag set, the client raises PeerJS to its most verbose level, and re-enables the app's own diagnostic console output -- the raw `Error` object behind an exchange failure or a page that could not be shown, with its stack and cause chain, and the acceptor's dial target. Clear it to return to the errors-only default:

```js
localStorage.removeItem("alcove:diagnostics");     // then reload the page
```

The flag is read once per page load, applies to the one browser that sets it, and persists across reloads until cleared. A development build (`npm run dev`) is in this diagnostic mode by default.

Rendezvous peer ids are redacted from the PeerJS output even with the flag on. A verbose capture still contains SDP and ICE candidates, which include the machine's private and LAN IP addresses, and the app's failure errors contain the partner's signaling host and port. The connection output and those failure errors contain no invitation secrets, session keys, or record data. That does not cover the error behind a page that could not be shown, which can also hold text from the partner or a server. Share a capture only with trusted support, and review it first if it holds a page error or your network layout is sensitive.

### A relay that could not be reached

When a browser exchange uses a relay (a TURN server, from the exchange's own Connection settings or the invitation) and the connection does not open, the failure alert says whether the relay gave the browser a relay address:

- The relay gave none and the browser reported an error for it: the alert names the relay url and each distinct error the browser reported -- for example `error 701: Failed to establish connection` for a relay the browser could not reach.
- The relay gave none and the browser reported no error before the attempt ended: the alert names the relay url alone. The browser can take longer to give up on an unanswered UDP relay than the exchange waits.
- The relay gave an address, or no relay is configured: the alert keeps the plain timeout, which points at the path between the two parties.

Check the relay url, that the relay is running, and that this network allows outbound connections to its host and port. Each party's alert reports the relay its own browser used.

## Console

The web application also runs as the **console**: a single-party graphical front end that drives that party's own `alcove` exchange on the operator's own machine, from the container image or the [Windows install without a container](NATIVE_INSTALL.md). Its job API, environment variables, mounts, where to publish its port, and what an operator can author in it are in [CONSOLE.md](CONSOLE.md).

## SFTP server

Alcove does not include or require any particular SFTP server. Most deployments reuse an existing service: `sshd` on a standard Linux host, with a per-exchange directory whose Unix permissions restrict access to the two partner accounts, is sufficient. The two parties agree out of band on the directory path and on which accounts have access.

No feature of the server is required beyond ordinary SFTP. What an exchange does need is that nothing else edits the directory it runs in: the set of filenames present in it is the protocol state (see [FILE_SYNC.md](spec/FILE_SYNC.md#core-principle-the-directory-is-the-state-machine)), so a server-side rule that moves, renames, rewrites, quarantines, or deletes a file there breaks the exchange, usually as an unexplained stall. Work through the checklist below before the first exchange against a server you do not administer, and give the partner's administrator the same list.

### Shared folder checklist

Ordered by what they cost deployments, most damaging first.

1. **No upload-triggered automation on the directory.** Any Event Rule, Monitor, Trigger, or scheduled Task that moves, renames, or quarantines a newly uploaded file breaks the exchange, and it is the most common configuration-dependent failure. Alcove publishes every file the partner reads by writing a `temp-<uuid>.tmp` first and renaming it to the final name. An automation that grabs the temporary file races that rename; one that grabs the final file removes the message the partner is polling for. The result is a failed publish that ends the run, or a partner waiting until its inactivity timeout expires. Rules that only notify -- an email, a log entry, a webhook -- are harmless.

2. **Exclude the directory from antivirus, DLP, and ICAP scanning.** The files an exchange writes are opaque protocol frames; an invitation-based exchange encrypts them end to end, while a quick exchange runs under the SSH transport's encryption alone, and the rendezvous files, handshake frames, and abort marker sit outside the application-layer encryption and hold no exchange data ([SECURITY_DESIGN.md](SECURITY_DESIGN.md#channel-security)). A scanner that holds a file until a scan completes, or quarantines it as unrecognized binary content, deletes it as far as the protocol is concerned. Exclude the path rather than tuning the scanner's verdicts.

3. **No aggressive or short-age auto-cleanup.** An exchange spans many poll cycles and can run for hours. Alcove removes files itself where the protocol calls for it; a cleanup rule that removes one first -- a hello during rendezvous, or a message the partner has not yet consumed -- fails the exchange with no error naming the cause. In retain mode nothing is deleted as a protocol step and the directory is kept as a permanent transcript (see the `retain_files` row in [EXCHANGE_REFERENCE.md](EXCHANGE_REFERENCE.md#sftp-and-shared-folder-options)), so an age-based sweep there also destroys audit material. Where a mandatory retention policy cannot exempt the directory, set its age threshold well above the longest exchange you expect to run.

4. **Give the Alcove account rename and delete, not just write.** **Rename** is how every file the partner reads is published. **Delete** is a protocol step in the default (non-retain) mode: the receiver deletes each message it has consumed, and that deletion is the sender's go-ahead for the next one. It is also how a run clears its own files at close and how a starting run sweeps a temporary file orphaned by a crashed prior attempt.

   Under [`connection_per_poll`](#a-maximum-session-duration-needs-a-session-per-poll-cycle) only, on a shared folder whose permissions stop this party from unlinking files the partner wrote (a sticky-bit directory is the usual shape), a run can leave one of its own temporary files behind. No data is lost, nothing hangs, and no exchange fails. The mechanism and its bound are the second stated limit in [SFTP_SESSION_RECOVERY.md](spec/SFTP_SESSION_RECOVERY.md#the-deferred-cleanup-delete-record).

5. **Allow-list the parties' client addresses, and give each party its own account.** Alcove polls the directory on a cadence and re-dials after a dropped session, which an anti-flood or auto-ban rule can read as abuse. Some products (Cerberus FTP Server and Titan FTP among them) offer a permanent ban as the response, which turns one transient network drop into a lockout; check whether yours does and what its ban duration and thresholds are. Allow-list both parties' client addresses so the rule cannot fire against them. A browser party reaches the server through an [SFTP relay](#websocket-to-tcp-proxy), so its address there is the relay host's, and allow-listing it exempts every client the relay admits. Give each party its own account: the two parties connect concurrently, so a shared account collides with per-account maximum-login and maximum-connection limits, and distinct accounts make the directory permissions meaningful per party.

### Server-enforced session limits

Establish which of these two limits your server enforces before configuring anything.

#### An idle timeout is already handled

Servers commonly close a session that has gone quiet for some window; Azure Blob Storage's SFTP endpoint uses a fixed two minutes that is not operator-adjustable. An exchange does go quiet: one party polls while the other computes its reply, which can run for minutes with no file traffic.

Alcove covers this itself, with nothing to configure. The SFTP adapter issues a real no-op SFTP command on a fixed interval once a session has been idle for it, so a server keying idleness on the last SFTP **request** sees activity. The interval is a constant sized below Azure's two minutes; the value is in [TRANSPORT_LIVENESS.md](spec/TRANSPORT_LIVENESS.md#sftp-session-heartbeat-and-tcp-keepalive). A TCP or SSH-transport keepalive is not a substitute and Alcove does not rely on one: transport traffic does not reset a timer keyed on SFTP requests.

Two cases are the operator's:

- a server whose idle window is shorter than the heartbeat interval; and
- a server that keys idleness on something other than SFTP request activity -- bytes transferred, or a wall clock the session's activity never resets.

For either, confirm the *effective* idle setting with the server's administrator, since it can be set per account or per group, then either raise it or treat the server as a session-lifetime case below.

#### A maximum session duration needs a session per poll cycle

Some servers cap a session's total lifetime: past a fixed age the session is closed however active it has been. No heartbeat defeats that.

The remedy is `connection_per_poll` (`--connection-per-poll` on the command line), which opens a fresh SFTP session at the start of each poll cycle and releases it before the loop goes idle again. When to set it, what it costs, and the two idle stretches that still hold a session are in the `connection_per_poll` row in [EXCHANGE_REFERENCE.md](EXCHANGE_REFERENCE.md#sftp-only-options). At deployment time:

- **It is a local choice, not a bilateral one.** The partner's side is unaffected and need not match. Only the party facing the capped server sets it.
- **Pair it with a long poll interval.** Every cycle pays a full SSH handshake, so set a minutes-scale `poll_interval_ms`; a sub-minute interval draws an information line from the CLI.
- **It replaces the heartbeat.** No heartbeat is armed in this mode, so the two are alternatives, not layers.

Setting neither leaves the default held-session mode, where a clean mid-exchange drop is re-dialed and the interrupted operation re-issued, up to the `max_reconnect_attempts` budget over the whole exchange, after which the next drop ends it (see [EXCHANGE_REFERENCE.md](EXCHANGE_REFERENCE.md#shared-options)). That budget does not answer a server that caps every session.

Neither setting has any effect on a browser party ([Limits of the browser path](#limits-of-the-browser-path)).

### Object-store and managed SFTP front-ends

Object-store SFTP front-ends -- AWS Transfer Family over S3, Azure Blob Storage's SFTP endpoint, Google Cloud Storage bridges -- work with Alcove in **retain mode**: set `retain_files` on both parties, and on the command line `--retain-files` supplies the two settings it requires, `lockless_rendezvous` and `timestamp_in_filename` (see [EXCHANGE_REFERENCE.md](EXCHANGE_REFERENCE.md#sftp-and-shared-folder-options)). Retain mode rendezvouses through an acknowledgment-marker barrier instead of an exclusive-create lock, which an object-store front-end may not honor. Retain mode is bilateral: both parties set it, and a mismatch fails fast at rendezvous. A front-end that implements rename as copy-then-delete works in either mode, because Alcove never renames onto a name that already exists and a reader waits for a message's declared byte count before reading it.

Two checklist items still apply, the first more so in retain mode:

- **Keep the rendezvous prefix out of every lifecycle and auto-expiry rule** (S3 Lifecycle, Azure lifecycle management, and their equivalents). Retain mode leaves the exchange's files in place, so an expiry rule is more likely to reach them, during an exchange as well as after it.
- **No upload-triggered move or quarantine automation, and no antivirus/DLP scanning on the prefix.**

### Negotiating only FIPS-approved algorithms

A deployment required to use FIPS-approved cryptography constrains what the SSH layer will negotiate from the connection's own configuration, with no server-side cooperation needed. The settings, what each excludes, what happens when the partner's server offers nothing approved, and the host-key gap no client-side setting can close are in [FIPS_SFTP_PROFILE.md](FIPS_SFTP_PROFILE.md).

### Local development and testing

The test suite's own SFTP servers are for testing, not a production reference; see [TESTING.md](TESTING.md).

## See also

- [COMMUNICATION.md](COMMUNICATION.md) - the communication channels and services described here
- [CLI.md](CLI.md) - CLI configuration for connecting to the services described here
- [FIPS_SFTP_PROFILE.md](FIPS_SFTP_PROFILE.md) - constraining an SFTP exchange's SSH negotiation to FIPS-approved algorithms

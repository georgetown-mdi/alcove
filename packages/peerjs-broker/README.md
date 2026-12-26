# @alcove/peerjs-broker

The PeerJS-compatible WebSocket signaling broker two parties rendezvous through before their WebRTC data channel opens. It brokers only rendezvous-setup messages: no exchange payload crosses it, and the parties authenticate each other directly (see [docs/SECURITY_DESIGN.md](../../docs/SECURITY_DESIGN.md#channel-security)). Its upgrade-surface bounds -- inbound frame size, handshake parameter lengths, timeouts, the liveness reaper, and the relay queue caps -- are specified in [docs/spec/SIGNALING_SERVER_BOUNDS.md](../../docs/spec/SIGNALING_SERVER_BOUNDS.md).

This package is this project's own code, maintained and linted like the rest of the repository. `src/contrib/` began as an import of [peerjs-server](https://github.com/peers/peerjs-server) and is still derived from it, under the MIT license carried beside it; about half of its lines are this project's, including every bound this broker enforces, concentrated in `services/webSocketServer/index.ts`, `models/realm.ts`, and `models/messageQueue.ts`. Everything outside `src/contrib/` is this project's alone. Why the code is kept rather than rewritten: [docs/notes/vendored-broker-rewrite.md](../../docs/notes/vendored-broker-rewrite.md#the-verdict).

The package is TypeScript source with no `build` script. It reads only the library modules `BROKER_LIBRARY_MODULES` in [`eslint.boundaries.mjs`](../../eslint.boundaries.mjs) lists, none of which reaches a package: this is a network-facing process, so the packages it can reach at run time are the packages an advisory can force a redeploy over. [docs/notes/broker-runtime-closure.md](../../docs/notes/broker-runtime-closure.md) records why. The deployed broker is the standalone entry point below, run as a service of its own from one built file that holds it, the workspace sources it reaches and `ws` (`rollup.config.mjs`, built by [`scripts/pack-relay-host.mjs`](../../scripts/pack-relay-host.mjs)); the build refuses any other package, and `scripts/service-bundles.test.mjs` checks what the file imports and holds. Elsewhere it runs from source: the web app mounts none of it, and its dev loop and test setup, like the CLI's signaling test harness, spawn that entry point.

## Running it standalone

```sh
npm start -w packages/peerjs-broker
npm start -w packages/peerjs-broker -- --host 0.0.0.0 --port 9000
```

By default it listens on `127.0.0.1` on an ephemeral port, mounts the signaling server at `/api`, and accepts the PeerJS protocol's well-known `peerjs` realm key. It prints one line, `alcove-broker <port>`, on stdout once it is listening, then stays up until it is signalled; nothing else reaches stdout, so a parent process reads the port with a single match. That line reports the port alone -- the address is the operator's own instruction, while an ephemeral port is not known until the bind returns.

| Setting      | Flag               | Environment           | Default         |
| ------------ | ------------------ | --------------------- | --------------- |
| Bind address | `--host <address>` | `ALCOVE_BROKER_HOST` | `127.0.0.1`     |
| Port         | `--port <number>`  | `ALCOVE_BROKER_PORT` | `0` (ephemeral) |
| Mount path   | `--path <mount>`   | --                    | `/api`          |
| Realm key    | `--key <api-key>`  | --                    | `peerjs`        |
| Deployed-commit marker | -- | `ALCOVE_BROKER_DEPLOYED_MARKER` | `/var/lib/alcove-host-pull/deployed` |
| Pull status record | -- | `ALCOVE_BROKER_PULL_STATUS` | `/var/lib/alcove-host-pull/status` |

A flag takes precedence over the environment variable beside it, and an environment variable set to an empty value counts as unset. A port that is not a whole number from 0 to 65535, a blank value, a repeated flag, a flag with no value, a mount that does not begin with `/` or that holds `?`, `#`, `%`, an empty segment, or a `.` or `..` segment, and any unrecognized argument are each refused before the broker starts, with a message naming the flag or the variable the value came from; the process exits 64, the same usage exit the CLI uses. A mount is held to a literal path so the readiness endpoint below is a literal child of it; a trailing slash on the mount is dropped rather than refused. A bind the operating system refuses -- an address that is not this host's, a port already taken -- is reported the same way and exits 69, as is a later fault on the listening socket.

The runner bounds the window before it has a request in hand: a 10-second header timeout, a 15-second request timeout, and a 10-second idle bound on a socket that has not begun -- or has stopped part-way through -- its request. Node enforces the header timeout on a periodic sweep rather than a per-connection clock, so a client dribbling headers is closed at up to roughly 30 seconds, not 10 -- the figure to size a front proxy's timeout against. A peer that connects and sends nothing, or dribbles its headers, is closed rather than held; an established WebSocket is outside all three, governed by the liveness reaper instead. The values are the ones [docs/spec/SIGNALING_SERVER_BOUNDS.md](../../docs/spec/SIGNALING_SERVER_BOUNDS.md) states for the signaling upgrade surface, held in [`packages/websocket-service`](../websocket-service/README.md) (`src/standaloneUpgradeBounds.ts`). The runner terminates no TLS, so a deployment reachable off the host still puts it behind a front that does.

## Readiness

The runner answers `GET` and `HEAD` on `<mount>/health` -- `/api/health` under the default mount -- with `200` and the body `ready` followed by a newline: the runner sends `ready\n`, so an operator matching on the exact body should account for the trailing newline rather than mis-configure a probe. It sits under the mount rather than at the root so one route rule in front of the broker covers the probe and the signaling endpoint together. A query string or fragment on that path is ignored, so a probe that appends one -- `/api/health?x=1` -- is answered `200` as well; the comparison runs on the path the request target names, decoding nothing. Any other path, and any other method on the probe path, is refused with `404` and its connection closed: the broker handles WebSocket upgrades and this one endpoint, and nothing else is part of any wire it serves.

The handler is installed and the signaling server mounted before the runner listens, so an answer means this process is accepting connections with its upgrade route attached. That is the whole of what the body states: it is a fixed line, since reporting registered peers or queued frames would put rendezvous metadata on an unauthenticated endpoint. What the probe does disclose -- that a broker is running here -- anyone who can reach the port already learns by opening a WebSocket, so it needs no gate of its own.

### Deployment headers

Every `200` answer, to `GET` and `HEAD` alike, also has three headers about the host's deployment, read from the files [the host pull](../../infra/host-pull/README.md) writes:

| Header | Value | Read from |
| ------ | ----- | --------- |
| `alcove-deployed-commit` | The full commit the pull last deployed: the last whose installs passed | The deployed marker, `/var/lib/alcove-host-pull/deployed`, or the file `ALCOVE_BROKER_DEPLOYED_MARKER` names |
| `alcove-last-pull-outcome` | The last pull run's outcome, one of those in [the pull's Outcomes](../../infra/host-pull/README.md#outcomes) | The `outcome` line of the status record, `/var/lib/alcove-host-pull/status`, or the file `ALCOVE_BROKER_PULL_STATUS` names |
| `alcove-last-pull-time` | When that run ended, UTC, as `2026-10-13T06:04:17Z` | The `time` line of the same record |

Each value is `unknown` when its file is missing, unreadable, not a regular file or larger than its cap, or when the value is not in the shape the pull writes; the probe still answers `200`. A host that does not run the pull answers `unknown` for all three. An environment variable set to an empty value counts as unset.

Nothing else from the two files is published: not the record's `reason` line or its other commits, no file path and no error detail. Both values are fit for a caller without credentials: the repository is public, so a commit discloses nothing, and an outcome discloses only whether the host is current. After a security fix lands on public `main`, though, these headers show whether the host still runs the commit before it, for about a day at the daily pull, and longer after a pull that ended `failed` or `rolled-back`. The broker reads the files at most once a minute and answers every probe in between from that read, so a probe sees a new run's record up to a minute late. The nightly check that reads these headers is [the deployment check](../../infra/broker/README.md#the-deployment-check).

## Diagnostics

Every socket the broker releases without going on to serve it -- an upgrade no co-resident listener answered, an error caught while the socket was still nobody's, a client socket that faulted, a frame that did not parse, a fault raised dispatching one that did -- is written to the caller's diagnostic sink, naming the path that raised it, up to the volume the rate limit below admits. Past that the rest of the window is shed under a notice marking where the shedding started; the full count and which paths lost reports ride a second notice, written only once a later diagnostic arrives, so an operator can still tell a broker refusing what is dialed at it from one nobody is dialing.

The channel contains peer-controlled text (a parse failure quotes the bytes it choked on), so the sink escapes what it writes and caps its own volume. The escape format is specified in [Display sanitization escape format](../../docs/spec/DISPLAY_ESCAPE.md#display-sanitization-escape-format). The 256-character cap on one escaped detail and the rate limit -- at most 10 diagnostics per 60-second window, plus the two shedding notices -- are specified in the bounded-release paragraph of [Web signaling surface bounds](../../docs/spec/SIGNALING_SERVER_BOUNDS.md#web-signaling-surface-bounds).

Where the lines go is the caller's: `CreatePeerServerWSOnly` takes a `SignalingDiagnosticSink` -- one function, taking one line of already-escaped text -- as a required argument ahead of its options, so no embedding builds a broker without saying where its reports go. The standalone runner writes to stderr, leaving stdout for its ready line.

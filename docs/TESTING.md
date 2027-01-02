---
title: "Testing Reference"
---

# Testing reference

The commands to run each suite are in
[CONTRIBUTING.md](../CONTRIBUTING.md#testing). This document is the reference
behind them: the integration-test backends and profiles, the console sentinel,
the browser-suite plumbing, where a test goes, where shared test material
lives, and the coverage and mutation-testing rationale.

## Console output from passing tests

The library, CLI, and web suites, and every run started from the repository root, print a test's console output only when the test fails (`silent: "passed-only"`).
The library and CLI `test:stress` scripts and the web `test:live-webrtc` script pass `--silent=false`, so their output prints for passing tests too.
For any other run, add `--silent=false` to see it for passing tests.
The CLI unit project sends what a test writes to `process.stderr`, the CLI's log lines included, through the same console output (`apps/cli/test/stderrAsConsole.setup.ts`).
The other CLI projects write those lines straight to stderr, and they print either way, as does what a child process writes to an inherited stderr.

## Integration tests

Must pass before a PR merges to `main` or `staging`.

CLI. The suite stands up an SFTP server and drives the real SFTP adapter
against it over a loopback socket. It is self-managing -- a vitest `globalSetup`
on the integration project starts the server before the suite and stops it
after -- so no manual steps are required:

```sh
npm run test:integration -w apps/cli
```

By default the server runs in-process (an `ssh2.Server` on an ephemeral
loopback port serving a temporary directory), so each run -- and each worktree
-- is isolated with no shared port or state. Set `ALCOVE_SFTP_BACKEND=native`
to run the same suite against a native OpenSSH `sshd` spawned as an
unprivileged child, exercising the adapter against a real server:

```sh
ALCOVE_SFTP_BACKEND=native npm run test:integration -w apps/cli
```

The native backend runs hardened configurations real deployments use, selected
by `ALCOVE_SFTP_NATIVE_PROFILE` (default `baseline`, the plain forced
`internal-sftp` config); the same conformance suite runs against each:

```sh
ALCOVE_SFTP_BACKEND=native ALCOVE_SFTP_NATIVE_PROFILE=restricted-crypto npm run test:integration -w apps/cli
```

- `restricted-crypto` -- a locked-down kex/cipher/MAC/host-key/pubkey policy,
  plus a test that a client offering only a key exchange the policy excludes (one
  OpenSSH allows by default) is refused.
- `rate-limited` -- connection and auth rate limits. The suite running under them
  is the coverage; there is no exceed-the-limit test (it would be CI-flaky).
- `allowlist` -- an explicit `user@host` allow matrix, plus a test asserting a
  valid key under a username other than the served user is rejected.
- `chroot` -- `ChrootDirectory` confinement, plus a test that a path outside the
  served root is unreachable from a chrooted session. It needs `sshd` running as
  root over a root-owned jail, so it runs only on Linux as root and is launched
  through a dedicated script that skips cleanly (exit 0, with a message)
  everywhere else:

```sh
# Linux only; skips cleanly elsewhere. The PATH forwarding lets npm and node
# resolve under sudo when secure_path would otherwise drop them (the CI leg uses
# the same form); a plain `sudo npm run ...` works where sudo keeps your PATH.
sudo --preserve-env=PATH env "PATH=$PATH" npm run test:integration:native-chroot -w apps/cli
```

The harness itself is `apps/cli/test/sftpServer/`: `index.ts` selects the backend
from the environment, `inProcessServer.ts` and the native backend implement
the two, `globalSetup.ts` starts and stops the selected one, and `testContext.ts`
hands each test its connection details, per-party credentials, and rendezvous
paths. The native backend is `@alcove/testkit/nativeSshd`
(`packages/testkit/src/nativeSshd.ts`), shared with the web browser suite's
SSH client cases (see [Browser suite](#browser-suite)). Beyond the profiles it
serves an ECDSA P-256 host key beside or instead of the ed25519 one, appends
caller-supplied sshd directives (validated by `sshd -t` with the rest), and
authorizes a client key while it runs, which sshd reads on the next
authentication attempt; `apps/cli/test/integration/nativeSshdOptions.test.ts`
drives each of the three.
The in-process backend adds two surfaces a real `sshd` cannot offer:

- Fault injection -- a malformed NAME or DATA packet, an answer a test chooses
  for one OPEN, OPENDIR, or READDIR (a reply of another type, a status, or a
  truncated packet), a request accepted and
  never answered, transient RENAME failures or every RENAME refused, a write
  torn at its close (the file kept, removed, or truncated), capped READDIR batches, a run of
  READDIR batches holding neither an entry nor end-of-directory (the
  progress-free flood the listing's round-trip cap exists for, and the only
  shape that reaches it), and a NAME reply of a chosen width (the hook the
  pinned stack's reply wall is measured through; see
  [docs/spec/SFTP_STACK.md](spec/SFTP_STACK.md#re-verification-by-test)).
- `sessionControls.ts`, the session-lifecycle hub -- lifetime, op-count, and
  idle caps that drop a live session, one-shot drops armed on the Nth further
  operation or on a wall clock, a withheld-close mode that consumes the client's
  FIN and sends nothing back, leaving it in half-close, and a handshake stall
  that accepts the TCP connection and writes nothing past the identification
  string ssh2 has already sent by then, so the key exchange never comes and a
  dial hangs established but never ready. The stalled connections are counted,
  which is how a case knows the stall has reached a dial rather than acting on a
  handshake that then completes, and they can be closed from the server's side,
  which is the only way to end a parked dial with a peer close rather than with a
  teardown the client drove. A live session can also be made to
  VANISH: from that moment the server neither answers nor closes it, so the
  client sees no `end`, no `close`, and no further byte, and can learn of it only
  from its own liveness deadline. Unlike the withheld close it fires against a
  session that has asked for nothing, and it composes with the caps, so a server
  can both cap sessions and never close one cleanly. Every vanished session is
  released at teardown -- a socket silenced on both halves cannot answer the
  `end()` the backend's `stop()` uses to close it -- and any release that reaches
  one hands back both halves at once, so no case can measure over a session that
  is half itself again.
- Rename-tear staging, on the same hub. The op-count drops arm a teardown as a
  request is counted and defer it, so whether that request's filesystem work ran
  before the connection went is a race; these cut at a named point inside the
  RENAME handler instead -- before any filesystem work, or from inside the
  `fs.rename` callback with the write durably in place and the reply never
  written. The landed destination can be removed at the tear (standing in for a
  partner that consumed it), and a STAT/LSTAT of it can be held until it has been
  REMOVEd, which orders a real partner's consume-delete strictly before the
  sender's landed-confirmation probe of the same path.
- Request accounting, on the same hub. A meter counts requests as they arrive
  and replies as they are written, across every session being served at once, so
  a suite driving a concurrent fan reads how deep the client let its request
  pipeline run on the one channel from the end this project owns rather than
  from the client library's internals. A reading holds per-opcode counts and
  the peak simultaneously-unanswered depth. A reply written straight onto the
  channel by a fault injection, and a withheld reply, are never counted as
  answers, so each leaves its request outstanding for the rest of the window.

Adapter behavior against a partner that cuts, stalls, or never closes is
asserted through those controls. A probe that determines a dependency fact
belongs in that tree too: questions about `ssh2` / `ssh2-sftp-client` behavior
are decided by measurement rather than by reading the library, and the probe
that decided one graduates into the suite with the PR relying on the answer,
written as a test driven by this harness -- not left in `scratch/`. The
assumption is critical once a change is built on it, and an assumption no
suite re-checks goes stale silently at the next pinned bump of either package.

#### What the real-server legs cannot reach

The controls above take the SFTP adapter a long way, but not everywhere. Four
classes of its behaviour are held by the unit suite's hand-modelled
`ssh2-sftp-client` alone, and stay there. Each is a limit of what a server can be
made to do, not a gap waiting for a case, so a plan that decomposes the adapter
has to keep the model for them rather than promise to retire it:

- **The API-drift feature detects.** The adapter reaches through
  `ssh2-sftp-client` to the `ssh2` client, its socket, and the raw SFTP session
  (`client._sock.destroy()`, `client.on()`/`once()`/`removeListener()`,
  `client.end()`, `setNoDelay`/`setKeepAlive`, and `sftp.open`/`close`/`opendir`/
  `readdir`), and guards each reach so a version that relocated one degrades with
  a named warning instead of throwing. What those guards test is this process's
  own dependency tree, not anything on the wire, so no server, fault injection or
  hardened profile can make one true while the pinned versions expose everything
  they check. They exist to fire at the next bump, which is exactly the "does the
  API still look like this" question that belongs to a model rather than to a
  measurement.
- **`createExclusive`'s SFTPv4+ `FILE_ALREADY_EXISTS` (status 11) arm.** Driven
  against both backends, an exclusive-create collision reports SFTPv3's
  ambiguous `SSH_FX_FAILURE` (status 4) and nothing else -- the in-process
  `ssh2.Server` double and OpenSSH's `internal-sftp` agree -- which the adapter
  resolves through its own existence check. Reaching the status-11 normalization
  means fabricating a status no server here sends, so it would take a new
  fault injection rather than a new case.
- **`put`/`putStreamOnce`'s one-shot `ReadableStream` source.**
  Nothing server-side distinguishes it from the `Buffer` path, and no call
  site in this app hands one: every `FileSyncConnection` put passes a `Buffer` or
  a chunk list. A real-server case would have to call the adapter directly with
  a stream to reach it, which is what the unit suite already does.
- **The inter-attempt dead-session window.** `renameOnce`'s guarded outcome is
  driven at method entry against a real server socket whose SFTP channel has
  been destroyed (`sftpConnection.test.ts`'s "a fatal 'error' on the raw SFTP
  wrapper does not crash and fails terminally"). A fatal session error landing
  in the short window between two attempts of a retried operation is a race no
  server here can be held to, so that window stays the model's ground alone --
  `ssh2SftpAdapter.test.ts`'s "stops retrying when a fatal session error lands
  between attempts".

The CLI's WebRTC transport is a project of its own, `webrtc`, holding the files
under `apps/cli/test/integration/webrtc/`:

```sh
npm run test:integration:webrtc -w apps/cli
```

It is separate because it is transport-agnostic to everything the SFTP suite
sets up -- two loopback werift peers meeting through the vendored broker, with
no SFTP server involved -- while `test:integration` is run repeatedly per pull
request, once per SFTP backend and once per hardened-`sshd` profile. As its own
project it runs exactly once (see `.github/workflows/cli_build_and_test.yaml`,
which `release.yaml` calls as its ship gate), and a new file joins it by being
written in that directory rather than by matching a naming convention. Its
project skips the SFTP `globalSetup` entirely, so no server is started for it.

`broker.test.ts` holds one check that is slow by design -- that a registered
CLI peer is still registered and routable after the broker's silent-socket
reap window has passed, which takes a real 25-second wait. It is kept rather
than trimmed: it is the only place the CLI client's own heartbeat cadence is
joined to the vendored broker's reap window over the real wire, and the two
constants live in different workspaces, so no unit check on either side can
stand in for it. It runs in its own worker process alongside the longer
transport file.

Its broker harness is `apps/cli/test/signaling/`. It starts the repository's own
vendored PeerJS broker as a child PROCESS rather than importing it, because a
deployed broker is a service of its own and the CLI's client is measured against
what that service does on the wire; the process entry point it spawns is
`packages/peerjs-broker/src/standalone.ts`, which is why
`.github/workflows/cli_build_and_test.yaml` has that workspace in its path scope
as well as `apps/cli`. Each file starts a broker of its own. The same measurement
discipline applies here as to the SFTP tree: what the CLI's hand-written
signaling client and PeerJS framing rest on was established by driving the real
broker and the real `peerjs`/`peerjs-js-binarypack` packages, and the
assumptions that follow are held as checks -- see
[docs/spec/WEBRTC_STACK.md](spec/WEBRTC_STACK.md#upgrading-the-cli-webrtc-peer-werift).

The peers' ICE server list names a second loopback harness server,
`apps/cli/test/integration/webrtc/refusingStunServer.ts`: a STUN server on an
ephemeral port that answers every binding request with an error. werift waits
out a fixed 5 s gathering timer on a STUN entry nobody answers, once per peer
connection, and a refusal ends the query at once with the same host-only
candidates.

The harness takes further runner arguments and environment entries, which is
what `brokerStandaloneSurface.test.ts` beside it uses to drive the runner's
operator surface -- the address and port it binds, the readiness probe a
deployment reads, and the refusal an option it cannot act on produces. What each
setting resolves to from an argument vector and an environment is checked
without a process in
`packages/peerjs-broker/test/signalingStandaloneOptions.test.ts`, beside the
broker's other unit tests (`npm test -w packages/peerjs-broker`).

One assumption the live suite cannot hold, and where it lives instead: werift
inlines its ICE candidates in the SDP, so two peers connect on loopback even
when every trickled candidate is discarded. The candidate-queue rule the
transport exists to honour is therefore invisible end to end and would fail only
in the field. It is pinned in
`apps/cli/test/unit/connection/webrtcNegotiation.test.ts`, which drives the
negotiation against a scripted broker and peer connection and
asserts the ORDER of what goes on the wire.

#### The one-command acceptance leg

`oneCommandAcceptance.test.ts` drives whole COMMANDS rather than the transport
beneath them: an inviting `alcove invite` creates a webrtc invitation and waits,
and an accepting `alcove accept INVITATION INPUT_FILE OUTPUT_FOLDER` resolves its
positionals, renders the consent surface, takes its confirmation from stdin,
resolves the connection from the invitation's own endpoint, dials, and runs the
exchange, with the linkage result asserted on both sides. Both parties are
child processes (`apps/cli/test/cliProcess.ts`), so each run has its own argv,
stdin, stdout, and exit code; an acceptance driven through the exported handler
would have to stub the confirmation prompt, which is the checkpoint the leg
exists to cover. It costs about fifteen seconds, most of it ICE gathering falling
back to host candidates.

The leg needs a `wss://` coordination server. An invitation's connection endpoint
is a credential-free locator with no scheme, so an acceptance seeded from one
resolves the coordination server over TLS, and the one-command form has no
configuration file for an operator to set `secure: false` on first. So the leg
puts a TLS terminator (`apps/cli/test/signaling/tlsBrokerFront.ts`) in front of
the same vendored broker every other file here spawns, pipes each stream through
unread, and starts each party with `NODE_EXTRA_CA_CERTS` pointed at the throwaway
certificate -- trusting that one certificate in that one process rather than
disabling verification anywhere. Terminating in front of the broker rather than
inside it keeps the spawned entry point, and every byte the broker sees, the same
as the rest of the project's.

A broker or environment failure stays distinguishable from an exchange failure. A
precondition test ahead of the leg fetches the broker's own 404 through the
front, with the throwaway certificate as its only trusted authority, so a broker
that did not start, a front that is not listening, or a certificate this
environment could not create fails as itself; past it, a failing leg belongs to the
command path. Each party also has a hard deadline of its own, so a stalled
run is reported with its exit status and the tail of its diagnostics instead of
running until the framework kills the worker under it.

### The relay host's services as built

A relay host runs the signaling broker and the WebSocket relay as one built file each ([RELEASES.md](RELEASES.md#the-broker-core-build)), while the suites that spawn either run its TypeScript.
`ALCOVE_TEST_SERVICES_DIR` runs the CLI's suites and the WebSocket relay's standalone test against the built files instead; it names the `services` directory of a packed tree, by an absolute path:

```sh
packed="$(mktemp -d)"
node scripts/pack-relay-host.mjs "${packed}/tree" "${packed}/tree.tar.gz"
export ALCOVE_TEST_SERVICES_DIR="${packed}/tree/services"
npm run test:integration:webrtc -w apps/cli
npx vitest run packages/websocket-relay/test/standalone.test.ts
```

The web application's suites start the broker from its TypeScript whatever the variable holds (`apps/web/test/utils/standaloneBroker.ts`).
Every other suite of the two workspaces imports their modules, so it runs against the sources alone.
CI does not set the variable: `scripts/pack-relay-host.test.mjs` starts both files there as their systemd units do, and `scripts/relay-websocket.test.mjs` pairs two parties through the built relay.

### The backend-agnostic project

The integration files no SFTP backend differentiates are a third project,
`backend-agnostic`, holding the files under
`apps/cli/test/integration/backendAgnostic/`:

```sh
npm run test:integration:backend-agnostic -w apps/cli
```

Each drives a filedrop directory, a listener it stands up itself, or nothing on
a socket at all, so every backend and hardened profile would reach the same
result for it -- and `test:integration` is run six times per pull request. Like
the WebRTC project it starts no SFTP server, runs exactly once (see
`.github/workflows/cli_build_and_test.yaml`, which `release.yaml` calls as its
ship gate), and a new file joins it by being written in that directory.

The bar for writing a file there is that no leg differentiates what it
EXERCISES, not merely what it asserts. A file that reaches the suite's server at
all -- including incidentally, through a fixture, a control case, or a teardown
-- belongs in `integration`, because moving it takes that exercise off the
native and hardened legs entirely. Where only part of a file clears that bar the
file is split rather than moved whole: `dialPeerIdentification.test.ts` keeps the
dial paths that run over the server, while its two host-key probe entry points,
which dial a peer of their own, are
`backendAgnostic/hostKeyProbePeerIdentification.test.ts`, with the assertions
both halves share in `apps/cli/test/integration/peerIdentification.ts`.

A move trades a recurring per-leg cost for a one-off one, so measure it first: a
case costing milliseconds saves milliseconds five times over and still leaves a
split file to keep in step. Several leg-agnostic cases are left in
`integration` on that measurement.

### Gating a case to the in-process backend

A case in `integration` that only the in-process server can be driven to -- a
withheld close, a vanished session, a key exchange narrowed mid-run, a listener
ceiling -- declares itself with the shared `inProcessOnly` gate
(`apps/cli/test/sftpBackendGate.ts`) instead of `test`, and the file states
above it what the native backend cannot do. The gate reads
`ALCOVE_SFTP_BACKEND` once at module load, so every case in a file sees the
same answer. Reach for it only where a real `sshd` exposes no control for the
state under test: a behavior both backends show belongs in the
backend-agnostic project above.

A standing console sentinel guards all three CLI integration projects:
it wraps `console` directly and fails a test file at `afterAll` on any
`console.log`/`warn`/`error` that no allowlist matcher accepts (the inverse
of blanket silencing, and the one check that sees third-party `console.*`
which the loglevel-based `withCapturedLogs` cannot). If your change makes
the suite emit new console output, the fix is to eliminate it at the source
-- route it through the logger or assert it under `withCapturedLogs`;
accept it as intended only by adding a matcher to the allowlist in
`apps/cli/test/integration/consoleAllowlist.ts`, a visible edit a reviewer
sees. A matcher that never fires across a run is reported at teardown so the
allowlist cannot accumulate dead entries. That report is advisory (a warning,
never a failure) and is produced by the `integration` project's `globalSetup`,
so it sees only that project's files: a matcher fired solely by a `webrtc` or
`backend-agnostic` file displays as dead there.

Web (dev server managed automatically -- same pattern as the CLI integration tests):

```sh
npm run test:integration -w apps/web    # auto-starts, waits for, and stops the dev server
```

Some of these specs drive the built console server at
`apps/console/dist/console-server/main.mjs` with the client it serves from
`apps/console/dist/console/`. Others serve the hosted static site in
`apps/web/dist/hosted/` through the static-host harness (below). Run
`VITE_SIGNALING_SERVER_URL=ws://127.0.0.1/api/ npm run build -w apps/web`,
`npm run build:console -w apps/web` and `npm run build:console-server -w apps/console`
first. Without those builds the project fails at setup, naming the missing paths
and the build commands, rather than reporting a pass with those specs quietly
skipped. The console half of `defaultFlowWarnings` also runs the built CLI as
each console server's child, so build it too (`npm run build -w apps/cli`);
without it that half fails in setup.

### Static-host harness

`apps/web/test/staticHost/` is a small Node server standing in for Cloudflare
Pages, which serves the hosted static site. It runs in the test process, on a
free loopback port, and serves only the subset of Pages behavior the site
relies on; the list, and what of it was measured on Pages, is in
[docs/notes/hosted-static-build.md](notes/hosted-static-build.md#static-host-harness).
It refuses to start on an output holding `_redirects` or `404.html` at its
root, and on `_headers` syntax outside that subset. `emergencyServiceWorker`
also makes an emergency build and the build that follows it, in temporary
directories, and deploys each in turn. `appShellWarm`,
`offlineUnvisitedRoute`, `openPageAfterDeploy`, `emergencyServiceWorker`,
`csvWorkerProd`, `securityHeaders`,
`contentSecurityPolicyExchange`, the hosted half of `apiNamespace`, and the
hosted half of `defaultFlowWarnings` run against it; the last also routes
signaling to the standalone broker.

For a dev-server-only run, set `ALCOVE_ALLOW_MISSING_WEB_BUILD=1`:
the built-server specs report as skipped and the run passes. That is this
project's one opt-out, and the only way an absent build is not an error here.

```sh
ALCOVE_ALLOW_MISSING_WEB_BUILD=1 npm run test:integration -w apps/web
```

The dev-server-backed spec (`securityHeaders`) runs either way. Neither root
`npm run test` nor `test:browser` runs this project; `test:integration:browser`
does, and so needs the build.

A few web unit tests read the hosted build too, through `hostedBuildAvailable`
(`apps/web/test/unit/hostedBuildGate.ts`). Without a build they skip on a
workstation and fail under `CI`, whose web unit leg builds the app first;
`ALCOVE_ALLOW_MISSING_TEST_PREREQUISITES=1` skips them there too, and
`ALCOVE_ALLOW_MISSING_WEB_BUILD` does not reach them.

For a faster inner loop you can keep a warm server running across many runs:
`test:integration` detects an already-running server, reuses it, and leaves it
up rather than stopping it.

```sh
npm run dev           -w apps/web    # start (and keep) the dev server in a terminal
npm run test:integration -w apps/web    # reuses the running server
# stop the dev server in the terminal when done (Ctrl-C)
```

## Browser suite

The browser suite -- cross-implementation byte-vector checks, a live PSI
exchange, and React component tests such as the accept consent gate, run in real
Chromium via Playwright -- self-manages the dev server the same way: it reuses a
running `npm run dev`, and otherwise starts and stops its own.

The web app mounts no signaling broker, so both projects' setup
(`apps/web/test/devServer/globalSetup.ts`) first starts the standalone one
(`packages/peerjs-broker`) on an ephemeral loopback port, through the spawner the
live WebRTC leg also uses (`apps/web/test/utils/standaloneBroker.ts`). The suites
that open a real PeerJS connection dial it directly, at the port the setup
provides. A dev server the setup starts is handed that port too and forwards
its `/api/` to the broker, as `npm run dev` from the repository root does
(`scripts/dev.mjs`); the setup counts that server ready only once a signaling
dial through it opens. A reused server is not probed for signaling, since it
forwards to whichever broker started with it.
A dev server the setup starts that exits before answering, a taken port
included, fails the run at once with its last lines of output.
The setup starts both processes through `packages/testkit/src/runnerBoundProcess.ts`,
which ends them with the test runner however it ends, a SIGKILL included; a
reused server is left running. The suites that drive the built console server
start it the same way (`apps/web/test/integration/prodServer.ts`).

The browser project's second setup (`apps/web/test/devServer/websocketRelay.ts`)
runs the WebSocket relay (`packages/websocket-relay`) in the test runner's
process on a loopback port, for the relay fallback suite. It serves `wss` under
the loopback TLS certificate (`apps/web/test/devServer/relayTls.ts`), and the
project launches Chromium with `--ignore-certificate-errors-spki-list` naming
that certificate's key, so the page accepts it and no other; without the switch
Chromium refuses the socket (`ERR_CERT_AUTHORITY_INVALID`). The suite lists the
relay as an exchange's own relay, as a run does, dials it through the
production client, enrolls each exchange's key through a test route beside it,
and reads back what the relay forwarded through another.

The browser SSH client cases (`apps/web/test/browser/browserSshClient.test.ts`),
the SFTP client cases over its channel (`browserSftpClient.test.ts`, beside
it), the file-sync exchange over the browser SFTP transport
(`browserSftpTransport.test.ts`), and the transfers on a server that renews its
keys (`browserSshServerRekey.test.ts`) start OpenSSH's sshd (`@alcove/testkit/nativeSshd`) behind the SFTP relay
(`packages/sftp-relay`), both in the test runner's process, through browser
commands (`apps/web/test/devServer/sshTargetCommands.ts`). The page passes its
own origin, the one origin the relay admits, and sends the client's public key
for sshd to authorize. Without an sshd they skip, as a missing prerequisite
([below](#a-missing-environment-prerequisite-is-named-and-fails-in-ci)). On
Linux sshd also needs its privilege-separation directory: run
`sudo mkdir -p /run/sshd` once, as the CI legs do.

The password sign-in cases start sshd with the testkit's `password` option. An
sshd running as an ordinary user cannot read the system's shadow file, so the
option builds a small library with `cc` and preloads it into sshd, answering
sshd's `getspnam` lookup for the current user with the password's hash from
`openssl passwd -6`. `LD_PRELOAD` and `getspnam` are glibc's, so these cases
skip on any host but Linux.

The SFTP exchange cases (`browserSftpExchange.test.ts`) run a whole exchange
between a browser party and the built `alcove` program in each seat, against the
same sshd: the browser through the relay over its run connection
(`apps/web/src/psi/transport/sftpRunConnection.ts`) and the web app's exchange
lifecycle, the CLI over TCP. The runner's process starts the CLI party through
a browser command (`apps/web/test/devServer/sftpCliParty.ts`), since a page
cannot spawn a process. They live in the browser project rather than the interop
suite because the browser party's SSH client takes the WebCrypto path only in a
page. Without a built CLI they fail, naming the build to run, rather than skip:
the run's prerequisite gate is shared by every project, so it cannot require
the CLI build of this suite alone. `managedSftpReceiptSetting.test.ts` runs a
saved exchange against the same parties after each change of its receipt
setting.

```sh
npm run build -w apps/cli           # the CLI party is the built program
npm run test:browser -w apps/web    # auto-starts, waits for, and stops the dev server
```

It runs in CI as part of the web build-and-test gate (`web_build_and_test.yaml`),
which provisions Chromium on the runner; run it locally too when changing the web
PSI exchange, the cross-implementation vectors, or a web UI component it covers
(such as the accept consent gate).

A change to the web `optimizeDeps` or a worker dependency is verified only
against a cold optimizer cache: remove `apps/web/node_modules/.vite` first -- a
warm cache passes even when the configuration is wrong. Inline vitest projects
do not inherit the root `optimizeDeps`/`resolve` configuration; each project
that needs it has its own.
A `vitest run` of the browser project in which Vite optimizes a dependency its
startup scan missed, and so reloads the test page, fails with an error naming
that cause: add the dependency Vite logs to that project's
`optimizeDeps.include`.

### Locators and text assertions

The browser projects set `browser.locators.exact: false`, so a name given to
`getByRole`, `getByText`, and their siblings matches a substring of the
element's rendered accessible name. A locator that has to match the whole name
passes `{ exact: true }` at its own call site.

Text content is asserted with `toMatchTextContent`, which matches a substring
or a regular expression. `toHaveTextContent` beside it matches the element's
whole text content exactly, so an assertion naming one sentence of a panel
takes the first.

### Console output a failure path logs

The app logs a caught run or exchange failure to the console in a development
build, so a test that injects one also produces the line. The test declares it
with `expectConsole(level, ...lines)` from `apps/web/test/browser/expectedConsole.ts`:
a declared line is kept off the run output, and the test fails if no such line
was logged, so a failure path that stops logging or changes its text is
reported. A line no test declared prints as usual -- a console line in a
browser run is one nobody expected.

### Accessibility checks

These browser tests hold the web app's accessibility, each covering what the
others cannot. Which WCAG 2.1 criterion each one is evidence for is mapped in
[ACCESSIBILITY.md](ACCESSIBILITY.md).

- The contrast sweep (`contrastSweep.ts`, run by `themeContrastSweep.test.ts`
  on the hosted profile and `themeContrastSweepConsole.test.ts` on the
  console's) measures every rendered text element, field value, and empty field's
  placeholder against the WCAG AA floor,
  and the resting border or fill of every field, checkbox, radio, and switch
  against 3:1, in both color schemes. It runs on the same route states as the
  rule scan (`routeStates.ts`, and on the console `consoleStates.ts`), and the
  test fails when a declared route has none. A light-scheme failure not yet
  fixed is listed in `contrastSweep.ts`, and the test fails when a listed one
  stops failing. A sweep sees each state as it mounts, so the verify screen's
  states after a file loads are swept by `verifyReceiptContrast.test.ts`,
  which loads them.
- The rule scan (`accessibilityRules.ts`, run by
  `accessibilityRuleScan.test.ts`) checks a fixed set of DOM-decidable rules --
  unique ids, resolving label and description references, named controls and
  images, heading order, list structure, a page h1 and one main landmark. It
  runs on a state of every route the router declares, and the test fails when
  a route has none; the file header lists the rules.
- axe-core (`axeScan.ts`) runs its WCAG 2.1 Level A and AA rules wherever the
  rule scan runs. Its context is the mounted container, so the document-level
  facts it cannot see there -- each route's title and the page language -- are
  read from source by `test/unit/wcagSourceChecks.test.ts`. A test asserting no
  violation uses `expectNoAxeViolations`, which first moves the pointer off the
  scanned element and finishes the page's CSS transitions: the test page keeps
  the pointer where an earlier test left it.
- The keyboard-only journeys (`keyboardInviteJourney.test.ts`,
  `keyboardAcceptJourney.test.ts`, `keyboardVerifyJourney.test.ts`,
  `keyboardHostedSftpJourney.test.ts`) drive the invite and accept flows, each
  over SFTP as well, and the verify and recurring setup flows from the keyboard
  alone through `keyboardOnly.ts`, assert where focus lands on each step
  change, and run the rule scan, axe, the control boundary sweep, and the
  layout checks on each step and
  on the result and failure states (`stepChecks.ts`). The step checks measure
  text contrast and the control boundaries in both color schemes, switching
  the rendered page's scheme attribute for the second reading. Every element a Tab
  press focuses must look different focused from how it looked before the
  press, the control a journey then activates included
  (`focusIndicator.test.ts` holds that check). A native file chooser
  cannot be driven, so a journey tabs to the file control and hands the file
  to its input.
- The layout checks (`reflowChecks.ts`) mount every route state at 320 CSS
  pixels wide (`reflow.test.ts`) and under the WCAG text-spacing overrides
  (`textSpacing.test.ts`), and fail on content past the viewport's edge or
  text an element clips, except a loading button's label, which is hidden on
  purpose. The keyboard journeys run the same checks on each step they
  reach, putting the viewport and spacing back after.
- The console's own cards render only on the console profile, so they have
  their own states and journeys. `consoleStates.ts` holds a state of each route
  the console renders and its cards' empty, error, and running states, with the
  console's job API stubbed at the fetch boundary; the stub's `routes` option
  answers any other request a state needs, such as a host-key probe, a
  secrets folder listing, or a relay check.
  `consoleAccessibility.test.ts` runs the step checks on each of them, and fails
  when a declared route has none. The console journeys
  (`keyboardConsoleInviteJourney.test.ts`,
  `keyboardConsoleDirectJourney.test.ts`,
  `keyboardConsoleAcceptJourney.test.ts`) drive the console's invite, quick
  exchange, and accept over SFTP from the keyboard as the hosted journeys do.

## Cross-runtime interop suite

The CLI and the web app share no code but the library packages, and their own suites
never meet: each drives both sides of an exchange with itself. The `interop`
project is the one place a real `alcove` process and a party assembled from the
web app's own exchange modules complete a live exchange together, in both
invitation directions, over one file-drop directory.

```sh
npm run build -w apps/cli           # the party on the CLI side is the built program
npm run test:interop -w apps/web
npm run test:interop -w apps/console
```

The web party's files live in `apps/web/test/interop/`, since a test beside them
imports `apps/web/src`; the CLI side is a spawned child process, which is how the
console already drives it. The console server's own live runs of the CLI are in
`apps/console/test/interop/`, and in `apps/console/test/serverAndPage/interop/`
where the page's code reads the outcome
([The console server's tests](#the-console-servers-tests)). Both suites fail,
naming the build command, when `apps/cli/dist/` is absent, rather than skipping and
reporting a pass with no tests run.

One piece of the web party is the harness's rather than the app's, because the
app has no counterpart it could use: the file-drop directory client.
`FileSyncConnection` lives in `packages/file-sync` but its filesystem client
(`LocalFSClient`) lives in `apps/cli`, which `apps/web` may not import. The harness supplies one
scoped to what the file-sync protocol calls, not a second copy of the shipped
client's hardening.

Everything else is each runtime's own: the CLI's argv, configuration, key file,
PSI backend and result CSV; the web app's handshake and application-layer AEAD
wrap, its acceptor assembly, its invitation creation
and inviter spec assembly, and its browser WASM PSI engine.

`cliWebRelayFallback.test.ts` meets the CLI party over the WebSocket relay
instead, with WebRTC blocked. The CLI waits at the standalone broker and parks
at a `wss` relay the test runs on loopback; the web party lists that relay as
its exchange's own relay and races it through the app's fallback. Its WebRTC open
is the harness's: Node cannot stand up a browser peer connection, so it reports
the path failed at once, and the CLI abandons WebRTC on the web party's start
and follows it onto the relay. The CLI trusts the relay's loopback certificate
through `NODE_EXTRA_CA_CERTS`, and the web party through Node's default CA list
(`tls.setDefaultCACertificates`) for the file's duration. A run between a CLI
party and a browser party with WebRTC open, whose relay sockets close unused,
needs a browser peer, so it runs on the live WebRTC leg below; the browser
suite covers that case between two browser parties.

It runs on both `cli_build_and_test.yaml` and `web_build_and_test.yaml`. That is
by design rather than redundant: the drift it exists to catch can land on
either runtime, and each workflow's path scope sees only its own. A release
calls both workflows whole, so it runs the suite on each.

## The console server's tests

`apps/console/test/` holds the console server's suites: `unit/` mirrors `src/`,
and `interop/` runs its jobs against the built CLI. An import there takes what
`apps/console/package.json` declares, and no other app, by the rule in
`eslint.declared-imports.mjs`.

`apps/console/test/serverAndPage/` is the rule's one exception: a test that
checks the server and the page together, such as a warning followed from the
CLI's event line to the text the page renders, may import `apps/web` too. It has
a `tsconfig.json` of its own, which resolves the page's aliases. A test that
needs only one side goes with that side.

Tests that drive the built console server over HTTP, with its page, are in
`apps/web/test/integration/` and import no module of the server.

## Live WebRTC leg

The interop suite above meets a CLI party over a file-drop directory, which is
the only transport a Node host can stand up on its own. The `live-webrtc`
project is where the two implementations meet over the transport they actually
share: a real `alcove` process and a real browser peer, in Chromium, complete
one WebRTC PSI exchange through the standalone signaling broker.

```sh
npm run build -w apps/cli             # the party on the CLI side is the built program
npm run build:console -w apps/web && npm run build:console-server -w apps/console
npm run test:live-webrtc -w apps/web
```

Unlike the interop suite, an absent `apps/cli/dist/` or console build fails
this leg rather than skipping it. The leg is on no script but its own, so a run
that asked for it and got a skip would report a pass over the one thing it was
asked to cover.

It lives in `apps/web/test/liveWebrtc/`, beside the interop suite and for the
same reason: it imports `apps/web/src`, and the CLI side is a spawned child
process. The broker and that process are started by the vitest
browser commands in `test/liveWebrtc/legCommands.ts` -- the channel a browser
test has for work it cannot do itself -- so the test body asserts both parties'
association tables rather than leaving one to a teardown hook.

The CLI holds the inviter role, which is what puts the broker on an origin of
its own rather than the page's: the invitation a CLI party creates from a `ws://`
coordination-server URL names that broker's host, port, and mount, and the
browser peer dials what the invitation names. A browser inviter would name its
own page's origin instead.

`consoleExchange.test.ts` puts the console in the CLI's place: the built
console server, with the broker authored through `PUT /api/jobs/webrtc`, runs a
webrtc job whose CLI child meets the browser peer, once in each seat. Where the
console invites, it mints the invitation through `POST /api/jobs/invitation`
over an input in its working folder, as the app does, before the job is
created. Where the browser invites, the app's listen registers at its build's own signaling
address, which on the test page is the page's origin, so the harness hands the
PeerJS constructor the broker's location instead; that is the one piece of the
seat that is not the app's.

`relayUnused.test.ts` runs the WebSocket relay fallback with WebRTC open. The
leg's Node side runs the relay on loopback over `wss`, under the certificate
the browser project's relay uses (`apps/web/test/devServer/relayTls.ts`), which
the project's Chromium launch trusts and the CLI trusts through
`NODE_EXTRA_CA_CERTS`. The CLI party is an `alcove exchange` inviter whose
configuration names the broker and the relay, so its invitation names both;
the browser party lists the relay from that invitation and races it against
WebRTC through the app's fallback. WebRTC opens, and the case asserts that the
exchange ran over it, that neither side sent its start, that the relay checked
both hellos and forwarded nothing, and that every relay socket closed before
the CLI party began closing its WebRTC connection. The relay closes a party's
socket when its partner's closes, so the browser party's socket factory holds
back each close its race calls until the CLI party's sockets have closed at
the relay. The case then asserts that the CLI party's sockets closed there
before the browser party's, so the CLI party's own race closed them, and that
the browser party's race closed with 1000 every socket the relay had not
already closed. The leg tells the two parties' sockets apart at the relay by
the `Origin` header a browser sends and the CLI's client does not.

`signedScreensExchange.test.ts` runs a signed exchange through the web app's
own invite and accept screens, once in each seat, against a CLI party with
`signing.mode: certificate` and no partner pin. The browser party is driven as
a user drives it: inviting, it makes a new identity on the review step, saves
its file, and names the broker in the invitation's Connection settings;
accepting, it opens the CLI party's invitation and loads an identity file
`alcove signing fingerprint` wrote. Only the router is stubbed, as across the browser
suite. Both receipts go to `alcove record verify`, and each names both
parties: the CLI party's with its own configuration, and the browser party's
with the receipt, record, keys and result the completion screen
offered, the identity file, and the partner fingerprint the screen listed.
The browser party's signed receipt and its record both verify, with no check
left unrun.

`lossyChannelRefusal.test.ts` has the browser party dial an `alcove invite`
through the app's own dial with one change: PeerJS is asked for
`reliable: false`, for which it opens an unordered channel. The case asserts
that the channel was opened unordered and that the CLI party refused it with
exit 76 and the partner-channel cause, writing no result. The reliable channel
the app itself opens is the one `liveExchange.test.ts` exchanges over.

A cross-origin broker is what lets the leg answer whether that broker needs a
CORS header for the browser peer. It does not: PeerJS asks the broker for an id
over HTTP only when constructed without one, and Alcove always supplies the id
derived from the invitation secret, so nothing but the signaling WebSocket
crosses, and CORS does not govern a WebSocket. The leg holds that as a check
rather than as a note here.

One piece of the browser party is the harness's. `src/psi/transport/rendezvous`
loads its config at module scope through a read of `process`, which the browser
runner does not have, so the import throws there; the rest of the browser suite
stubs the whole rendezvous module for that reason
(`apps/web/test/browser/moduleMocks.ts`), and this leg stubs the CONFIG one
level below instead, at the schema's own defaults, so the dial it drives is the
app's own. Everything else is each runtime's own.

**It runs nightly**, from `.github/workflows/nightly_live_webrtc.yaml`, and is
off the pull-request gate. It pays for a CLI build, a browser build and minutes
of real ICE, DTLS, SCTP, and WASM work to exchange six records, while what it
guards -- a divergence between the two implementations on the wire -- moves with
the two transports rather than with the pull requests that land. The standing
per-PR guarantees stay the interop suite above and the cross-implementation
vectors in the browser project; this leg complements them and replaces neither.

A leg that only ran nightly could decay into a flake nobody reads, so its two
failure modes are kept apart in the output. Anything about the ENVIRONMENT -- an
unbuilt CLI, a broker that would not start or answer its readiness endpoint, an
invitation the CLI never printed, a party killed on its deadline -- is raised
under the `live-webrtc leg environment failure:` prefix from the leg's Node side
(`test/liveWebrtc/legTypes.ts`), and the leg's first test is an environment
precondition that fails before the exchange is blamed. An interop divergence is
a failed assertion on an association table, on the identity read off the agreed
terms, or on the close outcome. A browser that will not launch fails the vitest
session before any test runs, which is distinct from both.

The leg also measures what each side's clean close waits, printing both numbers
on one `[live-webrtc]` line. It asserts the browser party's exit against the
ordering the run took, which it reads off the connection the moment before that
party closes: where the browser party closes first the CLI party's close has to
end the wait, and where the CLI party closes first that close has to be already
read, leaving no wait to take. Either way it holds the browser party's wait
under a ceiling set between those endings and the one they replace, which costs
15 s or more. The
durations themselves stay a tracked limit recorded in
[docs/spec/WEBRTC_TRANSPORT.md](spec/WEBRTC_TRANSPORT.md#the-clean-close), read
across runs before anything tighter gates on them.

## Image smoke

`.github/workflows/image_smoke.yaml` builds the default image and the FIPS variant and runs each as an operator does.

- **On every pull request that can change an image, weekly, and on a dispatch**, on amd64: both images' roles, exchanges, file permissions, package lists, and vulnerability scan, and the SFTP relay image.
- **On a pull request from a `release/` branch and on a dispatch alone**, on arm64: the build of both Alcove images, the version each reports, the variant's FIPS provider, the console's page, and a signed exchange. The same runs check that each Docker Hub repository a release copies to exists and is public ([RELEASES.md](RELEASES.md#the-docker-hub-copy)).

To run the arm64 jobs on any other branch, for example after changing a Dockerfile, dispatch the workflow on it: `gh workflow run image_smoke.yaml --ref <branch>`.

**The signed exchange.** `scripts/signed-exchange-smoke.mjs <image>` runs on both images and both architectures.
It takes the steps of [From a quick exchange to signed receipts](CLI.md#from-a-quick-exchange-to-signed-receipts) with each party's signing identity in the folder mounted at `/run/signing`, and passes only when `alcove record verify` reports each party's signed receipt as verified.
It needs Docker alone, so it also runs on a workstation against a local image, and it removes the containers and volumes it makes.

## FIPS base image build

`.github/workflows/fips_base_image.yaml` tests the build on an agency's own base image ([RUNNING_THE_CONTAINER.md](RUNNING_THE_CONTAINER.md#building-on-your-agencys-fips-base-image)), on amd64, when a pull request changes the recipe, the `-fips` image's Dockerfile, OpenSSL configuration, entrypoints or probe, `scripts/stage-runtime.mjs`, or the workflow and its smoke scripts, and on a dispatch. A change to the application code or the lockfile alone does not run it.
It builds the `-fips` image from the tree, then runs `scripts/fips-base-smoke.mjs <-fips image>`, which builds that image onto Amazon Linux 2023 with the certified provider, Red Hat UBI 9 and 10, and Red Hat's minimal Node 26 image on UBI 9.
On each it checks that:

- the startup report names that base's module, in a container run as an arbitrary uid with gid 0;
- the Node that runs is the base's own on the Node image and the Alcove image's on the others;
- the engagement probe passes;
- the console answers;
- the signed exchange above completes.

On the last of those bases, the workflow then checks that no file in the built image has a setuid or setgid bit.

The script needs Docker alone, and leaves the images it builds. `scripts/fips-base.test.mjs` covers what the module reading refuses and the clearing of setuid and setgid bits, with no Docker.

## Kubernetes example check

`scripts/kubernetes-example-check.mjs` applies the Kubernetes manifests in [RUNNING_THE_CONTAINER.md](RUNNING_THE_CONTAINER.md#kubernetes-and-openshift), read out of that section, to a kind cluster.
Each of two namespaces enforces the Pod Security `restricted` profile.
In the first the pods run as the doc writes them, with no `runAsUser`, so as the image's own uid 1000; in the second with a random `runAsUser`, `runAsGroup: 0`, and the same value as `fsGroup`, as OpenShift's `restricted-v2` SCC assigns them.
In each it checks that the profile admits both pod templates, runs the provisioning Job's exchange and one from the CronJob against a partner Job over a shared folder, checks that applying the provisioning Job a second time completes and reports that it ran from the key already stored, runs `alcove doctor mount` on the shared folder in the CronJob's pod, and reads back the key file's mode and owner and both result files.
It refuses a doc pod without the four hardened settings the doc names (`hardeningGaps`), and gives every fixture pod the doc's container settings and `emptyDir` scratch volumes, so both halves of each exchange run on a read-only root; the read-back pod confirms that a write to the image's `/work` fails as a read-only file system.
The [image smoke](#image-smoke) runs its bind-mount, quick, and signed exchanges with the Docker form of the same settings.
The key claim is bound to a `local` volume, which applies `fsGroup` where kind's default local-path storage does not, so the read-back mode is the one the doc's `fsGroupChangePolicy` leaves: with `Always` in its place the check fails on a key file at mode 660.

Then, in two more namespaces under the same two identities, it installs the Helm chart in `charts/alcove` ([RUNNING_THE_CONTAINER.md](RUNNING_THE_CONTAINER.md#installing-with-helm)) in the order that section gives: installed suspended, provisioned by an upgrade, and upgraded back to the CronJob.
It runs one exchange from the provisioning Job and two from the CronJob, the second after a `helm upgrade` that changes the schedule, and reads the key file's digest before and after that upgrade: an upgrade that replaced the rotated key file fails the check, and so does a run after it that did not rotate it.
It then runs `helm uninstall`, checks that the key claim is the same object with the same key file, and reinstalls, checking that the release takes the claim back.
The digests are compared in the check and never printed.

Last, in each chart namespace, it runs `alcove signing fingerprint` on a signing identity held in a Secret, twice, under the chart's pod settings: once with the Secret mounted directly at `defaultMode: 0600`, and once as the chart mounts it with `signing.identitySecret` set.
It reads the mode from the CLI's permission warning in each log, and fails unless the direct mount is reported at `0640` and the chart's copy draws no warning ([Mounting the signing key](RUNNING_THE_CONTAINER.md#mounting-the-signing-key)).

Those four passes, each in a namespace of its own, run at the same time on the one cluster, and each output line of a pass is prefixed with its namespace.
A failing pass prints its namespace's diagnostics and the others run to their end; the check then fails, naming every pass that failed.

`scripts/helm-chart.test.mjs` renders the chart's defaults with `helm template` and holds them to the manifests in RUNNING_THE_CONTAINER.md, field for field apart from labels, along with `helm lint --strict` and each value's effect.
It also packages the chart as the release workflow does and pushes it to a registry it runs on loopback, checking the file name, the `Digest:` line `helm push` prints, and the rule the release depends on: the same bytes and the same modification time give one digest, and a byte-identical copy with another time gives another.
Without `helm` on the host its rendering legs skip and say so; `static_checks.yaml` installs the version `.github/actions/setup-helm` pins, so a change to the manifests alone is held to the chart there.

The `kubernetes_example` job of `image_smoke.yaml` runs it against the default image the smoke job built, once per Kubernetes version in the job's matrix, each a kind node image pinned by digest.
`scripts/kubernetes-example-check.test.mjs` holds the versions in the matrix and the Kubernetes rows of the table in [RUNNING_THE_CONTAINER.md](RUNNING_THE_CONTAINER.md#versions-tested) to the same list.
It is in the workflow's path filter, while `docs/RUNNING_THE_CONTAINER.md` is not: a change to the manifests alone runs `scripts/kubernetes-example-check.test.mjs`, which holds the batch settings the prose states, and the cluster check at the next image change or weekly run, so run it locally after editing them.

A local run needs Docker, `kind`, `kubectl`, and `helm`; it creates a cluster named `alcove-k8s-check` and deletes it at the end:

```sh
docker build -t alcove:k8s-check .
node scripts/kubernetes-example-check.mjs alcove:k8s-check
```

`--node-image IMAGE` creates the cluster from that kind node image, such as one the job's matrix names, and fails when the cluster reports another Kubernetes version; without it, the cluster runs the kind release's default.
`--cluster NAME` runs against an existing kind cluster instead and leaves it in place; `--keep-cluster` keeps the one the run created.

What it does not reach:

- **Other storage drivers.** How a CSI driver applies `fsGroup` is its own; only the `local` volume is measured.
- **OpenShift's SCC admission.** The second namespace sets the identity `restricted-v2` would assign; it does not run the SCC.
- **Other channels.** Every exchange is over a shared folder, and `alcove relay check` is not run.
- **The chart's existing claims, ConfigMap, key store, service account, CA certificate, and environment.** The cluster passes leave `keyVolume.existingClaim`, `dataVolume.existingClaim`, `config.existingConfigMap`, `keyStore`, `serviceAccount`, `caCertificate`, and `extraEnv` unset, and no exchange runs with a signing identity; `scripts/helm-chart.test.mjs` checks only what they render. No Vault or OpenBao server runs in the cluster.
- **`alcove doctor probe`.** It needs an SMB server, which the cluster does not run, so what `smbclient` writes under a read-only root is not measured.
- **The admission policies.** No CI job runs them; the manual [cluster admission run](RELEASES.md#the-post-release-checks) does. `scripts/kubernetes-example-check.test.mjs` holds each policy's identity to the published `cosign verify` pair, and checks the operations it matches, its condition on updates, and the predicate type it verifies.

## The Vault key store

The CLI's Vault key store (`apps/cli/src/vaultKeyStore.ts`) is tested in `apps/cli/test/unit/vaultKeyStore.test.ts`, and `alcove doctor key-store` (`apps/cli/src/doctor/keyStore.ts`) in `apps/cli/test/unit/doctor/doctorKeyStore.test.ts`.
The tests under their `against` blocks run on two servers:

- **The fake** (`apps/cli/test/fakeVault.ts`), in every unit run. It replays answers measured against an OpenBao dev server.
- **A real OpenBao dev server**, when `ALCOVE_OPENBAO_ADDRESS` names one and `ALCOVE_OPENBAO_TOKEN` its root token. `apps/cli/test/openBaoVault.ts` enables and configures the server's Kubernetes auth method at a mount of each test file's own, since test files run in parallel against one server and a mount's configuration names one TokenReview endpoint. It writes one policy and one role, and gives each test a secret of its own, deleted at the end. A test that states the capabilities its policy grants gets a policy and role of its own. Without the address these tests skip.

They cover the read, the check-and-set write, the write conflicts, the sign-in again after the server ends the run's token, and the doctor's sign-in, read, and `sys/capabilities-self` request under a policy that does or does not grant the write.
The tests after the `against` blocks run on the fake alone, since each needs an answer or a failure a dev server cannot be made to give: a refused write, a denied read, Vault's error text repeating a sent value, an unreachable server, a certificate no trusted CA signed, and a timeout.

`.github/workflows/openbao_key_store.yaml` runs both files against the OpenBao release it pins by version and checksum, with `ALCOVE_REQUIRE_OPENBAO=1`, which fails a file instead of skipping its OpenBao tests when the address is unset.
It runs on a pull request touching the key store's source, the doctor's key store check, the three modules the Vault key store reads its token and the server's answers through (`apps/cli/src/sensitiveFile.ts`, `apps/cli/src/util/atSignRefs.ts`, `packages/untrusted-text/src/boundedJsonBody.ts`), either test file, either server module, the TLS certificate helper the OpenBao one loads, or the workflow, and on manual dispatch.
A change deeper in their imports runs it only on manual dispatch.
It is not a required check.

A local run needs the `bao` binary on the same host, since the server must reach the loopback TokenReview endpoint the test serves, and `openssl` for that endpoint's certificate:

```sh
bao server -dev -dev-root-token-id=dev-root -dev-listen-address=127.0.0.1:8200
# in another terminal
ALCOVE_OPENBAO_ADDRESS=http://127.0.0.1:8200 ALCOVE_OPENBAO_TOKEN=dev-root \
  npx vitest run --project unit apps/cli/test/unit/vaultKeyStore.test.ts \
  apps/cli/test/unit/doctor/doctorKeyStore.test.ts
```

What it does not reach:

- **Kubernetes service-account sign-in.** The server's Kubernetes auth method asks a TokenReview endpoint the test serves, which accepts the tokens the test signs. Whether a real cluster accepts a pod's token, and binds it to the role, is not measured.
- **HashiCorp Vault.** Only OpenBao runs.
- **TLS to the server.** The dev server listens on plain HTTP, so certificate trust and the `NODE_EXTRA_CA_CERTS` step are tested on the fake alone.
- **A token that expires on its own.** The test revokes the run's token; a token that reaches the end of its TTL is not waited for.
- **A policy that denies the secret.** The denied read and write are the fake's answers.
- **The write to a deleted secret.** The doctor's tests check what `sys/capabilities-self` states on a deleted secret, not which capability the KV version 2 engine checks when a run writes it.

## What a pull request runs of the library

On a pull request, the three library legs of `.github/workflows/web_build_and_test.yaml` run the tests of the packages it changes and of every package that depends on one of them, directly or through another, as the manifests state it. A package that names one of these under `devDependencies` runs too, and nothing that depends on it does. A renamed file counts for its old and its new package. An application is a package no library depends on, so a change to one alone reaches none. A leg left with nothing to run passes, and says so. The choice is `scripts/lib/affectedLibraries.mjs`.

Every package runs when the pull request changes `packages/testkit`, a file at the root or under `scripts/` that is not markdown, or anything else in the workflow's path scope that no package owns, such as the workflow or a vendored tarball; and whenever the change cannot be read. The legs start only for a change in that path scope, though. It lists the root `package.json`, `scripts/test-libraries.mjs` and the scripts that one imports. Any other script and any other file at the root but `package-lock.json`, `tsconfig.base.json` and `tsconfig.library.json`, such as `eslint.config.mjs` or a vitest reporter under `scripts/lib/`, starts no library leg on its own, and neither does a change to `docs/` or `CHANGELOG.md`. Every package runs too on a push to `staging` or `main` that deploys (one matching the `paths` filter of `.github/workflows/pages_deploy.yaml`), on a release and in a local `npm run test:libraries`.

A test that reads a file outside its package, such as a document or a root script, is named `*.repository.test.ts` and sits directly in the package's `test/`. Every pull request runs all of these, whatever it changes, as the `npm run test:repository` check of `.github/workflows/static_checks.yaml`. Lint refuses such a path in any other library test, unless it is into a package the manifest declares; it cannot see a path assembled as the test runs (`eslint.outside-paths.mjs`).

## Library corpus project

The library's slow, exhaustive sweeps are a vitest project of their own, `corpus`: the linkage-quality corpus, the cascade candidate-set corpus, the two halves of the largest-pairing differential, and the sharded engine's count-only-permuted differential at the shipped shard size. `packages/psi` and `packages/exchange` each declare one, and its files are in the package's `test/corpus/`; the `unit` project leaves that folder out, so `npm test` does not run them. `npm run test:libraries -- corpus` does. As with the stress files, the sweeps sit apart from the modules they exercise.

CI runs a package's project on every pull request that [reaches the package](#what-a-pull-request-runs-of-the-library), as a suite leg of its own in `.github/workflows/web_build_and_test.yaml`, which a release calls whole before it builds an image. `npm run coverage` includes these files, the mutation run leaves them out, and `npm run check:changed` runs one only when the diff changes it.

Put a file in a package's `test/corpus/` when it is both slow and exhaustive, a sweep over a generated or enumerated set of inputs. A module's quick tests and checked-in vectors stay in `unit`, so a slow sweep in a module's test file moves to a file of its own.

## Library stress tier

`packages/psi`, `packages/records`, `packages/standardization` and `packages/exchange` each declare a `stress` project: `npm run test:stress -w packages/psi` runs `packages/psi/test/stress/`, and so for each. They hold the large-input cases kept out of `npm run test` and run on a schedule by `.github/workflows/nightly_core_stress.yaml`, which gives each file a job and a hosted runner of its own, except six short files, which share one job a package. Three engine files (`psiRoundWalls`, `streamedMatchLarge`, `streamedMatchLargeNative`) run weekly, on Sunday, in the six jobs below, and every other file runs nightly; a manual dispatch runs either set or both, on the branch it is dispatched on. Stress files run one at a time, and a case that needs more memory than the machine has skips with a message naming the case, its need, and the memory it found: the free memory, or on macOS, whose free figure leaves out the cache it can reclaim, the available memory `memory_pressure` reports: free, inactive, and speculative pages.

The weekly jobs are sized to a hosted runner, which has 16 GB of memory and ends a job at six hours:

- `psiRoundWalls` has a job for each of the four masking operations of a round of 2^22 values a side. The named operation (`PSI_STRESS_WALLS_OPERATION`) runs on the WebAssembly engine and the native addon runs the rest. The whole round on WebAssembly, which the file runs when no operation is named, takes 6 to 9 hours on a hosted runner.
- `streamedMatchLarge` matches a response of 2^22 on WebAssembly against a setup of 2^24, the per-set maximum. The setup sets the engine's memory and the response the time: a response of 2^24 takes 6 to 9 hours to match. The test adds the memory of the pairs it did not make, 16 bytes each, to the peak it checks. `PSI_STRESS_STREAMED_MATCH_RESPONSE_N` sets another response size.
- `streamedMatchLargeNative` matches a response of 2^24 against a setup of 2^24 on the native addon.

Each limit is 1.5 times the step's time at the slowest hosted runner's rate; `scripts/list-stress-jobs.mjs` has the rates and the times. Hosted runners differ by about 1.5 times on WebAssembly and twice on the native addon.

Dispatch the `weekly` or `all` tier only to confirm a change to the PSI engine path or to one of those three files ahead of the Sunday run: its six jobs each hold a hosted runner for two to four hours, and a measurement that repeats one file multiplies that. Any other change is confirmed with the `nightly` tier.

`npm run test:stress -w apps/cli` runs `apps/cli/test/stress/`, exchanges between processes of the built CLI (`npm run build -w apps/cli` first) at sizes only a large host holds. Nothing schedules it: a host with the memory runs it by hand. Its files skip the same way, and also without a built CLI; the interrupt run, which sends Ctrl-C during masking through a terminal of its own, also skips without util-linux `script`. Its file-sync and WebRTC completion runs can also drive one party on each of two hosts, when no one host holds the pair: `ALCOVE_STRESS_COMPLETION_PARTY` names the party this host runs, and each test file's header lists the other variables its mode needs (file sync: [docs/spec/FILE_SYNC_MEMORY.md, Measured runs at 2^24](spec/FILE_SYNC_MEMORY.md#measured-runs-at-224); WebRTC: the header of [`webrtcCompletion.stress.test.ts`](../apps/cli/test/stress/webrtcCompletion.stress.test.ts)). The relay round ([`websocketRelayRound.stress.test.ts`](../apps/cli/test/stress/websocketRelayRound.stress.test.ts)) needs no built CLI: it sends one round of the largest measured exchange's size between two of the CLI's relay connections through the WebSocket relay's standalone process, and logs the time and the relay's resident set.

## Fuzzing the PSI readers

`npm run fuzz:psi -w packages/psi` feeds seeded, malformed messages to every reader of a partner's bytes and numbers during a match: the PSI engine as vendored in `lib/`, on WebAssembly and on the native addon, and `@alcove/psi`'s readers of sets, index lists, groupings, index tables, mapped-element lists, the single-pass reply and the reported count. It runs from source under Node and needs no build. The harness is in `packages/psi/test/fuzz/`. A target builds a conforming message, changes it as bytes or as a whole message a sender could have composed, and calls the reader the way an exchange does.

A case fails when a reader ends in any way but these: it returns the value a reference reader written from the spec returns, it raises its typed refusal where the reference refuses, it states this party's own limit, or it asks for a frame the script does not hold. The two engine builds must end alike. A reader that asks for memory out of proportion to the frames it received, a crash, a hang and a process that grows without bound fail too.

The whole-run targets (`cascade-exchange`, `single-pass-exchange`) have no reference to compare with. They replay changed frames of an honest partner, recorded from exchanges drawn from the run's seed, and hold an accepted table to the rules the spec fixes for any partner.

`.github/workflows/psi_reader_fuzz.yaml` runs every target over one fixed seed, in about a minute, on a pull request that changes `engine/`, the vendored engine archive, one of the package files the targets drive, the fuzz test (`packages/psi/test/fuzz/` and the test helpers it imports) or the workflow itself, and on no other. It is on no schedule and is not a merge gate. `scripts/psi-reader-fuzz-paths.test.mjs` holds the workflow's paths to these: a target for a new reader adds its file to `sources` and to the workflow, and a new import of a test helper adds the helper to the workflow. The workflow fuzzes the vendored engine, so a change under `engine/` is fuzzed when a build of it is vendored.

For a longer run, name other seeds and a time for each target:

```sh
npm run fuzz:psi -w packages/psi -- --seed 7 --seed 8 --seconds 300 --jobs 3
```

The run prints a finding as its target, its seed and the cases it may lie in, and not what went wrong, because the logs are public. Under it is the command that reruns those cases with `--detail`. Run that on your own machine to see what went wrong, and report it as [SECURITY.md](../SECURITY.md) says rather than in a pull request:

```sh
npm run fuzz:psi -w packages/psi -- --target engine-match --seed 7 --from 1234 --cases 1 --detail
```

A crash or a hang is known only to a range of up to 64 cases, or to the whole run when it comes after the last case, and the command covers all of them. To narrow the range, halve `--cases`, and where that half passes move `--from` past it.

`SETUP FAILED` means that a target could not build what its cases share, so none of its cases ran. It fails the run and is not a finding about a reader.

## Scheduled runs

The `nightly_*` workflows (`nightly_core_stress.yaml`,
`nightly_live_webrtc.yaml`, `nightly_mutation.yaml`, `nightly_platform.yaml`)
check out `staging` by name, so their scheduled runs test the `staging` tip.
`nightly_relay_deployment.yaml` tests no code: it checks out `main`, the branch
the relay host pulls, and checks that the host has deployed it
([infra/broker/README.md, The deployment check](../infra/broker/README.md#the-deployment-check)).
The weekly dependency audit, CodeQL, image smoke, and published images
workflows, the nightly native Windows package (`native_package.yaml`), and the
daily release verification run on their default ref. GitHub fires a schedule from
the workflow file on `main`, so a change to a scheduled workflow's own
definition reaches its scheduled runs only once it is promoted there; a manual
dispatch runs the definition on the branch it is dispatched on.

A scheduled workflow red for more than `BLOCKING_STREAK` scheduled runs in a
row (`scripts/scheduled-run-streak.mjs`) becomes a blocking item on the project
board, closed by a fix or by retiring the workflow with its reason stated. The
count is of runs, not days: for a weekly workflow it is that many weeks.
`node scripts/scheduled-run-streak.mjs` tallies the current red streak of each
scheduled workflow from `gh run list`, counting scheduled runs only, and marks
a streak past the threshold as blocking. A run that ended because a job passed
its `timeout-minutes` counts as red, though GitHub reports it as `cancelled`; a
run that a person or a concurrency group cancelled does not count.
A workflow with more than one cron,
such as the nightly and Sunday tiers of `nightly_core_stress.yaml`, gets one
streak per tier. The script header states which run endings count as red.

### Per-file test durations

The CLI, web, and static-check jobs set `ALCOVE_VITEST_JSON_DIR` on their test
steps, so each vitest run writes vitest's JSON report into that directory
(`scripts/lib/jsonReportReporter.mjs`, registered beside the skipped-leg
reporter). `.github/actions/test-durations` then lists the job's slowest test
files in the job summary, as many as `DEFAULT_TOP` in
`scripts/slowest-test-files.mjs`, and uploads the reports as a
`test-durations-*` artifact kept for the action's `retention-days`. To rank
downloaded reports, or a local run's:

```sh
ALCOVE_VITEST_JSON_DIR=/tmp/vitest-json npm run test:unit -w apps/cli
node scripts/slowest-test-files.mjs /tmp/vitest-json
```

What a file's duration includes is stated in the header of
`scripts/slowest-test-files.mjs`.

## What a run did not cover

A run that quietly covers less than the suite does is worse than a red one: its
green is read as evidence. Three guards keep the gap visible. The bundle guard is
called by each suite that runs the built CLI. The other two are run-level vitest
options -- read once for a run rather than per project, so a project added later
is covered without registering anything of its own: the prerequisite guard in
`apps/web`'s config, and the reporter in every workspace config and in the root
`vitest.config.mts` as well, since reporters belong to the config that starts a
run rather than to a project it reaches.

### A stale CLI bundle fails the suites that run it

Every suite imports the workspace packages from their source, so a run needs no build of them and cannot test an older one.
`apps/cli/dist` is the exception: it holds its own copy of the packages it uses,
so a suite that runs the built CLI or its PSI worker first compares the bundle's
two files with what they were built from -- the source of `apps/cli` and of every
workspace package the bundle inlines, `rollup.config.mjs`, and the `scripts/lib`
modules that config imports (`CLI_BUNDLE` in `scripts/lib/distFreshness.mjs`). A
bundle that is older, or missing one of its two files, fails the run, naming the
file that outran it and the rebuild:

```sh
npm run build -w apps/cli
```

Those suites are the interop and live WebRTC projects, the browser suite's two
SFTP exchange files, the web integration project's console default flows, and the
CLI's real-worker, memory-probe, and stress files. A run that uses no bundle
needs none.

Set `ALCOVE_ALLOW_STALE_DIST=1` to run them against the bundle as it stands.

The comparison is over modification times, so it catches the ordinary staleness
-- an edited source, or a checkout that rewound one -- and not a bundle built from
a source since reverted to identical bytes.

### A missing environment prerequisite is named, and fails in CI

Some legs need a tool the repository does not ship. The broker's HTTPS legs, the
web relay fallback cases over `wss`, and the CLI's live one-command acceptance
need a self-signed loopback certificate,
which Node cannot issue, so `@alcove/testkit/loopbackTlsCert` shells out to
`openssl` and those legs skip where it cannot create one (no `openssl`, or a
LibreSSL one that takes the flags differently). The browser SSH client cases
need OpenSSH's `sshd` and skip where `findSshd` (`@alcove/testkit/nativeSshd`)
finds none. The SSH key file cases (`sshKeyFile.test.ts`, in the unit and the
browser suite) make their files with `ssh-keygen` and `openssl`
(`apps/web/test/devServer/sshKeyFiles.ts`) and skip without either.

`apps/web/test/requireTestPrerequisites.ts` declares each such prerequisite and
decides what its absence costs, by where the run happens. On a workstation the
run continues, with the missing prerequisite, the coverage it costs, and how to
supply it named on the console. Under `CI`, the run fails instead: a runner is
provisioned to a spec, so a prerequisite absent there is a defect in the image
or the workflow rather than a property of somebody's laptop. Set
`ALCOVE_ALLOW_MISSING_TEST_PREREQUISITES=1` to skip those legs.

A suite that needs a new prerequisite adds it to `webTestPrerequisites()` beside
the certificate. The CLI states four of its own the same way but per leg, since
the legs that must have them are named individually:
`ALCOVE_REQUIRE_WORKER_BUILD=1` on the legs whose suites run the built CLI
worker,
`ALCOVE_SFTP_CHROOT_REQUIRED=1` on the chroot profile,
`ALCOVE_REQUIRE_OPENBAO=1` on the OpenBao job
([The Vault key store](#the-vault-key-store)), and the one-command
acceptance leg's own `openssl`, which it creates its TLS front's certificate with.
That leg reads `CI` and the same `ALCOVE_ALLOW_MISSING_TEST_PREREQUISITES`
opt-out as the web gate, and so does the broker suite's certificate gate
(`packages/peerjs-broker/test/requireLoopbackTlsCert.ts`) and the websocket-service
suite's (`packages/websocket-service/test/requireLoopbackTlsCert.ts`), so an operator whose
machine has no `openssl` sets one variable for all of them.

### Every skipped test is named

Vitest counts skips (`2 passed | 3 skipped`) but names none of them, so a
leg that starts skipping displays as green with nothing to say which suite
went quiet. The skipped-leg reporter (`scripts/lib/skippedLegReporter.mjs`)
ends every run by listing each skipped test under its project and file,
with the reason where a runtime `ctx.skip(reason)` gave one. `test.todo`
is left out, being a placeholder vitest already reports on its own.

It reports and never fails: which skips are legitimate is a per-suite question
-- the SFTP matrix legs skip the backends they are not running, and the whole
matrix together is the coverage -- so failing on one belongs with whatever
declares the prerequisite, as above.

### A platform gate is a skip, not an early return

A test that cannot run on this host declares that with `test.skipIf` /
`describe.skipIf`, so vitest counts the leg and the reporter above names it. A
body that returns before its first assertion instead -- `if (process.platform
!== "darwin") return;` -- still reports PASSED, so a leg that never ran is
counted as coverage and there is no skip for the reporter to see.

`scripts/platform-gate-skips.test.mjs` (run by `npm run test:scripts`, a CI
static check) is what holds that, reading every test module the checkout
contains rather than a maintained list. It fails on a gate that returns early
when the platform is `linux` or `darwin` -- the hosts the suites are actually
run on, CI being Ubuntu throughout -- and reports a gate it cannot
evaluate rather than passing it over. Its reach and what it leaves standing by
design are in its own header.

## Where a test goes

Four rules cover how a test file is named, how it is grouped internally, when
it splits, and where its helpers live.

### Naming

One test file per source module, named for that module: `fileSyncConnection.ts`
tests live in `fileSyncConnection.test.ts`. A test that is not about one
module -- a cross-cutting property, an end-to-end scenario -- is named for the
property or scenario, states that scope in a one-line file header, and sits
beside the module it exercises rather than in a naming bucket of its own.

A `.unit` / `.integration` / `.browser` suffix is never required to route a
file: the directory it sits in already does. Each library package's `vitest.config.ts`
and `apps/cli/vitest.config.mts` route every project by directory alone and
define no suffix glob at all.
`apps/web/vite.config.ts` (around lines 195-249) accepts a `*.unit.test.ts` /
`*.integration.test.ts` / `*.browser.test.ts` suffix as an alternate match
alongside its `test/unit/**`, `test/integration/**`, `test/browser/**` globs,
but a file already under one of those directories matches by directory
regardless of the suffix, and roughly a sixth of the files under
`apps/web/test/unit/` carry it while the rest do not. Name a file for its
module or scenario, not for its project. The one suffix that changes what runs is
`*.repository.test.ts`, on a library test that reads outside its package
([What a pull request runs of the library](#what-a-pull-request-runs-of-the-library)).

### Grouping

Group related tests with vitest's own `describe`, never with a title prefix
written into a string: a title is a `describe` spelled as a string, so it does
not nest, does not collapse in a reporter, and does not survive a rename. A
`describe` title does not repeat the file's own name -- the path already says
which module is under test.

### Size, and when a file splits

A file crossing roughly 1,500 lines is due for a look, not a stop. Nothing
checks the number, so it is a prompt to open the file and ask whether it still
tracks one module, not a gate.

The harder rule: a test file splits when its source module splits. Left
unsplit, it asserts behavior that lives in several modules and a module's
tests become unfindable without grep. Both of this repository's cases have
been split along that line: the SFTP adapter's suite is now one file per
subject beside `ssh2SftpAdapter.ts`, sharing one fixture module, and the
file-sync connection's rendezvous and retain-mode cases sit with the modules
they exercise.

### Where helpers live

A helper used by one group of tests moves with that group when the file
splits. A helper used across a workspace's own test tree lives in that
workspace's test tree -- a library package's `test/utils/`, `apps/cli/test/`,
`apps/web/test/utils/`, `apps/console/test/utils/`. In a library package, each
file of `test/utils/` holds the helpers of one subject, so a suite imports them
rather than defining its own copy. A
helper more than one workspace needs takes one of the two channels documented in
[Shared test material](#shared-test-material) below -- a library package's `testing/` folder
or `@alcove/testkit` -- whose admission rule lives there, not here; see also
[cross-workspace-test-material.md](notes/cross-workspace-test-material.md).

### Directory layout

Test directories mirror the source directories they cover. The vitest project
globs (`test/unit/**` and its equivalents in the other projects) are already
recursive, so grouping a workspace's tests to match its `src/` tree needs no
config change to adopt.

## Shared test material

A helper that only tests use lives in the test tree that uses it --
a library package's `test/utils/`, `apps/cli/test/`, `apps/web/test/utils/`,
`apps/console/test/utils/`. It may import anything the repository declares, root
devDependencies (`typescript`) included, for as long as no workspace outside its
own imports it. A console test takes only what `apps/console/package.json`
declares ([The console server's tests](#the-console-servers-tests)).

A helper that more than one workspace's test tree needs has two channels, and
which one it takes is decided by what it imports, not by what it is about.

A library package's `src/testing/` is the channel for a helper of that package's
subject that needs nothing the package does not already declare in its own
`dependencies`. A test
imports each file by its path (`@alcove/untrusted-text/testing/capturedLogs`), and
`check:internal-imports` refuses such an import in product code.

`@alcove/testkit` is the channel for a helper that cannot meet that condition:
a private workspace of test material alone, consumed as TypeScript source like
every other package. It may import anything the repository declares, including a
dependency no library does -- which is the whole reason it exists, since a
library's source is held to the packages it declares.

Its admission rule, which is narrow on purpose: material goes in only when a
second workspace's test tree needs it AND it cannot go in a library's
`testing/` folder, and it is exported one explicit subpath at a time. Nothing moves in for
tidiness, and what is in a library's `testing/` folder stays with that package.

Anything a single workspace needs stays in that workspace's own test tree,
whichever channel it would qualify for. The decision, the alternatives measured
against it, and what each file in a library `testing/` folder is are in
[cross-workspace-test-material.md](notes/cross-workspace-test-material.md).

### Checked-in vectors

A vector file is shared test DATA rather than a helper, and suites of several
packages and apps read one, so all of them are in the testkit: each one lives in `packages/testkit/vectors/` beside the
generator that produces it, and a suite in any workspace reads it by relative
path -- the Node suites with `node:fs`, the browser suites with Vite's `?raw`.
None enters a package's `src/` or a shipped bundle.

The suites assert that the code reproduces the checked-in JSON;
`npm run check:vectors` asserts the other direction on every pull request, so a
failing conformance assertion cannot be silenced by editing the vectors file. It
regenerates each file with its generator and fails on a difference, naming both,
and it classifies every file in the directory -- generated, a verifier
(`verify-native-wire-vectors.mjs`), or hand-authored with no generator
(`canonical-vectors.json` and `psi-prebuild-manifest.json`) -- so a file added
beside the others fails until it is classified rather than passing unchecked.

Two files hold values the check cannot compare, both in
`signed-receipt-vectors.json` and `signing-cert-vectors.json`: the ECDSA
`signature` fields and the v2 vectors' ML-DSA-87 `mlDsaSignature` fields, each
freshly randomized on every signing run, and `signatureProducer`, which records
the `openssl version` of the host that signed the checked-in bytes and so
reproduces only on a host with that same build.
Those are masked by name and by the shape each value takes, the mask fails closed
if it stops matching, and the signatures' validity is asserted by the suites that
verify them. Refreshing any vectors file is running its generator and then
`npm run format`, as each generator's header states.

Reading one from more than one workspace is by design, along two axes. A
construction that two applications implement independently is guarded only when
each application's OWN call sites are driven against one pinned answer; a test
that computes both "sides" through a single shared path proves nothing about
either. And a construction that runs on `crypto.subtle` is a different
implementation on each platform, so a Node-only assertion of it leaves the
browser half unmeasured.

`webrtc-interop-vectors.json` -- the CLI-to-web rendezvous, invitation, and
handshake-role contract -- splits both ways:

- `packages/webrtc/test/webrtcInterop.test.ts` for what the library alone owns.
- `apps/cli/test/unit/connection/webrtcInterop.test.ts` and
  `apps/cli/test/unit/connection/webrtcDispatch.test.ts` for the CLI's own
  constructions.
- `apps/web/test/unit/psi/webrtcInterop.test.ts` for the web app's, with each
  of the three flows that read the side-to-role table driven through its own
  entry point as well: the two one-shot flows in
  `apps/web/test/unit/psi/webrtcInteropHooks.test.ts` and the managed re-run in
  `apps/web/test/unit/psi/managedRunDriver.test.ts`. A correct table read on the
  wrong key is the same failure on the wire, and one no web-to-web test can see,
  since a swapped key moves both ends together.
- `apps/web/test/browser/webrtcInterop.test.ts` for the peer-id derivation and
  the invitation checksum in real Chromium.

Each of those projects runs on every pull request that can touch the contract,
so a divergence fails there rather than at first cross-application contact.
`kex-vectors.json` splits on the platform axis alone
(`packages/session/test/kex.test.ts` and `apps/web/test/browser/kex.test.ts`): both
applications drive the key schedule through the same `@alcove/session` entry point, so it has
no per-application call sites to guard.

## Verifying Windows owner-only file protections

On Windows the CLI protects its owner-only files with ACLs rather than POSIX mode bits. A nightly `windows-latest` job (`.github/workflows/nightly_platform.yaml`) runs the CLI unit suite, including this describe's cases, but until that leg has stayed green the checks below remain the procedure to trust. The checks below are a manual procedure to run on a Windows host to confirm the owner-only writers still narrow ACLs correctly after a change to their Windows branch. Run them in PowerShell from a scratch directory on an NTFS volume that has the usual inheritable ACEs (a subdirectory of the user profile is fine); each check produces an artifact you then inspect. `$me` below is the domain-qualified account the CLI narrows the file to; derive it from `whoami`, the same call the CLI uses to name the grant principal, so the comparison matches the granted identity exactly (domain casing and NetBIOS form included).

```powershell
$me = (whoami)
```

Owner-only artifacts on Windows come from two writers: `writeFileOwnerOnly` (the key file, an invitation or a terms update saved to a file, the config writer, exchange records, and the signing identity, and through `writeFileInPlace` an edited config) and `createOwnerOnlyWriteStream` (the result CSV). `writeFileAtomic`, which writes the native console's record of its folder and address, is not one of them: on Windows its mode sets only the read-only bit, and the file keeps the access list it inherits. Produce one artifact from each owner-only writer by running the operations that use them: an exchange writes the result CSV and rotates the key file, `accept` writes the signing identity, and so on (see [CLI.md](CLI.md)). Each check assumes a file at `$f`.

**A narrowed file grants Modify to the current user only, with no inherited or foreign non-owner ACE.** After a writer creates `$f`, its DACL must grant `Modify` to the current user and to no one else, and must not be inheriting from the parent directory:

```powershell
icacls $f
# Expect one line granting the current user (M); no BUILTIN\Users, no (I)
# inherited entries, no other principal.
(Get-Acl $f).AreAccessRulesProtected   # must be True (inheritance stripped)
(Get-Acl $f).Access | ForEach-Object {
  "{0}  {1}  Inherited={2}" -f $_.IdentityReference, $_.FileSystemRights, $_.IsInherited
}
# Every rule must be IdentityReference = $me, FileSystemRights = Modify,
# Inherited = False. Any other principal, or any Inherited = True rule, fails.
```

This is what `writeFileOwnerOnly` and `createOwnerOnlyWriteStream` both produce: they run `icacls <file> /inheritance:r /grant:r "$me:(M)"`, which strips inheritance and replaces the DACL with the single owner Modify grant. The file is created in a folder narrowed the same way first ([CREDENTIAL_STORAGE.md](spec/CREDENTIAL_STORAGE.md#the-folder-a-temp-file-is-created-in)); no `<name>.tmp.<number>` folder may be left beside `$f`.

**`createOwnerOnlyWriteStream`'s overwrite path drops a pre-existing foreign explicit ACE.** The stream writer narrows a fresh temp file and renames it onto the destination, so a foreign principal's explicit (non-inherited) grant left on a prior file at that path does not survive the overwrite. Seed such a grant on a stand-in file, overwrite it by writing a result CSV to the same path, and confirm the foreign grant is gone:

```powershell
# Seed a pre-existing file with an explicit grant for another principal
# (Guests is present on a default install; substitute any non-owner account).
"stale" | Out-File -Encoding utf8 $f
icacls $f /grant "Guests:(R)"
icacls $f    # confirm the Guests ACE is present before the overwrite

# Now run an exchange whose result CSV output path is $f, then re-inspect:
icacls $f
# Expect only the current user (M); the Guests ACE must be absent. If it
# survived, the fresh-inode overwrite regressed to an in-place narrow.
```

**The load-time over-permissive check flags a loosened ACL.** On load, before reading an owner-only secret (the key file or the signing identity), the CLI runs `warnIfFileOverPermissive`, which on Windows checks the ACL: first via PowerShell `Get-Acl` with SID translation (both inherited and explicit ACEs; SYSTEM and Administrators are exempt), falling back to `icacls` (explicit non-owner ACEs only) where PowerShell is unavailable. Loosen a correctly-narrowed key file and confirm the next CLI load warns:

```powershell
# Grant another principal read on the key file, defeating owner-only.
icacls .alcove.key /grant "Guests:(R)"
```

Run a command that loads the key file without saving a new secret (for example `alcove check`) and confirm it logs a warning that the file grants access to other users and should be restricted to owner-only. To confirm the `icacls` fallback tier (used where the PowerShell read cannot run, such as a Nano Server container or a constrained-language environment), repeat on a machine whose lockdown policy holds PowerShell to its constrained language, a machine-wide variable that `native/windows/installer/program-paths-smoke.ps1` sets and afterwards removes; the warning must still fire. The CLI starts PowerShell by its full path, so taking it off `PATH` does not reach that tier. Restore owner-only afterward:

```powershell
icacls .alcove.key /inheritance:r /grant:r "$me:(M)"
```

A clean load emits no such warning, so absence of the warning after restoring the ACL confirms the check clears a correctly-narrowed file.

## Coverage

Coverage is an informational REPORT to help you and reviewers see which product
paths a change leaves unexercised. It is produced on demand -- it is not part of
`npm test` and does not run in CI.

```sh
npm run coverage                    # all workspaces; writes a report per workspace
npm run coverage -w packages/psi    # a single workspace
```

It uses `@vitest/coverage-v8` (first-party Vitest tooling, so no second
runner) and writes a text summary to the terminal plus a browsable HTML
report and an `lcov.info` (for editors/tooling) under each workspace's
`coverage/` directory. The denominator is scoped to product source under each
`src/` tree, with the generated route tree excluded, so the numbers reflect
hand-written product code; the signaling broker is a workspace of
its own (`packages/peerjs-broker`) and runs no coverage, so it sits outside
every denominator.

The report runs the library's unit and corpus, `cli` unit, integration, webrtc, and
backend-agnostic (the SFTP adapter is exercised only by the integration
suite, the WebRTC transport only by the webrtc suite, and the exchange
and zero-setup command handlers only by the backend-agnostic suite, so
dropping any of them would leave what it covers looking near-uncovered),
and `web` unit plus `web` browser (real Chromium via Playwright). The
web unit and browser projects run together and their coverage is merged,
so the component, live-exchange, and consent-gate paths exercised only in
the browser are reflected instead of reading as near-zero; running `npm
run coverage` for the web workspace therefore stands up the dev server and
Chromium the same way `npm run test:browser` does.

The web black-box integration suite is excluded by design: it fetches
separately-spawned servers and imports no `src`, so under `--coverage` it
measures the empty runner process, not the server. Capturing the console
server's entry and route code is feasible -- run the spawned server under
`NODE_V8_COVERAGE` and merge its profile -- but low-value: it buys a bespoke
merge step outside Vitest's model to cover thin entry and route glue whose
behavior the integration suite already asserts end-to-end, so it is out of
scope, not a deferred gap.

By design there is NO global percentage gate, and adding one is not a missing
piece to be "fixed": a blanket "N% or the build fails" bar rewards vanity tests
that raise the number without raising confidence, so the report informs review
rather than blocking merges. Do not add a `thresholds` line to the Vitest
coverage config. If coverage gating is ever wanted, it is scoped to
the library packages and expressed as diff/patch coverage (coverage of the lines a PR
changes), never an absolute whole-repo percentage -- and even that stays opt-in.

## Mutation testing

A nightly leg mutates five security-bearing files --
`packages/session/src/auth.ts`,
`packages/file-sync/src/abortMarker.ts`,
`packages/session/src/encryptedMessageConnection.ts`,
`packages/connection/src/chunkedAead.ts`, and
`packages/connection/src/envelopeSize.ts` -- and runs against every mutant
the unit tests that reach it, of the packages that hold them and of
`packages/webrtc`, `packages/psi` and `packages/exchange` (`include` in `packages/session/vitest.stryker.config.ts`). It measures something
the coverage report above cannot: a line can be executed by a test that passes
just as happily when the line's behavior is changed, and the mutation score
counts only the mutants some test actually distinguishes. That is the gap it
exists for -- a
domain-separation label, a fail-closed guard, an error `kind` a caller branches
on, each of them reading as covered while nothing pins it.

```sh
npm run test:mutation
```

It runs against an installed tree (`npm ci`). Only the test
files whose imports reach a mutated file run (`related` in the configuration),
129 of the tier's 317 on 2026-12-23: the rest cannot tell a mutant from the
original, and many of the slow PSI masking tests are among them. At 4 test
runners on a busy 10-core machine that day, the 616 mutants of the first four took
about 14 minutes, five and a half of them the initial run of those test files,
which the configuration caps at 15 (`dryRunTimeoutMinutes`). Stryker is not a
repository dependency by design -- it drags in a second copy of Vitest and its
own TypeScript -- so
`scripts/stryker-security.mjs` installs it into a private prefix under the work
directory: `$RUNNER_TEMP` in CI, the system temp directory locally, and
`ALCOVE_STRYKER_WORK_DIR` overrides both. The HTML and JSON reports are written
there too, so nothing lands in the working tree; the nightly workflow
([`.github/workflows/nightly_mutation.yaml`](../.github/workflows/nightly_mutation.yaml))
checks out `staging` explicitly and uploads both as a run artifact.

A test nested in a `describe` block kills mutants the same as one at the top
level of its file. That takes a plugin in
`packages/session/vitest.stryker.config.ts`: Stryker's vitest runner selects the
tests for each mutant by name, joining a `describe` title and a test title with
a space, while Vitest 5 matches the name filter against the titles joined with
` > `. Without the plugin every nested test is filtered out of every mutant
run: re-measured on 2026-09-29 with `ALCOVE_STRYKER_WORK_DIR=<dir> npm run
test:mutation`, limited to `abortMarker.ts` by removing the other two files from
`scoreFloors` for the run, `abortMarker.ts` scores 55.96% (61 of 109 mutants
killed) when the 21 tests of `abortMarkerSubsystem.test.ts` sit in one
`describe` and the plugin is off, and 91.74% (100 of 109) with the plugin on --
the same as the file's tests at their real top level, where the plugin changes
nothing. The leg fails, naming the file and the mutated lines, when a mutant
survives with no tests completed against it: Stryker had tests selected for
that mutant, so zero completed means the runner executed none, whatever the
file's score reads.

### The CLI's accept command

`apps/cli/stryker.config.mjs` mutates `apps/cli/src/commands/accept.ts` and
`acceptSigning.ts`, which holds its signing code, against the CLI unit tier,
through `apps/cli/vitest.stryker.config.mts`. As in the library's
leg, only the test files whose imports reach a mutated file run. That tier runs
without the integration suites' SFTP server or broker, so accept behavior only
they exercise counts as surviving. Stryker's vitest runner forces the threads
pool, where `process.chdir` and `process.umask` throw and a worker's
`os.homedir()` ignores a changed `process.env.HOME`. The unit tier does all
three, including tests of `accept.ts` itself, so a plugin in that config puts
the run back on the forks pool the unit project uses, and a new unit test that
changes the working directory needs no exclusion. The same runner drives it,
locally as:

```sh
npm run test:mutation:cli
```

It keeps its sandbox and reports under `cli/` in the same work directory, so
the two legs' reports do not overwrite each other. The survivors in `accept.ts`
include help and message text, and a removed call to the count-only
column check on the online path, which `prepareForOnlineExchange` repeats with
the same refusal.

The nightly workflow runs the leg in eight jobs, each on its own part of the two
files, so every mutant is tested every night. A last job, "CLI accept command
mutation score", checks the floors over all of their reports and fails when one
is missing. One part runs locally with the first command, and the floors are
checked over a directory holding every part's report with the second:

```sh
npm run test:mutation:cli -- --shard 1/8
npm run test:mutation:cli -- --merge <directory>
```

When a part nears its job's time limit, add a number to the workflow's `shard`
list. The measured times and how the parts are cut are in
[docs/notes/repo-check-scripts.md](notes/repo-check-scripts.md#why-the-cli-leg-is-split).

### The floors

Each leg's configuration -- `packages/session/stryker.config.mjs`, and
`apps/cli/stryker.config.mjs` for the accept command -- holds its corpus and
each file's committed floor in one table, `scoreFloors`: the keys are the
files to mutate, the values their minimum mutation score in whole percent. The
gate is per file rather than Stryker's whole-run `thresholds.break`, so a file
whose tests were gutted cannot be offset by the others; the leg fails naming
the file, its score, and its floor.

- **Raising a floor.** When tests land that raise a file's score, raise its floor
  to the new score rounded down to a whole percent. The runner prints the value
  to use for each file that has moved above its floor.
- **Never lowering one.** A floor is not lowered to make a red leg green: a drop
  means a test stops distinguishing the mutated behavior, which is the finding
  the leg exists to report.
- **Widening the corpus.** Adding a file to a leg is one line in its table, with
  the floor that file measures when it is added.

Do not chase the score itself. The survivors these floors sit above are error
and log message text and private bookkeeping flags with no external observer,
which a test can only pin by asserting the exact wording -- worth doing where an
operator acts on the text, not as a way to move the number.

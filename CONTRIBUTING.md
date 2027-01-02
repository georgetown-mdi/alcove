---
title: "Contributing to Alcove"
---

# Contributing to Alcove

Thank you for your interest in contributing. Alcove handles personally identifiable information in high-stakes environments; correctness, security, and auditability matter more than velocity. Please read this document before opening a pull request.

## Scope of this document

This is the pre-contribution quickstart: repository layout, how to build and test, the conventions CI and review enforce, and the pull-request and dependency-review process. It is not a reference. Keep deeper material out of it:

- Dependency-internal assumptions and upgrade runbooks -> [docs/spec/DEPENDENCY_PINS.md](docs/spec/DEPENDENCY_PINS.md).
- Test-infrastructure internals and the coverage rationale -> [docs/TESTING.md](docs/TESTING.md).
- Wire formats, constants, algorithm steps, and the "would only need revisiting if..." rationale behind them -> [docs/spec/](docs/spec/README.md).

## Repository Structure

Alcove is organized as an npm workspaces monorepo. The workspaces and the supporting directories, all of them:

| Path             | Description                                                                                |
| ---------------- | ------------------------------------------------------------------------------------------ |
| `packages/crypto-primitives/` | Hashing, HMAC, key derivation and byte helpers over WebCrypto (`@alcove/crypto-primitives`), importing nothing. This and the twenty-one below are the library, divided by subject; each ships TypeScript source with no build step of its own |
| `packages/errors/` | Alcove's error classes and what a failure is annotated with (`@alcove/errors`), importing nothing |
| `packages/large-collections/` | Maps past the engine's entry limit, strings held outside the JavaScript heap, and work that yields to the event loop (`@alcove/large-collections`), importing nothing |
| `packages/untrusted-text/` | Showing, logging and parsing text another party or an operator wrote (`@alcove/untrusted-text`): display escaping and redaction, the logger, and the bounded JSON parse |
| `packages/relay-protocol/` | What the WebSocket relay, its registrar and their clients all speak (`@alcove/relay-protocol`): the proofs, the rendezvous roles and the close codes |
| `packages/document-schema/` | Reading, checking and re-encoding the documents Alcove writes (`@alcove/document-schema`): bounded Zod schemas, format versions, canonical JSON, and YAML that may hold a secret |
| `packages/linkage-terms/` | The linkage terms two parties agree on (`@alcove/linkage-terms`): their schema and the columns, keys and standardization they name, the regular-expression dialect, and the rules that refuse terms |
| `packages/csv/` | Reading and writing CSV files (`@alcove/csv`), and the delimiters a party may name |
| `packages/connection-settings/` | Where and how two parties connect (`@alcove/connection-settings`): the connection schema, SFTP and relay addresses, per-run party names, default waits, and the HTTP proxy the environment names |
| `packages/failure-causes/` | What can fail in an exchange, by cause (`@alcove/failure-causes`): the causes, the sentence that states each, how one is read back from an error, and the remedies that are the same in every application |
| `packages/standardization/` | Turning a party's columns into the values linkage keys compare (`@alcove/standardization`): cleaning steps, the built-in linkage terms and standardization, the terms an acceptor mirrors, and whether a party's data can meet the terms |
| `packages/connection/` | The connection an exchange runs over, whatever the channel (`@alcove/connection`): message queueing, framing and size bounds, the version hello, and the abort a party sends its partner |
| `packages/file-sync/` | The transport for SFTP and shared folders (`@alcove/file-sync`): how two parties meet, name and publish files, wait on each other, check the server's host key, and leave a folder clean |
| `packages/relay/` | Reaching a partner through a relay (`@alcove/relay`): the TURN and WebSocket relay credentials, the check of a relay, the WebSocket relay client, and the race between a direct and a relayed connection |
| `packages/webrtc/` | The WebRTC transport's wire and signaling (`@alcove/webrtc`): the PeerJS frames and their bounds, the peer ids two parties meet at, and where the signaling server is |
| `packages/session/` | The secured session two parties hold (`@alcove/session`): the key exchange, authentication, the encrypted connection, the shared secret's rotation, and the key file |
| `packages/psi/` | The private set intersection protocol and its engine (`@alcove/psi`): rounds, strategies, the messages of each, and the matches they resolve to |
| `packages/signing/` | A party's signing identity (`@alcove/signing`): the ECDSA P-256 key and, in a dual certificate, the ML-DSA-87 key, the certificate that states them, and the signing part of a configuration |
| `packages/records/` | What a party keeps of an exchange (`@alcove/records`): the exchange record, the signed receipt, and the verification of both |
| `packages/exchange-file/` | The documents that set up an exchange (`@alcove/exchange-file`): the exchange file and invitation schemas, terms updates, and reading and refusing each |
| `packages/consent/` | What a party is told before it accepts an invitation or a partner's changed terms (`@alcove/consent`): the summary of the terms, what a change of them changes, and the facts both state |
| `packages/exchange/` | One exchange from prepared data to result (`@alcove/exchange`): agreeing on terms, the matching phase, the payload, the signed receipt, and the record of a run that failed |
| `packages/peerjs-broker/` | The PeerJS-compatible WebRTC signaling broker, derived from peerjs-server, and its standalone entry point (`npm start -w packages/peerjs-broker`). TypeScript source with no `build` script, packed as one file for the relay host by `scripts/pack-relay-host.mjs`, reading only the library modules `BROKER_LIBRARY_MODULES` in `eslint.boundaries.mjs` lists; the web app's dev loop and tests run it beside the dev server |
| `packages/websocket-service/` | The server code the signaling broker, the WebSocket relay, the SFTP relay and the console server share (`@alcove/websocket-service`): the standalone runner, the bounds before an upgrade, request refusal, forwarding with backpressure, the control-frame limit and fault reports. It starts no program. Ships TypeScript source with no build step of its own, reading only the library modules `BROKER_LIBRARY_MODULES` in `eslint.boundaries.mjs` lists |
| `packages/websocket-relay/` | The WebSocket relay that pairs two parties of one exchange by a per-exchange proof and forwards their frames unread, for networks that stop TURN (`npm start -w packages/websocket-relay`). TypeScript source with no `build` script, packed as one file for the relay host by `scripts/pack-relay-host.mjs`, reading only the library modules `RELAY_LIBRARY_MODULES` in `eslint.boundaries.mjs` lists |
| `packages/sftp-relay/` | The SFTP relay an SFTP server's operator runs so a browser can reach that one server: it upgrades a WebSocket only from an allowed origin and forwards it, unread, to the target fixed at its start (`npm start -w packages/sftp-relay`). Ships TypeScript source, and a container image (`packages/sftp-relay/Dockerfile`) built from a bundle of it |
| `packages/cli-contract/` | The CLI's machine interface (`@alcove/cli-contract`): the fd-3 event schema, warning sources, named exit codes and failure-cause field the CLI emits, specified in [docs/spec/CLI_EVENTS.md](docs/spec/CLI_EVENTS.md). Ships TypeScript source with no build step of its own |
| `packages/party-files/` | The files one party keeps on its own machine (`@alcove/party-files`), as the CLI and the console server both read and write them: its configuration edited in place, its signing identity, and the owner-only writes. Ships TypeScript source with no build step of its own |
| `packages/console-job-api/` | The console server's HTTP contract (`@alcove/console-job-api`), which the server and its browser client both import: the job intent and its Zod schemas, the response shapes, artifact names and refusal tokens. No Node import and no React. Ships TypeScript source with no build step of its own |
| `packages/printed-run-commands/` | The command lines Alcove shows an operator to copy (`@alcove/printed-run-commands`): the `docker run` and `podman run` argv, the account and image they name, the paths they mount, and quoting for each shell. Ships TypeScript source with no build step of its own |
| `packages/page-serving/` | What every server of Alcove's pages reads (`@alcove/page-serving`): the port and log level from its environment, and the security headers of its responses. Ships TypeScript source with no build step of its own |
| `packages/sample-data/` | The two synthetic record files behind the sample-data walkthrough (`@alcove/sample-data`), and the pairs of rows that are the same person. Ships TypeScript source with no build step of its own |
| `packages/testkit/` | Test-only material shared by more than one workspace's test tree (`@alcove/testkit`), consumed as raw TypeScript with no build step; what qualifies and why: [docs/TESTING.md](docs/TESTING.md#shared-test-material) and [docs/notes/cross-workspace-test-material.md](docs/notes/cross-workspace-test-material.md) |
| `apps/cli/`      | Node.js CLI (`alcove`), built with Rollup, distributed as a Docker image                  |
| `apps/web/`      | React web app, built for hosting as a static site (`dist/hosted/`), and the console's page, built into `apps/console/dist/console/`; mounts no broker, and its browser parties dial the one above |
| `apps/console/`  | The console's server: it serves the console's page on the operator's machine and does its work by running the CLI ([apps/console/README.md](apps/console/README.md)). A lint rule holds its imports to what its `package.json` declares |
| `docs/`          | Documentation, three tiers: `docs/` overview (conceptual/operational), `docs/spec/` technical, `docs/notes/` design records. The [project site](infra/hosted/README.md#the-project-site) publishes the overview and the spec as its reference section; the notes are read on GitHub |
| `site/`          | The project site: its own pages (home, who it is for, about, and contact), the step-by-step guides in `site/guides/`, and the build configuration, theme and redirects in `site/.vitepress/` |
| `scripts/`       | [Repository checks CI runs](scripts/README.md) (doc links, PR checklist, claim and drift guards) with their tests |
| `support/`       | [Field guides](support/README.md) for the environment around Alcove -- Windows, Docker, agency networks -- plus the FIPS measurement harness |
| `lib/`           | The vendored `@openmined/psi.js` tarball and its checksum                                  |
| `engine/`        | The PSI engine's source, imported from the fork `georgetown-mdi/OpenMinedPSI`, from which `psi_engine_release.yaml` builds the tarball in `lib/`: the C++ core that masks and matches packed P-384 points through BoringSSL, and the WebAssembly and native N-API bindings. Built with CMake, with its own npm tree, outside the workspaces; the root lint covers its TypeScript, and the root format and link checks skip it ([THIRD_PARTY_CODE.md](docs/spec/THIRD_PARTY_CODE.md#the-vendored-openminedpsijs-addon)) |
| `native/`        | The native Windows install's sources, outside the workspaces: `native/windows/launcher/` holds `alcove.exe`, the C launcher that does `docker-entrypoint.sh`'s dispatch, built and smoke-tested on a Windows runner by `native_launcher.yaml`, `native/windows/node-runtime.json` pins the `node.exe` that `native_package.yaml` assembles beside it into the install tree, and `native/windows/installer/` holds the definition of the MSI that workflow builds from the tree, the pin of the WiX Toolset that builds it, and its install and uninstall test ([design note](docs/notes/native-install.md)) |
| `test_data/`     | Two synthetic CSVs with partial overlap, for practicing a complete exchange                |
| `design/`        | Interface design records: [`design/web-redesign/`](design/web-redesign/README.md) is the linkage-bench mockup and rationale the web app implements. Not a build input |
| `infra/`         | [OpenTofu for the project's hosted environment](infra/hosted/README.md): the Cloudflare Pages projects of the web app and the project site, their custom domains and the Cloudflare zone settings, applied on a merge into `staging` -- CI deploys the sites themselves through `release.yaml`, `pages_deploy.yaml`, `site_deploy.yaml`, and `site_publish.yaml`. Beside it, [the standing WebRTC relay's reference deployment](infra/relay/README.md), [the standalone broker's host units](infra/broker/README.md), [the relay host's AWS and Cloudflare resources](infra/relay-cloud/README.md), applied the same way, and [the AWS account's state bucket and workflow roles](infra/account/README.md), applied by hand |
| `charts/`        | The Helm chart for the CLI role, rendering the Kubernetes manifests in [docs/RUNNING_THE_CONTAINER.md](docs/RUNNING_THE_CONTAINER.md#installing-with-helm) |
| `.github/`       | The workflows CI runs, the [pull-request template](.github/PULL_REQUEST_TEMPLATE.md), and the dependabot configuration |
| `.claude/`       | The agent harness: role definitions, slash commands, tool hooks, the project-manager and orchestration rulesets, and [the session scripts](.claude/scripts/README.md), governed by the conventions in [CLAUDE.md](CLAUDE.md) |
| `.devcontainer/` | The [development container](.devcontainer/README.md) and its egress firewall |

## Prerequisites

- **Node.js** 26 or later, and npm 11.16.0 or later (Node 26.3.0 and later ship one). An older npm refuses the install, because the install-script policy binds only from 11.16.0
- **Docker** for building the container image

The OpenMined PSI module is vendored at `lib/openmined-psi.js-2.0.6-alcove.9.tgz` (the WASM engine plus native N-API prebuilds). No Emscripten or native toolchain is required to work against it.

## Development Setup

```sh
git clone git@github.com:georgetown-mdi/alcove.git alcove
cd alcove
npm install
```

For work that spans the library and the web app, run the dev loop from the repository root:

```sh
npm run dev            # the signaling broker + the web dev server
npm run dev:console    # the CLI's build watcher + the console Node server (apps/console), its client served through Vite middleware
```

The apps, the packages, the scripts and the tests all read the workspace packages from their TypeScript source, so an edit to one needs no build. The built CLI holds its own copy of the packages it uses, and the console runs it, so `dev:console` brings `apps/cli/dist/` up to date before the server starts and rebuilds it on every later change. Any one of a root script's processes exiting stops the others. The web app mounts no signaling broker, so `npm run dev` also starts the standalone one (`packages/peerjs-broker`) on loopback and the dev server forwards `/api/` to it; a bare `npm run dev -w apps/web` has no signaling.

No additional environment variables are required for local development or the tests. The CLI SFTP integration suite starts its own server; set `ALCOVE_SFTP_BACKEND=native` to run it against a native OpenSSH `sshd` instead of the in-process default (see [docs/TESTING.md](docs/TESTING.md), which documents the variable).

## Building

```sh
npm run build -w apps/cli        # -> apps/cli/dist/, the library and cli-contract bundled in; rebuild after a change to either; Docker image built separately (docs/RELEASES.md)
VITE_SIGNALING_SERVER_URL=wss://signaling.example.org/api/ npm run build -w apps/web  # -> apps/web/dist/hosted/, a static site; names the broker (docs/DEPLOYMENT.md)
npm run site:build               # -> site/.vitepress/dist/, the project site built from site/ and docs/ (infra/hosted/README.md)
```

The PSI engine in `engine/` needs CMake 3.25 or later, a C++ compiler, `patch` and Python 3; CI builds and tests it in `.github/workflows/psi_engine.yaml`. The development container builds and tests it as well ([`.devcontainer/README.md`](.devcontainer/README.md#building-the-engine)). From `engine/`:

```sh
cmake -B build-native && cmake --build build-native -j 4   # the native addon and the C++ tests
ctest --test-dir build-native --output-on-failure   # the C++ core
npm ci && npm run build && npm run compile   # WebAssembly engine and its C++ tests, TypeScript
node build-wasm/packed_tests.js   # the C++ core in WebAssembly
PSI_REQUIRE_NATIVE=1 npm run test   # the JavaScript tests, on both backends
```

## Testing

```sh
npm run test   # unit tests of every library package, cli-contract, the websocket service, the broker, the two relays, cli, web and console (not test:scripts); npm run check:changed runs the part nearest a diff
npm test -w packages/errors            # one library package
npm run test:libraries                 # every library package but packages/exchange
npm run test:libraries -- corpus       # the slow exhaustive sweeps, which npm test leaves to CI
npm test -w packages/cli-contract
npm test -w packages/peerjs-broker
npm test -w packages/websocket-service
npm test -w packages/websocket-relay
npm test -w packages/sftp-relay
npm run test:unit -w apps/cli
npm run test:unit -w apps/web
npm run test:unit -w apps/console
npx vitest run path/to/file.test.ts   # single file
```

Building, running the dev server, or testing `apps/web` regenerates the checked-in `src/routeTree.gen.ts` (see [apps/web/README.md](apps/web/README.md#generated-route-tree)), so it can churn in a working tree with no route change. Stage explicit paths rather than `git add -A`, which also sweeps stray review or scratch artifacts into a commit.

### Integration and browser tests

Must pass before a PR merges to `main` or `staging`. Each suite is
self-managing -- it starts and stops the server it needs -- so no manual setup
beyond the builds above is required:

```sh
npm run test:integration -w apps/cli         # SFTP adapter driven over a loopback server
npm run test:integration:webrtc -w apps/cli  # WebRTC transport over loopback werift peers
npm run test:integration:backend-agnostic -w apps/cli  # the integration files no SFTP backend differentiates
npm run test:integration -w apps/web
npm run test:browser     -w apps/web         # cross-impl vectors + live exchange, real Chromium
npm run test:interop     -w apps/web         # a real alcove process and a web party, one live exchange
npm run test:interop     -w apps/console     # the console server's jobs, run by a real alcove process
```

The interop suites drive the built CLI, so run `npm run build -w apps/cli` first,
and again after a change to the library, cli-contract, or the CLI; they fail otherwise.
The browser suite's SFTP exchange cases drive it too, and fail without it.

The native SFTP backends and hardened profiles, why the WebRTC, backend-agnostic,
and interop suites are projects of their own, the console sentinel, the
warm-server inner loop, and the browser-suite plumbing are in
[docs/TESTING.md](docs/TESTING.md).

### Coverage

Coverage is an informational report (`npm run coverage`), not part of `npm test`
and not a CI gate. There is no global percentage threshold by design -- do
not add one. Rationale and what the report covers: [docs/TESTING.md](docs/TESTING.md#coverage).

## Code Conventions

- **TypeScript** with strict mode throughout. Avoid `any`; if you must use it, add a comment explaining why.
- **Relative imports** in the library packages, `packages/cli-contract` and `packages/testkit` name the file with its extension (`.ts` for a source, a directory's `index.ts` included); ESLint refuses a missing or `.js` extension (`eslint.config.mjs`).
- **The library packages' modules**: import a name from the module that defines it (`@alcove/exchange-file/invitation`, `@alcove/errors/errors`); no library has an index file. A file goes in the package of its subject, and no package is named common, utils, shared or helpers. `declared-imports/declared-import` (`eslint.declared-imports.mjs`) refuses a library package any package its own `package.json` does not declare. A module only its own package uses goes in that package's `src/internal/`, which its `exports` map refuses to other packages, and one only tests use, in more than one workspace, goes in its `src/testing/`. `check:internal-imports` refuses a `testing/` import in any product code, the package's own included, and, in another workspace's product code, any export tagged `@internal`.
- **Naming**: `camelCase` in TypeScript; `snake_case` in user-facing JSON and YAML files. Semicolons required. Prefer a long, explicit, self-documenting name over a short one plus a clarifying comment.
- **Comments**: write one only when the _why_ is non-obvious - a hidden constraint, subtle invariant, or known limitation. Do not restate what the code does. Multi-line `//` blocks are permitted for complex runtime constraints that cannot fit on one line, under the six-line bound in **Plain language** below.
- **Encode runtime invariants as checks, not prose**: a claim that something does not happen at runtime -- a line that never fires, an unreachable branch, a callback that never runs -- belongs in an executable check that fails when the claim breaks, not a comment or doc note that cannot, and a best-effort check says so, because a safety check is not a guarantee. The worked case, its assumption and its enforcing check -- a prose note there went stale while the check did not, the point of the rule: [docs/spec/SFTP_STACK.md](docs/spec/SFTP_STACK.md#host-key-diagnostics-and-authentication) and the CLI integration console sentinel (`apps/cli/test/consoleSentinel.ts`).
- **No invented numbers**: derive a bound from the agreed terms or a measurement, or label it an arbitrary working value, which is raised on request without pushback.
- **Whole features**: refusing a technically feasible combination is at most an interim, stated limit, with the wanted item kept open.
- **Root causes**: fix the cause rather than the symptom, and turn a rule that keeps being broken into a hook or a check.
- **No literal line numbers in an assertion**: an assertion never names a literal line number of a real, tracked file -- an edit anywhere above it turns the check red for a reason unrelated to what the check guards. Key the assertion on the thing's identity instead: the endpoint or field literal, a table row's key, a declaration's name, a heading anchor, a message's fixed prefix. Where a failure report must state a line, derive it through the check's own parser -- `lineOf` in [`scripts/check-stun-default-claims.mjs`](scripts/check-stun-default-claims.mjs), heading anchors in [`scripts/check-doc-links.mjs`](scripts/check-doc-links.mjs), sites keyed by file and enclosing function in [`apps/cli/test/unit/operatorConfigErrorSites.test.ts`](apps/cli/test/unit/operatorConfigErrorSites.test.ts). An assertion against an inline synthetic fixture is outside this rule: the fixture and the line it names move together. A line number is still the right thing to write for human navigation in a report, an issue body, or a brief, marked as-of and re-derived when the work is picked up.
- **JSDoc**: `/** */` on all exports; `/** @internal */` (with no description) for test-only exports.
- **Validation**: define the TypeScript interface first, then derive the Zod schema with `z.ZodType<Interface>`. Apply `camelizeKeys` before Zod parsing so user-facing YAML/JSON remains `snake_case` while TypeScript sees `camelCase`. Write a string length ceiling with `maxCodeUnits` (`packages/document-schema/src/maxCodeUnits.ts`) rather than a bare `.max()`: Zod counts code points, and the hand-written predicates sharing a ceiling count UTF-16 code units. The ESLint rule, its opt-out and the shapes it cannot see: `eslint.boundaries.mjs`, wired into `eslint.config.mjs` and `apps/web/eslint.config.js`.
- **Transport branching**: `connection.channel` is the discriminant. Use allowlists (not blocklists) so a new channel is rejected unless explicitly added. The guards are in `packages/connection-settings/src/connection.ts`, `packages/exchange-file/src/invitation.ts`, `packages/exchange-file/src/exchangeFile.ts`, `apps/cli/src/commands/exchange.ts`, `apps/cli/src/run/prepare.ts`, and `apps/cli/src/invitationEndpoint.ts`.
- **New channels**: add a discriminant value and config interface to `packages/connection-settings/src/connection.ts`, update the `ConnectionConfig` union, then update the guards. See existing `sftp`, `webrtc`, and `filedrop` entries for examples.
- **Security primitives**: extract a shared cryptographic helper as soon as it is correct and tested rather than waiting for a second caller, and land a security-relevant fix at the single upstream chokepoint that closes the whole class, preferring a misuse made unrepresentable over one documented -- when that reaches past the issue's stated scope, say so and ask before landing it.
- **Sensitive-file parsing**: parse any secret-bearing config or credential document only through the sensitive-parse chokepoint in `@alcove/document-schema` (`parseSensitiveYaml` / `parseSensitiveJson` in `packages/document-schema/src/sensitiveFile.ts`, re-exported by `apps/cli/src/sensitiveFile.ts`), never a raw YAML or JSON parser. The ESLint rule, its reach and opt-out: `eslint.config.mjs`. Which documents qualify and the leak channels behind it: that module's header and [docs/SECURITY_DESIGN.md](docs/SECURITY_DESIGN.md#console-and-log-hygiene).
- **Untrusted-JSON parsing**: parse any untrusted JSON -- a partner wire frame, a transport-controlled file, an invitation token -- only through `parseBoundedJson` (`packages/untrusted-text/src/boundedJson.ts`), never a raw `JSON.parse`, and a fetched body through `readBoundedJsonBody` (`packages/untrusted-text/src/boundedJsonBody.ts`) under the cap that endpoint's answer needs, never a whole-body read (`.json()`, `.text()`, `.arrayBuffer()`). The ESLint rules, their reach and opt-outs: `eslint.config.mjs` and `apps/web/eslint.config.js`. The structural bounds it applies, and the uncatchable process-terminating abort they forestall: that module's header and [docs/spec/PARSED_INPUT_BOUNDS.md](docs/spec/PARSED_INPUT_BOUNDS.md#application-layer-parsed-input-bounds).
- **Operator-facing escaping**: escape untrusted text at ONE altitude, the display sink -- a fragment interpolated into an `Error` message or `cause` is composed RAW and `sanitizeErrorForDisplay` escapes the whole rendered chain once where it is shown, while a value that reaches a `log.*`, `console.*`, or UI sink without ever becoming an `Error` is escaped with `sanitizeForDisplay` at that call site; escaping at both altitudes double-escapes every literal backslash on its way to the operator, so an already-escaped `Displayable` is never composed into an `Error` message, its `cause`, or a cause link. The two ESLint rules -- a raw error rendered at a sink, and a `Displayable` composed into an `Error` -- with their reach, shapes and opt-outs: `eslint.config.mjs`. The sink ban's runtime half (the console sentinel), why the composition ban has none, what bounds each, and the one route that still escapes twice (add no more): [docs/spec/DISPLAY_REDACTION.md](docs/spec/DISPLAY_REDACTION.md#private-key-redaction) and [docs/spec/DISPLAY_ESCAPE.md](docs/spec/DISPLAY_ESCAPE.md#display-sanitization-escape-format).
- **CLI durations**: a duration-valued CLI flag parses its value through the shared `parseDuration` / human-readable `<int><unit>` format (`apps/cli/src/util/duration.ts`), read from args via `durationFlagSeconds` (`apps/cli/src/util/flags.ts`), never a bare integer of seconds, so the accepted value syntax stays consistent across flags.
- **CLI flag naming**: a flag names the object of the action rather than the mechanism, stays self-scoping (a generic `--yes` overclaims), does not stutter with its subcommand, and a weighty or irreversible action gets no terse short form.
- **Windows paths**: support wherever a user can supply a local path. Normalize backslashes on ingestion; use `fileURLToPath` for `file://` URLs.
- **Plain language**: use the plainest accurate word. Do not coin a metaphor where a domain word exists, and do not promote an internal name into text a user reads. A user-visible string states what happened and what to do, and nothing else -- no justification of the design, no reassurance the reader cannot act on, no refutation of an objection they did not raise. User copy -- the UI, CLI help and messages, the guides -- states the outcome and the next step briefly, with an example or two, and does not restate a rule the spec holds. A comment inside code states a constraint, not an argument, and stays under roughly six lines -- the ceiling on the multi-line blocks the **Comments** bullet above permits; when the reasoning is longer than that, it is a design record and belongs in `docs/notes/`. A file header that `CLAUDE.md` or this document cites as the documentation of a hook, check script, or module is bounded by what it documents rather than by that length, and it still states constraints rather than arguing for them. The negative wordlist below is the list to check a rewrite against; it is a prompt to reread a sentence, not a substitution table, and no CI check enforces it -- a word-list check would fire on `mintExchangeFile` and `honest-but-curious` and teach contributors to route around it.

  Prefer the right-hand word. Judge each in context; none is a safe blind substitution. An entry reading "rewrite the sentence" offers no replacement: remove the word by rewriting the sentence around what it means, never by swapping in another word, since the swapped-in word becomes the next overused one.

      carries | carry | carried      -> has / contains / includes / states
          "sends" only where the subject is a party or a channel, never a message,
          list, or field. In a MUST, pick the verb that keeps what the sentence
          requires: a requirement on the contents of a list or field takes "contains".
      honest | honestly              -> correct / does not overstate
      load-bearing                   -> required / critical
          "required" where a rule or check demands it, "critical" where losing it
          breaks a behavior the sentence names.
      seam | seams                   -> boundary / call site / name the function
      surface | surfaces | surfaced  -> shows / reports / exposes / raise (VERB only)
          "raise" where the object goes to a person ("raise it with the owner").
      backstop                       -> safety check / fallback
          "safety check" where it catches what the main path missed, "fallback"
          where it runs in the main path's place.
      premise | premises             -> assumption
      footgun | foot-gun             -> hazard / mistake
          "hazard" for the shape that invites the error, "mistake" for what the
          person does with it.
      blast radius                   -> scope of impact / what it touches
      escape hatch                   -> override / opt-out / documented exception
      reads as                       -> is treated as / displays as
      settles                        -> determines / decides / fixes  (value sense only)
      deliberately                   -> delete, or "by design"
      worth naming/stating/carrying  -> delete the signpost
      true up | trued | true the     -> correct / fix
      first-class                    -> fully supported / primary
      genuinely | materially | crucially | notably -> delete
          Delete it where it only intensifies. Keep it where it is the one thing
          distinguishing two cases the sentence contrasts -- a "genuinely-null"
          received cell against an empty string (`docs/spec/EXCHANGE_RECORD.md`).
      bubble up | paper over | knob | legible -> raise / hide / setting / clear
      appliance | bench              -> console (prose and user-visible text only)
          The `/bench` route segments are compatibility redirects for links
          issued before the primary routes existed, and the `alcoveBenchStep`
          history-state marker is the same kind of key for entries the deployed
          build already wrote; both keep the word.
      exchange spec                  -> alcove.yaml / configuration
          This and the five entries below it are for user-visible text.
      linkage terms                  -> terms
      exchange directory             -> shared folder
      payload columns                -> columns you send
      peer                           -> partner
      out-of-band channel            -> a channel you trust, such as encrypted email
      battery                        -> the checks / the run
          The doctor code's own words (`apps/cli/src/doctor`): "the checks" for the
          set, "the run" for one execution of them ("stopped the battery" becomes
          "stopped the run").
      lock-in                        -> commitment / enforcement
          "commitment" for the recorded declaration, "enforcement" for the runtime
          check that aborts on a mismatch.
      warn-not-enforce               -> advisory (it warns and does not block)
      seat (a role, screen or app)   -> rewrite the sentence
      rides | rides on               -> rewrite the sentence
      stands (a rule or value)       -> rewrite the sentence
      earns | earns its place        -> rewrite the sentence
      owes | owed                    -> rewrite the sentence
      holds (a value or meaning)     -> rewrite the sentence
      rotted | rots                  -> rewrite the sentence
      accurate (as filler)           -> rewrite the sentence
      ceremony                       -> rewrite the sentence
      sealed                         -> rewrite the sentence

  These words are grounded in this repository and are NOT on the list: gate, mint, fan-out, round, ledger, canonical, attest, invariant, in flight, pin, drift, reconcile, sweep, harden, posture, hygiene, and the noun surface (attack surface, consent surface, `ConsentSurfaceName`). Neither are the terms of art -- honest-but-curious, semi-honest, honest party, the PSI round and round-trip, Promise settlement -- nor any identifier, filename, type name, fixture, or schema key.

- **Oxford comma**: a list of three or more items puts a comma before its final "and" or "or": "keys, fields, and cleaning". User-visible strings and the docs under `docs/` follow it; other text takes it as each file is touched.
- **Option names in running text**: an option's own label -- on a radio button, checkbox, switch, or dropdown entry, or as the value after a setting's name -- is in sentence case ("Broader matching"). Any other text that names the option, in the apps, the CLI, the docs, or the changelog, writes it in lowercase except at the start of a sentence: "choose broader matching".
- **Failure messages**: a failure an operator sees states what happened in one plain sentence and what to do in a second, naming only the flag or control that applies to that run. A failure cause the CLI reports from the failure-cause catalog takes its first sentence there and its second from the CLI's remedy map; which apps draw on the catalog is stated in the note below. Where the two live and how counts and error codes are written: [docs/notes/failure-cause-catalog.md](docs/notes/failure-cause-catalog.md).
- **Markdown**: an existing file keeps the wrap style it has, soft or hard, and is never reflowed; a new file uses semantic line breaks, starting each sentence or clause on its own line. Single space after periods, ASCII punctuation (`-` not em-dash, `->` not arrow character).
- **Capital-letter emphasis**: words set in capitals for emphasis come out of code comments and user docs as each file is touched. Agent-only rule text (`CLAUDE.md` and the files under `.claude/`) keeps them, where they mark the few lines an agent must not miss.

Linting, formatting, and the repository's guard checks are enforced by CI. To run them locally:

```sh
npm run check:changed        # what the diff reaches; CI runs everything
npm run typecheck
npm run lint
npm run format
npm run check:all            # the repo-wide guards, driven from one list
npm run check:all -- --list  # what each covers, and what it does not run
```

Once the tests for your change pass, format and fix import order before the first commit, not in a further one: `npx prettier --write --ignore-unknown <files>`, then `npx eslint --fix <files>`, which sorts only the names inside an import's braces, so order the import lines by hand where `sort-imports` reports them. Then commit, run `npm run check:changed` once on that commit, and push once what it finds is fixed. It diffs against the merge base with `origin/staging`, formats, lints and typechecks what changed, and runs the `check:all` checks the diff reaches and the unit tests that changed or import a changed file directly, naming what it leaves to CI; `--plan` prints that and runs nothing. For a fix to a branch that has passed, run `npm run check:changed -- --base <last passing head>`, the newest commit whose CI passed or whose own `check:changed` passed; after a rebase or a merge of `staging`, keep the default base. CI runs every check and suite on the pull request, so an agent never runs `check:all`. Run the repo-wide commands after it in the block when you need the whole picture; each reads the whole repository, and several agents running them at once on one machine slow every one of them. Lint, format check and typecheck keep caches ([Check caches](docs/notes/repo-check-scripts.md#check-caches)). While working, check only what you changed: `npx eslint <paths>`, `npm run typecheck:project <workspace>`, and `npx vitest run <file>` for the test files you touched.

Two TypeScript versions are installed: the type checks run 7 (`typescript-7` in the root `package.json`), and version 6 (`typescript`, which `npx tsc` and the editor use) stays for typescript-eslint, `@rollup/plugin-typescript` and the scripts that read code through its API, until all of them work with 7.

`check:all` drives its checks from one list in [`scripts/run-checks.mjs`](scripts/run-checks.mjs), which also states which checks it does not run and why -- the production dependency audit needs the npm registry, and the rest need a token, a release tag, CI's own install, or minutes the merge path does not have. It runs past a failing check, so one red result does not hide the rest.

Every entry on that list and every hook `.claude/settings.json` registers states an expiry date, which `npm run check:expiry-dates` enforces: a proposal for a new check or hook states its date, and the review at each retro of the entries coming due -- renew each with a new date or delete it -- is in the header of [`scripts/check-expiry-dates.mjs`](scripts/check-expiry-dates.mjs).

## Documentation

Alcove documentation is three-tier:

- `docs/` (overview) - conceptual and operational documents for program officers, security reviewers, compliance officers, IT staff, and contributors.
- `docs/spec/` - the technical specification tier: wire formats, byte encodings, normative constant values, protocol internals, and implementation-level design, for implementors and auditors. See [`docs/spec/README.md`](docs/spec/README.md) for the index and routing guide.
- `docs/notes/` - tracked, citeable design records and explorations: the model behind a mechanism, the options weighed, and the decisions taken. Non-normative - nothing here binds an implementation, and a note points at the spec for the normative rows rather than restating them. Indexed by [`docs/notes/README.md`](docs/notes/README.md), which sets out the maturity ladder from `scratch/` up to the formal tiers.

When behavior changes, update the matching tier:

- User-configurable or operational behavior -> the relevant overview doc in `docs/`.
- Wire format, protocol internals, or implementation-level spec -> the relevant `docs/spec/` file.
- A change touching both tiers updates both.

If you are writing a constant value, a byte/wire layout, an HKDF info string or other algorithm step, or the "would only need revisiting if..." rationale behind one of those, it belongs in `docs/spec/` - regardless of which doc you currently have open. Overview docs (`docs/`) stay conceptual and operational, including operational rationale such as the coverage-gate decision.

All three documentation tiers (`docs/`, `docs/spec/`, `docs/notes/`) must stay scannable: no multi-hundred-word paragraphs -- use subheadings and lists. When an edit lands in a section that is already a wall of text, restructure the section rather than growing a sentence in place. One exception: a `docs/spec/` paragraph holding a MUST, SHOULD, MUST NOT, or NEVER is not split by this rule, because the keyword binds the sentences of its own paragraph and splitting it changes what the spec requires -- that is a spec change, made on its own. The rule reads literally: only the uppercase keyword freezes a paragraph, not the lowercase word. Wherever spec prose is split or moved, a sentence stating an exception or limit, or holding "only" or "unless", stays with the claim it qualifies. Spec prose with no normative keyword stays inside the bound.

Write documentation as the target state, not a narration of what changed -- no "now", "previously", or "no longer"; the reader cannot see the diff, and change history belongs in the commit message. This applies in all three tiers and in source comments. `check:all` enforces the source-comment half over the comment lines a change adds or modifies, and names the override for the rare legitimate use; the documentation tiers are review's.

Use an obviously fake placeholder for any credential-shaped value in an example config or sample document -- GitHub push protection rejects a push whose commits add a real-looking secret anywhere, docs and example YAML included, and recovering means amending the offending commit rather than adding a follow-up on top of it.

The governance documents -- [SECURITY.md](SECURITY.md), [PRIVACY.md](PRIVACY.md), [docs/INCIDENT_RESPONSE.md](docs/INCIDENT_RESPONSE.md), [docs/SECURITY_DESIGN.md](docs/SECURITY_DESIGN.md), [docs/COMPLIANCE.md](docs/COMPLIANCE.md) and its companion pages [docs/COMPLIANCE_CRYPTOGRAPHY.md](docs/COMPLIANCE_CRYPTOGRAPHY.md), [docs/COMPLIANCE_CONTROLS.md](docs/COMPLIANCE_CONTROLS.md), and [docs/COMPLIANCE_PRIVACY_LAWS.md](docs/COMPLIANCE_PRIVACY_LAWS.md), and [docs/SHARED_RESPONSIBILITY.md](docs/SHARED_RESPONSIBILITY.md) -- have `review_owner` and `last_reviewed` in their YAML front matter, so an agency reviewer can see who owns each one and when it was last confirmed correct without reading the git history. The owner is a role rather than a person, so it survives a change of maintainer. A substantive change to one of these -- anything that alters what the document asserts, as opposed to a typo, link, or formatting fix -- sets its `last_reviewed` to the date the change lands. The date means someone read the document and found it still correct, so leave it where it is for an edit that was not that.

Documentation-tier placement is in scope for code review: a reviewer flags spec-level detail written into a `docs/` overview doc.

A figure in the docs (an SVG under `docs/img/`) is made or revised by the `doc-figure` skill's method, [`.claude/skills/doc-figure/SKILL.md`](.claude/skills/doc-figure/SKILL.md).

## Changelog

`CHANGELOG.md` is reader-facing release notes for whoever runs or vets Alcove from outside this repo, browsing to learn what it does and whether it is worth adopting -- not a second copy of the git history. It is a short list of the product's headline capabilities, not a record of the work done.

- Pre-release, the default answer to "does this PR need a changelog entry?" is no. Add one only for a major feature -- a new capability a reader browsing the repo needs to know exists -- or a breaking change to something already listed. Everything else is skipped: individual flags and config fields, UI polish, operational and error-handling refinements, bug fixes, changed defaults, exit-code and format tweaks, internal refactors, test/CI/tooling changes, library API reshapes, and doc-only edits. When in doubt, leave it out; a reviewer adds an entry back far more cheaply than the log recovers from bloat.
- One or two lines per entry, stating the capability; push rationale and wire detail to `docs/`, `docs/spec/`, or the PR and link it with a trailing `See docs/...`.
- Group under Added / Changed / Deprecated / Removed / Fixed / Security; prefix a breaking change `BREAKING:`. Keep the Security section to the headline security posture, not each hardening change.
- Once there are releases operators upgrade between, the bar drops to any change a reader acts on when deciding whether to upgrade -- a changed default, behavior, exit code, wire/on-disk format, or security fix -- and security entries are recorded exhaustively per release. Until then, hold the higher bar.

## Commit Messages

- Imperative mood, present tense: "Fix key rotation after failed exchange", not "Fixed ..." or "Fixes ...".
- Subject line 50 characters or fewer. For a squash-merge message that budget
  includes the " (#NNNN)" pull-request suffix GitHub appends on merge, so
  draft the subject itself to roughly 42 characters; the PR title carries this
  budget, and `npm run check:pr-checklist` enforces it there as the field the
  check can measure -- for a multi-commit PR the title becomes the squash
  subject, while a single-commit PR's landing subject is its commit's own
  message, already governed by this same rule.
- Include a body for non-trivial commits explaining motivation and context, not just what changed. Hard-wrap body lines at roughly 70 characters. A squash body is at most 100 words, an arbitrary working bound, and the formatter below refuses a longer one. Its first word must not start like a URL scheme (`check:changed`, `note:`), which the formatter refuses: pasted into GitHub, such a body can arrive percent-encoded.
- A pull request is squash-merged, so its squash message is the commit that lands. GitHub fills the merge box's subject from the PR title, so a pull request with more than one commit gets the message's BODY only, posted when the PR is opened for review, or before it is marked ready from a draft, as one comment on the PR holding a single fenced code block, which the maintainer pastes into the body field without change. No copy is kept anywhere else. A pull request with a single commit gets no squash comment: GitHub takes that commit's own message, so the writing goes into the commit itself.
- The body wrap above is checked rather than remembered. `node .claude/scripts/format-squash-message.mjs [<draft-path>] [--fenced]` rewraps a draft body, drops the markdown and list markers a commit message does not take, and reports what it cannot fix without rewriting the body; `--fenced` prints the fenced comment, posted with `gh pr comment <pr-number> --body-file <file>`.

## Pull Request Process

1. For significant changes, open a draft issue on the Github project first to align on approach. Bug fixes and documentation improvements do not require a prior issue.
2. Keep pull requests focused - one logical change per PR.
3. Ensure typecheck, lint, format, and the relevant tests pass before marking the PR ready for review (CI enforces all four). Record what you ran and the coverage you added in the PR's Test plan, and resolve every line of the template Checklist.
4. Changes within the security-review scope -- cryptographic code, the channel-security controls, credential or disclosure surfaces, or a security-relevant dependency -- require explicit security review before merging (see [Dependency Policy](#dependency-policy) for the full enumeration).
5. Update documentation when behavior changes - see [Documentation](#documentation) for which tier. Whether the change needs a `CHANGELOG.md` entry is set by [Changelog](#changelog); before the first release, most changes need none.
6. A maintainer will review and squash-merge. A pull request green on every required check merges as-is, without being updated to the `staging` tip first. The static checks, the CLI gate, CodeQL, the native Alpine gate and the PSI engine build run again on every push to `staging`, and the web suite runs there through the deploy workflow when a push changes what it deploys, so a conflict between two pull requests that were each green on their own shows on the merged tip; dependency review compares one pull request's dependency changes, so it runs per pull request only. [`scripts/check-merge-gate-identities.mjs`](scripts/check-merge-gate-identities.mjs) compares the required checks against the live rulesets: each names a job that exists, and every workflow declaring one is listed in `GATING_WORKFLOWS` and carries no path filter. Force-pushes to `main` are not permitted.

### Pull Request Description

Opening a PR populates [`.github/PULL_REQUEST_TEMPLATE.md`](.github/PULL_REQUEST_TEMPLATE.md), whose inline comments explain each section and the writing conventions (ASCII, imperative mood, `##` headings, board-reference verbs). Fill in what applies; delete any optional section with nothing non-obvious to say -- keep small PRs small.

## Dependency Policy

A change requires explicit security review and maintainer approval before merging if it touches any of the following. This list is the trigger; [docs/SECURITY_DESIGN.md](docs/SECURITY_DESIGN.md) is the model behind it, consulted only to decide a case the list does not settle.

- Cryptographic code or its inputs: the PSI protocol, the P-256 ECDH key exchange / handshake / key schedule, token generation / rotation / derivation, or canonical encoding.
- The application-layer AEAD: encryption, the nonce / sequence scheme, or the integrity / replay / reordering / gap checks.
- The channel-hardening controls: the frame-size, directory-listing, liveness / timeout, connect-probe, and whole-exchange bounds, the web WebRTC data-channel inbound bound, plus the SFTP crash-safety and authenticated abort-marker controls.
- Credential and secret handling: how the key file, signing identity, or result CSV is written or permissioned; how secrets are stored, transmitted, logged, or referenced (the configuration `@path` resolution).
- Authentication and identity: the auth gate's fail-closed behavior, fingerprint / certificate pinning and verification, or token expiry and `token_max_age_days` enforcement.
- What is disclosed: any change to what is sent on the wire, logged, displayed, or written to disk, or to what the result reveals (cardinality, linkage terms, consent-surfaced fields).
- A security-relevant dependency (see Cryptographic dependencies, the SFTP stack, and the WebRTC stack below).

Modifying an existing control in these areas is in scope exactly as adding one is: a change that weakens or removes a guarantee triggers review no less than a new control does.

Alcove is licensed under [Apache 2.0](LICENSE.md); add third-party dependencies conservatively. For every new dependency:

1. Confirm the license permits Apache 2.0 distribution. Copyleft licenses (GPL, AGPL) are not compatible. The [Dependency Review workflow](.github/workflows/dependency_review.yaml) enforces this automatically for the strong-copyleft GPL/AGPL family via its `deny-licenses` blocklist, failing any PR that introduces a dependency under one. That gate catches part of the rule, not all of it: it fails only on a _declared_ denied SPDX id, so a passing check is not proof a dependency is clean -- one that ships no license metadata (or `NOASSERTION`) is reported but does not fail it. This review stays the authority for weak copyleft (LGPL, MPL), whose acceptability is linkage-dependent, and for any dependency whose license the action cannot resolve or that declares none (exempt a mis-flagged dependency with the workflow's `allow-dependencies-licenses` and clear it here). Both this rule and that gate scope to the npm tree. Each image's OS layer ships its base distribution's packages, some declaring GPL-3.0 or LGPL-3.0 terms, and is attributed instead in the lists beside [`NOTICE`](NOTICE); see [docs/spec/CONTAINER_IMAGES.md](docs/spec/CONTAINER_IMAGES.md#the-os-layer-attribution-lists).
2. Run `npm run audit:production` -- `npm audit --omit=dev` over the scope the published images run -- and resolve any known vulnerabilities before merging. [Static Checks](.github/workflows/static_checks.yaml) runs the same script as a merge gate on every pull request and fails on any finding, so this is a faster local answer rather than the only one; resolve a red gate by a reviewed bump, never by `npm audit fix`. A finding outside that scope is a development-tree finding, reported by the scheduled [Dependency Audit](.github/workflows/dependency_audit.yaml) and triaged separately rather than at merge time; see [docs/spec/DEPENDENCY_PINS.md](docs/spec/DEPENDENCY_PINS.md).
3. Prefer packages that are actively maintained and publish a security policy.
4. If the package ships its own `NOTICE` file and is redistributed to end users, fold its attribution into the top-level [`NOTICE`](NOTICE).

On a dependency-bump pull request, scope the review by the changed (`+`/`-`) manifest lines against this policy, and treat a green check on a PR opened days ago as stale until it is re-run against the current `staging` (`@dependabot rebase`). With the review done, `node .claude/scripts/prepare-dependabot-pr.mjs <number> --security <resolution> --apply` sets a title and checklist that `npm run check:pr-checklist` accepts.

**Cryptographic dependencies** - `@openmined/psi.js` and any AEAD, key-agreement, or key-derivation library - require explicit security review and maintainer approval before merging. These libraries underpin the privacy and integrity guarantees of every exchange. Dependency upgrades driven by security advisories take priority over feature work.

**The SFTP stack (`ssh2` / `ssh2-sftp-client`), the WebRTC stack (`peerjs` / `peerjs-js-binarypack`), and the CLI WebRTC peer (`werift`)** are reached past their public APIs into internals, or, for `peerjs-js-binarypack`, decoded on both sides of an exchange. They take version ranges and the lockfile fixes what is installed; each bump arrives in a Dependabot pull request kept out of the routine batch, and is a security-reviewed change -- never an `npm audit fix` that slips in unreviewed -- that must re-verify the internal assumptions first. How they are versioned, the assumptions, and the per-stack upgrade checklist: [docs/spec/DEPENDENCY_PINS.md](docs/spec/DEPENDENCY_PINS.md), [docs/spec/SFTP_STACK.md](docs/spec/SFTP_STACK.md) and [docs/spec/WEBRTC_STACK.md](docs/spec/WEBRTC_STACK.md).

Per-dependency licenses for the npm tree are recorded in the CycloneDX SBOM attached to each release - every direct and transitive dependency it resolves, with that dependency's license; see [docs/VERIFYING_A_RELEASE.md](docs/VERIFYING_A_RELEASE.md#software-bill-of-materials-sbom) for the scope it is generated at. Attributions for redistributed and vendored components are in the top-level [`NOTICE`](NOTICE), which covers this repository's npm tree; each image's OS packages are listed beside it in `NOTICE-os-packages-default.tsv`, `NOTICE-os-packages-fips.tsv` and `NOTICE-os-packages-sftp-relay.tsv`, generated from the built image and compared against the committed list by [Image Smoke](.github/workflows/image_smoke.yaml).

## Export Control

Alcove's source is public, and every cryptographic primitive and protocol it uses is adopted by a standards body or published. [docs/COMPLIANCE_CONTROLS.md](docs/COMPLIANCE_CONTROLS.md#export-control-ear) states both facts for an agency's export review. Adding a primitive that is neither would make the second false, so a new primitive goes into the [algorithm inventory](docs/COMPLIANCE_CRYPTOGRAPHY.md#cryptographic-algorithm-inventory) with its standard.

## Reporting Security Issues

Do not open a public issue for security vulnerabilities. See [SECURITY.md](SECURITY.md) for the private reporting process.

## Reporting Other Issues

Open a [GitHub issue](https://github.com/georgetown-mdi/alcove/issues). Include the version (Docker image tag or release tag), the operating system, and a minimal reproducing case.

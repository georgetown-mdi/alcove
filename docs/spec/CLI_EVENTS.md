---
title: "CLI Machine-Interface Event Stream"
---

# CLI machine-interface event stream

This document specifies the opt-in machine-readable event stream the `alcove` CLI emits under `--event-stream`. It covers the file descriptor the stream is written to, the NDJSON framing and per-line schema version, every event type and its fields, the registry of warning sources, the four terminal-error categories and the rules that classify them, the security marker and the internal-fault code that sits opposite it, the single-terminal-event guarantees, the sanitization applied to every field, and, outside the stream, the disclosure digest line the human log records and the lines `alcove terms apply --dry-run`, `alcove terms update --json`, `alcove identity fingerprint --json`, `alcove config show --json`, `alcove check --json`, and `alcove accept --review-only` print on stdout. It is the spec-tier complement to the operator-facing `--event-stream` description in [CLI.md](../CLI.md#machine-readable-event-stream), which says what the stream is for and how to consume it; this document says how each line is constructed. It does not include the exit-code table (see [CLI.md](../CLI.md#exit-codes)) -- only the two codes a supervisor must read against the category beside them -- nor the exchange protocol that produces the stages (see [PROTOCOL.md](PROTOCOL.md)), nor the display-sanitization escape format the fields reuse (see [DISPLAY_ESCAPE.md](DISPLAY_ESCAPE.md#display-sanitization-escape-format) and `packages/core/src/utils/sanitizeForDisplay.ts`). Intended readers are implementors writing a supervising process and security auditors.

The stream is a machine interface for a supervising process (an orchestrator, a job runner, a test harness) that spawns `alcove` and reads structured progress and outcome events without parsing the human log. It is off by default; passing `--event-stream` turns it on for every exchange-running command (the zero-setup exchange, `alcove exchange`, and the online `alcove invite`/`accept`). It has no effect on an offline `invite`/`accept`, which runs no exchange, except an [acceptance that runs the exchange itself](../CLI.md#accepting-and-running-a-webrtc-exchange): given an `INPUT_FILE`, that offline-form accept emits the stream exactly as the online form does. An `accept` that does not run the exchange, on either form -- declined at the prompt, stopped by `--no-run`, by a requested column its configuration does not send, or by a partner that signs receipts where its configuration does not, or given no `INPUT_FILE` -- opens no stream and writes nothing to fd 3.

## Where the contract is declared

The stream's schema is declared in code once, in the `@alcove/cli-contract` workspace package (`packages/cli-contract/src/`): the event types and their fields, the [warning sources](#warning-sources), the CLI's named exit codes, and the [`cause`](#the-failure-cause) field of the `error` event. The CLI builds every line from those declarations, and the console validates every line it relays against them. The package imports nothing from an application.

## File descriptor

The event stream is written to **file descriptor 3**, a fixed constant, never configurable. `stdout` (fd 1) and `stderr` (fd 2) are untouched by `--event-stream`: the CSV result still goes to stdout (byte-stable), and every human log line still goes to stderr. A supervisor wires fd 3 to a pipe it reads (for example, in Node, `spawn(cmd, args, { stdio: ["inherit", "pipe", "pipe", "pipe"] })` exposes it as `child.stdio[3]`), so structured events arrive on a third channel that cannot corrupt the result or interleave with the log.

If `--event-stream` is given but fd 3 is not open for writing (the process was spawned without wiring it, or with it open only for reading), the CLI fails closed and loud. It raises a usage error (exit 64) before the run reads its configuration, opens a connection, or moves any data, rather than silently dropping every event or crashing mid-run on the first write. Every failure after the check passes ends with the run's terminal `error` event (see [Terminal-event guarantees](#terminal-event-guarantees)).

Where each exchange-running command runs the check:

- `alcove exchange`, the quick exchange, and an online `invite` run it first, once the command line has parsed and the `--log-file` is open. The configuration load, the `--invitation` decode, the input read, and every other refusal come after it.
- An `accept`, on either form, is known to run an exchange only once the invitation decodes, the input is read, and the operator consents. It runs the check at that decision, ahead of every later step; the invitation decode, the configuration load, the credential reads, the input read, and the consent prompt come before it.

Every exchange-running command raises the `undeclaredColumns` warning before SSH host-key trust, which opens an SSH connection of its own to read the server's key: `alcove exchange` with the lifecycle's other local prepare checks, before the wake call a `connection.server.provision` block states; the online `invite`/`accept` immediately before the host-key step. Zero-setup raises none, since its direct-mode inference declares every input column ([DEFAULT_STANDARDIZATION.md](DEFAULT_STANDARDIZATION.md#type-inference-from-column-names)).

The check is an `fstat` on fd 3 followed by a zero-length write, which writes nothing; a failure of either is refused with a message saying fd 3 is not open for writing, giving the shell redirect `3>events.ndjson` as one way to wire it. The write is required because `fstat` passes two descriptors the process cannot write: one open only for reading (`3</dev/null`, or an inherited read end), and one the supervisor left closed (`3>&-`), which the Node runtime takes for its own event loop before the check runs. The write's error code varies with the case and the platform (measured: `EBADF` for a read-only descriptor, `ENXIO` on macOS and `EINVAL` on Linux for a closed one), so the check treats any error as fail-closed and reads no code.

## NDJSON framing

The stream is newline-delimited JSON: one JSON object per line, each terminated by a single `\n`. Each event is serialized and written synchronously before the next is built, and the writer drains a short write in a loop, so every line is written whole and no two events interleave. Line ordering is emission order.

A single read can still end part-way through a line: a warning line runs to about 4 KB, above the size a pipe writes atomically. A supervisor buffers what it reads up to each `\n` and parses whole lines. `apps/cli/test/integration/backendAgnostic/eventStreamBackPressure.test.ts` drives this under back pressure, with a reader that falls behind a writer emitting 2,000 such warnings, on both descriptors a supervisor ordinarily wires: the socket pair Node's `stdio: "pipe"` creates, and an OS pipe from a shell redirection. On both, a full buffer blocks the write rather than shortening it, and the reader reassembles every event as one whole line, in order.

Every line has a schema-version field so the version is observable from any single line on its own, without tracking stream position:

| Field | Type | Value | Meaning |
| ----- | ---- | ----- | ------- |
| `v` | integer | `1` | Event-stream schema version. Starts at 1. Bumped on any breaking change to an event's field layout or to the classification rules below; an additive field need not bump it. |
| `type` | string | one of `stages`, `stage`, `stageEnd`, `partnerProgress`, `warning`, `metrics`, `result`, `error` | The event discriminant. This party owns every value; none is partner-derived, so a consumer can switch on it safely. |

A field added to an existing event is additive and does not bump `v`. Every field a consumer already reads keeps its name, its type and its meaning, and a consumer written against the version before it ignores a key it does not know, as it ignores any other. `warning` `source` is the worked case: a supervisor written before that field existed goes on reading `message` exactly as it did. A bump is for what an older consumer would read WRONG -- a field removed or renamed, a type or unit changed, or a change to the rules deciding which value an existing field takes. A value added to the [warning source registry](#warning-sources) is additive on the same reading, so a consumer switching on `source` treats a value it does not recognize as a notice it does not know rather than as a malformed line. A new event `type` is additive too: a consumer skips a line whose `type` it does not recognize, so it reads every event it knows as before.

A write failure after the supervisor has closed its read end (an `EPIPE`) marks the stream broken and is swallowed: it never crashes the exchange. Once broken, no later event retries the write. A supervisor reads "the stream stopped before a terminal event, and the process exited" as its own signal (see [Terminal-event guarantees](#terminal-event-guarantees)).

## Event types

The event types, and the fields each has in addition to `v` and `type`:

### `stages`

Emitted once, before the first stage transition, mirroring the web front end's `onStages`. It holds the full ordered list of protocol stages the run will pass through, so a supervisor can render a progress skeleton up front. On a `single-pass` run the list also names the three encrypt and match stages (`encrypting my data`, `doubly-encrypting partner's data`, `identifying shared elements`); which of them a party passes through follows the role the handshake resolves, so each party emits two of the three, in the list's order.

| Field | Type | Meaning |
| ----- | ---- | ------- |
| `stages` | array of `{ id, label }` | The ordered stage list from core's `describeExchangeStages`. `id` is a stable stage identifier (for example `confirming protocol`, `stage 1 / 2`); `label` is its display text. Both are sanitized (see [Sanitization](#sanitization)). |

```json
{"v":1,"type":"stages","stages":[{"id":"confirming protocol","label":"Confirming protocol"},{"id":"stage 1 / 2","label":"Linking key 1 / 2"}]}
```

### `stage`

Emitted at the start of each protocol stage, mirroring `onStage`. It marks a transition into the stage named by `id`.

| Field | Type | Meaning |
| ----- | ---- | ------- |
| `id` | string | The stage identifier, matching an `id` from the preceding `stages` event. Sanitized. |
| `label` | string | The stage's display text. Sanitized. |

```json
{"v":1,"type":"stage","id":"stage 1 / 2","label":"Linking key 1 / 2"}
```

### `stageEnd`

Emitted when a protocol stage completes, stating how long it ran so a supervisor can attribute wall-clock to the stage. A stage completes when the next stage begins (its `stage` event closes the previous one) or when the exchange finishes (the last stage). Only a completed stage is reported: a run that aborts mid-stage emits no `stageEnd` for the in-flight stage, so a reported duration is always a whole stage's time. The local output stage (result-CSV and audit-record generation, after `runExchange` returns) is not a named protocol stage and is not timed.

| Field | Type | Meaning |
| ----- | ---- | ------- |
| `id` | string | The completed stage's identifier, matching an `id` from the preceding `stages` event. Sanitized. |
| `durationMs` | integer | The stage's wall-clock in whole milliseconds; never negative. |

```json
{"v":1,"type":"stageEnd","id":"stage 1 / 2","durationMs":1234}
```

### `partnerProgress`

The partner's progress through its current crypto operation, while this party waits for it on a WebRTC data channel or a WebSocket relay ([WEBRTC_TRANSPORT.md](WEBRTC_TRANSPORT.md#the-wait-through-a-partners-psi-step)).
An event with no `percent` clears the figure: the wait ended, or the partner's operation did.
A figure is emitted at most once per 15 s, and a clear only after a figure, so a partner's send rate does not set the event rate.
A file-sync run emits none.

| Field | Type | Meaning |
| ----- | ---- | ------- |
| `percent` | integer, optional | The partner's figure, from 0 to 100, as its still-working frame states it ([LINKAGE_MESSAGES.md](LINKAGE_MESSAGES.md#the-still-working-frame)). Absent to clear it. |

```json
{"v":1,"type":"partnerProgress","percent":40}
```

### `warning`

Emitted for each non-fatal warning. Every one of them states which notice raised it in `source`, the machine-readable discriminant of this event: a supervisor decides whether to alert on the line without parsing `message`, so the cross-party host-key divergence security signal and the notices an ordinary run raises are told apart by a field rather than by prose. The sources, each with its `source` value, are enumerated in [Warning sources](#warning-sources) below: the terms-exchange warnings mirroring `onWarning`, the cross-party host-key divergence notice, the first-contact partner-certificate pin notice, the two notices of a pin a partner's certificate moved, the resolved-cardinality and pair-table notices of the post-terms, pre-round boundary ([DEDUPLICATING_MATCHES.md](DEDUPLICATING_MATCHES.md#deriving-one-table-from-the-exchanged-association-maps), The advisory bound), the pre-exchange signing-without-a-record notice below, the failed-record notice of a terminated run below, the payload columns a run took without asking ([Payload columns taken without asking](#payload-columns-taken-without-asking)), and the count of lines a `--log-file` could not take ([Log file loss](#log-file-loss)). The divergence notice is a security signal a supervisor that discards stderr would otherwise never see. One warning is also emitted per **persistence loss**, the class defined below: an audit artifact the run was asked for and could not produce, a configuration or consent record an online `invite`/`accept` could not write, or the configuration and key a zero-setup `--save` could not write. A warning does not end the run, and the terminated-run notice is the one exception to that reading: it accompanies a run that is already failing, and it is the failure's own `error` event that ends it.

A run that configures a signing identity while record writing is off (`--no-record`) emits its warning before any credential, terms, or data are sent, so the operator can still change either choice: the receipt that run writes has no record to pair against and can never verify above `INCOMPLETE`, and the record cannot be reconstructed afterwards (see [EXCHANGE_RECORD.md](EXCHANGE_RECORD.md#record-and-verification-keys-files)). The run itself is unaffected -- which artifacts to keep is the operator's call.

An audit-artifact warning takes one of two shapes: an artifact that was built but could not be written names the destination it could not be written to, while an exchange record that could not be built at all names no destination and states that none was written. The second shape closes with what the run's own state makes of that: a completed run's says the run need not be re-run, a terminated run's that the disclosure it had already made has no local record.

A transport that does not finish closing within the ceiling for its channel raises no event at all. That close runs after the terminal event ([Terminal-event guarantees](#terminal-event-guarantees)), so a warning for it would land where a consumer is no longer obliged to read; the run states it on the operator log at error level instead -- the level an unattended `--log-level error` run keeps -- and leaves the exit code alone, the exchange's own outcome being decided before the close began. `--log-level silent` suppresses error too, so a run set to it learns of an abandoned close on no channel, this stream included. The notice, what it claims about the operator's disk, and the ceiling for each channel are in [CLI.md](../CLI.md#logs-and-what-the-exit-code-tells-the-scheduler), [WEBRTC_TRANSPORT.md](WEBRTC_TRANSPORT.md#budgets) and [FILE_SYNC.md](FILE_SYNC.md).

A run that disclosed and then terminated in the signed-receipt swap still writes the self-attested record of that disclosure ([PROTOCOL.md](PROTOCOL.md#self-attested-record)). A failure to write it emits a `warning` naming the destination, exactly as the completed-run write does, and a record that could not be built at all emits the other shape, so a disclosure that occurred always leaves either its record or a notice of that record's absence. The same holds for a run that terminates in the refusal of a payload sent to a party that receives none, of one whose columns differ from the agreed ones, or of one whose rows are not the partner records the table pairs. Two exits from that rule are by design. `--no-record` gates the write and the notice alike, the operator having chosen to keep neither. And a failure thrown as a non-object brings neither mark back to the CLI, so core reports the loss on the operator log instead -- where the record built, at the point it could not be attached; where it did not, at the build. Both notices are **not** a [persistence loss](#persistence-loss) and leave the exit code alone. That class means "the exchange succeeded, do not re-run it", and its code says so; this run failed and exits on its own fault, which is the opposite instruction and the one the operator needs. The terminal event stays `error`, and the warning precedes it like every other.

| Field | Type | Meaning |
| ----- | ---- | ------- |
| `source` | string | Which of this party's notices raised the warning, one of the closed set in [Warning sources](#warning-sources). This party owns every value; none is partner-derived, so a consumer can switch on it safely. |
| `message` | string | The warning text. Sanitized and redacted -- it can embed partner-authored column names (see [Sanitization](#sanitization)). |
| `unescapedMessage` | string | The same warning text before the escape `message` takes: redacted and fitted so that one escape of it stays within the warning budget, but NOT escaped. A consumer that escapes what it shows reads this field instead of `message`, so the text takes that one pass and no more. Present on every warning except `payloadReceiveTaken`, whose partner text is in `columns` ([Payload columns taken without asking](#payload-columns-taken-without-asking)). Additive under the same schema version. |

```json
{"v":1,"type":"warning","source":"termsExchange","message":"date mismatch: yours is 2026-01-01, your partner's is 2026-02-01; one of you may have a stale copy of the linkage terms","unescapedMessage":"date mismatch: yours is 2026-01-01, your partner's is 2026-02-01; one of you may have a stale copy of the linkage terms"}
```

A partner payload whose columns differ from the partner's agreed `payload.send` raises no warning: the receiving run ends on an `error` event with exit code 76 ([The partner-refusal code](#the-partner-refusal-code)), and its message names none of the columns. A partner payload whose rows are not the partner records the table pairs ends the run the same way, before the receipt, and its message states counts and no row index.

#### Warning sources

The closed set of `source` values. `WARNING_SOURCES` in `packages/cli-contract/src/warningSources.ts` is the same set in code. A new warning source claims its value in this table.

| `source` | The notice it names |
| -------- | ------------------- |
| `termsExchange` | A warning raised during the terms exchange (core's `onWarning`), such as the two parties' terms stating different dates. Its text can hold partner-authored values. |
| `hostKeyDivergence` | The cross-party host-key divergence notice: the one control that catches a one-sided SFTP interception, and the signal a supervisor that discards stderr has nothing else to read. |
| `partnerCertificatePinned` | A first authenticated contact adopted the partner's signing certificate: the message names the fingerprint recorded and the configuration file it went into. Raised once, at the terms exchange, before anything is disclosed, and never on a run that already pins a partner fingerprint. The event also holds `mlDsa87SelfSignature` where the certificate's ML-DSA-87 self-signature was not checked ([A pin whose ML-DSA-87 self-signature was not checked](#a-pin-whose-ml-dsa-87-self-signature-was-not-checked)). |
| `partnerCertificateMoved` | A verified succession statement moved the pin, and the run recorded the move in its configuration file ([SIGNED_RECEIPT.md](SIGNED_RECEIPT.md#the-succession-statement)): the message names the new and the replaced fingerprint, the earlier replaced fingerprint the write dropped where there was one, and the configuration file. Raised once, at the terms exchange, before anything is disclosed. The event also holds `partnerCertificateMove` ([A moved partner pin](#a-moved-partner-pin)), and `mlDsa87SelfSignature` where the new certificate's ML-DSA-87 self-signature was not checked ([A pin whose ML-DSA-87 self-signature was not checked](#a-pin-whose-ml-dsa-87-self-signature-was-not-checked)). |
| `partnerCertificateMoveUnrecorded` | A verified succession statement moved the pin, and the run could not record the move: the configuration file could not be written, or its signing settings no longer name the certificate the partner moved from. The run goes on with the new certificate. The message names both fingerprints and the two settings that record the move, `signing.partner_fingerprint` and `signing.partner_predecessor`. Raised once, at the terms exchange, before anything is disclosed. The event also holds `partnerCertificateMove` ([A moved partner pin](#a-moved-partner-pin)), and `mlDsa87SelfSignature` where the new certificate's ML-DSA-87 self-signature was not checked ([A pin whose ML-DSA-87 self-signature was not checked](#a-pin-whose-ml-dsa-87-self-signature-was-not-checked)). |
| `unnamedPartnerRecord` | The partner named no identity on a run that files an exchange record, so that record holds no partner name and an accounting of disclosures drawn from it takes the recipient from the operator's own notes. |
| `resolvedCardinality` | What the two parties' agreed `deduplicate` values resolved to, stated at the post-terms, pre-round boundary. |
| `pairTableAdvisory` | The projected pair-table size at that same boundary, past the advisory bound ([DEDUPLICATING_MATCHES.md](DEDUPLICATING_MATCHES.md#deriving-one-table-from-the-exchanged-association-maps), The advisory bound). |
| `signingWithoutRecord` | A signing identity configured while record writing is off, raised before any credential, terms, or data are sent. |
| `undeclaredColumns` | The input file holds columns the metadata does not declare, which the run does not send; the message names them, up to a fixed number and counting the rest, and ends with how to declare one. Raised before any credential, terms, or data are sent, and only when there is at least one, which a zero-setup run never has. |
| `payloadSendBeyondConfiguration` | The run states to its partner, from its metadata, payload columns that the configuration's `payload.send` does not list; the message names them and how to record them. Raised before any credential, terms, or data are sent, and only when the configuration has a `payload.send` and the metadata sends a column it does not list. |
| `payloadReceiveTaken` | A run took the payload columns its partner declares it sends, because its terms list none it receives (`linkage_terms.payload.receive`), and asked no question. The message states the notice the run writes on `stderr` at every log level, naming each column and the configuration they were written to, or that they were written to none, with the configuration path escaped for display where `stderr` shows it as the operator typed it. Raised once, at the terms exchange before any linkage key or data moves; a zero-setup `--save` run raises it once its save outcome is known, before the terminal event. The event also holds `columns` and `columnCount` ([Payload columns taken without asking](#payload-columns-taken-without-asking)). |
| `terminatedRunRecord` | A terminated run's record of what it had already disclosed could not be written, or could not be built at all. |
| `persistenceLoss` | A completed run's local write that did not reach disk ([Persistence loss](#persistence-loss)). The only value that stands beside a process exit code. |
| `memoryShortfall` | The run went ahead under `--allow-memory-shortfall` although its PSI round needs more memory than the process has; the message names both figures and which limit sets the second ([FILE_SYNC_MEMORY.md](FILE_SYNC_MEMORY.md#memory-a-psi-round-needs)). Raised before any network contact, at the terms exchange, once a single-pass exchange has gathered its own distinct values, and over file-sync before a partner message is read or handed to the PSI worker ([FILE_SYNC_MEMORY.md](FILE_SYNC_MEMORY.md#memory-an-inbound-frame-takes)), only under that flag, and each check raises it at most once per run. |
| `logFileLoss` | The `--log-file` stopped taking lines during the run. Raised at most once, immediately before the `metrics` event, and only when a line was lost; the event also holds `lostLines`, the count of lines the file is missing ([Log file loss](#log-file-loss)). |
| `writeWithoutRenaming` | The run writes its exchange files directly under their final names (`write_without_renaming`); the message names the assumption the operator vouches for, that the shared folder never passes a file to the partner while it is still being written ([FILE_SYNC.md](FILE_SYNC.md#writing-without-renaming)). Raised once, before any network contact, and only on an `sftp` or `filedrop` run with the option on. |
| `invitationRelayEnrollment` | The registrar the invitation's relay names did not enroll this exchange: it refused, could not be reached, or did not answer within the run's wait ([RELAY_CREDENTIALS.md](RELAY_CREDENTIALS.md#enrolling-at-a-default-relay)). The message names the registrar's origin and what it answered, and states that the run goes on with its other relays. Raised at most once for each secret the run enrolls, before the first connection attempt, and only on a `webrtc` run whose `connection.invitation_relay` names a `registrar` and whose first TURN url is one the invitation names and takes the run's derived credential. A run that enrolls both its current and its previous secret begins each message with the secret it is about, and the event also holds `secretKind` ([The enrolled secret](#the-enrolled-secret)). Its text holds the registrar's address and answer, which the partner's invitation chose. |
| `rotationHeal` | The key exchange used the shared secret from before the last rotation, because an earlier run stopped after one side saved its rotated secret and before the other did ([SHARED_SECRET_ROTATION.md](SHARED_SECRET_ROTATION.md#the-previous-secret)). Both sides raise it: the side that was ahead states that its partner had not saved the new secret, the side that was behind that its partner still held the old one, and each states that both sides save a new secret on this run and that a second copy of the exchange is the other cause to rule out. Raised once, right after the key exchange, and only on an `alcove exchange` run whose key exchange used a previous secret. Its text is fixed. |
| `partnerMlDsa87NotChecked` | The partner's signing certificate has an ML-DSA-87 key, and this process cannot verify ML-DSA-87, so the receipt swap checked only the partner's ECDSA signatures and wrote the receipt as received ([SIGNED_RECEIPT.md](SIGNED_RECEIPT.md#the-v2-signed-receipt), The live step). The message names where `alcove receipt verify` checks the rest. Raised once, after the receipt swap, and only on a signing run. Its text is fixed. |
| `runFilesInSharedFolder` | One of the run's own files is inside a folder a `filedrop` run shares with its partner, so the partner can read it: the output folder, or the working directory where the run writes its record there, the key file, the signing identity file, or the log file. The message names the file and the folder and says where to move it. Raised once for each such file, before any network contact, and only on a `filedrop` run. |

The console relay passes every value above through unchanged on its own job event stream, where the notices it composes itself take a disjoint set of values ([SERVER_JOB_SUBPROCESS.md](SERVER_JOB_SUBPROCESS.md#warning-sources-on-the-job-stream)).

#### Persistence loss

A persistence loss is a local write a completed run was asked to make and could not: the exchange itself succeeded, so it must not be re-run, and what is missing is on this party's own disk. Every one of them is reported on fd 3 as a `warning` under `source: "persistenceLoss"` -- a supervisor never has to parse stderr prose for this class -- and every one of them exits `EX_CANTCREAT` (73) and leaves the terminal event `result`, except the skipped post-exchange persistence, whose run failed on its result and takes that failure's exit code and terminal `error` (see [Exit codes](../CLI.md#exit-codes)). The `source` value stands beside that exit code rather than replacing it: the code is what a bare supervisor reading exit status alone has, the field what one reading fd 3 alone has, and a single function in `apps/cli/src/eventStream.ts` sets both, so a loss cannot reach one channel and miss the other. The full set:

- An audit artifact the run was asked for and could not produce: the self-attested exchange record, or the signed receipt.
- The configuration write of an online `invite`/`accept` after the terms exchange, whose run completes and writes its result while the configuration a later recurring `alcove exchange` needs does not reach disk.
- The zero-setup `--save` bootstrap: the configuration, and the key file that accompanies it when both parties saved, which do not reach disk while the exchange itself completes and writes its result. The warning names the outcome of each file it was asked to write, so the both-saved case where the key file failed and the configuration written before it could not be rolled back names that configuration as still on disk, to be moved or removed before the `alcove invite` the same notice advises. A configuration file that appeared at the target path after the run's up-front conflict check is the same loss -- the run refuses to overwrite it, and what is missing is again the recurring-exchange setup rather than anything about the invocation.
- The machine-managed consent record an online `accept` refreshes in place on a configuration it reuses: the partner's `deduplicate` declaration. The reused configuration stands as it is; what is lost is this acceptance's record of what the operator consented to, so the next recurring exchange holds the partner to the previous one's.
- The registration of the rotated relay key at the relay registrar a webrtc run registers at ([RELAY_CREDENTIALS.md](RELAY_CREDENTIALS.md#registering-the-rotated-relay-key)). It is a remote write rather than a local one, reported here because it is acted on the same way: the exchange completed and must not be re-run, and the human log names the registrar and the next step. A run whose result failed registers after that failure and reports no loss here; the human log names the outcome.
- The catch-all for a post-exchange persistence step that itself failed before it could name a specific loss: the run reports that a post-exchange persistence step did not complete, with the cause on the human log.
- The post-exchange persistence a run never got to, because the result before it failed: it was not delivered -- a stdout reader that stopped taking it, or a result file that did not reach disk -- or its table could not be built because the partner's payload did not fit the shape the association table requires. Nothing this party would have saved after the result is on disk, while the partner may hold the recurring exchange this side did not save, so the warning names the skipped step. It is the one entry here that stands beside a terminal `error` rather than a `result`, the result being what the run failed on, and its exit code is that failure's: 73 for an undelivered result, 76 for a table that could not be built ([Error categories](#error-categories)).

A persistence-loss `warning` has no rendered error text: the cause of the failed write goes to the human log, where it is escaped once at its own sink, so a supervisor reading this field is not handed a double-escaped copy of it.

Every other warning leaves the exit code alone, and no other `source` value accompanies that exit code. A persistence-loss warning is an ordinary `warning` event under the same schema version: `v` marks a change to an event's field layout or to the classification rules, and neither the occasions a warning is emitted for nor the process exit code is either of those, so a consumer written against `v: 1` reads every warning above.

The terminal counterpart of the same loss is a result file that could not be written: there the run has no result to report, so it fails with the terminal `error` event and its `output` category (see [Error categories](#error-categories)) and exits 73 alongside the losses here.

#### Log file loss

A `--log-file` write that fails is not a persistence loss: the log is not an artifact the run owes, so it leaves the exit code alone, and a completed run exits 0. The loss is still reported where an unattended operator keeps it. The first failed write is stated on the operator's `stderr` as it happens and later ones are counted; before the terminal event, the run states the count on `stderr` once and emits one `warning` with `source: "logFileLoss"` and an extra field:

| Field | Type | Meaning |
| ----- | ---- | ------- |
| `lostLines` | integer | How many diagnostic lines could not be written to the log file up to this event. Present only on a `logFileLoss` warning. |

```json
{"v":1,"type":"warning","source":"logFileLoss","message":"3 diagnostic lines could not be written to log file run.log, ...","unescapedMessage":"3 diagnostic lines could not be written to log file run.log, ...","lostLines":3}
```

A line lost after the terminal event, while the command finishes, is not on this stream ([Terminal-event guarantees](#terminal-event-guarantees)); the command states that remainder on `stderr` when it closes the file, which the exit of a failed run can skip. The field is additive under the same schema version: a consumer written against `v: 1` that does not know it reads the warning by its `source` and `message`.

#### The enrolled secret

A webrtc acceptor whose key file holds a previous secret enrolls that secret at the invitation's registrar beside its current one ([RELAY_CREDENTIALS.md](RELAY_CREDENTIALS.md#enrolling-at-a-default-relay)), and a refusal of each raises its own `invitationRelayEnrollment` warning. On that run each warning holds an extra field, so a supervisor tells the two apart without parsing `message`:

| Field | Type | Meaning |
| ----- | ---- | ------- |
| `secretKind` | string | `"current"` or `"previous"`: which of the two secrets the registrar did not enroll. Present only on an `invitationRelayEnrollment` warning of a run that enrolls both. |

```json
{"v":1,"type":"warning","source":"invitationRelayEnrollment","message":"for the shared secret from before a run that stopped partway, the relay registrar at https://registrar.example.org that your partner's invitation names did not enroll this exchange (HTTP 409: ...). ...","unescapedMessage":"for the shared secret from before a run that stopped partway, ...","secretKind":"previous"}
```

The field is additive under the same schema version.

#### A moved partner pin

A `partnerCertificateMoved` or `partnerCertificateMoveUnrecorded` warning holds one extra field, so a supervisor reads the fingerprints without parsing `message`:

| Field | Type | Meaning |
| ----- | ---- | ------- |
| `partnerCertificateMove` | object | `{ "predecessor", "successor" }`, and `dropped` where the recording write replaced an earlier replaced fingerprint: the pin the run met, the fingerprint of the certificate it continued with, and the fingerprint the write dropped, each in the canonical fingerprint form. `dropped` is only on a `partnerCertificateMoved` warning. |

```json
{"v":1,"type":"warning","source":"partnerCertificateMoved","message":"Your partner's signing certificate changed, ...","unescapedMessage":"Your partner's signing certificate changed, ...","partnerCertificateMove":{"predecessor":"<43 characters>","successor":"<43 characters>"}}
```

A consumer treats a field that is not two distinct canonical fingerprints, with at most a canonical `dropped` and nothing else, as stating no fingerprints (`isWarningEventPartnerCertificateMove`, `packages/cli-contract/src/events.ts`). The field is additive under the same schema version.

#### A pin whose ML-DSA-87 self-signature was not checked

A `partnerCertificatePinned`, `partnerCertificateMoved` or `partnerCertificateMoveUnrecorded` warning holds one more top-level field where the run checked the certificate it pinned by its ECDSA self-signature only, because the certificate also carries an ML-DSA-87 signature and the run cannot verify ML-DSA-87, which the `-fips` image's validated module is not known to do. For a pin it describes the pinned certificate; for a move, the new certificate. The field sits beside `partnerCertificateMove`, not inside it:

| Field | Type | Meaning |
| ----- | ---- | ------- |
| `mlDsa87SelfSignature` | string | `"notChecked"`: the certificate's ML-DSA-87 self-signature was not checked. Absent where it was checked, or where the certificate carries no ML-DSA-87 signature. |

The message then ends on three sentences. The first says the run checked the certificate's ECDSA signature only. The second names the check that sends no data: `alcove receipt verify` on this run's receipt, from the standard image, checks the certificate's ML-DSA-87 self-signature. The third covers a run that writes no receipt: check the first receipt from this partner that way before relying on them. The terms exchange of a later run with the pin on file compares fingerprints only, and the warning keeps the level it has without the field.

```json
{"v":1,"type":"warning","source":"partnerCertificatePinned","message":"Pinned the partner's signing certificate on this first contact: ... This run checked the pinned certificate's ECDSA signature only, ...","unescapedMessage":"Pinned the partner's signing certificate on this first contact: ... This run checked the pinned certificate's ECDSA signature only, ...","mlDsa87SelfSignature":"notChecked"}
```

A consumer treats any other value as absent (`WARNING_EVENT_ML_DSA_87_NOT_CHECKED`, `packages/cli-contract/src/events.ts`). The field is additive under the same schema version.

#### Payload columns taken without asking

A `payloadReceiveTaken` warning holds two extra fields, so a supervisor names the columns without parsing `message`:

| Field | Type | Meaning |
| ----- | ---- | ------- |
| `columns` | array of strings | The partner's column names the message names, in the order the partner declared them, each redacted and fitted to the per-value budget but NOT escaped: a consumer escapes a name where it shows it. |
| `columnCount` | integer | How many columns the run took. It exceeds the length of `columns` where the message was cut to the warning budget. |

```json
{"v":1,"type":"warning","source":"payloadReceiveTaken","message":"this run took the payload columns your partner declares it sends you, without asking: \"program\". They were written to alcove.yaml as linkage_terms.payload.receive, and later exchanges refuse a partner that sends a different list.","columns":["program"],"columnCount":1}
```

The message is composed from escaped parts rather than escaped whole: each column name is escaped on its own, with a double quote inside a name shown as `\"`, and the configuration path is escaped like any other event field, so the message takes no second pass at construction. That keeps one partner name from consuming the next through a dangling private-key marker, and keeps a quote from faking the end of a name. The list is cut at the last whole name that keeps the message within the warning budget, and `columns` holds the names before that cut. The stderr line is cut against its own budget, so where escaping lengthens the path the message may name fewer columns than that line. `columns` holds partner text unescaped, as a warning's `unescapedMessage` does, so a consumer composing its own notice from the names escapes them once, where it shows them, rather than escaping an escape; JSON encoding keeps each name inside its string on the one line. This warning has no `unescapedMessage`: its message is composed from escaped parts, and `columns` is where its partner text is. Both fields are additive under the same schema version.

### `metrics`

The per-run operational-counter summary. Emitted exactly once, immediately before the terminal `result` or `error` event (so the terminal event stays last on the stream), on any run whose terminal event the protocol lifecycle emits. A failure the command's exit boundary reports instead (see [Terminal-event guarantees](#terminal-event-guarantees)) has no `metrics` event: its counters belong to the exchange's own transport, which such a failure never opened. It reports this party's dataset size and how often the transport had to retry a data operation or re-establish the connection over the run. Every field is this party's own non-negative integer -- none is partner-derived. On a signal exit no terminal event fires, so no `metrics` event fires either. The counters are read at the moment this event is emitted, which precedes the transport close that follows the terminal event, so retries or re-establishments during that close are not in them; the operator log states its own connection counts after the close.

| Field | Type | Meaning |
| ----- | ---- | ------- |
| `recordsProcessed` | integer | This party's input record count fed into the exchange. |
| `transportRetries` | integer | Data-operation retries over the run: the count of transport-operation re-issues past the first attempt (the SFTP put/rename retry loops). The re-issue that follows a lost session is not one of them: that loss is counted in `reconnects` instead, which `apps/cli/test/integration/inflightDropRecovery.test.ts` holds against the harness server. `0` when none occurred, and always `0` on the filedrop channel, whose per-operation resilience is the poll-read loop rather than an operation re-issue. |
| `reconnects` | integer | Connections this run had to establish beyond its first: connect-time dialing retries past the first attempt, plus every session the exchange lost to the partner (SFTP only). One increment per session lost, not per operation the loss interrupted and not per re-dial that recovered it, so a drop tearing a fan of concurrent operations moves this by one and so does a drop whose recovery re-dial fails. `0` when none occurred. Which triggers are counted here, which are exempt, and which are charged against `max_reconnect_attempts` are tabulated in [SFTP_SESSION_RECOVERY.md](SFTP_SESSION_RECOVERY.md#sftp-mid-exchange-session-recovery), which also names the rows a real server drives and those held by unit cases alone; a healthy `connection_per_poll` run reports zero only against a partner whose server does not cap session lifetime. |

```json
{"v":1,"type":"metrics","recordsProcessed":1000,"transportRetries":0,"reconnects":1}
```

### `result`

The success **terminal event**. Emitted exactly once, after the exchange completed and the local output stage (result CSV plus the non-fatal audit record) finished. It is emitted for a run that took a [persistence loss](#persistence-loss) too -- the exchange itself succeeded -- so a `result` beside exit 73 is read with the preceding [`warning`](#warning), which names what is missing.

| Field | Type | Meaning |
| ----- | ---- | ------- |
| `resultWritten` | boolean | `true` when a matched result CSV was produced; `false` for a helper whose agreed terms give it no output table (it contributed to the match but receives no result file), and `false` for a count-only (`psi-c`) exchange, which produces no matched pairing for either party. |
| `matchedRows` | integer | The number of matched rows in the result table this party received. Present exactly when `resultWritten` is `true`; `0` is a run in which nothing matched. |
| `resultPath` | string | The absolute path the result table was written to, escaped for display like the stream's other free-text fields (a cap of 4096 output characters). Present when `resultWritten` is `true` and the result went to a file in the `OUTPUT_FOLDER`, absent when it went to stdout. |
| `intersectionCount` | integer | The size of the intersection a count-only exchange reported: the run's whole result. Present exactly when this party's agreed terms entitled it to the count, absent on every other run (including a count-only helper's, whose terms give it no output). It is what separates the two `resultWritten: false` outcomes -- present means this party received what its terms promised, absent means the terms withheld the result table -- so a consumer keys on the field's presence rather than on a zero value. |
| `countReportedByPartner` | boolean | Whether `intersectionCount` arrived as the partner's report rather than as a figure this party computed: `true` on the PSI sender seat of a both-entitled count-only run, whose number travels over the count-report leg, and `false` on the receiver that computed it. Emitted with `intersectionCount` and omitted with it, so a consumer reads the pair or neither. A consumer that presents the count states the trust posture from this field -- a sender's number is checked against no run of its own ([PSI_C.md](PSI_C.md#psi-c)) -- and reads a missing or non-boolean value as `false` rather than caveating a locally computed count. |
| `matching` | object | What the two parties' agreed [`deduplicate`](../EXCHANGE_REFERENCE.md#linkage_termsdeduplicate) values resolved to for this party: `localDeduplicate` and `partnerDeduplicate` (booleans, the pair as presented at the terms exchange) and `cardinality` (one of `one-to-one`, `one-to-many`, `many-to-one`, `many-to-many`, read from this party's own side). Present on every `result`. The human log states the same three at info level, which a supervisor reading fd 3 alone -- or a run at a quieter level -- does not see, so this field is the machine channel for them. A consumer that does not recognize the `cardinality` value treats the object as absent rather than rendering the label. |
| `entityClusters` | object | How the entity closure grouped this party's result, the diagnostic an operator judges its own linkage keys by ([DEDUPLICATING_MATCHES.md](DEDUPLICATING_MATCHES.md#the-many-to-many-entity-closure)): `clusterCount`, the clusters the table's pairs fall into; `localRows` and `partnerRows`, the records of each party standing in one; and `shapes`, one entry per distinct cluster shape ordered largest first, each holding that shape's `localRows`, `partnerRows`, `distinctValues` (the matched values one such cluster formed on) and `clusters` (how many clusters share all three figures). Present on a `many-to-many` run this party holds the table of, absent under every other cardinality -- whose clusters follow from the table's own shape -- and absent where `shapes` holds more than 256 entries: it is the one variable-length field of this stream, and a distribution that wide would push the terminal event past a consumer's per-line bound, so the field drops rather than being truncated into a list that misstates what it leaves out. Every figure is one of this party's own non-negative integers. The human log states the same summary as a sentence, at the info level a supervisor reading fd 3 alone does not see. |
| `keyExchangeSuite` | integer | The key-exchange suite the run's handshake completed on, `3` or `4` ([KEY_EXCHANGE.md](KEY_EXCHANGE.md#p-256-authenticated-key-exchange), The version hello; [Suite 4](KEY_EXCHANGE.md#suite-4-p-256-ecdh-with-ml-kem-1024)). Present on every run that ran a key exchange, absent on a run that ran none. The human log states the suite at info level once the key exchange completes, for example `Key exchange: P-256 ECDH with ML-KEM-1024 (post-quantum)`, a line a supervisor reading fd 3 alone does not see. A consumer that does not recognize the value treats the field as absent. Additive under the same schema version. |

```json
{"v":1,"type":"result","resultWritten":true,"matchedRows":1204,"resultPath":"/data/matched.csv","matching":{"localDeduplicate":false,"partnerDeduplicate":false,"cardinality":"one-to-one"}}
{"v":1,"type":"result","resultWritten":false,"intersectionCount":42,"countReportedByPartner":false,"matching":{"localDeduplicate":false,"partnerDeduplicate":true,"cardinality":"one-to-many"}}
{"v":1,"type":"result","resultWritten":true,"matchedRows":5,"matching":{"localDeduplicate":true,"partnerDeduplicate":true,"cardinality":"many-to-many"},"entityClusters":{"clusterCount":2,"localRows":3,"partnerRows":3,"shapes":[{"localRows":2,"partnerRows":2,"distinctValues":2,"clusters":1},{"localRows":1,"partnerRows":1,"distinctValues":1,"clusters":1}]}}
```

### `error`

The failure **terminal event**. Emitted exactly once, for every failure that ends the process through a command handler after the fd-3 check passes; a signal exit and a crash outside every handler emit none (see [Terminal-event guarantees](#terminal-event-guarantees)). It states the classified category, display-safe error text, and the code the process exits with.

| Field | Type | Meaning |
| ----- | ---- | ------- |
| `category` | string | One of `exchange`, `output`, `security`, `config` (see [Error categories](#error-categories)). |
| `message` | string | Display-safe error text, the same rendering stderr receives (see [Sanitization](#sanitization)): byte for byte the text of stderr's error line after its log prefix (timestamp, level, logger name), which `apps/cli/test/integration/backendAgnostic/terminalErrorEvent.test.ts` asserts on each failure it drives -- an unpinned SFTP host, a missing shared folder, and a partner that never arrives. |
| `nextStep` | optional string | The next step the CLI wrote beneath the report, present exactly when `message` ends with one: `message` is then the report, a line break, and this text, so a consumer takes the report without the step as `message` before that break (see [The next step](#the-next-step)). |
| `recoveryHint` | optional boolean | Present as `true` only, absent otherwise (see [The self-explaining marker](#the-self-explaining-marker)). |
| `internalFault` | optional boolean | Present as `true` only, on exactly the failures the CLI exits 70; absent otherwise (see [The internal-fault code](#the-internal-fault-code)). |
| `termsChange` | optional object | Present only on a run that ended on a partner terms change it did not take on; absent otherwise (see [A partner terms change the run did not take on](#a-partner-terms-change-the-run-did-not-take-on)). |
| `exitCode` | optional integer | The code the process exits with after this event, one of the codes in [Exit codes](../CLI.md#exit-codes). Every `error` event this version of the CLI emits holds it; it is optional because an emitter older than the field omits it. |
| `cause` | optional object | Present only on a failure whose cause core's failure-cause catalog names, as the cause's `kind` and its facts; absent otherwise (see [The failure cause](#the-failure-cause)). |
| `olderVersion` | optional string | Present only on a refusal over a version mismatch, as one of `this-party`, `partner`, or `unknown`: which party runs the older version, as this party sees it, or `unknown` where neither party's versions all lie below the other's, where the partner's protocol version is not an integer, or where a message file's envelope byte does not say which side is older. Absent otherwise (see [The partner-refusal code](#the-partner-refusal-code)). |
| `partnerCertificate` | optional object | Present only on this party's refusal of a changed partner certificate that passes its self-signature and identity checks, as `{ "pinned", "presented" }`: the fingerprint on file and the fingerprint of the certificate the partner presented, each in the canonical fingerprint form. Absent otherwise (see [A partner certificate other than the pin](#a-partner-certificate-other-than-the-pin)). |

```json
{"v":1,"type":"error","category":"security","message":"key exchange authentication failed","exitCode":77}
{"v":1,"type":"error","category":"exchange","message":"Your partner did not arrive in the shared folder within 90 seconds.\nCheck that you and your partner use the same folder and that it is syncing, then run again; --peer-timeout sets how long to wait.","nextStep":"Check that you and your partner use the same folder and that it is syncing, then run again; --peer-timeout sets how long to wait.","recoveryHint":true,"exitCode":69,"cause":{"kind":"partner-never-arrived","channel":"filedrop","waitedMs":90000}}
```

`exitCode` is additive under `v: 1`. A consumer that reads it takes the next step the exit code's documented meaning names, the same step it would take from the process status, without waiting for the process to exit. A consumer reads an `error` event with no `exitCode` as one from an emitter older than the field and waits for the process status instead; it never reads the absence as success, since the event is a failure whatever it holds. The field does not replace the process status: a supervisor that has both reads the two as the same value.

### A partner certificate other than the pin

A run that meets a changed partner certificate, one other than the one `signing.partner_fingerprint` pins, that passes its self-signature and identity checks stops at the terms exchange, before any linkage key or payload row is sent, and its `error` event states both fingerprints in `partnerCertificate`. The `message` holds the same two values and the CLI's trust step, `alcove config set --partner-fingerprint=PRESENTED`. A changed certificate that fails either check is refused for that check: its `error` event has no `partnerCertificate`, and its `message` states that the pin on file is unchanged and holds no fingerprint and no trust step. A consumer that offers its own trust step binds it to `presented`. It treats an event without the field, or with a value that is not two distinct canonical fingerprints and nothing else, as stating no fingerprints (`isErrorEventPartnerCertificate`, `packages/cli-contract/src/events.ts`). The field is additive under `v: 1`.

### The next step

`nextStep` holds the step the CLI adds beneath a failure's report: the remedy for a [cause](#the-failure-cause), a fixed step for an internal fault or a partner refusal, or the step for an online setup that saved its key file and stopped (`nextStepBeneathFailure`, `apps/cli/src/util/exit.ts`). Where the message tells the operator to run a command, `nextStep` begins with that command, or with the sentence that introduces it, each command on a line of its own indented by two spaces, ahead of any other step. A step that names the commands the partner runs lists them after its own text, each on a line of its own indented by two spaces. `message` ends with the same step, so a consumer that does not know the field reads `message` exactly as before. A consumer that shows a step of its own in place of the CLI's reads the report as `message` without the line break before `nextStep` and the `nextStep` after it, and cuts no other text: a report whose own links span lines stays whole. The field holds the CLI's own text under the same sanitization as `message`. It is absent where the CLI adds no step, and is additive under `v: 1`.

A step stated inside the report is not in the field: the receive-deadline failure a `key-exchange-timed-out` cause wraps names the inactivity limit to raise, and that cause takes no step beneath it.

### The self-explaining marker

`recoveryHint: true` states that `message` names the cause and the next step, so a consumer showing fixed copy for the category beside it MUST show the message instead and MUST NOT add an advisory of its own. The field is absent where the CLI makes no such claim; a consumer reads its absence as no claim, never as a denial.

A consumer MAY show copy of its own in place of a message it recognizes, or of the message of an event whose [`cause`](#the-failure-cause) it reads, where the step that message names is not one its own operator can take -- the next step these messages name is an edit of the configuration file the run was given, or a command-line flag, which a consumer composing that file and command line per run does not put in front of anybody. Copy substituted that way states the same cause and a step its own operator holds; a message the consumer does not recognize is shown as it arrived.

The CLI also sets the marker on a failure holding a [cause](#the-failure-cause), whose `message` it ends with its own remedy for that cause (`apps/cli/src/failureRemedy.ts`). It sets it too on the failure of an online `alcove invite` or `alcove accept` that saved its key file and stopped without writing its configuration, whose `message` ends with the step for that state in place of any such remedy (`keyFileSavedConfigNotWrittenRemedy`, `apps/cli/src/failureRemedy.ts`; [CLI.md](../CLI.md#online-invitation)).

The value is read by core's `statesItsOwnNextStep`, which answers for the one mark `markStatesItsOwnNextStep` sets, under the two-state convention that an error holds it exactly when it holds its own next step (`packages/core/src/errors.ts`). The mark is held beside the error object, never as a property on it, so a property of any name on an error makes no claim. The read walks the `cause` chain, so a wrap of a marked failure keeps the claim its message still states. It is the same read the CLI's own stderr path makes to suppress its generic advisory, so the two sinks never disagree about which failures explain themselves. The CLI also sets the marker on an unmarked internal fault or partner refusal, whose `message` it ends with a fixed next step of its own (see [The internal-fault code](#the-internal-fault-code) and [The partner-refusal code](#the-partner-refusal-code)), so there too the message holds exactly one next step.

This is what lets a consumer tell the refusals of the terms-time certificate pin apart from an ordinary `security` failure (a wrong secret, a tampered handshake) without matching on message text: the five pin refusals carry the marker and each names what to do, while the handshake failures, whose messages are non-oracular by design, do not.

### The failure cause

`cause` states, for a failure core's failure-cause catalog names (`packages/core/src/failureCause.ts`), what happened as data rather than text: a supervisor states the cause in its own words, or in core's sentence for it (`failureCauseSentence`), and names a remedy its own operator can take in place of the command-line flag the `message` names. The catalog and the per-application remedies behind it: [docs/notes/failure-cause-catalog.md](../notes/failure-cause-catalog.md).

The object holds a `kind`, one of the allowlist below (`FAILURE_CAUSE_KINDS`), and the facts that kind holds, each optional fact omitted where the CLI did not know it:

| `kind` | Facts | Meaning |
| ------ | ----- | ------- |
| `partner-never-arrived` | `channel` (optional; one of `filedrop`, `sftp`, `webrtc`), `waitedMs` (optional non-negative integer), `sharedName` (optional; `true` only), `ignoredHello` (optional; an object holding `ageMs` and `windowMs`, each a non-negative integer) | The partner did not arrive before this party stopped waiting, over the channel named, after the wait named. `sharedName` is present when a hello whose id fits this party's own `peer_id`, other than this run's own, appeared during the wait: the likely cause is that both parties set the same `peer_id`, and the CLI's remedy names `peer_id` rather than `--peer-timeout`. `ignoredHello` is present when this run ignored, at start-up, a partner hello nobody had answered because it was older than `ignore_files_older_than_ms` ([FILE_SYNC_MODES.md](FILE_SYNC_MODES.md#reusing-a-retain-mode-directory)): `ageMs` is the youngest such hello's age then, and `windowMs` that setting's value. The CLI's remedy then names `ignore_files_older_than_ms`, `--ignore-files-older-than`, and `peer_timeout_ms`. |
| `folder-missing` | `path` (string), `code` (one of `ENOENT`, `ENOTDIR`) | The shared folder a file-drop exchange names is not usable: nothing is at `path` (`ENOENT`), or something other than a folder is (`ENOTDIR`). |
| `relay-registrar-unreachable` | `host` (non-empty string), `port` (integer 1-65535), `failure` (one of `no-connection`, `name-not-resolved`, `no-answer`), and the facts of that class: `code` (one of `ECONNREFUSED`, `EHOSTUNREACH`, `ENETUNREACH`, `ETIMEDOUT`, `UND_ERR_CONNECT_TIMEOUT`) for `no-connection`; `code` (one of `ENOTFOUND`, `EAI_AGAIN`) for `name-not-resolved`; for `no-answer`, either `code` (`ECONNRESET`) or `timedOutMs` (non-negative integer), never both | The relay registrar at `host` and `port` did not answer: no connection was made, its host name did not resolve, or the connection was reset or the request timed out before it answered. |
| `partner-stopped-responding` | `silentMs` (non-negative integer) | On a `webrtc` connection, the partner's still-working messages during matching stopped and nothing arrived from it for `silentMs` ([WEBRTC_TRANSPORT.md](WEBRTC_TRANSPORT.md#the-wait-through-a-partners-psi-step)). |
| `set-over-limit` | `stage` (one of `before-contact`, `after-terms`, `in-round`), `limit` (one of `set-maximum`, `partner-ceiling`, `uncounted`), and for `set-maximum` or `partner-ceiling`: `valueCount` and `limitValues` (each a non-negative integer) and `scope` (optional; one of `first-key`, `every-key`, `widest-key`) | A set of this party's own was refused before it was sent: at the start of the exchange (`before-contact`), after the terms exchange before any linkage key was sent (`after-terms`), or inside a round (`in-round`). `valueCount` is the values the set holds and `limitValues` the limit it is over: the most one PSI set can hold (`set-maximum`), or the most the partner stated it can receive (`partner-ceiling`, [PROTOCOL.md](PROTOCOL.md#the-receive-ceiling)). `scope` names the rounds a first round's count covers, and is absent for one linkage key's set. `uncounted` states that the first round's values could not be counted, and holds no count. |
| `single-pass-over-limit` | `limit` (one of `browser-dataset`, `value-slots`, `frame`, `distinct-values`), and the facts of that limit: for `browser-dataset`, `recordCount` and `linkageKeyCount` (each a non-negative integer) and `fansOut` (optional; `true` only); for `value-slots`, `local` and `partner` (each an object of `effectiveKeyCount` and `recordCount`, non-negative integers), `limitSlots` (non-negative integer), and `localFansOut` and `partnerFansOut` (each optional; `true` only); for `frame`, `frame` (one of `reply`, `request`) and `frameBytes` and `limitBytes` (each a non-negative integer); for `distinct-values`, `limitValues` (non-negative integer) | A single-pass exchange's data was over a limit: a browser party's declared records across the linkage keys, before contact (`browser-dataset`); either party's declared value slots in an exchange with a browser, at the terms exchange (`value-slots`, [PROTOCOL.md](PROTOCOL.md#the-single-pass-dataset-ceiling-receiver-memory-and-masking-compute)); a single-pass frame over the bytes one encrypted message holds on a file-sync connection (`frame`); or this party's distinct linkage key values over the most one single-pass set holds (`distinct-values`). A fan-out fact states that a step splitting values or expanding a key raises that party's count. A `value-slots` cause in which neither party is over `limitSlots` is refused. |
| `matches-over-limit` | `list` (one of `grouping`, `resolved`), and for `resolved`: `matchCount` and `limitMatches` (each a non-negative integer) | This party found more matches than it can send its partner, and sent an abort in place of the list: a round's grouping (`grouping`), or a single-pass resolved table whose `matchCount` matches are over the `limitMatches` one message holds (`resolved`). |
| `shared-secret-unusable` | `problem` (one of `malformed`, `expired`), and for `expired`: `expires` (non-empty string) and `stage` (one of `before-handshake`, `before-next-saved`) | This party's shared secret cannot be used: it is not a base64url-encoded 32-byte value (`malformed`), or its expiry, `expires` as the key file states it, had passed before the handshake (`before-handshake`) or before the next secret was saved (`before-next-saved`, [SHARED_SECRET_ROTATION.md](SHARED_SECRET_ROTATION.md#expires-enforcement-and-the-expiring-soon-advisory)). An `expires` value holding a control byte reaches the console escaped twice, so its marker reads `\\x0a` rather than `\x0a`; a valid expiry holds none. |
| `partner-stopped-at-matching` | none | The partner's first message of matching was its local-fault abort: a partner on an earlier build, or one whose run stopped before matching started ([LINKAGE_MESSAGES.md](LINKAGE_MESSAGES.md#the-still-working-frame)). |
| `partner-refused-certificate` | `certificate` (one of `absent`, `divergent`) | The partner stopped the exchange over this party's signing certificate: this party presented none and the partner signs receipts (`absent`), or it is not the certificate the partner pinned (`divergent`) ([SIGNED_RECEIPT.md](SIGNED_RECEIPT.md#signing-identity-and-certificate-pinning)). |
| `message-write-unconfirmed` | `failure` (one of `rename-unconfirmed`, `write-incomplete`, `sequence-spent`), and for `sequence-spent`: `seq` (non-negative integer) | On a file-sync connection, a message may or may not have reached the partner: renaming its file into place was cut off and could not be confirmed (`rename-unconfirmed`), or its direct write did not complete (`write-incomplete`). `sequence-spent` is the refusal of a later send, as sequence number `seq` was spent on such a write. |
| `shared-name-at-entry` | none | On a file-sync connection, the exchange directory held a hello file whose id fits this party's own `peer_id` at entry, which this run takes for its own leftover: the likely cause is that both parties set the same `peer_id`. |
| `key-exchange-timed-out` | none | The partner arrived and then sent nothing within the bound on one key-exchange handshake receive ([KEY_EXCHANGE.md](KEY_EXCHANGE.md#p-256-authenticated-key-exchange), "Failure handling"). The `message` is the handshake timeout's own, with no remedy, `nextStep` or marker. |
| `unread-messages-over-limit` | `limit` (one of `bytes`, `messages`), and for `bytes`: `limitBytes` (non-negative integer); for `messages`: `limitMessages` (non-negative integer) | Messages from the partner arrived faster than this party read them, and the messages received and not yet read went over the inbound queue's bound on their bytes (`bytes`) or their count (`messages`) ([TRANSPORT_BOUNDS.md](TRANSPORT_BOUNDS.md#webrtc-data-channel-inbound-bound)). The CLI exits 69, since a run on a less busy machine can complete. |
| `coordination-server-connection-failed` | `failure` (one of `no-connection`, `closed`, `server-error`, `no-confirmation`), and for `no-confirmation`: `timedOutMs` (non-negative integer); otherwise `waiting` (optional; `true` only) | On a `webrtc` connection, the connection to the coordination server failed: the socket failed (`no-connection`), the server closed it (`closed`), the server reported an error and closed it (`server-error`), or the server did not accept this party's registration within `timedOutMs` (`no-confirmation`). `waiting` is present when this party had registered and was waiting for its partner. The server's own error text is never a fact. |
| `role-taken` | `at` (one of `coordination-server`, `relay`), `heldMs` (optional non-negative integer) | Another connection already held this party's role for this exchange at the coordination server or the WebSocket relay: the likely causes are another run of this exchange on this side, or both parties setting the same `role`. `heldMs` is present when the role was still held that long after this run's previous connection attempt ended, longer than the server holds the role of a connection that vanished. |
| `coordination-key-refused` | none | The coordination server refused the API key this party presented (`connection.server.key`). |
| `coordination-certificate-unverified` | `check` (one of `failed`, `skipped-proxy`) | The connection to a `wss://` coordination server failed before it accepted this party, and its TLS certificate did not verify on this host (`failed`), or was not checked because the run's connections may go through an environment proxy the check does not use (`skipped-proxy`). With `failed` the CLI exits 77 under the `security` category; with `skipped-proxy` it exits 69 under the `exchange` category. |
| `partner-left-before-start` | `at` (one of `coordination-server`, `relay`) | The partner left the coordination server before the connection to it opened, or the WebSocket relay before the exchange started. |
| `turn-key-refused` | `provider` (one of `cloudflare`), `status` (one of `401`, `403`, `404`) | On a `webrtc` connection whose `turn` list names a relay provider, the provider answered this party's request for a TURN credential with `status`, refusing the TURN key id (`key_id`) or its API token (`api_token`) ([RELAY_CREDENTIALS.md](RELAY_CREDENTIALS.md#provider-minted-credentials)). The CLI exits 64. |
| `turn-credential-not-minted` | `provider` (one of `cloudflare`), `failure` (one of `refused`, `no-connection`, `no-answer`, `not-ice-servers`, `no-usable-server`), and for `refused`: `status` (non-negative integer); for `no-answer`: `timedOutMs` (non-negative integer) | On a `webrtc` connection whose `turn` list names a relay provider, the provider issued this party no TURN credential: it answered with another status outside 2xx (`refused`), could not be reached (`no-connection`), did not answer within `timedOutMs` (`no-answer`), answered with something other than a list of ICE servers (`not-ice-servers`), or listed no `turns:` url on its own host with a credential (`no-usable-server`). The CLI exits 69. |
| `relay-key-refused` | `state` (one of `not-enrolled`, `other-key`, `other-key-after-rotation`) | A WebSocket relay refused this party's proof: it holds no key for this exchange (`not-enrolled`), or holds a key other than the one this party's shared secret derives (`other-key`). `other-key-after-rotation` is `other-key` where this party's key file shows a run that stopped before both parties saved a new shared secret, so the relay's key may be the one the partner's secret derives. |
| `relay-proof-expired` | `relayClock` (optional; one of `used`, `unusable`) | A WebSocket relay refused this party's proof as expired: the clocks differ, and the CLI retries once on the relay's stated time. Without `relayClock`, the refusal could not be retried. `used` is the refusal of a proof this party made again on the relay's clock, and `unusable` is a stated time no proof can be made at. The relay's stated time is never a fact. |
| `relay-connection-failed` | `failure` (one of `no-connection`, `full`, `proof-not-checked`, `hello-timed-out`, `refused-message`, `unexpected-message`, `shut-down`, `idle`, `partner-stopped-receiving`, `partner-dropped`, `partner-not-started`, `lost`), and for `lost`: `closeCode` (non-negative integer) | The connection to a WebSocket relay failed or ended: the socket did not open (`no-connection`); the relay is at its pairing cap (`full`), could not check the proof (`proof-not-checked`), closed the connection before the proof reached it (`hello-timed-out`), refused a message this party sent (`refused-message`), sent a message this party does not take at that point (`unexpected-message`), shut down (`shut-down`), closed an idle connection (`idle`), or ended the exchange because the partner stopped receiving (`partner-stopped-receiving`); the partner's connection ended without a clean close (`partner-dropped`), or the partner reached the relay and did not start the exchange in time (`partner-not-started`); or the relay closed the connection with a close code this client does not map (`lost`), which `closeCode` holds. The CLI exits 76 for `refused-message` and `unexpected-message`, and 69 for the rest. The relay's close reason and error text are never a fact. |
| `partner-channel-not-reliable` | none | On a `webrtc` connection, the data channel the partner opened is not ordered, or sets `maxRetransmits` or `maxPacketLifeTime`, so it can lose or reorder a frame; this party, the side that takes the partner's channel, refused it before reading or sending a frame ([WEBRTC_STACK.md](WEBRTC_STACK.md#the-behavioural-assumptions)). The CLI exits 76. |
| `sftp-host-key-not-pinned` | none | No host key is pinned for the SFTP server, and the run cannot ask anyone to trust the key the server presents, so it did not connect ([SFTP_CONNECTION.md](SFTP_CONNECTION.md#sftp-host-key-verification)). The CLI exits 64. |
| `sftp-host-key-not-trusted` | none | The operator declined the SFTP server's host key at the first-use question, so the run sent no credential and pinned nothing. The CLI exits 64. |
| `sftp-host-key-not-read` | none | The run could not read the SFTP server's host key to ask about it, so it pinned nothing and sent no credential. A failure the catalog already names, such as `sftp-server-not-ssh`, keeps its own cause. |
| `sftp-server-not-ssh` | `answer` (one of `closed-unanswered`, `non-ssh`), and for `non-ssh`: `shape` (one of `http`, `tls-alert`, `unrecognized`) | The SFTP server's address did not answer as an SSH server: it accepted the connection and closed it having sent nothing (`closed-unanswered`), or the first bytes it sent were not an SSH identification string (`non-ssh`), which `shape` classes as an HTTP response, a TLS alert, or neither. The bytes themselves are never a fact. |
| `sftp-key-exchange-unsupported` | `missing` (an array of one or more of `X25519`) | The SFTP server accepts no key exchange this host can perform, as its crypto provider lacks the key-agreement primitives `missing` names. |
| `sftp-connect-timed-out` | `phase` (one of `handshake`, `sftp-start`), `timedOutMs` (non-negative integer) | An SFTP connect ran out of time before an SFTP session was established: before the SSH connection was made (`handshake`), or after the server accepted this party's key and before SFTP started (`sftp-start`). The web application's SFTP transport raises it, and the CLI does not. |
| `sftp-lock-file-not-created` | none | The SFTP server failed the exclusive create of the rendezvous lock file and no file is there, so the server failed rather than the partner taking the lock first. |
| `exchange-file-not-regular` | `path` (string) | A path the run opened in the exchange folder is not a regular file, such as a folder or a device, so the run did not open it. |
| `file-handling-mismatch` | `setting` (one of `retain-files`, `lockless-rendezvous`), `thisSideOn` (boolean) | The partner's hello states a file handling other than this party's: the two differ on `setting`, which this party has on where `thisSideOn` is `true` and the partner has on where it is `false`. The exchange stopped at the hello, before any data was sent ([FILE_SYNC_MODES.md](FILE_SYNC_MODES.md#bilateral-configuration-detect-and-fail)). The CLI exits 64. |
| `result-not-delivered` | `failure` (one of `write-failed`, `stalled`), and for `stalled`: `timedOutMs` (non-negative integer) | The result of an exchange that completed, written to stdout, did not all reach the program reading it: a write failed, as on a pipe the reader closed (`write-failed`), or nothing more of it left the process for `timedOutMs` (`stalled`). The CLI exits 73 under the `output` category ([Error categories](#error-categories)). |

The field is read off the tag core's `markFailureCause` sets, walked over the `cause` chain as the remedy the `message` ends with is, and the event's `message` states the same cause and the CLI's remedy for it, with the [self-explaining marker](#the-self-explaining-marker), for every kind but `key-exchange-timed-out`. The CLI builds the field from one row per kind (`FAILURE_CAUSE_STREAM_FIELDS`, `packages/cli-contract/src/failureCauses.ts`), whose keys are the kinds the stream states; a tagged cause whose kind has no row is left off the event, and the `message` then holds no remedy for it. The validator refuses a `no-answer` cause holding both `code` and `timedOutMs`, an `sftp-server-not-ssh` cause whose `answer` is `closed-unanswered` holding a `shape`, and a `result-not-delivered` cause whose `failure` is `write-failed` holding `timedOutMs`. Otherwise it drops a fact belonging to another class rather than refusing the cause, as it rebuilds every kind from its own facts. A kind added to the allowlist is additive under `v: 1`: a consumer drops a `cause` whose `kind` it does not recognize, or whose facts are not of the types above, and reads the `message` as it would on an event with no `cause`. The console relay does exactly that ([SERVER_JOB_SUBPROCESS.md](SERVER_JOB_SUBPROCESS.md#relay-validation-at-the-trust-boundary)). A fact added to a kind is additive too: a consumer that does not know it rebuilds the cause from the facts it knows, so a consumer older than `sharedName` or `ignoredHello` drops it and reads a plain `partner-never-arrived`.

Two limits of the causes the CLI tags: a read-only file at the folder path is not a `folder-missing` cause -- its access failure is retried as a transport failure until the connection times out, and exits 69 rather than 64 -- and the remedy for a `partner-never-arrived` cause on an error object that cannot take a property (a frozen one) names `--peer-timeout` even on an online invitation, whose wait `--accept-timeout` sets.

## Error categories

The four categories are one `ExchangeErrorCategory` type (`packages/cli-contract/src/events.ts`), which the web front end's run lifecycle re-exports, so a consumer reads one set of names across both. The CLI's error taxonomy -- the core `UsageError`/`OperatorConfigError` hierarchy, the `InternalConsistencyError` and `ProtocolRefusalError` classes beside it, the `ConnectionError` kinds, and the command boundaries' 64/65/69/70/73/76/77 exit split -- maps onto them as follows:

| Category | Meaning | Classification rule |
| -------- | ------- | ------------------- |
| `config` | A fault composed solely of this party's own configuration -- actionable, safe to report, and reproduced identically by every retry. | The terminal error is an `OperatorConfigError` (a `UsageError` subclass), in any phase before `output`. Scoped to that exact base type, **not** any `UsageError`: a sibling `UsageError` can embed partner-influenced text, so it stays `exchange` (message not reported as config). Every construction site of `OperatorConfigError` and its subclasses is enumerated by `apps/cli/test/unit/operatorConfigErrorSites.test.ts`, which records what each message interpolates and why it is local, and fails on a site or an interpolation it does not account for. That enumeration is syntactic and bounded to what it scans: `packages/core/src`, `apps/cli/src`, and `apps/web/src`, for classes written as `class X extends <member>` and constructions written as `new <Identifier>(...)`, so a member or a construction reached through a factory, an alias, or a variable is outside it. |
| `security` | A trust-boundary failure: the authenticated key exchange reported a wrong secret, tamper, or replay; the SFTP host-key verification failed against the pinned fingerprint; or the post-handshake AEAD layer reported tampering. An unpinned host is not in this category: the host-key trust step every exchange-running command takes before the protocol lifecycle refuses it on a non-interactive run as a usage error, so that refusal emits `category: "exchange"` with `exitCode: 64` (see [Terminal-event guarantees](#terminal-event-guarantees)). | The terminal error is a `ConnectionError` with `kind === "security"`, bare or behind `transport`-kind wraps (`classifyFailure` in `packages/core/src/failureClass.ts`, the same reading the exit code takes), in any phase before `output`. |
| `output` | The privacy-sensitive exchange already succeeded; only local result generation failed. The operator must **not** re-run the exchange. | The failure landed in the output phase (after `runExchange` returned, during result-CSV or audit-record generation), regardless of the error's type. |
| `exchange` | Every other failure -- a retryable transport or usage fault, an internal fault, or a refusal by the partner or the agreed terms (see [The partner-refusal code](#the-partner-refusal-code)). | The default: any terminal error not matched by a rule above. |

The phase advances as the run progresses: everything up to and including the handshake is `prepare`, the PSI exchange is `run`, and the local result/record generation after `runExchange` returns is `output`. The rules are checked in the order output-phase, then `OperatorConfigError`, then a `security`-kind `ConnectionError` bare or behind `transport`-kind wraps, else `exchange` -- both discriminants (the error's type/kind and the phase) are structural, not a claim about which check happened to fire.

The `config` rule keys on the type alone, where the web's alert classification additionally requires its `prepare` phase. What the category has to agree with here is the exit code, which no front-end alert has. Every `OperatorConfigError` exits `EX_USAGE` (64), the code that tells an operator to change their own input, while `exchange` is the retryable bucket. So a member raised mid-run (the receipt bindings a signing run holds at the terms exchange and again at the swap, whose two disagreeing values are both this party's own) would otherwise have the stream inviting the retry the exit code refuses, on a fault every attempt reproduces identically. Widening costs the category nothing it claims: a member's message is composed solely of this party's own content whatever phase raises it, and this stream emits that message under either category.

### A partner terms change the run did not take on

When the partner's linkage terms differ from this party's at the terms exchange and `alcove exchange` does not take them on -- the operator declined at the prompt, the run had no terminal on stdin, or the change reaches terms the run's input was prepared under -- the run ends with `category: "config"` and exits `EX_USAGE` (64), before any linkage key or data moves ([CLI.md](../CLI.md#when-your-partners-terms-change)). The terminal error is an `OperatorConfigError` whose message holds fixed text and this party's own paths: the configuration, its key file, and the proposal file the run wrote beside the configuration, inside the `alcove terms apply` command that applies it. It states its own next step, so the event carries the [self-explaining marker](#the-self-explaining-marker) and the CLI prints no generic advice to retry beneath it. The change itself -- the partner's column names and the other terms that differ -- is shown on the operator log before the event, escaped, and never in the event's `message`. The partner's run ends with a partner abort at the terms exchange, `category: "exchange"` and exit 76.

An operator who declines the payload columns a partner declares on a run that lists none it receives ([CLI.md](../CLI.md#your-partners-first-payload-columns)) ends the run the same way, with no proposal written; `termsChange.received.added` names those columns.

The event's `termsChange` object states the same change for a supervisor that reads fd 3 alone. It is present on this refusal and on a terms-exchange refusal core raised before the run could offer the change at all (the partner's terms would not make a valid document, or would still differ once taken on), which is `category: "exchange"` and exit 76:

| Field | Type | Meaning |
| ----- | ---- | ------- |
| `proposalWritten` | boolean | `true` where the run wrote the partner's terms beside the configuration for `alcove terms apply`, `false` where it wrote nothing. |
| `received` | optional `{ "added": [string], "removed": [string] }` | The columns the partner now sends, and no longer sends, against the columns this party receives; absent where the two agree. |
| `sent` | optional `{ "added": [string], "removed": [string] }` | The columns this party sends against the columns the partner receives, the partner's to decide: `added` names the columns this party sends that the partner does not receive, which it would no longer send under the partner's terms, and `removed` the columns the partner receives that this party does not send, which it would now send; absent where the two agree. Absent too where the partner's terms state no receive list: adopting them keeps this party's `payload.send`. |
| `partnerDeduplicate` | optional `{ "expected": boolean, "presented": boolean }` | The partner's `deduplicate` against the value this party holds it to; absent where they agree. |
| `otherTerms` | array of string | The diagnostic for each other term that differs. |

These are the parts of core's `TermsDelta` ([PROTOCOL.md](PROTOCOL.md#a-terms-change-at-the-terms-exchange)). Each column name and diagnostic is partner-chosen and escaped at construction as the operator log's display of the same change escapes it: a column name under the per-value cap, a diagnostic under the warning cap. The object names no path.

The `output` category covers the whole stage, so it is broader than the exit code that usually accompanies it. The run exits `EX_CANTCREAT` (73) when the loss is the result file failing to reach disk -- the local write the code names, and the terminal counterpart of a [persistence loss](#persistence-loss). A result streamed to stdout takes the same code on the same ground: the run gives the reader as long as it keeps taking the result and gives up **60 s** after the last of it that left the process, so a reader that stopped -- or that closed the pipe, which fails the write outright -- leaves the result undelivered, and that run fails with this category rather than reporting a `result` a supervisor would read as delivery. The bound is on the stall and not on the transfer: a reader consuming a multi-megabyte result in small reads holds the run open for as long as it needs. The exchange record and the receipt are written before that failure is raised, the disclosure having occurred whatever became of the result. It exits `EX_PROTOCOL` (76) for the other faults of that stage, which are not local write failures: a partner payload that does not fit the shape the association table requires (duplicate or missing partner row indices) is refused while building the table, and 73 would tell an operator to go looking on their own disk for something that is not there. The exchange holds a received payload's rows to the partner rows the table pairs before the receipt, so such a payload ends the run there first, as an `exchange` failure with exit code 76, and the table build's refusal is a second check of the same shape.

### The security marker

The `error` event's `category: "security"` marks every trust-boundary failure. The exit code sorts them by what a supervisor does next, the same rule as for every other failure ([Exit codes](../CLI.md#exit-codes)): an authentication failure is never retried, a partner receipt or certificate that does not verify goes to the partner, and a frame that fails its integrity check is retried within the cap.

- **Authentication failures exit 77 (`EX_NOPERM`).** Core raises them as an `AuthenticationError`, a `security`-kind `ConnectionError` the CLI's error-to-exit boundary maps to 77. This covers the handshake cases (a failed key-exchange authentication: wrong secret, tampered or malformed handshake frames) and the host-identity cases (an SFTP host-key mismatch against the pinned fingerprint, and a WebRTC coordination-server certificate that does not verify on this host) alike: a retry reaches the same refusal, so a wrong secret must not be retried as a transport blip, and a host presenting an unexpected key must not be silently reconnected to.
- **A partner receipt or certificate that does not verify exits 76 (`EX_PROTOCOL`)**, the partner-refusal code (see [The partner-refusal code](#the-partner-refusal-code)). Core raises it as a `ReceiptVerificationError`, a `security`-kind `ConnectionError` the CLI's error-to-exit boundary maps by its class.
- **A key file the partner showed is an older copy exits 65 (`EX_DATAERR`) from `alcove exchange`.** Core raises it as a `LocalCopyBehindError`, an `AuthenticationError` whose message states its own next step: the partner sent a behind notice that verifies under this side's current secret ([SHARED_SECRET_ROTATION.md](SHARED_SECRET_ROTATION.md#the-previous-secret)), so the file is an older copy, such as one restored from a backup, and running from the newest copy is the fix, which a retry from the same file does not reach. The partner, whose copy is the newer one, gets a `PartnerCopyBehindError` and exits 77 like any other authentication failure, since it cannot tell a restored copy from a stolen one.
- **The other `security` failures exit 69 (`EX_UNAVAILABLE`)**, the code a plain transport drop yields: a frame on the authenticated channel that fails its integrity or ordering check. The storage or network the frame crossed can corrupt it, and a retry clears that, so 69's action -- retry up to the cap, then alert -- is the right one; a failure that repeats on every attempt reaches the cap like any other 69. The category is what tells it apart from a transport drop, for a supervisor that also alerts on the first one.

A rotated secret this party could not save exits 69, under `category: "exchange"`: the failure is a local write rather than a trust-boundary check, and the side that saved first keeps the secret the run used, so the next run's key exchange uses that one and both sides save a new secret ([SHARED_SECRET_ROTATION.md](SHARED_SECRET_ROTATION.md#the-previous-secret)). Over WebRTC the side that saved first is the acceptor, which then also waits for its partner at the rendezvous ids of the secret it kept ([KEY_EXCHANGE.md](KEY_EXCHANGE.md#webrtc-rendezvous-peer-id-derivation)). A browser acceptor keeps no such secret, and its key exchange looks the same to the inviter as a command-line acceptor's, so a WebRTC inviter whose save fails after its acceptor saved still exits 77, unless the acceptor completed that key exchange under its previous secret, which shows that it keeps one. An online `invite` or `accept` run exits 77 on every channel for a failed save after the partner saved, and for an initiator's report that its partner could not save, since its responder keeps no key file after a failed save. Removing that kept secret once the partner confirms its save also exits 69 when it fails, on every channel, since both sides then hold the new secret.

### The partner-refusal code

A refusal by the partner or the agreed terms exits `EX_PROTOCOL` (76): the terms are incompatible, the partner runs an incompatible protocol version, the partner aborted, the partner sent a frame or payload that is malformed or outside what was consented, or its certificate or receipt did not verify. Core raises these as a `ProtocolRefusalError`, a `PeerAbortError`, a `ConnectionError` of kind `protocol`, or a `ReceiptVerificationError`, and the CLI's error-to-exit boundary maps each to 76, bare or behind the message bridge's `transport`-kind wraps. A retry meets the same partner and the same terms, so it reaches the same refusal; after a partner abort, whose cause may be a fault on the partner's own side, this side's message does not state why the partner aborted -- the abort marker holds no cause, and the partner's own error states it -- so a retry alone does not help until the partner runs again.

The category follows the rules above and does not single this code out: a `ReceiptVerificationError` is `security`, a partner payload refused while building the result table is `output`, and every other partner refusal is `exchange`. A supervisor separates it by the exit code, or by the event's `exitCode` field.

The human line agrees with the code, in the same way as for an [internal fault](#the-internal-fault-code). Every partner refusal that reaches an exit-76 boundary presents the operator one next step, contact the partner and do not retry unchanged, or for a version mismatch the update named below. A refusal whose message states only what was refused gets a fixed line beneath the error from the CLI's command boundary, `Contact your partner before running again: the partner or the agreed terms refused this exchange, and retrying unchanged will fail the same way.` (`PARTNER_REFUSED_NEXT_STEP`, `apps/cli/src/util/exit.ts`), and the terminal event's `message` ends with the same line and carries the [self-explaining marker](#the-self-explaining-marker). A refusal whose message already states its step -- a `PeerAbortError`, which tells the operator to contact the partner, or an invitation-term divergence -- is marked as stating its own next step instead, and the CLI adds nothing. Either way the CLI's "retry the exchange without re-inviting" advisory, which follows a failure after this side stored the next secret, is suppressed: it would prescribe the retry the exit code exists to stop. A refusal in the key exchange or at the terms exchange comes before either side stores ([SHARED_SECRET_ROTATION.md](SHARED_SECRET_ROTATION.md#the-rotation-at-the-terms-exchange)), so it rotates nobody and the CLI prints no rotation line beneath it. A responder that sent terms message 2 and then meets a refusal other than the initiator's abort, before its own store, is the exception: the initiator may already hold the next secret, so the CLI prints a rotation-state line on stderr beneath the fixed step, prescribing no retry of its own, that the next run may need a new invitation from the partner.

A refusal over a difference in the linkage terms gets a step of its own in place of that fixed line, for the party that refused or for the party whose run its abort ended, and for the kind of run: `alcove terms update` and `alcove terms apply` on a run from a configuration and key file, a fresh invitation on an online `alcove invite` or `alcove accept`, which writes neither before the terms are agreed on, and the input columns and `--linkage-strategy` on a quick exchange (`termsRefusalNextStep`, `apps/cli/src/termsRefusalRemedy.ts`; [PROTOCOL.md](PROTOCOL.md#a-terms-change-at-the-terms-exchange)). The terminal event's `message` ends with it and carries the self-explaining marker, as for the fixed line.

A refusal over a version mismatch, at the key exchange's version hello, a file-sync rendezvous hello, the terms exchange, the start of the matching step, or a message file in an unrecognized format, gets a step naming the older side in place of that fixed line (`VERSION_MISMATCH_NEXT_STEP`, `apps/cli/src/util/exit.ts`), and the terminal event states that side in `olderVersion`. On the older side the step is to update to the latest Alcove image, pulling it or moving a pinned version to it, and run the exchange again. On the newer side it is to ask the partner to update, naming how a party in a browser and one on the command line or a console each updates, since this party cannot tell which the partner runs. Where neither side can be named, the two parties check which of them runs the older version. The terminal event's `message` ends with the step and carries the self-explaining marker, as for the fixed line. A refusal over a version mismatch whose message already states its step is marked as stating it, and the CLI adds nothing; its `olderVersion` is still stated.

### The internal-fault code

The mirror of the security marker: here the exit code states the distinction and the category cannot. An internal fault is a failed check on one party's own state -- two derivations of the same quantity disagreeing, an exhaustiveness branch reached, a precondition the party's own callers guarantee broken: a defect in Alcove itself, not in anything the operator, the partner, or the transport supplied. Core and the CLI raise it as an `InternalConsistencyError`, and the CLI's error-to-exit boundary maps that class to `EX_SOFTWARE` (70), bare or behind the message bridge's `transport`-kind wraps. `scripts/check-internal-fault-throws.mjs` refuses a plain `Error` thrown in an exhaustiveness branch or with "internal error" in its text.

The reasoning below is stated for the single-pass sender's send-time reply-cap safety check, where the reply this party built exceeds the byte cap both parties derive from their declared sizes, on an exchange whose declared sizes the single-pass ceiling gate has already cleared.

The terminal `error` event states `category: "exchange"`. The four categories are the web's vocabulary and have no internal-fault member, and the classification rules key on the phase and on `OperatorConfigError` / `ConnectionError` membership, neither of which this class joins -- so it falls to the default bucket, alongside the retryable transport faults it is not one of. A supervisor separates it by the exit code, or, reading fd 3 before the process exits, by the event's `internalFault` or `exitCode` field.

`internalFault: true` is set from the same classification the exit boundary applies (`exitCodeForError`, `apps/cli/src/util/exit.ts`), so it is present exactly when the process exits 70 and absent on every other code, 69 and 76 included. A consumer that offers a retry for the `exchange` category MUST NOT offer it on an event holding the field. Its absence makes no claim that a retry will help; the exit code remains the full account.

Why 70 rather than a code already in the vocabulary:

- **Not 64 (`EX_USAGE`).** 64 tells the operator that their own input or configuration is what to change. This condition is reached only after the ceiling gate has found both parties' declared widths and record counts within budget, so there is no dataset either operator controls that moves it, and the error's own message says so.
- **Not 69 (`EX_UNAVAILABLE`).** 69 is the transport-availability code a supervisor is expected to retry once the transport recovers. This fault is deterministic in the run's own inputs, so every retry rebuilds the same reply and reaches the same refusal -- while conducting another full exchange, re-sending this party's records, which is exactly the loop the retry cap exists to bound (see [Exit codes](../CLI.md#exit-codes)).
- **70 (`EX_SOFTWARE`)** is the `sysexits` code for an internal software error, and matches the remedy the message states: report it, with the two byte counts it names.

The human line agrees with the code. Every internal fault that reaches an exit-70 boundary presents the operator one next step, report it and do not retry, from one of two places; a fault raised inside zero-setup's save hook is reported as the persistence loss it causes (exit 73, whose copy already says not to re-run) and takes neither. Most raise sites state only the condition that failed; for those the CLI's command boundary adds a fixed line beneath the error, `This is a fault in Alcove itself: report it at https://github.com/georgetown-mdi/alcove/issues with this message and the version from 'alcove --version'. Retrying will not help.` (`INTERNAL_FAULT_NEXT_STEP`, `apps/cli/src/util/exit.ts`), and the terminal event's `message` ends with the same line and carries the [self-explaining marker](#the-self-explaining-marker). A raise site whose message already states that step -- the reply-cap check above ends "report it with this message" -- marks its instance with `markStatesItsOwnNextStep` instead, and the CLI adds nothing. Either way the CLI's generic post-handshake "retry the exchange without re-inviting" advisory is suppressed. The suppression is critical rather than cosmetic: the reply-cap check fires mid-data-exchange, after the terms exchange stored the next secret, which is exactly the window that advisory prints in, and it would prescribe the retry the exit code exists to stop.

## Terminal-event guarantees

Exactly one terminal event -- a `result` when the exchange and the local output stage completed, or one classified `error` on an organic failure -- is emitted per run. It is the last event on the stream. The `stages`, `stage`, `stageEnd`, `partnerProgress`, `warning`, and `metrics` events that precede it are progress and summary, not outcome. The one `metrics` event is emitted immediately before the terminal event, so a supervisor reads the run's operational counters on the line just above the outcome.

The terminal event means the run's outcome is decided and nothing it owed to disk is outstanding: every local artifact is written before it. The transport's close is what follows it. That close is bounded by the ceiling for its channel and can outlive a consumer that stopped reading, which is why the outcome goes out first, and why **no event is written after the terminal event on any path**: a write attempted after it -- by the close, or by anything raised beside the close -- is refused by the writer and noted on the operator log, and what the refused notice had to say reaches the operator through the log call at its own site. A supervisor that reads the terminal event and then kills the process group takes only that close with it, which the notice of an overrun already describes as abandoned. On `filedrop` and `sftp` in delete mode that close is also what removes this party's own protocol files from the exchange directory ([FILE_SYNC.md](FILE_SYNC.md), `responsibleFiles`), so a kill leaves them for `--sweep-exchange-files` on the next run to clear, as an overrun's own notice asks.

A `result` says the exchange completed, which is not the same as a zero exit. A run that took a [persistence loss](#persistence-loss) emits a `warning` for each one, then its `result`, and exits 73 (see [Exit codes](../CLI.md#exit-codes)). Either channel alone identifies it: the exit code separates it from both a clean run (0) and a transport failure (69), and the `warning` names what is missing where the code cannot. A supervisor keying success off the terminal event reads the exit code with it, because the terminal event alone cannot separate such a run from a fully persisted success.

The classified terminal `error` category is the machine-readable abort reason: it names a `security`, `output`, `config`, or `exchange` failure independently of the free-text `message` (the same text stderr logs) and of the exit code. A supervisor keys the abort decision off that category, not off the human log line.

The guarantee applies from the moment the fd-3 preflight passes: every failure that ends the process after it through a command handler -- other than a signal exit or a crash outside every handler, both below -- emits exactly one classified `error` event, whose `exitCode` is the code the process then exits with. A failure inside the protocol lifecycle -- including the local prepare checks (an expired or malformed shared secret, a bad key-file path) -- emits it there, before the transport close, classified against the phase the run reached; on `alcove exchange`, which runs those local prepare checks ahead of its wake call and host-key step, a failure of one of them emits the same event from there. The exit boundary emits nothing for a failure the lifecycle already reported, so no run has two.

Every other failure emits it at the command's exit boundary, in the `prepare` phase and with no `metrics` event before it:

- The refusals ahead of the lifecycle: the retain-sweep flag guard, the read of the coordination server a web app address publishes (an online `invite`), the configuration file failing to read, parse or validate, the key file failing to load, the `@path` credential reads, the decode of an `--invitation`, the online bootstrap's mutual-exclusion guard, signing-identity resolution, and an unreadable input CSV. A configuration file that does not exist, cannot be read, is not YAML, or fails the exchange schema is a `config` failure ([Error categories](#error-categories)); the rest keep the category their error classifies to.
- The write of the key file an `--invitation` provisions, the wake call a `connection.server.provision` block states, the unpinned-host refusal, the SSH host-key trust probe, and the relay key registration an earlier run left unconfirmed.
- An error no command handler caught, which exits 1.

A failure before the preflight passes emits no terminal event and exits with the code its own error maps to, never 130 or 143. Those failures are the argument parse -- a bad, unrecognized, or repeated flag or positional, and a `--log-file` that cannot be opened -- and the fd-3 preflight itself; on an `accept`, also every check that command makes up to its consent prompt, the prompt included (see [File descriptor](#file-descriptor)). A supervisor distinguishes that from an interrupt by the exit code.

A run interrupted by `SIGINT` or `SIGTERM` exits through the signal handler's `process.exit` (exit 130 for SIGINT, 143 for SIGTERM), which bypasses the emission site, so **a signal exit emits no terminal event of its own**. A supervisor reads the absence of a terminal event together with exit 130 or 143 as the interrupt signal. This applies to both interrupt sub-cases (a clean interrupt and an interrupt that coincides with an in-flight error), so the "no terminal event plus 130/143" reading is unambiguous rather than fired inconsistently. A broken pipe (the supervisor closed its read end) likewise leaves the stream without a terminal event; the exit code remains authoritative there too.

Two exits bypass every emission site and emit no terminal event: a crash outside the command handlers' promise chain (an uncaught exception or unhandled rejection, which Node ends on its own default), and the PSI heap-restart child dying under a signal or out of memory, which the parent ends by re-raising the same signal, so a shell reports 128 plus the signal number. A supervisor reads a non-zero exit with no terminal event as a crash or an interrupt, by the exit code, never as success.

One window puts a terminal event beside an interrupt status: a signal that arrives once the terminal event has been emitted and the transport is still closing. The outcome stands -- everything the run owed was finished before it was written -- and the exit status is the signal's, since the process did not end on its own. A supervisor reading both channels takes the terminal event as what the run did and 130 or 143 as how the process ended; one reading the exit code alone learns only that the run was interrupted, which is the safe reading, the interrupt having cost it nothing but the close.

## Sanitization

No unsanitized partner- or server-controlled string reaches an event, save two fields a consumer escapes itself: a warning's `unescapedMessage` and the column names of a `payloadReceiveTaken` warning, both below. Every other free-text field is escaped at construction, using the same display-boundary sanitizers stderr uses, so a hostile value cannot inject a control sequence, a bidi override, a spoofed NDJSON line break, or a confusable character into a supervisor's parser or terminal:

- Stage `label` and `id` (on both the `stage` and `stageEnd` events) and the `warning` `message` derive from linkage-key names and terms text the **partner** may have authored, so they are passed through `redactAndSanitizeForDisplay` -- the private-key strip and then `sanitizeForDisplay` (`packages/core/src/utils/sanitizeForDisplay.ts`), exactly as `protocol.ts` treats the same strings before they reach stderr, so neither route is the weaker one. Every code point outside printable ASCII is rewritten to a visible `\xHH` / `\uHHHH` / `\u{HHHHH}` escape, so a raw ESC (`\x1b`, the ANSI-sequence driver), a `U+202E` right-to-left override, a newline, a zero-width character, and a homoglyph are all neutralized. Every free-text field of this stream is stripped of PEM/OpenSSH private-key blocks alike, because a persisted event stream is the same class of sink as `--log-file`. The `warning` `message` escapes under a display cap sized for a whole composed warning rather than for a single value (4096 output characters). That is because the cross-party host-key divergence notice is the warning a supervisor that discards stderr has nothing else to read, and the per-value cap cuts it before its recovery instruction. The values interpolated into a warning have that per-value cap where they were composed. `protocol.ts` reads the same cap where it puts a composed terms-exchange warning on stderr, so the two sinks show one text at one budget: the operator watching the terminal is never shown less of that warning than the supervisor reading this stream. That is a property of the terms-exchange route, not of this stream's `warning` events at large -- a warning emitted only to this stream has no stderr twin to compare.
- The `payloadReceiveTaken` warning is the one whose `message` is not escaped whole: it is composed from parts already escaped, each partner column name on its own. Its `columns` field is one of the two exceptions to this section's rule: each entry is redacted and fitted to the per-value budget but left unescaped, for the consumer to escape once where it shows it ([Payload columns taken without asking](#payload-columns-taken-without-asking)).
- The other exception is a warning's `unescapedMessage`: the text `message` escapes, redacted and fitted so one escape of it renders within the same 4096-character warning budget, with the truncation marker paid for out of that budget, but left unescaped. A composition that names a partner-chosen value keeps that value raw in it, redacted and fitted to the per-value budget where it is interpolated -- the host-key divergence notice's two key types and two fingerprints included -- so a consumer escaping this field makes the only pass that value takes. The one composition that still escapes a value where it is composed is the date-mismatch terms warning, over a value the terms schema holds to a shape the escape does not rewrite ([DISPLAY_ESCAPE.md](DISPLAY_ESCAPE.md#display-sanitization-escape-format)).
- Every line is written as printable ASCII: the writer encodes each code unit outside printable ASCII in a JSON string as its `\uXXXX` escape (`asciiSafeJsonText` in `apps/cli/src/util/jsonLine.ts`), so the two unescaped fields put no raw control character, DEL, C1 character, line separator or bidi override on the descriptor, and parse back to exactly the text they hold.
- The `error` `message` is rendered by `sanitizeErrorForDisplay`, which walks the error's `cause` chain, escapes each link through `sanitizeForDisplay`, and strips PEM/OpenSSH private-key blocks -- the same rendering stderr and `--log-file` receive. A first-party composition whose structure is the line break -- the acceptor's configuration-reconciliation refusal, a conflict list under its recovery step -- marks its error through `keepFirstPartyLineBreaks`, and the field then holds those breaks as line breaks. The mark states which lines the composition wrote: each is escaped on its own and joined afterwards, so a control character INSIDE a line, whoever chose it, is neutralized where the value was composed or escaped here, and opens no line of its own.
- The numeric fields contain no free text: the `stageEnd` `durationMs` and the `metrics` counters (`recordsProcessed`, `transportRetries`, `reconnects`) are this party's own integers, floored to a non-negative whole number at construction so a malformed value cannot produce an out-of-contract field. No partner-controlled string rides any metric event. The `partnerProgress` `percent` is a figure the partner sends, held to an integer from 0 to 100 by core's parse of the frame and checked again at construction, the field dropped otherwise. The `result` `intersectionCount` is the one numeric field a partner can influence besides it -- a count-only sender is told the tally by the receiver (see [PSI_C.md](PSI_C.md)) -- and it takes the same floor at construction, on top of the protocol bound core applies before it gets here: the reported figure may not exceed the smaller of the two exchanged record counts.
- The `result` `entityClusters` object holds no free text either: every member of it and of its `shapes` entries is a count this party derived from its own table and its own rounds' blocks, floored to a non-negative whole number at construction like the metric counters. It names no record, no row index and no linkage-key value, so the summary states nothing beyond what this party's own run already held, with no partner-derived figure and nothing sent on the wire ([DEDUPLICATING_MATCHES.md](DEDUPLICATING_MATCHES.md#the-many-to-many-entity-closure)).
- The `result` `resultPath` is the result file in this party's own `OUTPUT_FOLDER`, made absolute, never partner text, and is passed through `redactAndSanitizeForDisplay` like the stage fields, under a cap of 4096 output characters so a deep path is not cut at the per-value default. `matchedRows` is the row count of this party's own result table, floored at construction like the metric counters.
- The `error` `cause` object holds three free-text facts, a `folder-missing` cause's `path`, an `exchange-file-not-regular` cause's `path` and a `relay-registrar-unreachable` cause's `host`: this party's own configured folder path, a path in that folder whose file name the partner may have written, and this party's registrar host, each passed through `redactAndSanitizeForDisplay` like `resultPath`, under the same cap of 4096 output characters. Its `kind`, `channel`, `failure`, `code`, `sharedName`, `waiting`, `at`, `check`, `state`, `relayClock`, `answer`, `shape`, `missing`, `phase`, `setting` and `thisSideOn` are first-party literals from closed sets this build declares, `port` is the registrar port this party configured, and `waitedMs`, `timedOutMs`, `silentMs` and `heldMs` are this party's own durations, floored to a non-negative whole number at construction like the metric counters. A TURN provider cause's `provider` is a first-party literal of the same kind, and its `status` is the HTTP status the provider answered, a number taking the same floor; no text of the provider's answer is a fact. The `ignoredHello` `ageMs` and `windowMs` take the same floor: the window is this party's own setting, and the age is a number this party computed from a file's listed modification time, never text read from the file or its name. A `relay-connection-failed` cause's `closeCode` is the close code the socket reported, a whole number floored at construction like the durations, and never the text of the close's reason.
- The `result` `matching` object holds no free text: both `deduplicate` values are booleans the terms schema parsed before the run began, and `cardinality` is one of the four closed labels this party derives from the pair, so nothing a partner authored rides the field.
- The enum-like fields (`type`, `source`, `category`, and the stage `id` values the CLI itself defines) are this party's own closed vocabulary, not partner-derived, so a consumer can trust them as discriminants. `type`, `source` and `category` are emitted as first-party literals and take no escape: each is chosen at its emission site from a closed set this build declares, never composed from a value a partner sent. The stage `id` values are routed through the escape uniformly, whether the CLI defined them or they hold partner-authored text, since one field holds both and they are echoed on the wire in the same string form.

Because sanitization runs before serialization, a partner-supplied newline is already an escaped `\x0a` by the time the object is serialized, so it cannot forge a second line. The `\n` that frames NDJSON lines is the writer's own line terminator: a field value holds no raw newline at all, except the `error` `message`, where the renderer's cause-chain framing and a first-party composition's own line breaks are raw, the `error` `nextStep`, which holds a line break between two steps of the CLI's own and before each command line a step lists, and the two unescaped fields above, which hold whatever line breaks their text does -- and the line's JSON encoding writes each as an escape inside its JSON string, so none ends a line either. A supervisor reads them back as line breaks after parsing the line, which is where they are meant for a human.

A supervisor that escapes what it shows reads `unescapedMessage` and makes the one pass the text takes; that is what the console relay does ([SERVER_JOB_SUBPROCESS.md](SERVER_JOB_SUBPROCESS.md#relay-validation-at-the-trust-boundary)). A supervisor that re-escapes the `warning` `message` instead -- defense in depth at its own trust boundary, which this stream is designed to tolerate -- composes under that same shared budget: the field is a whole warning, not a value, so re-capping it at the per-value default would cut the recovery instruction the stream exists to deliver. Re-escaping is otherwise free of cost beyond fidelity: every pass doubles a literal backslash already doubled by the last, so a partner filename's single backslash widens with each boundary it crosses, and a message composed near the budget at one boundary is what the next one cuts.

The `error` `message` is not one value either, and a supervisor that re-escapes it splits it first. It is a whole rendered chain: at most `MAX_ERROR_CAUSE_DEPTH` links joined by the renderer's own `\ncaused by: ` framing, each already escaped under the composed-message cap of 1024 output characters. The cap bounds what the escape emits and the markers are appended on top of it. So a link the cap cut renders to as many as 1038 characters (the cap plus the 14-character truncation marker), and the last link of a chain the depth bound cut to as many as 1065 (that plus a space and the 26-character elision marker). An 8-link chain at its ceiling is 8331 characters of link text, 8415 with the seven framing separators. Escaping each link at that cap and holding the link count to that same depth bound admits exactly the volume the renderer emits. Charging the whole chain to one cap instead cuts it wherever that cap falls -- on a refusal that partitions by chooser, inside the first link or two, which is where a partner-chosen fragment sits and ahead of where this party's recovery step does. The split is exact: every link is escaped before the join, so no byte of a message can stand as the newline a boundary opens with, and a link whose own text reads `caused by:` cannot forge one. A link that kept its own line breaks holds raw newlines, which the re-escape keeps while it escapes each line: the renderer escaped or control-replaced every byte of a link before placing them, so in rendered text a raw newline inside a link is the renderer's own. An elision marker that arrives on the last link is lifted off before that link is re-escaped and appended again afterwards, since the renderer appends it past the cap and re-escaping the link whole would spend the budget on the marker itself: what that preserves is the marker's absence, the half an operator can rely on ([DISPLAY_REDACTION.md](DISPLAY_REDACTION.md#message-display-budgets)). `sanitizeErrorChainLinks` in `packages/core/src/utils/sanitizeErrorForDisplay.ts` is that pass; the console's own relay is a consumer of it ([SERVER_JOB_SUBPROCESS.md](SERVER_JOB_SUBPROCESS.md#relay-validation-at-the-trust-boundary)).

## Disclosure digest

This section is about the human log, not the event stream. It fixes the line a `--log-file` keeps after the display an exchange shows before it runs ([CLI.md](../CLI.md#what-the-run-shows-before-it-starts)), which a later unattended run reads back to decide whether that display changed.

- **The line.** The log copy of the display ends with `Disclosure digest: sha256:<hex>`, logged at `warn`, so the file holds it behind the log prefix as `[<ISO timestamp>] [WARN] [<logger>] Disclosure digest: sha256:<hex>`. `<hex>` is 64 lowercase hex digits: the SHA-256, over UTF-8, of the display's lines as rendered followed by two lines the display does not show, joined with `\n`: `party identity: <identity from the linkage terms>` and `connection destination: <destination>`. The destination holds no credential: for sftp the scheme, host, port and path (the split-directory paths follow, space separated), for a filedrop the path or paths, for webrtc the signaling endpoint (`ws` or `wss`, host, path, and the port only when it is not the scheme's default). So an unattended run whose party identity or destination changed is not silenced, though the display reads the same.
- **When it is written.** Only when the log records the display: a `--log-file` at a `--log-level` of `warn` or lower.
- **A log file that is standard error.** A `--log-file` that is the same open file as standard error (the same device and inode, as `/dev/stderr` is) gets no second copy of the consent lines, since they already print there; the digest line is still written. Limit: a `--log-file` that names the terminal through another device node, such as `/dev/tty` while standard error is the terminal's `/dev/pts` node, is not recognized as standard error, so each consent line, and the host-key fingerprint line, prints twice on that terminal.
- **How it is read back.** The run reads the last 8 MiB of the log file, from the first whole line inside that window, and takes the digest on the last whole line of the form above. A digest further back counts as absent, which prints the display. A path that is not a regular file is not read.
- **What it decides.** An unattended run (no terminal on stdin, or an `INPUT_FILE` of `-`) whose display digest equals the one read back writes the display to the log file alone; every other run prints it as well.
- **Why a display value cannot pose as the line.** Every name the display shows is escaped by `sanitizeForDisplay` before it is logged, so no value puts a raw line break into the file, and the reader's timestamp and logger-name fields stop at `]`, so a value cannot supply a prefix of its own mid-line. The reader's pattern is derived from the formatter that writes the file (`logFileLinePattern` in `apps/cli/src/util/logging.ts`).

## The apply dry-run line

This section is about stdout, not the event stream. It fixes the line `alcove terms apply --dry-run` prints to say what a terms update would change in the configuration ([CLI.md](../CLI.md#checking-an-update-without-applying-it)), which a supervisor such as the console reads in place of the consent display. The line is declared in `@alcove/cli-contract` (`ApplyDryRunOutput` and `APPLY_DRY_RUN_OUTPUT_VERSION` in `packages/cli-contract/src/applyDryRun.ts`).

On exit 0, stdout holds exactly one JSON object followed by `\n`. An update the checks refuse is refused as without the flag, with the same exit status, and stdout holds nothing.

| Field | Type | Meaning |
| ----- | ---- | ------- |
| `version` | integer | `2`. The line's schema version. A reader takes only a version it knows. |
| `received` | optional `{ "added": [string], "removed": [string] }` | The columns the partner now sends, and no longer sends, as the `error` event's [`termsChange`](#a-partner-terms-change-the-run-did-not-take-on) states them; absent where they do not change. |
| `sent` | optional `{ "added": [string], "removed": [string] }` | The columns this party sends against the columns the partner receives, as `termsChange` states them; absent where they do not change. |
| `partnerDeduplicate` | optional `{ "expected": boolean, "presented": boolean }` | The partner's `deduplicate` against the value this party holds it to, as `termsChange` states it; absent where they agree. |
| `otherTerms` | array of string | Always present. The diagnostic for each other term that differs, as `termsChange` states it. |
| `stated` | array of string | Always present. The lines step 1 of the apply's consent display ([CLI.md](../CLI.md#applying-an-update)) shows after those parts, in order, without the two-space indent step 1 adds; a line in a column list keeps its own indent. |

The four fields `received`, `sent`, `partnerDeduplicate` and `otherTerms` are `termsChange` without `proposalWritten`, since a dry run writes nothing.

Every string is printable ASCII: each column name and diagnostic is escaped at construction as `termsChange` escapes it, under the same caps, and a line of `stated` that names a column holds the name so escaped. The line is written as an event line is ([Sanitization](#sanitization)), each code unit outside printable ASCII as its `\uXXXX` escape, so it holds no raw control character.

## The terms update line

This section is about stdout, not the event stream. It fixes the line `alcove terms update --json` prints in place of the update alone ([CLI.md](../CLI.md#making-an-update)), which a supervisor such as the console reads to learn the file the command saved the update to. The line is declared in `@alcove/cli-contract` (`TermsUpdateOutput`, `TERMS_UPDATE_OUTPUT_VERSION` and `TERMS_UPDATE_FILE_NAME_PATTERN` in `packages/cli-contract/src/termsUpdateOutput.ts`).

On exit 0, stdout holds exactly one JSON object followed by `\n`. A refused update prints nothing on stdout, with or without the flag.

| Field | Type | Meaning |
| ----- | ---- | ------- |
| `version` | integer | `1`. The line's schema version. A reader takes only a version it knows. |
| `update` | string | The encoded terms update, as the command prints it without the flag ([EXCHANGE_FILE.md](EXCHANGE_FILE.md#terms-update)). |
| `updateFile` | optional string | The name of the file the command saved the update to, in the folder holding the configuration: `terms-update-<YYYYMMDD>T<HHMMSS>Z.txt`, named for the UTC time the update was made. Absent where the command saved no file; its warning on stderr says why, and where a link or a folder is at the name it gives the reason a lost race gets, that another process may have created it. |

The file is created owner-only, as the key file is ([CREDENTIAL_STORAGE.md](CREDENTIAL_STORAGE.md#posix-write-discipline)), and only where nothing is at the name, a link included, so it never replaces or writes through what is there. It holds the update followed by `\n`. Every string in the line is printable ASCII by construction.

## The fingerprint line

This section is about stdout, not the event stream.
It fixes the line `alcove identity fingerprint --json` prints in place of the fingerprint alone ([CLI.md](../CLI.md#output-for-a-program)), which a supervisor such as the console reads to learn whether to offer the upgrade to ML-DSA-87.
The line is declared in `@alcove/cli-contract` (`FingerprintOutput` and `FINGERPRINT_OUTPUT_VERSION` in `packages/cli-contract/src/fingerprintOutput.ts`).

On exit 0, stdout holds exactly one JSON object followed by `\n`, with or without `--upgrade`.
A refused run prints nothing on stdout, with or without the flag.

| Field | Type | Meaning |
| ----- | ---- | ------- |
| `version` | integer | `1`. The line's schema version. A reader takes only a version it knows. |
| `fingerprint` | string | The fingerprint of the signing certificate the run created, loaded, regenerated, or upgraded, as the command prints it without the flag. |
| `upgradable` | boolean | `true` exactly where that identity has no ML-DSA-87 key and the runtime running the command signs with ML-DSA-87 ([SIGNED_RECEIPT.md](SIGNED_RECEIPT.md#where-a-runtime-offers-ml-dsa-87)), so `--upgrade` can add one: the condition under which the command names `--upgrade` on stderr. |
| `replacedFingerprint` | optional string | On an `--upgrade` that replaced the identity, the fingerprint of the certificate it replaced. Absent on every other run, an `--upgrade` of an identity that already had an ML-DSA-87 key included. |

Every string in the line is printable ASCII by construction: a fingerprint is unpadded base64url.

## The configuration settings line

This section is about stdout, not the event stream.
It fixes the line `alcove config show --json` prints in place of the listing ([CLI.md](../CLI.md#showing-a-configurations-settings)), which a supervisor such as the console reads in place of reading the configuration itself.
The line is declared in `@alcove/cli-contract` (`ConfigShowOutput`, `CONFIG_SHOW_OUTPUT_VERSION`, `CONFIG_SETTING_SOURCES`, and `CONFIG_SETTING_PROBLEMS` in `packages/cli-contract/src/configShowOutput.ts`).

The command reads and validates the configuration as `alcove exchange` does, apart from the key, the `@path` references, and the refusal of a placeholder, which it reports as a problem instead.
It writes nothing.
On exit 0, stdout holds exactly one JSON object followed by `\n`.
A configuration that is missing, cannot be read or parsed, or is not a valid configuration is refused (exit 64) as `alcove exchange` refuses it, naming the file and the cause on stderr, and stdout holds nothing.

| Field | Type | Meaning |
| ----- | ---- | ------- |
| `version` | integer | `1`. The line's schema version. A reader takes only a version it knows. |
| `settings` | array of objects | One per setting, [below](#a-setting). |

### A setting

`settings` lists each setting the file states, in the order the configuration schema reads them, the shared secret and its expiry in the `authentication` block among them.
It lists after them, as not stated, each credential of an `sftp` connection's `server` block and each setting `alcove config set` writes on the file's channel, but the fields of `key_store`, where the file does not state it.
A mapping is entered key by key, and so is each entry of a list holding a mapping or a list.
A list of plain values is one setting, and so is a transform's `params` and the connection's `provider_options`.

| Member | Type | Meaning |
| ------ | ---- | ------- |
| `key` | string | The setting as the file spells it: snake_case keys joined by `.`, with `[N]` for the entry at index `N` of a list, such as `connection.turn[0].url`. Each key is listed once. |
| `source` | string | One of the [setting sources](#setting-sources). |
| `value` | optional | The value a run uses, as JSON: the configuration as parsed, so a `csv_delimiter` the file writes as `tab` is the tab character. Absent for a credential, and for a setting the file does not state whose default the run supplies itself ([EXCHANGE_REFERENCE.md](../EXCHANGE_REFERENCE.md) states each default). |
| `secret` | optional string | Present only for a credential, in place of `value`: `present` or `absent`. |
| `problems` | optional array of strings | The [problems](#setting-problems) of a setting the file states, each once. Absent where it has none, and on every setting whose source is `default`. |

A credential is a setting `alcove config set` refuses as one, under `connection`: a key named `password`, `private_key`, `private_key_passphrase`, `credential`, `bearer`, or `api_token`, `connection.server.key`, and anything under `connection.server.provision.auth`.
The connection's `provider_options` and `authentication.shared_secret` are credentials too.
No value of a credential is in the line, in any form.

Each other string is the configuration's own, neither escaped for display nor cut.
The line is written as an event line is ([Sanitization](#sanitization)), each code unit outside printable ASCII as its `\uXXXX` escape, so it holds no raw control character and parses back to the same strings.
A supervisor that shows a string escapes it for display itself.

### Setting sources

| Source | Meaning |
| ------ | ------- |
| `file` | The file states it. |
| `default` | The file does not state it. A `value` beside it is the one the configuration schema supplies, such as `linkage_terms.linkage_strategy`. |
| `invitation` | The file states it as an acceptance records it from the partner's invitation: `expected_partner_deduplicate` and anything under `connection.invitation_relay`. |

### Setting problems

| Problem | Meaning |
| ------- | ------- |
| `placeholder` | The value holds a `REPLACE_WITH_...` placeholder, which `alcove exchange` refuses on a connection setting. |
| `typedCredential` | A credential of the SFTP server's sign-in, or of its `provision` call, is written as typed rather than as an `@path` reference, the case a command that writes a configuration warns of. |
| `ignored` | `authentication.shared_secret` or `authentication.expires`: a run reads both from the key file or the key store, never the configuration. |
| `unread` | A run with the file's other settings does not read it, such as `signing.identity_file` where `signing.mode` is not `certificate`. |

## The configuration check line

This section is about stdout, not the event stream.
It fixes the line `alcove check --json` prints in place of the report ([CLI.md](../CLI.md#checking-a-configuration-before-a-run)), which a supervisor such as the console reads to learn what a run of the configuration would meet on this machine and what to do about it.
The line is declared in `@alcove/cli-contract` (`CheckOutput`, `CHECK_OUTPUT_VERSION`, `CHECK_CAUSE_KINDS`, `CHECK_PATH_CAUSE_KINDS`, `CHECK_RELAY_CAUSE_KINDS`, `CHECK_REMEDY_KINDS`, and `CHECK_PROBLEMS_EXIT_CODE` in `packages/cli-contract/src/checkOutput.ts` and `exitCodes.ts`).

The command reads and validates the configuration as `alcove config show` does, then checks, as the process running it sees them, each shared folder of a `filedrop` connection and each local file a setting the run reads names: each `@path` reference, `signing.identity_file` where `signing.mode` is `certificate`, and `key_store.auth.service_account_token`.
A relative path is resolved against the folder holding the configuration, as a run resolves it.
Where the `key_store` block writes no `key_store.auth.service_account_token`, the file a run reads by default, `/var/run/secrets/kubernetes.io/serviceaccount/token`, is checked at that setting.
A folder is checked as a run checks it before it connects: it is there, is a folder, can be listed, and can be read and written.
On Windows, a folder that can be read but not written to is not reported, since only writing to it would show that.
A file is opened for reading, checked to be a file, and closed with nothing read.
A named pipe or a device at the path is opened too, so a program waiting to write to that pipe sees it opened and closed.
Each check is bounded by the connection's `server_connect_timeout_ms`, and one that outlasts it is reported as a folder that could not be read and written, or a file that cannot be read.
A path is resolved before the checks start, with no time limit, as a run resolves it, so a relative path into a mount that does not answer holds the command, as it holds a run.

Where `signing.mode` is `certificate`, the command then loads the signing identity where a run finds it, with the load a run makes before it connects: at `signing.identity_file`, else at the default location, which it first checks as a file as above.
It is the one file the command reads, and the load is skipped where the check of `signing.identity_file` as a file already found a problem.

With `--relay`, and only then, the command then asks the relays a `webrtc` run uses, as `alcove relay check` asks them ([CLI_DOCTOR.md](CLI_DOCTOR.md#the-relay-check)): it reads the key file or key store as a run reads it, signing in to Vault for a key store, names on stderr, before it contacts them, the provider it asks for a TURN credential, the relays, and the registrar, enrolls at the invitation's registrar where a run enrolls there, and asks the TURN relay a run allocates on and each WebSocket relay it dials.
This command does not report a failed enrollment at the invitation's registrar as a problem of its own: it reports the refusal of the WebSocket relay that follows, as a problem to ask your partner about, and `alcove relay check` reports the enrollment.
A connection that is not `webrtc` uses no relay, and nothing is contacted.
Without `--relay` the command contacts no host.
The command writes no file; with `--relay`, the registrar records the enrollment, as it records a run's.

On exit 0 and on exit 78, stdout holds exactly one JSON object followed by `\n`: exit 0 where `problems` is empty, and 78 (`EX_CONFIG`, as `alcove doctor` uses it) where it is not.
A configuration that is missing, cannot be read or parsed, or is not a valid configuration is refused (exit 64) as `alcove config show` refuses it, and so is a file path written in a form that cannot name a file on this system, as `alcove exchange` refuses it; each refusal names the file and the cause on stderr, and stdout holds nothing.
With `--relay`, each `webrtc` configuration `alcove relay check` refuses, and each key file or key store it cannot read, is refused as `alcove relay check` refuses it, with nothing on stdout. `--key-file` without `--relay` is refused (exit 64).

| Field | Type | Meaning |
| ----- | ---- | ------- |
| `version` | integer | `1`. The line's schema version. A reader takes only a version it knows. |
| `problems` | array of objects | One per problem, [below](#a-problem), the shared folders first, then the files under `connection`, `signing`, and `key_store`, in that order, then the signing identity's load, then, with `--relay`, the TURN relay and each WebSocket relay. Empty where the check found none. |

### A problem

| Member | Type | Meaning |
| ------ | ---- | ------- |
| `setting` | string | The setting the problem is in, as the file spells it, keyed as in [the configuration settings line](#a-setting), such as `connection.path` or `connection.turn[0].credential`. A problem with the signing identity is at `signing.identity_file`, whether or not the file writes it. A relay's is at the entry naming it: `connection.turn[N]`, `connection.websocket_relay`, `connection.invitation_relay.turn[N]`, or `connection.invitation_relay.websocket`. |
| `cause` | object | What is wrong: `kind`, one of the [causes](#problem-causes), and the members that kind names. |
| `remedy` | object | What to do: `kind`, one of the [remedies](#remedies), and the members that kind names. |

A later version of the line adds a cause or a remedy kind, with its own members, without changing these three.
A reader that meets a kind it does not know shows the `setting` and takes no other step.

### Problem causes

A cause of a file, a folder, or the signing identity has a `path`: the absolute path this process checked, a relative one resolved against the configuration's folder.
A shared folder written as a Windows drive path, such as `C:\share`, is the exception on Linux and macOS, the container included: a run and the check both take it as the relative path `C:/share`, resolved against the working directory rather than the configuration's folder, so its cause has that relative `path`, and is `folderMissing` unless a folder is at it.
A relay's cause has a `url`: the relay's url as the configuration or the invitation writes it, or as the provider's answer names it for a `connection.turn` entry naming a provider.

| Cause | Members | Meaning |
| ----- | ------- | ------- |
| `fileMissing` | `path` | Nothing is at the file the setting names, or a folder above it is a file. For the signing identity at its default location, nothing is at that location. |
| `notAFile` | `path` | Something other than a file, such as a folder, is at the path. |
| `fileUnreadable` | `path` | This process cannot read the file, a folder above it cannot be searched, or it did not answer in time. |
| `folderMissing` | `path` | Nothing is at the shared folder's path. |
| `notAFolder` | `path` | Something other than a folder is at the shared folder's path, or a folder above it is a file. |
| `folderUnreachable` | `path` | This process could not read and write in the shared folder, or it did not answer in time. |
| `identityMalformed` | `path` | The signing identity file is not one this version reads: it is not JSON, or does not hold a signing identity. |
| `identityFormatNewer` | `path` | A newer version of Alcove wrote the signing identity, in a format this version does not read. |
| `identityFormatOlder` | `path` | The signing identity is in an older format this version does not read, or in one it could not move to its own. |
| `identityKeyUnsupported` | `path` | The signing identity has an ML-DSA-87 key, and this runtime cannot sign with ML-DSA-87. |
| `identityNameDiffers` | `path` | The signing identity's certificate is bound to a name other than `linkage_terms.identity`, the name the partner checks a receipt against. |
| `relayNotReached` | `url` | Nothing on this host reached the relay: the TURN relay's answer says so, or the WebSocket relay was not reached in time. On a `turns:` url, a TLS certificate this host does not trust gives the same answer. |
| `relayNoAddress` | `url` | The TURN relay gave no relay address and named no cause the check reports. |
| `relayRefused` | `url` | The relay answered and refused what a run presents there: a TURN relay the credential, a WebSocket relay the proof. |
| `relayCertificateNotVerified` | `url` | The WebSocket relay presented a TLS certificate that does not verify on this host. |
| `relayUnexpectedAnswer` | `url` | The WebSocket relay answered as no Alcove WebSocket relay does. |

### Remedies

| Remedy | Members | Meaning |
| ------ | ------- | ------- |
| `changeSetting` | `setting` | Change the setting, as the file spells it, in the configuration. Given for `notAFile`, `notAFolder`, a `fileMissing` whose folder is there, a `fileUnreadable` other than a refusal of access, and a `fileUnreadable` of the signing identity's load; for `identityMalformed` and `identityFormatNewer`, with `signing.identity_file`; for an `identityNameDiffers` whose certificate name `linkage_terms.identity` can hold, with `linkage_terms.identity`; and for a relay cause at your own relay, with its setting, but for the `runCommand` below. |
| `mountFolder` | `folder` | Mount the folder at that absolute path, so this process reaches it there; in a container, mount it into the container at that path. Given for `folderMissing` with the shared folder, for a `folderUnreachable` other than a refusal of access, and for a `fileMissing` with the folder that would hold the file, where nothing is at that folder. |
| `grantAccess` | `path` | Give the user this process runs as permission to read the file, or to read and write in the folder, at that absolute path; in a container, the user the container runs as. Given for a `fileUnreadable` or `folderUnreachable` where the system refused this process access to the path (`EACCES` or `EPERM`), not for a check that did not answer in time, and not for the signing identity's load. |
| `runCommand` | `command` | Run the command, given as its words, the first `alcove`. Given for a `fileMissing` of the signing identity at its default location, with `alcove identity fingerprint --config-file FILE`, which makes one. Given for `identityFormatOlder`, `identityKeyUnsupported`, and an `identityNameDiffers` whose certificate name the terms cannot hold, with that command and `--force` and `--identity` followed by the value of `linkage_terms.identity` (`--force` alone where the terms state none), which replaces the identity with a new key and fingerprint that each partner who pinned the old one must trust again. Given for a `relayRefused` at your own TURN relay sent the credential derived from the shared secret, with `alcove relay enroll --config-file FILE --key-file FILE`. |
| `askPartner` | `setting` | Ask the partner about the setting, whose value came from the partner's invitation. Given for each relay cause at a relay the invitation named. |

No value of a credential is in the line: a file is checked for its type and access only, so the line holds a credential's file path and never what the file holds, and a credential written in the configuration as typed names no file and is not checked.
The signing identity is loaded, and the line holds its path and never what it holds.
A relay is named by its url, and a url naming a user is refused at the configuration's load, so no relay credential is in the line.
Each string is the configuration's own, or a path built from it, neither escaped for display nor cut, and the line is written as [the configuration settings line](#a-setting) is, each code unit outside printable ASCII as its `\uXXXX` escape.

## The invitation review line

This section is about stdout, not the event stream. It fixes the line `alcove accept --review-only` prints ([CLI.md](../CLI.md#reviewing-an-invitation-without-accepting-it)), which a supervisor reads in place of decoding the invitation itself. The line is declared in `@alcove/cli-contract` (`InvitationReviewOutput`, `INVITATION_REVIEW_OUTPUT_VERSION`, and `INVITATION_REFUSAL_REASONS` in `packages/cli-contract/src/invitationReview.ts`).

The mode runs the checks `accept` runs on the invitation before its prompt, apart from those on what this party supplies: the read of the file, the [reading of the invitation from its text](INVITATION_TOKEN.md#reading-an-invitation-from-text), the decode, the schema, the expiry, the refusal of terms whose exchange cannot run, and, on a WebRTC endpoint, the refusal of a coordination server address the dial refuses. It asks nothing, writes no file but a `--log-file` the command names, opens no connection but the one to a key store a kept configuration names, and writes nothing to fd 3.

Where a configuration is at `--config-file`, the mode runs the checks `accept` runs over a kept configuration and the key stored for it, at `--key-file` or in its `key_store`, before its prompt ([CLI.md](../CLI.md#taking-a-new-invitation-into-a-kept-configuration)): the read of the configuration, the refusal of a secret the key holds or held, of another channel, and of terms the configuration's runs would not take, and the reconcile of its linkage terms. As `accept` does there, it skips the coordination server check. It computes what accepting would write with the same code `accept` runs, and writes neither file.

Stdout holds exactly one JSON object followed by `\n`, on exit 0 and on a refusal alike:

- **Accepted** (exit 0): `status` is `"review"`, `invitation` holds the reviewed invitation, and `demoSiteLink` states whether it was read from a link made on the demo site.
- **Refused** (exit 64): `status` is `"refused"`, and `reason` is one of the [refusal reasons](#refusal-reasons). Stderr holds the refusal as `accept` reports it.

A failure outside these checks, such as a bad flag, prints nothing on stdout and exits with its own code.

| Field | Type | Meaning |
| ----- | ---- | ------- |
| `version` | integer | `2`. The line's schema version. A reader takes only a version it knows. |
| `status` | string | `review` or `refused`. |
| `invitation` | object | Present only on `review`. The members of the invitation listed below, each copied by name. |
| `demoSiteLink` | boolean | Present only on `review`. `true` where the invitation was read from an accept link whose origin is the demo site's, or its earlier one that redirects there (`DEMO_SITE_ORIGIN` and `REDIRECTED_DEMO_SITE_ORIGIN` in `packages/core/src/config/demoSiteLink.ts`), which a supervisor that offers its default relay switched off refuses. |
| `keptConfiguration` | object | Present only on `review`, and only where a configuration is at `--config-file`: what accepting would write into it and its key, and the settings of it that govern every run, [below](#over-a-kept-configuration). Additive under the same schema version: a reader that does not know it reads the line as a review of the invitation alone, which a supervisor passing no `--config-file` gets. |
| `reason` | string | Present only on `refused`. |

`invitation` holds these members of the [invitation token](INVITATION_TOKEN.md), each where the token has it, under the token's own camelCase names:

- `expires`, `inviterRetainsFiles`, and `inviterSigningFingerprint`.
- `connectionEndpoint`: `channel`, and the locator members its channel admits -- `host`, `port`, `path`, `inboundPath`, `outboundPath`, an SFTP endpoint's `relayUrl`, and a WebRTC endpoint's `relay` with its `turn`, `stun`, `websocket`, and `registrar`.
- `linkageTerms`: every member of the linkage terms but the retired `version`, down to each key element's transform steps and their params.

The token's `sharedSecret`, `version`, and `about` are never in the line, and neither is a relay's `websocketExchangeId`.

Each string is the token's own, a transform param's keys included, neither escaped for display nor cut, so a supervisor reads back exactly what the invitation states; the text bound the invitation is read under bounds the line. The line is printable ASCII: it is written as JSON with every character outside printable ASCII as its `\uXXXX` escape, a control character or a bidi override included, so the line is safe on a terminal and parses back to the same strings. A supervisor that shows a string escapes it for display itself.

### Over a kept configuration

`keptConfiguration` is declared as `ReviewedKeptConfiguration` in `packages/cli-contract/src/invitationReview.ts`. Each member is what `accept` writes, or states before its prompt, over the same configuration and key:

| Member | Type | Meaning |
| ------ | ---- | ------- |
| `secret` | string | `replaced` where the key holds a secret, which accepting replaces with the invitation's; `stored` where it holds none, so accepting stores the invitation's as the first. |
| `secretExpires` | optional string | When the secret a replacement stores expires: the invitation's `expires`, or sooner under `authentication.token_max_age_days`. Absent where it does not expire. |
| `partnerPinReplaced` | optional object | `pinned`, the `signing.partner_fingerprint` the configuration holds, and `invitation`, the invitation's different fingerprint, which accepting writes over it. |
| `partnerPinWritten` | optional string | The invitation's fingerprint, which accepting writes where the configuration pins none. |
| `recordsPartnerDeduplicate` | optional boolean | The `expected_partner_deduplicate` accepting writes, where it differs from the one the configuration records. |
| `invitationRelay` | optional string | `set` or `removed`: what becomes of a WebRTC configuration's `connection.invitation_relay`, where it changes. |
| `retainModeSettings` | optional array of strings | The `connection.options` retain-mode settings a replacement turns on, as the file spells each. |
| `keptSettings` | array of objects | Each connection setting the invitation names differently, which the configuration keeps: `setting` (`sftpServer`, `folder`, `sftpRelay`, or `coordinationServer`), `invitation`, and `kept`. |
| `allowedRelays` | optional array of strings | The configuration's `connection.allowed_relays`, absent where it sets none. |
| `relayAllowances` | optional array of objects | Beside `allowedRelays`: each TURN url and WebSocket relay url the invitation names, as `kind`, `url`, and `allowed`, whether `allowedRelays` lets a run use it. |
| `columnsSent` | optional array of strings | The columns the configuration's `metadata` sends. Absent where it declares no metadata, so the input file decides them. |
| `signing` | object | The configuration's own `signing.mode` and, where it names one, `identityFile`. |
| `setsCertificateSigning` | optional object | `identityFile`, the signing identity accepting turns `signing.mode: certificate` on with, where the invitation states the partner's fingerprint, the configuration does not sign, and an identity is found. |

Each string is the configuration's own or the invitation's, unescaped, as for `invitation`.

### Refusal reasons

| Reason | The refusal |
| ------ | ----------- |
| `unreadable` | The `@path` file could not be read. |
| `empty` | The `@path` file holds only whitespace, or the text holds no link and nothing remains of it once every whitespace character is removed. |
| `noLink` | The text holds no link, and other text remains beside the invitation characters, the usual refusal of a file with no invitation in it. |
| `differentLinks` | The text holds two different accept links. |
| `cutOffLink` | The text holds an accept link with no invitation after its marker, or one whose invitation is cut short or changed, which the decode would refuse as `tooShort`, `notBase64Url`, or `checksumMismatch`. |
| `tooLong` | The text is longer than `MAX_RAW_INVITATION_LENGTH`, or the invitation is longer than an invitation can be. |
| `tooShort` | The invitation, given bare, is too short to hold its checksum. |
| `notBase64Url` | The invitation, given bare, is not base64url, such as one cut to a length no base64url text has. |
| `checksumMismatch` | The checksum of the invitation, given bare, does not match: it is damaged or cut short. |
| `notJson` | The checksum matches, and what it covers is not JSON. |
| `schema` | The invitation decodes, and the schema refuses it, a newer Alcove's invitation included. |
| `expired` | The invitation has expired. |
| `terms` | The terms describe an exchange that cannot run: a deduplicating match its strategy does not implement, a transform step that cannot be built, or terms that are not valid linkage terms once mirrored for this party, with the output direction and payload columns swapped. |
| `brokerLocation` | The WebRTC endpoint names a coordination server the dial refuses: a host or path that could move the address dialed (a path not starting with `/`, or either holding `@`, `?`, `#`, `\`, whitespace, or, in the host, `/`), or a host that is not a bare host name, such as one holding a port. |
| `keptConfiguration` | A configuration is at `--config-file`, and it or the key stored for it does not take the invitation as `accept` refuses it there: the configuration cannot be read, the key holds or held the invitation's secret, the invitation names another channel, its terms differ, the key file cannot be read, or the signing identity accepting would sign with is refused. Stderr names which. |

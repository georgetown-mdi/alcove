---
title: "SFTP Session Recovery"
---

# SFTP session recovery

This document specifies how the CLI's SFTP adapter recovers when the server drops its session mid-exchange, with the constant values and enforcement points: which losses are re-dialed and which stay terminal, the bounds on recovery and what each protects, what the accounting counts, how a torn operation is re-issued, the operations concurrent with a re-dial or a release, the outstanding-operation hold on an idle boundary, the deferred cleanup-delete record, the session-transition lock, the connection's terminal close, and how the browser SFTP transport differs.
It is the implementation-level complement to [Server-enforced session limits](../DEPLOYMENT.md#server-enforced-session-limits) in DEPLOYMENT.md and the `max_reconnect_attempts` and `connection_per_poll` settings in [EXCHANGE_REFERENCE.md](../EXCHANGE_REFERENCE.md), which say when an operator needs them.
It does not cover the heartbeat that keeps a quiet session from being dropped (see [TRANSPORT_LIVENESS.md](TRANSPORT_LIVENESS.md#sftp-session-heartbeat-and-tcp-keepalive)), the crash safety on a fatal packet and the host-key verification (see [SFTP_CONNECTION.md](SFTP_CONNECTION.md)), or the file-sync state machine across an idle boundary (see [FILE_SYNC_RUN.md](FILE_SYNC_RUN.md#session-lifetime-across-an-idle-boundary)).
Intended readers are security auditors and implementors.

Every change that adds or modifies a control specified here is subject to the explicit security review required by [CONTRIBUTING](../../CONTRIBUTING.md#dependency-policy) before merging.

## SFTP mid-exchange session recovery

The [SFTP session heartbeat](TRANSPORT_LIVENESS.md#sftp-session-heartbeat-and-tcp-keepalive) keeps a *friendly* server from dropping a quiet session, but some servers enforce a **max-session or idle cap the operator cannot change** (observed at ~10 minutes; an observation on one service that was not repeated as of 2026-09-29) and drop the one long-lived session regardless.
Under the persistent-single-session model this adapter runs by default, that drop would otherwise be terminal: the next operation fails and the exchange aborts.
Mid-exchange session recovery is the robustness floor beneath that model: on a **clean session loss** the adapter transparently re-dials and re-issues the operation before failing terminally.
It is adapter-local - `@alcove/file-sync`'s rendezvous, `fileSyncConnection`, and `send()` are unchanged.
The `connection_per_poll` mode is a separate thing that composes with it, releasing the session at the poll loop's idle boundaries rather than holding one for the whole exchange; when that mode's session exists, and the idle stretches one still spans, are in [FILE_SYNC_RUN.md](FILE_SYNC_RUN.md#session-lifetime-across-an-idle-boundary).
A run that holds its session goes over to that mode by itself when it loses the last session it may lose ([The switch to a session for each poll](#the-switch-to-a-session-for-each-poll)).
What is counted, capped, exempt and bounded is this section's, and the tables below hold it: a new bound, trigger or exemption appends a row rather than a clause to a paragraph.

See [sftp-adapter-state-machine.md](../notes/sftp-adapter-state-machine.md) for the state-machine model these rows project from -- what a session, an idle boundary and an operation each are, and the design decisions behind the accounting.

### What is re-dialed, and what stays terminal

**Trigger, by post-state not error text.**
Recovery re-dials only on a clean loss, read off the connection state after an operation rejects: ssh2-sftp-client clears its internal `sftp` session property on a clean close/end (both its per-operation temp listeners and its global `'close'`/`'end'` listener null it), so a cleared property is the reliable "the session dropped" signal.
It unifies the adapter's own `!sftp` throw in `list()`/`createExclusive()` with ssh2-sftp-client's `ERR_NOT_CONNECTED` ("No SFTP connection available") on a high-level `get`/`put`/`delete`/`rename`/`exists` issued against a session already gone, and with the `Unexpected end event` those same per-operation listeners deliver when a drop tears one in flight.
A connection that is reset (TCP RST) is the same loss as one that is closed: the listeners then deliver the socket's `read ECONNRESET`, and the recovery, its rules and its limits do not differ.
These stay **terminal, never re-dialed**: a fatal SFTP protocol error (the wrapper is destroyed and cannot recover -- the `fatalSftpError` guard); any liveness **stall** (`TransportOperationStalledError`), both over a transport still live and on a cleared session whatever the transport reads, since re-dialing on a timeout would hand a withholding server a free liveness reset.
The one stall that is a trigger is the withheld-close loss below, a session still set over an ended transport.
A failure that comes with a lost session loses a numeric `code` (`withoutDisconnectReason` in `apps/cli/src/connection/ssh2SftpAdapter.ts`), and its message stays: ssh2 puts the reason number of a server's `SSH_MSG_DISCONNECT` there, and reason 2, a protocol error, would otherwise read as `SSH_FX_NO_SUCH_FILE` (`apps/cli/test/integration/disconnectReason.test.ts`).
A limit: a status the server sends together with its disconnect loses its number too, so a repeated `rename` answered that way, a refusal included, ends as [one cut off twice](#the-switch-to-a-session-for-each-poll) does, and the server's answer is stated only beneath it.
The memory bounds (`FrameSizeExceededError`, `DirectoryListingBoundsError`) also stay terminal, as do a host-key mismatch and a failed sign-in on the re-dial itself.
Which errors are terminal over a session that is gone is decided in `packages/file-sync/src/sftpOperationRecovery.ts` (`failedByLosingItsSession`, `isReadSizeRefusal`); the readings of the session, its transport and the fatal error are the adapter's.

**Where the lifecycle readings in this section are driven.**
The trigger above and the three paragraphs below it rest on how the pinned ssh2 / ssh2-sftp-client deliver a drop, and each reading is driven against the in-process harness server (`apps/cli/test/sftpServer/`) rather than taken from the libraries' source: a clean drop tearing a high-level or a raw-wrapper operation, at a sweep of cut positions, by `apps/cli/test/integration/inflightDropRecovery.test.ts`; a drop with the close withheld by `heldSessionWithheldClose.test.ts`; a drop tearing several operations at once by `concurrentOpDropRecovery.test.ts`; and the socket every re-dial is issued over by `dialDeferral.test.ts`.
A reset connection, before the server has an operation and after it carried one out, is driven by `sessionReset.test.ts` through a TCP relay.
Those suites assert the adapter's outcome -- the recovery, the count, the dial -- not the libraries' error text, which is why the trigger reads post-state.
Only the in-process backend can cut a session or withhold its close, so of these readings only the reset, which the relay makes, is verified against a native `sshd`; the shapes measured and what a version bump re-checks are in [SFTP_STACK.md](SFTP_STACK.md#session-release-and-close).

**A session still set over an ended transport is a loss, not a live session.**
The session property alone does not determine the reading, because one partner class leaves it set over a session that is gone.
A server that drops the SFTP session and then withholds its connection close leaves the transport half-open -- this side's write half ended, and no `'close'` for ssh2-sftp-client's global listener to clear the property from -- so the operation on the wire cannot complete and rides the per-operation deadline to a terminal stall.
The trigger therefore reads the transport alongside the property: a session still set over a transport either half of which has ended is the loss it is, whatever the operation rejected with.
It is recovered exactly as a clean loss is -- one re-dial, one re-issue, counted in `reconnects` and its mid-exchange sub-count, and logged and charged on the terms its own row in the trigger table below states.
Reaching that re-dial means clearing the dead session first, which the recovery does by forcing the ended transport closed -- the mechanism the `connection_per_poll` release uses, with its own call-site resolution and none of its accounting, so a drop is never reported as an idle release.
Every way that forced close can fail (a relocated call site, a destroy that raises, a session that does not clear, a transport that does not close) logs a line naming what broke and pointing at the issues tracker to report the library incompatibility, then leaves the operation to fail with the loss it already had -- the outcome it had before recovery reached it at all.
The internals and the measurements are in [SFTP_STACK.md](SFTP_STACK.md#session-release-and-close).

**The two operation routes are torn a full event apart, and at the pinned versions both read as the clean loss they are.**
A raw-wrapper operation (`list`, `createExclusive`, which drive the `SFTPWrapper` directly) is failed by ssh2, which fails outstanding channel requests only from the socket's `'close'` handler -- the socket's `'end'` emits and cleans the protocol up but leaves them outstanding.
It does so after its own `emit('close')` has already run, by which point both ssh2-sftp-client listeners that emit reaches (the per-operation temporary `closeListener` and the constructor's global one) have cleared the `sftp` property; such an operation therefore reaches recovery with the whole sequence run.
One of ssh2-sftp-client's own high-level operations (`get`, `put`, `delete`, `rename`, `exists`) does not wait for any of that: its per-operation listeners settle the operation, and clear the same property, from the `Client`'s `'end'`, or from its `'error'` where the connection was reset, so it is treated as the clean loss it is a full event earlier, with the transport's `'close'` still owed.
Which side of the `'close'` an operation lands on is a property of the route rather than of the drop, and a route can still settle late -- the chunked `put`'s bounded source is a further hop, which can settle past the `'close'`.
A tear of a counted outstanding operation is the partner's doing or the terminal close's, never a boundary's, and this ordering determines how the loss is treated, never what a dial may safely follow.
The terminal "not a loss" readings -- the adapter's own stall deadline over a session and a transport both still live, and a stall on a cleared session whatever the transport reads -- stay reachable by both routes; what the idle boundary's own precondition closes is the boundary case, which rests on the ordering not at all.

**A cleared session can still leave a transport a re-dial must not be issued over.**
A dial issued while the `'close'` is owed is failed by ssh2-sftp-client's own connect-time listeners -- they fail a dial on any lifecycle event that reaches them mid-handshake -- while the handshake it started keeps running, unowned, at the server, whose later events fail the next dial in turn.
So the re-dial retires the transport whether or not the session property is still set: the same forced close as above, then a wait for the `'close'` to land, and only then the dial.
Nothing on the socket separates the two states -- a torn high-level operation rejects over a socket that already reads destroyed with both halves ended, which is what it reads once the whole sequence has run too -- so the reading comes from the `Client`'s own events, watched by listeners attached once per adapter: a `'close'` is owed from the connection's `'ready'` until it is delivered.
The `'end'` alone does not give that reading, because a reset connection emits none.
A `connection_per_poll` cycle's start, which has no operation to recover, closes a transport that still owes its `'close'` in the same way before it dials: a cleanup delete, which never re-dials, can leave one.
Where nothing is owed the retirement drives nothing and returns, so the raw-wrapper class pays no wait for it.
A transport that cannot be retired refuses the dial and leaves the operation the loss it already had, logging its own cause, on the same terms as the withheld-close paragraph above.
A `Client` that exposes no `on()` to watch leaves no reading to take at all, which the retirement treats as *cannot tell* rather than as *nothing owed* -- the flag's unwritten default is the same value a delivered sequence leaves, so the two are separated by whether the watch attached.
It logs a line for the lost reading, naming the call site and pointing at the issues tracker to report the library incompatibility, and retires the transport rather than dialing into a window it cannot see: a drop that would have recovered still recovers, at the cost of the forced close's bound on a transport whose `'close'` had already landed.
Where the same relocation took the forced close's own call sites with it there is nothing left to retire, and the dial is refused on the terms above.
The ordering assumption, the measurements behind it and their bound, and what a version bump must re-verify are in [SFTP_STACK.md](SFTP_STACK.md#session-release-and-close).

**Re-dial goes through `connect()`, never a bare `client.connect()`.**
The adapter retains the full original connect options (including the pinned host key and stored credentials) and re-invokes its own `connect()`, so the re-dial re-runs the entire post-connect sequence on the fresh wrapper.
It re-attaches the guarded fatal-`'error'` listener (a listener-free wrapper would turn the next malformed packet into a process crash - see the [crash-safety control](SFTP_CONNECTION.md#sftp-fatal-packet-crash-safety)), clears `fatalSftpError`, re-runs the enforcing fail-closed host-key verifier that rides the options, re-verifies the raw `sftp` methods, advances the heartbeat epoch, and re-applies `setNoDelay`/keepalive.
There is **no re-prompt**: the pinned fingerprint and credentials are reused.
A host-key mismatch on the re-dial is terminal through `connect()`'s own retry predicate, which reads the verdict the verifier gave in that dial and not the text of the rejection ([SFTP_CONNECTION.md](SFTP_CONNECTION.md#sftp-host-key-verification)).

**A host key refused partway through a run ends the run as one refused at its first connection does.**
The run exits 77 with the same message, the `sftp-host-key-changed` cause and that cause's next step, after one connection to the server that presented the key, and sends no sign-in on it where the key was refused at its first key exchange.
The rule is the same at a re-dial after a lost session, at a `connection_per_poll` cycle's start, and at a later key exchange on a connection already open, where the server can also present another key.

- **What decides it** is the answer of this side's own verifier, never an event or text from the server. The verifier answers asynchronously, and the connection can end first, so a failed dial or operation is classified only once every check begun on that connection has answered (`apps/cli/src/connection/sftpDialEnding.ts`). The answer belongs to that connection alone.
- **What is raised** is a `HostKeyRefusedError`. `@alcove/file-sync` builds it in one place (`installEnforcingVerifier` in `packages/file-sync/src/internal/sftpSession.ts`) and passes the adapter the function that returns it as `explainHostKeyRefusal`, on the connect options a re-dial keeps.
- **No connection follows it.** The adapter keeps the failure, and every later operation, a teardown's and the abort marker's included, gets it without a dial. Every operation the same connection had outstanding rejects with it too.
- **`@alcove/file-sync` and `@alcove/session` let it through.** The file-sync callers that retry or absorb a failed operation rethrow it (`fileSyncMessageLoop.ts`, `fileSyncRendezvous.ts`, `abortMarker.ts`), as they do a `UsageError`, and the key exchange does not report it as a partner not verified.
- **A run that had already failed ends on it too**, where the abort marker's write, or an operation before it, is what meets the changed key: the run exits 77 with this cause, and logs its first failure at error level ahead of it, after saying to confirm the key, with the next steps the run would have given for that failure, an online setup's step for what it saved among them (`runProtocol` in `apps/cli/src/protocol.ts`). The host-key error beneath, and the terminal event's `nextStep`, then give no such setup step. The run states its next steps only once the marker's write has ended, so none tells the operator to run again before the key is confirmed.
- **Any other run keeps its own outcome and is warned.** For a completed exchange, a run a signal stopped, and a failed run whose teardown is what meets the changed key, `runProtocol` reads the refusal once the connection is closed and logs one warning with the refused key's fingerprint, whatever the moment of the refusal. A stopped run that logs the refusal as the error in flight says once what to do about the key, there or in that warning. The adapter's `end()` waits for the checks begun on the connection, so a key refused with no operation after it is read too. A teardown that reaches its ceiling is not waited for past it, so a refusal after that is not stated. Nor is a refusal that ended the run, where a signal arrives while that failed run closes its connection; the terminal event holds its next step.

Held by `apps/cli/test/integration/sftpHostKeyChangeMidRun.test.ts`, in both session modes, by the connections and sign-ins the changed server received, and the run's ending by `apps/cli/test/unit/protocol.test.ts`.

**A failed sign-in ends the run, in either session mode.**
The re-dial makes no further attempt, whatever `max_reconnect_attempts` is, and the operation that needed it rejects with the cause a first connection has ([SFTP_CONNECTION.md](SFTP_CONNECTION.md#sftp-host-key-verification)): `sftp-sign-in-refused` where the server refused the sign-in, and `sftp-sign-in-unfinished` where the connection ended after the key exchange and before the sign-in had succeeded.
A re-dial lost before the key exchange completes, closed or reset, offered no credential and is tried again, as one failed attempt under `max_reconnect_attempts`.
At a `connection_per_poll` cycle's start it ends the exchange rather than skipping the cycle.
A poll every few seconds would otherwise offer a refused credential until the inactivity limit, which can lock the account.
Waiting for a changed password would gain nothing: the run reads its credential when it starts and offers that one on every re-dial, so a new password takes a new run.
A sign-in that this side's key cannot sign ends the run in the same way, with the signing error and no cause.
A read before the poll loop, of a partner's hello, ends the run at once on either cause, but repeats a failure that has no cause and after which the transport dials no more, such as that signing error, without a dial until the read's deadline.
The adapter keeps the failure, and every later operation that would dial, teardown's included, gets it without a dial; the abort marker is then not written.
Held by `apps/cli/test/integration/refusedSignIn.test.ts` and, against a real `sshd`, `apps/cli/test/integration/droppedSignIn.test.ts`.

### What each bound protects

**One recovery round per operation invocation.**
Re-dial once (that one `connect()` internally makes up to `max_reconnect_attempts` dial attempts), re-issue once; if the re-issued operation also hits a clean loss it rejects terminally rather than looping, with [the cause that names the server's limit](#the-switch-to-a-session-for-each-poll).
The whole operation-plus-re-dial is enclosed by `boundTransport`'s per-operation `inactivityTimeoutMs` budget in `@alcove/file-sync` (a `Promise.race`), so no bespoke total-time timer is added here.
That package's three tight teardown budgets - the terminal-frame drain and the connection's own final close, both specified in [FILE_SYNC_RUN.md](FILE_SYNC_RUN.md#phase-3----cleanup-and-close), plus the abort-marker write (`ABORT_MARKER_WRITE_BUDGET_MS`, ~5 s) - are `Promise.race` bounds of the same kind, so a re-dial during teardown cannot overrun them.
The close is the last of the three to run, and short enough to abandon that package's wait on a teardown re-dial still in flight; and `end()` latches a `closing` flag that suppresses any further re-dial once teardown has begun.

Every bound this adapter enforces, the scope each is applied over, and what it protects against.
A new bound appends a row.

| bound | value | scope | protects against |
| --- | --- | --- | --- |
| `max_reconnect_attempts` (dialing loop) | operator, default `DEFAULT_MAX_RECONNECT_ATTEMPTS` | one `connect()` | a server unreachable at dial time |
| failed sign-ins (refused, not finished by the server, a key this side cannot sign with, or a host key refused at a second key exchange before the sign-in succeeds) | 1 | the connection, its teardown included | an account locked by repeated sign-ins |
| refused host keys (at any key exchange of a run) | 1 | the connection, its teardown included | further connections to a server that has shown a key the pins do not allow |
| `max_reconnect_attempts` (cumulative mid-exchange) | the same number, a separate tally | the exchange, until the loss that reaches it | a held session lost again and again: that loss [switches the run to a session for each poll](#the-switch-to-a-session-for-each-poll), and at 0 the first loss ends the run |
| `SWITCHED_POLL_INTERVAL_BEFORE_KEY_EXCHANGE_MS`, `SWITCHED_POLL_INTERVAL_MS` | 20 s, 45 s; a quarter of `inactivityTimeoutMs` where that is less; the run's own interval where that is longer | two looks at the folder of a run that has switched | a server signed in to at every poll of a short interval, and a partner that takes this side for stopped |
| `TRANSITION_ACQUIRE_TIMEOUT_MS` | 10 s | one queued session-transition acquire | a transition parked behind another indefinitely |
| `CLIENT_CLOSE_TIMEOUT_MS` | 5 s | the idle release's `end()` wait, and the terminal close's | a partner that accepts the disconnect and withholds the close |
| `FORCED_CLOSE_TIMEOUT_MS` | 1 s | either forced destroy (its timer ref'd) | an ssh2 stack that stops settling on a destroyed socket |
| `SFTP_STALL_DEADLINE_MS` | 60 s | one operation | a server that withholds a reply |
| `DEFERRED_CLEANUP_DRAIN_TIMEOUT_MS` | 5 s | each cleanup-drain re-issue | a server accepting DELETE and withholding its callback at teardown |
| `MAX_DEFERRED_CLEANUP_DELETES` | 64 | the deferred-cleanup record | unbounded record growth (refuse, never evict) |
| `MAX_DEFERRED_CLEANUP_REISSUES` | 3 | one recording in that record | a permanently undeletable temp retried for the whole run |
| `SHARED_SSH2_CLIENT_MAX_EVENT_LISTENERS` | derived from the concurrency the adapter can reach | the one shared ssh2 `Client` | a spurious Node listener-leak warning under a wide fan |
| `inactivityTimeoutMs` (`@alcove/file-sync`) | operator | one operation including its recovery round; in `connection_per_poll` mode, also one unbroken run of failed cycle-start re-dials while a receive waits | a pathological instant-drop server; a server that stays unreachable |
| `SFTP_REDIAL_WARN_INTERVAL` | 10 | every repeating operator line this adapter emits | log flooding. A cadence, not a bound |

### What the accounting counts

**The accounting unit is one lost session, not one interrupted operation.**
A session is a generation: established by a dial, ended by exactly one recorded cause, and never replaced while it is still live.
A drop tears every operation the adapter has on the wire, so a concurrent fan of them -- a `send()` resuming from the protocol continuation alongside the poll cycle's own operations, or the rendezvous sweep in `@alcove/file-sync` fanning the rejecting `delete` out -- all enter recovery together over the one session they lost.
The transition queue serializes their re-dial requests: the first to reach the front finds that generation still live and charges it, the rest find it already ended and charge nothing, and the drop costs one handshake whichever of them dialed.
The charge is made by the transition that ends a generation and never by an operation arm that merely observes one gone.
The generations and their recorded causes are counted in `packages/file-sync/src/sftpSessionGenerations.ts`, which the adapter's ledger (`apps/cli/src/connection/sftpAdapterLedger.ts`) reads.
This side's own ends -- the `connection_per_poll` idle release, the connection's terminal close, a fatal SFTP protocol error -- are each charged where they happen, and a generation still live when a recovery re-dial reaches its critical section is one the partner took.
An accounting per arm would spend an operator's configured budget at N times the configured rate and report one survived drop as N; an accounting keyed to a high-water mark over the generations already charged would do the opposite and report two genuine losses of two sessions as one.

**The cumulative budget bounds sessions lost.**
It is read and spent in the same critical section that charges the loss, under the transition lock, so no further drop can land between the read and the charge.
What that means for an operator: a drop whose recovery re-dial fails spends its unit exactly as a recovered drop does.
The loss that reaches the budget puts the run in `connection_per_poll` mode ([The switch to a session for each poll](#the-switch-to-a-session-for-each-poll)), which spends none, so no later loss is charged to it.
Only a budget of zero is therefore ever found spent: the first loss raises a terminal `UsageError` in place of a dial, which says that the setting permits no reconnection and names two remedies, a higher budget and `connection_per_poll` (`midExchangeReconnectBudgetExhaustedError`, `apps/cli/src/connection/sftpAdapterWarnings.ts`).
The count is strictly cumulative and never resets on a successful operation, because a server enforcing a session-lifetime cap makes progress every cycle and a count that reset on progress would never reach the switch.
Measured against a partner dropping every session it opens: a fan of 40 concurrent deletes signed in once more, the arms draining the transition queue behind the one dial (`apps/cli/test/integration/concurrentOpDropRecovery.test.ts`, which holds it at a budget of one, in-process backend only).

**The recovery warning is paced, and the switch has a line of its own.**
The recovered-session line is paced by `SFTP_REDIAL_WARN_INTERVAL` above -- the first loss, then every tenth -- so a long exchange against a session-capping server does not flood the log.
While the run holds its session, the line states how many further drops `max_reconnect_attempts` allows before the run signs in for each look at the folder.
The re-dial at which it starts to do so logs the switch's line instead, whatever the cadence would have done.
`connection_per_poll`, exempt from the cap, quotes no budget in its own recovered-session line; the line names the inactivity limit instead, which ends a run of failed reconnections as the next paragraph states.

**A run of failed reconnections in `connection_per_poll` mode ends a waiting receive at the inactivity limit.**
A cycle-start re-dial that fails without being fatal skips its poll cycle.
While a receive waits, `@alcove/file-sync` ends the exchange at the first failure that comes `inactivityTimeoutMs` or more (one hour by default) after the later of the start of that wait and the first failure of an unbroken run.
With no receive waiting, this limit does not apply, and a re-dial that succeeds starts the count over.
A waiting send needs no such limit: its next listing re-dials, and a re-dial that fails ends the send with the lost-server account below.
The limit's error is a `transport` `ConnectionError` that says the server could not be reached, with a dial failure of that run as its cause: the latest one that has a marked failure cause, or the latest of all where none has one.
The wait for a partner that is still computing can be longer than the limit ([FILE_SYNC_RUN.md](FILE_SYNC_RUN.md#the-wait-through-a-partners-psi-step)), and the limit on failed reconnections does not lengthen with it.
A wait that is not longer runs out first, and ends the exchange with its own error.

**A recovery re-dial that cannot reach the server ends the run with the same account.**
In either session mode, the operation that needed the re-dial rejects with a `transport` `ConnectionError` in the limit's words: the server could not be reached for the time the re-dial's attempts took, in whole seconds rounded up, and what to check (`serverLostError` in `packages/file-sync/src/fileSyncMessageLoop.ts`).
It keeps the dial's rejection as its cause and holds no failure cause of its own, since that of a first connection names a server never reached ([SFTP_CONNECTION.md](SFTP_CONNECTION.md#sftp-host-key-verification)).
Any other failure of the re-dial, and any during a teardown, is reported as it stands.
Held by `apps/cli/test/unit/connection/sftpServerLost.test.ts`, and against a server that stops by `apps/cli/test/integration/sftpFailureCauses.test.ts`.

**A sibling arm behind a failed round is refused, not given the dial.**
One lost session is worth exactly one re-dial round however many operations the drop tore.
The budget does not refuse a sibling arm that arrives after the charging arm's re-dial round failed, in either session mode, so the adapter records which lost session the round was charged for and refuses any later arm over that same loss while no dial has landed since.
The refused arm fails with the loss it already had and dials nothing, so a fan of any width torn by one drop spends one round of dial attempts, and an operation issued after it does too.
A teardown's re-dial is exempt, as it is from the budget.
An adapter unit case drives a fan of four at a budget of three.

**Two exemptions keep that cap from cutting where it should not**, each for a measured reason the table's row cannot hold.
`connection_per_poll` is exempt in every phase because the rendezvous that precedes its loop holds one un-heartbeated session across its wait for the partner, so a server cap cuts it there on a wait long enough to outlive the cap.
The exemption is what lets the rendezvous survive such a drop (measured: the rendezvous re-dials as often as the cap cuts it and the exchange completes, where a held-session run that may lose no session ends at the first cut; `apps/cli/test/integration/ephemeralSessionExchange.test.ts` holds both against the in-process harness server).
A teardown re-dial - the authenticated abort-marker write and the terminal-frame drain, marked by `@alcove/file-sync`'s `beginTeardown()` signal at `close()` and at the marker write itself - is exempt so the fast-fail marker still lands when the run ended on a budget of zero.

Every trigger that ends a session, drives a re-dial, or concludes an idle boundary, and what each does to the operator-facing accounting.
A new trigger appends a row.
A release that raises records no outcome: the call-site resolution that cannot find the transport internals raises before classifying anything (no generation ends there), and a throw out of the driven close propagates after the entry classification but before the count, the transition's catch restoring the entry reading.
The boundary totals therefore cover every release that ran to its count -- the raise paths are the stated limit.

| trigger | ends a session | counted in `reconnects` | charged to the cumulative cap | logged | boundary recorded |
| --- | --- | --- | --- | --- | --- |
| partner drop tearing an operation, held-session mode | yes | yes | yes | paced | `notReleased` |
| partner drop that spends the last unit of the cap, held-session mode: the run switches to a session for each poll | yes | yes | yes, and none after it | once, as the switch | `notReleased` |
| partner drop tearing an operation, `connection_per_poll`, a run that has switched included | yes | yes | no (mode exemption) | paced | `notReleased` |
| withheld-close drop (session set over an ended transport) | yes | yes | mode-dependent, as above | paced | `notReleased` |
| partner drop absorbed at an idle boundary, nothing torn | yes | yes | no | paced | `releasedOverEndedTransport` |
| peer FIN observed at an idle boundary | yes | yes | no | paced | `notReleased` |
| session already cleared at idle-release entry | yes | yes | no | paced | `notReleased` |
| partner drop absorbed by the next cycle-start dial | yes | yes | no | paced | `notReleased`, on the dial's success |
| partner drop absorbed by a repeat `connect()`, on its first attempt or on a retry after a refusal over the live session | yes | yes | mode-dependent, as above, and capped like any other partner loss: at a cap of zero the dial is closed and the exchange fails | paced | `notReleased`, on the dial's success |
| deliberate idle release, then the next cycle's dial | yes | no | no | no | `deliberatelyReleased` |
| forced idle release (close withheld past the bound) | yes | as its entry classification above | as its entry classification above | paced | the entry classification, unchanged |
| teardown re-dial (abort marker / terminal drain) | yes | no | no (teardown exemption) | no | `notReleased`, on the dial's success |
| the connection's terminal close | yes | no | no | no | -- |
| a fatal SFTP protocol error | yes | no | no | no | -- |
| connect-time dialing retry past the first | no | yes | its own per-`connect()` loop | no | -- |
| idle release or cycle re-dial that declined its acquire | no | no | no | paced | unchanged |
| idle boundary held for an outstanding operation | no | no | no | no | unchanged |
| idle boundary over a generation already ended and charged | no | no | no | no | unchanged |
| idle release whose `end()` closed nothing (transport still writable after the wait) | no | no | no | unpaced | `notReleased` |
| forced destroy that did not clear the session | no | no | no | no (the release raises) | unchanged, recorded before the raise |

**Which rows a real server drives.**
Against the in-process harness server (`apps/cli/test/sftpServer/`, so none against a native `sshd`), the integration suites under `apps/cli/test/integration/` hold the counting and charging columns of these rows: a partner drop tearing an operation in either mode (`concurrentOpDropRecovery.test.ts`, `inflightDropRecovery.test.ts`), the withheld-close drop (`heldSessionWithheldClose.test.ts`), a partner drop absorbed at an idle boundary and the forced release over it (`ephemeralSessionExchange.test.ts`), the deliberate release and its next dial (`sftpConnection.test.ts`, `ephemeralSessionExchange.test.ts`), the declined acquire (`transitionWaitBound.test.ts`), and the boundary held for an outstanding operation (`concurrentOpDropRecovery.test.ts`).
`inflightDropRecovery.test.ts` also holds `reconnects` and `transportRetries` apart: a transient `RENAME` refusal moves only the retry count, and a recovered drop only the reconnect count.
The other rows -- a peer FIN or an already-cleared session at release entry, a drop absorbed by the cycle-start dial, a boundary over a generation already ended, the teardown re-dial's and terminal close's exemptions, a fatal protocol error, a connect-time dialing retry, and the two degraded release outcomes, which no server can produce from a pinned stack -- are held by the adapter's unit cases over stand-in clients (`apps/cli/test/unit/`), unverified against a real server in-container as of 2026-10-05.

The boundary column answers a question the counting does not: whether the session's absence is a release's doing.
An operation issued after a boundary reads it to decide between re-establishing through the cycle-start dial and being issued at a session that is gone; `deliberatelyReleased` and `releasedOverEndedTransport` both say a release took the session, and only the first says the release also ended it.
No reading that a release took the session may stand over a session that is still live, and a transition that raises leaves the reading it found.
So a release that ended nothing, and a dial that established a session and then failed its own post-connect verification (whose failure the cycle-start reconnect reports as a skipped cycle rather than a raise), both leave the next drop classifiable as the drop it is.
A forced release leaves the entry classification standing, because the forcing says how the boundary concluded rather than who ended the transport beneath it: a boundary forced over a drop the partner had already delivered is counted and logged as that drop, one forced over an ordinary release is counted nowhere, and the forced total spans both.
Which release outcome each reading comes from, and what session each leaves behind, are in [FILE_SYNC_RUN.md](FILE_SYNC_RUN.md#session-lifetime-across-an-idle-boundary).

### The switch to a session for each poll

A server that ends every session after a set time ends a held session again and again, as often as the run outlives that time.
A run that holds its session therefore lets it go between polls from the last session it may lose, in the CLI and in the web app, attended or scheduled.
The rule is `packages/file-sync/src/sftpSessionPerPoll.ts`, which both transports call, and what it turns on is the `connection_per_poll` mode as it stands, its exemption from the cap included.

**When it happens.**
The run switches as it charges the loss that brings its lost sessions to `max_reconnect_attempts`, before it dials for the next one.
The charge is made once for a session, so a drop that tears several operations counts once here too.

| `max_reconnect_attempts` | the run |
| --- | --- |
| 0 | never switches: its first lost session ends it |
| 1 | switches at its first lost session |
| 3, the default | switches at its third |
| any, with `connection_per_poll` set | has the mode from the start, keeps its own poll interval, and says nothing about it |

At 0 the close can still sign in once more for the write of the abort marker, where one is set, and for each listing of the folder, such as the one that waits for the partner to read the last file ([the exemption of a teardown](#what-each-bound-protects)).

The switch lasts for the rest of the run and is stored nowhere, so the next run holds its session again.
A re-dial that fails at the switch ends the run as it did before, and one that fails at a later poll follows the mode's rules.

**How often it looks at the folder.**
A switched run waits longer between two looks, so that it signs in less often.

| | interval | what it is held below |
| --- | --- | --- |
| until the key exchange is done | 20 s (`SWITCHED_POLL_INTERVAL_BEFORE_KEY_EXCHANGE_MS`) | the partner's wait on a lockless hello, which can be as short as 30 s; and the wait of a partner on an earlier release for each message of the key exchange, 30 s and twice its own interval. This release waits there to its inactivity limit |
| after it | 45 s (`SWITCHED_POLL_INTERVAL_MS`) | the 60 s or more a partner that closes waits for its last file to be read, and the 60 s one that clears an interrupted run waits for its stop message to be read |

- The run's own interval is used where it is longer.
- A quarter of the run's inactivity limit is used where it is shorter than the row, so that a short limit is not reached between two looks.
- The partner's `inactivity_timeout_ms` is not known to this side. At its default of one hour it is never reached by this interval; a partner that sets one near the interval can take this run for stopped.

The wait for the partner to arrive, before the poll loop, holds one session as the mode does, so a session that ends there is dialed for at the next look.

**What a server can draw from a switched run.**
A switched run signs in at most once for each look, and once more for each session the server ends.
A server that takes a sign-in and then starts no SFTP can draw more in place of each of these, as it can in the mode: up to `max_reconnect_attempts` + 1, one round of dials, at a look of the poll loop and at any re-dial after a lost session.
Where the session had been let go, an operation outside the poll loop, such as a send's own look at the folder, draws up to twice that from the CLI's adapter: one round before the operation, and one after it fails for want of a session. The run then ends.
The browser transport makes one round there.
An operation is repeated once at most, so a server that ends every session at once ends the run instead of drawing sign-ins without end.
A refused sign-in after the switch ends the run, and nothing dials again.
The host key is checked at every sign-in after the switch, before the credential is offered, and one the pins do not match ends the run in the same way.
A run that is closing can make a further round of dials over a session already dialed for in vain, one for each operation of its close, such as the write of the abort marker ([A sibling arm behind a failed round](#what-each-bound-protects)).

**A step that no session is long enough for.**
An operation cut off, repeated on the next session and cut off again is not tried a third time, by the transport or by a read or delete that tries other failures again (`endsRunAtOnce`, `packages/file-sync/src/sftpOperationRecovery.ts`): one that takes longer than the server's limit, such as a long transfer, fails however often it is repeated.
It rejects with an error holding the `sftp-sessions-cut-off` failure cause (`sessionLostAgainError`, in the same file), before the switch or after it, and with `connection_per_poll` set.
The repeat's own failure, with any reason the server gave for its disconnect, is that error's `cause`, and the command line prints it beneath.
Two kinds of failure of the repeat are returned as they are instead, because the callers act on their class: an [undetermined write](#re-issuing-an-operation) (`TransportWriteIndeterminateError`), which a send reports as a message that may have reached the partner, and a `UsageError`, such as a stall over an ended transport, which ends the run.
The message of the cause says that the server keeps ending the connection, its remedy is to ask whoever runs the server about its limit, and it names no setting, since none helps.

Either attempt of a `rename` cut off twice may have taken effect, and the partner may have read and removed the file.
Both transports reject it with the same error as any other operation, and what the run then says depends on the file:

- **A message.** The message loop's `send()` treats it as an undetermined write (`renameCutOffTwice`, in the same file). The run ends with the `message-write-unconfirmed` cause and its advice to start again in a clean directory, its sequence number is not used again, and the server's limit is stated only in the error beneath it. The same holds with [`write_without_renaming`](FILE_SYNC_RUN.md#writing-without-renaming) for a send cut off twice at its one write. Without that setting, a message cut off twice while its temporary file is written has not reached the partner, and the run ends with `sftp-sessions-cut-off`.
- **A hello, the `joining` sentinel, an acknowledgment, or a file that clears an interrupted run.** None has a sequence number to keep, and the run ends with `sftp-sessions-cut-off`.
- **The abort marker.** Its failed write is only logged.

**Which failed renames spend the message's sequence number.**
Only the server's or the folder's own answer, the `rename-refused` cause, leaves the number free (`renameOwnTemp`, `packages/file-sync/src/internal/fileSyncWrite.ts`).
It is free because nothing sends again after a failed send ([FILE_SYNC.md](FILE_SYNC.md), I6), and the exchange record counts the message all the same ([EXCHANGE_RECORD.md](EXCHANGE_RECORD.md#when-a-record-is-owed)).
After every other failure `send()` refuses every later message of the run.
Two of those failures are reported as `message-write-unconfirmed`: an undetermined write, and a `rename` cut off twice.
The others are reported as themselves:

- a stall, as where the server ends both sessions and holds their connections open;
- a `rename` cut off and not repeated, because `max_reconnect_attempts` is 0 or the re-dial failed.

A repeated `rename` the server answered with a status, its session then lost, is not one cut off twice.
Where [the rules below](#re-issuing-an-operation) do not make it an undetermined write, the transports differ:

- **The CLI's adapter** rejects with the error that names the limit, over the server's answer. The run ends with `sftp-sessions-cut-off`, and the sequence number is spent.
- **The browser transport** rejects with the server's answer. The run ends with `rename-refused`, and the sequence number stays free.

A saved exchange records `sftp-sessions-cut-off` as a failure kind of its own ([MANAGED_EXCHANGE_RUNS.md](MANAGED_EXCHANGE_RUNS.md#the-failure-kinds)).

**What is said at the switch.**
One line, once, when the dial it waited for has landed: on the command line at info level and as a `warning` event whose `source` is `sessionPerPoll` ([CLI_EVENTS.md](CLI_EVENTS.md#warning-sources)), which the console shows as information; in the web app [on the run's page](#what-the-page-shows).
Where that dial lands once the run is closing, nothing is said.

**Held by**: `packages/file-sync/test/sftpSessionPerPoll.test.ts` (the rule and the intervals); `packages/session/test/kexSwitchedPolling.test.ts` (a key exchange with one side looking every 20 s, in either role); `apps/cli/test/integration/sessionLimitSwitch.test.ts` (a run on a server that ends every session, with the partner late; the count of sign-ins; a refused sign-in and another host key after the switch; a file that no session is long enough for; sessions that end, and a sign-in refused, from the first hello read on; and a message whose rename is cut off twice, with the connections closed and with them held open, or cut off by a server then out of reach), in-process backend only; `packages/file-sync/test/fileSyncMessageLoop.test.ts` (which failed renames spend the sequence number, and a delete cut off twice); `packages/file-sync/test/fileSyncRendezvous.test.ts` and `packages/file-sync/test/abortMarkerSubsystem.test.ts` (the reads that end at once); the adapter's and the browser transport's unit cases.

### Re-issuing an operation

The re-issue rules of this section for `delete`, `rename`, exclusive create and `put` are functions of `packages/file-sync/src/sftpOperationRecovery.ts`, with no SFTP library in them, and the CLI's adapter and [the browser SFTP transport](#the-browser-sftp-transport) both call them.
`packages/file-sync/test/sftpOperationRecovery.test.ts` holds those functions; the adapter's own decisions, such as never re-issuing a one-shot stream and normalizing to `EEXIST`, are tested in `apps/cli/test/unit/connection/` (`ssh2SftpAdapter.test.ts`, `ssh2SftpAdapterRecovery.test.ts`).

**Per-operation idempotency, applied only on the re-issue.**
The relaxations below never touch the first attempt, so genuine lock-conflict and absence detection are unchanged.
`list`/`get`/`exists` re-issue verbatim, and so does a `put` to a protocol temp (`temp-<uuid>.tmp` or `temp-hello-<uuid>.tmp`): its `flags:"w"` truncate-overwrite is effect-idempotent, no reader acts on a temp, and its bounded source is rebuilt from the retained Buffer/chunk list; a one-shot stream source is never re-issued.
A `put` to any other name is a direct write, whose re-issue is below.
`delete` maps a source-absent re-issue (`SSH_FX_NO_SUCH_FILE`) to success, since a pre-drop delete that landed reports the source gone, and it first checks a file this side read, as "A repeated delete removes only the file that was read" below states.
`rename` treats a re-issue the server answers with any failure status as success when `exists(dest)` confirms the destination, taking a present destination as this party's own landed attempt.
Every rename destination is self-prefixed, but a name is a convention, not proof of who wrote the file.
A server, which can answer a first rename with success without performing it, gains nothing by planting a file there, nor does another writer of the directory that can replace files in it.
Where the directory lets only a file's owner remove it, a file another account has at the destination when a rename is re-issued is taken as this party's landed attempt.
The converse does not hold and is not relied on: an absent destination is not evidence the rename failed.
In delete mode the partner's consume-delete removes exactly this party's own self-prefixed write, so a rename that landed durably and was consumed inside the recovery window reports the state a rename that never landed reports -- source gone, destination absent, `SSH_FX_NO_SUCH_FILE` -- and no reading the adapter can take separates them (see "A write the transport cannot resolve" below).
`createExclusive` resolves its own normalized `EEXIST` on re-issue as success, reusing the existing code-11 / code-4-via-`exists()` normalization; the narrow rendezvous-phase "two winners" race this admits is documented on `reissueExclusiveCreate` (`packages/file-sync/src/sftpOperationRecovery.ts`) and verified benign (roles commit from hello-filename order before the lock, which only gates eager cleanup).

**A repeated delete removes only the file that was read.**
Where the files are deleted as they are read, a message's name holds only its writer's id and its size, so two messages in a row of one size have one name.
A delete that took effect, its reply lost, lets the partner write the next message under that name before this side is back, and deleting the name again would lose it: the run would then end at the gap in the sequence numbers.
So each transport holds the first 64 bytes (`FILE_HEAD_BYTES`) of the file it last read, or all of a shorter file; the sequence number is among them.
One file is enough: the message loop deletes a message before it reads the next file.
Once a delete of that file has failed, every later attempt at it (`attemptDelete`), the message loop's own second delete included, reads the same bytes of the file now under the name and goes by them (`reissueDelete`):

- **The same bytes, and as many of them:** the file is deleted.
- **Anything else,** such as the next message, or one still being written: the file stays, and the first delete counts as done.
- **No file:** the first delete counts as done.
- **The read fails:** the delete rejects with that failure, and nothing is deleted. A stall ends the run, except one over an ended transport, which the CLI's adapter takes for a lost session ([What is re-dialed, and what stays terminal](#what-is-re-dialed-and-what-stays-terminal)): it reconnects, within the limit on lost sessions, and the same delete checks a second time. After any other failure the message loop makes its one further attempt, which checks again, and then ends the run.
- **The check or the repeated delete is cut off too:** the operation rejects with [the cause that names the server's limit](#the-switch-to-a-session-for-each-poll), with no second reconnect of its own, and the message loop ends the run with no further attempt.

The read asks for those bytes alone, whatever the size of the file, in one attempt under the per-operation deadline (60 s), and it never connects again.
The bytes appear in no log line and no error.
A file this side never read, or not last, is deleted again without a check: the files `--sweep-exchange-files` removes, this party's own files, and all but the one last read where one drop cuts off several deletes.

A limit: the check and the delete are two requests, and SFTP has no conditional delete.
Where the server carries out an earlier delete after the check, before the repeated delete or after it, the partner's next message under that name can still be lost, and the run then ends at the gap in the sequence numbers.
`apps/cli/test/integration/repeatedDelete.test.ts` holds the rule on the command line against the in-process server and a native `sshd`, and `apps/web/test/unit/psi/browserSsh/browserSftpReconnect.test.ts` in the browser transport.

**A write the transport cannot resolve is rejected as undetermined, never as a determined non-delivery.**
The recovery above can leave a write unresolved.
A `rename` torn after its filesystem work landed at the server but before its reply was written is a durable write the sender never learned of.
If the partner consumes it inside the sender's recovery window -- in delete mode, the consume-delete of a message is the partner's normal receipt path -- the re-issue then reports `SSH_FX_NO_SUCH_FILE` over an absent destination, which is exactly what a write that never landed reports.
A source still on the server is the one signal that does separate them, and the adapter probes for it: a re-issue whose source survived is a write that never landed, classified determinately.
Once the source is gone the two converge, and measurement found no adapter-observable signal that separates them there.
The torn first attempt's error text and code are identical either way, the re-issue's SFTP status is `SSH_FX_NO_SUCH_FILE` in both, `exists(destination)` is false in both, and the consumption leaves no durable trace in delete mode (after the remove the receiver writes nothing).
Probing earlier within recovery does not help either, since the replacement session's first operation is a full SSH handshake behind the consumption, and the adapter's own knowledge that a drop occurred with a rename in flight identifies the class, not the outcome.
The runs behind that reach the source-absent state by the landed-and-consumed route; a never-landed write whose source some third party then removed is the same state by another route, and is not staged.
Separating them would take a durable artifact created by the write or by the consumption -- a change to the write shape or the protocol, not to this recovery.
So the adapter rejects that state with a distinct error type (`TransportWriteIndeterminateError`) with the re-issue's own error as its `cause`, rather than resolving it (which would report a message that never landed as sent) or propagating the raw `SSH_FX_NO_SUCH_FILE` (which states a non-delivery it cannot know).
A re-issue that loses its session too leaves the same doubt: the adapter rejects it with the error that names the server's limit, and `send()` treats that as it treats this type ([A step that no session is long enough for](#the-switch-to-a-session-for-each-poll)).
A re-issue answered with any other status, such as a refused permission, goes by the same two checks, since the first attempt may have put the file there whatever the server says of the second.
So it is rejected as that type where the destination check is unanswered, and where the destination is absent and the source is not seen on the server.
The code-4 generic failure differs in one case, a destination seen absent, which is below.
Every neighbouring state is unchanged: a confirmed destination resolves, and a re-issue failing with the source still on the server propagates its own error.
The code-4 generic failure over a destination seen absent, the server's answer that the rename did not take effect, propagates unchanged, with no check of the source.
A server reporting a missing rename source as code 4 rather than `SSH_FX_NO_SUCH_FILE` would therefore be classified determinate where the destination is seen absent; the pinned stack does not (see [SFTP_STACK.md](SFTP_STACK.md#wrapper-listeners-and-numeric-constants)).
A failure of the re-issue that is not a status from the server propagates with no check at all.
The rejection is caller-neutral by design: `rename` is shared machinery, and the writes that reach it -- a message, an ack, a hello or `joining` sentinel, the `joining` -> `hello` rename, the files that clear an interrupted run, and the abort marker -- share no recovery.
So its message names the *file* rather than a message, prescribes no next step, and is not marked with `markStatesItsOwnNextStep`; a caller whose recovery is established restates it as its own marked error holding this one as the `cause`.
The consumer-side consequence is in [FILE_SYNC.md](FILE_SYNC.md) (I8): the sequence number such a write spent is not reusable, the next `send()` is refused rather than writing a second message under a sequence number the peer may already have delivered one under (so is one after [any other rename the server did not answer](#the-switch-to-a-session-for-each-poll)), and `send()` is the one caller that does restate this rejection with a remedy.
A party [writing without renaming](FILE_SYNC_RUN.md#writing-without-renaming) issues no `rename`, so neither arm above runs for it: each write is a `put` to the final name, and a reply lost to a drop is resolved by probing that destination, never by re-issuing the `put` blind.
A destination present at the source's full byte length is the write landed, and the `put` resolves without a re-issue.
A destination present but shorter is a `put` that stopped short, on which no reader has acted (a message reader waits for the byte count its name declares, the hello reader retries a short read, an ack is zero-length, and the sentinel is matched by name and never read), so the truncate-overwrite `put` is re-issued once.
A destination absent, longer than the source, or that the probe could not read is rejected as `TransportWriteIndeterminateError`: in delete mode the partner may already have consumed it, and nothing the adapter can read separates that from a `put` that never landed.
A message whose `put` rejects spends its sequence number the same way.
A first attempt a server refuses with `SSH_FX_NO_SUCH_FILE`, which is how a server that does not allow renames answers, is not a re-issue: it propagates as itself, and `@alcove/file-sync` restates it naming that option.

### Operations concurrent with a re-dial or a release

**Issuance is not serial, and the re-dial does not rest on its being so.**
Within one operation the first attempt's promise has settled before its recovery catch fires the re-dial -- that catch is where it settled.
Other operations are not serialized against it, though: a `send()` resuming from the protocol continuation issues its operations alongside the poll cycle's own, so a second adapter operation can be unsettled while a re-dial runs.
The re-dial neither waits for one nor is made unsound by one, and the measurement says where such an operation goes rather than only that it is harmless.
The retirement that precedes the dial waits out -- and against a withholding partner drives itself -- the transport close that tears it, so it is settled ahead of the dial with a drop-shaped rejection of its own and re-issued through its own recovery round, rather than left to ride the per-operation liveness deadline.
Where a route settles later than that -- the chunked `put`'s bounded source -- it is fenced instead: it was issued against the session being torn down, and the heartbeat epoch that `connect()`'s re-arm advances is what keeps its late settlement off the fresh session's in-flight count.
That is measured against a real partner, driven for a raw-wrapper `list` alongside a high-level `get` in both issue orders, for a forty-way `Promise.allSettled` `delete` fan-out (the rendezvous orphan sweep's shape), for the never-reject `Promise.all` `safeDelete` fan-out beside it, and for a keepalive parked on the wire under both partner classes; `apps/cli/test/integration/concurrentOpDropRecovery.test.ts` holds each of those shapes against the in-process harness server.
Three shapes are stated limits rather than covered ones.
The `safeDelete` fan-out never reaches this window at all, sitting outside the recovery chokepoint by its never-reject contract, and what covers a cleanup delete that did not take effect is the record the adapter keeps for it (below).
A partner that drops the SFTP session while withholding its connection close produces no tear to settle anything, so both operations ride to the first deadline that expires and the forced close that follows settles the rest, which is the withheld-close path above rather than this one.
And `@alcove/file-sync`'s own `send()`-alongside-`poll()` interleaving, driven across a sweep of cut points, put two operations on the wire at the tear in only some of them and reached this window in none, so what the shapes above measure is the adapter's behavior under such concurrency and not a demonstration that the poll loop produces it at a drop.
The numbers, the cut positions, and the pairs the runs did not reach are in [SFTP_STACK.md](SFTP_STACK.md#keepalive-concurrent-operations-and-the-put-stream).

A second concurrency is `@alcove/file-sync`'s per-operation `inactivityTimeoutMs` budget (a `Promise.race` in `boundTransport`), which can reject a stalled operation to the caller while the adapter operation keeps running, so an abandoned operation may still be inside its re-dial's `connect()` when the aborting caller reaches `close()` -> `end()`.
Both share the one `Ssh2SftpClient`, and a fresh handshake must never overlap `end()`'s `client.end()`.
Two guards close that.
(1) Both take the adapter's session-transition lock (below), so `end()` runs behind the re-dial rather than under it; the post-re-dial `closing` check then reports the original loss rather than re-issuing into a closing adapter, and teardown's own place in the queue is what ends whatever session that re-dial established, so none outlives the close.
That wait takes whatever bounds the dial itself (`connect()` has its own retry budget and each attempt its `readyTimeout`), and above it `end()` inherits the ceiling of whoever called it, which for a teardown is `@alcove/file-sync`'s teardown budget.
(2) The re-dial stops the heartbeat before calling `connect()`, so the dropped session's still-armed keepalive timer -- which a clean drop, unlike a fatal error, does not stop -- cannot post a `realPath` on the client mid-handshake; `connect()` re-arms a fresh heartbeat at the end of its sequence.

**The `connection_per_poll` idle boundary is a third such concurrency, and is serialized the same way.**
Its release drives the ssh2 `Client`'s `end()` and awaits the `'close'`, and it is that `'close'` -- not the `end()` -- that clears ssh2-sftp-client's `sftp` property.
Between the two the session can still read live, over a transport that `end()` has already ended, so an operation rejecting in that window rejects against a session that reads live and is not -- the transport reading above resolves that as the loss it is, while the boundary the release recorded is what decides the accounting.
After the window it rejects against a cleared one, which without further information is treated as a server drop.
An operation reaching the transport at a boundary is driven by the protocol continuation, not by the poll cycle, so it can land on either side of it.
The release does not leave the end of that window to the partner: a server that accepts the disconnect and never closes the connection leaves the transport ended with the session still reading live, so past its bound the release destroys the socket itself and the resulting `'close'` clears the session (the internals and the measurements are in [SFTP_STACK.md](SFTP_STACK.md#session-release-and-close)).
The window spans that forced close, and the release holds the transition lock across it, so an operation arriving inside it is serialized on exactly the terms below rather than being admitted by a session that can no longer answer.

An operation issued once the release is running is held off both readings at the adapter's recovery chokepoint -- the entry point of the recovery-wrapped operations, which is all of them but the never-reject cleanup delete (covered instead by the record below) and a `put` whose source cannot be re-issued.
With a release in flight, or a boundary still standing that says a release took the session, the operation re-establishes the session before its first attempt, queued behind the release so it runs on the far side of the close rather than racing it.
The precondition is adapter-owned rather than spread across the calling sites in `@alcove/file-sync`, because the release that opens the window is adapter-owned; a per-call-site precondition would be an invariant held by discipline, which any future operation issued outside the poll cycle would silently break.
The re-establishment is best-effort: a dial failure there resolves rather than rejecting, because the gate is a precondition and not the operation -- the attempt that follows is what decides the outcome, and its own recovery round reports a transient failure with the real error.
A host-key rejection still fails the operation closed one step later through the recovery path's own `connect()`.
Both readings are written from inside the release's own transition -- the in-flight reading when it reaches the front of the queue, the boundary just before it drives the close -- so "running" is the operative moment, not the call to `releaseForIdle()`.
An operation issued while that release is still queued behind another transition reads neither and is issued against the session that is still live.
It is on the wire by the time the release enters, and the outstanding-operation precondition below is what covers it.

**A recovery re-dial and a release are serialized against each other wherever the two meet.**
The re-dial queues behind the release on the transition lock, so neither a teardown nor a handshake overlaps the release's own close.
A handshake started inside that window resets ssh2-sftp-client's event flags and installs its own temporary listeners, so the release's stale `'close'` would land on the fresh handshake and reject it, charging the exchange a re-dial retry (or, at `max_reconnect_attempts=0`, a terminal failure) for a session the adapter closed on purpose.
Where they meet is the boundary held for the arm's own outstanding operation (below), a boundary reached anywhere inside the arm being held rather than closed: the release enters ahead of the arm and closes, and the arm's re-dial then parks on the lock with that release's `'close'` still owed.
The unit case drives exactly that meeting, and measures both halves of it -- the dial not taken while the release holds, and the operation resolving on the session dialed once it lets go.
The release queues behind an in-flight dial for the mirror reason: a dial that lands after the boundary would hold its session across the whole idle gap.

### The outstanding-operation hold on an idle boundary

**An operation the adapter has issued and not settled holds the boundary: no release closes over a counted one.**
No gate at operation entry can cover an operation already on the wire, so the precondition is the release's own.
The adapter counts the server-driven operations issued and not yet settled at the single entry point every one of them passes through, which opens one span per operation from where it is issued to where it finally settles, a recovery arm included.
That span includes the two the recovery chokepoint does not reach, and excludes three round trips issued outside it (the heartbeat's keepalive, the best-effort handle close a listing fires once it has settled, and the cleanup drain's re-issue below).
The release reads it once, inside its own transition, with the queue held and nothing yet driven.
A non-zero reading returns without closing: the session stays up for the operation it was issued against, and the first boundary past that operation's settlement releases as usual.
The count is the adapter's own rather than the SFTP heartbeat's, which the release itself stops as its first statement and which this mode never arms.
It is a hold and not a drain -- the release does not await the operation -- so nothing gains a wait: the release's own bounds stand unchanged, a teardown queued behind it cannot be parked past them, and the drained-boundary path still drives the ssh2 `end()` synchronously with the call.
The precondition applies to the idle release and to no other transition: a teardown closes over whatever is outstanding by design, and a recovery re-dial that waited would park behind the very class of operation that drove it.
A held boundary is ordinary rather than anomalous -- a concurrent `send()` straddling a boundary produces it -- so no occurrence is warned, and it is in particular not a declined release, which reports a transition that did not complete within the release's wait.

**What a held boundary costs, and what the run reports.**
It costs the mode one idle gap per boundary the operation straddles, and the run's total is accounted rather than left silent.
Two adapter counters cover it: `heldBoundaryCount` (every boundary a release holds) and `heldBoundaryStretchCount` (the unbroken stretches those boundaries fall in, a stretch opening at a held boundary with none open and closing when the outstanding count next reaches zero).
Both are reported together as one end-of-run operator line at default verbosity, the stretch sub-count only where it is strictly below the boundary count.
Both stay out of the reconnect total and out of the machine `metrics` event, because nothing was closed and so nothing was lost.
What the stretch measure separates is one unbounded transfer holding twenty boundaries (20 boundaries, 1 stretch) from twenty straddling `send()`s that each settle between boundaries (20 and 20) -- the first says the mode has stopped delivering per-cycle sessions for the rest of the run, the second that it is working.
Its stated limit is that it measures unbroken hold and not operations: operations that overlap continuously, never letting the outstanding count reach zero, read as one stretch however many of them there were.

**The exclusion set is a check rather than a claim.**
Two sibling analyses parse the adapter with the TypeScript compiler API over one shared definition of a request-issuing call site (`scripts/lib/sftpAdapterSites.mjs`, so the two cannot come to cover different sets).
`scripts/sftp-tracked-round-trips.test.mjs` fails on any site the per-attempt bracket does not cover and its three allowances do not name.
`scripts/sftp-operation-spans.test.mjs` fails on any site no outstanding span encloses and its two allowances do not name, so a data-plane entry added later that reaches the client without the entry point above it fails there rather than passing unnoticed.
Their common reach is what they can follow syntactically: a call written as a property access (`receiver.member(...)`)
on the client, on the raw `SFTPWrapper`, or on a local aliasing either, with coverage traced through the adapter's promise plumbing and its spans through the private single-attempt methods a `runOperation` body calls.
Each header states that reach exactly, and with it where its analysis falls short of a proof.
A callee or a receiver written outside the reach is not decided at all, and a best-effort call that merely names a settler is credited with the bracket.
And the span analysis decides lexical enclosure rather than enclosure in time.
That is why the listing's post-settle handle close -- outside the span in time, inside the body that issues it -- is named by the bracket's allowances and not by the span's, and why the converse direction, the per-attempt layer being reachable only through the entry point, is not decided either.

**What the count is, and what bounds the hold.**
Issued-and-unsettled is not the set that is on the wire, and departs from it in both directions.
An adapter bound that expires settles the operation on this side while the library request it raced is still outstanding at the server -- every one of these bounds is a race that abandons rather than a cancellation -- so the count returns to zero and the next boundary closes over that request.
Symmetrically, an operation the server never answers is never settled from this side at all: `@alcove/file-sync`'s whole-exchange budget is the same kind of race, so the operation the adapter counted stays counted.
The hold therefore lasts exactly as long as the operation is unsettled, and the bound on that is the operation's own: the per-operation deadline where it has one, and nothing where it does not.
Two shapes have none -- a `put` from a string or stream source, which has no per-operation bound at all, and a progress-reset window (the chunked `put`'s idle window, the capped `get`'s sink) that a server trickling acknowledgement re-arms rather than trips -- and a session held for one of those stays held for the rest of the exchange.
Both directions are pinned by adapter unit tests, so a change to either fails a check rather than silently contradicting this paragraph.
A third departure is the recovery arm, which the same span covers rather than a second one nested inside it.
The span opens where the operation is issued and closes when it finally settles, so the first attempt, the re-dial, the re-issue and (for `rename()`) the destination probe that confirms a landed pre-drop rename all fall within one span, while the per-attempt heartbeat brackets open and close inside it.
There is therefore no point in an operation's life at which the count reads it settled while it is not.
Each of the two boundaries that would cost a landed write is covered by construction rather than by placement: between the re-issued attempt's rejection and the probe it drives, where a boundary would tear the probe and an unanswered probe confirms nothing, so a rename that did land would be reported as the undetermined outcome above.
And between the re-dial and the re-issue, where a boundary would close the very session the re-dial established and the re-issue would reject with a dead-session error that no per-operation resolver reads at all.
Both are pinned by adapter unit tests that sweep a boundary across the whole arm rather than placing it at one named point, since with one span there is no reading of the count that names either boundary.

**The heartbeat's activity accounting stays at the per-attempt bracket rather than moving to the span.**
It answers a different question -- whether a round trip is on the wire, which across a recovery arm none of this operation's is -- and widening it to the span would leave the re-issue unmarked.
The arm's own re-dial re-arms the heartbeat from scratch and zeroes whatever in-flight count preceded it, so a keepalive could then be posted alongside the very round trip the bracket exists to keep one away from.
`connection_per_poll` arms no heartbeat at all, so the question does not arise in the mode the outstanding count serves.

### The deferred cleanup-delete record

**A cleanup delete of this party's own in-flight temp file, issued into the idle gap, is recorded and re-issued.**
The never-reject cleanup delete is the one operation that reaches no gate at all: its contract puts it outside the recovery chokepoint, so a delete issued with a release in flight, or with a boundary standing that says a release took the session, reaches no session and removes nothing.
It resolves all the same, so its caller in `@alcove/file-sync` cannot tell that from a delete that landed.
Only the adapter can, which is why the adapter keeps the record, on exactly the terms the recovery chokepoint's precondition states: a check at each call site would be an invariant held by discipline.
The record itself is `packages/file-sync/src/sftpDeferredCleanup.ts`, which the [browser SFTP transport](#letting-the-session-go-between-polls) keeps too.
What it costs otherwise is a file no later mechanism in the run sweeps -- the in-flight `temp-<uuid>.tmp` a failed `send()` removes from its own catch, which is tracked in no responsible-file set and so never reaches `cleanup()` (see [FILE_SYNC.md](FILE_SYNC.md)).
The path is recorded on two readings, either sufficient on its own: the release readings the gate above takes, read before the delete is issued, and the delete's own rejection, which additionally covers a cleanup that failed for a reason of its own.
It is re-issued at the tail of each re-establishment (`ensureConnected`), with the session-transition lock released -- the one call site that covers both the cycle-start re-dial and the re-establishment `close()` drives ahead of the terminal-frame drain.
A re-issue that fails is offered back to the record -- so a server briefly unreachable at one boundary is swept at the next -- against a bounded per-recording budget rather than for the life of the run, and on the same cap the first record ran.
It is not retain-gated and must not become so: a `temp-*.tmp` is a failed in-flight write and never transcript, so a retain-mode run leaves none behind either.

**Only the protocol's own in-flight temp shapes -- `temp-<uuidv4()>.tmp` and the hello write's `temp-hello-<uuidv4()>.tmp` -- are admitted to the record, and that is what makes deferral sound.**
`safeDelete` is a general transport method: `@alcove/file-sync` calls it with the shared rendezvous lock path, and with names read back from a listing of the directory the peer writes into.
A record is keyed on a path and re-issued at an arbitrary later point, so admitting one of those would let a transiently-failed delete remove whatever has since come to occupy that name -- a fresh authenticated abort marker the peer wrote in the interim, say, turning a fast `PeerAbortError` into a wait to the peer-inactivity ceiling.
Both temp shapes have a per-file v4 UUID, so the path a re-issue reaches is the file it was issued for or nothing at all.
The recognizer is `@alcove/file-sync`'s own (`isProtocolTempName`, which spans both shapes), not a copy in the transport, so the two cannot drift; the basename is what decides.
(The entry sweep applies a narrower predicate -- it excludes the hello shape, which may belong to a concurrently starting peer; see [FILE_SYNC.md](FILE_SYNC.md).
So the only hello temp that ever reaches this record is one this party wrote itself, from the write's own failure path, never a name read back from a listing.)
Every other path `safeDelete` is handed keeps the plain best-effort behavior -- issued once, never recorded -- which is also what bounds what an adversary can do to the record: the only names that consume it are protocol temps.

**Each re-issue has a teardown-scale deadline, and that is what bounds the whole drain.**
The re-issues go out concurrently, and each is held to **5 s** in place of the 60 s per-operation deadline every other round trip has, so the drain costs one such wait rather than one per record and needs no ceiling of its own above them.
The value is teardown-scale because of where the drain's wait lands: `@alcove/file-sync` forwards `ensureConnected` unwrapped and `close()` awaits it with no budget above, and the recovery gate's first attempt after an idle gap waits behind it too.
Without it a server that accepts delete requests and withholds their callbacks would add a whole per-operation deadline (60 s) to every close -- an order of magnitude above the teardown bounds beneath it.
Cutting a re-issue short there loses nothing real: against such a server the delete was not going to take effect, and the expiry is a rejection like any other, so the path is offered back to the record on the terms below.
The drain resolves rather than rejecting, and its result is fenced out of `ensureConnected`'s: `@alcove/file-sync`'s poll loop treats an `ensureConnected` rejection as a terminal dial error, so a best-effort cleanup sweep must not be able to end an exchange.
The dial's rejection is not fenced -- a host-key verification failure still fails the exchange closed through this same method.

**The re-issue is the one unsettled round trip an idle release may tear, and is left uncounted.**
Of the round trips this mode leaves the adapter waiting on, every one but the drain's re-issue passes through the outstanding-operation bracket whose count is the idle release's precondition -- the heartbeat's keepalive is unbracketed as well, and this mode arms no heartbeat -- and that exclusion is what preserves the mode's own guarantee.
The third unbracketed round trip is not this case: the best-effort handle close a listing fires once the listing has already settled, which a boundary falling there tears too, at the cost a withheld close callback has anyway -- a handle leaked until session teardown, which under `connection_per_poll` is that boundary.
Already-settled work needs nothing from the release's guarantee; the re-issue is the round trip for which that guarantee had to be reasoned about at all.
Counted, a re-issue against a server that accepts DELETE and withholds its callback would hold every idle boundary for its whole bound -- and a boundary that closes nothing leaves the session live, so the next re-establishment finds one, re-runs the drain and regenerates the operation, `connection_per_poll` silently reverting to a held session for the rest of the run.
That needs no failed write to reach: the entry sweep hands every listed `temp-<uuidv4()>.tmp` from a server-supplied listing to the cleanup delete.
Two properties make the tear sound.
The record survives it -- the torn delete rejects, which offers the path back to the record -- so the release defers the work rather than losing it, which is the very thing the record exists to do.
And a torn DELETE of this party's own temp leaves no state its re-issue can misread: the server either performed the unlink or did not, and the re-issue reads the first as the success it is (`notFoundOK`).
The bracket's other duty does not reach it either -- the record and the drain exist only in `connection_per_poll`, which arms no heartbeat.

**What bounds the record: a cap on entries, and a re-issue budget per recording.**
The record is capped at `MAX_DEFERRED_CLEANUP_DELETES` (**64**), and overflow refuses the new record rather than evicting an older one: refusing degrades the overflowing cleanup to exactly the behavior it had before the record existed, while evicting would turn a cleanup this adapter had already promised to re-issue into a silent loss.
Each recorded path additionally has a budget of `MAX_DEFERRED_CLEANUP_REISSUES` (**3**) re-issues: a re-issue that fails records the path again with one fewer, and a spent budget gives up on that recording.
Without it the only thing that ever clears a record is a delete this side saw succeed, so a delete that can NEVER succeed -- a peer-owned temp under a sticky-bit directory, which the entry sweep still attempts -- is retried at every re-establishment for the life of the exchange.
With the record full that is a whole record's worth of extra DELETE round trips per poll cycle against the partner's server.
A spent budget degrades that cleanup to the pre-record behavior exactly as overflow does, and is logged at debug for the same reason.
Re-recording a failed re-issue runs through the same capped, shape-narrowed path a first record does, so a re-record made while the record is full is refused like any other.
What the drain guarantees is that a path it could not perform is offered back, not that it is always kept -- refuse-not-evict applies to a re-issue's own path as much as to a newcomer's.

**What the budget is a bound on, and the amplification that leaves.**
It is per recording and not per path per connection: giving up ends that recording and remembers nothing about the path, so a path that reaches the cleanup delete again is recorded afresh with the whole budget, by either route into the record.
A path re-recorded while its own re-issue is still in flight likewise keeps the budget the re-record wrote, the record leaving an entry that already stands untouched rather than applying the failing re-issue's decrement to it.
What that costs a run turns on which call site offers the path, and for the case above -- a temp this party can never delete -- only one does.
`@alcove/file-sync` sweeps orphaned temps in the rendezvous entry scan, which runs once per exchange rather than once per poll cycle, and the poll loop tolerates a protocol temp without ever sweeping one.
Such a temp is therefore recorded once and costs that sweep's own attempt plus `MAX_DEFERRED_CLEANUP_REISSUES` re-issues spread over the re-establishments that follow -- a few round trips for the whole run (`apps/cli/test/integration/ephemeralSessionExchange.test.ts` holds that count against a server whose own `unlink` refuses, over seven poll cycles).
The per-cycle reading is what a caller re-offering the same path every cycle would pay, each re-offer being a fresh recording; no call site does that today, and this is the assumption to re-check before one is added.
The amplification is bounded either way: a drain issues one re-issue per recording, and the cap above bounds how many recordings stand at once, so what a re-establishment can cost is one bounded sweep of the record.
Remembering a given-up path -- a tombstone that would make the budget per path per connection -- is not done, because it would consume a cap slot, which is how a peer would crowd the send path's own cleanups out of the record.
What the budget does not cover is the mode's per-cycle session: what keeps an idle release from being pinned off is the re-issue's exclusion from the outstanding-operation bracket, and the budget does not stand in for that exclusion.
Counted, a re-issue holds the boundary of every cycle its budget reaches, measured against a server that accepts DELETE and withholds its callback as four handshakes over seven poll cycles where the uncounted re-issue delivers seven.
The same suite holds the seven, and no held boundary, against that server; the four is the reading of a re-issue counted in the bracket, which no shipped build does, so it stays unverified in-container as of 2026-10-05.

**The five states that drain nothing, and two stated limits.**
The refusals above are logged at debug rather than warned -- they fire only where a drain has repeatedly failed to reach the server, which the operations that needed that server already report.
The drain does nothing in five states, each for its own reason:

- the default held-session mode, which keeps no record and issues no drain at all;
- a fatal SFTP protocol error, where a request posted to the destroyed wrapper never calls back -- the very thing the cleanup delete's own short-circuit refuses to do -- so a cleanup recorded before that error is not reintroduced at teardown after it;
- a latched teardown, where `end()` is already closing the client;
- no live session, the record keeping for the next re-establishment;
- an empty record, the mode's healthy path, which costs no round trip.

Two limits are stated rather than closed.
The first is the run: a record left when no further re-establishment happens is never re-issued, so the guarantee is that a cleanup deferred across an idle boundary is performed later in the same run, not that the adapter eventually reconciles the directory.
The second is the cap, whose bite the re-issue budget bounds rather than leaving to stand for the run.
A directory holding many protocol temps this party cannot delete -- peer-owned files under a sticky-bit directory, which the entry sweep still attempts and whose number is therefore peer-influenced -- can fill the record before the send path needs it, and a send-path cleanup offered while the record stands full is refused.
Such a fill clears itself, because the drain clears the record before issuing, each failed re-issue re-records at one below the budget it ran with, and a spent budget is given up on rather than recorded again.
A fill made entirely of undeletable temps survives the `MAX_DEFERRED_CLEANUP_REISSUES - 1` re-establishments that follow it, standing full again at the end of each, and is gone by the end of the `MAX_DEFERRED_CLEANUP_REISSUES`th, which admits the send path again.
Measured at the cap against a server whose own `unlink` refuses for real: the record stands full and refuses a send-path cleanup after each of the first two drains, and is empty and admits one after the third and after every drain past it (`apps/cli/test/integration/ephemeralSessionExchange.test.ts`, at `MAX_DEFERRED_CLEANUP_DELETES` temps under a directory the served user may not write).
What a refusal inside that window costs is exactly the pre-record behavior -- that cleanup is issued once, never re-issued, and its temp survives the run, which the first limit already excludes from the guarantee -- and it is that degradation, rather than any claim about how hard a peer-influenced fill is to produce, that the cap is accepted on.

### The session-transition lock

**Every session transition runs under one FIFO lock the adapter owns, teardown included.**
The five -- the first dial, the cycle-start reconnect, the recovery re-dial, the idle-boundary release, and `end()` -- acquire it through one helper, taking their queue slot synchronously at the call, so they run in the order they were requested in and a microtask inserted anywhere on a transition path cannot reorder them.
The helper is where the teardown latch gates a queued transition, once per transition; the adapter reads the latch at a few other places too (before a re-dial, a retry, a peer-identification diagnosis, or a deferred cleanup), and each such read only stops that work once teardown has begun.
`end()` sets it synchronously before enqueuing, so a transition queued behind teardown does not run its body (it returns its caller's stated "nothing to do" value, or refuses a re-open) while one already running is waited out by teardown's own position in the queue.
`end()` therefore has no privileged entry and pre-empts nothing.
Without that ordering a handshake would run alongside `end()`'s `client.end()` and, because ssh2-sftp-client's `end()` short-circuits on a cleared session, that `end()` would resolve without ending the ssh2 `Client` at all -- `close()` returning over a ref'd socket.
The mechanisms driven past the public API -- ssh2-sftp-client's `connect()` and `end()`, the ssh2 `Client`'s own `end()`, and the forced socket destroys -- each present the transition they run inside and check its identity against the one holding the client.
So the chokepoint is a check rather than a reading of the call graph, and it cannot be satisfied by a transition that merely happens to be running.
Its single exemption is named and narrow, and is the subject of the paragraph below.
The lock also covers the release boundary above: the helper is its only writer, it restores what it found when a transition raises, and it takes any reading that a release took the session back from a transition that leaves a session still live.

The lock is not mode-gated, and two orderings in the default held-session mode follow from that.
A teardown concurrent with the first dial never runs ssh2-sftp-client's `end()` under that handshake -- the overlap this whole control exists to stop, and the one that motivated it.
It waits the handshake out only as far as the acquire bound below, past which it destroys the transport and cuts the handshake short (measured against a real ssh2 server that stalls its handshake: `end()` returned about 10.0 s after the teardown was requested and the parked first dial rejected `ERR_GENERIC_CLIENT` 3 ms later when first measured, and 11-12 ms later on 2026-10-05; `apps/cli/test/integration/transitionWaitBound.test.ts` holds the wait inside 5-25 s, the code, and the rejection within a second of `end()` returning).
A `connect()` issued while a teardown is in flight parks for that teardown's own bounds before refusing the re-open rather than refusing at once; the refusal and its wording are the same either way.
Short-circuiting it on a pre-acquire reading of the teardown latch would restore the second, out-of-lock reading that the single in-lock read exists to replace, buying a faster failure on a path no caller in this repository takes (`@alcove/file-sync`'s `open()` and `close()` are not concurrent).
A `connect()` after a teardown has settled does not park at all: the queue is drained, so its transition enters its critical section in the same tick and the refusal is immediate.
What `@alcove/file-sync` layers above is not uniform: it wraps a data-plane operation in a fresh `inactivityTimeoutMs` budget and `end()` in the much shorter teardown budget below, but forwards `releaseForIdle` and `ensureConnected` unwrapped, neither being a peer round trip -- and a bound there would abandon that package's wait alone in any case, since it cannot close anything the transport owns.
What bounds each transition's own wait is the adapter's, next.

**The wait for the transition ahead is bounded by one fixed adapter-owned ceiling, and an expired wait never proceeds.**
`TRANSITION_ACQUIRE_TIMEOUT_MS` (10 s) bounds every queued acquire, so no transition can park behind another indefinitely.
The two unattended failures that motivates are a teardown parked behind an abandoned operation's recovery re-dial, which leaves a finished run alive on a ref'd socket, and an idle release parked behind a concurrent `send()`'s re-dial, which stops the poll loop until the hour-scale parked-receive ceiling misattributes it to peer silence.
It bounds the wait and not the transition being waited on.
A ceiling on the dial would make a teardown's wait the dial's whole budget -- `(max_reconnect_attempts + 1)` attempts at `server_connect_timeout_ms` plus the inter-attempt delays, about two minutes at the defaults and unbounded above as the operator raises that timeout.
It would also rest on an assumption about when ssh2 arms its connect deadline rather than on a number the adapter owns.
The value sits above the 6 s a legitimate release can spend (`CLIENT_CLOSE_TIMEOUT_MS` then `FORCED_CLOSE_TIMEOUT_MS`), so a teardown queued behind a normal release does not give up on it -- a relationship between three constants, held by a unit test that drives a release's whole close budget with a teardown queued behind it rather than by the arithmetic.
It owes nothing to the budget `end()`'s caller holds, which can sit on either side of it: `@alcove/file-sync`'s own `min(CONNECTION_CLOSE_TIMEOUT_MS, inactivityTimeoutMs)` is under this bound exactly where `inactivity_timeout_ms` is below 10 s and above it at `inactivity_timeout_ms = 10_500` (`CONNECTION_CLOSE_TIMEOUT_MS` being 30 s), and `inactivity_timeout_ms` accepts any positive integer up to its ceiling, which leaves both sides of that crossover reachable.
Abandoning that package's wait closes nothing in any case: the destroy is what closes the transport, and it runs off the abandon's own timer whether or not anything is still waiting on `end()`, so a caller that gave up is still left an exited process rather than a half-open socket.
That timer is left ref'd as the safe default and pinned as such by a unit case, so the ref cannot be dropped silently; unlike the forced close's ref, though, no process-exit difference behind it is measured, the transition being waited on being itself parked on a ref'd socket handle in every state driven.

No waiter proceeds into its own session action when the wait expires -- not the dial, not the ssh2 client's `end()`, not the socket destroy -- because the transition it gave up on still holds the client.
Each abandons its own transition through the transient-failure path it already owns, and a new transition kind appends a row:

| transition | what its expired acquire reports |
| --- | --- |
| cycle-start dial | a cycle to skip |
| idle release | that it released nothing, under an info line paced like the forced release's |
| recovery re-dial | that no session is live for the re-issue |
| the first dial | a rejection, there being no value that could mean "no session was established" |
| teardown | nothing: it is the one kind whose expiry still closes something, below |

A waiter also gives up its turn without resolving its own queue slot, which stays chained to the transition actually holding the client: resolving it would admit that waiter's successor alongside a holder that has not settled, which is the overlap the lock exists to prevent.
Teardown is the one exception and only in the narrow form: it may give up ssh2-sftp-client's `end()` -- which a live handshake beneath it resolves having closed nothing -- and destroy the transport itself, which needs nothing from the peer and settles the very dial being waited on.
That destroy is the one mechanism driven from outside the transition holding the client, exempt from the identity check above, and what makes it safe is the teardown latch rather than the destroy's own harmlessness.
Every transition behind the teardown skips its body, so the holder ahead of it is the only one that can be running, and the exemption checks that latch rather than asserting it.
Because destroying the socket cuts an in-flight handshake short, `connect()`'s retry loop reads the teardown latch between attempts as well: without that it re-dials on a fresh socket and keeps a torn-down connection, and a process that exits by drain, alive for the remainder of the dial budget.
Both halves are measured against a real ssh2 server (see [SFTP_STACK.md](SFTP_STACK.md#dial-bounds-and-session-transition-serialization)).
Cutting that handshake short also settles it with the exact error a genuine peer close produces, so nothing riding the settled dial may report this side's close as the partner's.
The cycle-start re-dial reads the teardown latch before logging (a closing run has no next tick to retry on either), and an operation whose recovery re-dial was the dial destroyed reports the session loss it was recovering from rather than that rejection.
Both read adapter state -- the latch, and whether an abandoned teardown closed the transport itself -- and neither matches on the error text, which cannot tell the two apart.

### The connection's terminal close

**The connection's terminal close is bounded on the same terms, in both session modes.**
ssh2-sftp-client's `end()` settles only from the ssh2 `Client`'s `'close'`, so a partner that accepts the disconnect and then goes quiet leaves it pending indefinitely -- a hang after a fully successful exchange, in the default held-session mode as much as under `connection_per_poll`, since nothing on that path is mode-gated.
`end()` therefore races that one call against `CLIENT_CLOSE_TIMEOUT_MS` and, past it, drives a destroy of the socket beneath it, which settles the pending call rather than abandoning it; a second, ref'd `FORCED_CLOSE_TIMEOUT_MS` bound covers the destroy, and the socket's own `destroyed` flag is read back where it is driven.
Resolving is the only outcome that means the partner closed the connection: a rejecting call closed nothing (ssh2-sftp-client raises it from a temporary `'error'` listener whose end/close listeners are gated off), so it takes the same forced-close path, and the rejection is re-raised only behind it.
Destroying rather than merely bounding the wait is the point of the control: the half-open socket is a ref'd handle and the CLI's success path exits by event-loop drain, so a bound that abandoned the client would return the caller over a process that never exits.
The forced path requires only the one member it drives, `_sock.destroy`, not the wider set the idle release resolves, so a bump relocating a member this path never calls cannot silently disable it.

**Both of that close's operator-facing guarantees are conditional on the destroy landing.**
The informational line, and the property that no caller -- including one sharing the memoized close -- sees a rejecting `end()` over a socket still alive, hold on the fully successful path alone.
Three degraded branches stand in their place, each logging a line and returning:

- the one member this path drives is not available after `connect()`, so nothing is destroyed at all;
- the bounded destroy raises;
- the socket does not report itself `destroyed` afterwards.

Each line names what broke and ends with where to report the library incompatibility (the issues tracker and the `alcove --version` output to include; the upgrade checklist in [SFTP_STACK.md](SFTP_STACK.md) is cited from code comments, not from the line's text), and each names the same operator consequence: the connection is left to the operating system and may stay half-open.
None of the three emits the informational line, which reports the close in the past tense and follows the close for exactly that reason.
A rejecting `end()` is re-raised behind every one of them too, so on the member-unavailable branch it is re-raised over a socket this side never closed.
Nothing on the forced path throws: `@alcove/file-sync` treats `end()` as best-effort and logs that rejection at debug, and the exit code is untouched either way.
The one informational line at default verbosity is the successful outcome's alone, and the close is not counted as a lost session and not folded into the idle release's forced-release total, which measures that mode's per-cycle boundary instead.
`@alcove/file-sync` keeps a safety check of its own: `end()` is the one transport call wrapped by the short teardown budget [FILE_SYNC_RUN.md](FILE_SYNC_RUN.md#phase-3----cleanup-and-close) specifies, rather than a fresh peer-inactivity budget.
That safety check bounds that package's wait for a transport it does not own; it cannot close anything, which is why the adapter-side destroy is what the guarantee rests on.

## The browser SFTP transport

The web app's SFTP file transport (`apps/web/src/psi/transport/browserSsh/browserSftpTransport.ts`) connects again after a dropped session and repeats the operation the drop cut off.
Every SFTP run of the hosted web app uses it, one-off and recurring ([TRANSPORT_BOUNDS.md, Browser SFTP transport bounds](TRANSPORT_BOUNDS.md#browser-sftp-transport-bounds)).
It counts sessions with `packages/file-sync/src/sftpSessionGenerations.ts`, repeats operations by `packages/file-sync/src/sftpOperationRecovery.ts` and keeps the deletions it owes with `packages/file-sync/src/sftpDeferredCleanup.ts`, as the CLI's adapter does, except where [the differences](#where-it-differs-from-the-clis-adapter) below say otherwise.

### What it reconnects after

A drop is a session whose channel or relay socket closed, so that its requests reject with an `SftpSessionClosedError`.
Everything else stays final: a stall, an oversized file or listing, and an SFTP reply this side refuses (an `SftpProtocolError`, an `SftpPacketTooLargeError`, a name count over the cap).
The first two of those refusals are final at the start of SFTP on a reconnect too: the server had accepted the sign-in, so each further dial would sign in again.
A refused `sftp` subsystem (`BrowserSshSubsystemRefusedError`) is not: the SSH library reports a refusal and a drop at that moment alike, so it is dialed again within [the limits](#its-limits), and a server that takes the sign-in and refuses SFTP can be signed in to up to `max_reconnect_attempts` + 1 times in one reconnect.
A server over the bound on [unread bytes](TRANSPORT_BOUNDS.md#browser-ssh-unread-bound) or on [messages kept during a key exchange](TRANSPORT_BOUNDS.md#messages-kept-during-a-key-exchange) is final on an open session and during a reconnect.
Any other fault below SFTP, such as a corrupted SSH record or a text message from the relay, reaches the transport as a closed session, so it is a drop, and the next dial checks the host key again.
A failure of the run's first connect is never tried again by the transport.

- **One reconnect at a time.** Every operation a drop cut off waits for the same reconnect, and each is then repeated once. An operation whose repeat is cut off too ends with [the cause that names the server's limit](#the-switch-to-a-session-for-each-poll).
- **An operation issued once the session is gone** sent nothing, so after the reconnect it runs as a first attempt, by none of the repeat rules. Where a drop cuts that attempt off, it is repeated once, as any other is.
- **What is never repeated:** a `put` from a stream, an append, and `safeDelete()`, but for [the deletions owed](#letting-the-session-go-between-polls) with `connection_per_poll`. None of the three connects again.
- **A write whose outcome cannot be known** rejects with `TransportWriteIndeterminateError`, by [the shared rules](#re-issuing-an-operation).

### Letting the session go between polls

Where the exchange's connection sets `connection_per_poll`, or once the run [has switched](#the-switch-to-a-session-for-each-poll), the transport ends its session at each idle boundary of the poll loop (`releaseForIdle()`) and dials for the next poll (`ensureConnected()`).
The web app offers no control for the setting; it comes with an imported configuration.
Until then neither method does anything, and the session is held.
What this section says of a run with the setting holds for one that has switched.

**A release takes no time, so nothing can meet it half done.** The transport ends the session itself, without waiting on the server, in one step of the page's event loop.
A drop is therefore found before the release or not at all, and the CLI's transition lock and its table of boundary outcomes have no counterpart here.

| at an idle boundary | the session |
| --- | --- |
| an operation, its reconnect included, is still unsettled | held until the next boundary |
| the session has already ended | left for the next operation, which reconnects as after any drop |
| the run is closing, or was aborted | held; the close ends it |
| otherwise | let go, with its heartbeat, a beat still unanswered included |

**A session the server drops** is dialed for as without the setting, and the page shows its line, but it does not count against the limit on lost sessions, as on the CLI.
A server that closes every session after a fixed time also cuts the wait for the partner, which holds one session before the first poll, as often as that wait outlives its time.
In place of the limit, a pause bounds such dials: the dial after a drop comes no sooner than 1,000 ms after the dropped session began, so a server that drops each session at once is signed in to at most about once a second.
A session that lasted longer is dialed for without a pause.
The other [limits](#its-limits) hold as without the setting, and each wait for the partner keeps its own time limit.

**The dial that follows a release** is a reconnect with the differences below.
It checks the host key, repeats and pauses as any other, and one dial serves every operation that waits for it.

- **It is no lost session.** It is not counted against `max_reconnect_attempts`, and the page shows no line about it.
- **An operation that comes first** in the gap, such as the write of the abort marker, makes the dial in place of the next poll. A `safeDelete()`, an append and a `put` from a stream do not.
- **Where no dial succeeds**, the poll is skipped and the next one dials again. While the run waits for a message, `inactivityTimeoutMs` ends it, with the failure that names its cause where one of the dials had one.
- **What ends the run at once:** a refused host key, a sign-in that did not succeed, and a start of SFTP that expired or that this side refused, since the server had accepted that sign-in and each poll would sign in again. A refused `sftp` subsystem does not, nor does one the server never answers, so a server that takes the sign-in and then starts no SFTP can be signed in to up to `max_reconnect_attempts` + 1 times at each poll. `inactivityTimeoutMs` ends this only while the run waits for a message, and each operation of the run's close can sign in as many times again.
- **`end()` stops it. An abort of the run does not:** the dial under way goes on, but is not repeated, and where none is under way, as in the pause between two dials, the run's close can make one, once. The close needs a session to tell the partner and to remove this side's files.

**Deletions still owed.** With the setting, a `safeDelete()` of one of this side's own temporary files that did not succeed is kept in [the deferred cleanup-delete record](#the-deferred-cleanup-delete-record), under that record's rules and bounds, and is repeated at each later `ensureConnected()`, the one the run's close makes included.
A file that is already gone is not kept.
A repeat does not hold the session at an idle boundary: one cut off by a release stays owed.

### The host key and the credential on a reconnect

A reconnect asks the person nothing.
The run's own host-key check, with the pins the first connect was checked against, runs on each dial before the credential is offered.

- **A refused host key ends the run** with the `HostKeyRefusedError` a refused key gives at the first connect. No connection follows it, a teardown's included.
- **A sign-in that does not succeed ends the run**, refused by the server or cut off after it began, with the failure it gives at the first connect. No connection follows it.
- **The credential** is held by the transport in memory for the run, as for the first connect, and stored nowhere by a reconnect.

### Its limits

| limit | value | scope | where it is held |
| --- | --- | --- | --- |
| Repeated dials | `max_reconnect_attempts` after the first, default `DEFAULT_MAX_RECONNECT_ATTEMPTS` (3) | one reconnect | `redial()` |
| Pause between dials | 1,000 ms (`SFTP_RECONNECT_DELAY_MS`, `packages/file-sync/src/transportOperationBounds.ts`, the CLI's too) | two dials of one reconnect; with `connection_per_poll`, also from the start of a session the server dropped to the dial after it | `pauseBeforeDial()` |
| Lost sessions | `max_reconnect_attempts`, a separate tally: the loss that reaches it [switches the run](#the-switch-to-a-session-for-each-poll), and at 0 the first ends it | the run, until it switches; a loss once the run is closing is not counted, and none is with `connection_per_poll` | `reconnect()` |
| Handshake, and the start of SFTP | `server_connect_timeout_ms` each; one that expires at the start of SFTP ends the reconnect, as an `SftpProtocolError` or `SftpPacketTooLargeError` there does | one dial | `establish()` |
| Refused host keys; failed sign-ins | 1 | the run, its teardown included | `finalRefusal()` |
| Repeats | 1 | one operation | `recovering()` |
| One operation with its reconnect and repeat | `inactivityTimeoutMs` | `@alcove/file-sync`'s bound on a transport call | `boundTransport` |

At a limit the operation rejects with the `SftpSessionClosedError` of its own loss, and the run ends as a dropped connection.
`end()` and an abort of the run stop a reconnect in progress, a dial or a pause, and nothing dials after either, but for the one dial an abort leaves [after a release](#letting-the-session-go-between-polls).
While the run closes, an operation that finds the session gone can still reconnect, such as the write of the abort marker or a listing that waits for the partner to read the last file, under every limit but the count of lost sessions, inside `@alcove/file-sync`'s teardown budgets.
The removal of this side's files at the close never does, since it uses `safeDelete()`.

### Where it differs from the CLI's adapter

- **A file of full size can hold a gap.** `put` keeps up to 32 WRITEs in flight ([TRANSPORT_BOUNDS.md, Browser SFTP transport bounds](TRANSPORT_BOUNDS.md#browser-sftp-transport-bounds)), so where the server failed an earlier WRITE and the drop lost its reply, a file at its full size, which the shared rules take as a write that landed, can lack that part. It takes a message of more than one 64 KiB WRITE put straight to its final name, as `write_without_renaming` does; a temporary file is written again whole. The partner does not accept such a message: it is encrypted, so it fails to decrypt or to parse, and the partner's run ends.
- **A repeated `rename` the server answered with a status, its session then lost**, ends the run with `rename-refused`, where the CLI's ends with `sftp-sessions-cut-off` ([above](#the-switch-to-a-session-for-each-poll)). An undetermined write is the same in both.
- **A limit of 0 has no error of its own.** The CLI names `max_reconnect_attempts`, a setting the web app does not offer.
- **The server's key is not checked again at a later key exchange** on an open connection, where the CLI checks it. The browser checks it when it connects and at every reconnect.
- **With `connection_per_poll`, the dial after a dropped session can wait** up to 1,000 ms ([above](#letting-the-session-go-between-polls)); the CLI makes it at once.
- **With `connection_per_poll`, a session has the heartbeat** while it is held, through the wait for the partner before the first poll too ([TRANSPORT_LIVENESS.md, Browser SFTP transport liveness](TRANSPORT_LIVENESS.md#browser-sftp-transport-liveness)); the CLI sends none in the mode.
- **Without `connection_per_poll`, no deletion is owed**, as in the CLI's adapter. A `safeDelete()` issued with the session gone removes nothing and is not repeated, so a run whose session is gone at that moment can leave the file in the folder: a hello, a lock, an acknowledgement, a message, or a temporary file. With the setting that holds for all of these but the temporary files.

### What the page shows

While a reconnect is under way, the run's page says that the connection was lost and is being made again (`apps/web/src/psi/transport/sftpReconnectNotice.ts`).
It is a line about the run, not a warning.
It shows at every reconnect but those made while the run closes and those that follow a session this side let go, goes when the reconnect ends, whether or not it succeeded, and is not stored.
Unless the run is closing by then, the reconnect at which it [switches](#the-switch-to-a-session-for-each-poll) leaves another line in its place, which says that the server keeps ending the connection and that the page signs in again when it looks at the folder.
It stays until the run ends, and is not stored.

A host key refused while the run closes is a warning on the run's page (`apps/web/src/psi/transport/sftpRefusedHostKeyNotice.ts`), with the refused key's fingerprint, on a run that completed and on one that failed for another reason.
A run that ends on the refused key states it as its failure, and no warning is added.
The warning is not stored, and it has these limits:

- **A run the person cancelled or left** shows none.
- **A saved exchange run again** before the earlier run's close has ended does not show the earlier run's warning. The next run checks the server's key itself.
- **A scheduled run** writes it to the diagnostic log alone.
- **A close that reaches its time limit** can meet the key after the warning was due, and then none is shown.
- **A failed run** keeps its own failure beside the warning, where the CLI ends such a run on the refused key.

**Held by**: `apps/web/test/unit/psi/browserSsh/browserSftpReconnect.test.ts` (each operation cut before and after its effect, the drops during a repeat and a reconnect, the refusals, `end()` and an abort, each limit, and the session let go between polls); `apps/web/test/browser/browserSftpExchange.test.ts` (a whole exchange with the CLI against a native `sshd`, cut as it writes, reads, lists and deletes, with the files deleted, kept, and written without renaming; one with a session for each poll, as either party, and one of those dropped more often than `max_reconnect_attempts`; another host key at a poll's dial, which is offered no sign-in; and a server that ends every session after a set time, with the partner late); `apps/web/test/unit/psi/browserSsh/sftpRunConnectionPollSessions.test.ts` (the setting reaching the transport); `packages/file-sync/test/sftpDeferredCleanup.test.ts` (the record of deletions owed); `apps/web/test/unit/psi/browserSsh/sftpReconnectNotice.test.ts`, `apps/web/test/browser/hostedSftpWaitNotice.test.ts` and `apps/web/test/browser/managedSftpSignIn.test.ts` (the notice); `apps/web/test/unit/psi/browserSsh/sftpRunConnectionHostKeyAtClose.test.ts`, `apps/web/test/unit/psi/exchangeLifecycle.test.ts` and `apps/web/test/unit/psi/managedRunDriver.test.ts` (the warning of a host key refused at the close); `apps/web/test/browser/managedRunFailureNotice.test.ts` (an earlier run's late warning).

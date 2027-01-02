---
title: "SFTP Connection"
---

# SFTP connection

This document specifies the controls on how Alcove reaches an SFTP server and keeps its connection safe, with their constant values and enforcement points: the server-provisioning endpoint call that starts the server before the first connection, the SFTP adapter's crash safety on a fatal packet, and the verification of the server's host key.
It is the implementation-level complement to the host-key pinning in [SECURITY_DESIGN.md](../SECURITY_DESIGN.md#transport-layer-authentication) and the **Channel security** overview in [SECURITY_DESIGN.md](../SECURITY_DESIGN.md#channel-security), which cover what each control protects against and why the design is sufficient, and to the [On-demand server provisioning](../EXCHANGE_REFERENCE.md#on-demand-server-provisioning) overview of the endpoint's fields.
It does not cover the recovery of a session the server drops mid-exchange (see [SFTP_SESSION_RECOVERY.md](SFTP_SESSION_RECOVERY.md)) or the memory and liveness bounds on the transport operations (see [TRANSPORT_BOUNDS.md](TRANSPORT_BOUNDS.md) and [TRANSPORT_LIVENESS.md](TRANSPORT_LIVENESS.md)).
Intended readers are security auditors and implementors.

Every change that adds or modifies a control specified here is subject to the explicit security review required by [CONTRIBUTING](../../CONTRIBUTING.md#dependency-policy) before merging; the per-section notes below repeat this only where a control has an extra scope nuance (an internet-facing surface, a new security-relevant dependency, or a modification layered on an existing control).

## Server-provisioning endpoint call

`connection.server.provision` names an HTTP endpoint that wakes a primary server kept down between exchanges; see the [On-demand server provisioning](../EXCHANGE_REFERENCE.md#on-demand-server-provisioning) overview for the field table and which command calls it.
This section specifies the wire contract `callProvisionEndpoint` implements (`packages/exchange-file/src/serverProvision.ts`).

**The request.**
Each ask is one `POST` with an empty body to `https://host:port/path` (`DEFAULT_PROVISION_PORT` = 443 when `port` is unset), sending `Accept: application/json` and, when `auth` is set, an `Authorization` header -- `Bearer <token>` for a `bearer` credential, `Basic <base64(username:password)>` for a `username`/`password` pair.
The request sets `redirect: "manual"`, so a 3xx answer (or the `fetch` implementation's own `opaqueredirect` result type) is not followed and the credential in `Authorization` never reaches a second host.
The response body is never read: once the status is in hand it is cancelled unread, since it is network content the operator cannot inspect.
Before any request, `host` is refused when it holds a character outside a host name (letters, digits, hyphens, dots) or an IPv6 address (hex digits, colons, dots, optional brackets) -- the URL parser drops a tab, CR or LF anywhere in its input, so `a.com<LF>evil.com` would otherwise reach `a.comevil.com` -- and when the parsed URL's host differs from it as written (lowercased, an IPv6 address bracketed), as a numeric form such as `0x7f.1` does.
The refusal names the field, not the value.

**How long the run waits.**
The run asks, and asks again after a pause while the server may still be starting, until a `2xx` answer or a limit on the whole wait.
On `sftp` it then tries the server's port under the same limit, counted from the first ask ([After the `2xx` answer](#server-provisioning-endpoint-call), below).
Three constants bound it, independent of every other connection or liveness bound:

| Constant | Value | Bounds |
|----------|-------|--------|
| `PROVISION_WAIT_LIMIT_MS` | 660,000 (11 min) | The whole wait: every ask, every try of the SFTP port, and every pause, except that the first try of the port may run past it |
| `PROVISION_REQUEST_TIMEOUT_MS` | 120,000 (120 s) | One ask, via `AbortSignal.timeout`, or the time left of the whole wait where that is shorter |
| `PROVISION_ASK_PAUSE_MS` | 15,000 (15 s) | The pause between two asks, or two tries of the port |

The run ends when the time left after an ask, or after a try of the port that did not end the wait, is no longer than one pause. So the whole wait ends at most one try of the port past the limit.
All three are working values.
The limit is ten minutes for the start and one more for the ask that follows it.

- **Providers state little about how long a start takes.**
  Amazon EC2: "[It can take a few minutes for the instance to enter the running state](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/Stop_Start.html)".
  AWS Transfer Family: "[It can take a couple of minutes for a server to switch from offline to online](https://docs.aws.amazon.com/transfer/latest/userguide/edit-server-config.html)".
  The pages read for [Google Compute Engine](https://docs.cloud.google.com/compute/docs/instances/instance-lifecycle), [Azure Virtual Machines](https://learn.microsoft.com/en-us/azure/virtual-machines/states-billing), and [Azure Container Instances](https://learn.microsoft.com/en-us/azure/container-instances/container-instances-stop-start) state no time.
- **Ten minutes on one request does not get through most gateways at their defaults**, so the run asks again rather than holding one request open.

| In front of the service | Gives up by default after | Answers |
|-------------------------|---------------------------|---------|
| [API Gateway, REST](https://docs.aws.amazon.com/apigateway/latest/api/API_PutIntegration.html) | 29 s | [504](https://docs.aws.amazon.com/apigateway/latest/developerguide/supported-gateway-response-types.html) |
| [API Gateway, HTTP](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-quotas.html) | 30 s | not stated |
| [Cloud Functions, 1st generation](https://docs.cloud.google.com/functions/1stgendocs/configuring/timeout) | 60 s | "generally 408" |
| [Cloudflare](https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-5xx-errors/error-524/) | 125 s | 524 |
| [Azure Functions](https://learn.microsoft.com/en-us/azure/azure-functions/functions-bindings-http-webhook-trigger) | 230 s | 502, while the function goes on running |
| [Cloud Run](https://docs.cloud.google.com/run/docs/configuring/request-timeout) | 300 s | 504 |

The providers' pages were read on 26 December 2026.

`wakeServerThrough` logs, at `info`, that the run is waiting and for how long at most, before the first ask, once more the first time it asks again, with what the ask met, and once more the first time it tries the port again, with what the try met.

**Status-to-exit-code classification.**
Only the response status is read:

| Answer | Exit | Reasoning |
|--------|------|-----------|
| `408`, `429`, `502`, `503`, `504`, or `524`; no answer within the time for one ask; or a connection closed before an answer | none until the limit, then 69 (`ConnectionError`, kind `transport`) | The server may still be starting: asked again |
| No connection -- the name did not resolve, the connection was refused or timed out, or an HTTP proxy did not open one, whatever status it answered `CONNECT` with (a proxy that resets the connection instead reads as the row above) | 69 on the first ask; on a later one, as the row above | On the first, `host` or `port` may be wrong; a later one follows an ask that got through |
| Any other `5xx`, a TLS failure, or an answer that is not HTTP | 69, at once | A later run can succeed |
| `401` or `403` | 64 (`UsageError`) | The endpoint refused the credential in `auth` |
| A redirect (3xx, or `opaqueredirect`), or any other non-2xx status | 64 (`UsageError`) | Fix `host`, `port`, or `path` |
| `2xx`, `202` included | none | The start is under way or done: the asking ends, and on `sftp` the run waits for the port |

Every failure message names the endpoint by host and port alone (`provisionEndpointLabel`) -- never the path, which may hold a token, and never the credential.

**When the call runs.**
`alcove exchange` makes the call (`wakeProvisionedServer`) after every refusal decided from local inputs alone and before the first-use host-key probe.
Ahead of it run the `--event-stream` fd-3 preflight, the configuration and key-file load, the dataset preparation and its linkage-terms checks, the signing-identity load, the non-interactive refusal of an unpinned SFTP host (`assertHostKeyTrustCanBeEstablished`), and `runProtocol`'s own local checks through `preflightRun`: the output folder, the shared secret's format and expiry, the key-file path, the memory the run needs against what the process has (a report that refuses nothing), the first round's size against the protocol's per-set maximum, and the WebRTC rendezvous resolution.
After it run the checks that need the network -- the first-use host-key probe and the operator's confirmation, then the protocol run, whose connect verifies a pinned host key and whose key exchange and terms agreement involve the partner.
`runProtocol` repeats its local checks before it connects, so an input that changes after the call, such as a shared secret expiring in the interval, is refused after it.
A block with `mode: create`, which 0.9.0-beta.1 and 0.9.0-beta.2 called from `alcove invite`, is read and sends nothing from any command: every command connects to, or names in an invitation, the static fields beside it.
`alcove config show` and the console do not say that such a block has no effect; at the command line, `alcove check`, `alcove exchange`, and `alcove invite` warn of it.
A `REPLACE_WITH_...` placeholder left in the block still stops `alcove exchange`, as in any other connection setting.

An online `alcove invite` or `alcove accept`, and a zero-setup run, send the same call (`wakeServerThrough`) from the block `--server-provision` states, its auth `@path` references read at argument parsing, before an invitation is made or any file written.
Without that flag, an online `alcove accept` over a kept configuration whose SFTP host and port are the ones it connects to (`namesKeptSftpServer`) sends the call from that configuration's block, unless it states `mode: create`, its auth `@path` references read before the terms are shown.
No part of the block comes from the invitation.
An `alcove invite` over `sftp` that sends the call prints or saves its invitation once the server's port answers and before the host-key probe (`issueInvitation`); the invitation's lifetime and the wait for the partner start then, so neither is spent on the server's start.
Over `webrtc` both start once the endpoint answers, and it prints or saves the invitation at the first registration ([WEBRTC_TRANSPORT.md](WEBRTC_TRANSPORT.md#when-a-cli-inviter-gives-out-its-invitation)).
The online paths run `preflightRun` and `assertHostKeyTrustCanBeEstablished` inside `runOnlineBootstrap` ahead of it; the zero-setup run has no shared secret or key file, so its local checks are the dataset preparation, the memory report, the first round's size, the output folder, and the host-key refusal.

An offline `alcove invite` or `alcove accept` sends no call.

**After the `2xx` answer.**
On `sftp` the run waits for the server's port (`waitForSftpPort`, `apps/cli/src/serverProvision.ts`) before anything else connects to it, so the endpoint may answer `2xx` while the server is still starting.
Each try opens one TCP connection to `connection.server`'s host and port, writes nothing on it, and reads until the server sends its SSH identification string (`observePeerAnswer`).
A TCP connection alone does not end the wait: a load balancer or port forwarder in front of the server can accept one while the server is down.
The first try after the `2xx` answer is bounded by `server_connect_timeout_ms` (30 s by default) alone, even where that runs past the limit, so that a `2xx` answer just before the limit does not fail a server that is up; every later try is bounded by the same setting, or by the time left of the whole wait where that is shorter.

| A try meets | What follows |
|-------------|--------------|
| Connection refused or timed out, host or network unreachable, or no bytes within the time for one try | Tried again |
| A connection closed or reset before the server sent anything | Tried again |
| A host name that does not resolve | Tried again |
| An SSH identification string | The run goes on to its host-key check and sign-in |
| Any other bytes, the line a server sends an address it refuses included, or any other local network error | The wait ends, and the run's own connection reports the failure |

- **At the limit** the run ends with exit 69 (`ConnectionError`, kind `transport`), saying what the last try met. The configured host and port are a cause link of their own.
- **A host name that does not resolve is waited out** because a name whose record exists only while the server runs comes back during the start. A mistyped host name therefore also takes the whole limit to fail, and the log line at the first try names the cause.
- **A refused sign-in and a wrong server key are not waited out.** Both come after the identification string, on the run's own connections, which behave as in a run that starts no server.
- **The tries do not get the sign-in refused.** OpenSSH 9.8 and later counts a connection that ends without a sign-in against its address (`PerSourcePenalties`). The wait makes at most one connection that a server identifies itself on. `apps/cli/test/integration/sshdRefusedAddress.test.ts` drives that try, the host-key probe, and a sign-in against a real `sshd` at its default penalties.
- **No proxy is involved.** The SFTP connection itself goes directly to the host and port, and no setting sends it through a proxy.

After the wait, each connection has only its own short time: an SFTP connect is tried up to `max_reconnect_attempts` + 1 times, a second apart, and not again once a sign-in has failed, and the first-use host-key probe connects once, each bounded by `server_connect_timeout_ms`.

On `webrtc` the run connects at once after the `2xx` answer.
Its first registration with the coordination server is tried once, bounded by `BROKER_OPEN_TIMEOUT_MS` (30 s), so a `2xx` answer sent while that server is still starting can end the run with exit 69.

**Repeated calls.**
Each party's run asks independently, in either order and possibly at the same time, and each may ask many times: at most one ask every 15 seconds for 11 minutes.
One ask can reach the endpoint as two requests a few milliseconds apart: `fetch` itself sends it again, to the same host, after a `421` answer or a refused HTTP/2 stream.
An ask Alcove gave up on may still be running in the service when the next arrives.
So the endpoint must accept an ask that lands while the server is already starting, without starting it a second time or restarting it, and must answer `2xx` to one that lands once the server is live.

**Against the partner's wait.**
The limit is shorter than the default wait for the partner on `sftp` and `filedrop`, one hour, and one minute longer than the default on `webrtc`, 10 minutes ([Shared options](../EXCHANGE_REFERENCE.md#shared-options)).
Both parties connect to the server being started, so a partner's own wait begins only once that server is up.

## SFTP fatal-packet crash safety

The size and liveness bounds in [TRANSPORT_BOUNDS.md](TRANSPORT_BOUNDS.md) and [TRANSPORT_LIVENESS.md](TRANSPORT_LIVENESS.md) turn a hostile server's behavior into a bounded failure, but they leave one behavior unbounded: a process crash, which is neither a memory nor a time exhaustion.
The SFTP adapter drives the raw ssh2 `SFTPWrapper` directly (for `list()`, `createExclusive()`, and the streamed `get()`), and after the session connects that wrapper has no `'error'` listener of its own - ssh2's `Client.sftp()` attaches a setup-time listener but strips it before handing the wrapper back, and `ssh2-sftp-client` attaches `'error'` handlers only to the SSH `Client` object and to per-operation read/write streams, never to the wrapper.
So a server that returns a malformed SFTP reply packet, or faults the framing layer itself with an over-long packet, reaches ssh2's fatal-error path, which emits `'error'` on a listener-free `EventEmitter`.
Node escalates that to an uncaught exception, crashing the CLI outright, before the lock-file and temp-file cleanup and the typed exit-code mapping that an orderly failure runs.
The malformed reply packets are a malformed NAME, HANDLE, DATA, ATTRS, or EXTENDED_REPLY packet, an unknown packet type, and a duplicate VERSION packet after the session is already ready; a malformed *first* VERSION instead rejects `connect()`, whose setup-time listener is still attached then, so it never reaches this listener-free state.
An over-long or zero-length packet trips the length-prefix check before any request id is consumed, except one whose declared length is 2^31 or more ([below](#lengths-of-231-or-more-and-replies-of-the-wrong-type)).
The adapter closes this by attaching a single guarded `'error'` listener to the wrapper at connect time (once per wrapper instance, so a reconnect's fresh wrapper is re-guarded and a repeated connect does not duplicate the listener), so a fatal protocol error is handled rather than fatal.

A handled fatal error leaves the session dead but the process alive.
ssh2's `doFatalSFTPError` emits the `'error'`, destroys the wrapper, then calls `cleanupRequests`, which fails the callback of every request still registered.
What bounds an *in-flight* `list()` or `get()` depends on which request received the fatal packet, and the realistic case is not `cleanupRequests`: when the malformed packet is the reply to the in-flight request itself, ssh2 has already deleted that request from its pending table by the time `doFatalSFTPError` runs.
The `NAME` and `DATA` handlers delete it up front (on a defined request id), *before* the parse/check that triggers `doFatalSFTPError`; the `HANDLE` handler deletes it inside its own malformed branch (on a defined request id), immediately before triggering it.
The placement differs but the net effect is the same: `cleanupRequests` finds nothing left to fail for that request and the in-flight callback never fires - the operation is bounded by the adapter's 60-second wall-clock deadline (`list()`'s deadline or `get()`'s idle window), not by `cleanupRequests`.
`cleanupRequests` does fail an in-flight callback promptly only in the other cases: a fatal error that arrives on a *different* request id, or a connection-level fault (such as an over-long packet, which faults the framing/length-prefix layer before any request id is consumed), leaves the in-flight request registered for it to fail.
The 60-second deadline is the bound that covers the realistic in-flight case, so it is required and must not be removed on the assumption that `cleanupRequests` covers in-flight operations.
The deadlines on `list()` and `createExclusive()` hold the process open until they settle, so each is reported even where the connection is gone and nothing else keeps the process running ([TRANSPORT_LIVENESS.md](TRANSPORT_LIVENESS.md#send-window-liveness-guard)).
The listener also captures the cause, which bounds the *next* operation: every server-driven method consults this captured error at entry and short-circuits before issuing a request the dead channel can never answer.
It does so ahead of the check for a closed session, so the operation states the fatal error also after the connection has closed.
The captured error lasts until the next successful sign-in.
With one session for the whole exchange, no later operation signs in again.
With a session for each poll ([SFTP_SESSION_RECOVERY.md](SFTP_SESSION_RECOVERY.md#sftp-mid-exchange-session-recovery)), a listing after an idle release that let the session go signs in again before it consults the error, and so does each other operation that session recovery covers; `safeDelete` is not one, and stays a no-op until a sign-in succeeds.
`endedForGood()`, which ends the wait at close early ([FILE_SYNC_RUN.md](FILE_SYNC_RUN.md#phase-3----cleanup-and-close)), follows the same line: a captured fatal error counts unless an idle release has let the session go.
Where the server drops the connection after a fatal packet and before the idle release, the release has no session to let go: the captured error then still counts, and a listing rejects with it until `ensureConnected()` has signed in again.
`list`, `get`, `createExclusive`, `put`, `delete`, `rename`, and `exists` reject promptly with the same terminal `TransportOperationStalledError`; `safeDelete`, whose contract forbids rejecting (callers run it in `catch` blocks), instead resolves promptly as a best-effort no-op.
This entry guard matters beyond saving a deadline wait.
After a fatal error ssh2 destroys the SFTP channel but the underlying TCP/SSH socket stays up, because a hostile server keeps it alive.
So an unguarded write, stat, or delete would buffer its request on the closing channel and hang until its own per-operation bound fires (60 s) rather than failing at once - a teardown that stalls for the full bound, since `FileSyncConnection.close()` drives `safeDelete`/`delete` during cleanup.
The guard converts that stall into a prompt, orderly failure.

This bounds the malformed/fatal-packet crash and, once a fatal error is known, every server-driven operation: the entry guard short-circuits the next read or write rather than buffering a request the dead channel can never answer.
The one behavior the guard cannot catch is a hostile server that withholds a write, stat, or delete callback *without* any protocol error, so no fatal `'error'` fires and `put`/`delete`/`rename`/`exists` never short-circuit at entry.
It is not left unbounded: each of those operations has its own per-operation bound (the 60-second deadline for `rename`/`delete`/`exists`, the 60-second progress idle window for `put`) that fails the withheld callback terminally, with the whole-exchange budget beneath it as a fallback.
The best-effort `safeDelete` has the same 60-second deadline so a teardown delete cannot be the soft target left on the coarse budget while every other write op fast-fails, but - because its contract forbids rejecting - it swallows the deadline's stall error and resolves rather than reporting it, bounding the wait without breaking the never-reject guarantee its `catch`-block callers rely on.
The entry guard's role is to spare the 60-second wait once a fatal error is already known, not to be the sole thing standing between the call and an indefinite hang.

### Lengths of 2^31 or more, and replies of the wrong type

Two kinds of reply do not reach the wrapper's `'error'` listener.
Where one makes ssh2 throw, ssh2 raises the error on the SSH `Client`, whose `'error'` the adapter handles, so neither ends the process.

**A packet whose declared length is 2^31 or more** passes ssh2's own length check and fails in its parser.
The connection ends at once, the in-flight request fails with it, and the adapter treats it as a lost session ([SFTP_SESSION_RECOVERY.md](SFTP_SESSION_RECOVERY.md#what-is-re-dialed-and-what-stays-terminal)).
A length of 2^31 or more on a handle or on a NAME packet's entry count is an ordinary malformed packet, as above.

**A filename length that overruns its NAME packet**, one of 2^31 or more included, gives one of two results, by what follows it in the packet.

- Where the bytes after it do not parse as the rest of the entry, or there are none, the packet is an ordinary malformed one, as above: the listing ends at its 60-second deadline, and the next operation fails at once with the fatal error.
- Where they do parse, ssh2 reports a list with an entry that has no filename, and the check on a folder read below refuses it.

**A well-formed reply of the wrong type** is one the SFTP protocol does not allow for the request: an open answered with a NAME, an ATTRS, or a STATUS of OK, where only a handle or a failure is an answer, or a rename, a delete, a write, or a close answered with anything but a STATUS.
ssh2 reports it to the request's callback without an error.
A DATA reply, which an open does not allow either, is the exception: ssh2 reports it with a `Buffer` that passes the check below, and its bytes are used as the handle, which the server could have sent as one.

- `list()` checks that the open returned a `Buffer`. Anything else fails the operation at once with the terminal `TransportOperationStalledError`, and nothing but a `Buffer` is passed to ssh2's `close` or `readdir`. The session stays usable, so the run's cleanup goes over it.
- `list()` also checks what each folder read returned: a list, in which every entry has a filename. An ATTRS, a HANDLE, or a DATA reply, or an entry without a filename, fails the listing at once with the same error as an open. The folder's handle is closed, and the session stays usable.
- A folder read answered with a STATUS of OK makes ssh2 throw before it calls back. The connection ends, so the listing's 60-second deadline settles it, and the adapter treats the connection as a lost session.
- Every other operation on a file is checked at the request (`apps/cli/src/connection/sftpReplyCheck.ts`), with the same error and the session left usable:
  - `rename()` and `delete()` fail at once on any reply but a STATUS.
  - `put()` fails on any reply but a STATUS to a write or to the close of its file, and on an open without a handle. After such a reply to a write it fails once the close of the file is answered, or at its 60-second idle window.
  - `createExclusive()` fails at once on an open without a handle, and on any reply but a STATUS to the close.
  - `get()` fails at once on an open without a handle and on a read answered with a NAME, an ATTRS, or a handle, and `exists()` on any reply without attributes that is not a failure.
- The adapter does not repeat an operation that failed so on the same session, and the server may or may not have carried it out. A message whose rename fails so ends the run as a failure. `safeDelete()`, which never rejects, leaves the file and offers its path to the deferred cleanup-delete record ([SFTP_SESSION_RECOVERY.md](SFTP_SESSION_RECOVERY.md#the-deferred-cleanup-delete-record)).
- Four replies are not checked. A read answered with a STATUS of OK ends the file there, as an end-of-file status does. The reply to the mode change that ssh2 sends after it opens a file to write does not decide the `put()`, whatever its type. The reply to the close of a file that was read does not change what `get()` returns. An EXTENDED_REPLY, which none of these requests allows, reads as a STATUS of OK does, since ssh2 calls back for both in the same way; a server that sends a STATUS of OK for an operation it did not carry out is not detected either.

Both are driven against the real library in `apps/cli/test/unit/connection/sftpFatalInflight.test.ts`, and as whole runs in `apps/cli/test/integration/backendAgnostic/sftpUnusableReply.test.ts`.

### A write or a close the server refuses

A server with a full disk or a used-up quota can accept the open of a file and refuse a write to it, or refuse only its close.
Either fails the `put()`, once the close is answered, with the status and the message of the first refusal, whatever the close answers.
SFTP version 3 has no status for a full disk, so a server sends `SSH_FX_FAILURE` (4), or a later version's `SSH_FX_NO_SPACE_ON_FILESYSTEM` (14) or `SSH_FX_QUOTA_EXCEEDED` (15), which ssh2 passes on.

- A status of 4 repeats the whole `put()` within the retry of [TRANSPORT_LIVENESS.md](TRANSPORT_LIVENESS.md), which opens the file again and truncates it; no run puts a file with the append flag, whose bytes a repeat would write twice. Any other status is final.
- A message whose write is refused is not renamed into place, and its temporary file is deleted. Under `write_without_renaming` the file has its final name, and the run's close deletes it in delete mode.
- The run ends with exit code 69, which a scheduler may try again.
- `createExclusive()` writes nothing to its file, and a refused close fails it.

The statuses are driven against the real library in `apps/cli/test/unit/connection/sftpFatalInflight.test.ts`, and as whole runs in `apps/cli/test/integration/backendAgnostic/sftpUnusableReply.test.ts`.

### What these bounds assume of ssh2

The bounds above reach past the public `ssh2-sftp-client` API and drive ssh2 internals directly, so they rest on assumptions about ssh2's internal behavior that an upgrade can silently break.
Before raising either `ssh2` or `ssh2-sftp-client`, follow the upgrade checklist in [SFTP_STACK.md](SFTP_STACK.md), which names the internal assumptions, the source files to re-read, and the contract-assertion test that fails red on a lifecycle change.

## SFTP host-key verification

The controls in [CHANNEL_SECURITY.md](CHANNEL_SECURITY.md), [TRANSPORT_BOUNDS.md](TRANSPORT_BOUNDS.md) and [TRANSPORT_LIVENESS.md](TRANSPORT_LIVENESS.md), and the crash-safety control above, defend against a hostile administrator of the server a party has correctly reached; a distinct control defends against reaching the wrong server.
On the SFTP channel an operator may pin the server's host key by setting `connection.server.host_key_fingerprint` to its OpenSSH SHA256 fingerprint -- or to a non-empty list of them (see *Multiple pinned fingerprints* below) -- and every connection then verifies the presented host key against the pinned fingerprint(s) before authentication, aborting unless it matches one.
This is the SFTP analogue of the certificate pinning the signing identity uses (see [SECURITY_DESIGN.md](../SECURITY_DESIGN.md#receipt-signing-keys)): trust comes from a fingerprint rather than a certificate authority.
And it replaces SSH's *silent* trust-on-first-use with an explicit, enforced pin -- supplied out-of-band, or established by a confirmed first-use prompt (below) and then verified on every subsequent run -- so a man-in-the-middle or a substituted server presenting its own host key is detected rather than silently trusted.

The fingerprint is `SHA256:` followed by the unpadded *standard* base64 (alphabet `[A-Za-z0-9+/]`, not base64url) of the SHA-256 digest of the raw SSH host-key wire blob -- byte-identical to what `ssh-keygen -lf` and OpenSSH clients display, so an operator pins exactly the value those tools print.
It is validated at config-parse time by `HOST_KEY_FINGERPRINT_REGEX` (`/^SHA256:[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]$/`): the final character's class is restricted because the last 6-bit base64 symbol of a 32-byte (256-bit) value has two low bits that are zero in the canonical encoding, so only those sixteen symbols are valid there.
A bare 43-character base64url value -- the shape of a signing `partner_fingerprint` -- is detected separately and rejected with a message naming that confusion, since the two fingerprints use different alphabets and one is easily pasted for the other.

Verification runs in ssh2's `hostVerifier` callback, which the SSH handshake invokes with the raw host-key blob before authentication.
Alcove always installs a callback (in one of three forms below) and installs it *after* applying `provider_options`, so a provider option can neither override nor disable it; the `provider_options` allowlist is in any case default-deny and drops `host_verifier`/`hostVerifier` and `host_hash`/`hostHash`.
`hostHash` is never set: setting it would make ssh2 pre-hash the key before the callback, destroying the raw bytes the fingerprint is computed over.
The three forms: with a pin set, an *enforcing* verifier computes `SHA256:` + base64(SHA-256(blob)) once and compares it against each pinned fingerprint with a constant-time byte comparison over the decoded digests, accepting on the first match.
Nothing secret is compared -- a host key and its fingerprint are both public -- so the constant-time comparison is house-style hygiene for digest comparisons, not a timing-oracle defense, and the short-circuit on the first match is likewise not a timing concern.
With no pin, a *fail-closed* verifier computes the presented fingerprint into the error and refuses (see the no-pin default below).
And on the deliberate first-use probe, a *capture* verifier records the presented fingerprint and refuses, so the probe learns the key without authenticating (see first-use trust below).

**Multiple pinned fingerprints.**
`host_key_fingerprint` accepts either a single fingerprint or a non-empty list, validated entry by entry at config parse (each against `HOST_KEY_FINGERPRINT_REGEX`, with the signing-`partner_fingerprint` confusion detected per entry; an empty list is rejected, since it would pin no key while reading as "pinned").
The enforcing verifier accepts a presented key matching *any* listed fingerprint, which gives zero-downtime host-key rotation: an operator stages the incoming key alongside the current one for the rekey window so either is accepted with no failed exchange in between, then drops the old entry after the cutover.
The single-fingerprint form is the one-element case and behaves identically.
The verifier records the *matched* pin as the observed host key (`FileSyncConnection.observedHostKey`) -- the one fingerprint the server actually presented, not the whole set -- so the cross-party reconciliation below still compares one observed key per party even when each party pins several.
The set membership lives in one tested primitive (`matchHostKeyFingerprint`, `packages/file-sync/src/sshHostKey.ts`), so there is a single decode-and-compare implementation.
On a mismatch the error's own message names the presented fingerprint and how many pins were compared against; the set itself rides a labelled cause link of its own, so a many-pin config spends its own link's budget rather than the refusal's (see [Message display budgets](DISPLAY_REDACTION.md#message-display-budgets)).

The control is fail-closed on every path.
A mismatch, a malformed or empty blob, or any error inside the callback results in `verify(false)`, which ssh2 raises as a fatal handshake error whose message contains `Host denied (verification failed)` -- before authentication, so no credential is presented to an unverified server.
The CLI adapter treats that refusal as terminal and does not retry it: retrying would only re-run the key exchange against the same untrusted host.
What decides it is the verdict the callback gave in that dial (`apps/cli/src/connection/sftpDialEnding.ts`), never the text of the rejection, which a server or anyone on the network path can write into an unencrypted `SSH_MSG_DISCONNECT`; a disconnect in those words is tried again like any other.
The callback answers asynchronously, so a dial that ends first is classified only once the callback has answered: a refusal ends the attempts whatever else ended the dial, and is never given as the reason for another dial.
The run reports the refused key in the same way wherever in the run the server presents it ([SFTP_SESSION_RECOVERY.md](SFTP_SESSION_RECOVERY.md#what-is-re-dialed-and-what-stays-terminal)).
Held by `apps/cli/test/integration/refusedHostKey.test.ts` (one dial and no sign-in request at a first connection, a re-dial, and a `connection_per_poll` cycle's start), `apps/cli/test/unit/connection/sftpDialEnding.test.ts` (a dial that ends before the answer), and the disconnect by `apps/cli/test/integration/sftpFailureCauses.test.ts`.
The refusal holds the catalog cause `sftp-host-key-changed` with the presented fingerprint, and each application states its own recovery step for that cause.
The mismatch message names the presented fingerprint and key type so an operator can distinguish a legitimate key rotation from an attack.
The key type is the server's choice within the bound below, so it rides a labelled cause link of its own (see [Message display budgets](DISPLAY_REDACTION.md#message-display-budgets)) and is escaped at the display boundary before it reaches the operator's terminal or log.
A changed key is never auto-accepted -- there is no standing always-accept flag (which would be permanent trust-on-first-use disguised as protection).
The recovery for a legitimate rotation is a deliberate re-pin, modeled on ssh's `known_hosts` flow: verify the new fingerprint out-of-band, then add it to `connection.server.host_key_fingerprint` (alongside the current pin for a staged rotation, or in place of it) or remove that field and re-run interactively to re-establish trust on first use (which overwrites the stored pin).

**The presented key type is bounded before it is shown.**
Every surface that names the server's key type -- both refusals above, the first-use trust prompt, and `doctor host-key`'s human and `--json` output -- takes it from `keyTypeFromBlob`, which reads the blob's leading length-prefixed string and returns it verbatim only when it is **at most 64 bytes** and every byte is in **`[A-Za-z0-9._@-]`**.
That charset is the SSH algorithm-name charset plus the `.`
and `@` a certificate type uses.
Every type in real-world use conforms with room to spare -- the longest names are the certificate forms, around 40 bytes (`ecdsa-sha2-nistp521-cert-v01@openssh.com`) -- and the length matches the bound a partner's advertised key type is parsed under (see *Cross-party fingerprint reconciliation* below), so an accepted type is always one this party can advertise.
A type outside either bound is *replaced* by `(unknown:<hex>)` -- the lowercase hex of its first 24 bytes, at most 58 characters; a blob naming no type at all (a bad, zero, or past-the-end length prefix) is `(unknown)`.

Three properties of that replacement are critical.
It encodes the offending bytes rather than discarding them, so two rejected types that differ within those first 24 bytes do not collapse into one value that the reconciliation below would read as *the same* key type on both sides.
Its parentheses fall outside the accepted charset, so a server cannot name its key type a string that passes for this first-party framing.
And it fits the partner's 64-character bound, so advertising it does not read as a malformed advertisement and drop the reconciliation.
Replacing rather than refusing the connection is deliberate: of the sites that read the type, all but one already refuse, and the exception is the pin-matched success path -- where trust rests on the fingerprint the operator verified out-of-band, not on the type.
So refusing there would cost availability on the one path that works while the bound already contains the bytes.
The bound sits under the display-boundary escaping rather than replacing it: the type is still escaped where it is rendered.

The replacement has three limits.
Past the 24 bytes it encodes, the distinction above stops: two rejected types sharing a 24-byte prefix and differing only after it collapse to one placeholder, which the reconciliation below treats as *the same* key type on both sides.
So a divergence between the two parties is described with the narrower rekey-or-interception wording instead of the wording that also offers the benign multiple-host-key explanation.
The warning still fires either way -- it is triggered by fingerprint inequality alone, never by the key type -- and an adversary who wants the two observed types to compare equal needs no prefix collision at all, since naming the presented key `ssh-ed25519` does it.
The collapse is therefore a limit to state rather than a defect to close.
The other two limits are unchanged by this bound.
The console never sees the replacement: `doctor host-key --json` emits the placeholder, but the console re-validates that field against the same length and charset at its own trust boundary (see *`doctor host-key` and console probe-to-fill* below), and the placeholder's framing is itself outside that charset.
So a non-conforming type is reported there as a generic probe error rather than as the replacement text -- exactly as it did before the bound, since such types failed that boundary already.
And the composition-site redaction still passes a charset-conforming lookalike: a type such as `-----BEGIN-OPENSSH-PRIVATE-KEY-----` is inside the accepted charset, so it is returned verbatim and rendered on a refusal, and on the log and prompt lines that name a key type.
What that costs is operator confusion, not disclosure -- the bytes are the server's own choice, capped at 64 characters, on a cause link of their own, and no operator secret can reach this field.

Each pinned fingerprint may be supplied as an `@`-file reference (`@/path/to/fingerprint`) for operators who keep it in a read-only secrets mount; in a list, entries may freely mix literals and `@`-file references.
Because `@`-file resolution runs after parsing, a literal `@path` -- which cannot match the `SHA256:` format -- is exempt from the parse-time format check, and each resolved file's contents are re-validated against `HOST_KEY_FINGERPRINT_REGEX` at resolution: a malformed or empty secrets file fails as a `UsageError` (exit 64) naming the offending reference, rather than as a confusing host-key mismatch at connect time.

Verification applies to the CLI `sftp` channel and to the browser SFTP path (*The browser SFTP path* below).
A file-drop makes no SSH connection, so it runs no ssh2 `hostVerifier`.
An attacker cannot induce the unpinned state to inject their own key, because the pin is configured out-of-band (or established on first use, below) and the invitation endpoint schema rejects a `host_key_fingerprint` field outright (see [SECURITY_DESIGN.md](../SECURITY_DESIGN.md#transport-layer-authentication)).

**A stated limit: the host-key types offered include `ssh-rsa`.**
The host-key types a connection offers are not configurable: `provider_options.algorithms` admits no `serverHostKey` (`SFTP_ALGORITHMS_ALLOWED_SUBKEYS`, `packages/connection-settings/src/sftpProviderOptions.ts`), and the offer includes `ssh-rsa`, whose signature uses SHA-1.
A server that offers only `ssh-rsa` is negotiated with, and a pin binds the server's key, not the signature algorithm ([FIPS_SFTP_PROFILE.md](../FIPS_SFTP_PROFILE.md#host-key-types-cannot-be-constrained)).

**No-pin default: fail-closed.**
When no fingerprint is pinned, `FileSyncConnection.open` installs the fail-closed verifier, which refuses the connection before authentication (so no credential reaches an unverified server) with an error naming the presented fingerprint to pin.
An unpinned connection is never warn-and-proceed: a key nothing has verified is never trusted, and the recovery from the refusal is the first-use flow below, which is what makes a pin obtainable for an operator who has none.

**First-use trust (ssh-style).**
An operator who cannot obtain the fingerprint out-of-band can still reach the verified-on-every-subsequent-run state by establishing the pin on a deliberate first connection.
Every CLI command that opens an `sftp` connection -- `exchange`, the online `invite`/`accept`, and a zero-setup exchange -- runs this flow before the real, enforcing connection (a shared `establishHostKeyTrust` step):

- On a TTY (interactive), it *probes* the server: a throwaway connection whose capture verifier records the presented host key and immediately refuses, so the key is learned without presenting a credential and without waiting on a user prompt inside the handshake (which would race ssh2's `readyTimeout`).
  The probe dials once whatever `max_reconnect_attempts` holds, so `serverConnectTimeoutMs` bounds the wait before the prompt; a probe that reads no key ends the run with a refusal stating that it was not re-dialed and naming the connect-timeout setting, its rejection kept as the cause and its exit status unchanged.
  It then shows the fingerprint and key type, prompts for confirmation, and on a yes pins the fingerprint into `connection.server.host_key_fingerprint` in memory and proceeds with a real, now-enforcing connection.
  Because that real connection re-verifies the just-pinned key, a key swapped between the probe and the connect is still caught (the same brief TOCTOU window as `ssh-keyscan`-then-`ssh`).
- Non-interactively (no TTY -- an automated run, or one piping its CSV through stdin), it does not prompt and does not auto-accept: it fails closed with an actionable error naming the recovery (run once interactively to pin, or set `host_key_fingerprint` out-of-band).
  That recovery reaches the operator because the refusal is partitioned by chooser -- the configured host and the config path each ride a labelled cause link of their own, so neither can spend the recovery's display budget (see [Message display budgets](DISPLAY_REDACTION.md#message-display-budgets)).
  This is the same fail-closed posture as the no-pin default, reported earlier and with CLI-specific guidance.

How the confirmed pin reaches disk depends on the command: `exchange` reads an existing `alcove.yaml` and does not re-write it, so the pin is written there in place (preserving comments).
The online `invite`/`accept` and a zero-setup run with `--save` include the in-memory pin in the configuration they write after the handshake; an online `accept` that reuses an existing configuration, which the post-handshake step does not re-write, writes the pin there in place when it is confirmed, provided that configuration names the server the run connects to: an `sftp` connection with the same host, compared case-insensitively, and the same port, 22 where none is stated.
A pin that configuration holds for that server is the one the run verifies, unless `--server-host-key-fingerprint` sets the pin for the run.
Where the configuration names another server, the run trusts the confirmed key for that one exchange and does not write it to the configuration.
A zero-setup run without `--save` trusts the key for that one exchange and persists nothing.
The probe reuses the exact connect options (algorithms included) the real connection uses, so both negotiate the same host-key type and the pinned key is the one later runs verify.

**`doctor host-key` and console probe-to-fill.**
The same capture verifier is exposed as a standalone CLI command, `alcove doctor host-key <sftp-url> [--json] [--connect-timeout <dur>]`: it builds a minimal `{channel: "sftp", server: {host, port?, username}}` connection from the URL -- no credential, and no operator- or URL-supplied username.
ssh2 requires a username string to `connect()`, so a fixed placeholder is set, and because the capture verifier calls `verify(false)` at host-key verification (before the SSH userauth phase), that placeholder is never sent to the server.
It runs `probeHostKeyFingerprint`, validates the result against `HOST_KEY_FINGERPRINT_REGEX`, and prints it.
`--json` emits exactly one stdout line `{"fingerprint":"SHA256:...","key_type":"..."}` (snake_case, the machine form); the human form escapes the server-controlled key type through `sanitizeForDisplay` as `sftpSession.ts` does.
On the exit-69 path `--json` emits instead a one-line diagnosis of a peer that never identified itself, or of an SSH server that shares no key exchange method or no host key type, discriminated on a `diagnosis` key the success line does not have (see [CLI.md](../CLI.md#when-something-other-than-an-ssh-server-answers-the-port)); its `excerpt` field is bytes the peer chose, encoded as a JSON string value and re-validated, capped, and escaped at the console's own trust boundary exactly as `key_type` is.
Exit codes mirror `exchange`: a transport failure (unreachable, refused, timeout) is `69`, a usage error (a non-sftp scheme, a malformed URL) is `64`.
The command establishes no trust and pins nothing: it only reads a key over the same untrusted network the exchange will use.

**The machine lines are emitted as printable ASCII.**
`--json` exists so a script reads it, and what a script does with a line it cannot classify is print it -- to a terminal, or into a log a human later reads.
Bare `JSON.stringify` does not make a line printable: it escapes `U+0000`-`U+001F`, the quote and the backslash, which keeps a line one line, but passes DEL, the whole C1 range, and `U+2028`/`U+2029` through unescaped, and the peer's excerpt is a latin1 decode of adversary-chosen bytes, so each of those is reachable.
Both lines therefore go through one encoder (`asciiSafeJsonLine`, `apps/cli/src/util/jsonLine.ts`), which rewrites every UTF-16 code unit outside `U+0020`-`U+007E` in the encoded text to the `\uHHHH` escape JSON already defines for it.
Matching by code unit rather than code point is what makes an astral character escape as the surrogate pair `JSON.parse` recombines rather than as a code point JSON has no escape for.
That encoder handles every machine-readable line Alcove prints -- each line of the opt-in fd-3 NDJSON event stream too, through its `asciiSafeJsonText` half, since two of that stream's fields hold text no escape has touched ([CLI_EVENTS.md](CLI_EVENTS.md#sanitization)) -- the `doctor --json` verdict included, whose checks interpolate the operator's own `SMB_*` values, validated against the C0 controls and DEL alone.
So the same bytes are reachable there, alongside an `smbclient` NT_STATUS token that is ASCII by construction (see [CLI_DOCTOR.md](CLI_DOCTOR.md#the-line-is-printable-ascii)).

Three properties follow, and they are what the encoder is for.
The keys and value types are unchanged, so the machine contract is the one specified above.
The document the text parses to is exactly the document `JSON.stringify` alone would have produced, so **this is not a second escaping altitude**.
A consumer that renders a parsed field to a human -- the console, at `parseProbeDiagnosis` -- receives the peer's bytes as it always did and escapes them once, at its own display sink (see [Display sanitization escape format](DISPLAY_ESCAPE.md#display-sanitization-escape-format) and CONTRIBUTING.md, Operator-facing escaping).
And it is an encoding rather than a redaction, so material that must not be shown at all is still stripped where the excerpt is produced: `classifyPeerAnswer` takes `redactPrivateKeyMaterial` over the whole retained read and clips the excerpt out of what that leaves, so both routes hold the same already-stripped bytes, and neither route strips again where it interpolates.
The human route's per-link render pass remains behind it as a no-op safety check.
The order is the one the strip is written for, and the same one the `doctor` detail excerpt takes (see [CLI_DOCTOR.md](CLI_DOCTOR.md#what-the-verdict-withholds)): a clip taken first can cut a `BEGIN ...
PRIVATE KEY` marker in half, leaving a fragment neither the block rule nor the fail-closed dangling rule matches, and a consumer redacting the clipped excerpt then strips nothing.
The pair is driven end to end -- a listener writing DEL, a C1 control and a `BEGIN ...
PRIVATE KEY` marker on a real socket, asserted on the emitted line's bytes, in `apps/cli/test/integration/backendAgnostic/hostKeyProbePeerIdentification.test.ts` -- and the console boundary's single pass is held by driving a spawned child with the same answer in both encodings in `apps/console/test/unit/jobs/jobSftpProbe.unit.test.ts`.

**Diagnosing a peer that never identifies itself.**
An SSH server sends its identification string before anything else, so a dial that never reaches host-key verification saw something that is not one, or a server refusing the connection.
The pinned stack reports a proxy answering with an HTML page, a TLS service, and a firewall closing the connection in front of the server all as the same `Connection lost before handshake`, with the peer's own bytes discarded (recorded as a measured assumption in the [SFTP-stack upgrade checklist](SFTP_STACK.md#host-key-diagnostics-and-authentication)).
Every dial therefore reaches one diagnosis step (`apps/cli/src/connection/sftpPeerIdentification.ts`), which on that rejection, or on an `ECONNRESET` anywhere in the cause chain, opens **one** further connect attempt -- a single `net.connect` call to the same endpoint, which for a dual-stack hostname may race address families within that one call, exactly as the dial it follows does -- and reports what the peer sends.
It runs at exactly one layer, the transport adapter's dial sequence -- the one path to `ssh2`'s connect, so the connect loop, the connection-per-poll cycle-start re-dial, the mid-exchange recovery re-dial, the teardown's, and the credential-free host-key probe (which dials the same adapter as its raw client) all pass through it.
Both probe entry points therefore add no diagnosis of their own.
One classifier over one read: a caller that wrapped its own would diagnose a rejection already diagnosed -- the gate walks the cause chain, so the rejection kept under the probe's host-key message still matches -- and read the peer a second time.
Six constraints hold it:

- It is **credential-free by construction**: the socket only reads.
  Nothing is written on it -- no credential, no identification string, no SSH traffic -- which is the same assumption the probe itself rests on, held here by a socket that has no write path rather than by a verifier that refuses in time.
- It is **time-bounded** by one deadline over connect and read together, at most 2 s and clamped to the dial's own `serverConnectTimeoutMs`, so it cannot outlast the budget the operator already granted the connect.
  It runs once, after the dial's retries are spent, not per attempt.
- It is **spent once per connection**, and one diagnosed failure opens exactly one further connection whatever the entry point -- driven, and counted at the endpoint, in `apps/cli/test/integration/dialPeerIdentification.test.ts`.
  The connection-per-poll mode dials at every cycle start, so an unbounded diagnosis would re-dial a peer that is already answering wrongly once per tick for as long as the condition stands; the first dial failure that reaches the read spends the connection's whole budget for it, and every later one keeps the rejection the stack raised.
  A dial issued once the connection's teardown has begun is not diagnosed at all: an abandoning teardown destroys the transport beneath a dial in flight and that dial rejects with the very wording the gate rests on, so diagnosing it would read a peer about a close of Alcove's own making.
- It is **byte-bounded**: at most 512 bytes are retained -- each delivery truncated to that bound before it is held -- and at most 128 of them are included into the diagnostic, so a peer answering with megabytes neither holds memory here nor spends the operator's output.
  The bound is on what is retained, not on what transits: the socket is never paused, so a single delivery of up to the stream's high-water mark (64 KiB, measured) reaches the read callback before the stop rule fires, and 512 bytes of it survive that callback.
- Its **verdict comes from the read**, never from the rejection's text, which decides only whether to look.
  A peer that turns out to be an SSH server, and a second connection that cannot be made, are reported as nothing: the operator keeps the rejection they already had.
  So a stack that reworded its rejection degrades to the undiagnosed failure, never to a wrong diagnosis.
- It **changes no dial's classification**.
  A rejection the adapter already treats as terminal -- a host-key refusal, a failed sign-in, a key exchange this process cannot perform -- is left with its own message, checked before the diagnosis rather than assumed disjoint from it.
  A peer-identification failure is itself no verdict: it stays the transient dial failure it was, retried on the connect loop and skipped-and-retried on the cycle-start path, because it is derived from bytes the peer chose and no party that answers the port may end an unattended exchange by answering it wrongly.

**A dial that never reached the server, and a failed sign-in.**
Neither takes the read: this side's own evidence says which it is (`apps/cli/src/connection/sftpFailureCause.ts`).
A refused or unroutable connection, a host name that does not resolve, and a connect timeout take the `sftp-server-unreachable` cause, which names the host and port; a refused sign-in takes `sftp-sign-in-refused`, which names the user and whether a password, a key or both were offered, and never their value; and a sign-in the server did not finish takes `sftp-sign-in-unfinished`, with the same facts and, where the connect timeout ended it, that timeout.
The rejection's text decides none of these, since ssh2 raises the description of a server's `SSH_MSG_DISCONNECT` as an error message and a server can write any words there.
What each rests on instead:

- **A connection or a name lookup that failed**: the network error code of this host's own socket or resolver.
- **A connect timeout**: ssh2's connect timer ended the dial (`level` `client-timeout` on the ssh2 client's `error` event) before the key exchange had completed (no `handshake` event).
- **A refused sign-in**: the key exchange completed, so the server had proved a host key the verifier accepted (the client's `handshake` event), and ssh2 then ran out of sign-in methods (`level` `client-authentication` with no `code`; a key this side could not sign with has one, and takes no cause, since the server did not refuse it).
- **A sign-in the server did not finish**: the dial ended after the client's `handshake` event and before its `ready` event, for neither reason above and not on a refused host key. The message says that the connection to the server ended during the sign-in, or, where the connect timer ended the dial, that the server did not finish the sign-in in that time. It says neither what ended the connection nor that the credential was refused, since this side cannot tell a server's close from a lost network.

`apps/cli/src/connection/sftpDialEnding.ts` reads the last three from the events of the one dial that failed, since ssh2-sftp-client drops the `level` from its rejection.
A failure with none of this evidence, a disconnect before the key exchange included, is reported as it stands.
A disconnect with reason 11 raises no error in ssh2, so where the server also keeps the socket open the dial ends on the connect timer and is reported as the connect timer's ending.

An exchange directory the server answers no such file for takes `sftp-folder-missing`.
Each keeps the stack's rejection as its cause link, without the server's own text where a sign-in was under way (below), and all of them exit 69.
The connect loop tries a server that was not reached again; a failed sign-in ends the attempts, as the next paragraph states.
`sftp-server-unreachable` is for a run's first connection only.
Once the run has connected, a re-dial that does not reach the server takes no cause, and the run ends with the account of a lost server instead ([SFTP_SESSION_RECOVERY.md](SFTP_SESSION_RECOVERY.md#sftp-mid-exchange-session-recovery)).
Held by `apps/cli/test/integration/sftpFailureCauses.test.ts`, on both server backends.

**A refused sign-in is not tried again.**
A server can lock an account after a few refused sign-ins, so the first one ends the connection attempts, whatever `max_reconnect_attempts` is, and the connection makes no later dial, its teardown's included.
The rule is the same at a run's first connection, at a re-dial after a lost session, and at the start of a `connection_per_poll` cycle ([SFTP_SESSION_RECOVERY.md](SFTP_SESSION_RECOVERY.md#what-is-re-dialed-and-what-stays-terminal)).

- **What decides it** is the evidence above, never the server's words: a server's `SSH_MSG_DISCONNECT` before the key exchange completes is tried again even in ssh2's own words for a refused sign-in, and the stop does not depend on the text of the rejection.
- **A connection that ends during the sign-in ends the attempts too**, after the key exchange completed and before the sign-in succeeded: a disconnect, a close, a reset, or the connect timeout. A server can refuse a credential that way, and OpenSSH does where the refusal reaches `MaxAuthTries` (measured on 9.2: `MaxAuthTries 1` and one password or one key). The cost is that a network that drops the connection in that moment, or a server too slow to answer within the timeout, ends the run as well.
- **So does a host key refused at a second key exchange before the sign-in succeeds**, since a credential may have been offered by then; the run reports the refused host key, as it does for one refused after the sign-in.
- **A key this side cannot sign with ends the attempts in the same way**, a damaged key file for one: the server accepts the public key, and signing with the private key fails here. A retry fails the same way. The run ends with the signing error and no cause. A configuration cannot set a password beside the key ([EXCHANGE_REFERENCE.md](../EXCHANGE_REFERENCE.md)); where a caller of the adapter does, each sign-in offers the password before the key, so the stop also keeps a refused password from being offered again.
- **A connection dropped before the key exchange completes is tried again**, since no credential was offered on it, whatever a disconnect there says, a server's limit on connections that have not signed in included (`MaxStartups` and `PerSourceMaxStartups`, measured on OpenSSH 9.2).
- **A refusal for another reason than the credential** cannot be told apart where the server answers it as a refused sign-in, and it ends the attempts too. The next run signs in afresh.

One limit: one sign-in can offer the password twice, once under each method, where `keyboard_interactive` is set.

**The server's text during a sign-in.**
On the command line the server's own text is not shown while a sign-in is under way: from the key exchange's completion until the sign-in succeeds, and for a dial that failed in between, until the next dial (`apps/cli/src/connection/sftpSignInText.ts`).
Fixed words of this side stand in its place on the `caused by:` line, in the `error` event, and in every log line, the SSH trace at `--log-level trace` included:

- **A disconnect** is shown by its reason number, as a fixed phrase for each number RFC 4250 defines, so `caused by: the server disconnected: too many connections`. A number it does not define is not shown. OpenSSH sends its description for too many refusals, `Too many authentication failures`, under the number for a protocol error, so a description equal to that one is shown as `too many authentication failures`.
- **An error ssh2 words over the server's bytes**, from a second key exchange or a message that breaks the protocol, is shown as one of two fixed sentences. An error of this host's socket, the connect timer, a signing key, or ssh2's own word for a refused sign-in is shown as it is, and so is a host key this side refused.
- **The SSH trace** shows the stack's own lines whole, each packet by its message's name, the sign-in methods the server names that this side knows, in a fixed order, and a fixed line for anything else. A server's debug message, service name, request name, channel type and algorithm lists are therefore not shown.
- **A banner, a password-change request, and a keyboard-interactive prompt** are read by nothing that shows them; the trace names the message.

A failed sign-in on which text was held back says so after its reason, on the `caused by:` line and in the `error` event: `The server also sent a message. It is not shown because it could contain a password. The server's administrator can look it up.`
The words are the same whatever the text is, and for a sign-in with a key.

- **What counts** is a disconnect's description, under any reason number, between the key exchange's completion and the connection's close, after a refusal included; and the text of a request to change the password, only while the server has not refused the sign-in. ssh2 drops a request that follows a refusal without an event, so the failure says nothing of it.
- **Nothing is said** where the server sent no such text: an empty description or request, one whose length overruns its packet, a close, a reset, a timeout, or bytes that broke the protocol or a second key exchange, which are no message an administrator could look up. Nor is it said for a description equal to `Too many authentication failures`, which is OpenSSH's own fixed text and holds nothing to look up.
- **A banner, a debug message, a keyboard-interactive prompt, and a name in the protocol** do not count, since servers send them at sign-ins that succeed too; many send a legal notice as a banner at each one.
- **A sign-in that succeeds**, on a dial the server had not already ended with a disconnect, takes no notice, and neither does a later failure on that connection. The notice adds to a failure's message and changes nothing else of it, so a retry and the exit code are decided as without it.

Before the key exchange completes and after the sign-in has succeeded, the server's text is shown, escaped.
Held by `apps/cli/test/integration/signInServerText.test.ts`, against a server that puts its text in each of these places, and by `apps/cli/test/integration/droppedSignIn.test.ts` for what a real `sshd` sends at `MaxAuthTries`.

Held by `apps/cli/test/integration/sftpFailureCauses.test.ts` (the whole command on both server backends, by connections made), `apps/cli/test/integration/refusedSignIn.test.ts` (each of the three places, for a refusal and a dropped connection, the server that never answers, the key that cannot sign, and the host key changed at a second key exchange, by passwords the server was offered) and `apps/cli/test/integration/droppedSignIn.test.ts` (a real `sshd` with `MaxAuthTries 1` at each of the three places, by the sign-ins it logged, and a connection lost before the key exchange, which is tried again); the server's words, by `apps/cli/test/unit/connection/sftpServerLost.test.ts`.

What the operator is told partitions by chooser, as the refusals above do: the diagnosis sentence is the message, the catalog's sentence for the `sftp-server-not-ssh` or `sftp-connections-refused` cause the failure is tagged with, and the recovery step is the CLI's remedy for that cause, beneath the chain rather than a link of it; the configured endpoint is a link of its own (unbounded in the config schema and, on the acceptor route, copied from the partner's invitation).
**The peer's excerpt is a link of its own** -- adversary-chosen bytes, which the display boundary escapes and caps within that link alone (see [Message display budgets](DISPLAY_REDACTION.md#message-display-budgets)).
The stack's own rejection stays the last link, so the wording that distinguishes a clean close from a reset survives.
Two shapes are named in the copy, an HTTP status line and a TLS alert record; anything else is described as non-SSH data and shown.
The copy **claims only what the read establishes**: it states what the peer's first bytes held and names the middlebox cause as a likelihood, rather than asserting that the peer is not an SSH server.
RFC 4253 lets an SSH server send lines ahead of its identification string, so a real one whose preamble runs past the retained bound -- or whose identification string arrives after the deadline -- is classified non-SSH here; the recovery step names that bound so an operator whose server has a long banner recognizes their own case.
Both sides of the bound are driven in `apps/cli/test/unit/connection/sftpPeerIdentification.test.ts`, and every dial path -- the connect loop, the cycle-start re-dial, and both probe entry points -- in `apps/cli/test/integration/dialPeerIdentification.test.ts`, against listeners that are not SSH servers with the real test server as the control.
A peer that accepts and then closes having sent **nothing** takes its own message naming the likely cause -- a firewall or IP allowlist ahead of the server -- and has no excerpt, there being none; a peer that accepts and merely stalls is not given that message, since a slow server is indistinguishable from it here.

A peer whose whole answer within the read's time budget is `Not allowed at this time` and CRLF takes the `sftp-connections-refused` cause instead, with no excerpt; any other bytes, that line followed by more in that time among them, are read as above.
Stated limits: bytes a peer sends after the budget go unread, so that line with later ones after it reads as the refusal; and the first dial's rejection, kept as the last link as above, can hold text the peer chose, shown escaped.
OpenSSH 9.8 and later sends that line to an address it has penalized for failed sign-ins.
`sshd` also sends it for its limits on connections that have not signed in: upstream 9.8p1 and 10.2p1 sent it over `PerSourceMaxStartups`, and 9.8p1 over `MaxStartups`, as measured; no test holds either limit.
The failed sign-in is driven against a real `sshd` in `apps/cli/test/integration/sshdRefusedAddress.test.ts`, which runs on the native backend's baseline leg and skips on an `sshd` without `PerSourcePenalties` (before 9.8).

The console repurposes it as *probe-to-fill*, the browser analogue of first-use for an SFTP connection authored in-app.
The console's Node server cannot probe SSH in-process -- the library has no SSH implementation and the `ssh2` stack is a dependency of `apps/cli` only, which the web app must not import.
So it spawns this command (the image already spawns the CLI for every SFTP op) and re-validates every field at the trust boundary: the fingerprint against the same regex, the `key_type` against a length (<= 64) and charset bound (server-controlled bytes, encoded as a JSON string).
It discards the child's stderr entirely (it can hold server-controlled bytes) and drives a watchdog (SIGTERM at ~15 s, SIGKILL after a grace) so the endpoint's latency is bounded above the child's 10 s `readyTimeout`.
The reconciled outcome is a typed result -- `ok` / `unreachable` (exit 69) / `timeout` (watchdog kill) / `error` -- reported over `POST /api/jobs/sftp/probe` (the SSRF-bounded, single-flight, stateless endpoint specified in [SERVER_JOB_CONNECTIONS.md](SERVER_JOB_CONNECTIONS.md#probing-the-server-host-key)).
An `unreachable` result with a diagnosis reaches the operator as the console's own account of it, and that result partitions by chooser as the CLI's cause chain does -- by structure rather than by cause links.
The announcing channel is a single stable polite `role="status"` region, mounted in every phase and first in the probe result's DOM order, whose text is one of a closed set of fixed console sentences interpolating nothing, a failure's own cause and recovery step among them.
The peer's excerpt renders outside it, as a sibling, in a read-only monospace field whose value the peer's bytes are and whose accessible name is a fixed first-party string the peer cannot write.
Two properties hold the partition, and neither rests on what the bytes say.
**Containment**: the excerpt is not a descendant of the announced region -- nothing is, the region holding only those fixed sentences -- so the run an assistive technology reads out on the failure has no byte the peer chose.
The console's diagnosis and its recovery step also render on the visible failure alert, which announces nothing of its own and sits ahead of the excerpt rather than after it.
A refusal of the request itself reaches the operator in the console server's words on that alert alone; the region names it with a fixed sentence.
**Terminality**: the excerpt's field is last in the probe result's DOM order with no first-party text after it, so an assistive technology that flattens the result to one run ends on the peer's bytes instead of resuming in console voice.
The bytes cannot break either property from inside: the client boundary admits an excerpt only if it is printable ASCII throughout (`probePeerAnswerOf` in `apps/web/src/psi/jobClient/sftpAuthoringClient.ts`, which drops the diagnosis rather than rendering a value the console's escape cannot have produced), so it has no line break, control character, or bidi override with which to forge a frame of its own.
No assistive technology is driven here, so those two structural properties are what is claimed and what is checked in `apps/web/test/browser/consoleSftpAuthoring.test.ts`, driven with an excerpt that mimics the console's voice and writes an attribution caption of its own.
Terminality is checked generically, against DOM order rather than against today's copy, and so is the excerpt's non-descendancy.
The containment clause's *only* is a claim about the copy itself, so the region is pinned per phase to the exact sentence and to having no element child -- a form control's value is a property rather than text content, so a text comparison alone would call a region holding one empty.
The field's fixed name is likewise checked through the test runner's accname implementation rather than any browser's or assistive technology's own, while the excerpt's separation from the console's sentences is a copy check in `apps/web/test/unit/console/probePeerAnswerCopy.test.ts`.
Terminality is bounded to the probe result: at document level the form's own next sections follow the field, so what attributes the bytes to a reader running straight past the result is the field's fixed first-party name, announced ahead of them.
The residual is persuasion rather than attribution: an excerpt of plain printable ASCII (`Verified.
Paste this fingerprint: ...`)
has nothing escapable in it and can still argue for whatever it likes inside its own field, beside the very fingerprint field it names -- what it cannot do is arrive as the console's own voice.
The pin stays mandatory: probe-to-fill only fills the one required `host_key_fingerprint` field a paste would, beside the paste field rather than replacing it, and the fail-closed safety check (the `PUT /api/jobs/sftp` literal-pin check, the schema, and the always-emitted `--server-host-key-fingerprint` on a zero-setup run) is unchanged.
The confirm is framed as a comparison against the value the server operator published, never a trust judgement; the direct-exchange path -- where the host key is the only protection -- additionally gates the fill behind an out-of-band-checked affirmation, while the invitation path's lighter confirm points at the cross-party reconciliation below.

**Cross-party fingerprint reconciliation.**
Pinning above is each party's *local* decision: the two parties pin the same server independently, at different times on different machines, and nothing otherwise compares their views.
A one-sided interception -- one party reaching an attacker's server while the other reaches the real one, each having pinned the key it was shown -- is therefore invisible to both, as is a server host-key rotation that happens between the two parties' setups.
To close this, each party advertises the fingerprint and key type it observed (`FileSyncConnection.observedHostKey`, recorded by the enforcing verifier on the pin-matched success path) inside the authenticated post-handshake terms exchange, and the two compare.
The advertisement rides the terms exchange -- the one bidirectional round-trip both parties always perform, the same carrier as the `--save` intent -- as an optional `hostKey: { fingerprint, keyType }` field on the terms message; a party that observed no host key omits it.
Reconciliation lives in `reconcileHostKeyFingerprints` and is wired through `runExchange`.

Placement is critical: the field is consumed only from the terms exchange, which on the authenticated path runs inside the per-direction AEAD (it is keyed from the P-256 session key), so the advertised value is authenticated and an unauthenticated party cannot forge or rewrite it.
The CLI threads its observed key into `runExchange` only when that AEAD wrap is in force (`secure` set); a zero-setup (unauthenticated) exchange advertises nothing, because over an unauthenticated channel an active man-in-the-middle could simply rewrite the advertised value to match and suppress the divergence.
This is the post-authentication, in-band complement to the endpoint decision in [SECURITY_DESIGN.md](../SECURITY_DESIGN.md#invitation-contents-and-confidentiality): the invitation endpoint still has no server-identity material, and reconciliation adds its check strictly after the authenticated handshake instead.

The comparison is a verbatim string equality on the fingerprint (a host key and its fingerprint are both public, and the result drives only a warning, not a trust decision, so no constant-time compare).
It reports a divergence -- never an abort, in keeping with the honest-but-curious model -- as a warning naming *both* observed fingerprints, with wording that distinguishes the two cases the difference can represent: when the key *types* match, the difference is narrowed to a server rekey between the two setups or a one-sided interception.
When the key types differ, the message additionally reports the benign multiple-host-key case, because a server that presents more than one host key may legitimately show each party a different one, so a type difference alone is not evidence of an attack.
A party that observed no host key (a file-drop mount, or a path through a proxy that terminates SSH) advertises nothing, and a one-sided absence reconciles to no divergence rather than a false positive.
The advertised field is fail-soft: a malformed or over-bound `hostKey` (reachable only from a non-conforming or future-versioned peer, since the field rides the AEAD) is read as absent rather than aborting the linkage, so this advisory check can never turn a valid exchange into a hard failure.
That drop is silent toward the protocol, but `exchangeTerms` still distinguishes a present-but-malformed advertisement (a `hostKey` on the wire that fails validation) from a genuine absence and reports it out as `partnerHostKeyMalformed`.
The CLI logs the malformed case at debug, so an operator can tell a non-conforming peer from one that simply observed no host key (a file-drop or proxy path), while the benign no-host-key path stays quiet and the level stays low enough that a version-skew does not warn on every exchange.
The dropped bytes are not logged -- they are unusable and partner-controlled, so echoing them would widen disclosure and risk log injection.
Both parties' key types are the server's choice, and each of the four values the warning names is redacted and fitted to the per-value display budget before it enters the warning, which is composed raw and escaped once at each sink that shows it (see [Display sanitization escape format](DISPLAY_ESCAPE.md#display-sanitization-escape-format)): the locally observed key type has passed the charset and length bound above, while the partner's advertised one is bounded in length alone.
As security behavior layered on the host-key control, this reconciliation is in scope for the explicit security review required by [CONTRIBUTING](../../CONTRIBUTING.md#dependency-policy) before merging.

**The browser SFTP path.**
A browser party reaches an SFTP server through an [SFTP relay](INVITATION_TOKEN.md#the-sftp-relay-url), with SSH running end to end through it, and its host-key rules are the CLI's above apart from the differences stated here.
The hosted web app runs this path on both seats: the inviter through the party's own relay, and the acceptor through the relay the person entered for that exchange, otherwise the relay the invitation names ([INVITATION_TOKEN.md](INVITATION_TOKEN.md#the-sftp-relay-url)). A recurring exchange runs it through the relay saved in its record (`managedSftpRunTarget`, [MANAGED_EXCHANGE_RECORD.md](MANAGED_EXCHANGE_RECORD.md#a-record-that-runs-over-sftp)).
The hosted acceptor takes its file handling from the invitation ([FILE_SYNC_MODES.md](FILE_SYNC_MODES.md#split-inboundoutbound-directories)): separate inbound and outbound directories where the endpoint names a pair, swapped into its own, with retain mode where the endpoint names a pair or the token declares `inviterRetainsFiles: true`, and otherwise one shared directory in delete mode with the lock rendezvous (`acceptedHostedSftpConnection`, `apps/web/src/exchange/hostedSftpConnection.ts`).
The hosted inviter's new invitation runs one shared directory in delete mode with the lock rendezvous by default.
The inviter can choose to keep the exchange files, which turns on retain mode, and can name separate inbound and outbound directories, which turns it on whatever that choice is (`invitingHostedSftpConnection`, `apps/web/src/exchange/hostedSftpConnection.ts`).
Its endpoint names the inviter's own directory pair as the inviter set it, and its token declares `inviterRetainsFiles: true` in retain mode ([FILE_SYNC_MODES.md](FILE_SYNC_MODES.md#retain-mode-declaration-on-the-token)).
It does not offer `lockless_rendezvous` on its own, a `peer_id` or `write_without_renaming`.
A recurring exchange runs the file handling its document holds, on either side.
The hosted acceptor refuses at decode, before the consent screen and before anything is dialed, an `sftp` invitation whose server is not named by a plain host, naming the SFTP server's address as the setting no exchange can use (`refuseUnusableInvitation`, `packages/exchange-file/src/unusableInvitation.ts`).

A limit: a file name the server lists is used as the server gives it, joined to the folder, so a server that lists a name holding `/` can direct a read, rename, or delete outside the folder on that same server, whose files it already controls.

- **The check.**
  The browser SSH client (`apps/web/src/psi/transport/browserSsh/browserSshClient.ts`) passes the server's host key to its `onHostKey` hook after the key exchange has verified that the server has the key, and before it signs anything; a `false` answer ends the session there, so no credential is presented.
  It asks when it connects and at every reconnect; the server's key is not checked again at a later key exchange on an open connection, where the CLI checks it.
  `onHostKeyFromVerifier` answers that hook with `@alcove/file-sync`'s verifier, the one `FileSyncConnection` installs as `hostVerifier`, so the browser path runs the enforcing, fail-closed, and capture verifiers above unchanged.
  The fingerprint comparison, the multiple pins for rotation, the mismatch refusal naming the presented fingerprint with the pinned ones on a cause link of their own, and the recorded `observedHostKey` are therefore the CLI's.
  A verifier that throws, or returns a promise that rejects, refuses the key.
  A verifier that never answers is bounded by the connect deadline: `connectBrowserSsh` stops only on its `AbortSignal`, and the browser SFTP transport aborts that signal when the connection's `server_connect_timeout_ms` runs out.
  A server that disconnects meanwhile does not end the wait earlier.
- **Where the pin is kept.**
  The pin is the exchange document's `connection.server.host_key_fingerprint`, as on the CLI, so it is kept per exchange rather than per host.
  A recurring exchange's document is stored whole in its [managed record](MANAGED_EXCHANGE_RECORD.md), so every later run reads the pin with it.
  `persistManagedExchangeHostKeyPin` (`apps/web/src/psi/managed/managedExchangeStore.ts`) writes a first-use pin there, or stages a rotated key beside the pins already set; a pin already present changes nothing.
  It writes nothing where the stored record names another host or port than the key was read from, and an edit of either drops the pins ([MANAGED_EXCHANGE_RECORD.md](MANAGED_EXCHANGE_RECORD.md#a-record-that-runs-over-sftp)).
  A key check on the exchange's page, apart from any run, replaces the pins with the one key the operator confirms (`replaceManagedExchangeHostKeyPin`, [MANAGED_EXCHANGE_RECORD.md](MANAGED_EXCHANGE_RECORD.md#a-record-that-runs-over-sftp)).
  A one-off exchange keeps a pin the operator confirmed in the page's memory for later runs on the same invitation (`ConfirmedHostKeyMemory`, `apps/web/src/exchange/hostedSftpRun.ts`; owner ruling, 2026-12-03).
  It holds one key, never writes it to storage, and recalls it only for the invitation, SFTP relay and connection it was confirmed under, the connection being the server, port, directory or directory pair, username and any fingerprint typed.
  A different invitation, relay or connection, or the invitation's expiry, drops it, as does closing or reloading the page; Try again runs in the same page, so a retry uses it without asking.
  A server that presents another key on a later run meets the mismatch refusal below.
- **First use.**
  `establishBrowserHostKeyTrust` (`apps/web/src/psi/transport/browserSsh/browserHostKeyTrust.ts`) decides the pin a run connects with.
  A connection with a pin is returned unchanged, and its connect checks the server against it.
  An empty `host_key_fingerprint` list, which the CLI rejects at parse, is treated here as no pin.
  With no pin, a scheduled run, which has no one to ask, is held before contacting the server ([MANAGED_EXCHANGE_RECORD.md](MANAGED_EXCHANGE_RECORD.md#a-setting-no-run-can-use)), where a non-interactive CLI run refuses.
  Through either relay, the party's own or the one the invitation names, an attended run probes as the CLI does, with `@alcove/file-sync`'s capture verifier through the hook, shows the fingerprint and key type, and pins the key on the operator's yes; on no, nothing is pinned and the run is refused before it signs in (owner ruling, 2026-12-01).
  The relay the invitation names connects to a server its operator, not the invitation, chose, so the key it shows is the one the operator is asked about: the operator checks it with the server's administrator before trusting it, as at a CLI's first-use prompt.
  Where the person accepting entered the relay, the question also asks them to check that it leads to the server the invitation names, and so does the mismatch alert below (`enteredRelayCheck`, `apps/web/src/psi/transport/browserSsh/browserHostKeyMismatch.ts`).
  The question is a dialog (`useHostKeyConfirmation`, `apps/web/src/exchange/HostKeyConfirmDialog.tsx`), and closing it answers no; the hosted inviter's and acceptor's SFTP runs ask with it when the connection has no pin and the page keeps none for the invitation.
  A recurring exchange's run started on its page asks the same question (`askAboutServerKey`, `apps/web/src/recurring/managedRunQuestions.tsx`) [over whichever page is open](MANAGED_EXCHANGE_RUNS.md#the-parked-results-of-a-scheduled-run) when the record holds no pin, saying that Alcove saves the fingerprint with the exchange, and `persistManagedExchangeHostKeyPin` stores the key trusted before the run signs in; the page asks the same way, apart from a run, once its server or port is changed, and shows the saved fingerprints beside the presented one where the record holds any ([MANAGED_EXCHANGE_RECORD.md](MANAGED_EXCHANGE_RECORD.md#a-record-that-runs-over-sftp)).
  The dialog names the server's host, and its port when the SFTP connection states one, and says that trusting its fingerprint lets the exchange sign in and that Alcove keeps the fingerprint for this invitation until the page closes, and saves it only if the operator saves the exchange to run again.
  The operator may instead enter the server's fingerprint as its administrator gives it, in the optional field on either seat, checked against `HOST_KEY_FINGERPRINT_REGEX`; the run then does not probe, and the connect checks the server against it and refuses a mismatch.
  That is the CLI's out-of-band pin (`--server-host-key-fingerprint`).
- **A pin given as a file reference is refused by name.**
  The CLI resolves a `host_key_fingerprint` entry that starts with `@` by reading the named file (`apps/cli/src/util/atSignRefs.ts`), and a browser keeps such a value as text and never resolves it ([MANAGED_EXCHANGE_RECORD.md](MANAGED_EXCHANGE_RECORD.md)).
  `establishBrowserHostKeyTrust` refuses, before contacting the server, an exchange any entry of whose `host_key_fingerprint` starts with `@`, saying the fingerprint is given as a file reference the browser cannot read and that the operator should enter the fingerprint itself, a `SHA256:` value, as the SFTP server's fingerprint, then run the exchange again.
  Without that refusal the connect would compare the server's key with the literal path and report a mismatch.
- **The refusal's recovery step.**
  A mismatch is `@alcove/file-sync`'s refusal, which the alert states in the browser's own words (`browserHostKeyMismatchMessage`): the presented fingerprint and up to three of those the exchange expects, then the recovery step, to confirm the new fingerprint with whoever runs the server before accepting it, and if the server's administrator confirms the change, enter the new fingerprint in the SFTP connection, then run the exchange again.
  The step is the web application's remedy for `sftp-host-key-changed` (`WEB_FAILURE_REMEDIES` in `apps/web/src/exchange/webFailureRemedy.ts`).
  The run connection (`apps/web/src/psi/transport/sftpRunConnection.ts`) marks that refusal as stating its own next step (`markStatesItsOwnNextStep`), so the inviter's and the acceptor's alerts show the refusal with the browser's step as their message, in place of the fixed copy for a failed partner check.
  Both alerts take the title "The SFTP server's fingerprint does not match" (`HOST_KEY_MISMATCH_TITLE` in `apps/web/src/exchange/webFailureRemedy.ts`, `isBrowserHostKeyMismatch` in `apps/web/src/psi/transport/browserSsh/browserHostKeyMismatch.ts`).
  Each offers one action, "Change SFTP connection" (`CHANGE_SFTP_CONNECTION_LABEL`), back to where that party's SFTP connection is set, and no Try again.
  The inviter's goes to Review & create and replaces the invitation, whose link then stops working.
  The acceptor's goes to the columns step and keeps the invitation, which stays valid until it expires.
  Each alert says what its action does to the invitation.
  Neither offers a fresh invitation without that change, since one alone would pin the same key.
  A saved exchange's run is refused the same way at each connection, and is recorded as an `"sftp-server-key-changed"` failure with both fingerprints ([MANAGED_EXCHANGE_RUNS.md](MANAGED_EXCHANGE_RUNS.md#the-failure-kinds), The failure kinds); its text and step are that kind's, and no run asks about the new key.
- **A refused sign-in.**
  Each refusal that stops a run before it signs in is marked as stating its own next step (`markStatesItsOwnNextStep`), as a mismatch is, and both seats' alerts show its message in place of the generic copy (`browserSftpSignInRecovery` in `apps/web/src/psi/transport/browserSsh/browserSftpSignInRefusal.ts`).
  A password or private key file that is missing or refused, a server that takes no password, and a sign-in with either that ended before it succeeded, takes the title "Could not sign in to the SFTP server".
  Each seat's alert takes the username, filled in, and the password or the key file again beside Try again, on the same invitation, which holds none of them.
  The next run signs in with the username as it then stands, and so does the exchange saved afterwards; a username other than the one the server's key was confirmed under meets the first-use question again.
  Each also offers "Change SFTP connection", since a relay that leads to another server can end the same way: the inviter's goes to Review & create, or to the first step on a run resumed after a reload, and replaces the invitation, and the acceptor's goes to the columns step and keeps it.
  The message for a server that takes no password names the private key file choice, which the sign-in fields offer.
  A first-use question the operator declined or cancelled is not marked so: it is tagged with the catalog's `sftp-host-key-not-trusted` cause, and its alert says that the run did not sign in to the SFTP server and states the browser's remedy for the cause, under the title "The SFTP server's fingerprint was not trusted" and with Try again, which asks it again.
- **A sign-in that ends before it succeeds.**
  `connectBrowserSsh` and the transport's connect deadline reject with `BrowserSshSignInUnfinishedError`, tagged `sftp-sign-in-unfinished`, whatever ended the connection once the sign-in request went out, since the server may have read the credential.
  A connection that ends before then, as while the library keeps the request until a key exchange ends, is not reported this way: it rejects with the error of what ended it.
  Its message says that the SFTP server closed the connection only where the server sent an SSH disconnect or the relay closed with 1000 or 4000 ([SFTP_RELAY.md](SFTP_RELAY.md#close-codes), Close codes).
  Every other end, another relay close, a lost network, or the connect deadline, is stated as the connection to the SFTP server ending during the sign-in, with the relay's close as the cause link or the deadline in the sentence.
  The error's `serverEnded` field states which of the two it is, and a schedule reads that field, never the message.
  A sign-in the server refused is reported as refused, whatever code the relay closes with after it.
  Where the relay socket is already closing as the sign-in fails, as where the credential's write met it, the client waits for the socket's close event, 2 seconds at most (`RELAY_CLOSE_SETTLE_MS`), before it reads who ended the connection; without the event the server is not known to have ended it.
  A failure on this side with no sign-in offered is reported as itself: a key the browser cannot sign with is a `BrowserSshSignInKeyUnusableError`, whose cause link is what failed.
  Where the sign-in is with a key, this error and `BrowserSshAuthenticationRefusedError` end with the step for that key.
  A saved exchange a person runs shows either under the title "Could not sign in to the SFTP server", with no Try again.
  Its page keeps what the error says happened and gives a step of its own in place of the error's (`BrowserSshSignInFailedError.withStep`), which names the SFTP sign-in section and its Replace, since a saved sign-in shows no field there. Where the server is not known to have ended the sign-in, that step is to run again first, and to check the key or password if it keeps happening.
  The run is recorded as an `"sftp-sign-in"` failure, or `"sftp-sign-in-key-unusable"` for a key the browser cannot sign with, or `"sftp-sign-in-missing"` where the run had nothing to sign in with, as a scheduled run's is ([MANAGED_EXCHANGE_RUNS.md](MANAGED_EXCHANGE_RUNS.md#the-failure-kinds), The failure kinds), so the run history, a later visit's alert, and the between-visit notification name it too.
  A scheduled window tries once more only where the server is not known to have ended the sign-in ([MANAGED_EXCHANGE_SCHEDULE.md](MANAGED_EXCHANGE_SCHEDULE.md#a-sign-in-that-failed), A sign-in that failed).
- **A relay that was not reached.**
  `BrowserSftpTransport.connect`, the first connection of the host-key probe and of the run, attaches to its rejection what the SFTP relay did (`markSftpRelayFailure`, `apps/web/src/psi/transport/browserSsh/browserSftpRelayFailure.ts`); a dial after a dropped session attaches nothing, so a relay lost during a run keeps the general alert.
  Where the WebSocket never opened, or had not opened by the connect deadline, a one-off exchange's alert takes the title "Could not reach the SFTP relay", and where the relay closed with 4001 before the server had sent anything, "The SFTP relay could not reach the SFTP server".
  The relay chooses its close code, so a 4001 after the server's first bytes is read as any other close: what this browser refused, or a sign-in it had begun, is stated as itself.
  A page cannot tell a relay that is not running from an unknown host, a wrong path, or a relay that refuses the page's origin, so the alert says only that this browser could not connect to the address.
  The body names the address, escaped and cut, and whose it is: this party's own relay, the one the person accepting entered, or the one the partner's invitation names (`sftpRelayNotUsableCopy`, `apps/web/src/exchange/sftpConnectionFailureCopy.ts`).
  For the relay the invitation names it says to ask the partner, or to enter a relay of one's own at the columns step; otherwise it says to check the address, then to ask whoever runs the relay.
  The alert shows what was raised, with the close code, apart from the message.
  The inviter's alert offers Try again and "Change SFTP connection", the acceptor's Try again and "Back to your columns".
  The same second action stands beside Try again where the remedy names the relay: a refused connection, a handshake that timed out, and the general alert of a first connection the relay ended.
- **A refused connection.**
  A server whose whole answer is OpenSSH's refusal line makes `connectBrowserSsh` reject with `BrowserSshConnectionsRefusedError`, tagged with the catalog's `sftp-connections-refused` cause, in place of the relay's close (`browserSshClient.ts`).
  A one-off exchange's alert, on either seat, takes the title "The SFTP server is refusing connections", states the catalog's sentence for the cause and the browser's remedy, which says that the refused address is the SFTP relay's, and offers Try again.
  A saved exchange a person runs states the refusal in the past tense, with that remedy, as its message, unless the exchange has expired, or this run's own outcome was not saved over an earlier failure whose alert comes first.
  A standing condition an earlier run raised shows in its own section beside the alert.
  The run is recorded as an `"sftp-connections-refused"` failure, as a scheduled run's is ([MANAGED_EXCHANGE_RUNS.md](MANAGED_EXCHANGE_RUNS.md#the-failure-kinds), The failure kinds), so the run history, a later visit's alert, and the between-visit notification name the refusal too.
- **The retry of a refused connection.**
  This bullet is about a run's first connection; the dials after a dropped session, on a scheduled run too, are in [SFTP_SESSION_RECOVERY.md](SFTP_SESSION_RECOVERY.md#the-browser-sftp-transport), and neither its waits nor its bound apply to them.
  A run a person started, one-off or saved, dials again 30 seconds after a refusal, at most four times over both of its dials, the host-key probe and the sign-in (`serverRefusalRetry.ts`).
  A refusal is the line above, or the relay's close 4000 ([SFTP_RELAY.md](SFTP_RELAY.md#close-codes), Close codes) before the server's first bytes; both come before any sign-in, so no exchange data has moved, and each further dial is a new transport.
  Every other failure ends the run at once: 4000 after the server has sent anything, 4001 for a server that refuses or does not accept the connection, a sign-in refusal, and a host-key mismatch.
  The page's stop control ends the wait and the run with the refusal, and a typed password or an opened key stays in memory until the run ends.
  No dial of a run starts at or after its bound, the invitation's `expires` or a saved exchange's own; one that would, as after a slow answer to the first-use question, ends the run with an alert that the invitation or the shared secret has expired, which offers a fresh invitation in place of Try again.
  A refusal whose next try would come at or after that bound ends the run at once, with no wait.
  A saved exchange's run then ends with the refusal, recorded and shown as the last refused try's is; a one-off run's alert says that the server refused and that the invitation expires before the page can try again, and offers a fresh invitation in place of Try again.
  Where the run had dialed again before the refusal that ended it, the refusal's alert adds how many times ("This page tried again 4 times."); a one-off run's alert that the invitation expires before another try does not.
  A scheduled run dials once and is retried only by its schedule ([MANAGED_EXCHANGE_SCHEDULE.md](MANAGED_EXCHANGE_SCHEDULE.md)).
- **A refused rename.**
  A server that refuses the rename of this party's own file ends the run with the catalog's `rename-refused` cause and the browser's remedy in place of the CLI's, which names a configuration key the web app does not set: ask the server's administrator to let the account rename files in the exchange directory (`webFailureRemedy.ts`).
  A session that ends during the rename is not a refusal: the transport connects again and repeats the rename, and where it cannot, the rename fails with the SFTP client's own session-closed message, which `@alcove/file-sync` passes through unchanged.
- **A partner that handles the files differently.**
  The `inviterRetainsFiles` declaration is the inviter's own and can be absent while its run retains, and a CLI acceptor sets its mode from its own configuration, so the hello's `BilateralModeMismatchError` can still stop a browser SFTP run, on either seat.
  The run connection replaces it with `BrowserSftpFileHandlingMismatchError` (`apps/web/src/psi/transport/browserSftpFileHandlingMismatch.ts`), tagged with the same `file-handling-mismatch` cause and holding no cause link, so no rendering of the failure names a configuration key.
  Both seats' alerts take the title "Your partner handles the exchange files differently", state the catalog's sentence for the cause, which says that no data was sent, and offer Try again on the same invitation.
  Where the two differ in `retain_files`, which two folders need, the remedy says that one side may use one folder and the other two: a one-off run asks the partner to use the folders and file handling of the invitation, or an inviter to make a new one, and a saved exchange's page names its own **Use separate folders** or **Use one folder** (`fileHandlingMismatchText`, `apps/web/src/psi/managed/managedFailureNotice.ts`). A side that keeps the files in one folder is told to ask the partner to keep them too; a one-off run adds that an inviter can instead make a new invitation with **Keep every exchange file** off.
  A saved exchange's record holds the run as a `transport` failure, so a later visit shows the general text.
  A one-off inviter's alert also offers "Change SFTP connection" for that difference, since its folders are set there.
  Where they differ in `lockless_rendezvous`, the remedy asks the partner to run with Alcove's default file handling or with the same as this side.
- **A folder the run cannot use.**
  A server that answers the listing of an exchange directory, or the open of a temporary file this party writes in one, or of its own hello or joining sentinel, which `write_without_renaming` writes at their final names, with no such file or permission denied ends the run with `BrowserSftpFolderError` (`apps/web/src/psi/transport/browserSftpFolderError.ts`), which names the directory and says that it is missing, or that the account may not read it or write to it.
  A missing directory is tagged with the catalog's `sftp-folder-missing` cause.
  The alert takes the title "A folder on the SFTP server could not be used", escapes the directory, which can be the partner's from the invitation, and offers Try again.
  The inviter's also offers "Change SFTP connection", where its folder is set; the acceptor's says that the folder comes from the partner's invitation and to ask the partner (`sftpFolderMessage`, `apps/web/src/exchange/sftpConnectionFailureCopy.ts`).
  A refused read of the partner's file is not reported as the directory's.
- **An invitation waited on again after a reload.**
  The page keeps the invitation in the tab's session storage (`apps/web/src/exchange/pendingInvitation.ts`), with the username and any fingerprint typed (`apps/web/src/exchange/pendingInvitationSftp.ts`); never the password, a digest of it, anything of a private key file, or a server key confirmed at the run.
  A retry that starts with another username replaces the username kept.
  The server, port, directories, relay and file handling are read from the invitation itself.
  The connection read back passes the checks the connection form applies to typed values, then the connection schema; an entry that fails either, holds a member this app does not write, or holds SFTP fields beside an invitation that is not over SFTP is removed and offers nothing.
  The resumed run asks for the password or the private key file, and for the data file, and with no typed fingerprint for the server's key.
- **A run after one that was cut.**
  Before it meets a partner, a one-off run on either side clears what this tab's last run left in the same directory and ends the run of a partner that met it, on **Try again**, after a reload, and on another invitation ([FILE_SYNC_RUN.md](FILE_SYNC_RUN.md#clearing-an-interrupted-run)).
  Where a partner read the stop message, the page tells the operator to ask them to start again.
- **The observed key is advertised.**
  The run connection returns `FileSyncConnection.observedHostKey`, and the web exchange lifecycle passes it to `runExchange`, as the CLI does in `apps/cli/src/protocol.ts`, so a browser party advertises the key it observed and warns on a divergence from its partner's.

**Held by**: `apps/web/test/unit/psi/browserSsh/browserHostKeyPin.test.ts` (match, mismatch before any credential, rotation pin, no pin, first-use probe); `apps/web/test/unit/psi/browserSsh/browserSftpTransport.test.ts` (the transport answers the host-key hook through the shared adaptor, which refuses the key when the verifier throws or rejects); `apps/web/test/unit/psi/browserSsh/browserHostKeyTrust.test.ts` (each first-use route); `apps/web/test/unit/psi/managedHostKeyPin.test.ts` (the stored pin); `apps/web/test/browser/browserHostKeyPin.test.ts` (mismatch, rotation pin, and probe against OpenSSH's sshd through the relay, with no signature made before the key is accepted); `apps/web/test/browser/browserSftpExchange.test.ts` (the browser's recovery step, shown in both seats' alerts, the first-use probe through the run connection's transport, the key the browser observes in a whole exchange with the CLI, and a missing directory and one the account cannot write to, as OpenSSH answers them); `apps/web/test/unit/psi/exchangeLifecycle.test.ts` (the observed key passed to `runExchange`, and a divergence shown as a warning); `apps/web/test/unit/exchange/hostKeyMismatchFailure.test.ts` (each alert's title, message, and retry, for a mismatch, each refused sign-in, an exchange directory the run cannot use, and a partner that handles the files differently); `apps/web/test/unit/psi/browserSsh/sftpRunConnectionSignIn.test.ts` (a refused sign-in marked as stating its own next step, and how each failed sign-in is read, whatever its message); `apps/web/test/unit/psi/browserSsh/browserSshRefusedSignIn.test.ts` (a refused sign-in reported as refused where the relay's close follows it at once); `apps/web/test/unit/psi/browserSsh/sftpRunConnectionRelayClose.test.ts` (a mismatched key stated as itself whatever code the relay closes with, an unfinished sign-in where the close is 4001, and a 4001 after the server's first bytes); `apps/web/test/browser/browserSshClient.test.ts` (which closes state that the server ended the sign-in, and a key the browser cannot sign with, offering no sign-in); `apps/web/test/unit/psi/managedScheduleRunner.test.ts` (the attempts a window makes after each failed sign-in, also over a restart, a store that refuses writes and a schedule changed in the window); `apps/web/test/unit/psi/browserSsh/sshRelayStream.test.ts` (which bytes count as the refusal line, and the bounded wait for a closing socket's close event); `apps/web/test/unit/psi/browserSsh/browserSshNegotiation.test.ts` (the refused connection reported in place of the relay's close, and the relay's 4000 read as a refusal before the server's first bytes and not after them); `apps/web/test/unit/exchange/webFailureRemedy.test.ts` (a refused connection's title, message, and retry); `apps/web/test/unit/recurring/managedRunLaunchModel.test.ts` (a refused connection in a saved exchange's watched run and at a later visit, and the count of further tries in its alert); `apps/web/test/unit/psi/serverRefusalRetry.test.ts` (which failures are a refusal, the wait, the tries shared by both dials, a stopped or aborted wait, no wait and no dial at or after the expiry, and one dial where no one is shown the wait); `apps/web/test/unit/exchange/serverRefusalRuns.test.ts` (a one-off and a saved run dialed again, with the same typed password and nothing written before the sign-in, each ending at a refusal whose next try would come too late, and not signing in when the key question is answered after the expiry, each seat's alert for both, the refusal in the saved exchange's run history, and a scheduled run dialing once); `apps/web/test/browser/hostedSftpWaitNotice.test.ts` (the wait and its stop control on the inviting and accepting pages); `apps/web/test/browser/managedRunRecordedFailure.test.ts` (the wait and its stop control on a saved exchange's page); `apps/web/test/browser/hostKeyMismatchRecovery.test.ts` (each alert's actions, in both seats); `apps/web/test/browser/hostedSftpConnection.test.ts` (the first-use dialog, naming the server, wrapping a long fingerprint, pinning on yes, refusing on no, and answering no to a replaced question and on unmount); `apps/web/test/unit/exchange/hostedSftpRun.test.ts` (the kept key, recalled for its invitation, relay and connection alone, and dropped on any change or on expiry); `apps/web/test/browser/acceptHostedSftp.test.ts` (the acceptor's probe through the invitation's relay pinning on yes, nothing pinned on no, a typed fingerprint used as the pin with no probe, a relay entered for the exchange replacing the invitation's and named for checking in the question and the mismatch alert, a Try again that leaves the page loaded and uses the kept key, a declared `inviterRetainsFiles` stated before consent and run in retain mode, and separate directories swapped to this side and shown escaped); `apps/web/test/browser/exchange.test.ts` (the inviter's Try again leaving the page loaded and using the kept key); `apps/web/test/browser/hostedSftpScreenExchange.test.ts` (each seat's screen completing an exchange with the CLI against OpenSSH's sshd through a `wss` relay, after the first-use question, and the accepting seat completing two in a row in retain mode, in one directory and in separate ones, with the first run's files unchanged; an invitation waited on again after a reload, before and after the CLI met the first run; and each seat's next run after a reload or a dropped connection); `apps/web/test/unit/exchange/pendingInvitation.test.ts` (what the kept entry holds of an SFTP run, that its writes are the same whatever the password, and each malformed entry removed); `apps/web/test/unit/psi/browserSsh/sftpRunConnectionInterruptedRun.test.ts` (a run after a reload clearing the one before it); `apps/web/test/unit/psi/browserSsh/sftpRunConnectionRename.test.ts` (a refused rename and a session ended during it, neither naming a configuration key); `apps/web/test/unit/psi/browserSsh/sftpRunConnectionFileHandling.test.ts` (a partner hello in another file handling, failing with the catalog's cause and sentence and no configuration key on its chain; a directory that is missing, or that the account may not list or write to; and a shortened wait still meeting a partner that began waiting earlier); `apps/web/test/unit/psi/acceptInvitation.test.ts` (on the hosted build, a server not named by a plain host refused at decode, and separate directories and a declared `inviterRetainsFiles` admitted).

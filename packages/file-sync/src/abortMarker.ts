// The authenticated cross-party abort-marker subsystem for the file-sync
// transports: the real, stateful control that lets a party which failed
// terminally with its directory still writable leave a best-effort
// `<id>-abort-<n>.json` so a waiting peer fast-fails with a definitive
// PeerAbortError instead of waiting out the full peer-inactivity budget.
// Holds live per-exchange state (the two role-derived tokens, the captured
// write inputs, and the write-vs-seal decision one-shot the teardown
// sequencing parks on), so it is a class FileSyncConnection composes.
//
// The abort-marker rationale -- the HKDF-derived token and its per-role /
// per-session binding, the size cap and short write budget, why the marker
// is best-effort and holds no cause, and the fail-closed read -- is
// normatively specified in docs/spec/CHANNEL_SECURITY.md ("Authenticated
// abort marker"); the comments here cover only the local mechanics (state
// ownership, teardown sequencing, idempotency).

import { v4 as uuidv4 } from "uuid";

import type { getLoggerForVerbosity } from "@alcove/untrusted-text/logger";
import {
  redactAndSanitizeForDisplay,
  redactPrivateKeyMaterial,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import {
  toBase64Url,
  fromBase64Url,
  bytesEqual,
} from "@alcove/crypto-primitives/crypto";
import { parseBoundedJson } from "@alcove/untrusted-text/boundedJson";
import { unrefTimer } from "@alcove/connection-settings/promise";
import {
  TransportOperationStalledError,
  UsageError,
  chainDetailCauses,
} from "@alcove/errors/errors";
import { ABORT_TOKEN_BYTES } from "@alcove/connection/frameSize";
import { sizedControlName } from "./fileSyncNames.ts";
import { joinFileSyncPath } from "./internal/fileSyncPath.ts";
import type { FileInfo, FileTransportClient } from "./fileSyncConnection.ts";
import {
  getUpToNamedCount,
  largerThanNamedCountMessage,
} from "./internal/namedCountRead.ts";
import { endsRunAtOnce } from "./sftpOperationRecovery.ts";

// The on-disk envelope: { version, token }. `version` is spelled out to match
// the full-word control-body convention (locklessRendezvous / retainFiles).
// ~80 bytes serialized. A Buffer (see AbortWriteInputs.body) so put() writes
// the bytes rather than treating the string as a source path.
/** @internal */
export const abortMarkerBody = (token: Uint8Array<ArrayBuffer>): Buffer =>
  Buffer.from(JSON.stringify({ version: 1, token: toBase64Url(token) }));

// The marker name `<writerId>-abort-<byteCount>.json` for the body
// abortMarkerBody builds from `token`.
/** @internal */
export const abortMarkerName = (
  writerId: string,
  token: Uint8Array<ArrayBuffer>,
): string => sizedControlName(writerId, "abort", abortMarkerBody(token).length);

// The marker name `writerId` writes. Every token is ABORT_TOKEN_BYTES long, so
// the name is known before the tokens are derived.
const expectedAbortMarkerName = (writerId: string): string =>
  abortMarkerName(writerId, new Uint8Array(ABORT_TOKEN_BYTES));

/**
 * True only for this party's or the peer's abort marker under its exact name,
 * the byte count included. The poll loop tolerates these two, so a planted
 * `<other>-abort-<n>.json`, or one under either id with another byte count,
 * still draws the unexpected-file warning.
 */
export const isExpectedAbortName = (
  name: string,
  selfId: string,
  peerId: string,
): boolean =>
  name === expectedAbortMarkerName(selfId) ||
  name === expectedAbortMarkerName(peerId);

// Hard cap on the abort marker read. The envelope is ~80 bytes; 1 KiB is
// generous slack. Not MAX_FRAME_SIZE_BYTES (~512 MB): the recognizer is
// unconditional and the admin controls the bytes, and the marker is
// re-read every poll cycle, so a large cap on an admin-plantable file
// would be an availability vector. The pre-get() listed-size refusal uses
// this; the bounded get() reads at most the count the marker's name states.
const ABORT_MARKER_MAX_BYTES = 1024;

// Short per-operation budget (put + rename) for the abort marker write. The
// marker write must not inherit boundTransport's fresh-inactivityTimeoutMs
// (default 1 hour) budget: a faulted write, the sick-directory case the
// marker exists for, would otherwise hang teardown. The SFTP adapter
// self-bounds reads at ~60 s, but the local-FS/filedrop adapter has no
// per-op bound, so the write rides the 1h budget there unless given its
// own short one. A few seconds is generous for an ~80-byte control file
// and fast-fails a sick transport.
const ABORT_MARKER_WRITE_BUDGET_MS = 5000;

// Bounds how long close() waits for the abort decision (write vs seal) to
// resolve -- not a bound on the marker write itself. Unref'd and
// resolve-on-timeout (modeled on withTransportBudgetVoid), so it neither
// hangs close() nor holds a failing process open. Normally resolves
// sub-second; the timeout fires only when the orchestrator is busy with a
// long local step (e.g. a large match) while the connection faults in the
// background, so it has not yet observed the fault. That path is benign:
// the marker write is best-effort and separately bounded by
// ABORT_MARKER_WRITE_BUDGET_MS, so a no-marker outcome just degrades to
// the peer-silence hedge. Once the decision is "write", close() awaits
// that write in full and separately -- the grace never truncates it.
// Reusing the write budget here is just a generous magnitude for the
// decision wait, not a coupling to the write duration.
const ABORT_DECISION_GRACE_MS = ABORT_MARKER_WRITE_BUDGET_MS;

// Everything writeAbortMarker() needs, captured by arm() post-handshake so the
// write never reads the connection's path (which close() nulls during
// teardown). The client is the raw, unwrapped transport: the marker write is
// short-bounded by withTransportBudget directly (see
// ABORT_MARKER_WRITE_BUDGET_MS) rather than riding boundTransport's 1h per-op
// budget.
interface AbortWriteInputs {
  path: string;
  finalName: string;
  // A Buffer, not a string: FileTransportClient.put treats a string src as
  // a local file path to copy from (ssh2-sftp-client semantics;
  // LocalFSClient rejects it outright), so every body this codebase writes
  // is a Buffer or a header+payload chunk list -- hellos, the zero-length
  // ack, and this single-Buffer abort marker; only a data-plane message
  // uses the two-chunk [header, payload] list (see send()). A wrong shape
  // throws and, being best-effort, is silently swallowed, leaving no
  // marker.
  body: Buffer;
  client: FileTransportClient;
  // Write the marker straight to its final name, with no temp and no rename.
  // A torn body fails the peer's verification and reads as no marker.
  writeWithoutRenaming: boolean;
}

// The transport-budget primitives the subsystem borrows from FileSyncConnection,
// injected rather than re-implemented: they are transport-generic (boundTransport
// and close()'s drain use the same withTransportBudget) and stay owned by the
// connection. `runBudgeted` is withTransportBudget; `stalledError` is
// transportBudgetExceededError.
interface AbortMarkerDeps {
  log: () => ReturnType<typeof getLoggerForVerbosity>;
  role: () => string;
  runBudgeted: <T>(
    op: Promise<T>,
    budgetMs: number,
    makeError: () => TransportOperationStalledError,
  ) => Promise<T>;
  stalledError: (
    operation: string,
    budgetMs: number,
  ) => TransportOperationStalledError;
}

/**
 * The authenticated cross-party abort marker as a self-contained, stateful
 * subsystem {@link FileSyncConnection} composes. Owns the abort state (the two
 * role-derived tokens, the captured write inputs, and the write-vs-seal
 * decision one-shot), and exposes the operations the connection's delegating
 * members forward to. See docs/spec/CHANNEL_SECURITY.md ("Authenticated abort
 * marker").
 *
 * @internal
 */
export class AbortMarkerSubsystem {
  private readonly deps: AbortMarkerDeps;

  // Authenticated cross-party abort state, armed by arm() post-handshake (the
  // only point with a session key) and cleared with the handshake identity it
  // derives from (clear(), at close() and the rendezvous recovery sites). The
  // two tokens are role-derived, hence identity-scoped; they are NOT reset in
  // resetSessionState (which resets only per-session message counters).
  private selfAbortToken: Uint8Array<ArrayBuffer> | undefined;
  private peerAbortToken: Uint8Array<ArrayBuffer> | undefined;
  // Captured write inputs (immunizes the write against close()'s path/config
  // nulling) and write idempotency/memoization.
  private abortWriteInputs: AbortWriteInputs | undefined;
  private abortMarkerWritten = false;
  private pendingAbortWrite: Promise<void> | undefined;
  // Abort-decision one-shot: resolves to "write" (writeMarker pre-empts a later
  // seal) or "seal" (no marker coming). close() parks on it before tearing down
  // so a fault-path marker write riding the shared transport completes before
  // client.end() destroys it. decisionResolved is the gate the idempotent
  // second/third close() reads to re-enter as a no-op.
  private abortDecision: Promise<"write" | "seal"> | undefined;
  private resolveAbortDecision: ((d: "write" | "seal") => void) | undefined;
  private abortDecisionResolved = false;
  /**
   * True once the partner's own marker verified: that partner has ended its
   * run, so writeMarker() has nobody to tell and close() nobody to wait for.
   */
  peerMarkerVerified = false;

  constructor(deps: AbortMarkerDeps) {
    this.deps = deps;
  }

  // True once arm() has run (derived, not stored): only an armed connection
  // writes or verifies abort markers. Read by tellPartnerRunEnded
  // (apps/cli/src/protocol.ts) and by close()/poll().
  get armed(): boolean {
    return this.selfAbortToken !== undefined;
  }

  // Whether this party's marker is in the folder for the partner to read.
  get written(): boolean {
    return this.abortMarkerWritten;
  }

  // The gate the idempotent second/third close() reads to re-enter as a no-op.
  get decisionResolved(): boolean {
    return this.abortDecisionResolved;
  }

  // The memoized bounded marker write, or undefined when none has been issued.
  // close() awaits it in full whenever it is defined.
  get pendingWrite(): Promise<void> | undefined {
    return this.pendingAbortWrite;
  }

  /**
   * Arms the authenticated cross-party abort marker, called by the
   * orchestrator once post-handshake with the two derived per-direction
   * tokens (self = the token written into `<myId>-abort-<n>.json` on a fault;
   * peer = the token a `<peerId>-abort-<n>.json` is verified against). Captures
   * everything the marker write needs now -- the directory path and a
   * precomputed envelope body -- so the write never reads `this.path`
   * (which close() nulls during teardown), and initializes the
   * write-vs-seal decision one-shot the teardown sequencing parks on. Must
   * be called after open(); if no path is available yet, the write
   * degrades to a no-op rather than throwing.
   *
   * `id` names this party for the marker filename; `writeDir` is the
   * outbound directory (see the outbound-capture comment below);
   * `rawClient` is the raw, unwrapped transport the short-bounded write
   * rides.
   */
  arm(
    selfToken: Uint8Array<ArrayBuffer>,
    peerToken: Uint8Array<ArrayBuffer>,
    id: string,
    writeDir: string | undefined,
    rawClient: FileTransportClient,
    writeWithoutRenaming = false,
  ): void {
    this.selfAbortToken = selfToken;
    this.peerAbortToken = peerToken;
    this.abortMarkerWritten = false;
    this.abortDecisionResolved = false;
    this.peerMarkerVerified = false;
    this.pendingAbortWrite = undefined;
    this.abortDecision = new Promise<"write" | "seal">((resolve) => {
      this.resolveAbortDecision = resolve;
    });
    const body = abortMarkerBody(selfToken);
    // The abort marker is a self-write (`<myId>-abort-<n>.json`), so it is captured
    // for the OUTBOUND directory; the peer reads its own `<peerId>-abort-<n>.json`
    // from its inbound, which is this party's outbound. In shared mode this is
    // just `path`.
    this.abortWriteInputs =
      writeDir === undefined
        ? undefined
        : {
            path: writeDir,
            finalName: abortMarkerName(id, selfToken),
            body,
            client: rawClient,
            writeWithoutRenaming,
          };
  }

  // Resolve the abort decision exactly once. The first caller wins: a catch-path
  // writeMarker() ("write") pre-empts the doCleanup seal ("seal"), and vice
  // versa. decisionResolved latches so the parked close() unblocks and the
  // idempotent later close() re-enters as a no-op.
  private resolveAbortDecisionOnce(decision: "write" | "seal"): void {
    if (this.abortDecisionResolved) return;
    this.abortDecisionResolved = true;
    this.resolveAbortDecision?.(decision);
  }

  /**
   * Triggered by the orchestrator on a terminal organic fault (directory
   * still writable) or when the operator stops the run. Resolves the abort
   * decision to "write" (pre-empting a later seal()) and memoizes the bounded
   * marker write,
   * returning the same promise to every caller -- the parked close() and
   * the catch both await it. Idempotent and best-effort: a faulted write
   * simply leaves no marker, and the peer falls back to the peer-silence
   * hedge. Rejection is absorbed by both awaiters (close() must stay
   * non-throwing). Writes nothing once the partner's own marker verified.
   *
   * `totalBudgetMs` bounds the whole write, below the budget each of its
   * operations has; the first caller's applies.
   */
  writeMarker(totalBudgetMs?: number): Promise<void> {
    if (this.peerMarkerVerified) {
      this.seal();
      return Promise.resolve();
    }
    this.resolveAbortDecisionOnce("write");
    if (this.pendingAbortWrite === undefined)
      this.pendingAbortWrite = this.runAbortMarkerWrite(totalBudgetMs);
    return this.pendingAbortWrite;
  }

  // The actual temp-then-rename write (atomic appearance), or the direct write
  // writeWithoutRenaming asks for, short-bounded on every op so a sick
  // directory cannot hang teardown. The marker is not
  // tracked in responsibleFiles, so this party's own cleanup() never sweeps
  // it and it persists for the peer to read. On timeout/failure (put
  // succeeds but rename rejects) the budget rejects and the op is
  // abandoned, leaving a temp-*.tmp. No safeDelete is attempted here: the
  // next exchange's entry-time orphaned-temp sweep removes it (in both
  // modes, since a temp is a failed in-flight write, never transcript),
  // running before the poll loop looks for unexpected files. A delete on the
  // already-sick transport that just failed the rename would only add
  // another bounded wait for no gain over the self-heal.
  private async runAbortMarkerWrite(totalBudgetMs?: number): Promise<void> {
    const inputs = this.abortWriteInputs;
    if (inputs === undefined || this.abortMarkerWritten) return;
    const deadlineMs =
      totalBudgetMs === undefined ? Infinity : Date.now() + totalBudgetMs;
    const withinBudget = (
      op: Promise<unknown>,
      operation: string,
    ): Promise<unknown> => {
      const budgetMs = Math.min(
        ABORT_MARKER_WRITE_BUDGET_MS,
        Math.max(0, deadlineMs - Date.now()),
      );
      return this.deps.runBudgeted(op, budgetMs, () =>
        this.deps.stalledError(operation, budgetMs),
      );
    };
    // Signal teardown before issuing the write so its own re-dial is exempt from
    // the transport's mid-exchange reconnection cap: this write is the fast-fail
    // marker a waiting peer most needs precisely when a capping server has just
    // exhausted that budget, and it can be issued from the orchestrator's catch
    // BEFORE close() runs (close() also signals, but may lose that race). No-op on
    // a transport that does not implement it.
    inputs.client.beginTeardown?.();
    const finalPath = joinFileSyncPath(inputs.path, inputs.finalName);
    if (inputs.writeWithoutRenaming) {
      await withinBudget(
        inputs.client.put(inputs.body, finalPath, {
          flags: "w",
          encoding: "utf-8",
        }),
        `abort marker write to ${finalPath}`,
      );
      this.markWritten(inputs.finalName);
      return;
    }
    const tempPath = joinFileSyncPath(inputs.path, `temp-${uuidv4()}.tmp`);
    await withinBudget(
      inputs.client.put(inputs.body, tempPath, {
        flags: "w",
        encoding: "utf-8",
      }),
      `abort marker write to ${tempPath}`,
    );
    await withinBudget(
      inputs.client.rename(tempPath, finalPath),
      `abort marker rename to ${finalPath}`,
    );
    this.markWritten(inputs.finalName);
  }

  private markWritten(finalName: string): void {
    this.abortMarkerWritten = true;
    this.deps
      .log()
      .debug(`[${this.deps.role()}] wrote abort marker ${finalName}`);
  }

  /**
   * Declares "no marker coming" -- called at the top of the orchestrator's
   * doCleanup on every terminal path. A no-op once a writeMarker() has
   * pre-empted it. The single chokepoint that frees a parked close() on the
   * clean-completion and echo paths so teardown does not block on
   * the grace period. Pure synchronous one-shot; safe on an unarmed
   * connection (it just latches a resolution the skipped close() gate
   * never reads).
   */
  seal(): void {
    this.resolveAbortDecisionOnce("seal");
  }

  // Bounds close()'s wait for the abort decision. Resolves with the decision
  // if it lands first, or "timeout" once the unref'd grace period elapses.
  // The local `decision` reference is captured so a concurrent clear()
  // nulling this.abortDecision cannot strand this wait.
  awaitDecisionOrGrace(): Promise<"write" | "seal" | "timeout"> {
    const decision =
      this.abortDecision ?? Promise.resolve<"write" | "seal">("seal");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const grace = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), ABORT_DECISION_GRACE_MS);
      unrefTimer(timer);
    });
    return Promise.race([decision.finally(() => clearTimeout(timer)), grace]);
  }

  // Clears the identity-scoped abort state, mirroring the peerId/handshakeRole
  // clears: the tokens are role-derived, so they live and die with the handshake
  // identity. Belt-and-suspenders -- the session-keyed token is the real
  // cross-session barrier -- so the exact placement (close() and the two
  // rendezvous recovery sites) is tidiness, not security.
  //
  // abortDecisionResolved resets to false, its unarmed/initial value (the
  // same value arm() sets). This is safe even though false is also the
  // close() gate's re-entry condition, because every reader checks armed
  // first, and clearing selfAbortToken here makes armed false -- so the
  // cleared, unarmed state never re-enters the gate regardless of
  // abortDecisionResolved. A future reader of decisionResolved must
  // preserve that ordering (check armed first).
  clear(): void {
    this.selfAbortToken = undefined;
    this.peerAbortToken = undefined;
    this.abortWriteInputs = undefined;
    this.abortMarkerWritten = false;
    this.pendingAbortWrite = undefined;
    this.abortDecision = undefined;
    this.resolveAbortDecision = undefined;
    this.abortDecisionResolved = false;
    this.peerMarkerVerified = false;
  }

  // Reads and verifies a present `<peerId>-abort-<n>.json` against the
  // locally-derived peer abort token. Returns true only on an authenticated
  // match (the caller then fast-fails with a PeerAbortError); every other
  // outcome -- absent, listed as oversized, unreadable, malformed, wrong
  // version, decode failure, or non-match -- returns false so the loop keeps
  // polling and eventually falls back to the peer-silence hedge. The one
  // exception is a UsageError from the read (a stalled or over-cap get()),
  // which is terminal on every other read of the poll cycle and is rethrown
  // so the run ends on it rather than on the peer-silence timeout; a failure
  // that ends the run at once (endsRunAtOnce) is rethrown too.
  //
  // `client` is the boundTransport-wrapped poll-loop transport (NOT the raw
  // rawClient the write rides); `path` is the inbound directory.
  async verifyPeerMarker(
    client: FileTransportClient,
    allFiles: Array<FileInfo>,
    path: string,
    peerId: string,
  ): Promise<boolean> {
    const peerToken = this.peerAbortToken;
    if (peerToken === undefined) return false;
    // The genuine marker's body has the envelope's fixed shape around a token
    // of the peer token's length, so its name, byte count included, is known
    // exactly and one listed file is the only candidate.
    const declaredSize = abortMarkerBody(peerToken).length;
    const markerName = abortMarkerName(peerId, peerToken);
    const listed = allFiles.find((file) => file.name === markerName);
    if (listed === undefined) return false;
    // Pre-get() listed-size refusal: never get() a file the listing already
    // reports as over the cap, mirroring the message path's pre-get size gate.
    // The marker is re-read every cycle, so a large read here would be the
    // availability vector ABORT_MARKER_MAX_BYTES exists to bound.
    if (listed.size > ABORT_MARKER_MAX_BYTES) {
      this.deps
        .log()
        .debug(
          `[${this.deps.role()}] ignoring oversized abort marker ` +
            `${redactAndSanitizeForDisplay(markerName)} (${listed.size} bytes)`,
        );
      return false;
    }
    // Not the byte count its name states: still arriving, or not the marker.
    if (listed.size !== declaredSize) return false;
    try {
      // Bounded get() at the count the name states, never over
      // ABORT_MARKER_MAX_BYTES since the listed size equals it, as the hard
      // safety check against a file that grew after listing or a server
      // under-reporting the listed size above. This rides this.client (the
      // boundTransport poll-loop budget), not the short rawClient budget
      // the write uses: it is one read among the cycle's list() and
      // message get(), all on that shared budget, and on SFTP the adapter
      // self-bounds reads. The short rawClient budget is reserved for the
      // teardown write, which must fast-fail so a faulting process is not
      // held open.
      const raw = await getUpToNamedCount(
        client,
        joinFileSyncPath(path, markerName),
        declaredSize,
        "utf-8",
        () =>
          new UsageError(
            largerThanNamedCountMessage("an abort marker", declaredSize),
            {
              cause: chainDetailCauses([
                `abort marker: ${redactPrivateKeyMaterial(markerName)}`,
                `shared folder: ${redactPrivateKeyMaterial(path)}`,
              ]),
            },
          ),
      );
      if (raw.length !== declaredSize) return false;
      const parsed = parseBoundedJson(raw.toString());
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        (parsed as { version?: unknown }).version !== 1 ||
        typeof (parsed as { token?: unknown }).token !== "string"
      )
        return false;
      const decoded = fromBase64Url((parsed as { token: string }).token);
      // Constant-time, length-mismatch-safe: a wrong-length decode returns false
      // without a separate length check.
      if (!bytesEqual(decoded, peerToken)) return false;
      this.peerMarkerVerified = true;
      return true;
    } catch (err) {
      if (err instanceof UsageError || endsRunAtOnce(err)) throw err;
      // JSON/parse failure, base64url decode failure, or a transient read
      // error: ignore and keep polling. Re-reading the tiny file each cycle lets
      // a delayed atomic write (or a torn read on a sync-mediated transport)
      // self-heal on a later cycle.
      return false;
    }
  }
}

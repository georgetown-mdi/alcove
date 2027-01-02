import {
  DEFAULT_MAX_RECONNECT_ATTEMPTS,
  DEFAULT_SERVER_CONNECT_TIMEOUT_MS,
} from "@alcove/connection-settings/connection";
import {
  DirectoryListingBoundsError,
  FrameSizeExceededError,
  InternalConsistencyError,
  TransportOperationStalledError,
  UsageError,
} from "@alcove/errors/errors";
import {
  FILE_HEAD_BYTES,
  attemptDelete,
  fileRead,
  putReissueFor,
  reissueDelete,
  reissueDirectPut,
  reissueExclusiveCreate,
  reissueRename,
  sessionLostAgainError,
} from "@alcove/file-sync/sftpOperationRecovery";
import {
  MAX_DIRECTORY_ENTRIES,
  MAX_LISTING_READDIR_BATCHES,
  SFTP_PUT_PROGRESS_CHUNK_BYTES,
  SFTP_RECONNECT_DELAY_MS,
  SFTP_STALL_DEADLINE_MS,
  fittedCauseLink,
} from "@alcove/file-sync/transportOperationBounds";
import {
  SftpSessionGenerations,
  dialFailureToReport,
} from "@alcove/file-sync/sftpSessionGenerations";
import { TimeoutError, withTimeout } from "@alcove/connection-settings/promise";
import {
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import { DISPLAY_TRUNCATION_MARKER } from "@alcove/untrusted-text/sanitizeForDisplay";
import { DeferredCleanupDeletes } from "@alcove/file-sync/sftpDeferredCleanup";
import { MAX_FILE_NAME_BYTES } from "@alcove/file-sync/fileSyncRendezvous";
import { SftpHeartbeat } from "@alcove/file-sync/sftpHeartbeat";
import { getLogger } from "@alcove/untrusted-text/logger";
import { redactPrivateKeyMaterial } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { switchesToSessionPerPoll } from "@alcove/file-sync/sftpSessionPerPoll";

import { untilAborted } from "@psi/untilAborted";
import { whenDiagnostic } from "@utils/diagnostics";

import {
  BrowserSftpPasswordMissingError,
  browserSftpSignInFailure,
  markBrowserSftpRefusal,
} from "./browserSftpSignInRefusal";
import {
  BrowserSshHostKeyRefusedError,
  BrowserSshServerExcessError,
  BrowserSshSignInUnfinishedError,
} from "./browserSshErrors";
import { SFTP_MAX_READ_BYTES, SftpClient } from "./sftp/sftpClient";
import {
  SftpFailureError,
  SftpNameCountOverCapError,
  SftpNoSuchFileError,
  SftpPacketTooLargeError,
  SftpProtocolError,
  SftpSessionClosedError,
} from "./sftp/sftpErrors";
import {
  connectBrowserSsh,
  onHostKeyFromVerifier,
  signInCredentialKind,
} from "./browserSshClient";
import { Buffer } from "./sshLibrary";
import { SftpOpenFlags } from "./sftp/sftpPacket";
import { markSftpRelayFailure } from "./browserSftpRelayFailure";

import type {
  BrowserSshConnectOptions,
  BrowserSshCredential,
  BrowserSshHostVerifier,
  BrowserSshSftpSession,
} from "./browserSshClient";
import type {
  ExplainHostKeyRefusal,
  FileInfo,
  FileTransportClient,
  GetOptions,
  PutOptions,
  PutSource,
} from "@alcove/file-sync/fileSyncConnection";
import type {
  FailureCause,
  FailureCauseOfKind,
} from "@alcove/failure-causes/failureCause";
import type { FileRead } from "@alcove/file-sync/sftpOperationRecovery";
import type { SftpChannel } from "./sftp/sftpClient";

/**
 * A `FileTransportClient` over the browser SFTP client, so a page can run a
 * file-sync exchange on an SFTP server through its SFTP relay. Its bounds are
 * the CLI adapter's, at `@alcove/file-sync`'s figures:
 * docs/spec/TRANSPORT_BOUNDS.md, Browser SFTP transport bounds. It connects
 * again after a dropped session and repeats what the drop cut off:
 * docs/spec/SFTP_SESSION_RECOVERY.md, The browser SFTP transport.
 */

const log = getLogger("browserSftpTransport");

/** What the transport uses of {@link SftpClient}. */
export type SftpOperations = Pick<
  SftpClient,
  | "open"
  | "close"
  | "read"
  | "write"
  | "opendir"
  | "readdir"
  | "remove"
  | "rename"
  | "stat"
  | "realpath"
  | "end"
  | "ended"
>;

/**
 * The most READ or WRITE requests one `get()` or `put()` keeps in flight. Basis:
 * docs/spec/TRANSPORT_BOUNDS.md, Browser SFTP transport bounds.
 */
export const SFTP_TRANSFER_WINDOW = 32;

/** How far a reconnect has come: started, then succeeded or failed, or
 * `switched` where it succeeded and the run, which is not closing, signs in for
 * each poll from it on. */
export type SftpReconnectState =
  "started" | "succeeded" | "switched" | "failed";

/**
 * What {@link BrowserSftpTransport} needs beyond the connection config, with
 * the key or the password it signs in with.
 */
export type BrowserSftpTransportOptions = BrowserSshCredential & {
  /** The SFTP relay's `ws:` or `wss:` url, which fixes the server. */
  relayUrl: string;
  /** Let the session go between polls and dial for the next one: the
   * `connection_per_poll` option. */
  connectionPerPoll?: boolean;
  /** Once it aborts, a reconnect under way stops and none starts, but for one
   * dial where this side had let the session go, for the run's close. The
   * session itself stays open until {@link BrowserSftpTransport.end}. */
  signal?: AbortSignal;
  /** Told of each reconnect after a dropped session, but for those made while
   * the run is closing. */
  onReconnect?: (state: SftpReconnectState) => void;
  /** @internal */
  reconnectDelayMs?: number;
  /** @internal */
  dial?: (options: BrowserSshConnectOptions) => Promise<BrowserSshSftpSession>;
  /** @internal */
  startSftp?: (channel: SftpChannel) => Promise<SftpOperations>;
  /** @internal */
  stallDeadlineMs?: number;
  /** @internal */
  transferWindow?: number;
};

/**
 * The connect deadline ran out before an SFTP session was established, tagged
 * with the `sftp-connect-timed-out` cause its message states. One that runs out
 * during the sign-in is a {@link BrowserSshSignInUnfinishedError} instead.
 */
export class BrowserSftpConnectTimeoutError extends TimeoutError {
  constructor(
    readonly phase: FailureCauseOfKind<"sftp-connect-timed-out">["phase"],
    readonly timeoutMs: number,
  ) {
    const cause: FailureCause = {
      kind: "sftp-connect-timed-out",
      phase,
      timedOutMs: timeoutMs,
    };
    super(failureCauseSentence(cause));
    this.name = "BrowserSftpConnectTimeoutError";
    markFailureCause(this, cause);
  }
}

/** A `connect` in flight: what `end` must stop. */
interface Dialing {
  handshake: AbortController;
  /** Whether the credential was offered and the server has not answered. */
  signingIn: boolean;
  /** The answer on the server's host key, once it was asked for. */
  hostKeyVerdict?: Promise<boolean>;
  /** The SSH session once dialed, until it is handed to the transport. */
  ssh?: BrowserSshSftpSession;
}

function startDialing(): Dialing {
  return { handshake: new AbortController(), signingIn: false };
}

/** Dispose the session a dial opened, if `end` has not already. */
function releaseDialed(dialing: Dialing): void {
  dialing.ssh?.dispose();
  dialing.ssh = undefined;
}

/** A rejection with `signal`'s reason once it aborts. */
function abortedBy(signal: AbortSignal): {
  rejection: Promise<never>;
  stop: () => void;
} {
  let onAbort = () => {};
  const rejection = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason as Error);
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
  rejection.catch(() => {});
  return {
    rejection,
    stop: () => signal.removeEventListener("abort", onAbort),
  };
}

/** Wait `ms`, or until `signal` aborts, whichever is first. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    if (signal.aborted) done();
    else signal.addEventListener("abort", done);
  });
}

/** An exclusive create found the file already there. */
class SftpFileExistsError extends Error {
  readonly code = "EEXIST";
  constructor(cause: Error) {
    super(cause.message, { cause });
    this.name = "SftpFileExistsError";
  }
}

/** Whether a dial failed on what the server sent, or did not send, to start
 * SFTP. It had accepted the sign-in, so each further dial would sign in again. */
function sftpStartFailed(error: unknown): boolean {
  return (
    error instanceof SftpProtocolError ||
    error instanceof SftpPacketTooLargeError ||
    (error instanceof BrowserSftpConnectTimeoutError &&
      error.phase === "sftp-start")
  );
}

/** The handshake and protocol-start bound: the dial's `readyTimeout`. */
function connectTimeoutMs(readyTimeout: unknown): number {
  return typeof readyTimeout === "number" &&
    Number.isFinite(readyTimeout) &&
    readyTimeout > 0
    ? readyTimeout
    : DEFAULT_SERVER_CONNECT_TIMEOUT_MS;
}

const utf8Encoder = new TextEncoder();

function stalledError(
  operation: string,
  path: string,
  detail: string,
): TransportOperationStalledError {
  return new TransportOperationStalledError(
    `SFTP ${operation} stalled; refusing to wait on the server further`,
    {
      details: [
        fittedCauseLink(`how the ${operation} stalled: `, detail),
        fittedCauseLink(`stalled ${operation} path: `, path),
      ],
    },
  );
}

function directoryTooLargeError(dirPath: string): DirectoryListingBoundsError {
  return new DirectoryListingBoundsError(
    `the shared folder contains more than ${MAX_DIRECTORY_ENTRIES} entries; ` +
      `refusing to enumerate it to avoid an unbounded memory allocation`,
    { details: [fittedCauseLink("directory: ", dirPath)] },
  );
}

function filenameTooLongError(
  dirPath: string,
  name: string,
  nameBytes: number,
): DirectoryListingBoundsError {
  // Redacted before the marker is appended, so a planted BEGIN marker in the
  // slice cannot consume it.
  const shown = `${redactPrivateKeyMaterial(name.slice(0, 64))}${DISPLAY_TRUNCATION_MARKER}`;
  return new DirectoryListingBoundsError(
    `the shared folder contains an entry whose filename is ${nameBytes} ` +
      `bytes, exceeding the maximum of ${MAX_FILE_NAME_BYTES}; refusing to ` +
      `process it`,
    {
      details: [
        fittedCauseLink("directory: ", dirPath),
        `entry name: ${shown}`,
      ],
    },
  );
}

function frameSizeExceededError(
  path: string,
  maxBytes: number,
): FrameSizeExceededError {
  return new FrameSizeExceededError(
    `an inbound file exceeds the maximum frame size of ${maxBytes} bytes; ` +
      `refusing to read it into memory`,
    { details: [fittedCauseLink("inbound file: ", path)] },
  );
}

/**
 * A deadline over an operation, or, re-armed on each sign of progress, an idle
 * window. It only races: the request it abandons can still settle. A wait that
 * has ended leaves nothing on the clock, and a deadline that passes while
 * nothing waits fails the next wait.
 * @internal
 */
export class OperationClock {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private expiry: Error | undefined;
  private readonly waits = new Set<(error: Error) => void>();

  constructor(
    private readonly ms: number,
    private readonly makeError: () => Error,
  ) {
    this.arm();
  }

  arm(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.expiry ??= this.makeError();
      for (const fail of this.waits) this.failWith(this.expiry, fail);
      this.waits.clear();
    }, this.ms);
  }

  /** `work`, or the clock's error where the deadline passes first. Work already
   * settled wins over a deadline that has passed. */
  race<T>(work: Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      work.then(
        (value) => {
          this.waits.delete(reject);
          resolve(value);
        },
        (error: unknown) => {
          this.waits.delete(reject);
          reject(error);
        },
      );
      if (this.expiry === undefined) this.waits.add(reject);
      else this.failWith(this.expiry, reject);
    });
  }

  stop(): void {
    clearTimeout(this.timer);
  }

  /** In a microtask, which runs after those of work that has settled. */
  private failWith(error: Error, fail: (error: Error) => void): void {
    queueMicrotask(() => fail(error));
  }
}

/** Close a handle without waiting on the reply, which a server can withhold. */
function closeQuietly(sftp: SftpOperations, handle: Uint8Array): void {
  sftp.close(handle).catch(() => {});
}

/**
 * Open under `clock`; a handle the server returns after the clock expired is
 * closed rather than left open on the server.
 */
async function openUnder(
  clock: OperationClock,
  opening: Promise<Uint8Array>,
  sftp: SftpOperations,
): Promise<Uint8Array> {
  let abandoned = false;
  opening.then(
    (handle) => {
      if (abandoned) closeQuietly(sftp, handle);
    },
    () => {},
  );
  try {
    return await clock.race(opening);
  } catch (error) {
    abandoned = true;
    throw error;
  }
}

async function drain(
  source: NodeJS.ReadableStream,
): Promise<Array<Uint8Array>> {
  const parts: Array<Uint8Array> = [];
  for await (const chunk of source as AsyncIterable<Uint8Array | string>)
    parts.push(typeof chunk === "string" ? utf8Encoder.encode(chunk) : chunk);
  return parts;
}

/**
 * Requests in flight, taken in the order they settle. One that stays unanswered
 * keeps nothing of those answered meanwhile.
 * @internal
 */
export class InFlight<T> {
  /** What each settled request not yet taken returns or throws. */
  private readonly settled: Array<() => T> = [];
  private unanswered = 0;
  private wake = () => {};

  /** The requests not yet taken, answered or not. */
  get size(): number {
    return this.unanswered + this.settled.length;
  }

  add(request: Promise<T>): void {
    this.unanswered++;
    request.then(
      (value) => this.settle(() => value),
      (error: unknown) =>
        this.settle(() => {
          throw error;
        }),
    );
  }

  private settle(outcome: () => T): void {
    this.unanswered--;
    this.settled.push(outcome);
    this.wake();
  }

  /** The first request to settle, waited for under `clock`; a rejection
   * rejects. */
  async next(clock: OperationClock): Promise<T> {
    let outcome = this.settled.shift();
    while (outcome === undefined) {
      await clock.race(new Promise<void>((resolve) => (this.wake = resolve)));
      outcome = this.settled.shift();
    }
    return outcome();
  }
}

interface ReadRange {
  offset: number;
  length: number;
}

interface ReadReply {
  range: ReadRange;
  data: Uint8Array | null;
}

/**
 * The file at `handle`, up to the first offset the server answers with
 * end-of-file, read over `[0, maxBytes + 1)`. One READ goes first, and each
 * reply holding data allows one more in flight, up to `window`, so a file one
 * READ holds takes at most three READs rather than `window`. A short reply has the
 * rest of its range asked for again and an empty one is asked for again
 * whole; only a reply holding data re-arms `idle`. Throws `tooLarge()` once a
 * reply holds the byte past `maxBytes`.
 */
async function readPipelined(
  sftp: SftpOperations,
  handle: Uint8Array,
  maxBytes: number,
  window: number,
  idle: OperationClock,
  tooLarge: () => Error,
): Promise<Buffer<ArrayBufferLike>> {
  // One byte past the cap is asked for, to see whether the file has more.
  const end = maxBytes + 1;
  let nextOffset = 0;
  let endOfFile = end;
  const retries: Array<ReadRange> = [];
  const received = new ReadAssembly(maxBytes);
  const inFlight = new InFlight<ReadReply>();
  let allowed = 1;
  const fill = () => {
    while (inFlight.size < allowed) {
      let range = retries.shift();
      if (range === undefined) {
        if (nextOffset >= Math.min(end, endOfFile)) return;
        range = {
          offset: nextOffset,
          length: Math.min(SFTP_MAX_READ_BYTES, end - nextOffset),
        };
        nextOffset += range.length;
      }
      if (range.offset >= endOfFile) continue;
      const asked = range;
      inFlight.add(
        sftp
          .read(handle, asked.offset, asked.length)
          .then((data) => ({ range: asked, data })),
      );
    }
  };
  fill();
  while (inFlight.size > 0) {
    const { range, data } = await inFlight.next(idle);
    if (data === null) endOfFile = Math.min(endOfFile, range.offset);
    else if (data.length === 0) retries.push(range);
    else {
      if (range.offset + data.length > maxBytes) throw tooLarge();
      received.add(range.offset, data);
      if (data.length < range.length)
        retries.push({
          offset: range.offset + data.length,
          length: range.length - data.length,
        });
      allowed = Math.min(window, allowed + 1);
      idle.arm();
    }
    fill();
  }
  return received.take(endOfFile);
}

/**
 * The bytes of one file, each reply copied in at its offset. The buffer grows
 * to the highest offset received and is never longer than `limit`, whatever the
 * number or size of the replies. While it grows the old one exists beside it.
 */
class ReadAssembly {
  private bytes = new Uint8Array(0);
  /** Disjoint, ascending runs of offsets already filled, merged on contact. */
  private readonly filled: Array<{ start: number; end: number }> = [];

  constructor(private readonly limit: number) {}

  add(offset: number, data: Uint8Array): void {
    const end = offset + data.length;
    if (end > this.bytes.length) {
      const grown = new Uint8Array(
        Math.min(this.limit, Math.max(end, 2 * this.bytes.length)),
      );
      grown.set(this.bytes);
      this.bytes = grown;
    }
    this.bytes.set(data, offset);
    this.markFilled(offset, end);
  }

  private markFilled(start: number, end: number): void {
    let first = 0;
    while (first < this.filled.length && this.filled[first].end < start)
      first++;
    let last = first;
    while (last < this.filled.length && this.filled[last].start <= end) {
      start = Math.min(start, this.filled[last].start);
      end = Math.max(end, this.filled[last].end);
      last++;
    }
    this.filled.splice(first, last - first, { start, end });
  }

  /** The bytes of `[0, length)`, which the replies must cover without a gap. */
  take(length: number): Buffer<ArrayBufferLike> {
    const run = this.filled.at(0);
    if (length > 0 && (run === undefined || run.start !== 0))
      throw new InternalConsistencyError(
        `BrowserSftpTransport.get: no data for offset 0, below the end of the file at ${length}`,
      );
    const position = run === undefined ? 0 : Math.min(run.end, length);
    if (position !== length)
      throw new InternalConsistencyError(
        `BrowserSftpTransport.get: data up to offset ${position}, short of the end of the file at ${length}`,
      );
    return Buffer.from(this.bytes.subarray(0, length));
  }
}

/**
 * Write `parts` back to back from offset 0 in `chunkBytes` WRITEs, up to
 * `window` in flight, re-arming `idle` on each acknowledgement.
 */
async function writePipelined(
  sftp: SftpOperations,
  handle: Uint8Array,
  parts: ReadonlyArray<Uint8Array>,
  window: number,
  idle: OperationClock,
): Promise<void> {
  const inFlight = new InFlight<void>();
  let offset = 0;
  for (const part of parts) {
    for (
      let start = 0;
      start < part.length;
      start += SFTP_PUT_PROGRESS_CHUNK_BYTES
    ) {
      if (inFlight.size >= window) {
        await inFlight.next(idle);
        idle.arm();
      }
      const chunk = part.subarray(start, start + SFTP_PUT_PROGRESS_CHUNK_BYTES);
      inFlight.add(sftp.write(handle, offset, chunk));
      offset += chunk.length;
    }
  }
  while (inFlight.size > 0) {
    await inFlight.next(idle);
    idle.arm();
  }
}

/** What each dial of one transport takes from the connect options. */
interface DialSettings {
  username: string;
  verify: BrowserSshHostVerifier;
  explainHostKeyRefusal: ExplainHostKeyRefusal | undefined;
  timeoutMs: number;
  /** Bounds the repeated dials of one reconnect, and the sessions a run may
   * lose. */
  maxReconnectAttempts: number;
}

function dialSettings(options: Record<string, unknown>): DialSettings {
  const username = options["username"];
  if (typeof username !== "string" || username === "")
    throw new UsageError(
      "The SFTP connection names no username. Set the account to sign in as.",
    );
  const hostVerifier = options["hostVerifier"];
  if (typeof hostVerifier !== "function")
    throw new InternalConsistencyError(
      "BrowserSftpTransport.connect: no hostVerifier, so the server's host key cannot be checked",
    );
  const explain = options["explainHostKeyRefusal"];
  const maxReconnectAttempts = options["maxReconnectAttempts"];
  return {
    username,
    verify: hostVerifier as BrowserSshHostVerifier,
    explainHostKeyRefusal:
      typeof explain === "function"
        ? (explain as ExplainHostKeyRefusal)
        : undefined,
    timeoutMs: connectTimeoutMs(options["readyTimeout"]),
    maxReconnectAttempts:
      typeof maxReconnectAttempts === "number"
        ? maxReconnectAttempts
        : DEFAULT_MAX_RECONNECT_ATTEMPTS,
  };
}

/** An established session and the heartbeat that keeps it from idling out. */
interface Session {
  ssh: BrowserSshSftpSession;
  sftp: SftpOperations;
  heartbeat: SftpHeartbeat;
  /** Its number in the transport's {@link SftpSessionGenerations}. */
  generation: number;
  /** When it was established, on the `performance.now()` clock. */
  startedAt: number;
  /** What ended it, once it has. */
  endedBy?: Error;
  /** Whether this side let it go between polls, so that the dial that follows
   * it replaces no lost session. */
  letGo?: true;
}

function closeSession({ heartbeat, sftp, ssh }: Session): void {
  heartbeat.stop();
  void sftp.end();
  ssh.dispose();
}

/** How an operation cut off by a dropped session is repeated on `session`,
 * where running it again as it is would misread the first attempt's work. */
type Repeat<T> = (
  run: () => Promise<T>,
  lost: unknown,
  session: Session,
) => Promise<T>;

/**
 * The browser SFTP file transport. It holds one session at a time, or none
 * between polls with `connectionPerPoll`, and once
 * {@link BrowserSftpTransport.end} is called it dials no more. An operation cut
 * off by a dropped session is repeated once on a new one. At the last session
 * it may lose it goes over to none between polls.
 */
export class BrowserSftpTransport implements FileTransportClient {
  /** The latest session, kept after a drop until a reconnect replaces it. */
  private session: Session | undefined;
  private ended = false;
  private dialing: Dialing | undefined;
  private settings: DialSettings | undefined;
  private readonly generations = new SftpSessionGenerations();
  private reconnecting: Promise<Session | undefined> | undefined;
  private readonly reconnectsStopped = new AbortController();
  /** What ended the run at a dial, such as a refused host key or sign-in; every
   * later operation rejects with it. */
  private finalFailure: Error | undefined;
  private failedDial: unknown;
  /** Operations issued and not settled, their reconnects included. */
  private outstanding = 0;
  private readonly owedDeletes: DeferredCleanupDeletes;
  private lastRead: FileRead | undefined;
  private tearingDown = false;
  /** Whether the session goes between polls: as configured, or from the last
   * session the run may lose on. */
  private sessionPerPoll: boolean;
  private readonly stallDeadlineMs: number;
  private readonly transferWindow: number;
  private readonly dial: NonNullable<BrowserSftpTransportOptions["dial"]>;
  private readonly startSftp: NonNullable<
    BrowserSftpTransportOptions["startSftp"]
  >;

  constructor(private readonly options: BrowserSftpTransportOptions) {
    this.sessionPerPoll = options.connectionPerPoll === true;
    this.stallDeadlineMs = options.stallDeadlineMs ?? SFTP_STALL_DEADLINE_MS;
    this.transferWindow = options.transferWindow ?? SFTP_TRANSFER_WINDOW;
    if (!(Number.isInteger(this.transferWindow) && this.transferWindow > 0))
      throw new InternalConsistencyError(
        `BrowserSftpTransport: transferWindow must be a positive integer, got ${String(this.transferWindow)}`,
      );
    this.dial = options.dial ?? connectBrowserSsh;
    this.startSftp =
      options.startSftp ?? ((channel) => SftpClient.start(channel));
    this.owedDeletes = new DeferredCleanupDeletes({
      enabled: () => this.sessionPerPoll,
      log: { debug: (message) => whenDiagnostic(() => log.debug(message)) },
      issueDelete: (path) =>
        this.tracked(this.current(), (sftp) =>
          reissueDelete(() => this.deleteOn(sftp, path)),
        ),
      canDrain: () =>
        this.session !== undefined && this.session.endedBy === undefined,
    });
  }

  /**
   * Dial the relay, check the host key with `options.hostVerifier` (the
   * file-sync connection's pin check), sign in with this transport's key or
   * password and start SFTP. The server is the relay's; `host`, `port` and
   * any password or private key in `options` are not read. The handshake and
   * the protocol start are each
   * bounded by `options.readyTimeout`. What it rejects with names the relay
   * where the relay stopped it (`markSftpRelayFailure`).
   */
  async connect(options: Record<string, unknown>): Promise<void> {
    if (this.ended || this.dialing !== undefined || this.session !== undefined)
      throw new InternalConsistencyError(
        "BrowserSftpTransport.connect: one connect per transport; build a new one to dial again",
      );
    const settings = dialSettings(options);
    const dialing = startDialing();
    this.dialing = dialing;
    try {
      await this.establish(settings, dialing);
      this.settings = settings;
    } catch (error) {
      markSftpRelayFailure(error, this.options.relayUrl);
      throw error;
    } finally {
      this.dialing = undefined;
    }
  }

  private async establish(
    { username, verify, timeoutMs }: DialSettings,
    dialing: Dialing,
  ): Promise<Session> {
    const credential: BrowserSshCredential =
      this.options.key === undefined
        ? { password: this.options.password }
        : { key: this.options.key };
    if (credential.password === "") throw new BrowserSftpPasswordMissingError();

    const { handshake } = dialing;
    const askVerifier = onHostKeyFromVerifier(verify);
    const timer = setTimeout(
      () =>
        handshake.abort(
          dialing.signingIn
            ? new BrowserSshSignInUnfinishedError(
                username,
                signInCredentialKind(credential),
                { timedOutMs: timeoutMs },
              )
            : new BrowserSftpConnectTimeoutError("handshake", timeoutMs),
        ),
      timeoutMs,
    );
    let ssh: BrowserSshSftpSession;
    try {
      ssh = await this.dial({
        ...credential,
        relayUrl: this.options.relayUrl,
        username,
        onHostKey: (hostKey) =>
          (dialing.hostKeyVerdict = Promise.resolve(askVerifier(hostKey))),
        onSigningIn: (value) => {
          dialing.signingIn = value;
        },
        signal: handshake.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    if (this.endedMeanwhile()) {
      ssh.dispose();
      throw new SftpSessionClosedError();
    }
    dialing.ssh = ssh;

    const closed = abortedBy(handshake.signal);
    let sftp: SftpOperations;
    try {
      sftp = await Promise.race([
        withTimeout(this.startSftp(ssh.channel), timeoutMs, ""),
        closed.rejection,
      ]);
    } catch (error) {
      releaseDialed(dialing);
      throw error instanceof TimeoutError
        ? new BrowserSftpConnectTimeoutError("sftp-start", timeoutMs)
        : error;
    } finally {
      closed.stop();
    }
    if (this.endedMeanwhile() || handshake.signal.aborted) {
      releaseDialed(dialing);
      throw new SftpSessionClosedError();
    }
    dialing.ssh = undefined;
    const heartbeat = new SftpHeartbeat({
      ping: () =>
        this.roundTrip("keepalive", ".", "path lookup", sftp.realpath(".")),
    });
    const session: Session = {
      ssh,
      sftp,
      heartbeat,
      generation: this.generations.dialSucceeded(),
      startedAt: performance.now(),
    };
    this.session = session;
    this.failedDial = undefined;
    heartbeat.start();
    void sftp.ended.then((error) => {
      session.endedBy = error;
      heartbeat.stop();
    });
    return session;
  }

  // A method, so the check is not narrowed away across an await.
  private endedMeanwhile(): boolean {
    return this.ended;
  }

  /**
   * End the session at once, without waiting on the server: outstanding
   * requests reject and the relay socket closes. A dial in flight, a
   * reconnect's included, is aborted and a session it already opened is
   * disposed, so its `connect` rejects.
   */
  end(): Promise<void> {
    this.ended = true;
    this.reconnectsStopped.abort();
    this.stopDialing();
    const session = this.session;
    this.session = undefined;
    if (session !== undefined) closeSession(session);
    return Promise.resolve();
  }

  /**
   * With a session for each poll, let it go until the next one. It stays
   * where an operation is still unsettled, where it has already ended, which
   * its next operation finds as a drop, and once the run is closing.
   */
  releaseForIdle(): Promise<void> {
    const { session } = this;
    if (
      this.sessionPerPoll &&
      this.outstanding === 0 &&
      session !== undefined &&
      session.endedBy === undefined &&
      !this.tearingDown &&
      this.options.signal?.aborted !== true
    ) {
      session.letGo = true;
      session.endedBy = new SftpSessionClosedError();
      this.generations.recordLoss(session.generation, "deliberate");
      closeSession(session);
    }
    return Promise.resolve();
  }

  /**
   * Dial for a poll whose session {@link releaseForIdle} let go, then repeat the
   * removals owed. Resolves false where no dial succeeded, and rejects where
   * the failure ends the run. A dropped session is left to the next operation.
   */
  async ensureConnected(): Promise<boolean> {
    if (!this.sessionPerPoll) return true;
    const session = this.current();
    if (session.letGo === true)
      try {
        await this.reconnected(session, new SftpSessionClosedError());
      } catch (error) {
        if (this.finalFailure !== undefined) throw error;
        return false;
      }
    await this.owedDeletes.drain();
    return true;
  }

  /** Whether this run went over to a session for each poll by itself. */
  switchedToSessionPerPoll(): boolean {
    return this.sessionPerPoll && this.options.connectionPerPoll !== true;
  }

  /** Whether the session has ended and no dial can follow it, so that every
   * later operation rejects. */
  endedForGood(): boolean {
    if (this.finalFailure !== undefined) return true;
    const { session } = this;
    if (session?.endedBy === undefined) return false;
    return (
      !(session.endedBy instanceof SftpSessionClosedError) ||
      !this.mayReconnect(session)
    );
  }

  /** The failure behind the latest run of dials that all failed. */
  lastReconnectFailure(): unknown {
    return this.failedDial;
  }

  /** Exempt the reconnects the run's close still makes from the limit on lost
   * sessions. */
  beginTeardown(): void {
    this.tearingDown = true;
  }

  private stopDialing(): void {
    const { dialing } = this;
    if (dialing === undefined) return;
    dialing.handshake.abort(new SftpSessionClosedError());
    releaseDialed(dialing);
  }

  /** Keep {@link releaseForIdle} from letting the session go under `work`. */
  private async holding<T>(work: () => Promise<T>): Promise<T> {
    this.outstanding += 1;
    try {
      return await work();
    } finally {
      this.outstanding -= 1;
    }
  }

  /**
   * Run `operation`, and where a dropped session cuts it off, connect again
   * and repeat it once, by `repeat`. An operation issued once the session is
   * gone has sent nothing, so its first attempt waits for the reconnect.
   */
  private recovering<T>(
    operation: (sftp: SftpOperations) => Promise<T>,
    repeat: Repeat<T> = (run) => run(),
  ): Promise<T> {
    return this.holding(() => this.recover(operation, repeat));
  }

  private async recover<T>(
    operation: (sftp: SftpOperations) => Promise<T>,
    repeat: Repeat<T>,
  ): Promise<T> {
    let session = this.current();
    if (session.endedBy instanceof SftpSessionClosedError)
      session = await this.reconnected(
        session,
        new SftpSessionClosedError({ cause: session.endedBy }),
      );
    try {
      return await this.tracked(session, operation);
    } catch (error) {
      if (
        this.ended ||
        !(error instanceof SftpSessionClosedError) ||
        // A session this client ended over what the server sent is not a drop.
        !((await session.sftp.ended) instanceof SftpSessionClosedError)
      )
        throw error;
      const next = await this.reconnected(session, error);
      try {
        return await repeat(() => this.tracked(next, operation), error, next);
      } catch (again) {
        throw !this.endedMeanwhile() &&
          again instanceof SftpSessionClosedError &&
          (await next.sftp.ended) instanceof SftpSessionClosedError
          ? sessionLostAgainError(again)
          : again;
      }
    }
  }

  /**
   * The session that follows `lost`, from the one reconnect every operation
   * the drop cut off shares. Rejects with `cut`, that operation's own error,
   * where there is none, or with the refusal that ended the run.
   */
  private async reconnected(lost: Session, cut: Error): Promise<Session> {
    const current = this.current();
    if (current !== lost && current.endedBy === undefined) return current;
    this.reconnecting ??= this.reconnect(current).finally(() => {
      this.reconnecting = undefined;
    });
    const next = await this.reconnecting;
    if (next !== undefined) return next;
    // An abort can end a reconnect in its pause just as the run's close, whose
    // one dial is still to come, has joined it.
    if (this.options.signal?.aborted === true && this.mayReconnect(current))
      return this.reconnected(lost, cut);
    throw this.finalFailure ?? cut;
  }

  /**
   * Replace `lost`, or resolve undefined where the limits refuse it, the run
   * has stopped, or no dial succeeded. One this side let go is no loss: it is
   * neither counted nor told of, and an abort leaves its dial under way.
   * With a session for each poll a loss counts against no limit, so the dial
   * after one keeps the pause between dials from the start of the session lost.
   * The last loss the limit allows puts the run in that mode.
   */
  private async reconnect(lost: Session): Promise<Session | undefined> {
    const { settings } = this;
    const { signal, onReconnect } = this.options;
    const closing = this.tearingDown;
    const letGo = lost.letGo === true;
    if (settings === undefined || !this.mayReconnect(lost)) return undefined;
    const unlimited = this.sessionPerPoll;
    if (!letGo) {
      const spent =
        !unlimited &&
        this.generations.losses.partner >= settings.maxReconnectAttempts;
      const charged = this.generations.recordLoss(
        lost.generation,
        closing ? "teardown" : "partner",
      );
      if (!closing && (spent || !charged)) return undefined;
      this.sessionPerPoll ||=
        !closing &&
        switchesToSessionPerPoll(
          this.generations.losses.partner,
          settings.maxReconnectAttempts,
        );
      lost.ssh.dispose();
    }

    const stop = () => {
      this.reconnectsStopped.abort();
      this.stopDialing();
    };
    if (!letGo) signal?.addEventListener("abort", stop, { once: true });
    const announced = !closing && !letGo;
    if (announced) onReconnect?.("started");
    let session: Session | undefined;
    try {
      if (unlimited && !letGo)
        await this.pauseBeforeDial(performance.now() - lost.startedAt);
      if (letGo || !this.reconnectsMustStop())
        session = await this.redial(settings, letGo);
    } finally {
      signal?.removeEventListener("abort", stop);
      if (announced)
        onReconnect?.(
          session === undefined
            ? "failed"
            : this.sessionPerPoll && !unlimited && !this.tearingDown
              ? "switched"
              : "succeeded",
        );
    }
    return session;
  }

  /** Whether `lost` may be dialed for. After an abort only one this side let go
   * may, once and for the run's close, so that it can tell the partner and
   * remove this side's files. */
  private mayReconnect(lost: Session): boolean {
    return lost.letGo === true && this.tearingDown
      ? !this.reconnectsStopped.signal.aborted
      : !this.reconnectsMustStop();
  }

  /** Wait out the pause between dials, less the `passed` part of it, or until
   * reconnects stop or the run is aborted. */
  private pauseBeforeDial(passed = 0): Promise<void> {
    const { reconnectDelayMs = SFTP_RECONNECT_DELAY_MS, signal } = this.options;
    const stopped = this.reconnectsStopped.signal;
    return pause(
      Math.max(0, reconnectDelayMs - passed),
      signal === undefined ? stopped : AbortSignal.any([stopped, signal]),
    );
  }

  private reconnectsMustStop(): boolean {
    return (
      this.reconnectsStopped.signal.aborted ||
      this.options.signal?.aborted === true
    );
  }

  /**
   * Dial once, and up to `maxReconnectAttempts` times more, a pause apart.
   * Where this side had let the session go, the next poll would dial again, so
   * a failure that is not tried again ends the run. A dial that ends after an
   * abort is the last.
   */
  private async redial(
    settings: DialSettings,
    letGo: boolean,
  ): Promise<Session | undefined> {
    for (let repeats = 0; ; repeats++) {
      const dialing = startDialing();
      this.dialing = dialing;
      try {
        return await this.establish(settings, dialing);
      } catch (error) {
        const refusal = await this.finalRefusal(settings, dialing, error);
        if (this.reconnectsMustStop()) return undefined;
        this.failedDial = dialFailureToReport(this.failedDial, error);
        whenDiagnostic(() =>
          log.warn("reconnecting to the SFTP server failed:", error),
        );
        if (refusal !== undefined) {
          markBrowserSftpRefusal(refusal);
          this.finalFailure = refusal;
          return undefined;
        }
        if (error instanceof UsageError || sftpStartFailed(error)) {
          if (letGo)
            this.finalFailure = new SftpSessionClosedError({ cause: error });
          return undefined;
        }
        if (repeats >= settings.maxReconnectAttempts) return undefined;
      } finally {
        this.dialing = undefined;
        if (this.options.signal?.aborted === true)
          this.reconnectsStopped.abort();
      }
      await this.pauseBeforeDial();
      if (this.reconnectsMustStop()) return undefined;
    }
  }

  /**
   * The error that ends the run where the reconnect that failed with `error`
   * met a refused host key, a sign-in that did not succeed, or a server that
   * sent too much: none is tried again.
   */
  private async finalRefusal(
    { explainHostKeyRefusal }: DialSettings,
    { hostKeyVerdict, signingIn }: Dialing,
    error: unknown,
  ): Promise<Error | undefined> {
    // The server can close the connection while its key is still being checked.
    await untilAborted(
      Promise.resolve(hostKeyVerdict),
      this.reconnectsStopped.signal,
    ).catch(() => undefined);
    const hostKeyRefusal = explainHostKeyRefusal?.(error);
    if (hostKeyRefusal !== undefined) return hostKeyRefusal;
    return error instanceof Error &&
      (error instanceof BrowserSshHostKeyRefusedError ||
        error instanceof BrowserSshServerExcessError ||
        signingIn ||
        browserSftpSignInFailure(error) !== undefined)
      ? error
      : undefined;
  }

  /**
   * Every entry of `path`, read one READDIR batch at a time. Refused past
   * {@link MAX_DIRECTORY_ENTRIES} entries, a name over
   * {@link MAX_FILE_NAME_BYTES} bytes, {@link MAX_LISTING_READDIR_BATCHES}
   * round-trips, or the stall deadline over the whole listing.
   */
  list(path: string): Promise<Array<FileInfo>> {
    return this.recovering((sftp) => this.listOn(sftp, path));
  }

  private async listOn(
    sftp: SftpOperations,
    path: string,
  ): Promise<Array<FileInfo>> {
    const ms = this.stallDeadlineMs;
    const deadline = new OperationClock(ms, () =>
      stalledError(
        "directory listing",
        path,
        `did not complete within ${ms} ms (the server withheld a ` +
          `directory-read response)`,
      ),
    );
    let handle: Uint8Array | undefined;
    try {
      handle = await openUnder(deadline, sftp.opendir(path), sftp);
      const entries: Array<FileInfo> = [];
      for (let batches = 1; ; batches++) {
        if (batches > MAX_LISTING_READDIR_BATCHES)
          throw stalledError(
            "directory listing",
            path,
            `made no progress over ${MAX_LISTING_READDIR_BATCHES} readdir ` +
              `round-trips without reaching end-of-directory`,
          );
        let batch: Awaited<ReturnType<typeof sftp.readdir>>;
        try {
          batch = await deadline.race(sftp.readdir(handle));
        } catch (error) {
          if (error instanceof SftpNameCountOverCapError)
            throw directoryTooLargeError(path);
          throw error;
        }
        if (batch === null) return entries;
        // The entry count first, then the name length, as the CLI adapters do.
        for (const entry of batch) {
          if (entries.length >= MAX_DIRECTORY_ENTRIES)
            throw directoryTooLargeError(path);
          const nameBytes = utf8Encoder.encode(entry.filename).length;
          if (nameBytes > MAX_FILE_NAME_BYTES)
            throw filenameTooLongError(path, entry.filename, nameBytes);
          entries.push({
            name: entry.filename,
            modifyTime: (entry.attributes.mtime ?? 0) * 1000,
            size: entry.attributes.size ?? 0,
          });
        }
      }
    } finally {
      deadline.stop();
      if (handle !== undefined) closeQuietly(sftp, handle);
    }
  }

  /**
   * The file at `path`, refused once it holds more than `options.maxBytes`
   * bytes whatever its listed size. Each reply is copied into one buffer, which
   * grows with the bytes received to at most `maxBytes`, and leaves nothing else
   * held, whatever its size. Up to {@link SFTP_TRANSFER_WINDOW} READs are in
   * flight. Fails when the server sends no data for the stall deadline.
   */
  async get(
    path: string,
    options: GetOptions,
  ): Promise<Buffer<ArrayBufferLike>> {
    const { maxBytes } = options;
    if (!(Number.isFinite(maxBytes) && maxBytes > 0))
      throw new InternalConsistencyError(
        `BrowserSftpTransport.get: maxBytes must be a positive finite number, got ${String(maxBytes)}`,
      );
    const data = await this.recovering((sftp) =>
      this.getOn(sftp, path, maxBytes),
    );
    this.lastRead = fileRead(path, data);
    return data;
  }

  private async getOn(
    sftp: SftpOperations,
    path: string,
    maxBytes: number,
  ): Promise<Buffer<ArrayBufferLike>> {
    const ms = this.stallDeadlineMs;
    const idle = new OperationClock(ms, () =>
      stalledError(
        "file read",
        path,
        `received no data for ${ms} ms (the server withheld the transfer)`,
      ),
    );
    let handle: Uint8Array | undefined;
    try {
      handle = await openUnder(idle, sftp.open(path, SftpOpenFlags.read), sftp);
      return await readPipelined(
        sftp,
        handle,
        maxBytes,
        this.transferWindow,
        idle,
        () => frameSizeExceededError(path, maxBytes),
      );
    } finally {
      idle.stop();
      if (handle !== undefined) closeQuietly(sftp, handle);
    }
  }

  /**
   * Write `src` to `dest`, truncating it, or appending with `flags: "a"`, in
   * {@link SFTP_PUT_PROGRESS_CHUNK_BYTES} chunks, up to
   * {@link SFTP_TRANSFER_WINDOW} in flight. Fails when the server acknowledges
   * no chunk, or the close, for the stall deadline. Cut off by a dropped
   * session, it is repeated only where {@link putReissueFor} allows it.
   */
  async put(src: PutSource, dest: string, options?: PutOptions): Promise<void> {
    const write = (sftp: SftpOperations) =>
      this.putOn(sftp, src, dest, options);
    const held =
      src instanceof Uint8Array ? [src] : Array.isArray(src) ? src : undefined;
    const reissue = held === undefined ? "never" : putReissueFor(dest, options);
    if (held === undefined || reissue === "never")
      return this.holding(() => this.tracked(this.current(), write));
    if (reissue === "verbatim") return this.recovering(write);
    return this.recovering(write, async (run, lost, session) => {
      await reissueDirectPut(run, lost, {
        dest,
        sourceBytes: held.reduce((total, part) => total + part.length, 0),
        destinationSize: () => this.sizeOn(session, dest),
      });
    });
  }

  /** The size of the file at `path`, asked of `session` alone, or undefined
   * where there is none. */
  private sizeOn(session: Session, path: string): Promise<number | undefined> {
    return this.tracked(session, (sftp) => this.statOn(sftp, path)).then(
      (attributes) => attributes?.size,
    );
  }

  /** The attributes of what is at `path`, or undefined where nothing is. */
  private statOn(
    sftp: SftpOperations,
    path: string,
  ): Promise<{ size?: number } | undefined> {
    return this.roundTrip(
      "existence check",
      path,
      "stat",
      sftp.stat(path),
    ).catch((error: unknown) => {
      if (error instanceof SftpNoSuchFileError) return undefined;
      throw error;
    });
  }

  private async putOn(
    sftp: SftpOperations,
    src: PutSource,
    dest: string,
    options: PutOptions | undefined,
  ): Promise<void> {
    const parts: ReadonlyArray<Uint8Array> =
      src instanceof Uint8Array
        ? [src]
        : Array.isArray(src)
          ? src
          : await drain(src);
    const flags =
      SftpOpenFlags.write |
      SftpOpenFlags.create |
      (options?.flags === "a" ? SftpOpenFlags.append : SftpOpenFlags.truncate);
    const ms = this.stallDeadlineMs;
    const idle = new OperationClock(ms, () =>
      stalledError(
        "file write",
        dest,
        `made no upload progress for ${ms} ms (the server withheld write ` +
          `acknowledgement)`,
      ),
    );
    let handle: Uint8Array | undefined;
    try {
      handle = await openUnder(idle, sftp.open(dest, flags), sftp);
      idle.arm();
      // An appending server writes each chunk at the end of the file in the
      // order it takes them, so appended chunks go one at a time.
      const window = options?.flags === "a" ? 1 : this.transferWindow;
      await writePipelined(sftp, handle, parts, window, idle);
      const written = handle;
      handle = undefined;
      // The close reports whether the server stored the data.
      await idle.race(sftp.close(written));
    } finally {
      idle.stop();
      if (handle !== undefined) closeQuietly(sftp, handle);
    }
  }

  /**
   * Remove `path`; a missing file rejects with SFTP status 2. Once a removal of
   * the file last read has failed, that file alone is removed
   * ({@link attemptDelete}).
   */
  delete(path: string): Promise<void> {
    const read = this.lastRead?.path === path ? this.lastRead : undefined;
    return this.recovering(
      (sftp) =>
        attemptDelete(
          () => this.deleteOn(sftp, path),
          read,
          () => this.headOn(sftp, path),
        ),
      (run) => reissueDelete(run),
    );
  }

  /** The first {@link FILE_HEAD_BYTES} bytes at `path`, or all of a shorter
   * file, under one deadline. */
  private async headOn(
    sftp: SftpOperations,
    path: string,
  ): Promise<Uint8Array> {
    const ms = this.stallDeadlineMs;
    const deadline = new OperationClock(ms, () =>
      stalledError(
        "file read",
        path,
        `did not complete within ${ms} ms (the server withheld the transfer)`,
      ),
    );
    let handle: Uint8Array | undefined;
    try {
      handle = await openUnder(
        deadline,
        sftp.open(path, SftpOpenFlags.read),
        sftp,
      );
      const head = new Uint8Array(FILE_HEAD_BYTES);
      let held = 0;
      while (held < head.length) {
        const part = await deadline.race(
          sftp.read(handle, held, head.length - held),
        );
        if (part === null) break;
        head.set(part, held);
        held += part.length;
      }
      return head.subarray(0, held);
    } finally {
      deadline.stop();
      if (handle !== undefined) closeQuietly(sftp, handle);
    }
  }

  /**
   * Remove `path`, never rejecting, and never connecting again to do it. With
   * a session for each poll, one of this side's temporary files it could not
   * remove is removed at a later {@link ensureConnected}.
   */
  async safeDelete(path: string): Promise<void> {
    const { session } = this;
    if (session === undefined) return;
    await this.holding(() =>
      this.tracked(session, (sftp) => this.deleteOn(sftp, path)),
    ).catch((error: unknown) => {
      if (!(error instanceof SftpNoSuchFileError))
        this.owedDeletes.record(path);
    });
  }

  private deleteOn(sftp: SftpOperations, path: string): Promise<void> {
    return this.roundTrip("file delete", path, "delete", sftp.remove(path));
  }

  /** Rename `fromPath`; the server refuses when `toPath` exists. */
  rename(fromPath: string, toPath: string): Promise<void> {
    return this.recovering(
      (sftp) =>
        this.roundTrip(
          "file rename",
          fromPath,
          "rename",
          sftp.rename(fromPath, toPath),
        ),
      (run, _lost, session) =>
        reissueRename(run, {
          fromPath,
          toPath,
          exists: (path) =>
            this.tracked(session, (sftp) => this.existsOn(sftp, path)),
        }),
    );
  }

  /**
   * Create an empty file at `path`, refused with `code` `EEXIST` when one is
   * there. SFTP version 3 reports an existing file as the generic failure
   * status, so that status is followed by a STAT to tell the two apart.
   */
  createExclusive(path: string): Promise<void> {
    return this.recovering(
      (sftp) => this.createExclusiveOn(sftp, path),
      reissueExclusiveCreate,
    );
  }

  private async createExclusiveOn(
    sftp: SftpOperations,
    path: string,
  ): Promise<void> {
    const ms = this.stallDeadlineMs;
    const deadline = new OperationClock(ms, () =>
      stalledError(
        "exclusive create",
        path,
        `did not complete within ${ms} ms (the server withheld the open, ` +
          `existence-check, or close response)`,
      ),
    );
    try {
      let handle: Uint8Array;
      try {
        handle = await openUnder(
          deadline,
          sftp.open(
            path,
            SftpOpenFlags.write |
              SftpOpenFlags.create |
              SftpOpenFlags.exclusive,
          ),
          sftp,
        );
      } catch (error) {
        if (!(error instanceof SftpFailureError)) throw error;
        const present = await deadline.race(sftp.stat(path)).then(
          () => true,
          (statError: unknown) => {
            if (statError instanceof SftpNoSuchFileError) return false;
            if (
              statError instanceof TransportOperationStalledError ||
              statError instanceof SftpSessionClosedError
            )
              throw statError;
            throw error;
          },
        );
        if (present) throw new SftpFileExistsError(error);
        const cause: FailureCause = { kind: "sftp-lock-file-not-created" };
        throw markFailureCause(
          new Error(failureCauseSentence(cause), { cause: error }),
          cause,
        );
      }
      await deadline.race(sftp.close(handle));
    } finally {
      deadline.stop();
    }
  }

  /** Whether anything is at `remotePath`; any error but a missing file rejects. */
  exists(remotePath: string): Promise<boolean> {
    return this.recovering((sftp) => this.existsOn(sftp, remotePath));
  }

  private async existsOn(sftp: SftpOperations, path: string): Promise<boolean> {
    return (await this.statOn(sftp, path)) !== undefined;
  }

  /** The latest session, live or dropped, for an operation to run on. */
  private current(): Session {
    if (this.finalFailure !== undefined) throw this.finalFailure;
    if (this.session === undefined) throw new SftpSessionClosedError();
    return this.session;
  }

  /**
   * Run `operation` once on `session`, counted as activity, so the heartbeat
   * stays quiet while it is in flight.
   */
  private async tracked<T>(
    session: Session,
    operation: (sftp: SftpOperations) => Promise<T>,
  ): Promise<T> {
    const token = session.heartbeat.opStarted();
    try {
      return await operation(session.sftp);
    } finally {
      session.heartbeat.opSettled(token);
    }
  }

  private roundTrip<T>(
    operation: string,
    path: string,
    response: string,
    request: Promise<T>,
  ): Promise<T> {
    const ms = this.stallDeadlineMs;
    const deadline = new OperationClock(ms, () =>
      stalledError(
        operation,
        path,
        `did not complete within ${ms} ms (the server withheld the ` +
          `${response} response)`,
      ),
    );
    return deadline.race(request).finally(() => deadline.stop());
  }
}

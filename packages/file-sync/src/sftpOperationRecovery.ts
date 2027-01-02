import {
  DirectoryListingBoundsError,
  FrameSizeExceededError,
  HostKeyRefusedError,
  TransportOperationStalledError,
  TransportWriteIndeterminateError,
  UsageError,
} from "@alcove/errors/errors";

import {
  failureCauseOf,
  failureCauseSentence,
  markFailureCause,
  type FailureCause,
} from "@alcove/failure-causes/failureCause";

import { isProtocolTempName } from "./fileSyncNames.ts";

import type { PutOptions } from "./fileSyncConnection.ts";

/**
 * What an SFTP transport concludes when a dropped session cuts an operation
 * off and the operation is repeated on a new one: which failures are the loss
 * of the session, and which answers to the repeat mean the first attempt had
 * already taken effect. `list`, `get` and `exists` repeat as they are and need
 * no rule. Every rule applies to the repeat alone, never to a first attempt.
 * They read a failure's `code`: the numeric SFTP status, or the POSIX string.
 * Specified in docs/spec/SFTP_SESSION_RECOVERY.md, "What is re-dialed, and what
 * stays terminal" and "Re-issuing an operation".
 */

const SSH_FX_NO_SUCH_FILE = 2;

/**
 * `SSH_FX_FAILURE`: the generic SFTP version 3 status a server returns when an
 * operation did not take effect for a reason it does not further classify.
 */
export const SSH_FX_FAILURE = 4;

function codeOf(error: unknown): unknown {
  return (error as { code?: unknown } | null | undefined)?.code;
}

function isNoSuchFile(error: unknown): boolean {
  const code = codeOf(error);
  return code === SSH_FX_NO_SUCH_FILE || code === "ENOENT";
}

/**
 * Whether `error` is this side's refusal of an oversized file or directory
 * listing, which is final whatever became of the session.
 */
export function isReadSizeRefusal(error: unknown): boolean {
  return (
    error instanceof FrameSizeExceededError ||
    error instanceof DirectoryListingBoundsError
  );
}

/**
 * Whether an operation that failed with `error`, its session since gone, failed
 * because the session was lost. A stall is not a loss: reconnecting after one
 * would let a server that withholds its replies restart the deadline.
 */
export function failedByLosingItsSession(error: unknown): boolean {
  return (
    !isReadSizeRefusal(error) &&
    !(error instanceof TransportOperationStalledError)
  );
}

class SessionLostAgainError extends Error {}

/**
 * The rejection of an operation whose repeat lost its session too, `lost` being
 * the repeat's own failure. It is not tried a third time: a step longer than
 * the server's limit on a session fails however often it is repeated.
 *
 * An undetermined write is returned as it is, since a send tests for that class
 * to say that the message may have reached the partner; so is a `UsageError`,
 * such as a stall over an ended transport, by which the message loop ends the
 * run.
 */
export function sessionLostAgainError(lost: unknown): Error {
  if (
    lost instanceof TransportWriteIndeterminateError ||
    lost instanceof UsageError
  )
    return lost;
  const cause: FailureCause = { kind: "sftp-sessions-cut-off" };
  return markFailureCause(
    new SessionLostAgainError(failureCauseSentence(cause), { cause: lost }),
    cause,
  );
}

/**
 * Whether `error` ends the run wherever another failed operation would be tried
 * again or waited out: an operation cut off twice is not tried a third time
 * ({@link sessionLostAgainError}), and after a refused host key or a failed
 * sign-in the transport dials no more.
 */
export function endsRunAtOnce(error: unknown): boolean {
  if (
    error instanceof SessionLostAgainError ||
    error instanceof HostKeyRefusedError
  )
    return true;
  const kind = failureCauseOf(error)?.kind;
  return kind === "sftp-sign-in-refused" || kind === "sftp-sign-in-unfinished";
}

/**
 * How an interrupted `put` may be repeated: `never`; `verbatim`, as it stands;
 * or `ifShort`, through {@link reissueDirectPut}.
 */
export type PutReissue = "never" | "verbatim" | "ifShort";

/**
 * How a `put` to `dest` may be repeated, given that its bytes are still held: a
 * one-shot stream is never repeated. An append would write its bytes twice. No
 * reader acts on a protocol temp, so that write repeats as it stands; any other
 * name is the final one, which the partner may already have read or removed.
 */
export function putReissueFor(
  dest: string,
  options: PutOptions | undefined,
): PutReissue {
  if (options?.flags === "a") return "never";
  return isProtocolTempName(dest.slice(dest.lastIndexOf("/") + 1))
    ? "verbatim"
    : "ifShort";
}

/**
 * Repeat a `put` whose destination is the final name, by what is there. Only a
 * short file is written again, because no reader acts on one. `destinationSize`
 * resolves undefined where the server reports no file; that, a longer file and
 * a rejection each leave the write undetermined.
 *
 * @param run - Issues the write again.
 * @param lost - The first attempt's rejection.
 */
export async function reissueDirectPut(
  run: () => Promise<unknown>,
  lost: unknown,
  write: {
    readonly dest: string;
    readonly sourceBytes: number;
    readonly destinationSize: () => Promise<number | undefined>;
  },
): Promise<unknown> {
  const size = await write.destinationSize().catch(() => undefined);
  if (size === write.sourceBytes) return undefined;
  if (size !== undefined && size < write.sourceBytes) return run();
  throw indeterminateWriteError(lost, write.dest);
}

/**
 * The most bytes of a file held to know that file again: past the header that
 * numbers a message, so two messages of one size differ in them.
 */
export const FILE_HEAD_BYTES = 64;

/** The file a transport last read: the one the message loop then deletes. */
export interface FileRead {
  readonly path: string;
  /** Its first {@link FILE_HEAD_BYTES} bytes, or all of a shorter file. */
  readonly head: Uint8Array;
  /** Whether a delete of it was attempted and not confirmed. */
  deleteUnconfirmed: boolean;
}

/** `data` read from `path`, holding a copy of its start alone. */
export function fileRead(path: string, data: Uint8Array): FileRead {
  return {
    path,
    head: Uint8Array.from(data.subarray(0, FILE_HEAD_BYTES)),
    deleteUnconfirmed: false,
  };
}

/** The file at a path, as {@link reissueDelete} tells it from the one read. */
export interface FileHeadCheck {
  readonly head: Uint8Array;
  /** Reads the file's first {@link FILE_HEAD_BYTES} bytes, or all of a shorter
   * file, in one attempt under the transport's own bounds. */
  readonly readHead: () => Promise<Uint8Array>;
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return (
    left.length === right.length &&
    left.every((byte, index) => byte === right[index])
  );
}

/**
 * Repeat a delete: a file already gone is the first attempt's own work, and so
 * is another file under its name, which stays. The partner's next message takes
 * the name of the last one where the two have one size. A start that could not
 * be read rejects, and nothing is deleted.
 *
 * @param file - Set where this side read the file; without it the delete is
 * repeated as it stands.
 */
export async function reissueDelete(
  run: () => Promise<void>,
  file?: FileHeadCheck,
): Promise<void> {
  try {
    if (file !== undefined && !sameBytes(await file.readHead(), file.head))
      return;
    await run();
  } catch (error: unknown) {
    if (!isNoSuchFile(error)) throw error;
  }
}

/**
 * One attempt at a delete, a first one or a repeat. Each attempt that follows a
 * failed one at the file `read` goes by {@link reissueDelete}, the message
 * loop's own second delete included.
 *
 * @param read - The file at that path as this side last read it, if it did.
 */
export async function attemptDelete(
  run: () => Promise<void>,
  read: FileRead | undefined,
  readHead: FileHeadCheck["readHead"],
): Promise<void> {
  if (read === undefined) return run();
  const repeats = read.deleteUnconfirmed;
  read.deleteUnconfirmed = true;
  await (repeats ? reissueDelete(run, { head: read.head, readHead }) : run());
  read.deleteUnconfirmed = false;
}

/**
 * Repeat an exclusive create: a file already there (`code` `EEXIST`) is taken as
 * the first attempt's own. The partner can instead have created it in between,
 * which is harmless: the two parties' roles are fixed before the lock file is
 * created, and the lock only decides who cleans up early.
 */
export function reissueExclusiveCreate(
  run: () => Promise<void>,
): Promise<void> {
  return run().catch((error: unknown) => {
    if (codeOf(error) === "EEXIST") return;
    throw error;
  });
}

/**
 * Repeat a rename. A present destination is taken as the first attempt's own
 * work, though its name does not prove who wrote it; what a planted file there
 * gains is in the specification. An absent one does not show that the rename
 * failed, because the partner removes a message once read, so with the source
 * gone too the write is undetermined, as it is where the destination could not
 * be checked. Every status the server answers the repeat with is checked this
 * way; a failure that is no such answer propagates.
 *
 * @param rename.exists - One existence check, bounded by the caller and never
 * itself repeated; a rejection confirms nothing.
 */
export function reissueRename(
  run: () => Promise<void>,
  rename: {
    readonly fromPath: string;
    readonly toPath: string;
    readonly exists: (path: string) => Promise<boolean>;
  },
): Promise<void> {
  const { fromPath, toPath, exists } = rename;
  return run().catch(async (error: unknown) => {
    const code = codeOf(error);
    if (typeof code !== "number" && !isNoSuchFile(error)) throw error;
    const destination = await exists(toPath).then(
      (present) => (present ? "present" : "absent"),
      () => "unanswered",
    );
    if (destination === "present") return;
    if (destination === "absent") {
      // The generic failure is the server's own answer that the rename did not
      // take effect. Any other status can follow a landed and consumed write, so
      // only a source still on the server shows that nothing moved the file.
      if (code === SSH_FX_FAILURE) throw error;
      const sourceHeld = await exists(fromPath).catch(() => false);
      if (sourceHeld) throw error;
    }
    throw indeterminateWriteError(error, toPath);
  });
}

/**
 * Whether `error`, a rename's rejection, is that of one cut off twice: either
 * attempt may have taken effect. Not so where the server answered the repeat
 * with a status before its session was lost.
 */
export function renameCutOffTwice(error: unknown): boolean {
  return (
    error instanceof SessionLostAgainError &&
    typeof codeOf(error.cause) !== "number"
  );
}

/**
 * The rejection of a write whose outcome cannot be known. It names the file and
 * no next step, because the callers that reach it share none; the sentence to
 * act on comes first, where the display cap cannot cut it.
 *
 * @param error - The failure beneath, held only as the `cause`.
 * @param toPath - The destination, composed raw: the display sink escapes the
 * whole chain once.
 */
export function indeterminateWriteError(
  error: unknown,
  toPath: string,
): TransportWriteIndeterminateError {
  return new TransportWriteIndeterminateError(
    `the file may or may not have reached the partner: the operation was ` +
      `cut off before the server answered and could not be confirmed ` +
      `afterwards. ` +
      `Destination: ${toPath}`,
    { cause: error },
  );
}

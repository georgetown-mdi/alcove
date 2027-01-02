// How this party puts an exchange file under its final name: written to a temp
// name and renamed into place, or, with `writeWithoutRenaming` on, written to
// the final name directly. docs/spec/FILE_SYNC_RUN.md, Writing without
// renaming.

import {
  TransportWriteIndeterminateError,
  UsageError,
  chainDetailCauses,
  errorMessage,
  statesItsOwnNextStep,
} from "@alcove/errors/errors";
import { redactPrivateKeyMaterial } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import {
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import type { FileTransportClient } from "../fileSyncConnection.ts";

// How a failed rename is quoted in the refusal, following "failed". "No such
// file" is SFTP status 2 (SSH_FX_NO_SUCH_FILE) or ENOENT from a local folder;
// any other failure is quoted by its own status or code and message.
function describeRenameFailure(err: unknown): string {
  const code = (err as { code?: unknown } | null | undefined)?.code;
  if (code === 2 || code === "ENOENT") return 'with "no such file"';
  const message = errorMessage(err).replace(/\.+$/, "");
  if (typeof code === "number") return `with SFTP status ${code} (${message})`;
  if (typeof code === "string" && !message.includes(code))
    return `with ${code} (${message})`;
  return `(${message})`;
}

// Whether `err` is the server's or the folder's own answer to a rename: a
// numeric SFTP status, or the system error of the local call. A lost connection
// and a failed reconnection can have a `code` too, such as ECONNREFUSED, and
// answer nothing.
function answersRename(err: unknown): boolean {
  const { code, syscall } = (err ?? {}) as {
    code?: unknown;
    syscall?: unknown;
  };
  return (
    typeof code === "number" ||
    (typeof code === "string" && syscall === "rename")
  );
}

/**
 * Renames `tempPath`, which this party has just written, to `finalPath`. A
 * terminal failure the server or folder answered with a status or error code
 * is rethrown under the `rename-refused` cause, over a link quoting that
 * answer and one naming the file. Every other failure (an
 * undetermined write, one that already states its own next step, a dropped
 * session, a refused host key on re-dial) is rethrown as itself.
 *
 * @internal
 */
export async function renameOwnTemp(
  client: FileTransportClient,
  tempPath: string,
  finalPath: string,
  finalName: string,
): Promise<void> {
  try {
    await client.rename(tempPath, finalPath);
  } catch (err: unknown) {
    if (
      err instanceof TransportWriteIndeterminateError ||
      err instanceof UsageError ||
      statesItsOwnNextStep(err) ||
      !answersRename(err)
    )
      throw err;
    const cause = { kind: "rename-refused" } as const;
    throw markFailureCause(
      new Error(failureCauseSentence(cause), {
        cause: chainDetailCauses(
          [
            `the rename failed ${describeRenameFailure(err)}`,
            `renamed to: ${redactPrivateKeyMaterial(finalName)}`,
          ],
          err,
        ),
      }),
      cause,
    );
  }
}

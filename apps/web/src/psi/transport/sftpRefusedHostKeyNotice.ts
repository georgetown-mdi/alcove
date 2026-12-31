/**
 * What a browser SFTP run states about a host key it refused as it ended,
 * where the run's own outcome does not. Nothing of it is stored.
 */

import { HostKeyRefusedError, causeChainSome } from "@alcove/errors/errors";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";

import type { RunConnection } from "./runConnection";

/** The notice of `refusal`, composed raw for the seat's `onWarning` sink to
 * escape. The fingerprint is a digest this side computed. */
function noticeOf(refusal: HostKeyRefusedError): string {
  const cause = failureCauseOf(refusal);
  return cause?.kind === "sftp-host-key-changed"
    ? "As this run was ending, the SFTP server presented a host key with " +
        `fingerprint ${cause.presented}, which is not the one this exchange ` +
        "expects, so this page did not sign in to it. Before the next " +
        "exchange, ask the server's administrator whether the key was changed."
    : "As this run was ending, the SFTP server presented a host key this " +
        "page could not check, so this page did not sign in to it. Before the " +
        "next exchange, ask the server's administrator about the key.";
}

/**
 * The run notice for `refusal`, or undefined where no key was refused or
 * `failure`, what the run ended on, is a refused key and states it already.
 */
export function hostKeyRefusedAtCloseNotice(
  refusal: HostKeyRefusedError | undefined,
  failure: unknown,
): string | undefined {
  if (
    refusal === undefined ||
    causeChainSome(failure, (link) => link instanceof HostKeyRefusedError)
  )
    return undefined;
  return noticeOf(refusal);
}

/**
 * Raise {@link hostKeyRefusedAtCloseNotice} once `connection` has closed.
 * `failure` is undefined for a run that completed.
 */
export async function raiseHostKeyRefusedAtClose(
  connection: Pick<RunConnection, "refusedHostKey">,
  failure: unknown,
  onRunNotice: (message: string) => void,
): Promise<void> {
  const notice = hostKeyRefusedAtCloseNotice(
    await connection.refusedHostKey?.(),
    failure,
  );
  if (notice !== undefined) onRunNotice(notice);
}

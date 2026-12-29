// Names, by the failure-cause catalog, a first dial that never reached the SFTP
// server, a sign-in the server refused or did not finish on any dial, and a
// folder it does not have; and
// states a server lost after the run had connected in `@alcove/file-sync`'s
// account of it. ssh2 reports each in words of its own that name no server,
// user or folder, and a server can write any of those words into its disconnect
// message, so what decides is a network error code of this host's or the dial's
// own ending (./sftpDialEnding). A failure with neither is returned as it
// stands.

import {
  NAME_NOT_RESOLVED_CODES,
  NO_CONNECTION_CODES,
  failureCauseOf,
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import { serverLostError } from "@alcove/file-sync/fileSyncMessageLoop";
import {
  keepOperatorSuppliedText,
  messageWithOperatorText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import { redactPrivateKeyMaterial } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type {
  FailureCause,
  SftpServerUnreachableFailure,
  SftpSignInCredential,
} from "@alcove/failure-causes/failureCause";

import { sentenceWithOwnValue } from "../ownValueSentence";
import { peerProbeTargetFromConnectOptions } from "./sftpPeerIdentification";
import { isFailedSignIn } from "./sftpDialEnding";
import type { DialEnding } from "./sftpDialEnding";

/** The connect options this module reads, as the connection assigns them. */
interface DialOptions {
  host?: unknown;
  port?: unknown;
  username?: unknown;
  password?: unknown;
  privateKey?: unknown;
  readyTimeout?: unknown;
}

const codeOf = (error: unknown): unknown =>
  (error as { code?: unknown } | null | undefined)?.code;

function unreachableFailure(
  error: Error,
  readyTimeoutMs: unknown,
  ending: DialEnding | undefined,
): SftpServerUnreachableFailure | undefined {
  const code = codeOf(error);
  const noConnection = NO_CONNECTION_CODES.find((known) => known === code);
  if (noConnection !== undefined)
    return { failure: "no-connection", code: noConnection };
  const nameNotResolved = NAME_NOT_RESOLVED_CODES.find(
    (known) => known === code,
  );
  if (nameNotResolved !== undefined)
    return { failure: "name-not-resolved", code: nameNotResolved };
  return typeof readyTimeoutMs === "number" && ending === "connect-timed-out"
    ? { failure: "no-answer", timedOutMs: readyTimeoutMs }
    : undefined;
}

function offeredCredential({
  password,
  privateKey,
}: DialOptions): SftpSignInCredential | undefined {
  if (privateKey === undefined)
    return password === undefined ? undefined : "password";
  return password === undefined ? "key" : "password-and-key";
}

function dialFailureCause(
  error: Error,
  options: DialOptions,
  ending: DialEnding | undefined,
): FailureCause | undefined {
  // Ahead of the error's code, which a reset during the sign-in has too.
  if (isFailedSignIn(ending)) {
    const { username, readyTimeout } = options;
    if (
      ending === "key-cannot-sign" ||
      typeof username !== "string" ||
      username === ""
    )
      return undefined;
    const credential = offeredCredential(options);
    const signIn = {
      username: redactPrivateKeyMaterial(username),
      ...(credential === undefined ? {} : { credential }),
    };
    return ending === "sign-in-refused"
      ? { kind: "sftp-sign-in-refused", ...signIn }
      : {
          kind: "sftp-sign-in-unfinished",
          ...signIn,
          ...(ending === "sign-in-timed-out" && typeof readyTimeout === "number"
            ? { timedOutMs: readyTimeout }
            : {}),
        };
  }
  const failure = unreachableFailure(error, options.readyTimeout, ending);
  const endpoint = peerProbeTargetFromConnectOptions(options);
  return failure === undefined || endpoint === undefined
    ? undefined
    : {
        kind: "sftp-server-unreachable",
        host: redactPrivateKeyMaterial(endpoint.host),
        port: endpoint.port,
        ...failure,
      };
}

function keepingCode(failure: Error, error: unknown): Error {
  const code = codeOf(error);
  return code === undefined ? failure : Object.assign(failure, { code });
}

/**
 * `error` under the catalog's sentence for `cause`, keeping its `code` and
 * itself as the `cause` link. The username is marked as this party's own: no
 * invitation has one, so it is typed or written in this party's configuration.
 * A host and a folder can come from the partner's invitation and stay unmarked.
 */
function explained(error: unknown, cause: FailureCause): Error {
  const message =
    cause.kind === "sftp-sign-in-refused" ||
    cause.kind === "sftp-sign-in-unfinished"
      ? sentenceWithOwnValue(cause)
      : messageWithOperatorText`${failureCauseSentence(cause)}`;
  return markFailureCause(
    keepOperatorSuppliedText(
      keepingCode(new Error(message.text, { cause: error }), error),
      message,
    ),
    cause,
  );
}

/**
 * The failure of a dial made with `options` and ended by `ending`, named when
 * the server was not reached, or refused or did not finish the sign-in, else
 * `error` as it stands. A re-dial takes it for a failed sign-in alone.
 *
 * @internal
 */
export function explainDialFailure(
  error: unknown,
  options: DialOptions,
  ending: DialEnding | undefined,
): unknown {
  if (!(error instanceof Error) || failureCauseOf(error) !== undefined)
    return error;
  const cause = dialFailureCause(error, options, ending);
  return cause === undefined ? error : explained(error, cause);
}

/**
 * The failure of a re-dial that ends a run which had connected: where
 * {@link explainDialFailure} would name a first dial's, `@alcove/file-sync`'s
 * account of a server lost for `failedForMs`, in whole seconds rounded up, else
 * `error` as it stands. A failed sign-in arrives named already and keeps its
 * own cause.
 *
 * @internal
 */
export function explainReconnectFailure(
  error: unknown,
  options: DialOptions,
  ending: DialEnding | undefined,
  failedForMs: number,
): unknown {
  if (
    !(error instanceof Error) ||
    failureCauseOf(error) !== undefined ||
    dialFailureCause(error, options, ending) === undefined
  )
    return error;
  const seconds = Math.max(1, Math.ceil(failedForMs / 1000));
  return keepingCode(serverLostError(seconds * 1000, error), error);
}

/**
 * The failure of opening the folder at `path` for a listing, named when the
 * server answered SSH_FX_NO_SUCH_FILE (2), else `error` as it stands.
 *
 * @internal
 */
export function explainFolderOpenFailure<E>(error: E, path: string): E | Error {
  return codeOf(error) === 2
    ? explained(error, {
        kind: "sftp-folder-missing",
        path: redactPrivateKeyMaterial(path === "" ? "." : path),
      })
    : error;
}

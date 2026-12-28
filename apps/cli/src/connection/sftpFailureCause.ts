// Names, by the failure-cause catalog, a first dial that never reached the SFTP
// server, a sign-in it refused, and a folder it does not have; and states a
// server lost after the run had connected in core's account of it. ssh2 reports
// each in words of its own that name no server, user or folder; the wording
// matched here is driven against a real server in
// apps/cli/test/integration/sftpFailureCauses.test.ts, and an unmatched
// failure is returned as it stands.

import {
  NAME_NOT_RESOLVED_CODES,
  NO_CONNECTION_CODES,
  failureCauseOf,
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import { serverLostError } from "@alcove/core/connection/fileSyncMessageLoop";
import { redactPrivateKeyMaterial } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type {
  FailureCause,
  SftpServerUnreachableFailure,
  SftpSignInCredential,
} from "@alcove/failure-causes/failureCause";

import { peerProbeTargetFromConnectOptions } from "./sftpPeerIdentification";

/** ssh2's rejection once every sign-in method was refused. */
const SIGN_IN_REFUSED_FRAGMENT = "All configured authentication methods failed";

/** ssh2's rejection when its connect timeout, `readyTimeout`, ran out. */
const HANDSHAKE_TIMEOUT_FRAGMENT = "Timed out while waiting for handshake";

/** The connect options this module reads, as core assigns them. */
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
  return typeof readyTimeoutMs === "number" &&
    error.message.includes(HANDSHAKE_TIMEOUT_FRAGMENT)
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
): FailureCause | undefined {
  if (error.message.includes(SIGN_IN_REFUSED_FRAGMENT)) {
    const { username } = options;
    if (typeof username !== "string" || username === "") return undefined;
    const credential = offeredCredential(options);
    return {
      kind: "sftp-sign-in-refused",
      username: redactPrivateKeyMaterial(username),
      ...(credential === undefined ? {} : { credential }),
    };
  }
  const failure = unreachableFailure(error, options.readyTimeout);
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

/** `error` under the catalog's sentence for `cause`, keeping its `code` and
 * itself as the `cause` link. */
function explained(error: unknown, cause: FailureCause): Error {
  return markFailureCause(
    keepingCode(
      new Error(failureCauseSentence(cause), { cause: error }),
      error,
    ),
    cause,
  );
}

/**
 * The failure of a run's first dial, made with `options`, named when the server
 * was not reached or refused the sign-in, else `error` as it stands.
 *
 * @internal
 */
export function explainDialFailure(
  error: unknown,
  options: DialOptions,
): unknown {
  if (!(error instanceof Error) || failureCauseOf(error) !== undefined)
    return error;
  const cause = dialFailureCause(error, options);
  return cause === undefined ? error : explained(error, cause);
}

/**
 * The failure of a re-dial that ends a run which had connected: where
 * {@link explainDialFailure} would name a first dial's, core's account of a
 * server lost for `failedForMs`, in whole seconds rounded up, else `error` as
 * it stands. A refused sign-in takes that account too, since the server had
 * accepted the same credential.
 *
 * @internal
 */
export function explainReconnectFailure(
  error: unknown,
  options: DialOptions,
  failedForMs: number,
): unknown {
  if (
    !(error instanceof Error) ||
    failureCauseOf(error) !== undefined ||
    dialFailureCause(error, options) === undefined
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

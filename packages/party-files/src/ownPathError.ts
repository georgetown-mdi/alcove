import { getSystemErrorMap } from "node:util";

import {
  keepOperatorSuppliedText,
  markOwnValue,
  messageWithOperatorText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import type { MessageWithOperatorText } from "@alcove/untrusted-text/operatorSuppliedText";

/** The system's words for each error code, by the code's name. Those for
 * `ENOTSUP` say "on socket", which a file or folder is not. */
const SYSTEM_ERROR_WORDS: ReadonlyMap<string, string> = new Map([
  ...getSystemErrorMap().values(),
  ["ENOTSUP", "operation not supported"],
]);

/**
 * The system's words for an error and its code, as a message states them after
 * the path it names: " (permission denied, EACCES)". A code the system has no
 * words for is stated alone, and nothing where `failure` has no code. In place
 * of the system's own message, which repeats the path.
 */
export function errnoClause(failure: unknown): string {
  const code = (failure as { code?: unknown } | null | undefined)?.code;
  if (typeof code !== "string") return "";
  const words = SYSTEM_ERROR_WORDS.get(code);
  return words === undefined ? ` (${code})` : ` (${words}, ${code})`;
}

/**
 * Whether `message` names `ownPath`: one of its parts is marked as the
 * operator's and is that path exactly. A caller quoting a message that does
 * not puts the path first.
 */
export function namesOwnPath(
  message: MessageWithOperatorText,
  ownPath: string,
): boolean {
  return message.spans.some(
    (span) => span.operatorSupplied && span.text === ownPath,
  );
}

/**
 * Whether `err` is a failed system call other than one starting a program: an
 * error with a string `code` and a string `syscall` that does not begin with
 * `spawn`. The call is not checked to be one on a file, so a failed socket
 * call is accepted too.
 */
export function isSystemCallError(
  err: unknown,
): err is NodeJS.ErrnoException & { code: string } {
  if (!(err instanceof Error)) return false;
  const { code, syscall } = err as NodeJS.ErrnoException;
  return (
    typeof code === "string" &&
    typeof syscall === "string" &&
    !syscall.startsWith("spawn")
  );
}

/**
 * `err`, with each path a file system call failed on marked as the operator's
 * where its message names one, so the message shows it as typed. Only for a
 * failure on a path this party chose, or on a file Alcove names beside one.
 * Never for the exchange folder, whose path an invitation can state and whose
 * file names a partner writes. Any other error is returned as it stands.
 */
export function withOwnPathMarked<E>(err: E): E {
  if (!(err instanceof Error)) return err;
  const { path, dest } = err as NodeJS.ErrnoException & { dest?: unknown };
  let marked: MessageWithOperatorText = messageWithOperatorText``;
  let rest = err.message;
  for (const own of [path, dest]) {
    if (typeof own !== "string" || own === "") continue;
    const at = rest.indexOf(own);
    if (at === -1) continue;
    const end = at + own.length;
    marked = messageWithOperatorText`${marked}${markOwnValue(rest.slice(0, end), own)}`;
    rest = rest.slice(end);
  }
  return keepOperatorSuppliedText(
    err,
    messageWithOperatorText`${marked}${rest}`,
  );
}

import {
  keepOperatorSuppliedText,
  markOwnValue,
  messageWithOperatorText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import type { MessageWithOperatorText } from "@alcove/untrusted-text/operatorSuppliedText";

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

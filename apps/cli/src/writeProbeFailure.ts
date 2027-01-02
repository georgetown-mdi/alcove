/** What a failed owner-only write probe's error says happened. */

import path from "node:path";

import {
  messageWithOperatorText,
  operatorSuppliedText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import type { MessageWithOperatorText } from "@alcove/untrusted-text/operatorSuppliedText";
import { accessListCommandFailure } from "@alcove/party-files/fileUtils";
import { errnoClause } from "@alcove/party-files/ownPathError";

/** Whether `failure` is a command that ran and exited with a non-zero status. */
function exitedNonZero(failure: unknown): boolean {
  const { status, syscall } = (failure ?? {}) as {
    status?: unknown;
    syscall?: unknown;
  };
  // A command ended by its time limit has the `syscall` of its start.
  return typeof status === "number" && status !== 0 && syscall === undefined;
}

/**
 * What an owner-only write probe's failure is: a refused system call, an
 * access-list command that ran and exited with a non-zero status, or else a
 * check that could not be made, with what failed.
 */
export function classifyProbeFailure(
  err: unknown,
):
  | { kind: "system-call"; syscall: string }
  | { kind: "access-list-refused" }
  | { kind: "unchecked"; failure: unknown } {
  const { syscall } = err as NodeJS.ErrnoException;
  if (syscall !== undefined && !syscall.startsWith("spawnSync"))
    return { kind: "system-call", syscall };
  const command =
    err instanceof Error ? accessListCommandFailure(err) : undefined;
  return syscall === undefined && exitedNonZero(command)
    ? { kind: "access-list-refused" }
    : { kind: "unchecked", failure: command ?? err };
}

/**
 * Why the write probe's check could not be made: the failure's own text, or,
 * where that names the probe file, as the text of a command ended by a signal
 * does, the signal or the error code alone. The text is put on one line, with
 * no full stop, since a command's own output can be in it.
 */
export function uncheckedReason(
  failure: unknown,
  probePath: string,
): MessageWithOperatorText {
  const text = (failure instanceof Error ? failure.message : String(failure))
    .trim()
    .replace(/\s*[\r\n]+\s*/g, ": ")
    .replace(/\.$/, "");
  if (!text.includes(path.basename(probePath)))
    return messageWithOperatorText`: ${operatorSuppliedText(text)}`;
  const { signal } = failure as { signal?: unknown };
  return typeof signal === "string"
    ? messageWithOperatorText`: the program that limits a file there to its owner was stopped (${signal})`
    : messageWithOperatorText`${errnoClause(failure)}`;
}

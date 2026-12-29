import { annotate, annotationKey, annotationOf } from "./failureAnnotation.ts";

// The command lines a refusal tells the operator to run, held beside the
// error so an application shows each on a line of its own.

/** The lines to show beneath a message, each with its own indent. */
const COMMANDS_TO_COPY = annotationKey<readonly string[]>(
  "command lines to copy",
);

/**
 * `err`, with the command lines its message tells the operator to run, each
 * shown on a line of its own beneath the rendered message. They are outside
 * the per-link budget `sanitizeErrorForDisplay` cuts a message at, so no cut
 * falls inside one. Each line is display-safe as given: every
 * operator-supplied argument rendered, then quoted for a shell. It holds only
 * fixed text and values this party chose, never one a partner or a server
 * chose: the event stream marks each line as this party's own.
 */
export function withCommandsToCopy<E extends object>(
  err: E,
  commands: readonly string[],
): E {
  return withCommandBlockToCopy(
    err,
    commands.map((command) => `  ${command}`),
  );
}

/**
 * {@link withCommandsToCopy} for commands that need a sentence between them,
 * such as the operator's own command and then the ones their partner runs:
 * each of `lines`, a sentence or an indented command, is shown as given.
 */
export function withCommandBlockToCopy<E extends object>(
  err: E,
  lines: readonly string[],
): E {
  return annotate(err, COMMANDS_TO_COPY, lines);
}

/**
 * The lines {@link withCommandsToCopy} or {@link withCommandBlockToCopy}
 * attached to `err` or a link of its cause chain; `undefined` when it holds
 * none.
 */
export function commandsToCopyBeneath(err: unknown): string | undefined {
  const lines = annotationOf(err, COMMANDS_TO_COPY);
  return lines === undefined || lines.length === 0
    ? undefined
    : lines.join("\n");
}

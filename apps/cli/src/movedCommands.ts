import type { Argv } from "yargs";

import { UsageError } from "@alcove/errors/errors";

import { parseOrExit } from "./util/flags";

/** A command 0.9.0-beta.1 ran under another name: its old and new words. */
export interface MovedCommand {
  /** The beta.1 words after `alcove`, such as `doctor relay`. */
  readonly from: string;
  /** The words that run it in this version, such as `relay check`. */
  readonly to: string;
}

/**
 * Every command name 0.9.0-beta.1 used that this version runs under another
 * name. An old name is refused with exit 64, naming the new one; it is never
 * run, so a beta.1 command line in a script or a partner's notes fails at
 * once rather than doing something else.
 */
export const MOVED_COMMANDS: readonly MovedCommand[] = [
  { from: "update", to: "terms update" },
  { from: "apply", to: "terms apply" },
  { from: "fingerprint", to: "identity fingerprint" },
  { from: "verify-receipt", to: "receipt verify" },
  { from: "enroll-relay", to: "relay enroll" },
  { from: "doctor relay", to: "relay check" },
  { from: "probe-host-key", to: "doctor host-key" },
];

/** The refusal an old command name answers with. */
export function movedCommandMessage(moved: MovedCommand): string {
  return (
    `'alcove ${moved.from}' is now 'alcove ${moved.to}', so nothing was ` +
    `run. Run 'alcove ${moved.to}' with the same options.`
  );
}

/**
 * Register, hidden from help, each moved command whose old words are
 * `parent` followed by one more word, so yargs matches the old name wherever
 * its flags and positionals sit and the refusal fires before help, option
 * validation and the quick exchange's URL handling. The refusal is raised in
 * the builder, which yargs runs before any of those, and nothing is written.
 */
export function registerMovedCommands(
  cmd: Argv,
  parent: readonly string[],
): Argv {
  for (const moved of MOVED_COMMANDS) {
    const words = moved.from.split(" ");
    const last = words.at(-1);
    if (
      last === undefined ||
      words.length !== parent.length + 1 ||
      words.some(
        (word, index) => index < parent.length && word !== parent[index],
      )
    )
      continue;
    cmd.command(last, false, () =>
      parseOrExit(() => {
        throw new UsageError(movedCommandMessage(moved));
      }),
    );
  }
  return cmd;
}

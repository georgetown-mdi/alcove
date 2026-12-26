import type { Argv } from "yargs";

import { UsageError } from "@alcove/errors/errors";

import { CLI_COMMAND_PATHS } from "./usageHints";
import { parseOrExit } from "./util/flags";

/** A command an earlier release ran under another name: its old and new words. */
export interface MovedCommand {
  /** The words after `alcove` in {@link release}, such as `doctor relay`. */
  readonly from: string;
  /** The release that used the old words. */
  readonly release: "0.9.0-beta.1" | "0.9.0-beta.2";
  /** The words that run it in this version, such as `relay check`. */
  readonly to: string;
}

/**
 * Every command name an earlier release used that this version runs under
 * another name. An old name is refused with exit 64, naming the new one; it is
 * never run, so an old command line in a script or a partner's notes fails at
 * once rather than doing something else.
 */
export const MOVED_COMMANDS: readonly MovedCommand[] = [
  { from: "update", release: "0.9.0-beta.1", to: "terms update" },
  { from: "apply", release: "0.9.0-beta.1", to: "terms apply" },
  { from: "fingerprint", release: "0.9.0-beta.1", to: "signing fingerprint" },
  {
    from: "identity fingerprint",
    release: "0.9.0-beta.2",
    to: "signing fingerprint",
  },
  { from: "verify-receipt", release: "0.9.0-beta.1", to: "record verify" },
  { from: "receipt verify", release: "0.9.0-beta.2", to: "record verify" },
  { from: "enroll-relay", release: "0.9.0-beta.1", to: "relay enroll" },
  { from: "doctor relay", release: "0.9.0-beta.1", to: "relay check" },
  { from: "probe-host-key", release: "0.9.0-beta.1", to: "doctor host-key" },
];

/** The refusal an old command name answers with. */
export function movedCommandMessage(moved: MovedCommand): string {
  return (
    `'alcove ${moved.from}' is now 'alcove ${moved.to}', so nothing was ` +
    `run. Run 'alcove ${moved.to}' with the same options.`
  );
}

/**
 * Register, hidden from help, the next word of each moved command whose old
 * words begin with `parent`, so yargs matches the old name wherever its flags
 * and positionals sit and the refusal fires before help, option validation and
 * the quick exchange's URL handling. The refusal is raised in the builder,
 * which yargs runs before any of those, and nothing is written.
 *
 * Where that word named a group this version does not have, as `identity` did,
 * the group itself is refused, so `alcove identity` alone names the new command
 * too. A group this version still has registers its own old subcommands.
 */
export function registerMovedCommands(
  cmd: Argv,
  parent: readonly string[],
): Argv {
  for (const moved of MOVED_COMMANDS) {
    const words = moved.from.split(" ");
    if (
      words.length <= parent.length ||
      parent.some((word, index) => word !== words[index])
    )
      continue;
    const path = words.slice(0, parent.length + 1);
    if (CLI_COMMAND_PATHS.includes(path.join(" "))) continue;
    cmd.command(path[parent.length], false, () =>
      parseOrExit(() => {
        throw new UsageError(movedCommandMessage(moved));
      }),
    );
  }
  return cmd;
}

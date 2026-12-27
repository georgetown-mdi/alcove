import {
  powerShellJoinCommand,
  shellJoinCommand,
} from "@alcove/printed-run-commands/commandLineQuoting";
import { IDENTITY_NAME_ARGUMENT } from "@alcove/printed-run-commands/dockerRunCommand";

import type { WorkingFolderCommandLines } from "@alcove/printed-run-commands/dockerRunCommand";

/** A command for an installed Alcove, as one line run from the working folder,
 * in PowerShell where `powerShell`. */
export interface InstalledCommandLine {
  installedCommand: string;
  powerShell: boolean;
}

/** A command the console's copy names for the operator to run once: the
 * image's for each shell, or an installed Alcove's one line. */
export type OneOffCommand = WorkingFolderCommandLines | InstalledCommandLine;

/** `alcove` with `args` as an installed Alcove's one line. The argument
 * holding a name the operator replaces is double-quoted. */
export function installedCommandLine(
  args: ReadonlyArray<string>,
  powerShell: boolean,
): InstalledCommandLine {
  const argv = ["alcove", ...args];
  const quoted = (token: string) => token === IDENTITY_NAME_ARGUMENT;
  return {
    installedCommand: powerShell
      ? powerShellJoinCommand(argv, quoted)
      : shellJoinCommand(argv, () => false, quoted),
    powerShell,
  };
}

/** How a sentence names `command` under it, which differs by system only where
 * it runs from the image. */
export function commandBelow(command: OneOffCommand): string {
  return "installedCommand" in command
    ? "command below"
    : "command below for your system";
}

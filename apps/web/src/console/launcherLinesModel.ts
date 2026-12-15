import { CRONTAB_ACCOUNT_NOTE, cronLine } from "@recurring/scheduledRunCommand";
import {
  powerShellJoinCommand,
  shellJoinCommand,
  windowsJoinCommand,
} from "@psi/managed/recurringHandoff";
import { CONTROL_OR_DIRECTION_CHARACTER } from "@psi/dockerRunCommand";
import { cmdTaskSchedulerLine } from "@recurring/scheduleTemplates";

import type { HandoffLauncher } from "@jobContract/jobHandoff";

/**
 * The launcher's run mode, as one line run by hand and one scheduler entry. A
 * Windows `taskSchedulerLine` is absent where a shared folder is on a network
 * share.
 */
export type LauncherLines =
  | { platform: "posix"; runCommand: string; cronLine: string }
  | { platform: "windows"; runCommand: string; taskSchedulerLine?: string };

/** A Windows folder without the backslashes ending it, which would escape the
 * closing quote of a quoted argument; a drive root keeps its one backslash,
 * since `C:` names the drive's current folder rather than its root. */
function windowsFolder(folder: string): string {
  const trimmed = folder.replace(/\\+$/, "");
  if (trimmed === "") return folder;
  return /^[A-Za-z]:$/.test(trimmed) ? `${trimmed}\\` : trimmed;
}

/** The launcher's own arguments: each folder it was started with, then the
 * input file to run the exchange on. */
function launcherArguments(
  launcher: HandoffLauncher,
  inputName: string,
): Array<string> {
  const { dataRoot, inputDir, rendezvousDir, rendezvousOutboundDir } = launcher;
  const named = (flag: string, folder: string | undefined) => {
    if (folder === undefined) return [];
    return [
      flag,
      launcher.platform === "windows" ? windowsFolder(folder) : folder,
    ];
  };
  return launcher.platform === "posix"
    ? [
        ...named("--data-root", dataRoot),
        ...named("--input-dir", inputDir),
        ...named("--rendezvous-dir", rendezvousDir),
        "--exchange",
        inputName,
      ]
    : [
        ...named("-DataRoot", dataRoot),
        ...named("-InputDir", inputDir),
        ...named("-RendezvousDir", rendezvousDir),
        ...named("-RendezvousOutboundDir", rendezvousOutboundDir),
        "-Exchange",
        inputName,
      ];
}

/**
 * The lines that run `launcher` in its run mode on `inputName`, or undefined
 * for an input name a command line cannot show.
 */
export function launcherLines(
  launcher: HandoffLauncher,
  inputName: string,
): LauncherLines | undefined {
  if (CONTROL_OR_DIRECTION_CHARACTER.test(inputName)) return undefined;
  const args = launcherArguments(launcher, inputName);
  const { launcherPath } = launcher;
  if (launcher.platform === "posix")
    return {
      platform: "posix",
      runCommand: shellJoinCommand(["bash", launcherPath, ...args]),
      cronLine: cronLine(
        shellJoinCommand(["/bin/bash", launcherPath, ...args]),
        undefined,
      ),
    };
  const runCommand = powerShellJoinCommand([
    "powershell",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    launcherPath,
    ...args,
  ]);
  if (launcher.networkShare) return { platform: "windows", runCommand };
  return {
    platform: "windows",
    runCommand,
    taskSchedulerLine: cmdTaskSchedulerLine(
      windowsJoinCommand([
        "powershell.exe",
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        launcherPath,
        ...args,
      ]),
    ),
  };
}

/** What the launcher lines do, for the input file the run reads. */
export function launcherIntro(inputName: string): string {
  return (
    "The launcher you started the console with runs this exchange again " +
    "over the same folders, on the alcove.yaml and .alcove.key in your " +
    "working folder as your last run here left them. Each run checks the " +
    `folders first, reads ${inputName} from your input folder (your working ` +
    "folder if you gave none), and writes its result and exchange.log to " +
    `your working folder. Replace ${inputName} with the current data before ` +
    "each run."
  );
}

/** The note under the cron line. */
export const LAUNCHER_CRON_NOTE =
  `${CRONTAB_ACCOUNT_NOTE} A scheduled job does not use your shell's PATH: ` +
  "if command -v docker names a folder other than /usr/bin or /bin, add a " +
  "PATH= line naming that folder above this line in the crontab.";

/** What happened where there is no Task Scheduler entry, and what to do. */
export const LAUNCHER_NETWORK_SHARE_NOTE =
  "There is no Task Scheduler entry for a folder on a network share, because " +
  "a scheduled run needs every folder on a drive of this PC. Run the line " +
  "above by hand to run the exchange again.";

/** The heading over the launcher lines: a schedule is promised only where a
 * schedule line is shown. */
export function launcherHeading(lines: LauncherLines): string {
  return lines.platform === "windows" && lines.taskSchedulerLine === undefined
    ? "Run it again on this machine"
    : "Schedule it on this machine";
}

/** What a run whose SFTP credential was pasted needs before it is scheduled. */
export const LAUNCHER_PASTED_CREDENTIAL_NOTE =
  "The SFTP credential you pasted into the console is not saved as a file, " +
  "and a scheduled run needs one. The launcher mounts only the folders you " +
  "started it with, so save the credential as a file in your working folder " +
  "and set the credential path in alcove.yaml to that file's name. The " +
  "console then warns that the credential is in your working folder, which " +
  "each run writes to; keep that folder out of any sync.";

import { CRONTAB_ACCOUNT_NOTE, cronLine } from "@recurring/scheduledRunCommand";
import {
  powerShellJoinCommand,
  shellJoinCommand,
  windowsJoinCommand,
} from "@alcove/printed-run-commands/commandLineQuoting";
import { CONTROL_OR_DIRECTION_CHARACTER } from "@alcove/printed-run-commands/dockerRunCommand";
import { cmdTaskSchedulerLine } from "@recurring/scheduleTemplates";

import type {
  HandoffKeptCredential,
  HandoffLauncher,
} from "@alcove/console-job-api/jobHandoff";

/**
 * The launcher's run mode, as one line run by hand and one scheduler entry.
 * `networkShare` is whether a Windows shared folder is on a network share, and
 * `mappedDrive` whether a shared folder is given as a drive-letter path, which
 * may be a mapped drive a scheduled run reaches only while it is connected.
 */
export type LauncherLines =
  | { platform: "posix"; runCommand: string; cronLine: string }
  | {
      platform: "windows";
      runCommand: string;
      taskSchedulerLine: string;
      networkShare: boolean;
      mappedDrive: boolean;
    };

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
  const {
    dataRoot,
    inputDir,
    rendezvousDir,
    rendezvousOutboundDir,
    volumeName,
  } = launcher;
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
        ...(volumeName === undefined ? [] : ["-VolumeName", volumeName]),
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
  return {
    platform: "windows",
    runCommand,
    networkShare: launcher.networkShare,
    mappedDrive: [launcher.rendezvousDir, launcher.rendezvousOutboundDir].some(
      (folder) => folder !== undefined && /^[A-Za-z]:/.test(folder),
    ),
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

/** The note under the Task Scheduler line where a shared folder is on a
 * network share: how a run reaches the share through `volumeName`, the
 * exchange's own volume where the launcher named it, and what to do when it
 * cannot. A shared folder given as a drive letter adds what a mapped drive
 * needs. */
export function launcherNetworkShareNote(
  mappedDrive: boolean,
  volumeName?: string,
): string {
  const note =
    volumeName === undefined
      ? "Each run reaches your network share through the volume the launcher " +
        "made when it started the console, with the username and password " +
        "you gave then, and asks nothing. If that password changes or the " +
        "volume is removed, the run stops: start the console again once to " +
        "set the share up again."
      : `Each run reaches your network share through the volume ${volumeName}, ` +
        "which the launcher made for this exchange when it started the " +
        "console, with the username and password you gave then, and asks " +
        "nothing. If that password changes or the volume is removed, the run " +
        "stops: start the console again once with -VolumeName " +
        `${volumeName} to set the share up again.`;
  if (!mappedDrive) return note;
  return (
    `${note} If a shared folder is on a mapped drive such as Z:, that drive ` +
    "has to be connected when the task runs. To avoid that, start the " +
    "console with the folder's network path, such as " +
    "\\\\server\\share\\folder, and these lines name that path instead."
  );
}

/** What a run whose SFTP credential was pasted needs before these lines
 * schedule it. They mount no volume for the console's credential folder. */
export function launcherPastedCredentialNote(
  credentialKept: HandoffKeptCredential | undefined,
): string {
  const unread =
    credentialKept === "mount"
      ? "A scheduled run reads the file the console wrote your pasted SFTP " +
        "credential to only in a container with the same volume at the same " +
        "path, which these lines do not mount. "
      : "A scheduled run cannot read the file the console wrote your pasted " +
        "SFTP credential to. ";
  return (
    `${unread}Save the credential as a file in your working folder, set the ` +
    "credential path in alcove.yaml to that file's name, and keep that " +
    "folder out of any sync."
  );
}

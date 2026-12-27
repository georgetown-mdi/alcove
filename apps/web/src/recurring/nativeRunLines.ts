import {
  HANDOFF_PATH_PLACEHOLDERS,
  bindPathHostSource,
  windowsPlaceholder,
} from "@alcove/printed-run-commands/handoffBindPaths";
import {
  powerShellJoinCommand,
  windowsJoinCommand,
} from "@alcove/printed-run-commands/commandLineQuoting";
import {
  renderOperatorSuppliedText,
  replaceControlsInResultCell,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import { CONSOLE_MOUNT_POINTS } from "@alcove/printed-run-commands/containerMountPoints";
import { CONTROL_OR_DIRECTION_CHARACTER } from "@alcove/printed-run-commands/dockerRunCommand";
import { operatorSuppliedText } from "@alcove/untrusted-text/operatorSuppliedText";

import { taskSchedulerLine } from "./scheduleTemplates";

import type { ScheduledRunSource } from "@alcove/printed-run-commands/dockerRunCommand";

/**
 * The lines the console's hand-off shows on the native Windows install, which
 * run the installed `alcove` in the console's own working folder. Contract:
 * docs/spec/SERVER_JOB_HANDOFF.md, "The lines on a native install".
 */

/** Where a native console's exchange runs. */
export interface NativeRunFolders {
  /** The console's working folder, a full Windows path. */
  workingFolder: string;
  /** Whether the working folder is the console's shared folder too, with none
   * of its own set. */
  sharesWorkingFolder: boolean;
}

/** The lines, or why none is shown and what to do. */
export type NativeRunLines =
  { kind: "withheld"; notice: string } | ShownNativeRunLines;

/** The lines where they are shown. */
export interface ShownNativeRunLines {
  kind: "shown";
  /** The command run once in the working folder, in PowerShell. */
  runCommand: string;
  /** The PowerShell line that makes the Task Scheduler task, or why it is not
   * shown and what to do. */
  task: { line: string } | { notice: string };
  /** Each path in the lines the operator puts their own in place of. */
  placeholders: Array<string>;
}

/** What every {@link windowsPlaceholder} starts with. */
const WINDOWS_PLACEHOLDER_START = windowsPlaceholder("/path/to/your/");

/** `folder`, a full path on a Windows drive, as a `file:` URL. */
function windowsFileUrl(folder: string): string {
  const [drive, ...segments] = folder.split(/[\\/]/);
  return `file:///${[drive, ...segments.map(encodeURIComponent)].join("/")}`;
}

/** The hand-off's argv as the installed `alcove` on this computer takes it:
 * the working folder in place of a shared folder's mount point where it is
 * that folder, and each other path a Windows placeholder. */
function nativeArgv(
  { argv, bindPaths }: Pick<ScheduledRunSource, "argv" | "bindPaths">,
  { workingFolder, sharesWorkingFolder }: NativeRunFolders,
): Array<string> {
  const { sharedFolder, outboundSharedFolder } = CONSOLE_MOUNT_POINTS;
  const placeholderFor = (path: string) =>
    windowsPlaceholder(bindPathHostSource(path, bindPaths));
  return argv.map((token) => {
    if (token === `file://${sharedFolder}`)
      return sharesWorkingFolder
        ? windowsFileUrl(workingFolder)
        : `file:///${placeholderFor(sharedFolder)}`;
    if (token === `--outbound-path=${outboundSharedFolder}`)
      return `--outbound-path=${placeholderFor(outboundSharedFolder)}`;
    const placeholder = HANDOFF_PATH_PLACEHOLDERS.find((path) =>
      token.endsWith(`=@${path}`),
    );
    return placeholder === undefined
      ? token
      : token.replace(placeholder, () => windowsPlaceholder(placeholder));
  });
}

/** The placeholder path `token` ends on, if it holds one. */
function placeholderIn(token: string): Array<string> {
  const at = token.indexOf(WINDOWS_PLACEHOLDER_START);
  return at === -1 ? [] : [token.slice(at)];
}

const shown = (text: string): string =>
  renderOperatorSuppliedText(operatorSuppliedText(text));

/** Why the Task Scheduler line cannot run in `workingFolder` with `argv`, or
 * undefined where it can: `cmd` replaces a `%NAME%` it knows even in double
 * quotes, and does not change to a network path. A URL's `%` is left out,
 * since there each one starts an encoded byte. */
function taskProblem(
  argv: ReadonlyArray<string>,
  workingFolder: string,
): string | undefined {
  if (/^[\\/]{2}/.test(workingFolder))
    return (
      "No Task Scheduler line is shown because your working folder is a " +
      "network path, which the task cannot start in. Move the folder to a " +
      "drive on this computer, then choose it with Change folder on the " +
      "start page."
    );
  const replaced = [workingFolder, ...argv].find(
    (text) => /%[^%]+%/.test(text) && !/^[a-z]+:\/\//.test(text),
  );
  return replaced === undefined
    ? undefined
    : `No Task Scheduler line is shown because ${shown(replaced)} has text ` +
        "between two % signs, which Windows can replace when the task runs. " +
        "Take out the % signs, then run the exchange again.";
}

/** The lines running `source` in a native console's working folder, daily at
 * 2am, or why none is shown. */
export function nativeRunLines(
  source: Pick<ScheduledRunSource, "argv" | "bindPaths">,
  folders: NativeRunFolders,
): NativeRunLines {
  const argv = nativeArgv(source, folders);
  const { workingFolder } = folders;
  const unreadable = [workingFolder, ...argv].find((text) =>
    CONTROL_OR_DIRECTION_CHARACTER.test(text),
  );
  if (unreadable !== undefined)
    return {
      kind: "withheld",
      notice:
        "No command to run or schedule this exchange is shown because " +
        `${replaceControlsInResultCell(unreadable)} contains a line break, another control ` +
        "character, or a text-direction character. Take that character out, " +
        "then run the exchange again.",
    };
  const quoted = argv.find((token) => token.includes('"'));
  if (quoted !== undefined)
    return {
      kind: "withheld",
      notice:
        "No command to run or schedule this exchange is shown because " +
        `${shown(quoted)} contains a double quote, which Windows PowerShell ` +
        "does not pass on. Take it out, then run the exchange again.",
    };
  const holdsPlaceholder = (token: string) => placeholderIn(token).length > 0;
  const problem = taskProblem(argv, workingFolder);
  return {
    kind: "shown",
    runCommand: powerShellJoinCommand(argv, holdsPlaceholder),
    task:
      problem === undefined
        ? {
            line: taskSchedulerLine(
              windowsJoinCommand(argv, holdsPlaceholder),
              undefined,
              workingFolder,
            ),
          }
        : { notice: problem },
    placeholders: argv.flatMap(placeholderIn),
  };
}

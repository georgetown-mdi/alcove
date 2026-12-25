import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import { MAX_WORKING_FOLDER_LENGTH } from "@alcove/console-job-api/workingFolder";

import type {
  WorkingFolderChange,
  WorkingFolderChoice,
  WorkingFolderReport,
} from "@alcove/console-job-api/workingFolder";

/** The working folder of a console on the native Windows install, as the
 * routes under `/api/jobs/working-folder` report and change it. */
export interface NativeWorkingFolder {
  report: () => WorkingFolderReport;
  /** Move this console to `folder`. */
  change: (folder: string) => Promise<WorkingFolderChange>;
  /** Have the operator pick a folder in a dialog, which `signal` closes. */
  choose: (signal: AbortSignal) => Promise<WorkingFolderChoice>;
}

let own: NativeWorkingFolder | undefined;

/** Make `folder` what {@link nativeWorkingFolder} returns. */
export function setNativeWorkingFolder(folder: NativeWorkingFolder): void {
  own = folder;
}

/** This console's, or undefined where it was not started natively. */
export function nativeWorkingFolder(): NativeWorkingFolder | undefined {
  return own;
}

/** The argument that has the launcher (`native/windows/launcher/alcove.c`) show
 * the folder dialog, followed by the folder to open it at. */
export const CHOOSE_FOLDER_OPTION = "--choose-folder";

/** Write why the launcher failed to the console window: what it wrote to
 * standard error, or where that is nothing the failure to run it. */
function sayDialogFailure(error: unknown): void {
  const { message, stderr } = error as Error & { stderr?: string };
  const reason = stderr?.trim() || message.trim();
  console.log(
    `Alcove could not show the folder window: ` +
      sanitizeErrorForDisplay(new Error(reason)),
  );
}

/**
 * Show Windows' folder dialog, opened at `startFolder`, through the launcher at
 * `launcher`. It prints the path picked as UTF-8, and nothing where the dialog
 * is cancelled. `signal` ends the launcher, which closes the dialog. Where the
 * launcher fails otherwise, the console window says why.
 */
export async function openFolderDialog(
  launcher: string,
  startFolder: string,
  signal: AbortSignal,
): Promise<WorkingFolderChoice> {
  try {
    const { stdout } = await promisify(execFile)(
      launcher,
      [CHOOSE_FOLDER_OPTION, startFolder],
      // A UTF-16 code unit is at most three bytes of UTF-8.
      { encoding: "utf8", maxBuffer: 3 * MAX_WORKING_FOLDER_LENGTH, signal },
    );
    return stdout === ""
      ? { status: "cancelled" }
      : { status: "chosen", folder: stdout };
  } catch (error) {
    if (!signal.aborted) sayDialogFailure(error);
    return { status: "failed" };
  }
}

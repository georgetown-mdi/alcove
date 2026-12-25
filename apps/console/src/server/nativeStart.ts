import fs from "node:fs";
import path from "node:path";

import { homedir } from "node:os";
import { once } from "node:events";
import { spawn } from "node:child_process";

import {
  messageWithOperatorText,
  operatorSuppliedText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import {
  redactAndRenderOperatorSuppliedText,
  sanitizeErrorForDisplay,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { windowsAccountFolder } from "@alcove/cli-contract/signing-identity-location";

import {
  CONSOLE_PROFILE,
  DEPLOYMENT_PROFILE_ENV,
  JobApiConfigError,
} from "@jobs/gate";
import {
  JOB_DATA_ROOT_ENV,
  jobDirectory,
  startedByNativeLauncher,
} from "@jobs/jobEnv";
import {
  overlapsScratchDir,
  resolveSftpCredentialScratchDir,
} from "@jobs/sftpScratch";
import { isPathWithin } from "@jobs/pathContainment";
import { restartJobApi } from "@jobs/index";

import {
  consolesFolder,
  createConsoleId,
  isAnswering,
  lastFolderFile,
  readConsoles,
  readLastFolder,
  removeOwnConsole,
  writeLastFolder,
  writeOwnConsole,
} from "./nativeRecord";
import {
  openFolderDialog,
  setNativeWorkingFolder,
} from "./nativeWorkingFolder";
import { startConsoleServer } from "./start";

import type {
  WorkingFolderChange,
  WorkingFolderChoice,
  WorkingFolderReport,
} from "@alcove/console-job-api/workingFolder";
import type { AddressInfo } from "node:net";
import type { JobRouteDefinition } from "./jobRoute";
import type { RecordedConsole } from "./nativeRecord";

/** The default working folder's name in the home folder. */
const DEFAULT_FOLDER_NAME = "Alcove";

/** What a native start reads of the machine; a test names its own. */
export interface NativeMachine {
  /** The account's Alcove folder, which holds the record. */
  accountFolder: string;
  currentFolder: string;
  homeFolder: string;
  /** The folder Alcove is installed in. */
  installFolder: string;
  /** `%SystemRoot%`. */
  windowsFolder: string;
  /** Show `address` in the default browser. */
  openBrowser: (address: string) => Promise<void>;
  /** Have the operator pick a folder in a dialog opened at `startFolder`. */
  chooseFolder: (
    startFolder: string,
    signal: AbortSignal,
  ) => Promise<WorkingFolderChoice>;
}

function windowsFolder(): string {
  return process.env["SystemRoot"] ?? "C:\\Windows";
}

function thisMachine(): NativeMachine {
  // This process runs <install>\node\node.exe.
  const installFolder = path.dirname(path.dirname(process.execPath));
  return {
    accountFolder: windowsAccountFolder(),
    currentFolder: process.cwd(),
    homeFolder: homedir(),
    installFolder,
    windowsFolder: windowsFolder(),
    openBrowser,
    chooseFolder: (startFolder, signal) =>
      openFolderDialog(
        path.join(installFolder, "alcove.exe"),
        startFolder,
        signal,
      ),
  };
}

/** Open `address` in the default browser as Windows does a link. The program
 * is named by its full path: a bare name is looked for in the working folder
 * first. */
async function openBrowser(address: string): Promise<void> {
  const child = spawn(
    path.win32.join(windowsFolder(), "System32", "rundll32.exe"),
    ["url.dll,FileProtocolHandler", address],
    { detached: true, stdio: "ignore" },
  );
  await once(child, "spawn");
  child.unref();
}

/** Write one line to the console window. */
function say(line: string): void {
  console.log(line);
}

function shown(filePath: string): string {
  return redactAndRenderOperatorSuppliedText(operatorSuppliedText(filePath));
}

/** Why a file operation failed, for a line in the window. */
function reasonOf(error: unknown): string {
  const code = (error as NodeJS.ErrnoException).code;
  return typeof code === "string" ? code : "it is damaged";
}

/** Say that `file`, of the record, could not be used, and `consequence`. */
function sayUnusable(file: string, consequence: string, error: unknown): void {
  say(
    `Alcove could not use ${shown(file)} (${reasonOf(error)}), so it ` +
      `${consequence}. If you see this at every start, delete it.`,
  );
}

/** `read`'s value. Where it fails, say so of `file`, with `consequence`, and
 * return undefined. */
function readOrSay<T>(
  file: string,
  consequence: string,
  read: () => T,
): T | undefined {
  try {
    return read();
  } catch (error) {
    sayUnusable(file, consequence, error);
    return undefined;
  }
}

/** Run `write`, which records this start. Where it fails, say so. */
function writeOrSay(accountFolder: string, write: () => void): void {
  try {
    write();
  } catch (error) {
    say(
      `Alcove could not write in ${shown(accountFolder)} ` +
        `(${reasonOf(error)}), so the next start may not find this console or ` +
        "its folder. Check that your account can write there.",
    );
  }
}

/** A form of `folder` that is equal for every way to write it. */
function folderKey(folder: string): string {
  let real: string;
  try {
    real = fs.realpathSync.native(folder);
  } catch {
    real = path.resolve(folder);
  }
  return process.platform === "win32" ? real.toLowerCase() : real;
}

function isFolder(folder: string): boolean {
  try {
    return fs.statSync(folder).isDirectory();
  } catch {
    return false;
  }
}

/** Whether a start in the current folder says nothing of where to work: a
 * terminal opens in the home folder, or in Windows' own where it is an
 * administrator's, and the Start-menu entry starts in the install folder. */
function isUnchosenFolder(machine: NativeMachine): boolean {
  if (/^[A-Za-z]:[\\/]?$/.test(machine.currentFolder)) return true;
  const current = folderKey(machine.currentFolder);
  return (
    current === folderKey(machine.homeFolder) ||
    [machine.installFolder, machine.windowsFolder].some((folder) =>
      isPathWithin(folderKey(folder), current, "at-or-under"),
    )
  );
}

/** The current folder, or where that is an {@link isUnchosenFolder} the one
 * used last, or `Alcove` in the home folder, made where it is missing. */
function chooseWorkingFolder(machine: NativeMachine): WorkingFolderReport {
  const { accountFolder, currentFolder, homeFolder } = machine;
  if (!isUnchosenFolder(machine)) return { folder: currentFolder };
  const last = readOrSay(
    lastFolderFile(accountFolder),
    "does not know the folder you used last",
    () => readLastFolder(accountFolder),
  );
  if (last !== undefined && isFolder(last)) return { folder: last };
  const folder = path.join(homeFolder, DEFAULT_FOLDER_NAME);
  if (last !== undefined)
    say(
      `The folder you used last, ${shown(last)}, is not there, so this ` +
        `console uses ${shown(folder)}. The next start looks for it again. ` +
        "To use another folder, choose Change folder on the console's page.",
    );
  try {
    fs.mkdirSync(folder, { recursive: true });
  } catch (error) {
    throw new JobApiConfigError(
      messageWithOperatorText`the folder ${operatorSuppliedText(
        folder,
      )} could not be made (${reasonOf(error)}). Make a folder for the exchange, and run alcove serve in it`,
    );
  }
  return last === undefined ? { folder } : { folder, missingFolder: last };
}

/** The console the record names that is running on `folder`, if any. A console
 * that is itself running passes `ownIsRunning`, and is not the one found. */
async function runningConsoleOn(
  folder: string,
  accountFolder: string,
  ownIsRunning = false,
): Promise<RecordedConsole | undefined> {
  const consequence = "may not find a console running in this folder";
  const consoles =
    readOrSay(consolesFolder(accountFolder), consequence, () =>
      readConsoles(
        accountFolder,
        (file, error) => sayUnusable(file, consequence, error),
        ownIsRunning,
      ),
    ) ?? [];
  const key = folderKey(folder);
  for (const entry of consoles)
    if (folderKey(entry.folder) === key && (await isAnswering(entry)))
      return entry;
  return undefined;
}

/** Show the console at `address` in the browser. The window has its address, so a
 * browser that does not open is not a failure. */
async function showConsole(
  address: string,
  openInBrowser: NativeMachine["openBrowser"],
): Promise<void> {
  say(
    `The console is at ${address}. If your browser does not open, go to that ` +
      "address.",
  );
  await openInBrowser(address).catch(() => undefined);
}

/** The path in `text`, without the white space and the quotation marks that
 * Windows' "Copy as path" puts around one. */
function pastedPath(text: string): string {
  return text.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "").replace(/^"(.*)"$/, "$1");
}

/** Whether `pasted` is a full path under `flavor`'s rules. On Windows a path
 * whose root is one separator takes the current drive, so it is not one.
 * @internal */
export function isFullPath(
  pasted: string,
  flavor: typeof path = path,
): boolean {
  if (!flavor.isAbsolute(pasted)) return false;
  return flavor.sep !== "\\" || flavor.parse(pasted).root.length > 1;
}

/**
 * Let the operator change the folder of the console `entry` records, which
 * started on `start`, from its page. A change stops the job API as Ctrl+C in
 * the window does, a running exchange included, and starts it on the new
 * folder. The server keeps its address and its id. Changes run one at a time.
 */
function offerFolderChange(
  start: WorkingFolderReport,
  entry: Omit<RecordedConsole, "folder">,
  { accountFolder, chooseFolder }: NativeMachine,
): void {
  let current = start;

  const remember = (folder: string): void => {
    current = { folder };
    writeOrSay(accountFolder, () => {
      writeOwnConsole(accountFolder, { ...entry, folder });
      writeLastFolder(accountFolder, folder);
    });
  };

  const change = async (text: string): Promise<WorkingFolderChange> => {
    const pasted = pastedPath(text);
    if (!isFullPath(pasted))
      return { status: "refused", reason: "not-a-full-path" };
    const folder = path.resolve(pasted);
    if (!isFolder(folder)) return { status: "refused", reason: "not-a-folder" };
    if (folderKey(folder) === folderKey(current.folder)) {
      remember(current.folder);
      return { status: "changed" };
    }
    if (
      overlapsScratchDir(resolveSftpCredentialScratchDir(process.env), folder)
    )
      return { status: "refused", reason: "holds-credential-folder" };
    const running = await runningConsoleOn(folder, accountFolder, true);
    if (running !== undefined)
      return { status: "console-running", address: running.address };
    try {
      await restartJobApi(folder);
    } catch (error) {
      say(
        `Alcove could not change to ${shown(folder)}, so this console still ` +
          `uses ${shown(current.folder)}: ${sanitizeErrorForDisplay(error)}`,
      );
      return { status: "refused", reason: "not-usable" };
    }
    remember(folder);
    say(`Working folder: ${shown(folder)}`);
    return { status: "changed" };
  };

  let last: Promise<unknown> = Promise.resolve();
  setNativeWorkingFolder({
    report: () => current,
    change: (folder) => {
      const next = last.then(() => change(folder));
      last = next.catch(() => undefined);
      return next;
    },
    choose: (signal) => chooseFolder(current.folder, signal),
  });
}

/**
 * Start the console as the native Windows install does. Choose the working
 * folder, `JOB_DATA_ROOT` where it is set, else {@link chooseWorkingFolder}'s.
 * Where a console this account started is running on it, show that one and
 * start none. Otherwise start one, on a free port where `PORT` is unset and
 * the default port is taken, record it, and show it. A start that found the
 * folder used last missing leaves it recorded as that, for the next start.
 */
async function startNativeConsole(
  options: Parameters<typeof startConsole>[0],
  machine: NativeMachine,
): Promise<void> {
  const { accountFolder } = machine;
  process.env[DEPLOYMENT_PROFILE_ENV] = CONSOLE_PROFILE;
  const configured = jobDirectory(process.env, "dataRoot");
  const start: WorkingFolderReport =
    configured === undefined
      ? chooseWorkingFolder(machine)
      : { folder: path.resolve(configured) };
  const { folder } = start;
  const recordFolder = (): void => {
    if (start.missingFolder === undefined)
      writeLastFolder(accountFolder, folder);
  };
  if (configured === undefined) process.env[JOB_DATA_ROOT_ENV] = folder;
  say(`Working folder: ${shown(folder)}`);

  const running = await runningConsoleOn(folder, accountFolder);
  if (running !== undefined) {
    say("A console is already running in this folder.");
    writeOrSay(accountFolder, recordFolder);
    await showConsole(running.address, machine.openBrowser);
    return;
  }

  const id = createConsoleId();
  const { server, hooks, url } = await startConsoleServer({
    ...options,
    ...(process.env["PORT"] === undefined
      ? {
          onPortTaken: (port: number) =>
            say(`Port ${port} is in use, so this console uses another.`),
        }
      : {}),
  });
  const { address: boundTo, port } = server.address() as AddressInfo;
  // A server listening on every address is reached at the loopback one.
  const address = ["0.0.0.0", "::"].includes(boundTo)
    ? `http://127.0.0.1:${port}`
    : url;
  hooks.hook("close", () => Promise.resolve(removeOwnConsole(accountFolder)));
  writeOrSay(accountFolder, () => {
    writeOwnConsole(accountFolder, { id, folder, address });
    recordFolder();
  });
  offerFolderChange(start, { id, address }, machine);
  await showConsole(address, machine.openBrowser);
  say(
    "Keep this window open while you use the console. To stop the console, " +
      "press Ctrl+C here.",
  );
}

/**
 * Start the console: as the native Windows install does where its launcher
 * started this process ({@link startedByNativeLauncher}), otherwise with
 * {@link startConsoleServer} alone.
 */
export async function startConsole(
  options: { routes: ReadonlyArray<JobRouteDefinition>; staticRoot?: string },
  machine?: NativeMachine,
): Promise<void> {
  if (startedByNativeLauncher())
    await startNativeConsole(options, machine ?? thisMachine());
  else await startConsoleServer(options);
}

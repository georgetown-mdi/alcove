import fs from "node:fs";
import path from "node:path";

import { homedir } from "node:os";
import { once } from "node:events";
import { spawn } from "node:child_process";

import { operatorSuppliedText } from "@alcove/untrusted-text/operatorSuppliedText";
import { redactAndRenderOperatorSuppliedText } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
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
  consoleAddress,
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
import { startConsoleServer } from "./start";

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
  /** Show `address` in the default browser. */
  openBrowser: (address: string) => Promise<void>;
}

function thisMachine(): NativeMachine {
  return {
    accountFolder: windowsAccountFolder(),
    currentFolder: process.cwd(),
    homeFolder: homedir(),
    openBrowser,
  };
}

/** Open `address` in the default browser as Windows does a link. The program
 * is named by its full path: a bare name is looked for in the working folder
 * first. */
async function openBrowser(address: string): Promise<void> {
  const child = spawn(
    path.win32.join(
      process.env["SystemRoot"] ?? "C:\\Windows",
      "System32",
      "rundll32.exe",
    ),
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

/** `read`'s value. Where it fails, say that `file` could not be read, and
 * `consequence`, and return undefined. */
function readOrSay<T>(
  file: string,
  consequence: string,
  read: () => T,
): T | undefined {
  try {
    return read();
  } catch (error) {
    say(
      `Alcove could not read ${shown(file)} (${reasonOf(error)}), so it ` +
        `${consequence}. If you see this at every start, delete it.`,
    );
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

/** Whether a start in `folder` says nothing of where to work: a terminal opens
 * in the home folder, and the Start-menu entry starts there. */
function isHomeOrDriveRoot(folder: string, homeFolder: string): boolean {
  return (
    /^[A-Za-z]:[\\/]?$/.test(folder) ||
    folderKey(folder) === folderKey(homeFolder)
  );
}

/** The current folder, or from the home folder or a drive root the one used
 * last, or `Alcove` in the home folder, made where it is missing. */
function chooseWorkingFolder(machine: NativeMachine): string {
  const { accountFolder, currentFolder, homeFolder } = machine;
  if (!isHomeOrDriveRoot(currentFolder, homeFolder)) return currentFolder;
  const last = readOrSay(
    lastFolderFile(accountFolder),
    "does not know the folder you used last",
    () => readLastFolder(accountFolder),
  );
  if (last !== undefined && isFolder(last)) return last;
  const folder = path.join(homeFolder, DEFAULT_FOLDER_NAME);
  if (last !== undefined)
    say(
      `The folder you used last, ${shown(last)}, is not there, so this ` +
        `console uses ${shown(folder)}. To use another folder, run alcove ` +
        "serve in it.",
    );
  try {
    fs.mkdirSync(folder, { recursive: true });
  } catch (error) {
    throw new JobApiConfigError(
      `the folder ${folder} could not be made (${reasonOf(error)}). Make a ` +
        "folder for the exchange, and run alcove serve in it",
    );
  }
  return folder;
}

/** The console the record names that is running on `folder`, if any. */
async function runningConsoleOn(
  folder: string,
  accountFolder: string,
): Promise<RecordedConsole | undefined> {
  const consoles =
    readOrSay(
      consolesFolder(accountFolder),
      "does not know whether a console is running in this folder",
      () => readConsoles(accountFolder),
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

/**
 * Start the console as the native Windows install does. Choose the working
 * folder, `JOB_DATA_ROOT` where it is set, else {@link chooseWorkingFolder}'s.
 * Where a console this account started is running on it, show that one and
 * start none. Otherwise start one, on a free port where `PORT` is unset and
 * the default port is taken, record it, and show it.
 */
async function startNativeConsole(
  options: Parameters<typeof startConsole>[0],
  machine: NativeMachine,
): Promise<void> {
  const { accountFolder } = machine;
  process.env[DEPLOYMENT_PROFILE_ENV] = CONSOLE_PROFILE;
  const configured = jobDirectory(process.env, "dataRoot");
  const folder =
    configured === undefined
      ? chooseWorkingFolder(machine)
      : path.resolve(configured);
  if (configured === undefined) process.env[JOB_DATA_ROOT_ENV] = folder;
  say(`Working folder: ${shown(folder)}`);

  const running = await runningConsoleOn(folder, accountFolder);
  if (running !== undefined) {
    say("A console is already running in this folder.");
    writeOrSay(accountFolder, () => writeLastFolder(accountFolder, folder));
    await showConsole(consoleAddress(running.port), machine.openBrowser);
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
  const { port } = server.address() as AddressInfo;
  hooks.hook("close", () => Promise.resolve(removeOwnConsole(accountFolder)));
  writeOrSay(accountFolder, () => {
    writeOwnConsole(accountFolder, { id, folder, port });
    writeLastFolder(accountFolder, folder);
  });
  // A server listening on every address is reached at the loopback one.
  const { hostname } = new URL(url);
  await showConsole(
    hostname === "0.0.0.0" || hostname === "[::]" ? consoleAddress(port) : url,
    machine.openBrowser,
  );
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

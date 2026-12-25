import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { z } from "zod";

import { parseBoundedJson } from "@alcove/untrusted-text/boundedJson";
import { readBoundedJsonBody } from "@alcove/untrusted-text/boundedJsonBody";
import { writeFileAtomic } from "@alcove/party-files/fileUtils";

import { isProcessRunning } from "@jobs/processRunning";

/**
 * The native Windows install's record of an account's consoles, in the
 * account's Alcove folder: a file for each running console, named by its
 * process id, and one holding the working folder used last. Each console
 * writes only its own file, so two that start at once cannot undo each
 * other's. A missing file is no record. A console's file that fails is passed
 * over; any other failure throws, and the caller goes on without the record.
 */

/** What the record holds of one console. */
export interface RecordedConsole {
  /** What the console answers at {@link CONSOLE_ID_PATH}. */
  id: string;
  folder: string;
  /** The address the console opens the browser at. */
  address: string;
}

const recordedConsoleSchema: z.ZodType<RecordedConsole> = z.object({
  id: z.string(),
  folder: z.string(),
  address: z
    .url({ protocol: /^http$/ })
    .transform((address) => new URL(address).origin),
});
const lastFolderSchema = z.object({ folder: z.string() });
const consoleIdSchema = z.object({ id: z.string() });

/** A console's file, named by its process id, and what an interrupted write of
 * one leaves. A file of any other name is not the record's. */
const CONSOLE_FILE_NAME = /^([1-9]\d*)\.json(?:\.tmp\.\d+)?$/;

/** The path a native console answers its {@link RecordedConsole.id} at. */
export const CONSOLE_ID_PATH = "/api/jobs/console-id";

/** How long a recorded console has to answer. */
const ANSWER_TIMEOUT_MS = 3000;
/** The most of an answer that is read, in bytes. */
const MAX_ANSWER_BYTES = 1024;

let ownId: string | undefined;

/** Give this process a new id for a native console, and return it. */
export function createConsoleId(): string {
  ownId = crypto.randomUUID();
  return ownId;
}

/** This console's id, or undefined where it was not started natively. */
export function consoleId(): string | undefined {
  return ownId;
}

/** The file holding the working folder used last. */
export function lastFolderFile(accountFolder: string): string {
  return path.join(accountFolder, "last-folder.json");
}

/** The folder holding the running consoles' files. */
export function consolesFolder(accountFolder: string): string {
  return path.join(accountFolder, "consoles");
}

function ownFile(accountFolder: string): string {
  return path.join(consolesFolder(accountFolder), `${process.pid}.json`);
}

/** `read`'s value, or undefined where what it reads is missing. */
function unlessMissing<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** The working folder used last, or undefined where none is recorded. */
export function readLastFolder(accountFolder: string): string | undefined {
  const text = unlessMissing(() =>
    fs.readFileSync(lastFolderFile(accountFolder), "utf8"),
  );
  return text === undefined
    ? undefined
    : lastFolderSchema.parse(parseBoundedJson(text)).folder;
}

/** Record `folder` as the working folder used last. */
export function writeLastFolder(accountFolder: string, folder: string): void {
  fs.mkdirSync(accountFolder, { recursive: true });
  writeFileAtomic(
    lastFolderFile(accountFolder),
    `${JSON.stringify({ folder })}\n`,
  );
}

/** Record this console, until {@link removeOwnConsole}. */
export function writeOwnConsole(
  accountFolder: string,
  entry: RecordedConsole,
): void {
  fs.mkdirSync(consolesFolder(accountFolder), { recursive: true });
  writeFileAtomic(ownFile(accountFolder), `${JSON.stringify(entry)}\n`);
}

/** Remove what {@link writeOwnConsole} recorded. */
export function removeOwnConsole(accountFolder: string): void {
  fs.rmSync(ownFile(accountFolder), { force: true });
}

/**
 * The recorded consoles whose process id is in use, by this console's own or
 * another program's. What ended consoles left is removed, a file of this
 * process's id among it unless `ownIsRunning`, which leaves that file alone and
 * out of the answer. A file that cannot be read or removed is passed to
 * `onFailure`.
 */
export function readConsoles(
  accountFolder: string,
  onFailure: (file: string, error: unknown) => void,
  ownIsRunning = false,
): Array<RecordedConsole> {
  const folder = consolesFolder(accountFolder);
  const consoles: Array<RecordedConsole> = [];
  for (const name of unlessMissing(() => fs.readdirSync(folder)) ?? []) {
    const named = CONSOLE_FILE_NAME.exec(name);
    if (named === null) continue;
    const file = path.join(folder, name);
    const pid = Number(named[1]);
    if (pid === process.pid && ownIsRunning) continue;
    try {
      if (pid === process.pid || !isProcessRunning(pid)) {
        fs.rmSync(file, { force: true });
        continue;
      }
      if (!name.endsWith(".json")) continue;
      const text = unlessMissing(() => fs.readFileSync(file, "utf8"));
      if (text !== undefined)
        consoles.push(recordedConsoleSchema.parse(parseBoundedJson(text)));
    } catch (error) {
      onFailure(file, error);
    }
  }
  return consoles;
}

/**
 * Whether the console `entry` records is what answers at its address. A console
 * that ended can leave its record, its process id and its port to others, and
 * another account's console can have the port, so what answers has to state the
 * recorded id. A program that copied the id while the console ran is not told
 * apart from it.
 */
export async function isAnswering(entry: RecordedConsole): Promise<boolean> {
  const signal = AbortSignal.timeout(ANSWER_TIMEOUT_MS);
  try {
    const answer = await fetch(new URL(CONSOLE_ID_PATH, entry.address), {
      redirect: "error",
      signal,
    });
    const body = await readBoundedJsonBody(answer, MAX_ANSWER_BYTES, {
      signal,
    });
    return (
      body.kind === "parsed" &&
      consoleIdSchema.safeParse(body.value).data?.id === entry.id
    );
  } catch {
    return false;
  }
}

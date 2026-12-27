import fs from "node:fs";

import type { KeyFileProblem } from "@alcove/failure-causes/failureCause";

import { denyReads, restoreReads } from "./readAccess";

/** The problems a key file at a path in a folder can load with. */
export const LOADED_KEY_FILE_PROBLEMS = [
  "malformed",
  "newer",
  "unreadable",
  "not-a-file",
] as const satisfies ReadonlyArray<KeyFileProblem>;

export type LoadedKeyFileProblem = (typeof LOADED_KEY_FILE_PROBLEMS)[number];

/**
 * Run `act` with what is at `keyFile` replaced by a file with `problem`,
 * reads allowed again afterwards so a test's folder can be removed.
 */
export async function withKeyFileProblem<T>(
  problem: LoadedKeyFileProblem,
  keyFile: string,
  act: () => T | Promise<T>,
): Promise<T> {
  fs.rmSync(keyFile, { recursive: true, force: true });
  if (problem === "not-a-file") fs.mkdirSync(keyFile);
  else
    fs.writeFileSync(
      keyFile,
      problem === "newer" ? JSON.stringify({ version: 99 }) : "{",
      { mode: 0o600 },
    );
  if (problem === "unreadable") denyReads(keyFile);
  try {
    return await act();
  } finally {
    if (problem === "unreadable") restoreReads(keyFile);
  }
}

/** The step of `alcove check` for each problem, of which a message that states
 * a step of its own shows none. */
export const CATALOG_STEP_PARTS = [
  "make a new shared secret with your partner",
  "Run the newer version of Alcove that wrote it.",
  "in a container, that is the user the container runs as",
] as const;

#!/usr/bin/env node
// Runs the unit tests of every library package but packages/exchange, whose
// tests drive whole exchanges and are a leg of their own. The packages come from lib/libraryPackages.mjs, so a
// new one is tested before anyone lists it.

import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { libraryPackageDirs } from "./lib/libraryPackages.mjs";

/** The run, as npm's argv. */
export const LIBRARY_TEST_ARGS = [
  "run",
  "test:unit",
  ...libraryPackageDirs()
    .filter((dir) => dir !== "packages/exchange")
    .flatMap((dir) => ["-w", dir]),
];

if (import.meta.main) {
  const { status, error } = spawnSync("npm", LIBRARY_TEST_ARGS, {
    cwd: resolve(dirname(fileURLToPath(import.meta.url)), ".."),
    stdio: "inherit",
  });
  if (error) throw error;
  process.exitCode = status ?? 1;
}

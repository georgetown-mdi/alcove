#!/usr/bin/env node
// Runs the library packages' tests, one part of them per run:
//
//   npm run test:libraries              every package but packages/exchange
//   npm run test:libraries -- exchange  packages/exchange, whose tests drive
//                                       whole exchanges
//   npm run test:libraries -- corpus    the corpus project of each package that
//                                       has one
//   npm run test:repository             only the tests that read files outside
//                                       their package, of every package; one of
//                                       the check:all checks, so CI runs it
//                                       whatever a pull request changes
//
// The packages come from lib/libraryPackages.mjs, so a new one is tested before
// anyone lists it. With LIBRARY_TEST_RANGE set to a git range, as CI sets it on
// a pull request, a part of test:libraries runs the packages that range reaches
// (lib/affectedLibraries.mjs).

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { selectLibraries } from "./lib/affectedLibraries.mjs";
import { changedPaths } from "./lib/changedPaths.mjs";
import {
  OUTSIDE_TEST_SUFFIX,
  libraryPackageDirs,
  packageManifest,
} from "./lib/libraryPackages.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EXCHANGE = "packages/exchange";
const OUTSIDE = "repository";

/** The parts, each with the package script it runs and its packages. */
export const PARTS = {
  packages: {
    script: "test:unit",
    dirs: libraryPackageDirs().filter((dir) => dir !== EXCHANGE),
  },
  exchange: { script: "test:unit", dirs: [EXCHANGE] },
  corpus: {
    script: "test:corpus",
    dirs: libraryPackageDirs().filter(
      (dir) => packageManifest(dir).scripts?.["test:corpus"],
    ),
  },
};

const workspaces = (dirs) => dirs.flatMap((dir) => ["-w", dir]);

const readsOutside = (dir) => {
  const tests = resolve(ROOT, dir, "test");
  return (
    existsSync(tests) &&
    readdirSync(tests).some((name) => name.endsWith(OUTSIDE_TEST_SUFFIX))
  );
};

/**
 * The npm argument list that runs, of every library package, only the tests
 * that read outside their package.
 */
export function outsideTestCommand() {
  const reading = libraryPackageDirs().filter(readsOutside);
  return [
    "run",
    "test:unit",
    ...workspaces(reading),
    "--",
    OUTSIDE_TEST_SUFFIX,
  ];
}

/** The npm argument lists that run `part` for the `chosen` packages. */
export function partCommands(part, chosen) {
  const { script, dirs } = PARTS[part];
  const run = dirs.filter((dir) => chosen.includes(dir));
  return run.length > 0 ? [["run", script, ...workspaces(run)]] : [];
}

/** The npm argument lists of `part`, narrowed to what the pull request reaches. */
function narrowedCommands(part) {
  const range = process.env.LIBRARY_TEST_RANGE;
  const { dirs, everything } = range
    ? selectLibraries(ROOT, () => changedPaths(ROOT, range))
    : {
        dirs: libraryPackageDirs(),
        everything: "no pull request to narrow to",
      };
  console.log(
    everything
      ? `Every library package is tested: ${everything}.`
      : `The change reaches ${dirs.length === 0 ? "no library package" : dirs.join(", ")}.`,
  );
  const commands = partCommands(part, dirs);
  if (commands.length === 0)
    console.log(`Nothing to run: the change reaches no ${part} tests.`);
  return commands;
}

function main([part = "packages", ...rest]) {
  if ((part !== OUTSIDE && !Object.hasOwn(PARTS, part)) || rest.length > 0) {
    console.error(
      `Usage: npm run test:libraries [-- ${[...Object.keys(PARTS), OUTSIDE].join("|")}]`,
    );
    return 64;
  }
  const commands =
    part === OUTSIDE ? [outsideTestCommand()] : narrowedCommands(part);
  let failed = 0;
  for (const args of commands) {
    const { status, error } = spawnSync("npm", args, {
      cwd: ROOT,
      stdio: "inherit",
    });
    if (error) throw error;
    failed ||= status ?? 1;
  }
  return failed;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));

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
// a pull request, a part runs the packages that range reaches and, of the
// others, only the tests that read files outside their package
// (lib/affectedLibraries.mjs).

import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { hasOutsideTests, selectLibraries } from "./lib/affectedLibraries.mjs";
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

const readsOutside = (dir) => hasOutsideTests(ROOT, dir);

const workspaces = (dirs) => dirs.flatMap((dir) => ["-w", dir]);

/**
 * The npm argument lists that run, of the packages at `dirs`, only the tests
 * that read outside their package; `outside` tells the packages with one.
 */
export function outsideTestCommands(dirs, outside) {
  const reading = dirs.filter(outside);
  return reading.length > 0
    ? [["run", "test:unit", ...workspaces(reading), "--", OUTSIDE_TEST_SUFFIX]]
    : [];
}

/**
 * The npm argument lists that run `part` when the tests of the `chosen`
 * packages run whole; `outside` tells the packages with a test that reads
 * outside them.
 */
export function partCommands(part, chosen, outside) {
  const { script, dirs } = PARTS[part];
  const whole = dirs.filter((dir) => chosen.includes(dir));
  const rest =
    script === "test:unit" ? dirs.filter((dir) => !chosen.includes(dir)) : [];
  return [
    ...(whole.length > 0 ? [["run", script, ...workspaces(whole)]] : []),
    ...outsideTestCommands(rest, outside),
  ];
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
  const commands = partCommands(part, dirs, readsOutside);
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
    part === OUTSIDE
      ? outsideTestCommands(libraryPackageDirs(), readsOutside)
      : narrowedCommands(part);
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

#!/usr/bin/env node
// Lists the jobs of the stress workflow (.github/workflows/
// nightly_core_stress.yaml) for one tier, from the files vitest lists for the
// `stress` project of each package that has one: the listings of
//
//   npx vitest list --project stress --filesOnly --json
//
// joined into one array on standard input.
//
//   node scripts/list-stress-jobs.mjs <all|nightly|weekly>
//
// Run from the repository root: the listed paths are made relative to the
// working directory. It prints the jobs as one line of JSON, and exits 1 when a file
// named below is not in the listing (a rename cannot drop a file from its
// tier) or the tier is unknown.

import { relative } from "node:path";
import { fileURLToPath } from "node:url";

import { WALLS_OPERATIONS } from "../packages/psi/test/stress/psiRoundWalls.operations.ts";

// The weekly limits, in minutes, from the slowest hosted runner seen on the
// P-384 suite. On 2026-12-22 psiChunkPolicy, which puts 196,608 elements
// through the four masking operations in equal shares, took 375.8 s on
// WebAssembly and 51.6 s on the native addon: 1.911 and 0.263 ms an element.
// The six runs since took 246 to 355 s and 26 to 39 s. Each operation is
// that average at its share in docs/notes/psi-p384-engine-results.md, "Package
// API", and each step's limit 1.5 times its time, rounded up to 5 minutes. A
// job adds 1 minute of test margin and 15 for setup. GitHub ends a hosted
// job at 360 minutes, so no job can be given more.
//
// psiRoundWalls at 2^22, a job for each operation: that operation on
// WebAssembly up to 138 min, the other three on the native addon 55, limit
// 294. The whole round on WebAssembly would take 8.9 hours. A 2^23 round
// needs about 24 GiB, which a hosted runner lacks, so WALLS_SIZES pins 2^22.
// streamedMatchLarge, a setup of 2^24 and a response of 2^22: 94 min to
// build, 129 to match, limits 145 and 195. A response of 2^24 would take 8.6
// hours to match.
// streamedMatchLargeNative, both at 2^24: 147 min to build, 71 to match,
// limits 225 and 110. The two streamed matches need 13 GiB free.
const WALLS_FILE = "packages/psi/test/stress/psiRoundWalls.stress.test.ts";
const WALLS_SIZES = "4194304";
export const WEEKLY_MINUTES = {
  [WALLS_FILE]: 310,
  "packages/psi/test/stress/streamedMatchLarge.stress.test.ts": 360,
  "packages/psi/test/stress/streamedMatchLargeNative.stress.test.ts": 355,
};
// Each took 0.5 to 2.5 minutes as a job of its own.
export const GROUPED = [
  "packages/psi/test/stress/createSetupMessageLarge.stress.test.ts",
  "packages/standardization/test/stress/findAllScanBudget.stress.test.ts",
  "packages/psi/test/stress/identifyIntersectionLarge.stress.test.ts",
  "packages/psi/test/stress/psiSetFraming.stress.test.ts",
  "packages/psi/test/stress/roundDedupPastMapLimit.stress.test.ts",
  "packages/standardization/test/stress/standardizedFieldRowCount.stress.test.ts",
];
// The longest nightly job measured 8 min 47 s (recordPastStringCap);
// the longest nightly per-test limit is 41 min (inputPreparation).
export const NIGHTLY_MINUTES = 60;

/** The package a listed file is in, and the file's path within it. */
function placeOf(file) {
  const [, workspace, within] = /^(packages\/[^/]+)\/(.+)$/.exec(file) ?? [];
  if (workspace === undefined) throw new Error(`${file} is in no package`);
  return { workspace, within };
}

/**
 * The jobs of one tier, each running `files`, paths within `workspace`. `listing` is the parsed `vitest list --json` output,
 * `directory` the directory its file paths are made relative to, and `tier`
 * one of `all`, `nightly` and `weekly`.
 */
export function listStressJobs(listing, directory, tier) {
  const files = listing.map((each) => relative(directory, each.file)).sort();
  const missing = [...Object.keys(WEEKLY_MINUTES), ...GROUPED].filter(
    (name) => !files.includes(name),
  );
  if (missing.length > 0)
    throw new Error(`the stress project lists no ${missing.join(", ")}`);
  const single = (file, minutes) => {
    const { workspace, within } = placeOf(file);
    return { name: file, workspace, files: within, minutes };
  };
  const grouped = Object.entries(
    Object.groupBy(GROUPED, (file) => placeOf(file).workspace),
  ).map(([workspace, members]) => ({
    name: `short files, ${workspace}`,
    workspace,
    files: members.map((file) => placeOf(file).within).join(" "),
    minutes: NIGHTLY_MINUTES,
  }));
  const weekly = files
    .filter((file) => file in WEEKLY_MINUTES)
    .flatMap((file) => {
      const job = single(file, WEEKLY_MINUTES[file]);
      if (file !== WALLS_FILE) return [job];
      return WALLS_OPERATIONS.map((operation) => ({
        ...job,
        name: `${file}, ${operation}`,
        wallsSizes: WALLS_SIZES,
        wallsOperation: operation,
      }));
    });
  const nightly = [
    ...grouped,
    ...files
      .filter((file) => !(file in WEEKLY_MINUTES) && !GROUPED.includes(file))
      .map((file) => single(file, NIGHTLY_MINUTES)),
  ];
  const jobs = { all: [...nightly, ...weekly], nightly, weekly }[tier];
  if (jobs === undefined) throw new Error(`no stress tier ${tier}`);
  return jobs;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let input = "";
  process.stdin.on("data", (chunk) => (input += chunk));
  process.stdin.on("end", () => {
    try {
      const jobs = listStressJobs(
        JSON.parse(input),
        process.cwd(),
        process.argv[2],
      );
      console.log(JSON.stringify(jobs));
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    }
  });
}

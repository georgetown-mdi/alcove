#!/usr/bin/env node
// Mutation-testing legs: `npm run test:mutation` (the `library` leg, the
// default) and `npm run test:mutation:cli` (the `cli` leg), run nightly by
// .github/workflows/nightly_mutation.yaml. The first argument names the leg, and
// LEGS maps it to its Stryker configuration.
//
//   node scripts/stryker-security.mjs [<leg>]
//   node scripts/stryker-security.mjs <leg> --shard <k>/<n>
//   node scripts/stryker-security.mjs <leg> --merge <directory>
//
// A shard mutates the k-th of n parts of the leg's files and checks no floor.
// The merge reads the JSON report of every shard under the directory, as
// `mutation-<k>-of-<n>.json` at any depth, and checks the floors over all of
// them. Each part is whole top-level statements, so no mutant spans two.
//
// Runs Stryker over the files the leg's configuration lists and fails when a
// file scores below the floor committed beside it in `scoreFloors`, when a
// listed file is not mutated at all, or when a surviving mutant completed zero
// tests. A file's score is (killed + timeout) / (killed + timeout + survived +
// no coverage). Stryker is installed on demand into a private prefix under the
// work directory, never into the repository's node_modules, and the run needs a
// provisioned checkout (`npm ci`) for vitest and
// typescript. Exit 0 when every file meets its floor, 1 otherwise.
// Rationale and limits: docs/notes/repo-check-scripts.md.

import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import ts from "typescript";

const STRYKER_VERSION = "10.0.0";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * The mutation legs by name. `configPath` is the repository-root-relative
 * Stryker configuration exporting `scoreFloors`; `workSubdir` is where under
 * the work directory the leg keeps its sandboxes, derived configuration, and
 * reports, so one leg's reports never overwrite another's.
 */
export const LEGS = {
  library: {
    configPath: "packages/session/stryker.config.mjs",
    workSubdir: "",
  },
  cli: { configPath: "apps/cli/stryker.config.mjs", workSubdir: "cli" },
};

// Everything the run writes lives outside the repository: the toolchain, the
// Stryker sandboxes and temp files, the derived configuration, and the reports.
// A report written under the repository root (Stryker's default is
// reports/mutation/) would leave an untracked directory in the working tree.
const workDir =
  process.env.ALCOVE_STRYKER_WORK_DIR ??
  join(process.env.RUNNER_TEMP ?? tmpdir(), "alcove-stryker");
const toolchainDir = join(workDir, "toolchain");

function fail(message) {
  console.error(`stryker-security: ${message}`);
  process.exit(1);
}

function readPackageVersion(packageDir) {
  const manifest = join(packageDir, "package.json");
  if (!existsSync(manifest)) return undefined;
  return JSON.parse(readFileSync(manifest, "utf8")).version;
}

function installToolchain(typescriptVersion) {
  const wanted = {
    "@stryker-mutator/core": STRYKER_VERSION,
    "@stryker-mutator/vitest-runner": STRYKER_VERSION,
    typescript: typescriptVersion,
  };
  const satisfied = Object.entries(wanted).every(
    ([name, version]) =>
      readPackageVersion(
        join(toolchainDir, "node_modules", ...name.split("/")),
      ) === version,
  );
  if (satisfied) {
    console.log(`stryker-security: reusing the toolchain in ${toolchainDir}`);
    return;
  }
  mkdirSync(toolchainDir, { recursive: true });
  // A manifest of its own keeps npm from walking up out of the work directory
  // and treating this install as one against some enclosing project.
  writeFileSync(
    join(toolchainDir, "package.json"),
    `${JSON.stringify(
      { name: "alcove-stryker-toolchain", version: "0.0.0", private: true },
      undefined,
      2,
    )}\n`,
  );
  console.log(
    `stryker-security: installing the toolchain into ${toolchainDir}`,
  );
  try {
    execFileSync(
      "npm",
      [
        "install",
        "--no-audit",
        "--no-fund",
        // None of these packages builds anything at install time, and the leg has
        // no reason to run a lifecycle script from a tree the repository does not
        // otherwise depend on.
        "--ignore-scripts",
        ...Object.entries(wanted).map(
          ([name, version]) => `${name}@${version}`,
        ),
      ],
      { cwd: toolchainDir, stdio: "inherit" },
    );
  } catch (error) {
    fail(
      `installing the toolchain into ${toolchainDir} failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * The killed/timeout/survived/no-coverage tally and mutation-score ratio for
 * one file's mutants, the mutation-testing report definition: timeout counts
 * as killed (it is a mutant a test run distinguished, just slowly); no
 * coverage counts as survived (nothing reached it to distinguish it). Mutants
 * outside both -- compile error, runtime error, ignored -- are outside the
 * ratio entirely, which is why `denominator` can be zero.
 */
export function scoreOf(mutants) {
  const count = (status) =>
    mutants.filter((mutant) => mutant.status === status).length;
  const killed = count("Killed") + count("Timeout");
  const denominator = killed + count("Survived") + count("NoCoverage");
  return { killed, denominator, score: (killed / denominator) * 100 };
}

/**
 * The mutants that survived with zero tests executed against them. Stryker
 * marks a mutant no test covers NoCoverage and runs none, so a Survived one
 * had tests selected: zero completed means the runner executed nothing, not
 * that the tests missed the mutation. A survivor without a `testsCompleted`
 * count is counted with them, so a report that stops carrying the count
 * fails the leg rather than silencing this check.
 */
export function survivorsWithoutTestsRun(mutants) {
  return mutants.filter(
    (mutant) =>
      mutant.status === "Survived" && (mutant.testsCompleted ?? 0) === 0,
  );
}

/**
 * The whole per-file gate: every file in `scoreFloors` checked against the
 * Stryker JSON report, with no I/O of its own. `sources` names the leg's
 * Stryker configuration (`strykerConfig`) and the vitest configuration it
 * runs (`vitestConfig`), both repository-root-relative, for the messages.
 * Returns the summary rows for the report (one per file the score could be
 * computed for, each already holding its display verdict and any raised-floor
 * suggestion) and the failure messages -- a file missing from the report, a
 * file whose mutants all fell outside the ratio, a file below its committed
 * floor, and a file with a survivor no test ran against all add to
 * `failures`, so `failures.length > 0` is the single signal the entry
 * point below exits non-zero on.
 */
export function evaluateFloors(report, scoreFloors, sources) {
  const rows = [];
  const failures = [];
  for (const [file, floor] of Object.entries(scoreFloors)) {
    const mutants = report.files?.[file]?.mutants;
    if (mutants === undefined) {
      failures.push(
        `${file}: the report carries no mutants for this file. It is listed in ${sources.strykerConfig}, so either it was renamed or moved without the configuration following, or Stryker could not mutate it.`,
      );
      continue;
    }
    const { killed, denominator, score } = scoreOf(mutants);
    if (denominator === 0) {
      failures.push(
        `${file}: every mutant was excluded from the score (compile error, runtime error, or ignored), so the floor cannot be checked.`,
      );
      continue;
    }
    const belowFloor = score < floor;
    const raisedFloor = Math.floor(score);
    rows.push({
      file,
      floor,
      score,
      killed,
      denominator,
      verdict: belowFloor ? "BELOW FLOOR" : "ok",
      raisedFloorSuggestion: raisedFloor > floor ? raisedFloor : undefined,
    });
    if (belowFloor) {
      failures.push(
        `${file}: mutation score ${score.toFixed(2)}% is below its committed floor of ${floor}% (${killed} of ${denominator} mutants killed).`,
      );
    }
    const unexercised = survivorsWithoutTestsRun(mutants);
    if (unexercised.length > 0) {
      const lines = unexercised
        .map((mutant) => mutant.location?.start?.line)
        .filter((line) => line !== undefined);
      const distinctLines = [...new Set(lines)].sort((a, b) => a - b);
      const where =
        distinctLines.length > 0
          ? ` (${distinctLines.length === 1 ? "line" : "lines"} ${distinctLines.join(", ")})`
          : "";
      failures.push(
        `${file}: ${unexercised.length} surviving ${unexercised.length === 1 ? "mutant" : "mutants"} ran zero tests${where}. Tests cover them, so the runner's per-mutant test selection executed nothing; check ${sources.vitestConfig} and the Stryker vitest runner before reading this file's score.`,
      );
    }
  }
  return { rows, failures };
}

/**
 * What the k-th of `count` shards mutates, as Stryker `mutate` line ranges.
 * `sources` maps each file to its text. The files' top-level statements, in
 * order, are cut into `count` runs of about as many lines each, and a
 * statement is in the run its middle line falls in.
 */
export function shardMutateRanges(sources, index, count) {
  const statements = [];
  let linesBefore = 0;
  for (const [file, text] of Object.entries(sources)) {
    const parsed = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
    const lineAt = (position) =>
      parsed.getLineAndCharacterOfPosition(position).line + 1;
    for (const statement of parsed.statements) {
      const start = lineAt(statement.getStart(parsed));
      const end = lineAt(statement.end);
      const middle = linesBefore + (start + end) / 2;
      const previous = statements.at(-1);
      if (previous?.file === file && previous.end >= start)
        throw new Error(
          `${file}: two top-level statements share line ${start}, so a line range cannot part them`,
        );
      statements.push({ file, start, end, middle });
    }
    linesBefore += lineAt(parsed.end);
  }
  const ranges = new Map();
  for (const { file, start, end, middle } of statements) {
    const shard = Math.min(
      count,
      Math.floor((middle / linesBefore) * count) + 1,
    );
    if (shard !== index) continue;
    const range = ranges.get(file) ?? { start, end };
    ranges.set(file, { start: range.start, end });
  }
  return [...ranges].map(([file, { start, end }]) => `${file}:${start}-${end}`);
}

/**
 * One report holding every shard's mutants, from the shards' reports by file
 * name. Throws unless every one of the shards the names count is there.
 */
export function mergeShardReports(reportsByName) {
  const shards = new Map();
  const counts = new Set();
  for (const [name, report] of Object.entries(reportsByName)) {
    const [, index, count] = /^mutation-(\d+)-of-(\d+)\.json$/.exec(name) ?? [];
    if (index === undefined) continue;
    shards.set(Number(index), report);
    counts.add(Number(count));
  }
  if (counts.size !== 1)
    throw new Error(
      counts.size === 0
        ? "no shard report was found"
        : `the reports are of different splits: ${[...counts].join(", ")} shards`,
    );
  const [count] = counts;
  const missing = Array.from({ length: count }, (_, at) => at + 1).filter(
    (index) => !shards.has(index),
  );
  if (missing.length > 0)
    throw new Error(
      `no report from shard ${missing.join(", ")} of ${count}, so the floors cannot be checked`,
    );
  const files = {};
  for (const report of shards.values())
    for (const [file, { mutants }] of Object.entries(report.files ?? {}))
      (files[file] ??= { mutants: [] }).mutants.push(...mutants);
  return { files };
}

function parseArguments(argv) {
  const [legName = "library", option, value, ...rest] = argv;
  if (option === undefined) return { legName };
  if (option === "--merge" && value !== undefined && rest.length === 0)
    return { legName, mergeDir: value };
  const [, index, count] = /^([1-9]\d*)\/([1-9]\d*)$/.exec(value ?? "") ?? [];
  if (
    option === "--shard" &&
    rest.length === 0 &&
    index !== undefined &&
    Number(index) <= Number(count)
  )
    return { legName, shard: { index: Number(index), count: Number(count) } };
  return fail(
    `unknown arguments "${argv.join(" ")}"; usage: <leg> [--shard <k>/<n> | --merge <directory>]`,
  );
}

function readReport(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    return fail(
      `could not read the JSON report at ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function reportFloors(report, scoreFloors, sources) {
  const { rows, failures } = evaluateFloors(report, scoreFloors, sources);

  console.log("\nMutation score against the committed floors:");
  for (const row of rows) {
    console.log(
      `  ${row.file}: ${row.score.toFixed(2)}% (floor ${row.floor}%, ${row.killed}/${row.denominator} killed) -- ${row.verdict}`,
    );
    if (row.raisedFloorSuggestion !== undefined) {
      console.log(
        `    the floor for this file can be raised to ${row.raisedFloorSuggestion}% in ${sources.strykerConfig}`,
      );
    }
  }

  if (failures.length > 0) {
    console.error("");
    for (const failure of failures)
      console.error(`stryker-security: ${failure}`);
    if (rows.some((row) => row.verdict === "BELOW FLOOR"))
      console.error(
        "\nA floor is raised when tests raise the score, never lowered to make this leg green: a drop means a test that used to distinguish the mutated behavior no longer does.",
      );
    process.exit(1);
  }
}

async function runCheck({ legName, shard, mergeDir }) {
  const leg = Object.hasOwn(LEGS, legName) ? LEGS[legName] : undefined;
  if (leg === undefined) {
    fail(
      `unknown leg "${legName}"; the legs are ${Object.keys(LEGS).join(", ")}`,
    );
  }
  const { default: strykerConfig, scoreFloors } = await import(
    pathToFileURL(join(repoRoot, leg.configPath)).href
  );
  if (scoreFloors === undefined) {
    fail(`${leg.configPath} exports no scoreFloors`);
  }
  const sources = {
    strykerConfig: leg.configPath,
    vitestConfig: strykerConfig.vitest.configFile,
  };

  if (mergeDir !== undefined) {
    const reports = {};
    // The download step creates no directory when no part uploaded a report.
    const found = existsSync(mergeDir)
      ? readdirSync(mergeDir, { recursive: true })
      : [];
    for (const path of found)
      if (path.endsWith(".json"))
        reports[basename(path)] = readReport(join(mergeDir, path));
    let merged;
    try {
      merged = mergeShardReports(reports);
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
    reportFloors(merged, scoreFloors, sources);
    return;
  }

  const legWorkDir = join(workDir, leg.workSubdir);
  const reportDir = join(legWorkDir, "reports");
  const reportName =
    shard === undefined
      ? "mutation"
      : `mutation-${shard.index}-of-${shard.count}`;
  const jsonReportPath = join(reportDir, `${reportName}.json`);
  const htmlReportPath = join(reportDir, `${reportName}.html`);
  const derivedConfigPath = join(legWorkDir, "stryker.derived.json");
  const mutate =
    shard === undefined
      ? strykerConfig.mutate
      : shardMutateRanges(
          Object.fromEntries(
            strykerConfig.mutate.map((file) => [
              file,
              readFileSync(join(repoRoot, file), "utf8"),
            ]),
          ),
          shard.index,
          shard.count,
        );

  const typescriptVersion = readPackageVersion(
    join(repoRoot, "node_modules", "typescript"),
  );
  if (typescriptVersion === undefined) {
    fail("no typescript in node_modules -- run `npm ci` before this leg");
  }

  mkdirSync(reportDir, { recursive: true });
  installToolchain(typescriptVersion);

  writeFileSync(
    derivedConfigPath,
    `${JSON.stringify(
      {
        ...strykerConfig,
        mutate,
        // Absolute so the runner resolves the real configuration file rather than
        // a path relative to the sandbox vitest is rooted at.
        vitest: {
          ...strykerConfig.vitest,
          configFile: join(repoRoot, strykerConfig.vitest.configFile),
        },
        tempDirName: join(legWorkDir, "tmp"),
        htmlReporter: { fileName: htmlReportPath },
        jsonReporter: { fileName: jsonReportPath },
      },
      undefined,
      2,
    )}\n`,
  );

  try {
    execFileSync(
      process.execPath,
      [
        join(
          toolchainDir,
          "node_modules",
          "@stryker-mutator",
          "core",
          "bin",
          "stryker.js",
        ),
        "run",
        derivedConfigPath,
      ],
      { cwd: repoRoot, stdio: "inherit" },
    );
  } catch (error) {
    fail(`Stryker exited with status ${error.status ?? "unknown"}`);
  }

  if (!existsSync(jsonReportPath)) {
    fail(`Stryker wrote no JSON report at ${jsonReportPath}`);
  }
  const report = readReport(jsonReportPath);
  console.log(
    `\nHTML report: ${htmlReportPath}\nJSON report: ${jsonReportPath}`,
  );
  if (shard !== undefined) {
    const mutants = Object.values(report.files).flatMap((each) => each.mutants);
    console.log(
      `Shard ${shard.index} of ${shard.count} mutated ${mutate.join(", ")}: ${mutants.length} mutants. The floors are checked over every shard's report.`,
    );
    return;
  }
  reportFloors(report, scoreFloors, sources);
}

// Only when invoked directly, so the test imports the pure gating functions
// without installing the toolchain, running Stryker, or touching the network.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await runCheck(parseArguments(process.argv.slice(2)));
}

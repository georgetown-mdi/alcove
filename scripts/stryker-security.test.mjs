import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import {
  evaluateFloors,
  LEGS,
  mergeShardReports,
  scoreOf,
  shardMutateRanges,
  survivorsWithoutTestsRun,
} from "./stryker-security.mjs";

// The scoreOf and evaluateFloors tests cover the pure gating decision only --
// the tally, the score ratio, the floor comparison, the missing-mutants,
// zero-denominator and zero-tests-run failure branches, and the raised-floor
// suggestion -- against hand-built report fixtures shaped like the real
// Stryker JSON report this script reads at runtime
// (`files[<path>].mutants[]`, each with `status` and `testsCompleted`). They
// do NOT drive Stryker itself or the toolchain install; that live half is
// `npm run test:mutation`.

// Stryker records a test count on every mutant it ran tests against, and none
// on a NoCoverage one.
function mutants(statuses) {
  return statuses.map((status) =>
    status === "NoCoverage" ? { status } : { status, testsCompleted: 1 },
  );
}

describe("scoreOf", () => {
  it("counts timeout as killed and no coverage as survived", () => {
    const result = scoreOf(
      mutants([
        "Killed",
        "Killed",
        "Timeout",
        "Survived",
        "NoCoverage",
        // Outside the ratio entirely: not in the numerator, not in the
        // denominator.
        "CompileError",
        "Ignored",
      ]),
    );
    // killed + timeout = 3; denominator = 3 (killed/timeout) + 1 (survived) + 1
    // (no coverage) = 5; the compile error and ignored mutants count toward
    // neither side.
    expect(result).toEqual({ killed: 3, denominator: 5, score: 60 });
  });

  it("reports a zero denominator rather than dividing by it", () => {
    const result = scoreOf(mutants(["CompileError", "Ignored"]));
    expect(result.denominator).toBe(0);
    expect(Number.isNaN(result.score)).toBe(true);
  });
});

const LIBRARY_SOURCES = {
  strykerConfig: "packages/session/stryker.config.mjs",
  vitestConfig: "packages/session/vitest.stryker.config.ts",
};

describe("evaluateFloors", () => {
  const FILE = "packages/exchange/src/example.ts";

  it("passes a file exactly at its floor", () => {
    const report = {
      files: {
        [FILE]: {
          mutants: mutants(["Killed", "Killed", "Survived", "Survived"]),
        },
      },
    };
    const { rows, failures } = evaluateFloors(
      report,
      { [FILE]: 50 },
      LIBRARY_SOURCES,
    );
    expect(failures).toEqual([]);
    expect(rows).toEqual([
      {
        file: FILE,
        floor: 50,
        score: 50,
        killed: 2,
        denominator: 4,
        verdict: "ok",
        raisedFloorSuggestion: undefined,
      },
    ]);
  });

  it("fails a file one point below its floor, naming the file and both numbers", () => {
    const report = {
      files: {
        [FILE]: {
          mutants: mutants([
            ...Array(49).fill("Killed"),
            ...Array(51).fill("Survived"),
          ]),
        },
      },
    };
    const { rows, failures } = evaluateFloors(
      report,
      { [FILE]: 50 },
      LIBRARY_SOURCES,
    );
    expect(rows).toEqual([
      {
        file: FILE,
        floor: 50,
        score: 49,
        killed: 49,
        denominator: 100,
        verdict: "BELOW FLOOR",
        raisedFloorSuggestion: undefined,
      },
    ]);
    expect(failures).toEqual([
      `${FILE}: mutation score 49.00% is below its committed floor of 50% (49 of 100 mutants killed).`,
    ]);
  });

  it("fails a file missing from the report", () => {
    const report = { files: {} };
    const { rows, failures } = evaluateFloors(
      report,
      { [FILE]: 50 },
      LIBRARY_SOURCES,
    );
    expect(rows).toEqual([]);
    expect(failures).toEqual([
      `${FILE}: the report carries no mutants for this file. It is listed in packages/session/stryker.config.mjs, so either it was renamed or moved without the configuration following, or Stryker could not mutate it.`,
    ]);
  });

  it("fails a file with zero mutants in the ratio", () => {
    const report = { files: { [FILE]: { mutants: [] } } };
    const { rows, failures } = evaluateFloors(
      report,
      { [FILE]: 50 },
      LIBRARY_SOURCES,
    );
    expect(rows).toEqual([]);
    expect(failures).toEqual([
      `${FILE}: every mutant was excluded from the score (compile error, runtime error, or ignored), so the floor cannot be checked.`,
    ]);
  });

  it("fails a file whose every mutant was excluded from the ratio", () => {
    const report = {
      files: { [FILE]: { mutants: mutants(["CompileError", "Ignored"]) } },
    };
    const { rows, failures } = evaluateFloors(
      report,
      { [FILE]: 50 },
      LIBRARY_SOURCES,
    );
    expect(rows).toEqual([]);
    expect(failures).toEqual([
      `${FILE}: every mutant was excluded from the score (compile error, runtime error, or ignored), so the floor cannot be checked.`,
    ]);
  });

  it("suggests a raised floor only when the floored score exceeds the current floor", () => {
    const scoring = (killedCount, total) =>
      mutants([
        ...Array(killedCount).fill("Killed"),
        ...Array(total - killedCount).fill("Survived"),
      ]);

    // 55.00% floors to 55, which exceeds the committed floor of 40.
    const above = evaluateFloors(
      { files: { [FILE]: { mutants: scoring(55, 100) } } },
      { [FILE]: 40 },
      LIBRARY_SOURCES,
    );
    expect(above.rows[0].raisedFloorSuggestion).toBe(55);

    // 40.90% floors to 40, which does not exceed the committed floor of 40.
    const atFloor = evaluateFloors(
      { files: { [FILE]: { mutants: scoring(409, 1000) } } },
      { [FILE]: 40 },
      LIBRARY_SOURCES,
    );
    expect(atFloor.rows[0].score).toBeCloseTo(40.9);
    expect(atFloor.rows[0].raisedFloorSuggestion).toBeUndefined();
  });

  it("fails a file above its floor when a survivor ran zero tests, naming the file and line", () => {
    const report = {
      files: {
        [FILE]: {
          mutants: [
            ...mutants(Array(9).fill("Killed")),
            {
              status: "Survived",
              testsCompleted: 0,
              coveredBy: ["1", "2"],
              location: { start: { line: 42, column: 5 } },
            },
          ],
        },
      },
    };
    const { rows, failures } = evaluateFloors(
      report,
      { [FILE]: 50 },
      LIBRARY_SOURCES,
    );
    expect(rows[0].verdict).toBe("ok");
    expect(failures).toEqual([
      `${FILE}: 1 surviving mutant ran zero tests (line 42). Tests cover them, so the runner's per-mutant test selection executed nothing; check packages/session/vitest.stryker.config.ts and the Stryker vitest runner before reading this file's score.`,
    ]);
  });

  it("lists each zero-tests survivor's line once, in ascending order", () => {
    const survivorAt = (line) => ({
      status: "Survived",
      testsCompleted: 0,
      location: { start: { line, column: 1 } },
    });
    const report = {
      files: { [FILE]: { mutants: [50, 42, 42].map(survivorAt) } },
    };
    const { failures } = evaluateFloors(report, { [FILE]: 0 }, LIBRARY_SOURCES);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain(
      "3 surviving mutants ran zero tests (lines 42, 50).",
    );
  });

  it("passes survivors that ran tests and uncovered mutants that ran none", () => {
    const report = {
      files: {
        [FILE]: {
          mutants: [
            { status: "Killed", testsCompleted: 1 },
            { status: "Survived", testsCompleted: 4, coveredBy: ["1"] },
            { status: "NoCoverage", coveredBy: [] },
          ],
        },
      },
    };
    expect(
      evaluateFloors(report, { [FILE]: 0 }, LIBRARY_SOURCES).failures,
    ).toEqual([]);
  });

  it("counts a survivor with no testsCompleted field as having run zero tests", () => {
    expect(
      survivorsWithoutTestsRun([
        { status: "Survived" },
        { status: "Survived", testsCompleted: 0 },
        { status: "Survived", testsCompleted: 2 },
        { status: "Killed", testsCompleted: 0 },
        { status: "NoCoverage" },
      ]),
    ).toEqual([
      { status: "Survived" },
      { status: "Survived", testsCompleted: 0 },
    ]);
  });

  it("evaluates every configured file independently", () => {
    const other = "packages/exchange/src/other.ts";
    const report = {
      files: {
        [FILE]: { mutants: mutants(["Killed", "Survived"]) },
        [other]: { mutants: mutants(["Killed", "Killed"]) },
      },
    };
    const { rows, failures } = evaluateFloors(
      report,
      {
        [FILE]: 90,
        [other]: 90,
      },
      LIBRARY_SOURCES,
    );
    expect(failures).toEqual([
      `${FILE}: mutation score 50.00% is below its committed floor of 90% (1 of 2 mutants killed).`,
    ]);
    expect(rows.map((row) => row.file)).toEqual([FILE, other]);
  });
});

describe("shardMutateRanges", () => {
  // One statement of the given number of lines.
  const statement = (name, lines) =>
    `function ${name}() {\n${"  void 0;\n".repeat(lines - 2)}}\n`;
  const SOURCES = {
    "a.ts": `// A header comment.\n${statement("one", 10)}${statement("two", 30)}${statement("three", 10)}`,
    "b.ts": statement("four", 10) + statement("five", 10),
  };

  it("cuts the files between top-level statements, in order", () => {
    expect(shardMutateRanges(SOURCES, 1, 2)).toEqual(["a.ts:2-41"]);
    expect(shardMutateRanges(SOURCES, 2, 2)).toEqual([
      "a.ts:42-51",
      "b.ts:1-20",
    ]);
  });

  it("puts every statement of the CLI leg in one shard and only one", async () => {
    const root = fileURLToPath(new URL("..", import.meta.url));
    const { default: config } = await import(
      pathToFileURL(join(root, LEGS.cli.configPath)).href
    );
    const sources = Object.fromEntries(
      config.mutate.map((file) => [
        file,
        readFileSync(join(root, file), "utf8"),
      ]),
    );
    const count = 8;
    const ranges = Array.from({ length: count }, (_, at) =>
      shardMutateRanges(sources, at + 1, count),
    )
      .flat()
      .map((range) => /^(.*):(\d+)-(\d+)$/.exec(range))
      .map(([, file, start, end]) => ({ file, start: +start, end: +end }));
    for (const [file, text] of Object.entries(sources)) {
      const parsed = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
      const line = (position) =>
        parsed.getLineAndCharacterOfPosition(position).line + 1;
      for (const each of parsed.statements)
        expect(
          ranges.filter(
            (range) =>
              range.file === file &&
              range.start <= line(each.getStart(parsed)) &&
              range.end >= line(each.end),
          ),
        ).toHaveLength(1);
    }
  });

  it("refuses two top-level statements on one line", () => {
    expect(() => shardMutateRanges({ "a.ts": "f(); g();\n" }, 1, 2)).toThrow(
      "a.ts: two top-level statements share line 1",
    );
  });
});

describe("mergeShardReports", () => {
  const FILE = "apps/cli/src/example.ts";
  const report = (statuses) => ({
    files: { [FILE]: { mutants: mutants(statuses) } },
  });

  it("joins every shard's mutants, so a floor is checked over all of them", () => {
    const merged = mergeShardReports({
      "mutation-1-of-2.json": report(["Killed", "Killed", "Killed"]),
      "mutation-2-of-2.json": report(["Survived"]),
    });
    expect(scoreOf(merged.files[FILE].mutants)).toEqual({
      killed: 3,
      denominator: 4,
      score: 75,
    });
  });

  it("refuses a merge that lacks a shard, naming it", () => {
    expect(() =>
      mergeShardReports({
        "mutation-1-of-3.json": report(["Killed"]),
        "mutation-3-of-3.json": report(["Killed"]),
      }),
    ).toThrow("no report from shard 2 of 3");
  });

  it("refuses reports of two different splits, and no reports", () => {
    expect(() =>
      mergeShardReports({
        "mutation-1-of-1.json": report(["Killed"]),
        "mutation-2-of-2.json": report(["Killed"]),
      }),
    ).toThrow("the reports are of different splits");
    expect(() => mergeShardReports({ "mutation.json": report([]) })).toThrow(
      "no shard report was found",
    );
  });
});

describe("the command line", () => {
  const SCRIPT = fileURLToPath(
    new URL("stryker-security.mjs", import.meta.url),
  );
  const run = (...args) =>
    spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });

  it("checks the leg's floors over the shard reports under a directory", () => {
    const directory = mkdtempSync(join(tmpdir(), "stryker-merge-"));
    try {
      const files = [
        "apps/cli/src/commands/accept.ts",
        "apps/cli/src/commands/acceptSigning.ts",
      ];
      for (const [at, file] of files.entries()) {
        mkdirSync(join(directory, `part-${at + 1}`));
        writeFileSync(
          join(directory, `part-${at + 1}`, `mutation-${at + 1}-of-2.json`),
          JSON.stringify({
            files: { [file]: { mutants: mutants(["Killed"]) } },
          }),
        );
      }
      const passed = run("cli", "--merge", directory);
      expect(passed.stdout).toContain(`${files[0]}: 100.00%`);
      expect(passed.status).toBe(0);

      rmSync(join(directory, "part-2"), { recursive: true });
      const short = run("cli", "--merge", directory);
      expect(short.stderr).toContain("no report from shard 2 of 2");
      expect(short.status).toBe(1);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("reports a merge directory that does not exist as having no report", () => {
    const directory = mkdtempSync(join(tmpdir(), "stryker-merge-"));
    try {
      const result = run("cli", "--merge", join(directory, "absent"));
      expect(result.stderr).toContain("no shard report was found");
      expect(result.stderr).not.toContain("ENOENT");
      expect(result.status).toBe(1);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it.each([
    ["--shard", "9/8"],
    ["--shard", "0/8"],
    ["--shard"],
    ["--other", "1"],
  ])("refuses the arguments cli %s %s", (...args) => {
    const result = run("cli", ...args);
    expect(result.stderr).toContain("unknown arguments");
    expect(result.status).toBe(1);
  });
});

describe("the mutation legs", () => {
  const repoRoot = fileURLToPath(new URL("..", import.meta.url));

  it.each(Object.entries(LEGS))(
    "the %s leg's configuration mutates exactly its floored files, all present",
    async (_name, leg) => {
      const { default: strykerConfig, scoreFloors } = await import(
        pathToFileURL(join(repoRoot, leg.configPath)).href
      );
      const files = Object.keys(scoreFloors);
      expect(files.length).toBeGreaterThan(0);
      expect(strykerConfig.mutate).toEqual(files);
      for (const file of files) {
        expect(existsSync(join(repoRoot, file)), file).toBe(true);
        expect(Number.isInteger(scoreFloors[file]), file).toBe(true);
      }
      expect(existsSync(join(repoRoot, strykerConfig.vitest.configFile))).toBe(
        true,
      );
    },
  );

  it("keeps each leg's work files apart", () => {
    const subdirs = Object.values(LEGS).map((leg) => leg.workSubdir);
    expect(new Set(subdirs).size).toBe(subdirs.length);
  });

  it("names the leg's own configuration files in its failures", () => {
    const file = "apps/cli/src/commands/example.ts";
    const sources = {
      strykerConfig: "apps/cli/stryker.config.mjs",
      vitestConfig: "apps/cli/vitest.stryker.config.mts",
    };
    const missing = evaluateFloors({ files: {} }, { [file]: 75 }, sources);
    expect(missing.failures[0]).toContain(
      "It is listed in apps/cli/stryker.config.mjs,",
    );
    const unexercised = evaluateFloors(
      {
        files: {
          [file]: { mutants: [{ status: "Survived", testsCompleted: 0 }] },
        },
      },
      { [file]: 0 },
      sources,
    );
    expect(unexercised.failures[0]).toContain(
      "check apps/cli/vitest.stryker.config.mts and the Stryker vitest runner",
    );
  });
});

describe("the Stryker vitest configuration's test-name plugin", () => {
  const repoRoot = fileURLToPath(new URL("..", import.meta.url));
  const strykerVitestConfig = join(
    repoRoot,
    "packages",
    "session",
    "vitest.stryker.config.ts",
  );

  // Creates vitest through its Node API as Stryker's vitest runner does,
  // assigns the pattern to each project's config as the runner does before a
  // mutant run, and writes the titles of the tests that passed. Run with the
  // repository root as cwd so "vitest/node" resolves to the repository's copy.
  const runnerScript = `
    import { writeFileSync } from "node:fs";
    import { createVitest } from "vitest/node";
    const [root, configFile, pattern, outputFile] = process.argv.slice(1);
    const vitest = await createVitest("test", {
      root,
      config: configFile === "" ? false : configFile,
      watch: false,
      reporters: [],
    });
    for (const project of vitest.projects) {
      project.config.testNamePattern = new RegExp(pattern);
    }
    await vitest.start();
    const passed = [];
    const collect = (task) => {
      if (task.type === "test") {
        if (task.result?.state === "pass") passed.push(task.name);
      } else {
        (task.tasks ?? []).forEach(collect);
      }
    };
    vitest.state.getFiles().forEach(collect);
    await vitest.close();
    writeFileSync(outputFile, JSON.stringify(passed.sort()));
  `;

  // Runs a two-test fixture, one test nested in a describe and one at the top
  // level, under the given vitest config file ("" for none) and returns the
  // titles of the tests the pattern selected. The fixture sits where the
  // Stryker config's include glob, written repository-root-relative, finds it.
  function selectedTests(configFile, pattern) {
    const dir = mkdtempSync(join(tmpdir(), "stryker-name-pattern-"));
    try {
      const testDir = join(dir, "packages", "exchange", "test");
      mkdirSync(testDir, { recursive: true });
      writeFileSync(
        join(testDir, "fixture.test.js"),
        [
          'import { describe, test } from "vitest";',
          'describe("outer", () => {',
          '  test("nested case", () => {});',
          "});",
          'test("top case", () => {});',
          "",
        ].join("\n"),
      );
      const outputFile = join(dir, "result.json");
      const child = spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          runnerScript,
          dir,
          configFile,
          pattern.source,
          outputFile,
        ],
        {
          cwd: repoRoot,
          stdio: ["ignore", "ignore", "pipe"],
          encoding: "utf8",
          timeout: 60_000,
          killSignal: "SIGKILL",
        },
      );
      if (child.error || child.status !== 0 || !existsSync(outputFile)) {
        throw new Error(
          `the vitest run exited with status ${child.status}, signal ${child.signal}${child.error ? `, error ${child.error.message}` : ""}; stderr:\n${child.stderr}`,
        );
      }
      return JSON.parse(readFileSync(outputFile, "utf8"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // The pattern Stryker's runner assigns: its recorded names, space-joined.
  const strykerPattern = /outer nested case|top case/;

  it(
    "is needed: without it, the assigned pattern skips the nested test",
    { timeout: 90_000 },
    () => {
      expect(selectedTests("", strykerPattern)).toEqual(["top case"]);
    },
  );

  it(
    "widens the assigned pattern to select the nested and top-level tests",
    { timeout: 90_000 },
    () => {
      expect(selectedTests(strykerVitestConfig, strykerPattern)).toEqual([
        "nested case",
        "top case",
      ]);
    },
  );
});

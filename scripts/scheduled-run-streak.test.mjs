import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, test } from "vitest";

import {
  BLOCKING_STREAK,
  TIERED_WORKFLOWS,
  endedAtTimeLimit,
  formatStreak,
  redStreak,
  scheduledWorkflows,
  workflowStreaks,
} from "./scheduled-run-streak.mjs";
import { parseWorkflow, readWorkflows } from "./lib/workflows.mjs";
import {
  GROUPED,
  WEEKLY_MINUTES,
  listStressJobs,
} from "./list-stress-jobs.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

// The run shape is `gh run list --json databaseId,status,conclusion,createdAt`.
const run = (databaseId, day, conclusion, status = "completed") => ({
  databaseId,
  status,
  conclusion,
  createdAt: `2026-10-${String(day).padStart(2, "0")}T04:50:00Z`,
});

const dirs = [];
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop(), { recursive: true, force: true });
});

// What GitHub answers for the job of a run that ended each way.
const annotation = (message, annotation_level = "failure") => ({
  path: ".github",
  annotation_level,
  title: "",
  message,
});
const OVER_LIMIT = annotation(
  "The job has exceeded the maximum execution time of 3h0m0s",
);
const CANCELED = annotation("The operation was canceled.");
const NO_ARTIFACT = annotation(
  "No files were found with the provided path: reports/. No artifacts will be uploaded.",
  "warning",
);
const BY_CONCURRENCY = annotation(
  "Canceling since a higher priority waiting request for nightly exists",
);
const BY_PERSON = annotation("The run was canceled by @octocat.");

/**
 * A `gh` reader over one run's jobs, each `[id, conclusion, annotations]`,
 * recording the check runs whose annotations it was asked for.
 */
function ghAnswering(jobs) {
  const annotationsRead = [];
  const readGh = (args) => {
    if (args[0] === "run")
      return {
        jobs: jobs.map(([databaseId, conclusion]) => ({
          databaseId,
          conclusion,
          name: `job ${databaseId}`,
          status: "completed",
        })),
      };
    const id = Number(/check-runs\/(\d+)\/annotations$/.exec(args.at(-1))[1]);
    annotationsRead.push(id);
    return jobs.find(([databaseId]) => databaseId === id)[2];
  };
  return { readGh, annotationsRead };
}

describe("endedAtTimeLimit", () => {
  test("is true for a run with a cancelled job that passed its time limit", () => {
    const { readGh, annotationsRead } = ghAnswering([
      [11, "success", []],
      [12, "cancelled", [OVER_LIMIT, NO_ARTIFACT, CANCELED]],
    ]);
    expect(endedAtTimeLimit(1, readGh)).toBe(true);
    expect(annotationsRead).toEqual([12]);
  });

  test("reads every cancelled job until one passed its limit", () => {
    const { readGh } = ghAnswering([
      [11, "cancelled", [CANCELED]],
      [12, "cancelled", [OVER_LIMIT]],
    ]);
    expect(endedAtTimeLimit(1, readGh)).toBe(true);
  });

  test.each([
    ["a concurrency group", [BY_CONCURRENCY, CANCELED]],
    ["a person", [BY_PERSON]],
    ["nothing GitHub annotated", []],
  ])("is false for a run cancelled by %s", (_, annotations) => {
    const { readGh } = ghAnswering([[11, "cancelled", annotations]]);
    expect(endedAtTimeLimit(1, readGh)).toBe(false);
  });

  test("does not hide a failed read", () => {
    expect(() =>
      endedAtTimeLimit(1, () => {
        throw new Error("gh run view failed: HTTP 502");
      }),
    ).toThrow("HTTP 502");
  });
});

describe("redStreak", () => {
  test("counts the red runs since the newest success, whatever order gh lists them in", () => {
    const streak = redStreak([
      run(2, 2, "success"),
      run(5, 5, "failure"),
      run(3, 3, "failure"),
      run(4, 4, "timed_out"),
      run(1, 1, "failure"),
    ]);
    expect(streak).toEqual({
      count: 3,
      runIds: [5, 4, 3],
      since: "2026-10-03T04:50:00Z",
      lastGreen: "2026-10-02T04:50:00Z",
    });
  });

  test("counts a cancelled run that passed a time limit as red", () => {
    const streak = redStreak(
      [
        run(4, 4, "cancelled"),
        run(3, 3, "cancelled"),
        run(2, 2, "failure"),
        run(1, 1, "success"),
      ],
      (id) => id === 4,
    );
    expect(streak).toEqual({
      count: 2,
      runIds: [4, 2],
      since: "2026-10-02T04:50:00Z",
      lastGreen: "2026-10-01T04:50:00Z",
    });
  });

  test("asks about a cancelled run only when it is newer than the last success", () => {
    const asked = [];
    redStreak(
      [
        run(6, 6, "", "in_progress"),
        run(5, 5, "cancelled"),
        run(4, 4, "failure"),
        run(3, 3, "skipped"),
        run(2, 2, "success"),
        run(1, 1, "cancelled"),
      ],
      (id) => {
        asked.push(id);
        return false;
      },
    );
    expect(asked).toEqual([5]);
  });

  test("neither breaks nor extends a streak with a run someone cancelled or a skipped run", () => {
    const notTimeLimit = () => false;
    const streak = redStreak(
      [
        run(6, 6, "skipped"),
        run(5, 5, "failure"),
        run(4, 4, "cancelled"),
        run(3, 3, "failure"),
        run(2, 2, "success"),
        run(1, 1, "failure"),
      ],
      notTimeLimit,
    );
    expect(streak.count).toBe(2);
    expect(streak.runIds).toEqual([5, 3]);
    expect(streak.lastGreen).toBe("2026-10-02T04:50:00Z");
    expect(
      redStreak([run(2, 2, "cancelled"), run(1, 1, "skipped")], notTimeLimit),
    ).toEqual({
      count: 0,
      runIds: [],
      since: null,
      lastGreen: null,
    });
  });

  test("leaves a run still in progress out of the streak", () => {
    const streak = redStreak([
      run(3, 3, "", "in_progress"),
      run(2, 2, "failure"),
      run(1, 1, "success"),
    ]);
    expect(streak.count).toBe(1);
    expect(streak.runIds).toEqual([2]);
  });

  test("is empty when the newest completed run succeeded", () => {
    const streak = redStreak([run(2, 2, "success"), run(1, 1, "failure")]);
    expect(streak.count).toBe(0);
    expect(streak.lastGreen).toBe("2026-10-02T04:50:00Z");
  });
});

describe("workflowStreaks", () => {
  const STRESS = "nightly_core_stress.yaml";
  const NIGHTLY_JOBS = [
    "List the stress test files",
    "Stress (short files, packages/psi)",
    "Stress (packages/records/test/stress/recordPastStringCap.stress.test.ts)",
  ];
  const WEEKLY_JOBS = [
    "List the stress test files",
    "Stress (packages/psi/test/stress/psiRoundWalls.stress.test.ts)",
  ];
  const tierRun = (id, day, conclusion, jobNames) => ({
    ...run(id, day, conclusion),
    jobNames,
  });

  test("tallies a weekly tier red every Sunday apart from the green nightlies between", () => {
    const runs = [];
    for (let day = 1; day <= 28; day += 1) {
      runs.push(tierRun(100 + day, day, "success", NIGHTLY_JOBS));
      if (day % 7 === 4)
        runs.push(tierRun(200 + day, day, "failure", WEEKLY_JOBS));
    }
    runs.push(tierRun(1, 1, "success", WEEKLY_JOBS));
    const [nightly, weekly] = workflowStreaks(STRESS, runs);
    expect(nightly.name).toBe(`${STRESS} (nightly)`);
    expect(nightly.streak.count).toBe(0);
    expect(weekly.name).toBe(`${STRESS} (weekly)`);
    expect(weekly.streak.runIds).toEqual([225, 218, 211, 204]);
    expect(formatStreak(weekly.name, weekly.streak)).toContain(
      `${STRESS} (weekly): BLOCKING: red for more than ${BLOCKING_STREAK} scheduled runs`,
    );
  });

  test("counts a run that passed a time limit toward its own tier", () => {
    const [nightly, weekly] = workflowStreaks(
      STRESS,
      [
        tierRun(3, 3, "cancelled", WEEKLY_JOBS),
        tierRun(2, 2, "success", NIGHTLY_JOBS),
        tierRun(1, 1, "success", WEEKLY_JOBS),
      ],
      () => true,
    );
    expect(nightly.streak.count).toBe(0);
    expect(weekly.streak.runIds).toEqual([3]);
  });

  test("counts a run that started no tier job toward no tier", () => {
    const [nightly, weekly] = workflowStreaks(STRESS, [
      tierRun(3, 3, "failure", ["List the stress test files"]),
      tierRun(2, 2, "success", NIGHTLY_JOBS),
      tierRun(1, 1, "success", WEEKLY_JOBS),
    ]);
    expect(nightly.streak.count).toBe(0);
    expect(weekly.streak.count).toBe(0);
  });

  test("gives a workflow with one cron one streak under its own name", () => {
    const streaks = workflowStreaks("nightly.yaml", [run(1, 1, "failure")]);
    expect(streaks).toEqual([
      { name: "nightly.yaml", streak: redStreak([run(1, 1, "failure")]) },
    ]);
  });

  test("covers every workflow of this repository with more than one cron", () => {
    const multiCron = readWorkflows(ROOT)
      .filter(({ path, source }) => {
        const schedule = parseWorkflow(path, source)?.on?.schedule;
        return Array.isArray(schedule) && schedule.length > 1;
      })
      .map(({ path }) => path.split("/").at(-1));
    expect(multiCron.sort()).toEqual(Object.keys(TIERED_WORKFLOWS).sort());
  });

  test("matches the job names the stress workflow gives its tiers", () => {
    const source = readFileSync(
      join(ROOT, ".github/workflows", STRESS),
      "utf8",
    );
    expect(source).toContain("name: Stress (${{ matrix.job.name }})");
    const directory = "/stress";
    const listing = [...Object.keys(WEEKLY_MINUTES), ...GROUPED].map(
      (file) => ({ file: `${directory}/${file}` }),
    );
    const { tierOf } = TIERED_WORKFLOWS[STRESS];
    const jobNamesOf = (tier) =>
      listStressJobs(listing, directory, tier).map(
        (job) => `Stress (${job.name})`,
      );
    expect(tierOf(jobNamesOf("nightly"))).toBe("nightly");
    expect(tierOf(jobNamesOf("weekly"))).toBe("weekly");
  });

  test("reads the job names of the workflow copy on main", () => {
    const { tierOf } = TIERED_WORKFLOWS[STRESS];
    expect(
      tierOf([
        "Core PSI stress (short files)",
        "Core PSI stress (test/stress/recordPastStringCap.stress.test.ts)",
      ]),
    ).toBe("nightly");
    expect(
      tierOf(["Core PSI stress (test/stress/psiRoundWalls.stress.test.ts)"]),
    ).toBe("weekly");
  });
});

describe("formatStreak", () => {
  const streakOf = (count) =>
    redStreak([
      ...Array.from({ length: count }, (_, index) =>
        run(10 + index, 10 + index, "failure"),
      ),
      run(1, 1, "success"),
    ]);

  test(`calls a streak of ${BLOCKING_STREAK} red but not blocking`, () => {
    const line = formatStreak("nightly.yaml", streakOf(BLOCKING_STREAK));
    expect(line).toMatch(/^nightly\.yaml: red, 3 scheduled runs since /);
    expect(line).not.toContain("BLOCKING");
  });

  test(`calls a streak past ${BLOCKING_STREAK} blocking and names its runs`, () => {
    const line = formatStreak("nightly.yaml", streakOf(BLOCKING_STREAK + 1));
    expect(line).toContain(
      "BLOCKING: red for more than 3 scheduled runs, 4 scheduled runs since",
    );
    expect(line).toContain("(runs 13, 12, 11, 10)");
    expect(line).toContain("last green 2026-10-01T04:50:00Z");
  });

  test("calls a workflow whose last run succeeded green", () => {
    expect(formatStreak("nightly.yaml", streakOf(0))).toMatch(
      /^nightly\.yaml: green/,
    );
  });
});

describe("scheduledWorkflows", () => {
  test("names the workflows with a schedule trigger and no other", () => {
    const root = mkdtempSync(join(tmpdir(), "scheduled-run-streak-"));
    dirs.push(root);
    const workflows = join(root, ".github/workflows");
    mkdirSync(workflows, { recursive: true });
    writeFileSync(
      join(workflows, "nightly.yaml"),
      'on:\n  schedule:\n    - cron: "37 4 * * *"\n  workflow_dispatch:\njobs: {}\n',
    );
    writeFileSync(
      join(workflows, "gate.yaml"),
      "on:\n  pull_request:\njobs: {}\n",
    );
    writeFileSync(join(workflows, "push.yaml"), "on: push\njobs: {}\n");
    expect(scheduledWorkflows(root)).toEqual(["nightly.yaml"]);
  });
});

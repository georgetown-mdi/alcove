import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

import {
  GROUPED,
  NIGHTLY_MINUTES,
  WEEKLY_MINUTES,
  listStressJobs,
} from "./list-stress-jobs.mjs";

const SCRIPT = fileURLToPath(new URL("list-stress-jobs.mjs", import.meta.url));
const DIRECTORY = "/checkout";
const PSI = "packages/psi";
const RECORDS = "packages/records";
const WALLS_WITHIN = "test/stress/psiRoundWalls.stress.test.ts";
const WALLS = `${PSI}/${WALLS_WITHIN}`;
const SOLO_NIGHTLY = [
  `${RECORDS}/test/stress/canonicalLargeArray.stress.test.ts`,
  `${RECORDS}/test/stress/recordPastStringCap.stress.test.ts`,
];

/** The path of `file` within the package it is in. */
const within = (file) => file.split("/").slice(2).join("/");

/** A `vitest list --filesOnly --json` listing of the given relative paths. */
const listing = (relativePaths) =>
  relativePaths.map((path) => ({
    file: `${DIRECTORY}/${path}`,
    projectName: "stress",
  }));

const SAMPLE = listing([
  ...Object.keys(WEEKLY_MINUTES),
  ...GROUPED,
  ...SOLO_NIGHTLY,
]);

const nightlyJobs = [
  ...[PSI, "packages/standardization"].map((workspace) => ({
    name: `short files, ${workspace}`,
    workspace,
    files: GROUPED.filter((file) => file.startsWith(`${workspace}/`))
      .map(within)
      .join(" "),
    minutes: NIGHTLY_MINUTES,
  })),
  ...SOLO_NIGHTLY.map((file) => ({
    name: file,
    workspace: RECORDS,
    files: within(file),
    minutes: NIGHTLY_MINUTES,
  })),
];

const wallsJobs = [
  "createServerSetup",
  "createClientRequest",
  "processClientRequest",
  "computeAssociationTable",
].map((operation) => ({
  name: `${WALLS}, ${operation}`,
  workspace: PSI,
  files: WALLS_WITHIN,
  minutes: 310,
  wallsSizes: "4194304",
  wallsOperation: operation,
}));

const weeklyJobs = Object.entries(WEEKLY_MINUTES)
  .sort(([a], [b]) => a.localeCompare(b))
  .flatMap(([file, minutes]) =>
    file === WALLS
      ? wallsJobs
      : [{ name: file, workspace: PSI, files: within(file), minutes }],
  );

describe("listStressJobs", () => {
  test("the nightly tier groups the short files of each package and gives every other non-weekly file a job", () => {
    expect(listStressJobs(SAMPLE, DIRECTORY, "nightly")).toEqual(nightlyJobs);
  });

  test("the weekly tier lists only the named engine files, with their own limits", () => {
    expect(listStressJobs(SAMPLE, DIRECTORY, "weekly")).toEqual(weeklyJobs);
  });

  test("the walls file has a weekly job for each operation, at one round size", () => {
    const walls = listStressJobs(SAMPLE, DIRECTORY, "weekly").filter(
      (job) => job.files === WALLS_WITHIN,
    );
    expect(walls).toEqual(wallsJobs);
  });

  test("no job has a longer limit than a hosted runner allows", () => {
    for (const job of listStressJobs(SAMPLE, DIRECTORY, "all"))
      expect(job.minutes).toBeLessThanOrEqual(360);
  });

  test("the all tier is the nightly jobs then the weekly jobs", () => {
    expect(listStressJobs(SAMPLE, DIRECTORY, "all")).toEqual([
      ...nightlyJobs,
      ...weeklyJobs,
    ]);
  });

  test("a file added under a test/stress joins the nightly tier", () => {
    const added = "packages/exchange/test/stress/addedLater.stress.test.ts";
    const jobs = listStressJobs(
      [...SAMPLE, ...listing([added])],
      DIRECTORY,
      "nightly",
    );
    expect(jobs).toContainEqual({
      name: added,
      workspace: "packages/exchange",
      files: within(added),
      minutes: NIGHTLY_MINUTES,
    });
    expect(listStressJobs(SAMPLE, DIRECTORY, "weekly")).toEqual(
      listStressJobs([...SAMPLE, ...listing([added])], DIRECTORY, "weekly"),
    );
  });

  test("only the walls file is in more than one job, and no file is dropped", () => {
    const others = listStressJobs(SAMPLE, DIRECTORY, "all")
      .filter((job) => job.files !== WALLS_WITHIN)
      .flatMap((job) =>
        job.files.split(" ").map((file) => `${job.workspace}/${file}`),
      );
    expect([...others, WALLS].sort()).toEqual(
      SAMPLE.map((each) => each.file.slice(DIRECTORY.length + 1)).sort(),
    );
  });

  test("a named file the listing lacks is refused, naming it", () => {
    const withoutWalls = SAMPLE.filter((each) => !each.file.endsWith(WALLS));
    expect(() => listStressJobs(withoutWalls, DIRECTORY, "nightly")).toThrow(
      `the stress project lists no ${WALLS}`,
    );
  });

  test("a file outside packages/ is refused, naming it", () => {
    const outside = "apps/cli/test/stress/a.stress.test.ts";
    expect(() =>
      listStressJobs([...SAMPLE, ...listing([outside])], DIRECTORY, "nightly"),
    ).toThrow(`${outside} is in no package`);
  });

  test("an unknown tier is refused", () => {
    expect(() => listStressJobs(SAMPLE, DIRECTORY, "monthly")).toThrow(
      "no stress tier monthly",
    );
    expect(() => listStressJobs(SAMPLE, DIRECTORY, undefined)).toThrow(
      "no stress tier undefined",
    );
  });
});

describe("the command line", () => {
  const root = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
  const input = JSON.stringify(
    SAMPLE.map((each) => ({
      ...each,
      file: each.file.replace(DIRECTORY, root),
    })),
  );

  /** Runs the script from the repository root with the listing on stdin. */
  const run = (tier) =>
    spawnSync(process.execPath, [SCRIPT, tier], {
      cwd: root,
      input,
      encoding: "utf8",
    });

  test("prints the tier's jobs as one line of JSON, paths relative to the working directory", () => {
    const result = run("weekly");
    expect(result.status).toBe(0);
    expect(result.stdout.trimEnd().split("\n")).toHaveLength(1);
    expect(JSON.parse(result.stdout)).toEqual(weeklyJobs);
  });

  test("exits non-zero with the reason on stderr for an unknown tier", () => {
    const result = run("monthly");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("no stress tier monthly");
    expect(result.stdout).toBe("");
  });
});

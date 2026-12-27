import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  RUN_FIELDS,
  USAGE,
  VIEW_FIELDS,
  addToList,
  ciResult,
  parseArgs,
  poll,
  watch,
  withListed,
} from "./watch-prs.mjs";

const SCRIPT = fileURLToPath(new URL("./watch-prs.mjs", import.meta.url));
const SLEEP_POLL_HOOK = fileURLToPath(
  new URL("../hooks/block-sleep-poll.mjs", import.meta.url),
);

const HEAD = "a".repeat(40);
const NEW_HEAD = "b".repeat(40);
const MERGE = "c".repeat(40);

const directories = [];
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function statePath() {
  const directory = mkdtempSync(join(tmpdir(), "watch-prs-"));
  directories.push(directory);
  return join(directory, "watch-prs.reported");
}

const pr = (label) => parseArgs([label]).prs[0];
const parent = (label) => parseArgs(["--parent", label]).prs[0];

function checkRun(name, status, conclusion = null) {
  return { __typename: "CheckRun", name, status, conclusion };
}

function view(overrides = {}) {
  return {
    state: "OPEN",
    isDraft: true,
    mergeable: "MERGEABLE",
    headRefOid: HEAD,
    mergeCommit: null,
    statusCheckRollup: [checkRun("lint", "IN_PROGRESS")],
    url: "https://github.com/georgetown-mdi/alcove/pull/12",
    ...overrides,
  };
}

// A workflow run as `gh api` lists it, hand-started unless a rollup names it.
function workflowRun(overrides = {}) {
  return {
    id: 100,
    workflow_id: 1,
    event: "workflow_dispatch",
    name: "Nightly Platform Tests",
    status: "completed",
    conclusion: "success",
    run_attempt: 1,
    created_at: "2026-11-10T10:00:00Z",
    ...overrides,
  };
}

const MERGED = { state: "MERGED", mergeCommit: { oid: MERGE } };
const GREEN = [checkRun("unit", "COMPLETED", "SUCCESS")];

// Answers a view from the fixture named by the PR's label.
function viewFrom(fixtures) {
  return ({ number, repo }) => {
    const fixture = fixtures[repo ? `${repo}#${number}` : String(number)];
    if (fixture instanceof Error) throw fixture;
    return fixture;
  };
}

// Polls once with each PR label shown as the fixture names it, and the flags
// `flags` gives them.
function pollWith(path, fixtures, workflowRuns = () => [], options = {}) {
  const { flags = [], ...rest } = options;
  const warnings = [];
  const { lines } = poll({
    prs: parseArgs([...Object.keys(fixtures), ...flags]).prs,
    statePath: path,
    view: viewFrom(fixtures),
    workflowRuns,
    warn: (text) => warnings.push(text),
    ...rest,
  });
  return { lines, warnings };
}

const asParents = (...labels) => labels.flatMap((label) => ["--parent", label]);

// Captured by `gh pr view` during a real `gh run rerun --failed`; trimmed.
const RERUN_PENDING_ROLLUP = [
  {
    __typename: "CheckRun",
    workflowName: "PR Checklist",
    name: "PR Checklist",
    status: "COMPLETED",
    conclusion: "SKIPPED",
    startedAt: "2026-12-11T10:39:48Z",
    completedAt: "2026-12-11T10:39:47Z",
  },
  {
    __typename: "CheckRun",
    workflowName: "CodeQL",
    name: "Analyze (JavaScript/TypeScript)",
    status: "COMPLETED",
    conclusion: "SUCCESS",
    startedAt: "2026-12-11T10:39:49Z",
    completedAt: "2026-12-11T10:41:05Z",
  },
  {
    __typename: "CheckRun",
    workflowName: "Image Smoke",
    name: "Build and smoke the default image",
    status: "COMPLETED",
    conclusion: "SUCCESS",
    startedAt: "2026-12-11T10:39:49Z",
    completedAt: "2026-12-11T10:43:30Z",
  },
  {
    __typename: "CheckRun",
    workflowName: "Static Checks",
    name: "Typecheck, Lint, Format",
    status: "COMPLETED",
    conclusion: "SUCCESS",
    startedAt: "2026-12-11T10:39:49Z",
    completedAt: "2026-12-11T10:42:03Z",
  },
  {
    __typename: "CheckRun",
    workflowName: "Image Smoke",
    name: "Build and smoke the fips image",
    status: "IN_PROGRESS",
    conclusion: "",
    startedAt: "2026-12-11T11:01:02Z",
    completedAt: "0001-01-01T00:00:00Z",
  },
  {
    __typename: "CheckRun",
    workflowName: "Image Smoke",
    name: "Build and smoke the SFTP relay image",
    status: "COMPLETED",
    conclusion: "SUCCESS",
    startedAt: "2026-12-11T10:39:49Z",
    completedAt: "2026-12-11T10:41:19Z",
  },
  {
    __typename: "CheckRun",
    workflowName: "Static Checks",
    name: "Guards, Scripts, Audit",
    status: "COMPLETED",
    conclusion: "SUCCESS",
    startedAt: "2026-12-11T10:39:49Z",
    completedAt: "2026-12-11T10:44:50Z",
  },
  {
    __typename: "CheckRun",
    workflowName: "Image Smoke",
    name: "Assert and scan the published image",
    status: "COMPLETED",
    conclusion: "SKIPPED",
    startedAt: "2026-12-11T11:01:00Z",
    completedAt: "2026-12-11T10:39:47Z",
  },
  {
    __typename: "CheckRun",
    workflowName: "Image Smoke",
    name: "Scan the published SFTP relay image",
    status: "COMPLETED",
    conclusion: "SKIPPED",
    startedAt: "2026-12-11T11:01:00Z",
    completedAt: "2026-12-11T10:39:47Z",
  },
  {
    __typename: "CheckRun",
    workflowName: "",
    name: "CodeQL",
    status: "COMPLETED",
    conclusion: "SUCCESS",
    startedAt: "2026-12-11T10:40:57Z",
    completedAt: "2026-12-11T10:40:59Z",
  },
  {
    __typename: "CheckRun",
    workflowName: "",
    name: "Trivy",
    status: "COMPLETED",
    conclusion: "SUCCESS",
    startedAt: "2026-12-11T10:42:55Z",
    completedAt: "2026-12-11T10:42:58Z",
  },
];
const RERUN_PENDING_HEAD = "3ee9145adbbd09852257d923867de64dc20f043b";

describe("events", () => {
  it("reports ci-green when every check on the head completed and none failed", () => {
    const { lines } = pollWith(statePath(), {
      12: view({
        statusCheckRollup: [
          checkRun("lint", "COMPLETED", "SUCCESS"),
          checkRun("docs", "COMPLETED", "SKIPPED"),
          checkRun("notes", "COMPLETED", "NEUTRAL"),
          { __typename: "StatusContext", context: "ext", state: "SUCCESS" },
        ],
      }),
    });
    expect(lines).toEqual([`ci-green 12 ${HEAD}`]);
  });

  it("reports ci-red with each failed check name once", () => {
    const { lines } = pollWith(statePath(), {
      12: view({
        statusCheckRollup: [
          checkRun("unit", "COMPLETED", "FAILURE"),
          checkRun("lint", "COMPLETED", "SUCCESS"),
          checkRun("e2e", "COMPLETED", "CANCELLED"),
          checkRun("unit", "COMPLETED", "TIMED_OUT"),
          { __typename: "StatusContext", context: "ext", state: "ERROR" },
        ],
      }),
    });
    expect(lines).toEqual([`ci-red 12 ${HEAD} e2e, ext, unit`]);
  });

  it("counts only the latest run of each check name", () => {
    const path = statePath();
    const run = (conclusion, completedAt) => ({
      ...checkRun("PR Checklist", "COMPLETED", conclusion),
      workflowName: "PR Checklist",
      completedAt,
    });
    const failedThenPassed = [
      run("SUCCESS", "2026-11-10T10:20:00Z"),
      run("FAILURE", "2026-11-10T10:00:00Z"),
    ];
    expect(
      pollWith(path, { 12: view({ statusCheckRollup: failedThenPassed }) })
        .lines,
    ).toEqual([`ci-green 12 ${HEAD}`]);
    expect(
      pollWith(path, {
        12: view({
          statusCheckRollup: [
            ...failedThenPassed,
            run("FAILURE", "2026-11-10T10:40:00Z"),
          ],
        }),
      }).lines,
    ).toEqual([`ci-red 12 ${HEAD} PR Checklist`]);
    expect(
      pollWith(path, {
        12: view({
          statusCheckRollup: [
            ...failedThenPassed,
            run("FAILURE", "2026-11-10T10:40:00Z"),
            run("SUCCESS", "2026-11-10T11:00:00Z"),
          ],
        }),
      }).lines,
    ).toEqual([`ci-green 12 ${HEAD}`]);
  });

  it("keeps same-named jobs of two workflows apart", () => {
    const changes = (workflowName, conclusion, completedAt) => ({
      ...checkRun("changes", "COMPLETED", conclusion),
      workflowName,
      completedAt,
    });
    const { lines } = pollWith(statePath(), {
      12: view({
        statusCheckRollup: [
          changes("Build", "FAILURE", "2026-11-10T10:00:00Z"),
          changes("Test", "SUCCESS", "2026-11-10T10:20:00Z"),
        ],
      }),
    });
    expect(lines).toEqual([`ci-red 12 ${HEAD} changes`]);
  });

  it("reports a conflict, and a parent's merge and close", () => {
    const { lines } = pollWith(
      statePath(),
      {
        12: view({ mergeable: "CONFLICTING" }),
        13: view(MERGED),
        14: view({ state: "CLOSED" }),
      },
      undefined,
      { flags: asParents("13", "14") },
    );
    expect(lines).toEqual(["conflict 12", `merged 13 ${MERGE}`, "closed 14"]);
  });

  it("names a fork PR as given and reads it from its own repository", () => {
    const seen = [];
    const { lines } = poll({
      prs: [parent("some-org/some-fork#7")],
      statePath: statePath(),
      view: (target) => {
        seen.push(target);
        return view({
          state: "MERGED",
          mergeCommit: { oid: MERGE },
          url: "https://github.com/some-org/some-fork/pull/7",
        });
      },
      warn: () => {},
    });
    expect(seen).toEqual([
      {
        label: "some-org/some-fork#7",
        repo: "some-org/some-fork",
        number: 7,
        parent: true,
      },
    ]);
    expect(lines).toEqual([`merged some-org/some-fork#7 ${MERGE}`]);
  });

  it("reports nothing while no check is registered", () => {
    expect(ciResult([])).toEqual({ result: "pending" });
    expect(ciResult(null)).toEqual({ result: "pending" });
  });

  it("holds ci-green while a rerun job is in progress", () => {
    expect(ciResult(RERUN_PENDING_ROLLUP)).toEqual({ result: "pending" });
    const { lines } = pollWith(statePath(), {
      12: view({
        headRefOid: RERUN_PENDING_HEAD,
        statusCheckRollup: RERUN_PENDING_ROLLUP,
      }),
    });
    expect(lines).toEqual([]);
  });

  it("holds ci-green while a workflow run on the head is unfinished", () => {
    // Just after `gh run rerun`, the rollup lists none of the rerun
    // workflow's checks while its run is queued.
    const rerunRequested = RERUN_PENDING_ROLLUP.filter(
      (check) => check.workflowName !== "Image Smoke",
    );
    expect(ciResult(rerunRequested).result).toBe("green");
    const path = statePath();
    const fixture = {
      12: view({
        headRefOid: RERUN_PENDING_HEAD,
        statusCheckRollup: rerunRequested,
      }),
    };
    const asked = [];
    expect(
      pollWith(path, fixture, (target) => {
        asked.push(target);
        return [workflowRun({ status: "queued", conclusion: null })];
      }).lines,
    ).toEqual([]);
    expect(asked).toEqual([
      { repo: "georgetown-mdi/alcove", sha: RERUN_PENDING_HEAD },
    ]);
    expect(pollWith(path, fixture).lines).toEqual([
      `ci-green 12 ${RERUN_PENDING_HEAD}`,
    ]);
  });

  it("does not read the workflow runs unless the checks are green", () => {
    const workflowRuns = () => {
      throw new Error("read the workflow runs");
    };
    const { lines, warnings } = pollWith(
      statePath(),
      {
        12: view({
          statusCheckRollup: [checkRun("unit", "COMPLETED", "FAILURE")],
        }),
        13: view(),
      },
      workflowRuns,
    );
    expect(lines).toEqual([`ci-red 12 ${HEAD} unit`]);
    expect(warnings).toEqual([]);
  });

  it("holds only ci-green for the poll when its workflow runs cannot be read", () => {
    const path = statePath();
    const fixture = {
      12: view({
        mergeable: "CONFLICTING",
        statusCheckRollup: [checkRun("unit", "COMPLETED", "SUCCESS")],
      }),
    };
    const failing = () => {
      throw new Error("HTTP 502");
    };
    const first = pollWith(path, fixture, failing);
    expect(first.lines).toEqual(["conflict 12"]);
    expect(first.warnings).toEqual([
      "watch-prs: could not read the workflow runs of 12 (HTTP 502); holding its ci-green until the next poll.\n",
    ]);
    expect(readFileSync(path, "utf8")).toBe(
      `georgetown-mdi/alcove#12 conflict ${HEAD}\n`,
    );
    expect(pollWith(path, fixture).lines).toEqual([`ci-green 12 ${HEAD}`]);
  });

  it("does not read the workflow runs once its ci-green is recorded", () => {
    const path = statePath();
    const fixture = {
      12: view({
        statusCheckRollup: [checkRun("unit", "COMPLETED", "SUCCESS")],
      }),
    };
    let reads = 0;
    const counting = () => {
      reads += 1;
      return [];
    };
    expect(pollWith(path, fixture, counting).lines).toEqual([
      `ci-green 12 ${HEAD}`,
    ]);
    expect(reads).toBe(1);
    expect(pollWith(path, fixture, counting).lines).toEqual([]);
    expect(reads).toBe(1);
  });
});

describe("reported events", () => {
  it("does not report an event again after a re-arm", () => {
    const path = statePath();
    const merged = { 13: view(MERGED) };
    const flags = { flags: asParents("13") };
    expect(pollWith(path, merged, undefined, flags).lines).toEqual([
      `merged 13 ${MERGE}`,
    ]);
    expect(pollWith(path, merged, undefined, flags).lines).toEqual([]);
    expect(readFileSync(path, "utf8")).toBe(
      `georgetown-mdi/alcove#13 merged ${MERGE}\n`,
    );
  });

  it("reports CI again for a new head", () => {
    const path = statePath();
    const red = [checkRun("unit", "COMPLETED", "FAILURE")];
    const green = [checkRun("unit", "COMPLETED", "SUCCESS")];
    expect(
      pollWith(path, { 12: view({ statusCheckRollup: red }) }).lines,
    ).toEqual([`ci-red 12 ${HEAD} unit`]);
    expect(
      pollWith(path, { 12: view({ statusCheckRollup: red }) }).lines,
    ).toEqual([]);
    expect(
      pollWith(path, {
        12: view({ headRefOid: NEW_HEAD, statusCheckRollup: green }),
      }).lines,
    ).toEqual([`ci-green 12 ${NEW_HEAD}`]);
  });

  it("reports a rerun that finished red between two polls", () => {
    const path = statePath();
    const redAt = (completedAt) =>
      view({
        statusCheckRollup: [
          { ...checkRun("unit", "COMPLETED", "FAILURE"), completedAt },
          {
            ...checkRun("lint", "COMPLETED", "SUCCESS"),
            completedAt: "2026-11-10T10:00:00Z",
          },
        ],
      });
    const first = redAt("2026-11-10T10:05:00Z");
    expect(pollWith(path, { 12: first }).lines).toEqual([
      `ci-red 12 ${HEAD} unit`,
    ]);
    expect(pollWith(path, { 12: first }).lines).toEqual([]);
    expect(pollWith(path, { 12: redAt("2026-11-10T10:30:00Z") }).lines).toEqual(
      [`ci-red 12 ${HEAD} unit`],
    );
  });

  it("keeps the keys of a watch that wrote while another poll ran", () => {
    const path = statePath();
    writeFileSync(path, `georgetown-mdi/alcove#12 conflict ${HEAD}\n`);
    let inner;
    const outer = poll({
      prs: [parent("12")],
      statePath: path,
      view: () => {
        inner = pollWith(path, { 13: view(MERGED) }, undefined, {
          flags: asParents("13"),
        });
        return view({ state: "CLOSED" });
      },
      warn: () => {},
    });
    expect(inner.lines).toEqual([`merged 13 ${MERGE}`]);
    expect(outer.lines).toEqual(["closed 12"]);
    expect(readFileSync(path, "utf8")).toBe(
      [
        `georgetown-mdi/alcove#12 conflict ${HEAD}`,
        `georgetown-mdi/alcove#13 merged ${MERGE}`,
        `georgetown-mdi/alcove#12 closed ${HEAD}`,
        "",
      ].join("\n"),
    );
  });

  it("deletes only its own removals when another watch wrote meanwhile", () => {
    const path = statePath();
    writeFileSync(path, `georgetown-mdi/alcove#12 conflict ${HEAD}\n`);
    const outer = poll({
      prs: [pr("12")],
      statePath: path,
      view: () => {
        pollWith(path, { 13: view(MERGED) });
        return view();
      },
      warn: () => {},
    });
    expect(outer.lines).toEqual([]);
    expect(readFileSync(path, "utf8")).toBe(
      `georgetown-mdi/alcove#13 merged ${MERGE}\n`,
    );
  });

  it("reports a conflict again only after the PR was seen mergeable", () => {
    const path = statePath();
    const conflicting = view({ mergeable: "CONFLICTING" });
    expect(pollWith(path, { 12: conflicting }).lines).toEqual(["conflict 12"]);
    expect(
      pollWith(path, { 12: { ...conflicting, headRefOid: NEW_HEAD } }).lines,
    ).toEqual([]);
    expect(
      pollWith(path, { 12: view({ mergeable: "UNKNOWN" }) }).lines,
    ).toEqual([]);
    expect(pollWith(path, { 12: conflicting }).lines).toEqual([]);
    expect(pollWith(path, { 12: view() }).lines).toEqual([]);
    expect(pollWith(path, { 12: conflicting }).lines).toEqual(["conflict 12"]);
  });
});

describe("watch", () => {
  it("holds ci-green back while a late-registered check is pending", async () => {
    const rollups = [
      [
        checkRun("lint", "COMPLETED", "SUCCESS"),
        checkRun("unit", "IN_PROGRESS"),
      ],
      [
        checkRun("lint", "COMPLETED", "SUCCESS"),
        checkRun("unit", "COMPLETED", "SUCCESS"),
        checkRun("docs", "QUEUED"),
      ],
      [
        checkRun("lint", "COMPLETED", "SUCCESS"),
        checkRun("unit", "COMPLETED", "SUCCESS"),
        { __typename: "StatusContext", context: "ext", state: "PENDING" },
      ],
      [
        checkRun("lint", "COMPLETED", "SUCCESS"),
        checkRun("unit", "COMPLETED", "SUCCESS"),
        checkRun("docs", "COMPLETED", "SUCCESS"),
        { __typename: "StatusContext", context: "ext", state: "SUCCESS" },
      ],
    ];
    let polls = 0;
    const sleeps = [];
    const lines = await watch({
      prs: [pr("12")],
      statePath: statePath(),
      intervalSeconds: 5,
      view: () => view({ statusCheckRollup: rollups[polls++] }),
      workflowRuns: () => [],
      sleep: async (ms) => sleeps.push(ms),
    });
    expect(lines).toEqual([`ci-green 12 ${HEAD}`]);
    expect(polls).toBe(4);
    expect(sleeps).toEqual([5000, 5000, 5000]);
  });

  it("goes on past a gh failure for one PR", async () => {
    const warnings = [];
    let polls = 0;
    const lines = await watch({
      prs: [pr("12"), parent("13")],
      statePath: statePath(),
      view: ({ number }) => {
        if (number === 12) throw new Error("HTTP 502\nmore detail");
        polls += 1;
        return polls < 2 ? view() : view(MERGED);
      },
      warn: (text) => warnings.push(text),
      sleep: async () => {},
    });
    expect(lines).toEqual([`merged 13 ${MERGE}`]);
    expect(warnings).toEqual([
      "watch-prs: could not read 12 (HTTP 502); trying again next poll.\n",
      "watch-prs: could not read 12 (HTTP 502); trying again next poll.\n",
    ]);
  });

  it("keeps polling while nothing new happens", async () => {
    const path = statePath();
    writeFileSync(path, `georgetown-mdi/alcove#13 merged ${MERGE}\n`);
    const lines = await watch({
      prs: [pr("13")],
      statePath: path,
      view: () => view({ state: "MERGED", mergeCommit: { oid: MERGE } }),
      sleep: async () => {},
      polls: 3,
    });
    expect(lines).toBeNull();
  });
});

describe("a job waiting on a deployment approval", () => {
  const RUN =
    "https://github.com/georgetown-mdi/alcove/actions/runs/51280912595";
  const JOB = "plan / plan infra/relay-cloud";
  const LINE = `approval-waiting 12 ${HEAD} ${RUN} ${JOB}`;

  // The shape `gh pr view` printed for a job held by its environment.
  const waiting = (job = "158408078989") => ({
    __typename: "CheckRun",
    workflowName: "Relay Infrastructure",
    name: JOB,
    status: "WAITING",
    conclusion: "",
    startedAt: "2026-12-23T07:55:53Z",
    completedAt: "0001-01-01T00:00:00Z",
    detailsUrl: `${RUN}/job/${job}`,
  });
  const rollup = (...checks) => view({ statusCheckRollup: checks });
  const running = checkRun("unit", "IN_PROGRESS", "");

  it("exits at the first poll while other checks run, and not again on a re-arm", async () => {
    const path = statePath();
    const arm = () =>
      watch({
        prs: [pr("12")],
        statePath: path,
        view: viewFrom({ 12: rollup(running, waiting()) }),
        workflowRuns: () => [
          workflowRun({ status: "waiting", conclusion: null }),
        ],
        sleep: async () => {},
        polls: 3,
      });
    expect(await arm()).toEqual([LINE]);
    expect(await arm()).toBeNull();
    expect(readFileSync(path, "utf8")).toBe(
      `georgetown-mdi/alcove#12 approval-waiting ${HEAD} 158408078989\n`,
    );
  });

  it("reports no ci-green while the job waits, and it once the job passes", () => {
    const path = statePath();
    const poll = (...checks) =>
      pollWith(path, { 12: rollup(...GREEN, ...checks) }).lines;
    expect(poll(waiting())).toEqual([LINE]);
    expect(poll(waiting())).toEqual([]);
    expect(poll(checkRun(JOB, "COMPLETED", "SUCCESS"))).toEqual([
      `ci-green 12 ${HEAD}`,
    ]);
  });

  it("reports a job that waits again under a new job id", () => {
    const path = statePath();
    const poll = (check) => pollWith(path, { 12: rollup(check) }).lines;
    expect(poll(waiting("1"))).toEqual([LINE]);
    expect(poll(waiting("2"))).toEqual([LINE]);
  });

  it("reports it on a PR already marked ready", () => {
    const ready = view({ isDraft: false, statusCheckRollup: [waiting()] });
    expect(pollWith(statePath(), { 12: ready }).lines).toEqual([LINE]);
  });

  it("marks a --mark-ready PR ready once the approval is given and all is green", () => {
    const path = statePath();
    const marked = [];
    const poll = (check) =>
      pollWith(path, { 12: rollup(...GREEN, check) }, undefined, {
        flags: ["--mark-ready", `12@${HEAD}`],
        readiness: () => ({ head: HEAD, isDraft: true, findings: [] }),
        markReady: (target) => marked.push(target.label),
      }).lines;
    expect(poll(waiting())).toEqual([LINE]);
    expect(poll(checkRun(JOB, "IN_PROGRESS", ""))).toEqual([]);
    expect(marked).toEqual([]);
    expect(poll(checkRun(JOB, "COMPLETED", "SUCCESS"))).toEqual([]);
    expect(marked).toEqual(["12"]);
  });
});

describe("a PR already marked ready", () => {
  it("reports no ci-green and reads no workflow runs", () => {
    const workflowRuns = () => {
      throw new Error("read the workflow runs");
    };
    const { lines, warnings } = pollWith(
      statePath(),
      { 12: view({ isDraft: false, statusCheckRollup: GREEN }) },
      workflowRuns,
    );
    expect(lines).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it("still reports its ci-red", () => {
    const { lines } = pollWith(statePath(), {
      12: view({
        isDraft: false,
        statusCheckRollup: [checkRun("unit", "COMPLETED", "FAILURE")],
      }),
    });
    expect(lines).toEqual([`ci-red 12 ${HEAD} unit`]);
  });
});

describe("merges and closes", () => {
  function watchWith(fixtures, flags, path = statePath()) {
    const logPath = join(path, "..", "logged");
    return {
      logPath,
      run: (polls) =>
        watch({
          prs: parseArgs([...Object.keys(fixtures), ...flags]).prs,
          statePath: path,
          logPath,
          view: viewFrom(fixtures),
          workflowRuns: () => [],
          warn: () => {},
          sleep: async () => {},
          polls,
        }),
    };
  }

  it("exits on a parent's merge", async () => {
    const { run } = watchWith({ 12: view(), 13: view(MERGED) }, [
      "--parent",
      "13",
    ]);
    expect(await run(1)).toEqual([`merged 13 ${MERGE}`]);
  });

  it("logs another PR's merge and close without exiting, and prints them with the next exit", async () => {
    const fixtures = {
      12: view(),
      13: view(MERGED),
      14: view({ state: "CLOSED" }),
    };
    const { run, logPath } = watchWith(fixtures, []);
    expect(await run(3)).toBeNull();
    expect(readFileSync(logPath, "utf8")).toBe(
      `merged 13 ${MERGE}\nclosed 14\n`,
    );
    fixtures[12] = view({ mergeable: "CONFLICTING" });
    expect(await run(1)).toEqual([
      "conflict 12",
      `merged 13 ${MERGE}`,
      "closed 14",
    ]);
    expect(await run(1)).toBeNull();
    expect(existsSync(logPath)).toBe(false);
  });

  it("exits on a conflict of a PR that is not a parent", async () => {
    const { run } = watchWith(
      { 12: view({ mergeable: "CONFLICTING" }), 13: view() },
      ["--parent", "13"],
    );
    expect(await run(1)).toEqual(["conflict 12"]);
  });

  it("goes on past the merge of the last PR left, and reads it no more", async () => {
    const path = statePath();
    let reads = 0;
    const lines = await watch({
      prs: [pr("13")],
      statePath: path,
      view: () => {
        reads += 1;
        return view(MERGED);
      },
      warn: () => {},
      sleep: async () => {},
      polls: 3,
    });
    expect(lines).toBeNull();
    expect(reads).toBe(1);
    expect(readFileSync(join(path, "..", "watch-prs.logged"), "utf8")).toBe(
      `merged 13 ${MERGE}\n`,
    );
  });
});

describe("--list", () => {
  // Watches the PRs of a list file, calling `between[n]` after poll n + 1.
  function listed(fixtures, between, options = {}) {
    const path = statePath();
    const listPath = join(path, "..", "session.prs");
    const add = (...argv) => addToList(listPath, parseArgs(argv).prs);
    let slept = 0;
    return {
      listPath,
      add,
      run: () =>
        watch({
          prs: [],
          listPath,
          statePath: path,
          view: viewFrom(fixtures),
          workflowRuns: () => [],
          warn: () => {},
          sleep: async () => between[slept++]?.(),
          polls: between.length + 1,
          ...options,
        }),
    };
  }

  it("takes in a PR added while the watch runs", async () => {
    const fixtures = { 12: view(), 13: view({ mergeable: "CONFLICTING" }) };
    const { run, add } = listed(fixtures, [() => {}, () => add("13")]);
    add("12");
    expect(await run()).toEqual(["conflict 13"]);
  });

  it("takes in a PR added after every other one merged", async () => {
    const fixtures = {
      12: view(MERGED),
      13: view({ statusCheckRollup: GREEN }),
    };
    const { run, add } = listed(fixtures, [() => {}, () => add("13")]);
    add("12");
    expect(await run()).toEqual([`ci-green 13 ${HEAD}`, `merged 12 ${MERGE}`]);
  });

  it("takes in --mark-ready while the watch runs", async () => {
    const marked = [];
    const { run, add } = listed(
      { 12: view({ statusCheckRollup: GREEN }), 14: view() },
      [() => add("--mark-ready", `12@${HEAD}`), () => {}],
      {
        readiness: () => ({ head: HEAD, isDraft: true, findings: [] }),
        markReady: (target) => marked.push(target.label),
      },
    );
    add("14");
    expect(await run()).toBeNull();
    expect(marked).toEqual(["12"]);
  });

  it("wakes on the merge of a PR named a parent while the watch runs", async () => {
    const fixtures = { 12: view() };
    const { run, add } = listed(fixtures, [
      () => add("--parent", "12"),
      () => {
        fixtures[12] = view(MERGED);
      },
    ]);
    add("12");
    expect(await run()).toEqual([`merged 12 ${MERGE}`]);
  });

  it("wakes once on a merge logged before its PR was named a parent", async () => {
    const { run, add } = listed({ 12: view(MERGED) }, [
      () => {},
      () => add("--parent", "12"),
    ]);
    add("12");
    expect(await run()).toEqual([`merged 12 ${MERGE}`]);
    expect(await run()).toBeNull();
  });

  it("adds the file's flags to the command line's PRs, the file's sha last", () => {
    const { listPath, add } = listed({}, []);
    add("12", "--parent", "o/r#7", "--mark-ready", `12@${NEW_HEAD}`);
    expect(readFileSync(listPath, "utf8")).toBe(
      `12\n--mark-ready 12@${NEW_HEAD}\no/r#7\n--parent o/r#7\n`,
    );
    expect(
      withListed(parseArgs(["--mark-ready", `12@${HEAD}`]).prs, listPath),
    ).toEqual([
      { label: "12", repo: undefined, number: 12, readyAt: NEW_HEAD },
      { label: "o/r#7", repo: "o/r", number: 7, parent: true },
    ]);
  });

  it("starts a new line after a hand-written last line without one", () => {
    const { listPath, add } = listed({}, []);
    writeFileSync(listPath, "12");
    add("13");
    expect(withListed([], listPath).map((each) => each.label)).toEqual([
      "12",
      "13",
    ]);
  });

  it.each(["#12", "--interval 5", "12 13", "--parent", "--help"])(
    "throws on the line '%s', which names no PR",
    (line) => {
      const { listPath } = listed({}, []);
      writeFileSync(listPath, `12\n${line}\n`);
      expect(() => withListed([], listPath)).toThrow(
        `cannot read '${line}' in the list`,
      );
    },
  );
});

describe("--mark-ready", () => {
  const green = (overrides = {}) =>
    view({ statusCheckRollup: GREEN, ...overrides });

  function armed(fixture, { findings = [], freshHead = HEAD, ready } = {}) {
    const asked = [];
    const marked = [];
    const result = pollWith(statePath(), { 12: fixture }, undefined, {
      flags: ["--mark-ready", `12@${HEAD.slice(0, 9)}`],
      readiness: (target) => {
        asked.push(target.label);
        return { head: freshHead, isDraft: true, findings };
      },
      markReady:
        ready ??
        ((target) => {
          marked.push(target.label);
        }),
    });
    return { ...result, asked, marked };
  }

  it("marks a green draft ready when every check passes, and does not wake", () => {
    const path = statePath();
    const marked = [];
    const options = {
      flags: ["--mark-ready", `12@${HEAD}`],
      readiness: () => ({ head: HEAD, isDraft: true, findings: [] }),
      markReady: (target) => marked.push(target.label),
    };
    const first = pollWith(path, { 12: green() }, undefined, options);
    expect(first.lines).toEqual([]);
    expect(marked).toEqual(["12"]);
    expect(first.warnings).toEqual([
      `watch-prs: marked 12 ready at ${HEAD}.\n`,
    ]);
    expect(readFileSync(path, "utf8")).toMatch(
      new RegExp(`^georgetown-mdi/alcove#12 mark-ready ${HEAD} \\w+\n$`),
    );
    expect(pollWith(path, { 12: green() }, undefined, options).lines).toEqual(
      [],
    );
    expect(marked).toEqual(["12"]);
  });

  it("wakes with ready-refused, not marking it, when a check fails", () => {
    const result = armed(green(), {
      findings: [
        "PR checklist: the body fails.\n    detail",
        "Squash comment: none posted.",
      ],
    });
    expect(result.lines).toEqual([
      `ready-refused 12 ${HEAD} PR checklist, Squash comment`,
    ]);
    expect(result.marked).toEqual([]);
    expect(result.warnings).toEqual([
      `watch-prs: 12 was not marked ready at ${HEAD}:\n` +
        "- PR checklist: the body fails.\n    detail\n" +
        "- Squash comment: none posted.\n",
    ]);
  });

  // Polls one state file once per answer, each re-arm reading the PR afresh
  // as `answer` gives it while CI stays as it was.
  function rearmed(...answers) {
    const path = statePath();
    const marked = [];
    let reads = 0;
    const polls = answers.map((answer) =>
      pollWith(path, { 12: green() }, undefined, {
        flags: ["--mark-ready", `12@${HEAD}`],
        readiness: () => {
          reads += 1;
          return { head: HEAD, isDraft: true, ciPending: false, ...answer };
        },
        markReady: (target) => marked.push(target.label),
      }),
    );
    return { path, polls, marked, reads };
  }

  const SQUASH = "Squash comment: none posted.";
  const PENDING = "CI: 1 pending (docs) on head aaaaaaaaa.";

  it("marks it ready on a re-arm once the refusal's cause is fixed, with no CI change", () => {
    const { polls, marked } = rearmed({ findings: [SQUASH] }, { findings: [] });
    expect(polls[0].lines).toEqual([`ready-refused 12 ${HEAD} Squash comment`]);
    expect(polls[1].lines).toEqual([]);
    expect(marked).toEqual(["12"]);
  });

  it("does not wake again on a re-arm while the same refusal stands", () => {
    const { path, polls, marked, reads } = rearmed(
      { findings: [SQUASH] },
      { findings: [SQUASH] },
    );
    expect(polls[0].lines).toEqual([`ready-refused 12 ${HEAD} Squash comment`]);
    expect(polls[1].lines).toEqual([]);
    expect(reads).toBe(2);
    expect(marked).toEqual([]);
    expect(readFileSync(path, "utf8")).toMatch(
      new RegExp(`^georgetown-mdi/alcove#12 ready-refused ${HEAD} \\w+\n$`),
    );
  });

  it("holds while the second read finds CI pending, then marks it ready on green", () => {
    const { path, polls, marked } = rearmed(
      { findings: [PENDING], ciPending: true },
      { findings: [] },
    );
    expect(polls[0].lines).toEqual([]);
    expect(polls[0].warnings[0]).toContain("still pending");
    expect(polls[1].lines).toEqual([]);
    expect(marked).toEqual(["12"]);
    expect(readFileSync(path, "utf8")).toMatch(
      new RegExp(`^georgetown-mdi/alcove#12 mark-ready ${HEAD} \\w+\n$`),
    );
  });

  it("refuses on a finding beside a pending CI, and not again once CI settles", () => {
    const { polls, marked } = rearmed(
      { findings: [PENDING, SQUASH], ciPending: true },
      { findings: [SQUASH] },
    );
    expect(polls[0].lines).toEqual([
      `ready-refused 12 ${HEAD} CI, Squash comment`,
    ]);
    expect(polls[1].lines).toEqual([]);
    expect(marked).toEqual([]);
  });

  it("wakes with ready-refused when gh pr ready fails", () => {
    const result = armed(green(), {
      ready: () => {
        throw new Error("HTTP 403\nmore");
      },
    });
    expect(result.lines).toEqual([`ready-refused 12 ${HEAD} gh pr ready`]);
  });

  it("reports ci-green as unflagged once a push moved the head", () => {
    const result = armed(green({ headRefOid: NEW_HEAD }));
    expect(result.lines).toEqual([`ci-green 12 ${NEW_HEAD}`]);
    expect(result.asked).toEqual([]);
    expect(result.warnings[0]).toContain("not marked ready");
  });

  it("holds when the head moved between the two reads", () => {
    const result = armed(green(), { freshHead: NEW_HEAD });
    expect(result.lines).toEqual([]);
    expect(result.marked).toEqual([]);
    expect(result.warnings[0]).toContain(`moved from ${HEAD} to ${NEW_HEAD}`);
  });

  it("does nothing while CI is pending or once the PR is ready", () => {
    expect(armed(view()).asked).toEqual([]);
    expect(armed(green({ isDraft: false })).asked).toEqual([]);
  });

  it("still wakes with ci-red", () => {
    const result = armed(
      view({ statusCheckRollup: [checkRun("unit", "COMPLETED", "FAILURE")] }),
    );
    expect(result.lines).toEqual([`ci-red 12 ${HEAD} unit`]);
    expect(result.asked).toEqual([]);
  });
});

describe("a workflow run the check list leaves out", () => {
  const RUNS = "https://github.com/georgetown-mdi/alcove/actions/runs";
  const RED = `ci-red 12 ${HEAD} Nightly Platform Tests`;
  const failed = workflowRun({ conclusion: "failure" });
  const later = (overrides = {}) =>
    workflowRun({
      id: 101,
      created_at: "2026-11-10T11:00:00Z",
      ...overrides,
    });
  const listed = (id, conclusion, completedAt) => ({
    ...checkRun("unit", "COMPLETED", conclusion),
    workflowName: "CI",
    completedAt,
    detailsUrl: `${RUNS}/${id}/job/7`,
  });

  // One `--mark-ready` watch over a green draft, polled once per list of runs.
  function armed(path = statePath()) {
    const marked = [];
    return {
      marked,
      poll: (runs, rollup = GREEN) =>
        pollWith(
          path,
          { 12: view({ statusCheckRollup: rollup }) },
          () => runs,
          {
            flags: ["--mark-ready", `12@${HEAD}`],
            readiness: () => ({ head: HEAD, isDraft: true, findings: [] }),
            markReady: (target) => marked.push(target.label),
          },
        ).lines,
    };
  }

  it("reports ci-red with the run's name, once, and does not mark ready", () => {
    const { poll, marked } = armed();
    expect(poll([failed])).toEqual([RED]);
    expect(poll([failed])).toEqual([]);
    expect(marked).toEqual([]);
  });

  it("reports ci-red in place of ci-green on a draft not named --mark-ready", () => {
    const { lines } = pollWith(
      statePath(),
      { 12: view({ statusCheckRollup: GREEN }) },
      () => [failed],
    );
    expect(lines).toEqual([RED]);
  });

  it.each(["failure", "cancelled", "timed_out", "startup_failure"])(
    "counts a run that ended '%s'",
    (conclusion) => {
      expect(armed().poll([workflowRun({ conclusion })])).toEqual([RED]);
    },
  );

  it.each(["success", "skipped", "neutral"])(
    "marks ready past a run that ended '%s'",
    (conclusion) => {
      const { poll, marked } = armed();
      expect(poll([workflowRun({ conclusion })])).toEqual([]);
      expect(marked).toEqual(["12"]);
    },
  );

  it("does not count a failure a later hand-started run passed", () => {
    const { poll, marked } = armed();
    expect(poll([later(), failed])).toEqual([]);
    expect(marked).toEqual(["12"]);
  });

  it.each(["success", "skipped"])(
    "counts a hand-started failure past a later listed pull_request run that ended '%s'",
    (conclusion) => {
      const { poll, marked } = armed();
      const pullRequestRun = later({ event: "pull_request", conclusion });
      const rollup = [
        listed(101, conclusion.toUpperCase(), "2026-11-10T11:00:00Z"),
      ];
      expect(poll([pullRequestRun, failed], rollup)).toEqual([RED]);
      expect(marked).toEqual([]);
    },
  );

  it("counts a failure created after the passing run, or of another workflow", () => {
    expect(
      armed().poll([workflowRun(), later({ conclusion: "failure" })]),
    ).toEqual([RED]);
    expect(
      armed().poll([failed, later({ workflow_id: 2, name: "Static Checks" })]),
    ).toEqual([RED]);
  });

  it("holds while a later run of the workflow is unfinished", () => {
    const { poll, marked } = armed();
    expect(
      poll([failed, later({ status: "in_progress", conclusion: null })]),
    ).toEqual([]);
    expect(marked).toEqual([]);
  });

  it("reports a rerun that failed again, and marks ready once a rerun passes", () => {
    const { poll, marked } = armed();
    expect(poll([failed])).toEqual([RED]);
    expect(poll([{ ...failed, run_attempt: 2 }])).toEqual([RED]);
    expect(
      poll([{ ...failed, run_attempt: 3, conclusion: "success" }]),
    ).toEqual([]);
    expect(marked).toEqual(["12"]);
  });

  it("does not report it again when a listed check reruns on the head", () => {
    const { poll } = armed();
    const at = (completedAt) => [listed(5, "SUCCESS", completedAt)];
    expect(poll([failed], at("2026-11-10T10:00:00Z"))).toEqual([RED]);
    expect(poll([failed], at("2026-11-10T10:30:00Z"))).toEqual([]);
  });

  it("leaves a run on the check list to the check list", () => {
    const red = armed();
    const rollup = [listed(100, "FAILURE", "2026-11-10T10:00:00Z")];
    expect(red.poll([failed], rollup)).toEqual([`ci-red 12 ${HEAD} unit`]);
    expect(red.poll([failed], rollup)).toEqual([]);

    const passedSince = armed();
    expect(
      passedSince.poll(
        [failed, later({ workflow_id: 2 })],
        [
          listed(100, "FAILURE", "2026-11-10T10:00:00Z"),
          listed(101, "SUCCESS", "2026-11-10T11:00:00Z"),
        ],
      ),
    ).toEqual([]);
    expect(passedSince.marked).toEqual(["12"]);
  });

  it("is read when --mark-ready is added after the ci-green was reported", () => {
    const path = statePath();
    const green = { 12: view({ statusCheckRollup: GREEN }) };
    expect(pollWith(path, green).lines).toEqual([`ci-green 12 ${HEAD}`]);
    const { poll, marked } = armed(path);
    expect(poll([failed])).toEqual([RED]);
    expect(marked).toEqual([]);
  });
});

describe("parseArgs", () => {
  it("reads --parent and --mark-ready onto the PR they name", () => {
    expect(
      parseArgs(["12", "--parent", "12", "--mark-ready", `o/r#7@${HEAD}`]).prs,
    ).toEqual([
      { label: "12", repo: undefined, number: 12, parent: true },
      { label: "o/r#7", repo: "o/r", number: 7, readyAt: HEAD },
    ]);
    expect(parseArgs(["--parent"]).error).toContain("--parent");
    expect(parseArgs(["--mark-ready", "12"]).error).toContain("<head sha>");
    expect(parseArgs(["--mark-ready", "12@XYZ1234"]).error).toContain(
      "<head sha>",
    );
  });

  it("reads PRs, the interval, and the state file", () => {
    expect(
      parseArgs(["12", "o/r#7", "12", "--interval", "30", "--state", "s"]),
    ).toEqual({
      prs: [
        { label: "12", repo: undefined, number: 12 },
        { label: "o/r#7", repo: "o/r", number: 7 },
      ],
      intervalSeconds: 30,
      statePath: "s",
      add: false,
    });
  });

  it("takes --list with no PR, and --add only with a list and a PR", () => {
    expect(parseArgs(["--list", "l"])).toMatchObject({
      prs: [],
      listPath: "l",
      add: false,
    });
    expect(parseArgs(["--add", "--list", "l", "12"]).add).toBe(true);
    expect(parseArgs(["--add", "12"]).error).toContain("--list");
    expect(parseArgs(["--add", "--list", "l"]).error).toContain("name one");
  });

  it("refuses an argument that is not a pull request", () => {
    expect(parseArgs(["#12"]).error).toContain("not a pull request");
    expect(parseArgs(["o/r#"]).error).toContain("not a pull request");
  });

  it("refuses an interval out of range and a bare --state", () => {
    expect(parseArgs(["12", "--interval", "0"]).error).toContain("--interval");
    expect(parseArgs(["12", "--state"]).error).toContain("--state");
  });
});

describe("watch-prs.mjs", () => {
  it("exits 2 naming the file and --state when the state file cannot be written", () => {
    const directory = mkdtempSync(join(tmpdir(), "watch-prs-cli-"));
    directories.push(directory);
    const bin = join(directory, "bin");
    const stateDirectory = join(directory, "state");
    mkdirSync(bin);
    mkdirSync(stateDirectory);
    writeFileSync(
      join(bin, "gh"),
      `#!/bin/sh\necho '${JSON.stringify(view({ state: "MERGED", mergeCommit: { oid: MERGE } }))}'\n`,
    );
    chmodSync(join(bin, "gh"), 0o755);
    chmodSync(stateDirectory, 0o555);
    try {
      const state = join(stateDirectory, "watch-prs.reported");
      const { status, stdout, stderr } = spawnSync(
        "node",
        [SCRIPT, "--parent", "12", "--state", state],
        {
          encoding: "utf8",
          env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
        },
      );
      expect(status).toBe(2);
      expect(stdout).toBe("");
      expect(stderr.trim().split("\n")).toHaveLength(1);
      expect(stderr).toContain(`cannot use the state file ${state}`);
      expect(stderr).toContain("--state");
    } finally {
      chmodSync(stateDirectory, 0o755);
    }
  });

  it("prints ci-green only at the poll whose workflow runs all completed", () => {
    const directory = mkdtempSync(join(tmpdir(), "watch-prs-cli-"));
    directories.push(directory);
    const bin = join(directory, "bin");
    const calls = join(directory, "calls");
    const answered = join(directory, "answered");
    mkdirSync(bin);
    const green = view({
      statusCheckRollup: [checkRun("unit", "COMPLETED", "SUCCESS")],
    });
    const finished = JSON.stringify(workflowRun());
    const queued = JSON.stringify(
      workflowRun({ id: 101, status: "queued", conclusion: null }),
    );
    writeFileSync(
      join(bin, "gh"),
      [
        "#!/bin/sh",
        `echo "$*" >> '${calls}'`,
        `if [ "$1" = pr ]; then echo '${JSON.stringify(green)}'; exit 0; fi`,
        `if [ -e '${answered}' ]; then echo '${finished}'; exit 0; fi`,
        `touch '${answered}'; echo '${finished}'; echo '${queued}'`,
        "",
      ].join("\n"),
    );
    chmodSync(join(bin, "gh"), 0o755);
    const { status, stdout, stderr } = spawnSync(
      "node",
      [
        SCRIPT,
        "12",
        "--interval",
        "0.01",
        "--state",
        join(directory, "watch-prs.reported"),
      ],
      {
        encoding: "utf8",
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      },
    );
    expect(stderr).toBe("");
    expect(status).toBe(0);
    expect(stdout).toBe(`ci-green 12 ${HEAD}\n`);
    const runsRead = `api --paginate --jq .workflow_runs[] | {${RUN_FIELDS}} repos/georgetown-mdi/alcove/actions/runs?head_sha=${HEAD}&per_page=100`;
    expect(readFileSync(calls, "utf8").trim().split("\n")).toEqual([
      `pr view 12 --json ${VIEW_FIELDS}`,
      runsRead,
      `pr view 12 --json ${VIEW_FIELDS}`,
      runsRead,
    ]);
  });

  // Arms `--mark-ready <label>@<head>` and `--parent <label>` from a repository
  // whose origin is `origin`, with a gh that reads the PR as `hookView` for
  // block-premature-pr-ready.mjs and as a green draft at the same URL for the
  // watch, until `gh pr ready` runs, and merged after.
  function markReadyThroughHook(
    label,
    hookView,
    { origin = null, runs = [] } = {},
  ) {
    const directory = mkdtempSync(join(tmpdir(), "watch-prs-cli-"));
    directories.push(directory);
    const bin = join(directory, "bin");
    const repository = join(directory, "repository");
    const calls = join(directory, "calls");
    const marked = join(directory, "marked");
    mkdirSync(bin);
    mkdirSync(repository);
    execFileSync("git", ["init", "-q", repository]);
    if (origin !== null) {
      execFileSync("git", [
        "-C",
        repository,
        "remote",
        "add",
        "origin",
        origin,
      ]);
    }
    const draft = view({
      headRefOid: hookView.headRefOid,
      statusCheckRollup: hookView.statusCheckRollup,
      url: hookView.url,
    });
    writeFileSync(join(directory, "draft.json"), JSON.stringify(draft));
    writeFileSync(
      join(directory, "runs.jsonl"),
      runs.map((run) => `${JSON.stringify(run)}\n`).join(""),
    );
    writeFileSync(join(directory, "hook.json"), JSON.stringify(hookView));
    writeFileSync(
      join(directory, "merged.json"),
      JSON.stringify(view({ ...MERGED, url: hookView.url })),
    );
    writeFileSync(
      join(bin, "gh"),
      [
        "#!/bin/sh",
        `echo "$*" >> '${calls}'`,
        'case "$1 $2" in',
        `  "pr ready") touch '${marked}'; exit 0 ;;`,
        `  api*) cat '${directory}/runs.jsonl'; exit 0 ;;`,
        "esac",
        `case "$*" in *title,body*) cat '${directory}/hook.json'; exit 0 ;; esac`,
        `if [ -e '${marked}' ]; then cat '${directory}/merged.json'; else cat '${directory}/draft.json'; fi`,
        "",
      ].join("\n"),
    );
    chmodSync(join(bin, "gh"), 0o755);
    const result = spawnSync(
      "node",
      [
        SCRIPT,
        "--mark-ready",
        `${label}@${hookView.headRefOid}`,
        "--parent",
        label,
        "--interval",
        "0.01",
        "--state",
        join(directory, "watch-prs.reported"),
      ],
      {
        cwd: repository,
        encoding: "utf8",
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      },
    );
    return { ...result, calls: readFileSync(calls, "utf8") };
  }

  const MARK_READY_HEAD = "b9ab5d74f6e4d096250e897c7138ceea608724d9";
  const MARK_READY_ROLLUP = [
    { ...checkRun("unit", "COMPLETED", "SUCCESS"), workflowName: "CI" },
  ];

  // The checks are block-premature-pr-ready.mjs's own, run on a body and head
  // its test shows the PR Checklist passing, from a repository with no rounds
  // ledger for the branch.
  it("marks a draft ready through the hook's checks, then exits on its merge", () => {
    const { status, stdout, stderr, calls } = markReadyThroughHook("2965", {
      number: 2965,
      title: "Name the cause when an accept leaves files",
      body: readFileSync(
        new URL(
          "../hooks/fixtures/pr-ready/checklist-passes.txt",
          import.meta.url,
        ),
        "utf8",
      ),
      url: "https://github.com/georgetown-mdi/alcove/pull/2965",
      isDraft: true,
      headRefName: "watch-prs-mark-ready-fixture",
      headRefOid: MARK_READY_HEAD,
      statusCheckRollup: MARK_READY_ROLLUP,
      commits: [{ oid: MARK_READY_HEAD }],
      comments: [],
    });
    expect(stderr).toBe(
      `watch-prs: marked 2965 ready at ${MARK_READY_HEAD}.\n`,
    );
    expect(status).toBe(0);
    expect(stdout).toBe(`merged 2965 ${MERGE}\n`);
    expect(calls).toContain("\npr ready 2965\n");
  });

  it("prints ci-red, and runs no gh pr ready, for a failed hand-started run", () => {
    const { status, stdout, calls } = markReadyThroughHook(
      "2965",
      {
        number: 2965,
        url: "https://github.com/georgetown-mdi/alcove/pull/2965",
        headRefOid: MARK_READY_HEAD,
        statusCheckRollup: MARK_READY_ROLLUP,
      },
      { runs: [workflowRun({ conclusion: "failure" })] },
    );
    expect(status).toBe(0);
    expect(stdout).toBe(
      `ci-red 2965 ${MARK_READY_HEAD} Nightly Platform Tests\n`,
    );
    expect(calls).not.toContain("pr ready");
  });

  // A draft whose empty body and missing squash comment the hook refuses in
  // its own repository, and exempts from another.
  it("marks a draft in another repository ready on green without this repository's checks", () => {
    const label = "some-org/some-fork#7";
    const foreign = {
      number: 7,
      title: "A change in another repository",
      body: "",
      url: "https://github.com/some-org/some-fork/pull/7",
      isDraft: true,
      headRefName: "some-branch",
      headRefOid: MARK_READY_HEAD,
      statusCheckRollup: MARK_READY_ROLLUP,
      commits: [{ oid: "a" }, { oid: MARK_READY_HEAD }],
      comments: [],
    };
    const exempt = markReadyThroughHook(label, foreign, {
      origin: "https://github.com/georgetown-mdi/alcove.git",
    });
    expect(exempt.stderr).toBe(
      `watch-prs: marked ${label} ready at ${MARK_READY_HEAD}.\n`,
    );
    expect(exempt.stdout).toBe(`merged ${label} ${MERGE}\n`);
    expect(exempt.calls).toContain("\npr ready 7 --repo some-org/some-fork\n");

    const gated = markReadyThroughHook(label, foreign, {
      origin: "https://github.com/some-org/some-fork.git",
    });
    expect(gated.stdout).toBe(
      `ready-refused ${label} ${MARK_READY_HEAD} PR checklist, Squash comment\n`,
    );
    expect(gated.calls).not.toContain("pr ready");
  });

  it("adds a PR to the list of a watch that is running", async () => {
    const directory = mkdtempSync(join(tmpdir(), "watch-prs-cli-"));
    directories.push(directory);
    const bin = join(directory, "bin");
    const seen = join(directory, "seen");
    const list = join(directory, "session.prs");
    mkdirSync(bin);
    writeFileSync(
      join(bin, "gh"),
      [
        "#!/bin/sh",
        `touch '${seen}'`,
        `if [ "$3" = 13 ]; then echo '${JSON.stringify(view({ mergeable: "CONFLICTING" }))}'; else echo '${JSON.stringify(view())}'; fi`,
        "",
      ].join("\n"),
    );
    chmodSync(join(bin, "gh"), 0o755);
    const run = (...args) =>
      spawnSync("node", [SCRIPT, ...args], { encoding: "utf8" });

    const empty = run("--list", list);
    expect(empty.status).toBe(2);
    expect(empty.stderr).toContain("names no pull request");

    const added = run("--add", "--list", list, "12");
    expect(added.status).toBe(0);
    expect(added.stdout).toContain(`added 12 to ${list}`);

    const child = spawn(
      "node",
      [
        SCRIPT,
        "--list",
        list,
        "--interval",
        "0.05",
        "--state",
        join(directory, "watch-prs.reported"),
      ],
      {
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
        stdio: ["ignore", "pipe", "inherit"],
        timeout: 60_000,
      },
    );
    let stdout = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    const closed = new Promise((settle) => child.on("close", settle));
    await vi.waitFor(() => expect(existsSync(seen)).toBe(true), 30_000);
    expect(run("--add", "--list", list, "13").status).toBe(0);
    expect(await closed).toBe(0);
    expect(stdout).toBe("conflict 13\n");
  }, 60_000);

  it("prints its usage and exits 2 with no arguments", () => {
    const { status, stderr } = spawnSync("node", [SCRIPT], {
      encoding: "utf8",
    });
    expect(status).toBe(2);
    expect(stderr).toBe(USAGE);
  });

  it("gives a background line block-sleep-poll.mjs admits", () => {
    const line = USAGE.split("\n").find((text) =>
      text.trim().startsWith("timeout "),
    );
    expect(line).toBeDefined();
    const { status, stderr } = spawnSync("node", [SLEEP_POLL_HOOK], {
      input: JSON.stringify({
        tool_name: "Bash",
        tool_input: { command: line.trim(), run_in_background: true },
      }),
      encoding: "utf8",
    });
    expect(stderr).toBe("");
    expect(status).toBe(0);
  });
});

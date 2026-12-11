import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  USAGE,
  VIEW_FIELDS,
  ciResult,
  parseArgs,
  poll,
  watch,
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

function checkRun(name, status, conclusion = null) {
  return { __typename: "CheckRun", name, status, conclusion };
}

function view(overrides = {}) {
  return {
    state: "OPEN",
    mergeable: "MERGEABLE",
    headRefOid: HEAD,
    mergeCommit: null,
    statusCheckRollup: [checkRun("lint", "IN_PROGRESS")],
    url: "https://github.com/georgetown-mdi/alcove/pull/12",
    ...overrides,
  };
}

// Polls once with each PR label shown as the fixture names it.
function pollWith(path, fixtures, unfinishedRuns = () => 0) {
  const warnings = [];
  const lines = poll({
    prs: Object.keys(fixtures).map(pr),
    statePath: path,
    view: ({ number, repo }) => {
      const fixture = fixtures[repo ? `${repo}#${number}` : String(number)];
      if (fixture instanceof Error) throw fixture;
      return fixture;
    },
    unfinishedRuns,
    warn: (text) => warnings.push(text),
  });
  return { lines, warnings };
}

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

  it("reports a conflict, a merge, and a close", () => {
    const { lines } = pollWith(statePath(), {
      12: view({ mergeable: "CONFLICTING" }),
      13: view({ state: "MERGED", mergeCommit: { oid: MERGE } }),
      14: view({ state: "CLOSED" }),
    });
    expect(lines).toEqual(["conflict 12", `merged 13 ${MERGE}`, "closed 14"]);
  });

  it("names a fork PR as given and reads it from its own repository", () => {
    const seen = [];
    const lines = poll({
      prs: [pr("some-org/some-fork#7")],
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
      { label: "some-org/some-fork#7", repo: "some-org/some-fork", number: 7 },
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
        return 1;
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
    const unfinishedRuns = () => {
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
      unfinishedRuns,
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
      return 0;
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
    const merged = {
      13: view({ state: "MERGED", mergeCommit: { oid: MERGE } }),
    };
    expect(pollWith(path, merged).lines).toEqual([`merged 13 ${MERGE}`]);
    expect(pollWith(path, merged).lines).toEqual([]);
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
      prs: [pr("12")],
      statePath: path,
      view: () => {
        inner = pollWith(path, {
          13: view({ state: "MERGED", mergeCommit: { oid: MERGE } }),
        });
        return view({ state: "CLOSED" });
      },
      warn: () => {},
    });
    expect(inner.lines).toEqual([`merged 13 ${MERGE}`]);
    expect(outer).toEqual(["closed 12"]);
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
        pollWith(path, {
          13: view({ state: "MERGED", mergeCommit: { oid: MERGE } }),
        });
        return view();
      },
      warn: () => {},
    });
    expect(outer).toEqual([]);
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
      unfinishedRuns: () => 0,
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
      prs: [pr("12"), pr("13")],
      statePath: statePath(),
      view: ({ number }) => {
        if (number === 12) throw new Error("HTTP 502\nmore detail");
        polls += 1;
        return polls < 2
          ? view()
          : view({ state: "MERGED", mergeCommit: { oid: MERGE } });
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

describe("parseArgs", () => {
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
    });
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
        [SCRIPT, "12", "--state", state],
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
    writeFileSync(
      join(bin, "gh"),
      [
        "#!/bin/sh",
        `echo "$*" >> '${calls}'`,
        `if [ "$1" = pr ]; then echo '${JSON.stringify(green)}'; exit 0; fi`,
        `if [ -e '${answered}' ]; then echo completed; exit 0; fi`,
        `touch '${answered}'; echo completed; echo queued`,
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
    const runsRead = `api --paginate --jq .workflow_runs[].status repos/georgetown-mdi/alcove/actions/runs?head_sha=${HEAD}&per_page=100`;
    expect(readFileSync(calls, "utf8").trim().split("\n")).toEqual([
      `pr view 12 --json ${VIEW_FIELDS}`,
      runsRead,
      `pr view 12 --json ${VIEW_FIELDS}`,
      runsRead,
    ]);
  });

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

// The release's ship gate is the CLI and web pull-request workflows, each
// called whole, and a job that reads their results. This holds that every
// suite is in one of the two calls, that no image is built or published without
// them, that every job of both runs on a tag and on a dry run, that none of
// those jobs restores a cache there, and that a leg that did not run fails the
// gate. Each rule is also run against a planted fault.
//
// The `if:` conditions are evaluated as JavaScript, which agrees with GitHub's
// expressions for the `==`, `!=`, `!`, `&&` and `||` these use. What this cannot
// see is what GitHub does with the calls: that `jobs.<id>.result` reaches the
// caller, a dry run shows. The restores it knows are `actions/cache`, its
// `restore`, and setup-node's, not one another action makes by itself.

import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import { WORKFLOW_DIR, workflowDocument } from "./lib/workflows.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SETUP_ACTION = "./.github/actions/setup";
const DURATIONS_ACTION = "./.github/actions/test-durations";
const CALLS = {
  cli: `${WORKFLOW_DIR}/cli_build_and_test.yaml`,
  web: `${WORKFLOW_DIR}/web_build_and_test.yaml`,
};

const INTEROP = "npm run test:interop -w apps/web -w apps/console";
// The suites that gate a release: the command of each matrix leg, with the
// environment that selects what it runs against.
const GATING_SUITES = [
  "npm run test:corpus -w packages/core",
  "npm run test:integration -w apps/cli",
  "npm run test:integration -w apps/cli -- --maxWorkers=4",
  "npm run test:integration:backend-agnostic -w apps/cli",
  "npm run test:integration:browser -w apps/web -- --shard=1/2",
  "npm run test:integration:browser -w apps/web -- --shard=2/2",
  "npm run test:integration:webrtc -w apps/cli",
  INTEROP,
  "npm run test:unit -w apps/console",
  "npm run test:unit -w apps/web",
  "npm run test:unit -w packages/cli-contract -w apps/cli",
  "npm run test:unit -w packages/console-job-api -w packages/printed-run-commands -w packages/page-serving -w packages/sample-data",
  "npm run test:unit -w packages/core",
  "npm run test:unit -w packages/crypto-primitives -w packages/errors -w packages/large-collections -w packages/untrusted-text -w packages/relay-protocol",
  "npm run test:unit -w packages/peerjs-broker",
  "npm run test:unit -w packages/sftp-relay",
  "npm run test:unit -w packages/websocket-relay",
  "npm run test:unit -w packages/websocket-service",
];
// Each workflow runs this suite for its own side of the exchange, and a release
// calls both whole.
const RUN_BY_BOTH = [INTEROP];
const GATE_JOB = "test";
const GATED_JOBS = ["build", "publish"];

const readRoot = (path) => readFileSync(resolve(ROOT, path), "utf8");

/** The repository's own actions, by the `uses:` value that calls each. */
const localActions = () =>
  Object.fromEntries(
    readdirSync(resolve(ROOT, ".github/actions")).map((name) => [
      `./.github/actions/${name}`,
      parse(readRoot(`.github/actions/${name}/action.yml`)),
    ]),
  );

const load = () => ({
  release: workflowDocument(ROOT, `${WORKFLOW_DIR}/release.yaml`),
  cli: workflowDocument(ROOT, CALLS.cli),
  web: workflowDocument(ROOT, CALLS.web),
  actions: localActions(),
  manifest: JSON.parse(readRoot("package.json")),
});

const TAG_PUSH = { event_name: "push", ref: "refs/tags/v1.2.3" };
const DISPATCH = { event_name: "workflow_dispatch", ref: "refs/heads/topic" };
const STAGING_PUSH = { event_name: "push", ref: "refs/heads/staging" };
const REPOSITORY = "georgetown-mdi/alcove";
const pullRequest = (from) => ({
  event_name: "pull_request",
  event: { pull_request: { head: { repo: { full_name: from } } } },
});

/** The ids of a workflow's jobs whose `if:` holds in one run. */
function jobsRun(document, github, { release, scope = "true" }) {
  const context = {
    github: { repository: REPOSITORY, ...pullRequest(null), ...github },
    inputs: { release },
    needs: { scope: { outputs: { run: scope } } },
    always: () => true,
  };
  return Object.entries(document.jobs)
    .filter(
      ([, job]) => job.if === undefined || runInNewContext(job.if, context),
    )
    .map(([id]) => id);
}

/** Whether an `if:` holds; one that cannot be evaluated here counts as holding. */
function holds(condition, context) {
  if (condition === undefined) return true;
  try {
    const code = String(condition).replace(/^\$\{\{|\}\}$/g, "");
    return Boolean(runInNewContext(code, context));
  } catch {
    return true;
  }
}

/** The combinations of a job's matrix, or one empty one. */
function legsOf(job) {
  const { include = [], ...axes } = job.strategy?.matrix ?? {};
  const product = Object.entries(axes).reduce(
    (legs, [name, values]) =>
      legs.flatMap((leg) => values.map((value) => ({ ...leg, [name]: value }))),
    [{}],
  );
  const legs = [...(Object.keys(axes).length > 0 ? product : []), ...include];
  return legs.length > 0 ? legs : [{}];
}

/**
 * setup-node restores with a `cache` input, and by itself when the root
 * package.json names a package manager.
 */
function setupNodeRestores(step, manifest) {
  if (!step.uses?.startsWith("actions/setup-node@")) return false;
  if (step.with?.cache) return true;
  const named = manifest.packageManager ?? manifest.devEngines?.packageManager;
  return (
    named !== undefined &&
    String(step.with?.["package-manager-cache"]) !== "false"
  );
}

/** The names of the steps that restore a cache, local actions' steps included. */
function cacheRestores(steps, context, repository) {
  return steps.flatMap((step) => {
    if (!holds(step.if, context)) return [];
    const action = repository.actions[step.uses];
    if (action !== undefined) {
      const inputs = Object.fromEntries(
        Object.entries(action.inputs ?? {}).map(([name, input]) => [
          name,
          String(input.default ?? ""),
        ]),
      );
      for (const [name, value] of Object.entries(step.with ?? {})) {
        inputs[name] = String(value).replace(/\$\{\{(.*?)\}\}/g, (_, code) =>
          runInNewContext(code, context),
        );
      }
      return cacheRestores(
        action.runs.steps,
        { ...context, inputs },
        repository,
      );
    }
    const restores =
      /^actions\/cache(\/restore)?@/.test(step.uses) ||
      setupNodeRestores(step, repository.manifest);
    return restores ? [step.name ?? step.uses] : [];
  });
}

/** Every way the release's test gate falls short, as messages. */
function gateProblems({ release, actions, manifest, ...called }) {
  const problems = [];
  const commands = [];
  for (const [id, path] of Object.entries(CALLS)) {
    const call = release.jobs[id];
    if (call?.uses !== `./${path}` || call.with?.release !== true) {
      problems.push(`${id} does not call ${path} for a release`);
      continue;
    }
    if (call.if !== undefined) problems.push(`${id} runs on a condition`);
    const document = called[id];
    commands.push(
      ...document.jobs.suite.strategy.matrix.include.map((leg) => leg.command),
    );
    const jobs = Object.keys(document.jobs);
    const reported = document.on.workflow_call.outputs.results.value.split(" ");
    for (const job of jobs) {
      if (!reported.includes(`${job}=\${{`)) {
        problems.push(`${id} reports no result for ${job}`);
      }
    }
    for (const [event, github] of Object.entries({ TAG_PUSH, DISPATCH })) {
      const run = jobsRun(document, github, call.with);
      for (const job of jobs.filter((name) => !run.includes(name))) {
        problems.push(`${id} skips ${job} on ${event}`);
      }
    }
    for (const [job, { steps, ...settings }] of Object.entries(document.jobs)) {
      const tolerant = [settings, ...steps].filter(
        (part) =>
          part["continue-on-error"] !== undefined &&
          part.uses !== DURATIONS_ACTION,
      );
      if (tolerant.length > 0) {
        problems.push(`${id}'s ${job} succeeds on a failure`);
      }
      const restored = [TAG_PUSH, DISPATCH].flatMap((github) =>
        legsOf(document.jobs[job]).flatMap((matrix) =>
          cacheRestores(
            steps,
            {
              github,
              inputs: call.with,
              matrix,
              runner: { os: "Linux" },
            },
            { actions, manifest },
          ),
        ),
      );
      for (const step of new Set(restored)) {
        problems.push(`${id}'s ${job} restores a cache: ${step}`);
      }
    }
  }
  for (const suite of GATING_SUITES) {
    const runs = commands.filter((command) => command === suite).length;
    const wanted = RUN_BY_BOTH.includes(suite) ? 2 : 1;
    if (runs !== wanted) {
      problems.push(`${suite} runs ${runs} times, not ${wanted}`);
    }
  }
  for (const command of new Set(commands)) {
    if (!GATING_SUITES.includes(command)) {
      problems.push(`${command} is not listed as a gating suite`);
    }
  }
  const gate = release.jobs[GATE_JOB];
  if (gate.if !== undefined) problems.push(`${GATE_JOB} runs on a condition`);
  for (const id of Object.keys(CALLS)) {
    if (!gate.needs.includes(id)) {
      problems.push(`${GATE_JOB} does not need ${id}`);
    }
  }
  for (const job of GATED_JOBS) {
    for (const id of [...Object.keys(CALLS), GATE_JOB]) {
      if (!release.jobs[job].needs.includes(id)) {
        problems.push(`${job} does not need ${id}`);
      }
    }
  }
  return problems;
}

/** The result line a called workflow hands the release. */
const resultsOf = (document, results = {}) =>
  document.on.workflow_call.outputs.results.value.replace(
    /\$\{\{ jobs\.([\w-]+)\.result \}\}/g,
    (_, job) => results[job] ?? "success",
  );

/** The gate job's step run on two result lines. */
function runGate(release, cliResults, webResults) {
  const [step, ...rest] = release.jobs[GATE_JOB].steps;
  expect(rest).toEqual([]);
  expect(step.env).toEqual({
    CLI_RESULTS: "${{ needs.cli.outputs.results }}",
    WEB_RESULTS: "${{ needs.web.outputs.results }}",
  });
  return spawnSync("bash", ["-c", step.run], {
    env: {
      PATH: process.env.PATH,
      CLI_RESULTS: cliResults,
      WEB_RESULTS: webResults,
    },
    encoding: "utf8",
  });
}

/** What the path-scope action answers for one event. */
function scopeAnswer(github) {
  const action = parse(
    readFileSync(
      resolve(ROOT, ".github/actions/path-scope/action.yml"),
      "utf8",
    ),
  );
  const scratch = mkdtempSync(join(tmpdir(), "release-scope-"));
  const output = join(scratch, "output");
  writeFileSync(output, "");
  const { status } = spawnSync("bash", ["-c", action.runs.steps[0].run], {
    env: {
      PATH: process.env.PATH,
      GITHUB_OUTPUT: output,
      EVENT_NAME: github.event_name,
      SCOPE_PATHS: "matches/nothing/**",
    },
    encoding: "utf8",
  });
  const answer = readFileSync(output, "utf8").trim();
  rmSync(scratch, { recursive: true, force: true });
  return { status, answer };
}

describe("the release's test gate", () => {
  it("runs every gating suite, restoring no cache, ahead of the image builds", () => {
    expect(gateProblems(load())).toEqual([]);
  });

  const legNamed = (document, suite) =>
    document.jobs.suite.strategy.matrix.include.findIndex(
      (leg) => leg.suite === suite,
    );

  it.each([
    [
      "a leg dropped from the CLI call",
      ({ cli }) =>
        cli.jobs.suite.strategy.matrix.include.splice(
          legNamed(cli, "webrtc"),
          1,
        ),
      ["npm run test:integration:webrtc -w apps/cli runs 0 times, not 1"],
    ],
    [
      "core's suite dropped from the web call",
      ({ web }) =>
        web.jobs.suite.strategy.matrix.include.splice(legNamed(web, "core"), 1),
      ["npm run test:unit -w packages/core runs 0 times, not 1"],
    ],
    [
      "a suite run twice",
      ({ cli }) =>
        cli.jobs.suite.strategy.matrix.include.push({
          suite: "core",
          command: "npm run test:unit -w packages/core",
        }),
      ["npm run test:unit -w packages/core runs 2 times, not 1"],
    ],
    [
      "a build that does not wait on the tests",
      ({ release }) => {
        release.jobs.build.needs = ["verify-tag", "prepare"];
      },
      [
        "build does not need cli",
        "build does not need web",
        "build does not need test",
      ],
    ],
    [
      "a publish job that does not wait on the web suites",
      ({ release }) => {
        release.jobs.publish.needs = release.jobs.publish.needs.filter(
          (id) => id !== "web",
        );
      },
      ["publish does not need web"],
    ],
    [
      "a job no result is reported for",
      ({ cli }) => {
        cli.jobs.added = { "runs-on": "ubuntu-26.04", steps: [] };
      },
      ["cli reports no result for added"],
    ],
    [
      "a job that runs on a push alone",
      ({ cli }) => {
        cli.jobs["smb-doctor"].if = "github.event_name == 'push'";
      },
      ["cli skips smb-doctor on DISPATCH"],
    ],
    [
      "a job whose failure passes",
      ({ cli }) => {
        cli.jobs.suite["continue-on-error"] = true;
      },
      ["cli's suite succeeds on a failure"],
    ],
    [
      "a leg tested on a cached install",
      ({ web }) => {
        delete web.jobs.suite.steps.find((step) => step.uses === SETUP_ACTION)
          .with;
      },
      ["web's suite restores a cache: Restore the installed dependency tree"],
    ],
    [
      "a browser restored from a cache",
      ({ web }) => {
        web.jobs.suite.steps.find((step) => step.id === "browser-cache").if =
          "matrix.playwright == 'true'";
      },
      ["web's suite restores a cache: Restore the Playwright browser build"],
    ],
    [
      "a restore inside a local action",
      ({ actions }) => {
        actions["./.github/actions/docker-hub-mirror"].runs.steps.push({
          uses: "actions/cache@v0",
        });
      },
      ["cli's smb-doctor restores a cache: actions/cache@v0"],
    ],
    [
      "setup-node asked to cache",
      ({ actions }) => {
        actions[SETUP_ACTION].runs.steps[0].with.cache = "npm";
      },
      expect.arrayContaining([
        "cli's suite restores a cache: Setup Node",
        "web's package restores a cache: Setup Node",
      ]),
    ],
    [
      "a package manager setup-node would cache for",
      ({ manifest }) => {
        manifest.packageManager = "npm@11.0.0";
      },
      expect.arrayContaining(["web's suite restores a cache: Setup Node"]),
    ],
    [
      "a call dropped from the release",
      ({ release }) => {
        delete release.jobs.web;
      },
      expect.arrayContaining([
        `web does not call ${CALLS.web} for a release`,
        "npm run test:unit -w packages/core runs 0 times, not 1",
      ]),
    ],
  ])("reports %s", (_what, plant, problems) => {
    const documents = load();
    plant(documents);
    expect(gateProblems(documents)).toEqual(problems);
  });

  it("hands each call read access, and the CLI's the Docker Hub pull token alone", () => {
    const { release } = load();
    expect(release.jobs.cli.permissions).toEqual({ contents: "read" });
    expect(release.jobs.web.permissions).toEqual({ contents: "read" });
    expect(release.jobs[GATE_JOB].permissions).toEqual({});
    expect(release.jobs.cli.secrets).toEqual({
      DOCKERHUB_USERNAME: "${{ secrets.DOCKERHUB_USERNAME }}",
      DOCKERHUB_TOKEN: "${{ secrets.DOCKERHUB_TOKEN }}",
    });
    expect(release.jobs.web.secrets).toBeUndefined();
  });
});

/** A workflow's concurrency group in one run. */
function concurrencyGroup(document, github, inputs = {}) {
  const context = {
    github,
    inputs,
    format: (text, value) => text.replace("{0}", value),
  };
  return document.concurrency.group.replace(/\$\{\{(.*?)\}\}/g, (_, code) =>
    runInNewContext(code, context),
  );
}

describe.each(Object.keys(CALLS))(
  "the %s workflow's concurrency group",
  (id) => {
    const document = load()[id];
    const RUN_ID = 51300000000;
    const releaseRun = (github, runId = RUN_ID) =>
      concurrencyGroup(
        document,
        { ...github, head_ref: "", run_id: runId },
        { release: true },
      );
    const pullRequestRun = (branch, runId) =>
      concurrencyGroup(document, {
        event_name: "pull_request",
        ref: "refs/pull/7/merge",
        head_ref: branch,
        run_id: runId,
      });

    it.each([`${RUN_ID}`, `run-${RUN_ID}`])(
      "keeps a release apart from a pull request whose branch is named %s",
      (branch) => {
        for (const github of [TAG_PUSH, DISPATCH]) {
          expect(pullRequestRun(branch, RUN_ID + 1)).not.toBe(
            releaseRun(github),
          );
        }
      },
    );

    it("keeps one release apart from another", () => {
      expect(releaseRun(TAG_PUSH)).not.toBe(releaseRun(TAG_PUSH, RUN_ID + 1));
    });

    it("is shared by two pushes to one pull request, and by no other", () => {
      expect(pullRequestRun("topic", 1)).toBe(pullRequestRun("topic", 2));
      expect(pullRequestRun("topic", 1)).not.toBe(pullRequestRun("other", 1));
    });

    // A push to staging reaches the CLI workflow itself; the web workflow runs
    // there as the deploy's call, whose runs must not cancel one another.
    it("treats two pushes to staging as before", () => {
      const [first, second] = [1, 2].map((run_id) =>
        concurrencyGroup(document, { ...STAGING_PUSH, head_ref: "", run_id }),
      );
      expect(first === second).toBe(id === "cli");
    });
  },
);

describe("a leg that did not run", () => {
  const { release, cli, web } = load();

  it("does not stop a release whose every job passed", () => {
    const { status, stderr } = runGate(release, resultsOf(cli), resultsOf(web));
    expect(stderr).toBe("");
    expect(status).toBe(0);
  });

  // The path scope answers "false" on a pull request alone. Were it to answer
  // so for a release, both terminal jobs would pass and every suite be skipped.
  it.each([
    ["cli", cli],
    ["web", web],
  ])("stops the release when the %s path scope skips it", (id, document) => {
    const run = jobsRun(document, TAG_PUSH, { release: true, scope: "false" });
    const skipped = Object.keys(document.jobs).filter(
      (job) => !run.includes(job),
    );
    expect(skipped).toContain("suite");
    const lines = { cli: resultsOf(cli), web: resultsOf(web) };
    lines[id] = resultsOf(
      document,
      Object.fromEntries(skipped.map((job) => [job, "skipped"])),
    );
    const { status, stderr } = runGate(release, lines.cli, lines.web);
    expect(status).toBe(1);
    for (const job of skipped) expect(stderr).toContain(`(${job}=skipped)`);
  });

  it.each(["failure", "cancelled", "skipped", ""])(
    "stops the release on the result '%s'",
    (result) => {
      const { status, stderr } = runGate(
        release,
        resultsOf(cli, { "smb-doctor": result }),
        resultsOf(web),
      );
      expect(status).toBe(1);
      expect(stderr).toContain(`(smb-doctor=${result})`);
    },
  );

  it("stops the release when a call reports nothing", () => {
    const { status, stderr } = runGate(release, resultsOf(cli), "");
    expect(status).toBe(1);
    expect(stderr).toContain("The web job reported no test results");
  });

  it.each([
    ["a tag push", TAG_PUSH],
    ["a dispatch", DISPATCH],
  ])("is not what the path scope answers on %s", (_event, github) => {
    expect(scopeAnswer(github)).toEqual({ status: 0, answer: "run=true" });
    const steps = web.jobs.scope.steps;
    expect(steps.map((step) => step.if)).toEqual(
      steps.map(() => "github.event_name == 'pull_request'"),
    );
    expect(web.jobs.scope.outputs.run).toBe(
      "${{ steps.scope.outputs.run || 'true' }}",
    );
  });
});

describe("the CLI workflow outside a release", () => {
  const { cli } = load();
  const ALL = Object.keys(cli.jobs);
  const FORK_EXCLUDED = ["chroot-native", "smb-doctor"];

  it.each([
    ["a pull request from this repository", pullRequest(REPOSITORY), ALL],
    ["a push to staging", STAGING_PUSH, ALL],
    [
      "a pull request from a fork",
      pullRequest("someone/alcove"),
      ALL.filter((job) => !FORK_EXCLUDED.includes(job)),
    ],
  ])("runs the same jobs on %s", (_event, github, jobs) => {
    expect(jobsRun(cli, github, { release: undefined })).toEqual(jobs);
  });

  it("runs the scope and terminal jobs alone on a pull request out of its scope", () => {
    expect(
      jobsRun(cli, pullRequest(REPOSITORY), {
        release: undefined,
        scope: "false",
      }),
    ).toEqual(["scope", "test"]);
  });
});

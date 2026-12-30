#!/usr/bin/env node
// Tallies how many scheduled runs in a row each scheduled workflow has ended
// red, from `gh run list`, against the docs/TESTING.md rule that a workflow red
// for more than BLOCKING_STREAK scheduled runs becomes a blocking item.
//
//   node scripts/scheduled-run-streak.mjs [<workflow file>...]
//
// With no argument it reads every workflow under .github/workflows that has a
// `schedule` trigger. Only runs the schedule started count: a manual dispatch
// on a branch says nothing about the branch the schedule watches. A run still
// in progress is left out; a `failure` or `timed_out` run is red and a
// `success` green. A `cancelled` run is red when one of its jobs passed its
// `timeout-minutes`, which GitHub records only in that job's annotations. Any
// other ending, such as a run a person or a concurrency group cancelled, or a
// `skipped` one, neither breaks nor extends a streak. A workflow in
// TIERED_WORKFLOWS gets one streak per tier, since GitHub does not record
// which cron started a run. It reads the runs through `gh`, so it needs a
// token that can read this repository's Actions runs and check runs. It exits
// 0 once every workflow is reported, red or not, and 2 when one could not be
// read; deciding what to file is the reader's.

import { spawnSync } from "node:child_process";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { readWorkflows, parseWorkflow } from "./lib/workflows.mjs";

/** Red scheduled runs in a row past which a workflow or tier is blocking. */
export const BLOCKING_STREAK = 3;

/** How many recent scheduled runs are read per workflow. */
const RUN_LIMIT = 40;

const RED_CONCLUSIONS = new Set(["failure", "timed_out"]);

/** The annotation GitHub leaves on a job that passed its `timeout-minutes`. */
const TIME_LIMIT_MESSAGE = "The job has exceeded the maximum execution time of";

/**
 * Whether the `cancelled` run `runId` ended because a job passed its time
 * limit, read through `readGh`, which takes `gh` arguments and returns the
 * parsed JSON answer. A job's id is also its check run's id.
 */
export function endedAtTimeLimit(runId, readGh = gh) {
  return readGh(["run", "view", String(runId), "--json", "jobs"])
    .jobs.filter((job) => job.conclusion === "cancelled")
    .some((job) =>
      readGh([
        "api",
        "--paginate",
        `repos/{owner}/{repo}/check-runs/${job.databaseId}/annotations`,
      ]).some(({ message }) => message?.startsWith(TIME_LIMIT_MESSAGE)),
    );
}

/**
 * The red streak ending at the newest completed run of `runs` (`gh run list`
 * JSON, any order): how many red runs in a row since the newest success, the
 * run ids, and the start time of the oldest of them. `passedTimeLimit` takes a
 * run id and is asked only about a `cancelled` run newer than that success.
 */
export function redStreak(runs, passedTimeLimit = endedAtTimeLimit) {
  const newestFirst = runs
    .filter((run) => run.status === "completed")
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const red = [];
  let lastGreen = null;
  for (const run of newestFirst) {
    if (run.conclusion === "success") {
      lastGreen = run.createdAt;
      break;
    }
    if (
      RED_CONCLUSIONS.has(run.conclusion) ||
      (run.conclusion === "cancelled" && passedTimeLimit(run.databaseId))
    )
      red.push(run);
  }
  return {
    count: red.length,
    runIds: red.map((run) => run.databaseId),
    since: red.at(-1)?.createdAt ?? null,
    lastGreen,
  };
}

/**
 * Workflows whose crons start different jobs, by file name: `tierOf` names a
 * run's tier from its job names, or returns undefined for a run that ended
 * before starting a tier's jobs, which then counts toward no tier.
 */
export const TIERED_WORKFLOWS = {
  "nightly_core_stress.yaml": {
    tiers: ["nightly", "weekly"],
    tierOf: (jobNames) => {
      // A scheduled run is of the workflow on main, whose copy names its jobs
      // "Core PSI stress (...)" until staging is next promoted.
      const tier = jobNames.flatMap(
        (name) => /^(?:Core PSI stress|Stress) \((.+)\)$/.exec(name)?.[1] ?? [],
      );
      if (tier.length === 0) return undefined;
      return tier.some((name) => name.startsWith("short files"))
        ? "nightly"
        : "weekly";
    },
  },
};

/**
 * One `{ name, streak }` per streak `workflow` has: one for the workflow, or
 * one per tier, named `<workflow> (<tier>)`, for a workflow in
 * {@link TIERED_WORKFLOWS}, whose runs then need `jobNames`.
 * `passedTimeLimit` is {@link redStreak}'s.
 */
export function workflowStreaks(workflow, runs, passedTimeLimit) {
  const tiered = TIERED_WORKFLOWS[workflow];
  if (tiered === undefined)
    return [{ name: workflow, streak: redStreak(runs, passedTimeLimit) }];
  return tiered.tiers.map((tier) => ({
    name: `${workflow} (${tier})`,
    streak: redStreak(
      runs.filter((run) => tiered.tierOf(run.jobNames ?? []) === tier),
      passedTimeLimit,
    ),
  }));
}

/** One report line for `name` and its {@link redStreak} result. */
export function formatStreak(name, streak) {
  if (streak.count === 0)
    return `${name}: green (last scheduled run succeeded${streak.lastGreen ? ` ${streak.lastGreen}` : ""})`;
  const verdict =
    streak.count > BLOCKING_STREAK
      ? `BLOCKING: red for more than ${BLOCKING_STREAK} scheduled runs`
      : "red";
  return (
    `${name}: ${verdict}, ${streak.count} scheduled run${streak.count === 1 ? "" : "s"} ` +
    `since ${streak.since}` +
    `${streak.lastGreen ? `, last green ${streak.lastGreen}` : ", no green run in the window read"}` +
    ` (runs ${streak.runIds.join(", ")})`
  );
}

/** The workflow files under `root` whose `on:` includes a schedule. */
export function scheduledWorkflows(root) {
  return readWorkflows(root)
    .filter(({ path, source }) => {
      const on = parseWorkflow(path, source)?.on;
      return on !== null && typeof on === "object" && "schedule" in on;
    })
    .map(({ path }) => basename(path));
}

function gh(args) {
  const result = spawnSync("gh", args, { encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(
      `gh ${args.slice(0, 2).join(" ")} failed: ${result.stderr.trim()}`,
    );
  return JSON.parse(result.stdout);
}

function scheduledRuns(workflow) {
  const runs = gh([
    "run",
    "list",
    "--workflow",
    workflow,
    "--event",
    "schedule",
    "--limit",
    String(RUN_LIMIT),
    "--json",
    "databaseId,status,conclusion,createdAt",
  ]);
  if (TIERED_WORKFLOWS[workflow] === undefined) return runs;
  return runs
    .filter((run) => run.status === "completed")
    .map((run) => ({
      ...run,
      jobNames: gh([
        "run",
        "view",
        String(run.databaseId),
        "--json",
        "jobs",
      ]).jobs.map((job) => job.name),
    }));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const named = process.argv.slice(2);
  const workflows = named.length > 0 ? named : scheduledWorkflows(root);
  for (const workflow of workflows) {
    try {
      for (const { name, streak } of workflowStreaks(
        workflow,
        scheduledRuns(workflow),
      ))
        console.log(formatStreak(name, streak));
    } catch (err) {
      console.log(
        `${workflow}: could not be read: ${err instanceof Error ? err.message : err}`,
      );
      process.exitCode = 2;
    }
  }
}

#!/usr/bin/env node
// Assessment signals, run at the start of an orchestration session
// (`.claude/commands/orchestrate.md`, First). Read-only: it calls `gh` and
// `git`, makes no model call and writes nothing. Usage:
//
//   node .claude/scripts/assessment-signals.mjs
//
// It prints:
//
// - each active workflow whose latest scheduled runs on the default branch end
//   in STREAK_THRESHOLD or more consecutive failures, with the latest failed
//   run's URL. A failure is a `failure`, `timed_out` or `startup_failure`
//   conclusion; a cancelled or skipped run is passed over, neither ending nor
//   extending a streak. The latest RUNS_READ completed scheduled runs are read.
// - the open Dependabot and code-scanning alerts: severity, package or rule,
//   opened date and URL.
// - which of the two alternating Friday runs is due: the retro, or the
//   off-week day (the review day, with the audit as its last phase). The
//   off-week day is due when ALTERNATION_DAYS or more have passed since the
//   newest retro and no review day has run since it; the retro, when as many
//   have passed since the newest review day and no retro has run since it.
//   With neither due it names the next and the date it falls due. The newest
//   retro is the newest `scratch/retro-review-<date>/`; the newest review day
//   the newest `scratch/review-days/<date>/` holding `FINAL/`. `scratch/` is
//   the primary checkout's. It also prints the first-parent commits on
//   `origin/staging` since the sha that review day's `FINAL/record.json` pins,
//   when it pins one, as of the clone's last fetch.
//
// Exit 0 printed; 1 a `gh` call failed or answered other than JSON; 2 a usage
// error.

import { execFile, execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Working values, not constants: the consecutive failed scheduled runs that
 * report a workflow, and the scheduled runs read per workflow.
 */
export const STREAK_THRESHOLD = 2;
export const RUNS_READ = 10;

/**
 * The retro and the off-week day alternate weekly, on Fridays
 * (`.claude/commands/retro.md`): either is due a week after the other.
 */
export const ALTERNATION_DAYS = 7;

const FAILED = new Set(["failure", "timed_out", "startup_failure"]);
const PASSED_OVER = new Set(["cancelled", "skipped"]);
const DAY_NAME = /^\d{4}-\d{2}-\d{2}$/;
const RETRO_NAME = /^retro-review-(\d{4}-\d{2}-\d{2})$/;
const GH_CONCURRENCY = 6;
const MS_PER_DAY = 86_400_000;

/**
 * The failure streak that ends `runs`, newest first: its length, the newest
 * failed run, and whether every run read was a failure (so the streak may be
 * longer).
 */
export function failureStreak(runs) {
  let count = 0;
  let latest = null;
  let ended = false;
  for (const run of runs) {
    if (PASSED_OVER.has(run.conclusion)) continue;
    if (!FAILED.has(run.conclusion)) {
      ended = true;
      break;
    }
    count += 1;
    latest ??= run;
  }
  return { count, latest, atLeast: !ended && count > 0 };
}

/** Whole days from the date `name` (YYYY-MM-DD, UTC) to `now`. */
export function daysSince(name, now) {
  return Math.floor(
    (now.getTime() - Date.parse(`${name}T00:00:00Z`)) / MS_PER_DAY,
  );
}

/** The date `days` after the date `name`, both YYYY-MM-DD. */
const addDays = (name, days) =>
  new Date(Date.parse(`${name}T00:00:00Z`) + days * MS_PER_DAY)
    .toISOString()
    .slice(0, 10);

/**
 * Which of the retro and the off-week day is due at `now`, given the dates
 * (YYYY-MM-DD, or null for none) of the newest of each: `{ due }` with `due`
 * "review" or "retro", or `{ due: null, next, on }` naming the next and its
 * due date.
 */
export function dueThisWeek(retro, review, now) {
  const age = (name) => (name === null ? Infinity : daysSince(name, now));
  const after = (a, b) => a !== null && (b === null || a > b);
  if (age(retro) >= ALTERNATION_DAYS && !after(review, retro))
    return { due: "review" };
  if (age(review) >= ALTERNATION_DAYS && !after(retro, review))
    return { due: "retro" };
  return after(retro, review)
    ? { due: null, next: "review", on: addDays(retro, ALTERNATION_DAYS) }
    : { due: null, next: "retro", on: addDays(review, ALTERNATION_DAYS) };
}

/** The date of the newest `retro-review-<date>/` under `scratch`, or null. */
export function lastRetro(scratch) {
  if (!existsSync(scratch)) return null;
  const dates = readdirSync(scratch)
    .map((name) => RETRO_NAME.exec(name)?.[1])
    .filter((date) => date !== undefined)
    .sort();
  return dates.at(-1) ?? null;
}

const dayNames = (root) =>
  existsSync(root)
    ? readdirSync(root)
        .filter(
          (name) =>
            DAY_NAME.test(name) && statSync(join(root, name)).isDirectory(),
        )
        .sort()
        .reverse()
    : [];

/**
 * The newest review day under `root` holding `FINAL/`, with the sha its
 * `FINAL/record.json` pins, or null.
 */
export function lastReviewDay(root) {
  for (const name of dayNames(root)) {
    const final = join(root, name, "FINAL");
    if (!existsSync(final)) continue;
    let sha = null;
    const recordPath = join(final, "record.json");
    if (existsSync(recordPath)) {
      try {
        const record = JSON.parse(readFileSync(recordPath, "utf8"));
        if (typeof record.sha === "string") sha = record.sha;
      } catch {
        sha = null;
      }
    }
    return { name, sha };
  }
  return null;
}

const ghJson = async (gh, path) => JSON.parse(await gh(["api", path]));
const ghPages = async (gh, path) =>
  JSON.parse(await gh(["api", "--paginate", "--slurp", path]));

async function mapPooled(items, size, work) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await work(items[index]);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, worker),
  );
  return results;
}

/**
 * Every signal, read through `gh` (args to stdout, rejecting on failure) and
 * `commitsSince` (a sha to the first-parent commit count on origin/staging,
 * or null when the clone cannot count it), at `now`.
 */
export async function collectSignals({ gh, commitsSince, now, scratch }) {
  const repo = "repos/{owner}/{repo}";
  const defaultBranch = (await ghJson(gh, repo)).default_branch;
  const workflows = (
    await ghPages(gh, `${repo}/actions/workflows?per_page=100`)
  )
    .flatMap((page) => page.workflows)
    .filter((workflow) => workflow.state === "active");
  const streaks = (
    await mapPooled(workflows, GH_CONCURRENCY, async (workflow) => {
      const { workflow_runs: runs } = await ghJson(
        gh,
        `${repo}/actions/workflows/${workflow.id}/runs?event=schedule&branch=${encodeURIComponent(defaultBranch)}&status=completed&per_page=${RUNS_READ}`,
      );
      return { name: workflow.name, ...failureStreak(runs) };
    })
  ).filter((streak) => streak.count >= STREAK_THRESHOLD);
  const dependabot = (
    await ghPages(gh, `${repo}/dependabot/alerts?state=open&per_page=100`)
  )
    .flat()
    .map((alert) => ({
      severity:
        alert.security_advisory?.severity ??
        alert.security_vulnerability?.severity ??
        "unknown",
      subject: `${[alert.dependency?.package?.name ?? "unknown package", alert.security_advisory?.ghsa_id].filter(Boolean).join(" ")} (${alert.dependency?.manifest_path ?? "no manifest"})`,
      opened: alert.created_at,
      url: alert.html_url,
    }));
  const codeScanning = (
    await ghPages(gh, `${repo}/code-scanning/alerts?state=open&per_page=100`)
  )
    .flat()
    .map((alert) => ({
      severity:
        alert.rule?.security_severity_level ??
        alert.rule?.severity ??
        "unknown",
      subject: `${alert.tool?.name ?? "unknown tool"} ${alert.rule?.id ?? "unknown rule"}`,
      opened: alert.created_at,
      url: alert.html_url,
    }));
  const review = lastReviewDay(join(scratch, "review-days"));
  const retro = lastRetro(scratch);
  const reviewName = review?.name ?? null;
  return {
    defaultBranch,
    streaks,
    dependabot,
    codeScanning,
    retro: { last: retro, days: retro === null ? null : daysSince(retro, now) },
    reviewDay: {
      last: reviewName,
      days: reviewName === null ? null : daysSince(reviewName, now),
      sha: review?.sha ?? null,
      commitsSince: review?.sha ? commitsSince(review.sha) : null,
    },
    week: dueThisWeek(retro, reviewName, now),
  };
}

const alertLines = (alerts) =>
  alerts.map(
    ({ severity, subject, opened, url }) =>
      `- ${severity} ${subject}, opened ${opened.slice(0, 10)}: ${url}`,
  );

const OFF_WEEK_DAY =
  "the review day, with the audit as its last phase (/review-day)";

const lastLine = (label, { last, days }) =>
  last === null
    ? `${label}: none on record.`
    : `${label}: ${last}, ${days} days ago.`;

function weekLine({ due, next, on }) {
  if (due === "review") return `Due this week: ${OFF_WEEK_DAY}.`;
  if (due === "retro") return "Due this week: the retro (/retro).";
  return `Due this week: neither. Next: ${next === "review" ? OFF_WEEK_DAY : "the retro (/retro)"}, due from ${on}.`;
}

/** The signals as the printed report. */
export function renderSignals(signals) {
  const { reviewDay } = signals;
  const out = [
    `Scheduled workflows on ${signals.defaultBranch} ending in ${STREAK_THRESHOLD} or more consecutive failures (${STREAK_THRESHOLD} is a working value):`,
    ...(signals.streaks.length === 0
      ? ["- none"]
      : signals.streaks.map(
          ({ name, count, atLeast, latest }) =>
            `- ${name}: ${count}${atLeast ? " or more" : ""} in a row, latest ${latest.html_url}`,
        )),
    `Open Dependabot alerts: ${signals.dependabot.length}`,
    ...alertLines(signals.dependabot),
    `Open code-scanning alerts: ${signals.codeScanning.length}`,
    ...alertLines(signals.codeScanning),
    weekLine(signals.week),
    lastLine("Last retro", signals.retro),
    lastLine("Last review day", reviewDay),
  ];
  if (reviewDay.sha !== null)
    out.push(
      reviewDay.commitsSince === null
        ? `  Its pinned sha ${reviewDay.sha} is not in this clone; no commit count.`
        : `  ${reviewDay.commitsSince} first-parent commits on origin/staging since its pinned sha ${reviewDay.sha.slice(0, 12)}.`,
    );
  else if (reviewDay.last !== null)
    out.push(
      "  No pinned sha (its FINAL/record.json is missing or names none); no commit count.",
    );
  return `${out.join("\n")}\n`;
}

/** `gh` with `args`, resolving to its stdout; rejects with its stderr. */
export function runGh(args) {
  return new Promise((resolve, reject) => {
    execFile(
      "gh",
      args,
      { encoding: "utf8", maxBuffer: 1 << 26 },
      (error, stdout, stderr) => {
        if (error)
          reject(
            new Error(
              `gh ${args.join(" ")} failed: ${(stderr || error.message).trim()}`,
            ),
          );
        else resolve(stdout);
      },
    );
  });
}

function primaryScratch() {
  const commonDirectory = execFileSync(
    "git",
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    { cwd: dirname(fileURLToPath(import.meta.url)), encoding: "utf8" },
  ).trim();
  return join(dirname(commonDirectory), "scratch");
}

function commitsOnStagingSince(sha) {
  try {
    return Number(
      execFileSync(
        "git",
        ["rev-list", "--first-parent", "--count", `${sha}..origin/staging`],
        {
          cwd: dirname(fileURLToPath(import.meta.url)),
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        },
      ).trim(),
    );
  } catch {
    return null;
  }
}

const USAGE =
  "Usage: node .claude/scripts/assessment-signals.mjs\n" +
  "Prints failing scheduled workflows, open Dependabot and code-scanning alerts,\n" +
  "and whether the retro or the off-week review day is due. Takes no arguments.\n";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.length > 2) {
    process.stderr.write(USAGE);
    process.exit(2);
  }
  try {
    const signals = await collectSignals({
      gh: runGh,
      commitsSince: commitsOnStagingSince,
      now: new Date(),
      scratch: primaryScratch(),
    });
    process.stdout.write(renderSignals(signals));
  } catch (error) {
    process.stderr.write(
      `assessment-signals: ${error.message}. Check that gh is logged in (gh auth status) and can read this repository's Actions runs and security alerts.\n`,
    );
    process.exit(1);
  }
}

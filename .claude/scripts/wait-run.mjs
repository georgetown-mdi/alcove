#!/usr/bin/env node
// Wait for one GitHub Actions run to complete with one API request per poll.
// `gh run watch` adds a request per job for its annotations, out of an hourly
// limit that every session of one account shares. It has no time limit of its
// own and runs under `timeout`; the line to run is in USAGE.
//
// A failed read is tried again at the next poll, except one that ends the wait
// at once: a 404, a 401, gh not starting, or a first read that fails with no
// HTTP status, while the caller is still there to see it. stdout gets the one
// result line; progress goes to stderr, only when the run's state or a failure's
// HTTP status (its first line when it has none) changes.
//
// Exit 0 success; 1 any other conclusion; 2 a usage error or one of those reads;
// 124 stopped by `timeout` (or SIGTERM, SIGINT) before the run completed.

import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

/** Seconds between two polls when --interval is not given. */
export const DEFAULT_INTERVAL_SECONDS = 60;

/** The exit status when the wait ends before the run does, as `timeout` reports it. */
export const NOT_COMPLETED_EXIT = 124;

const USAGE_EXIT = 2;
const MAX_INTERVAL_SECONDS = 3600;
const GH_TIMEOUT_MS = 60_000;
const POSITIVE_INTEGER = /^[1-9]\d*$/;
const REPOSITORY = /^[\w.-]+\/[\w.-]+$/;
// gh leaves the parentheses out when the answer's body is not JSON.
const HTTP_STATUS = /\(HTTP (\d{3})\)|^gh: HTTP (\d{3})\b/m;

/** The usage text; its indented command line is the form the session runs. */
export const USAGE = `Usage: node .claude/scripts/wait-run.mjs <run id> [--interval <seconds>] [--repo <owner/repo>] [--attempt <n>]

Waits until a GitHub Actions run completes, reading it with one request per
poll, then prints one line and exits:

  run <run id> attempt <n>: <conclusion>

It has no time limit of its own: run it under timeout. From the dev container,
start it as a background command, so its exit notifies the session:

  timeout 14400 node .claude/scripts/wait-run.mjs 1234567890

  <run id>             the run's databaseId, as gh run list prints it
  --interval SECONDS   time between polls (default: ${DEFAULT_INTERVAL_SECONDS})
  --repo OWNER/REPO    the run's repository (default: this checkout's)
  --attempt N          wait until attempt N completes: a re-run keeps its run
                       id, so without this the earlier attempt's result can be
                       reported
  -h, --help           print this help

A read that fails, such as one the API's rate limit refuses, is tried again at
the next poll. These end the wait at once: no such run, gh not installed, HTTP
401, and a first read that fails with no HTTP status, as when gh is not signed
in, there is no checkout and no --repo, or there is no network.

Exit 0: the conclusion is success. 1: any other conclusion. 2: a usage error, or
a read that ended the wait. 124: the timeout ended the wait first.
`;

/**
 * Read the command line: the run id, the interval in seconds, the repository
 * and the attempt, or `help`, or an `error` to print beside the usage.
 */
export function parseArgs(argv) {
  let runId;
  let repo;
  let attempt;
  let intervalSeconds = DEFAULT_INTERVAL_SECONDS;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "-h" || argument === "--help") return { help: true };
    if (["--interval", "--repo", "--attempt"].includes(argument)) {
      const value = argv[index + 1] ?? "";
      index += 1;
      if (argument === "--repo") {
        if (!REPOSITORY.test(value)) {
          return { error: `--repo takes owner/repo; got '${value}'.` };
        }
        repo = value;
      } else if (argument === "--attempt") {
        if (!POSITIVE_INTEGER.test(value)) {
          return {
            error: `--attempt takes a whole number from 1; got '${value}'.`,
          };
        }
        attempt = Number(value);
      } else {
        intervalSeconds = Number(value);
        if (!(intervalSeconds > 0 && intervalSeconds <= MAX_INTERVAL_SECONDS)) {
          return {
            error: `--interval takes a number of seconds above 0 and at most ${MAX_INTERVAL_SECONDS}; got '${value}'.`,
          };
        }
      }
      continue;
    }
    if (argument.startsWith("-")) {
      return { error: `unknown option '${argument}'.` };
    }
    if (runId !== undefined) {
      return { error: `one run only; got '${runId}' and '${argument}'.` };
    }
    if (!POSITIVE_INTEGER.test(argument)) {
      return { error: `'${argument}' is not a run id: pass its number.` };
    }
    runId = argument;
  }
  if (runId === undefined) return { error: "name the run to wait for." };
  return { runId, intervalSeconds, repo, attempt };
}

/** One request: the run's latest attempt, or the attempt `attempt` names. */
async function readRun({ repo, runId, attempt }) {
  const suffix = attempt === undefined ? "" : `/attempts/${attempt}`;
  const { stdout } = await promisify(execFile)(
    "gh",
    [
      "api",
      `repos/${repo ?? "{owner}/{repo}"}/actions/runs/${runId}${suffix}`,
      "--jq",
      "{status, conclusion, run_attempt}",
    ],
    { encoding: "utf8", timeout: GH_TIMEOUT_MS },
  );
  return JSON.parse(stdout);
}

/** What a failed read says: its first line, and the HTTP status it names. */
function failureOf(error) {
  const stderr = String(error.stderr ?? "").trim();
  const match = HTTP_STATUS.exec(stderr);
  return {
    reason: (stderr || error.message).split("\n")[0],
    status: match?.[1] ?? match?.[2],
  };
}

/** What to check when a failed read ends the wait; undefined to read again. */
function remedyFor({ code }, status, firstRead) {
  if (code === "ENOENT") return "Install gh, or put it on PATH";
  if (status === "401") return "Check that gh is signed in (gh auth status)";
  if (firstRead && status === undefined) {
    return "Check gh auth status, the network, and that this is a checkout or --repo names the repository";
  }
  return undefined;
}

/**
 * The completed `run`, or the `error` that ended the wait. `progress` records
 * whether a read has succeeded and why the last one failed.
 */
async function waitForRun({ runId, repo, attempt, intervalSeconds }, progress) {
  const every = `reading it every ${intervalSeconds} s`;
  let noted;
  const note = (state, text) => {
    if (state !== noted) process.stderr.write(`wait-run: ${text}\n`);
    noted = state;
  };
  const pause = () =>
    new Promise((resolve) => setTimeout(resolve, intervalSeconds * 1000));
  let readAttempt;
  let firstRead = true;
  for (;;) {
    let run;
    try {
      run = await readRun({ repo, runId, attempt: readAttempt });
    } catch (error) {
      const { reason, status } = failureOf(error);
      if (status === "404") {
        return {
          error: `GitHub shows no run ${runId} in ${repo ?? "this repository"}. Check the id and --repo, and that gh can read the repository.`,
        };
      }
      const remedy = remedyFor(error, status, firstRead);
      if (remedy !== undefined) {
        return {
          error: `could not read run ${runId} (${reason}). ${remedy}, then start the wait again.`,
        };
      }
      firstRead = false;
      progress.reason = reason;
      note(
        `unread ${status ?? reason}`,
        `could not read run ${runId} (${reason}); ${every}.`,
      );
      await pause();
      continue;
    }
    firstRead = false;
    progress.read = true;
    // A later attempt exists, so the one asked for has its own address.
    if (readAttempt === undefined && run.run_attempt > attempt) {
      readAttempt = attempt;
      continue;
    }
    const reached = attempt === undefined || run.run_attempt >= attempt;
    if (reached && run.status === "completed") return { run };
    note(
      `${run.run_attempt} ${run.status}`,
      reached
        ? `run ${runId} attempt ${run.run_attempt} is ${run.status}; ${every}.`
        : `run ${runId} is at attempt ${run.run_attempt}, waiting for attempt ${attempt}; ${every}.`,
    );
    await pause();
  }
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.help) {
    process.stdout.write(USAGE);
    return;
  }
  if (parsed.error !== undefined) {
    process.stderr.write(
      `wait-run: ${parsed.error} Run with --help for usage.\n`,
    );
    process.exitCode = USAGE_EXIT;
    return;
  }

  const progress = { read: false, reason: "gh has not answered" };
  const stop = () => {
    process.stderr.write(
      progress.read
        ? `wait-run: run ${parsed.runId} has not completed; start the wait again to keep waiting.\n`
        : `wait-run: the wait ended before run ${parsed.runId} was read (${progress.reason}); start it again.\n`,
    );
    process.exit(NOT_COMPLETED_EXIT);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);

  const { run, error } = await waitForRun(parsed, progress);
  if (error !== undefined) {
    process.stderr.write(`wait-run: ${error}\n`);
    process.exitCode = USAGE_EXIT;
    return;
  }
  process.stdout.write(
    `run ${parsed.runId} attempt ${run.run_attempt}: ${run.conclusion}\n`,
  );
  process.exitCode = run.conclusion === "success" ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();

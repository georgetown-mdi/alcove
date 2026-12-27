#!/usr/bin/env node
// Watch pull requests for the events a session acts on -- CI finishing on the
// head, a job waiting on a deployment approval, a merge conflict, a merge, a
// close -- and exit at the first poll that finds one not already reported, so
// the session is notified instead of polling. It runs in the background under `timeout`, the bound
// block-sleep-poll.mjs requires, and has no timeout of its own; the line to run
// is in USAGE.
//
// One run follows all of a session's PRs. The PRs named in its `--list` file
// are read at every poll, so a PR added to the file while the watch runs is
// watched from the next poll on. `--add` appends to the file, one PR or flag
// with its PR per line, and exits. Each session has a list of its own.
//
// Some events do not wake the session:
//
//   - A PR that is not a draft reports no ci-green: there is nothing left to do
//     on it but merge. Its ci-red is still reported.
//   - A `merged` or `closed` of a PR not named with `--parent <pr>` (one a
//     stacked branch sits on, or queued work waits on) is appended to the log
//     file (`--log`, by default scratch/watch-prs.logged in the primary
//     checkout), its event line as it would print, and the watch goes on, even
//     when no other PR is left in it. Every exit that prints an event also
//     prints the logged lines after it and empties the log. A parent's
//     `merged` and `closed` exit, as does one still in the log when its PR is
//     named a parent afterwards.
//   - A draft named with `--mark-ready <pr>@<sha>` whose CI turns green on that
//     head is marked ready by the watch itself instead of a ci-green: it reads
//     the PR again through block-premature-pr-ready.mjs's `viewPullRequest`,
//     runs that hook's `gateFindings`, which pass a PR in another repository,
//     and runs `gh pr ready` when none fails, noting it on stderr. A failed
//     check or a failed `gh pr ready` prints `ready-refused`, with the findings
//     on stderr. A head other than <sha> voids the flag: that head reports
//     ci-green as an unflagged PR's would. A read that fails, a head that moved
//     between the two reads, or a second read whose only finding is CI still
//     pending (the hook's `ciPending`) holds the PR until the next poll.
//
// A job waiting on an environment's required reviewer has the status WAITING in
// the `gh pr view` rollup, so finding it takes no call of its own. It is
// reported as approval-waiting, on a draft or not, while other checks still
// run. A wait timer would show the same status.
//
// Each poll reads every PR this run has not yet seen merged through `gh pr view
// --json`, and a draft whose checks all passed also through `gh api` for the
// head's workflow runs. An unfinished run holds the ci-green: for a few seconds
// after `gh run rerun` the rollup lists none of the rerun workflow's checks. A
// PR whose read fails is skipped for that poll with a note on stderr, and the
// watch goes on; a failed workflow-runs read holds only that poll's ci-green,
// with a note, and the PR's other events are still reported.
//
// The rollup leaves out a run started by hand (`workflow_dispatch`). A finished
// run it leaves out, with a conclusion not in PASSING_CONCLUSIONS, is reported
// as ci-red under the run's name in place of the ci-green or the mark-ready,
// unless a run of the same workflow for the same event, created later on that
// head, passed: a hand-started run and a pull_request run need not run the same
// jobs. A rerun replaces its run's earlier attempt. A PR that is ready, or whose
// ci-green is already recorded, is not read for its workflow runs, so a failure
// there is not reported.
//
// Reported events are recorded in the state file, one key per line:
// `<owner/repo>#<n> <event> <sha>`, the sha the head's (or, for `merged`, the
// merge commit's), so a re-armed watch does not report them again and a new
// head reports its own CI result. A ci key adds a hash of the head's completed
// check runs with their completion times, so a rerun on the same head is
// reported; the ci-red of a run the rollup leaves out hashes the failed runs'
// ids and attempts instead. An approval-waiting key has the job's id in place
// of that hash, and a rerun's job has a new id. A conflict is suppressed while
// any conflict key for its PR is recorded; seeing the PR mergeable deletes
// those keys. A `--mark-ready` PR
// records `<owner/repo>#<n> mark-ready <sha> <hash>` once it is marked ready,
// so that is not done twice for one CI result. A refusal records
// `<owner/repo>#<n> ready-refused <sha> <hash>`, the hash of its findings other
// than a pending CI, and not the mark-ready key: each later poll reads the PR
// again, marks it ready once the refusal's cause is fixed, and wakes only for a
// refusal not already reported. Concurrent watches merge their writes: a poll
// re-reads the file and applies only its own additions and deletions, but a
// write racing another can still lose one.
//
// Exit 0 an event was printed, or `--add` wrote the list; 2 a usage error, or an
// unusable state file or list.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  ciPending,
  gateFindings,
  viewPullRequest,
} from "../hooks/block-premature-pr-ready.mjs";

/** Seconds between two polls when --interval is not given. */
export const DEFAULT_INTERVAL_SECONDS = 120;

/** The fields each poll reads from `gh pr view --json`. */
export const VIEW_FIELDS =
  "state,isDraft,mergeable,headRefOid,mergeCommit,statusCheckRollup,url";

/** The fields each read of the head's workflow runs keeps. */
export const RUN_FIELDS =
  "id,workflow_id,event,name,status,conclusion,run_attempt,created_at";

/** Check conclusions that do not count as a failure. */
export const PASSING_CONCLUSIONS = new Set(["SUCCESS", "SKIPPED", "NEUTRAL"]);

const USAGE_EXIT = 2;
const MAX_INTERVAL_SECONDS = 3600;
const GH_TIMEOUT_MS = 60_000;
const FINGERPRINT_LENGTH = 12;
const PENDING_STATUS_STATES = new Set(["PENDING", "EXPECTED"]);
const PR_ARGUMENT = /^(?:([\w.-]+\/[\w.-]+)#)?([1-9]\d*)$/;
const PR_URL = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/\d+/;
const JOB_URL =
  /^(https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/actions\/runs\/\d+)\/job\/(\d+)$/;
const RUN_ID_URL = /\/actions\/runs\/(\d+)(?:\/|$)/;
const MARK_READY_ARGUMENT = /^(.+)@([0-9a-f]{7,40})$/;
const LOG_FILE_NAME = "watch-prs.logged";

/** The usage text; its indented command line is the form the session runs. */
export const USAGE = `Usage: node .claude/scripts/watch-prs.mjs [<pr> ...] [--parent <pr>] [--mark-ready <pr>@<sha>] [--list <file>] [--interval <seconds>] [--state <file>] [--log <file>]
       node .claude/scripts/watch-prs.mjs --add --list <file> [<pr> ...] [--parent <pr>] [--mark-ready <pr>@<sha>]

Polls the pull requests and exits 0 at the first poll that finds an event not
already reported, printing one line per new event:

  ci-green <pr> <head sha>                     every check and workflow run on the head
                                               completed, none failed; not for a
                                               PR that is already ready
  approval-waiting <pr> <head sha> <run url> <job name>
                                               a job waits for a deployment
                                               approval, given at the run url
  ci-red <pr> <head sha> <failed names>        every check on the head completed, some
                                               failed; or, on a draft, a workflow run
                                               the check list leaves out, such as one
                                               started by hand, failed. Without
                                               --mark-ready, such a run is not looked
                                               for once ci-green has been reported for
                                               the same check results
  conflict <pr>                                the PR cannot merge because of a conflict
  merged <pr> <merge commit sha>               a --parent PR merged
  closed <pr>                                  a --parent PR closed
  ready-refused <pr> <head sha> <conditions>   a --mark-ready PR went green, but a
                                               readiness condition or gh pr ready
                                               failed; the findings are on stderr

then the merged and closed lines of other PRs logged since the last exit. Such a
merge or close does not end the watch, even when no other PR is left in it.

A session runs one watch over all its PRs. Put them in a list file of the
session's own, start the watch as a background command under timeout, so its
exit notifies the session, and start it again with the same line after every
exit:

  node .claude/scripts/watch-prs.mjs --add --list scratch/<session>.prs 2835 some-org/some-fork#7
  timeout 14400 node .claude/scripts/watch-prs.mjs --list scratch/<session>.prs

To add a PR, or a flag for one, while the watch runs, run --add again. Leave the
watch running: it reads the list at every poll, so it takes the PR in at the
next one. A watch started without --list takes in no PR later.

  node .claude/scripts/watch-prs.mjs --add --list scratch/<session>.prs 2840 --parent 2835 --mark-ready 2840@<sha>

  <pr>                 N for a PR in this repository, or owner/repo#N
  --parent PR          watch PR, and wake on its merge or close: a stacked branch
                       sits on it, or queued work waits on it
  --mark-ready PR@SHA  watch PR, and mark it ready when CI is green on head SHA
                       and every check block-premature-pr-ready.mjs runs passes;
                       the last SHA given for a PR counts, the list's after the
                       command line's
  --list FILE          also watch the PRs in FILE, read again at every poll: one
                       <pr>, --parent <pr> or --mark-ready <pr>@<sha> per line
  --add                append the PRs named on this line to the --list file, and
                       exit without watching
  --interval SECONDS   time between polls (default: ${DEFAULT_INTERVAL_SECONDS})
  --state FILE         the reported-events file (default: scratch/watch-prs.reported
                       in the primary checkout)
  --log FILE           where other PRs' merges and closes wait for the next exit
                       (default: ${LOG_FILE_NAME} beside the state file)
  -h, --help           print this help

A flag names its PR as the PR is named elsewhere on the line or in the list.

It has no timeout of its own: exit 124 is timeout's, and means no event
happened; start it again. Exit 2: a usage error, or an unusable state file or
list.
`;

/** Add a PR to `prs` once, keyed by its label; the entry `prs` holds. */
function addPr(prs, label) {
  const match = PR_ARGUMENT.exec(label);
  if (match === null) return null;
  const known = prs.find((pr) => pr.label === label);
  if (known !== undefined) return known;
  const pr = { label, repo: match[1], number: Number(match[2]) };
  prs.push(pr);
  return pr;
}

/**
 * Read the command line: the PRs, each `parent` or with the `readyAt` sha a
 * flag gave it, the interval, the state, log and list files, and whether to
 * `add` the PRs to the list, or `help`, or an `error` to print beside the usage.
 */
export function parseArgs(argv) {
  const prs = [];
  let intervalSeconds = DEFAULT_INTERVAL_SECONDS;
  let statePath;
  let logPath;
  let listPath;
  let add = false;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "-h" || argument === "--help") return { help: true };
    if (argument === "--interval") {
      const value = Number(argv[index + 1]);
      if (
        !Number.isFinite(value) ||
        value <= 0 ||
        value > MAX_INTERVAL_SECONDS
      ) {
        return {
          error: `--interval takes a number of seconds above 0 and at most ${MAX_INTERVAL_SECONDS}; got '${argv[index + 1] ?? ""}'.`,
        };
      }
      intervalSeconds = value;
      index += 1;
      continue;
    }
    if (argument === "--add") {
      add = true;
      continue;
    }
    if (["--state", "--log", "--list"].includes(argument)) {
      const value = argv[index + 1];
      if (value === undefined || value === "") {
        return { error: `${argument} takes a file path.` };
      }
      if (argument === "--state") statePath = value;
      else if (argument === "--log") logPath = value;
      else listPath = value;
      index += 1;
      continue;
    }
    if (argument === "--parent") {
      const pr = addPr(prs, argv[index + 1] ?? "");
      if (pr === null) {
        return {
          error: `--parent takes a pull request, N or owner/repo#N; got '${argv[index + 1] ?? ""}'.`,
        };
      }
      pr.parent = true;
      index += 1;
      continue;
    }
    if (argument === "--mark-ready") {
      const match = MARK_READY_ARGUMENT.exec(argv[index + 1] ?? "");
      const pr = match === null ? null : addPr(prs, match[1]);
      if (pr === null) {
        return {
          error: `--mark-ready takes <pr>@<head sha>, the sha in lowercase hex of 7 to 40 digits; got '${argv[index + 1] ?? ""}'.`,
        };
      }
      pr.readyAt = match[2];
      index += 1;
      continue;
    }
    if (argument.startsWith("-")) {
      return { error: `unknown option '${argument}'.` };
    }
    if (addPr(prs, argument) === null) {
      return {
        error: `'${argument}' is not a pull request: pass N or owner/repo#N.`,
      };
    }
  }
  if (add && listPath === undefined) {
    return { error: "--add takes the watch's list: name it with --list." };
  }
  if (prs.length === 0 && (add || listPath === undefined)) {
    return { error: "name one or more pull requests." };
  }
  return { prs, intervalSeconds, statePath, logPath, listPath, add };
}

const LIST_LINE = /^(?:(--parent|--mark-ready)\s+)?([^\s-]\S*)$/;

/** The list-file lines that name `prs` with their flags. */
export function listLines(prs) {
  return prs.flatMap(({ label, parent, readyAt }) => [
    label,
    ...(parent ? [`--parent ${label}`] : []),
    ...(readyAt === undefined ? [] : [`--mark-ready ${label}@${readyAt}`]),
  ]);
}

/** A list file that cannot be read, or holds a line that names no PR. */
class ListError extends Error {}

/**
 * Append `prs` with their flags to the list file, one PR or flag per line,
 * after a line break when its last line has none.
 */
export function addToList(listPath, prs) {
  mkdirSync(dirname(listPath), { recursive: true });
  const current = existsSync(listPath) ? readFileSync(listPath, "utf8") : "";
  const start = current === "" || current.endsWith("\n") ? "" : "\n";
  appendFileSync(listPath, `${start}${listLines(prs).join("\n")}\n`);
}

/**
 * `prs` and the PRs the list file names, as one list, a flag in the file added
 * to the PR of the same name; an absent file names none. Throws a ListError on
 * a line that does not name a PR, so no PR goes unwatched unnoticed.
 */
export function withListed(prs, listPath) {
  const merged = prs.map((pr) => ({ ...pr }));
  if (listPath === undefined) return merged;
  let lines;
  try {
    lines = readState(listPath);
  } catch (error) {
    throw new ListError(`cannot read the list ${listPath}: ${error.message}`);
  }
  for (const line of lines) {
    const words = LIST_LINE.exec(line.trim());
    const { error, prs: named } =
      words === null
        ? { error: "it is not a PR or a flag with its PR." }
        : parseArgs(words.slice(1).filter((word) => word !== undefined));
    if (error !== undefined) {
      throw new ListError(
        `cannot read '${line}' in the list ${listPath}: ${error}`,
      );
    }
    for (const { label, ...flags } of named) {
      const pr = addPr(merged, label);
      if (flags.parent) pr.parent = true;
      if (flags.readyAt !== undefined) pr.readyAt = flags.readyAt;
    }
  }
  return merged;
}

function displayName(check) {
  const name = check.name ?? check.context ?? "unnamed check";
  return String(name).replace(/[^\x20-\x7e]/g, "?");
}

function fingerprintOf(lines) {
  return createHash("sha256")
    .update(lines.join("\n"))
    .digest("hex")
    .slice(0, FINGERPRINT_LENGTH);
}

/**
 * The CI result on the head the rollup describes: `pending` while a check has
 * not completed or none is registered, else `green` or `red` with the failed
 * check names, sorted, and a fingerprint of the runs. Only the latest run of
 * each check counts, a check being a workflow's job name or a status context.
 */
export function ciResult(rollup) {
  const checks = rollup ?? [];
  if (checks.length === 0) return { result: "pending" };
  const latest = new Map();
  for (const check of checks) {
    let conclusion;
    if (check.__typename === "StatusContext" || check.status === undefined) {
      if (PENDING_STATUS_STATES.has(check.state)) return { result: "pending" };
      conclusion = check.state;
    } else {
      if (check.status !== "COMPLETED") return { result: "pending" };
      conclusion = check.conclusion;
    }
    const name = displayName(check);
    const identity = `${check.workflowName ?? ""}\t${name}`;
    const finished = check.completedAt ?? check.startedAt ?? "";
    const previous = latest.get(identity);
    if (previous === undefined || finished >= previous.finished) {
      latest.set(identity, { name, conclusion, finished });
    }
  }
  const failed = new Set();
  const runs = [];
  for (const [identity, { name, conclusion, finished }] of latest) {
    if (!PASSING_CONCLUSIONS.has(conclusion)) failed.add(name);
    runs.push(`${identity}\t${conclusion}\t${finished}`);
  }
  const fingerprint = fingerprintOf(runs.sort());
  if (failed.size === 0) return { result: "green", fingerprint };
  return { result: "red", failed: [...failed].sort(), fingerprint };
}

function createdAfter(run, other) {
  if (run.created_at === other.created_at) return run.id > other.id;
  return run.created_at > other.created_at;
}

/**
 * The failures among the head's workflow runs that the rollup lists no check
 * of: the latest-created run of each workflow and event, when it completed
 * without passing.
 */
function unlistedFailures(runs, rollup) {
  const listed = new Set(
    rollup.flatMap(
      (check) => RUN_ID_URL.exec(check.detailsUrl ?? "")?.[1] ?? [],
    ),
  );
  const latest = new Map();
  for (const run of runs) {
    const held = latest.get(`${run.workflow_id} ${run.event}`);
    if (held === undefined || createdAfter(run, held)) {
      latest.set(`${run.workflow_id} ${run.event}`, run);
    }
  }
  return [...latest.values()].filter(
    (run) =>
      !listed.has(String(run.id)) &&
      !PASSING_CONCLUSIONS.has(run.conclusion?.toUpperCase()),
  );
}

/** The rollup's jobs waiting on an approval: run URL, job id, and name. */
function waitingJobs(rollup) {
  return (rollup ?? []).flatMap((check) => {
    const url = JOB_URL.exec(check.detailsUrl ?? "");
    if (check.status !== "WAITING" || url === null) return [];
    return [{ run: url[1], job: url[2], name: displayName(check) }];
  });
}

function repoOf(pr, view) {
  return PR_URL.exec(view.url ?? "")?.[1] ?? pr.repo ?? "";
}

/**
 * What one PR's `gh pr view` shows: its candidate events, each with the line
 * to print and its state-file key, whether it was seen mergeable, and whether
 * it has `merged`. A merge or close is `logged` unless the PR is a parent. A
 * green rollup counts only once `workflowRuns` shows every run on the head
 * finished, and becomes a ci-red when one the rollup leaves out failed. The
 * runs are not read when `recorded(key)` says the green key is already
 * recorded, or when the PR is not a draft, which reports no ci-green. When that
 * read throws, `warn` is told and only the ci-green is held. On a
 * `readyAt` PR whose head is that sha, the green event is a `markReady` request
 * for the poll to carry out, with the prefix of the key a refusal records.
 */
export function prEvents(
  pr,
  view,
  workflowRuns = ghWorkflowRuns,
  { recorded = () => false, warn = () => {} } = {},
) {
  const repo = repoOf(pr, view);
  const prKey = `${repo}#${pr.number}`;
  const head = view.headRefOid;
  const logged = pr.parent !== true;
  if (view.state === "MERGED") {
    const merge = view.mergeCommit?.oid ?? "";
    return {
      prKey,
      mergeable: false,
      merged: true,
      events: [
        {
          line: `merged ${pr.label} ${merge}`,
          key: `${prKey} merged ${merge}`,
          logged,
        },
      ],
    };
  }
  if (view.state === "CLOSED") {
    return {
      prKey,
      mergeable: false,
      merged: false,
      events: [
        { line: `closed ${pr.label}`, key: `${prKey} closed ${head}`, logged },
      ],
    };
  }
  const events = [];
  if (view.mergeable === "CONFLICTING") {
    events.push({
      line: `conflict ${pr.label}`,
      key: `${prKey} conflict ${head}`,
      conflict: true,
    });
  }
  for (const { run, job, name } of waitingJobs(view.statusCheckRollup)) {
    events.push({
      line: `approval-waiting ${pr.label} ${head} ${run} ${name}`,
      key: `${prKey} approval-waiting ${head} ${job}`,
    });
  }
  const ci = ciResult(view.statusCheckRollup);
  if (ci.result === "green" && view.isDraft !== false) {
    const armed = pr.readyAt !== undefined && head.startsWith(pr.readyAt);
    const key = armed
      ? `${prKey} mark-ready ${head} ${ci.fingerprint}`
      : `${prKey} ci-green ${head} ${ci.fingerprint}`;
    const runs = recorded(key)
      ? []
      : finishedRuns(pr, workflowRuns, repo, head, warn);
    const failed =
      runs === null ? [] : unlistedFailures(runs, view.statusCheckRollup);
    if (failed.length > 0) {
      const names = [...new Set(failed.map(displayName))].sort();
      const attempts = failed.map((run) => `${run.id}:${run.run_attempt}`);
      events.push({
        line: `ci-red ${pr.label} ${head} ${names.join(", ")}`,
        key: `${prKey} ci-red ${head} ${fingerprintOf(attempts.sort())}`,
      });
    } else if (runs !== null) {
      if (armed) {
        events.push({
          key,
          markReady: { pr, head },
          refusedPrefix: `${prKey} ready-refused ${head}`,
        });
      } else {
        if (pr.readyAt !== undefined && !recorded(key)) {
          warn(
            `watch-prs: ${pr.label}'s head is ${head}, not ${pr.readyAt} as --mark-ready named, so it is reported, not marked ready.\n`,
          );
        }
        events.push({ line: `ci-green ${pr.label} ${head}`, key });
      }
    }
  } else if (ci.result === "red") {
    events.push({
      line: `ci-red ${pr.label} ${head} ${ci.failed.join(", ")}`,
      key: `${prKey} ci-red ${head} ${ci.fingerprint}`,
    });
  }
  return {
    prKey,
    mergeable: view.mergeable === "MERGEABLE",
    merged: false,
    events,
  };
}

/**
 * Mark a `--mark-ready` PR ready once the readiness checks pass: `readiness`
 * reads it afresh and runs the hook's checks, and `markReady` runs `gh pr
 * ready`. Returns `{ hold }` to try again next poll, `{ done }` when nothing
 * is printed, or `{ line, refusal }` for a ready-refused event, `refusal`
 * hashing its findings other than a pending CI.
 */
export function carryOutMarkReady(
  { pr, head },
  { readiness = hookReadiness, markReady = ghMarkReady, warn = () => {} } = {},
) {
  let fresh;
  try {
    fresh = readiness(pr);
  } catch (error) {
    const reason = String(error?.message ?? error).split("\n")[0];
    warn(
      `watch-prs: could not read ${pr.label} to mark it ready (${reason}); trying again next poll.\n`,
    );
    return { hold: true };
  }
  if (fresh.head !== head) {
    warn(
      `watch-prs: ${pr.label}'s head moved from ${head} to ${fresh.head}; not marking it ready.\n`,
    );
    return { hold: true };
  }
  if (!fresh.isDraft) return { done: true };
  const refuse = (findings, keyed = findings) => {
    warn(
      `watch-prs: ${pr.label} was not marked ready at ${head}:\n` +
        findings.map((finding) => `- ${finding}\n`).join(""),
    );
    const conditions = findings.map((finding) => finding.split(":")[0]);
    return {
      line: `ready-refused ${pr.label} ${head} ${conditions.join(", ")}`,
      refusal: createHash("sha256")
        .update(keyed.join("\n"))
        .digest("hex")
        .slice(0, FINGERPRINT_LENGTH),
    };
  };
  const settled = fresh.ciPending
    ? fresh.findings.filter((finding) => !finding.startsWith("CI:"))
    : fresh.findings;
  if (fresh.findings.length > 0 && settled.length === 0) {
    warn(
      `watch-prs: read again, ${pr.label}'s CI at ${head} is still pending; trying again next poll.\n`,
    );
    return { hold: true };
  }
  if (settled.length > 0) return refuse(fresh.findings, settled);
  try {
    markReady(pr);
  } catch (error) {
    const reason = String(error?.message ?? error).split("\n")[0];
    return refuse([`gh pr ready: ${reason}`]);
  }
  warn(`watch-prs: marked ${pr.label} ready at ${head}.\n`);
  return { done: true };
}

/**
 * Read one PR as block-premature-pr-ready.mjs reads it and make that hook's
 * decision: its head, whether it is a draft, the findings the hook would
 * refuse on, and whether its CI is pending. Throws when gh cannot read it.
 */
export function hookReadiness({ repo, number }) {
  const cwd = process.cwd();
  const viewed = viewPullRequest(cwd, {
    selector: String(number),
    repo: repo ?? null,
    ghRepo: null,
  });
  if (viewed.error !== undefined) throw new Error(viewed.error);
  const { pr } = viewed;
  return {
    head: pr.headRefOid,
    isDraft: pr.isDraft,
    findings: gateFindings(pr, cwd),
    ciPending: ciPending(pr),
  };
}

/** Run `gh pr ready` on one PR; throws when gh fails. */
export function ghMarkReady({ repo, number }) {
  const args = ["pr", "ready", String(number)];
  if (repo !== undefined) args.push("--repo", repo);
  runGh(args);
}

/** The head's workflow runs; null while one is unfinished or the read fails. */
function finishedRuns(pr, workflowRuns, repo, head, warn) {
  try {
    const runs = workflowRuns({ repo: repo || undefined, sha: head });
    return runs.every((run) => run.status === "completed") ? runs : null;
  } catch (error) {
    const reason = String(error?.message ?? error).split("\n")[0];
    warn(
      `watch-prs: could not read the workflow runs of ${pr.label} (${reason}); holding its ci-green until the next poll.\n`,
    );
    return null;
  }
}

/** The recorded keys in the state file; an absent file records none. */
export function readState(path) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  return text.split("\n").filter((line) => line !== "");
}

function writeState(path, keys) {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, keys.length === 0 ? "" : `${keys.join("\n")}\n`);
  renameSync(temporary, path);
}

function runGh(args) {
  try {
    return execFileSync("gh", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: GH_TIMEOUT_MS,
    });
  } catch (error) {
    const detail = String(error.stderr ?? "")
      .trim()
      .split("\n")[0];
    throw new Error(detail || error.message);
  }
}

/**
 * Read one PR through `gh pr view`; `repo` is undefined for this repository.
 * Throws when gh fails or prints something that is not JSON.
 */
export function ghView({ repo, number }) {
  const args = ["pr", "view", String(number), "--json", VIEW_FIELDS];
  if (repo !== undefined) args.push("--repo", repo);
  return JSON.parse(runGh(args));
}

/**
 * The workflow runs on the commit `sha`, each with the fields RUN_FIELDS names
 * as the REST API gives them, read through `gh api`; `repo` is undefined for
 * this repository. Throws when gh fails.
 */
export function ghWorkflowRuns({ repo, sha }) {
  const path = `repos/${repo ?? "{owner}/{repo}"}/actions/runs?head_sha=${sha}&per_page=100`;
  const output = runGh([
    "api",
    "--paginate",
    "--jq",
    `.workflow_runs[] | {${RUN_FIELDS}}`,
    path,
  ]);
  return output
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line));
}

/** The log file beside a state file, where `--log` names none. */
export function defaultLogPath(statePath) {
  return join(dirname(statePath), LOG_FILE_NAME);
}

/** The lines in the log file, which is left empty; an absent file holds none. */
export function takeLogged(path) {
  const taken = `${path}.${process.pid}.taken`;
  try {
    renameSync(path, taken);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  const lines = readState(taken);
  rmSync(taken, { force: true });
  return lines;
}

/**
 * One poll over every PR: the new events' lines and the PRs seen merged, after
 * recording their keys, appending the logged events to the log file, carrying
 * out each mark-ready request, and deleting the conflict keys of a PR seen
 * mergeable. A parent's event is new while its line is still in the log file.
 */
export function poll({
  prs,
  statePath,
  logPath = defaultLogPath(statePath),
  view = ghView,
  workflowRuns = ghWorkflowRuns,
  readiness = hookReadiness,
  markReady = ghMarkReady,
  warn,
}) {
  let keys = readState(statePath);
  const added = new Set();
  const removed = new Set();
  const remove = (predicate) => {
    for (const key of keys.filter(predicate)) removed.add(key);
    keys = keys.filter((key) => !predicate(key));
  };
  const lines = [];
  const logged = [];
  const merged = [];
  const waiting = readState(logPath);
  for (const pr of prs) {
    let shown;
    try {
      shown = prEvents(pr, view(pr), workflowRuns, {
        recorded: (key) => keys.includes(key),
        warn,
      });
    } catch (error) {
      const reason = String(error?.message ?? error).split("\n")[0];
      warn(
        `watch-prs: could not read ${pr.label} (${reason}); trying again next poll.\n`,
      );
      continue;
    }
    if (shown.merged) merged.push(pr);
    const conflictPrefix = `${shown.prKey} conflict `;
    if (shown.mergeable) remove((key) => key.startsWith(conflictPrefix));
    for (const event of shown.events) {
      const reported = event.conflict
        ? keys.some((key) => key.startsWith(conflictPrefix))
        : keys.includes(event.key);
      const unseen = event.logged === false && waiting.includes(event.line);
      if (reported && !unseen) continue;
      let { key, line } = event;
      if (event.markReady !== undefined) {
        const outcome = carryOutMarkReady(event.markReady, {
          readiness,
          markReady,
          warn,
        });
        if (outcome.hold) continue;
        line = outcome.line;
        if (outcome.refusal !== undefined) {
          key = `${event.refusedPrefix} ${outcome.refusal}`;
          if (keys.includes(key)) continue;
        }
      }
      if (!reported) {
        keys = [...keys, key];
        added.add(key);
      }
      if (line === undefined) continue;
      if (event.logged) logged.push(line);
      else lines.push(line);
    }
  }
  if (logged.length > 0) {
    mkdirSync(dirname(logPath), { recursive: true });
    appendFileSync(logPath, `${logged.join("\n")}\n`);
  }
  if (added.size > 0 || removed.size > 0) {
    const current = readState(statePath).filter((key) => !removed.has(key));
    writeState(statePath, [
      ...current,
      ...[...added].filter((key) => !current.includes(key)),
    ]);
  }
  return { lines, merged };
}

/**
 * Poll until a poll finds a new event, and return the event lines followed by
 * the logged ones. The PRs are `prs` and those in the list file, read again at
 * each poll; one seen merged is not read again, unless it is named a parent
 * afterwards. `polls` bounds the number of polls for a test; past it the watch
 * returns null.
 */
export async function watch({
  prs,
  listPath,
  statePath,
  logPath = defaultLogPath(statePath),
  intervalSeconds = DEFAULT_INTERVAL_SECONDS,
  view = ghView,
  workflowRuns = ghWorkflowRuns,
  readiness = hookReadiness,
  markReady = ghMarkReady,
  warn = (text) => process.stderr.write(text),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  polls = Infinity,
}) {
  const finished = new Set();
  const watchedAs = ({ label, parent }) => `${label} ${parent === true}`;
  for (let count = 0; count < polls; count += 1) {
    if (count > 0) await sleep(intervalSeconds * 1000);
    const { lines, merged } = poll({
      prs: withListed(prs, listPath).filter(
        (pr) => !finished.has(watchedAs(pr)),
      ),
      statePath,
      logPath,
      view,
      workflowRuns,
      readiness,
      markReady,
      warn,
    });
    if (lines.length > 0) {
      const logged = takeLogged(logPath);
      return [...lines, ...logged.filter((line) => !lines.includes(line))];
    }
    for (const pr of merged) finished.add(watchedAs(pr));
  }
  return null;
}

/** The default state file: scratch/watch-prs.reported in the primary checkout. */
export function defaultStatePath() {
  const scriptDirectory = dirname(fileURLToPath(import.meta.url));
  const commonDirectory = execFileSync(
    "git",
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    { cwd: scriptDirectory, encoding: "utf8" },
  ).trim();
  return join(dirname(commonDirectory), "scratch", "watch-prs.reported");
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.length === 0) {
    process.stderr.write(USAGE);
    process.exitCode = USAGE_EXIT;
    return;
  }
  const parsed = parseArgs(argv);
  if (parsed.help) {
    process.stdout.write(USAGE);
    return;
  }
  if (parsed.error !== undefined) {
    process.stderr.write(`watch-prs: ${parsed.error}\n\n${USAGE}`);
    process.exitCode = USAGE_EXIT;
    return;
  }
  const fail = (message) => {
    process.stderr.write(`watch-prs: ${message}\n`);
    process.exitCode = USAGE_EXIT;
  };
  if (parsed.add) {
    const listPath = resolve(parsed.listPath);
    try {
      addToList(listPath, parsed.prs);
    } catch (error) {
      fail(`cannot write the list ${listPath}: ${error.message}.`);
      return;
    }
    process.stdout.write(
      `added ${parsed.prs.map((pr) => pr.label).join(", ")} to ${listPath}; a watch running with this --list reads it at its next poll\n`,
    );
    return;
  }
  const statePath = parsed.statePath ?? defaultStatePath();
  try {
    readState(statePath);
  } catch (error) {
    fail(
      `cannot read the state file ${statePath}: ${error.message}. Pass a readable file with --state.`,
    );
    return;
  }
  const logPath = parsed.logPath ?? defaultLogPath(statePath);
  try {
    if (withListed(parsed.prs, parsed.listPath).length === 0) {
      fail(
        `the list ${resolve(parsed.listPath)} names no pull request. Add one with --add, then start the watch.`,
      );
      return;
    }
  } catch (error) {
    fail(error.message);
    return;
  }
  let lines;
  try {
    lines = await watch({
      prs: parsed.prs,
      listPath: parsed.listPath,
      statePath,
      logPath,
      intervalSeconds: parsed.intervalSeconds,
    });
  } catch (error) {
    fail(
      error instanceof ListError
        ? error.message
        : `cannot use the state file ${statePath} or the log file ${logPath}: ${error.message}. Pass writable files with --state and --log.`,
    );
    return;
  }
  process.stdout.write(`${lines.join("\n")}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();

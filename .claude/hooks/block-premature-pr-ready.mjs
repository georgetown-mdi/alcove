#!/usr/bin/env node
// PreToolUse hook on Bash: refuse `gh pr ready` until the pull request is in
// order, so marking a draft ready rests on a check rather than on memory. It
// refuses unless all four hold, naming each that fails and its fix:
//
//   1. CI: the head's statusCheckRollup, read fresh, has a check registered and
//      none failing or pending. A check run more than once (a rerun, or one run
//      per event) is judged by its latest run, keyed by workflow and name.
//   2. Checklist: scripts/check-pr-checklist.mjs passes on the pull request's
//      current body, title, number and head, handed over in PR_JSON with
//      GITHUB_ACTIONS set, which is how the PR Checklist workflow runs it. The
//      script is this checkout's copy, where the workflow runs the pull
//      request's, so a branch that changes the checklist rules is judged here
//      by the rules this checkout holds.
//   3. Ledger: .claude/scripts/check-review-ledger-dispositions.mjs passes on
//      the branch's rounds ledger, the head and the current body (`--body`). The
//      ledger is the primary checkout's scratch/review-rounds/<key>.jsonl, keyed
//      by lib/reviewLock.mjs. A branch with no ledger there passes this check.
//   4. Squash comment: a pull request of two or more commits has a comment
//      whose whole body is one fenced code block, the form
//      ../scripts/format-squash-message.mjs --fenced prints.
//
// `gh pr ready --undo`, `--help`, a pull request that is not a draft, and a
// pull request whose base repository is not this checkout's (the GitHub
// repository `origin` points at from the call's directory, compared with the
// pull request's URL, case aside) pass. A repository either side of that comparison cannot name leaves
// the pull request gated. The pull request is read by one `gh pr view` naming what `gh pr ready` named:
// a number, URL or branch, none (the cwd's branch), `-R`/`--repo`, and a
// GH_REPO assignment in front of the command. It runs from the call's
// directory, moved by a leading `cd`.
//
// ../scripts/watch-prs.mjs imports `viewPullRequest`, `gateFindings` and
// `ciPending` to make this gate's decision before it marks a pull request
// ready, so importing this file runs no hook: it gates only as the process's
// entry point.
//
// Exit 0 allows the call; exit 2 blocks it and feeds stderr back to Claude.
// Fails open on an unreadable event and on any error before a `gh pr ready` is
// found, so a bug here cannot wedge every Bash command. Once one is found it
// fails closed: a `gh` that fails or times out, a script that cannot run, and
// an unexpected error all refuse. Rationale and limits:
// docs/notes/agent-hooks-and-scripts.md.

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { parseRepositorySlug } from "../../scripts/check-merge-gate-identities.mjs";
import { commandOf, eventCwd, eventForTools } from "./lib/event.mjs";
import { ledgerPath } from "./lib/reviewLock.mjs";
import {
  leadingCdDestination,
  peelCommandPrefix,
  splitSegments,
  tokenize,
} from "./lib/shell.mjs";
import { worktreeRecords } from "./lib/worktrees.mjs";

/** The last date, YYYY-MM-DD, this hook stands before it is renewed or deleted. */
export const EXPIRES_ON = "2027-06-30";

const HOOK_DIR = dirname(fileURLToPath(import.meta.url));
const CHECKLIST_SCRIPT = join(
  HOOK_DIR,
  "..",
  "..",
  "scripts",
  "check-pr-checklist.mjs",
);
const LEDGER_SCRIPT = join(
  HOOK_DIR,
  "..",
  "scripts",
  "check-review-ledger-dispositions.mjs",
);

// Well under the harness's own hook timeout, past which the call would run
// unchecked.
const CHILD_TIMEOUT_MS = 20_000;
const CHILD_MAX_BUFFER = 64 * 1024 * 1024;

const VIEW_FIELDS = [
  "number",
  "title",
  "body",
  "url",
  "isDraft",
  "headRefName",
  "headRefOid",
  "statusCheckRollup",
  "commits",
  "comments",
].join(",");

const PASSING_CONCLUSIONS = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);
const PENDING_STATES = new Set(["PENDING", "EXPECTED"]);
const NAMES_SHOWN = 8;
const OUTPUT_LINES_SHOWN = 15;

const UNEXPECTED =
  "the hook failed unexpectedly, so the pull request could not be confirmed " +
  "ready; retry the call, and report it to the maintainer if it repeats";

function block(reason) {
  process.stderr.write(`Blocked by block-premature-pr-ready hook: ${reason}\n`);
  process.exit(2);
}

const FALSE_FLAG_VALUE = /^(?:false|f|0)$/i;

/**
 * The `gh pr ready` a segment invokes, as the selector, `--repo` and GH_REPO it
 * names, or null when the segment invokes none, or one this hook passes.
 */
function readyInvocation(segment) {
  const tokens = tokenize(segment);
  const { assignments, index } = peelCommandPrefix(tokens);
  const isReady =
    tokens[index]?.replace(/^.*\//, "") === "gh" &&
    tokens[index + 1] === "pr" &&
    tokens[index + 2] === "ready";
  if (!isReady) return null;

  let selector = null;
  let repo = null;
  let positionalOnly = false;
  const args = tokens.slice(index + 3);
  for (let at = 0; at < args.length; at++) {
    const arg = args[at];
    if (!positionalOnly && arg.startsWith("-")) {
      if (arg === "--") positionalOnly = true;
      else if (arg === "--help" || arg === "-h") return null;
      else if (arg === "--undo") return null;
      else if (arg.startsWith("--undo=")) {
        if (!FALSE_FLAG_VALUE.test(arg.slice("--undo=".length))) return null;
      } else if (arg === "-R" || arg === "--repo") repo = args[++at] ?? null;
      else if (arg.startsWith("--repo=")) repo = arg.slice("--repo=".length);
      else if (arg.startsWith("-R")) repo = arg.slice(2).replace(/^=/, "");
      continue;
    }
    selector ??= arg;
  }
  const ghRepo = assignments
    .find((assignment) => assignment.startsWith("GH_REPO="))
    ?.slice("GH_REPO=".length);
  return { selector, repo, ghRepo: ghRepo ?? null };
}

/** How the pull request is named in a message. */
function describeTarget({ selector, repo }) {
  const named =
    selector === null
      ? "the current branch's pull request"
      : `pull request ${selector}`;
  return repo === null ? named : `${named} in ${repo}`;
}

/** The first non-empty line of a child's stderr, or a fallback. */
function firstLine(text, fallback) {
  const line = String(text ?? "")
    .split("\n")
    .map((entry) => entry.trim())
    .find((entry) => entry !== "");
  return line ?? fallback;
}

function runChild(command, args, options) {
  return spawnSync(command, args, {
    encoding: "utf8",
    timeout: CHILD_TIMEOUT_MS,
    maxBuffer: CHILD_MAX_BUFFER,
    ...options,
  });
}

/** Why a child did not run to an exit code, or null when it did. */
function childFailure(result, what) {
  if (result.error?.code === "ETIMEDOUT") {
    return `${what} did not answer within ${CHILD_TIMEOUT_MS / 1000}s`;
  }
  if (result.error !== undefined) {
    return `${what} could not run (${result.error.message})`;
  }
  if (result.status === null) return `${what} was killed (${result.signal})`;
  return null;
}

/**
 * The pull request as `gh pr view` reads it now, run from `cwd` with the
 * selector, `--repo` and GH_REPO of `invocation` (each null when not named), or
 * the reason it could not.
 */
export function viewPullRequest(cwd, invocation) {
  const { selector, repo, ghRepo } = invocation;
  const args = [
    "pr",
    "view",
    ...(selector === null ? [] : [selector]),
    "--json",
    VIEW_FIELDS,
    ...(repo === null ? [] : ["--repo", repo]),
  ];
  const env =
    ghRepo === null ? process.env : { ...process.env, GH_REPO: ghRepo };
  const result = runChild("gh", args, { cwd, env });
  const failure = childFailure(result, "`gh pr view`");
  if (failure !== null) return { error: failure };
  if (result.status !== 0) {
    return { error: firstLine(result.stderr, `gh exited ${result.status}`) };
  }
  let pr;
  try {
    pr = JSON.parse(result.stdout);
  } catch {
    return { error: "`gh pr view` printed something other than JSON" };
  }
  const readable =
    pr !== null &&
    typeof pr === "object" &&
    Number.isInteger(pr.number) &&
    typeof pr.url === "string" &&
    typeof pr.isDraft === "boolean" &&
    typeof pr.headRefName === "string" &&
    pr.headRefName !== "" &&
    typeof pr.headRefOid === "string" &&
    pr.headRefOid !== "" &&
    typeof pr.title === "string" &&
    Array.isArray(pr.commits) &&
    Array.isArray(pr.comments) &&
    Array.isArray(pr.statusCheckRollup);
  if (!readable) {
    return { error: "`gh pr view` answered without a field this hook reads" };
  }
  return { pr: { ...pr, body: typeof pr.body === "string" ? pr.body : "" } };
}

/** The OWNER/REPO a github.com pull request URL names, or null. */
function pullRequestRepository(url) {
  const match = /^https?:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/\d+/i.exec(url);
  return match === null ? null : match[1];
}

/** The OWNER/REPO `origin` points at from the call's directory, or null. */
function originRepository(cwd) {
  const result = runChild("git", ["config", "--get", "remote.origin.url"], {
    cwd,
  });
  if (result.error !== undefined || result.status !== 0) return null;
  return parseRepositorySlug(result.stdout);
}

/**
 * Whether the pull request is in another GitHub repository than this
 * checkout's, which this repository's checklist and ledger rules do not govern.
 * An unreadable side leaves the pull request gated.
 */
function inAnotherRepository(pr, cwd) {
  const named = pullRequestRepository(pr.url);
  if (named === null) return false;
  const origin = originRepository(cwd);
  return origin !== null && origin.toLowerCase() !== named.toLowerCase();
}

/** A rollup entry's identity: a rerun of a check shares it. */
function checkKey(entry) {
  return `${entry.__typename}\u0000${entry.workflowName ?? ""}\u0000${entry.name ?? entry.context ?? ""}`;
}

function checkName(entry) {
  return entry.name ?? entry.context ?? "(unnamed check)";
}

function checkStarted(entry) {
  return entry.startedAt ?? entry.createdAt ?? entry.completedAt ?? "";
}

/** "passing", "pending" or "failing" for one rollup entry. */
function checkState(entry) {
  if (entry.__typename === "StatusContext") {
    if (entry.state === "SUCCESS") return "passing";
    return PENDING_STATES.has(entry.state) ? "pending" : "failing";
  }
  if (entry.status !== "COMPLETED") return "pending";
  return PASSING_CONCLUSIONS.has(entry.conclusion) ? "passing" : "failing";
}

/** The latest run of every check in the rollup, in rollup order. */
function latestChecks(rollup) {
  const latest = new Map();
  for (const entry of rollup) {
    if (entry === null || typeof entry !== "object") continue;
    const key = checkKey(entry);
    const held = latest.get(key);
    if (held === undefined || checkStarted(entry) >= checkStarted(held)) {
      latest.set(key, entry);
    }
  }
  return [...latest.values()];
}

function listNames(entries) {
  const names = entries.slice(0, NAMES_SHOWN).map(checkName).join(", ");
  const more = entries.length - NAMES_SHOWN;
  return more > 0 ? `${names}, and ${more} more` : names;
}

/**
 * Whether the CI condition fails only for a state that clears by itself: no
 * check registered yet, or some pending and none failing.
 */
export function ciPending(pr) {
  const states = latestChecks(pr.statusCheckRollup).map(checkState);
  return (
    states.length === 0 ||
    (states.includes("pending") && !states.includes("failing"))
  );
}

function ciFinding(pr) {
  const head = pr.headRefOid.slice(0, 9);
  const checks = latestChecks(pr.statusCheckRollup);
  if (checks.length === 0) {
    return (
      `CI: no check has registered on head ${head} yet. ` +
      "Wait for CI to start on the head, then retry."
    );
  }
  const failing = checks.filter((entry) => checkState(entry) === "failing");
  const pending = checks.filter((entry) => checkState(entry) === "pending");
  if (failing.length === 0 && pending.length === 0) return null;
  const counts = [
    failing.length === 0
      ? null
      : `${failing.length} failing (${listNames(failing)})`,
    pending.length === 0
      ? null
      : `${pending.length} pending (${listNames(pending)})`,
  ].filter((part) => part !== null);
  return (
    `CI: ${counts.join(" and ")} on head ${head}. ` +
    "Wait for pending checks to finish; read a failure with " +
    "`gh run view --job <id> --log-failed`, then rerun a flake with " +
    "`gh run rerun <id> --failed` or push a fix. Retry once " +
    `\`gh pr checks ${pr.number}\` shows every check passing.`
  );
}

/** A child's output lines worth showing, indented under a finding. */
function outputLines(text, keep = () => true) {
  const lines = String(text ?? "")
    .split("\n")
    .filter((line) => line.trim() !== "" && keep(line));
  const shown = lines
    .slice(0, OUTPUT_LINES_SHOWN)
    .map((line) => `    ${line.trim()}`);
  if (lines.length > OUTPUT_LINES_SHOWN) {
    shown.push(`    (${lines.length - OUTPUT_LINES_SHOWN} more lines)`);
  }
  return shown.join("\n");
}

function checklistFinding(pr, scratch) {
  const prJson = join(scratch, "pull-request.json");
  writeFileSync(
    prJson,
    JSON.stringify({
      number: pr.number,
      title: pr.title,
      body: pr.body,
      head: { sha: pr.headRefOid },
    }),
  );
  const result = runChild(process.execPath, [CHECKLIST_SCRIPT], {
    env: { ...process.env, PR_JSON: prJson, GITHUB_ACTIONS: "true" },
  });
  const failure = childFailure(result, "scripts/check-pr-checklist.mjs");
  if (failure === null && result.status === 0) return null;
  if (failure === null && result.status === 1) {
    return (
      "PR checklist: this checkout's scripts/check-pr-checklist.mjs, run as " +
      "the PR Checklist workflow runs it but from this checkout, fails:\n" +
      outputLines(result.stderr, (line) => line.startsWith("  ")) +
      `\n  Fix the body or title with \`gh pr edit ${pr.number} --body-file <file>\` ` +
      "(or `--title`) under .github/PULL_REQUEST_TEMPLATE.md, Checklist, then retry."
    );
  }
  return (
    `PR checklist: ${failure ?? firstLine(result.stderr, `scripts/check-pr-checklist.mjs exited ${result.status}`)}. ` +
    "Run `PR_JSON=<file> node scripts/check-pr-checklist.mjs` on the pull " +
    "request's JSON to see why, then retry."
  );
}

/** The primary checkout, where the rounds ledgers live; null when none answers. */
function primaryCheckout(cwd) {
  const records = worktreeRecords(cwd) ?? worktreeRecords(HOOK_DIR);
  return records?.[0]?.path ?? null;
}

/**
 * The ledger check's refusals out of its report: each refused entry with the
 * reason line it prints under it, and each REFUSED summary line.
 */
function refusedLines(report) {
  const kept = [];
  let afterRefusedEntry = false;
  for (const line of String(report ?? "").split("\n")) {
    const isReason = afterRefusedEntry && /^\s{12}\S/.test(line);
    afterRefusedEntry = line.trimStart().startsWith("[REFUSED");
    if (isReason || line.includes("REFUSED")) kept.push(line);
  }
  return kept.join("\n");
}

function ledgerFinding(pr, cwd, scratch) {
  const mainRoot = primaryCheckout(cwd);
  if (mainRoot === null) {
    return (
      "Review ledger: no git checkout answered from the call's directory or " +
      "the hook's, so the branch's rounds ledger could not be located. Run " +
      "the call from inside the repository, then retry."
    );
  }
  const ledger = ledgerPath(mainRoot, pr.headRefName);
  if (!existsSync(ledger)) return null;
  const body = join(scratch, "body.md");
  writeFileSync(body, pr.body);
  const result = runChild(
    process.execPath,
    [LEDGER_SCRIPT, ledger, pr.headRefOid, "--body", body],
    { cwd: mainRoot },
  );
  const failure = childFailure(
    result,
    ".claude/scripts/check-review-ledger-dispositions.mjs",
  );
  if (failure === null && result.status === 0) return null;
  if (failure === null && result.status === 1) {
    return (
      `Review ledger: ${ledger} refuses at head ${pr.headRefOid.slice(0, 9)}:\n` +
      outputLines(refusedLines(result.stdout)) +
      "\n  Each REFUSED line names its fix (.claude/commands/assess-review.md, " +
      "Step 4); make it, then retry."
    );
  }
  return (
    `Review ledger: ${failure ?? firstLine(result.stderr, `the check exited ${result.status}`)}. ` +
    `If head ${pr.headRefOid.slice(0, 9)} is not in this clone, run ` +
    "`git fetch origin`, then retry."
  );
}

/**
 * Whether a comment body is one fenced code block and nothing else: an opening
 * line of three or more backticks, a closing line of at least as many, at least
 * one non-blank line between, and no line between that would close it early.
 */
export function isSquashComment(body) {
  if (typeof body !== "string") return false;
  const lines = body.replace(/\r\n?/g, "\n").trim().split("\n");
  const opening = /^(`{3,})[^`]*$/.exec(lines[0]);
  if (opening === null || lines.length < 3) return false;
  const closes = new RegExp(`^ {0,3}\`{${opening[1].length},}\\s*$`);
  const inner = lines.slice(1, -1);
  return (
    closes.test(lines.at(-1)) &&
    inner.some((line) => line.trim() !== "") &&
    !inner.some((line) => closes.test(line))
  );
}

function squashFinding(pr) {
  if (pr.commits.length < 2) return null;
  if (pr.comments.some((comment) => isSquashComment(comment?.body)))
    return null;
  return (
    `Squash comment: the pull request has ${pr.commits.length} commits and no ` +
    "comment holding its squash message as one fenced code block " +
    "(CONTRIBUTING.md, Commit Messages). Draft the body in a file, post it " +
    "with `node .claude/scripts/format-squash-message.mjs <draft> --fenced | " +
    `gh pr comment ${pr.number} --body-file -\`, then retry.`
  );
}

/**
 * The four conditions that fail for a pull request `viewPullRequest` read, each
 * as a finding that begins with its name (`CI:`, `PR checklist:`, `Review
 * ledger:`, `Squash comment:`) and states its fix; none when all hold.
 */
export function readinessFindings(pr, cwd) {
  const scratch = mkdtempSync(join(tmpdir(), "pr-ready-gate-"));
  try {
    return [
      ciFinding(pr),
      checklistFinding(pr, scratch),
      ledgerFinding(pr, cwd, scratch),
      squashFinding(pr),
    ].filter((finding) => finding !== null);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * The findings this hook refuses `gh pr ready` on, run from `cwd`: none for a
 * pull request that is not a draft or is in another repository, else
 * `readinessFindings`.
 */
export function gateFindings(pr, cwd) {
  if (!pr.isDraft || inAnotherRepository(pr, cwd)) return [];
  return readinessFindings(pr, cwd);
}

function gate(invocation, cwd) {
  const viewed = viewPullRequest(cwd, invocation);
  if (viewed.error !== undefined) {
    block(
      `could not read ${describeTarget(invocation)} from GitHub, so it cannot be ` +
        `confirmed ready: ${viewed.error}.\n` +
        "`gh pr ready` needs GitHub as well; retry once `gh pr view` answers " +
        "for the same pull request.",
    );
  }
  const findings = gateFindings(viewed.pr, cwd);
  if (findings.length === 0) return;
  const { pr } = viewed;
  block(
    `pull request #${pr.number} is not ready to mark ready for review:\n\n` +
      findings.map((finding) => `- ${finding}`).join("\n"),
  );
}

let gating = false;

function main() {
  const event = eventForTools("Bash");
  if (event === null) process.exit(0); // unreadable, or another tool
  const command = commandOf(event);
  if (command === null || !command.includes("ready")) process.exit(0);
  const invocations = splitSegments(command)
    .map(readyInvocation)
    .filter((invocation) => invocation !== null);
  if (invocations.length === 0) process.exit(0);

  gating = true;
  const called = resolve(eventCwd(event) ?? process.cwd());
  const cwd = leadingCdDestination(command, called) ?? called;
  for (const invocation of invocations) gate(invocation, cwd);
  process.exit(0);
}

/** Whether this file is the process's entry point rather than an import. */
function invokedAsHook() {
  try {
    return (
      realpathSync(process.argv[1] ?? "") === fileURLToPath(import.meta.url)
    );
  } catch {
    return false;
  }
}

if (invokedAsHook()) {
  try {
    main();
  } catch {
    // Before a `gh pr ready` is found an error fails open, so no other Bash call
    // can be wedged; after, the call it would allow is the one being gated.
    if (gating) block(`${UNEXPECTED}.`);
    process.exit(0);
  }
}

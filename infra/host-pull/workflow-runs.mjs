#!/usr/bin/env node
// Reads the pages of GitHub's push-triggered workflow runs for a commit
// (`GET /repos/<owner>/<repo>/actions/runs?head_sha=<sha>&event=push&per_page=100&page=<n>`)
// and prints one line for pull.sh. The commit's runs on the staging branch do
// not count: a newer push there can cancel them, and main's push runs the same
// tests again. A run with no branch name counts. Of the runs that count:
//
//   green <counts>       every run completed with conclusion success, or was
//                        cancelled beside a successful run of the same
//                        workflow_id and head_branch
//   pending <names>      at least one run has not completed, and none failed
//   red <names>          at least one run completed with any other conclusion,
//                        or was cancelled with no such successful run
//   none                 no run counts
//   more                 the pages hold fewer runs than total_count; read the next
//   unread <reason>      the pages are not an answer this can decide on
//
//   node workflow-runs.mjs <sha> <page-file>...
//
// Runs of other events (schedule, dynamic, pull_request) do not gate, and a
// listed run of another event or commit is refused rather than skipped. Exit 0
// whenever a line was printed.

import { readFileSync } from "node:fs";

const NAMES_SHOWN = 5;
const UNCOUNTED_BRANCH = "staging";

const printable = (text) =>
  String(text)
    .replace(/[^A-Za-z0-9 ._:/()-]/g, "?")
    .slice(0, 80);

// A cancelled run passes only beside a successful run of the same workflow
// file, keyed by its numeric workflow_id: `name` is the run-name, which a
// workflow sets per run and two files can share. The branch must match too, so
// a run on another branch never stands in for a main run whose jobs can differ.
const hasWorkflowKey = (run) =>
  Number.isInteger(run.workflow_id) &&
  typeof run.head_branch === "string" &&
  run.head_branch !== "";

const workflowKey = (run) => `${run.workflow_id} ${run.head_branch}`;

const label = (run) => `${printable(run.name)} (${printable(run.head_branch)})`;

const listed = (runs) => {
  const names = runs.slice(0, NAMES_SHOWN).map(label);
  const more = runs.length - names.length;
  return more > 0 ? `${names.join(", ")} and ${more} more` : names.join(", ");
};

function verdict(sha, bodies) {
  const runs = new Map();
  let total = 0;
  let lastPageLength = 0;
  for (const body of bodies) {
    let answer;
    try {
      answer = JSON.parse(body);
    } catch {
      return "unread the response is not JSON";
    }
    const page = answer?.workflow_runs;
    if (!Array.isArray(page) || !Number.isInteger(answer?.total_count)) {
      return "unread the response has no workflow_runs list and total_count";
    }
    for (const run of page) {
      if (!Number.isInteger(run?.id)) return "unread a listed run has no id";
      if (run.event !== "push" || run.head_sha !== sha) {
        return `unread the answer lists a run that is not a push run of ${sha}`;
      }
      runs.set(run.id, run);
    }
    total = Math.max(total, answer.total_count);
    lastPageLength = page.length;
  }
  if (runs.size < total) {
    return lastPageLength > 0
      ? "more"
      : `unread the commit has ${total} push runs and the pages hold ${runs.size}`;
  }
  const all = [...runs.values()].filter(
    (run) => run.head_branch !== UNCOUNTED_BRANCH,
  );
  if (all.length === 0) return "none";
  const unfinished = all.filter((run) => run.status !== "completed");
  const succeeded = all.filter(
    (run) => run.status === "completed" && run.conclusion === "success",
  );
  const succeededWorkflows = new Set(
    succeeded.filter(hasWorkflowKey).map(workflowKey),
  );
  const duplicates = all.filter(
    (run) =>
      run.status === "completed" &&
      run.conclusion === "cancelled" &&
      hasWorkflowKey(run) &&
      succeededWorkflows.has(workflowKey(run)),
  );
  const failed = all.filter(
    (run) =>
      run.status === "completed" &&
      run.conclusion !== "success" &&
      !duplicates.includes(run),
  );
  if (failed.length > 0) return `red ${listed(failed)}`;
  if (unfinished.length > 0) return `pending ${listed(unfinished)}`;
  return duplicates.length > 0
    ? `green ${succeeded.length} succeeded, ${duplicates.length} cancelled beside a successful run of the same workflow and branch`
    : `green ${succeeded.length} succeeded`;
}

const [sha, ...files] = process.argv.slice(2);
if (!/^[0-9a-f]{40}$/.test(sha ?? "") || files.length === 0) {
  process.stderr.write("usage: workflow-runs.mjs <sha> <page-file>...\n");
  process.exit(2);
}
process.stdout.write(
  `${verdict(
    sha,
    files.map((file) => readFileSync(file, "utf8")),
  )}\n`,
);

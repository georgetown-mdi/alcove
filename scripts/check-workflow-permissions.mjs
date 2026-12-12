#!/usr/bin/env node
// Workflow token scope check: `npm run check:workflow-permissions`.
//
// Lists each workflow job's effective `permissions:` -- the job's own block,
// else the workflow's, else the repository default -- across
// .github/workflows/*.yaml, and fails when the list differs from the committed
// record, PERMISSIONS_RECORD, printing each job whose scopes changed and how.
// A scope a branch adds or widens then shows up in that branch's CI, and the
// record is updated in the same pull request:
// `npm run check:workflow-permissions -- --write`.
//
// What this check cannot see:
//   - The repository default itself, which is a repository setting: a job that
//     sets no block anywhere is recorded as `repository default`, whatever
//     that setting grants. In a workflow called with `uses:`, that is the
//     calling job's grant.
//   - What a job does with its token. A scope recorded here is a scope
//     granted, not one used.
//   - A workflow outside .github/workflows, or a composite action, which has
//     no `permissions:` of its own.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { parseWorkflow, readWorkflows } from "./lib/workflows.mjs";

/** The committed record of every job's effective scopes, repo-relative. */
export const PERMISSIONS_RECORD = ".github/workflow-permissions.json";

/** A job no `permissions:` block reaches. */
export const REPOSITORY_DEFAULT = "repository default";

/** An empty `permissions: {}` block, which grants no scope. */
export const NO_SCOPES = "none";

const SCOPE_SEPARATOR = ", ";

/**
 * A `permissions:` value as one line: `read-all` and `write-all` as written,
 * a mapping as its `scope: level` pairs in scope order, an empty mapping as
 * NO_SCOPES.
 */
export function describePermissions(value) {
  if (value === undefined) return REPOSITORY_DEFAULT;
  if (typeof value === "string") return value;
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return JSON.stringify(value);
  }
  const pairs = Object.entries(value)
    .map(([scope, level]) => `${scope}: ${level}`)
    .sort();
  return pairs.length === 0 ? NO_SCOPES : pairs.join(SCOPE_SEPARATOR);
}

/**
 * Every workflow's jobs and their effective scopes, keyed by workflow file
 * name and then job id, each in name order.
 */
export function effectivePermissions(workflows) {
  const listing = {};
  for (const { path, source } of [...workflows].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  )) {
    const document = parseWorkflow(path, source);
    const jobs = document?.jobs ?? {};
    const entries = {};
    for (const jobId of Object.keys(jobs).sort()) {
      const job = jobs[jobId];
      entries[jobId] = describePermissions(
        job?.permissions !== undefined
          ? job.permissions
          : document?.permissions,
      );
    }
    listing[basename(path)] = entries;
  }
  return listing;
}

// A described value as `{scope: level}`, or null for one that is not a list
// of pairs: `read-all`, `write-all`, the repository default.
function scopeMap(described) {
  if (described === NO_SCOPES) return {};
  const map = {};
  for (const pair of described.split(SCOPE_SEPARATOR)) {
    const match = /^([\w-]+): (\w+)$/.exec(pair);
    if (match === null) return null;
    map[match[1]] = match[2];
  }
  return map;
}

/** How one job's scopes moved from `recorded` to `current`, in words. */
export function describeChange(recorded, current) {
  const before = scopeMap(recorded);
  const after = scopeMap(current);
  if (before === null || after === null) return `${recorded} -> ${current}`;
  const changes = [];
  for (const scope of [
    ...new Set([...Object.keys(before), ...Object.keys(after)]),
  ].sort()) {
    if (before[scope] === after[scope]) continue;
    if (before[scope] === undefined) {
      changes.push(`adds ${scope}: ${after[scope]}`);
    } else if (after[scope] === undefined) {
      changes.push(`drops ${scope}: ${before[scope]}`);
    } else {
      changes.push(`${scope}: ${before[scope]} -> ${after[scope]}`);
    }
  }
  return changes.join("; ");
}

/**
 * One line per job whose effective scopes differ from the record: a changed
 * job, a job or workflow the record lacks, and one the tree no longer has.
 * Empty when the two agree.
 */
export function permissionDifferences(recorded, current) {
  const differences = [];
  const files = [
    ...new Set([...Object.keys(recorded), ...Object.keys(current)]),
  ].sort();
  for (const file of files) {
    const before = recorded[file] ?? {};
    const after = current[file] ?? {};
    const jobs = [
      ...new Set([...Object.keys(before), ...Object.keys(after)]),
    ].sort();
    for (const jobId of jobs) {
      const where = `${file}, job \`${jobId}\``;
      if (before[jobId] === undefined) {
        differences.push(
          `${where}: not in the record; it is granted \`${after[jobId]}\`.`,
        );
      } else if (after[jobId] === undefined) {
        differences.push(
          `${where}: in the record as \`${before[jobId]}\`, but no such job is in the tree.`,
        );
      } else if (before[jobId] !== after[jobId]) {
        differences.push(
          `${where}: ${describeChange(before[jobId], after[jobId])} (recorded \`${before[jobId]}\`, now \`${after[jobId]}\`).`,
        );
      }
    }
  }
  return differences;
}

/** The record as written to PERMISSIONS_RECORD. */
export const renderRecord = (listing) =>
  `${JSON.stringify(listing, null, 2)}\n`;

/**
 * The check over a repository tree: `{differences, current, missing}`, where
 * `missing` is true when the tree holds no record at all.
 */
export function workflowPermissionsReport(root) {
  const current = effectivePermissions(readWorkflows(root));
  const recordPath = resolve(root, PERMISSIONS_RECORD);
  if (!existsSync(recordPath)) {
    return { differences: [], current, missing: true };
  }
  const recorded = JSON.parse(readFileSync(recordPath, "utf8"));
  return {
    differences: permissionDifferences(recorded, current),
    current,
    missing: false,
  };
}

// CLI entry: only runs when invoked directly, so the test can import the pure
// functions without the process.exit.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const { differences, current, missing } = workflowPermissionsReport(root);
  const jobCount = Object.values(current).reduce(
    (total, jobs) => total + Object.keys(jobs).length,
    0,
  );
  if (process.argv.includes("--write")) {
    writeFileSync(resolve(root, PERMISSIONS_RECORD), renderRecord(current));
    console.log(
      `Wrote ${PERMISSIONS_RECORD}: ${jobCount} jobs across ${Object.keys(current).length} workflows.`,
    );
    process.exit(0);
  }
  if (jobCount === 0) {
    console.error(
      "No workflow job was found under .github/workflows. If the workflows moved, update scripts/lib/workflows.mjs to read them where they are.",
    );
    process.exit(1);
  }
  if (missing) {
    console.error(
      `${PERMISSIONS_RECORD} does not exist. Write it with \`npm run check:workflow-permissions -- --write\` and commit it.`,
    );
    process.exit(1);
  }
  if (differences.length > 0) {
    console.error(`Workflow token scopes differ from ${PERMISSIONS_RECORD}:\n`);
    for (const difference of differences) console.error(`  ${difference}`);
    console.error(
      `\nIf each change is intended, update the record with \`npm run check:workflow-permissions -- --write\` and commit it in this pull request, so the review sees the scope change.`,
    );
    process.exit(1);
  }
  console.log(
    `Workflow token scope check passed: ${jobCount} jobs across ${Object.keys(current).length} workflows hold the scopes ${PERMISSIONS_RECORD} records.`,
  );
}

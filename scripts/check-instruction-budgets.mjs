#!/usr/bin/env node
// Byte budgets for the instruction files a session pays to load.
//
// Fails when a file in BUDGETS is over its ceiling. CLAUDE.md is loaded into
// every agent session and .claude/orchestration/ruleset.md is reread by the
// orchestrating session after every compaction, so a file's size is its cost:
// this bounds size, where check-contributing-scope.mjs checks CONTRIBUTING.md by
// section heading. Each ceiling is the size the last strip pass reached, not a
// target to fill.
//
// Why a length gate here when check-contributing-scope.mjs refuses one by
// design: CONTRIBUTING.md goes wrong by growing the wrong kind of section,
// which a heading allowlist names, while these files go wrong by growing in
// size whatever the sections are called, and every byte is billed on every
// load.
//
// To add a rule past a budget, keep the one-line rule and a pointer in the file
// and move the mechanics to where they are enforced; each BUDGETS entry names
// its own targets. Do not delete a rule to make room. Rationale:
// docs/notes/claude-md-spawn-cost.md.
//
// With no arguments the check covers every entry; arguments name the files
// (repository-relative paths) to check, so each entry can run as a check of its
// own with its own expiry date in scripts/run-checks.mjs.

import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The budgeted files. `ceiling` is in bytes; raising it is a deliberate edit a
 * reviewer sees. `relocate` is the failure message's account of where an
 * overflow goes.
 */
export const BUDGETS = [
  {
    file: "CLAUDE.md",
    ceiling: 14400,
    relocate:
      "a command file under .claude/commands/, the header of the hook that enforces it, or the matching docs/ tier -- keeping the one-line rule and a pointer here",
  },
  {
    file: ".claude/orchestration/ruleset.md",
    ceiling: 29843,
    relocate:
      "a command file under .claude/commands/ or the header of the hook that enforces it -- keeping the one-line rule and a pointer here; a rule that binds every agent goes to CLAUDE.md or CONTRIBUTING.md instead",
  },
];

/**
 * The budget violation for `budget`'s file of `byteLength` bytes, or null when
 * it fits. Bytes rather than characters or lines: the size of the file on disk
 * is what a session pays for, and it is what a strip pass is measured against.
 */
export function budgetViolation(budget, byteLength) {
  if (byteLength <= budget.ceiling) return null;
  return `${budget.file} is ${byteLength} bytes, over the ${budget.ceiling}-byte budget by ${byteLength - budget.ceiling}. Relocate that much detail into ${budget.relocate}. Do not delete a rule to make room.`;
}

// CLI entry: only runs when invoked directly, so the test can import the pure
// function without the process.exit.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const named = process.argv.slice(2);
  const unknown = named.filter((file) => !BUDGETS.some((b) => b.file === file));
  if (unknown.length > 0) {
    console.error(
      `No byte budget for ${unknown.join(", ")}; budgeted files: ${BUDGETS.map((b) => b.file).join(", ")}.`,
    );
    process.exit(1);
  }
  const selected =
    named.length === 0
      ? BUDGETS
      : BUDGETS.filter((b) => named.includes(b.file));
  let failed = false;
  for (const budget of selected) {
    const bytes = Buffer.byteLength(readFileSync(resolve(root, budget.file)));
    const violation = budgetViolation(budget, bytes);
    if (violation) {
      console.error(violation);
      failed = true;
    } else {
      console.log(
        `${budget.file} budget check passed: ${bytes} of ${budget.ceiling} bytes.`,
      );
    }
  }
  if (failed) process.exit(1);
}

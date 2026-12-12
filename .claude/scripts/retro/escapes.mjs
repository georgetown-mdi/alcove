#!/usr/bin/env node
//
// Escaped-defect step of the retro spend kit: prepares the labeler's input
// for each unplanned follow-up in followups.json, then joins the labeler's
// labels to the source PRs' review ledgers. Writes escapes.json to --dir,
// which trend.mjs reads.
//
// Usage:
//   node escapes.mjs prepare --dir DIR --prs FILE [--repo DIR] [--ledgers DIR]
//   node escapes.mjs join --dir DIR [--ledgers DIR]
//
// prepare reads DIR/followups.json and writes DIR/escape-input.json. --prs is
// the PR file followups.mjs read, written with `--json number,body,headRefName`
// so it names each source PR's head branch. --repo (default this checkout)
// holds the follow-ups' commits. --ledgers is the review-round ledger
// directory, default scratch/review-rounds in the primary checkout.
//
// The labeler reads escape-input.json and writes DIR/escape-labels.json, one
// `{ pr, label, reason, raisedBy }` per follow-up (.claude/commands/retro.md,
// Step 2). join reads both and writes DIR/escapes.json.
//
// Rules:
//   - An unplanned follow-up is a PR not titled Bump that follows at least one
//     source and none of its links is planned, as trend.mjs counts it.
//   - A branch's ledger is `<key>.jsonl` in --ledgers, the key the branch with
//     every character outside `A-Za-z0-9._-` replaced by `_` and leading dots
//     dropped. Its listed items are each row's `clusters` and `findings`,
//     `{ name, file, severity }`, once per name and file.
//   - A defect is raised when its `raisedBy` names an item in a ledger of one
//     of its sources' branches whose `file` is one the follow-up changed (the
//     same path, or a path ending `/` and that path). A defect is no ledger
//     when no source has a ledger, and not raised otherwise. A file match
//     alone never makes a defect raised.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parseFlags, readJson, runWhenMain, UsageError } from "./args.mjs";
import { defaultLedgerDir } from "./trend.mjs";

const USAGE =
  "Usage: node escapes.mjs prepare --dir DIR --prs FILE [--repo DIR] [--ledgers DIR]\n" +
  "       node escapes.mjs join --dir DIR [--ledgers DIR]\n";

const CHECKOUT = fileURLToPath(new URL("../../..", import.meta.url));

/** The labels a follow-up may take. */
export const LABELS = ["defect", "continuation"];

/** The join's verdicts on a defect. */
export const RAISED = "raised";
export const NOT_RAISED = "not raised";
export const NO_LEDGER = "no ledger";

/**
 * Parse the step's arguments. Returns `{ ok: true, options }` or `{ ok: false,
 * message }`.
 */
export function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (command !== "prepare" && command !== "join") {
    return { ok: false, message: "the first argument is prepare or join" };
  }
  const parsed = parseFlags(rest, {
    values: ["--dir", "--prs", "--repo", "--ledgers"],
    required: command === "prepare" ? ["--dir", "--prs"] : ["--dir"],
  });
  if (!parsed.ok) return parsed;
  if (parsed.positionals.length) {
    return { ok: false, message: `unexpected ${parsed.positionals[0]}` };
  }
  const v = parsed.values;
  if (command === "join" && (v["--prs"] || v["--repo"])) {
    return { ok: false, message: "join takes only --dir and --ledgers" };
  }
  return {
    ok: true,
    options: {
      command,
      dir: v["--dir"],
      prs: v["--prs"] ?? null,
      repo: v["--repo"] ?? CHECKOUT,
      ledgers: v["--ledgers"] ?? null,
    },
  };
}

/** A branch's ledger file name, keyed as review-round.md, Step 1, keys it. */
export function ledgerFileName(branch) {
  return `${branch.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "")}.jsonl`;
}

/**
 * The items a branch's ledger lists, `[{ name, file, severity }]`, from every
 * row's `clusters` and `findings`, or null when `dir` holds no ledger row for
 * the branch. A malformed line is skipped.
 */
export function ledgerItems(dir, branch) {
  const file = path.join(dir, ledgerFileName(branch));
  if (!fs.existsSync(file)) return null;
  const items = new Map();
  let rows = 0;
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    let r;
    try {
      r = JSON.parse(line);
    } catch {
      continue;
    }
    if (!r || typeof r !== "object") continue;
    rows++;
    for (const list of [r.clusters, r.findings]) {
      if (!Array.isArray(list)) continue;
      for (const c of list) {
        if (typeof c?.name !== "string" || !c.name.trim()) continue;
        const item = {
          name: c.name,
          file: typeof c.file === "string" ? c.file : "",
          severity: typeof c.severity === "string" ? c.severity : "",
        };
        items.set(`${item.name}\u0000${item.file}`, item);
      }
    }
  }
  return rows ? [...items.values()] : null;
}

/** The PRs of followups.json that are unplanned follow-ups. */
export function unplannedFollowups(followups) {
  return followups.prs.filter(
    (p) => !p.bump && p.follows.length && !p.follows.some((l) => l.planned),
  );
}

/**
 * The labeler's input. `followups` is followups.json; `heads` maps a PR number
 * to its head branch; `itemsOf(branch)` is ledgerItems over the ledger
 * directory; `changedFiles(sha)` lists the paths a commit changed. Returns
 * `{ followups: [{ pr, sha, day, title, changedFiles, sources: [{ pr, sha,
 * branch, ledger, items }] }] }`, `ledger` false with a `note` when the
 * source has no ledger.
 */
export function prepareInput({ followups, heads, itemsOf, changedFiles }) {
  const titles = new Map(followups.prs.map((p) => [p.pr, p.title]));
  return {
    followups: unplannedFollowups(followups).map((p) => ({
      pr: p.pr,
      sha: p.sha,
      day: p.day,
      title: p.title,
      changedFiles: changedFiles(p.sha),
      sources: p.follows.map((l) => {
        const branch = heads.get(l.pr) ?? null;
        const source = {
          pr: l.pr,
          sha: l.sha,
          title: titles.get(l.pr) ?? null,
          branch,
        };
        if (!branch) {
          return {
            ...source,
            ledger: false,
            note: "the PR file names no head branch for this PR",
            items: [],
          };
        }
        const items = itemsOf(branch);
        return items
          ? { ...source, ledger: true, items }
          : {
              ...source,
              ledger: false,
              note: `no review ledger for ${branch}`,
              items: [],
            };
      }),
    })),
  };
}

const fileMatches = (itemFile, changed) =>
  itemFile !== "" &&
  changed.some((f) => itemFile === f || itemFile.endsWith(`/${f}`));

/**
 * Check the labels against the input, returning the problems found: a label
 * for a PR the input does not list, a listed PR with no label or two, a label
 * outside LABELS, an empty reason, or a `raisedBy` neither a string nor null.
 */
export function labelProblems(input, labels) {
  if (!Array.isArray(labels)) return ["the labels file is not a JSON array"];
  const problems = [];
  const listed = new Set(input.followups.map((f) => f.pr));
  const seen = new Map();
  for (const l of labels) {
    const pr = l?.pr;
    if (!listed.has(pr)) {
      problems.push(`a label for PR ${pr}, which the input does not list`);
      continue;
    }
    seen.set(pr, (seen.get(pr) ?? 0) + 1);
    if (!LABELS.includes(l.label)) {
      problems.push(
        `PR ${pr}: label ${JSON.stringify(l.label)} is not defect or continuation`,
      );
    }
    if (typeof l.reason !== "string" || !l.reason.trim()) {
      problems.push(`PR ${pr}: no reason`);
    }
    if (
      l.raisedBy !== null &&
      l.raisedBy !== undefined &&
      typeof l.raisedBy !== "string"
    ) {
      problems.push(`PR ${pr}: raisedBy is neither a cluster name nor null`);
    }
  }
  for (const pr of listed) {
    const n = seen.get(pr) ?? 0;
    if (n !== 1) problems.push(`PR ${pr}: ${n} labels, expected 1`);
  }
  return problems;
}

/**
 * Join the labels to the ledgers by the rule in the header. `input` is
 * prepareInput's result, `labels` the labeler's array, `itemsOf(branch)` as
 * for prepareInput, read again here so the check uses the ledgers, not the
 * input. Throws when labelProblems finds any. Returns `{ followups: [{ pr,
 * day, sources, label, reason, raisedBy, raised }] }`, `raised` one of
 * RAISED, NOT_RAISED, NO_LEDGER for a defect and null for a continuation,
 * with a `check` saying why a named `raisedBy` did not count.
 */
export function joinLabels(input, labels, itemsOf) {
  const problems = labelProblems(input, labels);
  if (problems.length) {
    throw new Error(
      `the labels do not match the input:\n  ${problems.join("\n  ")}`,
    );
  }
  const byPr = new Map(labels.map((l) => [l.pr, l]));
  return {
    followups: input.followups.map((f) => {
      const l = byPr.get(f.pr);
      const raisedBy =
        l.label === "defect" &&
        typeof l.raisedBy === "string" &&
        l.raisedBy.trim()
          ? l.raisedBy.trim()
          : null;
      const row = {
        pr: f.pr,
        day: f.day,
        sources: f.sources.map((s) => s.pr),
        label: l.label,
        reason: l.reason,
        raisedBy,
        raised: null,
      };
      if (l.label !== "defect") return row;
      const ledgers = f.sources
        .filter((s) => s.branch)
        .map((s) => ({ branch: s.branch, items: itemsOf(s.branch) }))
        .filter((s) => s.items);
      if (!ledgers.length) return { ...row, raised: NO_LEDGER };
      if (!raisedBy) return { ...row, raised: NOT_RAISED };
      const named = ledgers.flatMap((s) =>
        s.items.filter((i) => i.name.trim() === raisedBy),
      );
      if (!named.length) {
        return {
          ...row,
          raised: NOT_RAISED,
          check: `no item named so in the ledger of ${ledgers.map((s) => s.branch).join(" or ")}`,
        };
      }
      if (!named.some((i) => fileMatches(i.file, f.changedFiles))) {
        return {
          ...row,
          raised: NOT_RAISED,
          check: `the item names ${named.map((i) => i.file || "no file").join(", ")}, which the follow-up did not change`,
        };
      }
      return { ...row, raised: RAISED };
    }),
  };
}

function changedFilesIn(repo) {
  return (sha) =>
    execFileSync(
      "git",
      ["diff", "--name-only", "--no-renames", `${sha}^`, sha],
      {
        cwd: repo,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
        encoding: "utf8",
        maxBuffer: 1 << 28,
      },
    )
      .split("\n")
      .filter(Boolean);
}

async function main(argv) {
  const parsed = parseArgs(argv);
  if (!parsed.ok) throw new UsageError(parsed.message);
  const { options } = parsed;
  const ledgerDir = options.ledgers ?? defaultLedgerDir(options.repo);
  const itemsOf = (branch) => ledgerItems(ledgerDir, branch);
  const inputFile = path.join(options.dir, "escape-input.json");
  if (options.command === "prepare") {
    const prs = readJson(options.prs);
    if (!prs.some((p) => typeof p.headRefName === "string")) {
      throw new UsageError(
        `${options.prs} names no head branch for any PR; write it with gh pr list --json number,body,headRefName`,
      );
    }
    const heads = new Map(
      prs
        .filter((p) => typeof p.headRefName === "string")
        .map((p) => [p.number, p.headRefName]),
    );
    const input = prepareInput({
      followups: readJson(path.join(options.dir, "followups.json")),
      heads,
      itemsOf,
      changedFiles: changedFilesIn(options.repo),
    });
    fs.writeFileSync(inputFile, JSON.stringify(input, null, 1));
    const sources = input.followups.flatMap((f) => f.sources);
    console.log(
      `${input.followups.length} unplanned follow-ups, ${sources.filter((s) => !s.ledger).length} of ${sources.length} sources with no ledger -> ${inputFile}`,
    );
    return;
  }
  const out = joinLabels(
    readJson(inputFile),
    readJson(path.join(options.dir, "escape-labels.json")),
    itemsOf,
  );
  const outFile = path.join(options.dir, "escapes.json");
  fs.writeFileSync(outFile, JSON.stringify(out, null, 1));
  const defects = out.followups.filter((f) => f.label === "defect");
  const count = (v) => defects.filter((f) => f.raised === v).length;
  console.log(
    `${out.followups.length} follow-ups, ${defects.length} defects: ${count(RAISED)} raised, ${count(NOT_RAISED)} not raised, ${count(NO_LEDGER)} no ledger -> ${outFile}`,
  );
}

runWhenMain(import.meta.url, USAGE, main);

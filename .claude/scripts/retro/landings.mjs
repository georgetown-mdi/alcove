#!/usr/bin/env node
//
// Landings step of the retro kit: for each item the previous retro filed,
// its board status, the PRs that delivered it and its acceptance criteria,
// listed for grading against the tree. Writes the list to --out and a summary
// to stdout.
//
// Usage:
//   node landings.mjs --items FILE... --prs FILE --out FILE [--board FILE]
//
// --items names a text file whose lines name the filed items as
// `<board>/<itemId>` (a review day's FINAL/filed.md, a retro's list of its
// filings); repeat it for each file. --prs is the merged PR bodies
// followups.mjs reads as its own --prs. --board is a JSON object of
// `<board>/<itemId>` to the item as `fetch-issues.mjs --json` prints it, or to
// its body alone; without it the items are read through fetch-issues.mjs.
//
// Rules:
//   - An item is named once, however many lines or files name it.
//   - An item's delivering PRs are those its body's `Delivered by:` line
//     names; with none, the merged PRs whose Implements or Part of line names
//     it (lib/implementsLine.mjs, through review-day.mjs's deliveredBy), each
//     reported `pr-body` for an Implements line and `part-of` for a Part of
//     line; else it has none. A row's `from` is `pr-body` when any of its PRs
//     is, else `part-of`.
//   - Its criteria are the top-level bullets under its body's
//     `## Acceptance criteria` heading, each with its continuation lines.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { implementersOf, implementingPrs } from "../lib/implementsLine.mjs";
import { parseFlags, readJson, runWhenMain, UsageError } from "./args.mjs";
import { deliveredBy } from "./review-day.mjs";

const USAGE =
  "Usage: node landings.mjs --items FILE... --prs FILE --out FILE [--board FILE]\n";

const FETCH_ISSUES = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "fetch-issues.mjs",
);

/**
 * Parse the landings step's arguments. Returns `{ ok: true, options }` or
 * `{ ok: false, message }`.
 */
export function parseArgs(argv) {
  const parsed = parseFlags(argv, {
    values: ["--prs", "--out", "--board"],
    lists: ["--items"],
    required: ["--prs", "--out"],
  });
  if (!parsed.ok) return parsed;
  if (parsed.positionals.length) {
    return { ok: false, message: `unexpected ${parsed.positionals[0]}` };
  }
  if (!parsed.lists["--items"].length) {
    return { ok: false, message: "--items is required" };
  }
  return {
    ok: true,
    options: {
      items: parsed.lists["--items"],
      prs: parsed.values["--prs"],
      out: parsed.values["--out"],
      board: parsed.values["--board"] ?? null,
    },
  };
}

/** The `<board>/<itemId>` refs `text` names, each once, in order. */
export function itemRefs(text) {
  const refs = new Set();
  for (const m of text.matchAll(/(?<![\w/])(\d{1,3})\/(\d{6,})(?![\w/])/g)) {
    refs.add(`${m[1]}/${m[2]}`);
  }
  return [...refs];
}

/** The top-level bullets under `body`'s `## Acceptance criteria` heading. */
export function acceptanceCriteria(body) {
  const lines = (body || "").split(/\r?\n/);
  const start = lines.findIndex((l) =>
    /^##\s+Acceptance criteria\s*$/i.test(l),
  );
  if (start < 0) return null;
  const criteria = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#+\s/.test(line)) break;
    const bullet = /^(?:[-*]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/.exec(line);
    if (bullet) criteria.push(bullet[1].trim());
    else if (line.trim() && criteria.length) {
      criteria[criteria.length - 1] += ` ${line.trim()}`;
    }
  }
  return criteria;
}

/**
 * Items by ref as `fetch-issues.mjs --json` prints them; `run` is the process
 * runner, execFileSync's signature. A ref the board does not return is absent.
 */
export function readItems(refs, run = execFileSync) {
  const byBoard = new Map();
  for (const ref of refs) {
    const [board, id] = ref.split("/");
    if (!byBoard.has(board)) byBoard.set(board, []);
    byBoard.get(board).push(id);
  }
  const items = new Map();
  for (const [board, ids] of byBoard) {
    const out = run(process.execPath, [FETCH_ISSUES, "--json", board, ...ids], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    for (const item of JSON.parse(out)) {
      if (item.type !== "missing") items.set(`${board}/${item.id}`, item);
    }
  }
  return items;
}

/**
 * The landings of `refs`: `items` maps a ref to its board item (or its body
 * as a string), `prs` is the merged PR list. Returns `{ items, counts }`.
 */
export function landings(refs, items, prs) {
  const closing = implementingPrs(prs);
  const implementers = implementingPrs(prs, { partOf: true });
  const prByNumber = new Map((prs ?? []).map((p) => [p.number, p]));
  const rows = refs.map((ref) => {
    const raw = items.get(ref);
    const item = typeof raw === "string" ? { body: raw } : raw;
    if (!item) {
      return {
        ref,
        status: "not on the board",
        prs: [],
        from: null,
        criteria: null,
      };
    }
    const d = deliveredBy(item.body, ref, implementers);
    const criteria = acceptanceCriteria(item.body);
    const closes = new Set(implementersOf(closing, ref));
    const prFrom = (n) =>
      d.from === "implements"
        ? closes.has(n)
          ? "pr-body"
          : "part-of"
        : d.from;
    const prList = d.prs.map((n) => {
      const p = prByNumber.get(n);
      return {
        number: n,
        title: p?.title ?? null,
        mergedAt: p?.mergedAt ?? null,
        from: prFrom(n),
      };
    });
    return {
      ref,
      title: item.title ?? null,
      status: item.fields?.Status ?? null,
      prs: prList,
      from:
        d.from !== "implements"
          ? d.from
          : prList.some((p) => p.from === "pr-body")
            ? "pr-body"
            : "part-of",
      criteria,
    };
  });
  const tally = (key) => {
    const by = {};
    for (const r of rows) by[key(r)] = (by[key(r)] || 0) + 1;
    return by;
  };
  return {
    items: rows,
    counts: {
      items: rows.length,
      byStatus: tally((r) => r.status ?? "no status"),
      byPrSource: tally((r) => r.from ?? "no PR"),
      criteria: rows.reduce((t, r) => t + (r.criteria?.length ?? 0), 0),
      noCriteriaHeading: rows.filter((r) => r.criteria === null).length,
    },
  };
}

/** The landings as text. */
export function formatLandings(out) {
  const c = out.counts;
  const lines = [
    `${c.items} items; status ${JSON.stringify(c.byStatus)}; delivering PR from ${JSON.stringify(c.byPrSource)}; ${c.criteria} criteria to grade, ${c.noCriteriaHeading} items with no criteria heading`,
  ];
  for (const r of out.items) {
    const prs = r.prs.length
      ? r.prs
          .map(
            (p) =>
              `#${p.number}${p.from === "part-of" && r.from !== "part-of" ? " (part-of)" : ""}`,
          )
          .join(" ")
      : "no PR";
    lines.push(
      `  ${r.ref} ${r.status ?? "no status"}; ${prs}${r.from ? ` (${r.from})` : ""}; ${r.criteria ? `${r.criteria.length} criteria` : "no criteria heading"}`,
    );
  }
  return lines.join("\n");
}

async function main(argv) {
  const parsed = parseArgs(argv);
  if (!parsed.ok) throw new UsageError(parsed.message);
  const { options } = parsed;
  const refs = itemRefs(
    options.items.map((f) => fs.readFileSync(f, "utf8")).join("\n"),
  );
  const items = options.board
    ? new Map(Object.entries(readJson(options.board)))
    : readItems(refs);
  const out = landings(refs, items, readJson(options.prs));
  fs.writeFileSync(options.out, JSON.stringify(out, null, 1));
  console.log(formatLandings(out));
}

runWhenMain(import.meta.url, USAGE, main);

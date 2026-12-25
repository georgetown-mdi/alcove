#!/usr/bin/env node
//
// Search every place a standing owner ruling can live, so a session runs one
// command before it files or presents a decision. A question a ruling the
// owner gave in his own words, quoted verbatim, already answers is not filed
// and not docketed: the ruling is cited instead. Every other hit is context.
//
// Usage:
//   node find-rulings.mjs <word> [word ...]
//   node find-rulings.mjs --section <name> <word> [word ...]
//   node find-rulings.mjs --fresh <word> [word ...]
//
// A hit holds every given word, case-insensitively, each starting at a word
// start: `poll` matches `polling`, and `sent` does not match `consent`. Pass the decision's 2-3 most specific subject words. Sections, in
// order:
//
//   - Board items: every item on boards 9 and 10, Done included, whose title or
//     body holds every word, printed as `board/itemId [status] title`, then each
//     body line holding a ruling marker ("ruling", "ruled", "decided",
//     "settled", "ratified", "not to be re-raised", or "owner" followed on the
//     line by a date or a quotation mark), trimmed to about 240 characters.
//     Items whose title holds the words come first, then items whose ruling
//     lines do.
//   - Cited rulings: items those ruling lines name by id that hold ruling lines
//     of their own, so an earlier ruling worded differently is still found.
//   - Documented behavior: lines in docs/ and docs/spec/ at origin/staging that
//     hold every word: agent-written context, cited as such, settling no
//     question.
//   - Design records and agent rules: the same over docs/notes/,
//     CONTRIBUTING.md, CLAUDE.md, and the markdown under .claude/.
//   - Commits: the 10 most recent origin/staging commits whose message holds
//     every word.
//   - scratch/ session records (gitignored, host-local), when the directory
//     exists: the paths of the markdown files holding every word.
//
// The section names `--section` takes, one per section above in order: board,
// cited, docs, records, commits, scratch.
//
// Default output stays under 29,000 characters, so a Bash call shows all of it
// and no caller needs `| head`. It is, in order:
//
//   - a first line giving, per section, the matches and the number cut from the
//     default view, and the flag that prints each cut section;
//   - every owner-quoted line across all sections: a ruling line with "owner"
//     followed on the line by a quotation mark, or an owner marker line saying
//     "verbatim", and the quotation lines such a marker brings with it. A board
//     item's owner-quoted line counts only when its marker line and the lines it
//     brings hold every search word together (an item matches on its whole
//     body, so a quotation about another subject is not the ruling asked for).
//     These fill the output first; when they alone pass the limit, those that
//     fit in order are printed and the first line counts the rest;
//   - the other lines, each section in order, filled one entry at a time across
//     the sections until the limit, so a large board section does not push out
//     the commits and the docs. A board item shows up to 8 of its other ruling
//     lines.
//
// `--section <name>` prints that one section in full, with no limit and no cut.
// An unknown name is a usage error that lists the names.
//
// origin/staging is fetched first; when the fetch fails the local ref is
// searched and a note says so. Exits 0 whether or not anything matched, and 1
// when a source could not be searched, so a partial search is not mistaken for
// an empty one. A board counts as not searched when its listing does not add up
// to the item count the API reports. The completeness check and its limit:
// fetchAllItems in lib/projectItems.mjs.
//
// Each board's listing is kept for 10 minutes in the primary checkout's
// gitignored scratch/ (find-rulings.board-<n>.json) and reused by every run on
// the host, whatever its words. A run that reuses one prints a note saying when
// the listing was read; without that note the boards were read by the run
// itself. An older listing is never used, not even when a fresh one fails.
// Anything written since a listing is not in it: `--fresh` lists both boards
// again, whatever is kept, and keeps the new listings in place of the old.
//
// Worked example, a made-up question of whether the default poll interval is
// 5 seconds, which the owner had already ruled twice:
//
//   node .claude/scripts/find-rulings.mjs poll interval
//
// lists the Done item "Set the default poll interval" among the first board
// items, with its Ruling lines (owner, 2026-01-05: "keep 5 seconds; not to be
// re-raised"); the Done item "Explain the wait between checks" under the cited
// rulings, with its 2026-01-12 ruling (its body says "wait", not "poll");
// docs/CLI.md among the documented behavior; and docs/notes/poll-timing.md
// among the design records.

import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchAllItems } from "./lib/projectItems.mjs";

/** The section names `--section` takes, in output order. */
export const SECTION_NAMES = [
  "board",
  "cited",
  "docs",
  "records",
  "commits",
  "scratch",
];

const USAGE =
  "Usage: node find-rulings.mjs [--section <name>] [--fresh] <word> [word ...]\n" +
  "       (searches both boards in every status, docs, rules, the staging log, and scratch/;\n" +
  "       --section prints one section in full, uncut; --fresh lists both boards again\n" +
  "       instead of reusing a kept listing)\n" +
  `       section names: ${SECTION_NAMES.join(", ")}\n`;

const BOARDS = [9, 10];
const STAGING_REF = "origin/staging";
const LINE_LIMIT = 240;
const COMMIT_LIMIT = 10;
const ITEM_LINE_CAP = 8;

/** How long a kept board listing is reused. */
export const LISTING_REUSE_MS = 10 * 60 * 1000;

/** The most characters the default output prints, `notes` aside. */
export const OUTPUT_LIMIT = 29000;
const SECTION_RESERVE = 100;

/**
 * The first `limit` entries of `list` and the number cut off.
 */
export function capList(list, limit) {
  return {
    shown: list.slice(0, limit),
    more: Math.max(0, list.length - limit),
  };
}

const OWNER_MARKER = /\bowner\b(?!-).*?(?:\d{4}-\d{2}-\d{2}|["\u201c])/i;
const OWNER_THEN_QUOTE = /\bowner\b(?!-)[^"\u201c]*["\u201c]/i;
const QUOTE_MARK = /["\u201c]/;

const RULING_MARKERS = [
  /\brul(?:ing|ings|ed)\b/i,
  /\bdecided\b/i,
  /\bsettled\b/i,
  /\bratified\b/i,
  /not to be re-?raised/i,
  OWNER_MARKER,
];

/**
 * Whether `line` introduces the owner's words: "owner" followed on the line by
 * a date or a quotation mark ("owner-only" is not the owner). The lines a
 * marker heading or a marker line ending in a colon brings in follow it.
 */
function introducesOwner(line) {
  return OWNER_MARKER.test(line);
}

/**
 * Whether `line` holds the owner's own words: "owner" followed on the line by a
 * quotation mark, or an owner marker line that says "verbatim".
 */
export function isOwnerQuoted(line) {
  return (
    OWNER_THEN_QUOTE.test(line) ||
    (introducesOwner(line) && /\bverbatim\b/i.test(line))
  );
}

/**
 * A case-insensitive pattern for `word` starting at a word start, so a suffix
 * still matches (`poll` in `polling`) while a word ending in it does not
 * (`sent` in `consent`).
 */
function wordStartPattern(word) {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}`, "iu");
}

/**
 * Whether `text` holds every word in `words`, case-insensitively, each starting
 * at a word start. An empty word list matches nothing.
 */
export function holdsAllWords(text, words) {
  if (words.length === 0 || typeof text !== "string") return false;
  return words.every((word) => wordStartPattern(word).test(text));
}

/**
 * The numeric board item ids (8 digits or more, so a PR number is not one)
 * named in `lines`, as a set of numbers.
 */
export function citedItemIds(lines) {
  const ids = new Set();
  for (const line of lines) {
    for (const match of line.matchAll(/(?<!\d)\d{8,10}(?!\d)/g)) {
      ids.add(Number(match[0]));
    }
  }
  return ids;
}

/**
 * The index of the first ruling marker in `line`, or -1 when it holds none.
 */
export function rulingMarkerIndex(line) {
  let first = -1;
  for (const marker of RULING_MARKERS) {
    const match = marker.exec(line);
    if (match && (first === -1 || match.index < first)) first = match.index;
  }
  return first;
}

/**
 * A window of at most `limit` characters of `line`, trimmed, starting a little
 * before `index` so a match deep in a long soft-wrapped paragraph stays visible.
 */
export function excerpt(line, index = 0, limit = LINE_LIMIT) {
  const text = line.trim();
  if (text.length <= limit) return text;
  const offset = Math.max(0, index - (line.length - line.trimStart().length));
  const start = Math.max(0, Math.min(offset - 60, text.length - limit));
  const head = start > 0 ? "..." : "";
  const tail = start + limit < text.length ? "..." : "";
  return head + text.slice(start, start + limit) + tail;
}

const SECTION_LINE_LIMIT = 8;
const HEADING = /^\s*#{1,6}\s/;

/**
 * The body lines holding a ruling marker, each as an excerpt around it with
 * whether it is owner-quoted and its group (a marker line and the lines it
 * brings in share one), as { text, owner, group }. A marker heading also brings
 * the first lines of its section, and a marker line ending in a colon the line
 * after it, since a hard-wrapped body puts the ruling's own words there. A line
 * brought in is owner-quoted when it holds a quotation mark under an owner
 * marker heading or after an owner marker line ending in a colon, or when it is
 * itself owner-quoted; the line after an owner marker line ending in a colon is
 * owner-quoted.
 */
export function rulingEntries(body) {
  if (typeof body !== "string") return [];
  const lines = body.split(/\r?\n/);
  const out = [];
  let group = -1;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const index = rulingMarkerIndex(line);
    i += 1;
    if (index === -1) continue;
    group += 1;
    const introduces = introducesOwner(line);
    out.push({ text: excerpt(line, index), owner: isOwnerQuoted(line), group });
    if (HEADING.test(line)) {
      let taken = 0;
      let afterIntroduction = false;
      while (
        i < lines.length &&
        !HEADING.test(lines[i]) &&
        taken < SECTION_LINE_LIMIT
      ) {
        const pulled = lines[i];
        if (pulled.trim() !== "") {
          const owner =
            isOwnerQuoted(pulled) ||
            ((introduces || afterIntroduction) && QUOTE_MARK.test(pulled));
          out.push({ text: excerpt(pulled), owner, group });
          afterIntroduction =
            introducesOwner(pulled) && pulled.trimEnd().endsWith(":");
          taken += 1;
        }
        i += 1;
      }
    } else if (line.trimEnd().endsWith(":")) {
      while (i < lines.length && lines[i].trim() === "") i += 1;
      if (i < lines.length && !HEADING.test(lines[i])) {
        out.push({ text: excerpt(lines[i]), owner: introduces, group });
        i += 1;
      }
    }
  }
  return out;
}

/** The text of each ruling line in `body`; see `rulingEntries`. */
export function rulingLines(body) {
  return rulingEntries(body).map((entry) => entry.text);
}

/** The index of the first of `words` in `line`, for centering its excerpt. */
function firstWordIndex(line, words) {
  const indices = words
    .map((word) => line.search(wordStartPattern(word)))
    .filter((index) => index !== -1);
  return indices.length === 0 ? 0 : Math.min(...indices);
}

function git(args, cwd) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/**
 * Lines at origin/staging holding every word, as { path, line, text }. One git
 * grep with --all-match narrows to files holding every word; it prints lines
 * holding any of them, so each line is filtered again here.
 */
function grepStaging(words, root) {
  const args = ["grep", "-n", "-i", "-F", "--full-name", "--all-match"];
  for (const word of words) args.push("-e", word);
  args.push(
    STAGING_REF,
    "--",
    "docs",
    ":(exclude)docs/spec/wording-changes",
    "CONTRIBUTING.md",
    "CLAUDE.md",
    ":(glob).claude/**/*.md",
  );
  let output;
  try {
    output = git(args, root);
  } catch (err) {
    // git grep exits 1 when nothing matched.
    if (err.status === 1) return [];
    throw err;
  }
  const prefix = `${STAGING_REF}:`;
  const hits = [];
  for (const raw of output.split("\n")) {
    if (!raw.startsWith(prefix)) continue;
    const rest = raw.slice(prefix.length);
    const match = /^(.*?):(\d+):(.*)$/.exec(rest);
    if (!match) continue;
    const [, path, line, text] = match;
    if (holdsAllWords(text, words)) hits.push({ path, line, text });
  }
  return hits;
}

/**
 * The most recent origin/staging commits whose message holds every word, as
 * "sha subject". git log --grep matches anywhere in a word, so its result is
 * filtered again with the word-start match the other sources use.
 */
function stagingCommits(words, root) {
  const args = ["log", STAGING_REF, "--all-match", "-i", "-F"];
  for (const word of words) args.push(`--grep=${word}`);
  args.push("--format=%h %s%x00%B%x1e");
  return git(args, root)
    .split("\x1e")
    .map((record) => record.trim())
    .filter((record) => holdsAllWords(record.replace("\0", "\n"), words))
    .slice(0, COMMIT_LIMIT)
    .map((record) => record.slice(0, record.indexOf("\0")));
}

function markdownFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...markdownFiles(path));
    else if (entry.isFile() && entry.name.endsWith(".md")) out.push(path);
  }
  return out;
}

/** The primary checkout's scratch/, which every linked worktree shares. */
function primaryScratch(root) {
  const commonDir = resolve(
    root,
    git(["rev-parse", "--git-common-dir"], root).trim(),
  );
  return join(dirname(commonDir), "scratch");
}

/**
 * The scratch/ directories to search: this checkout's and the main checkout's,
 * since a linked worktree has no scratch/ of its own.
 */
function scratchDirs(root) {
  const candidates = [join(root, "scratch"), primaryScratch(root)];
  return [...new Set(candidates)].filter(
    (dir) => existsSync(dir) && statSync(dir).isDirectory(),
  );
}

/** The listing kept at `path`, or null where none can be read. */
function keptListing(path) {
  try {
    const { readAt, items } = JSON.parse(readFileSync(path, "utf8"));
    return Number.isFinite(readAt) && Array.isArray(items)
      ? { readAt, items }
      : null;
  } catch {
    return null;
  }
}

/**
 * Every item of `board`, as { items, readAt, reused }: the listing kept in
 * `directory` when it was read less than LISTING_REUSE_MS ago and `fresh` is not
 * set, else a new one, which is kept in its place. `readAt` is when the listing
 * began, since a page already read misses a change made before the last one. The
 * file is replaced by a rename, so runs side by side each read a whole one. A
 * listing that cannot be kept is still returned.
 */
export async function boardListing(
  board,
  { directory, fresh = false, now = Date.now, fetchItems = fetchAllItems },
) {
  const path = join(directory, `find-rulings.board-${board}.json`);
  const readAt = now();
  const kept = fresh ? null : keptListing(path);
  const age = kept === null ? Infinity : readAt - kept.readAt;
  if (age >= 0 && age < LISTING_REUSE_MS) return { ...kept, reused: true };
  const items = await fetchItems(board, { withBody: true });
  const temporary = `${path}.${process.pid}.tmp`;
  try {
    mkdirSync(directory, { recursive: true });
    writeFileSync(temporary, JSON.stringify({ readAt, items }));
    renameSync(temporary, path);
  } catch (err) {
    process.stderr.write(
      `note: could not keep the listing of board ${board}: ${err.message}\n`,
    );
  }
  return { items, readAt, reused: false };
}

/** The line saying when a reused listing was read. */
export function reuseNote(board, readAt, now = Date.now()) {
  const minutes = Math.floor((now - readAt) / 60_000);
  const time = new Date(readAt).toISOString().slice(0, 19);
  return `note: board ${board} as listed at ${time}Z, ${minutes} min ago; anything written since is not in it, and --fresh reads the boards again`;
}

async function boardHits(words, { directory, fresh }) {
  const results = await Promise.allSettled(
    BOARDS.map((board) => boardListing(board, { directory, fresh })),
  );
  const items = [];
  const failures = [];
  const reused = [];
  results.forEach((result, i) => {
    if (result.status === "rejected") {
      failures.push(
        `board ${BOARDS[i]}: ${result.reason?.message ?? result.reason}`,
      );
      return;
    }
    if (result.value.reused) {
      reused.push(reuseNote(BOARDS[i], result.value.readAt));
    }
    for (const item of result.value.items) {
      const ruling = rulingEntries(item.body);
      items.push({
        board: BOARDS[i],
        id: item.id,
        status: item.fields.Status ?? "-",
        title: item.title,
        body: item.body,
        ruling,
        lines: ruling.map((entry) => entry.text),
      });
    }
  });
  const hits = items.filter((item) =>
    holdsAllWords(`${item.title ?? ""}\n${item.body ?? ""}`, words),
  );
  hits.sort((a, b) => hitRank(b, words) - hitRank(a, words));
  return { hits, cited: citedRulings(hits, items), failures, reused };
}

/**
 * Sort weight for a board hit, highest first: a title holding every word, then
 * a ruling line holding one of them, then any ruling line at all.
 */
export function hitRank(hit, words) {
  const titleWords = words.filter((word) => holdsAllWords(hit.title, [word]));
  const lineHoldsWord = hit.lines.some((line) =>
    words.some((word) => holdsAllWords(line, [word])),
  );
  return (
    (titleWords.length === words.length ? 8 : titleWords.length > 0 ? 4 : 0) +
    (lineHoldsWord ? 2 : 0) +
    (hit.lines.length > 0 ? 1 : 0)
  );
}

/**
 * Items a hit's ruling lines name that are not hits themselves and hold ruling
 * lines of their own: an earlier ruling worded without the search words is
 * found through the later one that cites it. One level deep.
 */
export function citedRulings(hits, items) {
  const hitIds = new Set(hits.map((hit) => hit.id));
  const byId = new Map(items.map((item) => [item.id, item]));
  const cited = new Map();
  for (const hit of hits) {
    for (const id of citedItemIds(hit.lines)) {
      const item = byId.get(id);
      if (!item || hitIds.has(id) || item.lines.length === 0) continue;
      const entry = cited.get(id) ?? { ...item, citedBy: [] };
      entry.citedBy.push(`${hit.board}/${hit.id}`);
      cited.set(id, entry);
    }
  }
  return [...cited.values()];
}

/**
 * A board item as a printable entry: its header line and its ruling lines.
 * `suffix` is appended to the header. An owner-quoted line is filled into the
 * default view first only when its group (a marker line and the lines it
 * brings in) holds every one of `words`, or always when `words` is null, as for a cited item, worded without the search words: an item matches on its whole body, and
 * an owner quotation about another subject is not the ruling asked for.
 */
export function itemEntry(item, words, suffix = "") {
  const groupText = new Map();
  for (const line of item.ruling) {
    const previous = groupText.get(line.group) ?? "";
    groupText.set(line.group, `${previous}\n${line.text}`);
  }
  const relevantGroups = new Set(
    [...groupText]
      .filter(([, text]) => words === null || holdsAllWords(text, words))
      .map(([group]) => group),
  );
  return {
    header: `${item.board}/${item.id} [${item.status}] ${item.title}${suffix}`,
    lines: item.ruling.map((line) => ({
      text: line.text,
      owner: line.owner && relevantGroups.has(line.group),
    })),
  };
}

/** A one-line entry with no header, owner-quoted or not. */
export function flatEntry(text, owner = false) {
  return { header: null, lines: [{ text, owner }] };
}

function entryLines(entry, lines) {
  const indent = entry.header === null ? "" : "    ";
  return lines.map((line) => `${indent}${line.text}\n`).join("");
}

function entryHeader(entry) {
  return entry.header === null ? "" : `${entry.header}\n`;
}

function sectionHeading(section) {
  return `\n== ${section.title} ==\n`;
}

/**
 * What the default view prints of `entry` outside the owner-quoted block: its
 * header and ruling lines that are not owner-quoted, at most ITEM_LINE_CAP of
 * them. The text is empty when the entry has only owner-quoted lines, all
 * printed in that block. `linesCut` counts the ruling lines the cap left out.
 */
function restOf(entry) {
  const others = entry.lines.filter((line) => !line.owner);
  if (entry.lines.length > 0 && others.length === 0) {
    return { text: "", linesCut: 0 };
  }
  const capped = capList(others, ITEM_LINE_CAP);
  const more =
    capped.more > 0 ? `    ... and ${capped.more} more ruling lines\n` : "";
  return {
    text: entryHeader(entry) + entryLines(entry, capped.shown) + more,
    linesCut: capped.more,
  };
}

/**
 * The owner-quoted block: each entry's header once, then its owner-quoted
 * lines, in section order, until `budget` characters. A line that does not fit
 * ends the block, so the lines before it are the ones kept. `printed[i][j]` is
 * the number of owner lines printed for entry j of section i.
 */
function ownerBlockOf(sections, budget) {
  const heading = "\n== Owner-quoted lines, every section ==\n";
  let shown = 0;
  let text = "";
  let used = heading.length;
  let full = false;
  const printed = sections.map((section) => section.entries.map(() => 0));
  sections.forEach((section, i) => {
    section.entries.forEach((entry, j) => {
      let header = entryHeader(entry);
      for (const line of entry.lines.filter((candidate) => candidate.owner)) {
        const piece = header + entryLines(entry, [line]);
        if (full || used + piece.length > budget) {
          full = true;
          continue;
        }
        text += piece;
        used += piece.length;
        header = "";
        shown += 1;
        printed[i][j] += 1;
      }
    });
  });
  return { shown, printed, text: shown === 0 ? "" : heading + text };
}

function ownerLineCount(sections) {
  return sections.reduce(
    (sum, section) =>
      sum +
      section.entries.reduce(
        (inner, entry) =>
          inner + entry.lines.filter((line) => line.owner).length,
        0,
      ),
    0,
  );
}

function summaryLine(sections, cuts, ownerCount, ownerShown) {
  const parts = sections.map((section, i) => {
    const matches = section.entries.length;
    const { entries, lines } = cuts[i];
    const cut =
      entries === 0 && lines === 0
        ? "0 cut"
        : `${entries} cut${lines > 0 ? ` + ${lines} ruling lines` : ""} (--section ${section.name})`;
    return `${section.name} ${matches} ${matches === 1 ? "match" : "matches"}, ${cut}`;
  });
  const owner =
    ownerShown === ownerCount
      ? `Owner-quoted lines: ${ownerCount}, all printed.`
      : `Owner-quoted lines: ${ownerCount}, ${ownerShown} printed: they alone pass the limit, so the rest are cut; --section <name> prints them.`;
  return `find-rulings: ${parts.join("; ")}. ${owner}\n`;
}

/**
 * The default output for `sections` (each { name, title, entries }), never
 * longer than `limit` characters unless `notes` alone are: a first line of
 * per-section match and cut counts, the owner-quoted lines, then the other
 * entries filled one at a time across the sections. Owner-quoted lines fill
 * first; when they alone pass `limit`, those that fit in order are printed and
 * the first line counts the rest. `notes` are printed after the first line.
 */
export function renderDefault(
  sections,
  { notes = [], limit = OUTPUT_LIMIT } = {},
) {
  const notesText = notes.map((note) => `${note}\n`).join("");
  const candidates = sections.map((section) =>
    section.entries.map(restOf).filter((rest) => rest.text !== ""),
  );
  const maxCuts = sections.map((section, i) => ({
    entries: section.entries.length,
    lines: candidates[i].reduce((sum, rest) => sum + rest.linesCut, 0),
  }));
  const ownerCount = ownerLineCount(sections);
  const summaryReserve = summaryLine(
    sections,
    maxCuts,
    ownerCount,
    ownerCount + 1,
  ).length;
  const owner = ownerBlockOf(
    sections,
    limit - summaryReserve - notesText.length,
  );
  const budget = limit - summaryReserve - notesText.length - owner.text.length;

  const taken = sections.map(() => 0);
  const stopped = sections.map(() => false);
  let used = 0;
  let progress = true;
  while (progress) {
    progress = false;
    candidates.forEach((list, i) => {
      if (stopped[i] || taken[i] >= list.length) return;
      const next = list[taken[i]];
      const extra =
        taken[i] === 0
          ? sectionHeading(sections[i]).length + SECTION_RESERVE
          : 0;
      if (used + extra + next.text.length > budget) {
        stopped[i] = true;
        return;
      }
      used += extra + next.text.length;
      taken[i] += 1;
      progress = true;
    });
  }

  const cuts = sections.map((section, i) => {
    const ownerOnlyUnprinted = section.entries.filter(
      (entry, j) =>
        entry.lines.length > 0 &&
        entry.lines.every((line) => line.owner) &&
        owner.printed[i][j] === 0,
    ).length;
    return {
      entries: candidates[i].length - taken[i] + ownerOnlyUnprinted,
      lines: candidates[i]
        .slice(0, taken[i])
        .reduce((sum, rest) => sum + rest.linesCut, 0),
    };
  });
  let rest = "";
  sections.forEach((section, i) => {
    if (taken[i] === 0) return;
    rest += sectionHeading(section);
    rest += candidates[i]
      .slice(0, taken[i])
      .map((entry) => entry.text)
      .join("");
    const notShown = candidates[i].length - taken[i];
    if (notShown > 0) {
      rest += `... ${notShown} more not shown: --section ${section.name}\n`;
    }
  });
  return (
    summaryLine(sections, cuts, ownerCount, owner.shown) +
    notesText +
    owner.text +
    rest
  );
}

/**
 * `section` printed in full, with every entry and every line and no limit,
 * after a first line giving its match count and `notes`.
 */
export function renderSection(section, { notes = [] } = {}) {
  const matches = section.entries.length;
  const first = `find-rulings: ${section.name} ${matches} ${matches === 1 ? "match" : "matches"}, printed in full.\n`;
  const notesText = notes.map((note) => `${note}\n`).join("");
  const body =
    matches === 0
      ? "none\n"
      : section.entries
          .map((entry) => entryHeader(entry) + entryLines(entry, entry.lines))
          .join("");
  return first + notesText + sectionHeading(section) + body;
}

/**
 * The words, the `--section` name and whether `--fresh` is in `argv`, or an
 * `error` message. A `--section` value must be one of SECTION_NAMES, and at
 * least one word is required.
 */
export function parseArgs(argv) {
  const words = [];
  let section = null;
  let fresh = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--section" || arg.startsWith("--section=")) {
      const value =
        arg === "--section" ? argv[(i += 1)] : arg.slice("--section=".length);
      if (value === undefined || !SECTION_NAMES.includes(value)) {
        return {
          words,
          section,
          fresh,
          error: `unknown section ${value === undefined ? "(none given)" : JSON.stringify(value)}; the section names are ${SECTION_NAMES.join(", ")}`,
        };
      }
      section = value;
    } else if (arg === "--fresh") {
      fresh = true;
    } else if (arg.trim() !== "") {
      words.push(arg);
    }
  }
  return {
    words,
    section,
    fresh,
    error: words.length === 0 ? "no words given" : null,
  };
}

async function main() {
  process.stdout.on("error", (err) => {
    if (err.code === "EPIPE") process.exit(0);
    throw err;
  });

  const {
    words,
    section: onlySection,
    fresh,
    error,
  } = parseArgs(process.argv.slice(2));
  if (error !== null) {
    process.stderr.write(`${error}\n${USAGE}`);
    process.exit(2);
  }
  const root = git(["rev-parse", "--show-toplevel"]).trim();
  const notes = [];
  let incomplete = false;

  const boards = boardHits(words, { directory: primaryScratch(root), fresh });
  try {
    git(["fetch", "--quiet", "origin", "staging"], root);
  } catch {
    notes.push(`note: could not fetch ${STAGING_REF}; searching the local ref`);
  }

  const { hits, cited, failures, reused } = await boards;
  notes.push(...reused);
  for (const failure of failures) {
    notes.push(`could not search ${failure}`);
    incomplete = true;
  }

  let repoHits = [];
  try {
    repoHits = grepStaging(words, root);
  } catch (err) {
    notes.push(`could not search ${STAGING_REF}: ${err.message}`);
    incomplete = true;
  }
  const isRecord = (hit) =>
    !hit.path.startsWith("docs/") || hit.path.startsWith("docs/notes/");
  const repoEntry = (hit) =>
    flatEntry(
      `${hit.path}:${hit.line}: ${excerpt(hit.text, firstWordIndex(hit.text, words))}`,
      isOwnerQuoted(hit.text),
    );

  let commits = [];
  try {
    commits = stagingCommits(words, root);
  } catch (err) {
    notes.push(`could not search the log: ${err.message}`);
    incomplete = true;
  }

  const paths = scratchDirs(root)
    .flatMap((dir) => markdownFiles(dir))
    .filter((path) => holdsAllWords(readFileSync(path, "utf8"), words))
    .map((path) => relative(process.cwd(), path) || path);

  const sections = [
    {
      name: "board",
      title: `Board items holding every word (boards ${BOARDS.join(", ")}, every status)`,
      entries: hits.map((item) => itemEntry(item, words)),
    },
    {
      name: "cited",
      title: "Rulings those items' ruling lines cite",
      entries: cited.map((item) =>
        itemEntry(item, null, ` (cited by ${item.citedBy.join(", ")})`),
      ),
    },
    {
      name: "docs",
      title: `Documented behavior in docs/ and docs/spec/ at ${STAGING_REF}: agent-written context, not a ruling`,
      entries: repoHits.filter((hit) => !isRecord(hit)).map(repoEntry),
    },
    {
      name: "records",
      title:
        "Design records and agent rules (docs/notes/, CONTRIBUTING.md, CLAUDE.md, .claude/)",
      entries: repoHits.filter(isRecord).map(repoEntry),
    },
    {
      name: "commits",
      title: `Commits on ${STAGING_REF} (${COMMIT_LIMIT} most recent)`,
      entries: commits.map((commit) => flatEntry(commit)),
    },
    {
      name: "scratch",
      title: "scratch/ session records (paths only)",
      entries: paths.map((path) => flatEntry(path)),
    },
  ];

  const output =
    onlySection === null
      ? renderDefault(sections, { notes })
      : renderSection(
          sections.find((section) => section.name === onlySection),
          { notes },
        );
  process.stdout.write(output);
  process.exit(incomplete ? 1 : 0);
}

// CLI entry: only runs when invoked directly, so the test can import the pure
// functions.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    process.stderr.write(`${err.message ?? err}\n`);
    process.exit(1);
  });
}

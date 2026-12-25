#!/usr/bin/env node
// Prints the spec sentences added, dropped and reworded between two revisions,
// for the reviewer of a change to docs/spec/ (.claude/commands/review-round.md,
// Step 1). It exits 0 whether or not there are changes, and 2 when a revision
// or a file cannot be read.
//
// Usage: node scripts/check-spec-sentence-moves.mjs [--base <ref>] [--head <ref>]
// The head defaults to HEAD, and the base to the merge base of origin/staging
// and the head. A base given is compared as it is, not through a merge base.
//
// The units compared, across the changed Markdown files under docs/spec/
// together, so a unit moved from one file to another is unchanged:
//   - a prose sentence: paragraphs and list items are joined across their line
//     breaks, whitespace is collapsed, and the text is split after a `.`, `!`
//     or `?` (and any closing quote, bracket or emphasis) followed by
//     whitespace;
//   - a heading, by its text;
//   - a table row, its cells trimmed;
//   - a fenced code line and a front-matter line, each trimmed.
//
// Not compared: line breaks and indentation, a heading's `#` level, list and
// blockquote markers, the table alignment row, thematic breaks, the target of
// an inline Markdown link outside a code span (its text is compared), and any
// file outside docs/spec/ or not ending in .md.
//
// A dropped and an added unit of one kind are printed as one reworded unit when
// they share enough of their words (REWORDED_SIMILARITY); the closest pairs are
// joined first. The pairing is a guess from the words alone.

import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

/** The directory whose Markdown files are compared. */
export const SPEC_DIRECTORY = "docs/spec/";

/** The branch whose merge base with the head is the default base. */
const DEFAULT_BASE_BRANCH = "origin/staging";

/**
 * The least share of their words a dropped and an added unit have in common,
 * twice the shared words over the words of both, to be printed as one reworded
 * unit.
 */
export const REWORDED_SIMILARITY = 0.6;

const FENCE = /^\s*(`{3,}|~{3,})/;
const FENCE_CLOSE = /^\s*(`{3,}|~{3,})\s*$/;
const HEADING = /^\s{0,3}#{1,6}(?:\s+(.*?))?\s*$/;
const TABLE_ROW = /^\s*\|/;
const TABLE_ALIGNMENT = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const THEMATIC_BREAK = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
const BLOCKQUOTE_MARKER = /^\s*(?:>\s?)+/;
const LIST_MARKER = /^\s*(?:[-*+]|\d{1,9}[.)])\s+/;
const SENTENCE_END = /(?<=[.!?]["'`)\]*_]*)\s+/;
const CODE_SPAN_OR_LINK =
  /(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)|(!?\[(?:[^[\]`]|`[^`]*`|\[[^[\]]*\])*\])\((?:<[^<>\n]*>|(?:[^()\s]|\([^()\s]*\))*)(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?\s*\)/g;

/** Collapses every run of whitespace to one space and trims the ends. */
function normalizeWhitespace(text) {
  return text.replace(/\s+/g, " ").trim();
}

/** Splits joined prose into sentences after terminal punctuation. */
export function splitSentences(text) {
  const normalized = normalizeWhitespace(text);
  if (normalized === "") return [];
  return normalized.split(SENTENCE_END).filter((sentence) => sentence !== "");
}

/**
 * The text with each inline link's target emptied, `[text](target)` becoming
 * `[text]()`; a code span is left whole.
 */
export function withoutLinkTargets(text) {
  return text.replace(CODE_SPAN_OR_LINK, (match, codeTicks, linkText) =>
    codeTicks === undefined ? `${linkText}()` : match,
  );
}

/** The text two units of one kind are compared by. */
function comparedText(kind, text) {
  return kind === "code line" || kind === "front matter"
    ? text
    : withoutLinkTargets(text);
}

function closesFence(line, fence) {
  const closing = FENCE_CLOSE.exec(line.replace(BLOCKQUOTE_MARKER, ""));
  return (
    closing !== null &&
    closing[1][0] === fence[0] &&
    closing[1].length >= fence.length
  );
}

function tableRowText(line) {
  const cells = line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/)
    .map((cell) => normalizeWhitespace(cell));
  return cells.join(" | ");
}

/**
 * The comparison units of one Markdown document, in document order, each
 * `{ kind, text }` with kind one of "sentence", "heading", "table row",
 * "code line" or "front matter".
 */
export function specUnits(markdown) {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const units = [];
  let block = [];
  const flush = () => {
    for (const text of splitSentences(block.join(" "))) {
      units.push({ kind: "sentence", text });
    }
    block = [];
  };

  let index = 0;
  if (lines[0]?.trim() === "---") {
    const end = lines.findIndex((line, at) => at > 0 && line.trim() === "---");
    if (end > 0) {
      for (const line of lines.slice(1, end)) {
        const text = normalizeWhitespace(line);
        if (text !== "") units.push({ kind: "front matter", text });
      }
      index = end + 1;
    }
  }

  let fence = null;
  for (; index < lines.length; index += 1) {
    const line = lines[index];
    if (fence !== null) {
      if (closesFence(line, fence)) {
        fence = null;
        continue;
      }
      const text = normalizeWhitespace(line);
      if (text !== "") units.push({ kind: "code line", text });
      continue;
    }
    const opening = FENCE.exec(line.replace(BLOCKQUOTE_MARKER, ""));
    if (opening) {
      flush();
      fence = opening[1];
      continue;
    }
    if (line.trim() === "") {
      flush();
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      flush();
      const text = normalizeWhitespace((heading[1] ?? "").replace(/\s#+$/, ""));
      if (text !== "") units.push({ kind: "heading", text });
      continue;
    }
    if (TABLE_ROW.test(line)) {
      flush();
      if (!TABLE_ALIGNMENT.test(line)) {
        units.push({ kind: "table row", text: tableRowText(line) });
      }
      continue;
    }
    if (THEMATIC_BREAK.test(line)) {
      flush();
      continue;
    }
    let content = line.replace(BLOCKQUOTE_MARKER, "");
    if (LIST_MARKER.test(content)) {
      flush();
      content = content.replace(LIST_MARKER, "");
    }
    block.push(content.trim());
  }
  flush();
  return units;
}

function countUnits(files) {
  const counts = new Map();
  for (const [file, markdown] of files) {
    for (const unit of specUnits(markdown)) {
      const compared = comparedText(unit.kind, unit.text);
      const key = `${unit.kind}\u0000${compared}`;
      const entry = counts.get(key) ?? {
        ...unit,
        compared,
        count: 0,
        files: new Map(),
      };
      entry.count += 1;
      entry.files.set(file, (entry.files.get(file) ?? 0) + 1);
      counts.set(key, entry);
    }
  }
  return counts;
}

function surplus(from, against) {
  const left = [];
  for (const [key, entry] of from) {
    const other = against.get(key);
    const extra = entry.count - (other?.count ?? 0);
    if (extra <= 0) continue;
    const files = new Set(
      [...entry.files]
        .filter(([file, count]) => count > (other?.files.get(file) ?? 0))
        .map(([file]) => file),
    );
    left.push({ ...entry, count: extra, files });
  }
  return left;
}

function wordCounts(text) {
  const counts = new Map();
  for (const word of text.split(" ")) {
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  return counts;
}

function similarity(left, right) {
  let shared = 0;
  for (const [word, count] of left.words) {
    shared += Math.min(count, right.words.get(word) ?? 0);
  }
  return (2 * shared) / (left.length + right.length);
}

/**
 * Takes the closest dropped and added units of one kind out of both lists'
 * counts, and returns them as reworded units in the order they were dropped.
 */
function pairReworded(dropped, added) {
  const withWords = (entry) => {
    const words = wordCounts(entry.compared);
    return { entry, words, length: entry.compared.split(" ").length };
  };
  const newUnits = added.map(withWords);
  const candidates = [];
  dropped.map(withWords).forEach((old, order) => {
    for (const replacement of newUnits) {
      if (old.entry.kind !== replacement.entry.kind) continue;
      const score = similarity(old, replacement);
      if (score >= REWORDED_SIMILARITY) {
        candidates.push({ order, score, old, replacement });
      }
    }
  });
  candidates.sort((left, right) => right.score - left.score);
  const reworded = [];
  for (const { order, old, replacement } of candidates) {
    const count = Math.min(old.entry.count, replacement.entry.count);
    if (count === 0) continue;
    old.entry.count -= count;
    replacement.entry.count -= count;
    reworded.push({
      order,
      kind: old.entry.kind,
      old: old.entry.text,
      text: replacement.entry.text,
      count,
      oldFiles: old.entry.files,
      files: replacement.entry.files,
    });
  }
  return reworded
    .sort((left, right) => left.order - right.order)
    .map(({ order: _order, ...unit }) => unit);
}

/**
 * Compares the units of the base and head files, each a Map of path to
 * Markdown text. Returns the dropped and added units, each
 * `{ kind, text, count, files }`, and the reworded ones, which also hold `old`
 * and `oldFiles`, the text and files at the base.
 */
export function compareSpecFiles(baseFiles, headFiles) {
  const base = countUnits(baseFiles);
  const head = countUnits(headFiles);
  const dropped = surplus(base, head);
  const added = surplus(head, base);
  const reworded = pairReworded(dropped, added);
  const left = (entries) =>
    entries
      .filter((entry) => entry.count > 0)
      .map(({ kind, text, count, files }) => ({ kind, text, count, files }));
  return { reworded, dropped: left(dropped), added: left(added) };
}

const fileList = (files) => [...files].sort().join(", ");

/** The printed lines of a comparison, empty when no unit changed. */
export function formatChanges({ reworded, dropped, added }) {
  const lines = [];
  const section = (title, entries, render) => {
    if (entries.length === 0) return;
    const total = entries.reduce((sum, entry) => sum + entry.count, 0);
    lines.push("", `${title} (${total}):`);
    for (const entry of entries) {
      const times = entry.count > 1 ? ` (${entry.count} times)` : "";
      const from = fileList(entry.oldFiles ?? entry.files);
      const to = fileList(entry.files);
      const files = from === to ? to : `${from} -> ${to}`;
      lines.push(`  ${entry.kind}${times} in ${files}:`, ...render(entry));
    }
  };
  section("Reworded", reworded, (entry) => [
    `    - ${entry.old}`,
    `    + ${entry.text}`,
  ]);
  section("Dropped", dropped, (entry) => [`    - ${entry.text}`]);
  section("Added", added, (entry) => [`    + ${entry.text}`]);
  return lines;
}

function git(root, args) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
}

function resolveCommit(root, revision) {
  try {
    return git(root, [
      "rev-parse",
      "--verify",
      "--quiet",
      `${revision}^{commit}`,
    ]).trim();
  } catch {
    throw new Error(`${revision} does not name a commit in this repository.`);
  }
}

function mergeBase(root, branch, head) {
  const commits = [resolveCommit(root, branch), resolveCommit(root, head)];
  try {
    return git(root, ["merge-base", ...commits]).trim();
  } catch {
    throw new Error(`${branch} and ${head} share no history.`);
  }
}

/** The Markdown files under docs/spec/ that differ between two commits. */
function changedSpecFiles(root, from, to) {
  return git(root, [
    "diff",
    "--name-only",
    "--no-renames",
    "-z",
    from,
    to,
    "--",
    SPEC_DIRECTORY,
  ])
    .split("\0")
    .filter((file) => file.endsWith(".md"));
}

/** A file's text at a commit, empty where the commit has no such file. */
function readAt(root, commit, file) {
  const listed = git(root, ["ls-tree", "--name-only", commit, "--", file]);
  if (listed.trim() === "") return "";
  return git(root, ["show", `${commit}:${file}`]);
}

/**
 * Compares two revisions, `base` null standing for the merge base of
 * origin/staging and `head`. Returns the two commits, the changed files and
 * the comparison, and throws when a revision or a file cannot be read.
 */
export function compareRevisions(root, base, head) {
  const headCommit = resolveCommit(root, head);
  const baseCommit =
    base === null
      ? mergeBase(root, DEFAULT_BASE_BRANCH, head)
      : resolveCommit(root, base);
  const files = changedSpecFiles(root, baseCommit, headCommit);
  const readAll = (commit) =>
    new Map(files.map((file) => [file, readAt(root, commit, file)]));
  return {
    baseCommit,
    headCommit,
    files,
    result: compareSpecFiles(readAll(baseCommit), readAll(headCommit)),
  };
}

function main(argv) {
  let options;
  try {
    ({ values: options } = parseArgs({
      args: argv,
      options: { base: { type: "string" }, head: { type: "string" } },
    }));
  } catch (error) {
    console.error(error.message);
    console.error(
      "usage: node scripts/check-spec-sentence-moves.mjs [--base <ref>] [--head <ref>]",
    );
    return 2;
  }
  let comparison;
  try {
    const root = git(process.cwd(), ["rev-parse", "--show-toplevel"]).trim();
    comparison = compareRevisions(
      root,
      options.base ?? null,
      options.head ?? "HEAD",
    );
  } catch (error) {
    console.error(`Cannot compare the spec sentences: ${error.message}`);
    return 2;
  }
  const { baseCommit, headCommit, files, result } = comparison;
  const range = `between ${baseCommit} and ${headCommit}`;
  const changes = formatChanges(result);
  console.log(
    changes.length === 0
      ? `No spec sentence changed ${range} (Markdown files changed under ${SPEC_DIRECTORY}: ${files.length}).`
      : [`Spec sentences changed ${range}:`, ...changes].join("\n"),
  );
  return 0;
}

// Only runs when invoked directly, so the test can import the pure functions.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}

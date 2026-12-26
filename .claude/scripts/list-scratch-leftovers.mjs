#!/usr/bin/env node
//
// List what the keep rule for scratch/ (.claude/commands/follow-ups.md, Steps,
// step 6) does not cover, with literal paths and sizes on disk, then what it
// keeps and why. It writes and deletes nothing: the owner approves the list.
//
// Usage: USAGE below.
//
// Each top-level entry is judged whole. In a SHARED_FOLDERS folder, which holds
// separate pieces of work side by side, each entry one level down is judged
// instead. An entry is kept for the first of these that is true:
//
//   - It could not be read whole.
//   - KEPT_NAMES matches its name, as any holding "measurement" does, or it is
//     one of the two newest retro-review- folders.
//   - A file in it changed, or its name is dated, in the last RECENT_DAYS days or
//     since the day of the previous session's continuation brief.
//   - It is a hand-off brief with no result file beside it.
//   - One of these cites it: an item on boards 9 and 10 in any status, a tracked
//     file, the research index or audits, or a markdown or script file of an
//     entry kept for a reason above.
//   - It is a file one level down, and a sibling file sharing its name up to the
//     first dot is cited.
//
// A citation is the entry's path under scratch/, or its bare name with or
// without the extension. A file inside it counts by path, or by a bare name no
// other entry has and the product does not use. A one-word name with no digit,
// hyphen or underscore counts only as a path. A `scratch/` glob counts for what
// starts as it does, except in a tracked file, where it is a template.
//
// Not seen: a citation in other words, by a bare name several entries share, or
// in a kept file of another type, so open the large entries first. A list of
// leftovers read as a source keeps what it names: save one as .txt, or pass
// `--ignore <source>`, named as the kept list prints it, a folder's files too.
//
// Exit 0 the list is printed; 1 a board, a folder or a citing file could not be
// read, and nothing is listed; 2 a usage error.

import { execFileSync } from "node:child_process";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { fetchAllItems, PROJECT_PREFIXES } from "./lib/projectItems.mjs";

const USAGE =
  "Usage: node list-scratch-leftovers.mjs <scratch folder> <research folder> [--ignore <source>]...\n";
const ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** An arbitrary working value. */
const RECENT_DAYS = 14;

const SHARED_FOLDERS = [
  "briefs",
  "fix-briefs",
  "handoffs",
  "panels",
  "pr-bodies",
  "reviews",
];

const KEPT_NAMES = [
  [/measurement[^/]*$/i, 'its name holds "measurement"'],
  [/^review-rounds$/, "review ledgers, which the retros read"],
  [/^(core-packages-)?tools$/, "scripts sessions reuse"],
  [/^(review|audit)-days$/, "every review day reads the earlier ones"],
  [/^repo-review/, "every review day reads the earlier reviews"],
  [/^(docket|decisions|owner-rulings|rulings)\b/, "the owner's rulings"],
];

/** The starts of globs that mean the newest record, or every session's. */
const SESSION_RECORDS = ["continuation-", "session-log-", "pending-"];

const DAY_MS = 24 * 60 * 60 * 1000;
const DATE = /\d{4}-\d{2}-\d{2}/;
/** `<slug>.result.md`, a later run's `.result-<run>.md`, or `-result.md`. */
const RESULT = /(\.result(-[\w-]+)?|-result)\.md$/;

/**
 * The files under `path`, as `{ path, bytes, modified }` with `path` relative to
 * it and "" for a plain file. A link is listed and never followed.
 */
function filesUnder(path, relative = "") {
  const stats = lstatSync(join(path, relative));
  if (!stats.isDirectory()) {
    return [
      { path: relative, bytes: stats.blocks * 512, modified: stats.mtimeMs },
    ];
  }
  return readdirSync(join(path, relative)).flatMap((name) =>
    filesUnder(path, join(relative, name)),
  );
}

/** The entries of `scratch` judged one by one, as `{ path, files, error }`. */
export function scratchEntries(scratch) {
  const paths = readdirSync(scratch).flatMap((name) =>
    SHARED_FOLDERS.includes(name) &&
    lstatSync(join(scratch, name)).isDirectory()
      ? readdirSync(join(scratch, name)).map((child) => `${name}/${child}`)
      : [name],
  );
  return paths.map((path) => {
    try {
      return { path, files: filesUnder(join(scratch, path)), error: null };
    } catch (err) {
      return { path, files: [], error: err.message };
    }
  });
}

/**
 * The first moment that counts as recent: RECENT_DAYS before `now`, or the day
 * of the second newest continuation brief when that is earlier.
 */
export function recentSince(entries, now) {
  const sessions = entries
    .map(
      ({ path }) => /^continuation-(\d{4}-\d{2}-\d{2}.*)\.md$/.exec(path)?.[1],
    )
    .filter((stamp) => stamp !== undefined)
    .sort();
  const previous = Date.parse((sessions.at(-2) ?? "").slice(0, 10));
  const bound = now - RECENT_DAYS * DAY_MS;
  return Number.isNaN(previous) ? bound : Math.min(bound, previous);
}

/** Whether `path` is a hand-off brief none of `paths` is the result of. */
export function awaitsResult(path, paths) {
  const brief = /^(handoffs\/.+?)(?:\.draft|-ask|-vm)?\.md$/.exec(path)?.[1];
  if (brief === undefined || RESULT.test(path)) return false;
  const beside = new RegExp(`^(-ask)?${RESULT.source}`);
  return !paths.some(
    (other) =>
      other.startsWith(brief) && beside.test(other.slice(brief.length)),
  );
}

/** The reason `entry` is kept whatever cites it, or null. */
function ownReason(entry, { since, paths, retros }) {
  const { path, files, error } = entry;
  if (error !== null) return `could not be read: ${error}`;
  const named = KEPT_NAMES.find(([pattern]) => pattern.test(path));
  if (named) return named[1];
  if (retros.includes(path)) return "one of the two newest retros";
  if (files.some((file) => file.modified >= since)) return "changed recently";
  if (Date.parse(DATE.exec(path)?.[0]) >= since) return "dated recently";
  if (awaitsResult(path, paths)) return "a hand-off with no result file";
  return null;
}

/**
 * What `sources` (`{ name, text, template }`) cite: each path under scratch/
 * and each bare name mapped to the first source holding it, and the starts of
 * the globs. `template` leaves a source's globs out.
 */
export function citations(sources) {
  const paths = new Map();
  const names = new Map();
  const starts = new Map();
  const add = (map, key, source) => map.has(key) || map.set(key, source);
  for (const { name, text, template } of sources) {
    for (const [token] of text.matchAll(/[\w.@+-]+(?:\/[\w.@+-]+)*/g)) {
      const parts = token.split("/").map((part) => part.replace(/\.+$/, ""));
      for (const part of parts) add(names, part, name);
      const at = parts.indexOf("scratch");
      if (at === -1) continue;
      for (let end = at + 2; end <= parts.length; end += 1) {
        add(paths, parts.slice(at + 1, end).join("/"), name);
      }
    }
    if (template) continue;
    for (const [, start] of text.matchAll(
      /\bscratch\/([\w.@+/-]*[\w.@+-])[*{]/g,
    ))
      if (!SESSION_RECORDS.includes(start)) add(starts, start, name);
  }
  return { paths, names, starts };
}

const withoutExtension = (name) => name.replace(/(?<=.)(\.[A-Za-z]\w*)+$/, "");
const isDistinct = (name) => /[\d_.-]/.test(name);

/** How a source cites `entry`, naming the file inside it cited, or null. */
function citedBy(entry, { paths, names, starts }, isSharedName) {
  const direct = paths.get(entry.path);
  if (direct !== undefined) return `cited by ${direct}`;
  for (const [start, source] of starts)
    if (entry.path.startsWith(start)) return `cited by ${source}`;
  const own = basename(entry.path);
  for (const name of [own, withoutExtension(own)])
    if (isDistinct(name) && names.has(name))
      return `cited by ${names.get(name)}`;
  for (const file of entry.files) {
    const name = basename(file.path);
    if (
      isDistinct(withoutExtension(name)) &&
      names.has(name) &&
      !isSharedName(name)
    )
      return `${file.path} cited by ${names.get(name)}`;
  }
  return null;
}

/** `<folder>/<name up to the first dot>` of a plain file one level down. */
function stemOf({ path, files }) {
  if (files.length !== 1 || files[0].path !== "") return undefined;
  return /^[^/]+\/[^./]+/.exec(path)?.[0];
}

/**
 * Every entry with its size and `reason`, null when no keep rule covers it.
 * `outside` lists the citations read outside scratch/, and `readKept(path)` is the
 * text of a scratch file. `productNames` are the bare names tracked files have
 * or code uses, which name no scratch file.
 */
export function judgeEntries(
  entries,
  { now, outside, productNames, readKept, ignored },
) {
  const context = {
    since: recentSince(entries, now),
    paths: entries.map(({ path }) => path),
    retros: entries
      .map(({ path }) => path)
      .filter((path) => /^retro-review-\d/.test(path))
      .sort()
      .slice(-2),
  };
  const holders = new Map();
  for (const { files } of entries)
    for (const name of new Set(files.map(({ path }) => basename(path))))
      holders.set(name, (holders.get(name) ?? 0) + 1);
  const isSharedName = (name) =>
    productNames.has(name) || holders.get(name) > 1;

  const judged = entries.map((entry) => ({
    ...entry,
    reason: outside.reduce(
      (reason, cited) => reason ?? citedBy(entry, cited, isSharedName),
      ownReason(entry, context),
    ),
  }));
  const keptTexts = judged
    .filter(({ reason }) => reason !== null)
    .flatMap(({ path, files }) => files.map((file) => join(path, file.path)))
    .filter((path) => /\.(md|[cm]?js|sh|py)$/.test(path))
    .map((path) => ({ name: `scratch/${path}`, path }))
    .filter(({ name }) => !ignored(name))
    .map(({ name, path }) => ({ name, text: readKept(path) }));
  const inside = citations(keptTexts);
  const isCited = (entry) =>
    [...outside, inside].some(
      (cited) => citedBy(entry, cited, isSharedName) !== null,
    );
  const citedStems = new Map(
    entries
      .filter((entry) => stemOf(entry) !== undefined && isCited(entry))
      .map((entry) => [stemOf(entry), basename(entry.path)]),
  );
  const besideCited = (entry) => {
    const sibling = citedStems.get(stemOf(entry));
    return sibling === undefined ? null : `beside ${sibling}, which is cited`;
  };
  return judged.map((entry) => ({
    path: entry.path,
    bytes: entry.files.reduce((sum, file) => sum + file.bytes, 0),
    reason:
      entry.reason ??
      citedBy(entry, inside, isSharedName) ??
      besideCited(entry),
  }));
}

/** The tracked files of this checkout, as sources whose globs are templates. */
function trackedSources() {
  return execFileSync("git", ["ls-files", "-z"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  })
    .split("\0")
    .filter((path) =>
      lstatSync(join(ROOT, path), { throwIfNoEntry: false })?.isFile(),
    )
    .map((path) => ({
      name: path,
      text: readFileSync(join(ROOT, path), "utf8"),
      template: true,
    }));
}

function researchSources(research) {
  const audits = filesUnder(join(research, "audits"));
  return ["INDEX.md", ...audits.map(({ path }) => join("audits", path))].map(
    (path) => ({
      name: `research/${path}`,
      text: readFileSync(join(research, path), "utf8"),
    }),
  );
}

async function boardSources() {
  const boards = Object.keys(PROJECT_PREFIXES).map(Number);
  const listings = await Promise.all(
    boards.map((board) => fetchAllItems(board, { withBody: true })),
  );
  return listings.flatMap((items, i) =>
    items.map(({ id, title, body }) => ({
      name: `${boards[i]}/${id}`,
      text: `${title ?? ""}\n${body ?? ""}`,
    })),
  );
}

/** The printed list: the uncovered entries, then the kept ones, largest first. */
function report(judged, scratch) {
  const megabytes = (bytes) => `${(bytes / 1024 / 1024).toFixed(2)} MB`;
  const total = (entries) =>
    megabytes(entries.reduce((sum, { bytes }) => sum + bytes, 0));
  const bySize = judged.toSorted((a, b) => b.bytes - a.bytes);
  const left = bySize.filter(({ reason }) => reason === null);
  const kept = bySize.filter(({ reason }) => reason !== null);
  return [
    `Total: ${judged.length} entries, ${total(judged)}`,
    "",
    `Not covered by the keep rule: ${left.length} entries, ${total(left)}`,
    ...left.map(
      ({ path, bytes }) => `${megabytes(bytes)}  ${join(scratch, path)}`,
    ),
    "",
    `Kept: ${kept.length} entries, ${total(kept)}`,
    ...kept.map(
      ({ path, bytes, reason }) =>
        `${megabytes(bytes)}  ${join(scratch, path)}  (${reason})`,
    ),
    "",
  ].join("\n");
}

async function main(argv) {
  let args;
  try {
    args = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { ignore: { type: "string", multiple: true, default: [] } },
    });
  } catch {
    args = null;
  }
  if (args?.positionals.length !== 2) {
    process.stderr.write(USAGE);
    process.exitCode = 2;
    return;
  }
  const [scratch, research] = args.positionals;
  const ignored = (name) =>
    args.values.ignore.some((source) => `${name}/`.startsWith(`${source}/`));
  const tracked = trackedSources().filter(({ name }) => !ignored(name));
  const isDocument = ({ name }) => name.endsWith(".md");
  const code = citations(tracked.filter((source) => !isDocument(source)));
  const documents = [
    ...(await boardSources()),
    ...tracked.filter(isDocument),
    ...researchSources(research),
  ].filter(({ name }) => !ignored(name));
  const judged = judgeEntries(scratchEntries(scratch), {
    now: Date.now(),
    outside: [citations(documents), code],
    productNames: new Set([
      ...tracked.map(({ name }) => basename(name)),
      ...code.names.keys(),
    ]),
    readKept: (path) => readFileSync(join(scratch, path), "utf8"),
    ignored,
  });
  process.stdout.write(report(judged, scratch));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((err) => {
    process.stderr.write(`Nothing listed: ${err.message ?? err}\n`);
    process.exitCode = 1;
  });
}

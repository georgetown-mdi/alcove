#!/usr/bin/env node
//
// Close an orchestration session's continuation brief, the last board-side step
// of `/follow-ups` (.claude/commands/follow-ups.md, Steps, step 7): put a
// `Closed out <date>:` first line on it, or refuse while an item its records
// name still waits for its host handoff brief.
//
// Usage: USAGE below.
//
// The records are the session log and the pending file beside the brief
// (.claude/commands/orchestrate.md, First, step 2), and they name an item when
// they hold its numeric id, a candidate listed and not taken included. The
// brief itself is not read for ids. An item waits for its brief when it is not
// Done and a line of its body starts "Brief owed since", after a list marker or
// none, whichever session wrote the line. A brief never written for an item
// with no such line is not detected. The boards are read through fetchAllItems,
// whose header states the one item a listing can miss, a draft just filed.
//
// Exit 0 the brief is closed; 1 refused, or a board could not be read; 2 a
// usage error or a session file that cannot be read. The brief is written on
// exit 0 only.

import { readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { fetchAllItems, PROJECT_PREFIXES } from "./lib/projectItems.mjs";

/**
 * The last date, YYYY-MM-DD, owedBriefs stands before it is renewed or deleted
 * (scripts/check-expiry-dates.mjs).
 */
export const OWED_BRIEFS_CHECK_EXPIRES_ON = "2027-03-31";

const USAGE =
  "Usage: node close-session.mjs <path of the session's continuation-<date>.md>\n";

const BRIEF_NAME = /^continuation-(.+\.md)$/;
const OWED_LINE = /^[ \t]*(?:[-*][ \t]+)?Brief owed since\b.*$/im;
const CLOSED_PREFIX = "Closed out";

/** The "Brief owed since" line of an item body, trimmed, or null. */
export function owedBriefLine(body) {
  return OWED_LINE.exec(body ?? "")?.[0].trim() ?? null;
}

/**
 * The items of `items` (`{ board, id, title, body, fields }`) that are not
 * Done, have a "Brief owed since" line, and whose id `records`, the text of the
 * session's log and pending file, holds as a whole number: each
 * `{ board, id, title, line }`.
 */
export function owedBriefs(items, records) {
  const owed = [];
  for (const { board, id, title, body, fields } of items) {
    const line = owedBriefLine(body);
    if (line === null || fields.Status?.toLowerCase() === "done") continue;
    if (!new RegExp(`(?<!\\d)${id}(?!\\d)`).test(records)) continue;
    owed.push({ board, id, title, line });
  }
  return owed;
}

/** `text` with the closing first line for `date`; unchanged when it has one. */
export function closedBrief(text, date) {
  if (text.startsWith(CLOSED_PREFIX)) return text;
  return `${CLOSED_PREFIX} ${date}: the board alone holds the state.\n\n${text}`;
}

/** Local calendar date, as `date -I` prints it. */
function localDate(now) {
  const pad = (part) => String(part).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function readSessionFile(path) {
  try {
    return readFileSync(path, "utf8");
  } catch (err) {
    process.stderr.write(`error: cannot read ${path}: ${err.message}\n`);
    process.exit(2);
  }
}

async function main(argv) {
  const [path] = argv;
  const stamp = BRIEF_NAME.exec(basename(path ?? ""))?.[1];
  if (argv.length !== 1 || stamp === undefined) {
    process.stderr.write(USAGE);
    process.exit(2);
  }
  const brief = readSessionFile(path);
  const records = ["session-log-", "pending-"]
    .map((prefix) => readSessionFile(join(dirname(path), prefix + stamp)))
    .join("\n");

  const items = [];
  for (const board of Object.keys(PROJECT_PREFIXES).map(Number)) {
    for (const item of await fetchAllItems(board, { withBody: true })) {
      items.push({ board, ...item });
    }
  }
  const owed = owedBriefs(items, records);
  if (owed.length > 0) {
    process.stderr.write(
      `Not closed: ${owed.length} item${owed.length === 1 ? "" : "s"} in this session's log or pending file still ` +
        `${owed.length === 1 ? "waits" : "wait"} for a host handoff brief.\n` +
        owed
          .map((o) => `  ${o.board}/${o.id} ${o.title}\n    ${o.line}\n`)
          .join("") +
        "Write each brief (.claude/orchestration/host-handoff-brief.md), put its path on the item " +
        "in place of the line, then run this again.\n",
    );
    process.exit(1);
  }
  writeFileSync(path, closedBrief(brief, localDate(new Date())));
  process.stdout.write(`Closed: ${path}\n`);
}

// CLI entry: only runs when invoked directly, so the test can import the pure
// functions without the process.exit.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((err) => {
    process.stderr.write(`Not closed: ${err.message ?? err}\n`);
    process.exit(1);
  });
}

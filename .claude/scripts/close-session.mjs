#!/usr/bin/env node
//
// Close an orchestration session's continuation brief, the last board-side step
// of `/follow-ups` (.claude/commands/follow-ups.md, Steps, step 7): put a
// `Closed out <date>:` first line on it.
//
// Usage: USAGE below.
//
// The session log and the pending file must stand beside the brief under its
// date and letter (.claude/commands/orchestrate.md, First, step 2).
//
// Exit 0 the brief is closed; 1 it could not be written; 2 a usage error or a
// session file that cannot be read.

import { readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const USAGE =
  "Usage: node close-session.mjs <path of the session's continuation-<date>.md>\n";

const BRIEF_NAME = /^continuation-(.+\.md)$/;
const CLOSED_PREFIX = "Closed out";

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

function main(argv) {
  const [path] = argv;
  const stamp = BRIEF_NAME.exec(basename(path ?? ""))?.[1];
  if (argv.length !== 1 || stamp === undefined) {
    process.stderr.write(USAGE);
    process.exit(2);
  }
  const brief = readSessionFile(path);
  for (const prefix of ["session-log-", "pending-"]) {
    readSessionFile(join(dirname(path), prefix + stamp));
  }
  try {
    writeFileSync(path, closedBrief(brief, localDate(new Date())));
  } catch (err) {
    process.stderr.write(`Not closed: ${err.message}\n`);
    process.exit(1);
  }
  process.stdout.write(`Closed: ${path}\n`);
}

// CLI entry: only runs when invoked directly, so the test can import
// closedBrief without the process.exit.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}

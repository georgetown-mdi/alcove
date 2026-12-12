#!/usr/bin/env node
// SessionStart hook on the `compact` source: after a compaction of an
// orchestrating session's context, add a line to the compacted context naming
// .claude/orchestration/ruleset.md and the newest continuation brief by path,
// and remove the session's record of having read the ruleset, so
// require-orchestration-ruleset-read.mjs refuses its next Agent or Workflow
// call until the ruleset is read again. A compaction keeps the session id, so
// without the removal the earlier read would stand for a context that no
// longer holds the ruleset.
//
// WHICH SESSIONS. A session counts as orchestrating when the ruleset-read
// record for its id exists, at any age: only an orchestrating session reads
// the ruleset. Any other session, and a payload naming no session, gets no
// line. The record is removed in either case, which for a session holding
// none removes nothing.
//
// A SPAWNED AGENT'S COMPACTION fires this hook too, with the session's own
// session id and transcript path. From 2.1.323 the payload also carries a
// non-empty `agent_id` (measured on 2.1.332 for an Agent-tool subagent and a
// Workflow agent; the session's own compaction carries none), and then the
// hook exits with no output and leaves the session's record in place. A client
// before 2.1.323 sends no `agent_id`: the line then goes into that agent's
// context as well, which is why it tells a spawned agent to ignore it, and the
// session's record is removed, which costs the session one read of the ruleset
// before its next spawn.
//
// PATHS, NEVER CONTENT. The line names both files by absolute path and quotes
// neither: the session reads them, and text added here is billed on every call
// for the rest of the context.
//
// WHICH BRIEF. A host session and a container session each keep a
// `continuation-*.md` in the primary checkout's `scratch/`, so the newest one
// can be the other session's. The brief is the one this session's last tool
// call naming one read or wrote, found in the transcript at the payload's
// `transcript_path`, which a compaction keeps appending to: a Read, Write or
// Edit whose `file_path` is a brief, or a Bash command naming exactly one
// brief. A command naming two says nothing about which is the session's, and
// a name in prose or in a hook's added text is no call. A named brief counts
// by its file name in `scratch/`, and only while that file exists there. When
// the transcript names none, or cannot be read, the brief is the newest by
// modification time, the rule .claude/commands/orchestrate.md, First, states.
// A brief whose first line begins `Closed out` is history, so the line then
// asks for a new brief, naming the closed one only when it is the session's.
// A session that last read another session's brief, for context, resumes into
// that one.
//
// SIZE. The line states the brief's byte size, and over one Read page tells
// the session to rewrite it to live state before other work, since a resume
// then reads it cut or only in part. Advisory text only; nothing is refused.
//
// The output is `hookSpecificOutput.additionalContext`, which the harness adds
// to the compacted context. A SessionStart hook cannot block; this one fails
// open, emitting nothing on an unreadable event or an unexpected error.
// What was driven, and how: docs/notes/agent-hooks-and-scripts.md, Compaction
// hooks.

import {
  closeSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
} from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

import { eventCwd, readEvent, NOT_AN_EVENT } from "./lib/event.mjs";
import {
  clearRead,
  markerPath,
  recordedReadAgeMs,
} from "./lib/rulesetRead.mjs";
import { primaryCheckout } from "./lib/worktrees.mjs";

/** The last date, YYYY-MM-DD, this hook stands before it is renewed or deleted. */
export const EXPIRES_ON = "2027-05-31";

const RULESET_FILE = fileURLToPath(
  new URL("../orchestration/ruleset.md", import.meta.url),
);
const OWN_CHECKOUT = fileURLToPath(new URL("../..", import.meta.url));

const BRIEF_NAME = /^continuation-.*\.md$/;
const CLOSED_PREFIX = "Closed out";

// One Read page: the Read tool's 25,000-token page at about 2.3 bytes a token,
// the density measured on continuation briefs against the tool's page banners
// on 2026-12-08 (2.24-2.43). Re-measure on a harness bump.
const READ_PAGE_BYTES = 57_500;

function startsClosed(path) {
  const buffer = Buffer.alloc(CLOSED_PREFIX.length);
  const fd = openSync(path, "r");
  try {
    readSync(fd, buffer, 0, buffer.length, 0);
  } finally {
    closeSync(fd);
  }
  return buffer.toString("utf8") === CLOSED_PREFIX;
}

// The brief `name` in `scratchDir` as its path, byte size and modification
// time, or null when no such file is there.
function briefFile(scratchDir, name) {
  const path = join(scratchDir, name);
  let stats;
  try {
    stats = statSync(path);
  } catch {
    return null;
  }
  return stats.isFile()
    ? { path, size: stats.size, mtimeMs: stats.mtimeMs }
    : null;
}

// The newest continuation brief in `scratchDir` by modification time, or null
// when the directory has none.
function newestBrief(scratchDir) {
  let entries;
  try {
    entries = readdirSync(scratchDir);
  } catch {
    return null;
  }
  let newest = null;
  for (const name of entries) {
    if (!BRIEF_NAME.test(name)) continue;
    const brief = briefFile(scratchDir, name);
    if (brief !== null && (newest === null || brief.mtimeMs > newest.mtimeMs)) {
      newest = brief;
    }
  }
  return newest;
}

// A brief's file name where it stands alone in a command line: not the tail
// of a longer name, and no glob or pattern.
const NAMED_BRIEF = /(?<![\w.-])continuation-[\w.-]*\.md(?![\w.-])/g;
const NEWLINE = 0x0a;
const TRANSCRIPT_NEEDLES = ["continuation-", '"type":"assistant"'];

// The brief file names one tool call names, as a set.
function briefsNamedByCall(block) {
  if (block?.type !== "tool_use") return new Set();
  const input = block.input ?? {};
  if (["Read", "Write", "Edit"].includes(block.name)) {
    const path = input.file_path;
    if (typeof path !== "string") return new Set();
    const name = basename(path);
    return BRIEF_NAME.test(name) ? new Set([name]) : new Set();
  }
  if (block.name === "Bash" && typeof input.command === "string") {
    return new Set(input.command.match(NAMED_BRIEF) ?? []);
  }
  return new Set();
}

// The brief names the session's own tool calls in one transcript line name,
// latest call first, skipping a call that names more than one.
function* briefsNamedByLine(text) {
  let entry;
  try {
    entry = JSON.parse(text);
  } catch {
    return;
  }
  if (entry?.type !== "assistant" || entry.isSidechain === true) return;
  const content = entry.message?.content;
  if (!Array.isArray(content)) return;
  for (let i = content.length - 1; i >= 0; i--) {
    const names = briefsNamedByCall(content[i]);
    if (names.size === 1) yield [...names][0];
  }
}

// The brief in `scratchDir` that the last tool call naming one in the
// transcript at `transcriptPath` named, or null when the transcript cannot be
// read or names none that is there.
function lastNamedBrief(transcriptPath, scratchDir) {
  if (typeof transcriptPath !== "string" || transcriptPath === "") return null;
  let buffer;
  try {
    buffer = readFileSync(transcriptPath);
  } catch {
    return null;
  }
  for (let end = buffer.length; end > 0;) {
    const newline = buffer.lastIndexOf(NEWLINE, end - 1);
    const line = buffer.subarray(newline + 1, end);
    end = newline;
    if (!TRANSCRIPT_NEEDLES.every((needle) => line.includes(needle))) continue;
    for (const name of briefsNamedByLine(line.toString("utf8"))) {
      const brief = briefFile(scratchDir, name);
      if (brief !== null) return brief;
    }
  }
  return null;
}

// The brief to resume into, with whether the session's own transcript named
// it, and whether it is closed; null when there is none.
function resumeBrief(transcriptPath, scratchDir) {
  const own = lastNamedBrief(transcriptPath, scratchDir);
  const brief = own ?? newestBrief(scratchDir);
  if (brief === null) return null;
  let closed;
  try {
    closed = startsClosed(brief.path);
  } catch {
    return null;
  }
  return { path: brief.path, size: brief.size, own: own !== null, closed };
}

function briefSentence(brief) {
  const read =
    ` Then read the continuation brief ${brief.path} (${brief.size} bytes) ` +
    "and carry on in the state it records, Working when it records none.";
  if (brief.size <= READ_PAGE_BYTES) return read;
  return (
    read +
    ` It is over one Read page (${READ_PAGE_BYTES} bytes): before other work, ` +
    "rewrite it to live state only and move its history to the session log."
  );
}

function reminder(brief, scratchDir) {
  const rules =
    "This context was just compacted. For the orchestrating session: read " +
    `${RULESET_FILE} again before the next Agent or Workflow call, which is ` +
    "refused until you do.";
  const how =
    "as .claude/commands/orchestrate.md, First, sets out, in the Working state.";
  let briefLine;
  if (brief === null || (brief.closed && !brief.own)) {
    briefLine = ` No open continuation brief is in ${scratchDir}: start one ${how}`;
  } else if (brief.closed) {
    briefLine =
      ` This session's continuation brief ${brief.path} is closed out: ` +
      `start a new one ${how}`;
  } else {
    briefLine = briefSentence(brief);
  }
  const spawned =
    " A spawned agent ignores this line and carries on with its own task.";
  return rules + briefLine + spawned;
}

function main() {
  const event = readEvent();
  if (event === null || event === NOT_AN_EVENT) process.exit(0);
  if (event.source !== "compact") process.exit(0);
  if (typeof event.agent_id === "string" && event.agent_id !== "") {
    process.exit(0);
  }

  const marker = markerPath(event.session_id);
  if (marker === null) process.exit(0);
  const orchestrating = recordedReadAgeMs(marker) !== null;
  clearRead(marker);
  if (!orchestrating) process.exit(0);

  const scratchDir = join(
    primaryCheckout(eventCwd(event) ?? OWN_CHECKOUT),
    "scratch",
  );
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "SessionStart",
        additionalContext: reminder(
          resumeBrief(event.transcript_path, scratchDir),
          scratchDir,
        ),
      },
    }),
  );
  process.exit(0);
}

try {
  main();
} catch {
  process.exit(0);
}

// The implementer compaction trial: which arm an implementer agent is in, the
// log of assignments, and the agent's context size read from its transcript.
//
// A TRIAL THE OWNER DECIDES AFTER. block-implementer-compaction.mjs and
// instruct-implementer-handoff.mjs are its two hooks; both expire on the same
// date, and the retro after it compares the arms and the owner decides whether
// any of them stays. Deleting the trial deletes both hooks, their tests, their
// registrations, and this file with its test.
//
// ARMS. Each implementer agent is in one arm: `as-now` (compaction as
// configured), `blocked` (no automatic compaction until about 850k tokens of
// context), or `handoff` (told once, past about 250k, to commit and hand off).
// The arm is a hash of the agent's `agent_id`, except for a continuation: an
// agent whose prompt names a handoff at compaction-trial/handoffs/<id>.md takes
// agent <id>'s arm, so a run and its continuation count as one. The first hook
// call for an agent records its arm, and every later call reads it back. The
// main session (no `agent_id`) and every other agent type are outside the
// trial.
//
// THE LOG. One JSON line per agent -- agent_id, arm, continues (the
// predecessor's id, or null), session_id, time, cwd, model,
// context_window_size -- appended to scratch/compaction-trial/arms.jsonl in the
// PRIMARY checkout (gitignored), whichever worktree the agent runs in, so the
// retro reads one file. A per-agent marker created exclusively beside it keeps
// the line to one per agent across concurrent hook calls, and holds the same
// line for later hook calls to read the arm and window from.
//
// CONTEXT. The agent's transcript is the session's `transcript_path` minus
// `.jsonl` plus `/subagents/agent-<agent_id>.jsonl` (measured on Claude Code
// 2.1.345); its first line is the prompt. Its context is the last assistant
// entry's usage: input, cache-read, cache-creation and output tokens. That read
// lags one turn, since it excludes every tool result since that entry. Only the
// file's tail is read: the PostToolUse hook runs on every tool call of every
// agent.

import { createHash } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { fileKey } from "./paths.mjs";
import { primaryCheckout } from "./worktrees.mjs";

/** The agent type the trial covers. */
export const TRIAL_AGENT_TYPE = "implementer";

/** The arms, in the order a hash of the agent id indexes them. */
export const ARMS = ["as-now", "blocked", "handoff"];

/** The context, in tokens, past which a blocked-arm agent may compact. */
export const BLOCK_RELEASE_TOKENS = 850_000;

/**
 * The context window, in tokens, a blocked-arm agent must have recorded for
 * its compaction to be held back: below it, the model's own limit comes before
 * the release point and a held compaction fails the agent instead.
 */
export const BLOCK_MIN_WINDOW_TOKENS = 1_000_000;

/** The context, in tokens, past which a handoff-arm agent is told to hand off. */
export const HANDOFF_TOKENS = 250_000;

const TRIAL_DIR = join("scratch", "compaction-trial");
const LOG_NAME = "arms.jsonl";
const MARKS_DIR = "marks";
const HANDOFFS_DIR = "handoffs";

// An agent id is a short hex string; the bound holds for anything else a
// harness may put in the field.
const KEY_LENGTH_LIMIT = 128;
const SAFE_AGENT_ID = /^[A-Za-z0-9_-]{1,128}$/;

const HEAD_LIMIT_BYTES = 256 * 1024;
const HANDOFF_REFERENCE =
  /compaction-trial\/handoffs\/([A-Za-z0-9_-]{1,128})\.md/;
const TAIL_FIRST_BYTES = 64 * 1024;
const TAIL_LIMIT_BYTES = 4 * 1024 * 1024;
const NEWLINE = 0x0a;

/**
 * The agent id of a trial agent's event, or null for the main session, another
 * agent type, or an id no file name can be built from.
 */
export function trialAgentId(event) {
  if (event?.agent_type !== TRIAL_AGENT_TYPE) return null;
  const id = event.agent_id;
  if (typeof id !== "string") return null;
  return fileKey(id).slice(0, KEY_LENGTH_LIMIT).length > 0 ? id : null;
}

/** The arm an agent id is assigned, the same on every call. */
export function armFor(agentId) {
  const digest = createHash("sha256").update(agentId).digest();
  return ARMS[digest.readUInt32BE(0) % ARMS.length];
}

/** The trial's directory in the primary checkout of `directory`'s repository. */
export function trialDirectory(directory) {
  return join(primaryCheckout(directory), TRIAL_DIR);
}

function agentKey(agentId) {
  return fileKey(agentId).slice(0, KEY_LENGTH_LIMIT);
}

function markPath(trialDir, agentId, kind) {
  return join(trialDir, MARKS_DIR, `${agentKey(agentId)}.${kind}`);
}

/** Where a handoff-arm agent is told to write its handoff. */
export function handoffPath(trialDir, agentId) {
  return join(trialDir, HANDOFFS_DIR, `${agentKey(agentId)}.md`);
}

// Create `path` with `text` only if nothing is there yet: true for the one
// caller that created it, false for every other and on any failure.
function createOnce(path, text) {
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text, { flag: "wx" });
    return true;
  } catch {
    return false;
  }
}

/**
 * Log the agent's assignment once: the first call for an agent writes its line,
 * later ones write nothing. Failures are swallowed, since no hook in the trial
 * may block on its own bookkeeping.
 */
function recordAssignment(trialDir, event, arm, continues) {
  const window = event.context_window?.context_window_size;
  const line = `${JSON.stringify({
    agent_id: event.agent_id,
    arm,
    continues,
    session_id: typeof event.session_id === "string" ? event.session_id : null,
    time: new Date().toISOString(),
    cwd: typeof event.cwd === "string" ? event.cwd : null,
    model: typeof event.model === "string" ? event.model : null,
    context_window_size: Number.isFinite(window) ? window : null,
  })}\n`;
  if (!createOnce(markPath(trialDir, event.agent_id, "arm"), line)) return;
  try {
    appendFileSync(join(trialDir, LOG_NAME), line);
  } catch {
    // The marker stands, so the line is lost rather than written twice.
  }
}

function recordedLine(trialDir, agentId) {
  try {
    return JSON.parse(readFileSync(markPath(trialDir, agentId, "arm"), "utf8"));
  } catch {
    return null;
  }
}

function recordedArm(trialDir, agentId) {
  const arm = recordedLine(trialDir, agentId)?.arm;
  return ARMS.includes(arm) ? arm : null;
}

/**
 * The context window the agent's assignment recorded, or null when no line was
 * recorded or it names none.
 */
export function recordedWindow(trialDir, agentId) {
  const window = recordedLine(trialDir, agentId)?.context_window_size;
  return Number.isFinite(window) ? window : null;
}

function promptText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => (typeof block?.text === "string" ? block.text : ""))
    .join("\n");
}

/**
 * The agent id whose handoff the first user message in the transcript at
 * `path` names, reading at most its first 256 KiB; null when it names none, or
 * the file is unreadable or holds no complete user message in that head.
 */
export function continuedAgentId(path) {
  if (path === null) return null;
  let fd;
  try {
    fd = openSync(path, "r");
  } catch {
    return null;
  }
  try {
    const buffer = Buffer.alloc(HEAD_LIMIT_BYTES);
    const length = readSync(fd, buffer, 0, HEAD_LIMIT_BYTES, 0);
    for (const line of buffer.toString("utf8", 0, length).split("\n")) {
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      if (entry?.type !== "user") continue;
      const match = HANDOFF_REFERENCE.exec(promptText(entry.message?.content));
      return match === null ? null : match[1];
    }
    return null;
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

/**
 * The agent's arm: the one its assignment recorded, else -- logging the
 * assignment -- its predecessor's when its prompt names a handoff, else the
 * hash of its id.
 */
export function assignArm(trialDir, event) {
  const agentId = event.agent_id;
  const recorded = recordedArm(trialDir, agentId);
  if (recorded !== null) return recorded;
  const continues = continuedAgentId(agentTranscriptPath(event));
  const arm =
    continues === null
      ? armFor(agentId)
      : (recordedArm(trialDir, continues) ?? armFor(continues));
  recordAssignment(trialDir, event, arm, continues);
  return recordedArm(trialDir, agentId) ?? arm;
}

/**
 * Claim the agent's one handoff instruction: true the first time, false once
 * it has been given.
 */
export function claimHandoff(trialDir, agentId, contextTokens) {
  return createOnce(
    markPath(trialDir, agentId, "handoff"),
    `${JSON.stringify({ time: new Date().toISOString(), contextTokens })}\n`,
  );
}

/** Whether the agent's handoff instruction has already been given. */
export function handoffGiven(trialDir, agentId) {
  return existsSync(markPath(trialDir, agentId, "handoff"));
}

/**
 * The agent's own transcript, derived from the session's, or null when the
 * event names no session transcript or the id is not safe in a path.
 */
export function agentTranscriptPath(event) {
  const sessionTranscript = event?.transcript_path;
  const id = event?.agent_id;
  if (typeof sessionTranscript !== "string") return null;
  if (!sessionTranscript.endsWith(".jsonl")) return null;
  if (typeof id !== "string" || !SAFE_AGENT_ID.test(id)) return null;
  return `${sessionTranscript.slice(0, -".jsonl".length)}/subagents/agent-${id}.jsonl`;
}

function usageTokens(line) {
  if (!line.includes('"usage"')) return null;
  let entry;
  try {
    entry = JSON.parse(line);
  } catch {
    return null;
  }
  const usage = entry?.type === "assistant" ? entry.message?.usage : null;
  if (usage === null || typeof usage !== "object") return null;
  const count = (value) => (Number.isFinite(value) ? value : 0);
  const total =
    count(usage.input_tokens) +
    count(usage.cache_read_input_tokens) +
    count(usage.cache_creation_input_tokens) +
    count(usage.output_tokens);
  // A synthetic assistant entry, such as an API error, reports all zeros.
  return total > 0 ? total : null;
}

// The last usage in the window [start, size): the first line is skipped unless
// the window starts the file, since it may begin mid-line.
function lastUsageIn(buffer, startsFile) {
  const lines = [];
  let end = buffer.length;
  for (let i = buffer.length - 1; i >= -1; i--) {
    if (i === -1 || buffer[i] === NEWLINE) {
      if (i === -1 && !startsFile) break;
      lines.push([i + 1, end]);
      end = i;
    }
  }
  for (const [from, to] of lines) {
    if (to <= from) continue;
    const tokens = usageTokens(buffer.toString("utf8", from, to));
    if (tokens !== null) return tokens;
  }
  return null;
}

/**
 * The agent's context in tokens from the last assistant usage in the
 * transcript at `path`, reading back from the end through at most 4 MiB; null
 * when the file is unreadable or holds no usage in that tail.
 */
export function lastContextTokens(path) {
  let fd;
  try {
    fd = openSync(path, "r");
  } catch {
    return null;
  }
  try {
    const size = fstatSync(fd).size;
    for (let span = TAIL_FIRST_BYTES; ; span *= 2) {
      const length = Math.min(span, size, TAIL_LIMIT_BYTES);
      const start = size - length;
      const buffer = Buffer.alloc(length);
      readSync(fd, buffer, 0, length, start);
      const tokens = lastUsageIn(buffer, start === 0);
      if (tokens !== null) return tokens;
      if (start === 0 || length === TAIL_LIMIT_BYTES) return null;
    }
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

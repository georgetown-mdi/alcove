#!/usr/bin/env node
// PreCompact hook, the blocked arm of the implementer compaction trial: hold
// back an automatic compaction of a blocked-arm implementer agent until its
// context passes about 850k tokens. Every other compaction passes.
//
// A TRIAL THE OWNER DECIDES AFTER. Arms, the assignment log at
// scratch/compaction-trial/arms.jsonl in the primary checkout, and the context
// read: lib/compactionTrial.mjs. The retro after EXPIRES_ON compares the arms
// and the owner decides whether this arm stays. Like the repository's other
// hooks, it does not read its own date: `npm run check:expiry-dates` fails
// once the date passes, which puts the trial in front of that retro.
//
// WHAT IT DOES. For an `auto` compaction of an `implementer` agent: log the
// agent's arm once, and, in the blocked arm, exit 2 while the agent's
// transcript shows its context at or below 850k tokens, which skips the
// compaction; the harness tries again on later turns, and the first try past
// 850k goes through. Measured on Claude Code 2.1.345: a project PreCompact hook
// fires for a subagent's compaction with `agent_id` and `agent_type` in its
// input, exit 2 blocks it, and its stderr never reaches the agent.
//
// THE RELEASE POINT. The arm relies on a 1M-token window above the project's
// `autoCompactWindow`, and a held compaction past the model's own limit fails
// the agent. 850k is the trial item's figure, not a measured margin. The usage
// read lags one turn, not one tool result: every result of a turn's parallel
// tool calls is uncounted until the next assistant usage. The compaction call
// itself also needs room below the model's limit. An agent whose recorded
// window is under 1M, or not recorded, is not held.
//
// FAILS OPEN. The main session (no `agent_id`), any other agent type, a
// manual compaction, an event naming no `cwd`, an unreadable event or
// transcript, and an unexpected error all exit 0 with no output, so the compaction goes ahead as configured.

import { readEvent, eventCwd, NOT_AN_EVENT } from "./lib/event.mjs";
import {
  agentTranscriptPath,
  assignArm,
  BLOCK_MIN_WINDOW_TOKENS,
  BLOCK_RELEASE_TOKENS,
  lastContextTokens,
  recordedWindow,
  trialAgentId,
  trialDirectory,
} from "./lib/compactionTrial.mjs";

/** The last date, YYYY-MM-DD, this hook stands before it is renewed or deleted. */
export const EXPIRES_ON = "2027-01-08";

function main() {
  const event = readEvent();
  if (event === null || event === NOT_AN_EVENT) process.exit(0);
  if (event.trigger !== "auto") process.exit(0);
  const agentId = trialAgentId(event);
  if (agentId === null) process.exit(0);
  const cwd = eventCwd(event);
  if (cwd === null) process.exit(0);

  const trialDir = trialDirectory(cwd);
  const arm = assignArm(trialDir, event);
  if (arm !== "blocked") process.exit(0);

  const window = recordedWindow(trialDir, agentId);
  if (window === null || window < BLOCK_MIN_WINDOW_TOKENS) process.exit(0);
  const transcript = agentTranscriptPath(event);
  if (transcript === null) process.exit(0);
  const context = lastContextTokens(transcript);
  if (context === null || context > BLOCK_RELEASE_TOKENS) process.exit(0);

  process.stderr.write(
    `Compaction trial, blocked arm: held at ${context} tokens of context, ` +
      `released past ${BLOCK_RELEASE_TOKENS}.\n`,
  );
  process.exit(2);
}

try {
  main();
} catch {
  process.exit(0);
}

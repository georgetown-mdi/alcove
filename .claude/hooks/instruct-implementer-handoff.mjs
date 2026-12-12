#!/usr/bin/env node
// PostToolUse hook on every tool, the handoff arm of the implementer
// compaction trial: once a handoff-arm implementer agent's context passes about
// 250k tokens, tell it, once, to commit its work in progress, write a handoff,
// and end its report naming the handoff. It also logs every implementer's arm
// the first time it sees the agent.
//
// A TRIAL THE OWNER DECIDES AFTER. Arms, the assignment log at
// scratch/compaction-trial/arms.jsonl in the primary checkout, and the context
// read: lib/compactionTrial.mjs. The retro after EXPIRES_ON compares the arms
// and the owner decides whether this arm stays. Like the repository's other
// hooks, it does not read its own date: `npm run check:expiry-dates` fails
// once the date passes, which puts the trial in front of that retro.
//
// THE INSTRUCTION is `hookSpecificOutput.additionalContext`, which the harness
// adds to the agent's context after the tool result (measured on Claude Code
// 2.1.345, with `agent_id`, `agent_type`, `model` and
// `context_window.context_window_size` in the input). It names the handoff
// file by absolute path, in the primary checkout's
// scratch/compaction-trial/handoffs/. A marker created exclusively beside the
// log gives it once per agent, concurrent tool calls included. The session's
// side -- a fresh implementer from the handoff and the committed diff -- is in
// .claude/commands/start-issue.md, Orchestrating.
//
// COST. It runs on every tool call of every agent, so it leaves at once for the
// main session and every non-implementer, asks git one question and reads the
// agent's marker for an implementer, reads the transcript's head only before
// the arm is recorded, and reads only the transcript's tail, only in the
// handoff arm, and only until the instruction has been given.
//
// It never blocks: every path exits 0, an unreadable event or transcript, an
// event naming no `cwd`, and an unexpected error with no output.

import { readEvent, eventCwd, NOT_AN_EVENT } from "./lib/event.mjs";
import {
  agentTranscriptPath,
  assignArm,
  claimHandoff,
  handoffGiven,
  handoffPath,
  HANDOFF_TOKENS,
  lastContextTokens,
  trialAgentId,
  trialDirectory,
} from "./lib/compactionTrial.mjs";

/** The last date, YYYY-MM-DD, this hook stands before it is renewed or deleted. */
export const EXPIRES_ON = "2027-01-08";

function instruction(context, path) {
  return [
    `Your context is at about ${context} tokens, past the ${HANDOFF_TOKENS}-token handoff point of this run.`,
    "Stop the task here and hand it off:",
    "1. Finish or revert the edit in hand, then commit your work in progress on your branch as one WIP commit. Do not run the pre-report checks first.",
    `2. Write a handoff to ${path}: what is done, and what remains, each with the files and the regions in them, plus any decision or finding the next implementer needs. If writing that path is refused, write it in a \`mktemp -d\` directory and use that path instead.`,
    `3. End your final report with the line \`Handoff: <path>\` and the WIP commit's sha. The session continues the work in a fresh implementer from the handoff and the committed diff, its prompt naming the handoff's path.`,
  ].join("\n");
}

function main() {
  const event = readEvent();
  if (event === null || event === NOT_AN_EVENT) process.exit(0);
  const agentId = trialAgentId(event);
  if (agentId === null) process.exit(0);
  const cwd = eventCwd(event);
  if (cwd === null) process.exit(0);

  const trialDir = trialDirectory(cwd);
  const arm = assignArm(trialDir, event);
  if (arm !== "handoff") process.exit(0);
  if (handoffGiven(trialDir, agentId)) process.exit(0);

  const transcript = agentTranscriptPath(event);
  if (transcript === null) process.exit(0);
  const context = lastContextTokens(transcript);
  if (context === null || context <= HANDOFF_TOKENS) process.exit(0);
  if (!claimHandoff(trialDir, agentId, context)) process.exit(0);

  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PostToolUse",
        additionalContext: instruction(context, handoffPath(trialDir, agentId)),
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

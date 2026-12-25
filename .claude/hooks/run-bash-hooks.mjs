#!/usr/bin/env node
// PreToolUse hook on Bash: run every hook in lib/bashHooks.mjs, BASH_HOOKS, in
// this one process. Each hook's own header states what it refuses.
//
// Exit 2 blocks the call when any hook refuses it, with every refusal on
// stderr, in list order; exit 0 allows it. A hook that throws, or that calls
// `process.exit`, leaves the others in force. A hook that does not load leaves
// them in force too, and exit 1 then reports it when none of them refuses: the
// harness allows the call and records stderr in the transcript. An unreadable
// event, or one for another tool, is allowed.
//
// What the hooks no longer have apart is their time: one that never returns
// holds up the rest until the harness's hook timeout, past which the call runs
// unchecked. Rationale: docs/notes/agent-hooks-and-scripts.md, One process for
// the Bash hooks.

import { BASH_HOOKS, runHooks } from "./lib/bashHooks.mjs";
import { eventForTools } from "./lib/event.mjs";

/** The last date, YYYY-MM-DD, this hook stands before it is renewed or deleted. */
export const EXPIRES_ON = "2027-06-30";

const event = eventForTools("Bash");
if (event === null) process.exit(0);

const { refusals, faults } = await runHooks(
  BASH_HOOKS.map((file) => new URL(file, import.meta.url).href),
  event,
);
if (refusals.length > 0) {
  process.stderr.write(refusals.join(""));
  process.exit(2);
}
if (faults.length > 0) {
  process.stderr.write(faults.join(""));
  process.exit(1);
}
process.exit(0);

#!/usr/bin/env node
// PreToolUse hook on Bash: refuse a subagent's run_in_background call that is
// not bounded past WAIT_IN_TURN_SECONDS. A subagent that backgrounds a command
// and ends its turn sends its caller an interim notification, a caller turn
// spent, and re-writes its own expired prompt cache when it resumes. Up to
// about that long, waiting inside the turn costs fewer tokens. A `Workflow`
// `agent()` call never backgrounds; no hook enforces that for a longer wrapper.
//
// A call is refused when all of these hold:
//
// - `run_in_background` is true;
// - the event has a non-empty `agent_id`, which only a subagent's call has;
// - no `timeout <N>` or `gtimeout <N>` wrapper in the command has N over
//   WAIT_IN_TURN_SECONDS. A wrapper is a `timeout` in command position:
//   the first word of a list element or pipe stage, after any assignments and
//   prefix words (`env -C DIR`, `nice`). N takes `timeout`'s own units (`s`,
//   `m`, `h`, `d`); its `-k` grace is not counted.
//
// The test is the largest single wrapper, not the sum of several: a chain past
// the limit runs as one call under one wrapper, `timeout 3600 sh -c 'a && b'`.
// A command with no wrapper at all is refused here and by block-sleep-poll.mjs.
//
// Not a shell parser (see lib/shell.mjs): quoted spans are dropped before the
// command is split, so a wrapper inside a `sh -c` script is not seen, and one
// in a variable, a function or an `eval` string is not seen either. Exit 0
// allows the call; exit 2 blocks it and feeds stderr back to Claude. An
// unexpected failure allows (fail open). Rationale:
// docs/notes/agent-hooks-and-scripts.md.

import { commandOf, eventForTools } from "./lib/event.mjs";
import {
  peelCommandPrefix,
  splitSegments,
  timeoutWrapperSeconds,
  tokenize,
} from "./lib/shell.mjs";

/** The last date, YYYY-MM-DD, this hook stands before it is renewed or deleted. */
export const EXPIRES_ON = "2027-03-31";

const WAIT_IN_TURN_SECONDS = 1800;

/** The wait `CLAUDE.md`, Spawns and reports, gives an agent to copy. */
const WAIT_COMMAND =
  "timeout 170 sh -c 'until tail -n 1 <file> | grep -q \"^\\[exited with\"; do sleep 2; done'; tail -n 40 <file>";

const QUOTED_SPAN = /'[^']*'|"(?:[^"\\]|\\.)*"/g;
const PREFIX_FLAGS_WITH_VALUE = new Set(["-C", "--chdir", "-u", "-n"]);

// The seconds a stage's `timeout` wrapper allows, or 0 when the stage does not
// open with one.
function wrapperSeconds(stage) {
  const words = tokenize(stage);
  const { index } = peelCommandPrefix(words, {
    isFlagValue: (_, at) => PREFIX_FLAGS_WITH_VALUE.has(words[at - 1]),
  });
  return timeoutWrapperSeconds(words.slice(index)) ?? 0;
}

// The largest wrapper in the command, read with every quoted span emptied so
// that neither a separator nor a `timeout` inside one is read.
function largestWrapperSeconds(command) {
  const unquoted = command.replace(QUOTED_SPAN, "''");
  return Math.max(0, ...splitSegments(unquoted).map(wrapperSeconds));
}

function blockShortBackground() {
  process.stderr.write(
    "Blocked by block-subagent-short-background hook: this subagent's " +
      "run_in_background command has no `timeout` wrapper over " +
      `${WAIT_IN_TURN_SECONDS} s, and ending your turn to wait for a shorter run ` +
      "costs more tokens than waiting in it.\n" +
      "Run it in the foreground with the Bash tool's timeout raised to 600000 ms. " +
      "If the harness moves it to the background, as it does an Agent-tool spawn's at " +
      "180 s, wait with this call, repeated until the last line it prints is " +
      "`[exited with code N]`, where <file> is the output " +
      "file the harness named:\n" +
      `${WAIT_COMMAND}\n` +
      "In a `Workflow` agent() call, run a longer chain in foreground stages. In an " +
      "Agent-tool spawn, background only a run expected to pass 30 minutes, as one " +
      "call opening with " +
      `\`timeout <N>\`, N over ${WAIT_IN_TURN_SECONDS} s: ` +
      "`timeout 3600 sh -c 'npm run build && npm test'; echo exit=$?`.\n",
  );
  process.exit(2);
}

function main() {
  const event = eventForTools("Bash");
  if (event === null) process.exit(0); // unreadable, or another tool
  if (event.tool_input?.run_in_background !== true) process.exit(0);
  const agentId = event.agent_id;
  if (typeof agentId !== "string" || agentId === "") process.exit(0);
  const command = commandOf(event);
  if (command === null) process.exit(0);
  if (largestWrapperSeconds(command) <= WAIT_IN_TURN_SECONDS) {
    blockShortBackground();
  }
  process.exit(0);
}

try {
  main();
} catch {
  process.exit(0); // fail open: never wedge Bash on an unexpected hook error
}

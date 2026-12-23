#!/usr/bin/env node
// PreToolUse hook on Bash: refuse a launch that TaskStop cannot end. A process
// started with `nohup` or `setsid`, or released with `disown`, leaves the task
// that started it, so TaskStop does not reach it, and no agent may stop a
// process itself (CLAUDE.md, Spawns and reports): it runs until the owner ends
// it.
//
// Refuses:
//
// - `nohup`, `setsid` or `disown` as a command, in any session's call: the
//   first word of a statement or pipe stage, after any reserved words (`do`,
//   `if`), assignments, prefix words (`env -C DIR`, `exec`) and `timeout <N>`;
// - in a subagent's call only, one with a non-empty `agent_id`, a backgrounding
//   `&` after a list (`a && b | c &`) no command of which runs under a
//   `timeout <N>`, N not a literal zero. That the list's other commands end is
//   not checked. A loop, a `{ ...; }` group or a function call put in the
//   background is refused whatever it holds, and a `( ... )` group unless its
//   last list holds the `timeout`.
//
// Not a shell parser (see lib/shell.mjs): quoted text, a heredoc body and a
// comment are not read, so a launch inside a `sh -c` script, an `eval` string,
// or a script file is not seen, nor always one in a `$(...)`, nor one on the
// line that opens a function (`f() { nohup x; }`). Exit 0 allows the call; exit
// 2 blocks it and feeds stderr back to Claude. An unexpected failure allows
// (fail open). Rationale: docs/notes/agent-hooks-and-scripts.md.
//
// Expiry: the fortnightly retro reviews this hook for removal, at the latest
// the one before EXPIRES_ON.

import { commandName } from "./lib/deletions.mjs";
import { commandOf, eventForTools } from "./lib/event.mjs";
import {
  COMMAND_PREFIX_WORDS,
  LEADING_SHELL_WORDS,
  PREFIX_FLAGS_WITH_VALUE,
  peelCommandPrefix,
  peelHeredocs,
  statementsOf,
  timeoutWrapper,
  tokenize,
} from "./lib/shell.mjs";

/** The last date, YYYY-MM-DD, this hook stands before it is renewed or deleted. */
export const EXPIRES_ON = "2027-03-31";

const DETACHING_COMMANDS = new Set(["nohup", "setsid", "disown"]);

const PREFIX_WORDS = new Set(
  [...COMMAND_PREFIX_WORDS, "exec"].filter(
    (word) => !DETACHING_COMMANDS.has(word),
  ),
);

// Operators that join a statement to the next in one list, which a `&` after
// the last of them backgrounds whole.
const JOINING_OPERATORS = new Set(["&&", "||", "|", "|&"]);

// The command a statement runs, and whether a `timeout` bounds it.
function readStatement({ text, terminator }) {
  let words = tokenize(text);
  while (words.length > 0) {
    if (words[0].startsWith("(") && words[0] !== "(") {
      words[0] = words[0].replace(/^\(+/, "");
    } else if (LEADING_SHELL_WORDS.has(words[0])) words = words.slice(1);
    else break;
  }
  let bounded = false;
  for (;;) {
    // `command -v nohup` looks a name up and runs nothing.
    if (words[0] === "command" && /^-[vV]/.test(words[1] ?? "")) break;
    const { index } = peelCommandPrefix(words, {
      prefixWords: PREFIX_WORDS,
      isFlagValue: (_, at) => PREFIX_FLAGS_WITH_VALUE.has(words[at - 1]),
    });
    words = words.slice(index);
    const wrapper = timeoutWrapper(words);
    if (wrapper === undefined) break;
    if (wrapper.seconds !== 0) bounded = true;
    words = words.slice(wrapper.commandIndex);
  }
  return { name: commandName(words[0] ?? ""), bounded, terminator };
}

// Whether the list the statement at `last` ends holds one a `timeout` bounds.
function isListBounded(statements, last) {
  let index = last;
  while (
    !statements[index].bounded &&
    JOINING_OPERATORS.has(statements[index - 1]?.terminator)
  ) {
    index -= 1;
  }
  return statements[index].bounded;
}

function refuse(happened, remedy) {
  process.stderr.write(
    `Blocked by block-detached-launch hook: ${happened}.\n${remedy}\n`,
  );
  process.exit(2);
}

function main() {
  const event = eventForTools("Bash");
  if (event === null) process.exit(0); // unreadable, or another tool
  const command = commandOf(event);
  if (command === null) process.exit(0);
  const statements = statementsOf(peelHeredocs(command).skeleton).map(
    readStatement,
  );
  const detaching = statements.find(({ name }) => DETACHING_COMMANDS.has(name));
  if (detaching !== undefined) {
    refuse(
      `\`${detaching.name}\` leaves a process TaskStop cannot end`,
      "Drop it, and start the command in a call of its own with run_in_background: " +
        "true, as `timeout 3600 <command>`.",
    );
  }
  const inSubagent =
    typeof event.agent_id === "string" && event.agent_id !== "";
  if (!inSubagent) process.exit(0);
  const unbounded = statements.some(
    ({ terminator }, index) =>
      terminator === "&" && !isListBounded(statements, index),
  );
  if (unbounded) {
    refuse(
      "a command, group or loop this subagent puts in the background with `&` " +
        "has no `timeout <N>` around it",
      "Bound it: `timeout 600 <command> &`, or `timeout 600 sh -c 'a & b & wait'`. " +
        "For a run past 30 minutes, use run_in_background: true with " +
        "`timeout 3600 <command>`.",
    );
  }
  process.exit(0);
}

try {
  main();
} catch {
  process.exit(0); // fail open: never wedge Bash on an unexpected hook error
}

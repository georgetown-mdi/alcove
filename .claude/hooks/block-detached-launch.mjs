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
//   `&` after a command that no `timeout <N>` bounds, N not zero. A list
//   (`a && b &`), a group (`(a; b) &`, `for ...; done &`) and a function the
//   call itself defines are bounded when one statement in them is; that the
//   others end is not checked.
//
// Not a shell parser (see lib/shell.mjs): quoted text, a heredoc body and a
// comment are not read, so a launch inside a `sh -c` script, an `eval` string,
// or a script file is not seen, nor always one in a `$(...)`. Exit 0 allows the
// call; exit 2 blocks it and feeds stderr back to Claude. An unexpected failure
// allows (fail open). Rationale: docs/notes/agent-hooks-and-scripts.md.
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

// Reserved words that open a group and those that close one. A loop is counted
// from its `do`.
const GROUP_OPENERS = new Set(["{", "do", "if", "case"]);
const GROUP_CLOSERS = new Set(["}", "done", "fi", "esac"]);

const QUOTED_SPAN = /'[^']*'|"(?:[^"\\]|\\.)*"/g;

const FUNCTION_DEFINITION =
  /^\s*(?:function\s+([\w-]+)(?:\s*\(\))?|([\w-]+)\s*\(\))\s*(?=[{(]|$)/;

// Operators that join a statement to the next in one list, which a `&` after
// the last of them backgrounds whole.
const JOINING_OPERATORS = new Set(["&&", "||", "|", "|&"]);

// The command a statement runs, whether a non-zero `timeout` bounds it, how many
// more groups it closes than it opens, and the function whose definition it
// starts, if any.
function readStatement({ text: written, terminator }) {
  const definition = FUNCTION_DEFINITION.exec(written);
  const defines = definition?.[1] ?? definition?.[2];
  const text = written.slice(definition?.[0].length ?? 0);
  const bare = text.replace(QUOTED_SPAN, "''");
  let closes = bare.split(")").length - bare.split("(").length;
  let words = tokenize(text);
  while (words.length > 0) {
    if (words[0].startsWith("(") && words[0] !== "(") {
      words[0] = words[0].replace(/^\(+/, "");
    } else if (LEADING_SHELL_WORDS.has(words[0])) {
      if (GROUP_OPENERS.has(words[0])) closes -= 1;
      words = words.slice(1);
    } else break;
  }
  if (GROUP_OPENERS.has(words[0])) closes -= 1;
  if (GROUP_CLOSERS.has(words[0]?.replace(/\)+$/, ""))) closes += 1;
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
    if (wrapper.seconds > 0) bounded = true;
    words = words.slice(wrapper.commandIndex);
  }
  const name = commandName(words[0] ?? "");
  return { name, bounded, closes, defines, terminator };
}

// The functions the command defines with a bounded statement in their body.
function boundedFunctions(statements) {
  const names = new Set();
  for (const [start, { defines }] of statements.entries()) {
    if (defines === undefined) continue;
    let depth = 0;
    for (const { bounded, closes } of statements.slice(start)) {
      if (bounded) names.add(defines);
      depth -= closes;
      if (depth <= 0) break;
    }
  }
  return names;
}

// Whether the list or group the statement at `last` ends, walked back to its
// first statement, holds one a `timeout` bounds.
function isBoundedUpTo(statements, last, functions) {
  let depth = 0;
  for (let index = last; index >= 0; index--) {
    const { bounded, closes, name } = statements[index];
    if (bounded || functions.has(name)) return true;
    depth += closes;
    const joined = JOINING_OPERATORS.has(statements[index - 1]?.terminator);
    if (depth < 0 || (depth === 0 && !joined)) return false;
  }
  return false;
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
  const functions = boundedFunctions(statements);
  const unbounded = statements.some(
    ({ terminator }, index) =>
      terminator === "&" && !isBoundedUpTo(statements, index, functions),
  );
  if (unbounded) {
    refuse(
      "a command this subagent puts in the background with `&` has no `timeout <N>`",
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

#!/usr/bin/env node
// PreToolUse hook on Bash: refuse a deletion whose operand is not written out
// as a literal path.
//
// Why this exists: the owner approves each deletion by reading its path, so a
// deletion names that path rather than a value the shell computes when it runs
// (CLAUDE.md, Writing, tooling and commits). A session in bypass mode with no
// `ask` rule ran `rm $RR/$K.lock`, and the harness still raised a permission
// prompt the owner had to answer by hand. A refusal here is meant to reach the
// agent before that prompt, so the agent reissues the command with the path
// written out and the owner is not asked; that ordering is the reason for the
// hook. One form was probed: docs/notes/agent-hooks-and-scripts.md, Non-literal
// deletion guard.
//
// Deletions read: `rm`, `rmdir`, `unlink`, `git worktree remove`, `git branch`
// with `-d`, `-D` or `--delete`, `find` with `-delete` or an `-exec rm`, and any
// of them run by `xargs`. Which words a deletion removes comes from
// lib/deletions.mjs, shared with block-worktree-deletions.mjs: a `find`'s start
// points and the operands its `-exec` hands `rm`, every other command's
// operands.
//
// Refuses:
//   - a removed operand holding a parameter expansion (`$x`, `${x}`, `"$x"`), a
//     command substitution (`$(...)`, backticks), or any other `$` form the
//     shell expands, outside single quotes
//   - `xargs` running a deletion, whose operands arrive through its input
//
// Allows: a literal operand, a glob in one included (`rm /tmp/x/*.log`), an
// expansion inside single quotes or after a backslash, and anything that is
// not a deletion, including the same expansions elsewhere on the line (a
// `find -name "$pattern"`, an `echo $x` beside a literal `rm`).
//
// It reads a plain command line, as lib/shell.mjs states: `bash -c "..."`, an
// alias, a function, and a deletion behind a wrapper the prefix peel does not
// know (`timeout 5 rm ...`) are not seen. A `git -C "$dir"` before a deletion
// is not an operand and passes.
//
// Exit 0 allows the call; exit 2 blocks it and feeds stderr back to Claude. Any
// unexpected failure falls through to exit 0 (fail open).

import {
  commandName,
  deletesPaths,
  invocation,
  isPathOperand,
  removalTargets,
  xargsCommandIndex,
} from "./lib/deletions.mjs";
import { commandOf, eventForTools } from "./lib/event.mjs";
import {
  readGitGlobalOptions,
  splitPipelines,
  splitStages,
  tokenizeRaw,
} from "./lib/shell.mjs";

/** The last date, YYYY-MM-DD, this hook stands before it is renewed or deleted. */
export const EXPIRES_ON = "2027-05-31";

const DELETING_COMMANDS = new Set(["rm", "rmdir", "unlink"]);

// A command line with none of these holds no operand this hook could refuse.
const CANDIDATE = /[$`]|xargs/;

// Reserved words a stage can open with ahead of its command word, as in
// `for f in a b; do rm "$f"; done`.
const LEADING_SHELL_WORDS = new Set([
  "do",
  "then",
  "else",
  "elif",
  "if",
  "while",
  "until",
  "!",
  "{",
  "(",
]);

// The characters that, after a `$`, make the shell expand it: a name, a
// positional or special parameter, `${`, and `$(`.
const EXPANSION_START = /[A-Za-z0-9_{(@*#?$!-]/;

function refuse(reason) {
  process.stderr.write(
    `Blocked by block-nonliteral-deletions hook: ${reason}.\n` +
      "Print the value in a separate call, then run the deletion with the literal path written out.\n",
  );
  process.exit(2);
}

function stripQuotes(word) {
  return word.replace(/['"]/g, "");
}

// Whether the shell expands part of a word, read from its raw text: a `$` that
// starts an expansion, or a backtick, outside single quotes and not escaped.
function expandsAtRuntime(raw) {
  let quote = null;
  for (let index = 0; index < raw.length; index++) {
    const character = raw[index];
    if (quote === "'") {
      if (character === "'") quote = null;
      continue;
    }
    if (character === "\\") {
      index++;
      continue;
    }
    if (character === '"') {
      quote = quote === '"' ? null : '"';
      continue;
    }
    if (character === "'" && quote === null) {
      quote = "'";
      continue;
    }
    if (character === "`") return true;
    if (character === "$" && EXPANSION_START.test(raw[index + 1] ?? "")) {
      return true;
    }
  }
  return false;
}

// A stage's command and the words in it the shell expands, keyed by their
// unquoted text, the form `invocation` and `removalTargets` return them in.
function readStage(stage) {
  const raw = tokenizeRaw(stage);
  while (raw.length > 0 && LEADING_SHELL_WORDS.has(stripQuotes(raw[0]))) {
    raw.shift();
  }
  if (raw.length > 0) raw[0] = raw[0].replace(/^\(+/, "");
  const expanded = new Set(
    raw.filter(expandsAtRuntime).map((word) => stripQuotes(word)),
  );
  return { command: invocation(raw.map(stripQuotes)), expanded };
}

function isBranchDeleteFlag(arg) {
  return arg === "--delete" || /^-[A-Za-z]*[dD]/.test(arg);
}

// The deletion a command makes, as a label for the refusal and the words it
// removes; null when the command deletes nothing.
function deletion(command) {
  if (command === null) return null;
  if (DELETING_COMMANDS.has(command.name) || command.name === "find") {
    if (!deletesPaths(command, DELETING_COMMANDS)) return null;
    return {
      label: command.name,
      operands: removalTargets(command, DELETING_COMMANDS),
    };
  }
  if (command.name !== "git") return null;
  const { subcommand, args } = readGitGlobalOptions(command.args);
  if (subcommand === "worktree" && args[0] === "remove") {
    return {
      label: "git worktree remove",
      operands: args.slice(1).filter(isPathOperand),
    };
  }
  const flag = args.find(isBranchDeleteFlag);
  if (subcommand === "branch" && flag !== undefined) {
    return {
      label: `git branch ${flag}`,
      operands: args.filter(isPathOperand),
    };
  }
  return null;
}

// The deletion an `xargs` runs: the invocation from the command word xargs
// reads past its own options and their values, when that word is a deleting
// command, `find` or `git`.
function xargsDeletion(command) {
  const start = xargsCommandIndex(command.args);
  if (start < 0) return null;
  const name = commandName(command.args[start]);
  if (!DELETING_COMMANDS.has(name) && name !== "find" && name !== "git") {
    return null;
  }
  return deletion(invocation(command.args.slice(start)));
}

function main() {
  const event = eventForTools("Bash");
  if (event === null) process.exit(0); // unreadable, or another tool
  const command = commandOf(event);
  if (command === null || !CANDIDATE.test(command)) process.exit(0);

  for (const pipeline of splitPipelines(command)) {
    for (const stage of splitStages(pipeline)) {
      const { command: entry, expanded } = readStage(stage);
      if (entry?.name === "xargs") {
        const fed = xargsDeletion(entry);
        if (fed !== null) {
          refuse(
            `\`xargs\` hands \`${fed.label}\` its operands from its input, so no path is written out`,
          );
        }
        continue;
      }
      const found = deletion(entry);
      const operand = found?.operands.find((word) => expanded.has(word));
      if (operand !== undefined) {
        refuse(
          `the \`${found.label}\` operand \`${operand}\` is not a literal path, and the owner approves a deletion by reading its path`,
        );
      }
    }
  }
  process.exit(0);
}

try {
  main();
} catch {
  process.exit(0); // fail open: never wedge Bash on an unexpected hook error
}

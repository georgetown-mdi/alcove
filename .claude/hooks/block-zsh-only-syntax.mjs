#!/usr/bin/env node
// PreToolUse hook on Bash: refuse an expansion that zsh reads and bash does
// not, in the three forms measured to stop a session for a permission prompt.
//
// Why this exists: Claude Code asks a person, in every permission mode, about a
// command it cannot be sure it reads the way the shell will, even one that
// deletes nothing, and a prompt nobody answers is refused after two minutes. A
// refusal here is meant to reach the agent before that prompt, so the agent
// sends the command again in plain syntax and nobody is asked.
//
// Refuses, wherever the shell would expand it, double quotes and the body of an
// unquoted heredoc included:
//   - a flag group: `${(f)x}`, `${(z)x}`, `${(...)...}`
//   - forced word splitting: `$=x`, `${=x}`
//   - an expansion nested as another's name: `${${x}...}`
//
// Allows the same text where the shell expands nothing: in single quotes (a
// `sh -c '...'` script included), in a comment, after a backslash, and in the
// body of a heredoc whose delimiter is quoted. Heredocs are taken out before
// quotes and comments are read, so one inside a single-quoted script or opened
// in a comment is read as the outer shell's: the note below, Stated limits.
//
// Every other zsh-only form passes, among them `$#x`, `${x:t}`, `*(N)`,
// `print -l` and `${$(...)...}`: too few were measured to show that they prompt.
//
// Not a shell parser: what lib/shell.mjs, `expandableText` and `peelHeredocs`,
// state they misread is misread here. Exit 0 allows the call; exit 2 blocks it
// and feeds stderr back to Claude. An unexpected failure allows (fail open).
// Rationale: docs/notes/agent-hooks-and-scripts.md, Zsh-only syntax guard.

import { expandableText, peelHeredocs } from "./lib/shell.mjs";
import { refuse, runAsHook } from "./lib/bashHooks.mjs";
import { commandOf } from "./lib/event.mjs";

/** The last date, YYYY-MM-DD, this hook stands before it is renewed or deleted. */
export const EXPIRES_ON = "2027-06-30";

// An unescaped `$` that opens one of the forms. `$$=x` is the process id and
// then text, so a `$` before `$=` rules that form out.
const ZSH_ONLY =
  /(?<!\\)(?:\\\\)*(\$\{\([^)\s]*\)?|\$\{=\w*|\$\{\$\{\w*|(?<!\$)\$=[A-Za-z_]\w*)/;

// A heredoc opener whose delimiter is quoted or escaped, so its body is literal.
const LITERAL_BODY = /^<<-?[ \t]*['"\\]/;

// The parts of the command the shell reads for expansions: the command line,
// and each unquoted heredoc's body, where quotes are plain characters.
function expandedParts(command) {
  const { skeleton, bodies, openers } = peelHeredocs(command);
  return [
    expandableText(skeleton),
    ...bodies.filter((_, i) => !LITERAL_BODY.test(skeleton.slice(openers[i]))),
  ];
}

export function check(event) {
  const command = commandOf(event);
  if (command === null) return;
  for (const part of expandedParts(command)) {
    const form = ZSH_ONLY.exec(part)?.[1];
    if (form === undefined) continue;
    refuse(
      `Blocked by block-zsh-only-syntax hook: \`${form}\` opens an expansion only zsh reads, ` +
        "and Claude Code stops for a permission prompt on a command it cannot read with certainty.\n" +
        "Send it again in syntax bash and zsh both read: `cmd | while IFS= read -r f; do ...; done` " +
        "to loop over lines, `xargs` to pass many words, or a script file for anything longer.\n",
    );
  }
}

runAsHook(import.meta.url, check);

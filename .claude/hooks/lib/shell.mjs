// Reading a Bash command line, and putting a read-only question to git.
//
// The hooks that split a command line into stages and tokenize it before
// deciding anything, read a git invocation's global options, or ask git a
// question about a repository, share this one copy, so a fix to the splitters,
// the tokenizer or the option reader -- pragmatic, and they say so -- reaches
// every hook at once.
//
// None of this is a shell parser and none will become one. What it reads is a
// plain command line: a subshell, a brace group, a command substitution, an
// alias, and a shell function all keep whatever they hold, and no expansion is
// performed. Each hook states in its own header what that leaves it unable to
// see.

import { execFileSync } from "node:child_process";
import { isAbsolute, resolve } from "node:path";

// A lone `&` is not a separator, by design: the same byte sits inside redirect
// words (`2>&1`, `&>`), where a split severs a command from operands that follow
// the redirect, and a backgrounded `cd X &` runs in a subshell that never moves
// the parent shell's directory. Both measured against real bash.
const PIPELINE_SEPARATOR = /\s*(?:&&|\|\||[;\n])\s*/;
const STAGE_SEPARATOR = /\s*\|\s*/;
const TOKEN = /(?:[^\s'"]+|'[^']*'|"[^"]*")+/g;

/** A command line's pipelines, split on &&, ||, ; and a newline. */
export function splitPipelines(command) {
  return command.split(PIPELINE_SEPARATOR);
}

/** One pipeline's stages, split on the pipe. */
export function splitStages(pipeline) {
  return pipeline.split(STAGE_SEPARATOR);
}

/**
 * Every stage of every pipeline, for a hook that reads each stage on its own and
 * has no use for which pipeline held it.
 */
export function splitSegments(command) {
  return splitPipelines(command).flatMap(splitStages);
}

/**
 * A segment's words with their quotes still on them, for a caller reading a word
 * whose own text may hold a quote character -- an apostrophe inside a double-
 * quoted value, which `tokenize` strips along with the pair around it. Not
 * POSIX-complete.
 */
export function tokenizeRaw(segment) {
  return segment.match(TOKEN) ?? [];
}

/**
 * A segment's words, quoted spans kept whole and then stripped of every quote
 * character, so a quoted path or ref compares equal to a bare one. Stripping ALL
 * quotes rather than an outermost pair is what makes `HEAD:'staging'` normalize
 * to `HEAD:staging`; branch, remote and path names hold no quote of their own.
 * Not POSIX-complete.
 */
export function tokenize(segment) {
  return tokenizeRaw(segment).map((token) => token.replace(/['"]/g, ""));
}

/**
 * A heredoc opener: `<<`, an optional `-`, and a delimiter bare, escaped or
 * quoted. A here-string (`<<<`) is not one.
 */
export const HEREDOC_OPENER =
  /(?<!<)<<(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([A-Za-z_]\w*))/g;

/** What `peelHeredocs` leaves where a heredoc's body stood: its index. */
export const HEREDOC_MARK = /\u0001(\d+)\u0001/g;

/**
 * The command with each heredoc's body and closing line replaced by a mark, the
 * bodies in the order they were written, and where each one's opener stands in
 * that skeleton. A heredoc with no closing line is left in the text, unread.
 */
export function peelHeredocs(command) {
  const bodies = [];
  const openers = [];
  let skeleton = "";
  let from = 0;
  const opener = new RegExp(HEREDOC_OPENER.source, "g");
  for (let match = opener.exec(command); match !== null;) {
    const delimiter = match[2] ?? match[3] ?? match[4];
    const lineEnd = command.indexOf("\n", opener.lastIndex);
    if (lineEnd === -1) break;
    const bodyStart = lineEnd + 1;
    const body = [];
    let closeAt = null;
    let offset = bodyStart;
    for (const line of command.slice(bodyStart).split("\n")) {
      const bare = match[1] === "-" ? line.replace(/^\t+/, "") : line;
      if (bare.replace(/\r$/, "") === delimiter) {
        closeAt = offset + line.length;
        break;
      }
      body.push(line);
      offset += line.length + 1;
    }
    if (closeAt === null) break;
    openers.push(skeleton.length + match.index - from);
    skeleton += `${command.slice(from, bodyStart)}\u0001${bodies.length}\u0001`;
    bodies.push(body.join("\n"));
    from = closeAt;
    opener.lastIndex = closeAt;
    match = opener.exec(command);
  }
  return { skeleton: skeleton + command.slice(from), bodies, openers };
}

/**
 * Whether the `&` at `index` puts what precedes it in the background: not one
 * of an `&&`, a redirection (`2>&1`, `&>`, `<&3`) or a `|&` pipe. One inside
 * arithmetic is not told apart here; `statementsOf` skips those spans.
 */
export function isBackgroundAmpersand(text, index) {
  const before = text[index - 1];
  const after = text[index + 1];
  return (
    text[index] === "&" &&
    !["&", ">", "<", "|"].includes(before) &&
    after !== "&" &&
    after !== ">"
  );
}

// The list or pipe operator at `index`, or "" when none stands there.
function operatorAt(command, index) {
  const pair = command.slice(index, index + 2);
  if (["&&", "||", "|&"].includes(pair)) return pair;
  if (/[;\n|]/.test(command[index])) return command[index];
  return isBackgroundAmpersand(command, index) ? "&" : "";
}

// Where the arithmetic (`((...))`, or the same after a `$`) that opens at
// `index` ends, or `index` when none opens there. As in bash, its two closing
// parentheses stand together, which `((a); b)`, a group in a group, lacks.
function arithmeticEnd(command, index) {
  if (!command.startsWith("((", index)) return index;
  let depth = 0;
  let innerClosedAt = -1;
  for (let at = index; at < command.length; at++) {
    if (command[at] === "(") depth++;
    else if (command[at] === ")") {
      depth--;
      if (depth === 1) innerClosedAt = at;
      if (depth === 0) return innerClosedAt === at - 1 ? at + 1 : index;
    }
  }
  return index;
}

/**
 * A command's statements, split on `;`, `&&`, `||`, a pipe, a backgrounding `&`
 * and a newline that stand outside quotes and arithmetic, so a quoted value
 * spanning lines stays one statement. A backslash before a newline joins the
 * lines, and a `#` that begins a word outside quotes starts a comment that runs
 * to the end of the line. Each statement states where it stands in the command
 * (`from` up to `to`) and the operator that ends it (`terminator`, "" at the
 * command's end).
 */
export function statementsOf(command) {
  const statements = [];
  let current = "";
  let open = null;
  let from = 0;
  const end = (at, terminator) => {
    if (current.trim() !== "") {
      statements.push({ text: current, from, to: at, terminator });
    }
    current = "";
    from = at + terminator.length;
  };
  for (let index = 0; index < command.length; index++) {
    const character = command[index];
    const operator = open === null ? operatorAt(command, index) : "";
    const arithmeticTo = open === null ? arithmeticEnd(command, index) : index;
    if (arithmeticTo > index) {
      current += command.slice(index, arithmeticTo);
      index = arithmeticTo - 1;
    } else if (character === "\\" && open !== "'") {
      const escaped = command[index + 1] ?? "";
      current += escaped === "\n" ? " " : character + escaped;
      index++;
    } else if (open !== null) {
      if (character === open) open = null;
      current += character;
    } else if (character === '"' || character === "'") {
      open = character;
      current += character;
    } else if (
      character === "#" &&
      (index === 0 || /[\s;|&(]/.test(command[index - 1]))
    ) {
      const newline = command.indexOf("\n", index);
      index = newline === -1 ? command.length : newline - 1;
    } else if (operator !== "") {
      end(index, operator);
      index += operator.length - 1;
    } else {
      current += character;
    }
  }
  end(command.length, "");
  return statements;
}

/**
 * The text of a command the shell reads for expansions: each comment dropped,
 * and each single-quoted span left as an empty `''`. A backslash stays with the
 * character it escapes. The quotes inside a `$(...)` in double quotes are its
 * own, so `"$(echo '$x')"` holds no `$x`; those inside backticks, or after a
 * `case` pattern's lone `)` there, are read as the outer string's. The `\'` in
 * `$'it\'s'` is read as closing the span. A `#` after `(` or a space inside an
 * expansion or a glob (`${x/ #/}`, `*(#qN)`) is read as opening a comment, so
 * the rest of that line is dropped. A heredoc body is read as code: peel it
 * first.
 */
export function expandableText(command) {
  let kept = "";
  // The `"` and `(` still open, innermost last.
  const open = [];
  for (let index = 0; index < command.length; index++) {
    const character = command[index];
    const inString = open.at(-1) === '"';
    if (character === "\\") {
      kept += command.slice(index, index + 2);
      index++;
      continue;
    }
    if (!inString && character === "'") {
      const close = command.indexOf("'", index + 1);
      kept += "''";
      index = close === -1 ? command.length : close;
      continue;
    }
    if (
      !inString &&
      character === "#" &&
      (index === 0 || /[\s;|&(]/.test(command[index - 1]))
    ) {
      const newline = command.indexOf("\n", index);
      index = newline === -1 ? command.length : newline - 1;
      continue;
    }
    if (character === '"') {
      if (inString) open.pop();
      else open.push(character);
    } else if (character === "(") {
      if (!inString || command[index - 1] === "$") open.push(character);
    } else if (character === ")" && open.at(-1) === "(") {
      open.pop();
    }
    kept += character;
  }
  return kept;
}

/**
 * Reserved words a stage can open with ahead of its command word, as in
 * `for f in a b; do rm "$f"; done`.
 */
export const LEADING_SHELL_WORDS = new Set([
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

// Options `cd` takes in front of its target. A lone `-` is not one of them: it
// is a target of its own, handled below.
const CD_OPTIONS = /^(?:--|-[A-Za-z]+)$/;

// A `$` or a `~` nothing here expands. The two-argument `cd` substitutes an
// argument's exact text into a pathname, so an unexpanded one would compute a
// destination the shell never visits.
const UNEXPANDED = /[$~]/;

// Targets naming a directory the shell remembers rather than one on disk: `-`
// is the previous directory and `-2`/`+1` index the directory stack. Neither is
// on the command line, so neither can be resolved from it.
const REMEMBERED_TARGET = /^[-+]\d*$/;

/**
 * The directory a command's leading `cd` moves to, from the resolved directory
 * `from` of the call. zsh's `cd` has two forms and this reads both. `cd
 * <target>` moves to the target, resolved against `from`. `cd <old> <new>`
 * moves to `from` with the first occurrence of <old> in its pathname replaced
 * by <new> -- a literal substring substitution, not a path-component one.
 *
 * Null when the command does not open with a `cd`, that `cd` names no target (a
 * bare `cd`, which goes home), it names a directory the shell remembers rather
 * than one on the command line (`-`, `-2`, `+1`), it holds more arguments than
 * either form takes (which zsh refuses), or its destination cannot be computed
 * here: an argument holding a `$` or a `~`, an <old> that does not occur in
 * `from`, a substitution whose result is relative.
 */
export function leadingCdDestination(command, from) {
  const leading = splitStages(splitPipelines(command)[0])[0];
  const tokens = tokenize(leading ?? "");
  if (tokens[0] !== "cd") return null;
  const args = tokens.slice(1).filter((token) => !CD_OPTIONS.test(token));
  if (args.length === 1) {
    return REMEMBERED_TARGET.test(args[0]) ? null : resolve(from, args[0]);
  }
  if (args.length !== 2) return null;

  const [old, replacement] = args;
  if (args.some((arg) => UNEXPANDED.test(arg))) return null;
  if (!from.includes(old)) return null;
  const destination = from.replace(old, () => replacement);
  return isAbsolute(destination) ? resolve(destination) : null;
}

/**
 * Words that stand in front of the real command word without changing which
 * command runs. Each takes only option-shaped arguments of its own, so peeling
 * it needs no knowledge of its grammar -- which is why `timeout`, whose
 * duration stands as a bare positional, is absent by design.
 */
export const COMMAND_PREFIX_WORDS = new Set([
  "command",
  "doas",
  "env",
  "nice",
  "nohup",
  "setsid",
  "stdbuf",
  "sudo",
  "time",
]);

/** Flags of those words that take the next word as their value. */
export const PREFIX_FLAGS_WITH_VALUE = new Set(["-C", "--chdir", "-u", "-n"]);

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/**
 * Peel the leading environment assignments, prefix words, and the flags that
 * follow a prefix word (`env -i`, `nice -n`) off a segment's tokens. Returns the
 * assignments peeled and the index of the command word, which is
 * `tokens.length` when the segment invokes nothing. Before any prefix word, a
 * flag ends the peel: the segment is not a command invocation at all.
 *
 * A prefix word's flag may take a value (`sudo -u NAME`) that would then stand
 * where the command word belongs. `isFlagValue(token, index)` says whether the
 * token after a flag is such a value; by default none is, so the value is read
 * as the command, which loses an invocation rather than inventing one.
 */
export function peelCommandPrefix(
  tokens,
  { prefixWords = COMMAND_PREFIX_WORDS, isFlagValue = () => false } = {},
) {
  const assignments = [];
  let sawPrefixWord = false;
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index];
    if (ASSIGNMENT.test(token)) {
      assignments.push(token);
      index++;
      continue;
    }
    if (prefixWords.has(token)) {
      sawPrefixWord = true;
      index++;
      continue;
    }
    if (sawPrefixWord && token.startsWith("-")) {
      index++;
      const next = tokens[index];
      if (
        next !== undefined &&
        !next.startsWith("-") &&
        isFlagValue(next, index)
      ) {
        index++;
      }
      continue;
    }
    break;
  }
  return { assignments, index };
}

// git's global options that take a value. Each of them also takes it joined by
// `=` except `-C` and `-c`, which git refuses in that spelling; the reader still
// splits `-C=x` and `-c=x` on the `=`, so each hook decides what such a word means.
const GIT_VALUE_OPTIONS = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--config-env",
]);

/**
 * Read the global options of a git invocation, given the words after the `git`
 * command word: the hook peels the command prefix and recognizes git itself.
 * Each option comes back in order as `{ option, value, attached }`: `value` is
 * the text after an `=` (`attached` true), else the next word for an option
 * that takes one, else undefined. The first word not opening with `-` is the
 * subcommand, undefined when none is left, and `args` are the words after it.
 */
export function readGitGlobalOptions(words) {
  const options = [];
  let index = 0;
  while (index < words.length && words[index].startsWith("-")) {
    const word = words[index];
    const equals = word.indexOf("=");
    const option = equals >= 0 ? word.slice(0, equals) : word;
    const attached = equals >= 0;
    const takesNext = !attached && GIT_VALUE_OPTIONS.has(option);
    const value = attached
      ? word.slice(equals + 1)
      : takesNext
        ? words[index + 1]
        : undefined;
    options.push({ option, value, attached });
    index += takesNext ? 2 : 1;
  }
  return {
    options,
    subcommand: words[index],
    args: words.slice(index + 1),
  };
}

/** Seconds per unit of the durations `sleep` and `timeout` take; bare is seconds. */
export const DURATION_UNIT_SECONDS = { "": 1, s: 1, m: 60, h: 3600, d: 86400 };

// `timeout` options that take the next word as their value when not joined to
// it (`-s KILL`, `--kill-after 5`).
const TIMEOUT_VALUE_OPTIONS = new Set(["-s", "-k", "--signal", "--kill-after"]);
const TIMEOUT_DURATION = /^(\d+(?:\.\d*)?|\.\d+)([smhd]?)$/;
const VARIABLE_DURATION = /^\$(?:\w+|\{[^}]+\}[smhd]?)$/;

/**
 * The seconds a `timeout` or `gtimeout` wrapper allows, given a segment's tokens
 * from that word on, and the index of the command it wraps: its options are
 * skipped, so a `-k` grace is not counted, and its duration is read in
 * `timeout`'s own units. A duration that is a variable (`$T`, `${T}s`) leaves the
 * seconds undefined. The whole is undefined when the tokens do not open with the
 * wrapper, no duration follows its options, or no command follows the duration.
 * Zero is returned as zero, for the caller to judge.
 */
export function timeoutWrapper(tokens) {
  if (tokens[0] !== "timeout" && tokens[0] !== "gtimeout") return undefined;
  let i = 1;
  while (i < tokens.length && tokens[i].startsWith("-")) {
    i += TIMEOUT_VALUE_OPTIONS.has(tokens[i]) ? 2 : 1;
  }
  if (i + 1 >= tokens.length) return undefined;
  const commandIndex = i + 1;
  if (VARIABLE_DURATION.test(tokens[i])) {
    return { seconds: undefined, commandIndex };
  }
  const match = TIMEOUT_DURATION.exec(tokens[i]);
  if (match === null) return undefined;
  const seconds = Number.parseFloat(match[1]) * DURATION_UNIT_SECONDS[match[2]];
  return { seconds, commandIndex };
}

/** The seconds of `timeoutWrapper` alone, undefined where either is. */
export function timeoutWrapperSeconds(tokens) {
  return timeoutWrapper(tokens)?.seconds;
}

/**
 * Run git and return its trimmed stdout, or null on any failure: a non-zero
 * exit, no git on PATH, a directory that is not a repository. What a null means
 * is the caller's to decide, since these hooks do not fail the same way.
 */
export function git(args, { cwd } = {}) {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

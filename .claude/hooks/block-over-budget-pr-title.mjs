#!/usr/bin/env node
// PreToolUse hook on Bash: refuse a `gh pr create` or `gh pr edit` call whose
// `--title` is longer than the squash-merge subject budget, and a `gh pr
// comment` whose fenced squash body is over the body budget. A pull request's
// title becomes the commit subject with GitHub's " (#NNNN)" appended, and the
// subject limit in `CONTRIBUTING.md`, Commit Messages, counts that suffix.
//
// THE BUDGET IS NOT A NUMBER HERE. `subjectBudget` in
// ../../scripts/lib/squashSubjectBudget.mjs is the one source, so the suffix
// width, the limit it is subtracted from, and the digits assumed for an unknown
// pull request move together with the checklist check that fails the open
// pull request. A number or pull-request URL as `gh pr edit`'s first argument
// gives the exact suffix; any other `gh pr edit` and every `gh pr create`
// assume a four-digit number. The flag is read as `--title V`, `--title=V`,
// `-t V`, `-t=V` or `-tV`, with quotes removed and nothing expanded.
//
// THE SQUASH COMMENT. A `gh pr comment` whose body is one fenced code block
// (the form ../scripts/format-squash-message.mjs --fenced prints, judged by
// `isSquashComment` there) is measured with that
// script's own `refusals` (link-like start, word count, indented lines) and
// `overlongBodyLines` (wrap), so a hand-fenced body is held to what the
// normalizer enforces. A comment that is not a fenced block is not a squash
// comment and is left alone.
// The body is read from `--body`/`-b` (quoted, or `"$(cat <<'EOF' ...)"`), from the
// heredoc that feeds a `--body-file -` call's own stdin (on that statement, or on
// a bare `cat` piped into it), or from the file a `--body-file` names when it
// exists when the call is made and no earlier statement writes it.
//
// ATTRIBUTION: a body is measured only when it is certainly the comment's. A
// `--body-file` the same command writes first (a `>` or `>>` redirect, or `tee`)
// is not read, its old contents not being what posts; nor is a heredoc that
// feeds some other command. Whatever cannot be attributed passes unmeasured.
//
// STATED GAP: a comment posted with `gh api`, or edited after it is posted, is
// not checked; nor is a body this hook cannot read from the command line (one
// piped in from another command, a variable or command substitution other than
// `$(cat <<EOF)`). The normalizer pipeline the reminder prints holds no body
// text, so it passes through unmeasured.
//
// Exit 0 allows the call; exit 2 blocks it and feeds stderr back to Claude. Any
// unexpected failure falls through to exit 0 (fail open). Rationale and limits:
// docs/notes/agent-hooks-and-scripts.md.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  BODY_MAX_WORDS,
  BODY_WRAP_COLUMNS,
  isSquashComment,
  overlongBodyLines,
  refusals,
} from "../scripts/format-squash-message.mjs";
import {
  SUBJECT_LIMIT,
  squashSuffix,
  subjectBudget,
} from "../../scripts/lib/squashSubjectBudget.mjs";
import { commandOf, eventCwd, eventForTools } from "./lib/event.mjs";
import {
  leadingCdDestination,
  splitSegments,
  tokenize,
  tokenizeRaw,
} from "./lib/shell.mjs";

/** The last date, YYYY-MM-DD, this hook stands before it is renewed or deleted. */
export const EXPIRES_ON = "2027-06-30";

/** The `gh pr` subcommands that take a title. `new` is an alias of `create`. */
const TITLED_SUBCOMMANDS = new Set(["create", "new", "edit"]);

const COMMENT_SUBCOMMANDS = new Set(["comment"]);

const TITLE_FLAGS = { long: "--title", short: "-t" };
const BODY_FLAGS = { long: "--body", short: "-b" };
const BODY_FILE_FLAGS = { long: "--body-file", short: "-F" };

/**
 * A word with its quote characters removed the way a shell removes them: a pair
 * is dropped and whatever the pair held is kept, so an apostrophe inside a
 * double-quoted title survives to be counted.
 */
function unquote(word) {
  let text = "";
  let open = null;
  for (const character of word) {
    if (open === null && (character === '"' || character === "'")) {
      open = character;
    } else if (character === open) {
      open = null;
    } else {
      text += character;
    }
  }
  return text;
}

/**
 * A segment's words, each read two ways: `text` has every quote character
 * stripped, so a structural word matches whether or not it was written quoted,
 * and `written` keeps them, so a title is still counted at the length it was
 * written. `tokenize` is defined over `tokenizeRaw`, so the two split alike;
 * were that ever to stop holding, read no words rather than pair the wrong two.
 */
function wordsOf(segment) {
  const written = tokenizeRaw(segment);
  const stripped = tokenize(segment);
  if (stripped.length !== written.length) return [];
  return stripped.map((text, index) => ({ text, written: written[index] }));
}

/** The value a single word carries for a flag, or null when it carries none. */
function attachedValue({ text, written }, { long, short }) {
  const value = unquote(written);
  if (text.startsWith(`${long}=`)) return value.slice(long.length + 1);
  if (!text.startsWith(short) || text.length === short.length) return null;
  const attached = value.slice(short.length);
  return attached.startsWith("=") ? attached.slice(1) : attached;
}

/** Every value the words give a flag, in the order they were written. */
function flagValuesIn(words, flags) {
  const values = [];
  for (const [index, word] of words.entries()) {
    if (word.text === flags.long || word.text === flags.short) {
      const value = words[index + 1];
      if (value !== undefined) values.push(unquote(value.written));
      continue;
    }
    const attached = attachedValue(word, flags);
    if (attached !== null) values.push(attached);
  }
  return values;
}

/** The pull request a word names, or null when it names none as a number. */
function prNumberOf(word) {
  if (word === undefined) return null;
  const match =
    /^#?(\d+)$/.exec(word.text) ?? /\/pull\/(\d+)(?:\/[^/]*)?$/.exec(word.text);
  return match === null ? null : Number(match[1]);
}

/**
 * Where a `gh pr` invocation of one of the subcommands starts in the words, and
 * the pull request it names, or null when the segment holds no such invocation.
 * A quoted span is one word, so the command quoted inside a `--body` is not one.
 */
function invocationIn(words, subcommands) {
  for (let index = 0; index + 2 < words.length; index++) {
    const namesInvocation =
      words[index].text === "gh" &&
      words[index + 1].text === "pr" &&
      subcommands.has(words[index + 2].text);
    if (namesInvocation) {
      return { from: index + 3, prNumber: prNumberOf(words[index + 3]) };
    }
  }
  return null;
}

function block(title, prNumber) {
  const budget = subjectBudget(prNumber);
  const estimate =
    prNumber === null
      ? " The pull request has no number yet, so the four-digit suffix every pull request here has is assumed."
      : "";
  process.stderr.write(
    `Blocked by block-over-budget-pr-title hook: the title is ${title.length} characters ` +
      `and the budget is ${budget}: "${title}".\n` +
      `GitHub squash-merges, so this title becomes the commit subject with "${squashSuffix(prNumber)}" ` +
      `appended, and the limit in \`CONTRIBUTING.md\`, Commit Messages, of ${SUBJECT_LIMIT} counts that suffix.` +
      `${estimate}\n` +
      `Shorten the title to ${budget} characters or fewer; a board item's own title is usually longer ` +
      "than that, so write a shorter one for the pull request.\n",
  );
  process.exit(2);
}

// A heredoc opener: `<<`, an optional `-`, and a delimiter bare, escaped or
// quoted. A here-string (`<<<`) is not one.
const HEREDOC_OPENER =
  /(?<!<)<<(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([A-Za-z_]\w*))/g;

const HEREDOC_MARK = /\u0001(\d+)\u0001/g;

/**
 * The command with each heredoc's body and closing line replaced by a mark, the
 * bodies in the order they were written, and where each one's opener stands in
 * that skeleton. A heredoc with no closing line is left in the text, unread.
 */
function peelHeredocs(command) {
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
 * A command's statements, split on `;`, `&&`, `||`, a pipe and a newline that
 * stand outside quotes, so a quoted value spanning lines stays one statement.
 * A backslash before a newline joins the lines, and a `#` that begins a word
 * outside quotes starts a comment that runs to the end of the line. Each
 * statement carries where it stands in the command (`from` up to `to`) and
 * whether a single pipe follows it.
 */
function statementsOf(command) {
  const statements = [];
  let current = "";
  let open = null;
  let from = 0;
  const end = (at, width) => {
    if (current.trim() !== "") {
      statements.push({
        text: current,
        from,
        to: at,
        piped:
          command[at] === "|" &&
          command[at + 1] !== "|" &&
          command[at - 1] !== "|",
      });
    }
    current = "";
    from = at + width;
  };
  for (let index = 0; index < command.length; index++) {
    const character = command[index];
    if (character === "\\" && open !== "'") {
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
    } else if (/[;\n|]/.test(character)) {
      end(index, 1);
    } else if (character === "&" && command[index + 1] === "&") {
      end(index, 2);
      index++;
    } else {
      current += character;
    }
  }
  end(command.length, 0);
  return statements;
}

/** The indexes of the heredocs whose opener stands inside the statement. */
function heredocsIn(statement, openers) {
  return openers.flatMap((at, index) =>
    at >= statement.from && at < statement.to ? [index] : [],
  );
}

/**
 * The heredoc body that is certainly the stdin of the statement at `index`: one
 * on the statement itself, or one on a bare `cat` piped into it. Null when
 * neither stands, as with a heredoc that only feeds some other command.
 */
function stdinBodyOf(statements, index, { bodies, openers }) {
  const own = heredocsIn(statements[index], openers);
  if (own.length > 0) return bodies[own.at(-1)];
  const previous = statements[index - 1];
  if (previous === undefined || !previous.piped) return null;
  const rest = tokenize(previous.text.replace(HEREDOC_OPENER, "")).slice(1);
  if (tokenize(previous.text)[0] !== "cat" || rest.some((word) => word !== "-"))
    return null;
  const fed = heredocsIn(previous, openers);
  return fed.length > 0 ? bodies[fed.at(-1)] : null;
}

/** The paths a statement's words write: a `>` or `>>` redirect, or `tee`. */
function writtenPathsIn(words) {
  const paths = [];
  for (const [index, word] of words.entries()) {
    const redirect = /^[^'"]*?>>?\|?(.*)$/s.exec(word.written);
    if (redirect !== null) {
      const target =
        redirect[1] === "" ? words[index + 1]?.text : unquote(redirect[1]);
      if (target !== undefined && !target.startsWith("&")) paths.push(target);
    } else if (word.text === "tee") {
      for (const operand of words.slice(index + 1)) {
        if (!operand.text.startsWith("-")) paths.push(operand.text);
      }
    }
  }
  return paths;
}

/** The text an inline `--body` value stands for, or null when it is not text. */
function inlineBody(value, bodies) {
  const marked = new RegExp(HEREDOC_MARK.source).exec(value);
  return marked === null ? value : (bodies[Number(marked[1])] ?? null);
}

/**
 * What a `--body-file` value names: stdin is the heredoc that feeds the comment,
 * and a path is read from disk unless an earlier statement writes it.
 */
function fileBodies(path, { stdin, cwd, written }) {
  if (path === "-") return stdin === null ? [] : [stdin];
  const file = resolve(cwd, path);
  if (written.has(file)) return [];
  try {
    return [readFileSync(file, "utf8")];
  } catch {
    return [];
  }
}

/** Every body a `gh pr comment` invocation's words post that can be read now. */
function commentBodiesIn(words, context) {
  return [
    ...flagValuesIn(words, BODY_FLAGS).map((value) =>
      inlineBody(value, context.bodies),
    ),
    ...flagValuesIn(words, BODY_FILE_FLAGS).flatMap((path) =>
      fileBodies(path, context),
    ),
  ].filter((body) => body !== null);
}

/**
 * What a fenced squash body breaks that the normalizer checks for, and whether
 * any of it is a line the normalizer would rewrap.
 */
function squashProblems(body) {
  const problems = refusals(body);
  const wide = overlongBodyLines(body);
  if (wide.length > 0) {
    const widest = Math.max(...wide.map((line) => line.length));
    problems.push(
      `${wide.length} body line${wide.length === 1 ? " is" : "s are"} wider than ` +
        `${BODY_WRAP_COLUMNS} columns, the widest ${widest}, and ` +
        `CONTRIBUTING.md wraps a body at ${BODY_WRAP_COLUMNS}.`,
    );
  }
  return { problems, wrapped: wide.length > 0 };
}

/**
 * The normalizer rewraps a line but cannot shorten a body, so its pipeline is
 * suggested only when a wrap problem is among the problems; every other problem
 * line already says what to change.
 */
const NORMALIZER_ADVICE =
  "Rewrap the body, or post it through the normalizer: `node " +
  ".claude/scripts/format-squash-message.mjs <draft> --fenced | gh pr comment " +
  "<pr-number> --body-file -`.\n";

function blockSquash({ problems, wrapped }) {
  process.stderr.write(
    "Blocked by block-over-budget-pr-title hook: this squash comment breaks the " +
      "body rules in `CONTRIBUTING.md`, Commit Messages (at most " +
      `${BODY_MAX_WORDS} words, wrapped at ${BODY_WRAP_COLUMNS}):\n` +
      problems.map((problem) => `  - ${problem}\n`).join("") +
      (wrapped ? NORMALIZER_ADVICE : ""),
  );
  process.exit(2);
}

async function main() {
  const event = eventForTools("Bash");
  if (event === null) process.exit(0); // unreadable, or another tool
  const command = commandOf(event);
  if (command === null) process.exit(0);

  for (const segment of splitSegments(command)) {
    const words = wordsOf(segment);
    const invocation = invocationIn(words, TITLED_SUBCOMMANDS);
    if (invocation === null) continue;
    const budget = subjectBudget(invocation.prNumber);
    for (const title of flagValuesIn(
      words.slice(invocation.from),
      TITLE_FLAGS,
    )) {
      if (title.length > budget) block(title, invocation.prNumber);
    }
  }

  const { skeleton, bodies, openers } = peelHeredocs(command);
  const called = eventCwd(event) ?? process.cwd();
  const cwd = leadingCdDestination(command, called) ?? called;
  const statements = statementsOf(skeleton);
  const written = new Set();
  for (const [index, statement] of statements.entries()) {
    const words = wordsOf(statement.text);
    const invocation = invocationIn(words, COMMENT_SUBCOMMANDS);
    if (invocation !== null) {
      const stdin = stdinBodyOf(statements, index, { bodies, openers });
      for (const body of commentBodiesIn(words.slice(invocation.from), {
        bodies,
        stdin,
        cwd,
        written,
      })) {
        if (!isSquashComment(body)) continue;
        const found = squashProblems(body);
        if (found.problems.length > 0) blockSquash(found);
      }
    }
    for (const path of writtenPathsIn(words)) written.add(resolve(cwd, path));
  }
  process.exit(0);
}

main().catch(() => {
  process.exit(0); // fail open: never wedge Bash on an unexpected hook error
});

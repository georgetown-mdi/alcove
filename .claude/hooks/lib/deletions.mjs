// Reading which words a deleting command on a Bash command line removes.
//
// block-worktree-deletions.mjs asks whether a removed path lies in a worktree,
// and block-nonliteral-deletions.mjs asks whether a removed path is written out
// literally; both read the command word and its removal operands from this one
// copy, so the two agree on what a deletion and its operands are. Each caller
// passes the set of commands it treats as deleting, since `mv` and `shred`
// matter to one and not the other; the set has no default, because a function
// handed straight to `filter` or `flatMap` would take the index for it.
//
// Like lib/shell.mjs, this reads a plain command line and performs no
// expansion; each hook states in its own header what that leaves unseen.

import { basename } from "node:path";

import { peelCommandPrefix } from "./shell.mjs";

/** The commands block-worktree-deletions.mjs reads as removing their operands. */
export const DELETING_COMMANDS = new Set([
  "rm",
  "rmdir",
  "unlink",
  "shred",
  "mv",
]);

/**
 * The program a word names, as the shell resolves it: outside quotes the shell
 * removes a backslash and keeps the character behind it, so `\rm` and `r\m`
 * both run rm. A backslash that was inside quotes names a different program;
 * it is still read as the deleting command here, an over-refusal in the
 * guarded direction.
 */
export function commandName(word) {
  return basename(word.replace(/\\/g, ""));
}

// The command words these hooks read. A prefix word's flag may take a value
// (`sudo -u NAME`) that would otherwise stand where the command word belongs; a
// word in this set is read as the command rather than as such a value.
const INSPECTED_COMMANDS = new Set([
  ...DELETING_COMMANDS,
  "find",
  "xargs",
  "git",
  "cd",
]);

/**
 * Peel leading environment assignments and prefix words off a stage's tokens,
 * returning the command it invokes (`name`), that command's arguments (`args`),
 * and the assignments it runs under (`environment`); null when the stage
 * invokes nothing.
 */
export function invocation(tokens) {
  // A prefix word's flag may take a value (`sudo -u NAME`, `nice -n 10`), which
  // is not the command word. A word this module reads is taken for the command;
  // any other word is taken for the value, except the last word on the stage,
  // which has nothing after it to be the value for.
  const { assignments, index } = peelCommandPrefix(tokens, {
    isFlagValue: (next, at) =>
      at + 1 < tokens.length && !INSPECTED_COMMANDS.has(commandName(next)),
  });
  const environment = new Map(
    assignments.map((assignment) => {
      const split = assignment.indexOf("=");
      return [assignment.slice(0, split), assignment.slice(split + 1)];
    }),
  );
  const word = tokens[index];
  if (word === undefined) return null;
  return {
    name: commandName(word),
    args: tokens.slice(index + 1),
    environment,
  };
}

/**
 * Whether a token is an operand rather than argument syntax (a flag, or a
 * `find` expression word), so that it may be read as a path.
 */
export function isPathOperand(token) {
  return (
    !token.startsWith("-") && !["{}", ";", "+", "!", "(", ")"].includes(token)
  );
}

// The `find` primaries that run a command of their own.
const EXEC_PRIMARY = /^-(exec|execdir|ok|okdir)$/;

// What ends such a primary within a single stage: a `+`, or the bare `\` a `\;`
// terminator leaves behind -- the stage splitting in lib/shell.mjs takes a `;`
// byte whether the shell escaped it or not, so only the escape reaches here, and
// a quoted `';'` leaves nothing at all, ending the primary at the end of the
// stage.
function endsExec(token) {
  return token === "+" || /^\\+$/.test(token);
}

// The short options of `xargs` that take a value (GNU and BSD): the rest of the
// token when there is any, else the next token. GNU's `e`, `i` and `l` take an
// attached value only, so they are flags here.
const XARGS_VALUE_LETTERS = new Set("adEIJLnPRSs");

// The long options that take the next token when written without `=`; `--eof`,
// `--replace` and `--max-lines` take an attached value only, and the rest are
// flags.
const XARGS_LONG_VALUE_OPTIONS = new Set([
  "--arg-file",
  "--delimiter",
  "--max-args",
  "--max-procs",
  "--max-chars",
  "--process-slot-var",
]);

/**
 * The index in an `xargs`'s arguments of the command it runs: the first
 * argument that is neither an option nor the separate value of one, or the
 * word after `--`. -1 when xargs names none and so runs its default `echo`.
 */
export function xargsCommandIndex(args) {
  let index = 0;
  while (index < args.length) {
    const arg = args[index];
    if (arg === "--") return index + 1 < args.length ? index + 1 : -1;
    if (arg.startsWith("--")) {
      index += !arg.includes("=") && XARGS_LONG_VALUE_OPTIONS.has(arg) ? 2 : 1;
      continue;
    }
    if (!/^-./.test(arg)) return index;
    const letters = arg.slice(1);
    const valued = [...letters].findIndex((letter) =>
      XARGS_VALUE_LETTERS.has(letter),
    );
    index += valued >= 0 && valued === letters.length - 1 ? 2 : 1;
  }
  return -1;
}

/**
 * Whether a command removes paths: one of `deleting`, a `find` that deletes
 * what it walks or runs one of `deleting` on it, or an `xargs` running one of
 * `deleting`.
 */
export function deletesPaths(command, deleting) {
  if (deleting.has(command.name)) return true;
  if (command.name === "find") {
    return (
      command.args.includes("-delete") ||
      command.args.some(
        (arg, index) =>
          EXEC_PRIMARY.test(arg) &&
          deleting.has(commandName(command.args[index + 1] ?? "")),
      )
    );
  }
  if (command.name === "xargs") {
    const start = xargsCommandIndex(command.args);
    return start >= 0 && deleting.has(commandName(command.args[start]));
  }
  return false;
}

// `find` removes what it walks, so its targets are its START POINTS: the run of
// path operands that begins at the first one, ending at the expression that
// follows them. A leading option (`find -L <tree> ...`) is stepped over rather
// than read as the end of the list, and an operand inside the expression is
// never one of them: a `-name` pattern and an `-exec` command word name nothing
// find removes, while the paths an `-exec` hands a deleting command are read as
// that command's own.
function startPoints(args) {
  const points = [];
  for (const arg of args) {
    if (isPathOperand(arg)) points.push(arg);
    else if (points.length > 0) break;
  }
  return points;
}

// What a `find` primary's own command removes: find hands that command the
// arguments standing between its command word and the terminator unchanged, so a
// path written there is one the line takes away even though find never walked it
// (`find /tmp -maxdepth 0 -exec rm -rf <tree> +` names no worktree among its
// start points). The arguments are read by the rules of the command they belong
// to, so an `mv` destination inside an `-exec` is no more a removal than one on
// a stage of its own, and the `{}` find substitutes is not a literal path.
function execTargets(args, deleting) {
  const targets = [];
  for (const [index, arg] of args.entries()) {
    if (!EXEC_PRIMARY.test(arg)) continue;
    const word = args[index + 1];
    if (word === undefined || !deleting.has(commandName(word))) continue;
    const end = args.findIndex((token, at) => at > index && endsExec(token));
    targets.push(
      ...removalTargets(
        {
          name: commandName(word),
          args: args.slice(index + 2, end < 0 ? args.length : end),
        },
        deleting,
      ),
    );
  }
  return targets;
}

// Where a flag names the destination `mv` writes to: the index of the operand
// holding it, or null when the flag contains it inside its own token. Undefined
// when no flag names one at all, which leaves the destination the last operand.
// A short `-t` is read the way getopt reads it whatever it is bundled with, so
// `mv -vt DIR src` and `mv -fvtDIR src` name a destination exactly as `mv -t DIR
// src` does: the letters after that `t` are the directory when there are any,
// and the next argument is it when there are none.
function destinationOperand(args) {
  for (const [index, arg] of args.entries()) {
    if (arg === "--target-directory") return index + 1;
    if (arg.startsWith("--target-directory=")) return null;
    if (!/^-[^-]/.test(arg)) continue;
    const bundled = arg.indexOf("t", 1);
    if (bundled < 0) continue;
    return bundled === arg.length - 1 ? index + 1 : null;
  }
  return undefined;
}

// `mv` removes its SOURCES and writes its destination, so the destination -- the
// last operand, or the one a `-t` names -- is not a path it takes away. What that
// leaves unread is an mv that OVERWRITES a file, which is outside both hooks'
// subject exactly as `cp` and a `>` redirect are.
function moveSources(args) {
  const destination = destinationOperand(args);
  const operands = args.filter(
    (arg, index) => isPathOperand(arg) && index !== destination,
  );
  return destination === undefined ? operands.slice(0, -1) : operands;
}

/**
 * The words a deleting command removes: a `find`'s start points and the
 * operands its `-exec` hands one of `deleting`, an `mv`'s sources, and every
 * other command's operands.
 */
export function removalTargets(command, deleting) {
  if (command.name === "find") {
    return [
      ...startPoints(command.args),
      ...execTargets(command.args, deleting),
    ];
  }
  if (command.name === "mv") return moveSources(command.args);
  return command.args.filter(isPathOperand);
}

// A bare `-` names standard input where a command takes an input CSV (`cat
// data.csv | alcove exchange - results/`). yargs gives a named positional the
// empty string for it: it re-parses the token as `--input -`, and an option
// does not take a token beginning with `-` as its value. The token is swapped
// for a placeholder no operating system lets into an argument, which yargs
// takes as an ordinary value, and swapped back once the positionals are placed.

import { UsageError } from "@alcove/core";
import type { Argv, Arguments } from "yargs";

const SEPARATOR = "--";
const BARE_DASH = "-";
const PLACEHOLDER = "\u0000stdin";

/**
 * `args` with each bare `-` before a `--` separator replaced by a placeholder
 * {@link restoreBareDashes} reverses. Tokens after the separator are left
 * alone, since yargs delivers them to a command untouched.
 */
export function protectBareDashes(args: readonly string[]): string[] {
  const separator = args.indexOf(SEPARATOR);
  const before = separator === -1 ? args : args.slice(0, separator);
  const after = separator === -1 ? [] : args.slice(separator);
  return [
    ...before.map((token) => (token === BARE_DASH ? PLACEHOLDER : token)),
    ...after,
  ];
}

// Where a command reads its input CSV: the named INPUT_FILE positional of
// `exchange` and of `verify-receipt` (whose RESULT_FILE must be a path), and
// the positional arrays the quick exchange (`_`), `invite`, `init` and
// `accept` (`args`) take.
const INPUT_KEYS: ReadonlySet<string> = new Set([
  "input",
  "input-file",
  "inputFile",
]);
const POSITIONAL_ARRAY_KEYS: ReadonlySet<string> = new Set(["_", "args"]);

function holdsPlaceholder(value: unknown): boolean {
  return (
    value === PLACEHOLDER ||
    (Array.isArray(value) && value.includes(PLACEHOLDER))
  );
}

function restoreValue(value: unknown): unknown {
  if (value === PLACEHOLDER) return BARE_DASH;
  if (Array.isArray(value)) return value.map(restoreValue);
  return value;
}

function kebabCase(key: string): string {
  return key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

// yargs types hide the option table and the group a positional is filed under.
function isOption(parser: Argv, key: string): boolean {
  const internals = parser as unknown as {
    getOptions(): { key: Record<string, unknown> };
    getGroups(): Record<string, string[]>;
    getInternalMethods(): {
      getUsageInstance(): { getPositionalGroupName(): string };
    };
  };
  const positionalGroup = internals
    .getInternalMethods()
    .getUsageInstance()
    .getPositionalGroupName();
  const positionals = internals.getGroups()[positionalGroup] ?? [];
  return key in internals.getOptions().key && !positionals.includes(key);
}

function refusal(parser: Argv, key: string): UsageError {
  const name = kebabCase(key);
  const stdin = "`-` stands for standard input, which only the input CSV reads";
  if (isOption(parser, key))
    return new UsageError(
      `${stdin}, so --${name} cannot take it. ` +
        `To pass a literal dash, write --${name}=-.`,
    );
  return new UsageError(
    `${stdin}, so ${name} cannot take it. Give a path or value instead.`,
  );
}

/**
 * Put the bare `-` back where a command reads its input CSV. A bare `-` in
 * any other argument is refused with a {@link UsageError}.
 */
export function restoreBareDashes(argv: Arguments, parser: Argv): void {
  for (const key of Object.keys(argv)) {
    const takesStdin = INPUT_KEYS.has(key) || POSITIONAL_ARRAY_KEYS.has(key);
    if (takesStdin) argv[key] = restoreValue(argv[key]);
    else if (holdsPlaceholder(argv[key])) throw refusal(parser, key);
  }
}

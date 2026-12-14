// A bare `-` names standard input where a command takes an input CSV (`cat
// data.csv | alcove exchange - results/`). yargs gives a named positional the
// empty string for it: it re-parses the token as `--input -`, and an option
// does not take a token beginning with `-` as its value. The token is swapped
// for a placeholder no operating system lets into an argument, which yargs
// takes as an ordinary value, and swapped back once the positionals are placed.

import type { Arguments } from "yargs";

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

// An option, or a positional that is not an input, reads the placeholder as it
// read a bare `-` before the swap: the empty string, and nothing in an array.
function stripValue(value: unknown): unknown {
  if (value === PLACEHOLDER) return "";
  if (Array.isArray(value)) return value.filter((item) => item !== PLACEHOLDER);
  return value;
}

function restoreValue(value: unknown): unknown {
  if (value === PLACEHOLDER) return BARE_DASH;
  if (Array.isArray(value)) return value.map(restoreValue);
  return value;
}

/**
 * Put the bare `-` back where a command reads its input CSV, and give every
 * other value that holds the placeholder what yargs made of a bare `-` there.
 */
export function restoreBareDashes(argv: Arguments): void {
  for (const key of Object.keys(argv)) {
    const takesStdin = INPUT_KEYS.has(key) || POSITIONAL_ARRAY_KEYS.has(key);
    argv[key] = takesStdin ? restoreValue(argv[key]) : stripValue(argv[key]);
  }
}

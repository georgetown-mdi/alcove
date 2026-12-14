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

function restoreValue(value: unknown): unknown {
  if (value === PLACEHOLDER) return BARE_DASH;
  if (Array.isArray(value)) return value.map(restoreValue);
  return value;
}

/** Put the bare `-` back in every value of `argv` that holds the placeholder. */
export function restoreBareDashes(argv: Arguments): void {
  for (const key of Object.keys(argv)) argv[key] = restoreValue(argv[key]);
}

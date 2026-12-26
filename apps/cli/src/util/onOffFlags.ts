// yargs reads any word but "true" given to an on/off flag as off, counts a
// count flag once whatever value it is given, and takes a word after a space as
// the next positional, so the words are read here, before yargs parses the
// command line.

import { UsageError } from "@alcove/errors/errors";

import { camelCase } from "../usageHints";

/** The part of a yargs option table that says how each option reads a value. */
export interface OnOffFlagTable {
  /** The on/off options, by the name each is declared under or an alias. */
  boolean: readonly string[];
  /** The count flags, which can be turned on and never off. */
  count?: readonly string[];
  alias: Readonly<Record<string, readonly string[]>>;
}

const ON_WORDS: readonly string[] = ["yes", "true", "1"];
const OFF_WORDS: readonly string[] = ["no", "false", "0"];
// Refused after a space as the words above are, and accepted nowhere.
const WORD_TO_WRITE_FOR: ReadonlyMap<string, string> = new Map([
  ["on", "yes"],
  ["off", "no"],
]);

function wordMeaning(word: string): boolean | undefined {
  const lower = word.toLowerCase();
  if (ON_WORDS.includes(lower)) return true;
  if (OFF_WORDS.includes(lower)) return false;
  return undefined;
}

/** Every spelling yargs takes for the options `declared` in `table`. */
function flagNames(
  declared: readonly string[],
  table: OnOffFlagTable,
): Set<string> {
  const names = new Set(declared);
  for (const [key, aliases] of Object.entries(table.alias)) {
    const group = [key, ...aliases];
    if (group.some((name) => names.has(name)))
      for (const name of group) names.add(name);
  }
  for (const name of [...names]) names.add(camelCase(name));
  return names;
}

interface OnOffFlagToken {
  /** The flag as typed, without its value: `--retain-files`, `--no-record`. */
  flag: string;
  /** The flag without `no-`, which a rewritten token names. */
  positiveFlag: string;
  /** The name the table lists it by, without dashes. */
  name: string;
  negated: boolean;
  /** A count flag's letter written more than once: `-vv`. */
  repeated: boolean;
  value: string | undefined;
}

function onOffFlagToken(
  token: string,
  names: ReadonlySet<string>,
  counts: ReadonlySet<string>,
): OnOffFlagToken | undefined {
  const match = /^(?:--([^=]+)|-([^-=])(\2*))(?:=([\s\S]*))?$/.exec(token);
  if (match === null) return undefined;
  const [, long, short, repeats, value] = match;
  const repeated = long === undefined && repeats !== "";
  if (repeated && !counts.has(short)) return undefined;
  const written = long ?? short;
  const flag = long === undefined ? `-${short}${repeats}` : `--${long}`;
  if (names.has(written))
    return {
      flag,
      positiveFlag: flag,
      name: written,
      negated: false,
      repeated,
      value,
    };
  const name = written.replace(/^no-/, "");
  return long !== undefined && name !== written && names.has(name)
    ? {
        flag,
        positiveFlag: `--${name}`,
        name,
        negated: true,
        repeated,
        value,
      }
    : undefined;
}

/** `token`, an on/off flag, with its value written as yargs reads it. */
function readOnOffFlag(token: string, parsed: OnOffFlagToken): string {
  const { flag, positiveFlag, negated, value } = parsed;
  if (value === undefined) return token;
  const meaning = wordMeaning(value);
  if (meaning === undefined)
    throw new UsageError(
      `${flag} was given ${value === "" ? "an empty value" : `"${value}", which is not yes or no`}. ` +
        `Write ${flag}=yes or ${flag}=no.`,
    );
  return `${positiveFlag}=${String(meaning !== negated)}`;
}

/** `token`, a count flag, without the value yargs would not read. */
function readCountFlag(token: string, parsed: OnOffFlagToken): string {
  const { flag, negated, repeated, value } = parsed;
  const meaning = value === undefined ? true : wordMeaning(value);
  if (negated || meaning === false)
    throw new UsageError(
      `${token} does not turn verbose logging off. ` +
        "Leave out --verbose and -v for normal logging.",
    );
  if (repeated && value !== undefined)
    throw new UsageError(
      `${flag} does not take a value. Write ${flag} on its own.`,
    );
  if (meaning === undefined)
    throw new UsageError(
      `${flag} was given ${value === "" ? "an empty value" : `"${value}"`}. ` +
        `Write ${flag} on its own, or leave it out for normal logging.`,
    );
  return flag;
}

/**
 * `args` with the value of each on/off flag in `table` written as the `true` or
 * `false` yargs reads: `--record=NO` becomes `--record=false`, and so does
 * `--no-record=yes`. A count flag turned on is written without a value. Each
 * token is rewritten where it stands, and those after a `--` separator are left
 * alone.
 *
 * Throws a {@link UsageError} for any other value, an empty one included, for a
 * count flag turned off (`--verbose=no`, `--no-verbose`) or given a value after
 * its repeated letter (`-vv=1`), and for a yes, no, `on` or `off` word standing
 * alone after a flag, which yargs would take as a file. `takesPaths` says
 * whether the command could take it as one, so that the refusal also says how
 * to name a file or folder of that name.
 */
export function readOnOffFlags(
  args: readonly string[],
  table: OnOffFlagTable,
  takesPaths: boolean,
): string[] {
  const counts = flagNames(table.count ?? [], table);
  const names = new Set([...flagNames(table.boolean, table), ...counts]);
  const separator = args.indexOf("--");
  const end = separator === -1 ? args.length : separator;
  return args.map((token, index) => {
    const parsed =
      index < end ? onOffFlagToken(token, names, counts) : undefined;
    if (parsed === undefined) return token;
    const { flag, name, value } = parsed;
    const isCount = counts.has(name);
    const read = isCount
      ? readCountFlag(token, parsed)
      : readOnOffFlag(token, parsed);
    const next = index + 1 < end ? args[index + 1] : undefined;
    if (value !== undefined || next === undefined) return read;
    const write =
      wordMeaning(next) === undefined
        ? WORD_TO_WRITE_FOR.get(next.toLowerCase())
        : next;
    if (write === undefined) return read;
    const toName = `./${next} for a file or folder named ${next}.`;
    if (isCount)
      throw new UsageError(
        `${flag} does not take "${next}" after a space. Leave it out` +
          (takesPaths ? `, or write ${toName}` : "."),
      );
    throw new UsageError(
      `${flag} does not take "${next}" after a space. Write ${flag}=${write}` +
        (takesPaths ? `, or ${toName}` : "."),
    );
  });
}

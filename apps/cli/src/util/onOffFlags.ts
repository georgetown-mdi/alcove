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
  /** The count flags, which take the same words as the on/off ones. */
  count?: readonly string[];
  /** The options that take text. */
  string?: readonly string[];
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
  negated: boolean;
  value: string | undefined;
}

function onOffFlagToken(
  token: string,
  names: ReadonlySet<string>,
): OnOffFlagToken | undefined {
  const match = /^(?:--([^=]+)|-([^-=]))(?:=([\s\S]*))?$/.exec(token);
  if (match === null) return undefined;
  const [, long, short, value] = match;
  const name = long ?? short;
  const dashes = long === undefined ? "-" : "--";
  const flag = `${dashes}${name}`;
  if (names.has(name))
    return { flag, positiveFlag: flag, negated: false, value };
  const positive = name.replace(/^no-/, "");
  return long !== undefined && positive !== name && names.has(positive)
    ? { flag, positiveFlag: `--${positive}`, negated: true, value }
    : undefined;
}

/**
 * Give the flag ending `read` its value, where it is bare: the token after it
 * is being left out, and the flag must not take the one after that.
 */
function closeBareFlag(
  read: string[],
  onOff: ReadonlySet<string>,
  strings: ReadonlySet<string>,
): void {
  const last = read.at(-1);
  if (last === undefined) return;
  const flag = onOffFlagToken(last, onOff);
  if (flag !== undefined && flag.value === undefined) {
    read[read.length - 1] = `${flag.positiveFlag}=${String(!flag.negated)}`;
    return;
  }
  const text = onOffFlagToken(last, strings);
  if (text !== undefined && !text.negated && text.value === undefined)
    read[read.length - 1] = `${last}=`;
}

/**
 * `args` with the value of each on/off flag in `table` written as the `true` or
 * `false` yargs reads: `--record=NO` becomes `--record=false`, and so does
 * `--no-record=yes`. A count flag turned on is written without a value, and one
 * turned off (`--verbose=no`, `--no-verbose`) is left out. Tokens after a `--`
 * separator are left alone.
 *
 * Throws a {@link UsageError} for any other value, an empty one included, and
 * for one of those words, `on`, or `off` standing alone after a flag, which
 * yargs would take as a file. `takesPaths` says whether the command could take
 * it as one, so that the refusal also says how to name a file or folder of that
 * name.
 */
export function readOnOffFlags(
  args: readonly string[],
  table: OnOffFlagTable,
  takesPaths: boolean,
): string[] {
  const onOff = flagNames(table.boolean, table);
  const counts = flagNames(table.count ?? [], table);
  const strings = flagNames(table.string ?? [], table);
  const names = new Set([...onOff, ...counts]);
  const separator = args.indexOf("--");
  const end = separator === -1 ? args.length : separator;
  const read: string[] = [];
  for (const [index, token] of args.entries()) {
    const parsed = index < end ? onOffFlagToken(token, names) : undefined;
    if (parsed === undefined) {
      read.push(token);
      continue;
    }
    const { flag, positiveFlag, negated, value } = parsed;
    let on = !negated;
    if (value === undefined) {
      const next = index + 1 < end ? args[index + 1] : undefined;
      if (next !== undefined) {
        const write =
          wordMeaning(next) === undefined
            ? WORD_TO_WRITE_FOR.get(next.toLowerCase())
            : next;
        if (write !== undefined)
          throw new UsageError(
            `${flag} does not take "${next}" after a space. Write ${flag}=${write}` +
              (takesPaths
                ? `, or ./${next} for a file or folder named ${next}.`
                : "."),
          );
      }
    } else {
      const meaning = wordMeaning(value);
      if (meaning === undefined)
        throw new UsageError(
          `${flag} was given ${value === "" ? "an empty value" : `"${value}", which is not yes or no`}. ` +
            `Write ${flag}=yes or ${flag}=no.`,
        );
      on = meaning !== negated;
    }
    const isCount = counts.has(positiveFlag.replace(/^--?/, ""));
    if (isCount && on) read.push(positiveFlag);
    else if (isCount) closeBareFlag(read, onOff, strings);
    else
      read.push(value === undefined ? token : `${positiveFlag}=${String(on)}`);
  }
  return read;
}

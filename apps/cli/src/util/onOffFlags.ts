// yargs reads any word but "true" given to an on/off flag as off, and takes a
// word after a space as the next positional, so the words are read here, before
// yargs parses the command line.

import { UsageError } from "@alcove/errors/errors";

import { camelCase } from "../usageHints";

/** The part of a yargs option table that says which options are on/off flags. */
export interface OnOffFlagTable {
  /** The on/off options, by the name each is declared under or an alias. */
  boolean: readonly string[];
  alias: Readonly<Record<string, readonly string[]>>;
}

const ON_WORDS: readonly string[] = ["yes", "true", "1"];
const OFF_WORDS: readonly string[] = ["no", "false", "0"];

function wordMeaning(word: string): boolean | undefined {
  const lower = word.toLowerCase();
  if (ON_WORDS.includes(lower)) return true;
  if (OFF_WORDS.includes(lower)) return false;
  return undefined;
}

/** Every spelling yargs takes for the on/off flags in `table`. */
function onOffFlagNames(table: OnOffFlagTable): Set<string> {
  const names = new Set(table.boolean);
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
 * `args` with the value of each on/off flag in `table` written as the `true` or
 * `false` yargs reads: `--record=NO` becomes `--record=false`, and so does
 * `--no-record=yes`. Tokens after a `--` separator are left alone.
 *
 * Throws a {@link UsageError} for any other value, an empty one included, and
 * for one of those words standing alone after a flag, which yargs would take as
 * a file. `takesPositionals` says whether the command could take it as one, so
 * that the refusal also says how to name a file or folder of that name.
 */
export function readOnOffFlags(
  args: readonly string[],
  table: OnOffFlagTable,
  takesPositionals: boolean,
): string[] {
  const names = onOffFlagNames(table);
  const separator = args.indexOf("--");
  const end = separator === -1 ? args.length : separator;
  return args.map((token, index) => {
    if (index >= end) return token;
    const parsed = onOffFlagToken(token, names);
    if (parsed === undefined) return token;
    const { flag, positiveFlag, negated, value } = parsed;
    if (value === undefined) {
      const next = index + 1 < end ? args[index + 1] : undefined;
      if (next !== undefined && wordMeaning(next) !== undefined)
        throw new UsageError(
          `${flag} does not take "${next}" after a space. Write ${flag}=${next}` +
            (takesPositionals
              ? `, or ./${next} for a file or folder named ${next}.`
              : "."),
        );
      return token;
    }
    const meaning = wordMeaning(value);
    if (meaning === undefined)
      throw new UsageError(
        `${flag} was given ${value === "" ? "an empty value" : `"${value}", which is not yes or no`}. ` +
          `Write ${flag}=yes or ${flag}=no.`,
      );
    return `${positiveFlag}=${String(meaning !== negated)}`;
  });
}

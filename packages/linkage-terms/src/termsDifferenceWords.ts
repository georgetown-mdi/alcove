// The words for one difference between two parties' linkage terms, read from the
// side of the party they are shown to. The command line, the web app and the
// console take them from here, so both parties read the same form: "you ...,
// and your partner ...".

import {
  compatibilityMessage,
  quoteTermsValue,
} from "./compatibilityMessage.ts";
import type { Algorithm } from "./algorithm.ts";
import type { CompatibilityMessageFragment } from "./compatibilityMessage.ts";
import type { LinkageStrategy, Output } from "./linkageTermsSchema.ts";

/**
 * How a setting both parties state is written: by its name (`names`), by its
 * name and the value a configuration file states (`names-and-values`), or the
 * same of a quick exchange, whose party may have left the setting at its default
 * and so chose nothing (`quick-exchange`).
 */
export type TermsWording = "names" | "names-and-values" | "quick-exchange";

/** Each linkage strategy's name in running text. */
export const LINKAGE_STRATEGY_WORDS: Readonly<
  Record<LinkageStrategy, CompatibilityMessageFragment>
> = {
  cascade: compatibilityMessage`one key at a time`,
  "single-pass": compatibilityMessage`all keys at once`,
};

const LINKAGE_STRATEGY_VALUES: Readonly<
  Record<LinkageStrategy, CompatibilityMessageFragment>
> = {
  cascade: compatibilityMessage`cascade`,
  "single-pass": compatibilityMessage`single-pass`,
};

const ALGORITHM_WORDS: Readonly<
  Record<Algorithm, CompatibilityMessageFragment>
> = {
  psi: compatibilityMessage`to reveal the matched identifiers`,
  "psi-c": compatibilityMessage`count only`,
};

const ALGORITHM_VALUES: Readonly<
  Record<Algorithm, CompatibilityMessageFragment>
> = {
  psi: compatibilityMessage`psi`,
  "psi-c": compatibilityMessage`psi-c`,
};

/** `value` by its name, or quoted where it is none the schema knows, since a
 * caller's terms need not be schema-parsed. */
function settingText<Value extends string>(
  value: Value,
  words: Readonly<Record<Value, CompatibilityMessageFragment>>,
  values: Readonly<Record<Value, CompatibilityMessageFragment>>,
  wording: TermsWording,
): CompatibilityMessageFragment {
  if (!Object.hasOwn(words, value)) return quoteTermsValue(value);
  return wording === "names"
    ? words[value]
    : compatibilityMessage`${words[value]} (${values[value]})`;
}

/** That the two parties' linkage strategies differ. */
export function linkageStrategyDifference(
  own: LinkageStrategy,
  partner: LinkageStrategy,
  wording: TermsWording,
): CompatibilityMessageFragment {
  const [ownText, partnerText] = [own, partner].map((strategy) =>
    settingText(
      strategy,
      LINKAGE_STRATEGY_WORDS,
      LINKAGE_STRATEGY_VALUES,
      wording,
    ),
  ) as [CompatibilityMessageFragment, CompatibilityMessageFragment];
  return wording === "quick-exchange"
    ? compatibilityMessage`your run uses ${ownText}, and your partner's uses ${partnerText}`
    : compatibilityMessage`you chose ${ownText}, and your partner chose ${partnerText}`;
}

/** That the two parties' matching methods differ. */
export function algorithmDifference(
  own: Algorithm,
  partner: Algorithm,
  wording: TermsWording,
): CompatibilityMessageFragment {
  const [ownText, partnerText] = [own, partner].map((algorithm) =>
    settingText(algorithm, ALGORITHM_WORDS, ALGORITHM_VALUES, wording),
  ) as [CompatibilityMessageFragment, CompatibilityMessageFragment];
  return compatibilityMessage`you chose ${ownText}, and your partner chose ${partnerText}`;
}

/** Each way the two parties' terms differ on who receives the results. */
export function resultsDifferences(
  own: Output,
  partner: Output,
): CompatibilityMessageFragment[] {
  const differences: CompatibilityMessageFragment[] = [];
  if (own.shareWithPartner !== partner.expectsOutput)
    differences.push(
      own.shareWithPartner
        ? compatibilityMessage`you give your partner the results, and your partner does not expect them`
        : compatibilityMessage`you do not give your partner the results, and your partner expects them`,
    );
  if (own.expectsOutput !== partner.shareWithPartner)
    differences.push(
      own.expectsOutput
        ? compatibilityMessage`you expect the results, and your partner does not give them to you`
        : compatibilityMessage`you do not expect the results, and your partner gives them to you`,
    );
  return differences;
}

/** The columns one direction's two lists do not share: `added` are sent and not
 * expected, `removed` expected and not sent. */
interface UnsharedColumns {
  readonly added: ReadonlyArray<string>;
  readonly removed: ReadonlyArray<string>;
}

/**
 * The columns the two parties' terms differ on in one direction: `sent` is what
 * this party sends, `received` what its partner does. Only the columns that
 * differ are named.
 */
export function columnsDifference(
  direction: "sent" | "received",
  { added, removed }: UnsharedColumns,
): CompatibilityMessageFragment {
  const clause = (
    names: ReadonlyArray<string>,
    says: (
      columns: CompatibilityMessageFragment,
      them: CompatibilityMessageFragment,
    ) => CompatibilityMessageFragment,
  ): CompatibilityMessageFragment[] => {
    if (names.length === 0) return [];
    const list = names
      .map((name) => quoteTermsValue(name))
      .reduce((listed, name) => compatibilityMessage`${listed}, ${name}`);
    return [
      names.length === 1
        ? says(
            compatibilityMessage`the column ${list}`,
            compatibilityMessage`it`,
          )
        : says(
            compatibilityMessage`the columns ${list}`,
            compatibilityMessage`them`,
          ),
    ];
  };
  const clauses =
    direction === "sent"
      ? [
          ...clause(
            removed,
            (columns, them) =>
              compatibilityMessage`you do not send ${columns}, and your partner expects ${them}`,
          ),
          ...clause(
            added,
            (columns, them) =>
              compatibilityMessage`you send ${columns}, and your partner does not expect ${them}`,
          ),
        ]
      : [
          ...clause(
            removed,
            (columns, them) =>
              compatibilityMessage`you expect ${columns}, and your partner does not send ${them}`,
          ),
          ...clause(
            added,
            (columns, them) =>
              compatibilityMessage`you do not expect ${columns}, and your partner sends ${them}`,
          ),
        ];
  const [first, second] = clauses;
  // Two lists of the same names can differ still, in how often one is listed.
  if (first === undefined)
    return compatibilityMessage`you and your partner list the same columns differently`;
  return second === undefined
    ? first
    : compatibilityMessage`${first}; ${second}`;
}

/** `difference`, one party's words for a difference, as a sentence. */
export function termsDifferenceSentence(difference: string): string {
  const sentence = difference.charAt(0).toUpperCase() + difference.slice(1);
  return sentence === "" || sentence.endsWith(".") ? sentence : `${sentence}.`;
}

/** `differences`, each a sentence, one after another. */
export function termsDifferenceSentences(
  differences: ReadonlyArray<string>,
): string {
  return differences.map(termsDifferenceSentence).join(" ");
}

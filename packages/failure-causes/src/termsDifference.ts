// What every app says of two parties whose linkage terms differ. A run
// compares the two parties' terms and holds no record of what they last agreed
// on, so no sentence here says which party changed them.

/** That the terms differ, without closing punctuation: a title, or the opening
 * of a sentence naming the terms. */
export const TERMS_DIFFER = "Your partner's linkage terms and yours differ";

const STOPPED_UNSENT =
  "exchange stopped before any linkage key or payload was sent.";

/** What happened to a run the difference stopped, whichever party refused. */
export const TERMS_DIFFER_STOPPED = `${TERMS_DIFFER}, so the ${STOPPED_UNSENT}`;

/** {@link TERMS_DIFFER_STOPPED} beneath a title that says the terms differ. */
export const STOPPED_BEFORE_SENDING = `The ${STOPPED_UNSENT}`;

/** What the two parties do about it, the same for both. Each app follows it
 * with its own way to do each part. */
export const TERMS_DIFFER_PLAN =
  "One of you applies the other's terms, or you both agree on new ones, " +
  "then you both run the exchange again.";

/** The quick exchange's step for a linkage strategy that differs. */
const QUICK_EXCHANGE_STRATEGY_STEP =
  "Agree with your partner on one strategy, and both give the same --linkage-strategy.";

/** The quick exchange's step for a difference that is neither the strategy nor
 * a contact column only one file has. */
const QUICK_EXCHANGE_OTHER_STEP =
  `${TERMS_DIFFER_PLAN} A quick exchange takes its terms from each party's ` +
  "input file. If you run different versions of Alcove, update both. Or agree " +
  "on the terms through an invitation (alcove invite, then alcove accept).";

/** The quick exchange's step where a run cannot tell what differs. */
export const QUICK_EXCHANGE_UNKNOWN_DIFFERENCE_STEP =
  `${TERMS_DIFFER_PLAN} A quick exchange takes its terms from each party's ` +
  "input file and --linkage-strategy, so you both give the same " +
  "--linkage-strategy. A phone, email, street number, ZIP, state, or county " +
  "column in only one of the two files makes the terms differ: the party " +
  "whose file has it removes that column. If you run different versions of " +
  "Alcove, update both. Or agree on the terms through an invitation (alcove " +
  "invite, then alcove accept).";

const QUICK_EXCHANGE_RUN_AGAIN = "Then you both run the exchange again.";

/** How each line on a contact column begins. */
const ALCOVE_FOUND = "Alcove found ";

/** What differs in a quick exchange's terms, as its step reads it. */
export interface QuickExchangeDifference {
  strategy: boolean;
  /** The contact columns only this party's file has: what each holds, and its
   * header, ready to show. */
  ownColumns: ReadonlyArray<{ label: string; header: string }>;
  /** What each contact column Alcove found in the partner's file alone holds. */
  partnerColumns: ReadonlyArray<string>;
  /** Whether anything else differs. */
  other: boolean;
}

function inWords(
  items: ReadonlyArray<string>,
  conjunction: "and" | "or",
): string {
  if (items.length <= 2) return items.join(` ${conjunction} `);
  return `${items.slice(0, -1).join(", ")}, ${conjunction} ${items.at(-1)}`;
}

const withArticle = (label: string): string =>
  `${/^[aeiou]/.test(label) ? "an" : "a"} ${label}`;

/**
 * What a party to a quick exchange whose terms differ does next, a line for
 * each difference. A file's column is to be removed, never renamed: a quick
 * exchange sends its partner a column it does not know.
 */
export function quickExchangeStep({
  strategy,
  ownColumns,
  partnerColumns,
  other,
}: QuickExchangeDifference): string {
  const [onePartner, oneOwn] = [partnerColumns, ownColumns].map(
    ({ length }) => length === 1,
  );
  return [
    ...(strategy ? [QUICK_EXCHANGE_STRATEGY_STEP] : []),
    ...(ownColumns.length === 0
      ? []
      : [
          `${ALCOVE_FOUND}no ` +
            inWords([...new Set(ownColumns.map(({ label }) => label))], "or") +
            " column in your partner's file. Remove the " +
            `${oneOwn ? "column" : "columns"} ` +
            inWords(
              ownColumns.map(({ header }) => `"${header}"`),
              "and",
            ) +
            " from your file.",
        ]),
    ...(partnerColumns.length === 0
      ? []
      : [
          ALCOVE_FOUND +
            (onePartner
              ? `${withArticle(partnerColumns[0]!)} column`
              : `${inWords(partnerColumns, "and")} columns`) +
            " in your partner's file and none in yours. Ask your partner to " +
            `remove ${onePartner ? "it" : "them"} from their file.`,
        ]),
    other ? QUICK_EXCHANGE_OTHER_STEP : QUICK_EXCHANGE_RUN_AGAIN,
  ].join("\n");
}

/** A line of {@link quickExchangeStep}, by what it is about. */
export interface QuickExchangeStepLine {
  kind: "strategy" | "columns" | "other" | "run-again";
  text: string;
}

function lineKind(line: string): QuickExchangeStepLine["kind"] | undefined {
  if (line.startsWith(ALCOVE_FOUND)) return "columns";
  switch (line) {
    case QUICK_EXCHANGE_STRATEGY_STEP:
      return "strategy";
    case QUICK_EXCHANGE_OTHER_STEP:
      return "other";
    case QUICK_EXCHANGE_RUN_AGAIN:
      return "run-again";
    default:
      return undefined;
  }
}

/**
 * The lines of `step`, the command line's step for a quick exchange whose terms
 * differ, for an app that states its own controls in place of the command
 * line's. Undefined where a line is none {@link quickExchangeStep} writes, as
 * from another version of Alcove.
 */
export function quickExchangeStepLines(
  step: string,
): ReadonlyArray<QuickExchangeStepLine> | undefined {
  const lines: QuickExchangeStepLine[] = [];
  for (const text of step.split("\n")) {
    const kind = lineKind(text);
    if (kind === undefined) return undefined;
    lines.push({ kind, text });
  }
  return lines;
}

/**
 * The parts of a party's own `standardization` block no run can use, or that a
 * run would take and give every record no value or the same one. Apart from the
 * block's schema, which takes them, so that a saved web exchange already
 * holding one still opens. Linkage terms are not read here: a step both parties
 * agreed on keeps the answer it has.
 */

import { snakeizeKeyForDisplay } from "@alcove/document-schema/camelizeKeys";
import { patternConformsToDialect } from "@alcove/linkage-terms/linearRegex";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type {
  Standardization,
  StandardizationStep,
} from "@alcove/linkage-terms/standardizationSchema";

import {
  parseDateInputDropsEveryRecord,
  standardizationTermsProblems,
  substringWindowDropsEveryValue,
} from "./linkageSatisfiability.ts";
import { compileSteps, dateFormatComponents } from "./standardization.ts";
import { descriptorFor } from "./standardizationStepParams.ts";

/** One unusable part: its path in the block, and what is wrong and the form
 * it takes. */
export interface UnusableStandardizationPart {
  path: Array<string | number>;
  message: string;
}

// A run of two or more of one date letter that is no token: the tokenizer reads
// `YYY-MM-DDD` as YY, a literal Y, MM, DD, and a literal D, which no date holds.
const DATE_LETTER_RUN = /YY+|MM+|DD+/g;
const DATE_TOKENS: ReadonlySet<string> = new Set(["YYYY", "YY", "MM", "DD"]);

function dateFormatRefusals(step: StandardizationStep): string[] {
  const input = step.params?.inputFormat;
  const output = step.params?.outputFormat;
  const messages: string[] = [];
  if (
    parseDateInputDropsEveryRecord(step.params) ||
    (typeof input === "string" &&
      (input.match(DATE_LETTER_RUN) ?? []).some((run) => !DATE_TOKENS.has(run)))
  )
    messages.push(
      "the input_format of this parse_date step matches no date. Write the " +
        "year as YYYY or YY, the month as MM and the day as DD, for example " +
        "YYYY-MM-DD.",
    );
  if (
    typeof output === "string" &&
    dateFormatComponents(output, "output").size === 0
  )
    messages.push(
      "the output_format of this parse_date step holds no part of the date, " +
        "so every date would become the same value. Write it with YYYY, MM " +
        "and DD, for example YYYYMMDD.",
    );
  return messages;
}

function unknownParamsRefusal(step: StandardizationStep): string | undefined {
  const known = Object.keys(descriptorFor(step.function)?.params.shape ?? {});
  const unknown = Object.keys(step.params ?? {}).filter(
    (name) => !known.includes(name),
  );
  if (unknown.length === 0) return undefined;
  const list = (names: string[]) => names.map(snakeizeKeyForDisplay).join(", ");
  return (
    `the ${step.function} step has no setting named ${list(unknown)}. ` +
    (known.length === 0
      ? "Remove it: this step takes no settings."
      : `Correct the name, or remove it; the step takes ${list(known)}.`)
  );
}

function compileRefusal(step: StandardizationStep): string | undefined {
  try {
    compileSteps([step]);
    return undefined;
  } catch (err) {
    const pattern = step.params?.pattern ?? step.params?.delimiter;
    if (typeof pattern === "string" && !patternConformsToDialect(pattern))
      return (
        `the pattern of this ${step.function} step is not a regular ` +
        "expression Alcove can run. Correct it, in RE2 syntax, which has no " +
        "lookahead, lookbehind or backreferences."
      );
    if (step.function === "phonetic")
      return (
        "the algorithm of this phonetic step is not one Alcove has. Set it " +
        "to soundex, or leave it out."
      );
    return `this step cannot run: ${err instanceof Error ? err.message : String(err)}.`;
  }
}

function substringRefusal({ params }: StandardizationStep): string {
  const remedies = [
    ...(params?.start
      ? []
      : [
          "Set start to a whole number other than 0: 1 is the first " +
            "character, -1 the last.",
        ]),
    ...(params?.length ? [] : ["Set length to 1 or more."]),
  ];
  return (
    "this substring step reads nothing from any value. " +
    (remedies.join(" ") ||
      "Its start and length read nothing together. Set length to 1 or more.")
  );
}

function stepRefusals(step: StandardizationStep): string[] {
  const messages =
    step.function === "parse_date" ? dateFormatRefusals(step) : [];
  const unknownParams = unknownParamsRefusal(step);
  if (unknownParams !== undefined) messages.push(unknownParams);
  if (
    step.function === "substring" &&
    substringWindowDropsEveryValue(step.params)
  )
    messages.push(substringRefusal(step));
  if (messages.length > 0) return messages;
  const uncompiled = compileRefusal(step);
  return uncompiled === undefined ? [] : [uncompiled];
}

/**
 * The parts of `standardization` no run under `terms` can use, in document
 * order: an output naming no linkage field, an unknown function, a setting the
 * function does not take, a step the run cannot build, a `parse_date` format
 * that reads or writes no date, and a `substring` that reads nothing from any
 * value.
 */
export function unusableStandardizationParts(
  standardization: Standardization,
  terms: Pick<LinkageTerms, "linkageFields">,
): UnusableStandardizationPart[] {
  const named = standardizationTermsProblems(standardization, terms);
  return standardization.flatMap(({ steps = [] }, index) => [
    ...named
      .filter(({ path }) => path[0] === index)
      .map(({ path, message }) => ({
        path,
        message:
          `${message}. ` +
          (path.at(-1) === "output"
            ? "Set output to the name of a field in linkage_terms.linkage_fields."
            : "Correct the function's name, or remove the step."),
      })),
    ...steps.flatMap((step, stepIndex) =>
      descriptorFor(step.function) === undefined
        ? []
        : stepRefusals(step).map((message) => ({
            path: [index, "steps", stepIndex, "params"],
            message,
          })),
    ),
  ]);
}

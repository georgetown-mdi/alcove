/**
 * The steps no run can use, or that a run would take and give every record no
 * value or the same one: in a party's own `standardization` block
 * ({@link unusableStandardizationParts}), and in the linkage terms of a new
 * invitation ({@link unusableTransformSteps}). Apart from the schemas, which
 * take them, so that a saved web exchange and terms two parties already run on
 * still open.
 */

import { snakeizeKeyForDisplay } from "@alcove/document-schema/camelizeKeys";
import { UsageError } from "@alcove/errors/errors";
import { patternConformsToDialect } from "@alcove/linkage-terms/linearRegex";
import { keyNameForMessage } from "@alcove/untrusted-text/describeDecodeError";
import { clipToRenderedCost } from "@alcove/untrusted-text/sanitizeForDisplay";
import { redactPrivateKeyMaterial } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type {
  Standardization,
  StandardizationStep,
} from "@alcove/linkage-terms/standardizationSchema";

import {
  assertTransformsCompile,
  parseDateInputDropsEveryRecord,
  standardizationTermsProblems,
  substringWindowDropsEveryValue,
  transformRefusalIn,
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

/** What makes a step unusable, apart from a step that cannot be built. */
type StepFault = "inputFormat" | "outputFormat" | "unknownParams" | "window";

function unknownParams(step: StandardizationStep): string[] {
  const known = descriptorFor(step.function)?.params.shape ?? {};
  return Object.keys(step.params ?? {}).filter(
    (name) => !Object.hasOwn(known, name),
  );
}

function stepFaults(step: StandardizationStep): StepFault[] {
  const input = step.params?.inputFormat;
  const output = step.params?.outputFormat;
  const parsesDate = step.function === "parse_date";
  const faults: Array<[StepFault, boolean]> = [
    [
      "inputFormat",
      parsesDate &&
        (parseDateInputDropsEveryRecord(step.params) ||
          (typeof input === "string" &&
            (input.match(DATE_LETTER_RUN) ?? []).some(
              (run) => !DATE_TOKENS.has(run),
            ))),
    ],
    [
      "outputFormat",
      parsesDate &&
        typeof output === "string" &&
        dateFormatComponents(output, "output").size === 0,
    ],
    ["unknownParams", unknownParams(step).length > 0],
    [
      "window",
      step.function === "substring" &&
        substringWindowDropsEveryValue(step.params),
    ],
  ];
  return faults.flatMap(([fault, found]) => (found ? [fault] : []));
}

const INPUT_FORMAT_REFUSAL =
  "the input_format of this parse_date step matches no date. Write the " +
  "year as YYYY or YY, the month as MM and the day as DD, for example " +
  "YYYY-MM-DD.";

const OUTPUT_FORMAT_REFUSAL =
  "the output_format of this parse_date step holds no part of the date, " +
  "so every date would become the same value. Write it with YYYY, MM " +
  "and DD, for example YYYYMMDD.";

function unknownParamsRefusal(step: StandardizationStep): string {
  const known = Object.keys(descriptorFor(step.function)?.params.shape ?? {});
  const list = (names: string[]) => names.map(snakeizeKeyForDisplay).join(", ");
  return (
    `the ${step.function} step has no setting named ` +
    `${list(unknownParams(step))}. ` +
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
        "lookahead, lookbehind or backreferences, and without deeply nested " +
        "groups or very large repeat counts."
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

const FAULT_REFUSALS: Record<StepFault, (step: StandardizationStep) => string> =
  {
    inputFormat: () => INPUT_FORMAT_REFUSAL,
    outputFormat: () => OUTPUT_FORMAT_REFUSAL,
    unknownParams: unknownParamsRefusal,
    window: substringRefusal,
  };

function stepRefusals(step: StandardizationStep): string[] {
  const messages = stepFaults(step).map((fault) => FAULT_REFUSALS[fault](step));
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

/** One transform step fault of the linkage terms. */
export interface UnusableTransformStep {
  /** The fault in words, with the position of its linkage key. */
  name: string;
  /** A setting the step's function does not take, which a run ignores. */
  ignoredSetting?: true;
}

// Arbitrary working values, so a refusal's list leaves room for its next step
// within one displayed message.
const MAX_NAMED_PARAMS = 3;
const MAX_NAMED_PARAM_DISPLAY_COST = 40;

/** `names` for a refusal, the first few and then their number. */
function spelledParams(names: string[]): string {
  const more = names.length - MAX_NAMED_PARAMS;
  return (
    names
      .slice(0, MAX_NAMED_PARAMS)
      .map((name) =>
        clipToRenderedCost(
          // A leading capital is shown as loaded, so a miscased `Length` can
          // be found in the file.
          /^[A-Z]/.test(name)
            ? redactPrivateKeyMaterial(keyNameForMessage(name))
            : snakeizeKeyForDisplay(name),
          MAX_NAMED_PARAM_DISPLAY_COST,
        ),
      )
      .join(", ") + (more > 0 ? `, and ${more} more` : "")
  );
}

/** `terms` without the transform step settings their functions do not take. */
export function withoutIgnoredTransformSettings(
  terms: LinkageTerms,
): LinkageTerms {
  const linkageKeys = terms.linkageKeys.map((key) => ({
    ...key,
    elements: key.elements.map((element) => {
      if (element.transform === undefined) return element;
      const transform = element.transform.map((step) => {
        const ignored =
          descriptorFor(step.function) === undefined ? [] : unknownParams(step);
        if (ignored.length === 0) return step;
        const params = Object.fromEntries(
          Object.entries(step.params ?? {}).filter(
            ([name]) => !ignored.includes(name),
          ),
        );
        return Object.keys(params).length > 0
          ? { ...step, params }
          : { function: step.function };
      });
      return { ...element, transform };
    }),
  }));
  return { ...terms, linkageKeys };
}

const FAULT_NAMES: Record<StepFault, string> = {
  inputFormat: "the input date format",
  outputFormat: "the output date format",
  unknownParams: "a setting Alcove does not have",
  window: "the start and length of the text to keep",
};

/**
 * The transform steps of `terms` no run can use, by the rules
 * {@link unusableStandardizationParts} applies to a standardization step, each
 * named in words with the position of its linkage key. A name holds no text of
 * the terms, unless `nameIgnoredSettings` adds the names of the settings a
 * function does not take; pass it only over the operator's own terms.
 * Empty where compiling the steps ran past its time budget, which the
 * acceptance refuses itself ({@link assertTransformsCompile}).
 */
export function unusableTransformSteps(
  terms: LinkageTerms,
  { nameIgnoredSettings = false }: { nameIgnoredSettings?: boolean } = {},
): UnusableTransformStep[] {
  const named = terms.linkageKeys.flatMap(({ elements }, index) =>
    elements
      .flatMap(({ transform = [] }) => transform)
      .filter((step) => descriptorFor(step.function) !== undefined)
      .flatMap((step) =>
        stepFaults(step).map((fault): UnusableTransformStep => {
          const ignored = fault === "unknownParams";
          const spelled =
            ignored && nameIgnoredSettings
              ? ` (${spelledParams(unknownParams(step))})`
              : "";
          return {
            name:
              `${FAULT_NAMES[fault]}${spelled} in a transform step of ` +
              `linkage key ${index + 1}`,
            ...(ignored && { ignoredSetting: true }),
          };
        }),
      ),
  );
  if (named.length > 0)
    return [...new Map(named.map((step) => [step.name, step])).values()];
  try {
    assertTransformsCompile(terms);
    return [];
  } catch (error) {
    switch (transformRefusalIn(error)?.reason) {
      case "uncompilable-step":
        return [
          {
            name: "a transform step of its linkage keys that Alcove cannot run",
          },
        ];
      case "too-many-steps":
        return [{ name: "more transform steps than an exchange can run" }];
      default:
        if (error instanceof UsageError) return [];
        throw error;
    }
  }
}

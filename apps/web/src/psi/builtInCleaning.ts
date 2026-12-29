/**
 * Whether a field's cleaning is the one Alcove fills in for it: its steps, its
 * shared-value limit and its last-name rule, whatever column it reads. No React.
 */

import {
  CanonicalEncodingError,
  canonicalString,
} from "@alcove/document-schema/canonical";
import { fieldSourceColumnTypes } from "@alcove/standardization/standardization";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { getDefaultStandardization } from "@alcove/standardization/builtInStandardization";

import type { LinkageField } from "@alcove/linkage-terms/linkageTermsSchema";
import type { SemanticType } from "@alcove/linkage-terms/semanticType";
import type { StandardizationTransformation } from "@alcove/linkage-terms/standardizationSchema";

/** The part of a transformation that is the field's cleaning rather than its
 * binding. */
type Cleaning = Pick<
  StandardizationTransformation,
  "steps" | "maxPeoplePerValue" | "nullIfLastName"
>;

/** What the built-in cleaning of a field depends on beside its type. */
interface BuiltInCleaningSource {
  /** The type of the column the field reads. Where it is not known, the
   * cleaning for any column type the field can be read from is accepted. */
  columnType?: SemanticType;
  /** The layout a date of birth is parsed with; `MM/DD/YYYY` when absent. */
  dateInputFormat?: string;
}

/** Which parts of a field's cleaning are the built-in ones for its type. */
export interface BuiltInCleaningMatch {
  steps: boolean;
  maxPeoplePerValue: boolean;
  nullIfLastName: boolean;
}

/** The cleaning filled in for a field of `type` read from a column of
 * `columnType`. */
function builtInCleaning(
  type: LinkageField["type"],
  columnType: SemanticType,
  dateInputFormat: string | undefined,
): Cleaning {
  const metadata = [
    {
      name: columnType,
      type: columnType,
      role: "linkage" as const,
      isPayload: false,
    },
  ];
  const terms = {
    ...getDefaultLinkageTerms("", metadata),
    linkageFields: [{ name: type, type }],
  };
  return (
    getDefaultStandardization(metadata, terms, { dateInputFormat }).at(0) ?? {}
  );
}

/** Whether two cleaning settings are the same. A value the canonical encoding
 * refuses matches nothing. */
function sameSetting(value: unknown, builtIn: unknown): boolean {
  try {
    return canonicalString(value) === canonicalString(builtIn);
  } catch (error) {
    if (error instanceof CanonicalEncodingError) return false;
    throw error;
  }
}

/** What of `cleaning` is built in for a field of `type`. Where the field can be
 * read from several column types, the source whose steps match is the one
 * compared. */
export function builtInCleaningMatch(
  type: LinkageField["type"],
  cleaning: Cleaning,
  { columnType, dateInputFormat }: BuiltInCleaningSource = {},
): BuiltInCleaningMatch {
  const sources = fieldSourceColumnTypes(type);
  const compared =
    columnType !== undefined && sources.includes(columnType)
      ? [columnType]
      : sources;
  const matches = compared.map((source) => {
    const builtIn = builtInCleaning(type, source, dateInputFormat);
    return {
      steps: sameSetting(cleaning.steps ?? [], builtIn.steps ?? []),
      maxPeoplePerValue:
        cleaning.maxPeoplePerValue === builtIn.maxPeoplePerValue,
      nullIfLastName: sameSetting(
        cleaning.nullIfLastName ?? null,
        builtIn.nullIfLastName ?? null,
      ),
    };
  });
  return matches.find(({ steps }) => steps) ?? matches[0];
}

/** Whether every part of a field's cleaning is the built-in one. */
export function isBuiltInCleaning(match: BuiltInCleaningMatch): boolean {
  return match.steps && match.maxPeoplePerValue && match.nullIfLastName;
}

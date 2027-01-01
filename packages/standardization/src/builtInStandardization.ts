import {
  cleanedTitles,
  DEFAULT_DATE_INPUT_FORMAT,
  resolveFieldColumns,
} from "./standardization.ts";

import type {
  NullIfLastName,
  Standardization,
  StandardizationStep,
} from "@alcove/linkage-terms/standardizationSchema";
import type { ColumnMetadata } from "@alcove/linkage-terms/metadata";
import type {
  LinkageField,
  LinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";
import {
  frozenLookupTable,
  frozenLookupTableEntry,
} from "@alcove/linkage-terms/frozenLookupTable";
import { SSN4_STEPS, SSN_MAX_PEOPLE_PER_VALUE, SSN_STEPS } from "./ssnSteps.ts";
import { SECONDARY_UNIT_DESIGNATORS } from "./secondaryUnitDesignators.ts";

// --- Step arrays -------------------------------------------------------------

// Shared pipeline for first and last names, before their screens. Produces
// uppercase letters and spaces only, with affixes (Dr., Jr., etc.) removed,
// matching the `allowedCharacters: "A-Z "` constraint on the default linkage
// fields.
const NAME_STEPS: StandardizationStep[] = [
  { function: "trim_whitespace" },
  // The three steps before remove_non_ascii turn non-ASCII characters into
  // ASCII ones it would otherwise delete: Unicode whitespace becomes a space,
  // an accented or stroked letter its base letter (e-acute -> e, L-stroke ->
  // L, sharp s -> ss), and a typographic apostrophe or dash a word break, so
  // O'Brien -> O BRIEN and Mary-Jane -> MARY JANE in either spelling.
  { function: "squash_spaces" },
  { function: "remove_accents" },
  { function: "replace_separators_with_spaces" },
  { function: "remove_non_ascii" },
  { function: "to_upper_case" },
  { function: "remove_affixes" },
  { function: "remove_punctuation" },
  { function: "squash_spaces" },
  { function: "trim_whitespace" },
  // Null out values that are empty after cleaning.
  { function: "filter_regex", params: { pattern: "[A-Z]" } },
  // remove_affixes keeps a value that is only a title, so drop every title
  // word, none of which is a name alone, as the SSN pipelines drop their
  // placeholders.
  { function: "null_if", params: { values: [...cleanedTitles] } },
];

// Whole cleaned values only: a name containing one of them beside another
// word, or inside a longer word, is kept.
const NAME_PLACEHOLDERS: readonly string[] = [
  "UNKNOWN",
  "UNK",
  "GIRL",
  "TWIN",
  "FEMALE",
  "TRAUMA",
  "REFUSED",
  "ANONYMOUS",
  "NONE",
  "TEST",
];

// BABY, BOY and MALE are Census surnames, so only the first-name list drops
// them.
const FIRST_NAME_PLACEHOLDER_STEP: StandardizationStep = {
  function: "null_if",
  params: {
    values: [
      ...NAME_PLACEHOLDERS,
      "BABY",
      "BOY",
      "MALE",
      "BABY BOY",
      "BABY GIRL",
      "BB",
      "BG",
      "FNU",
      "UNKNOWN MALE",
      "UNKNOWN FEMALE",
      "TWIN A",
      "TWIN B",
    ],
  },
};

const LAST_NAME_PLACEHOLDER_STEP: StandardizationStep = {
  function: "null_if",
  params: { values: [...NAME_PLACEHOLDERS] },
};

// A one-letter first name is kept: the built-in keys beside a full SSN match
// on the first initial alone, and the keys on the full first name drop it
// themselves (builtInLinkageTerms.ts).
const FIRST_NAME_STEPS: StandardizationStep[] = [
  ...NAME_STEPS,
  FIRST_NAME_PLACEHOLDER_STEP,
];

const LAST_NAME_STEPS: StandardizationStep[] = [
  ...NAME_STEPS,
  // Every one-character value is a letter here, so this drops an initial.
  { function: "filter_regex", params: { pattern: "^.{2,}$" } },
  LAST_NAME_PLACEHOLDER_STEP,
];

/**
 * The parsing steps of the default `date_of_birth` pipeline for one input
 * format. Date-format inference ({@link inferDateFormat}) tests each candidate
 * with these steps alone, so the format inferred for a column does not depend
 * on the screens that follow.
 */
export function dateOfBirthParseSteps(
  inputFormat: string,
): StandardizationStep[] {
  return [
    { function: "trim_whitespace" },
    { function: "remove_non_ascii" },
    // A spreadsheet that saves the value as a number drops the leading zero.
    ...(inputFormat === "MMDDYYYY"
      ? [{ function: "pad_left", params: { length: 8 } }]
      : []),
    {
      function: "parse_date",
      params: { inputFormat, outputFormat: "YYYYMMDD" },
    },
  ];
}

// Drop a year before 1900. A future date is kept: cleaning reads no clock, so
// two parties could not agree on which day is today.
const DATE_OF_BIRTH_SCREEN_STEPS: StandardizationStep[] = [
  { function: "filter_regex", params: { pattern: "^(?:19|[2-9])" } },
  { function: "null_if", params: { values: ["19000101", "19010101"] } },
];

/** The default `date_of_birth` pipeline for one input format: parse, then screen. */
export function dateOfBirthSteps(inputFormat: string): StandardizationStep[] {
  return [...dateOfBirthParseSteps(inputFormat), ...DATE_OF_BIRTH_SCREEN_STEPS];
}

// US 10-digit phone (digits only). A leading US country code (+1 or 1) on an
// 11-digit number is stripped before validation.
const PHONE_NUMBER_STEPS: StandardizationStep[] = [
  { function: "trim_whitespace" },
  { function: "remove_non_ascii" },
  { function: "replace_regex", params: { pattern: "[^0-9]", replacement: "" } },
  {
    function: "replace_regex",
    params: { pattern: "^1(\\d{10})$", replacement: "$1" },
  },
  { function: "filter_regex", params: { pattern: "^\\d{10}$" } },
  // A run of seven or more 9s or 0s is filler such as 999-999-9999.
  {
    function: "replace_regex",
    params: { pattern: "^\\d*(?:9{7}|0{7})\\d*$", replacement: "" },
  },
  { function: "null_if", params: { value: "" } },
];

// An ID's letters and digits in uppercase, so AB-12 34 and ab1234 agree. Leading
// zeros are kept: an ID's width can be part of it. A fixed format one ID has is
// the operator's own step.
const COMMON_ID_STEPS: StandardizationStep[] = [
  { function: "trim_whitespace" },
  { function: "to_upper_case" },
  {
    function: "replace_regex",
    params: { pattern: "[^0-9A-Z]", replacement: "" },
  },
  { function: "null_if", params: { value: "" } },
];

const EMAIL_ADDRESS_STEPS: StandardizationStep[] = [
  { function: "trim_whitespace" },
  { function: "remove_non_ascii" },
  { function: "to_lower_case" },
  // Before the shape test, so a Gmail address left with no local part
  // (`+tag@gmail.com`) is dropped.
  { function: "gmail_address" },
  {
    function: "filter_regex",
    params: { pattern: "^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$" },
  },
];

// The house number an address value starts with: its leading run of digits,
// leading zeros removed, so `0042 Elm` and `42 Elm` agree. A unit letter, a
// range's second number or a fraction after it is not kept, and a value that
// starts with no digit, or whose number is all zeros, is dropped.
const STREET_NUMBER_STEPS: StandardizationStep[] = [
  { function: "trim_whitespace" },
  { function: "extract_regex", params: { pattern: "^0*([1-9][0-9]*)" } },
];

// US 5-digit ZIP. Strip every non-digit (subsuming a leading trim and
// non-ASCII removal), keep the first 5 digits so a ZIP+4 collapses to its
// 5-digit prefix, then zero-pad a short value to 5 (a New England ZIP
// stored without its leading zero). The explicit null_if drops a value
// that cleaned to empty before pad_left can mask it as "00000"; substring
// already nulls an empty slice, so this mirrors the SSN pipeline's
// null-before-pad rather than adding new coverage. A value starting 000
// after padding is a fragment or a filler such as 00000, and 99999 and 88888
// are unknown and foreign-address codes; "00000" is listed too so a
// pipeline without the 000 screen still drops it.
const ZIP_CODE_STEPS: StandardizationStep[] = [
  { function: "replace_regex", params: { pattern: "[^0-9]", replacement: "" } },
  { function: "substring", params: { start: 1, length: 5 } },
  { function: "null_if", params: { value: "" } },
  { function: "pad_left", params: { length: 5 } },
  { function: "filter_regex", params: { pattern: "^0{0,2}[1-9]" } },
  { function: "null_if", params: { values: ["00000", "99999", "88888"] } },
];

// A US state, DC or inhabited territory as its two-letter postal code, from
// the code or the full name in any case and punctuation.
const STATE_STEPS: StandardizationStep[] = [
  { function: "trim_whitespace" },
  { function: "squash_spaces" },
  { function: "remove_non_ascii" },
  { function: "to_upper_case" },
  { function: "remove_punctuation" },
  { function: "squash_spaces" },
  { function: "trim_whitespace" },
  { function: "state_code" },
];

// A place name in uppercase with punctuation removed. A hyphen or typographic
// dash becomes a space first, so MIAMI-DADE and MIAMI DADE agree.
const PLACE_NAME_FOLD_STEPS: StandardizationStep[] = [
  { function: "trim_whitespace" },
  { function: "squash_spaces" },
  { function: "remove_accents" },
  {
    function: "replace_regex",
    params: { pattern: "[\\-\\x{2010}-\\x{2015}\\x{2212}]", replacement: " " },
  },
  { function: "remove_non_ascii" },
  { function: "to_upper_case" },
  { function: "remove_punctuation" },
];

// A value left with no letter or digit, blank or all punctuation, is dropped.
const FOLD_SPACES_AND_DROP_BLANK_STEPS: StandardizationStep[] = [
  { function: "squash_spaces" },
  { function: "trim_whitespace" },
  { function: "filter_regex", params: { pattern: "[A-Z0-9]" } },
];

// Whole cleaned values only. UNKNOWN is the value the Project US@ specification
// writes for an unknown address part and says not to match on; UNK and NONE are
// the name lists' words for a value nobody recorded.
const ADDRESS_PLACEHOLDERS: readonly string[] = ["UNKNOWN", "UNK", "NONE"];

const ADDRESS_PLACEHOLDER_STEP: StandardizationStep = {
  function: "null_if",
  params: { values: [...ADDRESS_PLACEHOLDERS] },
};

const CITY_STEPS: StandardizationStep[] = [
  ...PLACE_NAME_FOLD_STEPS,
  ...FOLD_SPACES_AND_DROP_BLANK_STEPS,
  ADDRESS_PLACEHOLDER_STEP,
];

const STREET_NAME_STEPS: StandardizationStep[] = [
  ...PLACE_NAME_FOLD_STEPS,
  ...FOLD_SPACES_AND_DROP_BLANK_STEPS,
  { function: "usps_street_name" },
  ADDRESS_PLACEHOLDER_STEP,
];

// A regex alternation matching any one of `words` as written.
function wordAlternation(words: readonly string[]): string {
  const distinct = [...new Set(words)];
  return distinct.length === 1 ? distinct[0] : `(?:${distinct.join("|")})`;
}

const UNIT_DESIGNATORS_NEEDING_AN_IDENTIFIER: readonly string[] =
  SECONDARY_UNIT_DESIGNATORS.filter(
    (designator) => !designator.standsAlone,
  ).flatMap((designator) => [...designator.names, designator.abbreviation]);

// Words written before a unit's number, as # is: Project US@ leaves NUMBER, NUM
// and NO out of an address. One is deleted only before a word with a digit,
// since a NO with none after it may be the identifier itself.
const UNIT_NUMBER_MARKERS: readonly string[] = ["NUMBER", "NUM", "NO"];

// A designator that needs an identifier is deleted as a word or against the
// digit starting one, so APT 4B, APT4B and 4B agree. One that stands alone is
// written in its abbreviation and a space, so PENTHOUSE 2, PENTHOUSE2 and PH2
// agree. Punctuation is deleted after, a hyphen too, so 4-B, #4B and 4B agree.
const UNIT_STEPS: StandardizationStep[] = [
  { function: "trim_whitespace" },
  { function: "squash_spaces" },
  { function: "remove_accents" },
  { function: "remove_non_ascii" },
  { function: "to_upper_case" },
  {
    function: "replace_regex",
    params: {
      pattern: `\\b${wordAlternation(UNIT_DESIGNATORS_NEEDING_AN_IDENTIFIER)}(?:\\b|([0-9]))`,
      replacement: "$1",
    },
  },
  ...SECONDARY_UNIT_DESIGNATORS.filter(
    (designator) => designator.standsAlone,
  ).map((designator): StandardizationStep => ({
    function: "replace_regex",
    params: {
      pattern: `\\b${wordAlternation([...designator.names, designator.abbreviation])}(?:\\b|([0-9]))`,
      replacement: `${designator.abbreviation} $1`,
    },
  })),
  { function: "remove_punctuation" },
  {
    function: "replace_regex",
    params: {
      pattern: `\\b${wordAlternation(UNIT_NUMBER_MARKERS)}(?: +([A-Z]*[0-9])|([0-9]))`,
      replacement: "$1$2",
    },
  },
  ...FOLD_SPACES_AND_DROP_BLANK_STEPS,
  // NA is N/A, written where an address has no unit.
  {
    function: "null_if",
    params: { values: [...ADDRESS_PLACEHOLDERS, "NA"] },
  },
];

// A county name with the word COUNTY and a leading "COUNTY OF" removed.
const COUNTY_STEPS: StandardizationStep[] = [
  ...PLACE_NAME_FOLD_STEPS,
  {
    function: "replace_regex",
    params: { pattern: "^COUNTY OF |\\bCOUNTY\\b", replacement: "" },
  },
  ...FOLD_SPACES_AND_DROP_BLANK_STEPS,
];

// Each per-type table below names every linkage field type, so a type added
// to LinkageField fails tsc until it is given a row in each.
type LinkageFieldType = LinkageField["type"];

// The most distinct people one value may belong to in a party's own file. A
// household shares a phone or an email: about 90% of people live in one of
// five or fewer (ACS 2024 1-year, B11016 and B25008), so five, a working
// value, keeps most of them, while an organization's number on dozens of
// clients is dropped.
const MAX_PEOPLE_PER_VALUE = {
  ssn: SSN_MAX_PEOPLE_PER_VALUE,
  ssn4: undefined,
  first_name: undefined,
  last_name: undefined,
  date_of_birth: undefined,
  common_id: undefined,
  phone_number: 5,
  email_address: 5,
  street_number: undefined,
  street_name: undefined,
  unit: undefined,
  city: undefined,
  zip_code: undefined,
  state: undefined,
  county: undefined,
} as const satisfies Readonly<Record<LinkageFieldType, number | undefined>>;

// The Census Bureau keeps John and Jane Doe but matches them more strictly than
// other names; dropping the first name leaves such a record only the keys
// without one.
const NULL_IF_LAST_NAME = {
  ssn: undefined,
  ssn4: undefined,
  first_name: { values: ["JOHN", "JANE"], lastNames: ["DOE"] },
  last_name: undefined,
  date_of_birth: undefined,
  common_id: undefined,
  phone_number: undefined,
  email_address: undefined,
  street_number: undefined,
  street_name: undefined,
  unit: undefined,
  city: undefined,
  zip_code: undefined,
  state: undefined,
  county: undefined,
} satisfies Readonly<Record<LinkageFieldType, NullIfLastName | undefined>>;

// --- Default standardization -------------------------------------------------

interface DefaultStandardizationOptions {
  /**
   * Input date format for the `date_of_birth` pipeline, passed as `inputFormat`
   * to `parse_date`. Defaults to `"MM/DD/YYYY"` when omitted. Pair with
   * {@link inferDateFormat} to detect the format automatically.
   */
  dateInputFormat?: string;
}

// Read by an arbitrary type name (defaultStepsForType), so the table has no
// prototype (frozenLookupTable).
const STEPS_FOR_TYPE = frozenLookupTable({
  ssn: () => SSN_STEPS,
  ssn4: () => SSN4_STEPS,
  first_name: () => FIRST_NAME_STEPS,
  last_name: () => LAST_NAME_STEPS,
  date_of_birth: (opts) =>
    dateOfBirthSteps(opts.dateInputFormat ?? DEFAULT_DATE_INPUT_FORMAT),
  common_id: () => COMMON_ID_STEPS,
  phone_number: () => PHONE_NUMBER_STEPS,
  email_address: () => EMAIL_ADDRESS_STEPS,
  street_number: () => STREET_NUMBER_STEPS,
  street_name: () => STREET_NAME_STEPS,
  city: () => CITY_STEPS,
  unit: () => UNIT_STEPS,
  zip_code: () => ZIP_CODE_STEPS,
  state: () => STATE_STEPS,
  county: () => COUNTY_STEPS,
} satisfies Record<
  LinkageFieldType,
  (opts: DefaultStandardizationOptions) => StandardizationStep[]
>);

/** Every type a linkage field can have, each of which has built-in cleaning. */
export const BUILT_IN_CLEANING_TYPES: ReadonlyArray<LinkageFieldType> =
  Object.keys(STEPS_FOR_TYPE) as LinkageFieldType[];

function stepsForType(
  semanticType: string,
  opts: DefaultStandardizationOptions,
): StandardizationStep[] | undefined {
  return frozenLookupTableEntry(STEPS_FOR_TYPE, semanticType)?.(opts);
}

/**
 * A copy of the default pipeline for a column of `semanticType`, or `undefined`
 * for a type with none.
 */
export function defaultStepsForType(
  semanticType: string,
  options: DefaultStandardizationOptions = {},
): StandardizationStep[] | undefined {
  const steps = stepsForType(semanticType, options);
  return steps === undefined ? undefined : structuredClone(steps);
}

/**
 * Generates a default {@link Standardization} for the linkage fields in
 * `terms`, sourcing input column names from `metadata`.
 *
 * For each linkage field whose semantic type has a known default pipeline,
 * a transformation maps the first `role: linkage` metadata column of that
 * type to the field name. Semantic types without defaults (`identifier`,
 * `other`) are skipped, as are linkage fields with no `role: linkage`
 * column of their type, except an `ssn4` field, which is derived from the
 * first `role: linkage` `ssn` column when the input has no `ssn4` one. A
 * `common_id` field is skipped too where the terms or the metadata hold
 * several of the type, which does not say which column each field reads.
 *
 * An `ssn`, `phone_number` or `email_address` field's transformation also
 * states `maxPeoplePerValue`, the shared-value screen over the whole file. A
 * `first_name` field's states `nullIfLastName`, dropping the first name JOHN or
 * JANE beside the last name DOE.
 *
 * The returned value can be passed directly to
 * {@link buildStandardizedDataset} and is appropriate when the user has
 * not provided explicit standardization configuration.
 *
 * The `date_of_birth` pipeline uses `options.dateInputFormat` when
 * provided, otherwise defaults to `"MM/DD/YYYY"`; pair with
 * {@link inferDateFormat} to detect the format automatically.
 */
export function getDefaultStandardization(
  metadata: ColumnMetadata[],
  terms: LinkageTerms,
  options: DefaultStandardizationOptions = {},
): Standardization {
  // Derive each field's input column from the same resolution primitive the
  // builder and satisfiability checker use, so the default-term mapping
  // cannot diverge from how the exchange actually binds columns. With no
  // explicit standardization this is the type fallback (first `role: linkage`
  // metadata column of the field's type) or a derived binding, which states
  // its own steps; a semantic type with no default pipeline still falls
  // through to the builder's own identity type-fallback at exchange time.
  const resolution = resolveFieldColumns(terms, undefined, metadata);
  const result: Standardization = [];

  for (const field of terms.linkageFields) {
    const resolved = resolution.get(field.name);
    const column = resolved?.column;
    if (column === undefined) continue;
    const steps =
      resolved?.transform?.steps ?? stepsForType(field.type, options);
    if (steps === undefined) continue;
    const maxPeoplePerValue = MAX_PEOPLE_PER_VALUE[field.type];
    const nullIfLastName = NULL_IF_LAST_NAME[field.type];
    // The step arrays are module constants shared across fields and calls.
    result.push({
      output: field.name,
      input: column,
      steps: structuredClone(steps),
      ...(maxPeoplePerValue === undefined ? {} : { maxPeoplePerValue }),
      ...(nullIfLastName === undefined
        ? {}
        : { nullIfLastName: structuredClone(nullIfLastName) }),
    });
  }

  return result;
}

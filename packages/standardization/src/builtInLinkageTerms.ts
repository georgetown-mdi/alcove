import { referencedLinkageFieldNames } from "@alcove/linkage-terms/linkageTermsSchema";
import type {
  LinkageTerms,
  LinkageField,
  LinkageKey,
  LinkageKeyCondition,
  LinkageKeyElement,
  TransformStep,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import { canonicalString } from "@alcove/document-schema/canonical";
import {
  fieldSourceColumnTypes,
  fieldTypesSuppliedByDefault,
} from "./standardization.ts";
import type {
  Standardization,
  StandardizationTransformation,
} from "@alcove/linkage-terms/standardizationSchema";
import type { SemanticType } from "@alcove/linkage-terms/semanticType";

/**
 * The built-in linkage fields: the standardized form of each PII element the
 * built-in keys are built from, with the constraints each field commits both
 * parties to.
 */
const DEFAULT_LINKAGE_FIELDS: ReadonlyArray<LinkageField> = [
  {
    name: "ssn",
    type: "ssn",
    constraints: {
      exclude: ["111111111", "123456789"],
      validOnly: true,
    },
  },
  {
    name: "ssn4",
    type: "ssn4",
    constraints: { validOnly: true },
  },
  {
    name: "first_name",
    type: "first_name",
    constraints: { affixesAllowed: false, allowedCharacters: "A-Z " },
  },
  {
    name: "last_name",
    type: "last_name",
    constraints: { affixesAllowed: false, allowedCharacters: "A-Z " },
  },
  { name: "date_of_birth", type: "date_of_birth" },
  { name: "phone_number", type: "phone_number" },
  { name: "email_address", type: "email_address" },
  { name: "zip_code", type: "zip_code" },
  { name: "state", type: "state" },
  { name: "county", type: "county" },
  { name: "street_number", type: "street_number" },
];

/** The `allowedCharacters` class the built-in field of `type` declares, or
 * undefined where it declares none. */
export function builtInAllowedCharacters(
  type: LinkageField["type"],
): string | undefined {
  const constraints = DEFAULT_LINKAGE_FIELDS.find(
    (field) => field.type === type,
  )?.constraints;
  return constraints !== undefined && "allowedCharacters" in constraints
    ? constraints.allowedCharacters
    : undefined;
}

/** A precision band of the catalog: the share, in percent, of the pairs a rule
 * accepts at its position in the order that are the same person, at least. */
export type PrecisionBand = 99 | 95;

/** One rule of the catalog: its band and, for a rule Alcove cannot build yet,
 * the element it needs. */
export interface LinkageRuleBand {
  /** The rule's key name, or its catalog notation where it has no key. */
  rule: string;
  /** The band the catalog places the rule in. */
  band: PrecisionBand;
  /** The element the rule needs that no field supplies yet; such a rule has
   * no key and is never selected. */
  needs?: string;
}

// Cleaning keeps a one-letter first name for the SSN + initial keys (FN1), so
// a key on the full first name drops it here: a shared initial is far weaker
// evidence than a shared full first name.
const AT_LEAST_TWO_CHARACTERS: TransformStep = {
  function: "filter_regex",
  params: { pattern: "^.{2,}$" },
};

// The elements the catalog's keys are built from, in the catalog's notation.
const SSN: LinkageKeyElement = { field: "ssn" };
const SSN4: LinkageKeyElement = { field: "ssn4" };
const LN: LinkageKeyElement = { field: "last_name" };
const FN: LinkageKeyElement = {
  field: "first_name",
  transform: [AT_LEAST_TWO_CHARACTERS],
};
// A swap pair must declare one transform, so the last name of a swap key takes
// the first name's; cleaning already drops a one-letter last name.
const LN_SWAPPED_WITH_FN: LinkageKeyElement = {
  field: "last_name",
  transform: [AT_LEAST_TWO_CHARACTERS],
};
const DOB: LinkageKeyElement = { field: "date_of_birth" };
const PHONE: LinkageKeyElement = { field: "phone_number" };
const EMAIL: LinkageKeyElement = { field: "email_address" };
const ZIP5: LinkageKeyElement = { field: "zip_code" };
const STREET_NUMBER: LinkageKeyElement = { field: "street_number" };
const ZIP3: LinkageKeyElement = {
  field: "zip_code",
  transform: [{ function: "zip3" }],
};
const STATE: LinkageKeyElement = { field: "state" };
const COUNTY: LinkageKeyElement = { field: "county" };
const LN3: LinkageKeyElement = {
  field: "last_name",
  transform: [{ function: "substring", params: { start: 1, length: 3 } }],
};
const LN4: LinkageKeyElement = {
  field: "last_name",
  transform: [{ function: "substring", params: { start: 1, length: 4 } }],
};
const FN1: LinkageKeyElement = {
  field: "first_name",
  transform: [{ function: "substring", params: { start: 1, length: 1 } }],
};
const FN3: LinkageKeyElement = {
  field: "first_name",
  transform: [{ function: "substring", params: { start: 1, length: 3 } }],
};
const YOB_MOB: LinkageKeyElement = {
  field: "date_of_birth",
  transform: [{ function: "substring", params: { start: 1, length: 6 } }],
};
const SDX_LN: LinkageKeyElement = {
  field: "last_name",
  transform: [{ function: "phonetic", params: { algorithm: "soundex" } }],
};
const SDX_FN: LinkageKeyElement = {
  field: "first_name",
  transform: [{ function: "phonetic", params: { algorithm: "soundex" } }],
};
// The whole last name and each space-separated part of it: the name cleaning
// turns a hyphen into a space.
const SPLIT_LN: LinkageKeyElement = {
  field: "last_name",
  transform: [
    { function: "split_on", params: { delimiter: " ", includeOriginal: true } },
  ],
};
const DOB_ONE_YEAR: LinkageKeyElement = {
  field: "date_of_birth",
  generateFuzzyComparisons: "adjacent_years",
};
const DOB_ONE_DAY: LinkageKeyElement = {
  field: "date_of_birth",
  generateFuzzyComparisons: "adjacent_days",
};
const DOB_DAY_MONTH: LinkageKeyElement = {
  field: "date_of_birth",
  generateFuzzyComparisons: "day_month_swaps",
};

// The contact rules without a date of birth run only where one side's record
// has none, so a pair whose two records both hold a valid date is left to the
// rules that compare it.
const NO_DATE_OF_BIRTH: LinkageKeyCondition = { missingField: "date_of_birth" };

/**
 * The built-in linkage keys, the catalog of rules in
 * `docs/notes/linkage-rule-catalog.md`, in the catalog's cascade order: an
 * earlier key claims a record first, and a record it claims is withheld from
 * every later round. The order is the catalog's precision order, the 99% band
 * before the 95% band ({@link DEFAULT_LINKAGE_RULE_BANDS}).
 *
 * {@link linkageTermsFromRuleSet} emits a subset of these: the keys a
 * built-in rule choice selects, less any key whose elements the input's columns
 * cannot satisfy.
 */
const DEFAULT_LINKAGE_KEYS: ReadonlyArray<LinkageKey> = [
  { name: "SSN + LN + DOB", elements: [SSN, LN, DOB] },
  { name: "SSN + LN4 + DOB", elements: [SSN, LN4, DOB] },
  { name: "SSN + LN3 + DOB", elements: [SSN, LN3, DOB] },
  { name: "SSN + DOB + FN", elements: [SSN, DOB, FN] },
  { name: "SSN + FN3 + DOB", elements: [SSN, FN3, DOB] },
  { name: "SSN + DOB", elements: [SSN, DOB] },
  { name: "SSN + FN + LN", elements: [SSN, FN, LN] },
  {
    name: "SSN + soundex(FN) + soundex(LN)",
    elements: [SSN, SDX_FN, SDX_LN],
  },
  { name: "SSN + LN + FN1", elements: [SSN, LN, FN1] },
  { name: "SSN + LN3 + FN1", elements: [SSN, LN3, FN1] },
  { name: "SSN + FN + YOB + MOB", elements: [SSN, FN, YOB_MOB] },
  { name: "SSN + FN3 + YOB + MOB", elements: [SSN, FN3, YOB_MOB] },
  { name: "SSN + LN4 + YOB + MOB", elements: [SSN, LN4, YOB_MOB] },
  { name: "SSN4 + LN + DOB", elements: [SSN4, LN, DOB] },
  { name: "SSN4 + split(LN) + FN + DOB", elements: [SSN4, SPLIT_LN, FN, DOB] },
  { name: "SSN4 + FN + DOB", elements: [SSN4, FN, DOB] },
  {
    name: "SSN4 + LN + FN + DOB +/-1 year",
    elements: [SSN4, LN, FN, DOB_ONE_YEAR],
  },
  {
    name: "SSN4 + LN + FN + DOB +/-1 day",
    elements: [SSN4, LN, FN, DOB_ONE_DAY],
  },
  {
    name: "SSN4 + LN + FN + DOB day/month exchanged",
    elements: [SSN4, LN, FN, DOB_DAY_MONTH],
  },
  {
    name: "SSN4 + swap(LN, FN) + DOB",
    elements: [SSN4, LN_SWAPPED_WITH_FN, FN, DOB],
    swap: ["last_name", "first_name"],
  },
  {
    name: "LN + FN + DOB + street number + ZIP5",
    elements: [LN, FN, DOB, STREET_NUMBER, ZIP5],
  },
  { name: "LN + FN + DOB + ZIP5", elements: [LN, FN, DOB, ZIP5] },
  { name: "LN + FN + DOB + PHONE", elements: [LN, FN, DOB, PHONE] },
  { name: "FN + DOB + PHONE", elements: [FN, DOB, PHONE] },
  { name: "SSN + FN", elements: [SSN, FN] },
  { name: "SSN4 + LN4 + YOB + MOB", elements: [SSN4, LN4, YOB_MOB] },
  { name: "LN + FN + DOB + ZIP3", elements: [LN, FN, DOB, ZIP3] },
  { name: "ZIP5 + soundex(LN) + FN + DOB", elements: [ZIP5, SDX_LN, FN, DOB] },
  {
    name: "ZIP5 + LN + FN + DOB +/-1 year",
    elements: [ZIP5, LN, FN, DOB_ONE_YEAR],
  },
  { name: "LN + FN + DOB + STATE", elements: [LN, FN, DOB, STATE] },
  { name: "LN + FN + DOB + COUNTY", elements: [LN, FN, DOB, COUNTY] },
  { name: "LN + FN + DOB", elements: [LN, FN, DOB] },
  {
    name: "swap(LN, FN) + DOB",
    elements: [LN_SWAPPED_WITH_FN, FN, DOB],
    swap: ["last_name", "first_name"],
  },
  { name: "split(LN) + FN + DOB", elements: [SPLIT_LN, FN, DOB] },
  { name: "LN + FN + YOB + MOB + ZIP5", elements: [LN, FN, YOB_MOB, ZIP5] },
  {
    name: "LN + FN + PHONE",
    elements: [LN, FN, PHONE],
    condition: NO_DATE_OF_BIRTH,
  },
  {
    name: "PHONE + soundex(LN) + FN",
    elements: [PHONE, SDX_LN, FN],
    condition: NO_DATE_OF_BIRTH,
  },
  { name: "FN + PHONE", elements: [FN, PHONE], condition: NO_DATE_OF_BIRTH },
  { name: "FN + DOB + EMAIL", elements: [FN, DOB, EMAIL] },
  {
    name: "LN + FN + EMAIL",
    elements: [LN, FN, EMAIL],
    condition: NO_DATE_OF_BIRTH,
  },
  {
    name: "EMAIL + soundex(LN) + FN",
    elements: [EMAIL, SDX_LN, FN],
    condition: NO_DATE_OF_BIRTH,
  },
];

/**
 * Every rule of the catalog in its order, each with its band
 * ({@link LinkageRuleBand}). Bands do not travel: a terms document
 * holds the keys a floor selected, never the floor or a band.
 */
const DEFAULT_LINKAGE_RULE_BANDS: ReadonlyArray<LinkageRuleBand> = [
  { rule: "SSN + LN + DOB", band: 99 },
  { rule: "SSN + LN4 + DOB", band: 99 },
  { rule: "SSN + LN3 + DOB", band: 99 },
  { rule: "SSN + DOB + FN", band: 99 },
  { rule: "SSN + FN3 + DOB", band: 99 },
  { rule: "SSN + DOB", band: 99 },
  { rule: "SSN + FN + LN", band: 99 },
  { rule: "SSN + soundex(FN) + soundex(LN)", band: 99 },
  { rule: "SSN + LN + FN1", band: 99 },
  { rule: "SSN + LN3 + FN1", band: 99 },
  { rule: "SSN + FN + YOB + MOB", band: 99 },
  { rule: "SSN + FN3 + YOB + MOB", band: 99 },
  { rule: "SSN + LN4 + YOB + MOB", band: 99 },
  { rule: "SSN4 + LN + DOB", band: 99 },
  { rule: "SSN4 + split(LN) + FN + DOB", band: 99 },
  { rule: "SSN4 + FN + DOB", band: 99 },
  { rule: "SSN4 + LN + FN + DOB +/-1 year", band: 99 },
  { rule: "SSN4 + LN + FN + DOB +/-1 day", band: 99 },
  { rule: "SSN4 + LN + FN + DOB day/month exchanged", band: 99 },
  { rule: "SSN4 + swap(LN, FN) + DOB", band: 99 },
  { rule: "LN + FN + DOB + street number + ZIP5", band: 99 },
  { rule: "LN + FN + DOB + ZIP5", band: 99 },
  { rule: "LN + FN + DOB + PHONE", band: 99 },
  { rule: "FN + DOB + PHONE", band: 99 },
  { rule: "SSN + FN", band: 95 },
  { rule: "SSN4 + LN4 + YOB + MOB", band: 95 },
  { rule: "LN + FN + DOB + ZIP3", band: 95 },
  { rule: "ZIP5 + soundex(LN) + FN + DOB", band: 95 },
  { rule: "ZIP5 + LN + FN + DOB +/-1 year", band: 95 },
  { rule: "LN + FN + DOB + STATE", band: 95 },
  { rule: "LN + FN + DOB + COUNTY", band: 95 },
  { rule: "LN + FN + DOB", band: 95 },
  { rule: "swap(LN, FN) + DOB", band: 95 },
  { rule: "split(LN) + FN + DOB", band: 95 },
  { rule: "LN + FN + YOB + MOB + ZIP5", band: 95 },
  { rule: "LN + FN + PHONE", band: 95 },
  { rule: "PHONE + soundex(LN) + FN", band: 95 },
  { rule: "FN + PHONE", band: 95 },
  { rule: "FN + DOB + EMAIL", band: 95 },
  { rule: "LN + FN + EMAIL", band: 95 },
  { rule: "EMAIL + soundex(LN) + FN", band: 95 },
];

/**
 * A collection of linkage fields and keys terms can be drawn from, with the
 * precision band of each key a built-in rule choice selects by.
 */
export interface BuiltInLinkageRuleSet {
  /** The set's linkage fields, in declaration order. */
  linkageFields: ReadonlyArray<LinkageField>;
  /** The set's linkage keys, in the cascade order the set declares. */
  linkageKeys: ReadonlyArray<LinkageKey>;
  /** Each rule's precision band, for a set a built-in rule choice selects from;
   * absent on a set with no bands. */
  ruleBands?: ReadonlyArray<LinkageRuleBand>;
}

/**
 * `value` frozen, and every array and object it holds frozen with it, returned at
 * its own type. `Object.freeze` alone reaches one level, which on an array of
 * declarations leaves each declaration writable.
 */
function frozenThroughContents<T>(value: T): T {
  if (typeof value !== "object" || value === null) return value;
  for (const held of Object.values(value)) frozenThroughContents(held);
  return Object.freeze(value);
}

/**
 * The built-in catalog: the built-in keys and their bands over the built-in
 * fields. It is the set every path that authors nothing selects from, at
 * {@link DEFAULT_PRECISION_FLOOR_SELECTION}, so a zero-setup exchange, the
 * `alcove init` template, and the web invite editors' starting point all run
 * the same rules.
 *
 * Composed from the declarations above rather than replacing them: the
 * zero-setup key check reads those declarations out of this file by name and
 * requires each to be a literal (`scripts/lib/builtInRuleSets.mjs`).
 *
 * Frozen through every level, and this object with it. The fields and the
 * keys are aliased into every terms document derived from the set
 * ({@link linkageTermsFromRuleSet}), so a single in-place edit of a
 * constraint or a key element would rewrite the built-in rules in every
 * document the process later derives, and in the choice
 * {@link builtInRuleChoiceOf} names. Freezing makes such an edit throw
 * instead, at this composition, because the declarations above must stay
 * plain literals for the check named above to read them.
 */
export const DEFAULT_LINKAGE_RULE_SET: BuiltInLinkageRuleSet = Object.freeze({
  linkageFields: frozenThroughContents(DEFAULT_LINKAGE_FIELDS),
  linkageKeys: frozenThroughContents(DEFAULT_LINKAGE_KEYS),
  ruleBands: frozenThroughContents(DEFAULT_LINKAGE_RULE_BANDS),
});

/** A built-in rule choice: the lowest band whose rules are selected. */
export type PrecisionFloor = PrecisionBand;

/** What an author chooses the catalog's rules by: the lowest band selected. */
export interface PrecisionFloorSelection {
  floor: PrecisionFloor;
}

/** The selection every path that authors nothing runs: the 95% floor. */
export const DEFAULT_PRECISION_FLOOR_SELECTION: PrecisionFloorSelection =
  Object.freeze({ floor: 95 });

/** Every floor a selection may name, most precise first. */
export const PRECISION_FLOORS: ReadonlyArray<PrecisionFloor> = Object.freeze([
  99, 95,
]);

/**
 * What every screen calls each floor. No label states a band's share of
 * matched pairs; why: `docs/notes/linkage-rule-catalog.md`, Bands.
 */
const PRECISION_FLOOR_LABELS: Readonly<Record<PrecisionFloor, string>> =
  Object.freeze({
    99: "Highest precision",
    95: "Broader matching",
  });

/**
 * The label of `floor`, on the control choice that selects it and as the value
 * after "Rules selected" on the console's confirm step, in the CLI's display
 * before the run, and in the web invitation's review.
 */
export function precisionFloorLabel(floor: PrecisionFloor): string {
  return PRECISION_FLOOR_LABELS[floor];
}

/** `selection`'s label inside a sentence, starting lowercase. */
export function precisionFloorSelectionStatement(
  selection: PrecisionFloorSelection,
): string {
  const label = precisionFloorLabel(selection.floor);
  return label.charAt(0).toLowerCase() + label.slice(1);
}

/**
 * The keys of `ruleSet` that `selection` selects, in the set's cascade order:
 * each key whose band is at or above the floor. A set with no bands has
 * nothing to select by, and answers all of its keys.
 */
export function linkageKeysAtPrecisionFloor(
  ruleSet: BuiltInLinkageRuleSet,
  selection: PrecisionFloorSelection,
): Array<LinkageKey> {
  if (ruleSet.ruleBands === undefined) return [...ruleSet.linkageKeys];
  const bandByRule = new Map(ruleSet.ruleBands.map((b) => [b.rule, b]));
  return ruleSet.linkageKeys.filter((key) => {
    const band = bandByRule.get(key.name);
    return band !== undefined && band.band >= selection.floor;
  });
}

/**
 * The built-in choice `rules` are, or `undefined` where they are not: the
 * keys must be one choice's keys whole and in its order, and every field
 * those keys read must be defined exactly as the built-in field. A subset,
 * an edited or reordered list, expert-authored keys, and a field the keys
 * read that is missing or redefined (another type, other constraints)
 * answer `undefined`; a field no key reads is not compared. Compared under
 * {@link encodeForComparison}, the equality the two parties' terms are
 * compared under.
 */
export function builtInRuleChoiceOf(
  rules: Pick<LinkageTerms, "linkageFields" | "linkageKeys">,
): PrecisionFloor | undefined {
  const encoded = encodeForComparison(rules.linkageKeys);
  if (encoded === null) return undefined;
  const choice = PRECISION_FLOORS.find(
    (floor) =>
      encodeForComparison(
        linkageKeysAtPrecisionFloor(DEFAULT_LINKAGE_RULE_SET, { floor }),
      ) === encoded,
  );
  if (choice === undefined) return undefined;
  return keysReadBuiltInFields(rules.linkageKeys, rules.linkageFields)
    ? choice
    : undefined;
}

/**
 * Whether `key` is a built-in key: equal, under {@link encodeForComparison},
 * to the catalog key of its name in every member (elements with their
 * transforms and fuzzy comparisons, swap, and condition), and every field it
 * reads defined in `fields` exactly as the built-in field. The name selects
 * what the key is compared with and proves nothing, so a key that borrows a
 * built-in name is not one, and neither is a built-in key's definition under
 * another name, whose words can say anything.
 */
export function linkageKeyIsBuiltIn(
  key: LinkageKey,
  fields: ReadonlyArray<LinkageField>,
): boolean {
  const builtIn = DEFAULT_LINKAGE_RULE_SET.linkageKeys.find(
    ({ name }) => name === key.name,
  );
  return (
    builtIn !== undefined &&
    encodeForComparison(key) === encodeForComparison(builtIn) &&
    keysReadBuiltInFields([key], fields)
  );
}

/** Whether every field `keys` read is declared in `fields`, exactly as the
 * built-in field of its name is defined. */
function keysReadBuiltInFields(
  keys: ReadonlyArray<LinkageKey>,
  fields: ReadonlyArray<LinkageField>,
): boolean {
  for (const name of referencedLinkageFieldNames(keys)) {
    const builtIn = DEFAULT_LINKAGE_RULE_SET.linkageFields.find(
      (field) => field.name === name,
    );
    // Every field of the same name is compared, so a repeated declaration
    // cannot pair a built-in copy with a redefined one.
    const declared = fields.filter((field) => field.name === name);
    if (builtIn === undefined || declared.length === 0) return false;
    const builtInEncoded = encodeForComparison(builtIn);
    if (declared.some((field) => encodeForComparison(field) !== builtInEncoded))
      return false;
  }
  return true;
}

/**
 * `value` in the canonical encoding, the equality the two parties' terms
 * are compared under, or `null` when it holds a value outside the
 * canonical domain (a transform param beyond the safe integer range) and
 * so cannot be compared. Every comparison here reads `null` as no match
 * rather than throwing: the built-in rules hold no such value, so nothing
 * incomparable is one of them.
 *
 * Exported for the web editor's key reconciliation, which
 * matches a draft key to an offer under this same equality.
 */
export function encodeForComparison(value: unknown): string | null {
  try {
    return canonicalString(value);
  } catch {
    return null;
  }
}

/**
 * Returns a {@link LinkageTerms} drawn from `ruleSet`: the terms a party
 * runs when it authors none of its own.
 *
 * The keys are those `selection` selects ({@link linkageKeysAtPrecisionFloor}).
 * When metadata are provided, only those whose element fields can be satisfied
 * by the present columns are included; metadata declaring no column satisfies
 * none. A key condition's field needs no column: an input without one runs the
 * key with every record lacking the field. Either way the emitted keys are a
 * subset of the set, never an addition to it: what the input supports narrows
 * the set, and nothing widens it.
 */
export function linkageTermsFromRuleSet(
  ruleSet: BuiltInLinkageRuleSet,
  identity: string | undefined,
  metadata?: Metadata,
  selection: PrecisionFloorSelection = DEFAULT_PRECISION_FLOOR_SELECTION,
): LinkageTerms {
  let linkageKeys = linkageKeysAtPrecisionFloor(ruleSet, selection);
  if (metadata !== undefined) {
    // The types resolveFieldColumns binds with no authored standardization: a
    // key resting on any other type would bind nothing at exchange time, so it
    // is dropped here instead of built unusable.
    const availableTypes = fieldTypesSuppliedByDefault(metadata);
    linkageKeys = linkageKeys.filter((key) =>
      key.elements.every((element) =>
        availableTypes.has(element.field as SemanticType),
      ),
    );
  }

  const referencedFields = referencedLinkageFieldNames(linkageKeys);
  const linkageFields = ruleSet.linkageFields.filter((f) =>
    referencedFields.has(f.name),
  );

  return {
    // Omitted rather than emptied when the caller has no label: `identity` is
    // optional in the terms, and a party that supplied none sends none.
    ...(identity !== undefined && { identity }),
    date: new Date().toISOString().substring(0, 10),
    algorithm: "psi",
    linkageStrategy: "cascade",
    output: {
      expectsOutput: true,
      shareWithPartner: true,
    },
    deduplicate: false,
    linkageFields,
    linkageKeys,
  };
}

/**
 * Returns a default {@link LinkageTerms} suitable for quick exchanges when no
 * linkage terms are specified explicitly: {@link linkageTermsFromRuleSet} over
 * {@link DEFAULT_LINKAGE_RULE_SET} at {@link DEFAULT_PRECISION_FLOOR_SELECTION},
 * what every path that authors nothing runs.
 */
export function getDefaultLinkageTerms(
  identity: string | undefined,
  metadata?: Metadata,
): LinkageTerms {
  return linkageTermsFromRuleSet(DEFAULT_LINKAGE_RULE_SET, identity, metadata);
}

/**
 * The contact and location types, phone, email and ZIP, whose values many
 * people can share (a shelter's phone, a site's ZIP code). The catalog matches
 * on each only beside a name, and on a ZIP code only beside a date of birth
 * too, so a file can hold one of these columns while the terms derived from it
 * declare no field for it.
 */
export const CONTACT_AND_LOCATION_FIELD_TYPES = [
  "phone_number",
  "email_address",
  "zip_code",
] as const satisfies ReadonlyArray<LinkageField["type"]>;

// Whether a linkage field can have each semantic type. The `satisfies` fails
// tsc unless the table names every semantic type, marks exactly the
// LinkageField types true, and names every LinkageField type: a semantic type
// added to SEMANTIC_TYPES must be classified here.
const IS_LINKAGE_FIELD_TYPE = {
  ssn: true,
  ssn4: true,
  first_name: true,
  last_name: true,
  date_of_birth: true,
  identifier: false,
  common_id: true,
  phone_number: true,
  email_address: true,
  street_number: true,
  street_name: true,
  unit: true,
  city: true,
  zip_code: true,
  state: true,
  county: true,
  other: false,
} as const satisfies {
  [Type in SemanticType]: Type extends LinkageField["type"] ? true : false;
} & Record<LinkageField["type"], true>;

/**
 * Whether a semantic type can be a linkage field's type: any but
 * `identifier` and `other`, which a {@link LinkageField} never has.
 */
function isLinkageFieldType(type: SemanticType): type is LinkageField["type"] {
  return IS_LINKAGE_FIELD_TYPE[type] !== false;
}

// The type of the field an explicit transformation declares: its input
// column's, unless the output names a default field derived from a column of
// that type (`ssn4` from an `ssn` column), whose type the field keeps.
function explicitFieldType(
  transformation: StandardizationTransformation,
  columnType: LinkageField["type"],
): LinkageField["type"] {
  const derived = DEFAULT_LINKAGE_FIELDS.find(
    (def) =>
      def.name === transformation.output &&
      def.type !== columnType &&
      fieldSourceColumnTypes(def.type).includes(columnType),
  );
  return derived?.type ?? columnType;
}

/**
 * The linkage fields a `(metadata, standardization)` pair declares: the
 * single source the web invite editors derive both their pickable field
 * list and the emitted `linkageFields` from. It can express two fields of
 * the same type -- e.g. a maiden and a current name -- bound to different
 * columns.
 *
 * Per present semantic type -- that of a `role: linkage` column in
 * `metadata`, one an explicit transformation declares, and, with no
 * `standardization`, one {@link fieldTypesSuppliedByDefault} derives:
 *
 * - When `standardization` holds one or more transformations declaring
 *   that type, one field is emitted per transformation: `name` is the
 *   transformation's `output`, `type` is the input column's type -- or the
 *   default field's, for an output naming a default field derived from a
 *   column of that type (`ssn4` from an `ssn` column) -- and `constraints`
 *   are that type's default constraints (a same-typed field is bounded like
 *   the default one). The
 *   distinct `output` names -- the standardization schema forbids a
 *   duplicate `output` -- are what let two same-typed fields coexist, and
 *   the explicit `input` each transformation holds is what binds them to
 *   different columns at exchange time (see {@link resolveFieldColumns}).
 * - Otherwise a single field is emitted for the type: the type's default
 *   field ({@link DEFAULT_LINKAGE_FIELDS}) when it has one, else a
 *   synthetic default named for the type (`name` and `type` both the
 *   semantic type, no constraints). The synthetic case is what lets a
 *   column of a matchable type the built-in fields do not declare be
 *   referenced as a linkage field
 *   with no authored cleaning -- it resolves to that column by type at
 *   exchange time. A metadata-only pair (no `standardization`) thus
 *   yields exactly one field per present matchable type, and for the
 *   default types alone is byte-identical to the default per-type field
 *   set.
 *
 * A transformation whose `input` is a non-`linkage`
 * (identifier/payload/ignored) or absent column declares no field:
 * matching participation requires `role: linkage`, which wins over an
 * explicit binding in {@link resolveFieldColumns}, so the field would
 * resolve to no column anyway.
 *
 * Field order follows {@link DEFAULT_LINKAGE_FIELDS}, with a default
 * type's explicit fields emitted in `standardization` order at that
 * type's position; any explicit-only type (one with no default field)
 * follows in `standardization` order, then any
 * present matchable type with no field yet (the synthetic case) in
 * metadata order. The returned set is the candidate fields keys may
 * reference; a caller that emits final terms filters it to the fields
 * its enabled keys reference (as `buildAdvancedTerms` does). Pure.
 */
export function authoredLinkageFields(
  metadata: Metadata,
  standardization?: Standardization,
): LinkageField[] {
  const columnByName = new Map(metadata.map((column) => [column.name, column]));
  // Explicit transformations grouped by their input column's semantic type. A
  // transformation is skipped when its input column is absent, not `role: linkage`
  // (only a linkage column participates in matching -- the role wins over an
  // explicit binding, see resolveFieldColumns), or of a type that cannot be a
  // linkage field (`identifier` / `other` are not matchable), so none of these
  // declares a field.
  const explicitByType = new Map<
    LinkageField["type"],
    StandardizationTransformation[]
  >();
  for (const transformation of standardization ?? []) {
    const column = columnByName.get(transformation.input);
    if (column === undefined || column.role !== "linkage") continue;
    if (!isLinkageFieldType(column.type)) continue;
    const fieldType = explicitFieldType(transformation, column.type);
    const forType = explicitByType.get(fieldType) ?? [];
    forType.push(transformation);
    explicitByType.set(fieldType, forType);
  }

  const presentTypes = new Set<SemanticType>([
    ...(standardization === undefined
      ? fieldTypesSuppliedByDefault(metadata)
      : metadata.filter((c) => c.role === "linkage").map((c) => c.type)),
    ...explicitByType.keys(),
  ]);

  const fields: LinkageField[] = [];
  const emittedTypes = new Set<SemanticType>();
  // Default-typed fields first, in DEFAULT_LINKAGE_FIELDS order, so a
  // no-standardization pair yields exactly the default per-type set.
  for (const def of DEFAULT_LINKAGE_FIELDS) {
    if (!presentTypes.has(def.type)) continue;
    emittedTypes.add(def.type);
    const explicit = explicitByType.get(def.type);
    if (explicit === undefined) {
      fields.push(def);
      continue;
    }
    for (const transformation of explicit)
      fields.push({
        name: transformation.output,
        type: def.type,
        ...(def.constraints !== undefined && { constraints: def.constraints }),
      });
  }
  // Explicit fields for a present type with no default field: there are no
  // default constraints to inherit.
  for (const [type, transformations] of explicitByType) {
    if (emittedTypes.has(type)) continue;
    emittedTypes.add(type);
    for (const transformation of transformations)
      fields.push({ name: transformation.output, type });
  }
  // A present matchable type with neither a default field nor any authored
  // transformation still declares one field: a synthetic default named for the
  // type, in metadata order. Without this a column of a matchable type
  // DEFAULT_LINKAGE_FIELDS does not declare, roled `linkage`, would be invisible
  // to the key editor and unmatchable -- even though resolveFieldColumns binds such
  // a field to that column (identity transform) at exchange time. One field per type
  // (deduped via emittedTypes); a second column of the type is matched by authoring a
  // distinct transformation, the same way two same-typed default fields are split.
  for (const column of metadata) {
    if (column.role !== "linkage") continue;
    if (!isLinkageFieldType(column.type)) continue;
    if (emittedTypes.has(column.type)) continue;
    emittedTypes.add(column.type);
    fields.push({ name: column.type, type: column.type });
  }
  return fields;
}

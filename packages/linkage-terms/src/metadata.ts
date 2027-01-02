import { z } from "zod";
import { maxCodeUnits } from "@alcove/document-schema/maxCodeUnits";
import {
  WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import {
  redactAndSanitizeForDisplay,
  redactPrivateKeyMaterial,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import { OperatorConfigError, UsageError } from "@alcove/errors/errors";
import { SEMANTIC_TYPES } from "./semanticType.ts";
import { COUNT_ONLY_SHAPE_REFUSALS } from "./linkageTermsPolicy.ts";
import { MAX_NAME_LENGTH, NAME_SHAPE_PATTERN } from "./linkageTermsSchema.ts";
import type { LinkageTerms, Payload } from "./linkageTermsSchema.ts";
import { safeParseCamelized } from "@alcove/document-schema/safeParseCamelized";
import { droppedSettingIssues } from "@alcove/document-schema/unreadKeys";

import type { Algorithm } from "./algorithm.ts";
import type { HeldBackType, SemanticType } from "./semanticType.ts";

// --- Metadata ----------------------------------------------------------------
/**
 * The role a declared input column plays in an exchange:
 *
 * - `linkage` -- participates in PSI matching via its semantic type.
 * - `identifier` -- indexes this party's matched records in the output.
 * - `payload` -- transmitted to the partner for matched members.
 * - `ignored` -- never linked, never an identifier, never transmitted as
 *   payload, regardless of `isPayload`. {@link inferMetadata} assigns it only
 *   under the `direct` mode, to an identifier-typed column after the first,
 *   to a column that gives way to another of its type ({@link givesWay}), to
 *   one of a {@link HeldBackType}, and to a person-identifying name behind a
 *   `#` ({@link typeMetaBehindNumberSign});
 *   {@link inferMetadataForEveryColumn} assigns it to the first three in both
 *   modes, to the fourth under `direct`, and to each column that inference
 *   does not recognize outside the `direct` mode.
 *
 * Two independent axes, each checked explicitly rather than inferred from
 * `type` alone:
 * - MATCHING requires `role: linkage` (enforced at
 *   {@link resolveFieldColumns}).
 * - TRANSMISSION requires `isPayload && role !== "ignored"`
 *   ({@link isDisclosedToPartner}, the source `preparePayload` uses).
 *
 * A column can do both: `role: linkage` with `isPayload: true` matches and
 * is transmitted.
 */
const ColumnRoleSchema = z.enum([
  "linkage",
  "identifier",
  "payload",
  "ignored",
]);
type ColumnRole = z.infer<typeof ColumnRoleSchema>;

/**
 * Information about a specific input column used to determine its possible
 * roles in linkage.
 */
export interface ColumnMetadata {
  name: string;
  type: SemanticType;
  role: ColumnRole;
  isPayload: boolean;
  description?: string;
}

/**
 * Refusal message for a metadata column name holding a character
 * {@link NAME_SHAPE_PATTERN} refuses, in the form the linkage-terms names use
 * and naming the block it fires on. A fixed literal echoing no submitted
 * value, like the length and uniqueness messages beside it.
 *
 * It names a remedy where the linkage-terms message names none, because the
 * configuration that reaches this refusal has one: it declares a column as the
 * header was typed, and the CSV read removes these characters from a header,
 * so the declared name matches no column of the file.
 */
export const METADATA_NAME_SHAPE_MESSAGE =
  "a metadata column name must not contain a control or text-direction " +
  "character; the CSV read removes these characters from a header, so " +
  "re-run alcove init over the input file, or delete the character from " +
  "the name, to make the declared name match the header that is read";

const ColumnMetadataSchema: z.ZodType<ColumnMetadata> = z.object({
  // Floored at one code unit, capped at MAX_NAME_LENGTH of them, and held to
  // NAME_SHAPE_PATTERN, matching the linkage-terms schema's `name` fields and
  // rejecting an empty or ill-shaped name at config parse rather than as a
  // later downstream failure. A declared name is not a data value: this block names the
  // columns matched on, and each disclosed one reaches the partner in the
  // invitation's payload column list and both parties' exchange records. Like
  // the uniqueness refine below, the messages are static and do not echo the
  // operator-authored name.
  name: z
    .string()
    .min(1)
    .check(maxCodeUnits(MAX_NAME_LENGTH))
    .regex(NAME_SHAPE_PATTERN, METADATA_NAME_SHAPE_MESSAGE),
  type: z.enum(SEMANTIC_TYPES),
  role: ColumnRoleSchema,
  isPayload: z.boolean(),
  description: z.string().optional(),
});

export type Metadata = Array<ColumnMetadata>;

/**
 * Whether a column's standardized values are transmitted to the exchange
 * partner. The single source of truth for "what is disclosed":
 * {@link preparePayload} gathers exactly the columns this returns true
 * for -- a disclosure summary must derive from this predicate, not
 * `role === "payload"` (a `role: identifier` column with `isPayload: true`
 * is still transmitted; `ignored` never is regardless of `isPayload`).
 */
export function isDisclosedToPartner(column: ColumnMetadata): boolean {
  return column.isPayload && column.role !== "ignored";
}

/**
 * The names of the columns disclosed to the partner, in metadata order -- exactly
 * the set {@link preparePayload} transmits. The boundary a disclosure summary or
 * launch confirmation reads so it cannot drift from what is actually sent.
 */
export function disclosedColumnNames(metadata: Metadata): Array<string> {
  return metadata.filter(isDisclosedToPartner).map((column) => column.name);
}

/**
 * Which column a run on inferred metadata indexes its records by, as both
 * quick exchange displays word it: the CLI's display before the run and the
 * console's confirm step. Reads the `role: identifier` column the result's
 * first column takes its value from ({@link buildOutputTable}); inference gives
 * that role to the first identifier-typed column in header order, passing over
 * a record number while an id named otherwise follows ({@link inferMetadata}).
 * A common ID column is not identifier-typed, so one ahead of the identifier
 * is passed over too, and the statement says which kinds were. It takes the
 * role only as the file's one ID column (`withCommonIdAsRowLabel`), so pass
 * metadata that has been through that. With none, the result heads its first
 * column `your_row` and writes each record's 0-based row index there.
 *
 * The column name is redacted and escaped here. Starts lowercase, for use
 * after a label.
 */
export function inferredRecordIdentifierStatement(metadata: Metadata): string {
  const identifierIndex = metadata.findIndex(
    (column) => column.role === "identifier",
  );
  if (identifierIndex === -1)
    return (
      "none found; the result's your_row column identifies your rows by " +
      "their position in the file, counting from 0"
    );
  const earlier = metadata.slice(0, identifierIndex);
  const passedOver = [
    ...(earlier.some((column) => column.type === "common_id")
      ? ["a common ID"]
      : []),
    ...(earlier.some((column) => column.type === "identifier")
      ? ["a record number"]
      : []),
  ];
  return (
    `${redactAndSanitizeForDisplay(metadata[identifierIndex].name)}, ` +
    "the first id column in your file" +
    (passedOver.length > 0 ? ` that is not ${passedOver.join(" or ")}` : "")
  );
}

/**
 * What a person renaming a column to have it sent is told where the column
 * `metadata` labels the result's rows by is one of `heldBack`, or `undefined`
 * where it is not. The column name is redacted and escaped here.
 */
export function rowLabelRenameWarning(
  metadata: Metadata,
  heldBack: ReadonlyArray<string>,
): string | undefined {
  const label = metadata.find((column) => column.role === "identifier")?.name;
  return label === undefined || !heldBack.includes(label)
    ? undefined
    : `Renaming ${redactAndSanitizeForDisplay(label)} also changes the ` +
        "column that identifies your rows in the result.";
}

/**
 * The date-of-birth column the `date_of_birth` input format is inferred from:
 * the first `role: linkage` column of that type, the column the default
 * standardization binds the field to. Every caller inferring the format selects
 * through this, so the format is read from the column the run parses.
 */
export function linkageDateOfBirthColumn(
  metadata: ReadonlyArray<ColumnMetadata>,
): ColumnMetadata | undefined {
  return metadata.find(
    (column) => column.type === "date_of_birth" && column.role === "linkage",
  );
}

/**
 * Which of this party's own input columns its result file holds beside the
 * partner's values, as the local `include_own_columns` config key selects
 * them: `disclosed` for the columns transmitted to the partner
 * ({@link isDisclosedToPartner}), `all` for every column the metadata
 * declares, or every column of the input file when the metadata is inferred.
 * The key's absence selects nothing and is not a value here.
 */
export const OwnColumnSelectionSchema = z.enum(["disclosed", "all"]);

/** See {@link OwnColumnSelectionSchema}. */
export type OwnColumnSelection = z.infer<typeof OwnColumnSelectionSchema>;

/**
 * The names of this party's own input columns to write into its result
 * file under `selection`: the selected metadata columns in metadata order,
 * then, under `all`, `undeclaredColumns` in input order: the input columns
 * inferred metadata does not name, and none for an authored metadata block
 * (`undeclaredColumnsForOwnResult`).
 *
 * The identifier column is left out of both selections: the result's first
 * column already holds its value for every row ({@link buildOutputTable}),
 * so writing it again would head one input column twice. Only the FIRST
 * `role: identifier` column is left out, since that is the one the result's
 * first column holds.
 */
export function ownResultColumnNames(
  metadata: Metadata,
  selection: OwnColumnSelection,
  undeclaredColumns: ReadonlyArray<string>,
): Array<string> {
  const identifierIndex = metadata.findIndex(
    (column) => column.role === "identifier",
  );
  const selected = metadata
    .filter(
      (column, index) =>
        index !== identifierIndex &&
        (selection === "all" || isDisclosedToPartner(column)),
    )
    .map((column) => column.name);
  return selection === "all" ? [...selected, ...undeclaredColumns] : selected;
}

/**
 * Whether this party's input metadata would transmit a column under a
 * count-only (`psi-c`) algorithm -- the fifth count-only shape rule
 * (docs/spec/PSI_C.md, PSI-C), the one no linkage-terms document
 * has, so it lives here beside {@link isDisclosedToPartner}.
 *
 * False for every `psi` exchange and for an absent metadata block. The
 * terms-held rules are `countOnlyShapeViolation` in
 * `linkageTermsSchema.ts`.
 */
export function countOnlyTransmitsColumn(
  algorithm: Algorithm,
  metadata: Metadata | undefined,
): boolean {
  if (algorithm !== "psi-c" || metadata === undefined) return false;
  return metadata.some(isDisclosedToPartner);
}

/**
 * Refuse a count-only exchange whose input metadata would transmit a
 * column, at the boundaries that hold this party's own metadata beside the
 * agreed algorithm: where an invitation is minted, and where one is
 * accepted.
 *
 * Fail-closed like its terms-held siblings
 * ({@link assertCountOnlyTermsShape}): marked columns are never quietly
 * dropped to fit the count-only shape. A no-op on `psi` and on an
 * unresolved metadata block. Plain {@link UsageError}; the message names
 * no column.
 */
export function assertCountOnlyTransmitsNoColumn(
  algorithm: Algorithm,
  metadata: Metadata | undefined,
): void {
  if (!countOnlyTransmitsColumn(algorithm, metadata)) return;
  throw new UsageError(COUNT_ONLY_SHAPE_REFUSALS.transmittedColumns);
}

/**
 * The 1-based metadata positions of the DISCLOSED columns whose name is
 * longer than {@link MAX_NAME_LENGTH}, in metadata order -- empty when
 * every disclosed name fits. The single predicate behind every gate on
 * that ceiling, shared by a front end that refuses before transmit and the
 * {@link assertDisclosedNamesCarriable} safety check at prepare time.
 *
 * Scoped to {@link isDisclosedToPartner}: an oversized name on a column
 * that is never sent costs nothing and is often a vendor export the
 * operator cannot rewrite.
 *
 * Counted in UTF-16 code units (`name.length`), the unit every
 * transmitted-name schema bound counts through {@link maxCodeUnits}; a
 * code-point count would pass a name of astral characters those bounds
 * refuse.
 *
 * Positions, not names -- an offending name is by construction too long
 * to include in a message. The position is the entry's place in the
 * METADATA; inferred metadata preserves header order, while a
 * hand-authored block is matched by name and may list entries in any
 * order, so there the position locates the entry in the block itself.
 */
export function overlongDisclosedColumnPositions(
  metadata: Metadata,
): Array<number> {
  return metadata
    .map((column, index) =>
      isDisclosedToPartner(column) && column.name.length > MAX_NAME_LENGTH
        ? index + 1
        : 0,
    )
    .filter((position) => position > 0);
}

// Column names must be unique. Every consumer treats metadata as keyed by
// name (`metadata.find((c) => c.name === ...)`), so a duplicate name makes
// "the metadata for column X" position-dependent -- a `role: ignored` and
// a `role: payload` entry for the same name could resolve differently,
// silently defeating the ignored exclusion. Rejected at the schema; the
// message is static and does not echo the user-controlled name (it can
// hold control/ANSI/bidi bytes).
export const MetadataSchema = z.array(ColumnMetadataSchema).refine(
  (cols) => {
    const names = cols.map((c) => c.name);
    return names.length === new Set(names).size;
  },
  { message: "metadata column names must be unique" },
);

/**
 * Non-throwing parse of a raw value as {@link Metadata}. Snake_case keys
 * (e.g. `is_payload`) are converted to camelCase before validation, so a
 * `metadata` block read straight from YAML/JSON can be passed directly --
 * mirroring {@link safeParseLinkageTerms} and
 * {@link safeParseExchangeSpec}. Honors the "safe" contract for the
 * camelize bounds too: a depth- or node-count-tripping input yields
 * `{ success: false }` rather than throwing (see {@link safeParseCamelized}).
 */
export function safeParseMetadata(raw: unknown) {
  return safeParseCamelized(MetadataSchema, raw);
}

/**
 * {@link safeParseMetadata} for the `metadata` block of a document the reading
 * party WROTE -- an operator's own configuration file. Identical in what it
 * admits, with one addition: a key this schema would drop rather than read is
 * refused ({@link droppedSettingIssues}), as the whole-file read of the same
 * block refuses it, so a command that writes the file back out cannot write it
 * short of a setting the operator stated.
 */
export function safeParseMetadataTheReaderWrote(raw: unknown) {
  return safeParseCamelized(
    MetadataSchema,
    raw,
    undefined,
    (camelized, parsed) => droppedSettingIssues(raw, camelized, parsed),
  );
}

// --- Metadata Inference ------------------------------------------------------
/** @internal */
export interface TypeMeta {
  type: SemanticType;
  aliases: Array<string>;
  /**
   * Names read as this type only where no other column of the header has the
   * type under its name or one of `aliases`.
   */
  shortAliases?: Array<string>;
  role: ColumnRole;
  isPayload: boolean;
}

type TypeMetaMapped = Pick<TypeMeta, "type" | "role" | "isPayload">;

/**
 * The row of a held back type: its names are composed of
 * {@link HELD_BACK_NAME_PARTS}, each of `orders` naming the parts of one form
 * in order, with a `?` after a part a name can leave out.
 *
 * @internal
 */
export interface HeldBackTypeMeta {
  type: HeldBackType;
  orders: ReadonlyArray<string>;
}

/**
 * The key a column name is looked up by in {@link ALIAS_TYPE_META_MAP}: the
 * name lowercased, each `#` read as the word `number`, each run of
 * whitespace, `_`, `-` and `.` collapsed to one `_`, and every character left
 * at either end that is not a letter or digit dropped, so `First Name`, ` first_name.` and `FIRST-NAME` share
 * the key `first_name`, and `SSN #` has the key `ssn_number`. A lookup key
 * only: a column keeps its raw header as its name.
 */
export function columnNameLookupKey(name: string): string {
  return name
    .toLowerCase()
    .replaceAll("#", "_number_")
    .replace(/[\s_.-]+/g, "_")
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
}

/**
 * Lookup keys of identifier names that do not end in `_id` but infer as a
 * name that does. `personalid` is the client column of the HMIS CSV export,
 * and `mrn` a medical record number. The list has the id form of each
 * {@link RUN_TOGETHER_RECORD_NUMBER_LOOKUP_KEYS} name but `idno`, since
 * `idid` names nothing.
 *
 * @internal
 */
export const NAMED_IDENTIFIER_LOOKUP_KEYS: ReadonlySet<string> = new Set([
  "clientid",
  "personid",
  "personalid",
  "patientid",
  "recordid",
  "memberid",
  "mrn",
  "caseid",
  "membershipid",
  "accountid",
  "acctid",
  "participantid",
  "subjectid",
  "customerid",
  "studentid",
  "employeeid",
  "householdid",
  "claimid",
  "policyid",
  "fileid",
  "refid",
  "referenceid",
  "chartid",
  "mrid",
  "encounterid",
  "admissionid",
  "enrollmentid",
  "registrationid",
  "orderid",
  "invoiceid",
  "ticketid",
  "serialid",
]);

/**
 * Endings of a lookup key that ends in a record-number suffix but names no
 * record number, so it infers as any other name absent from the table: a
 * yes/no answer, such as `consent_yes_no`.
 *
 * @internal
 */
export const NOT_RECORD_NUMBER_LOOKUP_KEY_ENDINGS: ReadonlyArray<string> = [
  "yes_no",
  "yesno",
];

/**
 * Lookup keys of record numbers that run `no` into the word before it, which
 * an all-capitals or all-lowercase header such as `RECORDNO` leaves no
 * suffix to find. Each names a record, never a yes/no answer or a count.
 *
 * @internal
 */
export const RUN_TOGETHER_RECORD_NUMBER_LOOKUP_KEYS: ReadonlySet<string> =
  new Set([
    "recordno",
    "caseno",
    "clientno",
    "patientno",
    "memberno",
    "membershipno",
    "accountno",
    "acctno",
    "personno",
    "participantno",
    "subjectno",
    "customerno",
    "studentno",
    "employeeno",
    "householdno",
    "claimno",
    "policyno",
    "fileno",
    "refno",
    "referenceno",
    "chartno",
    "mrno",
    "idno",
    "encounterno",
    "admissionno",
    "enrollmentno",
    "registrationno",
    "orderno",
    "invoiceno",
    "ticketno",
    "serialno",
  ]);

/**
 * The part of a lookup key before a `_number`, `_no` or `number` suffix, or
 * `undefined` when it has none.
 */
function numberSuffixPrefix(lookupName: string): string | undefined {
  return (/^(.+?)_?number$/.exec(lookupName) ??
    /^(.+)_no$/.exec(lookupName))?.[1];
}

/**
 * Whether a column name ends in a record-number suffix: its lookup key ends in
 * `_number`, `_no` or `number` after a character other than `_`, or the raw
 * `name`, less any characters that are not letters or digits at its end, ends in `No` written in camel case
 * (`RecordNo`), which keeps a word that ends in `no`, such as `Casino`, out.
 */
function hasRecordNumberSuffix(name: string, lookupName: string): boolean {
  const prefix = numberSuffixPrefix(lookupName);
  if (prefix !== undefined) return /[^_]/.test(prefix);
  return /[a-z]No[^\p{L}\p{N}]*$/u.test(name);
}

/**
 * What is left of a column name once a `#` before its first letter or digit
 * is left out, with whatever else stands before it, or `undefined` where it
 * has no such `#`.
 */
function nameAfterNumberSign(name: string): string | undefined {
  const [beforeName] = /^[^\p{L}\p{N}]*/u.exec(name) ?? [""];
  return beforeName.includes("#") ? name.slice(beforeName.length) : undefined;
}

/**
 * Whether a column absent from {@link ALIAS_TYPE_META_MAP} infers
 * `type: identifier` by name: its lookup key ends in `_id` or is one of
 * {@link NAMED_IDENTIFIER_LOOKUP_KEYS}, or it is one of them once a `#` before
 * its first letter or digit is left out (`#CaseID`).
 */
function isNamedIdentifierColumn(name: string, lookupName: string): boolean {
  if (lookupName.endsWith("_id")) return true;
  const bareName = nameAfterNumberSign(name);
  return NAMED_IDENTIFIER_LOOKUP_KEYS.has(
    bareName === undefined ? lookupName : columnNameLookupKey(bareName),
  );
}

/**
 * Whether a column absent from {@link ALIAS_TYPE_META_MAP} infers
 * `type: identifier` as a record number: its lookup key is one of
 * {@link RUN_TOGETHER_RECORD_NUMBER_LOOKUP_KEYS}, or its name has a
 * record-number suffix ({@link hasRecordNumberSuffix}) and its lookup key ends
 * in none of {@link NOT_RECORD_NUMBER_LOOKUP_KEY_ENDINGS}.
 */
function isRecordNumberColumn(name: string, lookupName: string): boolean {
  if (RUN_TOGETHER_RECORD_NUMBER_LOOKUP_KEYS.has(lookupName)) return true;
  return (
    !NOT_RECORD_NUMBER_LOOKUP_KEY_ENDINGS.some((ending) =>
      lookupName.endsWith(ending),
    ) && hasRecordNumberSuffix(name, lookupName)
  );
}

/**
 * Whether a column absent from {@link ALIAS_TYPE_META_MAP} infers
 * `type: identifier`: by name ({@link isNamedIdentifierColumn}) or as a
 * record number ({@link isRecordNumberColumn}).
 */
function isUnlistedIdentifierColumn(name: string, lookupName: string): boolean {
  return (
    isNamedIdentifierColumn(name, lookupName) ||
    isRecordNumberColumn(name, lookupName)
  );
}

/** The endings the table's number spellings take ({@link numberSpellings}). */
const NUMBER_ENDINGS: ReadonlyArray<string> = ["number", "no", "num", "nbr"];

/**
 * Every spelling of the `_`-separated parts of `word` with each `_` kept or
 * dropped: `soc_sec_no` gives `soc_sec_no`, `soc_secno`, `socsec_no` and
 * `socsecno`.
 */
function joinings(word: string): Array<string> {
  const [first, ...rest] = word.split("_");
  return rest.reduce(
    (spellings, part) =>
      spellings.flatMap((spelling) => [
        `${spelling}_${part}`,
        `${spelling}${part}`,
      ]),
    [first],
  );
}

/**
 * The lookup keys of each of `words` followed by each of
 * {@link NUMBER_ENDINGS}, with each `_` kept or dropped ({@link joinings}):
 * `home_phone` gives `home_phone_no`, `homephone_no`, `home_phoneno` and
 * `homephoneno`.
 */
function numberSpellings(words: ReadonlyArray<string>): Array<string> {
  return words.flatMap((word) =>
    NUMBER_ENDINGS.flatMap((ending) => joinings(`${word}_${ending}`)),
  );
}

/** Each of `words` with each `_` kept or dropped ({@link joinings}). */
function wordSpellings(words: ReadonlyArray<string>): Array<string> {
  return words.flatMap(joinings);
}

/**
 * The aliases of `type` among `spellings`, each once: every spelling but the
 * type name, which the table lists as a name of its own.
 */
function aliasesOf(type: string, spellings: ReadonlyArray<string>): string[] {
  return [...new Set(spellings)].filter((spelling) => spelling !== type);
}

/**
 * Words for the person a row describes, which an export puts before a column
 * name (`Patient Last Name`). A word that as often means someone else, such as
 * `parent`, `provider` or `subscriber`, is left out.
 *
 * @internal
 */
export const PERSON_WORDS: ReadonlyArray<string> = [
  "patient",
  "pt",
  "client",
  "student",
  "pupil",
  "member",
  "person",
  "participant",
  "applicant",
  "recipient",
  "enrollee",
  "individual",
  "customer",
  "consumer",
  "defendant",
  "offender",
  "inmate",
];

/**
 * Each of `names` after each of {@link PERSON_WORDS}, joined by `_` and with
 * no `_` at all: `last_name` gives `patient_last_name` and `patientlastname`.
 */
function personSpellings(names: ReadonlyArray<string>): Array<string> {
  return PERSON_WORDS.flatMap((word) =>
    names.flatMap((name) => [
      `${word}_${name}`,
      `${word}${name.replaceAll("_", "")}`,
    ]),
  );
}

/** Words whose number spellings the `ssn` row lists. */
const SSN_WORDS: ReadonlyArray<string> = [
  "ssn",
  "ss",
  "social",
  "social_security",
  "soc_sec",
  "social_sec",
  "soc_security",
  "soc",
];

/**
 * Names of a phone column the `phone_number` row lists, each also with its
 * number spellings.
 */
const PHONE_WORDS: ReadonlyArray<string> = [
  "phone",
  "telephone",
  "tel",
  "cell",
  "cell_phone",
  "mobile",
  "mobile_phone",
  "home_phone",
  "work_phone",
  "business_phone",
  "office_phone",
  "day_phone",
  "evening_phone",
  "primary_phone",
  "alt_phone",
  "alternate_phone",
  "contact_phone",
  "main_phone",
  "daytime_phone",
  "personal_phone",
  "secondary_phone",
  "cellular",
  "cellular_phone",
  "land_line",
  "home_telephone",
  "work_telephone",
  "home_tel",
  "work_tel",
  "cell_tel",
  "mobile_tel",
  "phone_home",
  "phone_work",
  "phone_cell",
  "phone_mobile",
  "phone_primary",
  "cell_telephone",
  "mobile_telephone",
  "telephone_home",
  "telephone_work",
  "night_phone",
  "best_phone",
  "preferred_phone",
];

/** The parts of {@link HELD_BACK_NAME_PARTS} but those that are names of
 * {@link ALIAS_TYPE_META_MAP}. */
const HELD_BACK_NAME_WORDS: Readonly<Record<string, ReadonlyArray<string>>> = {
  // The words after the spread are not in `PERSON_WORDS`, whose names are
  // matched on: a file can hold an employee's name beside the person's.
  person: [
    ...PERSON_WORDS,
    "pat",
    "people",
    "mbr",
    "prsn",
    "indv",
    "indiv",
    "ind",
    "recip",
    "bene",
    "benef",
    "beneficiary",
    "beneficiaries",
    "insured",
    "claimant",
    "stu",
    "child",
    "children",
    "chld",
    "kid",
    "youth",
    "minor",
    "infant",
    "baby",
    "babies",
    "newborn",
    "juvenile",
    "juv",
    "arrestee",
    "def",
    "deft",
    "respondent",
    "petitioner",
    "probationer",
    "parolee",
    "party",
    "parties",
    "victim",
    "survivor",
    "decedent",
    "deceased",
    "decd",
    "tenant",
    "guest",
    "veteran",
    "voter",
    "contact",
    "case",
    "household",
    "head_of_household",
    "heads_of_household",
    "hoh",
    "payroll",
    "emp",
    "ee",
    "employee",
    "resident",
  ],
  time: [
    "current",
    "previous",
    "prev",
    "former",
    "prior",
    "permanent",
    "primary",
  ],
  place: [
    "home",
    "street",
    "mailing",
    "mail",
    "postal",
    "residential",
    "residence",
    "res",
    "physical",
    "full",
  ],
  address: ["address", "addr", "street", "street_address", "street_addr"],
  add: ["add"],
  line: ["line", "ln"],
  number: ["1", "2", "3", "4", "number_1", "number_2", "number_3", "number_4"],
  area: ["city_state", "city_state_zip", "city_state_zip_code", "city_st_zip"],
  whole: ["full", "complete", "legal", "current", "full_legal", "legal_full"],
  name: ["name"],
  nm: ["nm", "nam"],
  last: ["last", "last_name", "lname", "surname", "lst", "srnm"],
  first: ["first", "first_name", "fname", "fst", "frst", "1st"],
  and: ["and"],
  initial: ["mi", "m", "middle", "middle_name", "middle_initial"],
  middle: [
    "middle",
    "middle_name",
    "middle_names",
    "middle_nm",
    "mid_name",
    "m_name",
    "middle_initial",
    "middle_init",
  ],
  mi: ["mi"],
  short_name: ["fn", "ln", "initials", "names"],
  maiden: ["maiden"],
  former: ["maiden", "married", "former", "previous", "prev", "prior", "birth"],
  part: ["name", "nm", "first_name", "middle_name", "last_name", "surname"],
  at_birth: ["at_birth"],
  alias: ["alias", "aliases", "aka", "akas", "nickname", "nick_name"],
  preferred: ["preferred"],
  mailing: ["mailing", "mail"],
  work: ["work", "business", "office"],
  physical: ["physical", "residential", "residence", "res", "home"],
  city: ["city", "city_name"],
  zip: ["zip", "zip_code", "zip_5", "postal_code", "post_code"],
  birthplace: [
    "birth_city",
    "city_of_birth",
    "birth_place",
    "place_of_birth",
    "brth_city",
    "brth_place",
  ],
  birth_date: ["brth_dte", "date_of_brth", "dt_of_brth"],
  mmn: ["mmn"],
  before_marriage: [
    "before_marriage",
    "before_first_marriage",
    "prior_to_marriage",
    "prior_to_first_marriage",
  ],
  // Not `partner`, `dep` or `caregiver`, as often an agency, a department or a
  // paid worker.
  relative: [
    "mother",
    "father",
    "parent",
    "parents",
    "guardian",
    "guardians",
    "parent_guardian",
    "parent_or_guardian",
    "guardian_parent",
    "mother_guardian",
    "father_guardian",
    "mom",
    "mum",
    "dad",
    "mthr",
    "fthr",
    "grdn",
    "maternal",
    "paternal",
    "spouse",
    "husband",
    "wife",
    "spouse_partner",
    "spouse_or_partner",
    "domestic_partner",
    "sibling",
    "brother",
    "sister",
    "son",
    "daughter",
    "grandparent",
    "grandmother",
    "grandfather",
    "grandchild",
    "grandson",
    "granddaughter",
    "aunt",
    "uncle",
    "cousin",
    "niece",
    "nephew",
    "relative",
    "family_member",
    "family_contact",
    "dependent",
    "dependant",
    "next_of_kin",
    "nok",
    "emergency_contact",
    "emerg_contact",
    "emer_contact",
    "emrg_contact",
  ],
  kind: [
    "primary",
    "secondary",
    "first",
    "second",
    "other",
    "alternate",
    "alt",
    "legal",
    "custodial",
    "non_custodial",
    "absent",
    "foster",
    "step",
    "biological",
    "bio",
    "birth",
    "natural",
    "adoptive",
    "putative",
    "alleged",
    "maternal",
    "paternal",
    "former",
    "ex",
  ],
  lineage: ["maternal", "paternal"],
  nth: ["1st", "2nd", "first", "second"],
  plural: ["s"],
  // Not `birth`, `former` or `previous`, which after a name make it a former one.
  which: [
    "primary",
    "secondary",
    "first",
    "second",
    "other",
    "alternate",
    "alt",
    "main",
    "best",
    "preferred",
    "current",
    "permanent",
    "legal",
    "custodial",
    "non_custodial",
    "foster",
    "step",
    "biological",
    "adoptive",
    "maternal",
    "paternal",
    "home",
    "street",
    "mailing",
    "mail",
    "postal",
    "residential",
    "residence",
    "physical",
    "work",
    "business",
    "office",
    "personal",
    "cell",
    "mobile",
    "day",
    "daytime",
    "evening",
    "night",
  ],
  contact: ["contact"],
  guarantor: ["guarantor", "caregiver"],
  of: ["of"],
  emergency: ["emergency", "emerg", "emer", "emrg"],
  id_name: [
    "uid",
    "unique_id",
    "unique_identifier",
    "unique_identification_code",
    "state_id",
    "state_identifier",
    "uic",
    "ssid",
    "sasid",
    "lasid",
    "suid",
    "sid",
    "gtid",
    "ncid",
    "emplid",
    "lunch_pin",
    "hmisid",
    "afcarsid",
    "stfcid",
    "lalvoterid",
    "hicn",
    "mbi",
    "edipi",
    "itin",
    "tin",
    "oln",
    "dln",
    "license_plate",
    "lic_plate",
    "driver_license",
    "driver_s_license",
    "driver_licence",
    "driver_s_licence",
    "driver_lic",
    "driver_s_lic",
    "passport",
  ],
  id_word: ["id", "mrn", "identifier"],
  state: ["state"],
  record: [...RUN_TOGETHER_RECORD_NUMBER_LOOKUP_KEYS].map((key) =>
    key.replace(/no$/, ""),
  ),
  document: [
    "alien",
    "dl",
    "hic",
    "identification",
    "msis_identification",
    "license",
    "medicaid",
    "medicare",
    "voter_reg",
    "voter_registration",
  ],
  number_ending: NUMBER_ENDINGS,
  child: ["child", "children", "chld", "kid"],
};

/** The parts of a held back name that can be plural or possessive, unless the
 * part ends the form: `Dependents` is as often a count. */
const PLURAL_NAME_PARTS: ReadonlySet<string> = new Set([
  "person",
  "child",
  "relative",
  "guarantor",
]);

// The lookup key joins words with `_`, so a no-separator spelling such as
// `firstname` is a key of its own and is listed as an alias.
const DEFAULT_COLUMN_TYPES_AND_ALIASES: Array<TypeMeta | HeldBackTypeMeta> = [
  {
    type: "ssn",
    aliases: aliasesOf("ssn", [
      ...wordSpellings([
        "social",
        "social_security",
        "soc_sec",
        "social_sec",
        "soc_security",
        "full_ssn",
        "ssn_full",
        "ssn_9",
      ]),
      ...numberSpellings(SSN_WORDS),
      "ssan",
      "s_s_n",
      "s_s_number",
      "s_s_no",
      "s_s_num",
      "s_s_nbr",
      ...personSpellings(["ssn", "social_security_number"]),
    ]),
    role: "linkage",
    isPayload: false,
  },
  // Not `last4` alone, which is as often the end of a card or account number.
  {
    type: "ssn4",
    aliases: aliasesOf(
      "ssn4",
      wordSpellings([
        "ssn_4",
        "ssn_last_4",
        "ssn_last_four",
        "last_4_ssn",
        "last_four_ssn",
        "last_4_of_ssn",
        "last_four_of_ssn",
        "ssn_l4",
        "l4_ssn",
      ]),
    ),
    role: "linkage",
    isPayload: false,
  },
  {
    type: "common_id",
    aliases: ["commonid", "cin", "medicaid_id", "medicaidid"],
    role: "linkage",
    isPayload: false,
  },
  // Not a maiden, former, birth, preferred or alias name, or a parent's: none
  // is the person's own current name. `former_name` has the first three.
  {
    type: "first_name",
    aliases: aliasesOf("first_name", [
      ...wordSpellings([
        "first_name",
        "f_name",
        "given_name",
        "fore_name",
        "christian_name",
        "first_names",
        "given_names",
        "name_first",
        "name_given",
        "legal_first_name",
        "legal_given_name",
        "current_first_name",
        "1st_name",
        "frst_name",
        "fst_name",
      ]),
      ...personSpellings(["first_name", "firstname", "fname", "given_name"]),
    ]),
    shortAliases: [
      "first",
      ...wordSpellings([
        "first_nm",
        "first_nme",
        "frst_nm",
        "fst_nm",
        "f_nm",
        "nm_first",
      ]),
      ...personSpellings(["first", "first_nm"]),
    ],
    role: "linkage",
    isPayload: false,
  },
  {
    type: "last_name",
    aliases: aliasesOf("last_name", [
      ...wordSpellings([
        "last_name",
        "l_name",
        "sur_name",
        "family_name",
        "last_names",
        "name_last",
        "name_family",
        "legal_last_name",
        "legal_surname",
        "legal_family_name",
        "current_last_name",
        "current_surname",
      ]),
      ...personSpellings(["last_name", "lastname", "lname", "surname"]),
    ]),
    shortAliases: [
      "last",
      ...wordSpellings(["last_nm", "last_nme", "l_nm", "nm_last"]),
      ...personSpellings(["last", "last_nm"]),
    ],
    role: "linkage",
    isPayload: false,
  },
  // An export with a month and a year column uses `birth_day` for the day of
  // the month, so it is left out. `birthday` and `b_day` are written for both,
  // so they give way to a fuller name.
  {
    type: "date_of_birth",
    aliases: aliasesOf("date_of_birth", [
      "dob",
      "d_o_b",
      "d_of_b",
      "dofb",
      "dob_mmddyyyy",
      "dob_yyyymmdd",
      ...wordSpellings([
        "date_of_birth",
        "birth_date",
        "birth_dt",
        "birth_dte",
        "brth_date",
        "brth_dt",
        "bth_date",
        "bth_dt",
        "b_date",
        "date_birth",
        "date_born",
        "dt_of_birth",
        "dt_birth",
        "dob_date",
        "dob_dt",
      ]),
      ...personSpellings([
        "dob",
        "date_of_birth",
        "dateofbirth",
        "birth_date",
        "birthdate",
        "birth_dt",
      ]),
    ]),
    shortAliases: ["birthday", ...wordSpellings(["b_day"])],
    role: "linkage",
    isPayload: false,
  },
  /**
   * Identifier columns are also inferred from the names
   * {@link isUnlistedIdentifierColumn} accepts, which take this row's role
   * and payload default. See {@link inferMetadata}.
   */
  { type: "identifier", aliases: ["id"], role: "identifier", isPayload: false },
  {
    type: "phone_number",
    aliases: aliasesOf("phone_number", [
      ...wordSpellings(PHONE_WORDS),
      ...numberSpellings([...PHONE_WORDS, "ph"]),
      ...wordSpellings(["phone_1", "phone_2", "telephone_1", "telephone_2"]),
      ...personSpellings(["phone", "phone_number"]),
    ]),
    role: "linkage",
    isPayload: false,
  },
  {
    type: "email_address",
    aliases: aliasesOf("email_address", [
      ...wordSpellings([
        "email",
        "e_mail",
        "e_mail_address",
        "email_addr",
        "e_mail_addr",
        "email_1",
        "email_2",
        "personal_email",
        "home_email",
        "work_email",
        "business_email",
        "school_email",
        "primary_email",
        "secondary_email",
        "alternate_email",
        "alt_email",
        "contact_email",
        "preferred_email",
        "personal_email_address",
        "home_email_address",
        "work_email_address",
        "primary_email_address",
        "email_personal",
        "email_home",
        "email_work",
        "email_primary",
      ]),
      ...personSpellings(["email", "email_address"]),
    ]),
    role: "linkage",
    isPayload: false,
  },
  // Number-named columns only: an address-line column (`address`,
  // `street_address`) is an `address_line`, unless the operator types it
  // `street_number`.
  {
    type: "street_number",
    aliases: aliasesOf(
      "street_number",
      numberSpellings([
        "street",
        "house",
        "address",
        "street_address",
        "hse",
        "addr",
      ]),
    ),
    role: "linkage",
    isPayload: false,
  },
  // Not `street`, which often contains the whole address line, or `st_name`,
  // which is as often a state's.
  {
    type: "street_name",
    aliases: aliasesOf(
      "street_name",
      wordSpellings([
        "street_name",
        "street_nm",
        "street_nme",
        "strt_name",
        "strt_nm",
      ]),
    ),
    role: "linkage",
    isPayload: false,
  },
  // Not an address-line column (`address2`), which can contain a care-of name
  // or a PO box instead of a unit.
  {
    type: "unit",
    aliases: aliasesOf("unit", [
      "apartment",
      "apt",
      "suite",
      "ste",
      "apt/unit",
      "unit/apt",
      "apt/suite",
      ...wordSpellings(["apt_unit", "unit_apt", "apartment_unit", "apt_suite"]),
      ...numberSpellings(["unit", "apartment", "apt", "suite"]),
    ]),
    role: "linkage",
    isPayload: false,
  },
  // The address rows from here to `county` leave out a mailing, work or birth
  // place, which is as often not where the person lives.
  {
    type: "city",
    aliases: [
      ...wordSpellings([
        "city_name",
        "city_nm",
        "home_city",
        "residence_city",
        "residential_city",
        "address_city",
        "addr_city",
        "city_of_residence",
      ]),
      ...personSpellings(["city"]),
    ],
    role: "linkage",
    isPayload: false,
  },
  {
    type: "zip_code",
    aliases: aliasesOf("zip_code", [
      "zip",
      "zip/postal_code",
      ...wordSpellings([
        "zip_code",
        "zip_cd",
        "zip_5",
        "zip_9",
        "zip_code_5",
        "zip_code_9",
        "postal_code",
        "postal_cd",
        "post_code",
        "zip_postal_code",
        "home_zip",
        "home_zip_code",
        "residence_zip",
        "residence_zip_code",
        "residential_zip",
        "residential_zip_code",
        "address_zip",
        "addr_zip",
      ]),
      ...personSpellings(["zip", "zip_code"]),
    ]),
    role: "linkage",
    isPayload: false,
  },
  {
    type: "state",
    aliases: [
      "state/province",
      ...wordSpellings([
        "state_code",
        "state_name",
        "state_cd",
        "state_nm",
        "state_abbr",
        "state_abbrv",
        "state_abbreviation",
        "state_province",
        "home_state",
        "residence_state",
        "residential_state",
        "address_state",
        "addr_state",
        "state_of_residence",
      ]),
      ...personSpellings(["state"]),
    ],
    role: "linkage",
    isPayload: false,
  },
  // Not `county_code`, which is as often a FIPS number.
  {
    type: "county",
    aliases: [
      "cnty",
      ...wordSpellings([
        "county_name",
        "county_nm",
        "cnty_name",
        "cnty_nm",
        "home_county",
        "residence_county",
        "residential_county",
        "address_county",
        "county_of_residence",
      ]),
      ...personSpellings(["county"]),
    ],
    role: "linkage",
    isPayload: false,
  },
  // The rows from here are the held back types. Each leaves out the name or
  // address of a staff member or an organization (`provider_name`,
  // `employer_address`) and a name that is as often no person's (`file_name`,
  // `ip_address`). `add` alone is the verb, and `mi` alone also Michigan and
  // miles.
  {
    type: "full_name",
    orders: [
      "person? whole? name",
      "person whole? nm",
      "whole nm",
      "person? name whole",
      "person? whole? name? last and? first initial? name?",
      "person? whole? name? first initial? and? last name?",
    ],
  },
  {
    type: "middle_name",
    orders: ["person? whole? middle", "person? name middle", "person mi"],
  },
  {
    type: "former_name",
    orders: [
      "person? maiden",
      "person? former part",
      "person? part former",
      "person? part at_birth",
      "person? part before_marriage",
    ],
  },
  {
    type: "other_name",
    orders: [
      "person? alias part?",
      "person? preferred part",
      "person? part preferred",
    ],
  },
  {
    type: "address_line",
    orders: [
      "person? time? place? address line? number?",
      "person? address line? number? time? place?",
      "person? address time? place? line? number?",
      "person? place address line? number? time",
      "person time? place? add line? number?",
      "time place? add line? number?",
      "place add line? number?",
      "add line? number",
      "person? time? place? area",
    ],
  },
  {
    type: "mailing_city",
    orders: ["person? mailing address? city", "person? city mailing"],
  },
  {
    type: "mailing_zip",
    orders: ["person? mailing address? zip", "person? zip mailing"],
  },
  { type: "physical_city", orders: ["person? physical address? city"] },
  { type: "physical_zip", orders: ["person? physical address? zip"] },
  { type: "birth_city", orders: ["person? birthplace"] },
  // The names the rows above do not list after a word for the person
  // (`client_mobile`), with other punctuation (`Name (First)`), or abbreviated.
  {
    type: "person_detail",
    orders: [
      "person? matched",
      "person? last nm",
      "person? last name",
      "person? first nm",
      "person? first name",
      "person last",
      "person first",
      "person short_name",
      "person? birth_date",
      "child held ordinal",
    ],
  },
  // What is not sent of a relative ({@link RELATIVE_SENT_ORDERS}). A maternal
  // or paternal last name is as often one of the person's own two.
  {
    type: "relative_detail",
    orders: [
      "person? kind? kind? relative ordinal? relative_held ordinal?",
      "relative_held ordinal? of? kind? kind? relative ordinal?",
      "person? nth? kind? kind? lineage nth? ordinal? name? family_name nth? number_ending? ordinal?",
      "person? nth? kind? family_name ordinal? nth? kind? lineage ordinal?",
      "person? emergency ordinal? person_phone_or_email ordinal?",
      "person? mmn",
    ],
  },
  // Not an ID name after another word (`UserID`, `Provider TIN`), which is as
  // often a staff member's or a program's.
  {
    type: "id_number",
    orders: [
      "person? id_name",
      "state? person id_word",
      "person? record number_ending",
      "person? document number_ending",
    ],
  },
];

/**
 * The forms of a relative's name, phone, address, email or place of birth, which
 * a `direct` run sends unless the name is also one of a {@link HeldBackType}.
 * `emergency` alone also names a hospital's unit.
 *
 * @internal
 */
export const RELATIVE_SENT_ORDERS: ReadonlyArray<string> = [
  "person? kind? kind? relative",
  "person? kind? kind? relative ordinal",
  "person? kind? kind? relative ordinal? relative_sent number_ending? ordinal?",
  "relative_sent number_ending? ordinal? of? kind? kind? relative ordinal?",
  "person? emergency ordinal? phone_or_email number_ending? ordinal?",
  "person? emergency ordinal? name",
];

/**
 * The forms of a part in brackets at the end of a relative's sent name that
 * leave it sent (`Mother Phone (Day)`), beside {@link RELATIVE_SENT_ORDERS}.
 *
 * @internal
 */
export const RELATIVE_BRACKET_ORDERS: ReadonlyArray<string> = [
  "which which? contact?",
  "contact? ordinal",
  "plural",
  "relative_sent number_ending? ordinal?",
];

/** The form of a guarantor's or caregiver's phone, sent though its name ends as
 * a record number's does (`guarantor_phone_number`).
 *
 * @internal
 */
export const GUARANTOR_PHONE_ORDER =
  "person? kind? kind? guarantor ordinal? phone";

/**
 * The lookup table of `types`, keyed by the {@link columnNameLookupKey} of each
 * type name and alias. Throws when two of them share a key, even within one
 * type, so no spelling is listed twice or silently decided by list order.
 *
 * @internal
 */
export function buildAliasTypeMetaMap(
  types: ReadonlyArray<TypeMeta>,
): Record<string, TypeMetaMapped> {
  const map: Record<string, TypeMetaMapped> = {};
  for (const { type, aliases, shortAliases = [], role, isPayload } of types) {
    for (const spelling of [type, ...aliases, ...shortAliases]) {
      const key = columnNameLookupKey(spelling);
      if (Object.hasOwn(map, key))
        throw new Error(
          `column name "${spelling}" (type ${type}) has the lookup key ` +
            `"${key}", which type ${map[key].type} already uses`,
        );
      map[key] = { type, role, isPayload };
    }
  }
  return map;
}

/**
 * Each recognized column name's semantic type, role and payload default, keyed
 * by {@link columnNameLookupKey}.
 */
export const ALIAS_TYPE_META_MAP = buildAliasTypeMetaMap(
  DEFAULT_COLUMN_TYPES_AND_ALIASES.filter((row) => "aliases" in row),
);

/** `name` with each run of characters that are not letters or digits as one
 * `_`, the form {@link heldBackType} compares names in. */
function punctuationAsUnderscore(name: string): string {
  return name.replace(/[^\p{L}\p{N}]+/gu, "_");
}

/** Each name {@link ALIAS_TYPE_META_MAP} gives a matched type that `includes`
 * accepts, once, in the form {@link heldBackType} compares names in. */
function matchedNames(
  includes: (type: SemanticType) => boolean,
): ReadonlyArray<string> {
  return [
    ...new Set(
      Object.entries(ALIAS_TYPE_META_MAP)
        .filter(([, { type, role }]) => role === "linkage" && includes(type))
        .map(([name]) => punctuationAsUnderscore(name)),
    ),
  ];
}

/** Whether `name`, one of the {@link matchedNames}, is another of them after one
 * of {@link PERSON_WORDS}. */
function hasPersonWord(name: string): boolean {
  return PERSON_WORDS.some(
    (word) =>
      name.startsWith(word) &&
      tableTypeMeta(name.slice(word.length).replace(/^_/, "")) !== undefined,
  );
}

const isPhoneOrEmail = (type: SemanticType): boolean =>
  type === "phone_number" || type === "email_address";

/** The matched types that number or date a person, held back of a relative. */
const RELATIVE_HELD_TYPES: ReadonlySet<SemanticType> = new Set<SemanticType>([
  "ssn",
  "ssn4",
  "date_of_birth",
  "common_id",
]);

/**
 * The words each part of a held back name can be, in the form of a lookup key.
 * `matched` is every name {@link ALIAS_TYPE_META_MAP} gives a matched type, and
 * `identifying` those but a state's or county's. The parts after it have no
 * name with a word for the person but in `person_phone_or_email`, and
 * `relative_matched` leaves out the {@link RELATIVE_HELD_TYPES}.
 *
 * @internal
 */
export const HELD_BACK_NAME_PARTS: Readonly<
  Record<string, ReadonlyArray<string>>
> = {
  ...HELD_BACK_NAME_WORDS,
  relative_place: [...HELD_BACK_NAME_WORDS.place, ...HELD_BACK_NAME_WORDS.work],
  matched: matchedNames(() => true),
  identifying: matchedNames((type) => type !== "state" && type !== "county"),
  relative_matched: matchedNames(
    (type) =>
      !RELATIVE_HELD_TYPES.has(type) && type !== "state" && type !== "county",
  ).filter((name) => !hasPersonWord(name)),
  family_name: [
    ...new Set([
      ...HELD_BACK_NAME_WORDS.last,
      ...matchedNames((type) => type === "last_name"),
    ]),
  ].filter((name) => !hasPersonWord(name)),
  phone: matchedNames((type) => type === "phone_number").filter(
    (name) => !hasPersonWord(name),
  ),
  phone_or_email: matchedNames(isPhoneOrEmail).filter(
    (name) => !hasPersonWord(name),
  ),
  person_phone_or_email: matchedNames(isPhoneOrEmail).filter(hasPersonWord),
};

/**
 * The rows of the held back types, whose names {@link heldBackType} reads.
 *
 * @internal
 */
export const HELD_BACK_NAME_ROWS: ReadonlyArray<HeldBackTypeMeta> =
  DEFAULT_COLUMN_TYPES_AND_ALIASES.filter((row) => "orders" in row);

/** A pattern of any of `words`, each written together or apart. */
function anyOf(words: ReadonlyArray<string>): string {
  return `(?:${words.map((word) => word.replaceAll("_", "_?")).join("|")})`;
}

/** A one- or two-digit number, with or without the word `number` before it. */
const ORDINAL_PATTERN = "(?:(?:number_?)?[0-9]{1,2})";

const STATE_OR_COUNTY_NAMES = matchedNames(
  (type) => type === "state" || type === "county",
);

/** The pattern of each part a form names, but the {@link COMPOSED_PARTS}. */
const PART_PATTERNS: Record<string, string> = {
  ...Object.fromEntries(
    Object.entries(HELD_BACK_NAME_PARTS).map(([part, words]) => [
      part,
      anyOf(words),
    ]),
  ),
  ordinal: ORDINAL_PATTERN,
  state_or_county: anyOf(STATE_OR_COUNTY_NAMES),
  relative_state_or_county: anyOf(
    STATE_OR_COUNTY_NAMES.filter((name) => !hasPersonWord(name)),
  ),
  named_id: anyOf(
    [...NAMED_IDENTIFIER_LOOKUP_KEYS].map((key) => key.replace(/id$/, "_id")),
  ),
};
PART_PATTERNS.person = `(?:${PART_PATTERNS.person}|${PART_PATTERNS.child}_?${ORDINAL_PATTERN})`;

/** The pattern of each part of one of {@link HeldBackTypeMeta.orders}, its
 * words written together or apart and those of {@link PLURAL_NAME_PARTS} also
 * plural or possessive. */
function orderPatterns(order: string): Array<string> {
  return order.split(" ").map((token, index, tokens) => {
    const part = token.replace("?", "");
    const plural =
      PLURAL_NAME_PARTS.has(part) && index < tokens.length - 1
        ? "(?:_?s)?"
        : "";
    return `(?:${PART_PATTERNS[part]}${plural}_?)${token.endsWith("?") ? "?" : ""}`;
  });
}

/**
 * The forms of the `held` part, what is left of a name about a relative once
 * the relative is off: each form about the person, where a work address counts
 * too, and each of {@link NAMED_IDENTIFIER_LOOKUP_KEYS}.
 */
const HELD_ORDERS: ReadonlyArray<string> = [
  ...HELD_BACK_NAME_ROWS.filter(({ type }) => type !== "relative_detail")
    .flatMap(({ orders }) => orders)
    .filter((order) => !order.includes("held"))
    .map((order) =>
      order
        .replace("person ", "person? ")
        .replace(/\bplace\b/, "relative_place"),
    ),
  "named_id",
];

const RELATIVE_SENT_TYPES: ReadonlySet<HeldBackType> = new Set<HeldBackType>([
  "full_name",
  "middle_name",
  "other_name",
  "address_line",
  "mailing_city",
  "mailing_zip",
  "physical_city",
  "physical_zip",
  "birth_city",
  "person_detail",
]);

/**
 * The forms of the `relative_sent` part: those of the `held` part that are a
 * name, a phone, an address, an email or a place of birth, with no word for the
 * person but `contact`, since `Guardian Client Name` can be the client's.
 */
const RELATIVE_SENT_PART_ORDERS: ReadonlyArray<string> = [
  ...HELD_BACK_NAME_ROWS.filter(({ type }) => RELATIVE_SENT_TYPES.has(type))
    .flatMap(({ orders }) => orders)
    .filter((order) => !/\b(?:held|birth_date)\b/.test(order))
    .map((order) =>
      order
        .replace(/^person\b\??/, "contact?")
        .replace(/\bplace\b/, "relative_place")
        .replace("matched", "relative_matched"),
    ),
  "work address? city",
  "work address? zip",
];

/** Whether `words` are a state or a county, which alone identifies nobody and
 * whose number is a code. */
function isStateOrCounty(words: string): boolean {
  return isOfOrder(words, "person? state_or_county");
}

const FULL_NAME_ORDERS = HELD_BACK_NAME_ROWS.filter(
  ({ type }) => type === "full_name",
)
  .flatMap(({ orders }) => orders)
  .map((order) => order.replace("person ", "person? "));

const FORMER_ENDING_PATTERN = new RegExp(
  `(?:${["former", "at_birth", "before_marriage"].map((part) => PART_PATTERNS[part]).join("|")})_?$`,
);

/** Whether `words` are a whole name with a word after it that makes it a former
 * one (`Full Name at Birth`). */
function isFormerFullName(words: string): boolean {
  const name = words.replace(FORMER_ENDING_PATTERN, "");
  return (
    name !== words && FULL_NAME_ORDERS.some((order) => isOfOrder(name, order))
  );
}

/** Whether `words` are the `held` part. */
function isHeldPart(words: string): boolean {
  return (
    !isStateOrCounty(words) &&
    (HELD_ORDERS.some((order) => isOfOrder(words, order)) ||
      isFormerFullName(words))
  );
}

const NUMBER_ENDING_PATTERN = new RegExp(`_?${anyOf(NUMBER_ENDINGS)}_?$`);

/** Whether `words` are the `relative_sent` part. */
function isRelativeSentPart(words: string): boolean {
  return RELATIVE_SENT_PART_ORDERS.some((order) => isOfOrder(words, order));
}

/** Whether `words` are the `relative_held` part: the `held` part, with a
 * {@link NUMBER_ENDINGS} word after it or not, where it is not sent. */
function isRelativeHeldPart(words: string): boolean {
  const readings = [words, words.replace(NUMBER_ENDING_PATTERN, "")];
  return readings.some(isHeldPart) && !readings.some(isRelativeSentPart);
}

const PHONE_OR_EMAIL_PATTERN = new RegExp(
  `^${PART_PATTERNS.phone_or_email}_?$`,
);

/** The parts read apart from the form they are in, since one pattern of the
 * whole form takes the engine about 0.1 s to compile. */
const COMPOSED_PARTS: Readonly<Record<string, (words: string) => boolean>> = {
  held: isHeldPart,
  relative_held: isRelativeHeldPart,
  relative_sent: isRelativeSentPart,
  phone_or_email: (words) => PHONE_OR_EMAIL_PATTERN.test(words),
};

/** What tells whether a name is of `order`: one pattern, or, where the order
 * has one of the {@link COMPOSED_PARTS}, a pattern of what stands before that
 * part and one of what stands after it, tried at every place in the name. */
function orderTest(order: string): (words: string) => boolean {
  const patterns = orderPatterns(order);
  const whole = (parts: Array<string>) => new RegExp(`^${parts.join("")}$`);
  const tokens = order.split(" ");
  const index = tokens.findIndex((token) =>
    Object.hasOwn(COMPOSED_PARTS, token),
  );
  if (index === -1) {
    const pattern = whole(patterns);
    return (words) => pattern.test(words);
  }
  const isPart = COMPOSED_PARTS[tokens[index]];
  const before = whole(patterns.slice(0, index));
  const after = whole(patterns.slice(index + 1));
  return (words) => {
    const places = Array.from({ length: words.length + 1 }, (_, at) => at);
    const starts = places.filter((at) => before.test(words.slice(0, at)));
    if (starts.length === 0) return false;
    const ends = places.filter((at) => after.test(words.slice(at)));
    return starts.some((start) =>
      ends.some((end) => start < end && isPart(words.slice(start, end))),
    );
  };
}

const ORDER_TESTS = new Map<string, (words: string) => boolean>();

/** Whether the whole of `words` is a name of `order`. */
function isOfOrder(words: string, order: string): boolean {
  let test = ORDER_TESTS.get(order);
  if (test === undefined) {
    test = orderTest(order);
    ORDER_TESTS.set(order, test);
  }
  return test(words);
}

/**
 * The names whose column is held back whatever stands before them: those
 * {@link ALIAS_TYPE_META_MAP} gives an SSN or date of birth type, but `social`,
 * which ends other words and phrases (`psychosocial`).
 *
 * @internal
 */
export const HELD_BACK_NAME_ENDINGS: ReadonlyArray<string> = Object.entries(
  ALIAS_TYPE_META_MAP,
)
  .filter(([name, { type }]) => {
    const isEnding =
      type === "ssn" || type === "ssn4" || type === "date_of_birth";
    return isEnding && name !== "social";
  })
  .map(([name]) => name);

/**
 * The endings found in one word with what stands before them (`motherssn`).
 * Another short one is not: `jobdate` ends in `bdate`, and `classnum` in
 * `ssnum`.
 */
const RUN_TOGETHER_ENDINGS = HELD_BACK_NAME_ENDINGS.filter((ending) => {
  const joined = ending.replaceAll("_", "");
  return ["ssn", "ssn4", "dob"].includes(joined) || joined.length >= 7;
});

const HELD_BACK_NAME_ENDING_PATTERN = new RegExp(
  `(?:_${anyOf(HELD_BACK_NAME_ENDINGS)}|` + `${anyOf(RUN_TOGETHER_ENDINGS)})$`,
);

const RELATIVE_FIRST_PATTERN = new RegExp(
  `^${orderPatterns("person? kind? kind? relative ordinal?").join("")}(?<=_)`,
);

/** The forms of a relative's state or county, or its number, which is sent. */
const RELATIVE_AREA_ORDERS: ReadonlyArray<string> = [
  "person? kind? kind? relative ordinal? person? state_or_county number_ending?",
  "relative_state_or_county kind? kind? relative ordinal?",
];

function isRelativeArea(words: string): boolean {
  return RELATIVE_AREA_ORDERS.some((order) => isOfOrder(words, order));
}

/** A word for the person and one for someone else with one of `/ & , | ; + \`
 * between them (`Patient/Guardian`). */
const PERSON_OR_RELATIVE_PATTERN = new RegExp(
  `(?<![\\p{L}\\p{N}])${PART_PATTERNS.person}(?:[^\\p{L}\\p{N}]?s)?` +
    `[^\\p{L}\\p{N}]*[/&,|;+\\\\][^\\p{L}\\p{N}]*(?:${PART_PATTERNS.kind}_?){0,2}` +
    `(?:${PART_PATTERNS.relative}|${PART_PATTERNS.emergency}|${PART_PATTERNS.guarantor})` +
    `(?:[^\\p{L}\\p{N}]?s)?(?![\\p{L}\\p{N}])`,
  "u",
);

const RELATIVE_WORD_PATTERN = new RegExp(
  `(?<!\\p{L})${orderPatterns("person? kind? kind? relative").join("")}`,
  "u",
);

const MAIDEN_NAME_PATTERN = /maiden|(?<![^_])mmn(?![^_])/;

/** The last four digits of an SSN at the end of a name, or before a word for a
 * relative there. */
const LAST_4_PATTERN = new RegExp(
  "last_?(?:number_?)?(?:4|four)(?:_?digits)?_?" +
    `(?:(?:of_?)?${orderPatterns("kind? kind? relative ordinal?").join("")})?$`,
);

/** Whether `words` have a word for a relative and are a maiden name or the last
 * four digits of an SSN, whatever else is in them. */
function isRelativeMaidenNameOrLast4(words: string): boolean {
  return (
    (MAIDEN_NAME_PATTERN.test(words) || LAST_4_PATTERN.test(words)) &&
    RELATIVE_WORD_PATTERN.test(words)
  );
}

/** Whether the whole of `words` is a name of {@link RELATIVE_SENT_ORDERS}. */
function isRelativeSentName(words: string): boolean {
  return RELATIVE_SENT_ORDERS.some((order) => isOfOrder(words, order));
}

/** The held back type of the whole of `words`, or of its ending where the whole
 * is no name sent of a relative: `motheraddressnumber` ends in `ssnumber`. */
function heldBackTypeOfWords(words: string): HeldBackType | undefined {
  const type = HELD_BACK_NAME_ROWS.find(({ orders }) =>
    orders.some((order) => isOfOrder(words, order)),
  )?.type;
  if (type !== undefined) return type;
  return HELD_BACK_NAME_ENDING_PATTERN.test(words) && !isRelativeSentName(words)
    ? "person_detail"
    : undefined;
}

/** The held back type of `words`, a name ending in a {@link NUMBER_ENDINGS}
 * word, by what stands before that word: a held back name, an identifier name,
 * a relative (`Dependent Number`), or a matched name but a state's or county's. */
function heldBackTypeOfNumbered(words: string): HeldBackType | undefined {
  const numbered = words.replace(NUMBER_ENDING_PATTERN, "");
  if (
    numbered === words ||
    isStateOrCounty(numbered) ||
    isRelativeSentName(words)
  )
    return undefined;
  if (isRelativeSentName(numbered)) return "relative_detail";
  const type = heldBackTypeOfWords(numbered);
  if (type === "relative_detail") return type;
  return type !== undefined ||
    tableTypeMeta(numbered) !== undefined ||
    isUnlistedIdentifierColumn(numbered, numbered)
    ? "id_number"
    : undefined;
}

/** Whether `words`, a part in brackets at the end of a relative's sent name,
 * leave that name sent. */
function isRelativeSentBracket(words: string): boolean {
  return (
    [...RELATIVE_BRACKET_ORDERS, ...RELATIVE_SENT_ORDERS].some((order) =>
      isOfOrder(words, order),
    ) &&
    !LAST_4_PATTERN.test(words) &&
    !isRelativeHeldPart(words) &&
    heldBackTypeOfWords(words) !== "relative_detail"
  );
}

/**
 * The held back type a lookup key is a name of, or `undefined`. Punctuation
 * inside the name parts its words as a space does (`Name (Last, First)`), a
 * part in brackets is also read as standing first (`Phone (Mother) Home`), and
 * one at the end as left out (`DOB (mm/dd/yyyy)`), unless the name is a
 * relative's with it (`Phone (Mother)`). A relative's name is held back where
 * the part left out is not {@link isRelativeSentBracket} (`Mother Name (SSID)`),
 * and where it can be the person's ({@link PERSON_OR_RELATIVE_PATTERN}). The
 * lookup key has no closing bracket at its end.
 *
 * @internal
 */
export function heldBackType(lookupName: string): HeldBackType | undefined {
  if (Object.hasOwn(ALIAS_TYPE_META_MAP, lookupName)) return undefined;
  const withBracket = bracketReadings(lookupName);
  const [withoutBracket, bracket] = lastBracketParted(lookupName);
  if ([...withBracket, withoutBracket].some(isRelativeMaidenNameOrLast4))
    return "relative_detail";
  const isSentWithBracket = withBracket.some(isRelativeSentName);
  if (isSentWithBracket || isRelativeSentName(withoutBracket)) {
    if (
      PERSON_OR_RELATIVE_PATTERN.test(lookupName) ||
      heldBackTypeOfWords(withoutBracket) === "relative_detail" ||
      !(isSentWithBracket || isRelativeSentBracket(bracket))
    )
      return "relative_detail";
  }
  const readings =
    isSentWithBracket || withBracket.some(isRelativeArea)
      ? withBracket
      : [...withBracket, withoutBracket];
  for (const typeOf of [heldBackTypeOfWords, heldBackTypeOfNumbered])
    for (const words of new Set(readings)) {
      const type = typeOf(words);
      if (type !== undefined) return type;
    }
  return undefined;
}

/** `lookupName` without a part in brackets at its end, and that part, each in
 * the form {@link heldBackType} compares names in. */
function lastBracketParted(lookupName: string): [string, string] {
  const [end, bracket] = /[^\p{L}\p{N}]*[([{]([^()[\]{}]*)$/u.exec(
    lookupName,
  ) ?? ["", ""];
  return [
    punctuationAsUnderscore(
      lookupName.slice(0, lookupName.length - end.length),
    ),
    punctuationAsUnderscore(bracket).replace(/^_/, ""),
  ];
}

/** `lookupName` as it is and with a part in brackets first, each in the form
 * {@link heldBackType} compares names in. */
function bracketReadings(lookupName: string): Array<string> {
  return [
    lookupName,
    lookupName.replace(/^(.*)[([{]([^()[\]{}]*)[)\]}](.*)$/u, "$2_$1_$3"),
  ].map(punctuationAsUnderscore);
}

/**
 * Whether a `direct` run sends a column about a relative, or `undefined` where
 * the column is not about one. Either way it labels no row. It is about a
 * relative where its name, or what is left of it after a `#` before it, is a
 * `relative_detail` or one of {@link RELATIVE_SENT_ORDERS}, or is an identifier
 * name as a whole that has the word for a relative first, set apart by a
 * separator or in camel case (`mother_visit_number`, `MotherVisitNo`). The last
 * is sent only as the number of a relative's state or county
 * (`Mother County Number`).
 */
function isRelativeColumnSent(name: string): boolean | undefined {
  const lookupName = columnNameLookupKey(name);
  const type = heldBackType(lookupName);
  if (type === "relative_detail") return false;
  const readings = [
    ...bracketReadings(lookupName),
    lastBracketParted(lookupName)[0],
  ];
  if (type === undefined && readings.some(isRelativeSentName)) return true;
  const words = camelCaseReadings(name);
  if (
    isUnlistedIdentifierColumn(name, lookupName) &&
    words.some((reading) => RELATIVE_FIRST_PATTERN.test(reading))
  )
    return words.some(isRelativeArea);
  const bareName = nameAfterNumberSign(name);
  return bareName === undefined ? undefined : isRelativeColumnSent(bareName);
}

/** The words of `name`, as written and with its camel case parted. */
function camelCaseReadings(name: string): Array<string> {
  return [name, name.replace(/([\p{Ll}\p{N}])(?=\p{Lu})/gu, "$1_")].map(
    (reading) => punctuationAsUnderscore(columnNameLookupKey(reading)),
  );
}

/**
 * The keys of {@link ALIAS_TYPE_META_MAP} that are
 * {@link TypeMeta.shortAliases}.
 *
 * @internal
 */
export const SHORT_ALIAS_LOOKUP_KEYS: ReadonlySet<string> = new Set(
  DEFAULT_COLUMN_TYPES_AND_ALIASES.flatMap((row) =>
    "aliases" in row ? (row.shortAliases ?? []) : [],
  ).map(columnNameLookupKey),
);

/**
 * The semantic types whose missing column the operator supplies by declaring one
 * in a `metadata` block: most IDs both parties hold go by names
 * {@link inferMetadata} does not recognize.
 */
export const SEMANTIC_TYPES_DECLARED_IN_METADATA: ReadonlySet<SemanticType> =
  new Set<SemanticType>(["common_id"]);

/**
 * Refuse a header holding an empty (zero-length) column name, naming the cause
 * that produced it.
 *
 * `sanitizedPositions` are the 1-based positions the parse removed control
 * characters from (`CSVParseMeta.sanitizedColumnPositions`, `packages/csv/src/file.ts`).
 * An empty position among them held nothing but those characters, so the
 * header-row cause is wrong for it and the removal is stated instead; an
 * empty list gives the header-row cause for every position.
 */
function assertColumnNamesNonEmpty(
  columnNames: ReadonlyArray<string>,
  sanitizedPositions: ReadonlyArray<number>,
): void {
  const emptyPositions = columnNames
    .map((name, index) => (name.length === 0 ? index + 1 : 0))
    .filter((position) => position > 0);
  if (emptyPositions.length === 0) return;

  const sanitized = new Set(sanitizedPositions);
  const strippedEmpty = emptyPositions.filter((position) =>
    sanitized.has(position),
  );
  const plural = emptyPositions.length > 1;
  const strippedPlural = strippedEmpty.length > 1;
  const cause =
    strippedEmpty.length === 0
      ? `a trailing delimiter, a blank cell, or a leading delimiter in the ` +
        `CSV header row produces an unnamed column. Name the ` +
        `column${plural ? "s" : ""}, or remove the empty header ` +
        `field${plural ? "s" : ""}.`
      : strippedEmpty.length === emptyPositions.length
        ? `${plural ? "those names" : "that name"} held nothing but invisible ` +
          `control characters, which this read removes. Give the ` +
          `column${plural ? "s" : ""} ${plural ? "names" : "a name"} made of ` +
          `ordinary characters, and run again.`
        : `column${strippedPlural ? "s" : ""} ${strippedEmpty.join(", ")} ` +
          `held nothing but invisible control characters, which this ` +
          `read removes, and a trailing delimiter, a blank cell, or a ` +
          `leading delimiter in the CSV header row produces the rest. Name ` +
          `every column with ordinary characters, and run again.`;
  throw new UsageError(
    `input column${plural ? "s" : ""} ${emptyPositions.join(", ")} ` +
      `${plural ? "have" : "has"} an empty name. A column used for linkage, ` +
      `identification, or payload must be named; ${cause}`,
  );
}

/**
 * Which default inference gives the columns it does not recognize by name,
 * and the identifier-typed columns after the first:
 *
 * - `declaredOnly` -- an invited or recurring exchange, and the default:
 *   such a column is left out, so it is not declared and never sent, and an
 *   identifier-typed column that is not the record identifier is left out
 *   too. Inference sends no column.
 * - `direct` -- a run on an input file with no invitation or configuration:
 *   such a column is declared `role: payload` and sent, and an
 *   identifier-typed column that is not the record identifier is declared
 *   `role: ignored`, so every column is declared and none is undeclared.
 *
 * A column that gives way to another of its type ({@link givesWay}) is left
 * out or declared as an identifier-typed column after the first is.
 *
 * Under both, no identifier-typed column (`id`, `identifier`, or a name
 * {@link isUnlistedIdentifierColumn} accepts) is sent, and a linkage-key alias
 * is never sent and is matched on only where a linkage key reads it. Nor is an
 * SSN name behind a `#` ({@link ssnTypeMetaBehindNumberSign}). A name of a
 * {@link HeldBackType} is neither sent nor matched on, nor, under `direct`, is
 * one behind a `#` or another identifier's behind a `#`
 * ({@link typeMetaBehindNumberSign}). Under `direct`, a name
 * {@link isUnlistedIdentifierColumn} accepts that is about a relative is held
 * back too, or typed `other` and sent ({@link isRelativeColumnSent}), as is a
 * guarantor's or caregiver's phone ({@link GUARANTOR_PHONE_ORDER}).
 */
export type MetadataInferenceMode = "declaredOnly" | "direct";

/** Options for {@link inferMetadata} and {@link inferMetadataForEveryColumn}. */
export interface InferMetadataOptions {
  /** Defaults to `declaredOnly`. */
  mode?: MetadataInferenceMode;
}

/**
 * Assigns default roles to the columns inference recognizes by name: a name
 * whose {@link columnNameLookupKey} is a key of {@link ALIAS_TYPE_META_MAP},
 * an SSN name behind a `#` ({@link ssnTypeMetaBehindNumberSign}), or a name
 * {@link isUnlistedIdentifierColumn} accepts, which may become
 * this party's identifier. Each column keeps its raw header as its
 * name. Under the default `declaredOnly` mode every other column is left
 * out, so it is not declared and never sent
 * ({@link undeclaredColumnNames} lists them); under `direct` it is declared
 * as payload and sent ({@link MetadataInferenceMode}).
 *
 * The first identifier-typed column in header order that is not only a record
 * number ({@link isRecordNumberColumn}) gets `role: identifier`, used to index
 * observations, and is not sent; with none, the first record number does. A
 * record number is often not unique to one record, so it never outranks a
 * column recognized as an id by name. Every other identifier-typed column is
 * left out under `declaredOnly` and declared `role: ignored` under `direct`.
 * A short name column (`First`) beside a fuller one of its type (`Given Name`),
 * or `#ssn` beside `ssn`, is left out or ignored the same way, so the other is
 * matched on whatever their order ({@link givesWay}).
 * With no identifier-typed column, the run may index by a common ID, once its
 * terms are known (`withCommonIdAsRowLabel`).
 *
 * `sanitizedPositions` are the 1-based positions the CSV parse removed
 * control characters from, so the empty-name refusal below can name the removal
 * as the cause. Required rather than defaulted: an omitted list means "blame the
 * trailing comma", and a read that forgot to thread its own positions would
 * state that wrong cause silently. A caller holding a column list rather than a
 * read of its own passes an empty list, saying so at the call site.
 *
 * @throws {UsageError} when any column name is empty. Downstream name
 *   fields (metadata, payload, wire, exchange-record schemas) all floor at
 *   `.min(1)`, so an inferred empty name would otherwise appear only
 *   later, disclosed and sent before a non-fatal guard silently drops the
 *   audit record at record build. Rejected here instead, at the intake
 *   chokepoint where raw CSV columns become metadata. A {@link UsageError}
 *   so the CLI classifies it as a configuration error (exit 64); the
 *   message names the offending positions only, never the (empty) names.
 */
export function inferMetadata(
  columnNames: Array<string>,
  sanitizedPositions: ReadonlyArray<number>,
  options: InferMetadataOptions = {},
): Metadata {
  const everyColumn = inferMetadataForEveryColumn(
    columnNames,
    sanitizedPositions,
    options,
  );
  if (options.mode === "direct") return everyColumn;
  return everyColumn.filter((column) => column.role !== "ignored");
}

/**
 * {@link inferMetadata} with an entry for every column, in header order: a
 * column that inference does not recognize gets `type: other`, `role:
 * ignored` and `isPayload: false` under the default `declaredOnly` mode, and
 * an identifier-typed column that is not the record identifier, or one that
 * gives way to another of its type, gets `role: ignored` and `isPayload:
 * false` under both. A column of a {@link HeldBackType} gets the entry of an
 * unrecognized one outside `direct`, under both. For an editor that lists every
 * input column so the operator can declare one; a run resolves its metadata
 * through {@link inferMetadata}.
 *
 * @throws {UsageError} as {@link inferMetadata} does.
 */
export function inferMetadataForEveryColumn(
  columnNames: Array<string>,
  sanitizedPositions: ReadonlyArray<number>,
  options: InferMetadataOptions = {},
): Metadata {
  assertColumnNamesNonEmpty(columnNames, sanitizedPositions);
  const direct = (options.mode ?? "declaredOnly") === "direct";

  const result: Metadata = columnNames.map((name) => {
    const typeMeta = direct ? directTypeMeta(name) : recognizedTypeMeta(name);
    if (typeMeta === undefined)
      return direct
        ? { name, type: "other", role: "payload", isPayload: true }
        : { name, type: "other", role: "ignored", isPayload: false };
    const { type, role, isPayload } = typeMeta;
    return { name, type, role, isPayload };
  });

  const namedIdentifierIndex = result.findIndex(
    (column) =>
      column.type === "identifier" && !isRecordNumberOnly(column.name),
  );
  const identifierIndex =
    namedIdentifierIndex !== -1
      ? namedIdentifierIndex
      : result.findIndex((column) => column.type === "identifier");
  const typesNotGivingWay = new Set(
    result
      .filter((column) => !givesWay(column.name))
      .map((column) => column.type),
  );
  return result.map((column, index): ColumnMetadata => {
    const passedOver =
      column.type === "identifier"
        ? index !== identifierIndex
        : givesWay(column.name) && typesNotGivingWay.has(column.type);
    return passedOver
      ? { ...column, role: "ignored", isPayload: false }
      : column;
  });
}

/**
 * Whether a column is passed over where another of its type is not: its name is
 * one of the {@link TypeMeta.shortAliases}, or an SSN name only once a `#`
 * before it is left out.
 */
function givesWay(name: string): boolean {
  const lookupName = columnNameLookupKey(name);
  return Object.hasOwn(ALIAS_TYPE_META_MAP, lookupName)
    ? SHORT_ALIAS_LOOKUP_KEYS.has(lookupName)
    : ssnTypeMetaBehindNumberSign(name) !== undefined;
}

/**
 * Whether a column infers `type: identifier` only as a record number
 * ({@link isRecordNumberColumn}), a `#` before it left out or not, and not by
 * an identifier name.
 */
function isRecordNumberOnly(name: string): boolean {
  const lookupName = columnNameLookupKey(name);
  if (
    Object.hasOwn(ALIAS_TYPE_META_MAP, lookupName) ||
    isNamedIdentifierColumn(name, lookupName)
  )
    return false;
  if (isRecordNumberColumn(name, lookupName)) return true;
  const bareName = nameAfterNumberSign(name);
  return bareName !== undefined && isRecordNumberOnly(bareName);
}

/**
 * The type, role and payload default inference gives a column name, or
 * `undefined` for a name it does not recognize. An SSN name behind a `#` takes
 * the `ssn` row's, and an identifier name outside {@link ALIAS_TYPE_META_MAP}
 * the `identifier` row's.
 */
function recognizedTypeMeta(name: string): TypeMetaMapped | undefined {
  const lookupName = columnNameLookupKey(name);
  return (
    tableTypeMeta(lookupName) ??
    ssnTypeMetaBehindNumberSign(name) ??
    (isUnlistedIdentifierColumn(name, lookupName)
      ? tableTypeMeta("identifier")
      : undefined)
  );
}

/** {@link recognizedTypeMeta}, and {@link HELD_BACK} for any other name of a
 * {@link HeldBackType}, so `pat_phone_number` stays a record number. Outside
 * `direct` such a name gets the entry of an unrecognized one. */
function recognizedOrHeldBack(name: string): TypeMetaMapped | undefined {
  return (
    recognizedTypeMeta(name) ??
    (heldBackType(columnNameLookupKey(name)) !== undefined
      ? HELD_BACK
      : undefined)
  );
}

/** {@link recognizedOrHeldBack} under `direct`, where a relative's ID is held
 * back, a relative's or guarantor's phone number is sent, and a `#` before a
 * name can be left out, as it is in `#idno`, a record number, before `number_id`
 * is read as a name held back. */
function directTypeMeta(name: string): TypeMetaMapped | undefined {
  const isRelativeSent = isRelativeColumnSent(name);
  if (isRelativeSent !== undefined)
    return isRelativeSent ? undefined : HELD_BACK;
  const bareLookupName = columnNameLookupKey(nameAfterNumberSign(name) ?? name);
  if (
    isOfOrder(punctuationAsUnderscore(bareLookupName), GUARANTOR_PHONE_ORDER) &&
    !PERSON_OR_RELATIVE_PATTERN.test(bareLookupName)
  )
    return undefined;
  const typeMeta = recognizedOrHeldBack(name);
  return typeMeta === undefined || typeMeta === HELD_BACK
    ? (typeMetaBehindNumberSign(name) ?? typeMeta)
    : typeMeta;
}

/**
 * What inference gives a column of a {@link HeldBackType}. The type itself
 * stops here: no metadata names one, since a configuration that did would be
 * refused.
 */
const HELD_BACK: TypeMetaMapped = {
  type: "other",
  role: "ignored",
  isPayload: false,
};

/** The entry of {@link ALIAS_TYPE_META_MAP} for a lookup key, or `undefined`. */
function tableTypeMeta(lookupName: string): TypeMetaMapped | undefined {
  // An own-property test: `in` also matches inherited names such as
  // `constructor` and `__proto__`, which have no entry.
  return Object.hasOwn(ALIAS_TYPE_META_MAP, lookupName)
    ? ALIAS_TYPE_META_MAP[lookupName]
    : undefined;
}

/**
 * The `ssn` row's type, role and payload default for a name that row lists
 * once a `#` before it is left out (`#ssn`, `#SSN_No`), or `undefined`.
 */
function ssnTypeMetaBehindNumberSign(name: string): TypeMetaMapped | undefined {
  const bareName = nameAfterNumberSign(name);
  if (bareName === undefined) return undefined;
  const typeMeta = tableTypeMeta(columnNameLookupKey(bareName));
  return typeMeta?.type === "ssn" ? typeMeta : undefined;
}

/**
 * The semantic types other than `ssn` whose value identifies a person, so a
 * column named for one behind a `#` is not sent. The address types other than
 * `zip_code` are left out: `# Unit` and `#City` are as often counts.
 */
const PERSON_IDENTIFYING_TYPES: ReadonlySet<SemanticType> =
  new Set<SemanticType>([
    "ssn4",
    "common_id",
    "first_name",
    "last_name",
    "date_of_birth",
    "phone_number",
    "email_address",
    "zip_code",
  ]);

/**
 * What `direct` inference gives a name it recognizes only once a `#` before it
 * is left out (`#phone`, `#RECORDNO`), or `undefined` where that name is sent.
 * An identifier-typed name takes its own type, so it can label the rows. One
 * of a {@link HeldBackType} or {@link PERSON_IDENTIFYING_TYPES} is held back
 * and not matched on, so the linkage terms do not depend on the `#`.
 */
function typeMetaBehindNumberSign(name: string): TypeMetaMapped | undefined {
  const bareName = nameAfterNumberSign(name);
  if (bareName === undefined) return undefined;
  const typeMeta = recognizedOrHeldBack(bareName);
  if (typeMeta === undefined) return undefined;
  if (typeMeta.type === "identifier") return typeMeta;
  return typeMeta === HELD_BACK || PERSON_IDENTIFYING_TYPES.has(typeMeta.type)
    ? HELD_BACK
    : undefined;
}

/**
 * The input columns `metadata` does not name, in header order: the columns a
 * run neither indexes by nor sends, and matches on only when a standardization
 * transform names one as its input. Shown to the operator before the run
 * connects, so a column can be declared on purpose.
 */
export function undeclaredColumnNames(
  columnNames: ReadonlyArray<string>,
  metadata: Metadata,
): Array<string> {
  const declared = new Set(metadata.map((column) => column.name));
  return columnNames.filter((name) => !declared.has(name));
}

/**
 * The names among `columnNames`, in order, that infer `type: identifier`
 * (`id`, `identifier`, or a name {@link isUnlistedIdentifierColumn}
 * accepts). An empty name is skipped: inference refuses it, and a run's
 * intake has refused it already.
 */
export function identifierTypedColumnNames(
  columnNames: ReadonlyArray<string>,
): Array<string> {
  return inferMetadataForEveryColumn(
    columnNames.filter((name) => name.length > 0),
    [],
  )
    .filter((column) => column.type === "identifier")
    .map((column) => column.name);
}

/** The most undeclared column names one notice lists; an arbitrary working value. */
export const UNDECLARED_COLUMNS_LISTED_MAX = 20;

/**
 * The most times any sink route escapes a warning before showing it: a
 * console-run CLI warning is escaped by the CLI's event, by the console's
 * event relay, and by the seat's warning sink.
 */
const RELAY_ESCAPE_PASSES = 3;

/**
 * The notice naming a run's undeclared input columns
 * ({@link undeclaredColumnNames}) and ending with `remedy`, the fix the front
 * end's own settings take, or `undefined` when there are none. The names are
 * the operator's own header, composed raw for the display sink to escape,
 * each passed through {@link redactPrivateKeyMaterial} first so a key marker
 * in one name costs only that name, not the text composed after it.
 *
 * Lists at most {@link UNDECLARED_COLUMNS_LISTED_MAX} names and counts the
 * rest, and lists fewer when their escaped form would push the message past
 * {@link WARNING_MESSAGE_MAX_DISPLAY_LENGTH}, the cap every warning sink
 * applies after the deepest route's {@link RELAY_ESCAPE_PASSES} escapes, so no
 * sink truncates `remedy` away.
 */
export function describeUndeclaredColumns(
  undeclared: ReadonlyArray<string>,
  remedy: string,
): string | undefined {
  if (undeclared.length === 0) return undefined;
  const plural = undeclared.length > 1;
  const compose = (listed: number): string => {
    const remaining = undeclared.length - listed;
    const names =
      listed === 0
        ? ""
        : `: ${undeclared.slice(0, listed).map(redactPrivateKeyMaterial).join(", ")}` +
          (remaining > 0 ? `, and ${remaining} more` : "");
    return (
      `${undeclared.length} input column${plural ? "s are" : " is"} not sent ` +
      `to your partner because the exchange's column settings do not declare ` +
      `${plural ? "them" : "it"}${names}. ${remedy}`
    );
  };
  // The escaped form is never shorter than its input, so testing each pass
  // before the next keeps an overlong header from being escaped whole just to
  // measure it.
  const fitsEverySink = (message: string): boolean => {
    let text = message;
    for (let pass = 0; pass < RELAY_ESCAPE_PASSES; pass += 1) {
      if (text.length > WARNING_MESSAGE_MAX_DISPLAY_LENGTH) return false;
      text = sanitizeForDisplay(text, { maxLength: Number.POSITIVE_INFINITY });
    }
    return text.length <= WARNING_MESSAGE_MAX_DISPLAY_LENGTH;
  };
  let listed = 0;
  while (
    listed < Math.min(undeclared.length, UNDECLARED_COLUMNS_LISTED_MAX) &&
    fitsEverySink(compose(listed + 1))
  )
    listed += 1;
  return compose(listed);
}

/** The columns `metadata` declares as sent ({@link isDisclosedToPartner}) that
 * an input with `columnNames` does not hold, in metadata order. */
export function missingDeclaredPayloadColumns(
  metadata: Metadata,
  columnNames: ReadonlyArray<string>,
): Array<string> {
  const present = new Set(columnNames);
  return disclosedColumnNames(metadata).filter((name) => !present.has(name));
}

/**
 * Refuse metadata that declares a column as sent ({@link isDisclosedToPartner})
 * when the input does not hold it ({@link missingDeclaredPayloadColumns}),
 * naming each such column, before the run connects. Stands on the metadata and the input header alone.
 *
 * @throws {OperatorConfigError} naming the missing columns, which are this
 *   party's own metadata names.
 */
export function assertDeclaredPayloadColumnsPresent(
  metadata: Metadata,
  columnNames: ReadonlyArray<string>,
): void {
  const missing = missingDeclaredPayloadColumns(metadata, columnNames);
  if (missing.length === 0) return;
  const plural = missing.length > 1;
  throw new OperatorConfigError(
    `the metadata declares ${plural ? "columns" : "a column"} as sent to ` +
      `the partner that the input file does not hold: ${missing.join(", ")}. ` +
      `Add ${plural ? "them" : "it"} to the input file, or set ` +
      `is_payload: false on ${plural ? "their metadata entries" : "its metadata entry"}.`,
  );
}

/**
 * `terms` as this party states them to the partner at the terms exchange:
 * `payload.send` is stated as the columns `metadata` discloses
 * (`isDisclosedToPartner`), so the partner's `payload.receive` is compared
 * against, or filled from, the set this party sends. A present `send` naming
 * exactly those columns is kept as authored, descriptions and order included;
 * one naming any other set is replaced by the disclosed columns, each keeping
 * the description the authored list gave it, and the partner sees the change
 * at the terms exchange. Terms under which no payload moves to the partner
 * state nothing: a count-only (`psi-c`) document, or `output.shareWithPartner`
 * false.
 */
export function termsStatingDeclaredPayloadSend(
  terms: LinkageTerms,
  metadata: Metadata,
): LinkageTerms {
  if (!payloadSendStatedFromMetadata(terms)) return terms;
  const disclosed = disclosedColumnNames(metadata);
  const authored = terms.payload?.send;
  if (
    authored !== undefined &&
    authored.length === disclosed.length &&
    new Set([...authored.map(({ name }) => name), ...disclosed]).size ===
      disclosed.length
  )
    return terms;
  const authoredByName = new Map(
    (authored ?? []).map((column) => [column.name, column]),
  );
  return {
    ...terms,
    payload: {
      ...terms.payload,
      send: disclosed.map((name) => authoredByName.get(name) ?? { name }),
    },
  };
}

/**
 * The names `terms` list in `payload.send` that a run with `metadata` does not
 * send, each once and in list order, so its partner sees them left out
 * ({@link termsStatingDeclaredPayloadSend}). `terms` are the terms as written,
 * before the run states them.
 */
export function listedPayloadSendNotSent(
  terms: LinkageTerms,
  metadata: Metadata,
): string[] {
  if (!payloadSendStatedFromMetadata(terms)) return [];
  const sent = new Set(disclosedColumnNames(metadata));
  const listed = (terms.payload?.send ?? []).map(({ name }) => name);
  return [...new Set(listed)].filter((name) => !sent.has(name));
}

/**
 * `terms` with `payload.send` stated for a comparison made before a run
 * against a partner's terms that request `requested`, their `payload.receive`.
 * An unset `send`, and a present one where `metadata` sends every requested
 * column, are stated as the run states them
 * ({@link termsStatingDeclaredPayloadSend}). Otherwise a present `send` is
 * kept as written, so a caller can take the request it names and then name the
 * columns the metadata does not send. A run without `metadata` infers metadata
 * that sends nothing ({@link inferMetadata}, `declaredOnly`); an unset `send`
 * is then left unset, which the terms comparison reads as sending nothing.
 */
export function termsStatingPayloadSendForRequest(
  terms: LinkageTerms,
  metadata: Metadata | undefined,
  requested: Payload["receive"],
): LinkageTerms {
  if (terms.payload?.send === undefined)
    return metadata === undefined
      ? terms
      : termsStatingDeclaredPayloadSend(terms, metadata);
  const sent = new Set(disclosedColumnNames(metadata ?? []));
  return requested?.every(({ name }) => sent.has(name)) === true
    ? termsStatingDeclaredPayloadSend(terms, metadata ?? [])
    : terms;
}

/** Whether the terms exchange states `terms`' send set from the metadata
 * ({@link termsStatingDeclaredPayloadSend}) rather than sending it as written. */
export function payloadSendStatedFromMetadata(
  terms: Pick<LinkageTerms, "algorithm" | "output">,
): boolean {
  return terms.algorithm !== "psi-c" && terms.output.shareWithPartner;
}

import {
  linkageKeyFieldNames,
  MAX_NAME_LENGTH,
} from "@alcove/linkage-terms/linkageTermsSchema";
import {
  inferMetadata,
  inferMetadataForEveryColumn,
  SEMANTIC_TYPES_DECLARED_IN_METADATA,
} from "@alcove/linkage-terms/metadata";
import {
  CSV_DELIMITER_DETECT,
  separatorInSingleColumn,
  singleColumnDelimiterClause,
} from "@alcove/csv/csvDelimiter";
import {
  chainDetailCauses,
  LinkageTermsUnsatisfiableError,
} from "@alcove/errors/errors";
import { MAX_ERROR_CAUSE_DEPTH } from "@alcove/errors/failureAnnotation";
import {
  decideLinkageTermsVerdict,
  summarizeLinkageShortfall,
} from "@alcove/standardization/linkageSatisfiability";
import { getDefaultStandardization } from "@alcove/standardization/builtInStandardization";
import { matchedFieldColumns } from "@alcove/standardization/standardization";
import {
  keepFirstPartyLineBreaks,
  redactPrivateKeyMaterial,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { clipToRenderedCost } from "@alcove/untrusted-text/sanitizeForDisplay";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { ColumnMetadata, Metadata } from "@alcove/linkage-terms/metadata";
import type { SemanticType } from "@alcove/linkage-terms/semanticType";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";
import type {
  LinkageTermsStanding,
  LinkageTermsVerdict,
} from "@alcove/standardization/linkageSatisfiability";

import { DECLARE_COLUMN_TYPE_DOC_URL } from "../docLinks";

/**
 * Source-specific wording for {@link checkLinkageSatisfiability}. The accept,
 * exchange, and invite entry points share the refusal and the field sanitization
 * but differ in where the terms came from, what proceeding would cost, and how an
 * operator fixes terms their input cannot satisfy.
 */
export interface LinkagePreflightMessaging {
  /** Possessive noun naming the terms' origin in the messages: `"invitation"` on
   * the accept path (the partner's adopted terms), `"configuration"` on the
   * exchange and invite paths (the committed config). */
  source: string;
  /** The configuration file at hand, for the remedy that changes a column's
   * name there, composed raw as the rest of the refusal is. Omitted on the
   * seats that have none. */
  configPath?: string;
  /** Sentence closing the block error's own message, stating what proceeding
   * past this shortfall would cost. The accept and exchange paths are about to
   * run, so both take {@link RUN_BLOCK_CONSEQUENCE}; the invite path mints
   * instead, where what a block prevents is disclosing an invitation rather than
   * running a short exchange. */
  blockConsequence: string;
  /** Clause closing the block error's "To fix:" line after the remedy lead the
   * verdict selects. Accept and exchange point at renegotiating the terms out
   * of band; invite points at the operator's own authoring, since no partner
   * has seen the terms yet. */
  blockRemedy: string;
  /** Where these terms stand between the two parties: selects the standing
   * the library's shortfall fragment states, and whether the keyless refusal's
   * remedy is treated as an agreement or as this operator's own declaration.
   * Accept and exchange hold terms a partner is held to as well; the mint holds
   * none until the invitation it is about to generate is sent. */
  termsStanding: LinkageTermsStanding;
  /** The keyless refusal's remedy lead, for a seat the standing's own lead does
   * not fit. The online mint derives its terms from the input's columns, so
   * neither agreeing nor declaring a key is a step its operator can take;
   * it takes {@link COVER_REQUIRED_FIELD_TYPES}, the lead the shortfall
   * refusal already gives that same operator. Omitted on the seats whose terms
   * are a document someone authored. */
  keylessRemedyLead?: string;
  /** Clause closing the "To fix:" line, in place of {@link blockRemedy}, where
   * a key lacks a column whose type the operator declares and there is no
   * configuration to declare it in: a first acceptance, whose refusal writes
   * none. Omitted on the seats whose configuration exists. */
  noConfigurationRemedy?: string;
}

/**
 * The remedy for a key over a field whose column the operator declares
 * ({@link SEMANTIC_TYPES_DECLARED_IN_METADATA}): the same on every seat that has
 * a configuration, since the type is declared there wherever the terms came
 * from. The field names stand on the detail lines.
 */
const DECLARE_COLUMN_TYPE_REMEDY =
  "In a metadata block of the exchange's configuration, give the column the " +
  `type ${[...SEMANTIC_TYPES_DECLARED_IN_METADATA].join(" or ")} and the ` +
  "role linkage. That block then lists every column the exchange uses. See " +
  `${DECLARE_COLUMN_TYPE_DOC_URL}.`;

/**
 * What follows {@link DECLARE_COLUMN_TYPE_REMEDY} where the type alone leaves
 * open which column a field reads. The block replaces the inferred cleaning
 * whole, so it lists the other fields too.
 */
const BIND_FIELD_REMEDY =
  "In its standardization block, give each common_id field named here an " +
  "entry whose output is the field's name and whose input is its column. That " +
  "block then lists every field the linkage keys read, each with its steps.";

/**
 * What follows {@link DECLARE_COLUMN_TYPE_REMEDY} beside a standardization with
 * no entry for the field, which would then be matched on uncleaned.
 */
const CLEAN_FIELD_REMEDY =
  "In its standardization block, add an entry for the field, with its steps.";

/** A column a configuration lists for another use than the field that its
 * name gives it to, and the type the name gives. */
interface ListedOtherwise {
  listed: ColumnMetadata;
  typeByName: SemanticType;
  /** Every column listed for another use whose name gives it that type. */
  candidates: ReadonlyArray<string>;
}

/**
 * The remedy for the fields whose columns the configuration lists for another
 * use ({@link columnsListedOtherwise}). `cleaningStated` is whether it states a
 * standardization with no entry for such a field, which is then matched on
 * uncleaned.
 */
function relistColumnRemedy(
  columns: ReadonlyArray<ListedOtherwise>,
  cleaningStated: boolean,
): string {
  // Two fields can read one column, such as ssn and ssn4.
  const types = new Map(
    columns.map(({ candidates, typeByName }) => [
      candidates.map(redactPrivateKeyMaterial).join(" or "),
      typeByName,
    ]),
  );
  return (
    "in the metadata block of the exchange's configuration, " +
    [...types]
      .map(
        ([names, type]) =>
          `give ${clipToRenderedCost(names, LEAD_NAME_BUDGET)} the type ` +
          `${type} and the role linkage`,
      )
      .join(", and ") +
    (cleaningStated
      ? ", and add an entry for the field, with its steps, to the " +
        "standardization block"
      : "")
  );
}

/** The blocks of `metadata` and `standardization` that name `column`. */
function blocksNaming(
  column: string,
  metadata: Metadata | undefined,
  standardization: Standardization | undefined,
): string[] {
  return [
    ...(metadata?.some(({ name }) => name === column) ? ["metadata"] : []),
    ...(standardization?.some(({ input }) => input === column)
      ? ["standardization"]
      : []),
  ];
}

/**
 * The remedy for `renamed`, columns that `blocks` of the configuration at
 * `configPath` name and the CSV lacks.
 */
function renameColumnRemedy(
  renamed: ReadonlySet<string>,
  blocks: ReadonlySet<string>,
  configPath: string | undefined,
): string {
  const [column, ...others] = [...renamed].map((name) =>
    clipToRenderedCost(redactPrivateKeyMaterial(name), LEAD_NAME_BUDGET),
  );
  return (
    (others.length === 0
      ? `rename the column in your file back to ${column}, or change ` +
        `${column} to the new name`
      : "rename the columns in your file back to their old names " +
        `(${[column, ...others].join(", ")}), or change each old name to the ` +
        "new one") +
    ` wherever ${configPath ?? "the exchange's configuration"} lists it, ` +
    `under ${[...blocks].join(" and ")}.`
  );
}

/**
 * The remedy in place of {@link renameColumnRemedy} where the header read as
 * one column and the configuration names several the CSV lacks: no renaming
 * makes one column several.
 */
const NAME_SEPARATOR_REMEDY =
  "set the CSV delimiter to your file's separator, or to " +
  `\`${CSV_DELIMITER_DETECT}\` to take it from the file, with ` +
  "--csv-delimiter or csv_delimiter in the configuration, and run again.";

/** `clause` as the start of a sentence. */
function asSentence(clause: string): string {
  return clause.charAt(0).toUpperCase() + clause.slice(1);
}

/** `sentence` as the clause after "To fix:". */
function asClause(sentence: string): string {
  return sentence.charAt(0).toLowerCase() + sentence.slice(1);
}

/**
 * The remedy for a shortfall the input side closes: the columns are what the
 * declared field types resolve from, so a CSV covering them satisfies the key.
 * Shared by the shortfall refusal and by the seats whose terms are derived from
 * those same columns and so have no terms document to correct instead.
 */
export const COVER_REQUIRED_FIELD_TYPES =
  "provide a CSV that covers the required field types";

/**
 * The consequence a block states on the paths whose next step is the exchange
 * itself. Shared rather than written out at each of them, so the accept and
 * exchange refusals cannot drift into describing the same cost differently.
 */
export const RUN_BLOCK_CONSEQUENCE =
  "Running would exchange fewer keys than the agreed terms declare, while " +
  "the exchange record would still name every field those terms reference.";

/**
 * How many cause links a block's name enumeration may occupy. The display
 * boundary walks at most {@link MAX_ERROR_CAUSE_DEPTH} links; each block
 * {@link checkLinkageSatisfiability} raises spends one of them before any name
 * (the summary, with its remedy). A name beyond this budget is not rendered,
 * so the last link reports the overflow instead of naming one more.
 */
const REFUSAL_DETAIL_LINK_BUDGET = MAX_ERROR_CAUSE_DEPTH - 1;

/** The rendered characters each name takes in a block's own message, so that
 * two long names leave its remedy inside the message's display budget. */
const LEAD_NAME_BUDGET = 80;

/**
 * The column each field of `blocking` would read by its name, where `metadata`
 * lists that column with another type or role and so keeps it from the field,
 * by field name.
 */
function columnsListedOtherwise(
  columns: string[],
  terms: LinkageTerms,
  metadata: Metadata | undefined,
  blocking: LinkageTermsVerdict["unsatisfiedFieldColumns"],
): Map<string, ListedOtherwise> {
  const listed = new Map<string, ListedOtherwise>();
  if (metadata === undefined) return listed;
  const inferred = inferMetadata(
    columns.filter((name) => name.length > 0),
    [],
  );
  const typeByName = new Map(inferred.map(({ name, type }) => [name, type]));
  const isListedOtherwise = ({ name, type, role }: ColumnMetadata) =>
    typeByName.has(name) &&
    (role !== "linkage" || type !== typeByName.get(name));
  const byName = matchedFieldColumns(inferred, terms, undefined);
  for (const { field, column, undecided } of blocking) {
    if (column !== undefined || undecided) continue;
    const name = byName.get(field.name);
    const entry = metadata.find((candidate) => candidate.name === name);
    if (entry === undefined || !isListedOtherwise(entry)) continue;
    const type = typeByName.get(entry.name)!;
    listed.set(field.name, {
      listed: entry,
      typeByName: type,
      candidates: metadata
        .filter(
          (candidate) =>
            typeByName.get(candidate.name) === type &&
            isListedOtherwise(candidate),
        )
        .map((candidate) => candidate.name),
    });
  }
  return listed;
}

/** What this CSV lacks for one field a key reads, its names redacted and
 * passed through `name`. `listed` is the field's entry in
 * {@link columnsListedOtherwise}. */
function missingColumnDetail(
  {
    field,
    column,
    undecided,
  }: LinkageTermsVerdict["unsatisfiedFieldColumns"][number],
  listed: ColumnMetadata | undefined,
  name: (redacted: string) => string = (redacted) => redacted,
): string {
  const fieldName = name(redactPrivateKeyMaterial(field.name));
  if (undecided)
    return `nothing states which column of this CSV linkage field ${fieldName} (${field.type}) reads`;
  if (listed !== undefined)
    return (
      `linkage field ${fieldName} (${field.type}) has no column: the ` +
      "configuration's metadata lists " +
      `${name(redactPrivateKeyMaterial(listed.name))} with the type ` +
      `${listed.type} and the role ${listed.role}`
    );
  return column === undefined
    ? `this CSV has no column of type ${field.type} for linkage field ${fieldName}`
    : `this CSV has no column ${name(redactPrivateKeyMaterial(column))}, which linkage field ${fieldName} (${field.type}) reads`;
}

/**
 * Fit an ordered enumeration of labelled detail fragments to
 * {@link REFUSAL_DETAIL_LINK_BUDGET}, replacing the tail the renderer would
 * walk past with one link stating how many entries stand behind it --
 * `MAX_LINKAGE_ENTRIES` bounds the enumeration higher than the renderer walks.
 * `overflowNoun` names what those unread entries are.
 */
function fitDetailLinks(details: string[], overflowNoun: string): string[] {
  if (details.length <= REFUSAL_DETAIL_LINK_BUDGET) return details;
  const shown = REFUSAL_DETAIL_LINK_BUDGET - 1;
  return [
    ...details.slice(0, shown),
    `and ${details.length - shown} more ${overflowNoun} ` +
      `(${details.length} in total)`,
  ];
}

/** The unsatisfied fields of `verdict` that cost it a key. */
function blockingFieldColumns(
  verdict: LinkageTermsVerdict,
): LinkageTermsVerdict["unsatisfiedFieldColumns"] {
  const names = new Set(
    verdict.unsatisfiableKeys.flatMap((key) => linkageKeyFieldNames(key)),
  );
  return verdict.unsatisfiedFieldColumns.filter(({ field }) =>
    names.has(field.name),
  );
}

/** Whether a missing column is supplied by typing one in a metadata block. */
function needsDeclaredType({
  field,
  column,
}: LinkageTermsVerdict["unsatisfiedFieldColumns"][number]): boolean {
  return (
    column === undefined && SEMANTIC_TYPES_DECLARED_IN_METADATA.has(field.type)
  );
}

/** Whether the type alone does not give one of `blocking` a column: `terms`
 * declare several fields of its type, whether or not a key reads each, or the
 * metadata has several columns of it to choose from. */
function needBinding(
  terms: LinkageTerms,
  blocking: LinkageTermsVerdict["unsatisfiedFieldColumns"],
): boolean {
  return blocking.some(
    ({ field: { type }, undecided }) =>
      undecided ||
      terms.linkageFields.filter((field) => field.type === type).length > 1,
  );
}

/**
 * The verdict once the operator declares on this CSV's columns the one `type`
 * its keys lack, for columns that leave every key its own; `undefined` where
 * name inference lacks no such type or no column does that, a header read as
 * one column with a separator in it included. `fields` names each field a key
 * reads that the operator also has to bind to its column ({@link needBinding}).
 */
function gradeWithTypeDeclared(
  columns: string[],
  terms: LinkageTerms,
):
  | {
      type: SemanticType;
      fields: ReadonlyArray<string>;
      verdict: LinkageTermsVerdict;
    }
  | undefined {
  if (columns.length === 1 && /[,;|\t]/.test(columns[0])) return undefined;
  const blocking = blockingFieldColumns(
    decideLinkageTermsVerdict(columns, terms),
  );
  if (!blocking.every(needsDeclaredType)) return undefined;
  const [type, ...otherTypes] = new Set(
    blocking.map(({ field }) => field.type),
  );
  if (type === undefined || otherTypes.length > 0) return undefined;

  const metadata = inferMetadataForEveryColumn(columns, []);
  if (needBinding(terms, blocking)) {
    const read = new Set(
      matchedFieldColumns(metadata, terms, undefined).values(),
    );
    const free = metadata.filter(
      ({ name }) => name.length <= MAX_NAME_LENGTH && !read.has(name),
    );
    if (free.length < blocking.length) return undefined;
    const fields = blocking.map(({ field }) => field.name);
    // Any choice of free columns grades alike, since only presence is read.
    const chosen = free.slice(0, fields.length);
    const typed = metadata.map((column) =>
      chosen.includes(column)
        ? { ...column, type, role: "linkage" as const }
        : column,
    );
    return {
      type,
      fields,
      verdict: decideLinkageTermsVerdict(
        columns,
        terms,
        [
          ...getDefaultStandardization(metadata, terms),
          ...fields.map((output, at) => ({ output, input: chosen[at].name })),
        ],
        typed,
      ),
    };
  }
  // Fields bind by type and role, so one column of each pair answers for the
  // rest. A configuration naming a column past the length limit does not load.
  const candidates = new Map(
    metadata
      .filter(({ name }) => name.length <= MAX_NAME_LENGTH)
      .map((column) => [`${column.type}/${column.role}`, column]),
  );
  for (const candidate of candidates.values()) {
    const verdict = decideLinkageTermsVerdict(
      columns,
      terms,
      undefined,
      metadata.map((column) =>
        column === candidate ? { ...column, type, role: "linkage" } : column,
      ),
    );
    if (verdict.unsatisfiableKeys.length === 0)
      return { type, fields: [], verdict };
  }
  return undefined;
}

/** What the operator sets in the configuration an acceptance writes, before the
 * linkage keys have their columns. */
export interface ColumnSettingsLeft {
  /** The type to declare on a column. */
  types: ReadonlyArray<SemanticType>;
  /** The fields to bind to a column too, where the type alone does not say
   * which one each reads. */
  fields: ReadonlyArray<string>;
}

/**
 * The {@link ColumnSettingsLeft} on this CSV's columns, where the terms are
 * then fully satisfied; empty where they are already or no column so set
 * satisfies them. Graded on name inference, as an acceptance writing its first
 * configuration is.
 */
export function columnSettingsLeft(
  columns: string[],
  terms: LinkageTerms,
): ColumnSettingsLeft {
  const typed = gradeWithTypeDeclared(columns, terms);
  return typed?.verdict.fullySatisfied
    ? { types: [typed.type], fields: typed.fields }
    : { types: [], fields: [] };
}

/** Refuse a header that read as one column and shows its separator
 * ({@link separatorInSingleColumn}). */
export function refuseWrongSeparator(columns: ReadonlyArray<string>): void {
  const separator = separatorInSingleColumn(columns);
  if (separator === undefined) return;
  throw new LinkageTermsUnsatisfiableError(
    "this CSV read as a single column because its fields are separated by " +
      `"${separator}". Set the CSV delimiter to "${separator}", with ` +
      "--csv-delimiter or csv_delimiter in the configuration, and run again.",
  );
}

/**
 * Pre-flight a CSV's `columns` against the linkage `terms` it will be exchanged
 * under: refuse (throw {@link LinkageTermsUnsatisfiableError}, exit 64) unless the
 * terms declare at least one linkage key and this CSV can satisfy every one of
 * them.
 *
 * Grading is @alcove/standardization's {@link decideLinkageTermsVerdict}, the same verdict
 * `prepareForExchange` enforces at the run boundary -- this is advance notice of
 * a refusal that would fire anyway, before any connection or credential. The
 * offline accept and mint paths call no prepare, so here is the only place the
 * refusal lands for them. `messaging` supplies the accept, exchange, and invite
 * paths' source-specific wording so they cannot drift apart; the shortfall
 * itself is phrased by {@link summarizeLinkageShortfall}, behind the first
 * column the CSV lacks. A CSV whose whole header read as one column -- the shape
 * a file separated by something other than the delimiter the read took reaches
 * this check as -- is refused for its separator alone where the header shows it,
 * and takes @alcove/csv's delimiter clause otherwise.
 *
 * @param standardization The committed config's explicit standardization, when
 *   any: an explicit column remap satisfies a field whose semantic type is
 *   otherwise absent. Omit (accept) to use the type-based approximation a party
 *   infers from its own CSV.
 * @param metadata The committed config's explicit metadata, when any: retypes
 *   columns for the type fallback exactly as the exchange does. Omit (accept) to
 *   use name inference.
 */
export function checkLinkageSatisfiability(
  columns: string[],
  terms: LinkageTerms,
  messaging: LinkagePreflightMessaging,
  standardization?: Standardization,
  metadata?: Metadata,
): void {
  let verdict = decideLinkageTermsVerdict(
    columns,
    terms,
    standardization,
    metadata,
  );
  if (verdict.fullySatisfied) return;

  refuseWrongSeparator(columns);

  // A key lacking its column is not graded dead, so where declaring the type
  // leaves only dead keys, the refusal names those: no CSV fixes them.
  if (messaging.noConfigurationRemedy !== undefined) {
    const typed = gradeWithTypeDeclared(columns, terms);
    if (typed !== undefined && typed.verdict.deadKeys.length > 0)
      verdict = typed.verdict;
  }

  if (verdict.keys.length === 0) {
    const lines = [
      (
        `the ${messaging.source}'s linkage terms declare no linkage key, so this ` +
        "exchange has nothing to match on and would produce a result " +
        "indistinguishable from a legitimately empty intersection. " +
        singleColumnDelimiterClause(columns)
      ).trimEnd(),
      // Agreed terms change with the partner, authored ones by this operator.
      `To fix: ${
        messaging.keylessRemedyLead ??
        (messaging.termsStanding === "agreed"
          ? "agree on linkage terms declaring at least one linkage key"
          : "declare at least one linkage key in these terms")
      }, ${messaging.blockRemedy}`,
    ];
    throw keepFirstPartyLineBreaks(
      new LinkageTermsUnsatisfiableError(lines.join("\n")),
      lines,
    );
  }

  // Each name gets its own raw cause link: the renderer escapes each link
  // independently, so batching names into one sentence risks one long name
  // spending the whole link's budget. The first field the CSV lacks a column
  // for leads the message, its names clipped, and has a link of its own only
  // where the clip dropped some of them; the other fields and the dead keys
  // follow. A key is named for its missing column only where no field is. Each
  // name is redacted where it is interpolated, so a private-key marker in one
  // costs that name and not the first-party text composed after it.
  const blockingUnsatisfied = blockingFieldColumns(verdict);
  const listedOtherwise = columnsListedOtherwise(
    columns,
    terms,
    metadata,
    blockingUnsatisfied,
  );
  const missingColumns = blockingUnsatisfied.map((blocking) =>
    missingColumnDetail(
      blocking,
      listedOtherwise.get(blocking.field.name)?.listed,
    ),
  );
  const lead =
    blockingUnsatisfied.length === 0
      ? undefined
      : missingColumnDetail(
          blockingUnsatisfied[0],
          listedOtherwise.get(blockingUnsatisfied[0].field.name)?.listed,
          (name) => clipToRenderedCost(name, LEAD_NAME_BUDGET),
        );
  const details = [
    ...(lead === missingColumns[0] ? missingColumns.slice(1) : missingColumns),
    ...verdict.deadKeys.map(
      (key) =>
        `linkage key that drops every record: ${redactPrivateKeyMaterial(key.name)}`,
    ),
    ...(lead === undefined
      ? verdict.unsatisfiableKeys.map(
          (key) =>
            `linkage key the CSV cannot produce: ${redactPrivateKeyMaterial(key.name)}`,
        )
      : []),
  ];

  // A missing column is fixed in the CSV, unless its type is one a metadata
  // block declares, and a dead key only in the terms.
  const typesToDeclare = new Set(
    blockingUnsatisfied
      .filter(needsDeclaredType)
      .map(({ field }) => field.type),
  );
  const lacksDeclaredType = typesToDeclare.size > 0;
  const declareType =
    lacksDeclaredType && messaging.noConfigurationRemedy === undefined;
  const relisted = blockingUnsatisfied.filter(
    (blocking) =>
      listedOtherwise.has(blocking.field.name) && !needsDeclaredType(blocking),
  );
  const renamed = new Set<string>();
  const renamedIn = new Set<string>();
  for (const { column } of blockingUnsatisfied) {
    if (column === undefined) continue;
    for (const block of blocksNaming(column, metadata, standardization)) {
      renamed.add(column);
      renamedIn.add(block);
    }
  }
  const csvStillCovers = !blockingUnsatisfied.every(
    (blocking) =>
      needsDeclaredType(blocking) ||
      relisted.includes(blocking) ||
      (blocking.column !== undefined && renamed.has(blocking.column)),
  );
  const fixedInConfiguration = relisted.length > 0 || renamed.size > 0;
  const deadKeyRemedy = "correct the cleaning steps those keys declare";
  const remedies: string[] = [];
  if (verdict.unsatisfiableKeys.length > 0) {
    if (relisted.length > 0)
      remedies.push(
        relistColumnRemedy(
          relisted.flatMap(
            ({ field }) => listedOtherwise.get(field.name) ?? [],
          ),
          standardization !== undefined &&
            relisted.some(({ field }) =>
              standardization.every(({ output }) => output !== field.name),
            ),
        ),
      );
    if (!lacksDeclaredType) {
      if (csvStillCovers || !fixedInConfiguration)
        remedies.push(
          fixedInConfiguration
            ? "provide a CSV that covers the other required field types"
            : COVER_REQUIRED_FIELD_TYPES,
        );
    } else if (csvStillCovers)
      remedies.push(
        declareType
          ? "provide a CSV that covers the other required field types"
          : `${COVER_REQUIRED_FIELD_TYPES} other than ` +
              [...typesToDeclare].join(" or "),
      );
    else if (!declareType && !fixedInConfiguration)
      remedies.push(COVER_REQUIRED_FIELD_TYPES);
  }
  if (verdict.deadKeys.length > 0) remedies.push(deadKeyRemedy);
  const closing =
    (lacksDeclaredType ? messaging.noConfigurationRemedy : undefined) ??
    messaging.blockRemedy;
  const separatorHidColumns = columns.length === 1 && renamed.size > 1;
  // A renamed column alone needs no new terms.
  const renameAlone =
    renamed.size > 0 &&
    remedies.length === 0 &&
    !declareType &&
    messaging.termsStanding === "agreed";
  const fieldsToDeclare = blockingUnsatisfied.filter(needsDeclaredType);
  const fieldRemedy = needBinding(terms, fieldsToDeclare)
    ? BIND_FIELD_REMEDY
    : fieldsToDeclare.some(({ field }) =>
          standardization?.every(({ output }) => output !== field.name),
        )
      ? CLEAN_FIELD_REMEDY
      : undefined;
  const remedyLine =
    "To fix: " +
    asClause(
      [
        ...(declareType ? [DECLARE_COLUMN_TYPE_REMEDY] : []),
        ...(declareType && fieldRemedy !== undefined ? [fieldRemedy] : []),
        ...(renamed.size > 0
          ? [
              separatorHidColumns
                ? NAME_SEPARATOR_REMEDY
                : renameColumnRemedy(renamed, renamedIn, messaging.configPath),
            ]
          : []),
        ...(remedies.length > 0
          ? [`${remedies.join(" and ")}, ${closing}`]
          : renameAlone
            ? []
            : [closing]),
      ]
        .map(asSentence)
        .join(" "),
    );

  const shortfall = summarizeLinkageShortfall(verdict, messaging.termsStanding);
  const lines = [
    lead === undefined
      ? `this CSV cannot satisfy every linkage key the ${messaging.source} ` +
        `declares: ${shortfall}. ${messaging.blockConsequence}`
      : (
          `${lead}, so ${shortfall}. ` +
          (separatorHidColumns
            ? "This input read as a single column with the delimiter in " +
              "effect, so its fields may be separated by a different character."
            : singleColumnDelimiterClause(columns))
        ).trimEnd(),
    remedyLine,
  ];
  throw keepFirstPartyLineBreaks(
    new LinkageTermsUnsatisfiableError(lines.join("\n"), {
      cause: chainDetailCauses(
        fitDetailLinks(details, "details of the terms this CSV cannot satisfy"),
        undefined,
      ),
    }),
    lines,
  );
}

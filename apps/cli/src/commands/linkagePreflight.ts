import {
  linkageKeyFieldNames,
  MAX_NAME_LENGTH,
} from "@alcove/linkage-terms/linkageTermsSchema";
import {
  disclosedColumnNames,
  inferMetadata,
  inferMetadataForEveryColumn,
  SEMANTIC_TYPES_DECLARED_IN_METADATA,
} from "@alcove/linkage-terms/metadata";
import { singleColumnDelimiterClause } from "@alcove/csv/csvDelimiter";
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
import { getLogger } from "@alcove/untrusted-text/logger";
import {
  keepFirstPartyLineBreaks,
  redactAndSanitizeForDisplay,
  redactPrivateKeyMaterial,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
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
   * core's shortfall fragment states, and whether the keyless refusal's remedy
   * is treated as an agreement or as this operator's own declaration. Accept
   * and exchange hold terms a partner is held to as well; the mint holds none
   * until the invitation it is about to generate is sent. */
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
  "In its standardization block, give each common_id field named below an " +
  "entry whose output is the field's name and whose input is its column. That " +
  "block then lists every field the linkage keys read, each with its steps.";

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
 * itself is phrased by {@link summarizeLinkageShortfall}, and a CSV whose whole
 * header read as one column takes @alcove/csv's delimiter clause as well -- the shape
 * a file separated by something other than the delimiter the read took reaches
 * this check as.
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
        singleColumnDelimiterClause(columns.length)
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
  // spending the whole link's budget. The fields the CSV lacks a column for
  // lead, since the renderer's depth bound reaches them first and they name
  // what to add; dead keys and unsatisfiable keys follow. Each name is
  // redacted where it is interpolated, so a private-key marker in one costs
  // that name and not the first-party text composed after it.
  const blockingUnsatisfied = blockingFieldColumns(verdict);
  const details = [
    ...blockingUnsatisfied.map(({ field, column, undecided }) => {
      const fieldName = redactPrivateKeyMaterial(field.name);
      if (undecided)
        return `nothing states which column of this CSV linkage field ${fieldName} (${field.type}) reads`;
      return column === undefined
        ? `this CSV has no column of type ${field.type} for linkage field ${fieldName}`
        : `this CSV has no column ${redactPrivateKeyMaterial(column)}, which linkage field ${fieldName} (${field.type}) reads`;
    }),
    ...verdict.deadKeys.map(
      (key) =>
        `linkage key that drops every record: ${redactPrivateKeyMaterial(key.name)}`,
    ),
    ...verdict.unsatisfiableKeys.map(
      (key) =>
        `linkage key the CSV cannot produce: ${redactPrivateKeyMaterial(key.name)}`,
    ),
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
  const csvStillCovers = !blockingUnsatisfied.every(needsDeclaredType);
  const deadKeyRemedy = "correct the cleaning steps those keys declare";
  const remedies: string[] = [];
  if (verdict.unsatisfiableKeys.length > 0) {
    if (!lacksDeclaredType) remedies.push(COVER_REQUIRED_FIELD_TYPES);
    else if (csvStillCovers)
      remedies.push(
        declareType
          ? "provide a CSV that covers the other required field types"
          : `${COVER_REQUIRED_FIELD_TYPES} other than ` +
              [...typesToDeclare].join(" or "),
      );
    else if (!declareType) remedies.push(COVER_REQUIRED_FIELD_TYPES);
  }
  if (verdict.deadKeys.length > 0) remedies.push(deadKeyRemedy);
  const closing =
    (lacksDeclaredType ? messaging.noConfigurationRemedy : undefined) ??
    messaging.blockRemedy;
  const remedyLine = declareType
    ? "To fix: " +
      asClause(
        [
          DECLARE_COLUMN_TYPE_REMEDY,
          ...(needBinding(terms, blockingUnsatisfied.filter(needsDeclaredType))
            ? [BIND_FIELD_REMEDY]
            : []),
          asSentence(
            remedies.length > 0
              ? `${remedies.join(" and ")}, ${messaging.blockRemedy}`
              : messaging.blockRemedy,
          ),
        ].join(" "),
      )
    : `To fix: ${remedies.join(" and ")}, ${closing}`;

  const lines = [
    `this CSV cannot satisfy every linkage key the ${messaging.source} ` +
      `declares: ${summarizeLinkageShortfall(verdict, messaging.termsStanding)}. ` +
      singleColumnDelimiterClause(columns.length) +
      messaging.blockConsequence,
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

/** Which `alcove accept` path is running, selecting the outcome stated. */
export type AcceptMode = "online" | "offline";

/**
 * When the exchange the acceptance configures runs, which the two accept paths
 * answer differently: online, right after the acceptance; offline, at the
 * operator's later `alcove exchange`.
 */
const ACCEPTANCE_OUTCOME: Record<AcceptMode, string> = {
  online: "This acceptance runs that exchange next.",
  offline:
    "Confirming writes the configuration and key file, and the exchange runs " +
    "when you run 'alcove exchange'.",
};

/**
 * Warn, on the ACCEPT path, when this party's input discloses payload columns
 * the invitation declares the inviting party will accept none of. Accept-only:
 * its copy names the invitation.
 *
 * `terms` are the acceptor's own derived terms (`deriveAcceptedLinkageTerms`);
 * a present-but-empty `payload.send` mirrors the inviter declaring it accepts
 * no payload column, while an absent one is reconciled against this party's
 * own disclosure when the exchange runs.
 *
 * Gated on `output.shareWithPartner` (mirrored from the invitation's
 * `expectsOutput`): an inviting party entitled to no result receives no
 * payload, so `assertPayloadSendDisclosed` does not refuse that pair and no
 * warning is due. Metadata resolution mirrors `prepareForExchange`'s own
 * (explicit metadata, else inferred from column names), so this warns exactly
 * where the run's own refusal would; `columnNames` absent (an offline
 * acceptance given no input file) leaves nothing to compare, so no warning
 * fires either.
 *
 * The pair this warns on meets at the terms exchange: this party's terms state
 * the columns its metadata discloses, and the inviting party refuses them there,
 * before any data is sent, unless it takes them on. This warns rather than
 * refuses on both paths, since the disagreement is fixed by editing the
 * configuration this acceptance is about to write; {@link ACCEPTANCE_OUTCOME}
 * states when that exchange runs.
 *
 * Does not cover a NON-EMPTY declared `send` that disagrees with the disclosed
 * set -- a different comparison with different remedies. Column names are
 * escaped per docs/spec/DISPLAY_ESCAPE.md#display-sanitization-escape-format,
 * one per line so a name holding the list separator is not treated as two.
 */
export function warnColumnsTheInvitationWillNotAccept(params: {
  metadata: Metadata | undefined;
  columnNames: string[] | undefined;
  terms: LinkageTerms;
  mode: AcceptMode;
  log: ReturnType<typeof getLogger>;
}): void {
  const { metadata, columnNames, terms, mode, log } = params;
  const send = terms.payload?.send;
  if (send === undefined || send.length > 0) return;
  if (!terms.output.shareWithPartner) return;
  const resolved =
    metadata ??
    // A column list this is handed, not a read of its own: the loader that read
    // the header holds the sanitized positions and refuses an empty name there.
    (columnNames !== undefined ? inferMetadata(columnNames, []) : undefined);
  if (resolved === undefined) return;
  const disclosed = disclosedColumnNames(resolved);
  if (disclosed.length === 0) return;
  log.warn(
    "the invitation declares that the inviting party will accept no payload " +
      "columns, but your input file discloses columns to send:\n" +
      disclosed
        .map((name) => `  - ${redactAndSanitizeForDisplay(name)}`)
        .join("\n") +
      "\nThe inviting party sees these columns as a change to its terms when " +
      "the exchange runs, and the exchange stops before any data is sent " +
      `unless it accepts them. ${ACCEPTANCE_OUTCOME[mode]} Set the ` +
      "metadata for those columns not to transmit (is_payload: false or role " +
      "ignored), or ask your partner for an invitation that accepts them.",
  );
}

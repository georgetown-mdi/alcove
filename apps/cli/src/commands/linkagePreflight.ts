import {
  chainDetailCauses,
  decideLinkageTermsVerdict,
  disclosedColumnNames,
  getLogger,
  inferMetadata,
  keepFirstPartyLineBreaks,
  linkageKeyFieldNames,
  LinkageTermsUnsatisfiableError,
  MAX_ERROR_CAUSE_DEPTH,
  redactAndSanitizeForDisplay,
  redactPrivateKeyMaterial,
  SEMANTIC_TYPES_NO_COLUMN_NAME_INFERS,
  singleColumnDelimiterClause,
  summarizeLinkageShortfall,
} from "@alcove/core";
import type {
  LinkageTerms,
  LinkageTermsStanding,
  Metadata,
  Standardization,
} from "@alcove/core";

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
  /** The steps that give a column a type no column name infers, for a key
   * that needs one: no CSV gives a column that type, so the CSV remedy is
   * replaced. Omitted on a seat whose terms never declare such a key. */
  declareTypeRoute?: DeclareTypeRoute;
}

/**
 * Where and when an operator declares a column's type in a `metadata` block
 * ({@link SEMANTIC_TYPES_NO_COLUMN_NAME_INFERS}). Each step is a whole
 * sentence.
 */
export interface DeclareTypeRoute {
  /** The step before the edit, where the configuration is not yet written. */
  firstStep?: string;
  /** The configuration to edit, as the operator wrote its path. Omitted for
   * the configuration this command runs, named as "the configuration". */
  configPath?: string;
  /** The step after the edit, where the seat's `blockRemedy` does not give
   * it. */
  nextStep?: string;
}

/** A linkage field whose column needs a type only a `metadata` block gives. */
interface FieldNeedingDeclaredType {
  name: string;
  type: string;
}

/** The step for a key whose other required fields a CSV can still cover. */
const COVER_OTHER_REQUIRED_FIELD_TYPES =
  "Provide a CSV that covers the other required field types.";

/**
 * The remedy for keys over `fields`, whose types only a `metadata` block gives
 * a column: add the block where `metadataDeclared` is false, since inference
 * runs only without one and then needs every column listed, else type the
 * columns in it. Each column is named by the field it holds, so no one column
 * is implied to serve several fields. `alsoCoverWithCsv` adds the step for
 * required fields of other types, which a CSV covers.
 */
function declareTypeSteps(
  route: DeclareTypeRoute,
  fields: ReadonlyArray<FieldNeedingDeclaredType>,
  metadataDeclared: boolean,
  alsoCoverWithCsv: boolean,
): string[] {
  const configuration = route.configPath ?? "the configuration";
  const holders = fields.map(
    ({ name, type }) =>
      `the column that holds ${redactPrivateKeyMaterial(name)} type: ${type} and role: linkage`,
  );
  const typed =
    holders.length === 1
      ? holders[0]!
      : `${holders.slice(0, -1).join("; ")}; and ${holders[holders.length - 1]!}`;
  const edit = metadataDeclared
    ? `Give ${typed} in the metadata block of ${configuration}.`
    : `Add a metadata block to ${configuration} that lists every column the ` +
      "exchange uses, each with its type, role, and is_payload, and gives " +
      `${typed}.`;
  return [
    ...(route.firstStep !== undefined ? [route.firstStep] : []),
    edit,
    ...(alsoCoverWithCsv ? [COVER_OTHER_REQUIRED_FIELD_TYPES] : []),
    ...(route.nextStep !== undefined ? [route.nextStep] : []),
  ];
}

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

/**
 * Pre-flight a CSV's `columns` against the linkage `terms` it will be exchanged
 * under: refuse (throw {@link LinkageTermsUnsatisfiableError}, exit 64) unless the
 * terms declare at least one linkage key and this CSV can satisfy every one of
 * them.
 *
 * Grading is core's {@link decideLinkageTermsVerdict}, the same verdict
 * `prepareForExchange` enforces at the run boundary -- this is advance notice of
 * a refusal that would fire anyway, before any connection or credential. The
 * offline accept and mint paths call no prepare, so here is the only place the
 * refusal lands for them. `messaging` supplies the accept, exchange, and invite
 * paths' source-specific wording so they cannot drift apart; the shortfall
 * itself is phrased by {@link summarizeLinkageShortfall}, and a CSV whose whole
 * header read as one column takes core's delimiter clause as well -- the shape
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
  const verdict = decideLinkageTermsVerdict(
    columns,
    terms,
    standardization,
    metadata,
  );
  if (verdict.fullySatisfied) return;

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
  const blockingFieldNames = new Set(
    verdict.unsatisfiableKeys.flatMap((key) => linkageKeyFieldNames(key)),
  );
  const details = [
    ...verdict.unsatisfiedFieldColumns
      .filter(({ field }) => blockingFieldNames.has(field.name))
      .map(({ field, column }) => {
        const fieldName = redactPrivateKeyMaterial(field.name);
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

  // A missing column is fixed in the CSV, unless its type is one only a
  // metadata block gives, and a dead key only in the terms.
  const columnlessBlockingFields = verdict.unsatisfiedFieldColumns.filter(
    ({ field, column }) =>
      column === undefined && blockingFieldNames.has(field.name),
  );
  const fieldsNeedingDeclaredType: FieldNeedingDeclaredType[] = [
    ...new Map(
      columnlessBlockingFields
        .filter(({ field }) =>
          SEMANTIC_TYPES_NO_COLUMN_NAME_INFERS.has(field.type),
        )
        .map(({ field }) => [field.name, field] as const),
    ).values(),
  ];
  const inferableFieldsStillMissing = columnlessBlockingFields.some(
    ({ field }) => !SEMANTIC_TYPES_NO_COLUMN_NAME_INFERS.has(field.type),
  );
  const route =
    fieldsNeedingDeclaredType.length > 0
      ? messaging.declareTypeRoute
      : undefined;
  const deadKeyRemedy = "correct the cleaning steps those keys declare";
  const remedies: string[] = [];
  if (verdict.unsatisfiableKeys.length > 0)
    remedies.push(COVER_REQUIRED_FIELD_TYPES);
  if (verdict.deadKeys.length > 0) remedies.push(deadKeyRemedy);
  const remedyLine =
    route === undefined
      ? `To fix: ${remedies.join(" and ")}, ${messaging.blockRemedy}`
      : "To fix: " +
        asClause(
          [
            ...declareTypeSteps(
              route,
              fieldsNeedingDeclaredType,
              metadata !== undefined,
              inferableFieldsStillMissing,
            ),
            ...(verdict.deadKeys.length > 0
              ? [`${asSentence(deadKeyRemedy)}.`]
              : []),
            asSentence(messaging.blockRemedy),
          ].join(" "),
        );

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

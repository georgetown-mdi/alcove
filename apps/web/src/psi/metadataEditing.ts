import {
  disclosedColumnNames,
  inferMetadata,
} from "@alcove/linkage-terms/metadata";
import {
  matchedFieldColumns,
  withCommonIdAsRowLabel,
} from "@alcove/standardization/standardization";

import type { ColumnMetadata, Metadata } from "@alcove/linkage-terms/metadata";
import type {
  LinkageTerms,
  Payload,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { SemanticType } from "@alcove/linkage-terms/semanticType";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

/**
 * The pure model behind the web metadata grid: the collapsed disclosure control,
 * the semantic-type and disclosure label tables, and the metadata-editing helpers
 * both hosts (the acceptor's Confirm-your-columns step and the inviter's
 * Matching & sharing section) drive their grids from. No React, no I/O -- the single
 * tested boundary, so the disclosure <-> {role, isPayload} mapping is checked here
 * rather than through the UI.
 *
 * Disclosure is expressed as ONE consequence-labeled choice ({@link DisclosureChoice})
 * rather than a raw `role` + `isPayload` pair, so an operator cannot land in a
 * state the control cannot show (e.g. `role: ignored` with `isPayload: true`,
 * which is never sent). The choice sets BOTH fields deterministically -- only
 * `match-sent`, `identifier-sent` and `payload` send -- so the
 * grid's running disclosure summary ({@link disclosedColumnNames}, the same
 * predicate `preparePayload` uses) cannot drift from what actually leaves the
 * machine.
 */

/**
 * The collapsed, consequence-labeled disclosure of a single column, the one
 * control the grid exposes instead of the underlying `{ role, isPayload }`:
 *
 * - `match` -- used to build linkage keys, NOT sent (`role: linkage`, not payload).
 * - `match-sent` -- used to build linkage keys AND transmitted to the partner
 *   for matched rows (`role: linkage`, payload).
 * - `identifier` -- indexes this party's own matched rows, NOT sent
 *   (`role: identifier`, not payload).
 * - `identifier-sent` -- indexes this party's own matched rows AND is
 *   transmitted to the partner (`role: identifier`, payload), so the own result
 *   file still begins with it.
 * - `payload` -- transmitted to the partner for matched rows (`role: payload`,
 *   payload).
 * - `ignored` -- used for nothing: never matched, never indexed, never sent.
 */
export type DisclosureChoice =
  | "match"
  | "match-sent"
  | "identifier"
  | "identifier-sent"
  | "payload"
  | "ignored";

/** Human label for each {@link SemanticType}, so the grid never shows raw
 * snake_case; `other` is labeled as not used for matching, since no linkage
 * field of that type exists to match on. */
export const SEMANTIC_TYPE_LABELS: Record<SemanticType, string> = {
  ssn: "Social Security number",
  ssn4: "Last 4 of Social Security number",
  common_id: "Common ID",
  first_name: "First name",
  last_name: "Last name",
  date_of_birth: "Date of birth",
  identifier: "Unique record identifier",
  phone_number: "Phone number",
  email_address: "Email address",
  street_number: "Street number",
  street_name: "Street name",
  unit: "Apartment or unit number",
  city: "City",
  zip_code: "ZIP code",
  state: "State",
  county: "County",
  other: "Other (not used for matching)",
};

/** `label` as written inside a sentence: lowercase, its all-capitals words
 * such as `ID` and `ZIP` kept. */
export function labelWithinSentence(label: string): string {
  return label.replace(/[A-Z](?=[a-z])/g, (capital) => capital.toLowerCase());
}

/** `label` after the indefinite article it is read with. */
export function withIndefiniteArticle(label: string): string {
  return `${/^[AEIO]/.test(label) ? "an" : "a"} ${label}`;
}

/** Consequence-labeled text for each disclosure choice. The wording states the
 * consequence ("not sent" / "Sent to your partner") so disclosure is conveyed by
 * the label, not by color or by an opaque role name. */
export const DISCLOSURE_LABELS: Record<DisclosureChoice, string> = {
  match: "Used to match - not sent",
  "match-sent": "Used to match - sent to your partner",
  identifier: "Unique record identifier - not sent",
  "identifier-sent": "Unique record identifier - sent to your partner",
  payload: "Sent to your partner",
  ignored: "Ignored",
};

/**
 * The disclosure choices offered for a column of `type`, gated so a nonsensical
 * pairing is unreachable rather than merely discouraged: an `identifier`-typed
 * column is offered `identifier` and `identifier-sent` (not `match`); an `other`
 * column, which cannot be matched, is offered neither `match` nor an identifier
 * choice; every linkage-typed column is offered `match` and `match-sent`. Every
 * type can always be `payload` (sent) or `ignored`.
 */
export function disclosureChoicesForType(
  type: SemanticType,
): Array<DisclosureChoice> {
  if (type === "identifier")
    return ["identifier", "identifier-sent", "payload", "ignored"];
  if (type === "other") return ["payload", "ignored"];
  return ["match", "match-sent", "payload", "ignored"];
}

/** What a `role: linkage` common ID column no linkage key reads is used for:
 * the run labels the result's rows by it, or does nothing with it but send it
 * where it is marked sent. */
export type UnmatchedCommonIdUse = "labels-rows" | "no-key";

/** The two `match` choices as worded for such a column. */
const UNMATCHED_COMMON_ID_LABELS: Record<
  UnmatchedCommonIdUse,
  Pick<typeof DISCLOSURE_LABELS, "match" | "match-sent">
> = {
  "labels-rows": {
    match: DISCLOSURE_LABELS.identifier,
    "match-sent": DISCLOSURE_LABELS["identifier-sent"],
  },
  "no-key": {
    match: "Not in a matching key - not sent",
    "match-sent": "Not in a matching key - sent to your partner",
  },
};

/** The {@link UnmatchedCommonIdUse} of each `role: linkage` common ID column no
 * key of `terms` reads, by column name. `columns` are the input's. */
export function unmatchedCommonIdUses(
  metadata: Metadata,
  columns: ReadonlyArray<string>,
  terms: LinkageTerms,
  standardization: Standardization,
): Map<string, UnmatchedCommonIdUse> {
  const matched = new Set(
    matchedFieldColumns(metadata, terms, standardization).values(),
  );
  const rowLabel = withCommonIdAsRowLabel(
    metadata,
    columns,
    terms,
    standardization,
  ).find(({ role }) => role === "identifier")?.name;
  return new Map(
    metadata
      .filter(
        ({ name, type, role }) =>
          type === "common_id" && role === "linkage" && !matched.has(name),
      )
      .map(({ name }) => [name, name === rowLabel ? "labels-rows" : "no-key"]),
  );
}

/** The grid's wording of `choice` for a column whose
 * {@link unmatchedCommonIdUses} entry is `use`. */
export function disclosureLabel(
  choice: DisclosureChoice,
  use: UnmatchedCommonIdUse | undefined,
): string {
  return use !== undefined && (choice === "match" || choice === "match-sent")
    ? UNMATCHED_COMMON_ID_LABELS[use][choice]
    : DISCLOSURE_LABELS[choice];
}

/**
 * The options the grid's use control offers for `column`, worded by its
 * {@link unmatchedCommonIdUses} entry, `use`. A column a configuration gave
 * `role: identifier` is offered the identifier choices beside its type's own,
 * so its current choice is listed.
 */
export function disclosureOptions(
  column: ColumnMetadata,
  use: UnmatchedCommonIdUse | undefined,
): Array<{ value: DisclosureChoice; label: string }> {
  const choices = disclosureChoicesForType(column.type);
  if (column.role === "identifier" && !choices.includes("identifier"))
    choices.unshift("identifier", "identifier-sent");
  return choices.map((choice) => ({
    value: choice,
    label: disclosureLabel(choice, use),
  }));
}

/** The collapsed disclosure choice a column currently sits at, read from its
 * `role`, and for a linkage or identifier column also from `isPayload`. A
 * `payload` or `ignored` column's `isPayload` is not consulted: after
 * {@link normalizeForEditor} it is a pure function of the role, which makes
 * the control a faithful inverse of {@link applyDisclosure}. */
export function disclosureOf(column: ColumnMetadata): DisclosureChoice {
  switch (column.role) {
    case "identifier":
      return column.isPayload ? "identifier-sent" : "identifier";
    case "payload":
      return "payload";
    case "ignored":
      return "ignored";
    case "linkage":
      return column.isPayload ? "match-sent" : "match";
  }
}

/** Apply a disclosure choice to a column, setting BOTH `role` and `isPayload`
 * deterministically. `isPayload` is `true` for exactly the three sending
 * choices, `match-sent`, `identifier-sent` and `payload` -- the property that keeps
 * {@link disclosedColumnNames} (and so the disclosure summary) equal to what
 * `preparePayload` transmits. */
export function applyDisclosure(
  column: ColumnMetadata,
  choice: DisclosureChoice,
): ColumnMetadata {
  switch (choice) {
    case "match":
      return { ...column, role: "linkage", isPayload: false };
    case "match-sent":
      return { ...column, role: "linkage", isPayload: true };
    case "identifier":
      return { ...column, role: "identifier", isPayload: false };
    case "identifier-sent":
      return { ...column, role: "identifier", isPayload: true };
    case "payload":
      return { ...column, role: "payload", isPayload: true };
    case "ignored":
      return { ...column, role: "ignored", isPayload: false };
  }
}

/**
 * The grid's starting metadata for a file just read: every column's
 * `isPayload` re-derived from its choice, so a `payload` or `ignored` column
 * sends exactly when its role does. A linkage or identifier column keeps the
 * `isPayload` it has, so a column a configuration declares sent stays sent.
 */
export function normalizeForEditor(metadata: Metadata): Metadata {
  return metadata.map((column) =>
    applyDisclosure(column, disclosureOf(column)),
  );
}

/**
 * The disclosure choice a column lands on when retyped to `type`. A choice
 * still valid for `type` is kept (a sent `payload` column stays sent), except
 * `ignored` retyped to a matchable type (a linkage type or `identifier`),
 * which promotes to that type's natural choice rather than staying inert.
 * Otherwise falls back to the natural choice for `type` (`match`,
 * `identifier`, or `ignored` for `other`) -- never `payload`, so a type
 * change alone never starts disclosing a column.
 */
function chooseDisclosureForType(
  column: ColumnMetadata,
  type: SemanticType,
): DisclosureChoice {
  const allowed = disclosureChoicesForType(type);
  const current = disclosureOf(column);
  // The type's natural usable, not-sent resting state. `other` cannot be matched,
  // so its natural state is `ignored`.
  const natural: DisclosureChoice =
    type === "other"
      ? "ignored"
      : type === "identifier"
        ? "identifier"
        : "match";
  // Keep a still-valid current choice, but treat `ignored` as not-preserved when
  // retyping to a matchable type (so it promotes rather than no-ops). Order
  // matters: this keep-branch wins for `payload`, so a sent column stays sent.
  if (allowed.includes(current) && !(current === "ignored" && type !== "other"))
    return current;
  return natural;
}

/**
 * Demote every `identifier` column other than `keptColumn` to `ignored`, so at
 * most one identifier survives. A no-op unless `keptColumn` is (now) the
 * identifier, so an inferred two-identifier seed the operator has not touched
 * is left alone. Demoting to `ignored` (not `payload`) keeps a displaced
 * column from being silently transmitted; the demoted names are returned so
 * the caller can announce the displacement.
 */
function enforceSingleIdentifier(
  metadata: Metadata,
  keptColumn: string,
): { metadata: Metadata; demotedIdentifiers: Array<string> } {
  const kept = metadata.find((column) => column.name === keptColumn);
  if (kept?.role !== "identifier") return { metadata, demotedIdentifiers: [] };
  const demotedIdentifiers: Array<string> = [];
  const next = metadata.map((column) => {
    if (column.name === keptColumn || column.role !== "identifier")
      return column;
    demotedIdentifiers.push(column.name);
    return applyDisclosure(column, "ignored");
  });
  return { metadata: next, demotedIdentifiers };
}

/**
 * Set one column's disclosure choice, enforcing the single-identifier rule:
 * choosing `identifier` or `identifier-sent` demotes every other `identifier`
 * column to `ignored` (via {@link enforceSingleIdentifier}) so at most one
 * survives. Returns the new metadata and the demoted names so the caller can
 * announce the displacement; the input is not mutated.
 */
export function setColumnDisclosure(
  metadata: Metadata,
  columnName: string,
  choice: DisclosureChoice,
): { metadata: Metadata; demotedIdentifiers: Array<string> } {
  const applied = metadata.map((column) =>
    column.name === columnName ? applyDisclosure(column, choice) : column,
  );
  return enforceSingleIdentifier(applied, columnName);
}

/**
 * Set one column's semantic type, keeping the disclosure choice across the
 * change ({@link chooseDisclosureForType}), then enforcing the
 * single-identifier rule as in {@link setColumnDisclosure} -- a retype to the
 * identifier type can newly land a column on that role. Returns the new
 * metadata and any demoted identifier names so the caller can announce the
 * displacement.
 */
export function setColumnType(
  metadata: Metadata,
  columnName: string,
  type: SemanticType,
): { metadata: Metadata; demotedIdentifiers: Array<string> } {
  const applied = metadata.map((column) =>
    column.name === columnName
      ? applyDisclosure(
          { ...column, type },
          chooseDisclosureForType(column, type),
        )
      : column,
  );
  return enforceSingleIdentifier(applied, columnName);
}

/**
 * Bind a column to a missing linkage field for the "Map a column to each
 * missing field" quick-fix: set its semantic `type` and force the `match`
 * disclosure (`role: linkage`, not sent). Not {@link setColumnType}: that
 * helper preserves an existing disclosure across a type change, which would
 * leave a `payload`-inferred column stuck at `payload` and the field
 * unsatisfiable. A column already of the type and used to match is left as it
 * is, sent or not. No single-identifier enforcement is needed -- `match` is
 * never the identifier role.
 */
export function setColumnTypeForMatching(
  metadata: Metadata,
  columnName: string,
  type: SemanticType,
): Metadata {
  return metadata.map((column) =>
    column.name === columnName &&
    (column.type !== type || column.role !== "linkage")
      ? applyDisclosure({ ...column, type }, "match")
      : column,
  );
}

/** Whether a metadata set declares more than one `identifier` column, which the
 * single-identifier rule forbids. The mutators ({@link setColumnDisclosure},
 * {@link setColumnType}) never CREATE this state -- both demote the others when a
 * column becomes the identifier -- but `inferMetadata` can SEED it (an `id` and an
 * `identifier` column both infer to `role: identifier`), so the grid reports it
 * as a live error and the host gates launch on it until the operator picks one. */
export function hasMultipleIdentifiers(metadata: Metadata): boolean {
  return metadata.filter((column) => column.role === "identifier").length > 1;
}

/** `metadata` with every record identifier column set not sent, its stored
 * role kept. `labelingRows` is the same columns as the run labels the result's
 * rows, where a common ID stored as `role: linkage` can be the record
 * identifier. An operator's choice or an opened configuration can set the
 * record identifier sent, and a count-only exchange sends no column, so
 * choosing count-only applies this. */
export function withIdentifiersNotSent(
  metadata: Metadata,
  labelingRows: Metadata,
): Metadata {
  const identifiers = new Set(
    labelingRows
      .filter((column) => column.role === "identifier")
      .map((column) => column.name),
  );
  return metadata.map((column) =>
    identifiers.has(column.name)
      ? applyDisclosure(
          column,
          column.role === "linkage" ? "match" : "identifier",
        )
      : column,
  );
}

/**
 * The columns the quick (name-only) invite path sends to the partner for a
 * file with these column names. Composes the same two primitives the
 * inviter's quick-path exchange runs on -- {@link inferMetadata} filtered by
 * {@link disclosedColumnNames} -- so this cannot drift from what the quick
 * path actually transmits.
 */
export function quickInviteDisclosedColumns(
  columns: Array<string>,
): Array<string> {
  // A column list this is handed, not a read of its own: the seat that read the
  // header refuses an empty name before offering these columns.
  return disclosedColumnNames(inferMetadata(columns, []));
}

/**
 * Author the `terms.payload.send` data dictionary from the columns `metadata`
 * discloses, or `undefined` when it discloses none (no empty payload block is
 * minted). The send list is exactly {@link disclosedColumnNames} over
 * `metadata` -- the same predicate {@link preparePayload} transmits on -- so
 * the declared dictionary matches what leaves the machine. Never authors
 * `receive`: an inviter does not know the partner's schema, so it declares
 * only its own send; the acceptor mirrors this send into its own receive.
 *
 * Shared by both invite paths (`buildAdvancedTerms` over edited metadata,
 * `generateInvitation` over inferred metadata) so neither can drift in what
 * it declares.
 */
export function payloadSendForMetadata(
  metadata: Metadata,
): Payload | undefined {
  const sent = disclosedColumnNames(metadata);
  if (sent.length === 0) return undefined;
  return { send: sent.map((name) => ({ name })) };
}

export { disclosedColumnNames };

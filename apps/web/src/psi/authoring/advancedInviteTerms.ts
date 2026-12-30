import {
  DEFAULT_LINKAGE_RULE_SET,
  authoredLinkageFields,
  getDefaultLinkageTerms,
} from "@alcove/standardization/builtInLinkageTerms";
import { decideLinkageTermsVerdict } from "@alcove/standardization/linkageSatisfiability";
import { referencedLinkageFieldNames } from "@alcove/linkage-terms/linkageTermsSchema";

import { normalizeLinkageTermsText } from "../linkageTermsText";
import { payloadSendForMetadata } from "../metadataEditing";

import { draftUnderBuiltNames } from "./commonIdFieldName";
import { outputForDirection } from "./advancedInviteTypes";

import type {
  LinkageField,
  LinkageKey,
  LinkageTerms,
  Payload,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type {
  Metadata,
  OwnColumnSelection,
} from "@alcove/linkage-terms/metadata";
import type { ExchangeDataSpec } from "@alcove/exchange/exchange";
import type { LinkageKeyFitness } from "@alcove/standardization/linkageSatisfiability";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

import type { AdvancedInviteDraft, DraftKey } from "./advancedInviteTypes";

/**
 * The linkage-terms mapping: turn a draft into the {@link LinkageTerms} it
 * represents, and assemble the inviter's own {@link ExchangeDataSpec} from those
 * terms. Pure -- no validation. {@link validateAdvancedInvite} runs the built terms
 * through the library schema, which stays the single validation source.
 */

/** Whether `constraints` is an empty object (`{}`) -- a present key declaring nothing.
 * Its canonical form differs from an absent key, so the faithful import round-trip
 * preserves it verbatim for a field whose type has no default constraint rather than
 * dropping it, which would move the agreement hash and trip the refuse-on-import guard.
 * See {@link reconcileImportedFields}. */
function isEmptyConstraints(constraints: unknown): boolean {
  return (
    typeof constraints === "object" &&
    constraints !== null &&
    !Array.isArray(constraints) &&
    Object.keys(constraints).length === 0
  );
}

/**
 * The linkage fields an IMPORTED draft re-emits, reconciled against the imported
 * `linkageFields` declaration so an import-then-regenerate round-trip preserves its
 * field ORDER and any declared-but-unreferenced field. Drives {@link buildAdvancedTerms}
 * only when {@link AdvancedInviteDraft.importedLinkageFields} is set; the guided/expert/
 * seed paths keep the plain referenced-filter derivation. The four branches are handled
 * inline below; the empty-constraints type guard is the one non-obvious step.
 */
function reconcileImportedFields(
  imported: ReadonlyArray<LinkageField>,
  draftKeys: ReadonlyArray<DraftKey>,
  authored: ReadonlyArray<LinkageField>,
  referenced: ReadonlySet<string>,
  holdConstraints: boolean,
): Array<LinkageField> {
  const authoredByName = new Map(authored.map((field) => [field.name, field]));
  const referencedByAnyKey = referencedLinkageFieldNames(
    draftKeys.map((entry) => entry.key),
  );
  const result: Array<LinkageField> = [];
  const emitted = new Set<string>();
  for (const field of imported) {
    if (referenced.has(field.name)) {
      const authoredField = authoredByName.get(field.name);
      // Not derivable from the inviter's columns: leave it undeclared so the
      // referencing key dangles and blocks (lockstep with keyIsSupplyable). A
      // condition's field is declared after, by withColumnlessConditionFields.
      if (authoredField === undefined) continue;
      // Emit the editor's authored field (type-default constraints), except preserve a
      // benign empty `constraints: {}` verbatim, or the imported field's own
      // constraints where a configuration opened in the console holds them -- and
      // only when the imported field's TYPE also agrees with the authored field's: the
      // referential-integrity refine checks a field's NAME only, so without this guard
      // a type-confused field could be committed with a type the inviter's column does
      // not back. A type mismatch falls through to the authored field.
      const keepImported =
        field.type === authoredField.type &&
        (holdConstraints ||
          (isEmptyConstraints(field.constraints) &&
            authoredField.constraints === undefined));
      result.push(keepImported ? field : authoredField);
      emitted.add(field.name);
    } else if (!referencedByAnyKey.has(field.name)) {
      // Declared but referenced by no key: inert, preserved verbatim.
      result.push(field);
      emitted.add(field.name);
    }
    // else: referenced only by a disabled key -> dropped (disable-and-show).
  }
  for (const field of authored) {
    if (referenced.has(field.name) && !emitted.has(field.name)) {
      result.push(field);
      emitted.add(field.name);
    }
  }
  return result;
}

/**
 * The field list a key condition's field takes its declaration from: the
 * imported document's where it declares the field, else the built-in field
 * set's. `undefined` where neither declares it.
 */
function conditionFieldSource(
  name: string,
  importedFields: ReadonlyArray<LinkageField> | undefined,
): ReadonlyArray<LinkageField> | undefined {
  return [importedFields, DEFAULT_LINKAGE_RULE_SET.linkageFields].find(
    (fields) => fields?.some((field) => field.name === name),
  );
}

/**
 * The declaration {@link buildAdvancedTerms} gives a key condition's field that
 * no column of the inviter's supplies, since with no column every record lacks
 * the field, which is all a condition reads: the imported document's own
 * (`importedFields`) where it declares the field, else the built-in field
 * set's. `undefined` where neither declares it, or where `metadata` holds a
 * `role: linkage` column of its type: the pipeline binds a field the
 * standardization does not name to that column with no cleaning
 * (`resolveFieldColumns`), so an empty cell would count as a value and the
 * record never as lacking it.
 */
export function columnlessConditionField(
  name: string,
  importedFields: ReadonlyArray<LinkageField> | undefined,
  metadata: Metadata,
): LinkageField | undefined {
  const declaration = conditionFieldSource(name, importedFields)?.find(
    (field) => field.name === name,
  );
  if (declaration === undefined) return undefined;
  return metadata.some(
    (column) => column.type === declaration.type && column.role === "linkage",
  )
    ? undefined
    : declaration;
}

/**
 * `fields` with a {@link columnlessConditionField} declaration for each
 * condition field of `keys` they do not declare, placed in the order of the
 * list it comes from, so an import keeps its document's field order and a
 * guided draft emits the fields `getDefaultLinkageTerms` does.
 */
function withColumnlessConditionFields(
  fields: Array<LinkageField>,
  keys: ReadonlyArray<LinkageKey>,
  importedFields: ReadonlyArray<LinkageField> | undefined,
  metadata: Metadata,
): Array<LinkageField> {
  const result = [...fields];
  for (const key of keys) {
    if (key.condition === undefined) continue;
    const name = key.condition.missingField;
    if (result.some((field) => field.name === name)) continue;
    const source = conditionFieldSource(name, importedFields);
    const declaration = columnlessConditionField(
      name,
      importedFields,
      metadata,
    );
    if (source === undefined || declaration === undefined) continue;
    const order = source.map((field) => field.name);
    const next = result.findIndex(
      (field) => order.indexOf(field.name) > order.indexOf(name),
    );
    result.splice(next === -1 ? result.length : next, 0, declaration);
  }
  return result;
}

/**
 * The payload the built terms state: the columns the draft's metadata sends,
 * each with the description a held document gives a column of that name, and
 * the held list of columns expected back. That list is left out where this
 * party takes no result and it names a column, which the terms schema refuses.
 */
function payloadWithHeldSettings(
  sent: Payload | undefined,
  held: Payload | undefined,
  expectsOutput: boolean,
): Payload | undefined {
  if (held === undefined) return sent;
  const descriptions = new Map(
    (held.send ?? []).flatMap((column) =>
      column.description === undefined
        ? []
        : [[column.name, column.description] as const],
    ),
  );
  const send = sent?.send?.map((column) => {
    const description = descriptions.get(column.name);
    return description === undefined ? column : { ...column, description };
  });
  const receive =
    held.receive !== undefined && (expectsOutput || held.receive.length === 0)
      ? held.receive
      : undefined;
  if (send === undefined && receive === undefined) return undefined;
  return {
    ...(send !== undefined ? { send } : {}),
    ...(receive !== undefined ? { receive } : {}),
  };
}

/**
 * Build the {@link LinkageTerms} a draft represents. `date` comes from the
 * seed unchanged (the editor exposes no control for it);
 * `algorithm`, `deduplicate`, `linkageStrategy`, `identity`, the `output`
 * direction, and the optional legal agreement come from the draft (free
 * text NFC-normalized and trimmed); linkage keys are the enabled ones in draft
 * order, and linkage fields are filtered to those the enabled keys reference
 * (mirroring `getDefaultLinkageTerms`), a condition's field no column supplies
 * declared as an imported document or the built-in fields declare it
 * ({@link columnlessConditionField}). Each common ID field is stated under the
 * name typed for it; {@link buildAdvancedInvite} gives the cleaning that reads
 * it by that name.
 *
 * A draft opened from a console configuration also re-emits the terms settings
 * it holds ({@link AdvancedInviteDraft.heldTermsSettings}): each imported
 * field's own constraints, and the payload descriptions and receive list.
 *
 * Pure: it does not validate. {@link validateAdvancedInvite} runs the result
 * through the library schema, which stays the single validation source.
 */
export function buildAdvancedTerms(
  authored: AdvancedInviteDraft,
): LinkageTerms {
  const draft = draftUnderBuiltNames(authored);
  // The recommended terms for the draft's CURRENT metadata, so a column type edit
  // re-derives the offerable fields/keys in lockstep with the grid. The base
  // contains the non-authored shape (date/algorithm/deduplicate); the draft
  // overrides identity, the output direction, the enabled keys, and the legal
  // agreement.
  const baseTerms = getDefaultLinkageTerms(draft.identity, draft.metadata);
  const enabledKeys = draft.keys
    .filter((entry) => entry.enabled)
    .map((entry) => entry.key);
  const referenced = referencedLinkageFieldNames(enabledKeys);
  // Derive the linkage fields from the authored standardization, not the
  // one-field-per-type default: a transformation per type declares its own field
  // (named by its output, bound to its input column), so two transformations of
  // one semantic type yield two distinct fields (maiden + current name). With no
  // authored cleaning this equals baseTerms.linkageFields byte-for-byte, so the
  // guided path's terms -- and the cross-party hash -- are unchanged.
  const declared = authoredLinkageFields(draft.metadata, draft.standardization);
  // The guided/expert/seed paths filter to the fields the enabled keys reference,
  // mirroring getDefaultLinkageTerms so disabling a key drops a now-unreferenced field.
  // An IMPORTED draft (draft.importedLinkageFields present) instead reconciles against
  // the imported declaration so the round-trip preserves its field ORDER and any
  // declared-but-unreferenced field, rather than re-emitting in the fixed authored
  // order and dropping the unreferenced ones (see reconcileImportedFields).
  const linkageFields = withColumnlessConditionFields(
    draft.importedLinkageFields === undefined
      ? declared.filter((field) => referenced.has(field.name))
      : reconcileImportedFields(
          draft.importedLinkageFields,
          draft.keys,
          declared,
          referenced,
          draft.heldTermsSettings !== undefined,
        ),
    enabledKeys,
    draft.importedLinkageFields,
    draft.metadata,
  );

  const terms: LinkageTerms = {
    ...baseTerms,
    identity: normalizeLinkageTermsText(draft.identity),
    algorithm: draft.algorithm,
    deduplicate: draft.deduplicate,
    linkageStrategy: draft.linkageStrategy,
    output: outputForDirection(draft.outputDirection),
    linkageFields,
    linkageKeys: enabledKeys,
  };

  // Author terms.payload.send from the columns the draft metadata discloses, via the
  // shared payloadSendForMetadata derivation the quick path also uses (so the two
  // cannot drift). The send equals the disclosed set by construction, so it never
  // trips @alcove/exchange's assertPayloadSendDisclosed. Emitted regardless of output direction so
  // the preview states accurately what transmits; the incoherent "send while only I
  // receive" case is blocked by validateAdvancedInvite, not by silently dropping the
  // still-transmitted columns from the declaration. A held document's
  // descriptions and receive list are added to it (payloadWithHeldSettings).
  const payload = payloadWithHeldSettings(
    payloadSendForMetadata(draft.metadata),
    draft.heldTermsSettings?.payload,
    terms.output.expectsOutput,
  );
  if (payload !== undefined) terms.payload = payload;

  if (draft.legalAgreement !== undefined) {
    const purpose = normalizeLinkageTermsText(draft.legalAgreement.purpose);
    // The date comes from a date input (YYYY-MM-DD), not free prose, so it is
    // not NFC-normalized; its format is validated by the schema and that it has
    // not already passed by validateAdvancedInvite.
    const expirationDate = draft.legalAgreement.expirationDate.trim();
    // A blank purpose or expiry is omitted: the agreement states none.
    terms.legalAgreement = {
      reference: normalizeLinkageTermsText(draft.legalAgreement.reference),
      ...(purpose !== "" ? { purpose } : {}),
      ...(expirationDate !== "" ? { expirationDate } : {}),
    };
  }

  return terms;
}

/**
 * Filter a standardization to the transformations whose `output` names a field
 * the given terms declare. {@link buildAdvancedTerms} drops a disabled key's
 * now-unreferenced field from `linkageFields`, but the editable draft keeps that
 * field's (now inert) transformation so re-enabling the key restores its
 * cleaning; committing it into the inviter's own exchange would make
 * `prepareForExchange` fail closed (an output naming no linkage field). The drop
 * is lossless: an unbound transformation cleaned no matched value. Applied by
 * {@link inviterExchangeDataSpec} at the spec-assembly boundary, not in the
 * editor, so the draft retains the full authored cleaning across a
 * disable/re-enable.
 */
export function standardizationForTerms(
  standardization: Standardization,
  terms: LinkageTerms,
): Standardization {
  const fieldNames = new Set(terms.linkageFields.map((field) => field.name));
  return standardization.filter((transformation) =>
    fieldNames.has(transformation.output),
  );
}

/**
 * What `draft` states to a mint, a saved configuration or a run: its terms
 * ({@link buildAdvancedTerms}), its column metadata, and its cleaning
 * reconciled to those terms ({@link standardizationForTerms}). The terms and
 * the cleaning go together: the draft's own cleaning can read a common ID
 * field by a name the terms do not state, and is then dropped unseen.
 */
export function buildAdvancedInvite(draft: AdvancedInviteDraft): {
  linkageTerms: LinkageTerms;
  metadata: Metadata;
  standardization: Standardization;
} {
  const linkageTerms = buildAdvancedTerms(draft);
  return {
    linkageTerms,
    metadata: draft.metadata,
    standardization: standardizationForTerms(
      draftUnderBuiltNames(draft).standardization,
      linkageTerms,
    ),
  };
}

/** The inviter's edited per-party data settings, threaded into its own exchange
 * spec: the metadata and standardization it authored in the inviter console. Both
 * are absent on the quick (name-only) path, where they are inferred downstream.
 * The inviter analogue of `AcceptorDataEdits`. */
export interface InviterDataEdits {
  metadata?: Metadata;
  standardization?: Standardization;
  /**
   * Which of this party's own input columns its result file holds beside the
   * partner's values, already narrowed to terms that give it a result table to
   * write into -- the mint decides that once (`generateInvitation`), and every
   * surface holding a copy of a mint reads the decided value rather than
   * re-deciding it. Absent composes the result the partner's values alone make
   * up.
   */
  includeOwnColumns?: OwnColumnSelection;
  /**
   * Whether this party's result file ends with the `matched_on_key` column,
   * narrowed at the mint like {@link includeOwnColumns}. Absent is off.
   */
  includeMatchingKey?: true;
  /** The columns this party allows to hold no value in any row, narrowed at
   * the mint to its file's own. Absent allows none. */
  allowedBlankColumns?: Array<string>;
}

/**
 * Assemble the inviter's {@link ExchangeDataSpec} for its own half of the
 * exchange -- the inviter analogue of `acceptorExchangeDataSpec`, and the
 * enforcement point for the invariant that an authored standardization names
 * only declared linkage fields. `prepareForExchange` fails closed on a
 * violation, so reconciling the standardization to `linkageTerms` HERE drops the
 * orphaned-output transformations any inviter flow can produce (a disabled
 * key's now-inert transformation, an import's default per-type seed) before
 * they reach the exchange. It reconciles only that class; an unknown step
 * function stays refused by the compile's throw, the fail-closed safety check
 * for any contradiction this filter does not cover. See
 * {@link standardizationForTerms} for why the drop is lossless.
 *
 * Every setting but the terms is per-party and
 * local; the terms are pinned to the invitation. Each is included only when
 * present, so the quick path (no authored cleaning) leaves the library to infer
 * them.
 */
export function inviterExchangeDataSpec(
  linkageTerms: LinkageTerms,
  edits?: InviterDataEdits,
): ExchangeDataSpec {
  return {
    linkageTerms,
    ...(edits?.metadata !== undefined && { metadata: edits.metadata }),
    ...(edits?.standardization !== undefined && {
      standardization: standardizationForTerms(
        edits.standardization,
        linkageTerms,
      ),
    }),
    ...(edits?.includeOwnColumns !== undefined && {
      includeOwnColumns: edits.includeOwnColumns,
    }),
    ...(edits?.includeMatchingKey !== undefined && {
      includeMatchingKey: edits.includeMatchingKey,
    }),
    ...(edits?.allowedBlankColumns !== undefined && {
      allowedBlankColumns: edits.allowedBlankColumns,
    }),
  };
}

/**
 * The terms the library grades a draft's authoring surface against: the
 * AUTHORED fields (not the one-field-per-type default) restated onto default
 * terms, with the keys the caller asks about. An authored same-typed second
 * field (e.g. first_name_2) is therefore judged on its own binding rather than
 * the type's first match, which is what the Generate gate grades on too. The
 * identity is a constant because it never affects the field or key set.
 */
function authoringProbeTerms(
  metadata: Metadata,
  standardization: Standardization,
  linkageKeys: ReadonlyArray<LinkageKey>,
): LinkageTerms {
  return {
    ...getDefaultLinkageTerms("", metadata),
    linkageFields: authoredLinkageFields(metadata, standardization),
    linkageKeys: [...linkageKeys],
  };
}

/** One authored key's grade: @alcove/standardization's `GradedLinkageKey` less the key,
 * so an `unsatisfiable` grade names the first field the columns cannot
 * produce. */
export type AuthoredKeyGrade =
  | { fitness: Exclude<LinkageKeyFitness, "unsatisfiable"> }
  | { fitness: "unsatisfiable"; missingField: string };

/**
 * How each of a draft's authored keys fares against the operator's columns, in
 * declaration order -- the expert editor's per-key badge, taken from the
 * library's own classification ({@link decideLinkageTermsVerdict}) rather than
 * re-derived, so a badge cannot come to say the file supplies a key the
 * Generate gate, the mint, and the run boundary all refuse.
 */
export function gradeAuthoredKeys(
  metadata: Metadata,
  standardization: Standardization,
  columns: ReadonlyArray<string>,
  linkageKeys: ReadonlyArray<LinkageKey>,
): Array<AuthoredKeyGrade> {
  return decideLinkageTermsVerdict(
    [...columns],
    authoringProbeTerms(metadata, standardization, linkageKeys),
    standardization,
    metadata,
  ).keys.map((graded) =>
    graded.fitness === "unsatisfiable"
      ? { fitness: graded.fitness, missingField: graded.missingField }
      : { fitness: graded.fitness },
  );
}

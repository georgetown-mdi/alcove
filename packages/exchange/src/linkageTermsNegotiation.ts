// The two-party half of linkage terms: whether the two parties' terms agree
// closely enough to run at all. It is not configuration parsing -- it reads
// terms already parsed by the schema in @alcove/linkage-terms/linkageTermsSchema -- and it
// is driven by the exchange rather than by a document load.

import { LinkageTermsSchema } from "@alcove/linkage-terms/linkageTermsSchema";
import {
  canonicalString,
  CanonicalEncodingError,
} from "@alcove/document-schema/canonical";
import { redactAndSanitizeForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import {
  bareTermsValue,
  compatibilityMessage,
  quoteTermsValue,
  quoteTermsValueList,
} from "@alcove/linkage-terms/compatibilityMessage";
import type { CompatibilityMessageFragment } from "@alcove/linkage-terms/compatibilityMessage";
import type {
  LinkageField,
  LinkageTerms,
  Payload,
  PayloadColumn,
} from "@alcove/linkage-terms/linkageTermsSchema";

// --- Compatibility -----------------------------------------------------------

// Sort by UTF-16 code unit, not localeCompare: this comparator decides the
// element order and therefore the canonical bytes (canonical encoding
// preserves array order), and localeCompare is locale-dependent for non-ASCII
// names -- two parties under different locales could otherwise derive
// different bytes, and different receipt hashes, for the same terms. This is
// the same code-unit ordering the canonical encoder applies to object keys.
const linkageFieldsByName = (a: LinkageField, b: LinkageField): number =>
  a.name < b.name ? -1 : a.name > b.name ? 1 : 0;

/**
 * How two lists of named terms entries differ by name: the names only this
 * party declares, the names only its partner declares, and the names both
 * declare with different content, each in code-unit order. An entry is
 * compared by canonical form; one that cannot be encoded counts as differing.
 * A name repeated in one list is judged by its first entry.
 */
function namedEntryPartition(
  local: ReadonlyArray<{ readonly name: string }>,
  partner: ReadonlyArray<{ readonly name: string }>,
): {
  onlyLocal: string[];
  onlyPartner: string[];
  differing: string[];
  localNames: number;
  partnerNames: number;
} {
  const canonicalOrUndefined = (entry: unknown): string | undefined => {
    try {
      return canonicalString(entry);
    } catch (err) {
      if (err instanceof CanonicalEncodingError) return undefined;
      throw err;
    }
  };
  const byName = (
    entries: ReadonlyArray<{ readonly name: string }>,
  ): Map<string, unknown> => {
    const map = new Map<string, unknown>();
    for (const entry of entries)
      if (!map.has(entry.name)) map.set(entry.name, entry);
    return map;
  };
  const localByName = byName(local);
  const partnerByName = byName(partner);
  // Names are listed in code-unit order, which no locale changes.
  const byCodeUnit = (a: string, b: string): number =>
    a < b ? -1 : a > b ? 1 : 0;
  const onlyLocal = [...localByName.keys()]
    .filter((name) => !partnerByName.has(name))
    .sort(byCodeUnit);
  const onlyPartner = [...partnerByName.keys()]
    .filter((name) => !localByName.has(name))
    .sort(byCodeUnit);
  const differing = [...localByName.keys()]
    .filter((name) => {
      if (!partnerByName.has(name)) return false;
      const localCanonical = canonicalOrUndefined(localByName.get(name));
      return (
        localCanonical === undefined ||
        localCanonical !== canonicalOrUndefined(partnerByName.get(name))
      );
    })
    .sort(byCodeUnit);
  return {
    onlyLocal,
    onlyPartner,
    differing,
    localNames: localByName.size,
    partnerNames: partnerByName.size,
  };
}

/**
 * The names of this party's linkage keys that its partner does not declare
 * alike: the keys only this party declares, and the keys both declare with
 * different content. Empty where every one of this party's keys is among the
 * partner's as written.
 */
export function localLinkageKeysDifferingFrom(
  local: Pick<LinkageTerms, "linkageKeys">,
  partner: Pick<LinkageTerms, "linkageKeys">,
): string[] {
  const { onlyLocal, differing } = namedEntryPartition(
    local.linkageKeys,
    partner.linkageKeys,
  );
  return [...onlyLocal, ...differing];
}

/**
 * The clause naming how two lists of named terms entries -- linkage fields or
 * linkage keys -- differ, worded from this party's side: the names only it
 * declares, the names only its partner declares, then the names both declare
 * with different content, each list opened by `: ` and separated
 * by `; `. Empty where no name differs; for two lists holding the same entries
 * in a different order, it says so, which only the ordered keys can reach.
 *
 * An entry is compared by canonical form, the comparison that found the lists
 * unequal; one that cannot be encoded counts as differing, its encoding error
 * reported beside this clause.
 */
function namedEntryDifferences(
  local: ReadonlyArray<{ readonly name: string }>,
  partner: ReadonlyArray<{ readonly name: string }>,
  noun: CompatibilityMessageFragment,
): CompatibilityMessageFragment {
  const { onlyLocal, onlyPartner, differing, localNames, partnerNames } =
    namedEntryPartition(local, partner);
  const clauses: CompatibilityMessageFragment[] = [];
  if (onlyLocal.length > 0)
    clauses.push(
      compatibilityMessage`only you declare ${quoteTermsValueList(onlyLocal)}`,
    );
  if (onlyPartner.length > 0)
    clauses.push(
      compatibilityMessage`only your partner declares ${quoteTermsValueList(onlyPartner)}`,
    );
  if (differing.length > 0)
    clauses.push(
      compatibilityMessage`you and your partner declare ${quoteTermsValueList(differing)} differently`,
    );
  if (
    clauses.length === 0 &&
    local.length === partner.length &&
    localNames === local.length &&
    partnerNames === partner.length
  )
    clauses.push(
      compatibilityMessage`you and your partner declare the same ${noun} in a different order`,
    );
  if (clauses.length === 0) return compatibilityMessage``;
  return clauses
    .slice(1)
    .reduce(
      (joined, clause) => compatibilityMessage`${joined}; ${clause}`,
      compatibilityMessage`: ${clauses[0]!}`,
    );
}

/** The fields of {@link LinkageTerms} a partner's copy may differ in without
 * refusing the exchange: `identity` is each party's own name, a `date`
 * mismatch only warns ({@link validateCompatibility}), and `version` is
 * retired. */
export const TERMS_FIELDS_PARTNER_DOES_NOT_BIND = [
  "identity",
  "date",
  "version",
] as const;

/** The part of a party's {@link LinkageTerms} its partner refuses an exchange
 * over when its own copy differs ({@link partnerBoundTerms}). */
export type PartnerBoundTerms = Omit<
  LinkageTerms,
  (typeof TERMS_FIELDS_PARTNER_DOES_NOT_BIND)[number]
>;

/**
 * The part of `terms` a partner holding its own copy refuses an exchange over
 * when the two differ, in the form {@link validateCompatibility} compares it:
 * `linkageFields` in name order, since their array order is not significant.
 * An edit that leaves the projection's canonical encoding unchanged changes
 * nothing {@link validateCompatibility} compares, nor the `deduplicate` an
 * accepted invitation binds (`assertPresentedDeduplicateMatchesInvitation`,
 * termsRefusals.ts).
 */
export function partnerBoundTerms(terms: LinkageTerms): PartnerBoundTerms {
  const {
    identity: _identity,
    date: _date,
    version: _version,
    ...bound
  } = terms;
  return {
    ...bound,
    linkageFields: [...terms.linkageFields].sort(linkageFieldsByName),
  };
}

/**
 * How one direction's payload columns differ between the party that sends
 * them and the party that receives them, by column name. Adopting the
 * partner's terms takes the partner's list in both directions, so in
 * {@link TermsDelta}'s `received` (the partner sends) `added` is what the
 * partner now sends this party, while in its `sent` (the partner receives)
 * `removed` is what this party now sends and `added` what it no longer sends.
 */
export interface PayloadColumnsChange {
  /** Columns the sender's terms send that the receiver's do not receive. */
  added: string[];
  /** Columns the receiver's terms receive that the sender's do not send. */
  removed: string[];
}

/**
 * The partner's `deduplicate` against the value this party holds it to.
 */
export interface PartnerDeduplicateChange {
  /** The value this party holds the partner to. */
  expected: boolean;
  /** The value the partner's terms state. */
  presented: boolean;
}

/**
 * How a partner's terms differ from this party's: `received` is the partner's
 * send set against the columns this party receives, `sent` this party's send
 * set against the columns the partner receives, `partnerDeduplicate` the
 * partner's `deduplicate` against the value this party holds it to, and
 * `otherTerms` a diagnostic for each other term the two copies disagree on. A
 * direction is undefined where the two agree or the receiving party states no
 * list; `partnerDeduplicate` is undefined where the two agree or this party
 * holds the partner to no value. `partnerDeduplicateOn` is no difference: it
 * is set where this party holds the partner to no value and the partner's
 * `deduplicate` is on, so whoever is shown a difference is told.
 */
export interface TermsDelta {
  received: PayloadColumnsChange | undefined;
  sent: PayloadColumnsChange | undefined;
  partnerDeduplicate: PartnerDeduplicateChange | undefined;
  partnerDeduplicateOn?: true;
  otherTerms: string[];
}

/**
 * Whether `delta` holds no difference {@link compareTerms} reports. A payload
 * column's `description` never makes one, since columns are compared by name.
 * The comparison skips the sent columns where the partner states no
 * `payload.receive`, so an empty delta does not mean adopting the partner's
 * terms changes nothing: {@link changedPartnerBoundTerms} answers that.
 */
export function termsDeltaIsEmpty(delta: TermsDelta): boolean {
  return (
    delta.received === undefined &&
    delta.sent === undefined &&
    delta.partnerDeduplicate === undefined &&
    delta.otherTerms.length === 0
  );
}

function withoutColumnDescriptions(
  columns: ReadonlyArray<PayloadColumn> | undefined,
): PayloadColumn[] | undefined {
  return columns?.map(({ name }) => ({ name }));
}

/**
 * `payload` in the form a terms change is judged on: each column's
 * `description` dropped, since editing one is not a terms change. Column
 * order and an unstated direction are kept as they are.
 */
export function payloadWithoutColumnDescriptions(payload: Payload): Payload {
  const comparable: Payload = {};
  const send = withoutColumnDescriptions(payload.send);
  const receive = withoutColumnDescriptions(payload.receive);
  if (send !== undefined) comparable.send = send;
  if (receive !== undefined) comparable.receive = receive;
  return comparable;
}

/**
 * The fields of {@link partnerBoundTerms} on which `before` and `after`
 * differ, a payload column's `description` aside, each compared by canonical
 * form. A field one side leaves unstated differs from a stated one, and a
 * field that cannot be canonically encoded counts as differing.
 */
export function changedPartnerBoundTerms(
  before: LinkageTerms,
  after: LinkageTerms,
): Array<keyof PartnerBoundTerms> {
  const comparable = (terms: LinkageTerms): Record<string, unknown> => {
    const bound: Record<string, unknown> = { ...partnerBoundTerms(terms) };
    if (terms.payload !== undefined)
      bound["payload"] = payloadWithoutColumnDescriptions(terms.payload);
    return bound;
  };
  const a = comparable(before);
  const b = comparable(after);
  const fields = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...fields]
    .filter((field) => {
      const valueA = a[field];
      const valueB = b[field];
      if (valueA === undefined || valueB === undefined)
        return valueA !== valueB;
      try {
        return canonicalString(valueA) !== canonicalString(valueB);
      } catch (err) {
        if (err instanceof CanonicalEncodingError) return true;
        throw err;
      }
    })
    .sort() as Array<keyof PartnerBoundTerms>;
}

interface CompatibilityResult {
  errors: string[];
  warnings: string[];
  /** The disagreements `errors` states, sorted by what each changes. */
  delta: TermsDelta;
}

/**
 * The term a refusal at the terms exchange is over. `payload` is the columns
 * the refusing party receives, and `deduplicate` the partner's `deduplicate`
 * against the value the refusing party holds it to.
 */
export type TermsDifferenceKind =
  | "algorithm"
  | "linkage-strategy"
  | "output"
  | "linkage-fields"
  | "linkage-keys"
  | "legal-agreement"
  | "payload"
  | "deduplicate";

const TERMS_DIFFERENCE_NAMES: Readonly<
  Record<TermsDifferenceKind, CompatibilityMessageFragment>
> = {
  algorithm: compatibilityMessage`algorithm`,
  "linkage-strategy": compatibilityMessage`linkage strategy`,
  output: compatibilityMessage`output`,
  "linkage-fields": compatibilityMessage`linkage fields`,
  "linkage-keys": compatibilityMessage`linkage keys`,
  "legal-agreement": compatibilityMessage`legal agreement`,
  payload: compatibilityMessage`payload columns`,
  deduplicate: compatibilityMessage`deduplicate`,
};

/** Every {@link TermsDifferenceKind}. */
export const TERMS_DIFFERENCE_KINDS = Object.keys(
  TERMS_DIFFERENCE_NAMES,
) as ReadonlyArray<TermsDifferenceKind>;

/**
 * The sentence naming `kind` without either party's value, which reads the
 * same from both sides: the abort reason a refusing party sends for it.
 */
export function termsDifferenceReason(
  kind: TermsDifferenceKind,
): CompatibilityMessageFragment {
  return compatibilityMessage`the linkage terms differ in ${TERMS_DIFFERENCE_NAMES[kind]}`;
}

/** One diagnostic in {@link TermsDelta.otherTerms}, with the term it is over. */
export interface TermsDifference {
  kind: TermsDifferenceKind;
  message: string;
}

/**
 * {@link validateCompatibility}'s findings with each payload direction kept
 * apart from the other terms: `receivedMessage` and `sentMessage` are the
 * diagnostics for the two directions `delta` describes,
 * `partnerDeduplicateMessage` the one for its `partnerDeduplicate`, and
 * `otherTermDifferences` the `delta.otherTerms` diagnostics with their kinds.
 * Each is worded from this party's side.
 */
export interface TermsComparison {
  delta: TermsDelta;
  warnings: string[];
  receivedMessage: string | undefined;
  sentMessage: string | undefined;
  partnerDeduplicateMessage: string | undefined;
  otherTermDifferences: TermsDifference[];
}

/**
 * The terms `comparison` refuses on, each once, in the order its diagnostics
 * come: every other term, the partner's `deduplicate`, then the received
 * columns. The sent columns are not among them, being the partner's to refuse.
 */
export function refusedTermKinds(
  comparison: TermsComparison,
): TermsDifferenceKind[] {
  const kinds: TermsDifferenceKind[] = comparison.otherTermDifferences.map(
    ({ kind }) => kind,
  );
  if (comparison.partnerDeduplicateMessage !== undefined)
    kinds.push("deduplicate");
  if (comparison.receivedMessage !== undefined) kinds.push("payload");
  return [...new Set(kinds)];
}

/**
 * The terms the partner of `comparison`'s party can have refused on, each once:
 * every other term, then the columns this party sends. Where `comparison` finds
 * neither, the one term left is the `deduplicate` the partner holds this party
 * to, which this party's comparison does not reach.
 */
export function partnerRefusedTermKinds(
  comparison: TermsComparison,
): TermsDifferenceKind[] {
  const kinds: TermsDifferenceKind[] = comparison.otherTermDifferences.map(
    ({ kind }) => kind,
  );
  if (comparison.sentMessage !== undefined) kinds.push("payload");
  return kinds.length === 0 ? ["deduplicate"] : [...new Set(kinds)];
}

/**
 * The partner's refusal over `kinds`, worded from this party's side: for each
 * kind, the diagnostics this party's own comparison of `local` against
 * `partner` finds for it, the partner's received columns being this party's
 * sent ones. A kind the comparison does not reach -- `partner` undefined, or a
 * difference only the partner can see -- is named without values. `local` is
 * the terms this party presented to the partner.
 */
export function partnerRefusalDifferences(
  kinds: ReadonlyArray<TermsDifferenceKind>,
  local: LinkageTerms,
  partner: LinkageTerms | undefined,
): string[] {
  const comparison =
    partner === undefined ? undefined : compareTerms(local, partner);
  const ownSide = (kind: TermsDifferenceKind): string[] => {
    // The partner refuses a boolean that differs from the one it expects, so
    // it expects the other value.
    if (kind === "deduplicate")
      return [
        local.deduplicate
          ? compatibilityMessage`deduplicate mismatch: your partner expects yours to be false, yours is true`
          : compatibilityMessage`deduplicate mismatch: your partner expects yours to be true, yours is false`,
      ];
    if (comparison === undefined) return [];
    if (kind === "payload")
      return comparison.sentMessage === undefined
        ? []
        : [comparison.sentMessage];
    return comparison.otherTermDifferences
      .filter((difference) => difference.kind === kind)
      .map(({ message }) => message);
  };
  return kinds.flatMap((kind) => {
    const found = ownSide(kind);
    return found.length > 0
      ? found
      : [compatibilityMessage`${TERMS_DIFFERENCE_NAMES[kind]} mismatch`];
  });
}

/**
 * The differences `comparison` finds that a partner's refusal over `kinds`
 * does not name, worded from this party's side: the terms its reasons left out,
 * the partner's `deduplicate`, and the columns this party receives, which are
 * this party's own to refuse.
 */
export function differencesPartnerDidNotName(
  kinds: ReadonlyArray<TermsDifferenceKind>,
  comparison: TermsComparison,
): string[] {
  return [
    ...comparison.otherTermDifferences
      .filter(({ kind }) => !kinds.includes(kind))
      .map(({ message }) => message),
    kinds.includes("payload") ? undefined : comparison.sentMessage,
    comparison.partnerDeduplicateMessage,
    comparison.receivedMessage,
  ].filter((message) => message !== undefined);
}

/**
 * What {@link compareTerms} holds the partner to beside the two documents:
 * `partnerDeduplicate` is the `deduplicate` this party holds the partner to;
 * undefined compares no `deduplicate`, since the term is each party's own.
 */
export interface TermsBaselines {
  partnerDeduplicate?: boolean;
}

function columnsChange(
  receiverNames: ReadonlyArray<string>,
  senderNames: ReadonlyArray<string>,
): PayloadColumnsChange {
  const receiving = new Set(receiverNames);
  const sending = new Set(senderNames);
  return {
    added: senderNames.filter((name) => !receiving.has(name)),
    removed: receiverNames.filter((name) => !sending.has(name)),
  };
}

/**
 * Cross-party consistency check for a pair of {@link LinkageTerms}.
 *
 * Returns errors for mandatory mismatches that must cancel the exchange,
 * and warnings for soft mismatches (currently only `date`) that produce a
 * notice but allow the exchange to continue.
 *
 * Every diagnostic it composes names its terms values through the
 * delimiting boundary in @alcove/linkage-terms's compatibilityMessage.ts, so no value a
 * partner chooses can close a delimiter or spell a second clause of
 * Alcove's own prose. Enforced by type: the two accumulators hold
 * `CompatibilityMessageFragment`, so a message composed any other way does
 * not compile. `test/compatibilityMessage.test.ts` drives adversarial value
 * shapes through each message and asserts the clause structure holds.
 * @internal
 */
export function validateCompatibility(
  local: LinkageTerms,
  partner: LinkageTerms,
): CompatibilityResult {
  const comparison = compareTerms(local, partner);
  const errors = [...comparison.delta.otherTerms];
  if (comparison.sentMessage !== undefined) errors.push(comparison.sentMessage);
  if (comparison.receivedMessage !== undefined)
    errors.push(comparison.receivedMessage);
  return { errors, warnings: comparison.warnings, delta: comparison.delta };
}

/**
 * The comparison {@link validateCompatibility} reports, each payload direction
 * kept apart, with the partner held to `baselines` where given. Why its
 * constraints are as the comments below state: docs/notes/terms-comparison.md.
 */
export function compareTerms(
  local: LinkageTerms,
  partner: LinkageTerms,
  baselines: TermsBaselines = {},
): TermsComparison {
  // Both accumulators hold CompatibilityMessageFragment rather than string, which
  // is the whole of the sweep below: a diagnostic reaches either list only
  // through the compatibilityMessage tagged template, whose interpolations are
  // fragments and whose fixed spans the compiler supplies. So a terms value put
  // into a message without passing the delimiting boundary -- an edit to a
  // message here, or a mismatch check added later -- does not compile. Both
  // lists are returned as the `string[]` of CompatibilityResult, which the
  // brand is transparent to.
  const errors: Array<{
    kind: TermsDifferenceKind;
    message: CompatibilityMessageFragment;
  }> = [];
  const differ = (
    kind: TermsDifferenceKind,
    message: CompatibilityMessageFragment,
  ): void => {
    errors.push({ kind, message });
  };
  const warnings: CompatibilityMessageFragment[] = [];

  // Every value either list names is delimited here
  // (@alcove/linkage-terms/compatibilityMessage); `errors` is escaped once where it is
  // shown, and `warnings`, returned as display text, is escaped and redacted
  // here (docs/spec/DISPLAY_ESCAPE.md).
  // The equality checks compare the RAW values: both transforms are
  // display-only and the escape is lossy, so comparing transformed forms could
  // mask a genuine mismatch.
  if (local.algorithm !== partner.algorithm) {
    differ(
      "algorithm",
      compatibilityMessage`algorithm mismatch: yours is ${bareTermsValue(local.algorithm)}, your partner's is ${bareTermsValue(partner.algorithm)}`,
    );
  }

  // Strictly consistent, like algorithm: both parties must use the same strategy
  // or they would compute different matches. The schema fills in "cascade" when
  // omitted, so the value is always present and compared directly.
  if (local.linkageStrategy !== partner.linkageStrategy) {
    differ(
      "linkage-strategy",
      compatibilityMessage`mismatch in how keys are tried: yours is ${bareTermsValue(local.linkageStrategy)}, your partner's is ${bareTermsValue(partner.linkageStrategy)}`,
    );
  }

  // Each branch spells its whole sentence rather than interpolating a phrase
  // chosen by a ternary: the four readings are fixed first-party copy, and
  // writing them out is what lets the tagged template above hold for every
  // message in this function without a `string` step for a first-party fragment
  // to slip through.
  if (local.output.shareWithPartner !== partner.output.expectsOutput) {
    differ(
      "output",
      local.output.shareWithPartner
        ? compatibilityMessage`output mismatch: you will share output with your partner, but your partner does not expect output`
        : compatibilityMessage`output mismatch: you will not share output with your partner, but your partner expects output`,
    );
  }
  if (local.output.expectsOutput !== partner.output.shareWithPartner) {
    differ(
      "output",
      local.output.expectsOutput
        ? compatibilityMessage`output mismatch: you expect output, but your partner will not share it`
        : compatibilityMessage`output mismatch: you do not expect output, but your partner will share it`,
    );
  }
  if (!local.output.expectsOutput && !partner.output.expectsOutput) {
    differ(
      "output",
      compatibilityMessage`neither you nor your partner expects output`,
    );
  }

  if (local.date !== partner.date) {
    warnings.push(
      compatibilityMessage`The dates of the two parties' linkage terms differ: yours is ${bareTermsValue(redactAndSanitizeForDisplay(local.date))}, your partner's is ${bareTermsValue(redactAndSanitizeForDisplay(partner.date))}. One of you may have an older copy of the terms.`,
    );
  }

  // Compared by canonical form (RFC 8785), the encoding the agreed-terms hash
  // covers, so equal here means hash-equal; fields are sorted by name first,
  // and keys, ordered by precision, are compared in place. No casing fold: the
  // parse chokepoints already normalize `transform.params` keys. A value the
  // encoder refuses becomes an `errors` entry rather than a throw, and the
  // comparison below is skipped for that side (null).
  const canonicalOrError = (
    value: unknown,
    kind: TermsDifferenceKind,
    label: CompatibilityMessageFragment,
  ): string | null => {
    try {
      return canonicalString(value);
    } catch (err) {
      if (err instanceof CanonicalEncodingError) {
        differ(
          kind,
          compatibilityMessage`${label} cannot be canonically encoded: ${quoteTermsValue(err.message)}`,
        );
        return null;
      }
      throw err;
    }
  };

  const localFields = [...local.linkageFields].sort(linkageFieldsByName);
  const partnerFields = [...partner.linkageFields].sort(linkageFieldsByName);
  const localFieldsCanonical = canonicalOrError(
    localFields,
    "linkage-fields",
    compatibilityMessage`your linkage fields`,
  );
  const partnerFieldsCanonical = canonicalOrError(
    partnerFields,
    "linkage-fields",
    compatibilityMessage`your partner's linkage fields`,
  );
  if (
    localFieldsCanonical !== null &&
    partnerFieldsCanonical !== null &&
    localFieldsCanonical !== partnerFieldsCanonical
  ) {
    differ(
      "linkage-fields",
      compatibilityMessage`linkage fields do not match${namedEntryDifferences(
        localFields,
        partnerFields,
        compatibilityMessage`fields`,
      )}`,
    );
  }

  const localKeysCanonical = canonicalOrError(
    local.linkageKeys,
    "linkage-keys",
    compatibilityMessage`your linkage keys`,
  );
  const partnerKeysCanonical = canonicalOrError(
    partner.linkageKeys,
    "linkage-keys",
    compatibilityMessage`your partner's linkage keys`,
  );
  if (
    localKeysCanonical !== null &&
    partnerKeysCanonical !== null &&
    localKeysCanonical !== partnerKeysCanonical
  ) {
    differ(
      "linkage-keys",
      compatibilityMessage`linkage keys do not match${namedEntryDifferences(
        local.linkageKeys,
        partner.linkageKeys,
        compatibilityMessage`keys`,
      )}`,
    );
  }

  if (
    local.legalAgreement !== undefined ||
    partner.legalAgreement !== undefined
  ) {
    if (local.legalAgreement === undefined) {
      differ(
        "legal-agreement",
        compatibilityMessage`your partner has a legal agreement but you do not`,
      );
    } else if (partner.legalAgreement === undefined) {
      differ(
        "legal-agreement",
        compatibilityMessage`you have a legal agreement but your partner does not`,
      );
    } else {
      if (local.legalAgreement.reference !== partner.legalAgreement.reference) {
        differ(
          "legal-agreement",
          compatibilityMessage`legal agreement reference mismatch: yours is ${quoteTermsValue(local.legalAgreement.reference)}, your partner's is ${quoteTermsValue(partner.legalAgreement.reference)}`,
        );
      }
      // An absent purpose or expiry matches only an absent one, so neither
      // party runs under a value the other did not state.
      const statedPurpose = (purpose: string | undefined) =>
        purpose === undefined
          ? compatibilityMessage`not stated`
          : quoteTermsValue(purpose);
      const statedExpiry = (expiry: string | undefined) =>
        expiry === undefined
          ? compatibilityMessage`not stated`
          : bareTermsValue(expiry);
      if (local.legalAgreement.purpose !== partner.legalAgreement.purpose) {
        differ(
          "legal-agreement",
          compatibilityMessage`legal agreement purpose mismatch: yours is ${statedPurpose(local.legalAgreement.purpose)}, your partner's is ${statedPurpose(partner.legalAgreement.purpose)}`,
        );
      }
      if (
        local.legalAgreement.expirationDate !==
        partner.legalAgreement.expirationDate
      ) {
        differ(
          "legal-agreement",
          compatibilityMessage`legal agreement expiration date mismatch: yours is ${statedExpiry(local.legalAgreement.expirationDate)}, your partner's is ${statedExpiry(partner.legalAgreement.expirationDate)}`,
        );
      }
      const today = new Date().toISOString().slice(0, 10);
      const localExpiry = local.legalAgreement.expirationDate;
      if (localExpiry !== undefined && localExpiry < today) {
        differ(
          "legal-agreement",
          compatibilityMessage`legal agreement expired on ${bareTermsValue(localExpiry)}`,
        );
      }
    }
  }

  // Payload mirror, lazy on the receive side: a direction is checked only where
  // its receiving party declared `payload.receive`, even empty; an absent one
  // compares nothing (docs/spec/EXCHANGE_FILE.md, Absent, empty, present).
  // Each direction keys on its receiver's declaration, so both parties reach
  // the same verdict. Compare byte-exact per sorted column, never as a
  // delimiter-joined string a column name holding the separator could match.
  const sameColumnSet = (a: Array<string>, b: Array<string>): boolean =>
    a.length === b.length && a.every((name, i) => name === b[i]);

  // One direction of the payload mirror: the receiver's declared `receive` must
  // match the sender's `send`, byte-exact and element-wise. Both directions share
  // the sort/compare/delimit-join logic; only the two messages vary, so they are
  // supplied by the caller (emptyReceiveMessage for the strict empty `receive: []`
  // case, mismatchMessage otherwise).
  const checkPayloadDirection = (
    receiverReceive: ReadonlyArray<string>,
    senderSend: ReadonlyArray<PayloadColumn>,
    messages: {
      emptyReceiveMessage: (
        senderShown: CompatibilityMessageFragment,
      ) => CompatibilityMessageFragment;
      mismatchMessage: (
        receiverShown: CompatibilityMessageFragment,
        senderShown: CompatibilityMessageFragment,
      ) => CompatibilityMessageFragment;
    },
  ): { change: PayloadColumnsChange; message: string } | undefined => {
    const receiverNames = [...receiverReceive].sort();
    const senderNames = senderSend.map((c) => c.name).sort();
    if (sameColumnSet(senderNames, receiverNames)) return undefined;
    const receiverShown = quoteTermsValueList(receiverNames);
    const senderShown = quoteTermsValueList(senderNames);
    return {
      change: columnsChange(receiverNames, senderNames),
      message:
        receiverNames.length === 0
          ? messages.emptyReceiveMessage(senderShown)
          : messages.mismatchMessage(receiverShown, senderShown),
    };
  };
  const namesOf = (columns: ReadonlyArray<PayloadColumn>): string[] =>
    columns.map((column) => column.name);

  const sent =
    partner.payload?.receive === undefined
      ? undefined
      : checkPayloadDirection(
          namesOf(partner.payload.receive),
          local.payload?.send ?? [],
          {
            // An empty partner receive is the strict "partner expects no
            // payload" declaration (see the gate comment above); spell that
            // out rather than printing an empty bracket pair that reads like
            // a rendering glitch.
            emptyReceiveMessage: (localShown) =>
              compatibilityMessage`payload mismatch: your partner declared an empty payload.receive (asserting you send no payload columns), but you send [${localShown}]`,
            mismatchMessage: (partnerShown, localShown) =>
              compatibilityMessage`payload mismatch: your send columns [${localShown}] do not match your partner's receive columns [${partnerShown}]`,
          },
        );

  const localReceive =
    local.payload?.receive === undefined
      ? undefined
      : namesOf(local.payload.receive);
  const received =
    localReceive === undefined
      ? undefined
      : checkPayloadDirection(localReceive, partner.payload?.send ?? [], {
          // An empty local receive is the strict "I expect no payload"
          // declaration; name it and point the operator at the unset
          // alternative, since a hand-authored `receive: []` is the most
          // likely way to land here.
          emptyReceiveMessage: (partnerShown) =>
            compatibilityMessage`payload mismatch: you declared an empty payload.receive (asserting your partner sends no payload columns), but your partner sends [${partnerShown}]. To receive your partner's columns, remove payload.receive: a recurring exchange sets it from your partner's declared columns on its next run and holds your partner to them after that.`,
          mismatchMessage: (localShown, partnerShown) =>
            compatibilityMessage`payload mismatch: your receive columns [${localShown}] do not match your partner's send columns [${partnerShown}]`,
        });

  const expectedDeduplicate = baselines.partnerDeduplicate;
  const partnerDeduplicate =
    expectedDeduplicate === undefined ||
    expectedDeduplicate === partner.deduplicate
      ? undefined
      : { expected: expectedDeduplicate, presented: partner.deduplicate };

  return {
    delta: {
      received: received?.change,
      sent: sent?.change,
      partnerDeduplicate,
      ...(expectedDeduplicate === undefined && partner.deduplicate
        ? { partnerDeduplicateOn: true }
        : {}),
      otherTerms: errors.map(({ message }) => message),
    },
    warnings,
    receivedMessage: received?.message,
    sentMessage: sent?.message,
    partnerDeduplicateMessage:
      partnerDeduplicate === undefined
        ? undefined
        : partnerDeduplicate.expected
          ? compatibilityMessage`deduplicate mismatch: you expect your partner's to be true, your partner's is false`
          : compatibilityMessage`deduplicate mismatch: you expect your partner's to be false, your partner's is true`,
    otherTermDifferences: errors,
  };
}

/**
 * Why a run refuses `partnerTerms` even from a party that took them on:
 * {@link compareTerms}'s reasons against `adoptedTerms`, this party's terms
 * derived from the partner's. Neither party expects output, say, or the legal
 * agreement has expired. Empty where the run takes the two; the payload is not
 * among the reasons.
 */
export function adoptedTermsRefusals(
  adoptedTerms: LinkageTerms,
  partnerTerms: LinkageTerms,
): TermsDifference[] {
  return compareTerms(adoptedTerms, partnerTerms).otherTermDifferences;
}

/**
 * Why every run under `terms`, either party's own, is refused: {@link
 * adoptedTermsRefusals} of a partner whose terms mirror them. Empty where a run
 * could take them, and where no document mirrors them.
 */
export function everyRunRefusals(terms: LinkageTerms): TermsDifference[] {
  // Neither deduplicate nor the payload bears on these reasons, and the
  // mirrored output may admit neither.
  const own = { ...terms, payload: undefined, deduplicate: false };
  const mirrored = termsAdoptingPartnerTerms(own, own);
  return mirrored === undefined ? [] : adoptedTermsRefusals(terms, mirrored);
}

/**
 * This party's terms with the partner's adopted, as `alcove terms apply` adopts
 * them from a terms update: every agreed field is the partner's, `output` and
 * `payload` are mirrored, and `identity` and `deduplicate` stay this party's
 * own. A partner stating no receive list leaves this party's send list as it
 * was, except under count-only terms and where the partner expects no output,
 * which send nothing. Undefined where
 * the result is not a valid terms document.
 */
export function termsAdoptingPartnerTerms(
  local: LinkageTerms,
  partner: LinkageTerms,
): LinkageTerms | undefined {
  const {
    identity: _partnerIdentity,
    payload: partnerPayload,
    ...agreed
  } = partner;
  const adopted: LinkageTerms = {
    ...agreed,
    ...(local.identity !== undefined ? { identity: local.identity } : {}),
    deduplicate: local.deduplicate,
    output: {
      expectsOutput: partner.output.shareWithPartner,
      shareWithPartner: partner.output.expectsOutput,
    },
  };
  // A partner sharing output with no stated send list sends nothing: an absent
  // receive list here would accept whatever columns it sends.
  const partnerSend: PayloadColumn[] | undefined =
    partnerPayload?.send ?? (partner.output.shareWithPartner ? [] : undefined);
  const sendsNothing =
    adopted.algorithm === "psi-c" || !adopted.output.shareWithPartner;
  const send =
    partnerPayload?.receive ?? (sendsNothing ? undefined : local.payload?.send);
  if (
    partnerPayload !== undefined ||
    send !== undefined ||
    partnerSend !== undefined
  ) {
    const mirrored: Payload = {};
    if (send !== undefined) mirrored.send = send;
    if (partnerSend !== undefined) mirrored.receive = partnerSend;
    adopted.payload = mirrored;
  }
  return LinkageTermsSchema.safeParse(adopted).success ? adopted : undefined;
}

/**
 * This party's terms with its received payload set taken from the partner's
 * stated send set, each column by name alone, and nothing else changed.
 * Undefined where the result is not a valid terms document.
 */
export function termsReceivingPartnerSend(
  local: LinkageTerms,
  partner: LinkageTerms,
): LinkageTerms | undefined {
  const adopted: LinkageTerms = {
    ...local,
    payload: {
      ...local.payload,
      receive: (partner.payload?.send ?? []).map(({ name }) => ({ name })),
    },
  };
  return LinkageTermsSchema.safeParse(adopted).success ? adopted : undefined;
}

// The terms whose difference a run already prepared can take on without
// re-reading its input: the rest shape the linkage keys, the record count and
// payload disclosure the terms exchange has already advertised.
const TERMS_A_PREPARED_RUN_CAN_ADOPT = [
  "identity",
  "date",
  "deduplicate",
  "payload",
  "legalAgreement",
] as const;

/**
 * Whether a run prepared under `prepared` can run under `adopted` instead:
 * the two differ in none of the terms that shape its keys, its record count,
 * or what it advertised it discloses.
 */
export function adoptableWithoutPreparing(
  prepared: LinkageTerms,
  adopted: LinkageTerms,
): boolean {
  const shaping = (terms: LinkageTerms): Record<string, unknown> => {
    const copy: Record<string, unknown> = { ...partnerBoundTerms(terms) };
    for (const field of TERMS_A_PREPARED_RUN_CAN_ADOPT) delete copy[field];
    return copy;
  };
  try {
    return (
      canonicalString(shaping(prepared)) === canonicalString(shaping(adopted))
    );
  } catch (err) {
    if (err instanceof CanonicalEncodingError) return false;
    throw err;
  }
}

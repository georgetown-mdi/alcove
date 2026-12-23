/**
 * One party's authenticated single-pass size: the effective key count both
 * parties derive from the agreed terms and the party's declared record count.
 * Their product is its value slot count. Named fields, because a swapped sender
 * and receiver yield a different cap on one side.
 */
export interface SinglePassPartySize {
  /**
   * The effective key count the agreed terms declare (`declaredEffectiveKeyCount`),
   * the same number on both parties.
   */
  readonly effectiveKeyCount: number;
  /** The party's row count times its own fan-out factor, as declared. */
  readonly recordCount: number;
}

/**
 * One party's value slot count, the product every gate below weighs, exported so
 * a diagnosis states that product rather than a neighbouring pair of counts.
 */
export function valueSlots(party: SinglePassPartySize): number {
  return party.effectiveKeyCount * party.recordCount;
}

/**
 * Whether one party's own value slots exceed `ceiling`: the one-party
 * pre-flight in {@link prepareForExchange} for a browser party, at
 * {@link BROWSER_PSI_SET_MAX_ELEMENTS}. The two-party gate is
 * {@link singlePassCeilingBreach}.
 */
export function singlePassDatasetExceedsCap(
  effectiveKeyCount: number,
  recordCount: number,
  ceiling: number,
): boolean {
  return effectiveKeyCount * recordCount > ceiling;
}

/**
 * Which side of an exchange breached the single-pass ceiling, named from the point
 * of view of the party asking. See {@link singlePassCeilingBreach}.
 */
export type SinglePassCeilingBreach = "local" | "partner" | "both";

/**
 * Which side breached the single-pass value slot `ceiling`
 * ({@link singlePassValueSlotCeiling}), from the asking party's view, or
 * `undefined` within it. Computed from authenticated state both parties have,
 * so the two verdicts mirror each other and the abort stays symmetric.
 */
export function singlePassCeilingBreach(
  local: SinglePassPartySize,
  partner: SinglePassPartySize,
  ceiling: number,
): SinglePassCeilingBreach | undefined {
  const localOver = singlePassDatasetExceedsCap(
    local.effectiveKeyCount,
    local.recordCount,
    ceiling,
  );
  const partnerOver = singlePassDatasetExceedsCap(
    partner.effectiveKeyCount,
    partner.recordCount,
    ceiling,
  );
  if (localOver && partnerOver) return "both";
  if (localOver) return "local";
  if (partnerOver) return "partner";
  return undefined;
}

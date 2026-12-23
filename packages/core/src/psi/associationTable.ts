/**
 * Paired arrays of matched row indices produced by PSI linkage: `[0]` contains
 * our row indices and `[1]` the partner's, so entry `i` is one matched pair.
 * `[0]` is strictly ascending, except on the "one" side of a deduplicating
 * exchange, where it is non-decreasing (the mirror case repeats `[1]`).
 * `assertMatchedPairsWellFormed` (exchange.ts) and, for a table received from
 * the partner, {@link assertPartnerIndexTable} check this. See
 * docs/spec/LINKAGE_MESSAGES.md#partner-supplied-index-tables-are-checked-against-local-state.
 * @internal
 */
export type AssociationTable = [Array<number>, Array<number>];

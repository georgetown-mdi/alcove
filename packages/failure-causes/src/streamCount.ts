/**
 * A counter or duration as a non-negative whole number, so a malformed value
 * (undefined, NaN, negative, fractional) never produces an out-of-contract
 * numeric field. Every numeric field of the CLI's event stream goes through
 * it; it is a robustness floor, not a sanitizer.
 */
export function toStreamCount(value: number): number {
  return Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;
}

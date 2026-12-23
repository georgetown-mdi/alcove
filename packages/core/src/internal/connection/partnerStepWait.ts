// How long a file-sync party waits on its partner through the PSI phase, where
// no still-working frame shows that the partner is computing.
// docs/spec/FILE_SYNC.md, "The wait through a partner's PSI step".
import { DEFAULT_PEER_INACTIVITY_TIMEOUT_MS } from "../../config/waitDefaults.ts";
import { MAX_SINGLE_PASS_SET_ELEMENTS } from "../../connection/frameSize.ts";

/**
 * The slowest PSI step recorded, an element: a browser starter creating its
 * setup on one worker (docs/notes/psi-p384-engine-results.md, "Browser rounds
 * at 2^23 a side").
 */
export const SLOWEST_RECORDED_PSI_STEP = {
  durationMs: 9_812_700,
  elements: 8_388_608,
} as const;

/**
 * What the recorded rate is multiplied by, for a computer slower than the one
 * it was measured on. A working value: no browser step has been measured on a
 * slower one.
 */
export const PSI_STEP_RATE_MARGIN = 1.25;

/**
 * The most PSI steps a party runs between two of its messages: a single-pass
 * sender's setup and answer, or a count-only receiver's match and next request.
 */
export const PSI_STEPS_BETWEEN_MESSAGES = 2;

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/**
 * The most values each party's set may hold in one round of the exchange, from
 * the two exchanged record counts.
 */
export interface ExchangedSetSizes {
  readonly local: number;
  readonly partner: number;
}

/**
 * How long a file-sync party on the default inactivity budget waits for its
 * partner's next message, or for the partner to take its last, through the PSI
 * phase: {@link DEFAULT_PEER_INACTIVITY_TIMEOUT_MS}, plus
 * {@link PSI_STEPS_BETWEEN_MESSAGES} steps over the larger set at
 * {@link SLOWEST_RECORDED_PSI_STEP}'s rate times {@link PSI_STEP_RATE_MARGIN}.
 *
 * The step time is rounded up to a whole minute, or from an hour up to a whole
 * hour, and adds nothing below one minute. A size over
 * {@link MAX_SINGLE_PASS_SET_ELEMENTS}, the most any set holds, counts as that
 * many, so no exchanged count lengthens the wait past it.
 */
export function partnerStepWaitMs(sizes: ExchangedSetSizes): number {
  const elements = Math.min(
    Math.max(sizes.local, sizes.partner),
    MAX_SINGLE_PASS_SET_ELEMENTS,
  );
  const stepsMs =
    (PSI_STEPS_BETWEEN_MESSAGES *
      PSI_STEP_RATE_MARGIN *
      elements *
      SLOWEST_RECORDED_PSI_STEP.durationMs) /
    SLOWEST_RECORDED_PSI_STEP.elements;
  if (stepsMs < MINUTE_MS) return DEFAULT_PEER_INACTIVITY_TIMEOUT_MS;
  const unitMs = stepsMs < HOUR_MS ? MINUTE_MS : HOUR_MS;
  return (
    DEFAULT_PEER_INACTIVITY_TIMEOUT_MS + Math.ceil(stepsMs / unitMs) * unitMs
  );
}

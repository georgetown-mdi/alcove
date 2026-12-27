// How long a file-sync party waits on its partner through the PSI phase, where
// no still-working frame shows that the partner is computing.
// docs/spec/FILE_SYNC_RUN.md, "The wait through a partner's PSI step".
import { DEFAULT_PEER_INACTIVITY_TIMEOUT_MS } from "@alcove/connection-settings/waitDefaults";
import {
  BROWSER_PSI_SET_MAX_ELEMENTS,
  MAX_SINGLE_PASS_SET_ELEMENTS,
} from "@alcove/connection/frameSize";

/** A recorded PSI step, whose rate a wait is sized by. */
interface RecordedPsiStep {
  readonly durationMs: number;
  readonly elements: number;
}

/**
 * The slowest PSI step recorded, an element: a browser starter creating its
 * setup, which one worker does (docs/spec/SINGLE_PASS_CEILING.md, "The
 * starter's pooled answer on the P-384 suite").
 */
export const SLOWEST_RECORDED_PSI_STEP = {
  durationMs: 9_906_500,
  elements: 8_388_608,
} as const;

/**
 * The slowest rate recorded for the native engine on one thread, 0.372 ms an
 * element: masking a request on an Apple M1 Max
 * (docs/notes/psi-p384-engine-results.md, "Native arm64, Apple M1 Max").
 */
export const SLOWEST_RECORDED_NATIVE_PSI_STEP = {
  durationMs: 372,
  elements: 1_000,
} as const;

/**
 * What a recorded rate is multiplied by, for a computer slower than the one
 * it was measured on. A working value: no step has been measured on a slower
 * one.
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

function waitAtRate(elements: number, step: RecordedPsiStep): number {
  const stepsMs =
    (PSI_STEPS_BETWEEN_MESSAGES *
      PSI_STEP_RATE_MARGIN *
      elements *
      step.durationMs) /
    step.elements;
  if (stepsMs < MINUTE_MS) return DEFAULT_PEER_INACTIVITY_TIMEOUT_MS;
  const unitMs = stepsMs < HOUR_MS ? MINUTE_MS : HOUR_MS;
  return (
    DEFAULT_PEER_INACTIVITY_TIMEOUT_MS + Math.ceil(stepsMs / unitMs) * unitMs
  );
}

/**
 * How long a file-sync party on the default inactivity budget waits for its
 * partner's next message, or for the partner to take its last, through the PSI
 * phase: {@link DEFAULT_PEER_INACTIVITY_TIMEOUT_MS}, plus
 * {@link PSI_STEPS_BETWEEN_MESSAGES} steps over the larger set at
 * {@link SLOWEST_RECORDED_PSI_STEP}'s rate times {@link PSI_STEP_RATE_MARGIN}.
 * Over {@link BROWSER_PSI_SET_MAX_ELEMENTS} the rate is
 * {@link SLOWEST_RECORDED_NATIVE_PSI_STEP}'s, and the wait is never under the
 * one at that maximum.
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
  if (elements <= BROWSER_PSI_SET_MAX_ELEMENTS)
    return waitAtRate(elements, SLOWEST_RECORDED_PSI_STEP);
  return Math.max(
    waitAtRate(BROWSER_PSI_SET_MAX_ELEMENTS, SLOWEST_RECORDED_PSI_STEP),
    waitAtRate(elements, SLOWEST_RECORDED_NATIVE_PSI_STEP),
  );
}

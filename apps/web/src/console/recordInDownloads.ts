import type { JobExchangeRecordOfferState } from "@exchange/useJobExchangeRecordOffer";
import type { RunOutputs } from "@psi/runOutputs";

/**
 * A finished run's `outputs` and the record `offer` its page asked for, as the
 * page shows them. A record the console wrote after it reported the result is
 * listed with the other downloads, as one known at once is, and the record
 * panel then has nothing to say. A record stating an observed certificate
 * mismatch keeps the panel, which says what that means.
 */
export function recordInDownloads(
  outputs: RunOutputs | undefined,
  offer: JobExchangeRecordOfferState | undefined,
): {
  outputs: RunOutputs | undefined;
  panelOffer: JobExchangeRecordOfferState | undefined;
} {
  if (
    outputs === undefined ||
    outputs.record !== undefined ||
    offer?.kind !== "available" ||
    offer.outcome !== "completed" ||
    offer.recordCertificateMismatchObserved
  )
    return { outputs, panelOffer: offer };
  return {
    outputs: { ...outputs, record: offer.downloads },
    panelOffer: undefined,
  };
}

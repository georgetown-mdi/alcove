import { useCallback, useEffect, useState } from "react";

import { getLogger } from "@alcove/untrusted-text/logger";

import { failedRunRecordOffer, recordDownloadUrls } from "@psi/runOutputs";

import type { AvailableRecordOffer } from "@psi/runOutputs";
import type { BuiltExchangeRecord } from "@alcove/core/records/exchangeRecord";

const log = getLogger("useFailedRunRecord");

/**
 * The exchange record an in-browser run that failed after sending this party's
 * payload holds, offered for download beside the failure.
 *
 * `offerRunRecord` builds the pair's object URLs; they are revoked when the
 * offer is replaced or cleared and when the seat unmounts, since the keys are
 * private material. A failure building them is logged and offers nothing: the
 * run's own failure is already on screen and must not be replaced.
 * `clearRunRecord` is stable across renders, so an effect may depend on it.
 */
export function useFailedRunRecord(): {
  runRecord: AvailableRecordOffer | undefined;
  offerRunRecord: (record: BuiltExchangeRecord) => void;
  clearRunRecord: () => void;
} {
  const [runRecord, setRunRecord] = useState<AvailableRecordOffer>();

  useEffect(() => {
    if (runRecord === undefined) return;
    return () => {
      for (const url of recordDownloadUrls(runRecord.downloads))
        window.URL.revokeObjectURL(url);
    };
  }, [runRecord]);

  const offerRunRecord = (record: BuiltExchangeRecord): void => {
    try {
      setRunRecord(
        failedRunRecordOffer(record, {
          create: (blob) => window.URL.createObjectURL(blob),
          revoke: (url) => window.URL.revokeObjectURL(url),
        }),
      );
    } catch (error) {
      log.error(
        "building a failed run's exchange record downloads failed:",
        error,
      );
    }
  };

  const clearRunRecord = useCallback((): void => setRunRecord(undefined), []);

  return { runRecord, offerRunRecord, clearRunRecord };
}

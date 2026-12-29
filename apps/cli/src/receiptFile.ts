import { pathInFolder } from "@alcove/cli-contract/config-paths";
import { recordFileStamp } from "@alcove/core/records/recordFileStamp";
import { serializeDualSignedRecord } from "@alcove/core/records/signedReceipt";
import { getLogger } from "@alcove/untrusted-text/logger";
import {
  messageWithOperatorText,
  operatorSuppliedText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type { MessageWithOperatorText } from "@alcove/untrusted-text/operatorSuppliedText";
import type { DualSignedRecord } from "@alcove/core/records/signedReceipt";
import { shownPath } from "@alcove/party-files/commandLine";
import { writeFileOwnerOnly } from "@alcove/party-files/fileUtils";
import { withOwnPathMarked } from "@alcove/party-files/ownPathError";

// File custody for the signed receipt (the signed-receipt step's
// output). Mirrors recordFile.ts: a timestamped default path in the run's
// folder, atomic owner-only writes. See docs/spec/EXCHANGE_RECORD.md,
// Signed receipt file.

/** Basename stem for the default signed receipt file. */
export const DEFAULT_RECEIPT_BASENAME = "alcove-receipt";

/**
 * The signed receipt's default path in a run's folder:
 * `alcove-receipt-<time>.json`, with the stamp of the run's self-attested
 * record ({@link recordFileStamp}), so the receipt and record files for one
 * exchange share it.
 */
export function receiptFilePathIn(folder: string, createdAt: string): string {
  return pathInFolder(
    folder,
    `${DEFAULT_RECEIPT_BASENAME}-${recordFileStamp(createdAt)}.json`,
  );
}

/**
 * Write the signed receipt to disk atomically and owner-only via
 * {@link writeFileOwnerOnly}, so a mid-write abort leaves it complete or
 * absent. Non-fatal by design, like the self-attested record
 * (`recordFile.ts`): a write failure is logged as a warning and returned as
 * a message, composed RAW for the caller's own event-stream escaping
 * (docs/spec/CLI_EVENTS.md, `warning`).
 */
export function writeDualSignedRecord(
  record: DualSignedRecord,
  folder: string,
  createdAt: string,
  loggerName: string,
): MessageWithOperatorText | undefined {
  const log = getLogger(loggerName);
  const receiptFilePath = receiptFilePathIn(folder, createdAt);
  try {
    writeFileOwnerOnly(receiptFilePath, serializeDualSignedRecord(record));
    log.info(
      "wrote signed receipt (both parties' certificates, and their " +
        "signatures over the agreed terms and the run identifier) to " +
        shownPath(receiptFilePath),
    );
    return undefined;
  } catch (err) {
    log.warn(
      "the exchange and its signature swap completed, but the signed receipt " +
        `could not be written (${sanitizeErrorForDisplay(withOwnPathMarked(err))}); ` +
        "do not run the exchange again, which would send your data a second " +
        "time",
    );
    return messageWithOperatorText`the signed receipt could not be written to ${operatorSuppliedText(
      receiptFilePath,
    )}; the exchange and its signature swap completed, so do not run it again, and it has no receipt file`;
  }
}

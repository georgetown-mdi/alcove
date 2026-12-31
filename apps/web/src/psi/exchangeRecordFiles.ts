/**
 * The two files a run's exchange record is kept in: the record and its private
 * verification keys. The names are the ones the command line writes
 * (`apps/cli/src/recordFile.ts`), so its verifier finds the keys beside a
 * record by its name.
 */

import {
  serializeExchangeRecord,
  serializeVerificationKeys,
} from "@alcove/records/exchangeRecord";
import { recordFileStamp } from "@alcove/records/recordFileStamp";

import type { BuiltExchangeRecord } from "@alcove/records/exchangeRecord";

/** One of the record's files: its name and its whole content. */
export interface ExchangeRecordFile {
  fileName: string;
  content: string;
}

/** The files of one run's record. */
export interface ExchangeRecordFiles {
  record: ExchangeRecordFile;
  keys: ExchangeRecordFile;
}

/** The files `audit` is kept in, all stamped with the record's `createdAt`. */
export function exchangeRecordFiles(
  audit: BuiltExchangeRecord,
): ExchangeRecordFiles {
  const stem = `alcove-record-${recordFileStamp(audit.record.createdAt)}`;
  return {
    record: {
      fileName: `${stem}.json`,
      content: serializeExchangeRecord(audit.record),
    },
    keys: {
      fileName: `${stem}.keys.json`,
      content: serializeVerificationKeys(audit.keys),
    },
  };
}

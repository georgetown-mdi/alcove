/**
 * The three files a run's exchange record is kept in: the record, its private
 * verification keys, and the agreed terms. The names are the ones the command
 * line writes (`apps/cli/src/recordFile.ts`), so both verifiers find the keys
 * and the terms beside a record by its name.
 */

import {
  serializeExchangeRecord,
  serializeVerificationKeys,
} from "@alcove/records/exchangeRecord";
import { recordFileStamp } from "@alcove/records/recordFileStamp";
import { serializeAgreedTerms } from "@alcove/records/agreedTerms";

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
  terms: ExchangeRecordFile;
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
    terms: {
      fileName: `${stem}.terms.json`,
      content: serializeAgreedTerms(audit.agreedTerms),
    },
  };
}

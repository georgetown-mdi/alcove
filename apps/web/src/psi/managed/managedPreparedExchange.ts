/**
 * Assemble a re-run's {@link PreparedExchange} from the stored record's
 * own-perspective exchange-file document and the input read this run. An unset
 * `payload.receive` is filled at the terms exchange from the partner's send set
 * (docs/spec/EXCHANGE_FILE.md, "An unset `payload.receive` is filled on the
 * first run"); the acceptor's `expectedPartnerDeduplicate` makes a re-run
 * refuse an inviter presenting any other value before any key or payload moves
 * (docs/spec/EXCHANGE_FILE.md, "Terms-binding consent").
 */

import { BROWSER_PSI_SET_MAX_ELEMENTS } from "@alcove/connection/frameSize";
import { columnSettingsForInput } from "@alcove/standardization/columnSettings";
import { prepareForExchange } from "@alcove/exchange/exchange";

import type { CSVRow } from "@alcove/csv/file";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { PreparedExchange } from "@alcove/exchange/exchange";

/**
 * Build the re-run's prepared exchange, with this party's identity from the
 * persisted terms. Metadata and standardization come from the document where it
 * states them, with a column found by its name for each field those serve with
 * none (`columnSettingsForInput`), and are otherwise inferred from the columns
 * as the quick path does.
 */
export function prepareManagedRerunExchange(
  exchangeFile: ExchangeSpec,
  rawRows: Array<CSVRow>,
  columns: Array<string>,
): PreparedExchange {
  const prepared = prepareForExchange(
    {
      linkageTerms: exchangeFile.linkageTerms,
      ...(exchangeFile.metadata !== undefined
        ? { metadata: exchangeFile.metadata }
        : {}),
      ...(exchangeFile.standardization !== undefined
        ? { standardization: exchangeFile.standardization }
        : {}),
      ...(exchangeFile.includeOwnColumns !== undefined
        ? { includeOwnColumns: exchangeFile.includeOwnColumns }
        : {}),
      ...(exchangeFile.includeMatchingKey !== undefined
        ? { includeMatchingKey: exchangeFile.includeMatchingKey }
        : {}),
      ...(exchangeFile.allowedBlankColumns !== undefined
        ? { allowedBlankColumns: exchangeFile.allowedBlankColumns }
        : {}),
      ...(exchangeFile.retentionDisposition !== undefined
        ? { retentionDisposition: exchangeFile.retentionDisposition }
        : {}),
    },
    exchangeFile.linkageTerms.identity,
    rawRows,
    columns,
    undefined,
    undefined,
    BROWSER_PSI_SET_MAX_ELEMENTS,
    columnSettingsForInput(
      exchangeFile.linkageTerms,
      exchangeFile,
      columns,
      rawRows,
    ),
  );
  // Passed as-is, as the accept path does: an absent declaration binds nothing.
  prepared.expectedPartnerDeduplicate = exchangeFile.expectedPartnerDeduplicate;
  return prepared;
}

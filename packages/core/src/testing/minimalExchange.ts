import type { ExchangeResult, PreparedExchange } from "../exchange.ts";
import { getDefaultLinkageTerms } from "../defaults/builtInLinkageTerms.ts";
import { StandardizedDataset } from "../standardization.ts";

/**
 * The smallest complete {@link PreparedExchange}: empty metadata, the
 * built-in default linkage terms, an empty {@link StandardizedDataset}, no
 * raw rows, and a zero row count. `overrides` replaces whichever fields a
 * test's own collaborators actually read; everything else stays the minimal
 * literal. Stays out of the main entry point: it stands in for a real
 * `prepareForExchange` result in a test whose mocked collaborators never
 * reach past the fields `overrides` sets.
 */
export function minimalPreparedExchange(
  overrides: Partial<PreparedExchange> = {},
): PreparedExchange {
  return {
    metadata: [],
    linkageTerms: getDefaultLinkageTerms("Minimal prepared-exchange fixture"),
    dataset: new StandardizedDataset([], []),
    rawRows: [],
    rowCount: 0,
    ...overrides,
  } satisfies PreparedExchange;
}

/**
 * The smallest complete {@link ExchangeResult}: no association table, no
 * intersection count, no entity-cluster summary, the built-in default linkage
 * terms standing in for the partner's, a one-to-one resolved matching (neither
 * party deduplicating), a receiver role, an empty partner payload, and no
 * unbuilt record owed.
 * `overrides` replaces whichever fields a test's own assertions read. Stays out
 * of the main entry point for the same reason as
 * {@link minimalPreparedExchange}: it stands in for a real `runExchange` result
 * in a test whose mocked collaborators never reach past the fields `overrides`
 * sets.
 */
export function minimalExchangeResult(
  overrides: Partial<ExchangeResult> = {},
): ExchangeResult {
  return {
    associationTable: undefined,
    intersectionCount: undefined,
    partnerTerms: getDefaultLinkageTerms("Minimal exchange-result fixture"),
    matching: {
      localDeduplicate: false,
      partnerDeduplicate: false,
      cardinality: "one-to-one",
    },
    resolvedRole: "receiver",
    partnerPayload: { columns: [], rowIndices: [], rows: [] },
    recordOwedButUnbuilt: false,
    ...overrides,
  } satisfies ExchangeResult;
}

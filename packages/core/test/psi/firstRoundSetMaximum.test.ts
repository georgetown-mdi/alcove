import { describe, expect, test } from "vitest";

import { MAX_PSI_DECODE_ELEMENTS } from "@alcove/connection/frameSize";
import {
  RoundSetLimitError,
  UsageError,
  statesItsOwnNextStep,
} from "@alcove/errors/errors";
import {
  assertFirstRoundWithinSetMaximum,
  type FirstRoundCheckOptions,
} from "../../src/exchange/firstRoundCapacity.ts";
import {
  failureCauseOf,
  failureCauseSentence,
  setOverLimitError,
  type FailureCauseOfKind,
  type RoundSetScope,
} from "@alcove/failure-causes/failureCause";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { DISPLAY_TRUNCATION_MARKER } from "@alcove/untrusted-text/sanitizeForDisplay";
import {
  StandardizedDataset,
  StandardizedField,
} from "@alcove/standardization/standardization";

import type { PreparedExchange } from "../../src/exchange.ts";
import type { CSVRow } from "@alcove/csv/file";
import {
  distinctFirstName,
  prepared,
  preparedFirstNames,
} from "../utils/preparedExchange.ts";

// The first-round check every channel runs reads the prepared dataset,
// before any connection. The per-set maximum is lowered so the boundary is
// reached with a few hundred values.

function overMaximum(
  valueCount: number,
  limitValues: number = MAX_PSI_DECODE_ELEMENTS,
  scope: RoundSetScope = "first-key",
): FailureCauseOfKind<"set-over-limit"> {
  return {
    kind: "set-over-limit",
    stage: "before-contact",
    limit: "set-maximum",
    valueCount,
    limitValues,
    scope,
  };
}

const roundOneSetOverMaximumMessage = (
  ...args: Parameters<typeof overMaximum>
): string => failureCauseSentence(overMaximum(...args));

test("the check's bound is the protocol's per-set maximum", () => {
  expect(MAX_PSI_DECODE_ELEMENTS).toBe(2 ** 24);
  expect(roundOneSetOverMaximumMessage(MAX_PSI_DECODE_ELEMENTS + 1)).toContain(
    "at least 16,777,217 values to send, over the 16,777,216 one PSI set " +
      "can hold",
  );
});

/** What the check under a per-set maximum of `maxValues` rejects with, or undefined. */
async function refusalOf(
  prepared: Parameters<typeof assertFirstRoundWithinSetMaximum>[0],
  maxValues: number,
): Promise<unknown> {
  try {
    await assertFirstRoundWithinSetMaximum(prepared, { maxValues });
  } catch (err) {
    return err;
  }
  return undefined;
}

test("the check refuses one value over the bound and admits one under and at it", async () => {
  // 300 values held by one record each, beside 40 records sharing 20 values:
  // the round drops a shared value, so 300 is the count the check weighs.
  const unique = Array.from({ length: 301 }, (_unused, i) =>
    distinctFirstName(i),
  );
  const shared = Array.from({ length: 20 }, (_unused, i) =>
    distinctFirstName(1000 + i),
  );
  const rows = (uniqueCount: number) => [
    ...unique.slice(0, uniqueCount),
    ...shared,
    ...shared,
  ];
  const bound = 300;

  expect(await refusalOf(preparedFirstNames(rows(299)), bound)).toBeUndefined();
  expect(await refusalOf(preparedFirstNames(rows(300)), bound)).toBeUndefined();
  const refusal = await refusalOf(preparedFirstNames(rows(301)), bound);
  expect(refusal).toBeInstanceOf(RoundSetLimitError);
  expect(statesItsOwnNextStep(refusal, { ownOnly: true })).toBe(true);
  expect((refusal as RoundSetLimitError).reason).toBe("over-set-maximum");
  expect((refusal as Error).message).toMatch(
    /^Too large to send: .*at least 301 values to send, over the 300 one PSI set can hold, so nothing was sent\.$/,
  );
  expect(failureCauseOf(refusal)).toEqual(overMaximum(301, 300));
});

test("the first-round check counts every distinct value a deduplicating party sends", async () => {
  // 400 values each held by two records: a party that drops a shared value
  // sends none of them, one whose terms set deduplicate sends all 400.
  const values = Array.from({ length: 400 }, (_unused, i) =>
    distinctFirstName(i),
  );
  const rows = [...values, ...values];
  const bound = 300;

  expect(
    await refusalOf(preparedFirstNames(rows, "cascade", false), bound),
  ).toBeUndefined();
  const refusal = await refusalOf(
    preparedFirstNames(rows, "cascade", true),
    bound,
  );
  expect(refusal).toBeInstanceOf(RoundSetLimitError);
  expect((refusal as Error).message).toMatch(/at least 400 values to send/);
});

test("the check leaves a single-pass exchange to its dataset ceiling", async () => {
  const rows = Array.from({ length: 50 }, (_unused, i) => distinctFirstName(i));
  expect(
    await refusalOf(preparedFirstNames(rows, "single-pass"), 10),
  ).toBeUndefined();
  expect(await refusalOf(preparedFirstNames(rows), 10)).toBeInstanceOf(
    RoundSetLimitError,
  );
});

describe("in a count-only exchange", () => {
  // Every round sends one value per record, so the check weighs the record
  // count, whatever share of the records hold a value only they hold. The
  // check takes the construction from the terms alone, as the run does.
  const countOnly = (rows: Array<string>) =>
    prepared(
      "Tester",
      rows.map((name) => ({ first_name: name })),
      { terms: { algorithm: "psi-c" } },
    );
  const refusalUnder = async (
    exchange: PreparedExchange,
    options: FirstRoundCheckOptions,
  ): Promise<unknown> => {
    try {
      await assertFirstRoundWithinSetMaximum(exchange, options);
    } catch (err) {
      return err;
    }
    return undefined;
  };
  // Twenty distinct values and the rest one value every record shares: a
  // cascade round sends twenty values, a count-only round one per record.
  const rows = (count: number) =>
    Array.from({ length: count }, (_unused, i) =>
      i < 20 ? distinctFirstName(i) : distinctFirstName(500),
    );

  test("the check refuses a record count one over the bound and admits it at the bound", async () => {
    expect(
      await refusalUnder(countOnly(rows(300)), { maxValues: 300 }),
    ).toBeUndefined();
    const refusal = await refusalUnder(countOnly(rows(301)), {
      maxValues: 300,
    });
    expect(refusal).toBeInstanceOf(RoundSetLimitError);
    expect((refusal as RoundSetLimitError).reason).toBe("over-set-maximum");
    expect(statesItsOwnNextStep(refusal, { ownOnly: true })).toBe(true);
    expect((refusal as Error).message).toBe(
      roundOneSetOverMaximumMessage(301, 300, "every-key"),
    );
    expect((refusal as Error).message).toMatch(
      /^Too large to send: a count-only exchange sends 301 values for every linkage key, over the 300 one PSI set can hold, so nothing was sent\.$/,
    );
    expect(failureCauseOf(refusal)).toEqual(overMaximum(301, 300, "every-key"));
  });

  test("the check weighs the record count without reading a record", async () => {
    const reports: Array<unknown> = [];
    const exchange = withThrowingRows(
      countOnly(rows(30)),
      MAX_PSI_DECODE_ELEMENTS,
      new Error("a record was read"),
    );
    expect(
      await refusalUnder(exchange, {
        onProgress: (report) => void reports.push(report),
      }),
    ).toBeUndefined();
    const over = await refusalUnder(
      { ...exchange, rowCount: MAX_PSI_DECODE_ELEMENTS + 1 },
      {},
    );
    expect(over).toBeInstanceOf(RoundSetLimitError);
    expect((over as RoundSetLimitError).reason).toBe("over-set-maximum");
    expect(reports).toEqual([]);
  });

  test("a psi exchange over the same rows counts its values", async () => {
    const psi = preparedFirstNames(rows(301));
    expect(await refusalUnder(psi, { maxValues: 300 })).toBeUndefined();
  });

  test("the count-only refusal survives the display boundary whole at the real bound", () => {
    const shown = sanitizeErrorForDisplay(
      setOverLimitError(
        overMaximum(
          MAX_PSI_DECODE_ELEMENTS * 10,
          MAX_PSI_DECODE_ELEMENTS,
          "every-key",
        ),
      ),
    );
    expect(shown).not.toContain(DISPLAY_TRUNCATION_MARKER);
    expect(shown).toMatch(/so nothing was sent\.$/);
  });
});

/**
 * `prepared` reading its one field from `rowCount` rows, each of which throws
 * `failure` when read.
 */
function withThrowingRows(
  prepared: ReturnType<typeof preparedFirstNames>,
  rowCount: number,
  failure: Error,
) {
  const rows = new Proxy<Array<CSVRow>>([], {
    get: (target, prop, receiver) => {
      if (prop === "length") return rowCount;
      if (typeof prop === "string" && /^[0-9]+$/.test(prop)) throw failure;
      return Reflect.get(target, prop, receiver) as unknown;
    },
  });
  const field = new StandardizedField("firstName", "first_name", [], rows);
  return {
    ...prepared,
    dataset: new StandardizedDataset(
      [field],
      prepared.linkageTerms.linkageKeys,
    ),
    rowCount,
  };
}

test("the check refuses, with the failure as its cause, when the count throws", async () => {
  const rowCount = 50;
  const prepared = preparedFirstNames(
    Array.from({ length: rowCount }, (_unused, i) => distinctFirstName(i)),
  );
  const failure = new RangeError("out of memory");
  const refusal = await refusalOf(
    withThrowingRows(prepared, rowCount, failure),
    10,
  );
  expect(refusal).toBeInstanceOf(RoundSetLimitError);
  expect((refusal as RoundSetLimitError).reason).toBe("uncounted");
  expect((refusal as Error).message).toMatch(
    /could not count .* one PSI set can hold them, and nothing was sent\.$/,
  );
  expect(failureCauseOf(refusal)).toEqual({
    kind: "set-over-limit",
    stage: "before-contact",
    limit: "uncounted",
  });
  expect((refusal as Error).cause).toBe(failure);
});

test("the check raises a refusal the count throws in both roles as it is", async () => {
  const rowCount = 50;
  const prepared = preparedFirstNames(
    Array.from({ length: rowCount }, (_unused, i) => distinctFirstName(i)),
  );
  const refusal = new UsageError("a refusal the round would raise");
  expect(
    await refusalOf(withThrowingRows(prepared, rowCount, refusal), 10),
  ).toBe(refusal);
});

test("the refusal survives the display boundary whole at the real bound", () => {
  // The render boundary truncates a link, so a sentence that grows past it
  // loses the part the operator reads last.
  const refusal = setOverLimitError(overMaximum(MAX_PSI_DECODE_ELEMENTS * 10));
  const shown = sanitizeErrorForDisplay(refusal);
  expect(shown).not.toContain(DISPLAY_TRUNCATION_MARKER);
  expect(shown).toMatch(/so nothing was sent\.$/);
});

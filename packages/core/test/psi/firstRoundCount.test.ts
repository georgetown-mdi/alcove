import { afterEach, expect, test, vi } from "vitest";

import { RoundSetLimitError, UsageError } from "@alcove/errors/errors";
import { prepareForExchange } from "../../src/exchange.ts";
import { assertFirstRoundWithinSetMaximum } from "../../src/exchange/firstRoundCapacity.ts";
import {
  failureCauseSentence,
  type RoundSetScope,
} from "@alcove/failure-causes/failureCause";
import {
  StandardizedDataset,
  StandardizedField,
  StandardizedKeyIterable,
} from "@alcove/standardization/standardization";
import { getLogger } from "@alcove/untrusted-text/logger";

import type { CSVRow } from "@alcove/csv/file";
import type { PsiProgress } from "../../src/psi/participant.ts";
import {
  distinctFirstName,
  preparedFirstNames,
} from "../utils/preparedExchange.ts";

// The first-round count reads the prepared dataset, before any connection.
// The per-set maximum is lowered so the bound is reached with a few hundred
// values.

function roundOneSetOverMaximumMessage(
  valueCount: number,
  limitValues: number,
  scope: RoundSetScope,
): string {
  return failureCauseSentence({
    kind: "set-over-limit",
    stage: "before-contact",
    limit: "set-maximum",
    valueCount,
    limitValues,
    scope,
  });
}

/** What `check` rejects with, or undefined where it resolves. */
async function refusalOf(check: Promise<void>): Promise<unknown> {
  try {
    await check;
  } catch (err) {
    return err;
  }
  return undefined;
}

test("a deduplicating party's count stops once its set is over the bound", async () => {
  // 3000 distinct values against a bound of 300: the size only grows, so the
  // count stops at the first clock check past the bound, in each role.
  const rows = Array.from({ length: 3000 }, (_unused, i) =>
    distinctFirstName(i),
  );
  const reports: Array<PsiProgress> = [];
  const refusal = await refusalOf(
    assertFirstRoundWithinSetMaximum(
      preparedFirstNames(rows, "cascade", true),
      {
        maxValues: 300,
        onProgress: (progress) => reports.push(progress),
      },
    ),
  );
  expect(refusal).toBeInstanceOf(RoundSetLimitError);
  expect((refusal as Error).message).toMatch(/at least 1,024 values to send/);
  expect(reports.map((report) => report.state)).toEqual([
    "started",
    "finished",
    "started",
    "finished",
  ]);
  // The settle reports carry the rows the count actually walked (1024, the
  // first clock check past the bound), not the dataset's full row count.
  expect(
    reports
      .filter((report) => report.state === "finished")
      .map((report) => report.elements),
  ).toEqual([1024, 1024]);
});

test("the first-round count reports its progress through both roles", async () => {
  const rowCount = 5000;
  const rows = Array.from({ length: rowCount }, (_unused, i) =>
    distinctFirstName(i),
  );
  const reports: Array<PsiProgress> = [];
  const refusal = await refusalOf(
    assertFirstRoundWithinSetMaximum(preparedFirstNames(rows), {
      maxValues: 300,
      onProgress: (progress) => reports.push(progress),
      progressIntervalMs: 0,
    }),
  );
  expect(refusal).toBeInstanceOf(RoundSetLimitError);
  const pass = [
    { state: "started" },
    { state: "progress", processed: 1024 },
    { state: "progress", processed: 2048 },
    { state: "progress", processed: 3072 },
    { state: "progress", processed: 4096 },
    { state: "finished" },
  ];
  expect(reports.map(({ state, processed }) => ({ state, processed }))).toEqual(
    [...pass, ...pass].map((report) => ({ processed: undefined, ...report })),
  );
  for (const report of reports) {
    expect(report.operation).toBe("countFirstRoundValues");
    expect(report.elements).toBe(rowCount);
    expect(report.durationMs !== undefined).toBe(report.state === "finished");
  }
});

test("the first-round count reports nothing for an input whose records cannot reach the bound", async () => {
  const reports: Array<PsiProgress> = [];
  await assertFirstRoundWithinSetMaximum(
    preparedFirstNames(
      Array.from({ length: 50 }, (_unused, i) => distinctFirstName(i)),
    ),
    {
      maxValues: 300,
      onProgress: (progress) => reports.push(progress),
    },
  );
  expect(reports).toEqual([]);
});

test("the first-round count drops a raise on a progress report, and a raise on any other reaches the caller", async () => {
  const rows = Array.from({ length: 5000 }, (_unused, i) =>
    distinctFirstName(i),
  );
  const maxValues = 300;
  const display = new Error("display fault");
  const onProgress = (throwOn: PsiProgress["state"]) => (p: PsiProgress) => {
    if (p.state === throwOn) throw display;
  };
  const progressRefusal = await refusalOf(
    assertFirstRoundWithinSetMaximum(preparedFirstNames(rows), {
      maxValues,
      onProgress: onProgress("progress"),
      progressIntervalMs: 0,
    }),
  );
  expect(progressRefusal).toBeInstanceOf(RoundSetLimitError);
  expect(
    await refusalOf(
      assertFirstRoundWithinSetMaximum(preparedFirstNames(rows), {
        maxValues,
        onProgress: onProgress("started"),
      }),
    ),
  ).toBe(display);
});

test("the first-round count yields to the event loop as it reports", async () => {
  const rows = Array.from({ length: 5000 }, (_unused, i) =>
    distinctFirstName(i),
  );
  let timerRan = false;
  let progressAfterTimer = false;
  setTimeout(() => {
    timerRan = true;
  }, 0);
  await refusalOf(
    assertFirstRoundWithinSetMaximum(preparedFirstNames(rows), {
      maxValues: 300,
      onProgress: (progress) => {
        if (progress.state === "progress" && timerRan)
          progressAfterTimer = true;
      },
      progressIntervalMs: 0,
    }),
  );
  expect(progressAfterTimer).toBe(true);
});

test("the first-round check weighs a count-only exchange at its record count times each round's width", async () => {
  const split = [{ function: "split_on", params: { delimiter: " " } }];
  const cascade = prepareForExchange(
    {
      linkageTerms: {
        version: "1.0.0",
        date: "2026-01-01",
        algorithm: "psi",
        deduplicate: false,
        linkageStrategy: "cascade",
        identity: "Tester",
        output: { expectsOutput: true, shareWithPartner: true },
        linkageFields: [{ name: "firstName", type: "first_name" }],
        linkageKeys: [
          {
            name: "firstName",
            elements: [{ field: "firstName", transform: split }],
          },
        ],
      },
    },
    "Tester",
    Array.from({ length: 200 }, (_unused, i) => ({
      first_name: `${distinctFirstName(2 * i)} ${distinctFirstName(2 * i + 1)}`,
    })),
    ["first_name"],
  );
  const countOnly = {
    ...cascade,
    linkageTerms: { ...cascade.linkageTerms, algorithm: "psi-c" as const },
  };
  const maxValues = 100;

  await expect(
    assertFirstRoundWithinSetMaximum(cascade, { maxValues }),
  ).rejects.toThrow(RoundSetLimitError);
  // A fan-out key's width is 20 in both roles, so every round of the one key
  // sends 200 blocks of 20, whatever the rows realize.
  await expect(
    assertFirstRoundWithinSetMaximum(countOnly, { maxValues: 3999 }),
  ).rejects.toThrow(roundOneSetOverMaximumMessage(4000, 3999, "every-key"));
  await expect(
    assertFirstRoundWithinSetMaximum(countOnly, { maxValues: 4000 }),
  ).resolves.toBeUndefined();

  // Beside a key of width 1 the figure is the widest key's.
  const twoKeys = {
    ...countOnly,
    linkageTerms: {
      ...countOnly.linkageTerms,
      linkageKeys: [
        ...countOnly.linkageTerms.linkageKeys,
        { name: "plain", elements: [{ field: "firstName" }] },
      ],
    },
  };
  await expect(
    assertFirstRoundWithinSetMaximum(twoKeys, { maxValues: 3999 }),
  ).rejects.toThrow(roundOneSetOverMaximumMessage(4000, 3999, "widest-key"));
});

test("the first-round check refuses a count-only exchange only where the widest round is over the maximum in both roles", async () => {
  // A key whose receiver alone transposes a two-character slice has width 2
  // on the receiver and 1 on the sender, so a party that may still resolve as
  // the sender is not refused before contact.
  const prepared = prepareForExchange(
    {
      linkageTerms: {
        version: "1.0.0",
        date: "2026-01-01",
        algorithm: "psi-c",
        deduplicate: false,
        linkageStrategy: "cascade",
        identity: "Tester",
        output: { expectsOutput: true, shareWithPartner: true },
        linkageFields: [
          { name: "firstName", type: "first_name" },
          { name: "lastName", type: "last_name" },
        ],
        linkageKeys: [
          {
            name: "names",
            elements: [
              { field: "firstName" },
              {
                field: "lastName",
                transform: [
                  { function: "substring", params: { start: 1, length: 2 } },
                ],
                generateFuzzyComparisons: "transpositions",
              },
            ],
          },
        ],
      },
    },
    "Tester",
    Array.from({ length: 50 }, (_unused, i) => ({
      first_name: distinctFirstName(i),
      last_name: distinctFirstName(i + 50),
    })),
    ["first_name", "last_name"],
  );
  await expect(
    assertFirstRoundWithinSetMaximum(prepared, { maxValues: 50 }),
  ).resolves.toBeUndefined();
  // Over in both roles, the refusal names the receiver's 100, the most the
  // run would send, not the sender's 50.
  await expect(
    assertFirstRoundWithinSetMaximum(prepared, { maxValues: 49 }),
  ).rejects.toThrow(roundOneSetOverMaximumMessage(100, 49, "every-key"));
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

test("the first-round check refuses, with the failure as its cause, when the count throws", async () => {
  const rowCount = 50;
  const prepared = preparedFirstNames(
    Array.from({ length: rowCount }, (_unused, i) => distinctFirstName(i)),
  );
  const failure = new RangeError("Map maximum size exceeded");
  const reports: Array<PsiProgress["state"]> = [];
  const refusal = await refusalOf(
    assertFirstRoundWithinSetMaximum(
      withThrowingRows(prepared, rowCount, failure),
      { maxValues: 2, onProgress: ({ state }) => reports.push(state) },
    ),
  );
  expect(reports).toEqual(["started", "failed"]);
  expect(refusal).toBeInstanceOf(RoundSetLimitError);
  expect((refusal as RoundSetLimitError).reason).toBe("uncounted");
  expect((refusal as Error).cause).toBe(failure);
});

test("the first-round check raises a refusal the count throws in both roles as it is", async () => {
  const rowCount = 50;
  const prepared = preparedFirstNames(
    Array.from({ length: rowCount }, (_unused, i) => distinctFirstName(i)),
  );
  const refusal = new UsageError("a refusal the round would raise");
  await expect(
    assertFirstRoundWithinSetMaximum(
      withThrowingRows(prepared, rowCount, refusal),
      { maxValues: 2 },
    ),
  ).rejects.toThrow(refusal);
});

afterEach(() => vi.restoreAllMocks());

test("the first-round check reports no row, so each row's line comes once, from the round", async () => {
  // Two split elements: a row realizing 21 x 20 candidates is dropped from the
  // round, one realizing 21 x 1 is kept and warned as wide.
  const split = [{ function: "split_on", params: { delimiter: " " } }];
  const parts = (row: string, count: number) =>
    Array.from({ length: count }, (_unused, i) =>
      `${row}x${distinctFirstName(i)}`.padEnd(8, "z"),
    ).join(" ");
  const prepared = prepareForExchange(
    {
      linkageTerms: {
        version: "1.0.0",
        date: "2026-01-01",
        algorithm: "psi",
        deduplicate: false,
        linkageStrategy: "cascade",
        identity: "Tester",
        output: { expectsOutput: true, shareWithPartner: true },
        linkageFields: [
          { name: "lastName", type: "last_name" },
          { name: "firstName", type: "first_name" },
        ],
        linkageKeys: [
          {
            name: "names",
            elements: [
              { field: "lastName", transform: split },
              { field: "firstName", transform: split },
            ],
          },
        ],
      },
    },
    "Tester",
    [
      { last_name: parts("dropped", 21), first_name: parts("dropped", 20) },
      { last_name: parts("wide", 21), first_name: "zqsole" },
      { last_name: "zqplain", first_name: "zqplain" },
    ],
    ["last_name", "first_name"],
  );
  // The drop is logged at info and the wide-row advisory at warn.
  const info = vi
    .spyOn(getLogger("cleaning"), "info")
    .mockImplementation(() => {});
  const warn = vi
    .spyOn(getLogger("cleaning"), "warn")
    .mockImplementation(() => {});
  const rowLines = () =>
    [...info.mock.calls, ...warn.mock.calls]
      .map(([line]) => String(line))
      .filter((line) => /^row \d+, key "names"/.test(line));

  // A bound the dataset's ceiling crosses, so the check reads the rows, and
  // the set the round sends fits.
  await expect(
    assertFirstRoundWithinSetMaximum(prepared, {
      maxValues: 100,
    }),
  ).resolves.toBeUndefined();
  expect(rowLines()).toEqual([]);

  const [key] = prepared.linkageTerms.linkageKeys;
  const firstRound = new StandardizedKeyIterable(
    key,
    prepared.dataset,
    prepared.rowCount,
    false,
    0,
  );
  expect(Array.from(firstRound)[0]).toBeUndefined();
  firstRound.closeRowReporting();
  const lines = rowLines();
  expect(lines).toHaveLength(2);
  expect(lines[0]).toMatch(/^row 0, key "names": .*contributes no value/);
  expect(lines[1]).toMatch(/^row 1, key "names": produced 21 /);
});

test("the first-round check refuses, with the failure as its cause, when the receiver-role count throws", async () => {
  const rowCount = 50;
  const prepared = preparedFirstNames(
    Array.from({ length: rowCount }, (_unused, i) => distinctFirstName(i)),
  );
  // The field cache holds each row once read, so the receiver-role pass fails
  // at its walk over the key's values instead of at a row.
  const failure = new RangeError("Map maximum size exceeded");
  const iterate = StandardizedKeyIterable.prototype[Symbol.iterator];
  let keyPasses = 0;
  vi.spyOn(
    StandardizedKeyIterable.prototype,
    Symbol.iterator,
  ).mockImplementation(function (this: StandardizedKeyIterable) {
    if (++keyPasses === 2) throw failure;
    return iterate.call(this);
  });
  const refusal = await refusalOf(
    assertFirstRoundWithinSetMaximum(prepared, { maxValues: 2 }),
  );
  expect(keyPasses).toBe(2);
  expect(refusal).toBeInstanceOf(RoundSetLimitError);
  expect((refusal as RoundSetLimitError).reason).toBe("uncounted");
  expect((refusal as Error).cause).toBe(failure);
});

test("an aborted first-round count rejects with the signal's reason and reports nothing further", async () => {
  const rows = Array.from({ length: 5000 }, (_unused, i) =>
    distinctFirstName(i),
  );
  const controller = new AbortController();
  const reports: Array<PsiProgress> = [];
  const refusal = await refusalOf(
    assertFirstRoundWithinSetMaximum(preparedFirstNames(rows), {
      maxValues: 300,
      onProgress: (progress) => {
        reports.push(progress);
        if (progress.state === "progress") controller.abort();
      },
      progressIntervalMs: 0,
      signal: controller.signal,
    }),
  );
  expect(refusal).toBe(controller.signal.reason);
  expect((refusal as Error).name).toBe("AbortError");
  expect(reports.map(({ state, processed }) => ({ state, processed }))).toEqual(
    [
      { state: "started", processed: undefined },
      { state: "progress", processed: 1024 },
    ],
  );
});

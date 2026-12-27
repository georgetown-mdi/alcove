import { describe, expect, test } from "vitest";

import PSI from "@openmined/psi.js";

import { createMessagePipe } from "@alcove/connection/messageConnection";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";

import { prepareForExchange, runExchange } from "../src/exchange.ts";

import type {
  LinkageKey,
  LinkageStrategy,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { CSVRow } from "@alcove/csv/file";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { PreparedExchange } from "../src/exchange.ts";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

// The `cascadeFits` fact of a single-pass refusal, held to what a cascade over
// the same terms, rows, and receive ceilings does
// (docs/spec/SINGLE_PASS_CEILING.md, "When the guidance offers cascade").

const psiLibrary = await PSI();

const firstName: LinkageKey = {
  name: "FN",
  elements: [{ field: "firstName" }],
};
const lastName: LinkageKey = { name: "LN", elements: [{ field: "lastName" }] };
// Two values a record on the PSI receiver: the slice's one transposition.
const widened: LinkageKey = {
  name: "LN slice + FN",
  elements: [
    {
      field: "lastName",
      transform: [{ function: "substring", params: { start: 3, length: 2 } }],
      generateFuzzyComparisons: "transpositions",
    },
    { field: "firstName" },
  ],
};

const splitFirstName: Standardization = [
  {
    output: "firstName",
    input: "first_name",
    steps: [{ function: "split_on", params: { delimiter: " " } }],
  },
  { output: "lastName", input: "last_name" },
];

interface Party {
  rows: number;
  /** The most values it accepts in one PSI set; absent for a command line. */
  ceiling?: number;
  /** Whether its own cleaning splits each first name into 20 values. */
  splits?: boolean;
}

// Every name holds its side's letter then another, so a slice of the two has a
// transposition that differs from it.
function names(side: string, { rows, splits }: Party): Array<CSVRow> {
  return Array.from({ length: rows }, (_unused, row) => {
    const name = `zq${side}${String.fromCharCode(99 + row)}`;
    return {
      first_name:
        splits === true
          ? Array.from({ length: 20 }, (_u, i) => `${name}${i}`).join(" ")
          : name,
      last_name: `${name}x`,
    };
  });
}

function prepare(
  side: string,
  party: Party,
  linkageKeys: Array<LinkageKey>,
  linkageStrategy: LinkageStrategy,
  preflightCeiling?: number,
): PreparedExchange {
  return prepareForExchange(
    {
      linkageTerms: {
        version: "1.0.0",
        date: "2026-01-01",
        identity: side,
        algorithm: "psi",
        linkageStrategy,
        output: { expectsOutput: true, shareWithPartner: true },
        deduplicate: false,
        linkageFields: [
          { name: "firstName", type: "first_name" },
          { name: "lastName", type: "last_name" },
        ],
        linkageKeys,
      },
      ...(party.splits === true ? { standardization: splitFirstName } : {}),
    },
    side,
    names(side, party),
    ["first_name", "last_name"],
    undefined,
    undefined,
    preflightCeiling,
  );
}

const stating = (
  conn: MessageConnection,
  ceiling: number | undefined,
): MessageConnection =>
  Object.assign(conn, { inboundPsiSetElementCeiling: () => ceiling });

async function run(
  local: Party,
  partner: Party,
  keys: Array<LinkageKey>,
  strategy: LinkageStrategy,
) {
  const [a, b] = createMessagePipe();
  const outcomes = await Promise.allSettled([
    runExchange(
      stating(a, local.ceiling),
      "initiator",
      prepare("a", local, keys, strategy),
      { psiLibrary, verbosity: -1 },
    ),
    runExchange(
      stating(b, partner.ceiling),
      "responder",
      prepare("b", partner, keys, strategy),
      { psiLibrary, verbosity: -1 },
    ),
  ]);
  return outcomes.map((outcome) =>
    outcome.status === "rejected"
      ? (failureCauseOf(outcome.reason) ?? outcome.reason)
      : undefined,
  );
}

describe("at the terms exchange, cascadeFits is present exactly where a cascade completes", () => {
  test.each<{
    over: string;
    keys: Array<LinkageKey>;
    local: Party;
    partner: Party;
    most: number;
  }>([
    {
      over: "the partner, one value a record",
      keys: [firstName, lastName],
      local: { rows: 5 },
      partner: { rows: 12 },
      most: 12,
    },
    {
      over: "the partner, with a key that expands",
      keys: [widened, firstName],
      local: { rows: 12 },
      partner: { rows: 5 },
      most: 10,
    },
    {
      over: "the partner, whose own cleaning splits values",
      keys: [firstName, lastName],
      local: { rows: 3 },
      partner: { rows: 2, splits: true },
      most: 40,
    },
  ])("$over", async ({ keys, local, partner, most }) => {
    for (const [ceiling, fits] of [
      [most, true],
      [most - 1, false],
    ] as const) {
      // The party that states the ceiling, a browser, takes each side in turn.
      const browser = { ...local, ceiling };
      const seatings: Array<[Party, Party]> = [
        [browser, partner],
        [partner, browser],
      ];
      for (const parties of seatings) {
        const refusals = await run(...parties, keys, "single-pass");
        for (const cause of refusals) {
          expect(cause).toMatchObject({
            kind: "single-pass-over-limit",
            limit: "value-slots",
            limitSlots: ceiling,
          });
          expect("cascadeFits" in cause).toBe(fits);
        }
        const cascade = await run(...parties, keys, "cascade");
        if (fits) expect(cascade).toEqual([undefined, undefined]);
        else
          expect(cascade).toContainEqual(
            expect.objectContaining({
              kind: "set-over-limit",
              limit: "partner-ceiling",
              valueCount: most,
              limitValues: ceiling,
            }),
          );
      }
    }
  });
});

test.each([
  [10, true],
  [9, false],
])(
  "before contact, a browser accepting %i values a set states cascadeFits %s for its own 5 records of 2 values",
  async (ceiling, fits) => {
    const keys = [widened, firstName];
    const browser: Party = { rows: 5, ceiling };
    let refusal: unknown;
    try {
      prepare("a", browser, keys, "single-pass", ceiling);
    } catch (error) {
      refusal = error;
    }
    const cause = failureCauseOf(refusal);
    expect(cause).toMatchObject({
      kind: "single-pass-over-limit",
      limit: "browser-dataset",
      fansOut: true,
    });
    expect("cascadeFits" in cause!).toBe(fits);
    // The partner has more records, so this party is the one that expands.
    const [own] = await run(browser, { rows: 8, ceiling }, keys, "cascade");
    if (fits) expect(own).toBeUndefined();
    else
      expect(own).toMatchObject({
        kind: "set-over-limit",
        limit: "partner-ceiling",
        valueCount: 10,
        limitValues: 9,
      });
  },
);

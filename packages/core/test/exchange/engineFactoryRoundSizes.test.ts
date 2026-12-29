import { expect, test } from "vitest";
import PSI from "@openmined/psi.js";

import { InProcessPsiEngine } from "../../src/psi/psiEngine.ts";
import { createMessagePipe } from "@alcove/connection/messageConnection";
import { prepared } from "../utils/preparedExchange.ts";
import { runExchange } from "../../src/exchange.ts";

import type {
  PreparedExchange,
  RunExchangeOptions,
} from "../../src/exchange.ts";
import type { LinkageStrategy } from "@alcove/linkage-terms/linkageTermsSchema";
import type { MessageConnection } from "@alcove/connection/messageConnection";

// The set sizes runExchange gives an engine factory: the most values each
// party's set can hold in any one round, by the agreed terms, the record counts
// and the receive ceilings.

type EngineFactory = NonNullable<RunExchangeOptions["psiEngineFactory"]>;

const psiLibrary = await PSI();

// Two keys, declaring one value a record and three.
function party(
  identity: string,
  count: number,
  linkageStrategy: LinkageStrategy,
): PreparedExchange {
  return prepared(
    identity,
    Array.from({ length: count }, (_unused, i) => ({
      first_name: `zq${String.fromCharCode(97 + i)}`,
      date_of_birth: `198${String(i)}-03-04`,
    })),
    {
      terms: {
        linkageStrategy,
        linkageFields: [
          { name: "first_name", type: "first_name" },
          { name: "date_of_birth", type: "date_of_birth" },
        ],
        linkageKeys: [
          {
            name: "FN + DOB",
            elements: [{ field: "first_name" }, { field: "date_of_birth" }],
          },
          {
            name: "FN + DOB, a year either side",
            elements: [
              { field: "first_name" },
              {
                field: "date_of_birth",
                generateFuzzyComparisons: "adjacent_years",
              },
            ],
          },
        ],
      },
      columns: ["first_name", "date_of_birth"],
    },
  );
}

function statingCeiling(
  conn: MessageConnection,
  ceiling: number,
): MessageConnection {
  return {
    send: (data) => conn.send(data),
    receive: (timeoutMs) => conn.receive(timeoutMs),
    close: () => conn.close(),
    inboundPsiSetElementCeiling: () => ceiling,
  };
}

test.each([
  ["cascade", undefined, { local: 15, partner: 12 }],
  ["cascade", 7, { local: 15, partner: 7 }],
  ["single-pass", undefined, { local: 20, partner: 16 }],
] as const)(
  "a %s exchange of 5 records against 4, under a receive ceiling of %s, gives %o and the partner the reverse",
  async (strategy, ceiling, expected) => {
    const [first, second] = createMessagePipe();
    const given: Record<string, Parameters<EngineFactory>[3]> = {};
    const recording =
      (name: string): EngineFactory =>
      (role, id, mode, roundSizes) => {
        given[name] = roundSizes;
        return new InProcessPsiEngine(psiLibrary, role, id, mode);
      };
    await Promise.all([
      runExchange(
        ceiling === undefined ? first : statingCeiling(first, ceiling),
        "initiator",
        party("Local Co", 5, strategy),
        { psiLibrary, psiEngineFactory: recording("local") },
      ),
      runExchange(second, "responder", party("Partner Co", 4, strategy), {
        psiLibrary,
        psiEngineFactory: recording("partner"),
      }),
    ]);
    expect(given).toEqual({
      local: expected,
      partner: { local: expected.partner, partner: expected.local },
    });
  },
);

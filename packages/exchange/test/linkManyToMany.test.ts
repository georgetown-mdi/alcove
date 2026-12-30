import { expect, test, vi } from "vitest";

import PSI from "@openmined/psi.js";

// The closure check, counted and given round labels on demand. A run of the two
// datasets below cannot produce a table the check refuses -- the replay derives
// the table and the blocks from the same rounds -- so the one way to drive the
// refusal through the strategy is to relabel the rounds on their way in.
const closureCheck = vi.hoisted(() => ({
  calls: 0,
  relabelRounds: false,
  returned: undefined as unknown,
}));

vi.mock("@alcove/psi/entityClosure", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@alcove/psi/entityClosure")>();
  const counted: typeof original.assertRoundDiagonalClosure = (
    id,
    table,
    roundOfPair,
    blocks,
  ) => {
    closureCheck.calls += 1;
    closureCheck.returned = original.assertRoundDiagonalClosure(
      id,
      table,
      closureCheck.relabelRounds
        ? roundOfPair.map((round, i) => (i === 0 ? round : round + 1))
        : roundOfPair,
      blocks,
    );
    return closureCheck.returned as EntityClusterSummary;
  };
  return { ...original, assertRoundDiagonalClosure: counted };
});

import { entityClusters } from "@alcove/psi/entityClosure";
import type { EntityClusterSummary } from "@alcove/psi/entityClosure";

import { matchedPairCount } from "../src/exchange.ts";
import { buildOutputTable, preparePayload } from "../src/payloadExchange.ts";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { CSVRow } from "@alcove/csv/file";
import type { AssociationTable } from "@alcove/linkage-terms/associationTable";

import {
  runCascade,
  type CascadeRun,
  type CascadeRunOptions,
} from "@alcove/psi/testing/psiRuns";

// Both-sided deduplicating matching at the cascade boundary: each party keeps a
// value several of its own records hold, contributes it once, and attributes a
// match on it to every record holding it -- the "many" rule applied to both
// parties (docs/spec/DEDUPLICATING_MATCHES.md, The per-side rules). A matched value stands
// for a GROUP on each side and contributes the two groups' product; every run
// here drives both parties and checks they reconstruct the same pair set.
//
// `many-to-many` is its own mirror, so both parties hold the one label. An
// exchange resolves it from the agreed pair (`resolveLinkageCardinality`) and
// the runs it produces are driven in linkageCardinality.test.ts; every case
// here calls linkViaPSI directly, which is what lets a partner's frames deviate
// at the boundary under test.

const psiLibrary = await PSI();

type Keys = Array<Array<string | Set<string> | undefined>>;

// Width one for every key, as fanOutFreeBounds holds, even where a cell is a set.
function manyToMany(
  starterKeys: Keys,
  joinerKeys: Keys,
  deviate?: CascadeRunOptions["deviate"],
): Promise<CascadeRun> {
  return runCascade({
    library: psiLibrary,
    cardinality: "many-to-many",
    starterKeys,
    joinerKeys,
    keyWidths: starterKeys.map(() => 1),
    deviate,
  });
}

function expectTables(run: CascadeRun): [AssociationTable, AssociationTable] {
  expect(run.starter).not.toBeInstanceOf(Error);
  expect(run.joiner).not.toBeInstanceOf(Error);
  return [run.starter as AssociationTable, run.joiner as AssociationTable];
}

// --- what a cluster costs the result file and the record -----------------------

const outputMeta: Metadata = [
  { name: "pid", type: "ssn", role: "identifier", isPayload: false },
  { name: "dose", type: "first_name", role: "payload", isPayload: true },
];
const starterInput: CSVRow[] = [
  { pid: "S0", dose: "10mg" },
  { pid: "S1", dose: "20mg" },
];
const joinerInput: CSVRow[] = [
  { pid: "J0", dose: "1mg" },
  { pid: "J1", dose: "2mg" },
  { pid: "J2", dose: "3mg" },
];

test("a value m and n records hold writes m x n result rows and attests m x n", async () => {
  // The accounting the cluster case takes, which is the accounting every other
  // cardinality takes: one result row per association PAIR, one payload row per
  // matched RECORD, and a recorded result size that is the pair count. With m = 2
  // and n = 3 all three figures differ, so none of them can stand in for another.
  const run = await manyToMany([["E1", "E1"]], [["E1", "E1", "E1"]]);
  const [starter, joiner] = expectTables(run);

  const [cluster] = entityClusters(starter);
  expect(cluster).toStrictEqual({ localRows: [0, 1], partnerRows: [0, 1, 2] });

  // One block, so the cluster the whole run produced formed on one value: the
  // figure that separates a shared value from a chain.
  expect(run.starterClusters).toStrictEqual({
    clusterCount: 1,
    localRows: 2,
    partnerRows: 3,
    shapes: [{ localRows: 2, partnerRows: 3, distinctValues: 1, clusters: 1 }],
  });

  // Both parties derive one figure from the one table, which is why the record
  // holds the pair count rather than either party's matched-record count.
  expect(matchedPairCount(starter)).toBe(6);
  expect(matchedPairCount(joiner)).toBe(6);
  expect(matchedPairCount(starter)).toBe(
    cluster.localRows.length * cluster.partnerRows.length,
  );

  // The payload frame is unmoved by the multiplicity: one row per record each
  // party matched, addressed by that party's own row index.
  const joinerPayload = preparePayload(joinerInput, outputMeta, joiner);
  const starterPayload = preparePayload(starterInput, outputMeta, starter);
  expect(joinerPayload.hasData && joinerPayload.rowIndices).toStrictEqual([
    0, 1, 2,
  ]);
  expect(starterPayload.hasData && starterPayload.rowIndices).toStrictEqual([
    0, 1,
  ]);

  const { headers, rows } = buildOutputTable(
    starter,
    starterInput,
    outputMeta,
    joinerPayload.hasData
      ? {
          columns: joinerPayload.columns,
          rowIndices: joinerPayload.rowIndices,
          rows: joinerPayload.rows,
        }
      : { columns: [], rowIndices: [], rows: [] },
  );
  expect(headers).toStrictEqual(["pid", "partner_row", "dose"]);
  // One row per pair: each of this party's two records against each of the
  // partner's three, holding that partner record's own payload row.
  expect(rows).toStrictEqual([
    ["S0", "0", "1mg"],
    ["S0", "1", "2mg"],
    ["S0", "2", "3mg"],
    ["S1", "0", "1mg"],
    ["S1", "1", "2mg"],
    ["S1", "2", "3mg"],
  ]);
  expect(rows.length).toBe(matchedPairCount(starter));
});

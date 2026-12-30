import { Worker } from "node:worker_threads";

import { beforeAll, describe, expect, test } from "vitest";

import PSI from "@openmined/psi.js";

import {
  ShardedPsiDriver,
  joinedParts,
  mergeAssociationChunks,
  sortedSetup,
} from "./shardedPsiWasmBench.ts";
import { PSI_ELEMENT_BYTES } from "@alcove/connection/psiElementScan";
import { chunkRanges } from "../src/internal/psiChunks.ts";
import { psiTestKey } from "../src/testing/fixedKeyPsiLibrary.ts";
import {
  maskedSet,
  reMaskedSet,
  referenceAssociationTable,
  referenceSetup,
} from "../src/testing/packedPsiReference.ts";

import type { PackedEngine } from "@openmined/psi.js/packed";

// The invariant the worker-sharding evaluation rests on: splitting a value set
// across engines built from the same key and reassembling the shard outputs
// yields the bytes, the sorting permutation and the association-table pair order
// a single engine produces for the whole set. The starter masks distinct values
// (singlePassLink.ts), which is the condition the setup permutation needs; the joiner-side
// fixture keeps repeated values, because the association merge does have to
// reproduce their pair order. The measurement driver that uses these merges runs
// its own identity check on every configuration; this pins the rules without
// spawning a worker.

const SERVER_KEY = psiTestKey(0x11);
const CLIENT_KEY = psiTestKey(0x22);

const SERVER_VALUES = Array.from(
  { length: 27 },
  (_, index) => `starter-${index}`,
);
const CLIENT_VALUES = [
  ...Array.from({ length: 16 }, (_, index) => `starter-${index + 8}`),
  "starter-9",
  "joiner-only",
  "starter-9",
];

const SHARD_COUNTS = [1, 2, 3, 5];

describe("sharded PSI masking reassembly", () => {
  let psi: PackedEngine;

  beforeAll(async () => {
    psi = await PSI();
  });

  const pointsIn = (
    points: Uint8Array,
    range: { start: number; end: number },
  ): Uint8Array =>
    points.subarray(
      range.start * PSI_ELEMENT_BYTES,
      range.end * PSI_ELEMENT_BYTES,
    );

  test.each(SHARD_COUNTS)(
    "a %i-way split reproduces the whole round byte for byte",
    (shardCount) => {
      const wholeSetup = referenceSetup(psi, SERVER_KEY, SERVER_VALUES);
      const wholeRequest = maskedSet(psi, CLIENT_KEY, CLIENT_VALUES);
      const wholeResponse = reMaskedSet(psi, SERVER_KEY, wholeRequest);
      const wholeTable = referenceAssociationTable(
        psi,
        CLIENT_KEY,
        wholeSetup.setup,
        wholeResponse,
      );

      const serverRanges = chunkRanges(SERVER_VALUES.length, shardCount);
      const mergedSetup = sortedSetup(
        psi,
        joinedParts(
          serverRanges.map((range) =>
            maskedSet(
              psi,
              SERVER_KEY,
              SERVER_VALUES.slice(range.start, range.end),
            ),
          ),
        ),
      );
      expect(mergedSetup).toEqual(wholeSetup);

      const clientRanges = chunkRanges(CLIENT_VALUES.length, shardCount);
      const mergedRequest = joinedParts(
        clientRanges.map((range) =>
          maskedSet(
            psi,
            CLIENT_KEY,
            CLIENT_VALUES.slice(range.start, range.end),
          ),
        ),
      );
      expect(mergedRequest).toEqual(wholeRequest);

      const mergedResponse = joinedParts(
        clientRanges.map((range) =>
          reMaskedSet(psi, SERVER_KEY, pointsIn(mergedRequest, range)),
        ),
      );
      expect(mergedResponse).toEqual(wholeResponse);

      const mergedTable = mergeAssociationChunks(
        clientRanges.map((range) => {
          const table = referenceAssociationTable(
            psi,
            CLIENT_KEY,
            wholeSetup.setup,
            pointsIn(mergedResponse, range),
          );
          return {
            start: range.start,
            localIndices: table[0],
            partnerIndices: table[1],
          };
        }),
      );
      expect(mergedTable).toEqual(wholeTable);
    },
  );

  test("the split covers every input exactly once", () => {
    for (const shardCount of SHARD_COUNTS) {
      const ranges = chunkRanges(23, shardCount);
      expect(ranges).toHaveLength(shardCount);
      expect(ranges[0]!.start).toBe(0);
      expect(ranges.at(-1)!.end).toBe(23);
      for (let index = 1; index < ranges.length; index += 1)
        expect(ranges[index]!.start).toBe(ranges[index - 1]!.end);
    }
  });
});

// The driver's failure and concurrency rules, driven over stand-in workers so a
// crash and an overlapping call can be provoked without a WASM engine.
describe("sharded PSI driver", () => {
  const workerOver = (body: string): Worker =>
    new Worker(
      `const { parentPort } = require("node:worker_threads");
       parentPort.postMessage({ id: 0, ready: true });
       ${body}`,
      { eval: true },
    );

  test("a shard worker that throws rejects the operation waiting on it", async () => {
    const driver = await ShardedPsiDriver.over([
      workerOver(`parentPort.on("message", () => {
         throw new Error("the shard worker crashed");
       });`),
    ]);
    try {
      await expect(driver.maskClientValues(["one", "two"])).rejects.toThrow(
        "the shard worker crashed",
      );
    } finally {
      await driver.dispose();
    }
  });

  test("a second operation started before the first settles is refused", async () => {
    const driver = await ShardedPsiDriver.over([
      workerOver(`parentPort.on("message", (request) => {
         setTimeout(
           () =>
             parentPort.postMessage({
               id: request.id,
               ok: true,
               result: { elements: new Uint8Array(0) },
             }),
           20,
         );
       });`),
    ]);
    try {
      const first = driver.maskClientValues(["one"]);
      await expect(driver.maskClientValues(["two"])).rejects.toThrow(
        "one operation at a time",
      );
      await expect(first).resolves.toEqual(new Uint8Array(0));
      await expect(driver.maskClientValues(["three"])).resolves.toEqual(
        new Uint8Array(0),
      );
    } finally {
      await driver.dispose();
    }
  });
});

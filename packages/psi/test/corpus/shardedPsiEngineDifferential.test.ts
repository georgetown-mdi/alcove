// The count-only-permuted sharded engine against one engine, byte for byte, at
// the shipped shard size; ../psi/shardedPsiEngine.test.ts holds the rest.

import { afterEach, describe, expect, test, vi } from "vitest";

import PSI from "@openmined/psi.js";

import { PSI_SHARD_MIN_ELEMENTS } from "../../src/shardedPsiEngine.ts";
import { loadNativeAddonOrSkip } from "@alcove/testkit/nativeAddon";
import {
  fixEveryPermutation,
  keyedEngine,
  shardedEngine,
} from "../../src/testing/shardedPsiEngines.ts";

import type { PsiEngineMode } from "../../src/psiEngine.ts";

const wasm = await PSI();
const native = await loadNativeAddonOrSkip();

afterEach(() => vi.restoreAllMocks());

describe.each([
  ["wasm", wasm],
  ["native addon", native],
])("the %s backend in a count-only-permuted round", (_name, library) => {
  const mode: PsiEngineMode = "count-only-permuted";
  // At the shipped floor, enough elements that every engine takes a part:
  // 2,100 for one or two engines, 3,124 for three and 5,172 for five.
  const elementsFor = (engines: number): number =>
    Math.max(2, engines) * PSI_SHARD_MIN_ELEMENTS + 52;
  // Every third receiver value is a sender value.
  const permutedValues = (elements: number) => ({
    sender: Array.from({ length: elements }, (_, index) => `s-${index}`),
    receiver: Array.from({ length: elements }, (_, index) =>
      index % 3 === 0 ? `s-${index}` : `r-${index}`,
    ),
    matches: Math.ceil(elements / 3),
  });

  test.for([1, 2, 3, 5])(
    "across %i engines puts one engine's bytes on the wire under the same pi, and the receiver counts every match",
    { timeout: 420_000 },
    async (engines, ctx) => {
      if (!library) {
        ctx.skip();
        return;
      }
      const draws = fixEveryPermutation((owner) => vi.spyOn(owner, "draw"));
      const values = permutedValues(elementsFor(engines));
      const single = {
        starter: keyedEngine(library, "starter", mode),
        joiner: keyedEngine(library, "joiner", mode),
      };
      const sharded = {
        starter: shardedEngine(
          library,
          "starter",
          mode,
          engines,
          PSI_SHARD_MIN_ELEMENTS,
        ),
        joiner: shardedEngine(
          library,
          "joiner",
          mode,
          engines,
          PSI_SHARD_MIN_ELEMENTS,
        ),
      };
      try {
        const setup = await single.starter.createPermutedSetup(values.sender);
        const request = await single.joiner.createClientRequest(
          values.receiver,
        );
        const response = await single.starter.processClientRequest(
          request,
          values.receiver.length,
        );

        const drawsBefore = draws.mock.calls.length;
        expect(
          await sharded.starter.createPermutedSetup(values.sender),
        ).toStrictEqual(setup);
        expect(
          await sharded.joiner.createClientRequest(values.receiver),
        ).toEqual(request);
        expect(
          await sharded.starter.processClientRequest(
            request,
            values.receiver.length,
          ),
        ).toEqual(response);
        // `sigma` and `pi`, each drawn once, on the primary.
        expect(draws.mock.calls.length - drawsBefore).toBe(2);

        await sharded.joiner.receiveServerSetup(setup.setup);
        await sharded.joiner.receiveIndexTable(setup.indexTable);
        await sharded.joiner.matchPermutedRound(response);
        expect(await sharded.joiner.finishPermutedCount()).toBe(values.matches);
      } finally {
        for (const engine of [
          single.starter,
          single.joiner,
          sharded.starter,
          sharded.joiner,
        ])
          engine.dispose();
      }
    },
  );

  test("a second round reorders under the first round's pi, and a request of another size is refused", async (ctx) => {
    if (!library) {
      ctx.skip();
      return;
    }
    const draws = fixEveryPermutation((owner) => vi.spyOn(owner, "draw"));
    const values = permutedValues(elementsFor(3));
    const single = keyedEngine(library, "starter", mode);
    const sharded = shardedEngine(
      library,
      "starter",
      mode,
      3,
      PSI_SHARD_MIN_ELEMENTS,
    );
    const joiner = keyedEngine(library, "joiner", mode);
    const shorterJoiner = keyedEngine(library, "joiner", mode);
    try {
      let shardedDraws = 0;
      for (const round of [0, 1]) {
        const request = await joiner.createClientRequest(
          values.receiver.map((value) => `${String(round)}:${value}`),
        );
        const expected = await single.processClientRequest(
          request,
          values.receiver.length,
        );
        const drawsBefore = draws.mock.calls.length;
        expect(
          await sharded.processClientRequest(request, values.receiver.length),
        ).toEqual(expected);
        shardedDraws += draws.mock.calls.length - drawsBefore;
      }
      expect(shardedDraws).toBe(1);
      const shorter = await shorterJoiner.createClientRequest(
        values.receiver.slice(1),
      );
      await expect(
        sharded.processClientRequest(shorter, values.receiver.length - 1),
      ).rejects.toThrow(
        /has 3123 elements where the exchange's first had 3124/,
      );
    } finally {
      for (const engine of [single, sharded, joiner, shorterJoiner])
        engine.dispose();
    }
  }, 210_000);
});

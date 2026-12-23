// The engines the sharded engine's two test files build, and the fixed
// permutations that make two of them comparable byte for byte.

import { vi } from "vitest";
import type { Mock } from "vitest";

import type { PackedEngine } from "@openmined/psi.js/packed";

import {
  drawUniformPermutation,
  HeldPermutation,
} from "../../src/internal/psi/countOnlyPermutation.ts";
import { InProcessPsiEngine } from "../../src/psi/psiEngine.ts";
import {
  ShardedPsiEngine,
  shardHelperMode,
} from "../../src/psi/shardedPsiEngine.ts";
import { psiTestKey } from "./fixedKeyPsiLibrary.ts";

import type { PsiEngineMode } from "../../src/psi/psiEngine.ts";

export const MIN_SHARD_ELEMENTS = 40;
const SERVER_KEY = psiTestKey(0x31);
const CLIENT_KEY = psiTestKey(0x42);

export function keyedEngine(
  library: PackedEngine,
  role: "starter" | "joiner",
  mode: PsiEngineMode,
): InProcessPsiEngine {
  return new InProcessPsiEngine(library, role, role, mode, {
    secretKey: role === "starter" ? SERVER_KEY : CLIENT_KEY,
  });
}

export function shardedEngine(
  library: PackedEngine,
  role: "starter" | "joiner",
  mode: PsiEngineMode,
  engines: number,
  minShardElements = MIN_SHARD_ELEMENTS,
): ShardedPsiEngine {
  return new ShardedPsiEngine(
    role,
    mode,
    keyedEngine(library, role, mode),
    Array.from({ length: engines - 1 }, () =>
      keyedEngine(library, role, shardHelperMode(mode)),
    ),
    { minShardElements },
  );
}

// Every permutation an engine draws is the one fixed for its size, so two
// engines under the same key reorder under the same `pi` and `sigma`. Each
// draw gets its own copy, which the engine zeroes when it is discarded.
export function fixEveryPermutation(): Mock<(size: number) => HeldPermutation> {
  const fixed = new Map<number, Int32Array>();
  return vi.spyOn(HeldPermutation, "draw").mockImplementation((size) => {
    let order = fixed.get(size);
    if (order === undefined) {
      order = drawUniformPermutation(size);
      fixed.set(size, order);
    }
    return new HeldPermutation(order.slice());
  });
}

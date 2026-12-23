import { expect, test } from "vitest";

import PSI from "@openmined/psi.js";

import { PSI_ELEMENT_BYTES } from "../../src/internal/connection/psiElementScan.ts";
import { InProcessPsiEngine } from "../../src/psi/psiEngine.ts";

// A setup's sorting permutation at a set past V8's spread-argument limit
// (~125k), where copying it by spreading into push() throws "RangeError:
// Maximum call stack size exceeded" and crashes any starter with a
// deduplicated key set that large (e.g. a health-plan member roster).
// PSI_STRESS_N raises N for a heavier run past this cliff.
const N = Number(process.env.PSI_STRESS_N ?? 200_000);

const psi = await PSI();

test(`createServerSetup fills a ${N}-element sorting permutation without overflow`, async () => {
  const set = Array.from({ length: N }, (_, i) => `id-${i}`);
  const engine = new InProcessPsiEngine(
    psi,
    "starter",
    "starter",
    "identifier-revealing",
  );
  try {
    const { setup, permutation } = await engine.createServerSetup(set);
    expect(permutation).toHaveLength(N);
    expect(setup.byteLength).toBe(N * PSI_ELEMENT_BYTES);
  } finally {
    engine.dispose();
  }
}, 1_800_000);

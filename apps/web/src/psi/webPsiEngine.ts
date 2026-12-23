import type { PackedEngine } from "@openmined/psi.js/packed";

/**
 * Load the page's WebAssembly PSI engine. It is fetched when a run asks for
 * it rather than with the page's own code: the engine is about 290 kB, and
 * the home page opens without it.
 */
export async function loadWebPsiEngine(): Promise<PackedEngine> {
  // @ts-ignore this is really there
  const { default: PSI } = await import("@openmined/psi.js/psi_wasm_web");
  return (await PSI()) as PackedEngine;
}

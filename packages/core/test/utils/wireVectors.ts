import { readFileSync } from "node:fs";

import { expect } from "vitest";

import type { PackedEngine } from "@openmined/psi.js/packed";

import { InProcessPsiEngine } from "../../src/psi/psiEngine.ts";
import { replaceLoneSurrogates } from "@alcove/untrusted-text/wellFormedString";

/** One set of psi-engine-wire-vectors.json: inputs and the bytes they make. */
export interface WireVectorSet {
  serverInputs: string[];
  clientInputs: string[];
  setupHex: string;
  sortingPermutation: number[];
  requestHex: string;
  responseHex: string;
  associationTable: [number[], number[]];
}

/** psi-engine-wire-vectors.json. */
export interface WireVectors extends WireVectorSet {
  protocolVersion: number;
  pointBytes: number;
  serverKeyHex: string;
  clientKeyHex: string;
  loneSurrogate: WireVectorSet;
}

export const WIRE_VECTORS: WireVectors = JSON.parse(
  readFileSync(
    new URL(
      "../../../testkit/vectors/psi-engine-wire-vectors.json",
      import.meta.url,
    ),
    "utf-8",
  ),
) as WireVectors;

const toHex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");
const keyBytes = (hex: string): Uint8Array =>
  Uint8Array.from(Buffer.from(hex, "hex"));

/**
 * Runs one identifier-revealing round of Alcove's in-process engine over
 * `psi` under the file's keys and asserts every set it makes is the file's
 * bytes, and its association table the file's pairs. The inputs pass through
 * the lone-surrogate replacement core applies before the engine.
 */
export async function expectWireVectorSet(
  psi: PackedEngine,
  set: WireVectorSet,
): Promise<void> {
  const starter = new InProcessPsiEngine(
    psi,
    "starter",
    "server",
    "identifier-revealing",
    { secretKey: keyBytes(WIRE_VECTORS.serverKeyHex) },
  );
  const joiner = new InProcessPsiEngine(
    psi,
    "joiner",
    "client",
    "identifier-revealing",
    { secretKey: keyBytes(WIRE_VECTORS.clientKeyHex) },
  );
  try {
    const { setup, permutation } = await starter.createServerSetup(
      set.serverInputs.map(replaceLoneSurrogates),
    );
    expect(toHex(setup)).toBe(set.setupHex);
    expect(permutation).toEqual(set.sortingPermutation);

    const request = await joiner.createClientRequest(
      set.clientInputs.map(replaceLoneSurrogates),
    );
    expect(toHex(request)).toBe(set.requestHex);

    const response = await starter.processClientRequest(request);
    expect(toHex(response)).toBe(set.responseHex);

    await joiner.receiveServerSetup(setup);
    const [local, partner] = await joiner.computeAssociationTable(response);
    const pairs = local.map((at, index) => [at, partner[index]]);
    const expected = set.associationTable[0]
      .map((at, index) => [at, set.associationTable[1][index]!])
      .sort((a, b) => a[1]! - b[1]! || a[0]! - b[0]!);
    expect(pairs).toEqual(expected);
  } finally {
    starter.dispose();
    joiner.dispose();
  }
}

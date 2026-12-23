import type { PackedEngine } from "@openmined/psi.js/packed";

import { PSI_ELEMENT_BYTES } from "../../src/internal/connection/psiElementScan.ts";
import { PSIParticipant } from "../../src/psi/participant.ts";
import { InProcessPsiEngine } from "../../src/psi/psiEngine.ts";

import type { PsiEngine } from "../../src/psi/psiEngine.ts";
import { psiTestKey } from "./fixedKeyPsiLibrary.ts";
import { reMaskedSet } from "./packedPsiReference.ts";
import { UNBOUNDED_PSI_ELEMENTS } from "./psiElementBounds.ts";

// Every match refuses a partner setup that is not strictly ascending, so a
// round against a partner contributing one value twice ends before the table
// exists. The checks behind that refusal -- the resolver's drop and the
// mapped-element refusals -- stay as safety checks, and this joiner is how a
// test reaches them: it unmasks the response under the inverse of the key its
// request went out under and pairs each point with every equal setup point,
// skipping the order check and nothing else.

const P384_ORDER = BigInt(
  "0xffffffffffffffffffffffffffffffffffffffffffffffffc7634d81f4372ddf581a0db248b0a77aecec196accc52973",
);

function scalarOf(bytes: Uint8Array): bigint {
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  return value;
}

function bytesOf(scalar: bigint, length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  let rest = scalar;
  for (let index = length - 1; index >= 0; index -= 1) {
    bytes[index] = Number(rest & 0xffn);
    rest >>= 8n;
  }
  return bytes;
}

function inverseKey(key: Uint8Array): Uint8Array {
  let [oldR, r] = [scalarOf(key) % P384_ORDER, P384_ORDER];
  let [oldS, s] = [1n, 0n];
  while (r !== 0n) {
    const quotient = oldR / r;
    [oldR, r] = [r, oldR - quotient * r];
    [oldS, s] = [s, oldS - quotient * s];
  }
  return bytesOf(((oldS % P384_ORDER) + P384_ORDER) % P384_ORDER, key.length);
}

function pointAt(set: Uint8Array, index: number): string {
  return Buffer.from(
    set.subarray(index * PSI_ELEMENT_BYTES, (index + 1) * PSI_ELEMENT_BYTES),
  ).toString("hex");
}

class SetupOrderUncheckedEngine implements PsiEngine {
  private readonly library: PackedEngine;
  private readonly clientKey: Uint8Array;

  private readonly inner: InProcessPsiEngine;
  private heldSetup: Uint8Array | undefined;
  private setupPieces: Array<Uint8Array> = [];

  constructor(library: PackedEngine, clientKey: Uint8Array) {
    this.library = library;
    this.clientKey = clientKey;

    this.inner = new InProcessPsiEngine(
      library,
      "joiner",
      "client",
      "identifier-revealing",
      { secretKey: clientKey },
    );
  }

  createServerSetup(): never {
    throw new Error("a joiner engine does not build a setup");
  }

  processClientRequest(): never {
    throw new Error("a joiner engine does not answer a request");
  }

  createClientRequest(values: ReadonlyArray<string>): Promise<Uint8Array> {
    return this.inner.createClientRequest(values);
  }

  async receiveServerSetup(setupBytes: Uint8Array): Promise<void> {
    await this.receiveServerSetupPiece(setupBytes);
    await this.completeServerSetup();
  }

  receiveServerSetupPiece(piece: Uint8Array): Promise<void> {
    this.setupPieces.push(piece);
    return Promise.resolve();
  }

  completeServerSetup(): Promise<void> {
    const setupBytes = new Uint8Array(
      this.setupPieces.reduce((total, piece) => total + piece.byteLength, 0),
    );
    let filled = 0;
    for (const piece of this.setupPieces) {
      setupBytes.set(piece, filled);
      filled += piece.byteLength;
    }
    this.setupPieces = [];
    if (setupBytes.byteLength % PSI_ELEMENT_BYTES !== 0)
      throw new Error("the partner's setup is not a whole number of points");
    this.heldSetup = setupBytes;
    return Promise.resolve();
  }

  discardServerSetup(): Promise<void> {
    this.setupPieces = [];
    this.heldSetup = undefined;
    return Promise.resolve();
  }

  computeAssociationTable(
    responseBytes: Uint8Array,
  ): Promise<[Array<number>, Array<number>]> {
    const setupBytes = this.heldSetup;
    if (setupBytes === undefined)
      throw new Error("computeAssociationTable called before a setup");
    this.heldSetup = undefined;
    const unmasked = reMaskedSet(
      this.library,
      inverseKey(this.clientKey),
      responseBytes,
    );
    const setupAt = new Map<string, Array<number>>();
    for (
      let index = 0;
      index * PSI_ELEMENT_BYTES < setupBytes.byteLength;
      index += 1
    ) {
      const point = pointAt(setupBytes, index);
      setupAt.set(point, [...(setupAt.get(point) ?? []), index]);
    }
    const pairs: Array<[number, number]> = [];
    for (
      let index = 0;
      index * PSI_ELEMENT_BYTES < unmasked.byteLength;
      index += 1
    )
      for (const partner of setupAt.get(pointAt(unmasked, index)) ?? [])
        pairs.push([index, partner]);
    pairs.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    return Promise.resolve([
      pairs.map((pair) => pair[0]),
      pairs.map((pair) => pair[1]),
    ]);
  }

  createPermutedSetup(): never {
    throw new Error("this engine runs identifier-revealing rounds only");
  }

  receiveIndexTable(): never {
    throw new Error("this engine runs identifier-revealing rounds only");
  }

  matchPermutedRound(): never {
    throw new Error("this engine runs identifier-revealing rounds only");
  }

  finishPermutedCount(): never {
    throw new Error("this engine runs identifier-revealing rounds only");
  }

  dispose(): void {
    this.inner.dispose();
  }
}

/** @internal */
export function setupOrderUncheckedJoiner(
  library: PackedEngine,
): PSIParticipant {
  return new PSIParticipant(
    "client",
    library,
    { role: "joiner", verbose: -1 },
    UNBOUNDED_PSI_ELEMENTS,
    new SetupOrderUncheckedEngine(library, psiTestKey(7)),
  );
}

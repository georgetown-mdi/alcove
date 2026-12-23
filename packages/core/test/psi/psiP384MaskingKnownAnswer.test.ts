import { createECDH } from "node:crypto";
import { readFileSync } from "node:fs";

import { beforeAll, describe, expect, test } from "vitest";

import PSI from "@openmined/psi.js";
import type { PackedEngine, PackedKey } from "@openmined/psi.js/packed";

import { PSI_ENGINE_SUITE } from "../../src/psi/psiEngine.ts";
import { loadNativeAddonOrSkip } from "../utils/nativeAddon.ts";
import { maskedSet, reMaskedSet } from "../utils/packedPsiReference.ts";
import {
  ALCOVE_DST,
  type AffinePoint,
  compressedHex,
  curveRightHandSide,
  decodePoint,
  FIELD_PRIME,
  GROUP_ORDER,
  hashToCurve,
  isOnCurve,
  isSquare,
  keyScalar,
  maskedPoints,
  mod,
  modInverse,
  multiply,
  P384_CURVE,
  RFC9380_P384_VECTORS,
  RFC9380_TEST_DST,
  rfc9380Mismatches,
  SUITE,
  toBigInt,
  toFixedBytes,
  uncompressed,
} from "@alcove/testkit/p384MaskingReference";

// Independent known answer for the P-384 masking: the reference in
// p384MaskingReference.ts is first held to RFC 9380's own vectors, then to the
// checked-in psi-p384-masking-vectors.json, and the vendored engine is held to
// the file on the WebAssembly module and the native addon.

interface MaskingVector {
  maskingKeyHex: string;
  reMaskingKeyHex: string;
  input: string;
  inputUtf8Hex: string;
  hashedHex: string;
  maskedHex: string;
  reMaskedHex: string;
  unmaskedHex: string;
}

interface Refusal {
  name: string;
  refusedBecause: string;
  hex: string;
}

interface MaskingVectorsFile {
  suite: string;
  dst: string;
  vectors: MaskingVector[];
  refusals: Refusal[];
}

const VECTORS_FILE = JSON.parse(
  readFileSync(
    new URL(
      "../../../testkit/vectors/psi-p384-masking-vectors.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as MaskingVectorsFile;

const P384_COMPRESSED_BYTES = 49;
const P256_COMPRESSED_BYTES = 33;

const decodeHex = (hex: string): AffinePoint => {
  const point = decodePoint(Buffer.from(hex, "hex"));
  expect(point).toBeDefined();
  return point!;
};

describe("independent P-384 arithmetic", () => {
  test("the curve constants agree with OpenSSL's secp384r1", () => {
    const ecdh = createECDH(P384_CURVE);
    ecdh.setPrivateKey(toFixedBytes(1n, 48));
    const generator = ecdh.getPublicKey();
    const g = {
      x: toBigInt(generator.subarray(1, 49)),
      y: toBigInt(generator.subarray(49, 97)),
    };
    expect(isOnCurve(g)).toBe(true);

    ecdh.setPrivateKey(toFixedBytes(GROUP_ORDER - 1n, 48));
    expect(ecdh.getPublicKey().toString("hex")).toBe(
      uncompressed({ x: g.x, y: FIELD_PRIME - g.y }).toString("hex"),
    );
  });

  // RFC 9380 Appendix J.2.1, P384_XMD:SHA-384_SSWU_RO_.
  test.each(RFC9380_P384_VECTORS)(
    "hash_to_curve reproduces RFC 9380 J.2.1 for a msg of $msg.length bytes",
    ({ msg, px, py }) => {
      const result = hashToCurve(Buffer.from(msg, "utf8"), RFC9380_TEST_DST);
      expect(isOnCurve(result.q0)).toBe(true);
      expect(isOnCurve(result.q1)).toBe(true);
      expect(uncompressed(result.point).toString("hex")).toBe(`04${px}${py}`);
    },
  );

  // RFC 9497 Appendix A.4.1, OPRF(P-384, SHA-384), mode 0, as transcribed in
  // the PSI fork's P-384 spike test: the map under a second tag, and the
  // multiply and inverse the masking uses.
  test("the map and multiply reproduce RFC 9497's OPRF(P-384, SHA-384)", () => {
    const dst = "HashToGroup-OPRFV1-\x00-P384-SHA384";
    const serverKey = keyScalar(
      "dfe7ddc41a4646901184f2b432616c8ba6d452f9bcd0c4f75a5150ef2b2ed02ef40b8b92f60ae591bcabd72a6518f188",
    );
    const blind = keyScalar(
      "504650f53df8f16f6861633388936ea23338fa65ec36e0290022b48eb562889d89dbfa691d1cde91517fa222ed7ad364",
    );
    const vectors = [
      {
        input: "00",
        blinded:
          "02a36bc90e6db34096346eaf8b7bc40ee1113582155ad3797003ce614c835a874343701d3f2debbd80d97cbe45de6e5f1f",
        evaluated:
          "03af2a4fc94770d7a7bf3187ca9cc4faf3732049eded2442ee50fbddda58b70ae2999366f72498cdbc43e6f2fc184afe30",
      },
      {
        input: "5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a",
        blinded:
          "02def6f418e3484f67a124a2ce1bfb19de7a4af568ede6a1ebb2733882510ddd43d05f2b1ab5187936a55e50a847a8b900",
        evaluated:
          "034e9b9a2960b536f2ef47d8608b21597ba400d5abfa1825fd21c36b75f927f396bf3716c96129d1fa4a77fa1d479c8d7b",
      },
    ];
    for (const vector of vectors) {
      const hashed = hashToCurve(Buffer.from(vector.input, "hex"), dst).point;
      expect(compressedHex(multiply(blind, hashed))).toBe(vector.blinded);
      const blinded = decodeHex(vector.blinded);
      expect(compressedHex(multiply(serverKey, blinded))).toBe(
        vector.evaluated,
      );
      expect(
        compressedHex(multiply(modInverse(blind, GROUP_ORDER), blinded)),
      ).toBe(compressedHex(hashed));
    }
  });
});

describe("P-384 masking vectors file", () => {
  beforeAll(() => {
    expect(rfc9380Mismatches()).toEqual([]);
  });

  test("names the RFC 9380 suite and Alcove's tag", () => {
    expect(VECTORS_FILE.suite).toBe(SUITE);
    expect(VECTORS_FILE.dst).toBe(ALCOVE_DST);
    expect(ALCOVE_DST).toBe(`ALCOVE-PSI-V02-with-${SUITE}`);
  });

  test("every key is 48 big-endian bytes in 1..n-1, one with a leading zero", () => {
    const keys = VECTORS_FILE.vectors.flatMap((vector) => [
      vector.maskingKeyHex,
      vector.reMaskingKeyHex,
    ]);
    for (const key of keys) {
      expect(Buffer.from(key, "hex")).toHaveLength(48);
      expect(() => keyScalar(key)).not.toThrow();
    }
    expect(keys.some((key) => key.startsWith("00"))).toBe(true);
  });

  test("the inputs cover empty, ASCII, multi-byte UTF-8 and long values", () => {
    const inputs = VECTORS_FILE.vectors.map((vector) => vector.input);
    for (const vector of VECTORS_FILE.vectors) {
      expect(Buffer.from(vector.input, "utf8").toString("hex")).toBe(
        vector.inputUtf8Hex,
      );
    }
    const utf8Length = (input: string) => Buffer.byteLength(input, "utf8");
    expect(inputs).toContain("");
    expect(inputs.some((input) => /^[\x20-\x7e]{1,64}$/.test(input))).toBe(
      true,
    );
    expect(inputs.some((input) => utf8Length(input) > input.length)).toBe(true);
    expect(inputs.some((input) => utf8Length(input) > 128)).toBe(true);
  });

  test("every entry recomputes from its keys and input", () => {
    expect(VECTORS_FILE.vectors.length).toBeGreaterThan(0);
    for (const vector of VECTORS_FILE.vectors) {
      expect(
        maskedPoints(
          vector.maskingKeyHex,
          vector.reMaskingKeyHex,
          vector.input,
        ),
      ).toEqual({
        hashedHex: vector.hashedHex,
        maskedHex: vector.maskedHex,
        reMaskedHex: vector.reMaskedHex,
        unmaskedHex: vector.unmaskedHex,
      });
    }
  });

  test("re-masking and unmasking agree with multiplying H directly", () => {
    for (const vector of VECTORS_FILE.vectors) {
      const maskingKey = keyScalar(vector.maskingKeyHex);
      const reMaskingKey = keyScalar(vector.reMaskingKeyHex);
      const hashed = decodeHex(vector.hashedHex);
      for (const hex of [
        vector.hashedHex,
        vector.maskedHex,
        vector.reMaskedHex,
        vector.unmaskedHex,
      ]) {
        expect(Buffer.from(hex, "hex")).toHaveLength(P384_COMPRESSED_BYTES);
      }
      expect(
        compressedHex(
          multiply(mod(maskingKey * reMaskingKey, GROUP_ORDER), hashed),
        ),
      ).toBe(vector.reMaskedHex);
      expect(compressedHex(multiply(reMaskingKey, hashed))).toBe(
        vector.unmaskedHex,
      );
    }
  });

  const refusal = (name: string): Buffer => {
    const entry = VECTORS_FILE.refusals.find((r) => r.name === name);
    expect(entry).toBeDefined();
    return Buffer.from(entry!.hex, "hex");
  };

  test("the wrong-length refusals are a valid point one byte off", () => {
    const valid = Buffer.from(VECTORS_FILE.vectors[0]!.maskedHex, "hex");
    expect(decodePoint(valid)).toBeDefined();
    const short = refusal("shortPoint");
    const long = refusal("longPoint");
    expect(short).toHaveLength(P384_COMPRESSED_BYTES - 1);
    expect(long).toHaveLength(P384_COMPRESSED_BYTES + 1);
    expect(short.equals(valid.subarray(0, -1))).toBe(true);
    expect(long.subarray(0, -1).equals(valid)).toBe(true);
    expect(decodePoint(short)).toBeUndefined();
    expect(decodePoint(long)).toBeUndefined();
  });

  test("the off-curve refusal's x has no square root for y", () => {
    const encoded = refusal("xNotOnCurve");
    expect(encoded).toHaveLength(P384_COMPRESSED_BYTES);
    expect([0x02, 0x03]).toContain(encoded[0]);
    const x = toBigInt(encoded.subarray(1));
    expect(x < FIELD_PRIME).toBe(true);
    expect(isSquare(curveRightHandSide(x))).toBe(false);
    expect(decodePoint(encoded)).toBeUndefined();
  });

  test("the P-256 refusal decodes on P-256 and not on P-384", () => {
    const encoded = refusal("p256Point");
    expect(encoded).toHaveLength(P256_COMPRESSED_BYTES);
    expect(decodePoint(encoded, "prime256v1")).toBeDefined();
    expect(decodePoint(encoded)).toBeUndefined();
  });

  test("the file lists exactly these refusals", () => {
    expect(VECTORS_FILE.refusals.map((r) => r.name).sort()).toEqual([
      "longPoint",
      "p256Point",
      "shortPoint",
      "xNotOnCurve",
    ]);
  });
});

const BACKENDS: ReadonlyArray<
  readonly [string, () => Promise<PackedEngine | undefined>]
> = [
  ["WebAssembly", () => PSI()],
  ["native", () => loadNativeAddonOrSkip()],
];

const hexBytes = (hex: string): Uint8Array =>
  Uint8Array.from(Buffer.from(hex, "hex"));

// The match under `key` pairs `response` with `setup` where unmasking a
// response point under `key` gives the setup point; with one point in each,
// a pair is the unmasked point equalling the setup's.
function unmasksTo(
  psi: PackedEngine,
  key: Uint8Array,
  response: Uint8Array,
  setup: Uint8Array,
): number {
  const handle: PackedKey = psi.keyFromBytes(PSI_ENGINE_SUITE, key);
  const match = handle.createMatch();
  try {
    const setupBytes = psi.allocateBytes(setup.byteLength);
    setupBytes.view().set(setup);
    match.addSetupPiece(setupBytes);
    setupBytes.free();
    match.sealSetup();
    const responseBytes = psi.allocateBytes(response.byteLength);
    responseBytes.view().set(response);
    match.matchResponsePiece(responseBytes);
    responseBytes.free();
    return match.finish().matchCount;
  } finally {
    match.delete();
    handle.delete();
  }
}

describe.each(BACKENDS)(
  "the %s engine against the vectors file",
  (_name, load) => {
    let psi: PackedEngine | undefined;

    beforeAll(async () => {
      psi = await load();
    });

    test("masks, re-masks and unmasks every entry to the file's points", (ctx) => {
      if (!psi) {
        ctx.skip();
        return;
      }
      for (const vector of VECTORS_FILE.vectors) {
        const masked = maskedSet(psi, hexBytes(vector.maskingKeyHex), [
          vector.input,
        ]);
        expect(Buffer.from(masked).toString("hex")).toBe(vector.maskedHex);
        const reMasked = reMaskedSet(
          psi,
          hexBytes(vector.reMaskingKeyHex),
          masked,
        );
        expect(Buffer.from(reMasked).toString("hex")).toBe(vector.reMaskedHex);
        expect(
          unmasksTo(
            psi,
            hexBytes(vector.maskingKeyHex),
            hexBytes(vector.reMaskedHex),
            hexBytes(vector.unmaskedHex),
          ),
        ).toBe(1);
        expect(
          unmasksTo(
            psi,
            hexBytes(vector.maskingKeyHex),
            hexBytes(vector.reMaskedHex),
            hexBytes(vector.maskedHex),
          ),
        ).toBe(0);
      }
    });

    test("refuses to re-mask each encoding the file lists", (ctx) => {
      if (!psi) {
        ctx.skip();
        return;
      }
      const key = hexBytes(VECTORS_FILE.vectors[0]!.reMaskingKeyHex);
      for (const entry of VECTORS_FILE.refusals) {
        const encoded = hexBytes(entry.hex);
        expect(() => reMaskedSet(psi!, key, encoded), entry.name).toThrow();
      }
      expect(() =>
        reMaskedSet(psi!, key, hexBytes(refusalHex("xNotOnCurve"))),
      ).toThrow(
        /^re-mask input element 0 is not a canonical compressed P-384 point/,
      );
    });

    test("refuses a key outside 1 to n-1", (ctx) => {
      if (!psi) {
        ctx.skip();
        return;
      }
      for (const scalar of [0n, GROUP_ORDER]) {
        expect(() =>
          psi!.keyFromBytes(PSI_ENGINE_SUITE, toFixedBytes(scalar, 48)),
        ).toThrow(/^the masking key is outside 1 to n-1/);
      }
    });
  },
);

function refusalHex(name: string): string {
  const entry = VECTORS_FILE.refusals.find((r) => r.name === name);
  if (entry === undefined) throw new Error(`no refusal ${name}`);
  return entry.hex;
}

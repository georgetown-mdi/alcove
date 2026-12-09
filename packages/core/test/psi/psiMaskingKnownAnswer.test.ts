import { createECDH, createHash, ECDH } from "node:crypto";

import { beforeAll, describe, expect, test } from "vitest";

import PSI from "@openmined/psi.js";
import type { PSILibrary } from "@openmined/psi.js/implementation/psi.d.ts";

import { loadNativeAddonOrSkip } from "../utils/nativeAddon";

// Independent known answer for the PSI masking: hash-to-curve and scalar
// multiplication recomputed with Node's OpenSSL-backed crypto, checked against
// the vendored engine's masked elements on both backends. The map it follows is
// stated in docs/spec/PROTOCOL.md, The masking map. crypto cannot give the y
// parity of a scalar product, so that step is a BigInt point addition whose
// result must match crypto's x-coordinate of (k+1)P.

const CURVE = "prime256v1";
const FIELD_PRIME = 2n ** 256n - 2n ** 224n + 2n ** 192n + 2n ** 96n - 1n;
const GROUP_ORDER =
  0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const CURVE_A = FIELD_PRIME - 3n;
const CURVE_B =
  0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn;

interface AffinePoint {
  x: bigint;
  y: bigint;
}

const toBigInt = (bytes: Uint8Array): bigint =>
  bytes.length === 0 ? 0n : BigInt(`0x${Buffer.from(bytes).toString("hex")}`);

const to32Bytes = (value: bigint): Buffer =>
  Buffer.from(value.toString(16).padStart(64, "0"), "hex");

// BN_bn2bin: big-endian with no leading zero bytes, empty for zero.
const toMinimalBytes = (value: bigint): Buffer => {
  if (value === 0n) return Buffer.alloc(0);
  const hex = value.toString(16);
  return Buffer.from(hex.length % 2 === 0 ? hex : `0${hex}`, "hex");
};

const mod = (value: bigint, modulus: bigint): bigint =>
  ((value % modulus) + modulus) % modulus;

const modPow = (base: bigint, exponent: bigint, modulus: bigint): bigint => {
  let result = 1n;
  let b = mod(base, modulus);
  let e = exponent;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % modulus;
    b = (b * b) % modulus;
    e >>= 1n;
  }
  return result;
};

const curveRightHandSide = (x: bigint): bigint =>
  mod(x * x * x + CURVE_A * x + CURVE_B, FIELD_PRIME);

const isQuadraticResidue = (value: bigint): boolean =>
  modPow(value, (FIELD_PRIME - 1n) / 2n, FIELD_PRIME) === 1n;

const addPoints = (p: AffinePoint, q: AffinePoint): AffinePoint => {
  if (p.x === q.x) throw new Error("fixture hit a doubling or inverse pair");
  const slope = mod(
    (q.y - p.y) * modPow(q.x - p.x, FIELD_PRIME - 2n, FIELD_PRIME),
    FIELD_PRIME,
  );
  const x = mod(slope * slope - p.x - q.x, FIELD_PRIME);
  return { x, y: mod(slope * (p.x - x) - p.y, FIELD_PRIME) };
};

const uncompressed = (point: AffinePoint): Buffer =>
  Buffer.concat([Buffer.from([0x04]), to32Bytes(point.x), to32Bytes(point.y)]);

const compressed = (point: AffinePoint): string =>
  Buffer.concat([
    Buffer.from([point.y & 1n ? 0x03 : 0x02]),
    to32Bytes(point.x),
  ]).toString("hex");

// OpenSSL decompresses the point, or throws when x is not on the curve.
const decompress = (
  prefix: 0x02 | 0x03,
  x: bigint,
): AffinePoint | undefined => {
  let bytes: Buffer;
  try {
    bytes = ECDH.convertKey(
      Buffer.concat([Buffer.from([prefix]), to32Bytes(x)]),
      CURVE,
      undefined,
      undefined,
      "uncompressed",
    ) as Buffer;
  } catch {
    return undefined;
  }
  return {
    x: toBigInt(bytes.subarray(1, 33)),
    y: toBigInt(bytes.subarray(33, 65)),
  };
};

const sha256 = (bytes: Uint8Array): Buffer =>
  createHash("sha256").update(bytes).digest();

// private-join-and-compute Context::RandomOracle for SHA-256 and a 256-bit
// modulus: two blocks, SHA-256(0x01 || m) || SHA-256(0x02 || m), read as one
// 512-bit big-endian integer and reduced mod p.
const randomOracleSha256 = (message: Uint8Array): bigint =>
  mod(
    toBigInt(
      Buffer.concat([
        sha256(Buffer.concat([Buffer.from([0x01]), message])),
        sha256(Buffer.concat([Buffer.from([0x02]), message])),
      ]),
    ),
    FIELD_PRIME,
  );

interface HashedPoint {
  point: AffinePoint;
  candidates: bigint[];
}

const hashToCurve = (input: string): HashedPoint => {
  let x = randomOracleSha256(Buffer.from(input, "utf8"));
  const candidates = [x];
  for (;;) {
    const point = decompress(0x02, x);
    expect(point !== undefined).toBe(isQuadraticResidue(curveRightHandSide(x)));
    if (point) {
      expect(point.y & 1n).toBe(0n);
      expect(mod(point.y * point.y, FIELD_PRIME)).toBe(curveRightHandSide(x));
      return { point, candidates };
    }
    x = randomOracleSha256(toMinimalBytes(x));
    candidates.push(x);
  }
};

const ecdhX = (scalar: bigint, point: AffinePoint): bigint => {
  const ecdh = createECDH(CURVE);
  ecdh.setPrivateKey(to32Bytes(scalar));
  return toBigInt(ecdh.computeSecret(uncompressed(point)));
};

const multiply = (scalar: bigint, point: AffinePoint): AffinePoint => {
  const x = ecdhX(scalar, point);
  const xOfNext = ecdhX(mod(scalar + 1n, GROUP_ORDER), point);
  const matches = ([0x02, 0x03] as const)
    .map((prefix) => decompress(prefix, x))
    .filter(
      (candidate): candidate is AffinePoint =>
        candidate !== undefined && addPoints(candidate, point).x === xOfNext,
    );
  expect(matches).toHaveLength(1);
  return matches[0]!;
};

// Covers: an input the map takes on its first hash; inputs whose first
// hash is rejected, once and four times; an input whose rejected x has a
// leading zero byte, so its rehash reads fewer than 32 bytes; the empty
// string; and a non-ASCII value, hashed as its UTF-8 bytes.
const INPUTS = [
  "alcove-kat-1",
  "alcove-kat-0",
  "alcove-kat-2",
  "alcove-kat-707",
  "",
  "José Núñez",
];

// The engine reads a key as an unsigned big-endian integer of any length
// (BN_bin2bn); the second key is 31 bytes, a value below 2^248.
const KEYS = [
  "3f1a5c7e9b2d4f6081a3c5e7092b4d6f8091b3d5f7193b5d7f9fb1d3f5a7c9e1",
  "7b0e3d9c1a5f2e8d4c6b0a9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c",
];

const keyBytes = (hex: string): Uint8Array =>
  Uint8Array.from(Buffer.from(hex, "hex"));

const hexList = (elements: Uint8Array[]): string[] =>
  elements.map((element) => Buffer.from(element).toString("hex"));

describe("independent P-256 arithmetic", () => {
  test("the curve constants agree with OpenSSL's prime256v1", () => {
    const ecdh = createECDH(CURVE);
    ecdh.setPrivateKey(to32Bytes(1n));
    const generator = ecdh.getPublicKey();
    const g = {
      x: toBigInt(generator.subarray(1, 33)),
      y: toBigInt(generator.subarray(33, 65)),
    };
    expect(mod(g.y * g.y, FIELD_PRIME)).toBe(curveRightHandSide(g.x));

    ecdh.setPrivateKey(to32Bytes(GROUP_ORDER - 1n));
    expect(toBigInt(ecdh.getPublicKey())).toBe(
      toBigInt(uncompressed({ x: g.x, y: FIELD_PRIME - g.y })),
    );
  });

  test("the fixtures reach the map's retry and short-encoding paths", () => {
    const attempts = INPUTS.map((input) => hashToCurve(input).candidates);
    expect(attempts[0]).toHaveLength(1);
    expect(attempts[1]).toHaveLength(2);
    expect(attempts[2]).toHaveLength(5);
    expect(
      attempts[3]!.slice(0, -1).some((x) => toMinimalBytes(x).length < 32),
    ).toBe(true);
    expect(keyBytes(KEYS[1]!)).toHaveLength(31);
  });
});

const expectedMasking = (serverKeyHex: string, clientKeyHex: string) => {
  const serverKey = toBigInt(keyBytes(serverKeyHex));
  const clientKey = toBigInt(keyBytes(clientKeyHex));
  const hashed = INPUTS.map((input) => hashToCurve(input).point);
  const clientMasked = hashed.map((point) => multiply(clientKey, point));
  const doubleMasked = clientMasked.map((point) => multiply(serverKey, point));
  const jointKey = mod(serverKey * clientKey, GROUP_ORDER);
  expect(doubleMasked.map(compressed)).toEqual(
    hashed.map((point) => compressed(multiply(jointKey, point))),
  );
  return {
    server: hashed.map((point) => compressed(multiply(serverKey, point))),
    client: clientMasked.map(compressed),
    reMasked: doubleMasked.map(compressed),
  };
};

const KEY_ASSIGNMENTS = [
  { server: KEYS[0]!, client: KEYS[1]! },
  { server: KEYS[1]!, client: KEYS[0]! },
];

const checkEngine = (psi: PSILibrary): void => {
  for (const keys of KEY_ASSIGNMENTS) {
    const expected = expectedMasking(keys.server, keys.client);
    const server = psi.server!.createFromKey(keyBytes(keys.server), true);
    const client = psi.client!.createFromKey(keyBytes(keys.client), true);
    try {
      const setup = server.createSetupMessage(
        0.001,
        INPUTS.length,
        INPUTS,
        psi.dataStructure.Raw,
      );
      const setupElements = setup.getRaw()!.getEncryptedElementsList_asU8();
      expect(hexList(setupElements).sort()).toEqual(
        [...expected.server].sort(),
      );

      const request = client.createRequest(INPUTS);
      expect(hexList(request.getEncryptedElementsList_asU8())).toEqual(
        expected.client,
      );

      const response = server.processRequest(request);
      expect(hexList(response.getEncryptedElementsList_asU8())).toEqual(
        expected.reMasked,
      );
    } finally {
      server.delete();
      client.delete();
    }
  }
};

describe("PSI masking known answer", () => {
  let wasm: PSILibrary;
  let native: PSILibrary | undefined;

  beforeAll(async () => {
    wasm = await PSI();
    native = await loadNativeAddonOrSkip();
  });

  test("the WASM engine masks as the independent computation does", () => {
    checkEngine(wasm);
  });

  test("the native addon masks as the independent computation does", (ctx) => {
    if (!native) {
      ctx.skip();
      return;
    }
    checkEngine(native);
  });
});

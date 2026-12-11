// Independent reference for the P-384 PSI masking: RFC 9380 hash_to_curve under
// suite P384_XMD:SHA-384_SSWU_RO_ in BigInt over P-384's field, and scalar
// multiplication with Node's OpenSSL-backed secp384r1 ECDH. ECDH gives only the
// x coordinate of a product, so the y parity is a BigInt point addition whose
// result must match ECDH's x of (k+1)P. Loaded by Node directly from
// generate-psi-p384-masking-vectors.mjs, so it uses erasable syntax only.

import { createECDH, createHash, ECDH } from "node:crypto";

/** OpenSSL's name for P-384. */
export const P384_CURVE = "secp384r1";
/** The P-384 field prime. */
export const FIELD_PRIME = 2n ** 384n - 2n ** 128n - 2n ** 96n + 2n ** 32n - 1n;
/** The P-384 group order n. */
export const GROUP_ORDER =
  0xffffffffffffffffffffffffffffffffffffffffffffffffc7634d81f4372ddf581a0db248b0a77aecec196accc52973n;
const CURVE_A = FIELD_PRIME - 3n;
const CURVE_B =
  0xb3312fa7e23ee7e4988e056be3f82d19181d9c6efe8141120314088f5013875ac656398d8a2ed19d2a85c8edd3ec2aefn;

const SSWU_Z = FIELD_PRIME - 12n;
const FIELD_BYTES = 48;
// L = ceil((ceil(log2(p)) + k) / 8) with security parameter k = 192.
const HASH_TO_FIELD_BYTES = 72;
const SHA384_BLOCK_BYTES = 128;
const SHA384_OUTPUT_BYTES = 48;

/** The suite name RFC 9380 gives this map. */
export const SUITE = "P384_XMD:SHA-384_SSWU_RO_";
/** The domain separation tag of RFC 9380's own P-384 test vectors. */
export const RFC9380_TEST_DST = "QUUX-V01-CS02-with-P384_XMD:SHA-384_SSWU_RO_";
/** Alcove's domain separation tag for the P-384 masking. */
export const ALCOVE_DST = "ALCOVE-PSI-V02-with-P384_XMD:SHA-384_SSWU_RO_";

/** A finite point on P-384 in affine coordinates. */
export interface AffinePoint {
  x: bigint;
  y: bigint;
}

/** Big-endian bytes as an unsigned integer. */
export const toBigInt = (bytes: Uint8Array): bigint =>
  bytes.length === 0 ? 0n : BigInt(`0x${Buffer.from(bytes).toString("hex")}`);

/** An integer below 2^(8 * length) as exactly `length` big-endian bytes. */
export const toFixedBytes = (value: bigint, length: number): Buffer => {
  const hex = value.toString(16);
  if (value < 0n || hex.length > length * 2) {
    throw new Error(`value does not fit in ${length} bytes`);
  }
  return Buffer.from(hex.padStart(length * 2, "0"), "hex");
};

/** The non-negative residue of `value` mod `modulus`. */
export const mod = (value: bigint, modulus: bigint): bigint =>
  ((value % modulus) + modulus) % modulus;

/** `base` raised to `exponent` mod `modulus`. */
export const modPow = (
  base: bigint,
  exponent: bigint,
  modulus: bigint,
): bigint => {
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

/** The inverse of a non-zero `value` mod the prime `modulus`. */
export const modInverse = (value: bigint, modulus: bigint): bigint =>
  modPow(value, modulus - 2n, modulus);

/** x^3 + ax + b over the field. */
export const curveRightHandSide = (x: bigint): bigint =>
  mod(x * x * x + CURVE_A * x + CURVE_B, FIELD_PRIME);

/** Whether `value` is a square in the field, zero included. */
export const isSquare = (value: bigint): boolean => {
  const legendre = modPow(value, (FIELD_PRIME - 1n) / 2n, FIELD_PRIME);
  return legendre === 0n || legendre === 1n;
};

/** Whether `point` satisfies the curve equation. */
export const isOnCurve = (point: AffinePoint): boolean =>
  mod(point.y * point.y, FIELD_PRIME) === curveRightHandSide(point.x);

// p = 3 mod 4, so a square's root is value^((p + 1) / 4).
const squareRoot = (value: bigint): bigint =>
  modPow(value, (FIELD_PRIME + 1n) / 4n, FIELD_PRIME);

const sgn0 = (value: bigint): bigint => mod(value, FIELD_PRIME) & 1n;

/** The sum of two points; undefined is the point at infinity. */
export const addPoints = (
  p: AffinePoint,
  q: AffinePoint,
): AffinePoint | undefined => {
  let slope: bigint;
  if (p.x === q.x) {
    if (mod(p.y + q.y, FIELD_PRIME) === 0n) return undefined;
    slope = mod(
      (3n * p.x * p.x + CURVE_A) * modInverse(2n * p.y, FIELD_PRIME),
      FIELD_PRIME,
    );
  } else {
    slope = mod(
      (q.y - p.y) * modInverse(mod(q.x - p.x, FIELD_PRIME), FIELD_PRIME),
      FIELD_PRIME,
    );
  }
  const x = mod(slope * slope - p.x - q.x, FIELD_PRIME);
  return { x, y: mod(slope * (p.x - x) - p.y, FIELD_PRIME) };
};

/** The SEC 1 uncompressed encoding, 97 bytes. */
export const uncompressed = (point: AffinePoint): Buffer =>
  Buffer.concat([
    Buffer.from([0x04]),
    toFixedBytes(point.x, FIELD_BYTES),
    toFixedBytes(point.y, FIELD_BYTES),
  ]);

/** The SEC 1 compressed encoding, 49 bytes, as hex. */
export const compressedHex = (point: AffinePoint): string =>
  Buffer.concat([
    Buffer.from([point.y & 1n ? 0x03 : 0x02]),
    toFixedBytes(point.x, FIELD_BYTES),
  ]).toString("hex");

/**
 * A SEC 1 encoded point decoded by OpenSSL on `curve`, or undefined when
 * OpenSSL refuses it.
 */
export const decodePoint = (
  encoded: Uint8Array,
  curve: string = P384_CURVE,
): AffinePoint | undefined => {
  let bytes: Buffer;
  try {
    bytes = ECDH.convertKey(
      encoded,
      curve,
      undefined,
      undefined,
      "uncompressed",
    ) as Buffer;
  } catch {
    return undefined;
  }
  const half = (bytes.length - 1) / 2;
  return {
    x: toBigInt(bytes.subarray(1, 1 + half)),
    y: toBigInt(bytes.subarray(1 + half)),
  };
};

const sha384 = (...parts: Uint8Array[]): Buffer => {
  const hash = createHash("sha384");
  for (const part of parts) hash.update(part);
  return hash.digest();
};

/** RFC 9380 section 5.3.1 expand_message_xmd over SHA-384. */
export const expandMessageXmd = (
  message: Uint8Array,
  dst: Uint8Array,
  lengthInBytes: number,
): Buffer => {
  const blockCount = Math.ceil(lengthInBytes / SHA384_OUTPUT_BYTES);
  if (blockCount > 255 || lengthInBytes > 65535 || dst.length > 255) {
    throw new Error("expand_message_xmd parameters out of range");
  }
  const dstPrime = Buffer.concat([dst, Buffer.from([dst.length])]);
  const b0 = sha384(
    Buffer.alloc(SHA384_BLOCK_BYTES),
    message,
    toFixedBytes(BigInt(lengthInBytes), 2),
    Buffer.from([0]),
    dstPrime,
  );
  const blocks = [sha384(b0, Buffer.from([1]), dstPrime)];
  for (let i = 2; i <= blockCount; i++) {
    const previous = blocks[blocks.length - 1]!;
    const mixed = Buffer.from(b0.map((byte, index) => byte ^ previous[index]!));
    blocks.push(sha384(mixed, Buffer.from([i]), dstPrime));
  }
  return Buffer.concat(blocks).subarray(0, lengthInBytes);
};

/** RFC 9380 section 5.2 hash_to_field with count 2 and m = 1. */
export const hashToField = (
  message: Uint8Array,
  dst: Uint8Array,
): [bigint, bigint] => {
  const uniform = expandMessageXmd(message, dst, 2 * HASH_TO_FIELD_BYTES);
  return [
    mod(toBigInt(uniform.subarray(0, HASH_TO_FIELD_BYTES)), FIELD_PRIME),
    mod(toBigInt(uniform.subarray(HASH_TO_FIELD_BYTES)), FIELD_PRIME),
  ];
};

/** RFC 9380 section 6.6.2 simplified SWU for P-384, Z = -12. */
export const mapToCurveSimpleSwu = (u: bigint): AffinePoint => {
  const zu2 = mod(SSWU_Z * u * u, FIELD_PRIME);
  const denominator = mod(zu2 * zu2 + zu2, FIELD_PRIME);
  const tv1 = denominator === 0n ? 0n : modInverse(denominator, FIELD_PRIME);
  const x1 =
    tv1 === 0n
      ? mod(
          CURVE_B * modInverse(mod(SSWU_Z * CURVE_A, FIELD_PRIME), FIELD_PRIME),
          FIELD_PRIME,
        )
      : mod(
          mod(-CURVE_B * modInverse(CURVE_A, FIELD_PRIME), FIELD_PRIME) *
            (1n + tv1),
          FIELD_PRIME,
        );
  const gx1 = curveRightHandSide(x1);
  let x: bigint;
  let y: bigint;
  if (isSquare(gx1)) {
    x = x1;
    y = squareRoot(gx1);
  } else {
    x = mod(zu2 * x1, FIELD_PRIME);
    y = squareRoot(curveRightHandSide(x));
  }
  if (sgn0(u) !== sgn0(y)) y = mod(-y, FIELD_PRIME);
  return { x, y };
};

/** The intermediate values and result of one hash_to_curve. */
export interface HashToCurveResult {
  u0: bigint;
  u1: bigint;
  q0: AffinePoint;
  q1: AffinePoint;
  point: AffinePoint;
}

/** RFC 9380 hash_to_curve; the cofactor is 1, so clear_cofactor is the identity. */
export const hashToCurve = (
  message: Uint8Array,
  dst: string,
): HashToCurveResult => {
  const [u0, u1] = hashToField(message, Buffer.from(dst, "utf8"));
  const q0 = mapToCurveSimpleSwu(u0);
  const q1 = mapToCurveSimpleSwu(u1);
  const point = addPoints(q0, q1);
  if (point === undefined) throw new Error("hash_to_curve reached infinity");
  return { u0, u1, q0, q1, point };
};

const ecdhX = (scalar: bigint, point: AffinePoint): bigint => {
  const ecdh = createECDH(P384_CURVE);
  ecdh.setPrivateKey(toFixedBytes(scalar, FIELD_BYTES));
  return toBigInt(ecdh.computeSecret(uncompressed(point)));
};

/** scalar x point, for a scalar in 1..n-2. */
export const multiply = (scalar: bigint, point: AffinePoint): AffinePoint => {
  if (scalar < 1n || scalar > GROUP_ORDER - 2n) {
    throw new Error("scalar outside 1..n-2");
  }
  const x = ecdhX(scalar, point);
  const xOfNext = ecdhX(scalar + 1n, point);
  const matches = [0x02, 0x03]
    .map((prefix) =>
      decodePoint(
        Buffer.concat([Buffer.from([prefix]), toFixedBytes(x, FIELD_BYTES)]),
      ),
    )
    .filter(
      (candidate): candidate is AffinePoint =>
        candidate !== undefined && addPoints(candidate, point)?.x === xOfNext,
    );
  if (matches.length !== 1) throw new Error("y parity is not determined");
  return matches[0]!;
};

/** A key as a scalar: 48 big-endian bytes in 1..n-1. */
export const keyScalar = (keyHex: string): bigint => {
  const bytes = Buffer.from(keyHex, "hex");
  const scalar = toBigInt(bytes);
  if (bytes.length !== FIELD_BYTES || scalar < 1n || scalar >= GROUP_ORDER) {
    throw new Error("a key is 48 big-endian bytes in 1..n-1");
  }
  return scalar;
};

/** The points one input yields under a masking key k1 and a re-masking key k2. */
export interface MaskedPoints {
  hashedHex: string;
  maskedHex: string;
  reMaskedHex: string;
  unmaskedHex: string;
}

/**
 * H = hash_to_curve(UTF-8 of input) under Alcove's tag; masked k1 x H;
 * re-masked k2 x masked; unmasked k1^-1 x re-masked, which is k2 x H.
 */
export const maskedPoints = (
  maskingKeyHex: string,
  reMaskingKeyHex: string,
  input: string,
): MaskedPoints => {
  const maskingKey = keyScalar(maskingKeyHex);
  const reMaskingKey = keyScalar(reMaskingKeyHex);
  const hashed = hashToCurve(Buffer.from(input, "utf8"), ALCOVE_DST).point;
  const masked = multiply(maskingKey, hashed);
  const reMasked = multiply(reMaskingKey, masked);
  const unmasked = multiply(modInverse(maskingKey, GROUP_ORDER), reMasked);
  return {
    hashedHex: compressedHex(hashed),
    maskedHex: compressedHex(masked),
    reMaskedHex: compressedHex(reMasked),
    unmaskedHex: compressedHex(unmasked),
  };
};

// RFC 9380 Appendix J.2.1, as transcribed in the PSI fork's P-384 spike test.
/** RFC 9380's P384_XMD:SHA-384_SSWU_RO_ vectors: each msg and its P. */
export const RFC9380_P384_VECTORS: { msg: string; px: string; py: string }[] = [
  {
    msg: "",
    px: "eb9fe1b4f4e14e7140803c1d99d0a93cd823d2b024040f9c067a8eca1f5a2eeac9ad604973527a356f3fa3aeff0e4d83",
    py: "0c21708cff382b7f4643c07b105c2eaec2cead93a917d825601e63c8f21f6abd9abc22c93c2bed6f235954b25048bb1a",
  },
  {
    msg: "abc",
    px: "e02fc1a5f44a7519419dd314e29863f30df55a514da2d655775a81d413003c4d4e7fd59af0826dfaad4200ac6f60abe1",
    py: "01f638d04d98677d65bef99aef1a12a70a4cbb9270ec55248c04530d8bc1f8f90f8a6a859a7c1f1ddccedf8f96d675f6",
  },
  {
    msg: "abcdef0123456789",
    px: "bdecc1c1d870624965f19505be50459d363c71a699a496ab672f9a5d6b78676400926fbceee6fcd1780fe86e62b2aa89",
    py: "57cf1f99b5ee00f3c201139b3bfe4dd30a653193778d89a0accc5e0f47e46e4e4b85a0595da29c9494c1814acafe183c",
  },
  {
    msg: `q128_${"q".repeat(128)}`,
    px: "03c3a9f401b78c6c36a52f07eeee0ec1289f178adf78448f43a3850e0456f5dd7f7633dd31676d990eda32882ab486c0",
    py: "cc183d0d7bdfd0a3af05f50e16a3f2de4abbc523215bf57c848d5ea662482b8c1f43dc453a93b94a8026db58f3f5d878",
  },
  {
    msg: `a512_${"a".repeat(512)}`,
    px: "7b18d210b1f090ac701f65f606f6ca18fb8d081e3bc6cbd937c5604325f1cdea4c15c10a54ef303aabf2ea58bd9947a4",
    py: "ea857285a33abb516732915c353c75c576bf82ccc96adb63c094dde580021eddeafd91f8c0bfee6f636528f3d0c47fd2",
  },
];

/** The RFC 9380 vectors this reference does not reproduce, by msg length. */
export const rfc9380Mismatches = (): string[] =>
  RFC9380_P384_VECTORS.filter(({ msg, px, py }) => {
    const { point } = hashToCurve(Buffer.from(msg, "utf8"), RFC9380_TEST_DST);
    return uncompressed(point).toString("hex") !== `04${px}${py}`;
  }).map(({ msg }) => `msg of ${msg.length} bytes`);

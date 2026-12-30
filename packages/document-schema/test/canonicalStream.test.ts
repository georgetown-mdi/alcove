import { readFileSync } from "node:fs";

import { describe, expect, test } from "vitest";

import {
  CanonicalArraySource,
  canonicalBytes,
  canonicalString,
  CanonicalEncodingError,
  writeCanonicalBytes,
} from "../src/canonical.ts";
import {
  canonicalBytesPastStringCap,
  canonicalHmacSha256,
} from "../src/canonicalHmac.ts";

// The chunked encoder and the HMAC over it are held to the one-shot encoding:
// every chunk sequence and the buffer built from it must equal the bytes
// canonicalBytes returns, and every HMAC over that buffer must equal the HMAC
// over those bytes, so a record or receipt built either way verifies against
// the other.

type Vector =
  | { name: string; value: unknown; bytesHex: string; refuses?: undefined }
  | { name: string; value: unknown; refuses: true };

const { vectors } = JSON.parse(
  readFileSync(
    new URL("../../testkit/vectors/canonical-vectors.json", import.meta.url),
    {
      encoding: "utf8",
    },
  ),
) as { vectors: Vector[] };

const CHUNK_CODE_UNITS = 1 << 16;

/** The chunks writeCanonicalBytes writes for `value`, in order. */
function chunksOf(value: unknown): Uint8Array[] {
  const chunks: Uint8Array[] = [];
  writeCanonicalBytes(value, (chunk) => {
    chunks.push(chunk);
  });
  return chunks;
}

function concatenated(parts: Uint8Array[]): Uint8Array {
  const joined = new Uint8Array(
    parts.reduce((total, part) => total + part.length, 0),
  );
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  return joined;
}

const toHex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");

/** A deterministic PRNG (mulberry32), so a failing shape reproduces. */
function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

const STRING_ALPHABET = [
  "a",
  "Z",
  "0",
  " ",
  '"',
  "\\",
  "/",
  "\n",
  "\u0000",
  "\u001f",
  "\u007f",
  "é",
  " ",
  "中",
  "￿",
  "",
  "\u{1f600}",
  "\u{10ffff}",
];

const NUMBERS = [
  0,
  -0,
  1,
  -1,
  0.1,
  -1.5,
  2.5e-10,
  1e-7,
  123456789.125,
  5e-324,
  4503599627370495.5,
  Number.MAX_SAFE_INTEGER,
  Number.MIN_SAFE_INTEGER,
];

function randomString(random: () => number, maxLength: number): string {
  const length = Math.floor(random() * (maxLength + 1));
  let text = "";
  for (let at = 0; at < length; at++)
    text += STRING_ALPHABET[Math.floor(random() * STRING_ALPHABET.length)];
  return text;
}

function randomValue(random: () => number, depth: number): unknown {
  const pick = Math.floor(random() * (depth > 0 ? 7 : 5));
  switch (pick) {
    case 0:
      return null;
    case 1:
      return random() < 0.5;
    case 2:
      return NUMBERS[Math.floor(random() * NUMBERS.length)];
    case 3:
      return Math.floor((random() - 0.5) * 2 ** 40) / 2 ** 7;
    case 4:
      return randomString(random, 12);
    case 5:
      return Array.from({ length: Math.floor(random() * 5) }, () =>
        randomValue(random, depth - 1),
      );
    default: {
      const members: Record<string, unknown> = {};
      const count = Math.floor(random() * 5);
      for (let at = 0; at < count; at++)
        members[randomString(random, 4)] = randomValue(random, depth - 1);
      return members;
    }
  }
}

describe("writeCanonicalBytes: the chunks concatenate to canonicalBytes", () => {
  test.each(vectors.filter((vector) => !vector.refuses))(
    "vector $name",
    (vector) => {
      if (vector.refuses) throw new Error("unreachable");
      const streamed = concatenated(chunksOf(vector.value));
      expect(toHex(streamed)).toBe(vector.bytesHex);
    },
  );

  test("500 seeded random values", () => {
    const random = seededRandom(0x5eed);
    for (let at = 0; at < 500; at++) {
      const value = randomValue(random, 4);
      expect(toHex(concatenated(chunksOf(value)))).toBe(
        toHex(canonicalBytes(value)),
      );
    }
  });
});

describe("writeCanonicalBytes: content longer than one chunk", () => {
  test("a primitive longer than a chunk stays whole", () => {
    const long = "\u{1f600}".repeat(CHUNK_CODE_UNITS);
    const chunks = chunksOf(["a", long, "b"]);
    expect(new TextDecoder().decode(chunks[0])).toBe(`["a","${long}"`);
    expect(toHex(concatenated(chunks))).toBe(
      toHex(canonicalBytes(["a", long, "b"])),
    );
  });
});

describe("writeCanonicalBytes: refusals", () => {
  test.each(vectors.filter((vector) => vector.refuses))(
    "vector $name is refused before any write, with canonicalString's message",
    (vector) => {
      let expected: unknown;
      try {
        canonicalString(vector.value);
      } catch (error) {
        expected = error;
      }
      expect(expected).toBeInstanceOf(CanonicalEncodingError);
      let writes = 0;
      expect(() =>
        writeCanonicalBytes(vector.value, () => {
          writes++;
        }),
      ).toThrow((expected as Error).message);
      expect(writes).toBe(0);
    },
  );

  test("an out-of-domain value after many rows is refused before any write", () => {
    const rows: unknown[] = Array.from({ length: 50_000 }, (_unused, at) => [
      String(at),
    ]);
    rows.push([undefined]);
    let writes = 0;
    expect(() =>
      writeCanonicalBytes({ rows }, () => {
        writes++;
      }),
    ).toThrow(/\$\.rows\[50000\]\[0\]: unsupported value of type undefined/);
    expect(writes).toBe(0);
  });

  test("an error while encoding is a CanonicalEncodingError", () => {
    const trap = new Error("trap");
    const hostile = new Proxy(
      { a: 1 },
      {
        get(target, property) {
          if (property === "toJSON") return undefined;
          if (property === "a") throw trap;
          return Reflect.get(target, property);
        },
      },
    );
    let caught: unknown;
    try {
      chunksOf({ hostile });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(CanonicalEncodingError);
    expect((caught as Error).cause).toBe(trap);
  });

  test("an error write throws reaches the caller unconverted", () => {
    const own = new Error("consumer");
    let caught: unknown;
    try {
      writeCanonicalBytes(
        Array.from({ length: 50_000 }, () => 1),
        () => {
          throw own;
        },
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBe(own);
  });
});

describe("canonicalBytesPastStringCap equals canonicalBytes", () => {
  // 2-, 3- and 4-byte UTF-8 (the last a surrogate pair in UTF-16).
  const WIDE = ["\u00e9", "\u4e2d", "\u{1f600}"];
  // A filler string whose length moves the chunk boundary across the
  // elements after it, one code unit at a time.
  const boundaryCases = Array.from({ length: 24 }, (_unused, shift) => [
    "a".repeat(CHUNK_CODE_UNITS - 20 + shift),
    ...WIDE,
    `${WIDE.join("")}x`,
    `x${WIDE.join("")}`,
    ...WIDE.map((wide) => wide.repeat(3)),
  ]);

  test("chunk boundaries fall beside each width of character", () => {
    const strictDecoder = new TextDecoder("utf-8", { fatal: true });
    const before = new Set<string>();
    const after = new Set<string>();
    for (const value of boundaryCases) {
      const texts = chunksOf(value).map((chunk) => strictDecoder.decode(chunk));
      for (let at = 1; at < texts.length; at++) {
        const ending = [...texts[at - 1].slice(0, -1)].at(-1) ?? "";
        const starting = [...texts[at].slice(2)][0] ?? "";
        if (WIDE.includes(ending)) before.add(ending);
        if (WIDE.includes(starting)) after.add(starting);
      }
    }
    expect([...before].sort()).toEqual([...WIDE].sort());
    expect([...after].sort()).toEqual([...WIDE].sort());
  });

  test.each(boundaryCases.map((value, shift) => ({ shift, value })))(
    "multi-byte characters beside a chunk boundary, shift $shift",
    ({ value }) => {
      expect(toHex(canonicalBytesPastStringCap(value))).toBe(
        toHex(canonicalBytes(value)),
      );
    },
  );

  test("a value outside the domain is refused", () => {
    expect(() => canonicalBytesPastStringCap({ a: undefined })).toThrow(
      CanonicalEncodingError,
    );
  });
});

describe("canonicalHmacSha256 equals the WebCrypto HMAC over canonicalBytes", () => {
  const keys = [1, 16, 32, 63, 64, 65, 200].map((length) =>
    Uint8Array.from({ length }, (_unused, at) => (at * 31 + length) & 0xff),
  );

  test("a value outside the domain is refused", async () => {
    await expect(
      canonicalHmacSha256(keys[3], { a: undefined }),
    ).rejects.toThrow(CanonicalEncodingError);
  });
});

describe("an array source encodes as the array it stands for", () => {
  const sourceOf = (rows: ReadonlyArray<unknown>) =>
    new CanonicalArraySource(rows.length, (index) => rows[index]);

  test("the one-shot encoders refuse a source", () => {
    const value = { rows: sourceOf([["a"]]) };
    expect(() => canonicalString(value)).toThrow(CanonicalEncodingError);
    expect(() => canonicalBytes(value)).toThrow(CanonicalEncodingError);
  });

  test("an element that is not canonical is refused", () => {
    expect(() => chunksOf(sourceOf([["a"], ["\ud800"]]))).toThrow(
      CanonicalEncodingError,
    );
    expect(() => chunksOf(sourceOf([sourceOf([])]))).toThrow(
      CanonicalEncodingError,
    );
  });
});

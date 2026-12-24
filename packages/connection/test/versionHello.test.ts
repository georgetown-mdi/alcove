import { describe, expect, test } from "vitest";

import {
  noCommonVersionMessage,
  helloPrologue,
  readHello,
  selectVersions,
  type SupportedVersions,
} from "../src/versionHello.ts";

import {
  MESSAGE_ENVELOPE_VERSION,
  MESSAGE_TYPE_BINARY,
  MESSAGE_TYPE_OBJECT,
  envelopeVersionForFrame,
  envelopeVersionToWrite,
} from "../src/fileSyncFraming.ts";
import { enc, toBase64Url } from "@alcove/crypto-primitives/crypto";

describe("the selection rule", () => {
  test("each layer takes the highest version both offer", () => {
    const local: SupportedVersions = {
      kex: [1, 3, 4],
      protocol: [1, 2, 5],
      envelope: [1, 2],
    };
    const partner: SupportedVersions = {
      kex: [3, 4, 9],
      protocol: [2, 5, 7],
      envelope: [1],
    };
    const selection = selectVersions(local, partner);
    expect(selection).toEqual({
      ok: true,
      negotiated: { kex: 4, protocol: 5, envelope: 1 },
    });
    expect(selectVersions(partner, local)).toEqual(selection);
  });

  test("a layer with no common version is no selection, naming the older side", () => {
    const base = { kex: [3], envelope: [1] };
    expect(
      selectVersions(
        { ...base, protocol: [3, 4] },
        { ...base, protocol: [1, 2] },
      ),
    ).toEqual({ ok: false, olderVersion: "partner" });
    expect(
      selectVersions(
        { ...base, protocol: [1, 2] },
        { ...base, protocol: [3, 4] },
      ),
    ).toEqual({ ok: false, olderVersion: "this-party" });
    expect(
      selectVersions(
        { ...base, protocol: [1, 3] },
        { ...base, protocol: [2, 4] },
      ),
    ).toEqual({ ok: false, olderVersion: "unknown" });
  });
});

describe("reading a hello", () => {
  const wire = (text: string) => toBase64Url(enc.encode(text));

  test("a member this build does not know is accepted, and the bytes are kept as received", () => {
    const text = '{"kex":[3],"protocol":[1],"envelope":[1],"later":{"x":[1]}}';
    const hello = readHello(wire(text));
    expect(hello?.versions).toEqual({ kex: [3], protocol: [1], envelope: [1] });
    expect(new TextDecoder().decode(hello!.bytes)).toBe(text);
  });

  test.each([
    ["a missing layer", '{"kex":[3],"protocol":[1]}'],
    ["an empty layer", '{"kex":[3],"protocol":[],"envelope":[1]}'],
    ["a non-integer version", '{"kex":[3],"protocol":[1.5],"envelope":[1]}'],
    ["a zero version", '{"kex":[3],"protocol":[0],"envelope":[1]}'],
    ["a non-object", "[1,2,3]"],
    ["text that is not JSON", "kex=3"],
  ])("%s is refused", (_name, text) => {
    expect(readHello(wire(text))).toBeUndefined();
  });

  test("a hello over 1024 bytes is refused", () => {
    const text = `{"kex":[3],"protocol":[1],"envelope":[1],"x":"${"a".repeat(1024)}"}`;
    expect(readHello(wire(text))).toBeUndefined();
  });

  test("a hello of exactly 1024 bytes is read and one of 1025 is refused", () => {
    const helloOfBytes = (bytes: number) => {
      const head = '{"kex":[3],"protocol":[1],"envelope":[1],"x":"';
      const text = `${head}${"a".repeat(bytes - head.length - 2)}"}`;
      expect(enc.encode(text).length).toBe(bytes);
      return wire(text);
    };
    expect(readHello(helloOfBytes(1024))?.versions).toEqual({
      kex: [3],
      protocol: [1],
      envelope: [1],
    });
    expect(readHello(helloOfBytes(1025))).toBeUndefined();
  });

  test("the prologue is each hello behind its two-byte length, initiator first", () => {
    const prologue = helloPrologue(Uint8Array.of(7, 8), Uint8Array.of(9));
    expect([...prologue]).toEqual([0, 2, 7, 8, 0, 1, 9]);
  });
});

describe("the hello over a handshake", () => {
  test("the refusal holds nothing the partner authored", () => {
    for (const side of ["this-party", "partner", "unknown"] as const)
      expect(noCommonVersionMessage(side)).not.toMatch(/\d/);
  });
});

describe("the negotiated envelope version", () => {
  test("a party's first file-sync frame is version 1 whatever was negotiated, and later frames the negotiated one", () => {
    expect(MESSAGE_ENVELOPE_VERSION).toBe(1);
    expect(envelopeVersionForFrame(true, 7)).toBe(1);
    expect(envelopeVersionForFrame(false, 7)).toBe(7);
    expect(envelopeVersionForFrame(false, undefined)).toBe(1);
  });

  test("a party writes every JSON message at version 1 whatever was negotiated, and a binary frame at the version due", () => {
    for (const firstFrame of [true, false])
      for (const negotiated of [undefined, 1, 2, 7])
        expect(
          envelopeVersionToWrite(MESSAGE_TYPE_OBJECT, firstFrame, negotiated),
        ).toBe(MESSAGE_ENVELOPE_VERSION);
    for (const negotiated of [1, 2, 7]) {
      expect(
        envelopeVersionToWrite(MESSAGE_TYPE_BINARY, true, negotiated),
      ).toBe(1);
      expect(
        envelopeVersionToWrite(MESSAGE_TYPE_BINARY, false, negotiated),
      ).toBe(negotiated);
    }
    expect(envelopeVersionToWrite(MESSAGE_TYPE_BINARY, false, undefined)).toBe(
      1,
    );
  });
});

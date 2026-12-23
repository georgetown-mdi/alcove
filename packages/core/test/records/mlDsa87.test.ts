import { afterEach, describe, expect, test, vi } from "vitest";

import {
  ML_DSA_87_PUBLIC_KEY_BYTES,
  ML_DSA_87_SIGNATURE_BYTES,
  generateMlDsa87PrivateJwk,
  importMlDsa87KeyPair,
  importMlDsa87PrivateKey,
  importMlDsa87PublicKey,
  probeMlDsa87Signing,
  probeMlDsa87Verifying,
  signWithMlDsa87,
  verifyWithMlDsa87,
} from "../../src/records/mlDsa87.ts";
import { ML_DSA_87_PROBE_VECTOR } from "../../src/internal/records/mlDsa87ProbeVector.ts";
import { SigningError } from "../../src/records/signingKeys.ts";
import { fromBase64Url, toBase64Url } from "@alcove/crypto-primitives/crypto";

const MESSAGE = new TextEncoder().encode("a fixed test message");

/** `crypto.subtle` with one method replaced, for a probe to run against. */
function subtleWith(
  method: "importKey" | "sign" | "verify",
  replacement: (...args: Array<unknown>) => Promise<unknown>,
): SubtleCrypto {
  return new Proxy(crypto.subtle, {
    get(target, property) {
      if (property === method) return replacement;
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
});

describe("ML-DSA-87 through crypto.subtle", () => {
  test("a generated key exports at the sizes FIPS 204 fixes", async () => {
    const jwk = await generateMlDsa87PrivateJwk();
    expect(fromBase64Url(jwk.pub)).toHaveLength(ML_DSA_87_PUBLIC_KEY_BYTES);
    expect(jwk.pub).toHaveLength(3456);
    expect(fromBase64Url(jwk.priv)).toHaveLength(32);
    expect(jwk.priv).toHaveLength(43);
    expect(Object.keys(jwk).sort()).toEqual(["alg", "kty", "priv", "pub"]);
  });

  test("signs randomized, 4,627-byte signatures that verify, and refuses a flipped bit", async () => {
    const jwk = await generateMlDsa87PrivateJwk();
    const pair = await importMlDsa87KeyPair(jwk);
    expect(pair.privateKey.extractable).toBe(false);
    const first = await signWithMlDsa87(pair.privateKey, MESSAGE);
    const second = await signWithMlDsa87(pair.privateKey, MESSAGE);
    expect(first).not.toBe(second);
    expect(first).toHaveLength(6170);
    const signature = fromBase64Url(first);
    expect(signature).toHaveLength(ML_DSA_87_SIGNATURE_BYTES);
    const publicKey = await importMlDsa87PublicKey(jwk);
    expect(await verifyWithMlDsa87(publicKey, signature, MESSAGE)).toBe(true);
    signature[100] = (signature[100] as number) ^ 1;
    expect(await verifyWithMlDsa87(publicKey, signature, MESSAGE)).toBe(false);
  });

  test("a public key of another length is refused, naming the length seen", async () => {
    const jwk = await generateMlDsa87PrivateJwk();
    const short = toBase64Url(fromBase64Url(jwk.pub).subarray(1));
    await expect(
      importMlDsa87PublicKey({ ...jwk, pub: short }),
    ).rejects.toThrow(/must be 2592 bytes, got 2591/);
    await expect(
      importMlDsa87PrivateKey({
        ...jwk,
        priv: toBase64Url(new Uint8Array(31)),
      }),
    ).rejects.toThrow(/seed must be 32 bytes, got 31/);
  });

  test("a private key whose pub is another key's is refused by the platform, which nothing relies on", async () => {
    const jwk = await generateMlDsa87PrivateJwk();
    const other = await generateMlDsa87PrivateJwk();
    await expect(
      importMlDsa87PrivateKey({ ...jwk, pub: other.pub }),
    ).rejects.toThrow(SigningError);
  });
});

describe("the probes of 'Where a runtime offers ML-DSA-87'", () => {
  test("both pass on this runtime, Node with its default provider", async () => {
    expect(await probeMlDsa87Verifying()).toBe(true);
    expect(await probeMlDsa87Signing()).toBe(true);
  });

  test("the verifying probe's constant is a signature over its message that a flipped bit breaks", async () => {
    const publicKey = await importMlDsa87PublicKey({
      kty: "AKP",
      alg: "ML-DSA-87",
      pub: ML_DSA_87_PROBE_VECTOR.publicKey,
    });
    const message = new TextEncoder().encode(ML_DSA_87_PROBE_VECTOR.message);
    const signature = fromBase64Url(ML_DSA_87_PROBE_VECTOR.signature);
    expect(await verifyWithMlDsa87(publicKey, signature, message)).toBe(true);
    signature[0] = (signature[0] as number) ^ 1;
    expect(await verifyWithMlDsa87(publicKey, signature, message)).toBe(false);
  });

  test("a runtime refusing the import fails both probes, never throwing", async () => {
    const refusing = subtleWith("importKey", () =>
      Promise.reject(new DOMException("unsupported", "NotSupportedError")),
    );
    expect(await probeMlDsa87Verifying(refusing)).toBe(false);
    expect(await probeMlDsa87Signing(refusing)).toBe(false);
  });

  test("a verify answering false fails both probes", async () => {
    const answeringFalse = subtleWith("verify", () => Promise.resolve(false));
    expect(await probeMlDsa87Verifying(answeringFalse)).toBe(false);
    expect(await probeMlDsa87Signing(answeringFalse)).toBe(false);
  });

  test("a runtime that verifies and cannot sign fails the signing probe only", async () => {
    const refusingSign = subtleWith("sign", () =>
      Promise.reject(new DOMException("unsupported", "NotSupportedError")),
    );
    expect(await probeMlDsa87Verifying(refusingSign)).toBe(true);
    expect(await probeMlDsa87Signing(refusingSign)).toBe(false);
  });

  test("this process runs each probe once and keeps its outcome", async () => {
    const importKey = vi.spyOn(crypto.subtle, "importKey");
    const { RUNTIME_ML_DSA_87_SUPPORT } =
      await import("../../src/records/mlDsa87.ts");
    expect(await RUNTIME_ML_DSA_87_SUPPORT.verifies()).toBe(true);
    expect(importKey).toHaveBeenCalledTimes(1);
    expect(await RUNTIME_ML_DSA_87_SUPPORT.signs()).toBe(true);
    // The signing probe imports the private and the public key.
    expect(importKey).toHaveBeenCalledTimes(3);
    expect(await RUNTIME_ML_DSA_87_SUPPORT.verifies()).toBe(true);
    expect(await RUNTIME_ML_DSA_87_SUPPORT.signs()).toBe(true);
    expect(importKey).toHaveBeenCalledTimes(3);
  });
});

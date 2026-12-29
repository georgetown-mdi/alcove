import { readFileSync } from "node:fs";

import { afterEach, describe, expect, test, vi } from "vitest";

import {
  agreedHandshake,
  computeKexKeys,
  deriveKeyAgreement,
  describeKexSuite,
  detectMlKem1024,
  detectSupportedVersions,
  initiatorConfirmTag,
  isImplementedKexSuite,
  responderConfirmTag,
  responderMessage2,
  runKex,
  supportedVersions,
  type MlKemTranscript,
} from "../src/kex.ts";
import {
  encodeHello,
  helloPrologue,
  type SupportedVersions,
} from "@alcove/connection/versionHello";
import { deriveNextSecret, importRotationValue } from "../src/nextSecret.ts";
import { wrapRotationValue } from "../src/nextSecret.ts";
import {
  behindNotice,
  historyProof,
  historyVerifierBytes,
} from "../src/rotationHistory.ts";
import { fromBase64Url, toBase64Url } from "@alcove/crypto-primitives/crypto";
import {
  AuthenticationError,
  type ConnectionError,
} from "@alcove/errors/errors";
import {
  createMessagePipe,
  type MessageConnection,
} from "@alcove/connection/messageConnection";

// Key-exchange suite 4, P-256 ECDH with ML-KEM-1024
// (docs/spec/KEY_EXCHANGE.md, "Suite 4: P-256 ECDH with ML-KEM-1024"), on
// this process's crypto.subtle: the detection, the checked-in known-answer
// vectors in both roles, the published ML-KEM-1024 anchor, the selection, and
// the rules of that section's "Test vectors and checks" that kex.test.ts (the
// platform's import measurement, the message sizes) does not hold.

const GENERIC_FAILURE = "key exchange authentication failed";
const PSK_A = new Uint8Array(32).fill(0x42);
const PSK_B = new Uint8Array(32).fill(0x43);
const ML_KEM_1024 = { name: "ML-KEM-1024" } as const;
const ECDH_P256 = { name: "ECDH", namedCurve: "P-256" } as const;

const BOTH_SUITES = supportedVersions({ mlKem1024Available: true });
const SUITE_3_ONLY = supportedVersions();

afterEach(() => {
  vi.restoreAllMocks();
});

// --- helpers -----------------------------------------------------------------

function fromHex(hex: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(hex.match(/../g)!.map((b) => parseInt(b, 16)));
}

function toHex(u: Uint8Array): string {
  return Array.from(u, (b) => b.toString(16).padStart(2, "0")).join("");
}

function concat(
  ...parts: Array<Uint8Array<ArrayBuffer>>
): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

// The KEM methods this build's typings do not all declare.
interface KemSubtle {
  generateKey(
    algorithm: typeof ML_KEM_1024,
    extractable: boolean,
    usages: string[],
  ): Promise<CryptoKeyPair>;
  exportKey(format: string, key: CryptoKey): Promise<ArrayBuffer | JsonWebKey>;
  importKey(
    format: string,
    keyData: Uint8Array<ArrayBuffer>,
    algorithm: typeof ML_KEM_1024 | "HKDF",
    extractable: boolean,
    usages: string[],
  ): Promise<CryptoKey>;
  encapsulateKey(
    algorithm: typeof ML_KEM_1024,
    key: CryptoKey,
    sharedKeyAlgorithm: "HKDF",
    extractable: boolean,
    usages: string[],
  ): Promise<{ sharedKey: CryptoKey; ciphertext: ArrayBuffer }>;
  decapsulateKey(
    algorithm: typeof ML_KEM_1024,
    key: CryptoKey,
    ciphertext: Uint8Array<ArrayBuffer>,
    sharedKeyAlgorithm: "HKDF",
    extractable: boolean,
    usages: string[],
  ): Promise<CryptoKey>;
  decapsulateBits(
    algorithm: typeof ML_KEM_1024,
    key: CryptoKey,
    ciphertext: Uint8Array<ArrayBuffer>,
  ): Promise<ArrayBuffer>;
}

const kem = (): KemSubtle => crypto.subtle as unknown as KemSubtle;

async function mlKemPair(): Promise<{
  decapsulationKey: CryptoKey;
  encapsulationKey: Uint8Array<ArrayBuffer>;
}> {
  const pair = await kem().generateKey(ML_KEM_1024, false, ["decapsulateKey"]);
  return {
    decapsulationKey: pair.privateKey,
    encapsulationKey: new Uint8Array(
      (await kem().exportKey("raw-public", pair.publicKey)) as ArrayBuffer,
    ),
  };
}

async function p256Pair(): Promise<{
  privateKey: CryptoKey;
  publicKey: Uint8Array<ArrayBuffer>;
}> {
  const pair = await crypto.subtle.generateKey(ECDH_P256, false, ["deriveKey"]);
  return {
    privateKey: pair.privateKey,
    publicKey: new Uint8Array(
      await crypto.subtle.exportKey("raw", pair.publicKey),
    ),
  };
}

// The two keys hold the same secret where one HKDF over each agrees.
async function sameHkdfSecret(a: CryptoKey, b: CryptoKey): Promise<boolean> {
  const params = {
    name: "HKDF",
    hash: "SHA-256",
    salt: new Uint8Array(0),
    info: new Uint8Array(0),
  };
  const x = new Uint8Array(await crypto.subtle.deriveBits(params, a, 256));
  const y = new Uint8Array(await crypto.subtle.deriveBits(params, b, 256));
  return toHex(x) === toHex(y);
}

function importHkdf(bytes: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  return kem().importKey("raw", bytes, "HKDF", false, ["deriveBits"]);
}

function importVectorPrivateKey(
  privateHex: string,
  publicPointHex: string,
): Promise<CryptoKey> {
  const point = fromHex(publicPointHex);
  return crypto.subtle.importKey(
    "jwk",
    {
      kty: "EC",
      crv: "P-256",
      d: toBase64Url(fromHex(privateHex)),
      x: toBase64Url(point.slice(1, 33)),
      y: toBase64Url(point.slice(33, 65)),
    },
    ECDH_P256,
    false,
    ["deriveKey"],
  );
}

// An encapsulation key whose first 12-bit coefficient is 4095, at or above q.
function withCoefficientAboveQ(
  encapsulationKey: Uint8Array<ArrayBuffer>,
): Uint8Array<ArrayBuffer> {
  const out = Uint8Array.from(encapsulationKey);
  out[0] = 0xff;
  out[1] = (out[1] as number) | 0x0f;
  return out;
}

// --- vectors -----------------------------------------------------------------

interface Suite4Case {
  name: string;
  initiatorRequestsEncryption: boolean;
  responderRequestsEncryption: boolean;
  handshakeHashHex: string;
  sessionKeyHex: string;
  initiatorConfirmHex: string;
  responderConfirmHex: string;
  wrappedInitiatorValueHex: string;
  wrappedResponderValueHex: string;
  underPrevious: {
    handshakeHashHex: string;
    sessionKeyHex: string;
    confirmKeyHex: string;
    responderConfirmHex: string;
    wrappedInitiatorValueHex: string;
    initiatorConfirmHex: string;
  };
  wire: {
    msg1: { hello: string; e: Record<string, string>; reqEnc: boolean };
    msg2: Record<string, unknown> & { e: string };
  };
}

interface KexVectors {
  inputs: {
    pskHex: string;
    previousPskHex: string;
    initiatorEphemeralPrivateHex: string;
    responderEphemeralPrivateHex: string;
    initiatorValueHex: string;
    responderValueHex: string;
  };
  derived: {
    initiatorEphemeralPublicHex: string;
    responderEphemeralPublicHex: string;
  };
  history: { verifierHex: string; previousVerifierHex: string };
  suite4: {
    construction: { protocolName: string; hybridInputsLabel: string };
    inputs: { mlKemSeedHex: string; ciphertextHex: string };
    derived: {
      encapsulationKeyHex: string;
      mlKemSharedSecretHex: string;
      initiatorShareHex: string;
      responderShareHex: string;
      keyAgreementFixedInfoHex: string;
      keyAgreementEeHex: string;
      keyAgreementKaHex: string;
      keyAgreementHistoryInputHex: string;
      hybridKaHex: string;
      hybridHistoryInputHex: string;
      initiatorHelloHex: string;
      responderHelloHex: string;
      prologueHex: string;
      chainingKeyHex: string;
      confirmKeyHex: string;
      nextSecret: string;
    };
    history: {
      initiatorProofHex: string;
      responderProofHex: string;
      noticeCount: number;
      initiatorNoticeHex: string;
      responderNoticeHex: string;
    };
    cases: Suite4Case[];
  };
  externalAnchors: {
    mlKem1024: {
      seedHex: string;
      encapsulationKeyHex: string;
      ciphertextHex: string;
      sharedSecretHex: string;
    };
  };
}

const vectors: KexVectors = JSON.parse(
  readFileSync(
    new URL("../../testkit/vectors/kex-vectors.json", import.meta.url),
    {
      encoding: "utf-8",
    },
  ),
);
const v4 = vectors.suite4;

// The vector's two P-256 points and its key-agreement blocks, from the
// recorded private keys through the module's deriveKey path.
async function vectorBlocks(role: "initiator" | "responder") {
  const eInitPub = fromHex(vectors.derived.initiatorEphemeralPublicHex);
  const eRespPub = fromHex(vectors.derived.responderEphemeralPublicHex);
  const mine =
    role === "initiator"
      ? await importVectorPrivateKey(
          vectors.inputs.initiatorEphemeralPrivateHex,
          vectors.derived.initiatorEphemeralPublicHex,
        )
      : await importVectorPrivateKey(
          vectors.inputs.responderEphemeralPrivateHex,
          vectors.derived.responderEphemeralPublicHex,
        );
  const peer = await crypto.subtle.importKey(
    "raw",
    role === "initiator" ? eRespPub : eInitPub,
    ECDH_P256,
    false,
    [],
  );
  const blocks = await deriveKeyAgreement(mine, peer, eInitPub, eRespPub, 4);
  if (blocks === undefined) throw new Error("key agreement failed");
  return { eInitPub, eRespPub, blocks };
}

// The initiator's view of the ML-KEM half: its key from the seed, and the
// recorded ciphertext decapsulated under it.
async function initiatorMlKem(): Promise<MlKemTranscript> {
  const decapsulationKey = await kem().importKey(
    "raw-seed",
    fromHex(v4.inputs.mlKemSeedHex),
    ML_KEM_1024,
    false,
    ["decapsulateKey"],
  );
  const ciphertext = fromHex(v4.inputs.ciphertextHex);
  return {
    encapsulationKey: fromHex(v4.derived.encapsulationKeyHex),
    ciphertext,
    sharedSecret: await kem().decapsulateKey(
      ML_KEM_1024,
      decapsulationKey,
      ciphertext,
      "HKDF",
      false,
      ["deriveBits"],
    ),
  };
}

describe("suite 4 known-answer vectors", () => {
  test("the seed's encapsulation key and the ciphertext's shared secret are the vector's", async () => {
    const seedKey = await kem().importKey(
      "raw-seed",
      fromHex(v4.inputs.mlKemSeedHex),
      ML_KEM_1024,
      true,
      ["decapsulateKey"],
    );
    const jwk = (await kem().exportKey("jwk", seedKey)) as { pub: string };
    expect(toHex(fromBase64Url(jwk.pub))).toBe(v4.derived.encapsulationKeyHex);
    const mlKem = await initiatorMlKem();
    expect(
      await sameHkdfSecret(
        mlKem.sharedSecret,
        await importHkdf(fromHex(v4.derived.mlKemSharedSecretHex)),
      ),
    ).toBe(true);
    expect(v4.derived.initiatorShareHex).toBe(
      vectors.derived.initiatorEphemeralPublicHex +
        v4.derived.encapsulationKeyHex,
    );
    expect(v4.derived.responderShareHex).toBe(
      vectors.derived.responderEphemeralPublicHex + v4.inputs.ciphertextHex,
    );
  });

  test("the initiator role reproduces the FixedInfo, both derivations, both schedules, the rotation and the history", async () => {
    const { eInitPub, eRespPub, blocks } = await vectorBlocks("initiator");
    expect(toHex(blocks.ee)).toBe(v4.derived.keyAgreementEeHex);
    expect(toHex(blocks.ka)).toBe(v4.derived.keyAgreementKaHex);
    expect(toHex(blocks.historyInput)).toBe(
      v4.derived.keyAgreementHistoryInputHex,
    );
    const mlKem = await initiatorMlKem();
    const agreed = await agreedHandshake(
      { initiatorShare: eInitPub, responderShare: eRespPub },
      blocks,
      mlKem,
    );
    expect(toHex(agreed.keyAgreementOutput)).toBe(v4.derived.hybridKaHex);
    expect(toHex(agreed.shares.historyInput)).toBe(
      v4.derived.hybridHistoryInputHex,
    );
    const prologue = helloPrologue(
      fromHex(v4.derived.initiatorHelloHex),
      fromHex(v4.derived.responderHelloHex),
    );
    expect(toHex(prologue)).toBe(v4.derived.prologueHex);
    expect(toHex(encodeHello(BOTH_SUITES))).toBe(v4.derived.initiatorHelloHex);

    const initiatorValue = await importRotationValue(
      fromHex(vectors.inputs.initiatorValueHex),
    );
    expect(v4.cases).toHaveLength(4);
    for (const c of v4.cases) {
      const schedule = (psk: Uint8Array<ArrayBuffer>) =>
        computeKexKeys(
          psk,
          prologue,
          eInitPub,
          eRespPub,
          agreed.ee,
          c.initiatorRequestsEncryption,
          c.responderRequestsEncryption,
          mlKem,
        );
      const k = await schedule(fromHex(vectors.inputs.pskHex));
      expect(toHex(k.chainingKey)).toBe(v4.derived.chainingKeyHex);
      expect(toHex(k.confirmKey)).toBe(v4.derived.confirmKeyHex);
      expect(toHex(k.handshakeHash)).toBe(c.handshakeHashHex);
      expect(toHex(k.sessionKey)).toBe(c.sessionKeyHex);
      expect(
        toHex(await responderConfirmTag(k.confirmKey, k.handshakeHash, false)),
      ).toBe(c.responderConfirmHex);
      const wrapped = await wrapRotationValue(
        k.sessionKey,
        "initiator",
        initiatorValue,
      );
      expect(toHex(wrapped)).toBe(c.wrappedInitiatorValueHex);
      expect(
        toHex(
          await initiatorConfirmTag(
            k.confirmKey,
            k.handshakeHash,
            false,
            wrapped,
          ),
        ),
      ).toBe(c.initiatorConfirmHex);
      const p = await schedule(fromHex(vectors.inputs.previousPskHex));
      expect(toHex(p.handshakeHash)).toBe(c.underPrevious.handshakeHashHex);
      expect(toHex(p.sessionKey)).toBe(c.underPrevious.sessionKeyHex);
      const wrappedUnderPrevious = await wrapRotationValue(
        p.sessionKey,
        "initiator",
        initiatorValue,
      );
      expect(
        toHex(
          await initiatorConfirmTag(
            p.confirmKey,
            p.handshakeHash,
            true,
            wrappedUnderPrevious,
          ),
        ),
      ).toBe(c.underPrevious.initiatorConfirmHex);
    }

    const verifier = await historyVerifierBytes(fromHex(vectors.inputs.pskHex));
    const previousVerifier = await historyVerifierBytes(
      fromHex(vectors.inputs.previousPskHex),
    );
    expect(
      toHex(await historyProof(verifier, "initiator", agreed.shares)),
    ).toBe(v4.history.initiatorProofHex);
    expect(
      toHex(
        await behindNotice(
          previousVerifier,
          "initiator",
          v4.history.noticeCount,
          agreed.shares,
        ),
      ),
    ).toBe(v4.history.initiatorNoticeHex);
    expect(
      await deriveNextSecret(
        agreed.keyAgreementOutput,
        fromHex(vectors.inputs.initiatorValueHex),
        fromHex(vectors.inputs.responderValueHex),
      ),
    ).toBe(v4.derived.nextSecret);
  });

  test("the responder role, given the vector's ciphertext and K_pq for its encapsulation, sends the vector's message 2", async () => {
    const { eInitPub, eRespPub, blocks } = await vectorBlocks("responder");
    const mlKem: MlKemTranscript = {
      encapsulationKey: fromHex(v4.derived.encapsulationKeyHex),
      ciphertext: fromHex(v4.inputs.ciphertextHex),
      sharedSecret: await importHkdf(fromHex(v4.derived.mlKemSharedSecretHex)),
    };
    const agreed = await agreedHandshake(
      { initiatorShare: eInitPub, responderShare: eRespPub },
      blocks,
      mlKem,
    );
    expect(toHex(agreed.keyAgreementOutput)).toBe(v4.derived.hybridKaHex);
    expect(toHex(agreed.shares.historyInput)).toBe(
      v4.derived.hybridHistoryInputHex,
    );
    for (const c of v4.cases) {
      const { message, schedules } = await responderMessage2(
        fromHex(vectors.inputs.pskHex),
        { previous: fromHex(vectors.inputs.previousPskHex), history: [] },
        fromHex(v4.derived.responderHelloHex),
        fromHex(v4.derived.prologueHex),
        agreed,
        c.initiatorRequestsEncryption,
        c.responderRequestsEncryption,
      );
      expect(toHex(fromBase64Url(message.e))).toBe(
        v4.derived.responderShareHex,
      );
      expect(message).toEqual(c.wire.msg2);
      expect(toHex(schedules[0].chainingKey)).toBe(v4.derived.chainingKeyHex);
      expect(toHex(schedules[0].handshakeHash)).toBe(c.handshakeHashHex);
      expect(toHex(schedules[0].sessionKey)).toBe(c.sessionKeyHex);
      expect(toHex(schedules[1].sessionKey)).toBe(
        c.underPrevious.sessionKeyHex,
      );
    }
    expect(
      await deriveNextSecret(
        agreed.keyAgreementOutput,
        fromHex(vectors.inputs.initiatorValueHex),
        fromHex(vectors.inputs.responderValueHex),
      ),
    ).toBe(v4.derived.nextSecret);
    const previousVerifier = await historyVerifierBytes(
      fromHex(vectors.inputs.previousPskHex),
    );
    expect(
      toHex(
        await behindNotice(
          previousVerifier,
          "responder",
          v4.history.noticeCount,
          agreed.shares,
        ),
      ),
    ).toBe(v4.history.responderNoticeHex);
  });

  test("the published ML-KEM-1024 known answer holds on this platform's decapsulation", async () => {
    const anchor = vectors.externalAnchors.mlKem1024;
    const key = await kem().importKey(
      "raw-seed",
      fromHex(anchor.seedHex),
      ML_KEM_1024,
      true,
      ["decapsulateBits"],
    );
    const jwk = (await kem().exportKey("jwk", key)) as { pub: string };
    expect(toHex(fromBase64Url(jwk.pub))).toBe(anchor.encapsulationKeyHex);
    const shared = new Uint8Array(
      await kem().decapsulateBits(
        ML_KEM_1024,
        key,
        fromHex(anchor.ciphertextHex),
      ),
    );
    expect(toHex(shared)).toBe(anchor.sharedSecretHex);
  });
});

// --- feature detection -------------------------------------------------------

// crypto.subtle with one method made to throw, or deriveBits made to give a
// different answer on its second call.
function alteredSubtle(
  method: string,
  how: "throws" | "unequal",
): SubtleCrypto {
  const subtle = crypto.subtle;
  let calls = 0;
  return new Proxy(subtle, {
    get(target, property) {
      const value = Reflect.get(target, property) as unknown;
      if (typeof value !== "function") return value;
      const bound = (value as (...a: unknown[]) => unknown).bind(target);
      if (property !== method) return bound;
      if (how === "throws")
        return () => Promise.reject(new Error("not supported"));
      return async (...args: unknown[]) => {
        const out = new Uint8Array((await bound(...args)) as ArrayBuffer);
        if (++calls === 2) out[0] = (out[0] as number) ^ 1;
        return out.buffer;
      };
    },
  });
}

describe("ML-KEM-1024 feature detection", () => {
  test("this process's crypto.subtle passes, so the hello lists 3 and 4", async () => {
    expect(await detectMlKem1024()).toBe(true);
    expect((await detectSupportedVersions()).kex).toEqual([3, 4]);
  });

  test.each([
    "generateKey",
    "exportKey",
    "importKey",
    "encapsulateKey",
    "decapsulateKey",
    "deriveBits",
  ])("a runtime whose %s throws fails the detection", async (method) => {
    expect(await detectMlKem1024(alteredSubtle(method, "throws"))).toBe(false);
  });

  test("unequal output from the two shared keys fails the detection", async () => {
    expect(await detectMlKem1024(alteredSubtle("deriveBits", "unequal"))).toBe(
      false,
    );
  });

  test("a runtime whose import accepts a key with a coefficient of q fails the detection", async () => {
    const subtle = crypto.subtle;
    const acceptsAnyKey = new Proxy(subtle, {
      get(target, property) {
        const value = Reflect.get(target, property) as unknown;
        if (typeof value !== "function") return value;
        const bound = (value as (...a: unknown[]) => Promise<unknown>).bind(
          target,
        );
        if (property !== "importKey") return bound;
        return (...args: unknown[]) =>
          bound(...args).catch(() => ({ type: "public" }) as CryptoKey);
      },
    });
    expect(await detectMlKem1024(acceptsAnyKey)).toBe(false);
  });

  test("a failed detection gives a hello listing 3 alone, and is not an error", async () => {
    vi.resetModules();
    const generateKey = crypto.subtle.generateKey.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, "generateKey").mockImplementation(((
      algorithm: AlgorithmIdentifier,
      extractable: boolean,
      usages: KeyUsage[],
    ) =>
      (algorithm as { name?: string }).name === "ML-KEM-1024"
        ? Promise.reject(new Error("NotSupportedError"))
        : generateKey(algorithm, extractable, usages)) as never);
    const fresh = await import("../src/kex.ts");
    expect((await fresh.detectSupportedVersions()).kex).toEqual([3]);
  });

  test.each(["initiator", "responder"] as const)(
    "the %s, offered suite 4 where the detection failed, throws InternalConsistencyError and sends nothing",
    async (role) => {
      vi.resetModules();
      const generateKey = crypto.subtle.generateKey.bind(crypto.subtle);
      vi.spyOn(crypto.subtle, "generateKey").mockImplementation(((
        algorithm: AlgorithmIdentifier,
        extractable: boolean,
        usages: KeyUsage[],
      ) =>
        (algorithm as { name?: string }).name === "ML-KEM-1024"
          ? Promise.reject(new Error("NotSupportedError"))
          : generateKey(algorithm, extractable, usages)) as never);
      const fresh = await import("../src/kex.ts");
      const freshErrors = await import("@alcove/errors/errors");
      const [a] = createMessagePipe();
      const sent: unknown[] = [];
      a.send = (message) => {
        sent.push(message);
        return Promise.resolve();
      };
      await expect(
        fresh.runKex(
          a,
          role,
          PSK_A,
          false,
          { history: [] },
          fresh.supportedVersions({ mlKem1024Available: true }),
        ),
      ).rejects.toBeInstanceOf(freshErrors.InternalConsistencyError);
      expect(sent).toEqual([]);
    },
  );

  test("the FIPS variant's hello lists 3 alone whatever the detection finds", async () => {
    expect(
      (await detectSupportedVersions({ approvedKexSuitesOnly: true })).kex,
    ).toEqual([3]);
  });
});

// --- live handshakes ---------------------------------------------------------

type Rewrite = (message: Record<string, unknown>) => Record<string, unknown>;

// Runs a handshake between two offers, each side's outgoing messages passed
// through its rewrite (an in-path change) and recorded.
async function runPair(
  initiatorOffer: SupportedVersions,
  responderOffer: SupportedVersions,
  options: {
    initiatorPsk?: Uint8Array<ArrayBuffer>;
    responderPsk?: Uint8Array<ArrayBuffer>;
    rewriteInitiator?: Rewrite;
    rewriteResponder?: Rewrite;
  } = {},
) {
  const [a, b] = createMessagePipe();
  const sent: Array<Record<string, unknown>> = [];
  const intercept = (conn: MessageConnection, rewrite?: Rewrite) => {
    const send = conn.send.bind(conn);
    conn.send = (message) => {
      sent.push(message as Record<string, unknown>);
      return send(
        rewrite === undefined
          ? message
          : rewrite(message as Record<string, unknown>),
      );
    };
  };
  intercept(a, options.rewriteInitiator);
  intercept(b, options.rewriteResponder);
  const results = await Promise.allSettled([
    runKex(
      a,
      "initiator",
      options.initiatorPsk ?? PSK_A,
      false,
      { history: [] },
      initiatorOffer,
    ),
    runKex(
      b,
      "responder",
      options.responderPsk ?? PSK_A,
      false,
      { history: [] },
      responderOffer,
    ),
  ]);
  return { results, sent };
}

function expectGenericFailure(result: PromiseSettledResult<unknown>): void {
  expect(result.status).toBe("rejected");
  const reason = (result as PromiseRejectedResult).reason as ConnectionError;
  expect(reason).toBeInstanceOf(AuthenticationError);
  expect(reason.message).toBe(GENERIC_FAILURE);
}

const helloOf = (kex: number[]) =>
  toBase64Url(encodeHello({ ...BOTH_SUITES, kex }));

function flipByte(share: string, index: number): string {
  const bytes = fromBase64Url(share);
  bytes[index] = (bytes[index] as number) ^ 1;
  return toBase64Url(bytes);
}

describe("the selection", () => {
  test("two parties listing 3 and 4 complete on suite 4 with one session key", async () => {
    const { results, sent } = await runPair(BOTH_SUITES, BOTH_SUITES);
    const [a, b] = results;
    if (a.status !== "fulfilled" || b.status !== "fulfilled")
      throw new Error("handshake failed");
    expect(a.value.negotiated.kex).toBe(4);
    expect(b.value.negotiated.kex).toBe(4);
    expect([a.value.suite, b.value.suite]).toEqual([4, 4]);
    expect(a.value.sessionKey).toEqual(b.value.sessionKey);
    expect(a.value.keyAgreementOutput).toEqual(b.value.keyAgreementOutput);
    expect(a.value.initiatorValue).toEqual(b.value.initiatorValue);
    const msg1 = sent[0] as { e: Record<string, string> };
    expect(Object.keys(msg1.e).sort()).toEqual(["3", "4"]);
    expect(fromBase64Url(msg1.e["3"]!)).toHaveLength(65);
    expect(fromBase64Url(msg1.e["4"]!)).toHaveLength(1633);
    expect(msg1.e["4"]).toHaveLength(2178);
    // Each suite's P-256 point is from a key pair of its own.
    expect(toHex(fromBase64Url(msg1.e["4"]!).slice(0, 65))).not.toBe(
      toHex(fromBase64Url(msg1.e["3"]!)),
    );
    expect(fromBase64Url((sent[1] as { e: string }).e)).toHaveLength(1633);
  });

  test.each([
    ["the initiator lists 3 alone", SUITE_3_ONLY, BOTH_SUITES],
    ["the responder lists 3 alone", BOTH_SUITES, SUITE_3_ONLY],
  ])("%s: both complete on suite 3", async (_name, initiator, responder) => {
    const { results } = await runPair(initiator, responder);
    const [a, b] = results;
    if (a.status !== "fulfilled" || b.status !== "fulfilled")
      throw new Error("handshake failed");
    expect(a.value.negotiated.kex).toBe(3);
    expect(b.value.negotiated.kex).toBe(3);
    expect([a.value.suite, b.value.suite]).toEqual([3, 3]);
    expect(a.value.sessionKey).toEqual(b.value.sessionKey);
  });

  test.each([
    [3, "Key exchange: P-256 ECDH (not post-quantum)"],
    [4, "Key exchange: P-256 ECDH with ML-KEM-1024 (post-quantum)"],
  ] as const)("suite %i is stated by name", (suite, line) => {
    expect(describeKexSuite(suite)).toBe(line);
  });

  test.each([3, 4])("%i is an implemented suite", (id) => {
    expect(isImplementedKexSuite(id)).toBe(true);
  });

  test.each([2, 5, "4", 4.5, null, undefined])(
    "%s is not an implemented suite",
    (value) => {
      expect(isImplementedKexSuite(value)).toBe(false);
    },
  );

  test("a FIPS-variant party, listing 3 alone, completes on suite 3 with a party listing 3 and 4", async () => {
    const fips = await detectSupportedVersions({ approvedKexSuitesOnly: true });
    const { results } = await runPair(BOTH_SUITES, fips);
    expect(
      results.map((r) => r.status === "fulfilled" && r.value.negotiated.kex),
    ).toEqual([3, 3]);
  });

  test("a mismatched secret on suite 4 fails both sides with the generic failure", async () => {
    const { results } = await runPair(BOTH_SUITES, BOTH_SUITES, {
      responderPsk: PSK_B,
    });
    for (const r of results) expectGenericFailure(r);
  });

  test("two parties listing 3 and 4 cannot be made to complete on suite 3", async () => {
    // 4 removed from the initiator's hello (and its share dropped, so the
    // share keys still match the hello): the responder selects 3, the
    // initiator 4, and reads a message 2 share of the wrong length.
    const dropFromMessage1: Rewrite = (m) =>
      m.kexMsg === "1"
        ? {
            ...m,
            hello: helloOf([3]),
            e: { "3": (m.e as Record<string, string>)["3"] },
          }
        : m;
    // 4 removed from the responder's hello: the initiator selects 3, the
    // responder sent a suite-4 share.
    const dropFromMessage2: Rewrite = (m) =>
      m.kexMsg === "2" ? { ...m, hello: helloOf([3]) } : m;
    for (const rewrites of [
      { rewriteInitiator: dropFromMessage1 },
      { rewriteResponder: dropFromMessage2 },
      // Removed from both: both select 3, but bind different prologues, so
      // the responder's tag fails.
      {
        rewriteInitiator: dropFromMessage1,
        rewriteResponder: dropFromMessage2,
      },
    ]) {
      const { results } = await runPair(BOTH_SUITES, BOTH_SUITES, rewrites);
      for (const r of results) expectGenericFailure(r);
    }
  });

  // Byte 1620 is in the seed rho, the encapsulation key's last 32 bytes, so the
  // changed key still imports and the run gets past share validation.
  test("a byte of the initiator's encapsulation key changed in transit fails both sides with the generic failure", async () => {
    const { results } = await runPair(BOTH_SUITES, BOTH_SUITES, {
      rewriteInitiator: (m) => {
        if (m.kexMsg !== "1") return m;
        const e = m.e as Record<string, string>;
        return { ...m, e: { ...e, "4": flipByte(e["4"]!, 1620) } };
      },
    });
    for (const r of results) expectGenericFailure(r);
  });

  test("a byte of the responder's ciphertext changed in transit fails both sides with the generic failure", async () => {
    const { results } = await runPair(BOTH_SUITES, BOTH_SUITES, {
      rewriteResponder: (m) =>
        m.kexMsg === "2" ? { ...m, e: flipByte(m.e as string, 800) } : m,
    });
    for (const r of results) expectGenericFailure(r);
  });

  test("a share for the suite not selected is not validated", async () => {
    const { results } = await runPair(BOTH_SUITES, BOTH_SUITES, {
      rewriteInitiator: (m) =>
        m.kexMsg === "1"
          ? {
              ...m,
              e: {
                ...(m.e as Record<string, string>),
                "3": toBase64Url(new Uint8Array(5)),
              },
            }
          : m,
    });
    expect(
      results.map((r) => r.status === "fulfilled" && r.value.negotiated.kex),
    ).toEqual([4, 4]);
  });
});

// --- peer-share validation ---------------------------------------------------

// A hand-rolled initiator listing 3 and 4 whose suite-4 share is `share`;
// returns the responder's outcome and its reply.
async function responderAgainstShare(share: Uint8Array<ArrayBuffer>) {
  const [a, b] = createMessagePipe();
  const responder = runKex(
    b,
    "responder",
    PSK_A,
    false,
    { history: [] },
    BOTH_SUITES,
  );
  responder.catch(() => {});
  await a.send({
    kexMsg: "1",
    hello: helloOf([3, 4]),
    e: {
      "3": toBase64Url((await p256Pair()).publicKey),
      "4": toBase64Url(share),
    },
    reqEnc: false,
  });
  const outcome = await responder.then(
    () => undefined,
    (e: unknown) => e,
  );
  return { outcome, reply: await a.receive() };
}

// A real initiator, and a hand-rolled responder that answers message 1 with
// `hello` and the share `share`.
async function initiatorAgainstShare(
  helloKex: number[],
  share: Uint8Array<ArrayBuffer>,
) {
  const [a, b] = createMessagePipe();
  const initiator = runKex(
    a,
    "initiator",
    PSK_A,
    false,
    { history: [] },
    BOTH_SUITES,
  );
  initiator.catch(() => {});
  await b.receive();
  await b.send({
    kexMsg: "2",
    hello: helloOf(helloKex),
    e: toBase64Url(share),
    confirm: toBase64Url(new Uint8Array(32)),
    previousConfirm: toBase64Url(new Uint8Array(32)),
    historyProof: toBase64Url(new Uint8Array(32)),
    reqEnc: false,
  });
  const outcome = await initiator.then(
    () => undefined,
    (e: unknown) => e,
  );
  return { outcome, reply: await b.receive() };
}

describe("suite 4 peer-share validation", () => {
  test.each([1632, 1634])(
    "the responder refuses a %i-byte share with the generic failure and an abort",
    async (length) => {
      const { encapsulationKey } = await mlKemPair();
      const valid = concat((await p256Pair()).publicKey, encapsulationKey);
      const share =
        length < valid.length
          ? valid.slice(0, length)
          : concat(valid, new Uint8Array(length - valid.length));
      const { outcome, reply } = await responderAgainstShare(share);
      expect(outcome).toBeInstanceOf(AuthenticationError);
      expect((outcome as Error).message).toBe(GENERIC_FAILURE);
      expect(reply).toEqual({ kexMsg: "abort" });
    },
  );

  test("the responder refuses an encapsulation key with a coefficient at or above q with the generic failure and an abort", async () => {
    const { encapsulationKey } = await mlKemPair();
    const { outcome, reply } = await responderAgainstShare(
      concat(
        (await p256Pair()).publicKey,
        withCoefficientAboveQ(encapsulationKey),
      ),
    );
    expect(outcome).toBeInstanceOf(AuthenticationError);
    expect((outcome as Error).message).toBe(GENERIC_FAILURE);
    expect(reply).toEqual({ kexMsg: "abort" });
  });

  test("the responder refuses an off-curve P-256 point in a suite-4 share", async () => {
    const { encapsulationKey } = await mlKemPair();
    const point = (await p256Pair()).publicKey;
    point[64] = (point[64] as number) ^ 1;
    const { outcome, reply } = await responderAgainstShare(
      concat(point, encapsulationKey),
    );
    expect((outcome as Error).message).toBe(GENERIC_FAILURE);
    expect(reply).toEqual({ kexMsg: "abort" });
  });

  test.each([
    ["suite 4 selected, a suite-3-length share", [3, 4], 65],
    ["suite 3 selected, a suite-4-length share", [3], 1633],
    ["suite 4 selected, a 1632-byte share", [3, 4], 1632],
    ["suite 4 selected, a 1634-byte share", [3, 4], 1634],
  ])(
    "the initiator refuses a message 2 share of the wrong length: %s",
    async (_name, helloKex, length) => {
      const point = (await p256Pair()).publicKey;
      const share = concat(point, new Uint8Array(length - point.length));
      const { outcome, reply } = await initiatorAgainstShare(helloKex, share);
      expect(outcome).toBeInstanceOf(AuthenticationError);
      expect((outcome as Error).message).toBe(GENERIC_FAILURE);
      expect(reply).toEqual({ kexMsg: "abort" });
    },
  );
});

// --- the ML-KEM secret stays in the platform ---------------------------------

describe("K_pq reaches only its MixKey and the hybrid-inputs derivation", () => {
  test("no encapsulateBits or decapsulateBits call, and three HKDF calls over K_pq per side", async () => {
    // runKex awaits the kept detection, which makes ML-KEM calls of its own
    // the first time; run it before the counting starts.
    await detectSupportedVersions();
    const subtle = crypto.subtle as unknown as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;
    const sharedSecrets = new WeakSet<object>();
    const bitsCalls: string[] = [];
    const usage: Record<string, number> = {};
    const original: Record<string, (...args: unknown[]) => Promise<unknown>> =
      {};
    for (const name of [
      "encapsulateBits",
      "decapsulateBits",
      "encapsulateKey",
      "decapsulateKey",
      "deriveBits",
      "deriveKey",
      "exportKey",
      "wrapKey",
      "sign",
      "encrypt",
    ]) {
      const fn = subtle[name]!.bind(crypto.subtle);
      original[name] = fn;
      vi.spyOn(subtle, name).mockImplementation(async (...args: unknown[]) => {
        usage[name] = (usage[name] ?? 0) + 1;
        if (name === "deriveBits" && sharedSecrets.has(args[1] as object)) {
          const params = args[0] as { info: Uint8Array };
          bitsCalls.push(`${new TextDecoder().decode(params.info)}/${args[2]}`);
        } else if (args.some((a) => sharedSecrets.has(a as object))) {
          bitsCalls.push(`${name} received K_pq`);
        }
        const out = await fn(...args);
        if (name === "encapsulateKey")
          sharedSecrets.add((out as { sharedKey: object }).sharedKey);
        if (name === "decapsulateKey") sharedSecrets.add(out as object);
        return out;
      });
    }
    const { results } = await runPair(BOTH_SUITES, BOTH_SUITES);
    vi.restoreAllMocks();
    expect(
      results.map((r) => r.status === "fulfilled" && r.value.negotiated.kex),
    ).toEqual([4, 4]);
    expect(usage.encapsulateBits ?? 0).toBe(0);
    expect(usage.decapsulateBits ?? 0).toBe(0);
    expect(usage.encapsulateKey).toBe(1);
    expect(usage.decapsulateKey).toBe(1);
    // Per side: MixKey(K_pq) in each of its two schedules, and the
    // hybrid-inputs derivation once.
    expect(bitsCalls.sort()).toEqual(
      [
        "/512",
        "/512",
        "/512",
        "/512",
        "alcove-kex-v2:hybrid-inputs/512",
        "alcove-kex-v2:hybrid-inputs/512",
      ].sort(),
    );
  });

  test("the initiator's decapsulation key refuses decapsulateBits", async () => {
    const { decapsulationKey } = await mlKemPair();
    await expect(
      kem().decapsulateBits(
        ML_KEM_1024,
        decapsulationKey,
        new Uint8Array(1568),
      ),
    ).rejects.toMatchObject({ name: "InvalidAccessError" });
  });
});

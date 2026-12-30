/// <reference types="@vitest/browser-playwright/context" />
/// <reference types="vite/client" />

import { describe, expect, test } from "vitest";

import {
  agreedHandshake,
  computeKexKeys,
  deriveKeyAgreement,
  detectMlKem1024,
  detectSupportedVersions,
  initiatorConfirmTag,
  keyAgreementFixedInfo,
  responderConfirmTag,
  responderMessage2,
  runKex,
} from "@alcove/session/kex";
import {
  behindNotice,
  historyProof,
  historyVerifierBytes,
} from "@alcove/session/rotationHistory";
import {
  deriveNextSecret,
  importRotationValue,
  unwrapRotationValue,
  wrapRotationValue,
} from "@alcove/session/nextSecret";
import { createMessagePipe } from "@alcove/connection/messageConnection";

import vectorsRaw from "../../../../packages/testkit/vectors/kex-vectors.json?raw";

// The companion to packages/session/test/kex.test.ts: runs the same checked-in
// key-exchange vectors through the browser build of @alcove/session in real
// Chromium, so a CLI peer (Node) and a web peer (browser) derive an identical
// session from an identical transcript.
//
// crypto.subtle differs per platform (Node's OpenSSL, Chromium's BoringSSL), so
// the cases below also re-measure which encodings importKey admits here --
// what decides whether kex.ts's canonical-encoding check is critical.

const ECDH_P256 = { name: "ECDH", namedCurve: "P-256" } as const;

// The one generic message every authentication failure shows.
const GENERIC_FAILURE = "key exchange authentication failed";

interface KexCase {
  name: string;
  initiatorRequestsEncryption: boolean;
  responderRequestsEncryption: boolean;
  handshakeHashHex: string;
  sessionKeyHex: string;
  initiatorConfirmHex: string;
  responderConfirmHex: string;
  wrappedInitiatorValueHex: string;
  wrappedResponderValueHex: string;
}

interface KexVectors {
  construction: { protocolName: string };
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
    dhSharedSecretHex: string;
    keyAgreementFixedInfoHex: string;
    keyAgreementEeHex: string;
    keyAgreementKaHex: string;
    keyAgreementHistoryInputHex: string;
    initiatorHelloHex: string;
    prologueHex: string;
    chainingKeyHex: string;
    confirmKeyHex: string;
    nextSecret: string;
  };
  cases: Array<KexCase>;
  history: {
    verifierHex: string;
    previousVerifierHex: string;
    initiatorProofHex: string;
    responderProofHex: string;
    noticeCount: number;
    initiatorNoticeHex: string;
    responderNoticeHex: string;
  };
  suite4: {
    inputs: { mlKemSeedHex: string; ciphertextHex: string };
    derived: {
      encapsulationKeyHex: string;
      mlKemSharedSecretHex: string;
      responderShareHex: string;
      keyAgreementKaHex: string;
      hybridKaHex: string;
      hybridHistoryInputHex: string;
      initiatorHelloHex: string;
      responderHelloHex: string;
      prologueHex: string;
      nextSecret: string;
    };
    cases: Array<{
      name: string;
      initiatorRequestsEncryption: boolean;
      responderRequestsEncryption: boolean;
      sessionKeyHex: string;
      wire: { msg2: Record<string, unknown> };
    }>;
  };
  externalAnchors: {
    mlKem1024: {
      seedHex: string;
      encapsulationKeyHex: string;
      ciphertextHex: string;
      sharedSecretHex: string;
    };
    p256ScalarMultiplicationAndEcdh: {
      generatorXHex: string;
      generatorYHex: string;
      privateKeyHex: string;
      publicKeyXHex: string;
      publicKeyYHex: string;
      sharedSecretHex: string;
    };
  };
}

const vectors = JSON.parse(vectorsRaw) as KexVectors;

function fromHex(hex: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(hex.match(/../g)!.map((b) => parseInt(b, 16)));
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
}

// The vectors' initiator hello is this build's own, so a hand-rolled frame
// carrying it passes the hello checks and reaches the one under test.
const HELLO_WIRE = toBase64Url(fromHex(vectors.derived.initiatorHelloHex));
const SUITE = "3";

/** Import a fixed private key from the vectors by its recorded public point. */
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
    ["deriveBits", "deriveKey"],
  );
}

async function ecdh(
  privateKey: CryptoKey,
  peerPoint: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  const peer = await crypto.subtle.importKey(
    "raw",
    peerPoint,
    ECDH_P256,
    false,
    [],
  );
  return new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "ECDH", public: peer },
      privateKey,
      256,
    ),
  );
}

async function importAccepts(bytes: Uint8Array<ArrayBuffer>): Promise<boolean> {
  try {
    await crypto.subtle.importKey("raw", bytes, ECDH_P256, false, []);
    return true;
  } catch {
    return false;
  }
}

async function generateEphemeralPoint(): Promise<Uint8Array<ArrayBuffer>> {
  const pair = await crypto.subtle.generateKey(ECDH_P256, false, [
    "deriveBits",
  ]);
  return new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
}

/** The SEC1 compressed encoding (0x02/0x03 || X) of an uncompressed point. */
function compressPoint(
  point: Uint8Array<ArrayBuffer>,
): Uint8Array<ArrayBuffer> {
  const compressed = new Uint8Array(33);
  compressed[0] = point[64] & 1 ? 0x03 : 0x02;
  compressed.set(point.slice(1, 33), 1);
  return compressed;
}

/**
 * The IEEE Std 1363-2000 hybrid encoding (0x06/0x07 || X || Y) of an
 * uncompressed point. SEC1 does not define this form; platforms decode it.
 */
function hybridPoint(point: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
  const hybrid = Uint8Array.from(point);
  hybrid[0] = point[64] & 1 ? 0x07 : 0x06;
  return hybrid;
}

describe("key exchange in the browser", () => {
  test("the browser's ECDH reproduces the vector's shared secret from the recorded private keys", async () => {
    const eInitPub = fromHex(vectors.derived.initiatorEphemeralPublicHex);
    const eRespPub = fromHex(vectors.derived.responderEphemeralPublicHex);
    const eInitPriv = await importVectorPrivateKey(
      vectors.inputs.initiatorEphemeralPrivateHex,
      vectors.derived.initiatorEphemeralPublicHex,
    );
    const eRespPriv = await importVectorPrivateKey(
      vectors.inputs.responderEphemeralPrivateHex,
      vectors.derived.responderEphemeralPublicHex,
    );
    expect(toHex(await ecdh(eInitPriv, eRespPub))).toBe(
      vectors.derived.dhSharedSecretHex,
    );
    expect(toHex(await ecdh(eRespPriv, eInitPub))).toBe(
      vectors.derived.dhSharedSecretHex,
    );
  });

  test("the browser build's deriveKey path reproduces the checked-in FixedInfo and key-agreement blocks in both roles", async () => {
    const eInitPub = fromHex(vectors.derived.initiatorEphemeralPublicHex);
    const eRespPub = fromHex(vectors.derived.responderEphemeralPublicHex);
    expect(toHex(keyAgreementFixedInfo(eInitPub, eRespPub))).toBe(
      vectors.derived.keyAgreementFixedInfoHex,
    );
    const roles = [
      [vectors.inputs.initiatorEphemeralPrivateHex, eInitPub, eRespPub],
      [vectors.inputs.responderEphemeralPrivateHex, eRespPub, eInitPub],
    ] as const;
    for (const [privateHex, ownPoint, peerPoint] of roles) {
      const blocks = await deriveKeyAgreement(
        await importVectorPrivateKey(privateHex, toHex(ownPoint)),
        await crypto.subtle.importKey("raw", peerPoint, ECDH_P256, false, []),
        eInitPub,
        eRespPub,
      );
      expect(blocks && toHex(blocks.ee)).toBe(
        vectors.derived.keyAgreementEeHex,
      );
      expect(blocks && toHex(blocks.ka)).toBe(
        vectors.derived.keyAgreementKaHex,
      );
      expect(blocks && toHex(blocks.historyInput)).toBe(
        vectors.derived.keyAgreementHistoryInputHex,
      );
    }
  });

  test("an ECDH private key with the deriveKey usage alone refuses deriveBits in the browser", async () => {
    const own = await crypto.subtle.generateKey(ECDH_P256, false, [
      "deriveKey",
    ]);
    const peer = await crypto.subtle.generateKey(ECDH_P256, false, [
      "deriveKey",
    ]);
    await expect(
      crypto.subtle.deriveBits(
        { name: "ECDH", public: peer.publicKey },
        own.privateKey,
        256,
      ),
    ).rejects.toMatchObject({ name: "InvalidAccessError" });
  });

  test.each(vectors.cases)(
    "$name: the browser build reproduces the checked-in key schedule",
    async (kexCase: KexCase) => {
      const keys = await computeKexKeys(
        fromHex(vectors.inputs.pskHex),
        fromHex(vectors.derived.prologueHex),
        fromHex(vectors.derived.initiatorEphemeralPublicHex),
        fromHex(vectors.derived.responderEphemeralPublicHex),
        fromHex(vectors.derived.keyAgreementEeHex),
        kexCase.initiatorRequestsEncryption,
        kexCase.responderRequestsEncryption,
      );
      expect(toHex(keys.chainingKey)).toBe(vectors.derived.chainingKeyHex);
      expect(toHex(keys.confirmKey)).toBe(vectors.derived.confirmKeyHex);
      expect(toHex(keys.handshakeHash)).toBe(kexCase.handshakeHashHex);
      expect(toHex(keys.sessionKey)).toBe(kexCase.sessionKeyHex);
      expect(
        toHex(
          await responderConfirmTag(keys.confirmKey, keys.handshakeHash, false),
        ),
      ).toBe(kexCase.responderConfirmHex);
    },
  );

  // Chromium's AES-KW, under keys HKDF derives straight to AES-KW, against
  // the wraps OpenSSL's id-aes256-wrap computed for the vectors.
  test.each(vectors.cases)(
    "$name: the browser build reproduces both wrapped values and the initiator's tag",
    async (kexCase: KexCase) => {
      const keys = await computeKexKeys(
        fromHex(vectors.inputs.pskHex),
        fromHex(vectors.derived.prologueHex),
        fromHex(vectors.derived.initiatorEphemeralPublicHex),
        fromHex(vectors.derived.responderEphemeralPublicHex),
        fromHex(vectors.derived.keyAgreementEeHex),
        kexCase.initiatorRequestsEncryption,
        kexCase.responderRequestsEncryption,
      );
      const wrappedInitiator = await wrapRotationValue(
        keys.sessionKey,
        "initiator",
        await importRotationValue(fromHex(vectors.inputs.initiatorValueHex)),
      );
      const wrappedResponder = await wrapRotationValue(
        keys.sessionKey,
        "responder",
        await importRotationValue(fromHex(vectors.inputs.responderValueHex)),
      );
      expect(toHex(wrappedInitiator)).toBe(kexCase.wrappedInitiatorValueHex);
      expect(toHex(wrappedResponder)).toBe(kexCase.wrappedResponderValueHex);
      expect(
        toHex(
          await initiatorConfirmTag(
            keys.confirmKey,
            keys.handshakeHash,
            false,
            wrappedInitiator,
          ),
        ),
      ).toBe(kexCase.initiatorConfirmHex);
      const unwrapped = await unwrapRotationValue(
        keys.sessionKey,
        "responder",
        fromHex(kexCase.wrappedResponderValueHex),
      );
      expect(unwrapped && toHex(unwrapped)).toBe(
        vectors.inputs.responderValueHex,
      );
    },
  );

  test("the browser build derives the checked-in next secret over the 96-byte input", async () => {
    expect(
      await deriveNextSecret(
        fromHex(vectors.derived.keyAgreementKaHex),
        fromHex(vectors.inputs.initiatorValueHex),
        fromHex(vectors.inputs.responderValueHex),
      ),
    ).toBe(vectors.derived.nextSecret);
  });

  test("the browser build derives the checked-in history verifiers, proofs and behind notices", async () => {
    const shares = {
      initiatorShare: fromHex(vectors.derived.initiatorEphemeralPublicHex),
      responderShare: fromHex(vectors.derived.responderEphemeralPublicHex),
      historyInput: fromHex(vectors.derived.keyAgreementHistoryInputHex),
    };
    const h = vectors.history;
    const verifier = await historyVerifierBytes(fromHex(vectors.inputs.pskHex));
    const previousVerifier = await historyVerifierBytes(
      fromHex(vectors.inputs.previousPskHex),
    );
    expect(toHex(verifier)).toBe(h.verifierHex);
    expect(toHex(previousVerifier)).toBe(h.previousVerifierHex);
    expect(toHex(await historyProof(verifier, "initiator", shares))).toBe(
      h.initiatorProofHex,
    );
    expect(toHex(await historyProof(verifier, "responder", shares))).toBe(
      h.responderProofHex,
    );
    expect(
      toHex(
        await behindNotice(
          previousVerifier,
          "initiator",
          h.noticeCount,
          shares,
        ),
      ),
    ).toBe(h.initiatorNoticeHex);
    expect(
      toHex(
        await behindNotice(
          previousVerifier,
          "responder",
          h.noticeCount,
          shares,
        ),
      ),
    ).toBe(h.responderNoticeHex);
  });

  test("the browser reproduces the published P-256 anchor", async () => {
    const a = vectors.externalAnchors.p256ScalarMultiplicationAndEcdh;
    const generator = fromHex("04" + a.generatorXHex + a.generatorYHex);
    const publicPoint = fromHex("04" + a.publicKeyXHex + a.publicKeyYHex);
    const d = await importVectorPrivateKey(a.privateKeyHex, toHex(publicPoint));
    expect(toHex(await ecdh(d, generator))).toBe(a.sharedSecretHex);
    const one = await importVectorPrivateKey(
      "01".padStart(64, "0"),
      toHex(generator),
    );
    expect(toHex(await ecdh(one, publicPoint))).toBe(a.sharedSecretHex);
  });

  test("the browser's importKey rejects an invalid point, and admits the compressed encoding of a valid one", async () => {
    // The same measurement the Node suite makes, on the other platform: importKey
    // agrees on point validity but not on which encodings decode -- Chromium
    // rejects the hybrid form that Node accepts. kex.ts pins the encoding above
    // importKey so a share's acceptance does not depend on which peer received it.
    const point = await generateEphemeralPoint();

    const offCurve = Uint8Array.from(point);
    offCurve[64] = offCurve[64] ^ 0x01;
    expect(await importAccepts(offCurve)).toBe(false);

    const identity = new Uint8Array(65);
    identity[0] = 0x04;
    expect(await importAccepts(identity)).toBe(false);
    expect(await importAccepts(Uint8Array.of(0x00))).toBe(false);
    expect(await importAccepts(new Uint8Array(32))).toBe(false);

    // Both coordinates are pinned: a platform that reduced or ignored the
    // second one would still pass the X case.
    const fieldPrime = fromHex(
      "ffffffff00000001000000000000000000000000ffffffffffffffffffffffff",
    );
    const outOfRangeX = new Uint8Array(65);
    outOfRangeX[0] = 0x04;
    outOfRangeX.set(fieldPrime, 1);
    outOfRangeX.set(point.slice(33, 65), 33);
    expect(await importAccepts(outOfRangeX)).toBe(false);

    const outOfRangeY = new Uint8Array(65);
    outOfRangeY[0] = 0x04;
    outOfRangeY.set(point.slice(1, 33), 1);
    outOfRangeY.set(fieldPrime, 33);
    expect(await importAccepts(outOfRangeY)).toBe(false);

    expect(await importAccepts(compressPoint(point))).toBe(true);

    // Measured, not assumed: Chromium refuses both hybrid prefixes, where Node
    // decodes the parity-correct one.
    for (const prefix of [0x06, 0x07]) {
      const hybrid = Uint8Array.from(point);
      hybrid[0] = prefix;
      expect(await importAccepts(hybrid)).toBe(false);
    }

    expect(await importAccepts(point)).toBe(true);
  });

  test("a full handshake runs in the browser and both sides agree", async () => {
    const [connA, connB] = createMessagePipe();
    const [initiator, responder] = await Promise.all([
      runKex(connA, "initiator", fromHex(vectors.inputs.pskHex), true),
      runKex(connB, "responder", fromHex(vectors.inputs.pskHex), false),
    ]);
    expect(initiator.sessionKey.length).toBe(32);
    expect(toHex(initiator.sessionKey)).toBe(toHex(responder.sessionKey));
    expect(toHex(initiator.initiatorValue)).toBe(
      toHex(responder.initiatorValue),
    );
    expect(initiator.applyEncryption).toBe(true);
    expect(responder.applyEncryption).toBe(true);
  });

  // The wire counterpart of the measurement above, in both roles: Chromium admits
  // the compressed encoding and refuses the hybrid one, Node admits both, so an
  // unpinned encoding's acceptance would depend on which peer received the share.
  // Both are rejected in both roles here and in the Node suite. The responder
  // half matters because an accepted share would leave the responder waiting on
  // msg3 instead of raising the abort or the generic failure.

  async function initiatorRejectsMsg2Share(
    share: Uint8Array<ArrayBuffer>,
  ): Promise<void> {
    const [connA, connB] = createMessagePipe();
    const initiator = runKex(
      connA,
      "initiator",
      fromHex(vectors.inputs.pskHex),
      false,
    );
    initiator.catch(() => {});
    expect(((await connB.receive()) as { kexMsg: string }).kexMsg).toBe("1");
    await connB.send({
      kexMsg: "2",
      hello: HELLO_WIRE,
      e: toBase64Url(share),
      confirm: toBase64Url(new Uint8Array(32)),
      previousConfirm: toBase64Url(new Uint8Array(32)),
      historyProof: toBase64Url(new Uint8Array(32)),
      reqEnc: false,
    });
    await expect(initiator).rejects.toThrow(GENERIC_FAILURE);
    expect(await connB.receive()).toEqual({ kexMsg: "abort" });
  }

  async function responderRejectsMsg1Share(
    share: Uint8Array<ArrayBuffer>,
  ): Promise<void> {
    const [connA, connB] = createMessagePipe();
    const responder = runKex(
      connB,
      "responder",
      fromHex(vectors.inputs.pskHex),
      false,
    );
    responder.catch(() => {});
    await connA.send({
      kexMsg: "1",
      hello: HELLO_WIRE,
      e: { [SUITE]: toBase64Url(share) },
      reqEnc: false,
    });
    await expect(responder).rejects.toThrow(GENERIC_FAILURE);
    expect(await connA.receive()).toEqual({ kexMsg: "abort" });
  }

  test("the browser build rejects a compressed peer share in either role", async () => {
    const point = await generateEphemeralPoint();
    await initiatorRejectsMsg2Share(compressPoint(point));
    await responderRejectsMsg1Share(compressPoint(point));
  });

  test("the browser build rejects a hybrid peer share in either role", async () => {
    const point = await generateEphemeralPoint();
    await initiatorRejectsMsg2Share(hybridPoint(point));
    await responderRejectsMsg1Share(hybridPoint(point));
  });
});

// Suite 4 (docs/spec/KEY_EXCHANGE.md, "Suite 4: P-256 ECDH with ML-KEM-1024")
// on Chromium's own ML-KEM-1024, the counterpart of
// packages/session/test/kexSuite4.test.ts.

const ML_KEM_1024 = { name: "ML-KEM-1024" } as const;

// The KEM methods this build's DOM typings do not declare.
interface KemSubtle {
  generateKey: (
    algorithm: typeof ML_KEM_1024,
    extractable: boolean,
    usages: Array<string>,
  ) => Promise<CryptoKeyPair>;
  exportKey: (
    format: string,
    key: CryptoKey,
  ) => Promise<ArrayBuffer | JsonWebKey>;
  importKey: (
    format: string,
    keyData: Uint8Array<ArrayBuffer>,
    algorithm: typeof ML_KEM_1024 | "HKDF",
    extractable: boolean,
    usages: Array<string>,
  ) => Promise<CryptoKey>;
  decapsulateKey: (
    algorithm: typeof ML_KEM_1024,
    key: CryptoKey,
    ciphertext: Uint8Array<ArrayBuffer>,
    sharedKeyAlgorithm: "HKDF",
    extractable: boolean,
    usages: Array<string>,
  ) => Promise<CryptoKey>;
  decapsulateBits: (
    algorithm: typeof ML_KEM_1024,
    key: CryptoKey,
    ciphertext: Uint8Array<ArrayBuffer>,
  ) => Promise<ArrayBuffer>;
}

const kem = crypto.subtle as unknown as KemSubtle;

function hkdfZero(key: CryptoKey): Promise<ArrayBuffer> {
  return crypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(0),
      info: new Uint8Array(0),
    },
    key,
    256,
  );
}

describe("key exchange suite 4 in the browser", () => {
  test("Chromium passes the ML-KEM-1024 detection, so the browser build's hello lists 3 and 4", async () => {
    expect(await detectMlKem1024()).toBe(true);
    expect((await detectSupportedVersions()).kex).toEqual([3, 4]);
    expect(
      (await detectSupportedVersions({ approvedKexSuitesOnly: true })).kex,
    ).toEqual([3]);
  });

  test("Chromium reproduces the published ML-KEM-1024 known answer", async () => {
    const anchor = vectors.externalAnchors.mlKem1024;
    const key = await kem.importKey(
      "raw-seed",
      fromHex(anchor.seedHex),
      ML_KEM_1024,
      true,
      ["decapsulateBits"],
    );
    const jwk = (await kem.exportKey("jwk", key)) as { pub: string };
    expect(jwk.pub).toBe(toBase64Url(fromHex(anchor.encapsulationKeyHex)));
    expect(
      toHex(
        new Uint8Array(
          await kem.decapsulateBits(
            ML_KEM_1024,
            key,
            fromHex(anchor.ciphertextHex),
          ),
        ),
      ),
    ).toBe(anchor.sharedSecretHex);
  });

  test("the browser build reproduces the suite-4 vector's decapsulation, hybrid inputs and message 2", async () => {
    const v4 = vectors.suite4;
    const decapsulationKey = await kem.importKey(
      "raw-seed",
      fromHex(v4.inputs.mlKemSeedHex),
      ML_KEM_1024,
      false,
      ["decapsulateKey"],
    );
    const decapsulated = await kem.decapsulateKey(
      ML_KEM_1024,
      decapsulationKey,
      fromHex(v4.inputs.ciphertextHex),
      "HKDF",
      false,
      ["deriveBits"],
    );
    const recorded = await kem.importKey(
      "raw",
      fromHex(v4.derived.mlKemSharedSecretHex),
      "HKDF",
      false,
      ["deriveBits"],
    );
    expect(toHex(new Uint8Array(await hkdfZero(decapsulated)))).toBe(
      toHex(new Uint8Array(await hkdfZero(recorded))),
    );

    const eInitPub = fromHex(vectors.derived.initiatorEphemeralPublicHex);
    const eRespPub = fromHex(vectors.derived.responderEphemeralPublicHex);
    const blocks = await deriveKeyAgreement(
      await importVectorPrivateKey(
        vectors.inputs.responderEphemeralPrivateHex,
        vectors.derived.responderEphemeralPublicHex,
      ),
      await crypto.subtle.importKey("raw", eInitPub, ECDH_P256, false, []),
      eInitPub,
      eRespPub,
      4,
    );
    if (blocks === undefined) throw new Error("key agreement failed");
    expect(toHex(blocks.ka)).toBe(v4.derived.keyAgreementKaHex);
    const agreed = await agreedHandshake(
      { initiatorShare: eInitPub, responderShare: eRespPub },
      blocks,
      {
        encapsulationKey: fromHex(v4.derived.encapsulationKeyHex),
        ciphertext: fromHex(v4.inputs.ciphertextHex),
        sharedSecret: decapsulated,
      },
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
      expect(message).toEqual(c.wire.msg2);
      expect(toHex(schedules[0].sessionKey)).toBe(c.sessionKeyHex);
    }
    expect(
      await deriveNextSecret(
        agreed.keyAgreementOutput,
        fromHex(vectors.inputs.initiatorValueHex),
        fromHex(vectors.inputs.responderValueHex),
      ),
    ).toBe(v4.derived.nextSecret);
  });

  test("Chromium's import refuses an encapsulation key with a coefficient at or above q, and the responder aborts on it", async () => {
    const pair = await kem.generateKey(ML_KEM_1024, false, ["decapsulateKey"]);
    const encapsulationKey = new Uint8Array(
      (await kem.exportKey("raw-public", pair.publicKey)) as ArrayBuffer,
    );
    expect(encapsulationKey).toHaveLength(1568);
    const atQ = Uint8Array.from(encapsulationKey);
    atQ[0] = 0x01;
    atQ[1] = (atQ[1] & 0xf0) | 0x0d;
    const aboveQ = Uint8Array.from(encapsulationKey);
    aboveQ[0] = 0xff;
    aboveQ[1] = aboveQ[1] | 0x0f;
    for (const key of [atQ, aboveQ]) {
      await expect(
        kem.importKey("raw-public", key, ML_KEM_1024, false, [
          "encapsulateKey",
        ]),
      ).rejects.toMatchObject({ name: "DataError" });
    }

    const point = await generateEphemeralPoint();
    const share = new Uint8Array(65 + 1568);
    share.set(await generateEphemeralPoint());
    share.set(aboveQ, 65);
    const [connA, connB] = createMessagePipe();
    const responder = runKex(
      connB,
      "responder",
      fromHex(vectors.inputs.pskHex),
      false,
      { history: [] },
      await detectSupportedVersions(),
    );
    responder.catch(() => {});
    await connA.send({
      kexMsg: "1",
      hello: toBase64Url(fromHex(vectors.suite4.derived.initiatorHelloHex)),
      e: { "3": toBase64Url(point), "4": toBase64Url(share) },
      reqEnc: false,
    });
    await expect(responder).rejects.toThrow(GENERIC_FAILURE);
    expect(await connA.receive()).toEqual({ kexMsg: "abort" });
  });

  test("two browser-build parties listing 3 and 4 complete a handshake on suite 4", async () => {
    const offer = await detectSupportedVersions();
    const [connA, connB] = createMessagePipe();
    const [initiator, responder] = await Promise.all([
      runKex(
        connA,
        "initiator",
        fromHex(vectors.inputs.pskHex),
        true,
        { history: [] },
        offer,
      ),
      runKex(
        connB,
        "responder",
        fromHex(vectors.inputs.pskHex),
        false,
        { history: [] },
        offer,
      ),
    ]);
    expect(initiator.negotiated.kex).toBe(4);
    expect(responder.negotiated.kex).toBe(4);
    expect(toHex(initiator.sessionKey)).toBe(toHex(responder.sessionKey));
    expect(toHex(initiator.keyAgreementOutput)).toBe(
      toHex(responder.keyAgreementOutput),
    );
    expect(initiator.applyEncryption).toBe(true);
  });
});

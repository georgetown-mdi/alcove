/// <reference types="@vitest/browser-playwright/context" />
/// <reference types="vite/client" />

import { describe, expect, test } from "vitest";

import {
  checkReceiptSignatures,
  deriveReceiptBinder,
  parseDualSignedRecord,
  signReceiptContent,
  verifyReceiptSignature,
} from "@alcove/core/records/signedReceipt";
import {
  computeCertificateFingerprint,
  generateSigningIdentity,
  parseCertificate,
  parseSigningIdentity,
  signingKeyHandleFromIdentity,
  verifyCertificateSelfSignature,
  verifyPartnerSuccession,
} from "@alcove/core/records/signingIdentity";
import { verifyDualSignedRecord } from "@alcove/core/records/signedReceiptVerification";

import certVectorsRaw from "../../../../packages/core/test/vectors/signing-cert-vectors.json?raw";
import receiptVectorsRaw from "../../../../packages/core/test/vectors/signed-receipt-vectors.json?raw";

import type {
  SigningCertificate,
  SigningIdentity,
  SuccessionStatement,
} from "@alcove/core/records/signingIdentity";
import type { DualSignedRecord } from "@alcove/core/records/signedReceipt";
import type { P256PrivateJwk } from "@alcove/core/records/signingKeys";

// The companion to packages/core/test/records/signedReceipt.test.ts and
// signingIdentity.test.ts: it runs the same checked-in vectors through the
// browser build of @alcove/core in real Chromium. ECDSA signing is
// randomized, so cross-build verification (not signature reproduction) is
// what proves the two builds agree on canonical encoding, signed bytes, and
// key rejection.

type ReceiptContent = Parameters<typeof signReceiptContent>[1];

interface ReceiptVector {
  name: string;
  identity: string;
  privateKey: P256PrivateJwk;
  sessionKey: string;
  role: "initiator" | "responder";
  content: ReceiptContent;
  expected: { binder: string; fingerprint: string; signature: string };
}

interface CertVector {
  name: string;
  identity: string;
  privateKey: P256PrivateJwk;
  expected: { publicKeyX: string; publicKeyY: string; fingerprint: string };
  identityFile: SigningIdentity;
  certificate: SigningCertificate;
}

interface ReceiptBundle {
  expected: {
    initiatorFingerprint: string;
    responderFingerprint: string;
    initiatorIdentity: string;
    responderIdentity: string;
  };
  record: unknown;
}

interface V2CertVector {
  name: string;
  identity: string;
  mlDsaPrivateKey?: unknown;
  expected: { fingerprint: string };
  certificate: SigningCertificate;
  identityFile: SigningIdentity;
}

interface V2Succession {
  name: string;
  successor: string;
  expected: { predecessorFingerprint: string; successorFingerprint: string };
  statement: SuccessionStatement;
}

interface V2ReceiptBundle extends ReceiptBundle {
  name: string;
}

const {
  vectors: receiptVectors,
  bundle: receiptBundle,
  v2: { bundles: v2ReceiptBundles },
} = JSON.parse(receiptVectorsRaw) as {
  vectors: Array<ReceiptVector>;
  bundle: ReceiptBundle;
  v2: { bundles: Array<V2ReceiptBundle> };
};
const {
  vectors: certVectors,
  v2: { vectors: v2CertVectors, successions: v2Successions },
} = JSON.parse(certVectorsRaw) as {
  vectors: Array<CertVector>;
  v2: { vectors: Array<V2CertVector>; successions: Array<V2Succession> };
};

function b64uToBytes(s: string): Uint8Array<ArrayBuffer> {
  const padded =
    s.replace(/-/g, "+").replace(/_/g, "/") +
    "=".repeat((4 - (s.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bytesToB64u(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
}

describe("signing certificates in the browser", () => {
  test.each(certVectors)(
    "$name: the browser build reproduces the public key and fingerprint",
    async (vector) => {
      const identity = await generateSigningIdentity(vector.identity, {
        privateKey: vector.privateKey,
      });
      expect(identity.certificate.publicKey.x).toBe(vector.expected.publicKeyX);
      expect(identity.certificate.publicKey.y).toBe(vector.expected.publicKeyY);
      expect(await computeCertificateFingerprint(identity.certificate)).toBe(
        vector.expected.fingerprint,
      );
    },
  );

  test.each(certVectors)(
    "$name: the browser build accepts the foreign-signed certificate and identity file",
    async (vector) => {
      // Core -> browser for the certificate self-signature: the checked-in
      // signature was made outside this build, and the browser's verifier -- and
      // therefore its reconstruction of the signed bytes -- accepts it.
      await expect(parseCertificate(vector.certificate)).resolves.toBeDefined();
      await expect(
        parseSigningIdentity(vector.identityFile),
      ).resolves.toBeDefined();
      expect(await computeCertificateFingerprint(vector.certificate)).toBe(
        vector.expected.fingerprint,
      );
    },
  );

  test.each(certVectors)(
    "$name: the browser build rejects the certificate with one signature bit flipped",
    async (vector) => {
      const signature = b64uToBytes(vector.certificate.signature);
      signature[0] ^= 0x01;
      const tampered = {
        ...vector.certificate,
        signature: bytesToB64u(signature),
      };
      expect(await verifyCertificateSelfSignature(tampered)).toBe(false);
    },
  );

  test("the browser build rejects an off-curve key, the identity element, and a non-canonical coordinate", async () => {
    // The rejections the Node suite makes, re-asserted on this platform through
    // the module rather than through importKey: the outcome is what has to hold
    // in the browser, and which layer refuses is the Node suite's measurement.
    const [vector] = certVectors as [CertVector];
    const withPublicKey = (x: string, y: string) => ({
      ...vector.certificate,
      publicKey: { ...vector.certificate.publicKey, x, y },
    });
    const { x, y } = vector.privateKey;

    const offCurveY = b64uToBytes(y);
    offCurveY[31] ^= 0x01;
    await expect(
      parseCertificate(withPublicKey(x, bytesToB64u(offCurveY))),
    ).rejects.toThrow(/is not a valid P-256 point/);

    const zero = bytesToB64u(new Uint8Array(32));
    await expect(parseCertificate(withPublicKey(zero, zero))).rejects.toThrow(
      /is not a valid P-256 point/,
    );

    // A coordinate with a 33rd leading zero byte is the same point under a
    // different string, and therefore a second fingerprint for one key. The
    // fixed 32-byte length is the module's pin rather than importKey's, so it
    // must hold here whatever this platform's importKey would have admitted.
    const padded = new Uint8Array(33);
    padded.set(b64uToBytes(x), 1);
    await expect(
      parseCertificate(withPublicKey(bytesToB64u(padded), y)),
    ).rejects.toThrow(/must be 32 bytes, got 33/);
  });

  test("the browser build rejects an identity file whose private key is not its certificate's", async () => {
    // The keypair-agreement check is a signature probe rather than a platform
    // behavior, so this holds on any runtime; asserting it here is what makes
    // that platform-independence a check instead of a claim.
    const [a, b] = certVectors as [CertVector, CertVector];
    await expect(
      parseSigningIdentity({ ...a.identityFile, privateKey: b.privateKey }),
    ).rejects.toThrow(/does not match its certificate's public key/);
    await expect(
      parseSigningIdentity({
        ...a.identityFile,
        privateKey: { ...a.privateKey, d: b.privateKey.d },
      }),
    ).rejects.toThrow();
  });
});

describe("signed receipt in the browser", () => {
  test.each(receiptVectors)(
    "$name: the browser build reproduces the fingerprint and binder",
    async (vector) => {
      const identity = await generateSigningIdentity(vector.identity, {
        privateKey: vector.privateKey,
      });
      expect(await computeCertificateFingerprint(identity.certificate)).toBe(
        vector.expected.fingerprint,
      );
      expect(
        await deriveReceiptBinder(b64uToBytes(vector.sessionKey), vector.role),
      ).toBe(vector.expected.binder);
    },
  );

  test.each(receiptVectors)(
    "$name: a signature produced outside the browser build verifies inside it",
    async (vector) => {
      const identity = await generateSigningIdentity(vector.identity, {
        privateKey: vector.privateKey,
      });
      expect(
        await verifyReceiptSignature(
          identity.certificate,
          vector.content,
          vector.expected.signature,
          vector.role,
        ),
      ).toBe(true);
    },
  );

  test.each(receiptVectors)(
    "$name: a signature the browser build produces verifies over the same fixed key and content",
    async (vector) => {
      // The other direction. Signing and verification share one construction of
      // the signed bytes, and the test above already showed this build's bytes
      // match the ones the checked-in signature covers, so a signature made here
      // is over those same bytes -- which is what the Node suite verifies from
      // its side.
      const identity = await generateSigningIdentity(vector.identity, {
        privateKey: vector.privateKey,
      });
      const signature = await signReceiptContent(
        await signingKeyHandleFromIdentity(identity),
        vector.content,
        vector.role,
      );
      expect(signature).not.toBe(vector.expected.signature);
      expect(b64uToBytes(signature)).toHaveLength(64);
      expect(
        await verifyReceiptSignature(
          identity.certificate,
          vector.content,
          signature,
          vector.role,
        ),
      ).toBe(true);
    },
  );

  test.each(receiptVectors)(
    "$name: the browser build rejects a flipped bit, the other role, and mutated content",
    async (vector) => {
      const identity = await generateSigningIdentity(vector.identity, {
        privateKey: vector.privateKey,
      });
      const otherRole =
        vector.role === "initiator" ? "responder" : ("initiator" as const);
      const flipped = b64uToBytes(vector.expected.signature);
      flipped[0] ^= 0x01;
      expect(
        await verifyReceiptSignature(
          identity.certificate,
          vector.content,
          bytesToB64u(flipped),
          vector.role,
        ),
      ).toBe(false);
      expect(
        await verifyReceiptSignature(
          identity.certificate,
          vector.content,
          vector.expected.signature,
          otherRole,
        ),
      ).toBe(false);
      expect(
        await verifyReceiptSignature(
          identity.certificate,
          { ...vector.content, termsHash: "bXV0YXRlZA" },
          vector.expected.signature,
          vector.role,
        ),
      ).toBe(false);
    },
  );

  test("the browser build verifies a whole bundle signed outside it", async () => {
    // The verification consumer's turn at the same contract: every signature in
    // this record -- both certificate self-signatures and both receipt
    // signatures -- was made by openssl, so a browser build whose signed bytes
    // or certificate body diverged would reject it.
    const record = parseDualSignedRecord(receiptBundle.record);
    const report = await verifyDualSignedRecord(record, {
      pinnedFingerprints: [
        receiptBundle.expected.responderFingerprint,
        receiptBundle.expected.initiatorFingerprint,
      ],
      expectedIdentities: [
        receiptBundle.expected.initiatorIdentity,
        receiptBundle.expected.responderIdentity,
      ],
      expectedTermsHash: record.content.termsHash,
      // The bundle is a receipt with no exchange record beside it, so its own
      // binder stands in for the record's: what this test pins is the signed-byte
      // layout, not the pairing.
      recordReceiptBinder: record.content.binder,
    });
    expect(report.outcome).toBe("verified");
    expect(report.initiator.fingerprint).toBe(
      receiptBundle.expected.initiatorFingerprint,
    );
  });
});

// The v2 vectors: dual and ECDSA-only certificates, successions and receipts.
// Their ECDSA signatures were made by openssl and their ML-DSA-87 ones through
// crypto.subtle, so accepting them shows the browser build and crypto.subtle
// agree on the signed bytes, and does not show that crypto.subtle signs the pure,
// empty-context form (docs/spec/SIGNED_RECEIPT.md, Limits). Each half of each
// signature is tampered with on its own.

function withFlippedBit(signature: string): string {
  const bytes = b64uToBytes(signature);
  bytes[0] ^= 0x01;
  return bytesToB64u(bytes);
}

const v2DualVectors = v2CertVectors.filter(
  (vector) => vector.mlDsaPrivateKey !== undefined,
);
const v2EcdsaOnlyVectors = v2CertVectors.filter(
  (vector) => vector.mlDsaPrivateKey === undefined,
);

function v2VectorNamed(name: string): V2CertVector {
  const vector = v2CertVectors.find((entry) => entry.name === name);
  if (vector === undefined) throw new Error(`no v2 vector ${name}`);
  return vector;
}

describe("v2 signing certificates in the browser", () => {
  test.each(v2CertVectors)(
    "$name: the browser build accepts the certificate and identity file and reproduces the fingerprint",
    async (vector) => {
      await expect(parseCertificate(vector.certificate)).resolves.toBeDefined();
      await expect(
        parseSigningIdentity(vector.identityFile),
      ).resolves.toBeDefined();
      expect(await computeCertificateFingerprint(vector.certificate)).toBe(
        vector.expected.fingerprint,
      );
    },
  );

  test.each(
    v2DualVectors.flatMap((vector) =>
      (["signature", "mlDsaSignature"] as const).map((member) => ({
        name: vector.name,
        member,
        vector,
      })),
    ),
  )(
    "$name: the browser build refuses the certificate with its $member changed",
    async ({ member, vector }) => {
      const certificate = {
        ...vector.certificate,
        [member]: withFlippedBit(
          (vector.certificate as unknown as Record<string, string>)[member],
        ),
      } as SigningCertificate;
      expect(await verifyCertificateSelfSignature(certificate)).toBe(false);
      await expect(parseCertificate(certificate)).rejects.toThrow();
    },
  );

  test.each(v2EcdsaOnlyVectors)(
    "$name: the browser build refuses the certificate with its signature changed",
    async (vector) => {
      const certificate = {
        ...vector.certificate,
        signature: withFlippedBit(vector.certificate.signature),
      };
      expect(await verifyCertificateSelfSignature(certificate)).toBe(false);
      await expect(parseCertificate(certificate)).rejects.toThrow();
    },
  );
});

describe("v2 succession statements in the browser", () => {
  test.each(v2Successions)(
    "$name: the statement passes the load checks and all five checks",
    async (succession) => {
      const successor = v2VectorNamed(succession.successor);
      await expect(
        parseSigningIdentity({
          ...successor.identityFile,
          succession: succession.statement,
        }),
      ).resolves.toBeDefined();
      expect(
        await verifyPartnerSuccession({
          statement: succession.statement,
          presented: successor.certificate,
          pinnedFingerprint: succession.expected.predecessorFingerprint,
          partnerAgreedIdentity: successor.identity,
        }),
      ).toEqual({
        verified: true,
        predecessor: succession.expected.predecessorFingerprint,
        successor: succession.expected.successorFingerprint,
        successorSelfSignature: "verified",
      });
    },
  );

  test.each(v2Successions)(
    "$name: the statement with its signature changed fails the load checks and check 5",
    async (succession) => {
      const successor = v2VectorNamed(succession.successor);
      const statement = {
        ...succession.statement,
        signature: withFlippedBit(succession.statement.signature),
      };
      await expect(
        parseSigningIdentity({
          ...successor.identityFile,
          succession: statement,
        }),
      ).rejects.toThrow();
      expect(
        await verifyPartnerSuccession({
          statement,
          presented: successor.certificate,
          pinnedFingerprint: succession.expected.predecessorFingerprint,
          partnerAgreedIdentity: successor.identity,
        }),
      ).toEqual({ verified: false, failedCheck: 5 });
    },
  );
});

describe("v2 signed receipts in the browser", () => {
  const roles = ["initiator", "responder"] as const;

  function inputs(bundle: V2ReceiptBundle, record: DualSignedRecord) {
    return {
      pinnedFingerprints: [
        bundle.expected.responderFingerprint,
        bundle.expected.initiatorFingerprint,
      ],
      expectedIdentities: [
        bundle.expected.initiatorIdentity,
        bundle.expected.responderIdentity,
      ] as [string, string],
      expectedTermsHash: record.content.termsHash,
      recordReceiptBinder: record.content.binder,
    };
  }

  test.each(v2ReceiptBundles)(
    "$name: the browser build verifies every signature of the record",
    async (bundle) => {
      const record = parseDualSignedRecord(bundle.record);
      for (const role of roles)
        expect(
          await checkReceiptSignatures(record[role], record.content, role),
        ).toBe("verified");
      const report = await verifyDualSignedRecord(
        record,
        inputs(bundle, record),
      );
      expect(report.outcome).toBe("verified");
      expect(report.initiator.fingerprint).toBe(
        bundle.expected.initiatorFingerprint,
      );
      expect(report.responder.fingerprint).toBe(
        bundle.expected.responderFingerprint,
      );
    },
  );

  const tampered = v2ReceiptBundles.flatMap((bundle) =>
    roles.flatMap((role) => {
      const block = (bundle.record as DualSignedRecord)[role];
      const members =
        block.mlDsaSignature === undefined
          ? (["signature"] as const)
          : (["signature", "mlDsaSignature"] as const);
      return members.map((member) => ({
        name: bundle.name,
        role,
        member,
        bundle,
      }));
    }),
  );

  test.each(tampered)(
    "$name: the browser build fails the $role's block and the record with its $member changed",
    async ({ bundle, role, member }) => {
      const record = parseDualSignedRecord(
        JSON.parse(JSON.stringify(bundle.record)),
      );
      const block = record[role];
      block[member] = withFlippedBit(block[member] as string);
      expect(await checkReceiptSignatures(block, record.content, role)).toBe(
        "failed",
      );
      const report = await verifyDualSignedRecord(
        record,
        inputs(bundle, record),
      );
      expect(report[role].signature).toBe("failed");
      expect(report.outcome).toBe("failed");
    },
  );
});

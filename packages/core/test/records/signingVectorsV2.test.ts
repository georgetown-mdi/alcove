import { readFileSync } from "node:fs";

import { describe, expect, test } from "vitest";

import {
  checkReceiptSignatures,
  parseDualSignedRecord,
} from "../../src/records/signedReceipt.ts";
import { verifyDualSignedRecord } from "../../src/records/signedReceiptVerification.ts";
import {
  SIGNING_CERTIFICATE_V2_VERSION,
  SIGNING_IDENTITY_V2_VERSION,
  computeCertificateFingerprint,
  generateSigningIdentity,
  isDualCertificate,
  parseCertificate,
  parseSigningIdentity,
  verifyCertificateSelfSignature,
  verifyPartnerSuccession,
} from "../../src/records/signingIdentity.ts";
import { fromBase64Url, toBase64Url } from "@alcove/crypto-primitives/crypto";

import type { MlDsa87Support } from "../../src/records/mlDsa87.ts";
import type {
  DualSignedRecord,
  SignedReceiptParty,
} from "../../src/records/signedReceipt.ts";
import type {
  P256PrivateJwk,
  SigningCertificate,
  SigningCertificateV2,
  SigningIdentity,
  SuccessionStatement,
} from "../../src/records/signingIdentity.ts";

// The v2 vectors: the dual and ECDSA-only certificates, the succession
// statements and the v2 receipts of signing-cert-vectors.json,
// signed-receipt-vectors.json and terms-envelope-vectors.json. Every ECDSA
// signature in them was made by openssl. Every ML-DSA-87 signature was made
// through crypto.subtle, since the generators have no producer outside this
// codebase: so these tests show the module and crypto.subtle agree on the
// signed bytes and encodings, and do not show that crypto.subtle signs the pure,
// empty-context form (docs/spec/SIGNED_RECEIPT.md, Limits). Neither signature
// scheme is a known answer, so each half of each signature is tampered with
// separately.

interface CertVector {
  name: string;
  identity: string;
  privateKey: P256PrivateJwk;
  mlDsaPrivateKey?: { kty: "AKP"; alg: "ML-DSA-87"; pub: string; priv: string };
  expected: { publicKeyX: string; publicKeyY: string; fingerprint: string };
  certificate: SigningCertificate;
  identityFile: SigningIdentity;
}

interface SuccessionVector {
  name: string;
  predecessor: string;
  successor: string;
  expected: { predecessorFingerprint: string; successorFingerprint: string };
  statement: SuccessionStatement;
}

interface ReceiptBundle {
  name: string;
  expected: {
    initiatorFingerprint: string;
    responderFingerprint: string;
    initiatorIdentity: string;
    responderIdentity: string;
  };
  record: unknown;
}

function readJson<T>(name: string): T {
  return JSON.parse(
    readFileSync(
      new URL(`../../../testkit/vectors/${name}`, import.meta.url),
      "utf8",
    ),
  ) as T;
}

const certificateFile = readJson<{
  vectors: Array<CertVector>;
  v2: { vectors: Array<CertVector>; successions: Array<SuccessionVector> };
}>("signing-cert-vectors.json");
const v1Vectors = certificateFile.vectors;
const v2Vectors = certificateFile.v2.vectors;
const dualVectors = v2Vectors.filter(
  (vector) => vector.mlDsaPrivateKey !== undefined,
);
const successions = certificateFile.v2.successions;
const bundles = readJson<{ v2: { bundles: Array<ReceiptBundle> } }>(
  "signed-receipt-vectors.json",
).v2.bundles;

const SIGNS_ECDSA_ONLY: MlDsa87Support = {
  signs: async () => false,
  verifies: async () => false,
};

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** `signature` with its first byte changed: the same length, canonical. */
function flipped(signature: string): string {
  const bytes = fromBase64Url(signature);
  bytes[0] = (bytes[0] as number) ^ 0x01;
  return toBase64Url(bytes);
}

function vectorNamed(name: string): CertVector {
  const vector = [...v1Vectors, ...v2Vectors].find(
    (entry) => entry.name === name,
  );
  if (vector === undefined) throw new Error(`no vector ${name}`);
  return vector;
}

type Half = "ecdsa" | "ml-dsa-87";

describe("v2 certificate vectors", () => {
  test("hold two dual and two ECDSA-only certificates", () => {
    expect(
      v2Vectors.map((vector) => isDualCertificate(vector.certificate)),
    ).toEqual([false, true, false, true]);
    for (const vector of v2Vectors)
      expect(vector.certificate.version).toBe(SIGNING_CERTIFICATE_V2_VERSION);
  });

  test.each(v2Vectors)(
    "$name reproduces the deterministic anchors from its fixed keys",
    async (vector) => {
      const identity = await generateSigningIdentity(vector.identity, {
        format: "v2",
        privateKey: vector.privateKey,
        ...(vector.mlDsaPrivateKey === undefined
          ? { mlDsa87: SIGNS_ECDSA_ONLY }
          : { mlDsaPrivateKey: vector.mlDsaPrivateKey }),
      });
      expect(identity.certificate.publicKey.x).toBe(vector.expected.publicKeyX);
      expect(identity.certificate.publicKey.y).toBe(vector.expected.publicKeyY);
      expect(await computeCertificateFingerprint(identity.certificate)).toBe(
        vector.expected.fingerprint,
      );
      // Everything but the two signatures is byte-identical to the file.
      const { signature, mlDsaSignature, ...rest } =
        identity.certificate as SigningCertificateV2;
      expect(signature).not.toBe(vector.certificate.signature);
      if (vector.mlDsaPrivateKey !== undefined)
        expect(mlDsaSignature).not.toBe(
          (vector.certificate as { mlDsaSignature?: string }).mlDsaSignature,
        );
      const {
        signature: _s,
        mlDsaSignature: _m,
        ...checkedIn
      } = vector.certificate as SigningCertificate & {
        mlDsaSignature?: string;
      };
      expect(rest).toEqual(checkedIn);
    },
  );

  test.each(v2Vectors)(
    "$name parses and self-verifies, as a certificate and as an identity file",
    async (vector) => {
      await expect(parseCertificate(vector.certificate)).resolves.toBeDefined();
      const identity = await parseSigningIdentity(vector.identityFile);
      expect(identity.version).toBe(SIGNING_IDENTITY_V2_VERSION);
      expect(await computeCertificateFingerprint(vector.certificate)).toBe(
        vector.expected.fingerprint,
      );
    },
  );

  test("an ECDSA-only v2 certificate and the v1 certificate on the same key differ in fingerprint", () => {
    const v1 = vectorNamed("p256-identity-a");
    const v2 = vectorNamed("v2-ecdsa-only-identity-a");
    expect(v2.privateKey).toEqual(v1.privateKey);
    expect(v2.expected.fingerprint).not.toBe(v1.expected.fingerprint);
  });

  test.each(dualVectors)(
    "$name carries both keys and both signatures at their fixed sizes",
    (vector) => {
      const certificate = vector.certificate as SigningCertificate & {
        mlDsaPublicKey: { pub: string };
        mlDsaSignature: string;
      };
      expect(certificate.mlDsaPublicKey.pub).toHaveLength(3456);
      expect(certificate.mlDsaSignature).toHaveLength(6170);
      expect(fromBase64Url(certificate.signature)).toHaveLength(64);
    },
  );

  const halves = dualVectors.flatMap((vector) =>
    (["ecdsa", "ml-dsa-87"] as const).map((half) => ({
      name: vector.name,
      half,
      vector,
    })),
  );

  test.each(halves)(
    "$name is refused with its $half self-signature changed",
    async ({ half, vector }) => {
      const certificate = clone(vector.certificate) as SigningCertificate & {
        mlDsaSignature: string;
      };
      if (half === "ecdsa")
        certificate.signature = flipped(certificate.signature);
      else certificate.mlDsaSignature = flipped(certificate.mlDsaSignature);
      expect(await verifyCertificateSelfSignature(certificate)).toBe(false);
      await expect(parseCertificate(certificate)).rejects.toThrow();
      await expect(
        parseSigningIdentity({ ...vector.identityFile, certificate }),
      ).rejects.toThrow();
    },
  );

  test.each(v2Vectors.filter((vector) => vector.mlDsaPrivateKey === undefined))(
    "$name is refused with its ECDSA self-signature changed",
    async (vector) => {
      const certificate = {
        ...clone(vector.certificate),
        signature: flipped(vector.certificate.signature),
      };
      expect(await verifyCertificateSelfSignature(certificate)).toBe(false);
      await expect(parseCertificate(certificate)).rejects.toThrow();
    },
  );
});

describe("v2 succession vectors", () => {
  test.each(successions)(
    "$name: the identity file with its statement passes the load checks",
    async (succession) => {
      const successor = vectorNamed(succession.successor);
      const identity = await parseSigningIdentity({
        ...successor.identityFile,
        succession: succession.statement,
      });
      expect(identity).toMatchObject({ succession: succession.statement });
    },
  );

  test.each(successions)(
    "$name: the statement moves a pin on the predecessor to the successor, all five checks holding",
    async (succession) => {
      const successor = vectorNamed(succession.successor);
      expect(
        await computeCertificateFingerprint(succession.statement.certificate),
      ).toBe(succession.expected.predecessorFingerprint);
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

  test.each(successions)(
    "$name: the statement with its signature changed fails the load checks and check 5",
    async (succession) => {
      const successor = vectorNamed(succession.successor);
      const statement = {
        ...succession.statement,
        signature: flipped(succession.statement.signature),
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

  test.each(successions)(
    "$name: the statement is not read against a pin on another certificate",
    async (succession) => {
      const successor = vectorNamed(succession.successor);
      expect(
        await verifyPartnerSuccession({
          statement: succession.statement,
          presented: successor.certificate,
          pinnedFingerprint: succession.expected.successorFingerprint,
          partnerAgreedIdentity: successor.identity,
        }),
      ).toEqual({ verified: false, failedCheck: 1 });
    },
  );

  test("the terms envelope scenario carries a statement that passes the five checks", async () => {
    const envelopes = readJson<{
      scenarios: Array<{
        name: string;
        frames: Array<{
          sender: string;
          envelope: {
            certificate?: SigningCertificate;
            succession?: SuccessionStatement;
          };
        }>;
      }>;
    }>("terms-envelope-vectors.json");
    const scenario = envelopes.scenarios.find(
      (entry) => entry.name === "dual-certificate-and-real-succession",
    );
    const sent = scenario?.frames.find(
      (frame) => frame.sender === "initiator",
    )?.envelope;
    if (sent?.certificate === undefined || sent.succession === undefined)
      throw new Error("the scenario's initiator frame has no statement");
    const pinned = await computeCertificateFingerprint(
      sent.succession.certificate,
    );
    expect(
      await verifyPartnerSuccession({
        statement: sent.succession,
        presented: sent.certificate,
        pinnedFingerprint: pinned,
        partnerAgreedIdentity: sent.certificate.identity,
      }),
    ).toMatchObject({ verified: true, predecessor: pinned });
    expect(
      await verifyPartnerSuccession({
        statement: {
          ...sent.succession,
          signature: flipped(sent.succession.signature),
        },
        presented: sent.certificate,
        pinnedFingerprint: pinned,
        partnerAgreedIdentity: sent.certificate.identity,
      }),
    ).toEqual({ verified: false, failedCheck: 5 });
  });
});

describe("v2 receipt vectors", () => {
  test("hold a dual, an ECDSA-only and a mixed receipt at v2", () => {
    expect(bundles.map((bundle) => bundle.name)).toEqual([
      "dual-both",
      "ecdsa-only-both",
      "dual-initiator-ecdsa-only-responder",
    ]);
    for (const bundle of bundles)
      expect(parseDualSignedRecord(bundle.record).version).toBe(
        "alcove-signed-receipt/v2",
      );
  });

  function verifyInputs(bundle: ReceiptBundle, record: DualSignedRecord) {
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

  test.each(bundles)(
    "$name: every signature verifies and the fingerprints are the known answers",
    async (bundle) => {
      const record = parseDualSignedRecord(bundle.record);
      for (const role of ["initiator", "responder"] as const)
        expect(
          await checkReceiptSignatures(record[role], record.content, role),
        ).toBe("verified");
      const report = await verifyDualSignedRecord(
        record,
        verifyInputs(bundle, record),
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

  test.each(bundles)(
    "$name: each party's signature algorithms follow its certificate",
    async (bundle) => {
      const record = parseDualSignedRecord(bundle.record);
      for (const role of ["initiator", "responder"] as const)
        expect(isDualCertificate(record[role].certificate)).toBe(
          record[role].mlDsaSignature !== undefined,
        );
    },
  );

  const cases = bundles.flatMap((bundle) =>
    (["initiator", "responder"] as const).flatMap((role) => {
      const block = (bundle.record as DualSignedRecord)[role];
      const present: Array<Half> =
        block.mlDsaSignature === undefined ? ["ecdsa"] : ["ecdsa", "ml-dsa-87"];
      return present.map((half) => ({
        name: bundle.name,
        role,
        half,
        bundle,
      }));
    }),
  );

  test.each(cases)(
    "$name: the $role's $half receipt signature changed fails the block and the record",
    async ({ bundle, role, half }) => {
      const record = parseDualSignedRecord(clone(bundle.record));
      const block: SignedReceiptParty = record[role];
      if (half === "ecdsa") block.signature = flipped(block.signature);
      else block.mlDsaSignature = flipped(block.mlDsaSignature as string);
      expect(await checkReceiptSignatures(block, record.content, role)).toBe(
        "failed",
      );
      const report = await verifyDualSignedRecord(
        record,
        verifyInputs(bundle, record),
      );
      expect(report[role].signature).toBe("failed");
      expect(report.outcome).toBe("failed");
    },
  );

  test("a dual block with its ML-DSA-87 signature removed is refused at parse", () => {
    const record = clone(bundles[0]!.record) as {
      initiator: { mlDsaSignature?: string };
    };
    delete record.initiator.mlDsaSignature;
    expect(() => parseDualSignedRecord(record)).toThrow();
  });

  test("an ECDSA-only block with an ML-DSA-87 signature added is refused at parse", () => {
    const record = clone(bundles[1]!.record) as {
      initiator: { mlDsaSignature?: string };
    };
    record.initiator.mlDsaSignature = (
      bundles[0]!.record as { initiator: { mlDsaSignature: string } }
    ).initiator.mlDsaSignature;
    expect(() => parseDualSignedRecord(record)).toThrow();
  });
});

import { describe, expect, test } from "vitest";

import {
  SigningError,
  boundedWireSuccessionSchema,
  computeCertificateFingerprint,
  createSuccessionStatement,
  generateSigningIdentity,
  ownCertificateFingerprints,
  parseSigningIdentity,
  signingKeyHandleFromIdentity,
  verifyPartnerSuccession,
} from "../../src/records/signingIdentity.ts";
import {
  SIGNING_SUCCESSION_DOMAIN,
  signSuccessionStatement,
} from "../../src/internal/records/signingSuccession.ts";
import { importPrivateSigningKey } from "../../src/records/signingKeys.ts";
import { MAX_TEXT_LENGTH } from "@alcove/linkage-terms/linkageTermsSchema";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";
import { canonicalBytes } from "@alcove/document-schema/canonical";
import { fromBase64Url } from "@alcove/crypto-primitives/crypto";

import type { MlDsa87Support } from "../../src/records/mlDsa87.ts";
import type {
  DualSigningCertificate,
  SigningCertificate,
  SigningIdentity,
  SuccessionStatement,
} from "../../src/records/signingIdentity.ts";

// The succession statement (docs/spec/SIGNED_RECEIPT.md, "The succession
// statement"): how core makes it, the bytes it signs, the five checks a
// verifier runs at the terms exchange, and the subset a signing identity's
// load runs on its own `succession`.

const IDENTITY = "Agency A, County Registrar";

/** A runtime that verifies ML-DSA-87 and cannot sign with it. */
const VERIFIES_ONLY: MlDsa87Support = {
  verifies: async () => true,
  signs: async () => false,
};

/** A runtime that does neither. */
const NEITHER: MlDsa87Support = {
  verifies: async () => false,
  signs: async () => false,
};

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

const v1 = await generateSigningIdentity(IDENTITY);
const ecdsaOnly = await generateSigningIdentity(IDENTITY, {
  format: "v2",
  mlDsa87: VERIFIES_ONLY,
});
const dual = await generateSigningIdentity(IDENTITY, { format: "v2" });
const otherDual = await generateSigningIdentity(IDENTITY, { format: "v2" });
const otherV1 = await generateSigningIdentity(IDENTITY);
const renamed = await generateSigningIdentity("Agency B");

const fingerprint = computeCertificateFingerprint;
const fingerprintV1 = await fingerprint(v1.certificate);
const fingerprintDual = await fingerprint(dual.certificate);

/** A statement `signer`'s P-256 key signs over `predecessor` and `successor`,
 * made outside {@link createSuccessionStatement}, which refuses the pairs
 * the checks below exist to refuse. */
async function statementSignedBy(
  signer: SigningIdentity,
  predecessor: SigningCertificate,
  successor: SigningCertificate,
): Promise<SuccessionStatement> {
  return {
    certificate: predecessor,
    signature: await signSuccessionStatement(
      await importPrivateSigningKey(signer.privateKey),
      await fingerprint(predecessor),
      await fingerprint(successor),
    ),
  };
}

const statement = await createSuccessionStatement(
  await signingKeyHandleFromIdentity(v1),
  dual.certificate,
);

/** The presented certificate, statement and pin of a succession that holds,
 * with `change` applied. */
async function verify(
  change: {
    statement?: SuccessionStatement;
    presented?: SigningCertificate;
    pinnedFingerprint?: string;
    partnerAgreedIdentity?: string;
    mlDsa87?: MlDsa87Support;
  } = {},
) {
  const statementChecked = change.statement ?? statement;
  return verifyPartnerSuccession({
    statement: statementChecked,
    presented: change.presented ?? dual.certificate,
    pinnedFingerprint:
      change.pinnedFingerprint ??
      (await fingerprint(statementChecked.certificate)),
    partnerAgreedIdentity: change.partnerAgreedIdentity ?? IDENTITY,
    ...(change.mlDsa87 !== undefined && { mlDsa87: change.mlDsa87 }),
  });
}

/** `signature` with its unused low bits set: another spelling of the same
 * 64 bytes. */
function nonCanonicalSpelling(signature: string): string {
  const alphabet =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const last = alphabet.indexOf(signature.at(-1)!);
  return signature.slice(0, -1) + alphabet[last | 0b0001]!;
}

describe("making a succession statement", () => {
  test("signs the canonical domain, predecessor and successor with the predecessor's key", async () => {
    expect(SIGNING_SUCCESSION_DOMAIN).toBe("alcove-signing-cert-succession/v1");
    expect(statement.certificate).toEqual(v1.certificate);
    expect(Object.keys(statement).sort()).toEqual(["certificate", "signature"]);
    // The bytes rebuilt here from the spec's wording, not from the module.
    const signed = canonicalBytes({
      domain: "alcove-signing-cert-succession/v1",
      predecessor: fingerprintV1,
      successor: fingerprintDual,
    });
    const key = await crypto.subtle.importKey(
      "jwk",
      { ...v1.certificate.publicKey },
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    expect(
      await crypto.subtle.verify(
        { name: "ECDSA", hash: "SHA-256" },
        key,
        fromBase64Url(statement.signature),
        signed,
      ),
    ).toBe(true);
  });

  test("an ECDSA-only v2 predecessor is admitted", async () => {
    const fromEcdsaOnly = await createSuccessionStatement(
      await signingKeyHandleFromIdentity(ecdsaOnly),
      dual.certificate,
    );
    expect(await verify({ statement: fromEcdsaOnly })).toEqual({
      verified: true,
      predecessor: await fingerprint(ecdsaOnly.certificate),
      successor: fingerprintDual,
      successorSelfSignature: "verified",
    });
  });

  test.each([
    [
      "a predecessor with an ML-DSA-87 key",
      async () =>
        createSuccessionStatement(
          await signingKeyHandleFromIdentity(otherDual),
          dual.certificate,
        ),
      /cannot be a succession's predecessor/,
    ],
    [
      "a successor without one",
      async () =>
        createSuccessionStatement(
          await signingKeyHandleFromIdentity(v1),
          ecdsaOnly.certificate,
        ),
      /must be a certificate with an ML-DSA-87 key/,
    ],
    [
      "two certificates bound to different identities",
      async () =>
        createSuccessionStatement(
          await signingKeyHandleFromIdentity(renamed),
          dual.certificate,
        ),
      /bound to the same identity/,
    ],
    [
      "a key that does not sign for the predecessor",
      async () =>
        createSuccessionStatement(
          {
            certificate: v1.certificate,
            privateKey: await importPrivateSigningKey(otherV1.privateKey),
          },
          dual.certificate,
        ),
      /does not match its certificate's public key/,
    ],
  ])("refuses %s", async (_case, make, message) => {
    const refusal = await make().then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refusal).toBeInstanceOf(SigningError);
    expect((refusal as Error).message).toMatch(message);
  });
});

describe("the five checks at the terms exchange", () => {
  test("a statement from the pinned v1 certificate to a dual one holds", async () => {
    expect(await verify()).toEqual({
      verified: true,
      predecessor: fingerprintV1,
      successor: fingerprintDual,
      successorSelfSignature: "verified",
    });
  });

  test("check 1: a predecessor that is not the pin on file fails", async () => {
    expect(
      await verify({
        pinnedFingerprint: await fingerprint(otherV1.certificate),
      }),
    ).toEqual({ verified: false, failedCheck: 1 });
  });

  test("check 2: a predecessor with an ML-DSA-87 key fails", async () => {
    expect(
      await verify({
        statement: await statementSignedBy(
          otherDual,
          otherDual.certificate,
          dual.certificate,
        ),
      }),
    ).toEqual({ verified: false, failedCheck: 2 });
  });

  test("check 2: a predecessor that does not verify under its own key fails", async () => {
    // The fingerprint covers the body alone, so a foreign self-signature
    // leaves check 1 holding.
    const tampered = {
      ...v1.certificate,
      signature: otherV1.certificate.signature,
    };
    expect(
      await verify({ statement: { ...statement, certificate: tampered } }),
    ).toEqual({ verified: false, failedCheck: 2 });
  });

  test("check 3: a successor with no ML-DSA-87 key fails", async () => {
    const ecdsaOnlySuccessor = await generateSigningIdentity(IDENTITY, {
      format: "v2",
      mlDsa87: VERIFIES_ONLY,
    });
    expect(
      await verify({
        statement: await statementSignedBy(
          v1,
          v1.certificate,
          ecdsaOnlySuccessor.certificate,
        ),
        presented: ecdsaOnlySuccessor.certificate,
      }),
    ).toEqual({ verified: false, failedCheck: 3 });
  });

  test("check 3: a successor whose ML-DSA-87 self-signature does not verify fails", async () => {
    const tampered: DualSigningCertificate = {
      ...(dual.certificate as DualSigningCertificate),
      mlDsaSignature: (otherDual.certificate as DualSigningCertificate)
        .mlDsaSignature,
    };
    expect(await verify({ presented: tampered })).toEqual({
      verified: false,
      failedCheck: 3,
    });
  });

  test("check 3: a runtime that cannot verify ML-DSA-87 checks the successor's ECDSA self-signature alone", async () => {
    const tampered: DualSigningCertificate = {
      ...(dual.certificate as DualSigningCertificate),
      mlDsaSignature: (otherDual.certificate as DualSigningCertificate)
        .mlDsaSignature,
    };
    expect(await verify({ presented: tampered, mlDsa87: NEITHER })).toEqual({
      verified: true,
      predecessor: fingerprintV1,
      successor: fingerprintDual,
      successorSelfSignature: "ml-dsa-87-not-checked",
    });
    const ecdsaTampered = {
      ...dual.certificate,
      signature: otherDual.certificate.signature,
    };
    expect(
      await verify({ presented: ecdsaTampered, mlDsa87: NEITHER }),
    ).toEqual({ verified: false, failedCheck: 3 });
  });

  test("check 4: a statement that renames the party fails", async () => {
    expect(
      await verify({
        statement: await statementSignedBy(
          renamed,
          renamed.certificate,
          dual.certificate,
        ),
      }),
    ).toEqual({ verified: false, failedCheck: 4 });
  });

  test("check 4: a successor that does not authorize the partner's agreed identity fails", async () => {
    expect(await verify({ partnerAgreedIdentity: "Agency B" })).toEqual({
      verified: false,
      failedCheck: 4,
    });
  });

  test.each([
    [
      "made by another key",
      async () => statementSignedBy(otherV1, v1.certificate, dual.certificate),
    ],
    [
      "naming the two fingerprints the other way round",
      async () => ({
        certificate: v1.certificate,
        signature: await signSuccessionStatement(
          await importPrivateSigningKey(v1.privateKey),
          fingerprintDual,
          fingerprintV1,
        ),
      }),
    ],
    [
      "naming another successor",
      async () => statementSignedBy(v1, v1.certificate, otherDual.certificate),
    ],
    [
      "the predecessor's own self-signature, under another domain",
      async () => ({
        certificate: v1.certificate,
        signature: v1.certificate.signature,
      }),
    ],
    [
      "in a non-canonical spelling of a valid signature",
      async () => ({
        certificate: v1.certificate,
        signature: nonCanonicalSpelling(statement.signature),
      }),
    ],
  ])("check 5: a signature %s fails", async (_case, make) => {
    expect(await verify({ statement: await make() })).toEqual({
      verified: false,
      failedCheck: 5,
    });
  });

  test("the non-canonical spelling decodes to the bytes of the valid signature", () => {
    expect(fromBase64Url(nonCanonicalSpelling(statement.signature))).toEqual(
      fromBase64Url(statement.signature),
    );
    expect(nonCanonicalSpelling(statement.signature)).not.toBe(
      statement.signature,
    );
  });
});

describe("the statement on the wire", () => {
  test("a statement parses, as stated", () => {
    expect(boundedWireSuccessionSchema.parse(clone(statement))).toEqual(
      statement,
    );
  });

  test.each([
    ["a member outside the two", { ...statement, note: "added" }],
    ["no signature", { certificate: statement.certificate }],
    ["no certificate", { signature: statement.signature }],
    [
      "a signature over the 256-character bound",
      { ...statement, signature: "A".repeat(257) },
    ],
    [
      "a predecessor identity over the terms' cap",
      {
        ...statement,
        certificate: {
          ...statement.certificate,
          identity: "a".repeat(MAX_TEXT_LENGTH + 1),
        },
      },
    ],
    [
      "a predecessor that is not a certificate",
      { ...statement, certificate: {} },
    ],
  ])("%s is refused at parse", (_case, value) => {
    expect(boundedWireSuccessionSchema.safeParse(value).success).toBe(false);
  });
});

describe("a signing identity's succession at load", () => {
  const upgraded = { ...dual, succession: statement };

  test("a dual identity with a succession from its predecessor loads, and its handle presents it", async () => {
    const loaded = await parseSigningIdentity(clone(upgraded));
    expect(loaded).toEqual(upgraded);
    expect((await signingKeyHandleFromIdentity(loaded)).succession).toEqual(
      statement,
    );
  });

  test("an identity with no succession gives a handle with none", async () => {
    expect(await signingKeyHandleFromIdentity(dual)).not.toHaveProperty(
      "succession",
    );
  });

  test.each([
    [
      "check 2, a predecessor with an ML-DSA-87 key",
      async () => ({
        ...dual,
        succession: await statementSignedBy(
          otherDual,
          otherDual.certificate,
          dual.certificate,
        ),
      }),
      /predecessor certificate that has an ML-DSA-87 key/,
    ],
    [
      "check 3, beside a certificate with no ML-DSA-87 key",
      async () => ({
        ...ecdsaOnly,
        succession: await statementSignedBy(
          v1,
          v1.certificate,
          ecdsaOnly.certificate,
        ),
      }),
      /beside a certificate that has no ML-DSA-87 key/,
    ],
    [
      "check 4, a predecessor bound to another identity",
      async () => ({
        ...dual,
        succession: await statementSignedBy(
          renamed,
          renamed.certificate,
          dual.certificate,
        ),
      }),
      /predecessor certificate bound to another identity/,
    ],
    [
      "check 5, a signature naming another successor",
      async () => ({
        ...dual,
        succession: await statementSignedBy(
          v1,
          v1.certificate,
          otherDual.certificate,
        ),
      }),
      /signature that does not verify/,
    ],
  ])("%s is refused as a usage error", async (_case, make, message) => {
    const refusal = await parseSigningIdentity(clone(await make())).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refusal).toBeInstanceOf(SigningError);
    expect((refusal as Error).message).toMatch(/its succession statement/);
    expect((refusal as Error).message).toMatch(message);
    expect((refusal as Error).message).toMatch(
      /Remove the succession member from the signing key file/,
    );
  });

  test.each([
    ["a member outside the two", { ...statement, note: "added" }],
    ["an empty statement", {}],
  ])("a succession with %s is refused", async (_case, succession) => {
    await expect(
      parseSigningIdentity(clone({ ...dual, succession })),
    ).rejects.toThrow();
  });
});

describe("the fingerprints an identity makes its holder's own", () => {
  test("are its certificate's and its succession predecessor's", async () => {
    expect(
      await ownCertificateFingerprints(
        clone({ ...dual, succession: statement }),
      ),
    ).toEqual({ certificate: fingerprintDual, predecessor: fingerprintV1 });
  });

  test("are read from a snake_case identity file that loads", async () => {
    const snakeCase = snakeizeKeys(clone({ ...dual, succession: statement }));
    expect(JSON.stringify(snakeCase)).toContain('"public_key"');
    await expect(parseSigningIdentity(clone(snakeCase))).resolves.toBeDefined();
    expect(await ownCertificateFingerprints(clone(snakeCase))).toEqual({
      certificate: fingerprintDual,
      predecessor: fingerprintV1,
    });
  });

  test("are its certificate's alone with no succession, a v1 file included", async () => {
    expect(await ownCertificateFingerprints(clone(dual))).toEqual({
      certificate: fingerprintDual,
    });
    expect(await ownCertificateFingerprints(clone(v1))).toEqual({
      certificate: fingerprintV1,
    });
  });

  test("refuse a succession that fails a load check, as a load does", async () => {
    const refusal = await ownCertificateFingerprints(
      clone({
        ...dual,
        succession: await statementSignedBy(
          v1,
          v1.certificate,
          otherDual.certificate,
        ),
      }),
    ).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refusal).toBeInstanceOf(SigningError);
    expect((refusal as Error).message).toMatch(
      /its succession statement has a signature that does not verify/,
    );
  });
});

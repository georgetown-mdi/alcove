import { readFileSync } from "node:fs";

import { describe, expect, test } from "vitest";

import {
  MAX_SIGNING_IDENTITY_DOCUMENT_BYTES,
  MlDsa87SigningUnavailableError,
  SIGNING_CERTIFICATE_V2_VERSION,
  SIGNING_CERTIFICATE_VERSION,
  SIGNING_IDENTITY_V2_VERSION,
  SIGNING_IDENTITY_VERSION,
  SigningError,
  assertSigningKeyHandle,
  certificateFromIdentityDocument,
  computeCertificateFingerprint,
  generateSigningIdentity,
  isDualCertificate,
  parseCertificate,
  parseSigningIdentity,
  serializeSigningIdentity,
  signingKeyHandleFromIdentity,
  verifyCertificateSelfSignature,
} from "../../src/records/signingIdentity.ts";
import { FormatMigrationError } from "@alcove/document-schema/formatMigration";
import { MAX_TEXT_LENGTH } from "@alcove/linkage-terms/linkageTermsSchema";
import { UsageError } from "@alcove/errors/errors";
import { canonicalBytes } from "@alcove/document-schema/canonical";
import {
  fromBase64Url,
  sha256,
  toBase64Url,
} from "@alcove/crypto-primitives/crypto";

import type { MlDsa87Support } from "../../src/records/mlDsa87.ts";
import type {
  DualSigningCertificate,
  SigningIdentityV2,
} from "../../src/records/signingIdentity.ts";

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

/** A value of the same length as `value` that is not `value`. */
function flipFirst(value: string): string {
  return (value.startsWith("A") ? "B" : "A") + value.slice(1);
}

const dual = await generateSigningIdentity(IDENTITY, { format: "v2" });
const dualCertificate = dual.certificate as DualSigningCertificate;
const ecdsaOnly = await generateSigningIdentity(IDENTITY, {
  format: "v2",
  mlDsa87: VERIFIES_ONLY,
});
const v1 = await generateSigningIdentity(IDENTITY, { format: "v1" });

describe("generateSigningIdentity at v2", () => {
  test("where this runtime signs with ML-DSA-87, it makes a dual identity", async () => {
    expect(dual.version).toBe(SIGNING_IDENTITY_V2_VERSION);
    expect(dual.certificate.version).toBe(SIGNING_CERTIFICATE_V2_VERSION);
    expect(isDualCertificate(dual.certificate)).toBe(true);
    expect(dualCertificate.mlDsaPublicKey).toEqual({
      kty: "AKP",
      alg: "ML-DSA-87",
      pub: dual.mlDsaPrivateKey?.pub,
    });
    expect(dualCertificate.mlDsaPublicKey.pub).toHaveLength(3456);
    expect(dualCertificate.mlDsaSignature).toHaveLength(6170);
    expect(dual.mlDsaPrivateKey?.priv).toHaveLength(43);
    expect(await verifyCertificateSelfSignature(dual.certificate)).toBe(true);
  });

  test("where the signing probe fails, it makes an ECDSA-only identity", async () => {
    expect(ecdsaOnly.version).toBe(SIGNING_IDENTITY_V2_VERSION);
    expect(ecdsaOnly.certificate.version).toBe(SIGNING_CERTIFICATE_V2_VERSION);
    expect(Object.keys(ecdsaOnly).sort()).toEqual([
      "certificate",
      "privateKey",
      "version",
    ]);
    expect(Object.keys(ecdsaOnly.certificate).sort()).toEqual([
      "algorithm",
      "identity",
      "publicKey",
      "signature",
      "version",
    ]);
    expect(
      await parseSigningIdentity(
        JSON.parse(serializeSigningIdentity(ecdsaOnly)),
        {
          mlDsa87: NEITHER,
        },
      ),
    ).toEqual(ecdsaOnly);
  });

  test("v1 stays the format a caller gets without asking for v2", async () => {
    expect(v1.version).toBe(SIGNING_IDENTITY_VERSION);
    expect(v1.certificate.version).toBe(SIGNING_CERTIFICATE_VERSION);
    expect((await generateSigningIdentity(IDENTITY)).version).toBe(
      SIGNING_IDENTITY_VERSION,
    );
  });

  test("a fixed ML-DSA-87 key reproduces the fingerprint", async () => {
    const again = await generateSigningIdentity(IDENTITY, {
      format: "v2",
      privateKey: dual.privateKey,
      mlDsaPrivateKey: dual.mlDsaPrivateKey,
    });
    expect(await computeCertificateFingerprint(again.certificate)).toBe(
      await computeCertificateFingerprint(dual.certificate),
    );
  });

  test("an ML-DSA-87 key for an identity that is not dual is refused", async () => {
    await expect(
      generateSigningIdentity(IDENTITY, {
        format: "v2",
        mlDsaPrivateKey: dual.mlDsaPrivateKey,
        mlDsa87: VERIFIES_ONLY,
      }),
    ).rejects.toThrow(SigningError);
    await expect(
      generateSigningIdentity(IDENTITY, {
        mlDsaPrivateKey: dual.mlDsaPrivateKey,
      }),
    ).rejects.toThrow(SigningError);
  });
});

describe("the v2 fingerprint covers the whole body", () => {
  test("it is the SHA-256 of the domain-separated body with the ML-DSA-87 key", async () => {
    const { signature: _s, mlDsaSignature: _m, ...body } = dualCertificate;
    const expected = toBase64Url(
      await sha256(
        canonicalBytes({
          domain: "alcove-signing-cert-fingerprint/v2",
          certificate: body,
        }),
      ),
    );
    expect(await computeCertificateFingerprint(dualCertificate)).toBe(expected);
  });

  test("removing the ML-DSA-87 key changes it, and the remainder does not self-verify", async () => {
    const {
      mlDsaPublicKey: _k,
      mlDsaSignature: _m,
      ...stripped
    } = dualCertificate;
    expect(await computeCertificateFingerprint(stripped)).not.toBe(
      await computeCertificateFingerprint(dualCertificate),
    );
    await expect(parseCertificate(stripped)).rejects.toThrow(
      /self-signature does not verify/,
    );
  });

  test("an ECDSA-only v2 body and a v1 body over one key and identity differ", async () => {
    const sameKey = await generateSigningIdentity(IDENTITY, {
      format: "v2",
      privateKey: v1.privateKey,
      mlDsa87: VERIFIES_ONLY,
    });
    expect(sameKey.certificate.publicKey).toEqual(v1.certificate.publicKey);
    expect(await computeCertificateFingerprint(sameKey.certificate)).not.toBe(
      await computeCertificateFingerprint(v1.certificate),
    );
  });

  test("it covers neither signature, so a re-signed body keeps it", async () => {
    const resigned = await generateSigningIdentity(IDENTITY, {
      format: "v2",
      privateKey: dual.privateKey,
      mlDsaPrivateKey: dual.mlDsaPrivateKey,
    });
    const resignedCertificate = resigned.certificate as DualSigningCertificate;
    expect(resignedCertificate.mlDsaSignature).not.toBe(
      dualCertificate.mlDsaSignature,
    );
    expect(resignedCertificate.signature).not.toBe(dualCertificate.signature);
    expect(await computeCertificateFingerprint(resignedCertificate)).toBe(
      await computeCertificateFingerprint(dualCertificate),
    );
  });
});

describe("parsing a v2 certificate", () => {
  test.each([
    ["an unknown top-level member", { comment: "added" }],
    ["one ML-DSA-87 member stated as null", { mlDsaSignature: null }],
    ["an unknown member in publicKey", "publicKey"],
    ["an unknown member in mlDsaPublicKey", "mlDsaPublicKey"],
  ])("%s is refused at parse", async (_case, change) => {
    const certificate = clone(dualCertificate) as unknown as Record<
      string,
      Record<string, unknown>
    >;
    if (typeof change === "string")
      (certificate[change] as Record<string, unknown>)["ext"] = true;
    else Object.assign(certificate, change);
    await expect(parseCertificate(certificate)).rejects.toThrow();
  });

  test("an ECDSA-only certificate stating an ML-DSA-87 member as null is refused", async () => {
    await expect(
      parseCertificate({ ...ecdsaOnly.certificate, mlDsaPublicKey: null }),
    ).rejects.toThrow();
  });

  test.each(["mlDsaPublicKey", "mlDsaSignature"] as const)(
    "a certificate with %s and not the other is refused, naming the member missing",
    async (kept) => {
      const half: Record<string, unknown> = { ...ecdsaOnly.certificate };
      half[kept] = clone(dualCertificate[kept]);
      const missing =
        kept === "mlDsaPublicKey" ? "mlDsaSignature" : "mlDsaPublicKey";
      await expect(parseCertificate(half)).rejects.toThrow(
        new RegExp(`"${missing}"[\\s\\S]*states both mlDsaPublicKey`),
      );
      expect(
        await verifyCertificateSelfSignature(
          half as unknown as DualSigningCertificate,
        ),
      ).toBe(false);
    },
  );

  test("an ML-DSA-87 public key of another length is refused, naming the length", async () => {
    const pub = toBase64Url(
      fromBase64Url(dualCertificate.mlDsaPublicKey.pub).subarray(3),
    );
    await expect(
      parseCertificate({
        ...dualCertificate,
        mlDsaPublicKey: { ...dualCertificate.mlDsaPublicKey, pub },
      }),
    ).rejects.toThrow(/must be 2592 bytes, got 2589/);
  });

  test("an ML-DSA-87 signature of another length is refused, naming the length", async () => {
    const mlDsaSignature = toBase64Url(
      fromBase64Url(dualCertificate.mlDsaSignature).subarray(1),
    );
    await expect(
      parseCertificate({ ...dualCertificate, mlDsaSignature }),
    ).rejects.toThrow(/must be 4627 bytes, got 4626/);
    await expect(
      parseCertificate(
        { ...dualCertificate, mlDsaSignature },
        {
          mlDsa87: NEITHER,
        },
      ),
    ).rejects.toThrow(/must be 4627 bytes, got 4626/);
  });

  test("a dual certificate self-verifies only when both signatures verify", async () => {
    await expect(parseCertificate(dualCertificate)).resolves.toEqual(
      dualCertificate,
    );
    const mlDsaTampered = {
      ...dualCertificate,
      mlDsaSignature: flipFirst(dualCertificate.mlDsaSignature),
    };
    await expect(parseCertificate(mlDsaTampered)).rejects.toThrow(
      /ML-DSA-87 self-signature does not verify/,
    );
    const ecdsaTampered = {
      ...dualCertificate,
      signature: flipFirst(dualCertificate.signature),
    };
    await expect(parseCertificate(ecdsaTampered)).rejects.toThrow(
      /certificate self-signature does not verify/,
    );
    const otherKey = (await generateSigningIdentity(IDENTITY, { format: "v2" }))
      .certificate as DualSigningCertificate;
    await expect(
      parseCertificate({
        ...dualCertificate,
        mlDsaSignature: otherKey.mlDsaSignature,
      }),
    ).rejects.toThrow(/ML-DSA-87 self-signature does not verify/);
  });

  test("a runtime that cannot verify ML-DSA-87 checks the ECDSA half alone", async () => {
    const mlDsaTampered = {
      ...dualCertificate,
      mlDsaSignature: flipFirst(dualCertificate.mlDsaSignature),
    };
    await expect(
      parseCertificate(mlDsaTampered, { mlDsa87: NEITHER }),
    ).resolves.toEqual(mlDsaTampered);
    await expect(
      parseCertificate(
        { ...dualCertificate, signature: flipFirst(dualCertificate.signature) },
        { mlDsa87: NEITHER },
      ),
    ).rejects.toThrow(/certificate self-signature does not verify/);
  });
});

describe("loading a v2 identity", () => {
  async function load(
    document: unknown,
    mlDsa87?: MlDsa87Support,
  ): Promise<SigningIdentityV2> {
    return parseSigningIdentity(
      JSON.parse(JSON.stringify(document)),
      mlDsa87 === undefined ? {} : { mlDsa87 },
    );
  }

  test("a dual identity loads where this runtime signs with ML-DSA-87", async () => {
    expect(await load(dual)).toEqual(dual);
  });

  test("a dual identity is refused for signing where the signing probe fails, as a usage error", async () => {
    for (const runtime of [VERIFIES_ONLY, NEITHER]) {
      const refusal = await load(dual, runtime).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(refusal).toBeInstanceOf(MlDsa87SigningUnavailableError);
      expect(refusal).toBeInstanceOf(UsageError);
      expect((refusal as Error).message).toMatch(
        /Sign with it where ML-DSA-87 signing is available, or make a new signing key here/,
      );
    }
    await expect(
      signingKeyHandleFromIdentity(dual, { mlDsa87: VERIFIES_ONLY }),
    ).rejects.toBeInstanceOf(MlDsa87SigningUnavailableError);
  });

  test("an ECDSA-only identity loads where the runtime does neither", async () => {
    expect(await load(ecdsaOnly, NEITHER)).toEqual(ecdsaOnly);
  });

  test.each([
    ["an unknown top-level member", { ...dual, comment: "added" }],
    [
      "an unknown member in mlDsaPrivateKey",
      { ...dual, mlDsaPrivateKey: { ...dual.mlDsaPrivateKey, ext: true } },
    ],
    [
      "a dual certificate without its ML-DSA-87 private key",
      { ...dual, mlDsaPrivateKey: undefined },
    ],
    [
      "an ML-DSA-87 private key beside an ECDSA-only certificate",
      { ...ecdsaOnly, mlDsaPrivateKey: dual.mlDsaPrivateKey },
    ],
    [
      "an ML-DSA-87 private key beside a v1 certificate",
      {
        ...v1,
        version: SIGNING_IDENTITY_V2_VERSION,
        mlDsaPrivateKey: dual.mlDsaPrivateKey,
      },
    ],
  ])("%s is refused", async (_case, document) => {
    await expect(load(document)).rejects.toThrow();
  });

  test("an ML-DSA-87 private key whose pub is not the certificate's is refused", async () => {
    const other = await generateSigningIdentity(IDENTITY, { format: "v2" });
    await expect(
      load({ ...dual, mlDsaPrivateKey: other.mlDsaPrivateKey }),
    ).rejects.toThrow(
      /ML-DSA-87 private key does not match its certificate's ML-DSA-87 public key/,
    );
  });

  test("an ML-DSA-87 seed that is not the certificate's key is refused", async () => {
    const other = await generateSigningIdentity(IDENTITY, { format: "v2" });
    await expect(
      load({
        ...dual,
        mlDsaPrivateKey: {
          ...dual.mlDsaPrivateKey,
          priv: other.mlDsaPrivateKey?.priv,
        },
      }),
    ).rejects.toThrow(SigningError);
  });

  test("the handle has the ML-DSA-87 key, not extractable, and signs for its certificate", async () => {
    const handle = await signingKeyHandleFromIdentity(await load(dual));
    expect(handle.mlDsaPrivateKey?.algorithm.name).toBe("ML-DSA-87");
    expect(handle.mlDsaPrivateKey?.extractable).toBe(false);
    await expect(assertSigningKeyHandle(handle)).resolves.toBeUndefined();

    const other = await signingKeyHandleFromIdentity(
      await generateSigningIdentity(IDENTITY, { format: "v2" }),
    );
    await expect(
      assertSigningKeyHandle({
        ...handle,
        mlDsaPrivateKey: other.mlDsaPrivateKey,
      }),
    ).rejects.toThrow(/ML-DSA-87 signing key does not match/);
    await expect(
      assertSigningKeyHandle({ ...handle, mlDsaPrivateKey: undefined }),
    ).rejects.toThrow(/has none to sign with/);
    const ecdsaHandle = await signingKeyHandleFromIdentity(ecdsaOnly);
    expect(ecdsaHandle.mlDsaPrivateKey).toBeUndefined();
    await expect(
      assertSigningKeyHandle({
        ...ecdsaHandle,
        mlDsaPrivateKey: handle.mlDsaPrivateKey,
      }),
    ).rejects.toThrow(/its certificate has none/);
  });
});

describe("a v1 identity file through the migration step", () => {
  test("loads at v2 in memory, keeping its v1 certificate and leaving the document as it was", async () => {
    const document = JSON.parse(serializeSigningIdentity(v1)) as object;
    const before = clone(document);
    const loaded = await parseSigningIdentity(document);
    expect(document).toEqual(before);
    expect(loaded).toEqual({ ...v1, version: SIGNING_IDENTITY_V2_VERSION });
    expect(loaded.certificate.version).toBe(SIGNING_CERTIFICATE_VERSION);
    expect(await computeCertificateFingerprint(loaded.certificate)).toBe(
      await computeCertificateFingerprint(v1.certificate),
    );
  });

  test("signs with its v1 certificate, where the runtime does no ML-DSA-87 too", async () => {
    const loaded = await parseSigningIdentity(clone(v1), { mlDsa87: NEITHER });
    const handle = await signingKeyHandleFromIdentity(loaded, {
      mlDsa87: NEITHER,
    });
    expect(handle.certificate).toEqual(v1.certificate);
    expect(handle.mlDsaPrivateKey).toBeUndefined();
    await expect(assertSigningKeyHandle(handle)).resolves.toBeUndefined();
  });

  test("drops a member v1 does not read, as v1 did", async () => {
    const loaded = await parseSigningIdentity({
      ...clone(v1),
      mlDsaPrivateKey: dual.mlDsaPrivateKey,
      comment: "added by hand",
    });
    expect(loaded).toEqual({ ...v1, version: SIGNING_IDENTITY_V2_VERSION });
  });

  test("a v1 file holding a v2 certificate is refused", async () => {
    const document = { ...clone(ecdsaOnly), version: SIGNING_IDENTITY_VERSION };
    await expect(parseSigningIdentity(document)).rejects.toThrow(
      FormatMigrationError,
    );
    await expect(certificateFromIdentityDocument(document)).rejects.toThrow(
      /its certificate is not an alcove-signing-cert\/v1 certificate/,
    );
    const refusal = await parseSigningIdentity(document).catch(
      (caught: unknown) => caught,
    );
    expect(refusal).toBeInstanceOf(FormatMigrationError);
    expect((refusal as FormatMigrationError).reason).toBe(
      "its certificate is not an alcove-signing-cert/v1 certificate",
    );
    expect((refusal as Error).message).toMatch(
      /The file was not changed\. Make a new signing key, which every partner must pin again\.$/,
    );
    expect((refusal as Error).message).not.toMatch(
      /alcove ((identity|signing) )?fingerprint/,
    );
  });

  test("a certificate-only load reads v1 and v2 documents and no other version", async () => {
    expect(await certificateFromIdentityDocument(clone(v1))).toEqual(
      v1.certificate,
    );
    expect(await certificateFromIdentityDocument(clone(dual))).toEqual(
      dual.certificate,
    );
    await expect(
      certificateFromIdentityDocument({
        ...clone(dual),
        version: "alcove-signing-identity/v3",
      }),
    ).rejects.toThrow(/not a signing key file of a recognized format/);
  });
});

// The statement v0.9.0-beta.2's upgrade kept in the key file
// (docs/spec/SIGNED_RECEIPT.md, "The v2 signing identity").
describe("a signing key file holding a succession", async () => {
  const written: unknown = JSON.parse(
    readFileSync(
      new URL(
        "../config/fixtures/shipped/v0.9.0-beta.2/upgraded.signing-key.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const { succession, ...withoutIt } = written as Record<string, unknown>;

  test("as v0.9.0-beta.2 wrote it loads without it, and signs", async () => {
    expect(succession).toBeDefined();
    const loaded = await parseSigningIdentity(clone(written));
    expect(loaded).toEqual(withoutIt);
    expect(serializeSigningIdentity(loaded)).not.toContain("succession");
    const handle = await signingKeyHandleFromIdentity(loaded);
    expect(isDualCertificate(handle.certificate)).toBe(true);
    await expect(assertSigningKeyHandle(handle)).resolves.toBeUndefined();
    expect(await certificateFromIdentityDocument(clone(written))).toEqual(
      withoutIt["certificate"],
    );
  });

  test.each([
    ["an empty object", {}],
    ["a string", "a statement"],
    ["null", null],
    [
      "a statement with its signature cut",
      { ...(succession as object), signature: "A" },
    ],
  ])("%s there is read past", async (_case, value) => {
    const document = { ...withoutIt, succession: value };
    expect(await parseSigningIdentity(clone(document))).toEqual(withoutIt);
    expect(await certificateFromIdentityDocument(clone(document))).toEqual(
      withoutIt["certificate"],
    );
  });

  test("another member beside it is refused", async () => {
    await expect(
      parseSigningIdentity({ ...(written as object), comment: "added" }),
    ).rejects.toThrow();
  });
});

describe("the largest identity file", () => {
  /** A dual identity with a succession, its two identities set to `name`. */
  function largestDocument(name: string): object {
    return {
      ...dual,
      certificate: { ...dual.certificate, identity: name },
      succession: {
        certificate: { ...v1.certificate, identity: name },
        signature: v1.certificate.signature,
      },
    };
  }

  const bytes = (text: string): number => new TextEncoder().encode(text).length;

  test("measures 14,592 bytes less its two identities, and 26,880 with both at the cap escaped", () => {
    const empty = JSON.stringify(largestDocument(""), null, 2) + "\n";
    expect(bytes(empty)).toBe(14_592);
    const escaped =
      JSON.stringify(
        largestDocument("\u0001".repeat(MAX_TEXT_LENGTH)),
        null,
        2,
      ) + "\n";
    expect(bytes(escaped)).toBe(26_880);
  });

  test("a copy re-indented to eight spaces with CRLF line ends stays under the cap", () => {
    const written =
      JSON.stringify(
        largestDocument("\u0001".repeat(MAX_TEXT_LENGTH)),
        null,
        2,
      ) + "\n";
    const reindented = (
      JSON.stringify(
        largestDocument("\u0001".repeat(MAX_TEXT_LENGTH)),
        null,
        8,
      ) + "\n"
    ).replace(/\n/g, "\r\n");
    expect(bytes(reindented) - bytes(written)).toBe(685);
    expect(bytes(reindented)).toBeLessThanOrEqual(
      MAX_SIGNING_IDENTITY_DOCUMENT_BYTES,
    );
  });
});

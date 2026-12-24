import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  SIGNED_RECEIPT_V2_VERSION,
  SIGNED_RECEIPT_VERSION,
  signReceiptBlock,
} from "@alcove/core/records/signedReceipt";
import {
  SIGNING_CERTIFICATE_V2_VERSION,
  SIGNING_CERTIFICATE_VERSION,
  computeCertificateFingerprint,
  generateSigningIdentity,
  isDualCertificate,
  parseSigningIdentity,
  serializeCertificate,
  serializeSigningIdentity,
  signingKeyHandleFromIdentity,
  verifyPartnerSuccession,
} from "@alcove/core/records/signingIdentity";
import {
  assembleExchangeSpec,
  connectionFromLocator,
} from "@alcove/core/config/exchangeFile";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { verifyDualSignedRecord } from "@alcove/core/records/signedReceiptVerification";

import {
  ALREADY_SUCCEEDED_MESSAGE,
  ALREADY_UPGRADED_MESSAGE,
  MAX_SIGNING_IDENTITY_FILE_BYTES,
  RESUME_IDENTITY_FILE_STEP,
  SIGNING_CERTIFICATE_FILE_NAME,
  SIGNING_IDENTITY_FILE_NAME,
  SigningIdentityRefusedError,
  UPGRADE_MISSING_MESSAGE,
  UPGRADE_UNAVAILABLE_MESSAGE,
  createSigningIdentity,
  deleteSigningIdentity,
  fingerprintStart,
  getSigningIdentity,
  hasMlDsa87Key,
  isUpgradable,
  listSigningIdentities,
  loadExpectedSigningIdentityFile,
  loadPartySigningIdentityFile,
  loadSigningIdentityFile,
  replacedFingerprints,
  resumeIdentityFailureMessage,
  signingCertificateFile,
  signingIdentityFailureMessage,
  signingIdentityFileName,
  successorOf,
  upgradeSigningIdentity,
} from "@psi/signingIdentityStore";
import {
  MANAGED_EXCHANGE_DB_NAME,
  SIGNING_IDENTITY_STORE_NAME,
  clearManagedExchanges,
  createManagedExchange,
  deleteManagedExchange,
  getManagedExchange,
  runTransaction,
} from "@psi/managed/managedExchangeStore";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";

import { createFakeIndexedDb } from "../../utils/fakeIndexedDb";

import type {
  DualSignedRecord,
  ReceiptContent,
} from "@alcove/core/records/signedReceipt";
import type { FakeIndexedDb } from "../../utils/fakeIndexedDb";
import type { SigningKeyHandle } from "@alcove/core/records/signingIdentity";

let fake: FakeIndexedDb;

beforeEach(() => {
  fake = createFakeIndexedDb();
  vi.stubGlobal("indexedDB", fake.factory);
  // Clearing the saved exchanges removes a stored value, and Node has no
  // usable localStorage of its own.
  vi.stubGlobal("localStorage", { removeItem: () => {} });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function stored(fingerprint: string): Record<string, unknown> | undefined {
  return fake.stored(
    MANAGED_EXCHANGE_DB_NAME,
    SIGNING_IDENTITY_STORE_NAME,
    fingerprint,
  ) as Record<string, unknown> | undefined;
}

/** The text of an identity file as the command line writes it
 * (`saveSigningIdentity` writes `serializeSigningIdentity`). */
async function commandLineIdentityFile(name: string): Promise<string> {
  return serializeSigningIdentity(await generateSigningIdentity(name));
}

function writeCount(): number {
  return fake.transactions.filter(({ mode }) => mode === "readwrite").length;
}

/** A browser that verifies ML-DSA-87 and cannot sign with it. */
const NO_ML_DSA_87_SIGNING = {
  mlDsa87: {
    verifies: () => Promise.resolve(true),
    signs: () => Promise.resolve(false),
  },
};

/** A receipt the browser identity signs as the initiator and a command-line
 * partner as the responder, verified against both pins. */
async function verifyReceiptSignedBy(
  handle: SigningKeyHandle,
  fingerprint: string,
): Promise<string> {
  const partner = await generateSigningIdentity("State Education Agency");
  const content: ReceiptContent = {
    termsHash: "dGVybXNIYXNo",
    initiatorToResponderPayload: "aTJyUGF5bG9hZA",
    responderToInitiatorPayload: "cjJpUGF5bG9hZA",
    binder: "YmluZGVy",
  };
  const record: DualSignedRecord = {
    version:
      handle.certificate.version === SIGNING_CERTIFICATE_VERSION
        ? SIGNED_RECEIPT_VERSION
        : SIGNED_RECEIPT_V2_VERSION,
    content,
    initiator: await signReceiptBlock(handle, content, "initiator"),
    responder: await signReceiptBlock(
      await signingKeyHandleFromIdentity(partner),
      content,
      "responder",
    ),
  };
  const report = await verifyDualSignedRecord(record, {
    pinnedFingerprints: [
      fingerprint,
      await computeCertificateFingerprint(partner.certificate),
    ],
    expectedIdentities: [
      handle.certificate.identity,
      partner.certificate.identity,
    ],
    expectedTermsHash: content.termsHash,
    recordReceiptBinder: content.binder,
  });
  return report.outcome;
}

async function expectExportRefused(privateKey: CryptoKey): Promise<void> {
  expect(privateKey.extractable).toBe(false);
  for (const format of ["pkcs8", "jwk"] as const)
    await expect(
      crypto.subtle.exportKey(format, privateKey),
    ).rejects.toMatchObject({ name: "InvalidAccessError" });
  const wrapping = await crypto.subtle.generateKey(
    { name: "AES-KW", length: 256 },
    false,
    ["wrapKey"],
  );
  for (const format of ["pkcs8", "jwk"] as const)
    await expect(
      crypto.subtle.wrapKey(format, privateKey, wrapping, "AES-KW"),
    ).rejects.toThrow();
}

describe("loading the command line's identity file", () => {
  test("a loaded file signs a receipt that verifies, and its key refuses export", async () => {
    const file = await commandLineIdentityFile("County Health Dept");
    const fileFingerprint = await computeCertificateFingerprint(
      (await parseSigningIdentity(JSON.parse(file))).certificate,
    );

    const { identity, added } = await loadSigningIdentityFile(file);

    expect(added).toBe(true);
    expect(identity.fingerprint).toBe(fileFingerprint);
    expect(identity.name).toBe("County Health Dept");
    expect(
      await verifyReceiptSignedBy(identity.handle, identity.fingerprint),
    ).toBe("verified");
    await expectExportRefused(identity.handle.privateKey);
    await expectExportRefused(
      stored(identity.fingerprint)?.privateKey as CryptoKey,
    );
  });

  test("a file whose private key is not its certificate's is refused, and nothing is stored", async () => {
    const ours = await generateSigningIdentity("County Health Dept");
    const other = await generateSigningIdentity("County Health Dept");
    const mismatched = serializeSigningIdentity({
      ...ours,
      privateKey: other.privateKey,
    });

    const load = loadSigningIdentityFile(mismatched);
    await expect(load).rejects.toBeInstanceOf(SigningIdentityRefusedError);
    await expect(load).rejects.toThrow(
      "This file's private key is damaged or does not match its " +
        "certificate. Choose the signing key file the key was made with, or " +
        "make a new key.",
    );
    expect(writeCount()).toBe(0);
    expect(await listSigningIdentities()).toEqual([]);
  });

  test("a file whose private key cannot be decoded is refused as damaged or mismatched, and nothing is stored", async () => {
    const ours = await generateSigningIdentity("County Health Dept");
    const damaged = serializeSigningIdentity({
      ...ours,
      privateKey: { ...ours.privateKey, d: "A".repeat(43) },
    });

    const load = loadSigningIdentityFile(damaged);
    await expect(load).rejects.toBeInstanceOf(SigningIdentityRefusedError);
    await expect(load).rejects.toThrow(
      /private key is damaged or does not match its certificate/,
    );
    expect(writeCount()).toBe(0);
    expect(await listSigningIdentities()).toEqual([]);
  });

  test("a file that is not an identity file of this version is refused, naming no part of it", async () => {
    const document = JSON.parse(
      await commandLineIdentityFile("County Health Dept"),
    ) as Record<string, unknown>;
    const cases: Array<[string, RegExp]> = [
      ["{ not json", /is not a signing key file/],
      [JSON.stringify({ version: "alcove-exchange-record/v1" }), /is not a/],
      [
        JSON.stringify({ ...document, version: "alcove-signing-identity/v3" }),
        /different version of Alcove/,
      ],
      [
        JSON.stringify({
          ...document,
          certificate: {
            ...(document.certificate as object),
            identity: "Someone Else",
          },
        }),
        /damaged or was edited/,
      ],
      [
        JSON.stringify({ ...document, privateKey: { kty: "EC" } }),
        /damaged or was edited/,
      ],
      ["x".repeat(MAX_SIGNING_IDENTITY_FILE_BYTES + 1), /too large/],
    ];
    const scalar = (document.privateKey as { d: string }).d;
    for (const [source, message] of cases) {
      const error = await loadSigningIdentityFile(source).then(
        () => undefined,
        (refusal: unknown) => refusal,
      );
      expect(error).toBeInstanceOf(SigningIdentityRefusedError);
      expect((error as Error).message).toMatch(message);
      expect((error as Error).message).not.toContain(scalar);
    }
    expect(writeCount()).toBe(0);
  });

  test("a file with an ML-DSA-87 key loads where the browser signs with ML-DSA-87, both keys stored not extractable", async () => {
    const dual = await generateSigningIdentity("County Health Dept", {
      format: "v2",
    });
    expect(isDualCertificate(dual.certificate)).toBe(true);

    const { identity, added } = await loadSigningIdentityFile(
      serializeSigningIdentity(dual),
    );

    expect(added).toBe(true);
    expect(identity.handle.certificate).toEqual(dual.certificate);
    expect(hasMlDsa87Key(identity)).toBe(true);
    const entry = stored(identity.fingerprint)!;
    await expectExportRefused(entry["privateKey"] as CryptoKey);
    await expectExportRefused(entry["mlDsaPrivateKey"] as CryptoKey);
    const reread = await getSigningIdentity(identity.fingerprint);
    expect(reread?.handle.mlDsaPrivateKey?.algorithm.name).toBe("ML-DSA-87");
    expect(
      await verifyReceiptSignedBy(reread!.handle, identity.fingerprint),
    ).toBe("verified");
  });

  test("a file with an ML-DSA-87 key is refused before its keys are imported where the browser cannot sign with ML-DSA-87, and nothing is stored", async () => {
    const dual = await generateSigningIdentity("County Health Dept", {
      format: "v2",
    });
    const importKey = vi.spyOn(crypto.subtle, "importKey");
    try {
      const load = loadSigningIdentityFile(
        serializeSigningIdentity(dual),
        NO_ML_DSA_87_SIGNING,
      );
      await expect(load).rejects.toBeInstanceOf(SigningIdentityRefusedError);
      await expect(load).rejects.toThrow(
        "This signing key file has an ML-DSA-87 key, and this browser " +
          "cannot sign with ML-DSA-87. Load the file in a browser that can, " +
          "such as Chromium, or sign with it from the command line app.",
      );
      await expect(load).rejects.not.toThrow(/make a new (signing )?key/i);
      const privateImports = importKey.mock.calls.filter(
        ([, key]) => typeof key === "object" && ("d" in key || "priv" in key),
      );
      expect(importKey).toHaveBeenCalled();
      expect(privateImports).toEqual([]);
    } finally {
      importKey.mockRestore();
    }
    expect(writeCount()).toBe(0);
    expect(await listSigningIdentities()).toEqual([]);
  });

  test("an ECDSA-only v2 file and a v1 file load", async () => {
    const ecdsaOnly = await generateSigningIdentity("County Health Dept", {
      format: "v2",
      mlDsa87: {
        verifies: () => Promise.resolve(true),
        signs: () => Promise.resolve(false),
      },
    });
    const { identity } = await loadSigningIdentityFile(
      serializeSigningIdentity(ecdsaOnly),
    );
    expect(identity.handle.certificate).toEqual(ecdsaOnly.certificate);
    expect(identity.fingerprint).toBe(
      await computeCertificateFingerprint(ecdsaOnly.certificate),
    );
    const reread = await getSigningIdentity(identity.fingerprint);
    expect(reread?.handle.certificate).toEqual(ecdsaOnly.certificate);
    expect(
      await verifyReceiptSignedBy(reread!.handle, identity.fingerprint),
    ).toBe("verified");

    const v1 = await generateSigningIdentity("State Education Agency", {
      format: "v1",
    });
    const loaded = await loadSigningIdentityFile(serializeSigningIdentity(v1));
    expect(loaded.identity.handle.certificate).toEqual(v1.certificate);
  });

  test("an identity whose name the terms cannot state is refused", async () => {
    const file = await commandLineIdentityFile("County\u202eHealth");
    await expect(loadSigningIdentityFile(file)).rejects.toThrow(
      /name cannot be used in an exchange/,
    );
    expect(writeCount()).toBe(0);
  });

  test("loading an identity already held stores it once and replaces a damaged copy", async () => {
    const file = await commandLineIdentityFile("County Health Dept");
    const first = await loadSigningIdentityFile(file);
    const again = await loadSigningIdentityFile(file);
    expect(again.added).toBe(false);
    expect(again.identity.fingerprint).toBe(first.identity.fingerprint);
    expect(await listSigningIdentities()).toHaveLength(1);

    const damage = stored(first.identity.fingerprint)!;
    damage.privateKey = (
      await crypto.subtle.generateKey(
        { name: "ECDSA", namedCurve: "P-256" },
        false,
        ["sign", "verify"],
      )
    ).privateKey;
    await expect(
      getSigningIdentity(first.identity.fingerprint),
    ).rejects.toThrow(/does not match its certificate's public key/);
    await loadSigningIdentityFile(file);
    await expect(
      getSigningIdentity(first.identity.fingerprint),
    ).resolves.toMatchObject({ fingerprint: first.identity.fingerprint });
  });
});

describe("loading the identity file a resumed invitation signs with", () => {
  test("the file for that fingerprint is stored as a load stores it", async () => {
    const file = await commandLineIdentityFile("County Health Dept");
    const fingerprint = await computeCertificateFingerprint(
      (await parseSigningIdentity(JSON.parse(file))).certificate,
    );

    const loaded = await loadExpectedSigningIdentityFile(file, fingerprint);

    expect(loaded.kind).toBe("loaded");
    if (loaded.kind === "loaded") {
      expect(loaded.added).toBe(true);
      expect(loaded.identity.fingerprint).toBe(fingerprint);
      await expectExportRefused(loaded.identity.handle.privateKey);
    }
    await expect(getSigningIdentity(fingerprint)).resolves.toMatchObject({
      fingerprint,
    });
  });

  test("another identity's file stores nothing", async () => {
    const expected = await generateSigningIdentity("County Health Dept");
    const file = await commandLineIdentityFile("County Health Dept");

    await expect(
      loadExpectedSigningIdentityFile(
        file,
        await computeCertificateFingerprint(expected.certificate),
      ),
    ).resolves.toEqual({ kind: "other-identity" });
    expect(writeCount()).toBe(0);
  });

  test("another identity's file whose name the terms cannot state is another identity's, not a name refusal", async () => {
    const expected = await generateSigningIdentity("County Health Dept");
    const file = await commandLineIdentityFile("County\u202eHealth");

    await expect(
      loadExpectedSigningIdentityFile(
        file,
        await computeCertificateFingerprint(expected.certificate),
      ),
    ).resolves.toEqual({ kind: "other-identity" });
    expect(writeCount()).toBe(0);
  });

  test("the expected identity's file whose name the terms cannot state is refused, and nothing is stored", async () => {
    const file = await commandLineIdentityFile("County\u202eHealth");
    const fingerprint = await computeCertificateFingerprint(
      (await parseSigningIdentity(JSON.parse(file))).certificate,
    );

    await expect(
      loadExpectedSigningIdentityFile(file, fingerprint),
    ).rejects.toThrow(/name cannot be used in an exchange/);
    expect(writeCount()).toBe(0);
  });

  test("a file whose private key is not its certificate's is refused as a load refuses it, and nothing is stored", async () => {
    const ours = await generateSigningIdentity("County Health Dept");
    const other = await generateSigningIdentity("County Health Dept");

    await expect(
      loadExpectedSigningIdentityFile(
        serializeSigningIdentity({ ...ours, privateKey: other.privateKey }),
        await computeCertificateFingerprint(ours.certificate),
      ),
    ).rejects.toThrow(/does not match its certificate/);
    expect(writeCount()).toBe(0);
  });
});

describe("loading the identity file a party signs with", () => {
  test("the file for that party is stored as a load stores it", async () => {
    const file = await commandLineIdentityFile("County Health Dept");

    const loaded = await loadPartySigningIdentityFile(
      file,
      "County Health Dept",
    );

    expect(loaded.kind).toBe("loaded");
    if (loaded.kind === "loaded") {
      expect(loaded.added).toBe(true);
      expect(loaded.identity.name).toBe("County Health Dept");
      await expectExportRefused(loaded.identity.handle.privateKey);
      await expect(
        getSigningIdentity(loaded.identity.fingerprint),
      ).resolves.toMatchObject({ fingerprint: loaded.identity.fingerprint });
    }
  });

  test("another party's file names that party and stores nothing", async () => {
    const file = await commandLineIdentityFile("Riverbend Clinic");

    await expect(
      loadPartySigningIdentityFile(file, "County Health Dept"),
    ).resolves.toEqual({ kind: "other-party", name: "Riverbend Clinic" });
    expect(writeCount()).toBe(0);
    expect(await listSigningIdentities()).toEqual([]);
  });
});

describe("what a refused identity file says", () => {
  async function refusals(): Promise<Array<Error>> {
    const document = JSON.parse(
      await commandLineIdentityFile("County Health Dept"),
    ) as Record<string, unknown>;
    const sources = [
      "{ not json",
      JSON.stringify({ ...document, version: "alcove-signing-identity/v3" }),
      serializeSigningIdentity(
        await generateSigningIdentity("County Health Dept", { format: "v2" }),
      ),
      JSON.stringify({ ...document, privateKey: { kty: "EC" } }),
      JSON.stringify({
        ...document,
        privateKey: {
          ...(document.privateKey as object),
          d: "A".repeat(43),
        },
      }),
      await commandLineIdentityFile("County\u202eHealth"),
      "x".repeat(MAX_SIGNING_IDENTITY_FILE_BYTES + 1),
    ];
    const errors: Array<Error> = [];
    for (const source of sources) {
      const error = await loadSigningIdentityFile(
        source,
        NO_ML_DSA_87_SIGNING,
      ).then(
        () => undefined,
        (refusal: unknown) => refusal,
      );
      expect(error).toBeInstanceOf(SigningIdentityRefusedError);
      errors.push(error as Error);
    }
    return errors;
  }

  test("on the resume screen, each refusal's first sentence is followed by loading the invitation's file, never by making a new identity", async () => {
    const errors = await refusals();
    expect(errors).toHaveLength(7);
    for (const error of errors) {
      const message = resumeIdentityFailureMessage(error);
      expect(message.endsWith(` ${RESUME_IDENTITY_FILE_STEP}`)).toBe(true);
      expect(message.toLowerCase()).not.toContain("make a new key");
      expect(message.startsWith(error.message.split(". ")[0])).toBe(true);
    }
    expect(RESUME_IDENTITY_FILE_STEP).toBe(
      "Load this invitation's signing key file, or discard the invitation.",
    );
  });

  test("on the signing card, each refusal keeps its own text", async () => {
    for (const error of await refusals())
      expect(signingIdentityFailureMessage(error)).toBe(error.message);
  });

  test("a failure that is not a refusal says the same on both screens", () => {
    const error = new Error("quota exceeded");
    expect(resumeIdentityFailureMessage(error)).toBe(
      signingIdentityFailureMessage(error),
    );
  });
});

describe("an identity's certificate file", () => {
  test("is the certificate as the command line exports it, with no private key", async () => {
    const { identity, file } =
      await createSigningIdentity("County Health Dept");
    file.discard();

    const saved = signingCertificateFile(identity);

    expect(saved.fileName).toBe("alcove-certificate-County-Health-Dept.json");
    expect(saved.contents).toBe(
      serializeCertificate(identity.handle.certificate),
    );
    expect(saved.contents).not.toContain("privateKey");
  });

  test("is named for the command line's export where the name reduces to nothing", async () => {
    const { identity, file } = await createSigningIdentity("保健所");
    file.discard();
    expect(signingCertificateFile(identity).fileName).toBe(
      SIGNING_CERTIFICATE_FILE_NAME,
    );
  });
});

describe("making a new identity", () => {
  test.each([
    ["County Health Dept", "alcove-signing-identity-County-Health-Dept.json"],
    ["Département 7 / Nord", "alcove-signing-identity-D-partement-7-Nord.json"],
    ["保健所", SIGNING_IDENTITY_FILE_NAME],
  ])("offers the file for %j as %s", (name, fileName) => {
    expect(signingIdentityFileName(name)).toBe(fileName);
  });

  test("stores the key not extractable and offers the command line's file with the same fingerprint", async () => {
    const { identity, file } = await createSigningIdentity(
      "  County Health Dept ",
    );

    expect(identity.name).toBe("County Health Dept");
    await expectExportRefused(identity.handle.privateKey);
    await expectExportRefused(
      stored(identity.fingerprint)?.privateKey as CryptoKey,
    );
    expect(file.fileName).toBe(
      "alcove-signing-identity-County-Health-Dept.json",
    );

    const written = await parseSigningIdentity(JSON.parse(file.contents()));
    expect(await computeCertificateFingerprint(written.certificate)).toBe(
      identity.fingerprint,
    );
    expect(written.certificate).toEqual(identity.handle.certificate);
    expect(
      await verifyReceiptSignedBy(
        await signingKeyHandleFromIdentity(written),
        identity.fingerprint,
      ),
    ).toBe("verified");
  });

  test("the file's text is gone once the offer is discarded, and the store never held it", async () => {
    const { identity, file } =
      await createSigningIdentity("County Health Dept");
    const written = JSON.parse(file.contents()) as {
      privateKey: { d: string };
      mlDsaPrivateKey: { priv: string };
    };
    file.discard();
    expect(() => file.contents()).toThrow(/discarded/);
    expect(Object.keys(stored(identity.fingerprint)!).sort()).toEqual([
      "certificate",
      "mlDsaPrivateKey",
      "privateKey",
    ]);
    const certificate = JSON.stringify(
      stored(identity.fingerprint)?.certificate,
    );
    expect(certificate).not.toContain(written.privateKey.d);
    expect(certificate).not.toContain(written.mlDsaPrivateKey.priv);
  });

  test("is dual where the browser signs with ML-DSA-87, and ECDSA-only where it cannot", async () => {
    const dual = await createSigningIdentity("County Health Dept");
    expect(dual.identity.handle.certificate.version).toBe(
      SIGNING_CERTIFICATE_V2_VERSION,
    );
    expect(hasMlDsa87Key(dual.identity)).toBe(true);
    await expectExportRefused(dual.identity.handle.mlDsaPrivateKey!);
    expect(
      await verifyReceiptSignedBy(
        dual.identity.handle,
        dual.identity.fingerprint,
      ),
    ).toBe("verified");

    const ecdsaOnly = await createSigningIdentity(
      "State Education Agency",
      NO_ML_DSA_87_SIGNING,
    );
    expect(ecdsaOnly.identity.handle.certificate.version).toBe(
      SIGNING_CERTIFICATE_V2_VERSION,
    );
    expect(hasMlDsa87Key(ecdsaOnly.identity)).toBe(false);
    expect(ecdsaOnly.identity.handle.mlDsaPrivateKey).toBeUndefined();
    expect(Object.keys(stored(ecdsaOnly.identity.fingerprint)!).sort()).toEqual(
      ["certificate", "privateKey"],
    );
    const file = JSON.parse(ecdsaOnly.file.contents()) as Record<
      string,
      unknown
    >;
    expect(file["version"]).toBe("alcove-signing-identity/v2");
    expect(file["mlDsaPrivateKey"]).toBeUndefined();
    expect(
      await verifyReceiptSignedBy(
        ecdsaOnly.identity.handle,
        ecdsaOnly.identity.fingerprint,
      ),
    ).toBe("verified");
  });

  test("an empty name or one the terms cannot state is refused, and nothing is stored", async () => {
    await expect(createSigningIdentity("   ")).rejects.toThrow(
      "Enter a name for the signing key.",
    );
    await expect(createSigningIdentity("County\u0007Health")).rejects.toThrow(
      "This name cannot be used: it holds a control or text-direction " +
        "character. Enter a different name.",
    );
    expect(fake.transactions).toHaveLength(0);
  });
});

describe("the stored identity across a reload of the store", () => {
  test("reads back as the identity made, its handle checked, and signs", async () => {
    const { identity } = await createSigningIdentity("County Health Dept");

    vi.resetModules();
    const reloaded = await import("@psi/signingIdentityStore");
    const read = await reloaded.getSigningIdentity(identity.fingerprint);
    expect(read?.fingerprint).toBe(identity.fingerprint);
    expect(read?.name).toBe("County Health Dept");
    expect(
      await verifyReceiptSignedBy(read!.handle, identity.fingerprint),
    ).toBe("verified");
    await expectExportRefused(read!.handle.privateKey);
  });

  test("an identity not held reads as none", async () => {
    await expect(getSigningIdentity("absent")).resolves.toBeUndefined();
  });

  test("a stored key that does not sign for its certificate is refused, and listed as unusable", async () => {
    const { identity } = await createSigningIdentity("County Health Dept");
    const other = await createSigningIdentity("County Health Dept");
    stored(identity.fingerprint)!.privateKey = other.identity.handle.privateKey;

    await expect(getSigningIdentity(identity.fingerprint)).rejects.toThrow(
      /does not match its certificate's public key/,
    );
    const listing = await listSigningIdentities();
    expect(listing).toContainEqual({
      kind: "unusable",
      storedUnder: identity.fingerprint,
    });
    expect(listing).toContainEqual({
      kind: "usable",
      identity: expect.objectContaining({
        fingerprint: other.identity.fingerprint,
      }) as unknown,
    });
  });

  test("an extractable stored key, a stored value that is not a key, and an entry under another fingerprint are refused", async () => {
    const { identity } = await createSigningIdentity("County Health Dept");
    const entry = stored(identity.fingerprint)!;
    const original = entry.privateKey;

    entry.privateKey = (
      await crypto.subtle.generateKey(
        { name: "ECDSA", namedCurve: "P-256" },
        true,
        ["sign", "verify"],
      )
    ).privateKey;
    await expect(getSigningIdentity(identity.fingerprint)).rejects.toThrow(
      /must not be extractable/,
    );

    entry.privateKey = "not a key";
    await expect(getSigningIdentity(identity.fingerprint)).rejects.toThrow(
      /not a private key/,
    );

    entry.privateKey = original;
    const second = await createSigningIdentity("State Education Agency");
    Object.assign(stored(second.identity.fingerprint)!, entry);
    await expect(
      getSigningIdentity(second.identity.fingerprint),
    ).rejects.toThrow(/not the one it is stored under/);
  });
});

describe("the list", () => {
  test("lists each identity's name and fingerprint by name, and deletes one", async () => {
    const health = await createSigningIdentity("County Health Dept");
    const education = await createSigningIdentity("Agency of Education");

    const listing = await listSigningIdentities();
    expect(
      listing.map((entry) =>
        entry.kind === "usable"
          ? [entry.identity.name, entry.identity.fingerprint]
          : entry,
      ),
    ).toEqual([
      ["Agency of Education", education.identity.fingerprint],
      ["County Health Dept", health.identity.fingerprint],
    ]);

    await deleteSigningIdentity(education.identity.fingerprint);
    expect(stored(education.identity.fingerprint)).toBeUndefined();
    expect(await listSigningIdentities()).toHaveLength(1);
    await deleteSigningIdentity(education.identity.fingerprint);
  });

  test("deleting or clearing saved exchanges leaves every identity", async () => {
    const { identity } = await createSigningIdentity("County Health Dept");
    const record = await createManagedExchange({
      label: "",
      exchangeFile: assembleExchangeSpec({
        connection: connectionFromLocator({
          channel: "webrtc",
          host: "signaling.example.org",
        }),
        linkageTerms: getDefaultLinkageTerms("County Health Dept"),
      }),
      side: "inviter",
    });
    await deleteManagedExchange(record.id);
    await clearManagedExchanges();
    expect(stored(identity.fingerprint)).toBeDefined();
  });
});

/** Store a v1 identity as a build that made only v1 identities stored one:
 * its certificate and its P-256 key, not extractable. */
async function storeV1Entry(name: string): Promise<string> {
  const v1 = await generateSigningIdentity(name, { format: "v1" });
  const handle = await signingKeyHandleFromIdentity(v1);
  const fingerprint = await computeCertificateFingerprint(v1.certificate);
  await runTransaction(
    SIGNING_IDENTITY_STORE_NAME,
    "readwrite",
    ({ store }) => {
      store(SIGNING_IDENTITY_STORE_NAME).put(
        { certificate: v1.certificate, privateKey: handle.privateKey },
        fingerprint,
      );
      return () => undefined;
    },
  );
  return fingerprint;
}

/** A saved exchange that signs with the browser identity `fingerprint` and
 * pins `partner`. */
async function signingExchange(
  fingerprint: string,
  partner: string,
): Promise<string> {
  const created = await createManagedExchange({
    label: "",
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms: getDefaultLinkageTerms("County Health Dept"),
      signing: { mode: "certificate", partnerFingerprint: partner },
    }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
    signingIdentity: { kind: "browser", fingerprint },
  });
  return created.id;
}

const PARTNER_PIN = `${"P".repeat(42)}A`;

describe("a v1 identity stored by an earlier build", () => {
  test("is listed as usable and signs a v1 certificate's receipt", async () => {
    const fingerprint = await storeV1Entry("County Health Dept");

    vi.resetModules();
    const reloaded = await import("@psi/signingIdentityStore");
    const [entry] = await reloaded.listSigningIdentities();
    expect(entry.kind).toBe("usable");
    const identity = await reloaded.getSigningIdentity(fingerprint);
    expect(identity?.handle.certificate.version).toBe(
      SIGNING_CERTIFICATE_VERSION,
    );
    expect(identity?.handle.mlDsaPrivateKey).toBeUndefined();
    expect(reloaded.hasMlDsa87Key(identity!)).toBe(false);
    expect(await verifyReceiptSignedBy(identity!.handle, fingerprint)).toBe(
      "verified",
    );
  });
});

describe("upgrading an identity", () => {
  test("stores a dual successor that its predecessor vouches for, moves the saved exchanges that signed with the predecessor, and keeps the predecessor", async () => {
    const predecessor = await storeV1Entry("County Health Dept");
    const other = await createSigningIdentity(
      "County Health Dept",
      NO_ML_DSA_87_SIGNING,
    );
    const moving = [
      await signingExchange(predecessor, PARTNER_PIN),
      await signingExchange(predecessor, PARTNER_PIN),
    ];
    const staying = await signingExchange(
      other.identity.fingerprint,
      PARTNER_PIN,
    );

    const { identity, file, movedExchanges } =
      await upgradeSigningIdentity(predecessor);

    expect(identity.name).toBe("County Health Dept");
    expect(identity.fingerprint).not.toBe(predecessor);
    expect(hasMlDsa87Key(identity)).toBe(true);
    expect(movedExchanges).toBe(2);
    for (const id of moving) {
      const record = await getManagedExchange(id);
      expect(record?.signingIdentity).toEqual({
        kind: "browser",
        fingerprint: identity.fingerprint,
      });
      expect(record?.exchangeFile.signing).toEqual({
        mode: "certificate",
        partnerFingerprint: PARTNER_PIN,
      });
    }
    expect((await getManagedExchange(staying))?.signingIdentity).toEqual({
      kind: "browser",
      fingerprint: other.identity.fingerprint,
    });
    expect((await getSigningIdentity(predecessor))?.fingerprint).toBe(
      predecessor,
    );

    vi.resetModules();
    const reloaded = await import("@psi/signingIdentityStore");
    const read = await reloaded.getSigningIdentity(identity.fingerprint);
    const succession = read!.handle.succession!;
    expect(await computeCertificateFingerprint(succession.certificate)).toBe(
      predecessor,
    );
    expect(
      await verifyPartnerSuccession({
        statement: succession,
        presented: read!.handle.certificate,
        pinnedFingerprint: predecessor,
        partnerAgreedIdentity: "County Health Dept",
      }),
    ).toEqual({
      verified: true,
      predecessor,
      successor: identity.fingerprint,
      successorSelfSignature: "verified",
    });
    expect(
      await verifyReceiptSignedBy(read!.handle, identity.fingerprint),
    ).toBe("verified");

    const written = await parseSigningIdentity(JSON.parse(file.contents()));
    expect(written.succession).toEqual(succession);
    expect(written.certificate).toEqual(identity.handle.certificate);
    expect(file.fileName).toBe(
      "alcove-signing-identity-County-Health-Dept.json",
    );
  });

  test("an ECDSA-only identity upgrades too", async () => {
    const { identity: ecdsaOnly } = await createSigningIdentity(
      "County Health Dept",
      NO_ML_DSA_87_SIGNING,
    );
    const { identity } = await upgradeSigningIdentity(ecdsaOnly.fingerprint);
    expect(hasMlDsa87Key(identity)).toBe(true);
    expect(
      await computeCertificateFingerprint(
        identity.handle.succession!.certificate,
      ),
    ).toBe(ecdsaOnly.fingerprint);
  });

  test("is refused where the browser cannot sign with ML-DSA-87, naming where it can, and nothing is written", async () => {
    const predecessor = await storeV1Entry("County Health Dept");
    const writes = writeCount();

    const upgrade = upgradeSigningIdentity(predecessor, NO_ML_DSA_87_SIGNING);

    await expect(upgrade).rejects.toBeInstanceOf(SigningIdentityRefusedError);
    await expect(upgrade).rejects.toThrow(UPGRADE_UNAVAILABLE_MESSAGE);
    expect(UPGRADE_UNAVAILABLE_MESSAGE).toBe(
      "This browser cannot make an ML-DSA-87 key, so it cannot upgrade this " +
        "key. The key keeps signing with P-256 here. If you kept its " +
        "file, you can upgrade it in a browser that can, such as Chromium.",
    );
    expect(writeCount()).toBe(writes);
    expect(await listSigningIdentities()).toHaveLength(1);
  });

  test("is refused for an identity that already has an ML-DSA-87 key", async () => {
    const { identity } = await createSigningIdentity("County Health Dept");
    await expect(upgradeSigningIdentity(identity.fingerprint)).rejects.toThrow(
      ALREADY_UPGRADED_MESSAGE,
    );
    expect(await listSigningIdentities()).toHaveLength(1);
  });

  test("is refused for an identity a stored identity already succeeds, with nothing stored, and the identity is no longer upgradable", async () => {
    const predecessor = await storeV1Entry("County Health Dept");
    const { identity: successor } = await upgradeSigningIdentity(predecessor);
    const writes = writeCount();

    const second = upgradeSigningIdentity(predecessor);

    await expect(second).rejects.toBeInstanceOf(SigningIdentityRefusedError);
    await expect(second).rejects.toThrow(
      "This key has already been upgraded. The upgraded key has the " +
        "same name and is in the list.",
    );
    expect(ALREADY_SUCCEEDED_MESSAGE).toBe(
      "This key has already been upgraded. The upgraded key has the " +
        "same name and is in the list.",
    );
    expect(writeCount()).toBe(writes);
    const listing = await listSigningIdentities();
    expect(listing).toHaveLength(2);
    const old = listing.find(
      (entry) =>
        entry.kind === "usable" && entry.identity.fingerprint === predecessor,
    );
    expect(old?.kind === "usable" && isUpgradable(old.identity, listing)).toBe(
      false,
    );
    expect(successor.predecessorFingerprint).toBe(predecessor);
  });

  test("finds the successor of a replaced identity while the successor is held, and none once it is deleted", async () => {
    const predecessor = await storeV1Entry("County Health Dept");
    const { identity: successor } = await upgradeSigningIdentity(predecessor);
    await createSigningIdentity("State Lab");

    const held = await listSigningIdentities();
    const usable = held.flatMap((entry) =>
      entry.kind === "usable" ? [entry.identity] : [],
    );
    const old = usable.find((identity) => identity.fingerprint === predecessor);
    const other = usable.find((identity) => identity.name === "State Lab");
    expect(successorOf(old!, held)?.fingerprint).toBe(successor.fingerprint);
    expect(successorOf(successor, held)).toBeUndefined();
    expect(successorOf(other!, held)).toBeUndefined();
    expect(replacedFingerprints(held)).toEqual(new Set([predecessor]));

    await deleteSigningIdentity(successor.fingerprint);
    const remaining = await listSigningIdentities();
    expect(successorOf(old!, remaining)).toBeUndefined();
    expect(replacedFingerprints(remaining)).toEqual(new Set());
    expect(isUpgradable(old!, remaining)).toBe(true);
  });

  test("names an identity by the first eight characters of its fingerprint", () => {
    expect(fingerprintStart("abcdefghijklmnop")).toBe("abcdefgh");
  });

  test("is refused for a fingerprint that is not stored", async () => {
    const upgrade = upgradeSigningIdentity("N".repeat(43));

    await expect(upgrade).rejects.toBeInstanceOf(SigningIdentityRefusedError);
    await expect(upgrade).rejects.toThrow(
      "This key is no longer saved in this browser, so there is nothing " +
        "to upgrade.",
    );
    expect(UPGRADE_MISSING_MESSAGE).toBe(
      "This key is no longer saved in this browser, so there is nothing " +
        "to upgrade.",
    );
    expect(await listSigningIdentities()).toHaveLength(0);
  });

  test("a stored succession statement that fails its checks makes the entry unusable", async () => {
    const predecessor = await storeV1Entry("County Health Dept");
    const { identity } = await upgradeSigningIdentity(predecessor);
    const entry = stored(identity.fingerprint)!;
    const succession = entry["succession"] as { signature: string };
    entry["succession"] = { ...succession, signature: "A".repeat(86) };

    await expect(getSigningIdentity(identity.fingerprint)).rejects.toThrow(
      /succession statement fails check 5/,
    );
    const listing = await listSigningIdentities();
    expect(listing).toContainEqual({
      kind: "unusable",
      storedUnder: identity.fingerprint,
      predecessorFingerprint: predecessor,
    });
    expect(replacedFingerprints(listing)).toEqual(new Set([predecessor]));

    entry["succession"] = { certificate: {}, signature: "A".repeat(86) };
    expect(await listSigningIdentities()).toContainEqual({
      kind: "unusable",
      storedUnder: identity.fingerprint,
    });
  });

  test("the upgraded identity's file, at the longest name the terms state, is within the identity file cap and loads elsewhere", async () => {
    const name = "é".repeat(1024);
    const predecessor = await storeV1Entry(name);
    const { file } = await upgradeSigningIdentity(predecessor);
    const contents = file.contents();
    expect(new TextEncoder().encode(contents).byteLength).toBeLessThan(
      MAX_SIGNING_IDENTITY_FILE_BYTES,
    );

    vi.stubGlobal("indexedDB", createFakeIndexedDb().factory);
    const { identity } = await loadSigningIdentityFile(contents);
    expect(identity.handle.succession).toBeDefined();
  });
});

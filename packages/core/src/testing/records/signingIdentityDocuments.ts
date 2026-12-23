// The signing-identity documents a certificate-only load is held to, each with
// the party name that load must report for it. One set behind the `./testing`
// subpath, so the two loaders that answer whose certificate is in a file --
// the CLI's `loadSigningCertificate`, which the run itself reads through, and
// the console's `readBoundIdentity`, which tells an operator whether the run
// would refuse the identity they are about to sign with -- cannot drift: a
// name the console reports that the run then refuses is what this set catches.
// The set holds the documents and the expected answer only; each leg writes
// the file and drives its own loader.

import {
  SIGNING_IDENTITY_VERSION,
  generateSigningIdentity,
  isDualCertificate,
  serializeSigningIdentity,
} from "../../records/signingIdentity.ts";

/**
 * @internal
 *
 * One document, keyed so a case added here fails both legs to compile.
 */
export type CertificateOnlyLoadCaseId =
  | "wellFormed"
  | "privateKeyNotAKey"
  | "absent"
  | "notJson"
  | "unrecognizedVersion"
  | "certificateMissing"
  | "certificateTampered"
  | "dual"
  | "ecdsaOnly"
  | "dualKeyStripped"
  | "dualSignatureTampered"
  | "v2CertificateUnknownMember"
  | "v1HoldingV2Certificate";

/**
 * @internal
 *
 * What one document holds, and the name a certificate-only load owes it.
 */
export interface CertificateOnlyLoadCase {
  /** The file's content, or null to leave no file at the path. */
  readonly document: string | null;
  /** The party name the load reports, or null where it reports none. */
  readonly bound: string | null;
  /** Why this document answers that, in one line. */
  readonly because: string;
}

/**
 * @internal
 *
 * The party name every document below that names one is bound to.
 */
export const CERTIFICATE_ONLY_LOAD_IDENTITY = "Agency A, County Registrar";

/**
 * @internal
 *
 * The name a certificate-only load reports for a document, with a refusal read
 * as no name: the question the console asks of the identity file, put to either
 * app's loader by its own leg.
 *
 * The two loaders report "no name" differently -- the CLI rejects with a
 * UsageError where the console resolves undefined -- and that difference is not
 * the parity, so folding a refusal into no name leaves the legs comparing the
 * one thing they must agree on. Each app's own suite pins the exit shape it
 * owes its own callers.
 */
export async function boundIdentityOf(
  load: () => Promise<string | undefined>,
): Promise<string | undefined> {
  try {
    return await load();
  } catch {
    return undefined;
  }
}

/**
 * @internal
 *
 * The documents, built around a freshly generated identity so each leg drives
 * real certificates rather than stand-ins. Asynchronous because generating and
 * self-signing one reaches `crypto.subtle`.
 */
export async function certificateOnlyLoadCases(): Promise<
  Record<CertificateOnlyLoadCaseId, CertificateOnlyLoadCase>
> {
  const identity = await generateSigningIdentity(
    CERTIFICATE_ONLY_LOAD_IDENTITY,
    { format: "v1" },
  );
  const dual = await generateSigningIdentity(CERTIFICATE_ONLY_LOAD_IDENTITY, {
    format: "v2",
  });
  const ecdsaOnly = await generateSigningIdentity(
    CERTIFICATE_ONLY_LOAD_IDENTITY,
    {
      format: "v2",
      mlDsa87: { verifies: async () => true, signs: async () => false },
    },
  );
  if (!isDualCertificate(dual.certificate))
    throw new Error("this runtime made no dual certificate to test with");
  const { mlDsaSignature, ...dualKeyStripped } = dual.certificate;
  const signatureCharacter = mlDsaSignature.startsWith("A") ? "B" : "A";
  return {
    dual: {
      document: serializeSigningIdentity(dual),
      bound: CERTIFICATE_ONLY_LOAD_IDENTITY,
      because: "the document is a v2 identity file with a dual certificate",
    },
    ecdsaOnly: {
      document: serializeSigningIdentity(ecdsaOnly),
      bound: CERTIFICATE_ONLY_LOAD_IDENTITY,
      because:
        "the document is a v2 identity file with an ECDSA-only certificate",
    },
    dualKeyStripped: {
      document: JSON.stringify({ ...dual, certificate: dualKeyStripped }),
      bound: null,
      because:
        "a v2 certificate with an ML-DSA-87 key and no ML-DSA-87 signature " +
        "is neither dual nor ECDSA-only",
    },
    dualSignatureTampered: {
      document: JSON.stringify({
        ...dual,
        certificate: {
          ...dual.certificate,
          mlDsaSignature: signatureCharacter + mlDsaSignature.slice(1),
        },
      }),
      bound: null,
      because: "the certificate's ML-DSA-87 self-signature does not verify",
    },
    v2CertificateUnknownMember: {
      document: JSON.stringify({
        ...ecdsaOnly,
        certificate: { ...ecdsaOnly.certificate, comment: "added" },
      }),
      bound: null,
      because: "a v2 certificate admits no member outside its list",
    },
    v1HoldingV2Certificate: {
      document: JSON.stringify({
        ...ecdsaOnly,
        version: SIGNING_IDENTITY_VERSION,
      }),
      bound: null,
      because: "a v1 identity file holds a v1 certificate",
    },
    wellFormed: {
      document: serializeSigningIdentity(identity),
      bound: CERTIFICATE_ONLY_LOAD_IDENTITY,
      because: "the document is an identity file of the recognized format",
    },
    privateKeyNotAKey: {
      document: JSON.stringify({ ...identity, privateKey: "not a key at all" }),
      bound: CERTIFICATE_ONLY_LOAD_IDENTITY,
      because:
        "a certificate-only load neither imports the private key beside the " +
        "certificate nor checks it against one",
    },
    absent: {
      document: null,
      bound: null,
      because: "there is no file to read a name from",
    },
    notJson: {
      document: "LEAKME1234 not json",
      bound: null,
      because: "the file does not parse",
    },
    unrecognizedVersion: {
      document: JSON.stringify({
        ...identity,
        version: `${SIGNING_IDENTITY_VERSION}-unrecognized`,
      }),
      bound: null,
      because:
        "a document of an unrecognized format is not mined for a certificate",
    },
    certificateMissing: {
      document: JSON.stringify({
        version: SIGNING_IDENTITY_VERSION,
        privateKey: identity.privateKey,
      }),
      bound: null,
      because: "there is no certificate to take a name from",
    },
    certificateTampered: {
      document: JSON.stringify({
        ...identity,
        certificate: { ...identity.certificate, identity: "Someone Else" },
      }),
      bound: null,
      because:
        "the certificate's self-signature no longer ties that name to the key",
    },
  };
}

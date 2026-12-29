/**
 * This browser's signing identities: each a v1, an ECDSA-only v2, or a dual
 * v2 signing certificate and the private keys that sign for it, the ECDSA
 * P-256 key and, beside a dual certificate, the ML-DSA-87 key, kept in
 * {@link SIGNING_IDENTITY_STORE_NAME} under the certificate's fingerprint. Each
 * private key is held not extractable, and IndexedDB keeps a `CryptoKey` by structured clone
 * with that flag, so it signs from this browser profile and cannot be read out
 * of it. An identity is made here, or loaded from the command line's
 * identity file; one made here is offered as that file once. Spec: docs/spec/CREDENTIAL_STORAGE.md, Browser signing
 * identities.
 */

import { ZodError } from "zod";

import {
  MAX_SIGNING_IDENTITY_DOCUMENT_BYTES,
  READABLE_SIGNING_IDENTITY_VERSIONS,
  SIGNING_IDENTITY_VERSION,
  assertSigningKeyHandle,
  certificateFromIdentityDocument,
  computeCertificateFingerprint,
  generateSigningIdentity,
  isDualCertificate,
  parseCertificate,
  parseSigningIdentity,
  serializeSigningIdentity,
  signingKeyHandleFromIdentity,
} from "@alcove/signing/signingIdentity";
import { RUNTIME_ML_DSA_87_SUPPORT } from "@alcove/signing/mlDsa87";
import { parseSensitiveJson } from "@alcove/document-schema/sensitiveFile";
import { reasonTermsCannotStateIdentity } from "@alcove/linkage-terms/linkageTermsSchema";

import {
  SIGNING_IDENTITY_STORE_NAME,
  requestPersistentStorage,
  runTransaction,
} from "./managed/managedExchangeStore";
import { exchangeLabelFileFragment } from "./parkedResults";

import type {
  SigningCertificate,
  SigningIdentity,
  SigningKeyHandle,
} from "@alcove/signing/signingIdentity";
import type { MlDsa87Support } from "@alcove/signing/mlDsa87";

/** A signing identity held in this browser, its key checked against its
 * certificate. */
export interface BrowserSigningIdentity {
  /** The certificate's fingerprint: the value a partner pins, and the key the
   * identity is stored under. */
  fingerprint: string;
  /** The party name the certificate states. */
  name: string;
  /** What `@alcove/signing` signs with. */
  handle: SigningKeyHandle;
}

/** One entry of {@link listSigningIdentities}. */
export type SigningIdentityListing =
  | { kind: "usable"; identity: BrowserSigningIdentity }
  /** A stored entry this build cannot sign with, listed so it can be
   * deleted: `storedUnder` is its key. */
  | { kind: "unusable"; storedUnder: string };

/**
 * The command line's identity file for an identity made in this browser,
 * offered for writing once. Its text holds the private key, so the page
 * discards it once the operator is done with it or makes or loads another
 * identity.
 */
export interface SigningIdentityFileOffer {
  /** The file name the download suggests. */
  readonly fileName: string;
  /** The file's text.
   * @throws {Error} once {@link discard} has run. */
  contents: () => string;
  /** Drop the text, so nothing in the page holds the private key. */
  discard: () => void;
}

/** What {@link createSigningIdentity} returns. */
export interface NewSigningIdentity {
  identity: BrowserSigningIdentity;
  file: SigningIdentityFileOffer;
}

/** What this browser does with ML-DSA-87: the page's probes unless a caller
 * states otherwise. */
export interface MlDsa87Options {
  mlDsa87?: MlDsa87Support;
}

const FINGERPRINT_START_LENGTH = 8;

/** The first characters of a fingerprint, as every identity choice and mark
 * names an identity. */
export function fingerprintStart(fingerprint: string): string {
  return fingerprint.slice(0, FINGERPRINT_START_LENGTH);
}

/** What {@link loadSigningIdentityFile} returns. */
export interface LoadedSigningIdentity {
  identity: BrowserSigningIdentity;
  /** False where this browser already held the identity. */
  added: boolean;
}

/**
 * A name or identity file this browser will not take. Its message is shown
 * to the operator and states no part of the file.
 */
export class SigningIdentityRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SigningIdentityRefusedError";
  }
}

/** The command line's own example name for an identity file, offered for a
 * name that reduces to no file-name fragment. */
export const SIGNING_IDENTITY_FILE_NAME = "alcove-signing-identity.json";

/** The file name a new identity's file is offered under:
 * `alcove-signing-identity-<name>.json`, the name reduced by
 * {@link exchangeLabelFileFragment}, or {@link SIGNING_IDENTITY_FILE_NAME}
 * where it reduces to nothing. */
export function signingIdentityFileName(name: string): string {
  const fragment = exchangeLabelFileFragment(name);
  return fragment === ""
    ? SIGNING_IDENTITY_FILE_NAME
    : `alcove-signing-identity-${fragment}.json`;
}

/**
 * The largest identity file read: `@alcove/signing`'s cap, above the largest
 * file any version wrote, a dual identity with a succession statement included.
 */
export const MAX_SIGNING_IDENTITY_FILE_BYTES =
  MAX_SIGNING_IDENTITY_DOCUMENT_BYTES;

const IDENTITY_FILE_LABEL = "signing key file";

const IDENTITY_VERSION_FAMILY = SIGNING_IDENTITY_VERSION.slice(
  0,
  SIGNING_IDENTITY_VERSION.lastIndexOf("/") + 1,
);

/** The refusal of a stored entry: shown beside it in the list. */
export const UNUSABLE_STORED_IDENTITY_MESSAGE =
  "This signing key cannot be used. Delete it, then load it again from " +
  "its file or make a new one.";

/** The refusal of an identity file over {@link MAX_SIGNING_IDENTITY_FILE_BYTES}. */
export const OVERSIZE_IDENTITY_FILE_MESSAGE =
  "This file is too large to be a signing key file.";

const REFUSALS = {
  emptyName: "Enter a name for the signing key.",
  oversize: OVERSIZE_IDENTITY_FILE_MESSAGE,
  notJson:
    "This file is not a signing key file. Choose the signing key " +
    "file Alcove wrote.",
  otherVersion:
    "This signing key file was written by a different version of " +
    "Alcove, which this page cannot read. Make a new key, or load a " +
    "file this version wrote.",
  malformed:
    "This signing key file is damaged or was edited, so it cannot be " +
    "used. Choose the file as Alcove wrote it, or make a new key.",
  dual:
    "This signing key file has an ML-DSA-87 key, and this browser " +
    "cannot sign with ML-DSA-87. Load the file in a browser that can, such " +
    "as Chromium, or sign with it from the command line app.",
  unusableKey:
    "This file's private key is damaged or does not match its " +
    "certificate. Choose the signing key file the key was made with, or make " +
    "a new key.",
} as const;

/** What a make or load that failed says: its refusal, or that nothing was
 * saved where the browser could not store it. */
export function signingIdentityFailureMessage(error: unknown): string {
  return error instanceof SigningIdentityRefusedError
    ? error.message
    : "This browser could not save the key. Nothing was saved; try again.";
}

/** What a resumed invitation's identity file refused says to do next: a new
 * identity cannot sign that invitation. */
export const RESUME_IDENTITY_FILE_STEP =
  "Load this invitation's signing key file, or discard the invitation.";

/** {@link signingIdentityFailureMessage} for the identity file a resumed
 * invitation needs: a refusal's first sentence, then
 * {@link RESUME_IDENTITY_FILE_STEP}. */
export function resumeIdentityFailureMessage(error: unknown): string {
  if (!(error instanceof SigningIdentityRefusedError))
    return signingIdentityFailureMessage(error);
  const firstSentenceEnd = error.message.indexOf(". ");
  const firstSentence =
    firstSentenceEnd === -1
      ? error.message
      : error.message.slice(0, firstSentenceEnd + 1);
  return `${firstSentence} ${RESUME_IDENTITY_FILE_STEP}`;
}

/** The refusal of a name the terms cannot state, or `undefined` for one they
 * can. */
function nameRefusal(name: string): string | undefined {
  if (name === "") return REFUSALS.emptyName;
  const reason = reasonTermsCannotStateIdentity(name);
  return reason === undefined
    ? undefined
    : `This name cannot be used: ${reason}. Enter a different name.`;
}

/** Store a checked identity under its fingerprint, replacing any entry stored
 * there, which can only be the same identity or a damaged copy of it.
 * Resolves whether nothing was stored there before. */
async function storeIdentity(
  identity: BrowserSigningIdentity,
): Promise<boolean> {
  void requestPersistentStorage();
  return await runTransaction(
    SIGNING_IDENTITY_STORE_NAME,
    "readwrite",
    ({ store, readEach }) => {
      const identities = store(SIGNING_IDENTITY_STORE_NAME);
      let added = false;
      readEach([identities.get(identity.fingerprint)], ([existing]) => {
        added = existing === undefined;
        identities.put(storedEntry(identity.handle), identity.fingerprint);
      });
      return () => added;
    },
  );
}

/** The stored entry of a handle: its certificate and its private keys. */
function storedEntry(handle: SigningKeyHandle): Record<string, unknown> {
  return {
    certificate: handle.certificate,
    privateKey: handle.privateKey,
    ...(handle.mlDsaPrivateKey !== undefined && {
      mlDsaPrivateKey: handle.mlDsaPrivateKey,
    }),
  };
}

/** A checked identity from a handle whose keys must sign for its
 * certificate. */
async function checkedIdentity(
  handle: SigningKeyHandle,
  options: MlDsa87Options = {},
): Promise<BrowserSigningIdentity> {
  await assertSigningKeyHandle(handle, options);
  return {
    fingerprint: await computeCertificateFingerprint(handle.certificate),
    name: handle.certificate.identity,
    handle,
  };
}

/** The offer of `document` as the command line's identity file. */
function identityFileOffer(
  name: string,
  offered: SigningIdentity,
): SigningIdentityFileOffer {
  let document: SigningIdentity | undefined = offered;
  return {
    fileName: signingIdentityFileName(name),
    contents: () => {
      if (document === undefined)
        throw new Error("the signing key file was discarded");
      return serializeSigningIdentity(document);
    },
    discard: () => {
      document = undefined;
    },
  };
}

/**
 * Make a new identity named `name` (trimmed), store it with its private keys
 * not extractable, and offer its command-line identity file. It is dual where
 * this browser signs with ML-DSA-87, and ECDSA-only elsewhere. The keys are
 * generated extractable for that file alone: the stored keys are imported
 * from it not extractable, and the offer holds the only readable copy.
 *
 * @throws {SigningIdentityRefusedError} where the name is empty or one the
 *   terms cannot state.
 */
export async function createSigningIdentity(
  name: string,
  options: MlDsa87Options = {},
): Promise<NewSigningIdentity> {
  const trimmed = name.trim();
  const refusal = nameRefusal(trimmed);
  if (refusal !== undefined) throw new SigningIdentityRefusedError(refusal);
  const document = await generateSigningIdentity(trimmed, {
    ...options,
    format: "v2",
  });
  const identity = await checkedIdentity(
    await signingKeyHandleFromIdentity(document, options),
    options,
  );
  await storeIdentity(identity);
  return { identity, file: identityFileOffer(identity.name, document) };
}

/** The identity document in `source`, or the refusal of a file that is not
 * one this build reads, or a dual one where this browser cannot sign with
 * ML-DSA-87. */
async function readIdentityFile(
  source: string,
  options: MlDsa87Options = {},
): Promise<SigningIdentity> {
  if (
    new TextEncoder().encode(source).byteLength >
    MAX_SIGNING_IDENTITY_FILE_BYTES
  )
    throw new SigningIdentityRefusedError(REFUSALS.oversize);
  let document: unknown;
  try {
    document = parseSensitiveJson(source, IDENTITY_FILE_LABEL);
  } catch {
    throw new SigningIdentityRefusedError(REFUSALS.notJson);
  }
  const version =
    document !== null && typeof document === "object"
      ? (document as Record<string, unknown>)["version"]
      : undefined;
  const readable =
    typeof version === "string" &&
    READABLE_SIGNING_IDENTITY_VERSIONS.includes(version);
  if (
    typeof version === "string" &&
    !readable &&
    version.startsWith(IDENTITY_VERSION_FAMILY)
  )
    throw new SigningIdentityRefusedError(REFUSALS.otherVersion);
  if (!readable) throw new SigningIdentityRefusedError(REFUSALS.notJson);
  let certificate: SigningCertificate;
  try {
    certificate = await certificateFromIdentityDocument(document, options);
  } catch {
    throw new SigningIdentityRefusedError(REFUSALS.malformed);
  }
  if (
    isDualCertificate(certificate) &&
    !(await (options.mlDsa87 ?? RUNTIME_ML_DSA_87_SUPPORT).signs())
  )
    throw new SigningIdentityRefusedError(REFUSALS.dual);
  try {
    return await parseSigningIdentity(document, options);
  } catch (error) {
    throw new SigningIdentityRefusedError(
      error instanceof ZodError ? REFUSALS.malformed : REFUSALS.unusableKey,
    );
  }
}

/** Refuse a document whose name the terms cannot state. */
function refuseUnusableName(document: SigningIdentity): void {
  if (nameRefusal(document.certificate.identity) !== undefined)
    throw new SigningIdentityRefusedError(
      "This key's name cannot be used in an exchange. Make a new " +
        "key instead.",
    );
}

/** The identity document in `source`, refused as
 * {@link loadSigningIdentityFile} refuses it. */
async function readLoadableIdentityFile(
  source: string,
  options: MlDsa87Options = {},
): Promise<SigningIdentity> {
  const document = await readIdentityFile(source, options);
  refuseUnusableName(document);
  return document;
}

/** Store the identity a read file holds, its keys imported not extractable
 * and checked against its certificate. */
async function storeLoadedIdentity(
  document: SigningIdentity,
  options: MlDsa87Options = {},
): Promise<LoadedSigningIdentity> {
  const identity = await checkedIdentity(
    await signingKeyHandleFromIdentity(document, options),
    options,
  );
  return { identity, added: await storeIdentity(identity) };
}

/**
 * Load the command line's identity file from its text and store the identity
 * with its private keys imported not extractable. A file whose private key is
 * not its certificate's is refused, as is one whose name the terms cannot
 * state, and a dual one where this browser cannot sign with ML-DSA-87, before
 * either private key in it is imported. Loading an identity already held
 * replaces its stored entry.
 *
 * @throws {SigningIdentityRefusedError}
 */
export async function loadSigningIdentityFile(
  source: string,
  options: MlDsa87Options = {},
): Promise<LoadedSigningIdentity> {
  return await storeLoadedIdentity(
    await readLoadableIdentityFile(source, options),
    options,
  );
}

/** What {@link loadExpectedSigningIdentityFile} returns. */
export type ExpectedSigningIdentityLoad =
  | ({ kind: "loaded" } & LoadedSigningIdentity)
  /** The file holds another identity, and nothing was stored. */
  | { kind: "other-identity" };

/**
 * Load the identity file for the identity whose certificate fingerprint is
 * `fingerprint`, refused and stored as {@link loadSigningIdentityFile} refuses
 * and stores it. A file holding any other identity stores nothing.
 *
 * @throws {SigningIdentityRefusedError}
 */
export async function loadExpectedSigningIdentityFile(
  source: string,
  fingerprint: string,
): Promise<ExpectedSigningIdentityLoad> {
  const document = await readIdentityFile(source);
  if (
    (await computeCertificateFingerprint(document.certificate)) !== fingerprint
  )
    return { kind: "other-identity" };
  refuseUnusableName(document);
  return { kind: "loaded", ...(await storeLoadedIdentity(document)) };
}

/** What {@link loadPartySigningIdentityFile} returns. */
export type PartySigningIdentityLoad =
  | ({ kind: "loaded" } & LoadedSigningIdentity)
  /** The file's identity signs as `name`, another party, and nothing was
   * stored. */
  | { kind: "other-party"; name: string };

/**
 * Load the identity file for an identity whose certificate names `partyName`,
 * refused and stored as {@link loadSigningIdentityFile} refuses and stores it.
 * A file whose identity signs as any other party stores nothing.
 *
 * @throws {SigningIdentityRefusedError}
 */
export async function loadPartySigningIdentityFile(
  source: string,
  partyName: string,
): Promise<PartySigningIdentityLoad> {
  const document = await readLoadableIdentityFile(source);
  if (document.certificate.identity !== partyName)
    return { kind: "other-party", name: document.certificate.identity };
  return { kind: "loaded", ...(await storeLoadedIdentity(document)) };
}

/** A stored key, refused where it is not a private `CryptoKey` held not
 * extractable. */
function storedPrivateKey(key: unknown, label: string): CryptoKey {
  if (!(key instanceof CryptoKey) || key.type !== "private")
    throw new Error(`the stored ${label} is not a private key`);
  if (key.extractable)
    throw new Error(`the stored ${label} must not be extractable`);
  return key;
}

/**
 * The identity a stored entry holds, checked: each private key it holds is
 * not extractable, its certificate parses and self-verifies, its fingerprint
 * is the key it is stored under, and {@link assertSigningKeyHandle} holds for
 * its keys. An entry without an ML-DSA-87 key, as a v1 identity's is, is read
 * as it is, and the `succession` a v0.9.0-beta.2 entry can hold is ignored.
 *
 * @throws {Error} where any of those fails.
 */
async function storedIdentity(
  storedUnder: string,
  raw: unknown,
): Promise<BrowserSigningIdentity> {
  const { certificate, privateKey, mlDsaPrivateKey } = (raw ?? {}) as Record<
    string,
    unknown
  >;
  const parsed = await parseCertificate(certificate);
  const identity = await checkedIdentity({
    certificate: parsed,
    privateKey: storedPrivateKey(privateKey, "signing key"),
    ...(mlDsaPrivateKey !== undefined && {
      mlDsaPrivateKey: storedPrivateKey(
        mlDsaPrivateKey,
        "ML-DSA-87 signing key",
      ),
    }),
  });
  if (identity.fingerprint !== storedUnder)
    throw new Error(
      "the stored certificate's fingerprint is not the one it is stored under",
    );
  return identity;
}

/**
 * The identity stored under `fingerprint`, checked as
 * {@link listSigningIdentities} checks each, or `undefined` where none is.
 *
 * @throws {Error} where the stored entry fails its check.
 */
export async function getSigningIdentity(
  fingerprint: string,
): Promise<BrowserSigningIdentity | undefined> {
  const raw = await runTransaction(
    SIGNING_IDENTITY_STORE_NAME,
    "readonly",
    ({ store }) => {
      const read = store(SIGNING_IDENTITY_STORE_NAME).get(fingerprint);
      return (): unknown => read.result;
    },
  );
  if (raw === undefined) return undefined;
  return await storedIdentity(fingerprint, raw);
}

/**
 * Every identity this browser holds, sorted by name, each checked: its key
 * is not extractable and signs for its certificate. An entry that fails is
 * listed as unusable, by the key it is stored under, so it can be deleted.
 */
export async function listSigningIdentities(): Promise<
  Array<SigningIdentityListing>
> {
  const { keys, values } = await runTransaction(
    SIGNING_IDENTITY_STORE_NAME,
    "readonly",
    ({ store }) => {
      const identities = store(SIGNING_IDENTITY_STORE_NAME);
      const keyRead = identities.getAllKeys();
      const valueRead = identities.getAll();
      return () => ({
        keys: keyRead.result.map(String),
        values: valueRead.result as Array<unknown>,
      });
    },
  );
  const listings = await Promise.all(
    keys.map(async (storedUnder, index): Promise<SigningIdentityListing> => {
      try {
        return {
          kind: "usable",
          identity: await storedIdentity(storedUnder, values[index]),
        };
      } catch {
        return { kind: "unusable", storedUnder };
      }
    }),
  );
  return listings.sort((a, b) => {
    const aName = a.kind === "usable" ? a.identity.name : "";
    const bName = b.kind === "usable" ? b.identity.name : "";
    const aKey = a.kind === "usable" ? a.identity.fingerprint : a.storedUnder;
    const bKey = b.kind === "usable" ? b.identity.fingerprint : b.storedUnder;
    return aName.localeCompare(bName) || aKey.localeCompare(bKey);
  });
}

/** The fingerprints of the identities this browser can sign with: the usable
 * entries {@link listSigningIdentities} lists. */
export async function heldSigningIdentityFingerprints(): Promise<
  ReadonlySet<string>
> {
  return new Set(
    (await listSigningIdentities()).flatMap((entry) =>
      entry.kind === "usable" ? [entry.identity.fingerprint] : [],
    ),
  );
}

/** Delete the identity stored under `storedUnder`. Idempotent. */
export async function deleteSigningIdentity(
  storedUnder: string,
): Promise<void> {
  await runTransaction(
    SIGNING_IDENTITY_STORE_NAME,
    "readwrite",
    ({ store }) => {
      store(SIGNING_IDENTITY_STORE_NAME).delete(storedUnder);
      return () => undefined;
    },
  );
}

/**
 * This browser's signing identities: each a v1 or an ECDSA-only v2 signing
 * certificate and the ECDSA P-256 private key that signs for it, kept in
 * {@link SIGNING_IDENTITY_STORE_NAME} under the certificate's fingerprint.
 * The private key is held not extractable, and IndexedDB keeps a `CryptoKey`
 * by structured clone with that flag, so it signs from this browser profile
 * and cannot be read out of it. An identity is made here or loaded from the
 * command line's identity file; one made here is offered as that file once,
 * at creation. Spec: docs/spec/CREDENTIAL_STORAGE.md, Browser signing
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
  parseSensitiveJson,
  parseSigningIdentity,
  reasonTermsCannotStateIdentity,
  serializeCertificate,
  serializeSigningIdentity,
  signingKeyHandleFromIdentity,
} from "@alcove/core";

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
} from "@alcove/core";

/** A signing identity held in this browser, its key checked against its
 * certificate. */
export interface BrowserSigningIdentity {
  /** The certificate's fingerprint: the value a partner pins, and the key the
   * identity is stored under. */
  fingerprint: string;
  /** The party name the certificate states. */
  name: string;
  /** What core signs with. */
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
 * The largest identity file read: core's cap, above the largest file any
 * version writes, so a dual identity file reaches its own refusal rather than
 * the size one.
 */
export const MAX_SIGNING_IDENTITY_FILE_BYTES =
  MAX_SIGNING_IDENTITY_DOCUMENT_BYTES;

const IDENTITY_FILE_LABEL = "signing identity file";

const IDENTITY_VERSION_FAMILY = SIGNING_IDENTITY_VERSION.slice(
  0,
  SIGNING_IDENTITY_VERSION.lastIndexOf("/") + 1,
);

/** The refusal of a stored entry: shown beside it in the list. */
export const UNUSABLE_STORED_IDENTITY_MESSAGE =
  "This identity's saved key cannot be used. Delete it, then load it again " +
  "from its file or make a new identity.";

/** The refusal of an identity file over {@link MAX_SIGNING_IDENTITY_FILE_BYTES}. */
export const OVERSIZE_IDENTITY_FILE_MESSAGE =
  "This file is too large to be a signing identity file.";

const REFUSALS = {
  emptyName: "Enter a name for the identity.",
  oversize: OVERSIZE_IDENTITY_FILE_MESSAGE,
  notJson:
    "This file is not a signing identity file. Choose the signing identity " +
    "file Alcove wrote.",
  otherVersion:
    "This signing identity file was written by a different version of " +
    "Alcove, which this page cannot read. Make a new identity, or load a " +
    "file this version wrote.",
  malformed:
    "This signing identity file is damaged or was edited, so it cannot be " +
    "used. Choose the file as Alcove wrote it, or make a new identity.",
  dual:
    "This signing identity file has an ML-DSA-87 key, which this page " +
    "cannot hold yet. Sign with it from the command line or the console, " +
    "or make a new identity here.",
  unusableKey:
    "This file's private key is damaged or does not match its " +
    "certificate. Choose the identity file the key was made with, or make " +
    "a new identity.",
} as const;

/** What a make or load that failed says: its refusal, or that nothing was
 * saved where the browser could not store it. */
export function signingIdentityFailureMessage(error: unknown): string {
  return error instanceof SigningIdentityRefusedError
    ? error.message
    : "This browser could not save the identity. Nothing was saved; try again.";
}

/** What a resumed invitation's identity file refused says to do next: a new
 * identity cannot sign that invitation. */
export const RESUME_IDENTITY_FILE_STEP =
  "Load this invitation's identity file, or discard the invitation.";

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
        identities.put(
          {
            certificate: identity.handle.certificate,
            privateKey: identity.handle.privateKey,
          },
          identity.fingerprint,
        );
      });
      return () => added;
    },
  );
}

/** A checked identity from a certificate and the key that signs for it. */
async function checkedIdentity(
  certificate: SigningCertificate,
  privateKey: CryptoKey,
): Promise<BrowserSigningIdentity> {
  const handle: SigningKeyHandle = { certificate, privateKey };
  await assertSigningKeyHandle(handle);
  return {
    fingerprint: await computeCertificateFingerprint(certificate),
    name: certificate.identity,
    handle,
  };
}

/**
 * Make a new identity named `name` (trimmed), store it with its private key
 * not extractable, and offer its command-line identity file. The key is
 * generated extractable for that file alone: the stored key is imported from
 * it not extractable, and the offer holds the only readable copy.
 *
 * @throws {SigningIdentityRefusedError} where the name is empty or one the
 *   terms cannot state.
 */
export async function createSigningIdentity(
  name: string,
): Promise<NewSigningIdentity> {
  const trimmed = name.trim();
  const refusal = nameRefusal(trimmed);
  if (refusal !== undefined) throw new SigningIdentityRefusedError(refusal);
  let document: SigningIdentity | undefined = await generateSigningIdentity(
    trimmed,
    { format: "v1" },
  );
  const handle = await signingKeyHandleFromIdentity(document);
  const identity = await checkedIdentity(
    document.certificate,
    handle.privateKey,
  );
  await storeIdentity(identity);
  return {
    identity,
    file: {
      fileName: signingIdentityFileName(identity.name),
      contents: () => {
        if (document === undefined)
          throw new Error("the identity file was discarded");
        return serializeSigningIdentity(document);
      },
      discard: () => {
        document = undefined;
      },
    },
  };
}

/** The identity document in `source`, or the refusal of a file that is not
 * one this build reads. */
async function readIdentityFile(source: string): Promise<SigningIdentity> {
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
    certificate = await certificateFromIdentityDocument(document);
  } catch {
    throw new SigningIdentityRefusedError(REFUSALS.malformed);
  }
  if (isDualCertificate(certificate))
    throw new SigningIdentityRefusedError(REFUSALS.dual);
  try {
    return await parseSigningIdentity(document);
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
      "This identity's name cannot be used in an exchange. Make a new " +
        "identity instead.",
    );
}

/** The identity document in `source`, refused as
 * {@link loadSigningIdentityFile} refuses it. */
async function readLoadableIdentityFile(
  source: string,
): Promise<SigningIdentity> {
  const document = await readIdentityFile(source);
  refuseUnusableName(document);
  return document;
}

/** Store the identity a read file holds, its key imported not extractable
 * and checked against its certificate. */
async function storeLoadedIdentity(
  document: SigningIdentity,
): Promise<LoadedSigningIdentity> {
  const handle = await signingKeyHandleFromIdentity(document);
  const identity = await checkedIdentity(
    document.certificate,
    handle.privateKey,
  );
  return { identity, added: await storeIdentity(identity) };
}

/**
 * Load the command line's identity file from its text and store the identity
 * with its private key imported not extractable. A file whose private key is
 * not its certificate's is refused, as is one whose name the terms cannot
 * state. Loading an identity already held replaces its stored entry.
 *
 * @throws {SigningIdentityRefusedError}
 */
export async function loadSigningIdentityFile(
  source: string,
): Promise<LoadedSigningIdentity> {
  return await storeLoadedIdentity(await readLoadableIdentityFile(source));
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

/** The certificate file of an identity, which holds no private key: what a
 * partner or the Verify page reads as this party's exported certificate. */
export interface SigningCertificateFile {
  /** The file name the download suggests. */
  fileName: string;
  /** The file's text, the certificate as the command line's
   * `--export-certificate` writes it. */
  contents: string;
}

/** The command line's own name for an exported certificate, offered for a
 * name that reduces to no file-name fragment. */
export const SIGNING_CERTIFICATE_FILE_NAME = "alcove-certificate.json";

/** The certificate file of `identity`, named
 * `alcove-certificate-<name>.json` as {@link signingIdentityFileName} reduces
 * the name, or {@link SIGNING_CERTIFICATE_FILE_NAME}. */
export function signingCertificateFile(
  identity: BrowserSigningIdentity,
): SigningCertificateFile {
  const fragment = exchangeLabelFileFragment(identity.name);
  return {
    fileName:
      fragment === ""
        ? SIGNING_CERTIFICATE_FILE_NAME
        : `alcove-certificate-${fragment}.json`,
    contents: serializeCertificate(identity.handle.certificate),
  };
}

/**
 * The identity a stored entry holds, checked: its private key is a P-256
 * signing key that is not extractable, its certificate parses and
 * self-verifies, its fingerprint is the key it is stored under, and
 * {@link assertSigningKeyHandle} holds for the pair.
 *
 * @throws {Error} where any of those fails.
 */
async function storedIdentity(
  storedUnder: string,
  raw: unknown,
): Promise<BrowserSigningIdentity> {
  const { certificate, privateKey } = (raw ?? {}) as Record<string, unknown>;
  if (!(privateKey instanceof CryptoKey) || privateKey.type !== "private")
    throw new Error("the stored signing key is not a private key");
  if (privateKey.extractable)
    throw new Error("the stored signing key must not be extractable");
  const identity = await checkedIdentity(
    await parseCertificate(certificate),
    privateKey,
  );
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

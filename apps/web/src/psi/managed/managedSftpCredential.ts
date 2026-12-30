/**
 * What a saved SFTP exchange signs in to its server with where this browser
 * remembers it: the person's own private key, their password, or the key an
 * earlier build made in this browser. It is kept beside the record in
 * {@link MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME} under the record's `id`, never
 * in the record, so no backup or export holds it. It is removed with the
 * exchange, and by an import that changes the host, port, user name or relay
 * (`replaceManagedExchangeFromImport`). A private key is a `CryptoKey` that is
 * not extractable; a password is plain text. Spec:
 * docs/spec/CREDENTIAL_STORAGE.md, A saved exchange's SFTP sign-in.
 */

import { BrowserSshSignInKeyUnusableError } from "../transport/browserSsh/browserSshErrors";

import {
  MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME,
  MANAGED_EXCHANGE_STORE_NAME,
  getManagedExchange,
  requestPersistentStorage,
  runTransaction,
} from "./managedExchangeStore";
import {
  managedSftpRunTarget,
  safeParseManagedExchangeRecord,
  sameSftpAccountAndRelay,
  storedRecordAheadOfThisBuild,
} from "./managedExchangeRecord";

import type {
  BrowserSshCredential,
  PersonSshCredential,
} from "../transport/browserSsh/browserSshClient";
import type { KeyFileKind } from "../transport/browserSsh/keyFileKeyPair";
import type { ManagedExchangeRecord } from "./managedExchangeRecord";
import type { ManagedStoredCopy } from "./managedPairRecognition";

/** A remembered sign-in, as its stored value was read. */
export type ManagedSftpCredential =
  | { method: "browser-key"; privateKey: CryptoKey; publicKey: CryptoKey }
  | {
      method: "key-file";
      kind: KeyFileKind;
      privateKey: CryptoKey;
      /** The SSH wire-format public-key blob. */
      publicKeyBlob: Uint8Array<ArrayBuffer>;
      /** An RSA key's second import, which signs as rsa-sha2-256. */
      rsaSha256Key?: CryptoKey;
    }
  | { method: "password"; password: string };

/**
 * What this browser remembers for an exchange: a sign-in, none, or a value no
 * run can use. Where the stored record itself cannot run over SFTP here, why:
 * none is stored, a later build wrote it, it does not parse, it does not run
 * over SFTP, or it names another host, port, user name or relay than the record
 * read for.
 */
export type ManagedSftpCredentialRead =
  | { kind: "held"; credential: ManagedSftpCredential }
  | { kind: "none" }
  | { kind: "unusable" }
  | ManagedSftpRecordRefusal;

/** Why a stored record has no SFTP run to sign in for. */
export interface ManagedSftpRecordRefusal {
  kind:
    | "not-stored"
    | "later-version"
    | "unreadable"
    | "not-sftp"
    | "account-changed";
}

function recordRefusal(
  raw: unknown,
  record: ManagedExchangeRecord,
): ManagedSftpRecordRefusal | undefined {
  if (raw === undefined) return { kind: "not-stored" };
  const parsed = safeParseManagedExchangeRecord(raw);
  if (!parsed.success)
    return {
      kind: storedRecordAheadOfThisBuild(raw) ? "later-version" : "unreadable",
    };
  if (managedSftpRunTarget(parsed.data) === undefined)
    return { kind: "not-sftp" };
  return sameSftpAccountAndRelay(parsed.data, record)
    ? undefined
    : { kind: "account-changed" };
}

function isPrivateKey(value: unknown): value is CryptoKey {
  return (
    value instanceof CryptoKey && value.type === "private" && !value.extractable
  );
}

/** The sign-in a stored value holds, or undefined where it holds none a run
 * can use. The value an earlier build stored for its own key names no
 * `method`. */
function credentialOf(raw: unknown): ManagedSftpCredential | undefined {
  const { method, password, kind, privateKey, publicKey } = (raw ??
    {}) as Record<string, unknown>;
  const { publicKeyBlob, rsaSha256Key } = (raw ?? {}) as Record<
    string,
    unknown
  >;
  if (method === "password")
    return typeof password === "string" && password !== ""
      ? { method, password }
      : undefined;
  if (!isPrivateKey(privateKey)) return undefined;
  if (method === "key-file") {
    if (!(publicKeyBlob instanceof Uint8Array)) return undefined;
    const held = {
      method,
      kind: kind as KeyFileKind,
      privateKey,
      publicKeyBlob: new Uint8Array(publicKeyBlob),
    } as const;
    if (kind !== "rsa") return held;
    return isPrivateKey(rsaSha256Key) ? { ...held, rsaSha256Key } : undefined;
  }
  return method === undefined &&
    publicKey instanceof CryptoKey &&
    publicKey.type === "public"
    ? { method: "browser-key", privateKey, publicKey }
    : undefined;
}

/** What this browser remembers for `record`'s exchange to sign in with. */
export async function readManagedSftpCredential(
  record: ManagedExchangeRecord,
): Promise<ManagedSftpCredentialRead> {
  return await runTransaction(
    [MANAGED_EXCHANGE_STORE_NAME, MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME],
    "readonly",
    ({ store }) => {
      const stored = store(MANAGED_EXCHANGE_STORE_NAME).get(record.id);
      const kept = store(MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME).get(record.id);
      return (): ManagedSftpCredentialRead => {
        const refusal = recordRefusal(stored.result, record);
        if (refusal !== undefined) return refusal;
        const raw: unknown = kept.result;
        if (raw === undefined) return { kind: "none" };
        const credential = credentialOf(raw);
        return credential === undefined
          ? { kind: "unusable" }
          : { kind: "held", credential };
      };
    },
  );
}

/**
 * Remember `given` for `record`'s exchange, in place of what was remembered
 * before. Only the key's parts are stored, never its file or passphrase.
 * Returns why nothing was stored where the stored record has no SFTP run or
 * names another host, port, user name or relay than `record`.
 */
export async function rememberManagedSftpCredential(
  record: ManagedExchangeRecord,
  given: PersonSshCredential,
): Promise<ManagedSftpRecordRefusal | undefined> {
  const value: ManagedSftpCredential =
    given.key === undefined
      ? { method: "password", password: given.password }
      : {
          method: "key-file",
          kind: given.key.kind,
          privateKey: given.key.privateKey,
          // A copy: storing a view would store the whole buffer behind it.
          publicKeyBlob: new Uint8Array(given.key.publicKeyBlob),
          ...(given.key.rsaSha256Key !== undefined && {
            rsaSha256Key: given.key.rsaSha256Key,
          }),
        };
  void requestPersistentStorage();
  return await runTransaction(
    [MANAGED_EXCHANGE_STORE_NAME, MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME],
    "readwrite",
    ({ store, readEach }) => {
      let refusal: ManagedSftpRecordRefusal | undefined;
      readEach(
        [store(MANAGED_EXCHANGE_STORE_NAME).get(record.id)] as const,
        ([raw]) => {
          refusal = recordRefusal(raw, record);
          if (refusal === undefined)
            store(MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME).put(value, record.id);
        },
      );
      return () => refusal;
    },
  );
}

/** Forget what the exchange `id` signs in with. */
export async function forgetManagedSftpCredential(id: string): Promise<void> {
  await runTransaction(
    MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME,
    "readwrite",
    ({ store }) => {
      store(MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME).delete(id);
      return () => undefined;
    },
  );
}

/**
 * `copies` with the sign-in that replacing each one with `imported` removes
 * ({@link ManagedStoredCopy.signInRemoved}). A copy that cannot be read is
 * returned as it was: this only adds to the import's question.
 */
export async function withSignInsRemoved(
  copies: ReadonlyArray<ManagedStoredCopy>,
  imported: ManagedExchangeRecord,
): Promise<Array<ManagedStoredCopy>> {
  return await Promise.all(
    copies.map(async (copy) => {
      try {
        const stored = await getManagedExchange(copy.id);
        if (stored === undefined || sameSftpAccountAndRelay(stored, imported))
          return copy;
        const read = await readManagedSftpCredential(stored);
        return read.kind === "held"
          ? { ...copy, signInRemoved: read.credential.method }
          : copy;
      } catch {
        return copy;
      }
    }),
  );
}

/**
 * `credential` as the SSH client takes it, loading the client's key code.
 *
 * @throws {BrowserSshSignInKeyUnusableError} where the stored key is not one
 *   of its kind.
 */
export async function managedSshCredential(
  credential: ManagedSftpCredential,
): Promise<BrowserSshCredential> {
  switch (credential.method) {
    case "password":
      return { password: credential.password };
    case "key-file": {
      const { KeyFileKeyPair } =
        await import("../transport/browserSsh/keyFileKeyPair");
      const { kind, privateKey, publicKeyBlob, rsaSha256Key } = credential;
      try {
        return {
          key: new KeyFileKeyPair(
            kind,
            privateKey,
            publicKeyBlob,
            rsaSha256Key,
          ),
        };
      } catch (cause) {
        throw new BrowserSshSignInKeyUnusableError({
          cause,
          credential: "key-file",
        });
      }
    }
    case "browser-key": {
      const { NonExtractableEcdsaP256KeyPair } =
        await import("../transport/browserSsh/nonExtractableEcdsaKey");
      const { privateKey, publicKey } = credential;
      try {
        return {
          key: await NonExtractableEcdsaP256KeyPair.fromCryptoKeyPair({
            privateKey,
            publicKey,
          }),
        };
      } catch (cause) {
        throw new BrowserSshSignInKeyUnusableError({ cause });
      }
    }
  }
}

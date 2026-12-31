/**
 * What replacing a saved exchange with an imported one does to the SFTP sign-in
 * saved beside it, worked out from stored values already read. The import's
 * question states it ({@link ./managedSftpCredential.ts}, `withSignInChanges`),
 * and the replace works it out again inside its own transaction
 * (`replaceManagedExchangeFromImport`), so a sign-in saved or removed after the
 * question is found before anything is written.
 */

import {
  managedSftpRunTarget,
  sameSftpAccountAndRelay,
} from "./managedExchangeRecord";

import type { KeyFileKind } from "../transport/browserSsh/keyFileKeyPair";
import type { ManagedExchangeRecord } from "./managedExchangeRecord";
import type { ManagedSftpCredential } from "./managedSftpCredential";

/** What a replace does to a saved sign-in, as the import's question states it:
 * neither field where none is saved, or where the sign-in stays with nothing to
 * say of it. */
export interface ManagedSignInChange {
  /** What the exchange signs in to its SFTP server with, where one is saved
   * and replacing the exchange with the import removes it. */
  signInRemoved?: ManagedSftpCredential["method"];
  /** Set where a sign-in is saved, replacing the exchange with the import keeps
   * it, and the import pins an SFTP server key the exchange does not: `changed`
   * where the exchange trusts another key, `first` where it trusts none. */
  signInKeptForNewServerKey?: "changed" | "first";
}

function isPrivateKey(value: unknown): value is CryptoKey {
  return (
    value instanceof CryptoKey && value.type === "private" && !value.extractable
  );
}

/** The sign-in a stored value holds, or undefined where it holds none a run
 * can use. The value an earlier build stored for its own key names no
 * `method`. */
export function storedSftpCredential(
  raw: unknown,
): ManagedSftpCredential | undefined {
  const { method, password, kind, privateKey, publicKey, publicKeyBlob } =
    (raw ?? {}) as Record<string, unknown>;
  if (method === "password")
    return typeof password === "string" && password !== ""
      ? { method, password }
      : undefined;
  if (!isPrivateKey(privateKey)) return undefined;
  if (method === "key-file")
    return publicKeyBlob instanceof Uint8Array
      ? {
          method,
          kind: kind as KeyFileKind,
          privateKey,
          publicKeyBlob: new Uint8Array(publicKeyBlob),
        }
      : undefined;
  return method === undefined &&
    publicKey instanceof CryptoKey &&
    publicKey.type === "public"
    ? { method: "browser-key", privateKey, publicKey }
    : undefined;
}

/** Where `imported` pins a server key that `stored` does not, whether `stored`
 * pins another or none; undefined where it pins no such key. */
function newServerKey(
  stored: ManagedExchangeRecord,
  imported: ManagedExchangeRecord,
): ManagedSignInChange["signInKeptForNewServerKey"] {
  const pins = (record: ManagedExchangeRecord) =>
    [
      managedSftpRunTarget(record)?.connection.server.hostKeyFingerprint ?? [],
    ].flat();
  const held = new Set(pins(stored));
  if (pins(imported).every((pin) => held.has(pin))) return undefined;
  return held.size === 0 ? "first" : "changed";
}

/** What replacing `stored` with `imported` does to the sign-in the stored value
 * `rawSignIn` holds, `undefined` where none is saved. */
export function managedSignInChange(
  stored: ManagedExchangeRecord,
  imported: ManagedExchangeRecord,
  rawSignIn: unknown,
): ManagedSignInChange {
  const method = storedSftpCredential(rawSignIn)?.method;
  if (method === undefined || managedSftpRunTarget(stored) === undefined)
    return {};
  if (!sameSftpAccountAndRelay(stored, imported))
    return { signInRemoved: method };
  const serverKey = newServerKey(stored, imported);
  return serverKey === undefined
    ? {}
    : { signInKeptForNewServerKey: serverKey };
}

/** Whether both state the same change. */
export function sameSignInChange(
  one: ManagedSignInChange,
  other: ManagedSignInChange,
): boolean {
  return (
    one.signInRemoved === other.signInRemoved &&
    one.signInKeptForNewServerKey === other.signInKeptForNewServerKey
  );
}

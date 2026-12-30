import {
  KeyFileKeyPair,
  sshPublicKeyBlob,
} from "@psi/transport/browserSsh/keyFileKeyPair";
import {
  MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME,
  runTransaction,
} from "@psi/managed/managedExchangeStore";
import {
  NonExtractableEcdsaP256KeyPair,
  sshString,
} from "@psi/transport/browserSsh/nonExtractableEcdsaKey";

import type { KeyFileKind } from "@psi/transport/browserSsh/keyFileKeyPair";

/** The value stored for the exchange `id` to sign in with, as it is. */
export async function storedSignIn(id: string): Promise<unknown> {
  return await runTransaction(
    MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME,
    "readonly",
    ({ store }) => {
      const read = store(MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME).get(id);
      return (): unknown => read.result;
    },
  );
}

/** Store `value` for the exchange `id` to sign in with, whatever it is. */
export async function storeSignIn(id: string, value: unknown): Promise<void> {
  await runTransaction(
    MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME,
    "readwrite",
    ({ store }) => {
      store(MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME).put(value, id);
      return () => undefined;
    },
  );
}

/** Store a key made in this browser for the exchange `id`, as builds before
 * a person's own sign-in was remembered stored it, and return its
 * `authorized_keys` line. */
export async function storeBrowserMadeKey(id: string): Promise<string> {
  const { privateKey, publicKey } = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign", "verify"],
  );
  await storeSignIn(id, { privateKey, publicKey });
  const key = await NonExtractableEcdsaP256KeyPair.fromCryptoKeyPair({
    privateKey,
    publicKey,
  });
  return await key.authorizedKeysLine();
}

/** A person's own key, as opening their key file gives it, and its public
 * half. */
export async function openedKeyFile(
  kind: Extract<KeyFileKind, "ed25519" | "ecdsa-p256"> = "ed25519",
): Promise<{ key: KeyFileKeyPair; publicKey: CryptoKey }> {
  const algorithm: Algorithm & { namedCurve?: string } =
    kind === "ed25519"
      ? { name: "Ed25519" }
      : { name: "ECDSA", namedCurve: "P-256" };
  const pair = (await crypto.subtle.generateKey(algorithm, false, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const point = sshString(
    new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)),
  );
  const blob =
    kind === "ed25519"
      ? sshPublicKeyBlob(kind, point)
      : sshPublicKeyBlob(
          kind,
          sshString(new TextEncoder().encode("nistp256")),
          point,
        );
  return {
    key: new KeyFileKeyPair(kind, pair.privateKey, blob),
    publicKey: pair.publicKey,
  };
}

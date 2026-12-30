import {
  KEY_FILE_KINDS,
  KeyFileKeyPair,
  RSA_SHA256,
  sshPublicKeyBlob,
} from "@psi/transport/browserSsh/keyFileKeyPair";
import {
  MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME,
  runTransaction,
} from "@psi/managed/managedExchangeStore";
import {
  NonExtractableEcdsaP256KeyPair,
  sshMpint,
  sshString,
} from "@psi/transport/browserSsh/nonExtractableEcdsaKey";
import { Buffer } from "@psi/transport/browserSsh/sshLibrary";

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

/** A person's own RSA key, as opening its key file gives it: imported once for
 * each hash it signs with. */
export async function openedRsaKeyFile(): Promise<KeyFileKeyPair> {
  const { importParams } = KEY_FILE_KINDS.rsa;
  const params: RsaHashedKeyGenParams = {
    name: importParams.name,
    hash: "SHA-512",
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
  };
  const pair = await crypto.subtle.generateKey(params, true, [
    "sign",
    "verify",
  ]);
  const pkcs8 = await crypto.subtle.exportKey("pkcs8", pair.privateKey);
  const { e, n } = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const imported = (hashParams: { name: string; hash?: string }) =>
    crypto.subtle.importKey("pkcs8", pkcs8, hashParams, false, ["sign"]);
  const number = (value = "") => sshMpint(Buffer.from(value, "base64"));
  return new KeyFileKeyPair(
    "rsa",
    await imported(importParams),
    sshPublicKeyBlob("rsa", number(e), number(n)),
    await imported(RSA_SHA256.importParams),
  );
}

import {
  BrowserSshSignInKeyUnusableError,
  BrowserSshVerifyOnlyError,
} from "./browserSshErrors";
import { Buffer, PublicKeyAlgorithm } from "./sshLibrary";
import { sshMpint, sshString } from "./nonExtractableEcdsaKey";
import { concatBytes } from "./keyMaterialBytes";

import type { KeyPair, Signer, Verifier } from "./sshLibrary";
import type { Bytes } from "./keyMaterialBytes";

/** The kinds of private key the client signs in with from a person's file. */
export type KeyFileKind =
  "ed25519" | "rsa" | "ecdsa-p256" | "ecdsa-p384" | "ecdsa-p521";

interface KeyFileKindFacts {
  /** The kind as a person knows it. */
  label: string;
  /** The key's SSH name, which its public blob starts with. */
  sshName: string;
  /** The one SSH signature algorithm the client signs with. */
  signatureName: string;
  importParams: { name: string; hash?: string; namedCurve?: string };
  signParams: { name: string; hash?: string };
  /** The curve's object identifier and coordinate length in bytes. */
  curve?: { oid: string; bytes: number };
}

function ecdsaFacts(
  bits: number,
  hash: string,
  curve: { oid: string; bytes: number },
): KeyFileKindFacts {
  const name = `ecdsa-sha2-nistp${bits}`;
  return {
    label: `ECDSA P-${bits}`,
    sshName: name,
    signatureName: name,
    importParams: { name: "ECDSA", namedCurve: `P-${bits}` },
    signParams: { name: "ECDSA", hash },
    curve,
  };
}

/** What each kind is in SSH (RFC 5656, RFC 8332, RFC 8709) and WebCrypto. */
export const KEY_FILE_KINDS: Readonly<Record<KeyFileKind, KeyFileKindFacts>> = {
  ed25519: {
    label: "Ed25519",
    sshName: "ssh-ed25519",
    signatureName: "ssh-ed25519",
    importParams: { name: "Ed25519" },
    signParams: { name: "Ed25519" },
  },
  // WebCrypto binds an RSA key to one hash as it is imported.
  rsa: {
    label: "RSA",
    sshName: "ssh-rsa",
    signatureName: "rsa-sha2-512",
    importParams: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-512" },
    signParams: { name: "RSASSA-PKCS1-v1_5" },
  },
  "ecdsa-p256": ecdsaFacts(256, "SHA-256", {
    oid: "1.2.840.10045.3.1.7",
    bytes: 32,
  }),
  "ecdsa-p384": ecdsaFacts(384, "SHA-384", { oid: "1.3.132.0.34", bytes: 48 }),
  "ecdsa-p521": ecdsaFacts(521, "SHA-512", { oid: "1.3.132.0.35", bytes: 66 }),
};

/** The kind for which `matches` holds, if any. */
export function keyFileKindWhere(
  matches: (facts: KeyFileKindFacts) => boolean,
): KeyFileKind | undefined {
  return (Object.keys(KEY_FILE_KINDS) as Array<KeyFileKind>).find((kind) =>
    matches(KEY_FILE_KINDS[kind]),
  );
}

/** The SSH public-key blob of `kind` with these fields after its name. */
export function sshPublicKeyBlob(
  kind: KeyFileKind,
  ...fields: ReadonlyArray<Uint8Array>
): Bytes {
  const name = new TextEncoder().encode(KEY_FILE_KINDS[kind].sshName);
  return concatBytes(sshString(name), ...fields);
}

/**
 * A private key read from a person's own file, held as a WebCrypto key that is
 * not extractable, with its public half. It signs only through
 * `crypto.subtle.sign`, and no method returns or exports the private key.
 */
export class KeyFileKeyPair implements KeyPair {
  readonly keyAlgorithmName: string;
  readonly hasPublicKey = true;
  readonly hasPrivateKey = true;
  comment: string | null = null;

  /** @throws where `privateKey` is extractable or is not of `kind`. */
  constructor(
    readonly kind: KeyFileKind,
    readonly privateKey: CryptoKey,
    /** The SSH wire-format public-key blob. */
    readonly publicKeyBlob: Bytes,
  ) {
    const { sshName, importParams } = KEY_FILE_KINDS[kind];
    if (privateKey.extractable)
      throw new Error("The sign-in key's private key must not be extractable.");
    const algorithm = privateKey.algorithm as KeyAlgorithm & {
      namedCurve?: string;
      hash?: KeyAlgorithm;
    };
    if (
      algorithm.name !== importParams.name ||
      algorithm.namedCurve !== importParams.namedCurve ||
      algorithm.hash?.name !== importParams.hash
    )
      throw new Error(`The sign-in key is not of the kind ${kind}.`);
    this.keyAlgorithmName = sshName;
  }

  getPublicKeyBytes(): Promise<Buffer> {
    return Promise.resolve(Buffer.from(this.publicKeyBlob));
  }

  /**
   * The signature over `data` as its SSH algorithm encodes it, without the
   * algorithm's name: `mpint r`, `mpint s` for ECDSA, the raw bytes otherwise.
   *
   * @throws {BrowserSshSignInKeyUnusableError} where WebCrypto does not sign.
   */
  async sign(data: Uint8Array): Promise<Buffer> {
    const { signParams, curve } = KEY_FILE_KINDS[this.kind];
    let signature: Uint8Array;
    try {
      signature = new Uint8Array(
        await crypto.subtle.sign(
          signParams,
          this.privateKey,
          new Uint8Array(data),
        ),
      );
    } catch (error) {
      throw new BrowserSshSignInKeyUnusableError({ cause: error });
    }
    if (curve === undefined) return Buffer.from(signature);
    return Buffer.from(
      concatBytes(
        sshMpint(signature.subarray(0, curve.bytes)),
        sshMpint(signature.subarray(curve.bytes)),
      ),
    );
  }

  setPublicKeyBytes(): Promise<void> {
    return Promise.reject(new Error("A key file's key pair is read-only."));
  }

  generate(): Promise<void> {
    return Promise.reject(new Error("A key file's key pair is read-only."));
  }

  importParameters(_parameters: object): Promise<void> {
    return Promise.reject(new Error("A key file's key pair is read-only."));
  }

  exportParameters(): Promise<never> {
    return Promise.reject(
      new Error("A key file's key pair exports no parameters."),
    );
  }

  dispose(): void {}
}

/**
 * One of the client's public-key algorithms, extended to sign with a
 * {@link KeyFileKeyPair}. Everything else, a server's host key above all, is
 * the wrapped algorithm's.
 */
export class KeyFileSigningAlgorithm extends PublicKeyAlgorithm {
  readonly #wrapped: PublicKeyAlgorithm;

  constructor(wrapped: PublicKeyAlgorithm) {
    super(wrapped.name, wrapped.keyAlgorithmName, wrapped.hashAlgorithmName);
    this.#wrapped = wrapped;
  }

  createKeyPair(): KeyPair {
    return this.#wrapped.createKeyPair();
  }

  generateKeyPair(keySizeInBits?: number): Promise<KeyPair> {
    return this.#wrapped.generateKeyPair(keySizeInBits);
  }

  createSigner(keyPair: KeyPair): Signer {
    if (!(keyPair instanceof KeyFileKeyPair))
      return this.#wrapped.createSigner(keyPair);
    if (KEY_FILE_KINDS[keyPair.kind].signatureName !== this.name)
      throw new BrowserSshVerifyOnlyError(this.name);
    return {
      // Unread by the library, which sizes a signature by the bytes it gets.
      digestLength: 0,
      sign: (data: Buffer) => keyPair.sign(data),
      dispose() {},
    };
  }

  createVerifier(keyPair: KeyPair): Verifier {
    if (keyPair instanceof KeyFileKeyPair)
      throw new TypeError("The client key is not a server host key.");
    return this.#wrapped.createVerifier(keyPair);
  }
}

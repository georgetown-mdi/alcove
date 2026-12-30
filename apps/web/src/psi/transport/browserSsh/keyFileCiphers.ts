// The ciphers and key derivations of an encrypted private key file: WebCrypto's
// but for bcrypt (./bcryptPbkdf.ts) and MD5, which the older PEM encryption
// derives its key with and WebCrypto lacks.

import { DER, DerReader, concatBytes } from "./keyMaterialBytes";
import { BrowserSshKeyFileError } from "./browserSshErrors";

import type { Bytes, SecretBuffers } from "./keyMaterialBytes";

/** The AES block size, and so the length of a CBC or CTR IV, in bytes. */
export const AES_BLOCK_BYTES = 16;

/**
 * The most PBKDF2 iterations a key file may ask for: an arbitrary working
 * value, about 2 seconds in Chromium.
 */
export const KEY_FILE_MAX_PBKDF2_ITERATIONS = 10_000_000;

type AesMode = "AES-CBC" | "AES-CTR" | "AES-GCM";

/** An OpenSSH key file's cipher (OpenSSH `cipher.c`). */
export interface OpenSshKeyFileCipher {
  mode: AesMode;
  keyBytes: number;
  ivBytes: number;
}

/** The OpenSSH key-file ciphers read, by their SSH names. No table here has a
 * 192-bit AES key: Chromium's WebCrypto refuses one. */
export const OPENSSH_KEY_FILE_CIPHERS: ReadonlyMap<
  string,
  OpenSshKeyFileCipher
> = new Map(
  [128, 256].flatMap((bits): Array<[string, OpenSshKeyFileCipher]> => {
    const keyBytes = bits / 8;
    return [
      [`aes${bits}-ctr`, { mode: "AES-CTR", keyBytes, ivBytes: 16 }],
      [`aes${bits}-cbc`, { mode: "AES-CBC", keyBytes, ivBytes: 16 }],
      [
        `aes${bits}-gcm@openssh.com`,
        { mode: "AES-GCM", keyBytes, ivBytes: 12 },
      ],
    ];
  }),
);

/** The PEM header names of AES-CBC, with their key lengths in bytes. */
const PEM_AES_KEY_BYTES: ReadonlyMap<string, number> = new Map([
  ["AES-128-CBC", 16],
  ["AES-256-CBC", 32],
]);

const PBES2 = "1.2.840.113549.1.5.13";
const PBKDF2 = "1.2.840.113549.1.5.12";
const PKCS8_AES_CBC_KEY_BYTES: ReadonlyMap<string, number> = new Map([
  ["2.16.840.1.101.3.4.1.2", 16],
  ["2.16.840.1.101.3.4.1.42", 32],
]);
const PBKDF2_HASHES: ReadonlyMap<string, string> = new Map([
  ["1.2.840.113549.2.7", "SHA-1"],
  ["1.2.840.113549.2.9", "SHA-256"],
  ["1.2.840.113549.2.10", "SHA-384"],
  ["1.2.840.113549.2.11", "SHA-512"],
]);
/** Names for the protections a PKCS#8 file may have that are not read; any
 * other is named by its object identifier. */
const UNSUPPORTED_NAMES: ReadonlyMap<string, string> = new Map([
  ["1.2.840.113549.1.5.3", "MD5 and DES"],
  ["1.2.840.113549.1.5.10", "SHA-1 and DES"],
  ["1.2.840.113549.1.12.1.3", "SHA-1 and 3DES"],
  ["1.2.840.113549.3.7", "3DES"],
  ["1.2.840.113549.2.8", "HMAC-SHA-224"],
  ["1.3.6.1.4.1.11591.4.11", "scrypt"],
  ["2.16.840.1.101.3.4.1.22", "AES-192"],
]);

function unsupportedCipher(identifier: string): BrowserSshKeyFileError {
  return new BrowserSshKeyFileError(
    "unsupported-cipher",
    UNSUPPORTED_NAMES.get(identifier) ?? identifier,
  );
}

async function importAesKey(mode: AesMode, key: Bytes): Promise<CryptoKey> {
  return await crypto.subtle.importKey("raw", key, mode, false, [
    "encrypt",
    "decrypt",
  ]);
}

/** The private section of an OpenSSH key file, decrypted; `data` ends with
 * the tag where the cipher is GCM. */
export async function decryptOpenSshSection(
  { mode }: OpenSshKeyFileCipher,
  key: Bytes,
  iv: Bytes,
  data: Bytes,
): Promise<Bytes> {
  const aes = await importAesKey(mode, key);
  if (mode === "AES-CTR")
    return new Uint8Array(
      await crypto.subtle.decrypt(
        { name: mode, counter: iv, length: 128 },
        aes,
        data,
      ),
    );
  if (mode === "AES-GCM") {
    try {
      return new Uint8Array(
        await crypto.subtle.decrypt({ name: mode, iv }, aes, data),
      );
    } catch {
      throw new BrowserSshKeyFileError("passphrase-wrong");
    }
  }
  // WebCrypto's CBC takes PKCS#7 padding only, and OpenSSH pads otherwise, so
  // append a block that decrypts to a whole block of that padding.
  const lastBlock = data.slice(-AES_BLOCK_BYTES);
  const padding = await crypto.subtle.encrypt(
    { name: mode, iv: lastBlock },
    aes,
    new Uint8Array(0),
  );
  return new Uint8Array(
    await crypto.subtle.decrypt(
      { name: mode, iv },
      aes,
      concatBytes(data, new Uint8Array(padding)),
    ),
  );
}

/** Whether `bytes` are one DER sequence and nothing more. */
function isOneSequence(bytes: Uint8Array): boolean {
  try {
    const reader = new DerReader(bytes);
    reader.sequence();
    return reader.atEnd;
  } catch {
    return false;
  }
}

/** Decrypt a DER key under AES-CBC. A wrong passphrase leaves the padding or
 * the outermost sequence wrong, and nothing tells it from damage there. */
async function decryptDerKey(
  key: Bytes,
  iv: Bytes,
  data: Bytes,
  secrets: SecretBuffers,
): Promise<Bytes> {
  if (
    iv.length !== AES_BLOCK_BYTES ||
    data.length === 0 ||
    data.length % AES_BLOCK_BYTES !== 0
  )
    throw new BrowserSshKeyFileError("damaged");
  const aes = await importAesKey("AES-CBC", key);
  const decrypted = await crypto.subtle
    .decrypt({ name: "AES-CBC", iv }, aes, data)
    .catch(() => {
      throw new BrowserSshKeyFileError("passphrase-wrong");
    });
  const der = secrets.hold(new Uint8Array(decrypted));
  if (!isOneSequence(der)) throw new BrowserSshKeyFileError("passphrase-wrong");
  return der;
}

/** The MD5 digest (RFC 1321). @internal exported for testing */
export function md5(input: Uint8Array): Bytes {
  const shifts = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
  const padded = new Uint8Array((((input.length + 8) >> 6) + 1) * 64);
  padded.set(input);
  padded[input.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, input.length * 8, true);
  const state = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
  for (let block = 0; block < padded.length; block += 64) {
    let [a, b, c, d] = state;
    for (let step = 0; step < 64; step += 1) {
      const [mix, word] = [
        [(b & c) | (~b & d), step],
        [(d & b) | (~d & c), 5 * step + 1],
        [b ^ c ^ d, 3 * step + 5],
        [c ^ (b | ~d), 7 * step],
      ][step >> 4];
      const constant = Math.floor(Math.abs(Math.sin(step + 1)) * 2 ** 32);
      const sum =
        (a + mix + constant + view.getUint32(block + (word % 16) * 4, true)) |
        0;
      const shift = shifts[(step >> 4) * 4 + (step % 4)];
      a = d;
      d = c;
      c = b;
      b = (b + ((sum << shift) | (sum >>> (32 - shift)))) | 0;
    }
    [a, b, c, d].forEach((word, i) => {
      state[i] = (state[i] + word) | 0;
    });
  }
  padded.fill(0);
  const digest = new Uint8Array(16);
  const out = new DataView(digest.buffer);
  state.forEach((word, i) => out.setInt32(i * 4, word, true));
  return digest;
}

/**
 * Decrypt a PEM body encrypted under its `DEK-Info` header: AES-CBC with a key
 * OpenSSL's `EVP_BytesToKey` makes from MD5, the passphrase and the IV's first
 * 8 bytes.
 */
export async function decryptPemBody(
  cipherName: string,
  iv: Bytes,
  data: Bytes,
  passphrase: Uint8Array | undefined,
  secrets: SecretBuffers,
): Promise<Bytes> {
  const keyBytes = PEM_AES_KEY_BYTES.get(cipherName);
  if (keyBytes === undefined)
    throw new BrowserSshKeyFileError("unsupported-cipher", cipherName);
  if (passphrase === undefined)
    throw new BrowserSshKeyFileError("passphrase-needed");
  const salted = secrets.hold(concatBytes(passphrase, iv.subarray(0, 8)));
  const first = secrets.hold(md5(salted));
  const second = secrets.hold(md5(secrets.hold(concatBytes(first, salted))));
  const both = secrets.hold(concatBytes(first, second));
  const key = secrets.hold(both.slice(0, keyBytes));
  return await decryptDerKey(key, iv, data, secrets);
}

/** Decrypt a PKCS#8 `EncryptedPrivateKeyInfo` (RFC 5958) under PBES2 with
 * PBKDF2 and AES-CBC (RFC 8018). */
export async function decryptPkcs8(
  file: Uint8Array,
  passphrase: Bytes | undefined,
  secrets: SecretBuffers,
): Promise<Bytes> {
  const whole = new DerReader(file);
  const outer = whole.sequence();
  const protection = outer.sequence();
  const scheme = protection.objectIdentifier();
  if (scheme !== PBES2) throw unsupportedCipher(scheme);
  const parameters = protection.sequence();
  const derivation = parameters.sequence();
  const derivationName = derivation.objectIdentifier();
  if (derivationName !== PBKDF2) throw unsupportedCipher(derivationName);
  const settings = derivation.sequence();
  const salt = settings.octetString().slice();
  const iterations = settings.count();
  // The optional key length repeats what the cipher states.
  if (settings.nextIs(DER.integer)) settings.count();
  const prf = settings.atEnd ? undefined : settings.sequence();
  const hashName = prf?.objectIdentifier() ?? "1.2.840.113549.2.7";
  const hash = PBKDF2_HASHES.get(hashName);
  if (hash === undefined) throw unsupportedCipher(hashName);
  const encryption = parameters.sequence();
  const cipherName = encryption.objectIdentifier();
  const keyBytes = PKCS8_AES_CBC_KEY_BYTES.get(cipherName);
  if (keyBytes === undefined) throw unsupportedCipher(cipherName);
  const iv = encryption.octetString().slice();
  const data = outer.octetString().slice();
  prf?.noParameters();
  for (const reader of [
    ...[whole, outer, protection, parameters],
    ...[derivation, settings, encryption],
  ])
    reader.end();
  if (iterations === 0) throw new BrowserSshKeyFileError("damaged");
  if (iterations > KEY_FILE_MAX_PBKDF2_ITERATIONS)
    throw new BrowserSshKeyFileError("too-many-rounds");
  if (passphrase === undefined)
    throw new BrowserSshKeyFileError("passphrase-needed");
  const base = await crypto.subtle.importKey(
    "raw",
    passphrase,
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const key = secrets.hold(
    new Uint8Array(
      await crypto.subtle.deriveBits(
        { name: "PBKDF2", hash, salt, iterations },
        base,
        keyBytes * 8,
      ),
    ),
  );
  return await decryptDerKey(key, iv, data, secrets);
}

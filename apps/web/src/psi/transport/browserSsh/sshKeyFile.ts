// Reads a person's own SSH private key file in the browser. The formats, the
// bounds and what cannot be cleared from memory: docs/spec/CREDENTIAL_STORAGE.md,
// Browser SSH key files.

import { untilAborted } from "@psi/untilAborted";

import {
  BcryptWorkerFailedError,
  bcryptPbkdfInWorker,
} from "@psi/workers/bcryptPbkdfWorkerClient";

import {
  AES_BLOCK_BYTES,
  OPENSSH_KEY_FILE_CIPHERS,
  decryptOpenSshSection,
  decryptPemBody,
  decryptPkcs8,
} from "./keyFileCiphers";
import {
  DER,
  DerReader,
  SecretBuffers,
  SshFieldReader,
  concatBytes,
  derElement,
  derObjectIdentifier,
  derUnsignedInteger,
  sameBytes,
  withoutLeadingZeros,
} from "./keyMaterialBytes";
import {
  KEY_FILE_KINDS,
  KeyFileKeyPair,
  RSA_SHA256,
  keyFileKindWhere,
  sshPublicKeyBlob,
} from "./keyFileKeyPair";
import { sshMpint, sshString } from "./nonExtractableEcdsaKey";
import { BrowserSshKeyFileError } from "./browserSshErrors";
import { Buffer } from "./sshLibrary";

import type { Bytes } from "./keyMaterialBytes";
import type { KeyFileKind } from "./keyFileKeyPair";

/** The largest key file read: an arbitrary working value, five times an
 * encrypted RSA 16384 file. */
export const KEY_FILE_MAX_BYTES = 64 * 1024;

/** The most bcrypt rounds a key file may ask for: an arbitrary working value,
 * about 10 seconds in Chromium. `ssh-keygen` asks for 16 or 24 by default. */
export const KEY_FILE_MAX_BCRYPT_ROUNDS = 1024;

const OPENSSH_MAGIC = "openssh-key-v1\0";
const RSA_ENCRYPTION = "1.2.840.113549.1.1.1";
const EC_PUBLIC_KEY = "1.2.840.10045.2.1";
const ED25519 = "1.3.101.112";
const ED25519_KEY_BYTES = 32;
/** Context tags of the optional elements of SEC1 and PKCS#8. */
const CONTEXT_0 = 0xa0;
const CONTEXT_1 = 0xa1;
const PKCS8_PUBLIC_KEY = 0x81;

/** What {@link readSshKeyFile} takes beside the file. */
export interface ReadSshKeyFileOptions {
  /** The file's passphrase; an empty one is none. */
  passphrase?: string;
  /** Stops the read, a key derivation under way included, and rejects with the
   * signal's reason. */
  signal?: AbortSignal;
  /** @internal */
  deriveBcryptKey?: typeof bcryptPbkdfInWorker;
}

/** One read's inputs and the secrets it must clear. */
interface ReadContext {
  passphrase: Bytes | undefined;
  signal: AbortSignal | undefined;
  secrets: SecretBuffers;
  deriveBcryptKey: typeof bcryptPbkdfInWorker;
}

/** A private key as WebCrypto imports it, with the public half its file states. */
interface ParsedKey {
  kind: KeyFileKind;
  pkcs8: Bytes;
  /** The public blob, where the private numbers were checked against it. */
  checkedBlob?: Bytes;
  /** Each copy of the public key the file states, to compare: an Ed25519 key or
   * a point. */
  statedKeys?: ReadonlyArray<Uint8Array>;
  /** The public key the file states apart from its private one, as a blob. */
  statedBlob?: Uint8Array;
}

function damaged(): BrowserSshKeyFileError {
  return new BrowserSshKeyFileError("damaged");
}

function pkcs8Of(
  algorithm: string,
  parameters: Uint8Array,
  key: Uint8Array,
  secrets: SecretBuffers,
): Bytes {
  return secrets.hold(
    derElement(
      DER.sequence,
      derUnsignedInteger(new Uint8Array(0)),
      derElement(DER.sequence, derObjectIdentifier(algorithm), parameters),
      secrets.hold(derElement(DER.octetString, key)),
    ),
  );
}

function ed25519Key(
  seed: Uint8Array,
  statedKeys: ReadonlyArray<Uint8Array>,
  secrets: SecretBuffers,
): ParsedKey {
  if (seed.length !== ED25519_KEY_BYTES) throw damaged();
  const inner = secrets.hold(derElement(DER.octetString, seed));
  return {
    kind: "ed25519",
    pkcs8: pkcs8Of(ED25519, new Uint8Array(0), inner, secrets),
    statedKeys,
  };
}

/** An elliptic-curve key. WebCrypto refuses a point that is not the private
 * number's, so an uncompressed one goes into the import too. */
function ecdsaKey(
  kind: KeyFileKind,
  privateNumber: Uint8Array,
  point: Uint8Array | undefined,
  secrets: SecretBuffers,
): ParsedKey {
  const { curve } = KEY_FILE_KINDS[kind];
  const number = withoutLeadingZeros(privateNumber);
  if (curve === undefined || number.length > curve.bytes) throw damaged();
  const padded = secrets.hold(new Uint8Array(curve.bytes));
  padded.set(number, curve.bytes - number.length);
  const sec1 = secrets.hold(
    derElement(
      DER.sequence,
      derUnsignedInteger(new Uint8Array([1])),
      secrets.hold(derElement(DER.octetString, padded)),
      ...(point?.[0] === 4
        ? [
            derElement(
              CONTEXT_1,
              derElement(DER.bitString, new Uint8Array(1), point),
            ),
          ]
        : []),
    ),
  );
  return {
    kind,
    pkcs8: pkcs8Of(
      EC_PUBLIC_KEY,
      derObjectIdentifier(curve.oid),
      sec1,
      secrets,
    ),
    statedKeys: point === undefined ? [] : [point],
  };
}

function toBigInt(number: Uint8Array): bigint {
  // A view, since a copy would stay uncleared.
  const view = Buffer.from(
    number.buffer as ArrayBuffer,
    number.byteOffset,
    number.length,
  );
  return BigInt(`0x0${view.toString("hex")}`);
}

/** The bytes `hex` writes, in the one buffer this makes. */
function hexBytes(hex: string): Bytes {
  return Buffer.from(hex, "hex") as Uint8Array as Bytes;
}

function toBytes(number: bigint): Bytes {
  const hex = number.toString(16);
  return hexBytes(hex.padStart(hex.length + (hex.length % 2), "0"));
}

function rsaPublicBlob(n: Uint8Array, e: Uint8Array): Bytes {
  return sshPublicKeyBlob("rsa", sshMpint(e), sshMpint(n));
}

/**
 * An RSA key from its numbers. Not every WebCrypto checks them against one
 * another (OpenSSL's does not), so this does: the modulus is the primes'
 * product, the public exponent the private one's inverse, and the exponents for
 * each prime, where the file states them, the private one's remainders.
 */
function rsaKey(
  numbers: Record<"n" | "e" | "d" | "p" | "q" | "qInverse", Uint8Array> &
    Partial<Record<"dp" | "dq", Uint8Array>>,
  secrets: SecretBuffers,
): ParsedKey {
  const [n, e, d, p, q, qInverse] = [
    numbers.n,
    numbers.e,
    numbers.d,
    numbers.p,
    numbers.q,
    numbers.qInverse,
  ].map(toBigInt);
  if (
    p < 3n ||
    q < 3n ||
    p * q !== n ||
    (e * d) % (p - 1n) !== 1n ||
    (e * d) % (q - 1n) !== 1n ||
    (q * qInverse) % p !== 1n
  )
    throw damaged();
  const dp = secrets.hold(toBytes(d % (p - 1n)));
  const dq = secrets.hold(toBytes(d % (q - 1n)));
  if (!sameBytes(numbers.dp ?? dp, dp) || !sameBytes(numbers.dq ?? dq, dq))
    throw damaged();
  const pkcs1 = secrets.hold(
    derElement(
      DER.sequence,
      ...[
        new Uint8Array(0),
        numbers.n,
        numbers.e,
        numbers.d,
        numbers.p,
        numbers.q,
        dp,
        dq,
        numbers.qInverse,
      ].map((number) => secrets.hold(derUnsignedInteger(number))),
    ),
  );
  return {
    kind: "rsa",
    pkcs8: pkcs8Of(RSA_ENCRYPTION, new Uint8Array([5, 0]), pkcs1, secrets),
    checkedBlob: rsaPublicBlob(numbers.n, numbers.e),
  };
}

/** The private section of an OpenSSH key file, decrypted where it is
 * encrypted; `fields` stand at it. */
async function openOpenSshSection(
  fields: SshFieldReader,
  cipherName: string,
  derivationName: string,
  derivationOptions: SshFieldReader,
  context: ReadContext,
): Promise<Uint8Array> {
  const { passphrase, secrets, signal } = context;
  const section = fields.string();
  const tag = fields.rest();
  if (cipherName === "none") {
    if (tag.length > 0) throw damaged();
    return section;
  }
  const cipher = OPENSSH_KEY_FILE_CIPHERS.get(cipherName);
  if (cipher === undefined)
    throw new BrowserSshKeyFileError("unsupported-cipher", cipherName);
  if (derivationName !== "bcrypt")
    throw new BrowserSshKeyFileError("unsupported-cipher", derivationName);
  const salt = secrets.hold(derivationOptions.string().slice());
  const rounds = derivationOptions.uint32();
  if (
    salt.length === 0 ||
    rounds === 0 ||
    section.length === 0 ||
    section.length % AES_BLOCK_BYTES !== 0 ||
    tag.length !== (cipher.mode === "AES-GCM" ? AES_BLOCK_BYTES : 0) ||
    derivationOptions.rest().length > 0
  )
    throw damaged();
  if (rounds > KEY_FILE_MAX_BCRYPT_ROUNDS)
    throw new BrowserSshKeyFileError("too-many-rounds");
  if (passphrase === undefined)
    throw new BrowserSshKeyFileError("passphrase-needed");
  const { keyBytes, ivBytes } = cipher;
  const derived = secrets.hold(
    await context.deriveBcryptKey(
      {
        passphrase: secrets.hold(passphrase.slice()),
        salt,
        rounds,
        length: keyBytes + ivBytes,
      },
      signal,
    ),
  );
  signal?.throwIfAborted();
  const decrypted = secrets.hold(
    await decryptOpenSshSection(
      cipher,
      secrets.hold(derived.slice(0, keyBytes)),
      secrets.hold(derived.slice(keyBytes)),
      secrets.hold(concatBytes(section, tag)),
      secrets,
      signal,
    ),
  );
  signal?.throwIfAborted();
  return decrypted;
}

/** Read the `openssh-key-v1` format (OpenSSH `PROTOCOL.key`). */
async function parseOpenSsh(
  file: Uint8Array,
  context: ReadContext,
): Promise<ParsedKey> {
  const magic = new TextEncoder().encode(OPENSSH_MAGIC);
  if (!sameBytes(file.subarray(0, magic.length), magic)) throw damaged();
  const fields = new SshFieldReader(file.subarray(magic.length));
  const cipherName = fields.name();
  const derivationName = fields.name();
  const derivationOptions = new SshFieldReader(fields.string());
  if (fields.uint32() !== 1) throw damaged();
  const publicBlob = fields.string();
  const sshName = new SshFieldReader(publicBlob).name();
  const kind = keyFileKindWhere((facts) => facts.sshName === sshName);
  if (kind === undefined)
    throw new BrowserSshKeyFileError("unsupported-kind", sshName);

  const section = new SshFieldReader(
    await openOpenSshSection(
      fields,
      cipherName,
      derivationName,
      derivationOptions,
      context,
    ),
  );
  if (section.uint32() !== section.uint32())
    throw cipherName === "none"
      ? damaged()
      : new BrowserSshKeyFileError("passphrase-wrong");
  if (section.name() !== sshName) throw damaged();
  const parsed = parseOpenSshNumbers(kind, section, context.secrets);
  // The key's comment, then padding of the bytes 1, 2, 3 and on.
  section.string();
  if (section.rest().some((byte, i) => byte !== ((i + 1) & 0xff)))
    throw damaged();
  return { ...parsed, statedBlob: publicBlob };
}

/** The curve's name in SSH (RFC 5656). */
function curveName(kind: KeyFileKind): string {
  return KEY_FILE_KINDS[kind].sshName.slice("ecdsa-sha2-".length);
}

function parseOpenSshNumbers(
  kind: KeyFileKind,
  section: SshFieldReader,
  secrets: SecretBuffers,
): ParsedKey {
  if (kind === "ed25519") {
    const publicKey = section.string();
    const pair = section.string();
    if (pair.length !== 2 * ED25519_KEY_BYTES) throw damaged();
    return ed25519Key(
      pair.subarray(0, ED25519_KEY_BYTES),
      [publicKey, pair.subarray(ED25519_KEY_BYTES)],
      secrets,
    );
  }
  if (kind === "rsa") {
    const [n, e, d, qInverse, p, q] = Array.from({ length: 6 }, () =>
      section.string(),
    );
    return rsaKey({ n, e, d, p, q, qInverse }, secrets);
  }
  if (section.name() !== curveName(kind)) throw damaged();
  const point = section.string();
  return ecdsaKey(kind, section.string(), point, secrets);
}

/** The elements of the one sequence that `bytes` are. */
function wholeSequence(bytes: Uint8Array): DerReader {
  return new DerReader(new DerReader(bytes).takeLast(DER.sequence));
}

/** Read a PKCS#1 `RSAPrivateKey` (RFC 8017). */
function parsePkcs1(file: Uint8Array, secrets: SecretBuffers): ParsedKey {
  const sequence = wholeSequence(file);
  sequence.unsignedInteger();
  const [n, e, d, p, q, dp, dq, qInverse] = Array.from({ length: 8 }, () =>
    sequence.unsignedInteger(),
  );
  sequence.end();
  return rsaKey({ n, e, d, p, q, dp, dq, qInverse }, secrets);
}

/** The kind of the curve that a DER element, the last, names. */
function readCurve(parameters: DerReader): KeyFileKind {
  if (!parameters.nextIs(DER.objectIdentifier))
    throw new BrowserSshKeyFileError("unsupported-kind", "unnamed curve");
  const oid = parameters.objectIdentifier();
  const kind = keyFileKindWhere(({ curve }) => curve?.oid === oid);
  if (kind === undefined)
    throw new BrowserSshKeyFileError("unsupported-kind", oid);
  parameters.end();
  return kind;
}

/** Read a SEC1 `ECPrivateKey` (RFC 5915), on `kind`'s curve where the file
 * around it named one. */
function parseSec1(
  file: Uint8Array,
  kindOutside: KeyFileKind | undefined,
  secrets: SecretBuffers,
): ParsedKey {
  const sequence = wholeSequence(file);
  sequence.unsignedInteger();
  const privateNumber = sequence.octetString();
  const kindInside = sequence.nextIs(CONTEXT_0)
    ? readCurve(new DerReader(sequence.take(CONTEXT_0)))
    : undefined;
  const kind = kindOutside ?? kindInside;
  if (kind === undefined || (kindInside ?? kind) !== kind) throw damaged();
  const point = sequence.nextIs(CONTEXT_1)
    ? new DerReader(sequence.take(CONTEXT_1))
        .takeLast(DER.bitString)
        .subarray(1)
    : undefined;
  sequence.end();
  return ecdsaKey(kind, privateNumber, point, secrets);
}

/** Read a PKCS#8 `OneAsymmetricKey` (RFC 5958). */
function parsePkcs8(file: Uint8Array, secrets: SecretBuffers): ParsedKey {
  const sequence = wholeSequence(file);
  sequence.unsignedInteger();
  const algorithm = sequence.sequence();
  const oid = algorithm.objectIdentifier();
  if (![RSA_ENCRYPTION, EC_PUBLIC_KEY, ED25519].includes(oid))
    throw new BrowserSshKeyFileError("unsupported-kind", oid);
  const curveKind = oid === EC_PUBLIC_KEY ? readCurve(algorithm) : undefined;
  if (curveKind === undefined) algorithm.noParameters();
  const key = sequence.octetString();
  if (sequence.nextIs(CONTEXT_0)) sequence.take(CONTEXT_0);
  const publicKey = sequence.nextIs(PKCS8_PUBLIC_KEY)
    ? sequence.take(PKCS8_PUBLIC_KEY).subarray(1)
    : undefined;
  sequence.end();
  const stated = publicKey === undefined ? [] : [publicKey];
  if (oid === ED25519) {
    const seed = new DerReader(key).takeLast(DER.octetString);
    return ed25519Key(seed, stated, secrets);
  }
  if (oid === EC_PUBLIC_KEY) {
    const parsed = parseSec1(key, curveKind, secrets);
    return { ...parsed, statedKeys: [...(parsed.statedKeys ?? []), ...stated] };
  }
  const parsed = parsePkcs1(key, secrets);
  if (publicKey === undefined) return parsed;
  const numbers = wholeSequence(publicKey);
  const [n, e] = [numbers.unsignedInteger(), numbers.unsignedInteger()];
  numbers.end();
  return { ...parsed, statedBlob: rsaPublicBlob(n, e) };
}

/** The refusal of a file with no private key block in it. */
function otherFileRefusal(text: string): BrowserSshKeyFileError {
  if (text.includes("PuTTY-User-Key-File-"))
    return new BrowserSshKeyFileError("putty-file");
  return new BrowserSshKeyFileError(
    /---- ?BEGIN [A-Z0-9 ]{0,40}PUBLIC KEY ?----|^(?:ssh-|ecdsa-|sk-)[\w@.-]{1,60} AAAA/m.test(
      text,
    )
      ? "public-key-file"
      : "not-a-key-file",
  );
}

/** Read the first private key block of a key file's text. */
async function parseKeyFile(
  text: string,
  context: ReadContext,
): Promise<ParsedKey> {
  const { passphrase, secrets, signal } = context;
  const begin = /-----BEGIN ([A-Z0-9 ]{0,40})PRIVATE KEY-----/.exec(text);
  if (begin === null) throw otherFileRefusal(text);
  const label = begin[1].trim();
  const start = begin.index + begin[0].length;
  const end = text.indexOf(`-----END ${begin[1]}PRIVATE KEY-----`, start);
  if (end === -1) throw damaged();
  if (!["OPENSSH", "", "ENCRYPTED", "RSA", "EC"].includes(label))
    throw new BrowserSshKeyFileError("unsupported-kind", label);

  let body = text.slice(start, end).trim();
  let encryption: { cipherName: string; iv: Bytes } | undefined;
  if (body.startsWith("Proc-Type:")) {
    const header = /^DEK-Info: ?([\w-]{1,40}),([0-9A-Fa-f]{2,64})/m.exec(body);
    const headersEnd = /\r?\n\r?\n/.exec(body);
    if (header === null || headersEnd === null) throw damaged();
    encryption = {
      cipherName: header[1],
      iv: secrets.hold(hexBytes(header[2])),
    };
    body = body.slice(headersEnd.index);
  }
  let file: Bytes;
  try {
    file = secrets.hold(Uint8Array.from(atob(body), (c) => c.charCodeAt(0)));
  } catch {
    throw damaged();
  }
  if (label === "OPENSSH") return await parseOpenSsh(file, context);
  if (label === "") return parsePkcs8(file, secrets);
  if (label === "ENCRYPTED")
    return parsePkcs8(
      await decryptPkcs8(file, passphrase, secrets, signal),
      secrets,
    );
  if (encryption !== undefined)
    file = await decryptPemBody(
      encryption.cipherName,
      encryption.iv,
      file,
      passphrase,
      secrets,
      signal,
    );
  return label === "RSA"
    ? parsePkcs1(file, secrets)
    : parseSec1(file, undefined, secrets);
}

async function importPrivateKey(
  { kind, pkcs8 }: ParsedKey,
  extractable: boolean,
  signal: AbortSignal | undefined,
  importParams = KEY_FILE_KINDS[kind].importParams,
): Promise<CryptoKey> {
  signal?.throwIfAborted();
  try {
    return await crypto.subtle.importKey(
      "pkcs8",
      pkcs8,
      importParams,
      extractable,
      ["sign"],
    );
  } catch (cause) {
    throw (cause as Partial<DOMException>).name === "NotSupportedError"
      ? new BrowserSshKeyFileError(
          "unsupported-kind",
          KEY_FILE_KINDS[kind].sshName,
          { cause },
        )
      : new BrowserSshKeyFileError("not-imported", undefined, { cause });
  }
}

/**
 * The public blob WebCrypto derives from the private half, refused where the
 * file states another key. The derivation is the one step that needs an
 * extractable import, dropped here.
 */
async function derivePublicBlob(
  parsed: ParsedKey,
  signal: AbortSignal | undefined,
): Promise<Bytes> {
  const { kind, statedKeys = [] } = parsed;
  const extractable = await importPrivateKey(parsed, true, signal);
  signal?.throwIfAborted();
  const jwk = await crypto.subtle.exportKey("jwk", extractable);
  const x = Buffer.from(jwk.x ?? "", "base64");
  if (kind === "ed25519") {
    if (!statedKeys.every((key) => sameBytes(key, x))) throw damaged();
    return sshPublicKeyBlob(kind, sshString(x));
  }
  const y = Buffer.from(jwk.y ?? "", "base64");
  const point = concatBytes(new Uint8Array([4]), x, y);
  const compressed = concatBytes(
    new Uint8Array([2 + (y[y.length - 1] & 1)]),
    x,
  );
  if (
    !statedKeys.every(
      (key) => sameBytes(key, point) || sameBytes(key, compressed),
    )
  )
    throw damaged();
  return sshPublicKeyBlob(
    kind,
    sshString(new TextEncoder().encode(curveName(kind))),
    sshString(point),
  );
}

/**
 * Read an SSH private key file: OpenSSH's own format, PKCS#8, PKCS#1 or SEC1,
 * with or without a passphrase. The key it gives is not extractable, and
 * nothing of the file or the passphrase is written anywhere. The buffers this
 * read makes are overwritten when it ends. One that `signal` ends rejects at
 * once and takes no step after the one under way.
 *
 * @throws {BrowserSshKeyFileError} where the file is refused, before anything
 *   is sent.
 * @throws {BcryptWorkerFailedError} where the page cannot run its worker.
 */
export async function readSshKeyFile(
  keyFile: Blob,
  options: ReadSshKeyFileOptions = {},
): Promise<KeyFileKeyPair> {
  const { signal, deriveBcryptKey = bcryptPbkdfInWorker } = options;
  signal?.throwIfAborted();
  if (keyFile.size > KEY_FILE_MAX_BYTES)
    throw new BrowserSshKeyFileError("too-large");
  const secrets = new SecretBuffers();
  const read = async (): Promise<KeyFileKeyPair> => {
    try {
      const content = await keyFile.arrayBuffer().catch(() => {
        throw new BrowserSshKeyFileError("unreadable");
      });
      const bytes = secrets.hold(new Uint8Array(content));
      signal?.throwIfAborted();
      const passphrase = secrets.hold(
        new TextEncoder().encode(options.passphrase),
      );
      const parsed = await parseKeyFile(new TextDecoder().decode(bytes), {
        passphrase: passphrase.length === 0 ? undefined : passphrase,
        signal,
        secrets,
        deriveBcryptKey,
      });
      const blob =
        parsed.checkedBlob ?? (await derivePublicBlob(parsed, signal));
      if (
        parsed.statedBlob !== undefined &&
        !sameBytes(parsed.statedBlob, blob)
      )
        throw damaged();
      return new KeyFileKeyPair(
        parsed.kind,
        await importPrivateKey(parsed, false, signal),
        blob,
        parsed.kind === "rsa"
          ? await importPrivateKey(
              parsed,
              false,
              signal,
              RSA_SHA256.importParams,
            )
          : undefined,
      );
    } catch (error) {
      signal?.throwIfAborted();
      // What WebCrypto or a parser throws states no next step.
      throw error instanceof BrowserSshKeyFileError ||
        error instanceof BcryptWorkerFailedError
        ? error
        : damaged();
    } finally {
      secrets.clear();
    }
  };
  return await untilAborted(read(), signal);
}

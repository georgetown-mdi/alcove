// OpenBSD's bcrypt_pbkdf, the key derivation of an encrypted OpenSSH private
// key file, over WebCrypto's SHA-512. WebCrypto has no bcrypt. It holds its
// thread for about 10 ms a round, so the page runs it in
// ../../workers/bcryptPbkdf.worker.ts.

const P_WORDS = 18;
const S_WORDS = 4 * 256;
const HASH_BYTES = 32;
const MAGIC = new TextEncoder().encode("OxychromaticBlowfishSwatDynamite");

/** What one derivation takes. */
export interface BcryptPbkdfRequest {
  passphrase: Uint8Array<ArrayBuffer>;
  salt: Uint8Array<ArrayBuffer>;
  rounds: number;
  /** Bytes to derive. */
  length: number;
}

interface BlowfishState {
  p: Uint32Array;
  s: Uint32Array;
}

/** arctan(1 / x) in fixed point, `one` being 1. */
function arctanOfInverse(x: bigint, one: bigint): bigint {
  const square = x * x;
  let term = one / x;
  let sum = term;
  for (let n = 3n, sign = -1n; term > 0n; n += 2n, sign = -sign) {
    term /= square;
    sum += (sign * term) / n;
  }
  return sum;
}

/** Blowfish's starting tables: the first bits of the fraction of pi, by
 * Machin's formula. */
function computeInitialState(): BlowfishState {
  const words = P_WORDS + S_WORDS;
  const guardBits = 64n;
  const one = 1n << (BigInt(words * 32) + guardBits);
  const pi = 4n * (4n * arctanOfInverse(5n, one) - arctanOfInverse(239n, one));
  const hex = ((pi - 3n * one) >> guardBits)
    .toString(16)
    .padStart(words * 8, "0");
  const table = Uint32Array.from({ length: words }, (_, i) =>
    Number.parseInt(hex.slice(i * 8, i * 8 + 8), 16),
  );
  return { p: table.slice(0, P_WORDS), s: table.slice(P_WORDS) };
}

let initialState: BlowfishState | undefined;

/** Encrypt the two words of `block` at `at` in place. */
function encipher({ p, s }: BlowfishState, block: Uint32Array, at: number) {
  const f = (word: number) =>
    ((s[word >>> 24] + s[256 + ((word >>> 16) & 255)]) ^
      s[512 + ((word >>> 8) & 255)]) +
    s[768 + (word & 255)];
  let left = block[at] ^ p[0];
  let right = block[at + 1];
  for (let round = 1; round <= 16; round += 2) {
    right ^= f(left) ^ p[round];
    left ^= f(right) ^ p[round + 1];
  }
  block[at] = right ^ p[17];
  block[at + 1] = left;
}

/** Blowfish's key schedule, with `salt` mixed in where given. */
function expandKey(
  state: BlowfishState,
  key: Uint32Array,
  salt?: Uint32Array,
): void {
  for (let i = 0; i < P_WORDS; i += 1) state.p[i] ^= key[i % key.length];
  const block = new Uint32Array(2);
  let saltAt = 0;
  for (const table of [state.p, state.s])
    for (let i = 0; i < table.length; i += 2) {
      if (salt !== undefined) {
        block[0] ^= salt[saltAt];
        block[1] ^= salt[saltAt + 1];
        saltAt = (saltAt + 2) % salt.length;
      }
      encipher(state, block, 0);
      table.set(block, i);
    }
}

function bigEndianWords(bytes: Uint8Array): Uint32Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return Uint32Array.from({ length: bytes.length / 4 }, (_, i) =>
    view.getUint32(i * 4),
  );
}

/** bcrypt's hash of 64 bytes of password under 64 of salt, 32 bytes long. */
function bcryptHash(
  password: Uint32Array,
  saltBytes: Uint8Array,
): Uint8Array<ArrayBuffer> {
  initialState ??= computeInitialState();
  const state = { p: initialState.p.slice(), s: initialState.s.slice() };
  const salt = bigEndianWords(saltBytes);
  expandKey(state, password, salt);
  for (let i = 0; i < 64; i += 1) {
    expandKey(state, salt);
    expandKey(state, password);
  }
  const text = bigEndianWords(MAGIC);
  for (let i = 0; i < 64; i += 1)
    for (let at = 0; at < text.length; at += 2) encipher(state, text, at);
  const hash = new Uint8Array(HASH_BYTES);
  const view = new DataView(hash.buffer);
  text.forEach((word, i) => view.setUint32(i * 4, word, true));
  for (const words of [state.p, state.s, salt, text]) words.fill(0);
  return hash;
}

async function sha512(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-512", bytes));
}

/**
 * `length` bytes derived from the passphrase and salt, as OpenSSH derives an
 * encrypted key file's cipher key. The caller bounds `rounds`.
 */
export async function bcryptPbkdf({
  passphrase,
  salt,
  rounds,
  length,
}: BcryptPbkdfRequest): Promise<Uint8Array<ArrayBuffer>> {
  const passwordHash = await sha512(passphrase);
  const password = bigEndianWords(passwordHash);
  const derived = new Uint8Array(length);
  const blocks = Math.ceil(length / HASH_BYTES);
  for (let block = 0; block < blocks; block += 1) {
    const counted = new Uint8Array(salt.length + 4);
    counted.set(salt);
    new DataView(counted.buffer).setUint32(salt.length, block + 1);
    let hash = bcryptHash(password, await sha512(counted));
    const sum = hash.slice();
    for (let round = 1; round < rounds; round += 1) {
      const next = bcryptHash(password, await sha512(hash));
      hash.fill(0);
      hash = next;
      for (let i = 0; i < HASH_BYTES; i += 1) sum[i] ^= hash[i];
    }
    // Each block's bytes are spread over the whole output, not laid in a run.
    for (let i = 0; block + i * blocks < length; i += 1)
      derived[block + i * blocks] = sum[i];
    hash.fill(0);
    sum.fill(0);
  }
  passwordHash.fill(0);
  password.fill(0);
  return derived;
}

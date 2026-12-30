// The byte formats a private key file is made of: SSH's length-prefixed fields
// (RFC 4251, section 5) and the part of DER that PKCS#1, SEC1 and PKCS#8 use.

import { BrowserSshKeyFileError } from "./browserSshErrors";

/** Bytes in a buffer of their own, which WebCrypto and a `Blob` take. */
export type Bytes = Uint8Array<ArrayBuffer>;

/** `parts` in one new buffer. */
export function concatBytes(...parts: ReadonlyArray<Uint8Array>): Bytes {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** Whether two public values are the same bytes; not constant-time. */
export function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return (
    left.length === right.length && left.every((byte, i) => byte === right[i])
  );
}

/** An unsigned big-endian number without its leading zeros. */
export function withoutLeadingZeros(number: Uint8Array): Uint8Array {
  const start = number.findIndex((byte) => byte !== 0);
  return start === -1 ? number.subarray(number.length) : number.subarray(start);
}

/** The buffers of one read that hold secrets, overwritten together. */
export class SecretBuffers {
  readonly #held: Array<Uint8Array> = [];

  /** Remember `buffer` for {@link clear}, and return it. */
  hold<T extends Uint8Array>(buffer: T): T {
    this.#held.push(buffer);
    return buffer;
  }

  /** Overwrite every buffer held with zeros. One transferred to a worker is
   * empty here, and filling it throws. */
  clear(): void {
    for (const buffer of this.#held.splice(0))
      if (buffer.length > 0) buffer.fill(0);
  }
}

/** Reads SSH fields in order; a field past the end is a damaged file. */
export class SshFieldReader {
  #at = 0;
  constructor(private readonly bytes: Uint8Array) {}

  uint32(): number {
    const field = this.take(4);
    return new DataView(field.buffer, field.byteOffset, 4).getUint32(0);
  }

  string(): Uint8Array {
    return this.take(this.uint32());
  }

  /** A name field: the characters SSH names use, and no others. */
  name(): string {
    const name = String.fromCharCode(...this.string().subarray(0, 65));
    if (!/^[\w@.+-]{1,64}$/.test(name))
      throw new BrowserSshKeyFileError("damaged");
    return name;
  }

  /** Every byte after the last field read. */
  rest(): Uint8Array {
    return this.take(this.bytes.length - this.#at);
  }

  private take(length: number): Uint8Array {
    if (length > this.bytes.length - this.#at)
      throw new BrowserSshKeyFileError("damaged");
    this.#at += length;
    return this.bytes.subarray(this.#at - length, this.#at);
  }
}

/** The DER tags a private key file uses. */
export const DER = {
  integer: 0x02,
  null: 0x05,
  bitString: 0x03,
  octetString: 0x04,
  objectIdentifier: 0x06,
  sequence: 0x30,
} as const;

/**
 * Reads the DER elements of one level in order. Each call names the one tag it
 * takes and a nested element gets a reader of its own, so the depth read is the
 * caller's, never the file's.
 */
export class DerReader {
  #at = 0;
  constructor(private readonly bytes: Uint8Array) {}

  get atEnd(): boolean {
    return this.#at === this.bytes.length;
  }

  nextIs(tag: number): boolean {
    return this.bytes[this.#at] === tag;
  }

  /** Refuse an element left over: damage can turn a stated public key, which
   * the private one is checked against, into one with an unknown tag. */
  end(): void {
    if (!this.atEnd) throw new BrowserSshKeyFileError("damaged");
  }

  /** The end of an algorithm's fields where it takes no parameters: nothing,
   * or a NULL. */
  noParameters(): void {
    if (this.nextIs(DER.null) && this.take(DER.null).length > 0)
      throw new BrowserSshKeyFileError("damaged");
    this.end();
  }

  /** The contents of the next element, which must have `tag` and be the last. */
  takeLast(tag: number): Uint8Array {
    const contents = this.take(tag);
    this.end();
    return contents;
  }

  /** The contents of the next element, which must have `tag`. */
  take(tag: number): Uint8Array {
    const first = this.bytes.at(this.#at + 1);
    if (!this.nextIs(tag) || first === undefined)
      throw new BrowserSshKeyFileError("damaged");
    const lengthBytes = first < 0x80 ? 0 : first & 0x7f;
    const start = this.#at + 2 + lengthBytes;
    // The size bound on the file leaves no element needing four length bytes.
    if (first === 0x80 || lengthBytes > 3 || start > this.bytes.length)
      throw new BrowserSshKeyFileError("damaged");
    const length =
      first < 0x80
        ? first
        : this.bytes
            .subarray(this.#at + 2, start)
            .reduce((value, byte) => value * 256 + byte, 0);
    if (length > this.bytes.length - start)
      throw new BrowserSshKeyFileError("damaged");
    this.#at = start + length;
    return this.bytes.subarray(start, this.#at);
  }

  sequence(): DerReader {
    return new DerReader(this.take(DER.sequence));
  }

  octetString(): Uint8Array {
    return this.take(DER.octetString);
  }

  /** A non-negative integer's bytes, without leading zeros. */
  unsignedInteger(): Uint8Array {
    const contents = this.take(DER.integer);
    if (contents.length === 0 || contents[0] >= 0x80)
      throw new BrowserSshKeyFileError("damaged");
    return withoutLeadingZeros(contents);
  }

  /** A count; one past 32 bits is given as infinite. */
  count(): number {
    const bytes = this.unsignedInteger();
    return bytes.length > 4
      ? Infinity
      : bytes.reduce((value, byte) => value * 256 + byte, 0);
  }

  /** An object identifier in dotted form. */
  objectIdentifier(): string {
    const arcs: Array<number> = [];
    let arc = 0;
    for (const byte of this.take(DER.objectIdentifier)) {
      arc = arc * 128 + (byte & 0x7f);
      if (byte >= 0x80) continue;
      arcs.push(arc);
      arc = 0;
    }
    const [head = 0, ...rest] = arcs;
    const first = Math.min(2, Math.floor(head / 40));
    return [first, head - first * 40, ...rest].join(".");
  }
}

/** One DER element. */
export function derElement(
  tag: number,
  ...contents: ReadonlyArray<Uint8Array>
): Bytes {
  const body = concatBytes(...contents);
  const { length } = body;
  const lengthBytes =
    length < 0x80
      ? [length]
      : length < 0x100
        ? [0x81, length]
        : length < 0x1_0000
          ? [0x82, length >> 8, length & 0xff]
          : [0x83, length >> 16, (length >> 8) & 0xff, length & 0xff];
  const element = concatBytes(new Uint8Array([tag, ...lengthBytes]), body);
  body.fill(0);
  return element;
}

/** A DER integer from an unsigned big-endian number. */
export function derUnsignedInteger(number: Uint8Array): Bytes {
  const magnitude = withoutLeadingZeros(number);
  return magnitude.length === 0 || magnitude[0] >= 0x80
    ? derElement(DER.integer, new Uint8Array(1), magnitude)
    : derElement(DER.integer, magnitude);
}

/** A DER object identifier from its dotted form. */
export function derObjectIdentifier(dotted: string): Bytes {
  const [first, second, ...rest] = dotted.split(".").map(Number);
  const bytes = [first * 40 + second, ...rest].flatMap((arc) => {
    const digits = [arc & 0x7f];
    for (let left = arc >> 7; left > 0; left >>= 7)
      digits.unshift((left & 0x7f) | 0x80);
    return digits;
  });
  return derElement(DER.objectIdentifier, new Uint8Array(bytes));
}

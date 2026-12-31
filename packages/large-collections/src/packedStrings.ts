/** The consecutive indices whose strings share one block of bytes. */
const BLOCK_ENTRIES = 2 ** 14;

/** The most UTF-16 code units of a string held in a block. A longer one has
 * bytes of its own. */
const LONGEST_IN_BLOCK = 2 ** 13 - 1;

/** The most bytes a string in a block takes: a length prefix of at most two
 * bytes, and at most two bytes a code unit. */
const MOST_ENTRY_BYTES = 2 + 2 * LONGEST_IN_BLOCK;

/**
 * The most bytes a block can hold. The place of a string in its block is
 * stored in 32 bits, so this stays under 2^32 whatever the strings are, and a
 * list's total size has no limit of its own.
 *
 * @internal
 */
export const MOST_BLOCK_BYTES = 1 + BLOCK_ENTRIES * MOST_ENTRY_BYTES;

/** The units one `String.fromCharCode` call is given: it takes them as
 * arguments, and too many overflow the stack. */
const DECODED_AT_ONCE = 2 ** 13;

const SMALLEST_BLOCK_ENTRIES = 2 ** 6;
const SMALLEST_BLOCK_BYTES = 2 ** 8;

interface Block {
  /** Where each string's length prefix begins; 0 where none is held. */
  starts: Uint32Array;
  bytes: Uint8Array;
  used: number;
}

interface LongString {
  readonly bytes: Uint8Array;
  readonly wide: boolean;
}

/**
 * Strings by index, held as bytes outside the JavaScript heap: a string costs
 * its characters and about five bytes. Code units are kept as they are, one
 * byte each, or two each in a string that has one over 0xff, so any string is
 * read back exactly, an unpaired surrogate included. Every read makes a new
 * string.
 */
export class PackedStrings {
  private readonly blocks: Array<Block | undefined> = [];
  private readonly long = new Map<number, LongString>();
  private newest: Block | undefined;
  private heldCharacterBytes = 0;

  /** What {@link characterBytes} gives for the strings held, in all. */
  get characterBytes(): number {
    return this.heldCharacterBytes;
  }

  /** The string at `index`, or `undefined` where none is set. */
  get(index: number): string | undefined {
    const block = this.blocks[Math.floor(index / BLOCK_ENTRIES)];
    let at = block?.starts[index % BLOCK_ENTRIES] ?? 0;
    if (block === undefined || at === 0) {
      const long = this.long.get(index);
      return long && decodeLong(long);
    }
    const { bytes } = block;
    let prefix = bytes[at++];
    if (prefix >= 0x80) prefix = (prefix & 0x7f) | (bytes[at++] << 7);
    return decode(bytes, at, prefix >> 1, (prefix & 1) === 1);
  }

  /** Hold `value` at `index`. Throws where a string is already held there:
   * every string in a block keeps its bytes, so {@link MOST_BLOCK_BYTES} bounds
   * a block only while each index is set once. */
  set(index: number, value: string): void {
    const position = Math.floor(index / BLOCK_ENTRIES);
    const slot = index % BLOCK_ENTRIES;
    const start = this.blocks[position]?.starts[slot] ?? 0;
    if (start !== 0 || this.long.has(index))
      throw new Error(`a string is already held at index ${index}`);
    const { length } = value;
    const wide = isWide(value);
    this.heldCharacterBytes += wide ? length * 2 : length;
    if (length > LONGEST_IN_BLOCK) {
      const bytes = new Uint8Array(wide ? length * 2 : length);
      encode(value, wide, bytes, 0);
      this.long.set(index, { bytes, wide });
      return;
    }
    const block = this.blockAt(position);
    if (slot >= block.starts.length) {
      const starts = new Uint32Array(
        Math.min(BLOCK_ENTRIES, Math.max(slot + 1, block.starts.length * 2)),
      );
      starts.set(block.starts);
      block.starts = starts;
    }
    const needed = block.used + 2 + (wide ? length * 2 : length);
    if (needed > block.bytes.length)
      resize(block, Math.max(needed, Math.ceil(block.bytes.length * 1.5)));
    const { bytes } = block;
    let at = block.used;
    block.starts[slot] = at;
    const prefix = length * 2 + (wide ? 1 : 0);
    if (prefix < 0x80) bytes[at++] = prefix;
    else {
      bytes[at++] = (prefix & 0x7f) | 0x80;
      bytes[at++] = prefix >> 7;
    }
    block.used = encode(value, wide, bytes, at);
  }

  // Strings mostly arrive in order of index, so the block before a new one is
  // taken as full: its spare bytes are freed, and it sizes the new one.
  private blockAt(position: number): Block {
    const held = this.blocks[position];
    if (held !== undefined) return held;
    const before = this.newest;
    if (before !== undefined) resize(before, before.used);
    this.newest = {
      starts: new Uint32Array(before ? BLOCK_ENTRIES : SMALLEST_BLOCK_ENTRIES),
      bytes: new Uint8Array(
        before ? Math.ceil(before.used * 1.05) : SMALLEST_BLOCK_BYTES,
      ),
      used: 1,
    };
    this.blocks[position] = this.newest;
    return this.newest;
  }
}

function resize(block: Block, size: number): void {
  const bytes = new Uint8Array(size);
  bytes.set(block.bytes.subarray(0, block.used));
  block.bytes = bytes;
}

/** The bytes the characters of `value` take: one a UTF-16 code unit, or two
 * in a string that has one over 0xff. */
export function characterBytes(value: string): number {
  return isWide(value) ? value.length * 2 : value.length;
}

function isWide(value: string): boolean {
  for (let i = 0; i < value.length; i++)
    if (value.charCodeAt(i) > 0xff) return true;
  return false;
}

/** Write `value` into `bytes` from `at`, and return where it ends. */
function encode(
  value: string,
  wide: boolean,
  bytes: Uint8Array,
  at: number,
): number {
  for (let i = 0; i < value.length; i++) {
    const unit = value.charCodeAt(i);
    bytes[at++] = unit;
    if (wide) bytes[at++] = unit >> 8;
  }
  return at;
}

function decode(
  bytes: Uint8Array,
  at: number,
  length: number,
  wide: boolean,
): string {
  const units = new Array<number>(length);
  for (let i = 0; i < length; i++)
    units[i] = wide ? bytes[at++] | (bytes[at++] << 8) : bytes[at++];
  return String.fromCharCode.apply(null, units);
}

function decodeLong({ bytes, wide }: LongString): string {
  const unitBytes = wide ? 2 : 1;
  const length = bytes.length / unitBytes;
  let value = "";
  for (let from = 0; from < length; from += DECODED_AT_ONCE)
    value += decode(
      bytes,
      from * unitBytes,
      Math.min(DECODED_AT_ONCE, length - from),
      wide,
    );
  return value;
}

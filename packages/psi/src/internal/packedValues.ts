import { InternalConsistencyError } from "@alcove/errors/errors";

import { utf8Length } from "./utf8Length.ts";

/**
 * A round's values as the engine reads them: their number, a run of them, and
 * each in turn. An array of strings is one.
 */
export interface RoundValues extends Iterable<string> {
  readonly length: number;
  slice(start?: number, end?: number): RoundValues;
}

/**
 * A round's values in two buffers of their own, which can move to the PSI
 * worker: their UTF-8 bytes end to end, and where each value begins, then
 * where the last ends.
 */
export interface PackedValues {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly starts: Float64Array<ArrayBuffer>;
}

const UTF8 = new TextEncoder();

/**
 * `values` packed into new buffers, each value encoded as `TextEncoder`
 * encodes it, so an unpaired surrogate becomes U+FFFD. `values` is only read.
 */
export function packValues(values: RoundValues): PackedValues {
  if (values instanceof PackedRoundValues) return values.copyPacked();
  const starts = new Float64Array(values.length + 1);
  let used = 0;
  let index = 0;
  for (const value of values) {
    used += utf8Length(value);
    index += 1;
    starts[index] = used;
  }
  const bytes = new Uint8Array(used);
  index = 0;
  for (const value of values) {
    writeUtf8(value, bytes, starts[index]!, starts[index + 1]!);
    index += 1;
  }
  return { bytes, starts };
}

// Writes `value` into `bytes` from `start` to `end`, its UTF-8 length apart.
function writeUtf8(
  value: string,
  bytes: Uint8Array,
  start: number,
  end: number,
): void {
  if (end - start === value.length) {
    for (let i = 0; i < value.length; i++)
      bytes[start + i] = value.charCodeAt(i);
    return;
  }
  const { read } = UTF8.encodeInto(value, bytes.subarray(start, end));
  if (read !== value.length)
    throw new InternalConsistencyError(
      "a round's value takes more bytes than it was measured at",
    );
}

/** Packed values read in place; a run of them reads the same buffers. */
export class PackedRoundValues implements RoundValues {
  private readonly packed: PackedValues;

  constructor(packed: PackedValues) {
    this.packed = packed;
  }

  get length(): number {
    return this.packed.starts.length - 1;
  }

  slice(start = 0, end = this.length): PackedRoundValues {
    const from = Math.min(start, this.length);
    const to = Math.max(from, Math.min(end, this.length));
    return new PackedRoundValues({
      bytes: this.packed.bytes,
      starts: this.packed.starts.subarray(from, to + 1),
    });
  }

  *[Symbol.iterator](): Generator<string> {
    const { bytes, starts } = this.packed;
    const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
    for (let index = 0; index < this.length; index += 1)
      yield decoder.decode(bytes.subarray(starts[index], starts[index + 1]));
  }

  /** These values in new buffers that hold no others. */
  copyPacked(): PackedValues {
    const { bytes, starts } = this.packed;
    const first = starts[0]!;
    return {
      bytes: bytes.slice(first, starts[this.length]),
      starts: starts.map((start) => start - first),
    };
  }
}

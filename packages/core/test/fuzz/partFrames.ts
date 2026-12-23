// The part framing a PSI set and a matched-record list share, written from
// docs/spec/LINKAGE_MESSAGES.md rather than from the code under fuzz: builders
// of conforming frames, a strict reference reader of each, and the mutations.

import { Buffer } from "node:buffer";

import { REFUSED, WAITING } from "./harness.ts";

import type { Ending, Random } from "./harness.ts";

const HEADER_BYTES = 16;
const PREFIX_BYTES = 8;

/** Whole numbers at the edges of the fields and arrays a reader keeps. */
export const EDGE_WORDS = [
  0, 1, 2, 255, 0x7fff_ffff, 0x8000_0000, 0xffff_fffe, 0xffff_ffff,
];

/** The words of each layout tag: its fixed columns, and a list per entry. */
export const LAYOUTS: Readonly<
  Record<number, { readonly columns: number; readonly ragged: boolean }>
> = {
  1: { columns: 1, ragged: false },
  2: { columns: 0, ragged: false },
  3: { columns: 1, ragged: false },
  4: { columns: 0, ragged: true },
  5: { columns: 1, ragged: true },
  6: { columns: 1, ragged: false },
  7: { columns: 2, ragged: false },
};

/** One entry of a word list: its fixed columns, then its own list. */
export interface WordEntry {
  readonly columns: ReadonlyArray<number>;
  readonly values: ReadonlyArray<number>;
}

// --- conforming frames -------------------------------------------------------

function part(
  index: number,
  count: number,
  total: number,
  body: Uint8Array,
): Uint8Array {
  const frame = Buffer.alloc(HEADER_BYTES + body.byteLength);
  frame.writeUInt32BE(index, 0);
  frame.writeUInt32BE(count, 4);
  frame.writeBigUInt64BE(BigInt(total), 8);
  frame.set(body, HEADER_BYTES);
  return new Uint8Array(frame);
}

// `size` cut into at most `most` runs of at least one, or one empty run.
function cuts(random: Random, size: number, most: number): Array<number> {
  const ends = new Set([size]);
  for (let cut = random.below(most); cut > 0; cut--)
    if (size > 1) ends.add(random.between(1, size - 1));
  return [...ends].sort((a, b) => a - b);
}

/** The frames that send `set`, cut into parts at random. */
export function setFrames(random: Random, set: Uint8Array): Array<Uint8Array> {
  const ends = cuts(random, set.byteLength, 4);
  return ends.map((end, index) =>
    part(
      index,
      ends.length,
      set.byteLength,
      set.subarray(ends[index - 1] ?? 0, end),
    ),
  );
}

/**
 * The frames that send `entries` under layout `firstTag`, cut at random. Under
 * a second tag the parts after the first take that one, which no reader admits.
 */
export function listFrames(
  random: Random,
  firstTag: number,
  entries: ReadonlyArray<WordEntry>,
  laterTag = firstTag,
): Array<Uint8Array> {
  const ends = cuts(random, entries.length, 4);
  return ends.map((end, index) => {
    const tag = index === 0 ? firstTag : laterTag;
    const { columns, ragged } = LAYOUTS[tag]!;
    const held = entries.slice(ends[index - 1] ?? 0, end);
    const words = [tag, held.length];
    for (let column = 0; column < columns; column++)
      for (const entry of held) words.push(entry.columns[column]!);
    if (ragged) {
      for (const entry of held) words.push(entry.values.length);
      for (const entry of held) words.push(...entry.values);
    }
    const body = Buffer.alloc(4 * words.length);
    words.forEach((word, at) => body.writeUInt32LE(word >>> 0, 4 * at));
    return part(index, ends.length, entries.length, body);
  });
}

// --- the reference readers ---------------------------------------------------

/** A place in a script of frames that several messages are read from. */
export interface FrameCursor {
  readonly frames: ReadonlyArray<unknown>;
  at: number;
}

/** The next frame's bytes, "end" past the last, or "other" for no bytes. */
export function nextBytes(cursor: FrameCursor): Buffer | "end" | "other" {
  if (cursor.at >= cursor.frames.length) return "end";
  const frame = cursor.frames[cursor.at++];
  if (frame instanceof ArrayBuffer) return Buffer.from(frame);
  return ArrayBuffer.isView(frame)
    ? Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength)
    : "other";
}

// Reads the parts of one message, handing each body to `takeBody`, which
// returns the units it holds or undefined for a body to refuse.
function referenceParts(
  cursor: FrameCursor,
  maxTotal: bigint,
  takeBody: (
    body: Buffer,
    remaining: number,
    count: number,
  ) => number | undefined,
): Ending {
  let count = 1;
  let total = 0n;
  let filled = 0;
  for (let expected = 0; expected < count; expected++) {
    const frame = nextBytes(cursor);
    if (frame === "end") return WAITING;
    if (frame === "other" || frame.byteLength < HEADER_BYTES) return REFUSED;
    if (frame.readUInt32BE(0) !== expected) return REFUSED;
    const stated = [frame.readUInt32BE(4), frame.readBigUInt64BE(8)] as const;
    if (expected === 0) {
      [count, total] = stated;
      const most = total === 0n ? 1n : total;
      if (total > maxTotal || count < 1 || BigInt(count) > most) return REFUSED;
    } else if (stated[0] !== count || stated[1] !== total) return REFUSED;
    const remaining = Number(total) - filled;
    const units = takeBody(frame.subarray(HEADER_BYTES), remaining, count);
    if (units === undefined || units > remaining) return REFUSED;
    if (units === 0 && total > 0n) return REFUSED;
    filled += units;
  }
  return filled === Number(total)
    ? { kind: "accepted", value: undefined }
    : REFUSED;
}

/**
 * The reference reader of a PSI set of at most `maxBytes` bytes. `admits`, for
 * a set its reader checks as the parts arrive, is given the bytes held after
 * each part and the set's declared length.
 */
export function referenceSet(
  cursor: FrameCursor,
  maxBytes: number,
  admits: (held: Buffer, declaredBytes: number) => boolean = () => true,
): Ending {
  const pieces: Array<Buffer> = [];
  const ending = referenceParts(cursor, BigInt(maxBytes), (body, remaining) => {
    const before = Buffer.concat(pieces);
    pieces.push(body);
    return admits(Buffer.concat(pieces), before.byteLength + remaining)
      ? body.byteLength
      : undefined;
  });
  return ending.kind === "accepted"
    ? { kind: "accepted", value: new Uint8Array(Buffer.concat(pieces)) }
    : ending;
}

/** What a receiver admits of one word list. */
export interface ListRules {
  readonly tags: ReadonlyArray<number>;
  readonly maxEntries: number | bigint;
  /** The most bytes one entry takes, where each part is held to it. */
  readonly entryBytes?: number;
  /** The most bytes all the parts take, given the part count. */
  readonly listBytes?: (parts: number) => number;
}

/** A word list as the reference reads it. */
export interface ReferenceList {
  readonly tag: number;
  readonly entries: Array<{ columns: Array<number>; values: Array<number> }>;
}

/** The reference reader of a word list. */
export function referenceList(cursor: FrameCursor, rules: ListRules): Ending {
  const list: ReferenceList = { tag: 0, entries: [] };
  let tag: number | undefined;
  let held = 0;
  const ending = referenceParts(
    cursor,
    BigInt(rules.maxEntries),
    (body, remaining, count) => {
      const partBytes = HEADER_BYTES + body.byteLength;
      if (
        rules.entryBytes !== undefined &&
        partBytes > HEADER_BYTES + PREFIX_BYTES + remaining * rules.entryBytes
      )
        return undefined;
      if (rules.listBytes !== undefined) {
        held += partBytes;
        if (held > rules.listBytes(count)) return undefined;
      }
      if (body.byteLength < PREFIX_BYTES || body.byteLength % 4 !== 0)
        return undefined;
      const words = Array.from({ length: body.byteLength / 4 }, (_, at) =>
        body.readUInt32LE(4 * at),
      );
      const [partTag, n] = words as [number, number];
      if (!rules.tags.includes(partTag) || (tag ?? partTag) !== partTag)
        return undefined;
      tag = partTag;
      const { columns, ragged } = LAYOUTS[partTag]!;
      if (n > remaining || (columns === 0 && !ragged && n > 0))
        return undefined;
      const fixed = 2 + n * (columns + (ragged ? 1 : 0));
      if (fixed > words.length) return undefined;
      const counts = ragged ? words.slice(fixed - n, fixed) : [];
      const valueWords = counts.reduce((sum, length) => sum + length, 0);
      if (fixed + valueWords !== words.length) return undefined;
      let at = fixed;
      for (let entry = 0; entry < n; entry++)
        list.entries.push({
          columns: Array.from(
            { length: columns },
            (_, column) => words[2 + column * n + entry]!,
          ),
          values: words.slice(at, (at += counts[entry] ?? 0)),
        });
      return n;
    },
  );
  return ending.kind === "accepted"
    ? { kind: "accepted", value: { ...list, tag: tag! } }
    : ending;
}

// --- mutations ---------------------------------------------------------------

/** A word near `word`, at an edge, or anywhere. */
export function mutatedWord(random: Random, word: number): number {
  const near = [word - 1, word + 1, word ^ (1 << random.below(31))];
  const drawn = random.chance(0.5)
    ? random.pick(near)
    : random.chance(0.8)
      ? random.pick(EDGE_WORDS)
      : random.below(2 ** 32);
  return drawn >>> 0;
}

const NOT_BINARY: ReadonlyArray<unknown> = [
  null,
  undefined,
  "frame",
  7,
  {},
  [],
  [1, 2, 3],
  { status: "completed" },
  { decision: "abort", abortReasons: [] },
  { byteLength: 64 },
];

type FrameMutation = (random: Random, frames: Array<unknown>) => void;

// Rewrites one binary frame of the script in a copy of its own.
function rewriting(
  rewrite: (random: Random, frame: Buffer) => Uint8Array,
): FrameMutation {
  return (random, frames) => {
    const at = random.below(frames.length);
    const frame = frames[at];
    if (frame instanceof Uint8Array)
      frames[at] = new Uint8Array(rewrite(random, Buffer.from(frame)));
  };
}

// Writes one header field in every frame alike, so the parts still agree.
const restateHeaders: FrameMutation = (random, frames) => {
  const total = random.chance(0.5);
  const binary = frames.filter((frame) => frame instanceof Uint8Array);
  const stated = random.chance(0.7)
    ? random.between(0, binary.length + 2)
    : random.pick(EDGE_WORDS);
  frames.forEach((frame, at) => {
    if (!(frame instanceof Uint8Array) || frame.byteLength < HEADER_BYTES)
      return;
    const copy = Buffer.from(frame);
    if (total)
      copy.writeBigUInt64BE(
        BigInt.asUintN(64, copy.readBigUInt64BE(8) + BigInt(stated)),
        8,
      );
    else copy.writeUInt32BE(stated, 4);
    frames[at] = new Uint8Array(copy);
  });
};

const MUTATIONS: ReadonlyArray<FrameMutation> = [
  restateHeaders,
  // One header field.
  rewriting((random, frame) => {
    const at = 4 * random.below(4);
    if (frame.byteLength >= at + 4)
      frame.writeUInt32BE(mutatedWord(random, frame.readUInt32BE(at)), at);
    return frame;
  }),
  // One word of the body.
  ...Array.from({ length: 3 }, () =>
    rewriting((random, frame) => {
      const words = Math.floor((frame.byteLength - HEADER_BYTES) / 4);
      if (words < 1) return frame;
      const at = HEADER_BYTES + 4 * random.below(words);
      frame.writeUInt32LE(mutatedWord(random, frame.readUInt32LE(at)), at);
      return frame;
    }),
  ),
  // One word of the body over another.
  rewriting((random, frame) => {
    const words = Math.floor((frame.byteLength - HEADER_BYTES) / 4);
    if (words < 2) return frame;
    const from = HEADER_BYTES + 4 * random.below(words);
    frame.copyWithin(HEADER_BYTES + 4 * random.below(words), from, from + 4);
    return frame;
  }),
  rewriting((random, frame) => {
    if (frame.byteLength > 0)
      frame[random.below(frame.byteLength)]! ^= 1 << random.below(8);
    return frame;
  }),
  rewriting((random, frame) =>
    frame.subarray(0, random.below(frame.byteLength + 1)),
  ),
  rewriting((random, frame) =>
    Buffer.concat([frame, random.bytes(random.pick([1, 3, 4, 8, 49]))]),
  ),
  (random, frames) => {
    frames.splice(random.below(frames.length), 1);
  },
  (random, frames) => {
    const at = random.below(frames.length);
    frames.splice(at, 0, frames[at]);
  },
  (random, frames) => {
    const [a, b] = [random.below(frames.length), random.below(frames.length)];
    [frames[a], frames[b]] = [frames[b], frames[a]];
  },
  (random, frames) => {
    frames[random.below(frames.length)] = random.pick(NOT_BINARY);
  },
];

// `items` with one dropped, repeated, moved, or changed.
function changedItems<T>(
  random: Random,
  items: ReadonlyArray<T>,
  change: (item: T) => T,
): Array<T> {
  const changed = [...items];
  if (changed.length === 0) return changed;
  const at = random.below(changed.length);
  const other = random.below(changed.length);
  switch (random.below(4)) {
    case 0:
      changed.splice(at, 1);
      break;
    case 1:
      changed.splice(random.chance(0.5) ? at : other, 0, changed[at]!);
      break;
    case 2:
      [changed[at], changed[other]] = [changed[other]!, changed[at]!];
      break;
    default:
      changed[at] = change(changed[at]!);
  }
  return changed;
}

const nearWord = (random: Random, word: number): number =>
  random.chance(0.7)
    ? Math.max(0, word + random.pick([-1, 1]))
    : random.below(8);

function changedEntry(
  random: Random,
  { columns, values }: WordEntry,
): WordEntry {
  const near = (word: number): number => nearWord(random, word);
  return values.length > 0 && random.chance(0.7)
    ? { columns, values: changedItems(random, values, near) }
    : {
        columns: columns.map((word) =>
          random.chance(0.6) ? near(word) : word,
        ),
        values,
      };
}

const SET_ELEMENT_BYTES = 49;

function changedSet(random: Random, set: Uint8Array): Uint8Array {
  const elements = Array.from(
    { length: Math.floor(set.byteLength / SET_ELEMENT_BYTES) },
    (_, at) =>
      Buffer.from(set).subarray(
        at * SET_ELEMENT_BYTES,
        (at + 1) * SET_ELEMENT_BYTES,
      ),
  );
  const changed = changedItems(random, elements, (element) => {
    const copy = Buffer.from(element);
    copy[0]! ^= 1;
    return copy;
  });
  if (random.chance(0.4)) changed.sort((a, b) => Buffer.compare(a, b));
  return new Uint8Array(Buffer.concat(changed));
}

// A frame with no part header: an index table, or a single-pass reply whose
// two sets come before its record count and table.
function changedTable(random: Random, frame: Uint8Array): Uint8Array {
  const held = Buffer.from(frame);
  let from = 0;
  for (let field = 0; field < 2 && from + 4 <= held.byteLength; field++)
    from += 4 + held.readUInt32LE(from);
  if (from + 4 > held.byteLength || held.byteLength % 4 !== from % 4) from = 0;
  const words = Array.from(
    { length: Math.floor((held.byteLength - from) / 4) },
    (_, at) => held.readInt32LE(from + 4 * at),
  );
  if (words.length === 0) return frame;
  if (random.chance(0.5)) {
    // One record more or fewer, with a table to match at some width.
    const cells = random.between(1, 4);
    if (random.chance(0.6)) {
      words[0]! += 1;
      for (let cell = 0; cell < cells; cell++)
        words.splice(
          random.between(1, words.length),
          0,
          random.chance(0.5) ? 0 : random.pick(words),
        );
    } else {
      words[0]! -= 1;
      words.splice(random.between(1, words.length), cells);
    }
  } else
    words.splice(
      0,
      words.length,
      ...changedItems(random, words, (word) => nearWord(random, word)),
    );
  const tail = Buffer.alloc(4 * words.length);
  words.forEach((word, at) => tail.writeInt32LE(word | 0, 4 * at));
  return new Uint8Array(Buffer.concat([held.subarray(0, from), tail]));
}

/**
 * `frames` with one whole message read, changed as a sender could have
 * composed it, and cut into parts afresh, so the change reaches the checks
 * past the framing.
 */
function recomposed(
  random: Random,
  frames: ReadonlyArray<unknown>,
): Array<unknown> {
  const from = random.below(frames.length);
  const frame = frames[from];
  if (!(frame instanceof Uint8Array)) return [...frames];
  const cursor = { frames, at: from };
  const list = referenceList(cursor, {
    tags: Object.keys(LAYOUTS).map(Number),
    maxEntries: 2 ** 32,
  });
  let composed: Array<Uint8Array>;
  if (list.kind === "accepted") {
    const { tag, entries } = list.value as ReferenceList;
    composed = listFrames(
      random,
      tag,
      changedItems<WordEntry>(random, entries, (entry) =>
        changedEntry(random, entry),
      ),
    );
  } else {
    cursor.at = from;
    const set = referenceSet(cursor, 2 ** 32);
    if (set.kind === "accepted")
      composed = setFrames(random, changedSet(random, set.value as Uint8Array));
    else {
      cursor.at = from + 1;
      composed = [changedTable(random, frame)];
    }
  }
  return [...frames.slice(0, from), ...composed, ...frames.slice(cursor.at)];
}

/** `frames` after up to three mutations; some scripts are left conforming. */
export function mutatedFrames(
  random: Random,
  frames: ReadonlyArray<unknown>,
): Array<unknown> {
  if (frames.length > 0 && random.chance(0.5)) {
    let changed = recomposed(random, frames);
    if (random.chance(0.2) && changed.length > 0)
      changed = recomposed(random, changed);
    return delivered(random, changed);
  }
  const mutated = [...frames];
  for (let left = random.pick([0, 1, 1, 1, 2, 3]); left > 0; left--)
    if (mutated.length > 0) random.pick(MUTATIONS)(random, mutated);
  return delivered(random, mutated);
}

/**
 * `frames` as a transport may hand them over: some as an `ArrayBuffer`, some
 * as a view that starts at an odd offset of a larger buffer.
 */
export function delivered(
  random: Random,
  frames: ReadonlyArray<unknown>,
): Array<unknown> {
  return frames.map((frame) => {
    if (!(frame instanceof Uint8Array) || random.chance(0.6)) return frame;
    if (random.chance(0.5)) return new Uint8Array(frame).buffer;
    const around = new Uint8Array(frame.byteLength + 8).fill(0xa5);
    around.set(frame, 3);
    return around.subarray(3, 3 + frame.byteLength);
  });
}

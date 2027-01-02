// What every fuzz target shares: the seeded generator, the connection that
// plays a partner's frames, and the one place a reader is run and its ending
// is sorted into the endings a reader may have. Any other ending, and any
// allocation out of proportion to the frames read, is a finding.

import { ConnectionError, UsageError } from "@alcove/errors/errors";
import { classifyFailure } from "@alcove/connection/failureClass";
import { mulberry32 } from "@alcove/testkit/mulberry32";

import type { MessageConnection } from "@alcove/connection/messageConnection";

/** A reader broke one of the rules the harness holds it to. */
export class Finding extends Error {}

/**
 * How a reader may end: with a value, with its typed refusal of the partner's
 * bytes, with this party's own stated limit, or asking for a frame past the
 * last one the script holds.
 */
export type Ending =
  | { readonly kind: "accepted"; readonly value: unknown }
  | { readonly kind: "refused"; readonly message?: string }
  | { readonly kind: "own-limit" }
  | { readonly kind: "waiting" };

export const REFUSED: Ending = { kind: "refused" };
export const WAITING: Ending = { kind: "waiting" };
export const OWN_LIMIT: Ending = { kind: "own-limit" };

/** One reader class under fuzz. */
export interface FuzzTarget {
  readonly name: string;
  /** The files whose readers it drives, from the repository root. */
  readonly sources: ReadonlyArray<string>;
  /** The cases one seed runs in a pull request. */
  readonly pullRequestCases: number;
  /** Builds the state every case of `seed` shares, before the first one. */
  prepare?(seed: number): Promise<void>;
  /** Runs one case, throwing on a finding, and returns how the reader ended. */
  run(random: Random): Promise<Ending["kind"]>;
}

/** Seeded draws: the same seed gives the same case. */
export class Random {
  private readonly next: () => number;

  constructor(seed: number) {
    this.next = mulberry32(seed);
  }
  /** A whole number from 0 to `bound` - 1. */
  below(bound: number): number {
    return Math.floor(this.next() * bound);
  }
  /** A whole number from `low` to `high`, both included. */
  between(low: number, high: number): number {
    return low + this.below(high - low + 1);
  }
  chance(probability: number): boolean {
    return this.next() < probability;
  }
  pick<T>(items: ReadonlyArray<T>): T {
    return items[this.below(items.length)]!;
  }
  bytes(length: number): Uint8Array {
    return Uint8Array.from({ length }, () => this.below(256));
  }
  shuffled<T>(items: Iterable<T>): Array<T> {
    const order = [...items];
    for (let last = order.length - 1; last > 0; last--) {
      const at = this.below(last + 1);
      [order[last], order[at]] = [order[at]!, order[last]!];
    }
    return order;
  }
  /** The whole numbers from 0 to `size` - 1, shuffled. */
  permutation(size: number): Array<number> {
    return this.shuffled(Array.from({ length: size }, (_, index) => index));
  }
  /** `count` distinct whole numbers from 0 to `bound` - 1, unordered. */
  distinct(count: number, bound: number): Array<number> {
    return this.permutation(bound).slice(0, count);
  }
}

/** A seed for case `index` of `target` that no neighboring case shares. */
export function caseSeed(seed: number, target: string, index: number): number {
  let hash = 0x811c9dc5 ^ seed;
  for (const text of [target, String(index)])
    for (let at = 0; at < text.length; at++)
      hash = Math.imul(hash ^ text.charCodeAt(at), 0x01000193);
  hash = Math.imul(hash ^ (hash >>> 15), 0x2c1b3c6d);
  return (hash ^ (hash >>> 13)) >>> 0;
}

// --- the allocation count ----------------------------------------------------

let allocatedBytes = 0;

/** Counts `bytes` against the reader now running. */
export function countAllocation(bytes: number): void {
  allocatedBytes += bytes;
}

// An ordinary reader's fixed tables and the few records of a case's own state.
const ALLOCATION_FLOOR_BYTES = 256 * 1024;
const ALLOCATED_PER_FRAME_BYTE = 64;
// Past this one array is refused before it is made, so a run on a small host
// reports the finding rather than ending for lack of memory.
const LARGEST_ARRAY_BYTES = 256 * 1024 * 1024;

/**
 * Replaces the typed array constructors with ones that count the bytes each
 * asks for. Called once, before any reader runs.
 */
export function watchAllocations(): void {
  const scope = globalThis as unknown as Record<string, unknown>;
  for (const name of [
    "Uint8Array",
    "Int32Array",
    "Uint32Array",
    "Float64Array",
    "BigUint64Array",
  ]) {
    const original = scope[name] as typeof Uint8Array;
    const counted: typeof Uint8Array = new Proxy(original, {
      construct(target, args: Array<unknown>, newTarget) {
        const [length] = args;
        if (typeof length === "number") {
          const bytes = length * original.BYTES_PER_ELEMENT;
          // Counted first, so a reader that swallows the throw is still over.
          countAllocation(bytes);
          if (bytes > LARGEST_ARRAY_BYTES)
            throw new Finding(`a reader asked for ${bytes} bytes in one array`);
        }
        return Reflect.construct(
          target,
          args,
          newTarget === counted ? target : newTarget,
        ) as Uint8Array;
      },
    });
    scope[name] = counted;
  }
}

// --- the scripted partner ----------------------------------------------------

const SCRIPT_ENDED = new ConnectionError("the partner sent no more", "closed");

/** A connection whose partner has sent `frames` and sends nothing more. */
export class ScriptedConnection implements MessageConnection {
  readonly sent: Array<unknown> = [];
  read = 0;
  readonly frames: ReadonlyArray<unknown>;
  outboundWebRtcFrameBound?: () => number;

  constructor(frames: ReadonlyArray<unknown>, frameBound?: number) {
    this.frames = frames;
    if (frameBound !== undefined)
      this.outboundWebRtcFrameBound = () => frameBound;
  }
  send(frame: unknown): Promise<void> {
    this.sent.push(frame);
    return Promise.resolve();
  }
  receive(): Promise<unknown> {
    return this.read < this.frames.length
      ? Promise.resolve(this.frames[this.read++])
      : Promise.reject(SCRIPT_ENDED);
  }
  close(): Promise<void> {
    return Promise.resolve();
  }
}

/** The bytes of the binary frames in `frames`. */
export function frameBytes(frames: ReadonlyArray<unknown>): number {
  let bytes = 0;
  for (const frame of frames)
    if (frame instanceof Uint8Array || frame instanceof ArrayBuffer)
      bytes += frame.byteLength;
  return bytes;
}

// --- running a reader --------------------------------------------------------

// A failure that is not a refusal of the partner's bytes, whatever wraps it: a
// finding raised inside an engine call, the engine stopped, a status other than
// "invalid argument", or an error JavaScript itself raised. `@alcove/psi`
// raises each of these unchanged, not as the partner's frame failing to decode.
const ENGINE_INVALID_ARGUMENT = 3;

function faultBehind(error: unknown): string | undefined {
  const seen = new Set<unknown>();
  for (
    let link = error;
    link instanceof Error && !seen.has(link);
    link = link.cause
  ) {
    seen.add(link);
    if (link instanceof Finding) return link.message;
    const { name, code, engineStopped } = link as Error & {
      code?: unknown;
      engineStopped?: unknown;
    };
    if (
      name === "PackedEngineError" &&
      (engineStopped === true || code !== ENGINE_INVALID_ARGUMENT)
    )
      return `the engine failed with status ${String(code)}`;
    if (
      link instanceof WebAssembly.RuntimeError ||
      link instanceof RangeError ||
      link instanceof TypeError ||
      link instanceof ReferenceError ||
      link instanceof SyntaxError
    )
      return `a ${name} is behind the refusal`;
  }
  return undefined;
}

/**
 * Runs one reader over `inputBytes` bytes of partner frames and returns how it
 * ended, throwing a {@link Finding} for an ending no reader may have.
 */
export async function settle(
  inputBytes: number,
  read: () => unknown,
): Promise<Ending> {
  allocatedBytes = 0;
  let ending: Ending;
  try {
    ending = { kind: "accepted", value: await read() };
  } catch (error) {
    if (error instanceof Finding) throw error;
    if (error === SCRIPT_ENDED) ending = WAITING;
    else {
      const fault = faultBehind(error);
      if (fault !== undefined) throw new Finding(fault, { cause: error });
      if (classifyFailure(error) === "partner-refused")
        ending = { kind: "refused", message: (error as Error).message };
      else if (error instanceof UsageError) ending = OWN_LIMIT;
      else
        throw new Finding("the reader ended with an untyped error", {
          cause: error,
        });
    }
  }
  const allowed =
    ALLOCATION_FLOOR_BYTES + ALLOCATED_PER_FRAME_BYTE * inputBytes;
  if (allocatedBytes > allowed)
    throw new Finding(
      `a reader asked for ${allocatedBytes} bytes over ${inputBytes} received`,
    );
  return ending;
}

/** `value` with typed arrays as plain arrays, for a comparison by content. */
function plain(value: unknown): unknown {
  if (ArrayBuffer.isView(value))
    return Array.from(value as unknown as ArrayLike<number>);
  if (value instanceof Map)
    return [...value].map(([key, held]) => [key, plain(held)]);
  if (Array.isArray(value)) return value.map(plain);
  if (typeof value === "object" && value !== null)
    return Object.fromEntries(
      Object.entries(value).map(([key, held]) => [key, plain(held)]),
    );
  return value;
}

/** Whether two values hold the same content. */
export function sameContent(a: unknown, b: unknown): boolean {
  return JSON.stringify(plain(a)) === JSON.stringify(plain(b));
}

/** Throws unless the two engine builds ended one case alike. */
export function expectBuildsAlike(endings: ReadonlyArray<Ending>): void {
  const [first, second] = endings as [Ending, Ending];
  expectEnding(second, first);
  if (
    first.kind === "refused" &&
    second.kind === "refused" &&
    first.message !== second.message
  )
    throw new Finding("the two builds refused one case differently");
}

/** Throws unless `actual` ended as `expected` did, with the same value. */
export function expectEnding(actual: Ending, expected: Ending): void {
  if (actual.kind !== expected.kind)
    throw new Finding(
      `the reader ended ${actual.kind} where the reference is ${expected.kind}` +
        (actual.kind === "refused" ? `: ${actual.message}` : ""),
    );
  if (
    actual.kind === "accepted" &&
    expected.kind === "accepted" &&
    !sameContent(actual.value, expected.value)
  )
    throw new Finding(
      `the reader returned ${JSON.stringify(plain(actual.value))} where the ` +
        `reference is ${JSON.stringify(plain(expected.value))}`,
    );
}

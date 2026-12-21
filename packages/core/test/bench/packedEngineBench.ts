import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import {
  arch,
  availableParallelism,
  cpus,
  loadavg,
  platform,
  tmpdir,
} from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import type {
  PackedBytes,
  PackedEngine,
  PackedIndices,
} from "@openmined/psi.js/packed";

import { PSI_ELEMENT_BYTES } from "../../src/connection/psiElementScan";
import { PSI_ENGINE_SUITE } from "../../src/connection/psiMaskingSuite";
import {
  ALCOVE_DST,
  compressedHex,
  hashToCurve,
  multiply,
  toBigInt,
} from "../psi/p384MaskingReference";
import { psiTestKey } from "../utils/fixedKeyPsiLibrary";
import { loadNativeAddonOrSkip } from "../utils/nativeAddon";

// Memory and time of one operation of the vendored engine's packed API
// (@openmined/psi.js), against the targets in docs/notes/psi-p384-data-path.md,
// Targets. One operation a process, one JSON line a run:
//
//   node --import tsx packages/core/test/bench/packedEngineBench.ts run \
//     --operation mask|setup|remask|match --backend native|wasm \
//     --elements 1048576 [--value-bytes 8] [--threads 6] [--overlap 524288] \
//     [--repeats 5] [--piece-bytes 1048576] [--inputs dir] [--out runs.jsonl]
//   node --import tsx packages/core/test/bench/packedEngineBench.ts \
//     summarize runs.jsonl [more.jsonl]
//
// Memory is the first pass's, time every pass's. What is charged follows the
// Targets table: every buffer the call needs except, on native, the input it
// reads in place (the values, the points to re-mask and the match's pieces).
//
// - Native: peak resident set over the resident set just before. Linux resets
//   the high-water mark first (/proc/self/clear_refs). Elsewhere, or if the
//   reset fails, `highWaterReset` is false: a peak above the earlier mark is
//   still the call's, and one at it leaves only an upper bound. macOS
//   compresses idle pages out of the resident set, so its figure checks that
//   the bench runs and is not a measurement.
// - WebAssembly: growth of linear memory, which the bench holds to what the
//   engine asked for (WasmMemoryMeter), so the bounds are 64 KiB each side.
//
// Fixed costs count too, which the targets leave out: the engine's scratch
// (a batch a thread, 4,096 points in a match), a match's setup rounded up to
// 16,384 points, and its piece buffer in WebAssembly. Run 2^20 elements or
// more, where they are a small share; a few thousand show only that it works.
//
// The points a re-mask or a match reads are made in a child process, so making
// them adds nothing to this one. --inputs keeps them for later runs.

/** An operation the bench runs. */
export type BenchOperation = "mask" | "setup" | "remask" | "match";

const OPERATIONS: ReadonlyArray<BenchOperation> = [
  "mask",
  "setup",
  "remask",
  "match",
];

/** What one run does, whatever backend it is on. */
export interface BenchSpec {
  readonly operation: BenchOperation;
  readonly elements: number;
  /** The average length of a value, in UTF-8 bytes. */
  readonly valueBytes: number;
  readonly threads: number;
  /** Values both sets of a match hold. */
  readonly overlap: number;
  /** The size of the pieces a match's sets arrive in. */
  readonly pieceBytes: number;
}

/** One run's memory, in bytes. */
export interface BenchMemory {
  readonly measure: "resident set" | "linear memory";
  readonly beforeBytes: number;
  readonly peakBytes: number;
  readonly addedLowerBytes: number;
  readonly addedUpperBytes: number;
  /** Native only: whether the high-water mark was reset before the call. */
  readonly highWaterReset?: boolean;
  /** WebAssembly only: whether growth was held to what the engine asked for. */
  readonly growthExact?: boolean;
}

/** The JSON line one run prints. */
export interface BenchRecord extends BenchSpec {
  readonly date: string;
  readonly backend: "native" | "wasm";
  readonly engineVersion: string;
  /** The measured average, which the memory target is computed from. */
  readonly measuredValueBytes: number;
  readonly memory: BenchMemory;
  /** Seconds an element in the engine's calls, one entry a pass. */
  readonly secondsPerElement: ReadonlyArray<number>;
  readonly medianSecondsPerElement: number;
  /** Seconds in each engine call of the first pass. */
  readonly firstPassSeconds: Readonly<Record<string, number>>;
  readonly host: string;
  readonly cpu: string;
  readonly hardwareThreads: number;
  readonly nodeVersion: string;
  readonly loadAverageOneMinute: number;
}

const SERVER_KEY = psiTestKey(0x11);
const CLIENT_KEY = psiTestKey(0x22);
const MIB = 1_048_576;
const WASM_PAGE_BYTES = 65_536;
const BATCH_ELEMENTS = 256;

// ---------------------------------------------------------------------------
// Values: lowercase ASCII, distinct by index, of valueBytes - 1, valueBytes
// and valueBytes + 1 bytes in turn.

const INDEX_DIGITS = 5;
/** The shortest average length whose values all hold an index. */
export const MIN_VALUE_BYTES = INDEX_DIGITS + 1;
const MAX_VALUE_INDEX = 36 ** INDEX_DIGITS;
const DIGITS = Buffer.from("0123456789abcdefghijklmnopqrstuvwxyz", "latin1");

const lengthOfValue = (index: number, valueBytes: number): number =>
  valueBytes - 1 + (index % 3);

function valuesByteLength(
  start: number,
  count: number,
  valueBytes: number,
): number {
  let bytes = 0;
  for (let index = start; index < start + count; index += 1)
    bytes += lengthOfValue(index, valueBytes);
  return bytes;
}

// Writes values `start` on, and their offsets when `offsets` is given,
// allocating nothing.
function writeValues(
  view: Uint8Array,
  offsets: Uint32Array | undefined,
  start: number,
  count: number,
  valueBytes: number,
): void {
  let at = 0;
  for (let i = 0; i < count; i += 1) {
    if (offsets) offsets[i] = at;
    const length = lengthOfValue(start + i, valueBytes);
    const filler = length - INDEX_DIGITS;
    for (let k = 0; k < filler; k += 1)
      view[at + k] = 97 + ((start + i + k) % 26);
    let rest = start + i;
    for (let k = length - 1; k >= filler; k -= 1) {
      view[at + k] = DIGITS[rest % 36]!;
      rest = Math.floor(rest / 36);
    }
    at += length;
  }
  if (offsets) offsets[count] = at;
}

/** Value `index` of the bench's values. */
export function benchValue(index: number, valueBytes: number): Uint8Array {
  const bytes = new Uint8Array(lengthOfValue(index, valueBytes));
  writeValues(bytes, undefined, index, 1, valueBytes);
  return bytes;
}

// The value a match's response holds at `position`: the setup's own values
// first, then ones it does not hold.
const responseValueIndex = (position: number, spec: BenchSpec): number =>
  position < spec.overlap ? position : spec.elements + position;

// ---------------------------------------------------------------------------
// Prepared points

/** The files a run reads its points from. */
export interface PreparedInputs {
  readonly request?: string;
  readonly setup?: string;
  readonly response?: string;
}

function preparedInputs(spec: BenchSpec, directory: string): PreparedInputs {
  const name = `${spec.elements}-${spec.valueBytes}`;
  if (spec.operation === "remask")
    return { request: join(directory, `request-${name}.bin`) };
  if (spec.operation === "match")
    return {
      setup: join(directory, `setup-${name}.bin`),
      response: join(directory, `response-${name}-${spec.overlap}.bin`),
    };
  return {};
}

function maskRange(
  engine: PackedEngine,
  key: Uint8Array,
  start: number,
  count: number,
  valueBytes: number,
  out: PackedBytes,
): void {
  const values = engine.allocateBytes(
    valuesByteLength(start, count, valueBytes),
  );
  const offsets = engine.allocateIndices(count + 1);
  writeValues(values.view(), offsets.view(), start, count, valueBytes);
  const handle = engine.keyFromBytes(PSI_ENGINE_SUITE, key);
  handle.maskValues(values, offsets, out);
  handle.delete();
  values.free();
  offsets.free();
}

// Written under another name and renamed, so a stopped run leaves no short
// file for a later one to read.
function writeWhole(file: string, bytes: Uint8Array): void {
  writeFileSync(`${file}.partial`, bytes);
  renameSync(`${file}.partial`, file);
}

/** Makes the points `spec` reads, on `engine`, in `directory`. */
export function prepareInputs(
  engine: PackedEngine,
  spec: BenchSpec,
  directory: string,
): PreparedInputs {
  const inputs = preparedInputs(spec, directory);
  const { elements, overlap, valueBytes } = spec;
  const setBytes = elements * PSI_ELEMENT_BYTES;
  const points = engine.allocateBytes(setBytes);
  if (inputs.request) {
    maskRange(engine, CLIENT_KEY, 0, elements, valueBytes, points);
    writeWhole(inputs.request, points.view());
  }
  if (inputs.setup && inputs.response) {
    maskRange(engine, SERVER_KEY, 0, elements, valueBytes, points);
    const asked = engine.allocateBytes(setBytes);
    const sharedBytes = overlap * PSI_ELEMENT_BYTES;
    if (overlap < elements) {
      const others = engine.allocateBytes(setBytes - sharedBytes);
      maskRange(
        engine,
        SERVER_KEY,
        elements + overlap,
        elements - overlap,
        valueBytes,
        others,
      );
      asked.view().set(others.view(), sharedBytes);
      others.free();
    }
    asked.view().set(points.view().subarray(0, sharedBytes));
    const response = engine.allocateBytes(setBytes);
    const client = engine.keyFromBytes(PSI_ENGINE_SUITE, CLIENT_KEY);
    client.reMaskPoints(asked, response);
    client.delete();
    writeWhole(inputs.response, response.view());
    const permutation = engine.allocateIndices(elements);
    engine.sortPoints(PSI_ENGINE_SUITE, points, permutation);
    writeWhole(inputs.setup, points.view());
  }
  return inputs;
}

function readInto(
  descriptor: number,
  view: Uint8Array,
  length: number,
  position: number,
): void {
  for (let at = 0; at < length;) {
    const read = readSync(
      descriptor,
      view,
      at,
      Math.min(length - at, 64 * MIB),
      position + at,
    );
    if (read === 0) throw new Error("a prepared input file is short");
    at += read;
  }
}

function pointAt(file: string, index: number): string {
  const point = new Uint8Array(PSI_ELEMENT_BYTES);
  const descriptor = openSync(file, "r");
  try {
    readInto(descriptor, point, PSI_ELEMENT_BYTES, index * PSI_ELEMENT_BYTES);
  } finally {
    closeSync(descriptor);
  }
  return Buffer.from(point).toString("hex");
}

// ---------------------------------------------------------------------------
// The operations

/** One operation, its uncharged input in place, ready to run. */
export interface PreparedOperation {
  readonly measuredValueBytes: number;
  /** Runs the operation once and answers the seconds in each engine call. */
  pass(): Record<string, number>;
  /**
   * Holds the last pass's output to the independent reference in
   * ../psi/p384MaskingReference.ts at `samples` evenly spaced elements, and
   * throws on a difference.
   */
  check(samples: number): void;
  dispose(): void;
}

function clocked(
  seconds: Record<string, number>,
  name: string,
  call: () => void,
): void {
  const started = performance.now();
  call();
  seconds[name] = (seconds[name] ?? 0) + (performance.now() - started) / 1_000;
}

function sampledIndexes(count: number, samples: number): number[] {
  if (samples >= count) return Array.from({ length: count }, (_, i) => i);
  return Array.from({ length: samples }, (_, i) =>
    Math.floor((i * (count - 1)) / Math.max(1, samples - 1)),
  );
}

function requireSame(what: string, actual: string, expected: string): void {
  if (actual !== expected)
    throw new Error(`${what} is ${actual}, and the reference is ${expected}`);
}

function requireThat(holds: boolean, otherwise: string): void {
  if (!holds) throw new Error(otherwise);
}

const maskedReference = (value: Uint8Array, ...keys: Uint8Array[]): string =>
  compressedHex(
    keys.reduce(
      (point, key) => multiply(toBigInt(key), point),
      hashToCurve(value, ALCOVE_DST).point,
    ),
  );

const pointHex = (points: Uint8Array, index: number): string =>
  Buffer.from(
    points.subarray(index * PSI_ELEMENT_BYTES, (index + 1) * PSI_ELEMENT_BYTES),
  ).toString("hex");

// Mask, and with `sort` the setup: the masked points sorted.
function maskOperation(
  engine: PackedEngine,
  spec: BenchSpec,
  sort: boolean,
): PreparedOperation {
  const { elements, valueBytes, threads } = spec;
  const total = valuesByteLength(0, elements, valueBytes);
  const key = engine.keyFromBytes(PSI_ENGINE_SUITE, SERVER_KEY);
  let values: PackedBytes | undefined;
  let offsets: PackedIndices | undefined;
  let out: PackedBytes | undefined;
  let permutation: PackedIndices | undefined;
  if (engine.backend === "native") {
    values = engine.allocateBytes(total);
    writeValues(values.view(), undefined, 0, elements, valueBytes);
  }
  return {
    measuredValueBytes: total / elements,
    pass() {
      values ??= engine.allocateBytes(total);
      offsets ??= engine.allocateIndices(elements + 1);
      out ??= engine.allocateBytes(elements * PSI_ELEMENT_BYTES);
      if (sort) permutation ??= engine.allocateIndices(elements);
      writeValues(values.view(), offsets.view(), 0, elements, valueBytes);
      const seconds: Record<string, number> = {};
      clocked(seconds, "maskValues", () =>
        key.maskValues(values!, offsets!, out!, { maxThreads: threads }),
      );
      if (sort)
        clocked(seconds, "sortPoints", () =>
          engine.sortPoints(PSI_ENGINE_SUITE, out!, permutation!),
        );
      return seconds;
    },
    check(samples) {
      const points = out!.view();
      const order = permutation?.view();
      if (order) {
        const seen = new Uint8Array(elements);
        for (const index of order) seen[index] = 1;
        requireThat(
          seen.every((each) => each === 1),
          "the setup's permutation does not name every input once",
        );
        for (let i = 1; i < elements; i += 1)
          requireThat(
            Buffer.compare(
              points.subarray(
                (i - 1) * PSI_ELEMENT_BYTES,
                i * PSI_ELEMENT_BYTES,
              ),
              points.subarray(
                i * PSI_ELEMENT_BYTES,
                (i + 1) * PSI_ELEMENT_BYTES,
              ),
            ) < 0,
            `setup point ${i} is not above the one before it`,
          );
      }
      for (const index of sampledIndexes(elements, samples))
        requireSame(
          `masked point ${index}`,
          pointHex(points, index),
          maskedReference(
            benchValue(order ? order[index]! : index, valueBytes),
            SERVER_KEY,
          ),
        );
    },
    dispose() {
      for (const buffer of [values, offsets, out, permutation]) buffer?.free();
      key.delete();
    },
  };
}

function reMaskOperation(
  engine: PackedEngine,
  spec: BenchSpec,
  request: string,
): PreparedOperation {
  const { elements, valueBytes, threads } = spec;
  const setBytes = elements * PSI_ELEMENT_BYTES;
  const key = engine.keyFromBytes(PSI_ENGINE_SUITE, SERVER_KEY);
  let points: PackedBytes | undefined;
  let out: PackedBytes | undefined;
  const load = (): PackedBytes => {
    const loaded = engine.allocateBytes(setBytes);
    const descriptor = openSync(request, "r");
    try {
      readInto(descriptor, loaded.view(), setBytes, 0);
    } finally {
      closeSync(descriptor);
    }
    return loaded;
  };
  if (engine.backend === "native") points = load();
  return {
    measuredValueBytes: valuesByteLength(0, elements, valueBytes) / elements,
    pass() {
      points ??= load();
      out ??= engine.allocateBytes(setBytes);
      const seconds: Record<string, number> = {};
      clocked(seconds, "reMaskPoints", () =>
        key.reMaskPoints(points!, out!, { maxThreads: threads }),
      );
      return seconds;
    },
    check(samples) {
      for (const index of sampledIndexes(elements, samples))
        requireSame(
          `re-masked point ${index}`,
          pointHex(out!.view(), index),
          maskedReference(
            benchValue(index, valueBytes),
            CLIENT_KEY,
            SERVER_KEY,
          ),
        );
    },
    dispose() {
      points?.free();
      out?.free();
      key.delete();
    },
  };
}

function matchOperation(
  engine: PackedEngine,
  spec: BenchSpec,
  setup: string,
  response: string,
): PreparedOperation {
  const { elements, valueBytes, threads, overlap, pieceBytes } = spec;
  const setBytes = elements * PSI_ELEMENT_BYTES;
  const key = engine.keyFromBytes(PSI_ENGINE_SUITE, CLIENT_KEY);
  let piece: PackedBytes | undefined;
  let responseIndices: PackedIndices | undefined;
  let setupIndices: PackedIndices | undefined;
  if (engine.backend === "native") {
    piece = engine.allocateBytes(pieceBytes);
    piece.view().fill(1);
  }
  const inPieces = (
    file: string,
    take: (bytes: PackedBytes, length: number) => void,
  ): void => {
    const descriptor = openSync(file, "r");
    try {
      for (let at = 0; at < setBytes; at += pieceBytes) {
        const length = Math.min(pieceBytes, setBytes - at);
        readInto(descriptor, piece!.view(), length, at);
        take(piece!, length);
      }
    } finally {
      closeSync(descriptor);
    }
  };
  return {
    measuredValueBytes: valuesByteLength(0, elements, valueBytes) / elements,
    pass() {
      piece ??= engine.allocateBytes(pieceBytes);
      responseIndices?.free();
      setupIndices?.free();
      const seconds: Record<string, number> = {};
      const match = key.createMatch({ maxThreads: threads });
      try {
        inPieces(setup, (bytes, length) =>
          clocked(seconds, "addSetupPiece", () =>
            match.addSetupPiece(bytes, length),
          ),
        );
        clocked(seconds, "sealSetup", () => match.sealSetup());
        inPieces(response, (bytes, length) =>
          clocked(seconds, "matchResponsePiece", () =>
            match.matchResponsePiece(bytes, length),
          ),
        );
        let matchCount = 0;
        clocked(seconds, "finish", () => {
          ({ matchCount } = match.finish());
        });
        clocked(seconds, "copyMatches", () => {
          responseIndices = engine.allocateIndices(matchCount);
          setupIndices = engine.allocateIndices(matchCount);
          match.copyMatches(responseIndices, setupIndices);
        });
      } finally {
        match.delete();
      }
      return seconds;
    },
    check(samples) {
      const responses = responseIndices!.view();
      const setups = setupIndices!.view();
      requireThat(
        responses.length === overlap,
        `the match found ${responses.length} pairs, not ${overlap}`,
      );
      // The shared values are the response's first, and pairs come in
      // response order.
      requireThat(
        responses.every((index, pair) => index === pair),
        "the match named a response point that is not shared",
      );
      for (const pair of sampledIndexes(overlap, samples))
        requireSame(
          `the setup point matched to response point ${pair}`,
          pointAt(setup, setups[pair]!),
          maskedReference(benchValue(pair, valueBytes), SERVER_KEY),
        );
      for (const position of sampledIndexes(elements, samples))
        requireSame(
          `response point ${position}`,
          pointAt(response, position),
          maskedReference(
            benchValue(responseValueIndex(position, spec), valueBytes),
            SERVER_KEY,
            CLIENT_KEY,
          ),
        );
    },
    dispose() {
      for (const buffer of [piece, responseIndices, setupIndices])
        buffer?.free();
      key.delete();
    },
  };
}

/** `spec`'s operation on `engine`, over the points in `inputs`. */
export function prepareOperation(
  engine: PackedEngine,
  spec: BenchSpec,
  inputs: PreparedInputs,
): PreparedOperation {
  switch (spec.operation) {
    case "mask":
      return maskOperation(engine, spec, false);
    case "setup":
      return maskOperation(engine, spec, true);
    case "remask":
      return reMaskOperation(engine, spec, inputs.request!);
    case "match":
      return matchOperation(engine, spec, inputs.setup!, inputs.response!);
  }
}

// One batch a thread through every call, so the engine's one-time
// allocations and its code pages are in memory before the measured call.
function warmUp(engine: PackedEngine, threads: number): void {
  const elements = BATCH_ELEMENTS * threads;
  const options = { maxThreads: threads };
  const setBytes = elements * PSI_ELEMENT_BYTES;
  const points = engine.allocateBytes(setBytes);
  maskRange(engine, SERVER_KEY, 0, elements, 8, points);
  const response = engine.allocateBytes(setBytes);
  const client = engine.keyFromBytes(PSI_ENGINE_SUITE, CLIENT_KEY);
  client.reMaskPoints(points, response, options);
  const indices = engine.allocateIndices(elements);
  engine.sortPoints(PSI_ENGINE_SUITE, points, indices);
  const match = client.createMatch(options);
  match.addSetupPiece(points);
  match.sealSetup();
  match.matchResponsePiece(response);
  match.finish();
  match.delete();
  client.delete();
  for (const buffer of [points, response, indices]) buffer.free();
}

// ---------------------------------------------------------------------------
// Memory

interface MemoryMeter {
  begin(): void;
  end(): BenchMemory;
}

function collectGarbage(): void {
  setFlagsFromString("--expose-gc");
  (runInNewContext("gc") as () => void)();
}

const statusBytes = (field: "VmRSS" | "VmHWM"): number => {
  const status = readFileSync("/proc/self/status", "utf8");
  const match = new RegExp(`^${field}:\\s+(\\d+) kB$`, "m").exec(status);
  if (!match) throw new Error(`/proc/self/status has no ${field}`);
  return Number(match[1]) * 1024;
};

class ResidentSetMeter implements MemoryMeter {
  private beforeBytes = 0;
  private highWaterBeforeBytes = 0;
  private highWaterReset = false;

  private residentBytes(): number {
    if (platform() === "linux") return statusBytes("VmRSS");
    if (platform() === "win32") return process.memoryUsage.rss();
    // On macOS process.memoryUsage.rss() is not the quantity maxRSS peaks at.
    const rss = execFileSync("ps", ["-o", "rss=", "-p", String(process.pid)], {
      encoding: "utf8",
    });
    return Number(rss) * 1024;
  }

  private highWaterBytes(): number {
    return platform() === "linux"
      ? statusBytes("VmHWM")
      : process.resourceUsage().maxRSS * 1024;
  }

  begin(): void {
    collectGarbage();
    if (platform() === "linux") {
      try {
        writeFileSync("/proc/self/clear_refs", "5");
        // Read back, since a kernel or container may accept the write and
        // leave the mark where it was.
        this.highWaterReset =
          this.highWaterBytes() - this.residentBytes() < MIB;
      } catch {
        this.highWaterReset = false;
      }
    }
    this.highWaterBeforeBytes = this.highWaterBytes();
    this.beforeBytes = this.residentBytes();
  }

  end(): BenchMemory {
    const peakBytes = this.highWaterBytes();
    const added = Math.max(0, peakBytes - this.beforeBytes);
    const peakIsTheCalls =
      this.highWaterReset || peakBytes > this.highWaterBeforeBytes;
    return {
      measure: "resident set",
      beforeBytes: this.beforeBytes,
      peakBytes,
      addedLowerBytes: peakIsTheCalls ? added : 0,
      addedUpperBytes: added,
      highWaterReset: this.highWaterReset,
    };
  }
}

type ResizeHeap = (requestedBytes: number) => unknown;

/**
 * Measures the engine's linear-memory growth to its 64 KiB page. The module's
 * loader grows memory by up to a fifth, or 96 MiB, past what the engine asked
 * for; this cuts each growth to the request, which the loader's
 * `emscripten_resize_heap` import receives. The free memory the module starts
 * with is filled first, so what a call needs shows as growth.
 *
 * Install it before the engine loads. An engine whose loader has no such
 * import grows as it chooses, `growthExact` is false, and the bounds are the
 * lengths before and after the last growth.
 */
export class WasmMemoryMeter implements MemoryMeter {
  private memory: WebAssembly.Memory | undefined;
  private requestedBytes: number | undefined;
  private growthExact = false;
  private beforeBytes = 0;
  private beforeLastGrowthBytes = 0;
  private readonly filler: PackedBytes[] = [];
  private readonly restore: () => void;

  constructor() {
    const instantiate = WebAssembly.instantiate;
    const grow = WebAssembly.Memory.prototype.grow;
    this.restore = () => {
      WebAssembly.instantiate = instantiate;
      WebAssembly.Memory.prototype.grow = grow;
    };
    WebAssembly.instantiate = ((source: BufferSource, imports = {}) =>
      instantiate(source, this.watchedImports(imports)).then((result) => {
        this.memory ??= Object.values(result.instance.exports).find(
          (value) => value instanceof WebAssembly.Memory,
        );
        return result;
      })) as typeof WebAssembly.instantiate;
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const meter = this;
    WebAssembly.Memory.prototype.grow = function (
      this: WebAssembly.Memory,
      pages: number,
    ): number {
      const length = this.buffer.byteLength;
      meter.beforeLastGrowthBytes = length;
      const asked = meter.requestedBytes;
      return grow.call(
        this,
        asked === undefined
          ? pages
          : Math.min(pages, Math.ceil((asked - length) / WASM_PAGE_BYTES)),
      );
    };
  }

  private watchedImports(imports: WebAssembly.Imports): WebAssembly.Imports {
    return Object.fromEntries(
      Object.entries(imports).map(([module, values]) => {
        const resize = values.emscripten_resize_heap as ResizeHeap | undefined;
        if (typeof resize !== "function") return [module, values];
        this.growthExact = true;
        const watched: ResizeHeap = (requestedBytes) => {
          this.requestedBytes = requestedBytes >>> 0;
          try {
            return resize(requestedBytes);
          } finally {
            this.requestedBytes = undefined;
          }
        };
        return [module, { ...values, emscripten_resize_heap: watched }];
      }),
    );
  }

  private bytes(): number {
    if (!this.memory) throw new Error("the engine's memory was not found");
    return this.memory.buffer.byteLength;
  }

  /** Takes up the free memory the module has, until it has to grow. */
  fill(engine: PackedEngine): void {
    for (const blockBytes of [MIB, WASM_PAGE_BYTES / 16]) {
      const start = this.bytes();
      while (this.bytes() === start)
        this.filler.push(engine.allocateBytes(blockBytes));
    }
  }

  begin(): void {
    this.beforeBytes = this.bytes();
    this.beforeLastGrowthBytes = this.beforeBytes;
  }

  end(): BenchMemory {
    const peakBytes = this.bytes();
    const grown = peakBytes - this.beforeBytes;
    return {
      measure: "linear memory",
      beforeBytes: this.beforeBytes,
      peakBytes,
      // Under a page is free at each reading.
      addedLowerBytes: Math.max(
        0,
        (this.growthExact
          ? grown
          : this.beforeLastGrowthBytes - this.beforeBytes) - WASM_PAGE_BYTES,
      ),
      addedUpperBytes: grown + WASM_PAGE_BYTES,
      growthExact: this.growthExact,
    };
  }

  /** Puts back what the meter replaced. */
  uninstall(): void {
    this.restore();
  }
}

// ---------------------------------------------------------------------------
// Targets and the summary

/**
 * The memory target in bytes an element, from docs/notes/psi-p384-data-path.md,
 * Targets, at an average value length of `valueBytes`. A match's 8 bytes a
 * matched pair are spread over the setup's elements.
 */
export function memoryTargetBytesPerElement(
  run: Pick<BenchSpec, "operation" | "elements" | "overlap">,
  backend: "native" | "wasm",
  valueBytes: number,
): number {
  const copiedIn = backend === "wasm";
  const point = PSI_ELEMENT_BYTES;
  switch (run.operation) {
    case "mask":
      return (copiedIn ? valueBytes : 0) + 4 + point;
    case "setup":
      return (copiedIn ? valueBytes : 0) + 4 + point + 4 + point;
    case "remask":
      return (copiedIn ? point : 0) + point;
    case "match":
      return point + (8 * run.overlap) / run.elements;
  }
}

/** The middle of `samples`, or the mean of the middle two. */
export function median(samples: ReadonlyArray<number>): number {
  const sorted = [...samples].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 === 1
    ? sorted[middle]!
    : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function grouped(
  records: ReadonlyArray<BenchRecord>,
  keyOf: (record: BenchRecord) => ReadonlyArray<string | number>,
): Map<string, BenchRecord[]> {
  const groups = new Map<string, BenchRecord[]>();
  for (const record of records) {
    const key = keyOf(record).join(" | ");
    const group = groups.get(key);
    if (group) group.push(record);
    else groups.set(key, [record]);
  }
  return groups;
}

const TARGET_MARGIN = 1.05;

// Everything but the thread count that makes two runs comparable.
const runKey = (record: BenchRecord): ReadonlyArray<string | number> => [
  record.operation,
  record.backend,
  `${record.host}, ${record.cpu}`,
  record.engineVersion,
  record.elements,
  record.measuredValueBytes.toFixed(2),
  record.operation === "match" ? record.overlap : "-",
  record.operation === "match" ? record.pieceBytes : "-",
];
const RUN_COLUMNS =
  "| operation | backend | host | engine | elements | value bytes | overlap | piece bytes | threads |";
const RUN_RULE = "| --- | --- | --- | --- | --- | --- | --- | --- | --- |";

/**
 * Two Markdown tables: each group of like runs' largest memory figure against
 * its target and the target plus 5 percent, and its median time with the
 * speedup over the same runs on one thread.
 */
export function summarize(records: ReadonlyArray<BenchRecord>): string {
  const groups = grouped(records, (record) => [
    ...runKey(record),
    record.threads,
  ]);
  const memory: string[] = [];
  const time: string[] = [];
  const pooled = (runs: ReadonlyArray<BenchRecord>): number =>
    median(runs.flatMap((run) => run.secondsPerElement));
  for (const [key, runs] of groups) {
    const first = runs[0]!;
    const most = (figure: "addedLowerBytes" | "addedUpperBytes"): number =>
      Math.max(...runs.map((run) => run.memory[figure])) / first.elements;
    const lower = most("addedLowerBytes");
    const upper = most("addedUpperBytes");
    const target = memoryTargetBytesPerElement(
      first,
      first.backend,
      first.measuredValueBytes,
    );
    const limit = target * TARGET_MARGIN;
    const result =
      upper <= limit ? "within" : lower > limit ? "over" : "undecided";
    const measured =
      lower === upper
        ? upper.toFixed(1)
        : `${lower.toFixed(1)} to ${upper.toFixed(1)}`;
    const caveat = runs.every(
      (run) => run.memory.highWaterReset ?? run.memory.growthExact ?? true,
    )
      ? "-"
      : first.backend === "native"
        ? "high-water mark not reset"
        : "growth not exact";
    memory.push(
      `| ${key} | ${runs.length} | ${measured} | ${target.toFixed(1)} | ${limit.toFixed(1)} | ${result} | ${caveat} |`,
    );

    const oneThread = records.filter(
      (record) =>
        record.threads === 1 &&
        runKey(record).join(" | ") === runKey(first).join(" | "),
    );
    const seconds = pooled(runs);
    time.push(
      `| ${key} | ${runs.flatMap((run) => run.secondsPerElement).length} | ${(seconds * 1e6).toFixed(2)} | ${oneThread.length === 0 ? "no one-thread run" : `${(pooled(oneThread) / seconds).toFixed(2)}x`} |`,
    );
  }
  return [
    "Memory a call adds at its peak, bytes an element, the most of the runs:",
    "",
    `${RUN_COLUMNS} runs | measured | target | target + 5% | result | caveat |`,
    `${RUN_RULE} --- | --- | --- | --- | --- | --- |`,
    ...memory,
    "",
    "Time in the engine's calls, microseconds an element, the median pass:",
    "",
    `${RUN_COLUMNS} passes | median | speedup over one thread |`,
    `${RUN_RULE} --- | --- | --- |`,
    ...time,
  ].join("\n");
}

// ---------------------------------------------------------------------------
// The program

function wholeNumber(name: string, text: string, least: number): number {
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < least)
    throw new Error(`--${name} takes a whole number of at least ${least}`);
  return value;
}

/** Reads and checks the flags of `run`. */
export function parseRunFlags(args: string[]): {
  spec: BenchSpec;
  backend: "native" | "wasm";
  repeats: number;
  inputs: string | undefined;
  out: string | undefined;
} {
  const { values } = parseArgs({
    args,
    options: {
      operation: { type: "string" },
      backend: { type: "string" },
      elements: { type: "string" },
      "value-bytes": { type: "string", default: "8" },
      threads: { type: "string", default: "1" },
      overlap: { type: "string" },
      repeats: { type: "string", default: "3" },
      "piece-bytes": { type: "string", default: String(MIB) },
      inputs: { type: "string" },
      out: { type: "string" },
    },
  });
  const operation = OPERATIONS.find((each) => each === values.operation);
  if (!operation)
    throw new Error(`--operation takes one of ${OPERATIONS.join(", ")}`);
  const { backend } = values;
  if (backend !== "native" && backend !== "wasm")
    throw new Error("--backend takes native or wasm");
  const elements = wholeNumber("elements", values.elements ?? "", 1);
  const threads = wholeNumber("threads", values.threads, 1);
  if (backend === "wasm" && threads !== 1)
    throw new Error("the WebAssembly engine runs one thread");
  if (elements < threads * BATCH_ELEMENTS && threads > 1)
    throw new Error(
      `${threads} threads need at least ${threads * BATCH_ELEMENTS} elements: the engine gives each thread whole batches of ${BATCH_ELEMENTS}`,
    );
  const overlap = wholeNumber(
    "overlap",
    values.overlap ?? String(Math.floor(elements / 2)),
    0,
  );
  if (overlap > elements)
    throw new Error("--overlap is more than the elements");
  const valueBytes = wholeNumber(
    "value-bytes",
    values["value-bytes"],
    MIN_VALUE_BYTES,
  );
  if (2 * elements > MAX_VALUE_INDEX)
    throw new Error(`--elements takes at most ${MAX_VALUE_INDEX / 2}`);
  return {
    spec: {
      operation,
      elements,
      valueBytes,
      threads,
      overlap: operation === "match" ? overlap : 0,
      pieceBytes: wholeNumber("piece-bytes", values["piece-bytes"], 1),
    },
    backend,
    repeats: wholeNumber("repeats", values.repeats, 1),
    inputs: values.inputs,
    out: values.out,
  };
}

async function loadWasm(): Promise<PackedEngine> {
  const { default: load } = await import("@openmined/psi.js");
  return load();
}

function engineVersion(): string {
  const manifest = fileURLToPath(
    new URL("package.json", import.meta.resolve("@openmined/psi.js")),
  );
  return (JSON.parse(readFileSync(manifest, "utf8")) as { version: string })
    .version;
}

function hostName(): string {
  if (platform() !== "linux") return `${platform()}-${arch()}`;
  const { header } = process.report.getReport() as {
    header: { glibcVersionRuntime?: string };
  };
  return `linux-${arch()}-${header.glibcVersionRuntime ? "glibc" : "musl"}`;
}

// The child that makes the points: this file as `prepare`, with `run`'s flags.
function prepareInChild(
  args: string[],
  spec: BenchSpec,
  directory: string,
): PreparedInputs {
  const inputs = preparedInputs(spec, directory);
  const setBytes = spec.elements * PSI_ELEMENT_BYTES;
  const ready = Object.values(inputs).every(
    (file: string) => existsSync(file) && statSync(file).size === setBytes,
  );
  if (ready) return inputs;
  const child = spawnSync(
    process.execPath,
    [
      ...process.execArgv,
      fileURLToPath(import.meta.url),
      "prepare",
      ...args,
      `--inputs=${directory}`,
    ],
    { stdio: ["ignore", "inherit", "inherit"] },
  );
  if (child.status !== 0) throw new Error("making the inputs failed");
  return inputs;
}

async function run(args: string[]): Promise<void> {
  const { spec, backend, repeats, inputs: kept, out } = parseRunFlags(args);
  const temporary = kept
    ? undefined
    : mkdtempSync(join(tmpdir(), "packed-engine-bench-"));
  if (kept) mkdirSync(kept, { recursive: true });
  try {
    const inputs = prepareInChild(args, spec, kept ?? temporary!);
    const wasmMeter = backend === "wasm" ? new WasmMemoryMeter() : undefined;
    const engine =
      backend === "wasm" ? await loadWasm() : await loadNativeAddonOrSkip();
    if (!engine) throw new Error("no native addon ships for this platform");
    warmUp(engine, spec.threads);
    const operation = prepareOperation(engine, spec, inputs);
    wasmMeter?.fill(engine);
    const meter: MemoryMeter = wasmMeter ?? new ResidentSetMeter();

    meter.begin();
    const firstPassSeconds = operation.pass();
    const memory = meter.end();
    const passes = [firstPassSeconds];
    while (passes.length < repeats) passes.push(operation.pass());
    const loadAverageOneMinute = loadavg()[0]!;
    operation.check(8);

    const secondsPerElement = passes.map(
      (seconds) =>
        Object.values(seconds).reduce((sum, each) => sum + each, 0) /
        spec.elements,
    );
    const record: BenchRecord = {
      date: new Date().toISOString(),
      ...spec,
      backend,
      engineVersion: engineVersion(),
      measuredValueBytes: operation.measuredValueBytes,
      memory,
      secondsPerElement,
      medianSecondsPerElement: median(secondsPerElement),
      firstPassSeconds,
      host: hostName(),
      cpu: cpus()[0]?.model.trim() ?? "unknown",
      hardwareThreads: availableParallelism(),
      nodeVersion: process.version,
      loadAverageOneMinute,
    };
    const line = JSON.stringify(record);
    console.log(line);
    if (out) appendFileSync(out, `${line}\n`);
  } finally {
    if (temporary) rmSync(temporary, { recursive: true, force: true });
  }
}

async function prepare(args: string[]): Promise<void> {
  const { spec, inputs } = parseRunFlags(args);
  const engine = (await loadNativeAddonOrSkip()) ?? (await loadWasm());
  prepareInputs(engine, spec, inputs!);
}

async function main(): Promise<void> {
  const [step, ...args] = process.argv.slice(2);
  if (step === "run") await run(args);
  else if (step === "prepare") await prepare(args);
  else if (step === "summarize" && args.length > 0)
    console.log(
      summarize(
        args.flatMap((file) =>
          readFileSync(file, "utf8")
            .split("\n")
            .filter((line) => line.trim() !== "")
            .map((line) => JSON.parse(line) as BenchRecord),
        ),
      ),
    );
  else
    throw new Error(
      "usage: packedEngineBench.ts run <flags> | summarize <file>...",
    );
}

if (process.argv[1]?.endsWith("packedEngineBench.ts")) await main();

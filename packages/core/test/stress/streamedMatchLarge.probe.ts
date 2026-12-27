// One joiner's streamed match, in two processes: `generate` builds the round
// on the native addon where one ships and writes it to a directory, and
// `match-wasm` or `match-native` matches it on that engine, so the memory,
// heap and resident set the match reports are its own. Each prints one JSON
// line; `streamedMatchLarge.case.ts` spawns both and reads them.
//
// Usage: node --expose-gc --import tsx streamedMatchLarge.probe.ts
//          <generate|match-wasm|match-native>
//          identifier-revealing <setup elements> <response elements>
//          <overlap> <directory>
//
// The first `overlap` values of each side are shared. The joiner's key is
// written with the round, so the response built under it is the one the match
// decrypts on either engine.

import {
  closeSync,
  fstatSync,
  openSync,
  readFileSync,
  readSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { GCProfiler, getHeapStatistics } from "node:v8";

import type { PackedEngine } from "@openmined/psi.js/packed";

import { MAX_FRAME_SIZE_BYTES } from "@alcove/connection/frameSize";
import { PSI_ELEMENT_BYTES } from "@alcove/connection/psiElementScan";
import {
  PSI_ENGINE_SUITE,
  InProcessPsiEngine,
} from "../../src/psi/psiEngine.ts";
import { PSI_SET_PART_HEADER_BYTES } from "../../src/psi/psiSetParts.ts";
import { loadNativeAddonOrSkip } from "../utils/nativeAddon.ts";

import type { PsiEngineMode } from "../../src/psi/psiEngine.ts";

/** What `generate` prints. */
export interface GenerateProbeResult {
  readonly backend: MatchBackend;
  readonly setupMs: number;
  readonly responseMs: number;
  readonly setupBytes: number;
  readonly responseBytes: number;
  readonly maxRssBytes: number;
}

/** The WebAssembly engine's linear memory over a match, in bytes. */
export interface WasmMemoryFigures {
  readonly startBytes: number;
  readonly afterSetupBytes: number;
  readonly peakBytes: number;
}

/** The engine a match step runs on. */
export type MatchBackend = "wasm" | "native";

/** What `match-wasm` and `match-native` print. */
export interface MatchProbeResult {
  readonly backend: MatchBackend;
  readonly mode: PsiEngineMode;
  readonly elements: number;
  readonly responseElements: number;
  readonly overlap: number;
  readonly setupPieces: number;
  readonly setupMs: number;
  readonly matchMs: number;
  /** Undefined on the native addon, whose memory is in the resident set. */
  readonly wasm: WasmMemoryFigures | undefined;
  readonly rssAfterSetupBytes: number;
  readonly heapPeakBytes: number;
  readonly heapLimitBytes: number;
  readonly maxRssBytes: number;
  readonly matchesExpected: boolean;
}

// The set bytes one part holds on a connection with no envelope, which is
// how the joiner's setup arrives at the engine (psiSetPartPayloadBytes).
const SETUP_PIECE_BYTES = MAX_FRAME_SIZE_BYTES - PSI_SET_PART_HEADER_BYTES;

const GENERATE_SLICE_ELEMENTS = 1 << 20;

const KEY_FILE = "joiner.key";
const SETUP_FILE = "setup.bin";
const RESPONSE_FILE = "response.bin";
// Each shared value's position in the sorted setup, by its input index.
const POSITIONS_FILE = "shared-positions.bin";

const gc = (): void => (globalThis as { gc?: () => void }).gc?.();

const probeStarted = performance.now();

// Progress on stderr, with the peak resident set so far, so a run killed at
// its timeout or its memory limit still shows how far it got; stdout has the
// one result line.
function phase(name: string): void {
  const peakMib = process.resourceUsage().maxRSS / 1024;
  process.stderr.write(
    `${((performance.now() - probeStarted) / 1000).toFixed(1)} s ` +
      `(peak rss ${peakMib.toFixed(0)} MiB) ${name}\n`,
  );
}

let wasmMemory: WebAssembly.Memory | undefined;

// The engine's linear memory is an export of the instance the module creates,
// so it is caught as the module instantiates; it only grows, so its length
// after the match is the match's high-water mark.
function installWasmMemoryProbe(): void {
  const capture = <T>(result: T): T => {
    const instance =
      (result as { instance?: WebAssembly.Instance }).instance ??
      (result as WebAssembly.Instance);
    for (const value of Object.values(instance.exports ?? {}))
      if (value instanceof WebAssembly.Memory) {
        wasmMemory ??= value;
        break;
      }
    return result;
  };
  const instantiate = WebAssembly.instantiate.bind(WebAssembly);
  WebAssembly.instantiate = ((...args: Parameters<typeof instantiate>) =>
    instantiate(...args).then(capture)) as typeof WebAssembly.instantiate;
}

function wasmBytes(): number {
  if (wasmMemory === undefined)
    throw new Error(
      "installWasmMemoryProbe caught no WebAssembly.Memory export as the " +
        "engine instantiated, so the engine memory cannot be measured",
    );
  return wasmMemory.buffer.byteLength;
}

function values(
  party: "s" | "c",
  start: number,
  end: number,
  overlap: number,
): Array<string> {
  return Array.from({ length: end - start }, (_, k) => {
    const i = start + k;
    return i < overlap ? `shared-${i}` : `${party}-${i}`;
  });
}

async function generate(
  mode: PsiEngineMode,
  elements: number,
  responseElements: number,
  overlap: number,
  directory: string,
): Promise<GenerateProbeResult> {
  const native = await loadNativeAddonOrSkip();
  const library =
    native ?? (await (await import("@openmined/psi.js")).default());
  const generated = library.generateKey(PSI_ENGINE_SUITE);
  const key = generated.exportBytes();
  generated.delete();
  writeFileSync(join(directory, KEY_FILE), key);

  const starter = new InProcessPsiEngine(library, "starter", "starter", mode);
  const joiner = new InProcessPsiEngine(library, "joiner", "joiner", mode, {
    secretKey: key,
  });
  const joinerKeyMasker = new InProcessPsiEngine(
    library,
    "starter",
    "joiner key",
    mode,
    { secretKey: key },
  );
  try {
    phase("building the setup");
    let started = performance.now();
    const { setup, permutation } = await starter.createServerSetup(
      values("s", 0, elements, overlap),
    );
    writeFileSync(join(directory, SETUP_FILE), setup);
    const sharedPositions = new Int32Array(overlap);
    permutation.forEach((input, position) => {
      if (input < overlap) sharedPositions[input] = position;
    });
    permutation.length = 0;
    writeFileSync(join(directory, POSITIONS_FILE), sharedPositions);
    const setupMs = performance.now() - started;
    gc();

    // The two masks commute, so a shared value's response point is its setup
    // point masked under the joiner's key: one masking a value, where a
    // request and its answer take two. Only the joiner's own values go
    // through a request. A response is its points in request order, so the
    // slices join into the whole response.
    phase("building the response");
    started = performance.now();
    let responseBytes = 0;
    const responseFile = openSync(join(directory, RESPONSE_FILE), "w");
    const append = (response: Uint8Array): void => {
      writeSync(responseFile, response);
      responseBytes += response.byteLength;
      phase(`built ${responseBytes / PSI_ELEMENT_BYTES} response elements`);
    };
    try {
      for (let start = 0; start < overlap; start += GENERATE_SLICE_ELEMENTS) {
        const end = Math.min(overlap, start + GENERATE_SLICE_ELEMENTS);
        const points = new Uint8Array((end - start) * PSI_ELEMENT_BYTES);
        for (let input = start; input < end; input += 1) {
          const at = sharedPositions[input]! * PSI_ELEMENT_BYTES;
          points.set(
            setup.subarray(at, at + PSI_ELEMENT_BYTES),
            (input - start) * PSI_ELEMENT_BYTES,
          );
        }
        append(await joinerKeyMasker.processClientRequest(points));
      }
      const unshared = await joiner.createClientRequest(
        values("c", overlap, responseElements, overlap),
      );
      append(await starter.processClientRequest(unshared));
    } finally {
      closeSync(responseFile);
    }
    const responseMs = performance.now() - started;
    phase("done");
    return {
      backend: native ? "native" : "wasm",
      setupMs,
      responseMs,
      setupBytes: setup.byteLength,
      responseBytes,
      maxRssBytes: process.resourceUsage().maxRSS * 1024,
    };
  } finally {
    starter.dispose();
    joiner.dispose();
    joinerKeyMasker.dispose();
  }
}

// Each pair names a shared value at its own input index and its setup
// position, in setup position order, and there is one per shared value.
function pairsMatchExpected(
  local: ReadonlyArray<number>,
  partner: ReadonlyArray<number>,
  sharedPositions: Int32Array,
): boolean {
  if (local.length !== sharedPositions.length) return false;
  for (let pair = 0; pair < local.length; pair += 1) {
    const input = local[pair]!;
    if (input >= sharedPositions.length) return false;
    if (sharedPositions[input] !== partner[pair]) return false;
    if (pair > 0 && partner[pair]! <= partner[pair - 1]!) return false;
  }
  return true;
}

async function loadMatchLibrary(backend: MatchBackend): Promise<PackedEngine> {
  if (backend === "wasm") {
    installWasmMemoryProbe();
    const { default: loadWasm } = await import("@openmined/psi.js");
    return loadWasm();
  }
  const native = await loadNativeAddonOrSkip();
  if (native === undefined)
    throw new Error("no native addon ships for this platform");
  return native;
}

async function match(
  backend: MatchBackend,
  mode: PsiEngineMode,
  elements: number,
  responseElements: number,
  overlap: number,
  directory: string,
): Promise<MatchProbeResult> {
  const library = await loadMatchLibrary(backend);
  const key = new Uint8Array(readFileSync(join(directory, KEY_FILE)));
  const joiner = new InProcessPsiEngine(library, "joiner", "joiner", mode, {
    secretKey: key,
  });
  const engineBytes = (): number => (backend === "wasm" ? wasmBytes() : 0);
  joiner.observeProcessedElements((processed) =>
    phase(`matched ${processed} response elements`),
  );
  try {
    gc();
    const wasmStartBytes = engineBytes();
    // V8 reports the heap in use as each collection starts, which is where
    // the heap stands highest between collections.
    const profiler = new GCProfiler();
    profiler.start();

    phase("feeding the setup");
    let started = performance.now();
    let setupPieces = 0;
    const setupFile = openSync(join(directory, SETUP_FILE), "r");
    try {
      let left = fstatSync(setupFile).size;
      while (left > 0) {
        const piece = new Uint8Array(Math.min(left, SETUP_PIECE_BYTES));
        if (readSync(setupFile, piece) !== piece.byteLength)
          throw new Error("the setup file ended early");
        await joiner.receiveServerSetupPiece(piece);
        left -= piece.byteLength;
        setupPieces += 1;
      }
    } finally {
      closeSync(setupFile);
    }
    await joiner.completeServerSetup();
    const setupMs = performance.now() - started;
    const wasmAfterSetupBytes = engineBytes();
    const rssAfterSetupBytes = process.memoryUsage.rss();

    const response = new Uint8Array(
      readFileSync(join(directory, RESPONSE_FILE)),
    );
    phase("matching");
    started = performance.now();
    let matchesExpected: boolean;
    if (mode === "identifier-revealing") {
      const [local, partner] = await joiner.computeAssociationTable(response);
      const sharedPositions = new Int32Array(
        new Uint8Array(readFileSync(join(directory, POSITIONS_FILE))).buffer,
      );
      matchesExpected =
        local.length === overlap &&
        pairsMatchExpected(local, partner, sharedPositions);
    } else {
      throw new Error(
        "the probe matches in the identifier-revealing mode only",
      );
    }
    const matchMs = performance.now() - started;
    const heapEndBytes = getHeapStatistics().used_heap_size;
    const collections = profiler.stop()?.statistics ?? [];
    const wasmPeakBytes = engineBytes();
    phase("done");
    return {
      backend,
      mode,
      elements,
      responseElements,
      overlap,
      setupPieces,
      setupMs,
      matchMs,
      wasm:
        backend === "wasm"
          ? {
              startBytes: wasmStartBytes,
              afterSetupBytes: wasmAfterSetupBytes,
              peakBytes: wasmPeakBytes,
            }
          : undefined,
      rssAfterSetupBytes,
      heapPeakBytes: Math.max(
        heapEndBytes,
        ...collections.map((c) => c.beforeGC.heapStatistics.usedHeapSize),
      ),
      heapLimitBytes: getHeapStatistics().heap_size_limit,
      maxRssBytes: process.resourceUsage().maxRSS * 1024,
      matchesExpected,
    };
  } finally {
    joiner.dispose();
  }
}

async function main(): Promise<void> {
  const [step, modeArg, elementsArg, responseArg, overlapArg, directory] =
    process.argv.slice(2);
  if (directory === undefined) throw new Error("no round directory given");
  const round = [
    modeArg as PsiEngineMode,
    Number(elementsArg),
    Number(responseArg),
    Number(overlapArg),
    directory,
  ] as const;
  const result =
    step === "generate"
      ? await generate(...round)
      : step === "match-wasm"
        ? await match("wasm", ...round)
        : step === "match-native"
          ? await match("native", ...round)
          : undefined;
  if (result === undefined) throw new Error(`no probe step ${step}`);
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

await main();

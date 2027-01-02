import type {
  PackedEngine,
  PackedEngineError,
  PackedKey,
  PackedMatch,
} from "@openmined/psi.js/packed";

/**
 * An error shaped as the engine raises one: the bundles export its class as a
 * type only.
 */
export function engineError(
  code: number,
  engineStopped: boolean,
  message = `the engine failed with status ${String(code)}`,
): PackedEngineError {
  return Object.assign(new Error(message), {
    name: "PackedEngineError",
    code,
    engineStopped,
  });
}

/**
 * The engine's failures that are this computer's and not a refusal of the
 * partner's data: RESOURCE_EXHAUSTED, INTERNAL, and a stopped engine, whatever
 * its status.
 */
export const LOCAL_ENGINE_FAULTS: ReadonlyArray<
  [name: string, code: number, engineStopped: boolean]
> = [
  ["RESOURCE_EXHAUSTED", 8, false],
  ["INTERNAL", 13, false],
  ["INTERNAL from a stopped engine", 13, true],
  ["INVALID_ARGUMENT from a stopped engine", 3, true],
];

/**
 * The message a run ends on where the engine failed with `engineText` on this
 * computer.
 */
export function stoppedEncryptionMessage(engineText: string): string {
  return `The encryption stopped on this computer, which may be out of memory (${engineText}). Close other programs, or use a computer with more memory, and run the exchange again.`;
}

/** Every call a {@link PackedEngine} and the objects it returns answer. */
export const ENGINE_CALLS = [
  "allocateBytes",
  "allocateIndices",
  "view",
  "free",
  "generateKey",
  "keyFromBytes",
  "sortPoints",
  "exportBytes",
  "maskValues",
  "reMaskPoints",
  "createMatch",
  "deleteKey",
  "addSetupPiece",
  "sealSetup",
  "matchResponsePiece",
  "finish",
  "copyMatches",
  "deleteMatch",
] as const;

/** One of {@link ENGINE_CALLS}. */
export type EngineCall = (typeof ENGINE_CALLS)[number];

/** An engine call a {@link PackedEngine} user makes over a partner's frame. */
export type PartnerFrameStep = Extract<
  EngineCall,
  | "reMaskPoints"
  | "createMatch"
  | "addSetupPiece"
  | "sealSetup"
  | "matchResponsePiece"
  | "finish"
>;

// `library` with `before` run ahead of each call, which a throw from it
// replaces. As on the engine, a second free() or delete() does nothing. The
// first releases the real object whatever `before` does, so a failure a test
// sets up leaves nothing allocated.
function interceptedPsiLibrary(
  library: PackedEngine,
  before: (call: EngineCall) => void,
): PackedEngine {
  const at = <T>(call: EngineCall, run: () => T): T => {
    before(call);
    return run();
  };
  const once = (call: EngineCall, release: () => void): (() => void) => {
    let live = true;
    return () => {
      if (!live) return;
      live = false;
      release();
      before(call);
    };
  };
  // Changed in place: the engine refuses a buffer object it did not make.
  const intercepted = <T extends { view(): unknown; free(): void }>(
    buffer: T,
  ): T => {
    const view = buffer.view.bind(buffer);
    return Object.assign(buffer, {
      view: () => at("view", view),
      free: once("free", buffer.free.bind(buffer)),
    });
  };
  const interceptedMatch = (match: PackedMatch): PackedMatch => ({
    addSetupPiece: (bytes, length) =>
      at("addSetupPiece", () => match.addSetupPiece(bytes, length)),
    sealSetup: () => at("sealSetup", () => match.sealSetup()),
    matchResponsePiece: (bytes, length, progress) =>
      at("matchResponsePiece", () =>
        match.matchResponsePiece(bytes, length, progress),
      ),
    finish: (progress) => at("finish", () => match.finish(progress)),
    copyMatches: (responseIndices, setupIndices) =>
      at("copyMatches", () => match.copyMatches(responseIndices, setupIndices)),
    delete: once("deleteMatch", () => match.delete()),
  });
  const interceptedKey = (key: PackedKey): PackedKey => ({
    exportBytes: () => at("exportBytes", () => key.exportBytes()),
    maskValues: (values, offsets, out, options) =>
      at("maskValues", () => key.maskValues(values, offsets, out, options)),
    reMaskPoints: (points, out, options) =>
      at("reMaskPoints", () => key.reMaskPoints(points, out, options)),
    createMatch: (options) =>
      at("createMatch", () => interceptedMatch(key.createMatch(options))),
    delete: once("deleteKey", () => key.delete()),
  });
  return {
    backend: library.backend,
    allocateBytes: (length) =>
      at("allocateBytes", () => intercepted(library.allocateBytes(length))),
    allocateIndices: (length) =>
      at("allocateIndices", () => intercepted(library.allocateIndices(length))),
    generateKey: (suite) =>
      at("generateKey", () => interceptedKey(library.generateKey(suite))),
    keyFromBytes: (suite, key) =>
      at("keyFromBytes", () =>
        interceptedKey(library.keyFromBytes(suite, key)),
      ),
    sortPoints: (suite, points, permutation) =>
      at("sortPoints", () => library.sortPoints(suite, points, permutation)),
  };
}

/** `library`, adding the name of each call made to it to `calls`. */
export function recordingPsiLibrary(
  library: PackedEngine,
  calls: Array<EngineCall>,
): PackedEngine {
  return interceptedPsiLibrary(library, (call) => calls.push(call));
}

/**
 * `library` with one call failing with `failure`: the call at position `at`
 * among all the calls made to it, counted from 0, or every call of the name
 * `at`. Where `failure` stops the engine, every later call throws it too,
 * free() and delete() included, as the WebAssembly engine does once it has
 * aborted.
 */
export function failingPsiLibrary(
  library: PackedEngine,
  at: EngineCall | number,
  failure: Error,
): PackedEngine {
  const stops = "engineStopped" in failure && failure.engineStopped === true;
  let stopped = false;
  let position = 0;
  return interceptedPsiLibrary(library, (call) => {
    const fails = at === call || at === position;
    position += 1;
    if (!fails && !stopped) return;
    stopped ||= stops;
    throw failure;
  });
}

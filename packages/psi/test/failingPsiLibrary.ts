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

/** An engine call a {@link PackedEngine} user makes over a partner's frame. */
export type PartnerFrameStep =
  | "reMaskPoints"
  | "createMatch"
  | "addSetupPiece"
  | "sealSetup"
  | "matchResponsePiece"
  | "finish";

/**
 * `library` with the call `step` names throwing `failure` in place of running.
 */
export function failingPsiLibrary(
  library: PackedEngine,
  step: PartnerFrameStep,
  failure: Error,
): PackedEngine {
  const at = <T>(name: PartnerFrameStep, run: () => T): T => {
    if (name === step) throw failure;
    return run();
  };
  const failingMatch = (match: PackedMatch): PackedMatch => ({
    addSetupPiece: (bytes, length) =>
      at("addSetupPiece", () => match.addSetupPiece(bytes, length)),
    sealSetup: () => at("sealSetup", () => match.sealSetup()),
    matchResponsePiece: (bytes, length, progress) =>
      at("matchResponsePiece", () =>
        match.matchResponsePiece(bytes, length, progress),
      ),
    finish: (progress) => at("finish", () => match.finish(progress)),
    copyMatches: (responseIndices, setupIndices) =>
      match.copyMatches(responseIndices, setupIndices),
    delete: () => match.delete(),
  });
  const failingKey = (key: PackedKey): PackedKey => ({
    exportBytes: () => key.exportBytes(),
    maskValues: (values, offsets, out, options) =>
      key.maskValues(values, offsets, out, options),
    reMaskPoints: (points, out, options) =>
      at("reMaskPoints", () => key.reMaskPoints(points, out, options)),
    createMatch: (options) =>
      at("createMatch", () => failingMatch(key.createMatch(options))),
    delete: () => key.delete(),
  });
  return {
    backend: library.backend,
    allocateBytes: (length) => library.allocateBytes(length),
    allocateIndices: (length) => library.allocateIndices(length),
    generateKey: (suite) => failingKey(library.generateKey(suite)),
    keyFromBytes: (suite, key) => failingKey(library.keyFromBytes(suite, key)),
    sortPoints: (suite, points, permutation) =>
      library.sortPoints(suite, points, permutation),
  };
}

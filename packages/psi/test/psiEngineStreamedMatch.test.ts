import { describe, expect, test, vi } from "vitest";

import PSI from "@openmined/psi.js";
import type {
  PackedEngine,
  PackedKey,
  PackedMatch,
  PackedMatchCounts,
} from "@openmined/psi.js/packed";

import { PSI_ELEMENT_BYTES } from "@alcove/connection/psiElementScan";
import {
  PSI_ENGINE_SUITE,
  InProcessPsiEngine,
  setupNotStrictlyAscendingError,
  setupNotWholePointsError,
  type InProcessPsiEngineOptions,
} from "../src/psiEngine.ts";
import {
  InternalConsistencyError,
  isPsiLibraryFailure,
  ProtocolRefusalError,
} from "@alcove/errors/errors";
import { classifyFailure } from "@alcove/connection/failureClass";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { psiTestKey } from "../src/testing/fixedKeyPsiLibrary.ts";
import { loadNativeAddonOrSkip } from "@alcove/testkit/nativeAddon";
import {
  maskedSet,
  reMaskedSet,
  referenceAssociationTable,
  referenceSetup,
} from "../src/testing/packedPsiReference.ts";
import {
  engineError,
  failingPsiLibrary,
  LOCAL_ENGINE_FAULTS,
  stoppedEncryptionMessage,
  type PartnerFrameStep,
} from "./failingPsiLibrary.ts";

// The streamed match against the engine's one-piece match, under one key on
// both sides, on every backend the platform has: the setup fed in pieces cut
// at any byte, the response in pieces of any element count, each response
// element decrypted once, and a setup refused at the piece that shows the
// fault, before any match runs.

const SERVER_KEY = psiTestKey(0x31);
const CLIENT_KEY = psiTestKey(0x42);

const wasm = await PSI();
const native: PackedEngine | undefined = await loadNativeAddonOrSkip();

const serverValues = Array.from({ length: 120 }, (_, index) => `v-${index}`);
const clientValues = Array.from({ length: 90 }, (_, index) =>
  index % 3 === 0 ? `v-${index}` : `joiner-only-${index}`,
);

// `match` with the methods `overrides` names replaced.
function overriding(
  match: PackedMatch,
  overrides: Partial<PackedMatch>,
): PackedMatch {
  return {
    addSetupPiece: (bytes, length) => match.addSetupPiece(bytes, length),
    sealSetup: () => match.sealSetup(),
    matchResponsePiece: (bytes, length, progress) =>
      match.matchResponsePiece(bytes, length, progress),
    finish: (progress) => match.finish(progress),
    copyMatches: (responseIndices, setupIndices) =>
      match.copyMatches(responseIndices, setupIndices),
    delete: () => match.delete(),
    ...overrides,
  };
}

// `library` with every streamed match its keys create passed through `wrap`.
function watchedLibrary(
  library: PackedEngine,
  wrap: (match: PackedMatch) => PackedMatch,
): PackedEngine {
  const watched = (key: PackedKey): PackedKey => ({
    exportBytes: () => key.exportBytes(),
    maskValues: (values, offsets, out, options) =>
      key.maskValues(values, offsets, out, options),
    reMaskPoints: (points, out, options) =>
      key.reMaskPoints(points, out, options),
    createMatch: (options) => wrap(key.createMatch(options)),
    delete: () => key.delete(),
  });
  return {
    backend: library.backend,
    allocateBytes: (length) => library.allocateBytes(length),
    allocateIndices: (length) => library.allocateIndices(length),
    generateKey: (suite) => watched(library.generateKey(suite)),
    keyFromBytes: (suite, key) => watched(library.keyFromBytes(suite, key)),
    sortPoints: (suite, points, permutation) =>
      library.sortPoints(suite, points, permutation),
  };
}

// `library`, recording the counts each streamed match finishes with.
function recordingLibrary(
  library: PackedEngine,
  results: Array<PackedMatchCounts>,
): PackedEngine {
  return watchedLibrary(library, (match) =>
    overriding(match, {
      finish: (progress) => {
        const counts = match.finish(progress);
        results.push(counts);
        return counts;
      },
    }),
  );
}

interface Frames {
  readonly setup: Uint8Array;
  readonly response: Uint8Array;
  readonly responseElements: number;
  readonly expected: [Array<number>, Array<number>];
}

// A round's setup and response under the fixed keys, and the engine's own
// one-piece match over them.
function frames(
  library: PackedEngine,
  response: (points: Uint8Array) => Uint8Array = (points) => points,
): Frames {
  const { setup } = referenceSetup(library, SERVER_KEY, serverValues);
  const responsePoints = response(
    reMaskedSet(
      library,
      SERVER_KEY,
      maskedSet(library, CLIENT_KEY, clientValues),
    ),
  );
  return {
    setup,
    response: responsePoints,
    responseElements: responsePoints.byteLength / PSI_ELEMENT_BYTES,
    expected: referenceAssociationTable(
      library,
      CLIENT_KEY,
      setup,
      responsePoints,
    ),
  };
}

// `setup` with its elements at `at` and `at + 1` swapped.
function swapped(setup: Uint8Array, at: number): Uint8Array {
  const reordered = setup.slice();
  const first = at * PSI_ELEMENT_BYTES;
  reordered.set(
    setup.subarray(first + PSI_ELEMENT_BYTES, first + 2 * PSI_ELEMENT_BYTES),
    first,
  );
  reordered.set(
    setup.subarray(first, first + PSI_ELEMENT_BYTES),
    first + PSI_ELEMENT_BYTES,
  );
  return reordered;
}

// `bytes` cut every `size` bytes, with an empty piece between each two.
function pieces(bytes: Uint8Array, size: number): Array<Uint8Array> {
  const cut: Array<Uint8Array> = [];
  for (let start = 0; start < bytes.byteLength; start += size)
    cut.push(bytes.subarray(start, start + size), new Uint8Array(0));
  return cut;
}

function joiner(
  library: PackedEngine,
  options: InProcessPsiEngineOptions = {},
): InProcessPsiEngine {
  return new InProcessPsiEngine(
    library,
    "joiner",
    "joiner",
    "identifier-revealing",
    { secretKey: CLIENT_KEY, ...options },
  );
}

async function match(
  engine: InProcessPsiEngine,
  response: Uint8Array,
): Promise<[Array<number>, Array<number>]> {
  return engine.computeAssociationTable(response);
}

async function caught(run: () => Promise<unknown>): Promise<unknown> {
  return run().then(
    () => undefined,
    (error: unknown) => error,
  );
}

const SETUP_PIECE_BYTES = [
  1,
  2,
  PSI_ELEMENT_BYTES - 1,
  PSI_ELEMENT_BYTES,
  PSI_ELEMENT_BYTES + 1,
  1000,
];
const RESPONSE_PIECE_ELEMENTS = [undefined, 1, 7, 40];

test.each([
  [
    "setupNotStrictlyAscendingError",
    setupNotStrictlyAscendingError,
    "joiner protocol error: PSI server setup is not in strictly ascending element order",
  ],
  [
    "setupNotWholePointsError",
    setupNotWholePointsError,
    "joiner protocol error: PSI server setup is not a whole number of elements",
  ],
] as const)(
  "%s is the partner's protocol refusal, not a library failure",
  (_name, refusal, message) => {
    const error = refusal("joiner");
    expect(error).toBeInstanceOf(ProtocolRefusalError);
    expect(error.message).toBe(message);
    expect(classifyFailure(error)).toBe("partner-refused");
    expect(isPsiLibraryFailure(error)).toBe(false);
  },
);

describe.each([
  ["wasm", wasm],
  ["native addon", native],
])("the %s backend", (_name, library) => {
  describe("in identifier-revealing mode", () => {
    test("a setup fed in pieces, cut anywhere, matches as the one-piece match does, decrypting each response element once", async (ctx) => {
      if (!library) {
        ctx.skip();
        return;
      }
      const round = frames(library);
      for (const setupPieceBytes of [...SETUP_PIECE_BYTES, round.setup.length])
        for (const chunkElements of RESPONSE_PIECE_ELEMENTS) {
          const results: Array<PackedMatchCounts> = [];
          const engine = joiner(recordingLibrary(library, results), {
            ...(chunkElements === undefined ? {} : { chunkElements }),
          });
          const ticks: Array<number> = [];
          engine.observeProcessedElements((processed) => ticks.push(processed));
          try {
            for (const piece of pieces(round.setup, setupPieceBytes))
              await engine.receiveServerSetupPiece(piece);
            await engine.completeServerSetup();
            expect(await match(engine, round.response)).toStrictEqual(
              round.expected,
            );
          } finally {
            engine.dispose();
          }
          expect(results).toHaveLength(1);
          expect(results[0]!.responseCount).toBe(round.responseElements);
          const pieceCount =
            chunkElements === undefined
              ? 1
              : Math.ceil(round.responseElements / chunkElements);
          expect(ticks).toHaveLength(pieceCount - 1);
        }
    }, 60_000);

    test("a response repeating its elements matches as the one-piece match does, each repeat decrypted and counted once", async (ctx) => {
      if (!library) {
        ctx.skip();
        return;
      }
      const round = frames(library, (points) => {
        const repeated = new Uint8Array(
          points.byteLength + 30 * PSI_ELEMENT_BYTES,
        );
        repeated.set(points);
        repeated.set(
          points.subarray(0, 30 * PSI_ELEMENT_BYTES),
          points.byteLength,
        );
        return repeated;
      });
      const results: Array<PackedMatchCounts> = [];
      const engine = joiner(recordingLibrary(library, results), {
        chunkElements: 11,
      });
      try {
        await engine.receiveServerSetup(round.setup);
        const result = await match(engine, round.response);
        // The same pairs; ordered by partner index, ties by local index.
        const [local, partner] = result;
        const pairs = local.map((value, index) => [value, partner[index]!]);
        const [expectedLocal, expectedPartner] = round.expected;
        const expectedPairs = expectedLocal.map((value, index) => [
          value,
          expectedPartner[index]!,
        ]);
        const byPartner = (a: Array<number>, b: Array<number>) =>
          a[1]! - b[1]! || a[0]! - b[0]!;
        expect(pairs).toStrictEqual([...expectedPairs].sort(byPartner));
        expect(pairs).toStrictEqual([...pairs].sort(byPartner));
      } finally {
        engine.dispose();
      }
      expect(results[0]!.responseCount).toBe(round.responseElements);
    });

    test("a setup out of strictly ascending order is refused at the piece that shows it, before any match", async (ctx) => {
      if (!library) {
        ctx.skip();
        return;
      }
      const round = frames(library);
      const reordered = swapped(round.setup, 60);
      // The pair is out of order once element 61 ends.
      const pieceBytes = 500;
      const showing = Math.floor((62 * PSI_ELEMENT_BYTES - 1) / pieceBytes);
      const cut = pieces(reordered, pieceBytes).filter(
        (piece) => piece.length > 0,
      );
      expect(showing).toBeLessThan(cut.length - 1);
      const engine = joiner(library);
      try {
        for (const piece of cut.slice(0, showing))
          await engine.receiveServerSetupPiece(piece);
        const refusal = await caught(() =>
          engine.receiveServerSetupPiece(cut[showing]!),
        );
        expect(refusal).toBeInstanceOf(ProtocolRefusalError);
        expect((refusal as Error).message).toBe(
          "joiner protocol error: PSI server setup is not in strictly ascending element order",
        );
        expect(classifyFailure(refusal)).toBe("partner-refused");
        expect(isPsiLibraryFailure(refusal)).toBe(false);
        expect(
          ((await caught(() => match(engine, round.response))) as Error)
            .message,
        ).toMatch(/called before the partner's setup completed/);
      } finally {
        engine.dispose();
      }
    });
  });

  test("a response that is not a whole number of elements is refused as the partner's, before the engine sees it", async (ctx) => {
    if (!library) {
      ctx.skip();
      return;
    }
    const round = frames(library);
    const fed = vi.fn();
    const deleted = vi.fn();
    const watching = watchedLibrary(library, (match) =>
      overriding(match, {
        matchResponsePiece: (bytes, length, progress) => {
          fed();
          match.matchResponsePiece(bytes, length, progress);
        },
        delete: () => {
          deleted();
          match.delete();
        },
      }),
    );
    for (const unreadable of [
      round.response.subarray(0, round.response.length - 1),
      new Uint8Array(PSI_ELEMENT_BYTES + 1),
      new Uint8Array(1),
    ]) {
      const engine = joiner(watching);
      try {
        await engine.receiveServerSetup(round.setup);
        const refusal = await caught(() => match(engine, unreadable));
        expect(refusal).toBeInstanceOf(ProtocolRefusalError);
        expect((refusal as Error).message).toBe(
          "joiner protocol error: malformed inbound PSI response frame",
        );
        expect(classifyFailure(refusal)).toBe("partner-refused");
        expect(deleted).toHaveBeenCalledTimes(1);
      } finally {
        engine.dispose();
        deleted.mockClear();
      }
    }
    expect(fed).not.toHaveBeenCalled();
  });

  test("a setup ending inside an element is refused by name when it ends", async (ctx) => {
    if (!library) {
      ctx.skip();
      return;
    }
    const round = frames(library);
    for (const partial of [
      [round.setup.subarray(0, round.setup.length - 1)],
      [new Uint8Array(1)],
      [round.setup, new Uint8Array(PSI_ELEMENT_BYTES - 1)],
    ]) {
      const engine = joiner(library);
      try {
        for (const piece of partial)
          await engine.receiveServerSetupPiece(piece);
        const error = await caught(() => engine.completeServerSetup());
        expect(error).toBeInstanceOf(ProtocolRefusalError);
        expect((error as Error).message).toBe(
          "joiner protocol error: PSI server setup is not a whole number of elements",
        );
        expect(classifyFailure(error)).toBe("partner-refused");
        expect(isPsiLibraryFailure(error)).toBe(false);
      } finally {
        engine.dispose();
      }
    }
  });

  test("the engine refuses a setup in the texts the in-process engine names", async (ctx) => {
    if (!library) {
      ctx.skip();
      return;
    }
    const round = frames(library);
    const refusalOf = (pieces: ReadonlyArray<Uint8Array>): string => {
      const key = library.keyFromBytes(PSI_ENGINE_SUITE, CLIENT_KEY);
      const match = key.createMatch();
      try {
        for (const piece of pieces) {
          const bytes = library.allocateBytes(piece.byteLength);
          try {
            bytes.view().set(piece);
            match.addSetupPiece(bytes);
          } finally {
            bytes.free();
          }
        }
        match.sealSetup();
        return "";
      } catch (error) {
        return (error as Error).message;
      } finally {
        match.delete();
        key.delete();
      }
    };
    expect(refusalOf([swapped(round.setup, 60)])).toBe(
      "setup point 61 is not above point 60: the setup is not strictly ascending",
    );
    expect(refusalOf([round.setup.subarray(0, round.setup.length - 1)])).toBe(
      `the setup ends ${String(PSI_ELEMENT_BYTES - 1)} bytes into a ${String(PSI_ELEMENT_BYTES)}-byte point`,
    );
  });

  test("setup calls out of order are refused as the local faults they are", async (ctx) => {
    if (!library) {
      ctx.skip();
      return;
    }
    const round = frames(library);
    const engine = joiner(library);
    try {
      expect(await caught(() => engine.completeServerSetup())).toBeInstanceOf(
        InternalConsistencyError,
      );
      await engine.receiveServerSetup(round.setup);
      const late = await caught(() =>
        engine.receiveServerSetupPiece(round.setup),
      );
      expect(late).toBeInstanceOf(InternalConsistencyError);
      expect(isPsiLibraryFailure(late)).toBe(false);
    } finally {
      engine.dispose();
    }
  });

  test("dispose frees a setup's match whether it is being received or awaits its match", async (ctx) => {
    if (!library) {
      ctx.skip();
      return;
    }
    const round = frames(library);
    const deleted: Array<string> = [];
    const deleting = watchedLibrary(library, (match) =>
      overriding(match, {
        delete: () => {
          deleted.push("match");
          match.delete();
        },
      }),
    );
    const receiving = joiner(deleting);
    await receiving.receiveServerSetupPiece(round.setup.subarray(0, 100));
    receiving.dispose();
    const held = joiner(deleting);
    await held.receiveServerSetup(round.setup);
    held.dispose();
    expect(deleted).toStrictEqual(["match", "match"]);
  });
});

describe("an engine failure over a partner's frame", () => {
  // The round up to the step that fails, over the partner's own frames, and
  // the engine's disposal, as a run ends.
  const runTo = async (
    step: PartnerFrameStep,
    failure: Error,
  ): Promise<unknown> => {
    const round = frames(wasm);
    const library = failingPsiLibrary(wasm, step, failure);
    if (step === "reMaskPoints") {
      const sender = new InProcessPsiEngine(
        library,
        "starter",
        "starter",
        "identifier-revealing",
        { secretKey: SERVER_KEY },
      );
      return caught(async () => {
        try {
          await sender.processClientRequest(
            maskedSet(wasm, CLIENT_KEY, clientValues),
          );
        } finally {
          sender.dispose();
        }
      });
    }
    const engine = joiner(library);
    return caught(async () => {
      try {
        await engine.receiveServerSetup(round.setup);
        await match(engine, round.response);
      } finally {
        engine.dispose();
      }
    });
  };

  describe.each<PartnerFrameStep>([
    "reMaskPoints",
    "createMatch",
    "addSetupPiece",
    "sealSetup",
    "matchResponsePiece",
    "finish",
  ])("in %s", (step) => {
    test.each(LOCAL_ENGINE_FAULTS)(
      "%s is raised as a fault on this computer",
      async (_name, code, engineStopped) => {
        const failure = engineError(code, engineStopped);
        const raised = (await runTo(step, failure)) as Error;
        const sentence = stoppedEncryptionMessage(failure.message);
        expect(raised.message).toBe(sentence);
        expect(raised.cause).toBe(failure);
        expect(isPsiLibraryFailure(raised)).toBe(false);
        expect(classifyFailure(raised)).toBe("unavailable");
        expect(sanitizeErrorForDisplay(raised)).toBe(
          `${sentence}\ncaused by: ${failure.message}`,
        );
      },
    );

    test("a full stop ending the engine's text is left out", async () => {
      const failure = engineError(8, false, "no memory left.");
      const raised = (await runTo(step, failure)) as Error;
      expect(raised.message).toBe(stoppedEncryptionMessage("no memory left"));
    });

    test("a refusal of the data is tagged as the library's", async () => {
      const failure = engineError(3, false);
      const raised = await runTo(step, failure);
      expect(raised).toBe(failure);
      expect(isPsiLibraryFailure(raised)).toBe(true);
    });

    test.each([
      new RangeError("Array buffer allocation failed"),
      new InternalConsistencyError("a check on Alcove's own state failed"),
    ])("$name, not the engine's, crosses unchanged", async (failure) => {
      const raised = await runTo(step, failure);
      expect(raised).toBe(failure);
      expect(isPsiLibraryFailure(raised)).toBe(false);
    });
  });
});

test("an association table out of response order is refused as a local fault", async () => {
  const round = frames(wasm);
  const reversing = watchedLibrary(wasm, (match) =>
    overriding(match, {
      copyMatches: (responseIndices, setupIndices) => {
        match.copyMatches(responseIndices, setupIndices);
        responseIndices.view().reverse();
        setupIndices.view().reverse();
      },
    }),
  );
  const engine = joiner(reversing);
  try {
    await engine.receiveServerSetup(round.setup);
    const refusal = await caught(() =>
      engine.computeAssociationTable(round.response),
    );
    expect(refusal).toBeInstanceOf(InternalConsistencyError);
  } finally {
    engine.dispose();
  }
});

test("a match whose decrypted count differs from the response's element count is refused as a local fault", async () => {
  const round = frames(wasm);
  const finish = vi.fn((counts: PackedMatchCounts) => ({
    ...counts,
    responseCount: counts.responseCount * 2,
  }));
  const doubling = watchedLibrary(wasm, (match) =>
    overriding(match, {
      finish: (progress) => finish(match.finish(progress)),
    }),
  );
  const engine = joiner(doubling, { chunkElements: 10 });
  try {
    await engine.receiveServerSetup(round.setup);
    const refusal = await caught(() =>
      engine.computeAssociationTable(round.response),
    );
    expect(refusal).toBeInstanceOf(InternalConsistencyError);
    expect(finish).toHaveBeenCalledTimes(1);
  } finally {
    engine.dispose();
  }
});

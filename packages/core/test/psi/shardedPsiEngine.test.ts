import { afterEach, describe, expect, test, vi } from "vitest";
import type { Mock } from "vitest";

import PSI from "@openmined/psi.js";
import type { PackedEngine } from "@openmined/psi.js/packed";

import { PSI_ELEMENT_BYTES } from "@alcove/connection/psiElementScan";
import {
  InternalConsistencyError,
  PartnerProtocolRefusalError,
  ShardStalledError,
} from "@alcove/errors/errors";
import { InProcessPsiEngine } from "../../src/psi/psiEngine.ts";
import {
  ShardedPsiEngine,
  shardHelperMode,
  shardStalledError,
} from "../../src/psi/shardedPsiEngine.ts";
import { loadNativeAddonOrSkip } from "../utils/nativeAddon.ts";
import {
  fixEveryPermutation,
  keyedEngine,
  MIN_SHARD_ELEMENTS,
  shardedEngine,
} from "../utils/shardedPsiEngines.ts";

import type { PsiEngine, PsiEngineMode } from "../../src/psi/psiEngine.ts";

// A sharded request or response goes on the wire as the bytes one engine
// produces for the same key and values. The shard floor is set low so a unit
// run shards a set it can afford to mask.

const TOTAL = 200;

const serverValues = Array.from({ length: TOTAL }, (_, index) => `v-${index}`);
// Repeats sit in different shards from their first occurrence, so a count-only
// filter applied per shard would keep them where the whole-set filter drops them.
const clientValues = Array.from({ length: TOTAL }, (_, index) => {
  if (index === 150) return "v-0";
  if (index === 199) return "v-2";
  return index % 2 === 0 ? `v-${index}` : `joiner-only-${index}`;
});

const wasm = await PSI();
const native: PackedEngine | undefined = await loadNativeAddonOrSkip();

afterEach(() => vi.restoreAllMocks());

describe.each([
  ["wasm", wasm],
  ["native addon", native],
])("the %s backend", (_name, library) => {
  describe.each<PsiEngineMode>(["identifier-revealing"])(
    "a %s round",
    (mode) => {
      test.for([1, 2, 3, 5])(
        "across %i engines puts one engine's bytes on the wire",
        async (engines, ctx) => {
          if (!library) {
            ctx.skip();
            return;
          }
          const single = {
            starter: keyedEngine(library, "starter", mode),
            joiner: keyedEngine(library, "joiner", mode),
          };
          const sharded = {
            starter: shardedEngine(library, "starter", mode, engines),
            joiner: shardedEngine(library, "joiner", mode, engines),
          };
          try {
            const setup = await single.starter.createServerSetup(serverValues);
            expect(
              await sharded.starter.createServerSetup(serverValues),
            ).toStrictEqual(setup);

            const request =
              await single.joiner.createClientRequest(clientValues);
            expect(
              await sharded.joiner.createClientRequest(clientValues),
            ).toEqual(request);

            const response = await single.starter.processClientRequest(request);
            expect(await sharded.starter.processClientRequest(request)).toEqual(
              response,
            );

            await single.joiner.receiveServerSetup(setup.setup);
            await sharded.joiner.receiveServerSetup(setup.setup);
            expect(
              await sharded.joiner.computeAssociationTable(response),
            ).toStrictEqual(
              await single.joiner.computeAssociationTable(response),
            );
          } finally {
            for (const engine of [
              single.starter,
              single.joiner,
              sharded.starter,
              sharded.joiner,
            ])
              engine.dispose();
          }
        },
      );
    },
  );

  test("a partner request that is not a whole number of elements is refused as one engine refuses it", async (ctx) => {
    if (!library) {
      ctx.skip();
      return;
    }
    const single = keyedEngine(library, "starter", "identifier-revealing");
    const sharded = shardedEngine(
      library,
      "starter",
      "identifier-revealing",
      3,
    );
    try {
      const request = new Uint8Array(TOTAL * PSI_ELEMENT_BYTES - 1);
      const refusal = await Promise.resolve()
        .then(() => single.processClientRequest(request))
        .then(
          () => undefined,
          (error: unknown) => error,
        );
      expect(refusal).toBeInstanceOf(PartnerProtocolRefusalError);
      await expect(sharded.processClientRequest(request)).rejects.toThrow(
        (refusal as Error).message,
      );
    } finally {
      single.dispose();
      sharded.dispose();
    }
  });
});

describe("the sharded engine in the count-only-permuted mode", () => {
  const mode: PsiEngineMode = "count-only-permuted";

  // A starter whose engines each record the requests they are asked to answer.
  const answeringEngines = (engineMode: PsiEngineMode, engines: number) => {
    const primary = keyedEngine(wasm, "starter", engineMode);
    const helpers = Array.from({ length: engines - 1 }, () =>
      keyedEngine(wasm, "starter", shardHelperMode(engineMode)),
    );
    return {
      sharded: new ShardedPsiEngine("starter", engineMode, primary, helpers, {
        minShardElements: MIN_SHARD_ELEMENTS,
      }),
      primaryAnswers: vi.spyOn(primary, "processClientRequest"),
      helperAnswers: helpers.map((helper) =>
        vi.spyOn(helper, "processClientRequest"),
      ),
    };
  };

  test.for([2, 3, 5])(
    "across %i engines the primary answers the whole request, to one engine's bytes under the same pi, at a size the other modes split",
    async (engines) => {
      fixEveryPermutation((owner) => vi.spyOn(owner, "draw"));
      const permuted = answeringEngines(mode, engines);
      const split = answeringEngines("identifier-revealing", engines);
      const single = keyedEngine(wasm, "starter", mode);
      const joiner = keyedEngine(wasm, "joiner", mode);
      const revealingJoiner = keyedEngine(
        wasm,
        "joiner",
        "identifier-revealing",
      );
      try {
        const request = await joiner.createClientRequest(serverValues);
        expect(
          await permuted.sharded.processClientRequest(
            request,
            serverValues.length,
          ),
        ).toEqual(
          await single.processClientRequest(request, serverValues.length),
        );
        expect(permuted.primaryAnswers).toHaveBeenCalledOnce();
        expect(permuted.primaryAnswers).toHaveBeenCalledWith(
          request,
          serverValues.length,
          undefined,
        );
        for (const answer of permuted.helperAnswers)
          expect(answer).not.toHaveBeenCalled();

        await split.sharded.processClientRequest(
          await revealingJoiner.createClientRequest(serverValues),
        );
        for (const answer of split.helperAnswers)
          expect(answer).toHaveBeenCalledOnce();
      } finally {
        for (const engine of [
          permuted.sharded,
          split.sharded,
          single,
          joiner,
          revealingJoiner,
        ])
          engine.dispose();
      }
    },
  );

  test("a request short of its declared records is refused for its element count, before pi is drawn", async () => {
    const draws = fixEveryPermutation((owner) => vi.spyOn(owner, "draw"));
    const sharded = shardedEngine(wasm, "starter", mode, 3);
    const joiner = keyedEngine(wasm, "joiner", mode);
    try {
      const short = await joiner.createClientRequest(serverValues.slice(1));
      const refused = sharded.processClientRequest(short, serverValues.length);
      await expect(refused).rejects.toBeInstanceOf(PartnerProtocolRefusalError);
      await expect(refused).rejects.toThrow(
        `the partner's PSI request has ${String(serverValues.length - 1)} elements for its ${String(serverValues.length)} declared records`,
      );
      expect(draws).not.toHaveBeenCalled();
    } finally {
      sharded.dispose();
      joiner.dispose();
    }
  });

  test("a value repeated across two parts is refused, as one engine refuses it", async () => {
    const sharded = shardedEngine(wasm, "joiner", mode, 3);
    try {
      const repeated = [...serverValues];
      repeated[TOTAL - 1] = repeated[0]!;
      const refused = sharded.createClientRequest(repeated);
      await expect(refused).rejects.toBeInstanceOf(InternalConsistencyError);
      await expect(refused).rejects.toThrow(/was given a repeated value/);
    } finally {
      sharded.dispose();
    }
  });

  test("a primary that is not built to create the first part of a split request is refused at construction", () => {
    expect(
      () => new ShardedPsiEngine("starter", mode, fakeEngine(), []),
    ).toThrow(
      "starter: a sharded PSI engine in the count-only-permuted mode needs a primary built in that mode that creates the first part of a split request",
    );
  });

  test("a primary built in the identifier-revealing mode is refused at construction, and one in this mode is not", () => {
    const mismatched = keyedEngine(wasm, "starter", "identifier-revealing");
    const matching = keyedEngine(wasm, "starter", mode);
    const helper = keyedEngine(wasm, "starter", shardHelperMode(mode));
    try {
      const refused = () =>
        new ShardedPsiEngine("starter", mode, mismatched, [helper]);
      expect(refused).toThrow(InternalConsistencyError);
      expect(refused).toThrow(
        "starter: a sharded PSI engine in the count-only-permuted mode needs a primary built in that mode that creates the first part of a split request",
      );
      expect(
        new ShardedPsiEngine("starter", mode, matching, [helper]),
      ).toBeInstanceOf(ShardedPsiEngine);
    } finally {
      for (const engine of [mismatched, matching, helper]) engine.dispose();
    }
  });

  test("a disposed engine refuses a split operation before any engine sees it", async () => {
    const engines = [fakeEngine(), fakeEngine()];
    const engine = new ShardedPsiEngine(
      "joiner",
      "identifier-revealing",
      engines[0]!,
      engines.slice(1),
      { minShardElements: 1 },
    );
    engine.dispose();
    await expect(engine.createClientRequest(["a", "b"])).rejects.toThrow(
      "joiner: createClientRequest called on a disposed PSI engine",
    );
    await expect(
      engine.processClientRequest(new Uint8Array(0)),
    ).rejects.toThrow(
      "joiner: processClientRequest called on a disposed PSI engine",
    );
    for (const each of engines) {
      expect(each.createClientRequest).not.toHaveBeenCalled();
      expect(each.processClientRequest).not.toHaveBeenCalled();
    }
  });

  test("the helper mode is identifier-revealing in either mode", () => {
    expect(shardHelperMode("identifier-revealing")).toBe(
      "identifier-revealing",
    );
    expect(shardHelperMode("count-only-permuted")).toBe("identifier-revealing");
  });
});

describe("the sharded engine's split", () => {
  test("a set too small for a second shard runs on the primary alone", async () => {
    const single = keyedEngine(wasm, "joiner", "identifier-revealing");
    const helper = fakeEngine();
    const engine = new ShardedPsiEngine(
      "joiner",
      "identifier-revealing",
      keyedEngine(wasm, "joiner", "identifier-revealing"),
      [helper],
      { minShardElements: MIN_SHARD_ELEMENTS },
    );
    try {
      const values = clientValues.slice(0, 2 * MIN_SHARD_ELEMENTS - 1);
      expect(await engine.createClientRequest(values)).toEqual(
        await single.createClientRequest(values),
      );
      expect(helper.createClientRequest).not.toHaveBeenCalled();
    } finally {
      engine.dispose();
      single.dispose();
    }
  });

  test.each([
    ["at the most it splits, across every engine", TOTAL, 1],
    ["one above it, on the primary alone", TOTAL - 1, 0],
  ] as const)(
    "a request %s, is answered to one engine's bytes",
    async (_name, maxSplitAnswerElements, helperAnswers) => {
      const mode = "identifier-revealing";
      const single = keyedEngine(wasm, "starter", mode);
      const helper = keyedEngine(wasm, "starter", shardHelperMode(mode));
      const answers = vi.spyOn(helper, "processClientRequest");
      const joiner = keyedEngine(wasm, "joiner", mode);
      const engine = new ShardedPsiEngine(
        "starter",
        mode,
        keyedEngine(wasm, "starter", mode),
        [helper],
        { minShardElements: MIN_SHARD_ELEMENTS, maxSplitAnswerElements },
      );
      try {
        const request = await joiner.createClientRequest(serverValues);
        expect(await engine.processClientRequest(request)).toEqual(
          await single.processClientRequest(request),
        );
        expect(answers).toHaveBeenCalledTimes(helperAnswers);
      } finally {
        for (const each of [engine, single, joiner]) each.dispose();
      }
    },
  );

  test("the most elements an answer is split at leaves request creation split at any size", async () => {
    const engines = [fakeEngine(), fakeEngine()];
    for (const engine of engines)
      engine.createClientRequest.mockResolvedValue(new Uint8Array(0));
    const engine = new ShardedPsiEngine(
      "joiner",
      "identifier-revealing",
      engines[0]!,
      engines.slice(1),
      { minShardElements: 1, maxSplitAnswerElements: 1 },
    );
    await engine.createClientRequest(["a", "b"]);
    for (const each of engines)
      expect(each.createClientRequest).toHaveBeenCalledOnce();
    engine.dispose();
  });

  test("the running count sums the shards and stops short of the total", async () => {
    const engine = shardedEngine(wasm, "joiner", "identifier-revealing", 3);
    const reported: Array<number> = [];
    engine.observeProcessedElements((processed) => reported.push(processed));
    try {
      await engine.createClientRequest(clientValues);
    } finally {
      engine.dispose();
    }
    // Three shards of 66, 67 and 67, which mask on this thread last first:
    // each finished shard adds its range while another still runs, and the
    // last one's finish is the settle report's.
    expect(reported).toStrictEqual([67, 134]);
  });

  test("the primary's shard starts after every other shard has its part", async () => {
    const started: Array<string> = [];
    const engines = ["primary", "first helper", "second helper"].map((name) => {
      const engine = fakeEngine();
      engine.createClientRequest.mockImplementation(() => {
        started.push(name);
        return Promise.resolve(new Uint8Array(0));
      });
      return engine;
    });
    const engine = new ShardedPsiEngine(
      "joiner",
      "identifier-revealing",
      engines[0]!,
      engines.slice(1),
      { minShardElements: 1 },
    );
    await engine.createClientRequest(["a", "b", "c"]);
    expect(started).toStrictEqual(["second helper", "first helper", "primary"]);
  });

  test("an operation on the primary alone passes its count through", async () => {
    const primary = fakeEngine();
    const engine = new ShardedPsiEngine(
      "joiner",
      "identifier-revealing",
      primary,
      [fakeEngine()],
    );
    const reported: Array<number> = [];
    engine.observeProcessedElements((processed) => reported.push(processed));
    primary.report?.(7);
    expect(reported).toStrictEqual([7]);
  });

  test("a failed split reports nothing for the shards still running", async () => {
    const primary = fakeEngine();
    primary.createClientRequest.mockRejectedValue(new Error("primary failed"));
    const helper = fakeEngine();
    let finishHelper: (bytes: Uint8Array) => void = () => undefined;
    helper.createClientRequest.mockReturnValue(
      new Promise<Uint8Array>((resolve) => {
        finishHelper = resolve;
      }),
    );
    const engine = new ShardedPsiEngine(
      "joiner",
      "identifier-revealing",
      primary,
      [helper],
      { minShardElements: 1 },
    );
    const reported: Array<number> = [];
    engine.observeProcessedElements((processed) => reported.push(processed));
    await expect(engine.createClientRequest(["a", "b"])).rejects.toThrow(
      "primary failed",
    );
    helper.report?.(1);
    finishHelper(new Uint8Array(0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(reported).toStrictEqual([]);
  });

  test("a stop reaches every engine", () => {
    const engines = [fakeEngine(false), fakeEngine(true), fakeEngine(false)];
    const engine = new ShardedPsiEngine(
      "joiner",
      "identifier-revealing",
      engines[0]!,
      engines.slice(1),
    );
    expect(engine.stopInFlight()).toBe(true);
    for (const each of engines)
      expect(each.stopInFlight).toHaveBeenCalledOnce();
  });

  test("dispose reaches every engine once, past one that throws", () => {
    const failing = fakeEngine();
    failing.dispose.mockImplementation(() => {
      throw new Error("dispose failed");
    });
    const engines = [fakeEngine(), failing, fakeEngine()];
    const engine = new ShardedPsiEngine(
      "joiner",
      "identifier-revealing",
      engines[0]!,
      engines.slice(1),
    );
    expect(() => engine.dispose()).toThrow("dispose failed");
    engine.dispose();
    for (const each of engines) expect(each.dispose).toHaveBeenCalledOnce();
  });
});

describe("helpers built from the primary's copied key", () => {
  test.for<["starter" | "joiner", PsiEngineMode]>([
    ["joiner", "identifier-revealing"],
    ["joiner", "count-only-permuted"],
    ["starter", "identifier-revealing"],
  ])(
    "a %s in %s mode puts the primary's own bytes on the wire",
    async ([role, mode]) => {
      // The count-only-permuted mode takes distinct values.
      const values =
        mode === "count-only-permuted" ? serverValues : clientValues;
      const primary = new InProcessPsiEngine(wasm, role, role, mode);
      const helpers = [1, 2].map(
        () =>
          new InProcessPsiEngine(wasm, role, role, shardHelperMode(mode), {
            secretKey: primary.copySecretKey(),
          }),
      );
      const single = new InProcessPsiEngine(wasm, role, role, mode, {
        secretKey: primary.copySecretKey(),
      });
      const partner = keyedEngine(wasm, "joiner", mode);
      const sharded = new ShardedPsiEngine(role, mode, primary, helpers, {
        minShardElements: MIN_SHARD_ELEMENTS,
      });
      try {
        if (role === "joiner")
          expect(await sharded.createClientRequest(values)).toEqual(
            await single.createClientRequest(values),
          );
        else {
          const request = await partner.createClientRequest(values);
          expect(await sharded.processClientRequest(request)).toEqual(
            await single.processClientRequest(request),
          );
        }
      } finally {
        for (const engine of [sharded, single, partner]) engine.dispose();
      }
    },
  );

  test("each copy is its own buffer, and a disposed engine refuses one", () => {
    const engine = new InProcessPsiEngine(
      wasm,
      "joiner",
      "joiner",
      "identifier-revealing",
    );
    const first = engine.copySecretKey();
    const second = engine.copySecretKey();
    expect(first.byteLength).toBe(48);
    expect(first.buffer).not.toBe(second.buffer);
    expect(first).toEqual(second);
    engine.dispose();
    expect(() => engine.copySecretKey()).toThrow(/holds no secret key/);
  });
});

describe("the shard progress timeout", () => {
  const TIMEOUT_MS = 60_000;

  function pendingEngine(): FakeEngine & { finish: () => void } {
    const engine = fakeEngine() as FakeEngine & { finish: () => void };
    engine.createClientRequest.mockReturnValue(
      new Promise<Uint8Array>((resolve) => {
        engine.finish = () => resolve(new Uint8Array(0));
      }),
    );
    return engine;
  }

  test("a shard silent past the timeout fails the split at once", async () => {
    vi.useFakeTimers();
    try {
      const primary = pendingEngine();
      const helper = pendingEngine();
      const engine = new ShardedPsiEngine(
        "joiner",
        "identifier-revealing",
        primary,
        [helper],
        { minShardElements: 1, shardProgressTimeoutMs: TIMEOUT_MS },
      );
      const outcome = engine.createClientRequest(["a", "b"]).then(
        () => undefined,
        (error: unknown) => error,
      );
      await vi.advanceTimersByTimeAsync(TIMEOUT_MS - 1);
      primary.report?.(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(await outcome).toEqual(
        new ShardStalledError(
          "Encrypting or matching the data made no progress for 1 minute. Run the exchange again.",
        ),
      );
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  test("ticks keep a shard's timeout from expiring, and a settled split leaves no timer", async () => {
    vi.useFakeTimers();
    try {
      const primary = pendingEngine();
      const helper = pendingEngine();
      const engine = new ShardedPsiEngine(
        "joiner",
        "identifier-revealing",
        primary,
        [helper],
        { minShardElements: 1, shardProgressTimeoutMs: TIMEOUT_MS },
      );
      const done = engine.createClientRequest(["a", "b"]);
      for (let tick = 1; tick <= 5; tick += 1) {
        await vi.advanceTimersByTimeAsync(TIMEOUT_MS - 1);
        primary.report?.(tick);
        helper.report?.(tick);
      }
      primary.finish();
      await vi.advanceTimersByTimeAsync(TIMEOUT_MS - 1);
      helper.finish();
      await expect(done).resolves.toBeInstanceOf(Uint8Array);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a shard that settles restarts the timeouts of the shards still running", async () => {
    vi.useFakeTimers();
    try {
      const primary = pendingEngine();
      const helper = pendingEngine();
      const engine = new ShardedPsiEngine(
        "joiner",
        "identifier-revealing",
        primary,
        [helper],
        { minShardElements: 1, shardProgressTimeoutMs: TIMEOUT_MS },
      );
      const outcome = engine.createClientRequest(["a", "b"]).then(
        () => undefined,
        (error: unknown) => error,
      );
      await vi.advanceTimersByTimeAsync(TIMEOUT_MS - 1);
      primary.finish();
      await vi.advanceTimersByTimeAsync(TIMEOUT_MS - 1);
      expect(vi.getTimerCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(await outcome).toEqual(shardStalledError(TIMEOUT_MS));
    } finally {
      vi.useRealTimers();
    }
  });

  test("a helper's ticks that waited behind the primary's part, held past the timeout, do not fail the split", async () => {
    const timeoutMs = 50;
    const { port1: toPrimary, port2: atPrimary } = new MessageChannel();
    try {
      const helper = fakeEngine();
      helper.createClientRequest.mockImplementation(
        () =>
          new Promise<Uint8Array>((resolve) => {
            atPrimary.onmessage = ({ data }: MessageEvent<number>) => {
              if (data < 3) helper.report?.(data);
              else resolve(new Uint8Array(0));
            };
            for (const processed of [1, 2, 3]) toPrimary.postMessage(processed);
          }),
      );
      const primary = fakeEngine();
      primary.createClientRequest.mockImplementation(() => {
        const release = performance.now() + 3 * timeoutMs;
        while (performance.now() < release);
        return Promise.resolve(new Uint8Array(0));
      });
      const engine = new ShardedPsiEngine(
        "joiner",
        "identifier-revealing",
        primary,
        [helper],
        { minShardElements: 1, shardProgressTimeoutMs: timeoutMs },
      );
      const reported: Array<number> = [];
      engine.observeProcessedElements((processed) => reported.push(processed));
      await expect(
        engine.createClientRequest(["a", "b", "c", "d"]),
      ).resolves.toBeInstanceOf(Uint8Array);
      expect(reported).toEqual([2, 3, 4]);
    } finally {
      toPrimary.close();
      atPrimary.close();
    }
  });

  test("the message states a timeout that is not whole minutes in seconds", () => {
    expect(shardStalledError(90_000).message).toBe(
      "Encrypting or matching the data made no progress for 90 seconds. Run the exchange again.",
    );
  });
});

type FakeEngine = PsiEngine & {
  processClientRequest: Mock<(requestBytes: Uint8Array) => Promise<Uint8Array>>;
  createClientRequest: Mock<
    (values: ReadonlyArray<string>) => Promise<Uint8Array>
  >;
  stopInFlight: Mock<() => boolean>;
  dispose: Mock<() => void>;
  report?: (processed: number) => void;
};

function fakeEngine(stops = false): FakeEngine {
  const refuse = (): Promise<never> =>
    Promise.reject(new Error("not expected in this test"));
  const engine: FakeEngine = {
    createServerSetup: refuse,
    processClientRequest: vi.fn(refuse),
    createClientRequest: vi.fn(refuse),
    receiveServerSetup: refuse,
    receiveServerSetupPiece: refuse,
    completeServerSetup: refuse,
    discardServerSetup: refuse,
    computeAssociationTable: refuse,
    createPermutedSetup: refuse,
    receiveIndexTable: refuse,
    matchPermutedRound: refuse,
    finishPermutedCount: refuse,
    observeProcessedElements: (report) => {
      engine.report = report;
    },
    stopInFlight: vi.fn(() => stops),
    dispose: vi.fn<() => void>(),
  };
  return engine;
}

import { afterEach, beforeAll, expect, test, vi } from "vitest";

import PSI from "@openmined/psi.js";

import { HeldPermutation } from "../src/internal/countOnlyPermutation.ts";
import {
  InProcessPsiEngine,
  SEARCH_REPORT_INTERVAL_MS,
} from "../src/psiEngine.ts";
import {
  PsiOperationStoppedError,
  servePsiWorker,
  WorkerPsiEngine,
  type PsiWorkerResponse,
} from "../src/psiWorkerEngine.ts";
import { shardStalledError } from "../src/shardedPsiEngine.ts";
import {
  fixedKeyPsiLibrary,
  psiTestKey,
} from "../src/testing/fixedKeyPsiLibrary.ts";

// A count-only round shaped so its maximum-matching search outlasts the
// progress timeout, run on the test's own thread under fake timers: each clock
// reading the search takes moves the fake clock, so the search lasts as long
// as a slow computer's would and the engine's timeout can expire inside it.

const psiLibrary = await PSI();

const SLOTS = 100;
const REQUEST_WIDTH = 4;
const SETUP_WIDTH = 2;
const PSEUDONYMS = 3 * SLOTS;
const CHUNK_ELEMENTS = 100;
const BETWEEN_CHUNKS = [100, 200, 300];
const LAST_CHUNK_COUNT = 300;
const TIMEOUT_MS = 3 * SEARCH_REPORT_INTERVAL_MS;
const CLOCK_STEP_MS = SEARCH_REPORT_INTERVAL_MS / 2;

// Pseudonym `s` pairs with slots `s` and `s + 1`, one chain the search's first
// pass matches whole. Two more pseudonyms pair with each slot alone, and the
// failed search from each runs along the rest of the chain. An element no pair
// names is a value only its own party holds.
function shapedBlocks(): { setup: Array<string>; request: Array<string> } {
  const slotsOf = (pseudonym: number): Array<number> =>
    pseudonym < SLOTS
      ? [pseudonym, pseudonym + 1].filter((slot) => slot < SLOTS)
      : [Math.floor((pseudonym - SLOTS) / 2)];
  const bySlot = Array.from({ length: SLOTS }, (): Array<string> => []);
  const setup: Array<string> = [];
  for (let pseudonym = 0; pseudonym < PSEUDONYMS; pseudonym += 1) {
    const slots = slotsOf(pseudonym);
    for (let place = 0; place < SETUP_WIDTH; place += 1) {
      const slot = slots[place];
      const value = `${String(pseudonym)}-${String(slot ?? "unpaired")}`;
      setup.push(value);
      if (slot !== undefined) bySlot[slot]!.push(value);
    }
  }
  const request = bySlot.flatMap((values, slot) =>
    Array.from(
      { length: REQUEST_WIDTH },
      (_, place) => values[place] ?? `slot-${String(slot)}-${String(place)}`,
    ),
  );
  return { setup, request };
}

const JOINER_KEY = psiTestKey(5);
const { setup: setupValues, request: requestValues } = shapedBlocks();
let frames: {
  setup: Uint8Array;
  indexTable: Int32Array;
  response: Uint8Array;
};

beforeAll(async () => {
  // The order a deviating sender would choose: the search's first pass meets
  // the chain first.
  const draw = vi
    .spyOn(HeldPermutation, "draw")
    .mockImplementation(
      (size) =>
        new HeldPermutation(Int32Array.from({ length: size }, (_, i) => i)),
    );
  const mode = "count-only-permuted";
  const sender = new InProcessPsiEngine(psiLibrary, "starter", "s", mode);
  const joiner = new InProcessPsiEngine(
    fixedKeyPsiLibrary(psiLibrary, JOINER_KEY),
    "joiner",
    "r",
    mode,
  );
  try {
    const { setup, indexTable } = await sender.createPermutedSetup(
      setupValues,
      SETUP_WIDTH,
    );
    const response = await sender.processClientRequest(
      await joiner.createClientRequest(requestValues, REQUEST_WIDTH),
      SLOTS,
      REQUEST_WIDTH,
    );
    frames = { setup, indexTable, response };
  } finally {
    sender.dispose();
    joiner.dispose();
    draw.mockRestore();
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

// A receiver's worker engine at the match of the shaped round. Every message
// the worker posts is kept, and `delivers` says which reach the host.
async function receiverAtMatch(
  delivers: (posted: number) => boolean = () => true,
): Promise<{
  engine: WorkerPsiEngine;
  posted: Array<PsiWorkerResponse>;
  match: () => Promise<void>;
}> {
  vi.useFakeTimers();
  const posted: Array<PsiWorkerResponse> = [];
  let matching = false;
  let deliver: (response: PsiWorkerResponse) => void = () => {};
  const dispatch = servePsiWorker(
    fixedKeyPsiLibrary(psiLibrary, JOINER_KEY),
    { role: "joiner", id: "r", mode: "count-only-permuted" },
    (response) => {
      if (matching) {
        posted.push(response);
        if (!delivers(posted.length)) return;
      }
      deliver(structuredClone(response));
    },
    { chunkElements: CHUNK_ELEMENTS },
  );
  const engine = new WorkerPsiEngine(
    {
      postMessage: (request, transfer = []) =>
        dispatch(structuredClone(request, { transfer: [...transfer] })),
      setHandlers: ({ onMessage }) => {
        deliver = onMessage;
      },
      terminate: () => {},
    },
    { progressTimeoutMs: TIMEOUT_MS },
  );
  await engine.receiveServerSetup(frames.setup);
  await engine.receiveIndexTable(frames.indexTable, SETUP_WIDTH);
  await engine.createClientRequest(requestValues, REQUEST_WIDTH);
  const match = (): Promise<void> => {
    matching = true;
    const now = performance.now.bind(performance);
    vi.spyOn(performance, "now").mockImplementation(() => {
      vi.advanceTimersByTime(CLOCK_STEP_MS);
      return now();
    });
    return engine.matchPermutedRound(frames.response);
  };
  return { engine, posted, match };
}

test("a round whose search outlasts the progress timeout completes with its count, and its reports only repeat the last chunk's", async () => {
  const { engine, posted, match } = await receiverAtMatch();
  const startedAt = Date.now();
  try {
    await match();
    expect(Date.now() - startedAt).toBeGreaterThan(2 * TIMEOUT_MS);
    expect(await engine.finishPermutedCount()).toBe(SLOTS);
  } finally {
    engine.dispose();
  }
  const ticks = posted.filter((response) => !("ok" in response));
  const [{ id }] = posted as [PsiWorkerResponse];
  const repeats = ticks.slice(BETWEEN_CHUNKS.length);
  expect(ticks.slice(0, BETWEEN_CHUNKS.length)).toStrictEqual(
    BETWEEN_CHUNKS.map((processed) => ({ id, processed })),
  );
  expect(repeats.length).toBeGreaterThan(5);
  for (const repeat of repeats)
    expect(repeat).toStrictEqual({ id, processed: LAST_CHUNK_COUNT });
});

test("a worker that stops during a round's search fails its call as stalled", async () => {
  const { engine, posted, match } = await receiverAtMatch(
    (count) => count <= BETWEEN_CHUNKS.length + 2,
  );
  try {
    await expect(match()).rejects.toEqual(shardStalledError(TIMEOUT_MS));
    expect(engine.stalled).toBe(true);
    expect(posted[BETWEEN_CHUNKS.length + 1]).toMatchObject({
      processed: LAST_CHUNK_COUNT,
    });
  } finally {
    engine.dispose();
  }
});

test("a stop requested during a round's search ends it at the next report, and no count is given after it", async () => {
  const { engine, posted, match } = await receiverAtMatch();
  const stopAt = BETWEEN_CHUNKS.length + 2;
  let reports = 0;
  engine.observeProcessedElements(() => {
    reports += 1;
    if (reports === stopAt) expect(engine.stopInFlight()).toBe(true);
  });
  try {
    await expect(match()).rejects.toBeInstanceOf(PsiOperationStoppedError);
    expect(reports).toBe(stopAt);
    expect(posted).toHaveLength(stopAt + 1);
    await expect(engine.finishPermutedCount()).rejects.toThrow(
      /called after a count-only round failed/,
    );
  } finally {
    engine.dispose();
  }
});

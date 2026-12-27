import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { ShardStalledError } from "@alcove/errors/errors";

import { PSI_CHUNK_MAX_ELEMENTS } from "../../src/psi/psiChunks.ts";
import {
  PSI_PROGRESS_TIMEOUT_MS,
  PSI_REPORT_GAP_MS_PER_ELEMENT,
} from "../../src/psi/psiProgressTimeout.ts";
import {
  WorkerPsiEngine,
  type PsiWorkerRequest,
  type PsiWorkerResponse,
} from "../../src/psi/psiWorkerEngine.ts";
import { shardStalledError } from "../../src/psi/shardedPsiEngine.ts";

const TIMEOUT_MS = 60_000;
const RESULT = new Uint8Array(3);

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

// An engine over a worker the test answers by hand.
function handAnsweredEngine(progressTimeoutMs?: number): {
  engine: WorkerPsiEngine;
  requests: Array<PsiWorkerRequest>;
  send: (response: PsiWorkerResponse) => void;
} {
  const requests: Array<PsiWorkerRequest> = [];
  let send: (response: PsiWorkerResponse) => void = () => {};
  const engine = new WorkerPsiEngine(
    {
      postMessage: (request) => requests.push(request),
      setHandlers: ({ onMessage }) => {
        send = onMessage;
      },
      terminate: () => {},
    },
    { progressTimeoutMs },
  );
  return { engine, requests, send: (response) => send(response) };
}

function outcomeOf(call: Promise<unknown>): { value?: unknown } {
  const outcome: { value?: unknown } = {};
  call.then(
    (value) => (outcome.value = value),
    (error: unknown) => (outcome.value = error),
  );
  return outcome;
}

test("the progress timeout is four measured gaps over the largest chunk, rounded up to a minute", () => {
  const fourGapsMs = 4 * PSI_REPORT_GAP_MS_PER_ELEMENT * PSI_CHUNK_MAX_ELEMENTS;
  expect(PSI_PROGRESS_TIMEOUT_MS % 60_000).toBe(0);
  expect(PSI_PROGRESS_TIMEOUT_MS).toBeGreaterThanOrEqual(fourGapsMs);
  expect(PSI_PROGRESS_TIMEOUT_MS - fourGapsMs).toBeLessThan(60_000);
  expect(PSI_PROGRESS_TIMEOUT_MS).toBe(10 * 60_000);
});

test("a worker silent for the timeout fails its call with the stall, and every later call at once", async () => {
  const { engine, requests } = handAnsweredEngine(TIMEOUT_MS);
  const outcome = outcomeOf(engine.createClientRequest(["a"]));
  await vi.advanceTimersByTimeAsync(TIMEOUT_MS - 1);
  expect(outcome).toEqual({});
  expect(engine.stalled).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(outcome.value).toEqual(shardStalledError(TIMEOUT_MS));
  expect(engine.stalled).toBe(true);
  expect(vi.getTimerCount()).toBe(0);

  await expect(engine.createClientRequest(["b"])).rejects.toBeInstanceOf(
    ShardStalledError,
  );
  expect(requests).toHaveLength(1);
  engine.dispose();
});

test("a slow worker that reports within each timeout is waited for past many of them", async () => {
  const { engine, requests, send } = handAnsweredEngine(TIMEOUT_MS);
  const outcome = outcomeOf(engine.createClientRequest(["a"]));
  const { id } = requests[0]!;
  for (let processed = 1; processed <= 20; processed++) {
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS - 1);
    send({ id, processed });
  }
  await vi.advanceTimersByTimeAsync(TIMEOUT_MS - 1);
  send({ id, ok: true, result: RESULT });
  await vi.advanceTimersByTimeAsync(0);
  expect(outcome.value).toEqual(RESULT);
  expect(engine.stalled).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
  engine.dispose();
});

test("an idle worker is not timed", async () => {
  const { engine, requests, send } = handAnsweredEngine(TIMEOUT_MS);
  const outcome = outcomeOf(engine.createClientRequest(["a"]));
  send({ id: requests[0]!.id, ok: true, result: RESULT });
  await vi.advanceTimersByTimeAsync(10 * TIMEOUT_MS);
  expect(outcome.value).toEqual(RESULT);
  expect(engine.stalled).toBe(false);
  engine.dispose();
});

test("a computer asleep for hours does not fail a worker that reports once it wakes", async () => {
  const { engine, requests, send } = handAnsweredEngine(TIMEOUT_MS);
  const outcome = outcomeOf(engine.createClientRequest(["a"]));
  const { id } = requests[0]!;
  await vi.advanceTimersByTimeAsync(TIMEOUT_MS / 2);
  vi.setSystemTime(Date.now() + 8 * 60 * 60_000);
  // On waking, the check that came due during the sleep runs first.
  await vi.advanceTimersToNextTimerAsync();
  send({ id, processed: 1 });
  expect(outcome).toEqual({});
  expect(engine.stalled).toBe(false);
  engine.dispose();
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.getTimerCount()).toBe(0);
});

test("an engine given no timeout waits for its worker however long it is silent", async () => {
  const { engine } = handAnsweredEngine();
  const outcome = outcomeOf(engine.createClientRequest(["a"]));
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(100 * PSI_PROGRESS_TIMEOUT_MS);
  expect(outcome).toEqual({});
  engine.dispose();
});

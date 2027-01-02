import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";
import { type InboundFrameMemoryCheck } from "@alcove/file-sync/fileSyncMessageLoop";
import { INBOUND_FRAME_MEMORY_MULTIPLES } from "@alcove/connection/inboundFrameMemory";
import { type PsiEngineMode } from "@alcove/psi/psiEngine";
import { PSI_PROGRESS_TIMEOUT_MS } from "@alcove/psi/psiProgressTimeout";
import {
  WorkerPsiEngine,
  type PsiWorkerRequest,
  type PsiWorkerResponse,
} from "@alcove/psi/psiWorkerEngine";
import { shardStalledError } from "@alcove/psi/shardedPsiEngine";

import {
  PSI_WORKER_EXIT_WAIT_NOTICE,
  createWorkerThreadHandle,
  offerExitAtOnceWhilePsiWorkersStop,
  psiWorkerInit,
  startPsiWorkerThread,
  stopPsiWorkersBeforeExit,
  trackWorkerPsiEngine,
} from "../../src/psiWorkerHost";
import { exitCodeForError } from "../../src/util/exit";

// createWorkerThreadHandle is the single definition of the host-side worker wiring
// (psiWorkerHost.ts). Production, the integration test, and these tests all wrap a
// worker through it; a hand-rolled mirror once drifted from production unnoticed.
// A fake also emits 'messageerror' on demand, so that handler is shown here to
// route the failure rather than silently drop it, hanging the pending call.

// A stand-in for a worker_threads Worker: records posted requests and terminate()
// calls, and lets a test emit the worker's events on demand.
class FakeWorker {
  readonly posted: PsiWorkerRequest[] = [];
  terminateCalls = 0;
  private readonly listeners = new Map<string, Array<(arg: unknown) => void>>();

  on(event: string, listener: (arg: never) => void): void {
    const list = this.listeners.get(event) ?? [];
    list.push(listener as (arg: unknown) => void);
    this.listeners.set(event, list);
  }

  once(event: string, listener: (arg: never) => void): void {
    const wrapped = (arg: unknown): void => {
      this.off(event, wrapped);
      (listener as (arg: unknown) => void)(arg);
    };
    this.on(event, wrapped);
  }

  private off(event: string, listener: (arg: unknown) => void): void {
    const list = this.listeners.get(event) ?? [];
    this.listeners.set(
      event,
      list.filter((entry) => entry !== listener),
    );
  }

  readonly transferLists: Array<ReadonlyArray<ArrayBuffer> | undefined> = [];

  postMessage(
    request: PsiWorkerRequest,
    transferList?: ReadonlyArray<ArrayBuffer>,
  ): void {
    this.posted.push(request);
    this.transferLists.push(transferList);
  }

  terminate(): Promise<number> {
    this.terminateCalls += 1;
    return Promise.resolve(0);
  }

  emit(event: string, arg?: unknown): void {
    for (const listener of this.listeners.get(event) ?? []) listener(arg);
  }
}

describe("createWorkerThreadHandle", () => {
  test("routes replies to onMessage and every failure event to onError", () => {
    const fake = new FakeWorker();
    const handle = createWorkerThreadHandle(fake, "native");
    const onMessage = vi.fn();
    const onError = vi.fn();
    handle.setHandlers({ onMessage, onError });

    // A normal reply routes to onMessage unchanged.
    const reply: PsiWorkerResponse = {
      id: 0,
      ok: true,
      result: new Uint8Array(),
    };
    fake.emit("message", reply);
    expect(onMessage).toHaveBeenCalledWith(reply);

    // 'error' routes to onError.
    const err = new Error("worker faulted");
    fake.emit("error", err);
    expect(onError).toHaveBeenCalledWith(err);

    // 'messageerror' -- a reply that fails structured-clone deserialization -- also
    // routes to onError. Without this wiring the event is silently dropped and the
    // pending call hangs; nothing else in the suite exercises it, so dropping the
    // listener would otherwise go unnoticed.
    const cloneErr = new Error("could not be deserialized");
    fake.emit("messageerror", cloneErr);
    expect(onError).toHaveBeenCalledWith(cloneErr);

    // An exit we did not initiate is a fault.
    fake.emit("exit", 1);
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining("exited with code 1"),
      }),
    );
  });

  test("moves the buffers a request lists, and copies one from Node's shared Buffer pool", () => {
    const fake = new FakeWorker();
    const handle = createWorkerThreadHandle(fake, "native");
    handle.setHandlers({ onMessage: vi.fn(), onError: vi.fn() });
    const owned = new ArrayBuffer(8);
    const pooled = Buffer.allocUnsafe(8).buffer as ArrayBuffer;
    const request = (id: number): PsiWorkerRequest => ({
      id,
      body: { method: "completeServerSetup" },
    });
    handle.postMessage(request(0), [owned]);
    handle.postMessage(request(1), [pooled]);
    handle.postMessage(request(2));
    expect(fake.transferLists).toEqual([[owned], undefined, undefined]);
  });

  test("a request the worker refuses to take is not waited for", () => {
    const fake = new FakeWorker();
    const refusal = new Error("the buffer has already moved");
    fake.postMessage = () => {
      throw refusal;
    };
    const handle = createWorkerThreadHandle(fake, "native");
    handle.setHandlers({ onMessage: vi.fn(), onError: vi.fn() });
    expect(() =>
      handle.postMessage({ id: 0, body: { method: "completeServerSetup" } }),
    ).toThrow(refusal);
    expect(handle.requestInFlight()).toBe(false);
    handle.terminate();
    expect(fake.terminateCalls).toBe(1);
  });

  test("an expected exit after terminate() is not reported as a fault", () => {
    const fake = new FakeWorker();
    const handle = createWorkerThreadHandle(fake, "native");
    const onError = vi.fn();
    handle.setHandlers({ onMessage: vi.fn(), onError });

    // terminate() marks the coming exit as one WE initiated.
    handle.terminate();
    expect(fake.terminateCalls).toBe(1);

    // The worker's own exit (nonzero, indistinguishable by code from a crash) must
    // therefore NOT re-enter onError -- the exit code cannot tell a clean disposal
    // from a fault, so whether we asked it to stop is what gates the fault.
    fake.emit("exit", 1);
    expect(onError).not.toHaveBeenCalled();
  });

  test("terminate() during a request waits for its reply, which dispose() asks to come early", () => {
    const fake = new FakeWorker();
    const engine = new WorkerPsiEngine(
      createWorkerThreadHandle(fake, "native"),
    );
    void engine.createClientRequest(["x"]).catch(() => {});
    const request = fake.posted[0]!;

    // The worker is left running until it replies, so that it ends outside a
    // native call.
    engine.dispose();
    expect(fake.terminateCalls).toBe(0);
    expect(Atomics.load(request.stopFlag!, 0)).not.toBe(0);

    // A progress tick is not the reply: the call is still inside the worker.
    fake.emit("message", { id: request.id, processed: 1 });
    expect(fake.terminateCalls).toBe(0);

    fake.emit("message", {
      id: request.id,
      ok: false,
      error: "PSI operation stopped before it finished",
      stopped: true,
    });
    expect(fake.terminateCalls).toBe(1);
  });

  test("on WebAssembly, terminate() during a request ends the worker at once", async () => {
    const fake = new FakeWorker();
    const handle = createWorkerThreadHandle(fake, "wasm");
    const engine = new WorkerPsiEngine(handle);
    const pending = engine.createClientRequest(["x"]);
    const request = fake.posted[0]!;

    engine.dispose();
    expect(fake.terminateCalls).toBe(1);
    expect(Atomics.load(request.stopFlag!, 0)).not.toBe(0);
    await expect(pending).rejects.toThrow(/disposed/);
    expect(handle.requestInFlight()).toBe(true);
    expect(handle.endAwaitsReply()).toBe(false);

    // A reply queued before the worker ended asks for no second terminate.
    fake.emit("message", {
      id: request.id,
      ok: true,
      result: new Uint8Array(1),
    });
    expect(fake.terminateCalls).toBe(1);
  });

  test("on WebAssembly, the exit dispose() asked for during a request is not a fault", () => {
    const fake = new FakeWorker();
    const handle = createWorkerThreadHandle(fake, "wasm");
    const onError = vi.fn();
    handle.setHandlers({ onMessage: vi.fn(), onError });
    handle.postMessage({ id: 0, body: { method: "completeServerSetup" } });
    handle.terminate();
    fake.emit("exit", 1);
    expect(onError).not.toHaveBeenCalled();
  });

  test("a messageerror fails the engine's pending call fast instead of hanging", async () => {
    const fake = new FakeWorker();
    const engine = new WorkerPsiEngine(
      createWorkerThreadHandle(fake, "native"),
    );

    // A call posts its request to the worker and awaits the reply.
    const pending = engine.createClientRequest(["x"]);
    expect(fake.posted).toHaveLength(1);

    // The reply comes back as a messageerror (non-cloneable): the pending call must
    // reject with that cause rather than hang on a reply that will never arrive.
    fake.emit("messageerror", new Error("could not be deserialized"));
    await expect(pending).rejects.toThrow(/could not be deserialized/);
  });

  test("a messageerror does not leave dispose() waiting to terminate the worker", async () => {
    const fake = new FakeWorker();
    const engine = new WorkerPsiEngine(
      createWorkerThreadHandle(fake, "native"),
    );
    const pending = engine.createClientRequest(["x"]);
    fake.emit("messageerror", new Error("could not be deserialized"));
    await expect(pending).rejects.toThrow(/could not be deserialized/);

    engine.dispose();
    expect(fake.terminateCalls).toBe(1);
  });
});

describe("a signal exit while a PSI worker request is in flight", () => {
  test.each(["SIGINT", "SIGTERM"] as const)(
    "the first signal waits and prints the notice; a further %s exits at once",
    async (signal) => {
      const fake = new FakeWorker();
      const engine = trackWorkerPsiEngine(fake, "native");
      void engine.createClientRequest(["x"]).catch(() => {});
      const request = fake.posted[0]!;
      const announce = vi.fn();
      const exitAtOnce = vi.fn();
      const sigintListenersBefore = process.listenerCount("SIGINT");
      const sigtermListenersBefore = process.listenerCount("SIGTERM");
      const options = { announce, exitAtOnce };

      offerExitAtOnceWhilePsiWorkersStop(options);
      expect(announce).toHaveBeenCalledExactlyOnceWith(
        PSI_WORKER_EXIT_WAIT_NOTICE,
      );

      let stopped = false;
      const stopping = stopPsiWorkersBeforeExit(options).then(() => {
        stopped = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(stopped).toBe(false);
      expect(fake.terminateCalls).toBe(0);
      expect(announce).toHaveBeenCalledOnce();
      expect(exitAtOnce).not.toHaveBeenCalled();

      process.emit(signal);
      expect(exitAtOnce).toHaveBeenCalledExactlyOnceWith(signal);

      // With process.exit mocked away the wait still ends normally once the
      // worker reaches its chunk boundary, and the listeners come off.
      fake.emit("message", {
        id: request.id,
        ok: false,
        error: "PSI operation stopped before it finished",
        stopped: true,
      });
      expect(fake.terminateCalls).toBe(1);
      fake.emit("exit", 1);
      await stopping;
      expect(process.listenerCount("SIGINT")).toBe(sigintListenersBefore);
      expect(process.listenerCount("SIGTERM")).toBe(sigtermListenersBefore);
    },
  );

  test("a request in flight only once the wait begins still gets the notice and the exit at once", async () => {
    const fake = new FakeWorker();
    const engine = trackWorkerPsiEngine(fake, "native");
    const announce = vi.fn();
    const exitAtOnce = vi.fn();
    const options = { announce, exitAtOnce };

    offerExitAtOnceWhilePsiWorkersStop(options);
    expect(announce).not.toHaveBeenCalled();

    void engine.createClientRequest(["x"]).catch(() => {});
    const request = fake.posted[0]!;
    const stopping = stopPsiWorkersBeforeExit(options);
    expect(announce).toHaveBeenCalledExactlyOnceWith(
      PSI_WORKER_EXIT_WAIT_NOTICE,
    );
    process.emit("SIGTERM");
    expect(exitAtOnce).toHaveBeenCalledExactlyOnceWith("SIGTERM");

    fake.emit("message", {
      id: request.id,
      ok: false,
      error: "PSI operation stopped before it finished",
      stopped: true,
    });
    fake.emit("exit", 1);
    await stopping;
  });

  test.each(["SIGINT", "SIGTERM"] as const)(
    "on WebAssembly there is no notice; a further %s still exits at once until the worker exits",
    async (signal) => {
      const fake = new FakeWorker();
      const engine = trackWorkerPsiEngine(fake, "wasm");
      void engine.createClientRequest(["x"]).catch(() => {});
      const announce = vi.fn();
      const exitAtOnce = vi.fn();
      const listenersBefore = process.listenerCount(signal);
      const options = { announce, exitAtOnce };

      offerExitAtOnceWhilePsiWorkersStop(options);
      let stopped = false;
      const stopping = stopPsiWorkersBeforeExit(options).then(() => {
        stopped = true;
      });
      expect(fake.terminateCalls).toBe(1);
      expect(announce).not.toHaveBeenCalled();

      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(stopped).toBe(false);
      process.emit(signal);
      expect(exitAtOnce).toHaveBeenCalledExactlyOnceWith(signal);

      fake.emit("exit", 1);
      await stopping;
      expect(process.listenerCount(signal)).toBe(listenersBefore);
    },
  );

  test("with no request in flight there is no notice and no extra listener", async () => {
    const fake = new FakeWorker();
    trackWorkerPsiEngine(fake, "native");
    const announce = vi.fn();
    const sigintListenersBefore = process.listenerCount("SIGINT");
    const sigtermListenersBefore = process.listenerCount("SIGTERM");
    const options = { announce, exitAtOnce: vi.fn() };

    offerExitAtOnceWhilePsiWorkersStop(options);
    const stopping = stopPsiWorkersBeforeExit(options);
    expect(announce).not.toHaveBeenCalled();
    expect(process.listenerCount("SIGINT")).toBe(sigintListenersBefore);
    expect(process.listenerCount("SIGTERM")).toBe(sigtermListenersBefore);
    expect(fake.terminateCalls).toBe(1);
    fake.emit("exit", 1);
    await stopping;
  });
});

describe("a PSI worker silent past the progress timeout", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test.each([
    ["native", 0],
    ["wasm", 1],
  ] as const)(
    "on %s it fails the run with the stall and exit code 69, and the exit does not wait for the worker",
    async (backend, terminateCalls) => {
      vi.useFakeTimers();
      const fake = new FakeWorker();
      const engine = trackWorkerPsiEngine(fake, backend);
      const outcome = engine.createClientRequest(["x"]).then(
        () => undefined,
        (error: unknown) => error,
      );
      await vi.advanceTimersByTimeAsync(PSI_PROGRESS_TIMEOUT_MS);
      const error = await outcome;
      expect(error).toEqual(shardStalledError(PSI_PROGRESS_TIMEOUT_MS));
      expect(exitCodeForError(error)).toBe(69);

      // A repeated signal still ends the run's own cleanup at once.
      const announce = vi.fn();
      const exitAtOnce = vi.fn();
      offerExitAtOnceWhilePsiWorkersStop({ announce, exitAtOnce });
      process.emit("SIGTERM");
      expect(exitAtOnce).toHaveBeenCalledExactlyOnceWith("SIGTERM");
      await stopPsiWorkersBeforeExit({ announce, exitAtOnce });
      expect(announce).not.toHaveBeenCalled();
      // Only a WebAssembly worker is terminated: one inside a native call
      // never is.
      expect(fake.terminateCalls).toBe(terminateCalls);
      fake.emit("exit", 0);
    },
  );

  test("a slow worker that still reports its count is waited for", async () => {
    vi.useFakeTimers();
    const fake = new FakeWorker();
    const engine = trackWorkerPsiEngine(fake, "native");
    const done = engine.createClientRequest(["x"]);
    const { id } = fake.posted[0]!;
    for (let processed = 1; processed <= 10; processed++) {
      await vi.advanceTimersByTimeAsync(PSI_PROGRESS_TIMEOUT_MS - 1);
      fake.emit("message", { id, processed });
    }
    const result = new Uint8Array(1);
    fake.emit("message", { id, ok: true, result });
    await expect(done).resolves.toEqual(result);
    fake.emit("exit", 0);
  });
});

describe("the memory check before the worker takes a partner frame", () => {
  const FRAME_BYTES = 100;
  const frame = () => new Uint8Array(FRAME_BYTES);
  const {
    workerClone,
    streamedSetup,
    handedOverRequest,
    copiedRequest,
    copiedSetup,
    copiedResponse,
    handedOverResponse,
    copiedCountOnlyRequest,
  } = INBOUND_FRAME_MEMORY_MULTIPLES;
  const checkedEngine = (
    fake: FakeWorker,
    check: InboundFrameMemoryCheck,
    mode: PsiEngineMode = "identifier-revealing",
  ) => trackWorkerPsiEngine(fake, "native", { check, mode });

  // Each partner message the engine is given, the memory it is weighed at,
  // and the reply that settles the call.
  const calls = [
    [
      "a request",
      (engine: WorkerPsiEngine) => engine.processClientRequest(frame()),
      FRAME_BYTES,
      FRAME_BYTES * copiedRequest,
      new Uint8Array(1),
    ],
    [
      "a setup",
      (engine: WorkerPsiEngine) => engine.receiveServerSetup(frame()),
      FRAME_BYTES,
      FRAME_BYTES * copiedSetup,
      undefined,
    ],
    [
      "a setup piece",
      (engine: WorkerPsiEngine) => engine.receiveServerSetupPiece(frame()),
      FRAME_BYTES,
      FRAME_BYTES * copiedSetup,
      undefined,
    ],
    [
      "a response",
      (engine: WorkerPsiEngine) => engine.computeAssociationTable(frame()),
      FRAME_BYTES,
      FRAME_BYTES * copiedResponse,
      [[], []],
    ],
    [
      "a permuted response",
      (engine: WorkerPsiEngine) => engine.matchPermutedRound(frame()),
      FRAME_BYTES,
      FRAME_BYTES * copiedResponse,
      undefined,
    ],
    [
      "an index table",
      (engine: WorkerPsiEngine) =>
        engine.receiveIndexTable(new Int32Array(FRAME_BYTES / 4)),
      FRAME_BYTES,
      FRAME_BYTES * workerClone,
      undefined,
    ],
  ] as const;

  test.each(calls)(
    "%s is weighed at its copy and its handling before it is posted",
    async (_what, call, frameBytes, needBytes, result) => {
      const fake = new FakeWorker();
      const weighed: Array<[number, number]> = [];
      const engine = checkedEngine(fake, (frame, need) => {
        weighed.push([frame, need]);
      });
      const pending = call(engine);
      expect(weighed).toEqual([[frameBytes, needBytes]]);
      expect(fake.posted).toHaveLength(1);
      fake.emit("message", { id: fake.posted[0]!.id, ok: true, result });
      await pending;
      fake.emit("exit", 0);
    },
  );

  test.each(calls)(
    "%s is refused without posting when it does not fit",
    async (_what, call) => {
      const fake = new FakeWorker();
      const refusal = new Error("not enough memory");
      const engine = checkedEngine(fake, () => {
        throw refusal;
      });
      await expect(call(engine)).rejects.toBe(refusal);
      expect(fake.posted).toEqual([]);
      fake.emit("exit", 0);
    },
  );

  test.each([
    ["identifier-revealing", copiedRequest],
    ["count-only-permuted", copiedCountOnlyRequest],
  ] as const)(
    "a copied request to an %s engine is weighed at that mode's multiple",
    async (mode, multiple) => {
      const fake = new FakeWorker();
      const weighed: Array<[number, number]> = [];
      const engine = checkedEngine(
        fake,
        (frame, need) => {
          weighed.push([frame, need]);
        },
        mode,
      );
      const pending = engine.processClientRequest(frame());
      expect(weighed).toEqual([[FRAME_BYTES, FRAME_BYTES * multiple]]);
      fake.emit("message", {
        id: fake.posted[0]!.id,
        ok: true,
        result: new Uint8Array(1),
      });
      await pending;
      fake.emit("exit", 0);
    },
  );

  const handedOver = [
    [
      "a request",
      (engine: WorkerPsiEngine, bytes: Uint8Array) =>
        engine.processClientRequest(bytes, undefined, undefined, {
          transfer: true,
        }),
      FRAME_BYTES * handedOverRequest,
      new Uint8Array(1),
    ],
    [
      "a setup piece",
      (engine: WorkerPsiEngine, bytes: Uint8Array) =>
        engine.receiveServerSetupPiece(bytes, { transfer: true }),
      FRAME_BYTES * streamedSetup,
      undefined,
    ],
    [
      "a response",
      (engine: WorkerPsiEngine, bytes: Uint8Array) =>
        engine.computeAssociationTable(bytes, { transfer: true }),
      FRAME_BYTES * handedOverResponse,
      [[], []],
    ],
  ] as const;

  test.each(handedOver)(
    "%s handed over is weighed without the worker's copy and posted with its buffer moved",
    async (_what, call, needBytes, result) => {
      const fake = new FakeWorker();
      const weighed: Array<[number, number]> = [];
      const engine = checkedEngine(fake, (frame, need) => {
        weighed.push([frame, need]);
      });
      const bytes = frame();
      const pending = call(engine, bytes);
      expect(weighed).toEqual([[FRAME_BYTES, needBytes]]);
      expect(fake.transferLists).toEqual([[bytes.buffer]]);
      fake.emit("message", { id: fake.posted[0]!.id, ok: true, result });
      await pending;
      fake.emit("exit", 0);
    },
  );
});

describe("the backend the PSI worker is told to load", () => {
  let scratch: string | undefined;
  afterEach(() => {
    if (scratch !== undefined) rmSync(scratch, { recursive: true });
    scratch = undefined;
  });

  test.each(["native", "wasm"] as const)(
    "the init data states the host's %s backend",
    (backend) => {
      expect(
        psiWorkerInit(backend, "joiner", "run-id", "identifier-revealing"),
      ).toEqual({
        role: "joiner",
        id: "run-id",
        mode: "identifier-revealing",
        backend,
      });
    },
  );

  test("the worker receives the init data it was started with", async () => {
    scratch = mkdtempSync(join(tmpdir(), "alcove-worker-init-"));
    const entry = join(scratch, "worker.cjs");
    writeFileSync(
      entry,
      `const { parentPort, workerData } = require("node:worker_threads");
parentPort.postMessage(workerData);
`,
    );
    const init = psiWorkerInit(
      "native",
      "starter",
      "run-id",
      "count-only-permuted",
    );
    const worker = startPsiWorkerThread(entry, init);
    const received = await new Promise<unknown>((resolve, reject) => {
      worker.once("message", resolve);
      worker.once("error", reject);
    });
    await worker.terminate();
    expect(received).toEqual(init);
  });
});

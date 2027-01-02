import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

import { afterEach, expect, test, vi } from "vitest";
import { type PsiEngine } from "@alcove/psi/psiEngine";
import { WorkerPsiEngine } from "@alcove/psi/psiWorkerEngine";
import { ProtocolRefusalError } from "@alcove/errors/errors";

import { requireFreshCliBundle } from "../../../../scripts/lib/distFreshness.mjs";
import { loadCliPsiBackend } from "../../src/psiBackend";
import {
  PSI_WORKER_EXIT_WAIT_NOTICE,
  createWorkerThreadHandle,
  psiWorkerInit,
} from "../../src/psiWorkerHost";
import { exitCodeForError } from "../../src/util/exit";

// Exercises the CLI PSI crypto offload against the real shipping worker
// (dist/psiWorker.worker.js) rather than the in-process fallback the rest
// of the suite uses, covering the worker path's correctness and teardown
// end to end. Needs `npm run build -w apps/cli` first; skips otherwise.
const workerEntry = fileURLToPath(
  new URL("../../dist/psiWorker.worker.js", import.meta.url),
);
const workerBuilt = existsSync(workerEntry);
// A skipIf on a missing build artifact is silent: it could pass green with the
// worker path unexercised if the build step ever regressed. The CI legs that
// build the CLI for this suite set ALCOVE_REQUIRE_WORKER_BUILD=1 so a missing
// bundle fails here instead of skipping; it is unset in legs that do not build
// the CLI and in local src-only runs, where the suite still skips cleanly.
if (process.env.ALCOVE_REQUIRE_WORKER_BUILD === "1" && !workerBuilt) {
  throw new Error(
    `ALCOVE_REQUIRE_WORKER_BUILD=1 but the CLI worker bundle is absent at ` +
      `${workerEntry}: the real-worker offload suite would silently skip. Build it ` +
      `first with \`npm run build -w apps/cli\`.`,
  );
}
requireFreshCliBundle();
const workerTest = test.skipIf(!workerBuilt);

// The library the host selects, which the worker is told to load.
const { backend: hostBackend } = await loadCliPsiBackend();

// Every worker this file spawns, so a test that fails before its own teardown
// cannot leak a ref'd worker that would hold the vitest process open (the
// workers are not unref'd, by design: production keeps the process alive while
// crypto is in flight).
const spawned: Worker[] = [];
afterEach(async () => {
  await Promise.all(
    spawned.splice(0).map((w) => w.terminate().catch(() => {})),
  );
});

interface SpawnedEngine {
  engine: WorkerPsiEngine;
  worker: Worker;
  // 'error' events the worker emitted during the run (a real fault, distinct
  // from the terminate() exit below); expected empty on a healthy exchange.
  errors: unknown[];
}

// Spawn a real worker on the shipping bundle and wrap it through the same
// createWorkerThreadHandle production uses, exercising the real host-side wiring:
// a worker terminated before it finishes starting exits 0, a started one exits 1,
// so a fault is any exit this test did not initiate, not any nonzero code. The
// Worker is returned so a test can drive its teardown directly; a separate 'error'
// listener records faults for assertions independent of the handle's own routing.
function spawnEngine(
  role: "starter" | "joiner",
  id: string,
  backend = hostBackend,
): SpawnedEngine {
  const init = psiWorkerInit(backend, role, id, "identifier-revealing");
  const worker = new Worker(workerEntry, { workerData: init });
  spawned.push(worker);
  const errors: unknown[] = [];
  worker.on("error", (error) => errors.push(error));
  const engine = new WorkerPsiEngine(createWorkerThreadHandle(worker, backend));
  return { engine, worker, errors };
}

// Drive the full engine round-trip in the participant's order and return the
// joiner's association table [localIndices, partnerIndices].
async function runRoundTrip(
  starter: PsiEngine,
  joiner: PsiEngine,
  starterValues: readonly string[],
  joinerValues: readonly string[],
): Promise<[number[], number[]]> {
  const { setup } = await starter.createServerSetup(starterValues);
  await joiner.receiveServerSetup(setup);
  const request = await joiner.createClientRequest(joinerValues);
  const response = await starter.processClientRequest(request);
  return joiner.computeAssociationTable(response);
}

const STARTER_VALUES = ["alpha", "bravo", "charlie", "delta"];
const JOINER_VALUES = ["charlie", "delta", "echo", "foxtrot"];
// Overlap {charlie, delta}: the joiner learns those two of its own values matched.
const EXPECTED_MATCH_VALUES = new Set(["charlie", "delta"]);
const POINT_BYTES = 49;

workerTest(
  "runs the full masking round-trip in real workers, finds the correct intersection, and tears down cleanly",
  async () => {
    const starter = spawnEngine("starter", "worker-starter");
    const joiner = spawnEngine("joiner", "worker-joiner");

    let workerTable: [number[], number[]];
    try {
      workerTable = await runRoundTrip(
        starter.engine,
        joiner.engine,
        STARTER_VALUES,
        JOINER_VALUES,
      );
    } finally {
      // Teardown after real crypto, in the CLI's arrangement: this process's main
      // thread holds the addon too, so it stays in memory. A crash that needs the
      // addon unloaded, such as from a lost BoringSSL drain, does not show here;
      // engine/worker-teardown-validation.mjs loads it in the worker alone.
      const exitCodes = await Promise.all([
        starter.worker.terminate(),
        joiner.worker.terminate(),
      ]);
      expect(exitCodes).toEqual([1, 1]);
    }

    // No worker faulted during the exchange (a load or crypto failure would emit
    // 'error'); the only exit is the clean terminate above.
    expect(starter.errors).toEqual([]);
    expect(joiner.errors).toEqual([]);

    // The real workers found exactly the overlap. table[0] indexes the joiner's
    // own request values (request order preserves input order, so it is key- and
    // backend-independent, unlike the partner index in table[1], which the library
    // returns in the setup's key-dependent sorted order), so mapping those indices
    // back to values recovers the deterministic ground truth: the joiner learns
    // that its charlie and delta matched, and nothing else.
    expect(workerTable[0]).toHaveLength(EXPECTED_MATCH_VALUES.size);
    expect(workerTable[1]).toHaveLength(EXPECTED_MATCH_VALUES.size);
    const matchedJoinerValues = new Set(
      workerTable[0].map((index) => JOINER_VALUES[index]),
    );
    expect(matchedJoinerValues).toEqual(EXPECTED_MATCH_VALUES);
  },
  30_000,
);

workerTest(
  "a partner setup out of ascending order is refused in the worker as the partner's, exit 76",
  async () => {
    const starter = spawnEngine("starter", "order-starter");
    const joiner = spawnEngine("joiner", "order-joiner");
    const { setup } = await starter.engine.createServerSetup(STARTER_VALUES);
    const swapped = Uint8Array.from(setup);
    swapped.set(setup.subarray(POINT_BYTES, 2 * POINT_BYTES), 0);
    swapped.set(setup.subarray(0, POINT_BYTES), POINT_BYTES);

    const refused = await joiner.engine.receiveServerSetup(swapped).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(refused).toBeInstanceOf(ProtocolRefusalError);
    expect((refused as Error).message).toBe(
      "order-joiner protocol error: PSI server setup is not in strictly ascending element order",
    );
    expect(exitCodeForError(refused)).toBe(76);
    starter.engine.dispose();
    joiner.engine.dispose();
  },
  30_000,
);

workerTest(
  "buffers move to and from a real worker, and one that has moved is refused, not masked empty",
  async () => {
    const starter = spawnEngine("starter", "move-starter");
    const joiner = spawnEngine("joiner", "move-joiner");
    const { setup } = await starter.engine.createServerSetup(STARTER_VALUES);
    expect(setup.byteLength).toBe(POINT_BYTES * STARTER_VALUES.length);
    expect(setup.buffer.byteLength).toBe(setup.byteLength);
    await joiner.engine.receiveServerSetup(setup);
    const request = await joiner.engine.createClientRequest(JOINER_VALUES);
    const again = Uint8Array.from(request);
    const handOver = (bytes: Uint8Array) =>
      starter.engine.processClientRequest(bytes, undefined, undefined, {
        transfer: true,
      });
    const response = await handOver(request);
    expect(request.byteLength).toBe(0);
    await expect(handOver(request)).rejects.toMatchObject({
      name: "DataCloneError",
    });
    expect(await handOver(again)).toEqual(response);

    const [matched] = await joiner.engine.computeAssociationTable(response, {
      transfer: true,
    });
    expect(response.byteLength).toBe(0);
    expect(new Set(matched.map((index) => JOINER_VALUES[index]))).toEqual(
      EXPECTED_MATCH_VALUES,
    );
    const exits = [starter, joiner].map(
      ({ worker }) =>
        new Promise<number>((resolve) => worker.once("exit", resolve)),
    );
    starter.engine.dispose();
    joiner.engine.dispose();
    expect(await Promise.all(exits)).toEqual([1, 1]);
    expect([...starter.errors, ...joiner.errors]).toEqual([]);
  },
  30_000,
);

workerTest(
  "dispose() terminates the worker and fails subsequent calls fast",
  async () => {
    const starter = spawnEngine("starter", "dispose-starter");
    // A real masking op runs in the worker first, so dispose() tears down a worker
    // that has touched the native backend, not a fresh one.
    const { setup } = await starter.engine.createServerSetup(["x", "y", "z"]);
    expect(setup.byteLength).toBeGreaterThan(0);

    const exited = new Promise<number>((resolve) =>
      starter.worker.once("exit", resolve),
    );
    // dispose() must terminate the worker so a ref'd handle never holds the process
    // open at teardown, and mark the engine terminal.
    starter.engine.dispose();
    expect(await exited).toBe(1);

    // A call after dispose fails fast (disposed) rather than posting to the dead
    // worker and hanging.
    await expect(starter.engine.createClientRequest(["w"])).rejects.toThrow(
      /disposed/,
    );
  },
  30_000,
);

// The largest set the engine masks in one chunk, and a sample an eighth of it,
// so the chunk takes about eight times as long as the sample.
const ONE_CHUNK = Array.from({ length: 8_192 }, (_, index) => `value-${index}`);
const SAMPLE = ONE_CHUNK.slice(0, ONE_CHUNK.length / 8);

workerTest(
  "a WebAssembly worker disposed during a mask ends without finishing its chunk",
  async () => {
    const { engine, worker, errors } = spawnEngine(
      "joiner",
      "wasm-dispose-mid-mask",
      "wasm",
    );
    // The worker's start and library load are not part of the sample's time.
    await engine.createClientRequest(["warm-up"]);
    const sampledAt = performance.now();
    await engine.createClientRequest(SAMPLE);
    const sampleMs = performance.now() - sampledAt;
    const exited = new Promise<number>((resolve) =>
      worker.once("exit", resolve),
    );
    const refused = expect(
      engine.createClientRequest(ONE_CHUNK),
    ).rejects.toThrow(/disposed/);
    await new Promise((resolve) => setTimeout(resolve, sampleMs / 2));

    const disposedAt = performance.now();
    engine.dispose();
    expect(await exited).toBe(1);
    expect(performance.now() - disposedAt).toBeLessThan(2 * sampleMs);
    await refused;
    expect(errors).toEqual([]);
  },
  60_000,
);

const PROBE = fileURLToPath(
  new URL("../unit/hungPsiWorker.probe.ts", import.meta.url),
);
const TSX = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
const NEVER_MS = "600000";

// Windows ends a process on these signals without running its handlers.
test.skipIf(!workerBuilt || process.platform === "win32").each([
  ["SIGINT", 130],
  ["SIGTERM", 143],
] as const)(
  "a process sent %s during a WebAssembly mask exits %i and prints no wait notice",
  async (signal, status) => {
    const child = spawn(
      process.execPath,
      [
        "--import",
        TSX,
        PROBE,
        workerEntry,
        NEVER_MS,
        NEVER_MS,
        "wasm",
        String(ONE_CHUNK.length),
      ],
      { timeout: 50_000, killSignal: "SIGKILL" },
    );
    const output = { stdout: "", stderr: "" };
    child.stdout.on("data", (chunk) => (output.stdout += String(chunk)));
    child.stderr.on("data", (chunk) => (output.stderr += String(chunk)));
    const ended = once(child, "exit");
    try {
      await vi.waitFor(() => expect(output.stdout).toContain("POSTED"), {
        timeout: 30_000,
        interval: 20,
      });
      // Long enough for the worker to load its library and start the mask,
      // which then runs for several seconds more.
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      child.kill(signal);
      expect(await ended).toEqual([status, null]);
      expect(output.stdout).not.toContain(PSI_WORKER_EXIT_WAIT_NOTICE);
      expect(output.stderr).toBe("");
    } finally {
      child.kill("SIGKILL");
    }
  },
  60_000,
);

workerTest(
  "a call outstanding when the worker exits unexpectedly settles rather than hanging",
  async () => {
    const starter = spawnEngine("starter", "exit-mid-call");
    // Issue a masking op and, without awaiting it, kill the worker out from under
    // it -- an unexpected exit (a crash's exit reaches the same handler). Whether
    // the op finished just before the kill (resolved) or the exit rejected the
    // pending call via onError -> failAll, it must SETTLE; the one outcome the
    // WorkerPsiEngine's fail-fast paths forbid is a call left hanging on a dead
    // worker, which would time this test out.
    const settled = starter.engine.createServerSetup(["a", "b", "c"]).then(
      () => "resolved",
      () => "rejected",
    );
    await starter.worker.terminate();
    await expect(settled).resolves.toMatch(/^(resolved|rejected)$/);
  },
  30_000,
);

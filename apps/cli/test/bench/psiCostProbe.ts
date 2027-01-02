import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import type { Worker } from "node:worker_threads";

import { type PsiBackendSelection } from "@alcove/psi/psiBackend";
import { InProcessPsiEngine, type PsiEngineMode } from "@alcove/psi/psiEngine";
import { type WorkerPsiEngine } from "@alcove/psi/psiWorkerEngine";
import {
  ResidentSetMeter,
  collectGarbage,
  describeHost,
  wholeNumber,
  type HostDescription,
  type ResidentSetMemory,
} from "@alcove/testkit/benchMeasurement";

import { requireFreshCliBundle } from "../../../../scripts/lib/distFreshness.mjs";
import { loadCliPsiBackend } from "../../src/psiBackend";
import {
  psiWorkerInit,
  startPsiWorkerThread,
  trackWorkerPsiEngine,
} from "../../src/psiWorkerHost";

// The memory one party's PSI operations take in the CLI's own worker, for the
// figures of docs/spec/FILE_SYNC_MEMORY.md, The measured costs. One role a
// process, one JSON line a run. Build the CLI first.
//
//   node --import tsx apps/cli/test/bench/psiCostProbe.ts \
//     --role joiner|starter --backend native|wasm --elements 1048576 \
//     [--setup-elements 1048576] [--move-request] [--move-response] \
//     [--count-only] [--inputs dir] [--out runs.jsonl]
//
// --elements is the request's size and --setup-elements the setup's: as many
// by default for the joiner, and 1,000 for the starter.
//
// - joiner: takes the setup, creates its request, and matches the response,
//   every value of the smaller set shared. `addedPeakBytes` is the joiner's
//   full round, and the first step the setup taken and held. With
//   --move-response the response is handed over to the worker, as a cascade
//   round's is over file-sync.
// - starter: creates its setup, then answers the request. `addedPeakBytes` at
//   the default setup is the starter's row. With --setup-elements n
//   --elements 4000000 --move-request, the first step is a single-pass
//   sender's own setup, and `addedPeakBytes` less that of the same run at the
//   default setup is what the setup adds to masking the request.
//
// --count-only runs the starter and the partner that makes the request in the
// count-only (PSI-C) mode at width 1: the setup is a permuted one and the
// response is permuted. The worker then creates its --setup-elements setup
// once before the first step too, since a count-only engine takes one record
// count for every setup.
//
// Every step starts after forced collections on both threads. This party's
// values are in memory before the first, and the partner's messages are made
// in a child process, so neither is counted; a step's own frame is read
// inside it and is. --inputs keeps the partner's setup and request for later
// runs. Run 2^20 elements or more, where fixed costs are a small share.
// Where `highWaterReset` is false (macOS always), a step's peak can be an
// earlier one's, and the run shows only that the probe works.
//
// The worker's heap is sampled from this thread. The worker answers while it
// runs JavaScript or WebAssembly, but not inside a native call, which
// `longestWaitMs` shows, so the peak is the most any answer gave: a lower
// bound.

type Role = "joiner" | "starter";
type Backend = PsiBackendSelection["backend"];

/** The worker's V8 heap in use, over the answers it gave during one step. */
export interface WorkerHeapSamples {
  readonly peakUsedBytes: number;
  readonly samples: number;
  readonly longestWaitMs: number;
}

/** One engine operation's memory. */
export interface PsiCostStep {
  readonly operation: string;
  /** The partner's message the step read, in bytes. */
  readonly frameBytes: number;
  readonly memory: ResidentSetMemory;
  readonly workerHeap: WorkerHeapSamples;
}

/** The JSON line one run prints. */
export interface PsiCostRecord extends HostDescription {
  readonly date: string;
  readonly role: Role;
  readonly backend: Backend;
  readonly mode: PsiEngineMode;
  readonly elements: number;
  readonly setupElements: number;
  readonly requestMoved: boolean;
  readonly responseMoved: boolean;
  readonly steps: ReadonlyArray<PsiCostStep>;
  /** The highest peak of any step, beyond the process before the first. */
  readonly addedPeakBytes: number;
}

const WORKER_ENTRY = fileURLToPath(
  new URL("../../dist/psiWorker.worker.js", import.meta.url),
);
// A compressed P-384 point; a run whose messages have another size fails.
const POINT_BYTES = 49;
const WARM_UP_ELEMENTS = 1_000;
const HEAP_SAMPLE_INTERVAL_MS = 20;

const probeValues = (count: number): string[] =>
  Array.from({ length: count }, (_, index) =>
    index.toString(36).padStart(8, "0"),
  );

// ---------------------------------------------------------------------------
// The partner, in a child process. Its key is fixed, so a setup made by one
// child matches a response made by another.

type PartnerMessage = "setup" | "request" | "response";

const PARTNER_KEY = new Uint8Array(48).fill(0x11).fill(0, 0, 1);

async function runPartner(args: string[]): Promise<void> {
  const [message, file, elements, mode, request] = args;
  const { library } = await loadCliPsiBackend();
  const engine = new InProcessPsiEngine(
    library,
    message === "request" ? "joiner" : "starter",
    "partner",
    mode as PsiEngineMode,
    { secretKey: PARTNER_KEY },
  );
  const bytes =
    message === "response"
      ? await engine.processClientRequest(readFileSync(request!))
      : message === "request"
        ? await engine.createClientRequest(probeValues(Number(elements)))
        : (await engine.createServerSetup(probeValues(Number(elements)))).setup;
  engine.dispose();
  // Renamed once whole, so a stopped run leaves no short file for a later one.
  writeFileSync(`${file}.partial`, bytes);
  renameSync(`${file}.partial`, file!);
}

function partnerMessage(
  message: PartnerMessage,
  directory: string,
  elements: number,
  mode: PsiEngineMode,
  request?: string,
): string {
  const kind =
    mode === "count-only-permuted" ? `${message}-count-only` : message;
  const file = join(directory, `${kind}-${elements}.bin`);
  const kept =
    message !== "response" &&
    existsSync(file) &&
    statSync(file).size === elements * POINT_BYTES;
  if (kept) return file;
  const child = spawnSync(
    process.execPath,
    [
      ...process.execArgv,
      fileURLToPath(import.meta.url),
      "partner",
      message,
      file,
      String(elements),
      mode,
      ...(request === undefined ? [] : [request]),
    ],
    { stdio: ["ignore", "inherit", "inherit"] },
  );
  if (child.status !== 0)
    throw new Error(`making the partner's ${message} failed`);
  return file;
}

// ---------------------------------------------------------------------------
// The measured party

class MeasuredParty {
  readonly steps: PsiCostStep[] = [];
  private readonly worker: Worker;
  readonly engine: WorkerPsiEngine;
  private readonly meter = new ResidentSetMeter();

  constructor(backend: Backend, role: Role, mode: PsiEngineMode) {
    this.worker = startPsiWorkerThread(
      WORKER_ENTRY,
      psiWorkerInit(backend, role, "probe", mode),
    );
    this.engine = trackWorkerPsiEngine(this.worker, backend);
  }

  // The worker collects after it posts a result, so a request it refuses is
  // answered only once that collection is over.
  private async settle(): Promise<void> {
    await this.engine.finishPermutedCount().catch(() => undefined);
    for (let pass = 0; pass < 2; pass += 1) collectGarbage();
  }

  async step<T>(
    operation: string,
    frameBytes: number,
    run: () => Promise<T>,
  ): Promise<T> {
    await this.settle();
    let running = true;
    let peakUsedBytes = 0;
    let samples = 0;
    let longestWaitMs = 0;
    const sample = async (): Promise<void> => {
      while (running) {
        const asked = performance.now();
        const heap = await this.worker.getHeapStatistics();
        longestWaitMs = Math.max(longestWaitMs, performance.now() - asked);
        peakUsedBytes = Math.max(peakUsedBytes, heap.used_heap_size);
        samples += 1;
        await sleep(HEAP_SAMPLE_INTERVAL_MS);
      }
    };
    this.meter.begin();
    // A worker that dies fails `run`, which reports it.
    const sampling = sample().catch(() => undefined);
    try {
      const result = await run();
      const memory = this.meter.end();
      running = false;
      await sampling;
      this.steps.push({
        operation,
        frameBytes,
        memory,
        workerHeap: { peakUsedBytes, samples, longestWaitMs },
      });
      return result;
    } finally {
      running = false;
    }
  }
}

function requireThat(holds: boolean, otherwise: string): void {
  if (!holds) throw new Error(otherwise);
}

async function runJoiner(
  party: MeasuredParty,
  elements: number,
  setupElements: number,
  responseMoved: boolean,
  inputs: string,
  scratch: string,
): Promise<void> {
  const { engine } = party;
  const mode = "identifier-revealing";
  const setup = partnerMessage("setup", inputs, setupElements, mode);
  const values = probeValues(elements);
  await engine.createClientRequest(values.slice(0, WARM_UP_ELEMENTS));
  await party.step("receiveServerSetup", setupElements * POINT_BYTES, () =>
    engine.receiveServerSetup(readFileSync(setup)),
  );
  const request = join(scratch, "own-request.bin");
  writeFileSync(
    request,
    await party.step("createClientRequest", 0, () =>
      engine.createClientRequest(values),
    ),
  );
  const response = partnerMessage("response", scratch, elements, mode, request);
  const [matched] = await party.step(
    "computeAssociationTable",
    elements * POINT_BYTES,
    () =>
      engine.computeAssociationTable(readFileSync(response), {
        transfer: responseMoved,
      }),
  );
  const shared = Math.min(values.length, setupElements);
  requireThat(
    matched.length === shared && matched.every((index) => index < shared),
    `the match found ${matched.length} pairs, not the ${shared} shared`,
  );
}

async function runStarter(
  party: MeasuredParty,
  elements: number,
  setupElements: number,
  requestMoved: boolean,
  mode: PsiEngineMode,
  inputs: string,
): Promise<void> {
  const { engine } = party;
  const countOnly = mode === "count-only-permuted";
  const request = partnerMessage("request", inputs, elements, mode);
  const values = probeValues(setupElements);
  // One position an element in either mode: a count-only setup carries an
  // index table where the other carries a permutation.
  const createSetup = async (own: string[]) => {
    if (countOnly) {
      const { setup, indexTable } = await engine.createPermutedSetup(own);
      return { setup, positions: indexTable };
    }
    const { setup, permutation } = await engine.createServerSetup(own);
    return { setup, positions: permutation };
  };
  await createSetup(countOnly ? values : probeValues(WARM_UP_ELEMENTS));
  const own = await party.step(
    countOnly ? "createPermutedSetup" : "createServerSetup",
    0,
    () => createSetup(values),
  );
  const requestBytes = elements * POINT_BYTES;
  const response = await party.step("processClientRequest", requestBytes, () =>
    engine.processClientRequest(
      readFileSync(request),
      countOnly ? elements : undefined,
      undefined,
      { transfer: requestMoved },
    ),
  );
  // Read after the request is answered, so the setup is held until then.
  requireThat(
    own.setup.byteLength === values.length * POINT_BYTES &&
      own.positions.length === values.length &&
      response.byteLength === requestBytes,
    "the setup or the response has the wrong number of elements",
  );
}

// ---------------------------------------------------------------------------
// The program

function parseFlags(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      role: { type: "string" },
      backend: { type: "string" },
      elements: { type: "string" },
      "setup-elements": { type: "string" },
      "move-request": { type: "boolean", default: false },
      "move-response": { type: "boolean", default: false },
      "count-only": { type: "boolean", default: false },
      inputs: { type: "string" },
      out: { type: "string" },
    },
  });
  const { role, backend } = values;
  if (role !== "joiner" && role !== "starter")
    throw new Error("--role takes joiner or starter");
  if (backend !== "native" && backend !== "wasm")
    throw new Error("--backend takes native or wasm");
  const elements = wholeNumber("elements", values.elements ?? "", 1);
  const setupElements = wholeNumber(
    "setup-elements",
    values["setup-elements"] ??
      String(role === "joiner" ? elements : WARM_UP_ELEMENTS),
    1,
  );
  if (role === "joiner" && values["move-request"])
    throw new Error("--move-request takes --role starter");
  if (role === "starter" && values["move-response"])
    throw new Error("--move-response takes --role joiner");
  if (role === "joiner" && values["count-only"])
    throw new Error("--count-only takes --role starter");
  if (values["count-only"] && values["move-request"])
    throw new Error("--count-only does not take --move-request");
  const mode: PsiEngineMode = values["count-only"]
    ? "count-only-permuted"
    : "identifier-revealing";
  return {
    role: role as Role,
    backend: backend as Backend,
    mode,
    elements,
    setupElements,
    requestMoved: values["move-request"],
    responseMoved: values["move-response"],
    inputs: values.inputs,
    out: values.out,
  };
}

async function run(args: string[]): Promise<void> {
  const flags = parseFlags(args);
  const { role, backend, mode, elements, setupElements } = flags;
  const { requestMoved, responseMoved } = flags;
  requireThat(
    existsSync(WORKER_ENTRY),
    `${WORKER_ENTRY} is missing: run npm run build -w apps/cli`,
  );
  requireFreshCliBundle();
  const scratch = mkdtempSync(join(tmpdir(), "psi-cost-probe-"));
  const inputs = flags.inputs ?? scratch;
  mkdirSync(inputs, { recursive: true });
  const party = new MeasuredParty(backend, role, mode);
  try {
    if (role === "joiner")
      await runJoiner(
        party,
        elements,
        setupElements,
        responseMoved,
        inputs,
        scratch,
      );
    else
      await runStarter(
        party,
        elements,
        setupElements,
        requestMoved,
        mode,
        inputs,
      );
  } finally {
    party.engine.dispose();
    rmSync(scratch, { recursive: true, force: true });
  }
  const { steps } = party;
  const engineEntry = createRequire(import.meta.url).resolve(
    "@openmined/psi.js",
  );
  const record: PsiCostRecord = {
    date: new Date().toISOString(),
    role,
    backend,
    mode,
    elements,
    setupElements,
    requestMoved,
    responseMoved,
    steps,
    addedPeakBytes:
      Math.max(...steps.map((step) => step.memory.peakBytes)) -
      steps[0]!.memory.beforeBytes,
    ...describeHost(pathToFileURL(engineEntry).href),
  };
  const line = JSON.stringify(record);
  process.stdout.write(`${line}\n`);
  if (flags.out) appendFileSync(flags.out, `${line}\n`);
}

const [first, ...rest] = process.argv.slice(2);
(first === "partner" ? runPartner(rest) : run(process.argv.slice(2))).catch(
  (error: unknown) => {
    process.stderr.write(`${String(error)}\n`);
    process.exitCode = 1;
  },
);

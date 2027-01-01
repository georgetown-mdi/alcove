import {
  appendFileSync,
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";

import {
  BROWSER_PSI_SET_MAX_ELEMENTS,
  MAX_PSI_DECODE_ELEMENTS,
} from "@alcove/connection/frameSize";
import { InProcessPsiEngine } from "@alcove/psi/psiEngine";
import { chromium } from "playwright";
import { generateSharedSecret } from "@alcove/connection-settings/connection";

import { startStandaloneBroker } from "../utils/standaloneBroker.ts";

import {
  ALIGNMENT_SPAN_MS,
  PageMemorySampler,
  V8_TRACE_FLAGS,
  WASM_MEMORY_CAPTURE,
  browserPidFile,
  bundle,
  chromiumWritingTraceTo,
  disableFeaturesSwitchWith,
  flagValue,
  loadPartnerLibrary,
  pageHtml,
  parseHeapTrace,
  startBenchServer,
} from "./browserRoundMemory.ts";
import { exposeNodePartnerEngine } from "./nodePartnerEngine.ts";
import { partyValues } from "./partyValues.ts";

import type {
  MeasuredProbe,
  PageMemorySamples,
} from "./browserWrappedRound.page.ts";
import type {
  PhasePeaks,
  StepWindow,
  WorkerHeapStep,
} from "./browserRoundMemory.ts";
import type { RoundOutcome, RoundSide } from "./wrappedRoundParty.ts";
import type { Worker as PageWorker } from "playwright";
import type { PartnerProbe } from "./browserWrappedRound.partner.page.ts";
import type { PsiEngineMode } from "@alcove/psi/psiEngine";

// One PSI round with the browser as one party, its sets crossing a WebRTC data
// channel as the web app's do: `@alcove/psi`'s participant over the web app's
// PeerJS connection (openPeerMessageConnection) wrapped in @alcove/session's
// EncryptedMessageConnection, so the part framing, the element scan, the
// receive ceiling and the wrap's copies of each frame all run. The measured
// page's engine is the web app's own WebAssembly engine, on as many workers as
// the app runs in this browser, role and set size (psiShardPolicy.ts), or as
// many as --workers names. The partner is `@alcove/psi`'s participant in a
// second Chromium, driving a Node engine on the native addon where one ships.
// It records what browserSameSizeRound.ts records for each engine operation,
// the same way, and for the measured page
// through the whole round: its V8 heap and the bytes its ArrayBuffers hold
// (DevTools' Runtime.getHeapUsage, once a second), its
// `performance.memory.usedJSHeapSize` (sampled in the page every 100 ms),
// and its renderer's resident set, each by phase, a phase being one engine
// operation or the transport after one. The worker's figures are the primary
// worker's, with each helper's heap peak in `helperHeapPeaksMiB`; the
// renderer's resident set covers every worker.
//
// Each operation's `longestProgressGapMs` is the longest the page went without
// a progress report, its start and end counted as reports. With several workers
// the page sees their merged count, so the gap is a lower bound on one
// worker's, which the app's progress timeout (psiShardPolicy.ts) also times.
//
//   node apps/web/test/bench/browserWrappedRound.ts \
//     --role starter --elements 8388608 [--partner-elements 8388608]
//     [--mode identifier-revealing] [--overlap 1000] [--out results.jsonl]
//     [--trace-out v8-trace.log] [--strategy single-pass] [--workers 4]
//
// --elements is the browser's set, --partner-elements the partner's (the
// same by default). --strategy single-pass runs a single-pass exchange of one
// value a record instead of a cascade round, its messages in parts past the
// per-frame bound. --trace-out keeps the measured browser's output, V8's
// collection trace and any fatal message. Above about 6 million a side, run it as
// `node --max-old-space-size=19075` (the container images' heap
// limit, docs/spec/FILE_SYNC_MEMORY.md), as browserSameSizeRound.ts says.

const WORKER_ENTRY = fileURLToPath(
  new URL("../../src/psi/workers/psiCrypto.worker.ts", import.meta.url),
);
const PAGE_ENTRY = fileURLToPath(
  new URL("./browserWrappedRound.page.ts", import.meta.url),
);
const PARTNER_ENTRY = fileURLToPath(
  new URL("./browserWrappedRound.partner.page.ts", import.meta.url),
);

const SAMPLE_INTERVAL_MS = 1000;

interface StepRecord {
  readonly ms: number;
  readonly peakRendererRssBytes: number;
  readonly workerWasmBytes: number;
  /** The PSI workers alive as the operation ended. */
  readonly workers: number;
  readonly longestProgressGapMs: number;
}

interface WrappedRoundRecord {
  readonly date: string;
  readonly role: "starter" | "joiner";
  readonly strategy: RoundSide["strategy"];
  readonly mode: PsiEngineMode;
  readonly elements: number;
  readonly partnerElements: number;
  readonly overlap: number;
  readonly partnerBackend: "native" | "wasm";
  readonly browserVersion: string;
  readonly wallMs: number;
  readonly matchesExpected: boolean;
  readonly steps: Record<string, StepRecord>;
  readonly partnerStepsMs: Record<string, number>;
  readonly workerHeap: Record<string, WorkerHeapStep>;
  readonly workerHeapLimitBytes?: number;
  readonly helperHeapPeaksMiB: ReadonlyArray<number>;
  readonly pageHeapLimitBytes: number;
  /** The page's V8 heap at the start of its fullest full collection. */
  readonly pageHeapPeakMiB?: number;
  readonly pagePeaks: PhasePeaks & { peakV8PlusArrayBufferBytes: number };
  readonly pageUsedJSHeapSizeSamples: number;
  readonly phases: Record<string, PhasePeaks>;
  readonly peakRendererRssBytes: number;
  readonly hostMemAvailableMinBytes?: number;
  readonly loadAverageOneMinuteMax: number;
  readonly error?: string;
}

// Installed by the page entries; Playwright sends a page function as source
// text, so a call to one in a page function resolves in that page.
declare function measuredProbe(): MeasuredProbe;
declare function partnerProbe(): PartnerProbe;

function matchesOverlap(outcome: RoundOutcome, overlap: number): boolean {
  return (
    outcome.pairs.length === overlap &&
    outcome.pairs.every(
      ([local, partner]) => local < overlap && local === partner,
    )
  );
}

async function main(): Promise<void> {
  const role = flagValue("role", "joiner") as "starter" | "joiner";
  const mode = flagValue("mode", "identifier-revealing") as PsiEngineMode;
  const elements = Number(flagValue("elements", "65536"));
  const partnerElements = Number(
    flagValue("partner-elements", String(elements)),
  );
  const overlap = Math.min(
    Number(flagValue("overlap", "1000")),
    elements,
    partnerElements,
  );
  const out = flagValue("out", "");
  const traceOut = flagValue("trace-out", "");
  const strategy = flagValue("strategy", "cascade") as RoundSide["strategy"];
  const pinnedWorkers = Number(flagValue("workers", "0"));
  const partnerRole = role === "joiner" ? "starter" : "joiner";
  const starterElements = role === "starter" ? elements : partnerElements;
  const joinerElements = role === "joiner" ? elements : partnerElements;
  const side: RoundSide = {
    id: "browser",
    role,
    mode,
    starterElements,
    joinerElements,
    ownCeiling: BROWSER_PSI_SET_MAX_ELEMENTS,
    partnerCeiling: MAX_PSI_DECODE_ELEMENTS,
    strategy,
  };
  const partnerSide: RoundSide = {
    id: "partner",
    role: partnerRole,
    mode,
    starterElements,
    joinerElements,
    ownCeiling: MAX_PSI_DECODE_ELEMENTS,
    partnerCeiling: BROWSER_PSI_SET_MAX_ELEMENTS,
    strategy,
  };

  const [workerSource, pageSource, partnerSource] = await Promise.all([
    bundle(WORKER_ENTRY, WASM_MEMORY_CAPTURE),
    bundle(PAGE_ENTRY, undefined),
    bundle(PARTNER_ENTRY, undefined),
  ]);
  const server = await startBenchServer(
    new Map([
      ["/worker.js", workerSource],
      ["/page.js", pageSource],
      ["/partner.js", partnerSource],
      ["/partner.html", pageHtml("wrapped PSI round partner", "/partner.js")],
    ]),
    pageHtml("wrapped PSI round", "/page.js"),
  );
  const { origin, sets } = server;
  const broker = await startStandaloneBroker("browserWrappedRound:");
  // Two browsers on one host meet on loopback host candidates, which
  // Chromium otherwise hides behind mDNS names.
  const disableFeatures = await disableFeaturesSwitchWith(
    "WebRtcHideLocalIpsWithMdns",
  );

  const { library, backend: partnerBackend } = await loadPartnerLibrary();
  const partner = new InProcessPsiEngine(library, partnerRole, "partner", mode);
  const traceDir = mkdtempSync(join(tmpdir(), "browser-wrapped-round-"));
  const traceLog = join(traceDir, "v8-trace.log");
  writeFileSync(traceLog, "");
  const browser = await chromium.launch({
    executablePath: chromiumWritingTraceTo(traceDir, traceLog),
    args: ["--enable-precise-memory-info", V8_TRACE_FLAGS, disableFeatures],
  });
  // Only the measured browser's renderer is sampled, not the partner's.
  const measuredBrowserPid = Number(
    readFileSync(browserPidFile(traceDir), "utf8"),
  );
  const partnerBrowser = await chromium.launch({ args: [disableFeatures] });
  const page = await browser.newPage();
  const partnerPage = await partnerBrowser.newPage();
  const pageErrors: Array<string> = [];
  page.on("pageerror", (error) => pageErrors.push(`page: ${String(error)}`));
  page.on("crash", () => pageErrors.push("the measured page crashed"));
  partnerPage.on("pageerror", (error) =>
    pageErrors.push(`partner: ${String(error)}`),
  );
  partnerPage.on("crash", () => pageErrors.push("the partner's page crashed"));

  const memory = new PageMemorySampler(
    await page.context().newCDPSession(page),
    measuredBrowserPid,
    "connect",
    SAMPLE_INTERVAL_MS,
  );

  let psiWorker: PageWorker | undefined;
  // The worker's clock just after a collection forced in it.
  const collectInWorker = async (): Promise<number> =>
    psiWorker
      ? psiWorker.evaluate(() => {
          (globalThis as unknown as { gc?: () => void }).gc?.();
          return performance.now();
        })
      : 0;
  const steps: Record<string, StepRecord> = {};
  const stepWindows: Array<StepWindow> = [];
  const timesSeen = new Map<string, number>();
  let openStep:
    { name: string; window: StepWindow; startedAt: number } | undefined;
  await page.exposeFunction(
    "benchStepBoundary",
    async (
      edge: "begin" | "end",
      operation: string,
      longestProgressGapMs = 0,
    ): Promise<string> => {
      if (edge === "begin") {
        const seen = (timesSeen.get(operation) ?? 0) + 1;
        timesSeen.set(operation, seen);
        const name = seen === 1 ? operation : `${operation} ${seen}`;
        const window: StepWindow = { name, fromMs: await collectInWorker() };
        stepWindows.push(window);
        memory.phase = name;
        await memory.sampleRendererRss();
        openStep = { name, window, startedAt: performance.now() };
        return name;
      }
      if (!openStep) throw new Error(`${operation} ended without a start`);
      const { name, window, startedAt } = openStep;
      openStep = undefined;
      const ms = performance.now() - startedAt;
      const workers = page.workers().length;
      await memory.sampleRendererRss();
      window.toMs = await collectInWorker();
      const workerWasmBytes = psiWorker
        ? await psiWorker.evaluate(
            () =>
              (
                globalThis as unknown as {
                  __psiWasmMemory?: WebAssembly.Memory;
                }
              ).__psiWasmMemory?.buffer.byteLength ?? 0,
          )
        : 0;
      steps[name] = {
        ms,
        peakRendererRssBytes:
          memory.phases.get(name)?.peakRendererRssBytes ?? 0,
        workerWasmBytes,
        workers,
        longestProgressGapMs,
      };
      console.error(name, JSON.stringify(steps[name]));
      memory.phase = `after ${name}`;
      return memory.phase;
    },
  );

  const partnerStepsMs: Record<string, number> = {};
  await exposeNodePartnerEngine(
    partnerPage,
    partner,
    sets,
    (count) => partyValues(count, overlap, "node"),
    partnerStepsMs,
  );

  // A failure on one side would leave the other waiting on the channel, so
  // the first failure closes both browsers.
  const stopOnFailure = <T>(run: Promise<T>): Promise<T> =>
    run.catch(async (error: unknown) => {
      await Promise.allSettled([browser.close(), partnerBrowser.close()]);
      throw error;
    });

  let alignedAtMs = 0;
  let pageHeapLimitBytes = 0;
  let matchesExpected = false;
  let error: string | undefined;
  let pageMemory: PageMemorySamples | undefined;
  const started = Date.now();
  try {
    await Promise.all([
      page.goto(`${origin}/`),
      partnerPage.goto(`${origin}/partner.html`),
    ]);
    await Promise.all([
      page.waitForFunction(() => "measuredProbe" in globalThis),
      partnerPage.waitForFunction(() => "partnerProbe" in globalThis),
    ]);
    await page.evaluate(
      ([roundSide, count]) => {
        measuredProbe().makeEngine(roundSide, count);
      },
      [side, pinnedWorkers] as const,
    );
    psiWorker = page.workers().at(0) ?? (await page.waitForEvent("worker"));
    const seed = await psiWorker.evaluate(() => self.name);
    if (!seed.includes('"shard":"primary"'))
      throw new Error("the page's first PSI worker is not the primary");
    alignedAtMs = await collectInWorker();
    pageHeapLimitBytes = await page.evaluate(
      () =>
        (performance as unknown as { memory: { jsHeapSizeLimit: number } })
          .memory.jsHeapSizeLimit,
    );
    await new Promise((resolve) => setTimeout(resolve, 2 * ALIGNMENT_SPAN_MS));
    // Marks the page's isolate in the trace, apart from the helper workers'.
    await page.evaluate(() =>
      (globalThis as unknown as { gc?: () => void }).gc?.(),
    );

    const sharedSecret = generateSharedSecret();
    const sessionKey = Array.from(randomBytes(32));
    await partnerPage.evaluate(
      ([port, secret]) => partnerProbe().listen(port, secret),
      [broker.port, sharedSecret] as const,
    );
    await Promise.all([
      stopOnFailure(
        partnerPage.evaluate((key) => partnerProbe().accept(key), sessionKey),
      ),
      stopOnFailure(
        page.evaluate(
          ([port, secret, key]) => measuredProbe().connect(port, secret, key),
          [broker.port, sharedSecret, sessionKey] as const,
        ),
      ),
    ]);
    memory.phase = "before the first operation";
    const [outcome] = await Promise.all([
      stopOnFailure(
        page.evaluate(
          ([roundSide, count, shared]) =>
            measuredProbe().run(roundSide, count, shared),
          [side, elements, overlap] as const,
        ),
      ),
      stopOnFailure(
        partnerPage.evaluate(
          ([roundSide, count, shared]) =>
            partnerProbe().run(roundSide, count, shared),
          [partnerSide, partnerElements, overlap] as const,
        ),
      ),
    ]);
    matchesExpected = matchesOverlap(outcome, overlap);
    pageMemory = await page.evaluate(() => measuredProbe().pageMemory());
  } catch (caught) {
    error = [String(caught), ...pageErrors].join("\n").slice(0, 4000);
  } finally {
    memory.stop();
    partner.dispose();
  }
  const wallMs = Date.now() - started;

  await Promise.allSettled([browser.close(), partnerBrowser.close()]);
  await broker.stop();
  server.close();
  const heap = parseHeapTrace(
    readFileSync(traceLog, "utf8"),
    alignedAtMs,
    stepWindows,
  );
  if (traceOut) copyFileSync(traceLog, traceOut);
  rmSync(traceDir, { recursive: true, force: true });
  for (const [name, peak] of Object.entries(pageMemory?.peakBytesByPhase ?? {}))
    memory.raise(name, "peakUsedJSHeapSizeBytes", peak);
  const runPeak = memory.peakOverPhases("peakRendererRssBytes");
  const record: WrappedRoundRecord = {
    date: new Date().toISOString(),
    role,
    strategy,
    mode,
    elements,
    partnerElements,
    overlap,
    partnerBackend,
    browserVersion: browser.version(),
    wallMs,
    matchesExpected,
    steps,
    partnerStepsMs,
    workerHeap: Object.fromEntries(
      stepWindows.map((window, index) => [
        window.name,
        heap.workerSteps[index],
      ]),
    ),
    workerHeapLimitBytes: heap.workerHeapLimitBytes,
    helperHeapPeaksMiB: heap.helperHeapPeaksMiB,
    pageHeapLimitBytes,
    pageHeapPeakMiB: heap.pageHeapPeakMiB,
    pagePeaks: {
      peakRendererRssBytes: runPeak,
      peakV8HeapUsedBytes: memory.peakOverPhases("peakV8HeapUsedBytes"),
      peakArrayBufferBytes: memory.peakOverPhases("peakArrayBufferBytes"),
      peakV8PlusArrayBufferBytes: memory.peakV8PlusArrayBufferBytes,
      peakUsedJSHeapSizeBytes: pageMemory?.peakBytes,
    },
    pageUsedJSHeapSizeSamples: pageMemory?.samples ?? 0,
    phases: Object.fromEntries(memory.phases),
    peakRendererRssBytes: runPeak,
    hostMemAvailableMinBytes: memory.hostMemAvailableMinBytes,
    loadAverageOneMinuteMax: memory.loadAverageOneMinuteMax,
    ...(error === undefined ? {} : { error }),
  };
  console.log(JSON.stringify(record));
  if (out) appendFileSync(out, `${JSON.stringify(record)}\n`);
  if (error !== undefined || !matchesExpected) process.exitCode = 1;
}

await main();

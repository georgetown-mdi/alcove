import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";

import {
  BROWSER_PSI_SET_MAX_ELEMENTS,
  MAX_PSI_DECODE_ELEMENTS,
} from "@alcove/connection/frameSize";
import { InProcessPsiEngine } from "@alcove/psi/psiEngine";
import { PARTNER_SILENCE_BOUND_MS } from "@alcove/connection-settings/waitDefaults";
import { STILL_WORKING_INTERVAL_MS } from "@alcove/exchange/stillWorking";
import { chromium } from "playwright";
import { generateSharedSecret } from "@alcove/connection-settings/connection";

import { startStandaloneBroker } from "../utils/standaloneBroker.ts";

import {
  bundle,
  disableFeaturesSwitchWith,
  hostMemAvailableBytes,
  loadPartnerLibrary,
  rendererRssBytes,
  startBenchServer,
} from "./browserRoundMemory.ts";
import { exposeNodePartnerEngine } from "./nodePartnerEngine.ts";
import { partyValues } from "./partyValues.ts";

import type { Browser, BrowserContext, CDPSession, Page } from "playwright";
import type {
  PageLists,
  PageRecord,
  StillWorkingProbe,
} from "./browserStillWorking.page.ts";
import type { PartyLog, PartyResult, StepTime } from "./stillWorkingParty.ts";
import type { RoundOutcome, RoundSide } from "./wrappedRoundParty.ts";
import type { StillWorkingPartnerProbe } from "./browserStillWorking.partner.page.ts";

// One PSI round through the library's still-working layer with the browser as
// the party that computes, its page hidden, to time the still-working frames a
// hidden tab's timer sends. Both parties run `@alcove/psi`'s participant over
// the web app's PeerJS connection (openPeerMessageConnection, with the web
// app's own timeouts) wrapped in @alcove/session's EncryptedMessageConnection,
// each through the layer a WebRTC exchange's PSI phase runs through. The
// measured page's engine is the web app's worker-backed WebAssembly engine; the
// partner is `@alcove/psi`'s participant in a second Chromium driving a Node
// engine on the native addon where one ships, as in browserWrappedRound.ts.
//
// The measured browser runs headed, without the switches Playwright adds that
// turn off a hidden page's timer throttling and backgrounding, and attached
// over CDP with Playwright's default overrides off. Its page is hidden for the
// whole round by turning off Playwright's focus emulation, which keeps a page
// visible behind another tab, and bringing a second page in its window to the
// front: that throttling is what is measured. It takes a display, which
// `xvfb-run -a` gives a host with none:
//
//   xvfb-run -a node --max-old-space-size=19075 \
//     apps/web/test/bench/browserStillWorking.ts \
//     --role starter --elements 8388608 [--partner-elements 8388608] \
//     [--overlap 1000] [--out results.jsonl]
//
// It writes one JSON record: the time of every frame the measured page sent
// and the partner read, and the largest gap between them through the PSI phase
// and through the measured page's longest step; the main thread's Long Tasks;
// the page's lifecycle events and `document.wasDiscarded`; its visibility,
// sampled on a timer in the page; each side's engine operations; and the
// outcome, the matched pairs or each side's failure and its catalog cause.
// Times in the record are milliseconds from the start of the round.
//
// A tab that crashes loses its memory, so every 30 s Node reads what the page
// added to its record, and writes the record from that when the page crashes
// or the round fails. The engine operation under way, and a longest step that
// had not ended, are as of the last read.
//
// Node also samples the measured renderer's resident set and the host's
// available memory every second. After a crash the last resident set given is
// the sample before the latest, which may have read another renderer.
//
// --role starter has the browser build the server setup and then answer the
// request, the browser's two longest steps at the ceiling. The larger Node
// heap is needed above about 6 million a side, as browserWrappedRound.ts says.

const WORKER_ENTRY = fileURLToPath(
  new URL("../../src/psi/workers/psiCrypto.worker.ts", import.meta.url),
);
const PAGE_ENTRY = fileURLToPath(
  new URL("./browserStillWorking.page.ts", import.meta.url),
);
const PARTNER_ENTRY = fileURLToPath(
  new URL("./browserStillWorking.partner.page.ts", import.meta.url),
);

/** Playwright's switches that keep a hidden page's timers and renderer at
 * full rate, left off the measured browser. */
const THROTTLING_SWITCHES = [
  "--disable-background-timer-throttling",
  "--disable-backgrounding-occluded-windows",
  "--disable-renderer-backgrounding",
];

/** How long the bench waits on a page answering for its records. */
const TELEMETRY_WAIT_MS = 60_000;

const HIDDEN_WAIT_MS = 10_000;

const FLUSH_INTERVAL_MS = 30_000;

/** The interval the other browser round benches sample memory at. */
const SAMPLE_INTERVAL_MS = 1000;

const TOP_LONG_TASKS = 5;

// Installed by the page entries; Playwright sends a page function as source
// text, so a call to one in a page function resolves in that page.
declare function stillWorkingProbe(): StillWorkingProbe;
declare function stillWorkingPartnerProbe(): StillWorkingPartnerProbe;

function flagValue(name: string, fallback: string): string {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? (process.argv[index + 1] ?? fallback) : fallback;
}

function pageHtml(title: string, script: string): string {
  return `<!doctype html>
<meta charset="utf-8" />
<title>${title}</title>
<script type="module" src="${script}"></script>
`;
}

function withTimeout<T>(run: Promise<T>, ms: number): Promise<T | undefined> {
  const deadline = new AbortController();
  return Promise.race([
    run.catch(() => undefined),
    delay(ms, undefined, { signal: deadline.signal }).catch(() => undefined),
  ]).finally(() => deadline.abort());
}

/**
 * The measured page's record, as far as its reads have brought it. `read`
 * asks for what the page added since the last one that answered, and resolves
 * to whether this one did; a read asked for while one is pending is that one.
 * It reads with `Runtime.evaluate`: `page.evaluate` would mark each read in
 * the round as a user gesture, and a timer in the page would be throttled.
 */
function pageRecordReader(session: CDPSession): {
  read: (sample: boolean) => Promise<boolean>;
  pending: () => Promise<boolean> | undefined;
  record: () => PageRecord | undefined;
  readAtMs: ReadonlyArray<number>;
} {
  const lists: PageLists = {
    sent: [],
    steps: [],
    longTasks: [],
    lifecycle: [],
    visibility: [],
  };
  const readAtMs: Array<number> = [];
  let latest: PageRecord | undefined;
  let pending: Promise<boolean> | undefined;
  const ask = async (sample: boolean): Promise<boolean> => {
    const held = {
      sent: lists.sent.length,
      steps: lists.steps.length,
      longTasks: lists.longTasks.length,
      lifecycle: lists.lifecycle.length,
      visibility: lists.visibility.length,
    };
    const reply = await withTimeout(
      session.send("Runtime.evaluate", {
        expression: `stillWorkingProbe().flush(${JSON.stringify(held)}, ${sample})`,
        returnByValue: true,
      }),
      TELEMETRY_WAIT_MS,
    );
    const added = reply?.result.value as PageRecord | undefined;
    if (added === undefined) return false;
    lists.sent.push(...added.sent);
    lists.steps.push(...added.steps);
    lists.longTasks.push(...added.longTasks);
    lists.lifecycle.push(...added.lifecycle);
    lists.visibility.push(...added.visibility);
    latest = added;
    readAtMs.push(added.atMs);
    return true;
  };
  return {
    read: (sample) =>
      (pending ??= ask(sample).finally(() => (pending = undefined))),
    pending: () => pending,
    record: () => (latest === undefined ? undefined : { ...latest, ...lists }),
    readAtMs,
  };
}

interface MemoryFigures {
  readonly peakRendererRssBytes?: number;
  readonly lastRendererRssBytes?: number;
  readonly hostMemAvailableMinBytes?: number;
}

/**
 * Samples the resident set of the measured browser's renderer and the host's
 * available memory until stopped, taking no resident set once `crashed`.
 */
function sampleMemory(
  browserPid: number,
  crashed: () => boolean,
): { stop: () => MemoryFigures } {
  let peak: number | undefined;
  let latest: number | undefined;
  let previous: number | undefined;
  let hostMin: number | undefined;
  let sampling = false;
  const sample = (): void => {
    const available = hostMemAvailableBytes();
    if (available !== undefined)
      hostMin = Math.min(hostMin ?? available, available);
    if (sampling || crashed()) return;
    sampling = true;
    void rendererRssBytes(browserPid)
      .then((bytes) => {
        if (bytes === 0 || crashed()) return;
        peak = Math.max(peak ?? 0, bytes);
        previous = latest;
        latest = bytes;
      })
      .catch(() => undefined)
      .finally(() => (sampling = false));
  };
  sample();
  const timer = setInterval(sample, SAMPLE_INTERVAL_MS);
  return {
    stop: () => {
      clearInterval(timer);
      return {
        peakRendererRssBytes: peak,
        lastRendererRssBytes: crashed() ? previous : latest,
        hostMemAvailableMinBytes: hostMin,
      };
    },
  };
}

/** The largest gap between consecutive `times`, with `endMs` as the last,
 * among those that overlap `[fromMs, toMs]`. */
function largestGap(
  times: ReadonlyArray<number>,
  endMs: number | undefined,
  fromMs = -Infinity,
  toMs = Infinity,
): { gapMs: number; fromMs: number; toMs: number } | undefined {
  const points = [...times, ...(endMs === undefined ? [] : [endMs])].sort(
    (a, b) => a - b,
  );
  let largest: { gapMs: number; fromMs: number; toMs: number } | undefined;
  for (let i = 1; i < points.length; i++) {
    const [from, to] = [points[i - 1], points[i]];
    if (to <= fromMs || from >= toMs) continue;
    if (largest === undefined || to - from > largest.gapMs)
      largest = { gapMs: to - from, fromMs: from, toMs: to };
  }
  return largest;
}

/**
 * The measured browser: Chromium started headed with Playwright's own switches
 * less {@link THROTTLING_SWITCHES}, and attached over CDP with Playwright's
 * default overrides off.
 */
async function launchMeasuredBrowser(disableFeatures: string): Promise<{
  browser: Browser;
  context: BrowserContext;
  page: Page;
  pid: number;
  close: () => Promise<void>;
}> {
  const composed = await chromium.launchServer({ headless: false });
  const defaults = composed.process().spawnargs.slice(1);
  await composed.close();
  const userDataDir = mkdtempSync(join(tmpdir(), "browser-still-working-"));
  const owned = [
    ...THROTTLING_SWITCHES,
    "--remote-debugging-pipe",
    "--no-startup-window",
  ];
  const child = spawn(
    chromium.executablePath(),
    [
      ...defaults.filter(
        (arg) =>
          !owned.includes(arg) &&
          !arg.startsWith("--user-data-dir=") &&
          !arg.startsWith("--disable-features="),
      ),
      disableFeatures,
      `--user-data-dir=${userDataDir}`,
      "--remote-debugging-port=0",
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  const exited = new Promise<void>((resolve) => child.once("exit", resolve));
  const portFile = join(userDataDir, "DevToolsActivePort");
  let port: string | undefined;
  for (let waited = 0; port === undefined; waited += 100) {
    if (waited > 30_000)
      throw new Error("the measured browser opened no debugging port");
    try {
      port = readFileSync(portFile, "utf8").split("\n")[0];
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, {
    noDefaults: true,
  });
  const [context] = browser.contexts();
  const page = context.pages()[0] ?? (await context.newPage());
  return {
    browser,
    context,
    page,
    pid: child.pid!,
    close: async () => {
      await browser.close().catch(() => undefined);
      child.kill();
      await exited;
      rmSync(userDataDir, { recursive: true, force: true });
    },
  };
}

/**
 * Turns off the focus emulation Playwright puts on a page it attaches to, which
 * 1.66.1 does with `noDefaults` too. Chromium keeps it for each DevTools session,
 * so only Playwright's own, which no public call reaches, can turn it off.
 */
async function endFocusEmulation(page: Page): Promise<void> {
  const internal = page as unknown as {
    _connection: {
      toImpl: (client: Page) => {
        delegate: { _mainFrameSession: { _client: CDPSession } };
      };
    };
  };
  await internal._connection
    .toImpl(page)
    .delegate._mainFrameSession._client.send(
      "Emulation.setFocusEmulationEnabled",
      { enabled: false },
    );
}

/**
 * Resolves once `page` answers that it is hidden. Polled from Node:
 * `waitForFunction` polls on animation frames, which a hidden page does not run.
 */
async function waitUntilHidden(page: Page): Promise<void> {
  const deadline = Date.now() + HIDDEN_WAIT_MS;
  let state: DocumentVisibilityState | undefined;
  while (Date.now() < deadline) {
    state = await withTimeout(
      page.evaluate(() => document.visibilityState),
      deadline - Date.now(),
    );
    if (state === "hidden") return;
    await delay(100);
  }
  throw new Error(
    `the measured page is not hidden: its visibility is ${state ?? "unknown"}`,
  );
}

function matchesOverlap(outcome: RoundOutcome, overlap: number): boolean {
  return (
    outcome.pairs.length === overlap &&
    outcome.pairs.every(
      ([local, partner]) => local < overlap && local === partner,
    )
  );
}

async function main(): Promise<void> {
  const role = flagValue("role", "starter") as "starter" | "joiner";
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
  const mode = "identifier-revealing";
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
    strategy: "cascade",
  };
  const partnerSide: RoundSide = {
    ...side,
    id: "partner",
    role: partnerRole,
    ownCeiling: MAX_PSI_DECODE_ELEMENTS,
    partnerCeiling: BROWSER_PSI_SET_MAX_ELEMENTS,
  };

  const [workerSource, pageSource, partnerSource] = await Promise.all([
    bundle(WORKER_ENTRY, undefined),
    bundle(PAGE_ENTRY, undefined),
    bundle(PARTNER_ENTRY, undefined),
  ]);
  const server = await startBenchServer(
    new Map([
      ["/worker.js", workerSource],
      ["/page.js", pageSource],
      ["/partner.js", partnerSource],
      ["/partner.html", pageHtml("still-working partner", "/partner.js")],
    ]),
    pageHtml("still-working round", "/page.js"),
  );
  const broker = await startStandaloneBroker("browserStillWorking:");
  // Two browsers on one host meet on loopback host candidates, which
  // Chromium otherwise hides behind mDNS names.
  const disableFeatures = await disableFeaturesSwitchWith(
    "WebRtcHideLocalIpsWithMdns",
  );
  const { library, backend: partnerBackend } = await loadPartnerLibrary();
  const partner = new InProcessPsiEngine(library, partnerRole, "partner", mode);

  const measured = await launchMeasuredBrowser(disableFeatures);
  const { browser, context, page } = measured;
  const partnerBrowser = await chromium.launch({ args: [disableFeatures] });
  const partnerPage = await partnerBrowser.newPage();
  const pageEvents: Array<{ event: string; atMs: number }> = [];
  const note = (event: string) => pageEvents.push({ event, atMs: Date.now() });
  page.on("pageerror", (error) => note(`page error: ${String(error)}`));
  // A side that fails leaves the other waiting until its silence bound, so the
  // first failure ends the round.
  let failed: () => void = () => undefined;
  const firstFailure = new Promise<void>((resolve) => (failed = resolve));
  let crashedAtMs: number | undefined;
  page.on("crash", () => {
    crashedAtMs = Date.now();
    note("crash");
    failed();
  });
  page.on("close", () => note("close"));
  page.on("load", () => note("load"));
  partnerPage.on("pageerror", (error) =>
    note(`partner page error: ${String(error)}`),
  );

  const partnerStepsMs: Record<string, number> = {};
  await exposeNodePartnerEngine(
    partnerPage,
    partner,
    server.sets,
    (count) => partyValues(count, overlap, "node"),
    partnerStepsMs,
  );

  const reader = pageRecordReader(await context.newCDPSession(page));
  const memory = sampleMemory(measured.pid, () => crashedAtMs !== undefined);
  let flusher: ReturnType<typeof setInterval> | undefined;
  let roundStartMs = Date.now();
  let hiddenAtMs: number | undefined;
  const results: { browser?: PartyResult; partner?: PartyResult } = {};
  let error: string | undefined;
  const started = Date.now();
  try {
    await Promise.all([
      page.goto(`${server.origin}/`),
      partnerPage.goto(`${server.origin}/partner.html`),
    ]);
    await Promise.all([
      page.waitForFunction(() => "stillWorkingProbe" in globalThis),
      partnerPage.waitForFunction(
        () => "stillWorkingPartnerProbe" in globalThis,
      ),
    ]);
    await page.evaluate((roundSide) => {
      stillWorkingProbe().makeEngine(roundSide);
    }, side);
    const sharedSecret = generateSharedSecret();
    const sessionKey = Array.from(randomBytes(32));
    await partnerPage.evaluate(
      ([port, secret]) => stillWorkingPartnerProbe().listen(port, secret),
      [broker.port, sharedSecret] as const,
    );
    await Promise.all([
      partnerPage.evaluate(
        (key) => stillWorkingPartnerProbe().accept(key),
        sessionKey,
      ),
      page.evaluate(
        ([port, secret, key]) => stillWorkingProbe().connect(port, secret, key),
        [broker.port, sharedSecret, sessionKey] as const,
      ),
    ]);

    await endFocusEmulation(page);
    const cover = await context.newPage();
    await cover.bringToFront();
    await waitUntilHidden(page);
    hiddenAtMs = Date.now();

    const settle =
      (name: "browser" | "partner") =>
      (result: PartyResult): void => {
        results[name] = result;
        if ("failure" in result) failed();
      };
    const closed = (reason: unknown): PartyResult => ({
      failure: { message: `the page did not answer: ${String(reason)}` },
    });
    roundStartMs = Date.now();
    flusher = setInterval(() => void reader.read(false), FLUSH_INTERVAL_MS);
    const runs = Promise.all([
      page
        .evaluate(
          ([roundSide, count, shared]) =>
            stillWorkingProbe().run(roundSide, count, shared),
          [side, elements, overlap] as const,
        )
        .catch(closed)
        .then(settle("browser")),
      partnerPage
        .evaluate(
          ([roundSide, count]) =>
            stillWorkingPartnerProbe().run(roundSide, count),
          [partnerSide, partnerElements] as const,
        )
        .catch(closed)
        .then(settle("partner")),
    ]);
    await Promise.race([runs, firstFailure]);
  } catch (caught) {
    error = String(caught).slice(0, 4000);
  }
  const wallMs = Date.now() - started;

  const memoryFigures = memory.stop();
  clearInterval(flusher);
  await reader.pending();
  const pageAnswered = crashedAtMs === undefined && (await reader.read(true));
  const partnerLog = await withTimeout(
    partnerPage.evaluate(() => stillWorkingPartnerProbe().log()),
    TELEMETRY_WAIT_MS,
  );
  const record = composeRecord({
    role,
    elements,
    partnerElements,
    overlap,
    partnerBackend,
    browserVersion: browser.version(),
    wallMs,
    roundStartMs,
    hiddenAtMs,
    results,
    page: reader.record(),
    pageAnswered,
    readAtMs: reader.readAtMs,
    crashedAtMs,
    memory: memoryFigures,
    partnerLog,
    partnerStepsMs,
    pageEvents,
    error,
  });
  console.log(JSON.stringify(record));
  if (out) appendFileSync(out, `${JSON.stringify(record)}\n`);
  if (
    record.error !== undefined ||
    !record.outcome.matched ||
    record.visibility?.hiddenThroughLongestStep === false
  )
    process.exitCode = 1;

  // Closed after the record is written, which a close that hangs cannot lose.
  await Promise.allSettled([measured.close(), partnerBrowser.close()]);
  partner.dispose();
  await broker.stop();
  server.close();
}

interface RecordInputs {
  readonly role: "starter" | "joiner";
  readonly elements: number;
  readonly partnerElements: number;
  readonly overlap: number;
  readonly partnerBackend: "native" | "wasm";
  readonly browserVersion: string;
  readonly wallMs: number;
  readonly roundStartMs: number;
  readonly hiddenAtMs: number | undefined;
  readonly results: { browser?: PartyResult; partner?: PartyResult };
  readonly page: PageRecord | undefined;
  readonly pageAnswered: boolean;
  readonly readAtMs: ReadonlyArray<number>;
  readonly crashedAtMs: number | undefined;
  readonly memory: MemoryFigures;
  readonly partnerLog: PartyLog | undefined;
  readonly partnerStepsMs: Record<string, number>;
  readonly pageEvents: Array<{ event: string; atMs: number }>;
  readonly error: string | undefined;
}

function composeRecord(inputs: RecordInputs) {
  const { roundStartMs: t0, page, partnerLog, results } = inputs;
  const at = (ms: number): number => Math.round(ms - t0);
  const steps = (log: { readonly steps: Array<StepTime> } | undefined) =>
    log?.steps.map(({ name, startMs, endMs }) => ({
      name,
      startMs: at(startMs),
      endMs: at(endMs),
      ms: endMs - startMs,
    }));
  const underWay = page?.underWay;
  // A step still running when the page was last read lasted at least to then;
  // one that failed is among the steps already.
  const unfinished =
    page === undefined ||
    underWay === undefined ||
    page.steps.some(
      (step) =>
        step.name === underWay.name && step.startMs === underWay.startMs,
    )
      ? []
      : [
          {
            name: underWay.name,
            startMs: underWay.startMs,
            endMs: page.atMs,
            underWay: true,
          },
        ];
  const longest = [
    ...(page?.steps ?? []).map((step) => ({ ...step, underWay: false })),
    ...unfinished,
  ]
    .sort((a, b) => b.endMs - b.startMs - (a.endMs - a.startMs))
    .at(0);
  const sent = page?.sent ?? [];
  // With the phase not ended, no frame is known to have followed up to the
  // last read.
  const sentUntilMs = page?.phaseEndMs ?? page?.atMs;
  const arrived = partnerLog?.received ?? [];
  const gap = (
    times: ReadonlyArray<number>,
    endMs: number | undefined,
    fromMs?: number,
    toMs?: number,
  ) => {
    const found = largestGap(times, endMs, fromMs, toMs);
    return found === undefined
      ? undefined
      : { gapMs: found.gapMs, fromMs: at(found.fromMs), toMs: at(found.toMs) };
  };
  const gapsOver = (fromMs?: number, toMs?: number) => ({
    sent: gap(
      sent.map((frame) => frame.atMs),
      sentUntilMs,
      fromMs,
      toMs,
    ),
    sentStillWorking: gap(
      sent.filter((frame) => frame.stillWorking).map((frame) => frame.atMs),
      sentUntilMs,
      fromMs,
      toMs,
    ),
    arrived: gap(
      arrived.map((frame) => frame.atMs),
      partnerLog?.phaseEndMs,
      fromMs,
      toMs,
    ),
  });
  const longTasks = [...(page?.longTasks ?? [])].sort(
    (a, b) => b.durationMs - a.durationMs,
  );
  const within = (ms: number): boolean =>
    longest !== undefined && ms >= longest.startMs && ms <= longest.endMs;
  const samplesInStep = (page?.visibility ?? []).filter((sample) =>
    within(sample.atMs),
  );
  // Each visibility the page reported, by sample or by change, in time order.
  const states = [
    ...(page?.visibility ?? []),
    ...(page?.lifecycle ?? []).flatMap(({ event, atMs }) =>
      event.startsWith("visibilitychange ")
        ? [{ atMs, state: event.slice("visibilitychange ".length) }]
        : [],
    ),
  ].sort((a, b) => a.atMs - b.atMs);
  const hiddenThroughLongestStep =
    longest !== undefined &&
    states.filter((each) => each.atMs <= longest.startMs).at(-1)?.state ===
      "hidden" &&
    states.every((each) => !within(each.atMs) || each.state === "hidden");
  const outcomeOf = (result: PartyResult | undefined) =>
    result === undefined
      ? { ended: false }
      : "outcome" in result
        ? {
            matched: matchesOverlap(result.outcome, inputs.overlap),
            pairs: result.outcome.pairs.length,
          }
        : { failure: result.failure };
  const browserFailure =
    results.browser !== undefined && "failure" in results.browser
      ? results.browser.failure.message
      : undefined;
  const browserOutcome = outcomeOf(results.browser);
  const partnerOutcome = outcomeOf(results.partner);
  return {
    date: new Date(t0).toISOString(),
    role: inputs.role,
    elements: inputs.elements,
    partnerElements: inputs.partnerElements,
    overlap: inputs.overlap,
    partnerBackend: inputs.partnerBackend,
    browserVersion: inputs.browserVersion,
    headless: false,
    throttlingSwitchesRemoved: THROTTLING_SWITCHES,
    stillWorkingIntervalMs: STILL_WORKING_INTERVAL_MS,
    partnerSilenceBoundMs: PARTNER_SILENCE_BOUND_MS,
    wallMs: inputs.wallMs,
    crash:
      inputs.crashedAtMs === undefined
        ? undefined
        : {
            atMs: at(inputs.crashedAtMs),
            text: browserFailure ?? inputs.error ?? "the page crashed",
          },
    pageReadAtMs: inputs.readAtMs.map(at),
    engineUnderWay:
      underWay === undefined
        ? undefined
        : { ...underWay, startMs: at(underWay.startMs) },
    ...inputs.memory,
    outcome: {
      matched:
        "matched" in browserOutcome &&
        browserOutcome.matched &&
        "matched" in partnerOutcome &&
        partnerOutcome.matched,
      browser: browserOutcome,
      partner: partnerOutcome,
    },
    hiddenAtMs:
      inputs.hiddenAtMs === undefined ? undefined : at(inputs.hiddenAtMs),
    phase: {
      browser: {
        startMs:
          page?.phaseStartMs === undefined ? undefined : at(page.phaseStartMs),
        endMs: page?.phaseEndMs === undefined ? undefined : at(page.phaseEndMs),
      },
    },
    steps: {
      browser: steps(page),
      partner: steps(partnerLog),
      partnerEngineMs: inputs.partnerStepsMs,
    },
    longestStep:
      longest === undefined
        ? undefined
        : {
            name: longest.name,
            startMs: at(longest.startMs),
            endMs: at(longest.endMs),
            ms: longest.endMs - longest.startMs,
            underWay: longest.underWay ? true : undefined,
          },
    gaps: {
      phase: gapsOver(),
      longestStep:
        longest === undefined
          ? undefined
          : gapsOver(longest.startMs, longest.endMs),
    },
    frames: {
      browserSent: page?.sent.map((frame) => ({
        ...frame,
        atMs: at(frame.atMs),
      })),
      partnerReceived: partnerLog?.received.map((frame) => ({
        ...frame,
        atMs: at(frame.atMs),
      })),
    },
    longTasks:
      page === undefined
        ? undefined
        : {
            count: longTasks.length,
            longestMs: longTasks[0]?.durationMs,
            longestDuringLongestStepMs: longTasks.find((task) =>
              within(task.startMs),
            )?.durationMs,
            top: longTasks.slice(0, TOP_LONG_TASKS).map((task) => ({
              startMs: at(task.startMs),
              durationMs: task.durationMs,
            })),
          },
    lifecycle: {
      wasDiscarded: page?.wasDiscarded,
      pageAnswered: inputs.pageAnswered,
      events: page?.lifecycle.map((each) => ({
        ...each,
        atMs: at(each.atMs),
      })),
      playwrightEvents: inputs.pageEvents.map((each) => ({
        ...each,
        atMs: at(each.atMs),
      })),
    },
    visibility:
      page === undefined
        ? undefined
        : {
            hiddenThroughLongestStep,
            samplesInLongestStep: samplesInStep.length,
            samples: page.visibility.map((sample) => ({
              ...sample,
              atMs: at(sample.atMs),
            })),
          },
    ...(inputs.error === undefined ? {} : { error: inputs.error }),
  };
}

await main();

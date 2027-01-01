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

import { BROWSER_QUEUE_BYTE_CAPACITY } from "@alcove/connection/messageConnection";
import { chromium } from "playwright";
import { generateSharedSecret } from "@alcove/connection-settings/connection";

import { startStandaloneBroker } from "../utils/standaloneBroker.ts";

import {
  PageMemorySampler,
  browserPidFile,
  bundle,
  chromiumWritingTraceTo,
  disableFeaturesSwitchWith,
  flagValue,
  pageHtml,
  startBenchServer,
} from "./browserRoundMemory.ts";

import type {
  ConnectionEnd,
  FullQueueProbe,
  ReadOutcome,
} from "./browserFullQueue.page.ts";
import type { PhasePeaks } from "./browserRoundMemory.ts";

// A browser page whose inbound queue fills to its bound: the measured page
// receives over the web app's PeerJS connection (openPeerMessageConnection)
// wrapped in @alcove/session's EncryptedMessageConnection, as in
// browserWrappedRound.ts, and reads nothing while the partner, a page in a
// second Chromium, sends binary frames back to back, each as large as the
// largest PSI set part. No PSI engine runs.
//
//   node apps/web/test/bench/browserFullQueue.ts \
//     [--case overflow|read] [--out results.jsonl] [--trace-out chromium.log]
//
// --case overflow (the default) sends one frame more than the queue's bound
// holds, waits for the connection to fail, then reads what was queued. --case
// read sends as many as the bound holds and reads them all. --trace-out keeps
// the measured browser's output, with any fatal message.
//
// It writes one JSON record: the frames and bytes that arrived, what the
// connection ended with, whether the page still answered at the end, what
// reading the queue gave, and the measured page's peaks by phase, sampled
// every 250 ms as browserWrappedRound.ts samples them. A phase names how many
// frames were queued, and "at rest" is the connected page after a forced
// collection, before the first frame. Every frame is dropped as it is read. A
// run ends with an error when the page crashes, at RUN_LIMIT_MS, or when the
// host's available memory falls under MIN_HOST_AVAILABLE_BYTES.

const PAGE_ENTRY = fileURLToPath(
  new URL("./browserFullQueue.page.ts", import.meta.url),
);

const SAMPLE_INTERVAL_MS = 250;
/** How long the page is sampled at rest, and again once the queue is full. */
const HOLD_MS = 5_000;
// Both arbitrary working values: a run takes a few minutes at most, and leaves
// the host's other work room.
const RUN_LIMIT_MS = 5 * 60 * 1000;
const MIN_HOST_AVAILABLE_BYTES = 4 * 1024 ** 3;

interface FullQueueRecord {
  readonly date: string;
  readonly case: "overflow" | "read";
  readonly browserVersion: string;
  readonly queueByteCapacity: number;
  readonly frameBytes: number;
  readonly framesSent: number;
  /** The length each frame was received at, in order of arrival. */
  readonly arrivedBytes: ReadonlyArray<number>;
  /** From the first send to the last arrival. */
  readonly fillMs: number;
  readonly end?: ConnectionEnd;
  readonly pageAnsweredAtEnd: boolean;
  readonly read?: ReadOutcome;
  readonly readMs?: number;
  readonly phases: Record<string, PhasePeaks>;
  readonly hostMemAvailableMinBytes?: number;
  readonly loadAverageOneMinuteMax: number;
  readonly error?: string;
}

// Installed by the page entry; Playwright sends a page function as source
// text, so a call to it in one resolves in the page.
declare function fullQueueProbe(): FullQueueProbe;

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main(): Promise<void> {
  const overflow = flagValue("case", "overflow") !== "read";
  const out = flagValue("out", "");
  const traceOut = flagValue("trace-out", "");

  const server = await startBenchServer(
    new Map([["/page.js", await bundle(PAGE_ENTRY, undefined)]]),
    pageHtml("full inbound queue", "/page.js"),
  );
  const broker = await startStandaloneBroker("browserFullQueue:");
  // Two browsers on one host meet on loopback host candidates, which
  // Chromium otherwise hides behind mDNS names.
  const disableFeatures = await disableFeaturesSwitchWith(
    "WebRtcHideLocalIpsWithMdns",
  );
  const traceDir = mkdtempSync(join(tmpdir(), "browser-full-queue-"));
  const traceLog = join(traceDir, "chromium.log");
  writeFileSync(traceLog, "");
  const browser = await chromium.launch({
    executablePath: chromiumWritingTraceTo(traceDir, traceLog),
    args: [disableFeatures],
  });
  const partnerBrowser = await chromium.launch({ args: [disableFeatures] });
  const page = await browser.newPage();
  const partnerPage = await partnerBrowser.newPage();
  const cdp = await page.context().newCDPSession(page);
  const memory = new PageMemorySampler(
    cdp,
    Number(readFileSync(browserPidFile(traceDir), "utf8")),
    "connect",
    SAMPLE_INTERVAL_MS,
  );

  const stops: Array<ReturnType<typeof setInterval>> = [];
  const stopped = new Promise<never>((_resolve, reject) => {
    page.on("crash", () => reject(new Error("the measured page crashed")));
    partnerPage.on("crash", () =>
      reject(new Error("the partner's page crashed")),
    );
    stops.push(
      setTimeout(
        () => reject(new Error(`the run passed ${RUN_LIMIT_MS} ms`)),
        RUN_LIMIT_MS,
      ),
      setInterval(() => {
        if (
          (memory.hostMemAvailableMinBytes ?? Infinity) <
          MIN_HOST_AVAILABLE_BYTES
        )
          reject(new Error("the host's available memory fell too low"));
      }, SAMPLE_INTERVAL_MS),
    );
  });
  stopped.catch(() => undefined);
  const unlessStopped = <T>(run: Promise<T>): Promise<T> =>
    Promise.race([run, stopped]);

  const arrivedBytes: Array<number> = [];
  let lastArrivalAt = 0;
  let framesQueued = 0;
  let allArrived = (): void => undefined;
  let framesSent = 0;
  await page.exposeFunction("benchFrameArrived", (receivedBytes: number) => {
    arrivedBytes.push(receivedBytes);
    lastArrivalAt = performance.now();
    const queuedBytes = arrivedBytes.reduce((sum, bytes) => sum + bytes, 0);
    if (queuedBytes <= BROWSER_QUEUE_BYTE_CAPACITY) {
      framesQueued++;
      memory.phase = `filling, ${framesQueued} queued`;
    }
    if (arrivedBytes.length === framesSent) allArrived();
  });
  await page.exposeFunction("benchFrameRead", () => {
    framesQueued--;
    memory.phase = `reading, ${framesQueued} queued`;
  });

  let frameBytes = 0;
  let fillStartedAt = 0;
  let end: ConnectionEnd | undefined;
  let pageAnsweredAtEnd = false;
  let read: ReadOutcome | undefined;
  let readMs: number | undefined;
  let error: string | undefined;
  try {
    for (const each of [page, partnerPage]) {
      await each.goto(`${server.origin}/`);
      await each.waitForFunction(() => "fullQueueProbe" in globalThis);
    }
    const sharedSecret = generateSharedSecret();
    const sessionKey = Array.from(randomBytes(32));
    await partnerPage.evaluate(
      ([port, secret]) => fullQueueProbe().listen(port, secret),
      [broker.port, sharedSecret] as const,
    );
    await unlessStopped(
      Promise.all([
        partnerPage.evaluate((key) => fullQueueProbe().accept(key), sessionKey),
        page.evaluate(
          ([port, secret, key]) => fullQueueProbe().connect(port, secret, key),
          [broker.port, sharedSecret, sessionKey] as const,
        ),
      ]),
    );
    frameBytes = await partnerPage.evaluate(() => fullQueueProbe().makeFrame());
    await cdp.send("HeapProfiler.collectGarbage");
    memory.phase = "at rest";
    await wait(HOLD_MS);

    // A frame is charged a few bytes over its own length, too few for the
    // bound to hold one more.
    framesSent =
      Math.floor(BROWSER_QUEUE_BYTE_CAPACITY / frameBytes) + (overflow ? 1 : 0);
    const arrived = new Promise<void>((resolve) => {
      allArrived = resolve;
    });
    const ended = page.evaluate(() => fullQueueProbe().ended());
    ended.catch(() => undefined);
    memory.phase = "filling, 0 queued";
    fillStartedAt = performance.now();
    const sent = partnerPage.evaluate(
      (frames) => fullQueueProbe().send(frames),
      framesSent,
    );
    if (overflow) {
      // The refused frame closes the channel, which can fail the last send.
      sent.catch(() => undefined);
      end = await unlessStopped(ended);
      memory.phase = `failed, ${framesQueued} queued`;
    } else {
      await unlessStopped(Promise.all([sent, arrived]));
      memory.phase = `full, ${framesQueued} queued`;
    }
    await unlessStopped(wait(HOLD_MS));

    memory.phase = `reading, ${framesQueued} queued`;
    const readStartedAt = performance.now();
    read = await unlessStopped(
      page.evaluate(([frames, bytes]) => fullQueueProbe().read(frames, bytes), [
        framesSent,
        frameBytes,
      ] as const),
    );
    readMs = performance.now() - readStartedAt;
    await unlessStopped(wait(HOLD_MS));
    pageAnsweredAtEnd = await unlessStopped(page.evaluate(() => true));
  } catch (caught) {
    error = String(caught).slice(0, 4000);
  } finally {
    memory.stop();
    for (const timer of stops) clearInterval(timer);
  }

  await Promise.allSettled([browser.close(), partnerBrowser.close()]);
  await broker.stop();
  server.close();
  if (traceOut) copyFileSync(traceLog, traceOut);
  rmSync(traceDir, { recursive: true, force: true });
  const record: FullQueueRecord = {
    date: new Date().toISOString(),
    case: overflow ? "overflow" : "read",
    browserVersion: browser.version(),
    queueByteCapacity: BROWSER_QUEUE_BYTE_CAPACITY,
    frameBytes,
    framesSent,
    arrivedBytes,
    fillMs: lastArrivalAt - fillStartedAt,
    end,
    pageAnsweredAtEnd,
    read,
    readMs,
    phases: Object.fromEntries(memory.phases),
    hostMemAvailableMinBytes: memory.hostMemAvailableMinBytes,
    loadAverageOneMinuteMax: memory.loadAverageOneMinuteMax,
    ...(error === undefined ? {} : { error }),
  };
  console.log(JSON.stringify(record));
  if (out) appendFileSync(out, `${JSON.stringify(record)}\n`);
  if (error !== undefined) process.exitCode = 1;
}

await main();

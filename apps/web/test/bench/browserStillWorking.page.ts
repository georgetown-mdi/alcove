import { createPooledBrowserPsiEngineFactory } from "../../src/psi/workers/psiWorkerPool";
import { encodePsiWorkerInit } from "../../src/psi/workers/psiCryptoController";

import { partyLog, runStillWorkingRound, wrapAsApp } from "./stillWorkingParty";
import { dial } from "./wrappedRoundParty";
import { partyValues } from "./partyValues";

import type {
  EngineUnderWay,
  FrameTime,
  PartyResult,
  StepTime,
} from "./stillWorkingParty";
import type {
  PsiCryptoWorker,
  SpawnPsiCryptoWorker,
} from "../../src/psi/workers/psiCryptoController";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { PsiEngine } from "@alcove/psi/psiEngine";
import type { RoundSide } from "./wrappedRoundParty";

// The measured page of browserStillWorking.ts, bundled by it: the web app's own
// PSI engine, on as many workers as it runs in this browser and role, in one PSI
// round of `@alcove/psi`'s participant through the library's still-working
// layer, over a PeerJS data channel opened as the web app opens one. The bench
// hides this page for the round. Beside the frames and steps the round logs, the
// page records every Long Task on its main thread, its page lifecycle events,
// and its visibility on a timer of its own, which a hidden page's throttling
// slows as it slows the layer's.

/** The lists of the page's record, which only grow. */
export interface PageLists {
  readonly sent: Array<FrameTime>;
  readonly steps: Array<StepTime>;
  readonly longTasks: Array<{ startMs: number; durationMs: number }>;
  readonly lifecycle: Array<{ event: string; atMs: number }>;
  readonly visibility: Array<{ atMs: number; state: DocumentVisibilityState }>;
}

/** How many entries of each list the bench already holds. */
export type PageListCounts = { readonly [Name in keyof PageLists]: number };

/** The page's record as one read finds it. */
export interface PageRecord extends PageLists {
  readonly atMs: number;
  readonly underWay?: EngineUnderWay;
  readonly phaseStartMs?: number;
  readonly phaseEndMs?: number;
  readonly wasDiscarded: boolean;
}

/** The calls browserStillWorking.ts makes on the measured page. */
export interface StillWorkingProbe {
  makeEngine: (side: RoundSide) => void;
  connect: (
    brokerPort: number,
    sharedSecret: string,
    sessionKey: ReadonlyArray<number>,
  ) => Promise<void>;
  run: (
    side: RoundSide,
    elements: number,
    overlap: number,
  ) => Promise<PartyResult>;
  /** The record, each list holding only the entries past `held`; `sample`
   * adds a visibility sample first. */
  flush: (held: PageListCounts, sample: boolean) => PageRecord;
}

const VISIBILITY_SAMPLE_MS = 10_000;

const log = partyLog();
const longTasks: PageLists["longTasks"] = [];
const lifecycle: PageLists["lifecycle"] = [];
const visibility: PageLists["visibility"] = [];

new PerformanceObserver((list) => {
  for (const entry of list.getEntries())
    longTasks.push({
      startMs: performance.timeOrigin + entry.startTime,
      durationMs: entry.duration,
    });
}).observe({ type: "longtask", buffered: true });
for (const event of ["freeze", "resume", "pagehide", "pageshow"])
  document.addEventListener(event, () =>
    lifecycle.push({ event, atMs: Date.now() }),
  );
document.addEventListener("visibilitychange", () =>
  lifecycle.push({
    event: `visibilitychange ${document.visibilityState}`,
    atMs: Date.now(),
  }),
);
const sampleVisibility = (): void => {
  visibility.push({ atMs: Date.now(), state: document.visibilityState });
};
sampleVisibility();
setInterval(sampleVisibility, VISIBILITY_SAMPLE_MS);

let engine: PsiEngine | undefined;
let connection: MessageConnection | undefined;

const probe: StillWorkingProbe = {
  makeEngine(side) {
    const spawn: SpawnPsiCryptoWorker = (init) =>
      new Worker("/worker.js", {
        type: "module",
        name: encodePsiWorkerInit(init),
      }) as unknown as PsiCryptoWorker;
    engine = createPooledBrowserPsiEngineFactory(spawn, navigator)(
      side.role,
      side.id,
      side.mode,
      side.role === "starter"
        ? { local: side.starterElements, partner: side.joinerElements }
        : { local: side.joinerElements, partner: side.starterElements },
    );
  },
  async connect(brokerPort, sharedSecret, sessionKey) {
    connection = await wrapAsApp(
      await dial(brokerPort, sharedSecret),
      sessionKey,
      "initiator",
    );
  },
  async run(side, elements, overlap) {
    if (!engine || !connection)
      throw new Error("makeEngine and connect have not both run");
    return runStillWorkingRound(
      connection,
      engine,
      side,
      partyValues(elements, overlap, "browser"),
      log,
    );
  },
  flush(held, sample) {
    if (sample) sampleVisibility();
    const { underWay, phaseStartMs, phaseEndMs } = log;
    return {
      atMs: Date.now(),
      sent: log.sent.slice(held.sent),
      steps: log.steps.slice(held.steps),
      longTasks: longTasks.slice(held.longTasks),
      lifecycle: lifecycle.slice(held.lifecycle),
      visibility: visibility.slice(held.visibility),
      underWay,
      phaseStartMs,
      phaseEndMs,
      wasDiscarded:
        (document as unknown as { wasDiscarded?: boolean }).wasDiscarded ===
        true,
    };
  },
};

(
  globalThis as unknown as { stillWorkingProbe: () => StillWorkingProbe }
).stillWorkingProbe = () => probe;

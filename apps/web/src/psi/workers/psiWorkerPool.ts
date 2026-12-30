import { PSI_PROGRESS_TIMEOUT_MS } from "@alcove/psi/psiProgressTimeout";
import { WorkerPsiEngine } from "@alcove/psi/psiWorkerEngine";

import {
  BROWSER_PSI_STARTER_POOL_MAX_ELEMENTS,
  browserPsiShardCount,
} from "./psiShardPolicy";
import {
  createBrowserPsiEngineFactory,
  createPsiCryptoWorkerHandle,
} from "./psiCryptoController";

import type {
  PsiEngine,
  PsiEngineMode,
  PsiFrameHandOff,
  PsiProcessedElementsReporter,
} from "@alcove/psi/psiEngine";

import type {
  BrowserPsiEngineFactory,
  PsiCryptoWorker,
  PsiRoundSizes,
  PsiShardSplitMessage,
  SpawnPsiCryptoWorker,
} from "./psiCryptoController";
import type { BrowserPsiShardEnvironment } from "./psiShardPolicy";

/**
 * Connect each helper to the primary by a MessageChannel and transfer both
 * ends, so the primary's key goes from worker to worker and never through
 * this thread, which keeps no end of any channel.
 */
export function connectPsiWorkerKeys(
  primary: PsiCryptoWorker,
  helpers: ReadonlyArray<PsiCryptoWorker>,
): void {
  const primaryEnds: Array<MessagePort> = [];
  for (const helper of helpers) {
    const channel = new MessageChannel();
    helper.postMessage({ kind: "key-ports", ports: [channel.port2] }, [
      channel.port2,
    ]);
    primaryEnds.push(channel.port1);
  }
  primary.postMessage({ kind: "key-ports", ports: primaryEnds }, primaryEnds);
}

/**
 * A helper worker as the page sees it: whether its setup, building its
 * engine from the primary's key, succeeded; its fault, a rejection; and its
 * stop. The page sends a helper no request, and a helper refuses one: the
 * primary sends it its parts.
 */
export interface PsiPoolHelper {
  readonly ready: Promise<boolean>;
  readonly fault: Promise<never>;
  readonly stop: () => void;
}

/**
 * A {@link PsiEngine} whose every operation runs on the primary worker. The
 * first request creation or request processing waits for every helper's
 * setup, up to `progressTimeoutMs`, and tells the primary whether all set
 * up. If so, the primary splits those two operations across the helpers and
 * merges their parts itself, so this thread holds only the merged message; a
 * split fails at once on a helper's fault. If not, every helper is stopped and
 * the primary runs them alone. The primary also answers alone a request of
 * more than `maxSplitAnswerElements`, by the request's own element count.
 */
export class PsiWorkerPoolEngine implements PsiEngine {
  private split: Promise<boolean> | undefined;
  private endSetupWait: (() => void) | undefined;
  private disposed = false;

  constructor(
    private readonly primary: PsiEngine,
    private readonly tellPrimary: (message: PsiShardSplitMessage) => void,
    private readonly helpers: ReadonlyArray<PsiPoolHelper>,
    private readonly progressTimeoutMs: number,
    private readonly maxSplitAnswerElements?: number,
  ) {}

  observeProcessedElements(report: PsiProcessedElementsReporter): void {
    this.primary.observeProcessedElements?.(report);
  }

  private splitDecided(): Promise<boolean> {
    this.split ??= this.readyHelpers().then((split) => {
      this.tellPrimary({
        kind: "shard-split",
        split,
        progressTimeoutMs: this.progressTimeoutMs,
        maxSplitAnswerElements: this.maxSplitAnswerElements,
      });
      return split;
    });
    return this.split;
  }

  // Ends at the first failed setup, the timeout, or a dispose, any of which
  // stops every helper.
  private readyHelpers(): Promise<boolean> {
    return new Promise((resolve) => {
      let unreported = this.helpers.length;
      const end = (allReady: boolean): void => {
        if (this.endSetupWait === undefined) return;
        this.endSetupWait = undefined;
        clearTimeout(timer);
        const split = allReady && !this.disposed;
        if (!split) for (const helper of this.helpers) helper.stop();
        resolve(split);
      };
      this.endSetupWait = () => end(false);
      const timer = setTimeout(() => end(false), this.progressTimeoutMs);
      if (unreported === 0) end(true);
      for (const helper of this.helpers)
        void helper.ready.then((ready) => {
          unreported -= 1;
          if (!ready || unreported === 0) end(ready);
        });
    });
  }

  // The primary times each helper's part, and its own engine here times the
  // primary, which reports a running count while any part is masked.
  private async splitOnPrimary<T>(run: () => Promise<T>): Promise<T> {
    if (!(await this.splitDecided())) return run();
    return Promise.race([run(), ...this.helpers.map((helper) => helper.fault)]);
  }

  createServerSetup(
    values: ReadonlyArray<string>,
  ): Promise<{ setup: Uint8Array; permutation: Array<number> }> {
    return this.primary.createServerSetup(values);
  }

  processClientRequest(
    requestBytes: Uint8Array,
    declaredElements?: number,
    width?: number,
    handOff?: PsiFrameHandOff,
  ): Promise<Uint8Array> {
    return this.splitOnPrimary(() =>
      this.primary.processClientRequest(
        requestBytes,
        declaredElements,
        width,
        handOff,
      ),
    );
  }

  createClientRequest(
    values: ReadonlyArray<string>,
    width?: number,
  ): Promise<Uint8Array> {
    return this.splitOnPrimary(() =>
      this.primary.createClientRequest(values, width),
    );
  }

  receiveServerSetup(setupBytes: Uint8Array): Promise<void> {
    return this.primary.receiveServerSetup(setupBytes);
  }

  receiveServerSetupPiece(
    piece: Uint8Array,
    handOff?: PsiFrameHandOff,
  ): Promise<void> {
    return this.primary.receiveServerSetupPiece(piece, handOff);
  }

  completeServerSetup(): Promise<void> {
    return this.primary.completeServerSetup();
  }

  discardServerSetup(): Promise<void> {
    return this.primary.discardServerSetup();
  }

  computeAssociationTable(
    responseBytes: Uint8Array,
    handOff?: PsiFrameHandOff,
  ): Promise<[Array<number>, Array<number>]> {
    return this.primary.computeAssociationTable(responseBytes, handOff);
  }

  createPermutedSetup(
    values: ReadonlyArray<string>,
    width?: number,
  ): Promise<{ setup: Uint8Array; indexTable: Int32Array }> {
    return this.primary.createPermutedSetup(values, width);
  }

  receiveIndexTable(indexTable: Int32Array, width?: number): Promise<void> {
    return this.primary.receiveIndexTable(indexTable, width);
  }

  matchPermutedRound(responseBytes: Uint8Array): Promise<void> {
    return this.primary.matchPermutedRound(responseBytes);
  }

  finishPermutedCount(): Promise<number> {
    return this.primary.finishPermutedCount();
  }

  stopInFlight(): boolean {
    return this.primary.stopInFlight?.() ?? false;
  }

  /** Stop every worker, the helpers even if the primary's dispose throws. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.endSetupWait?.();
    try {
      this.primary.dispose();
    } finally {
      for (const helper of this.helpers) helper.stop();
    }
  }
}

/**
 * Spawn a primary and `shardCount - 1` helpers for one engine, connect their
 * key ports, and return the {@link PsiWorkerPoolEngine} over them. Without
 * `maxSplitAnswerElements`, it splits the answer to a request of any size.
 */
export function startPsiWorkerPool(
  spawn: SpawnPsiCryptoWorker,
  role: "starter" | "joiner",
  id: string,
  mode: PsiEngineMode,
  shardCount: number,
  progressTimeoutMs: number,
  maxSplitAnswerElements?: number,
): PsiEngine {
  const primaryWorker = spawn({
    role,
    id,
    mode,
    shard: "primary",
    helpers: shardCount - 1,
  });
  const helperWorkers = Array.from({ length: shardCount - 1 }, () =>
    spawn({ role, id, mode, shard: "helper" }),
  );
  connectPsiWorkerKeys(primaryWorker, helperWorkers);
  // A primary that faults sends no key, so it fails every helper's setup.
  let reportPrimaryFault: () => void = () => undefined;
  const primaryFault = new Promise<false>((resolve) => {
    reportPrimaryFault = () => resolve(false);
  });
  const primary = new WorkerPsiEngine(
    createPsiCryptoWorkerHandle(primaryWorker, reportPrimaryFault),
    { progressTimeoutMs },
  );
  const helpers = helperWorkers.map((worker): PsiPoolHelper => {
    let report: (ready: boolean) => void = () => undefined;
    const setup = new Promise<boolean>((resolve) => {
      report = resolve;
    });
    let reportFault: (error: Error) => void = () => undefined;
    const fault = new Promise<never>((_resolve, reject) => {
      reportFault = reject;
    });
    void fault.catch(() => undefined);
    const handle = createPsiCryptoWorkerHandle(worker, report);
    handle.setHandlers({ onMessage: () => undefined, onError: reportFault });
    return {
      ready: Promise.race([setup, primaryFault]),
      fault,
      stop: () => handle.terminate(),
    };
  });
  return new PsiWorkerPoolEngine(
    primary,
    (message) => primaryWorker.postMessage(message),
    helpers,
    progressTimeoutMs,
    maxSplitAnswerElements,
  );
}

/**
 * The {@link RunExchangeOptions.psiEngineFactory} of a web exchange. The
 * joiner, which creates the request, runs as many PSI workers as
 * {@link browserPsiShardCount} gives for `environment`. The starter, which
 * answers it, runs as many where neither party's set can pass
 * `starterPoolMaxElements` in a round, and one worker otherwise. Those sizes
 * hold for a partner that keeps to the terms, so the pool answers a request of
 * more elements than that on its primary alone. The starter runs one worker in
 * the count-only-permuted mode, whose answer no helper takes a part of
 * (docs/spec/SINGLE_PASS_CEILING.md, "The browser runs its masking
 * across a pool of PSI workers").
 */
export function createPooledBrowserPsiEngineFactory(
  spawn: SpawnPsiCryptoWorker,
  environment: BrowserPsiShardEnvironment,
  starterPoolMaxElements = BROWSER_PSI_STARTER_POOL_MAX_ELEMENTS,
): BrowserPsiEngineFactory {
  const singleWorker = createBrowserPsiEngineFactory(spawn);
  const shardCount = browserPsiShardCount(environment);
  if (shardCount === 1) return singleWorker;
  const poolsTheAnswer = (
    mode: PsiEngineMode,
    { local, partner }: PsiRoundSizes,
  ): boolean =>
    mode === "identifier-revealing" &&
    Math.max(local, partner) <= starterPoolMaxElements;
  return (role, id, mode, roundSizes) =>
    role === "starter" && !poolsTheAnswer(mode, roundSizes)
      ? singleWorker(role, id, mode)
      : startPsiWorkerPool(
          spawn,
          role,
          id,
          mode,
          shardCount,
          PSI_PROGRESS_TIMEOUT_MS,
          starterPoolMaxElements,
        );
}

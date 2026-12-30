import { PSI_PROGRESS_TIMEOUT_MS } from "@alcove/psi/psiProgressTimeout";
import { WorkerPsiEngine } from "@alcove/psi/psiWorkerEngine";

import { attachWorkerFailure, errorFromWorkerEvent } from "./workerEventError";

import type { PsiEngine, PsiEngineMode } from "@alcove/psi/psiEngine";
import type {
  PsiWorkerHandle,
  PsiWorkerInit,
  PsiWorkerRequest,
  PsiWorkerResponse,
} from "@alcove/psi/psiWorkerEngine";
import type { WorkerFailureEvents } from "./workerEventError";

/**
 * The browser spawn adapter for the PSI worker boundary: it wires a Web
 * Worker into @alcove/psi's {@link WorkerPsiEngine}, so a PSI round's masking runs off
 * the main thread and the tab stays responsive, as the CLI's `worker_threads`
 * offload does. {@link psiCrypto.worker} is the worker entry. Only bytes, value
 * lists and index lists cross the boundary; the secret key is generated inside
 * a worker and never posted to this thread (./psiCryptoWorkerProgram.ts).
 *
 * Node-loadable, never referencing the real `Worker` constructor (that is in
 * {@link ./psiCryptoWorkerClient}), so the dispatch is unit-testable with a fake
 * worker.
 */

/**
 * The page's message handing a worker the ports its key goes out on (a
 * primary, one per helper) or comes in on (a helper, exactly one). Both ends
 * of each channel are transferred, so the page holds neither. A primary takes
 * only the first such message, and only if it comes before any request with a
 * port for each helper its seed names; it sends a refusal down the ports of
 * any other.
 */
export interface PsiKeyPortsMessage {
  readonly kind: "key-ports";
  readonly ports: ReadonlyArray<MessagePort>;
}

/**
 * The page's word to a pool's primary, posted once before its first request
 * creation or request processing: whether every helper set up. If so, the
 * primary splits those two operations across its helpers over the key's
 * channels, timing each by `progressTimeoutMs`, and merges their parts, but
 * answers a request of more than `maxSplitAnswerElements` alone; if not, it
 * runs them alone and closes the channels.
 */
export interface PsiShardSplitMessage {
  readonly kind: "shard-split";
  readonly split: boolean;
  readonly progressTimeoutMs: number;
  /** Left out, a request of any size is split. */
  readonly maxSplitAnswerElements?: number;
}

/** A helper's report that it built its engine from the primary's key, or failed to. */
export interface PsiHelperSetupReport {
  readonly kind: "helper-setup";
  readonly ready: boolean;
}

/** The slice of the dedicated-`Worker` API the host side drives; a unit test
 * supplies a fake. */
export interface PsiCryptoWorker extends WorkerFailureEvents {
  postMessage: (
    message: PsiWorkerRequest | PsiKeyPortsMessage | PsiShardSplitMessage,
    transfer?: Array<Transferable>,
  ) => void;
  onmessage:
    | ((event: { data: PsiWorkerResponse | PsiHelperSetupReport }) => void)
    | null;
  terminate: () => void;
}

/**
 * A PSI worker's seed: the engine's role, id and mode, and whether it is the
 * primary, which generates the key and sends a copy to each of its `helpers`,
 * or a helper, which builds its engine only from the key the primary sends it.
 * A primary seeded with no helpers sends its key to no port.
 */
export type PsiCryptoWorkerSeed = PsiWorkerInit &
  (
    | { readonly shard: "primary"; readonly helpers: number }
    | { readonly shard: "helper" }
  );

/** Spawns a fresh PSI-crypto worker seeded with `init` through the Worker's
 * `name` (see {@link encodePsiWorkerInit}); the browser default is
 * {@link ./psiCryptoWorkerClient}. */
export type SpawnPsiCryptoWorker = (
  init: PsiCryptoWorkerSeed,
) => PsiCryptoWorker;

/**
 * Encode the worker's role/id seed for the Web Worker's `name`, the browser
 * analogue of the CLI worker's `workerData`: it is readable as `self.name`
 * before the first message, so the message channel sends only crypto requests.
 * {@link decodePsiWorkerInit} is the worker's side.
 */
export function encodePsiWorkerInit(init: PsiCryptoWorkerSeed): string {
  return JSON.stringify(init);
}

/** Decode the role/id seed the worker reads from `self.name`. */
export function decodePsiWorkerInit(name: string): PsiCryptoWorkerSeed {
  // eslint-disable-next-line no-restricted-properties -- decodes the seed encodePsiWorkerInit serialized into this worker's own name
  return JSON.parse(name) as PsiCryptoWorkerSeed;
}

/**
 * The worker-side request router for {@link ./psiCrypto.worker}: buffers
 * requests until the asynchronously loaded dispatcher is ready, then drains them
 * in order. If the dispatcher fails to load, every buffered and later request is
 * answered through `failRequest`, so the host's pending call fails rather than
 * hanging. Kept here, outside the browser-only entry, so the load-failure path
 * is unit-testable.
 */
export function createBufferingRequestRouter(
  startDispatcher: () => Promise<(request: PsiWorkerRequest) => void>,
  failRequest: (id: number, error: string) => void,
): (request: PsiWorkerRequest) => void {
  let dispatch: ((request: PsiWorkerRequest) => void) | undefined;
  const buffered: Array<PsiWorkerRequest> = [];
  let loadFailure: string | undefined;
  void startDispatcher().then(
    (ready) => {
      for (const request of buffered) ready(request);
      buffered.length = 0;
      dispatch = ready;
    },
    (error: unknown) => {
      loadFailure = error instanceof Error ? error.message : String(error);
      for (const request of buffered) failRequest(request.id, loadFailure);
      buffered.length = 0;
    },
  );
  return (request: PsiWorkerRequest) => {
    if (loadFailure !== undefined) {
      failRequest(request.id, loadFailure);
      return;
    }
    if (dispatch) dispatch(request);
    else buffered.push(request);
  };
}

/**
 * Wrap a Web Worker as the {@link PsiWorkerHandle} a {@link WorkerPsiEngine}
 * drives; the browser counterpart of the CLI's `createWorkerThreadHandle`, and
 * the one definition of the host-side event wiring for production and tests.
 * A Web Worker's `terminate()` fires no event, so no teardown guard is needed.
 * Both failure events go to `onError` ({@link attachWorkerFailure}).
 * A helper's setup report goes to `onSetup`, as does a fault, which counts
 * as a failed setup if it comes first. A primary posts no report, so its
 * `onSetup` is called only on a fault.
 */
export function createPsiCryptoWorkerHandle(
  worker: PsiCryptoWorker,
  onSetup?: (ready: boolean) => void,
): PsiWorkerHandle {
  const fail =
    (onError: (error: Error) => void) =>
    (event: unknown): void => {
      onSetup?.(false);
      onError(errorFromWorkerEvent(event, "PSI crypto worker failed"));
    };
  return {
    postMessage: (request, transfer = []) =>
      worker.postMessage(request, [...transfer]),
    setHandlers: ({ onMessage, onError }) => {
      worker.onmessage = (event) => {
        const message = event.data;
        if ("kind" in message) onSetup?.(message.ready);
        else onMessage(message);
      };
      attachWorkerFailure(worker, fail(onError));
    },
    terminate: () => worker.terminate(),
  };
}

/** The most values each party's set may hold in one round of the exchange. */
export interface PsiRoundSizes {
  readonly local: number;
  readonly partner: number;
}

/** The engine factory @alcove/exchange's `runExchange` takes as `psiEngineFactory`. */
export type BrowserPsiEngineFactory = (
  role: "starter" | "joiner",
  id: string,
  mode: PsiEngineMode,
  roundSizes: PsiRoundSizes,
) => PsiEngine;

/** A {@link BrowserPsiEngineFactory} that runs one worker at every set size. */
export type SingleWorkerPsiEngineFactory = (
  role: "starter" | "joiner",
  id: string,
  mode: PsiEngineMode,
) => PsiEngine;

/**
 * Build the {@link RunExchangeOptions.psiEngineFactory} for a run on one PSI
 * worker: spawn a primary seeded with the resolved role and id and no
 * helpers, so its key leaves it by no message, and return a
 * {@link WorkerPsiEngine} bound to it. `runExchange` disposes the engine on
 * every exchange-end path, and {@link WorkerPsiEngine.dispose} terminates the
 * worker. A worker silent for {@link PSI_PROGRESS_TIMEOUT_MS} fails the run.
 * ./psiWorkerPool.ts runs one engine across several workers.
 */
export function createBrowserPsiEngineFactory(
  spawn: SpawnPsiCryptoWorker,
): SingleWorkerPsiEngineFactory {
  return (role, id, mode) =>
    new WorkerPsiEngine(
      createPsiCryptoWorkerHandle(
        spawn({ role, id, mode, shard: "primary", helpers: 0 }),
      ),
      { progressTimeoutMs: PSI_PROGRESS_TIMEOUT_MS },
    );
}

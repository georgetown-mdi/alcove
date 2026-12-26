import { createPooledBrowserPsiEngineFactory } from "./psiWorkerPool";
import { encodePsiWorkerInit } from "./psiCryptoController";

import type {
  BrowserPsiEngineFactory,
  PsiCryptoWorker,
  SpawnPsiCryptoWorker,
} from "./psiCryptoController";

/**
 * Spawn the real PSI-crypto worker. Isolated in its own module so the
 * `new Worker(new URL(...))` Vite resolves and bundles at build time is pulled in
 * only where a worker is spawned (imported from {@link ./exchangeLifecycle} in the
 * browser) and never evaluated under Node -- which {@link ./psiCryptoController}'s
 * unit tests import.
 *
 * The role/id seed is passed in the Worker's `name` (the browser analogue of the
 * CLI worker's `workerData`; see {@link encodePsiWorkerInit}), so it is available
 * synchronously at worker startup and the worker's message channel then handles
 * only crypto requests. `{ type: "module" }` lets the worker use ESM imports
 * (`@alcove/core`, the WASM worker build). The real `Worker` is structurally wider
 * than the narrow interface the host drives, so adapt it.
 */
export const defaultSpawnPsiCryptoWorker: SpawnPsiCryptoWorker = (init) =>
  new Worker(new URL("./psiCrypto.worker.ts", import.meta.url), {
    type: "module",
    name: encodePsiWorkerInit(init),
  }) as unknown as PsiCryptoWorker;

/**
 * The PSI engine factory a web exchange runs, over the real worker: the worker
 * pool this browser's platform and core count give (./psiShardPolicy.ts), and
 * one worker for a starter in the count-only-permuted mode or whose round is
 * too large to answer on it.
 */
export function browserPsiEngineFactory(): BrowserPsiEngineFactory {
  return createPooledBrowserPsiEngineFactory(
    defaultSpawnPsiCryptoWorker,
    navigator,
  );
}

import type { PackedEngine } from "@openmined/psi.js/packed";

import {
  InternalConsistencyError,
  isPsiLibraryFailure,
  markPsiLibraryFailure,
  PartnerProtocolRefusalError,
  ProtocolRefusalError,
  ShardStalledError,
} from "@alcove/errors/errors";
import {
  InProcessPsiEngine,
  type InProcessPsiEngineOptions,
  type PsiEngine,
  type PsiEngineMode,
  type PsiFrameHandOff,
  type PsiProcessedElementsReporter,
} from "./psiEngine.ts";
import { shardStalledError } from "./shardedPsiEngine.ts";
import { PackedRoundValues, packValues } from "./internal/packedValues.ts";
import type { PackedValues, RoundValues } from "./internal/packedValues.ts";
import type { PSIParticipant } from "./participant.ts";
import type { OlderVersionSide } from "@alcove/errors/errors";

// The runtime-agnostic PSI worker boundary. It moves the
// blocking elliptic-curve masking off the thread that owns the network transport
// and the event loop, so a long masking call no longer starves keepalives, timers,
// or (in the browser) the UI. The host side ({@link WorkerPsiEngine}) is a
// {@link PsiEngine} that turns each crypto call into a request/response round trip
// with a worker; the worker side ({@link servePsiWorker}) runs an
// {@link InProcessPsiEngine} and answers those requests. Both are agnostic to the
// worker technology -- the CLI wires a `worker_threads` Worker and the browser a
// Web Worker behind the same {@link PsiWorkerHandle}. Everything that crosses the
// boundary is raw bytes, value lists, index lists, or a count (never a live library
// handle and never the secret key, which is generated inside a worker and reaches
// only the shard helpers that worker hands it to), so the same message protocol
// serves both structured-clone transports.

// The role an engine is built for. Named through the participant config field
// that holds it rather than through the Config interface itself, which the
// package entry does not re-export: a declaration naming Config leaves the built
// index.d.ts referencing a type a consumer cannot import.
type PsiWorkerRole = PSIParticipant["config"]["role"];

/**
 * Seed the worker with once, before any request: the role, id, and mode an engine
 * needs.
 */
export interface PsiWorkerInit {
  role: PsiWorkerRole;
  id: string;
  /**
   * The disclosure the worker's engine is built for. It seeds the key the worker
   * generates, so it is fixed for the worker's life exactly as it is for an
   * in-process engine's -- and stated rather than defaulted, so a spawn site that
   * omits it cannot run a revealing round under count-only terms.
   */
  mode: PsiEngineMode;
}

/**
 * A host -> worker request body, one variant per {@link PsiEngine} method. The
 * enclosing {@link PsiWorkerRequest} adds the correlation id.
 */
type PsiWorkerRequestBody =
  | { method: "createServerSetup"; values: PackedValues }
  | {
      method: "processClientRequest";
      requestBytes: Uint8Array;
      declaredElements?: number;
      width?: number;
    }
  | {
      method: "createClientRequest";
      values: PackedValues;
      width?: number;
    }
  | { method: "receiveServerSetup"; setupBytes: Uint8Array }
  | { method: "receiveServerSetupPiece"; piece: Uint8Array }
  | { method: "completeServerSetup" }
  | { method: "discardServerSetup" }
  | { method: "computeAssociationTable"; responseBytes: Uint8Array }
  | {
      method: "createPermutedSetup";
      values: PackedValues;
      width?: number;
    }
  | { method: "receiveIndexTable"; indexTable: Int32Array; width?: number }
  | { method: "matchPermutedRound"; responseBytes: Uint8Array }
  | { method: "finishPermutedCount" };

/** A host -> worker request: a {@link PsiWorkerRequestBody} tagged with an id. */
export interface PsiWorkerRequest {
  id: number;
  body: PsiWorkerRequestBody;
  /**
   * Shared memory the host sets nonzero to stop the operation at its next
   * chunk boundary. Absent where the runtime has no `SharedArrayBuffer`; the
   * operation then runs to its end.
   */
  stopFlag?: Int32Array;
}

/** The failure a PSI operation stopped by {@link PsiEngine.stopInFlight} rejects with. */
export class PsiOperationStoppedError extends Error {
  constructor() {
    super("PSI operation stopped before it finished");
    this.name = "PsiOperationStoppedError";
  }
}

/**
 * A worker -> host reply, correlated to a request by its id. The variant with
 * neither `ok` nor `error` is a mid-operation progress tick: two integers and
 * nothing else, posted while the request it names is still running, so no
 * element, value, or index reaches the host ahead of the operation's result.
 */
export type PsiWorkerResponse =
  | { id: number; ok: true; result: unknown }
  | { id: number; processed: number }
  | {
      id: number;
      ok: false;
      error: string;
      /**
       * Whether this failure is the PSI library's refusal of the partner's
       * data. Only the message crosses the boundary, so the host cannot read
       * that off the error it rebuilds; stated here instead, it lets the
       * rebuilt error keep the tag the PSI frame boundary reads (see
       * `markPsiLibraryFailure`, `errors.ts`).
       */
      libraryFailure?: boolean;
      /** Which refusal the failure is, rebuilt as that error: a
       * {@link ProtocolRefusalError}, or a {@link PartnerProtocolRefusalError}
       * with its {@link PartnerProtocolRefusalError.olderVersion}. */
      refusal?: WorkerRefusal;
      stopped?: boolean;
      /** Whether the failure is a {@link ShardStalledError}, rebuilt as one. */
      shardStalled?: boolean;
    };

/**
 * The narrow, runtime-agnostic view {@link WorkerPsiEngine} needs of a spawned
 * worker: post a request, register the reply / error listeners, and terminate.
 * The CLI implements it over a `worker_threads` Worker, the browser over a Web
 * Worker; a test implements it in-process. Kept minimal by design so the two
 * worker APIs (`postMessage` + `on("message")` vs `postMessage` + `onmessage`)
 * collapse to one shape here and nothing above forks on runtime.
 *
 * `terminate` may defer the stop until the request in flight replies
 * (docs/spec/THIRD_PARTY_CODE.md, "Terminating a worker during a masking call").
 *
 * `onError` reports the worker's own death -- an exit code, an uncaught worker
 * error, a reply that failed structured-clone delivery. Its message becomes the
 * top line the operator is shown, so an implementation composes it from fixed
 * literals and local values only, never from a value the partner chose. It takes
 * an `Error` rather than `unknown`, so a received string or object cannot be
 * handed over as a fault and stand as that top line on its own.
 */
export interface PsiWorkerHandle {
  /**
   * Posts `request`, moving each buffer in `transfer` to the worker rather
   * than copying it. A handle that moves none copies them, as structured
   * clone does. Where it throws, no reply to `request` follows.
   */
  postMessage(
    request: PsiWorkerRequest,
    transfer?: ReadonlyArray<ArrayBuffer>,
  ): void;
  setHandlers(handlers: {
    onMessage: (response: PsiWorkerResponse) => void;
    onError: (error: Error) => void;
  }): void;
  terminate(): void;
}

const DISPOSED_MESSAGE = "PSI worker engine is disposed";

// A silent worker is failed after this many equal checks in a row, not on one
// timer: a computer that sleeps suspends the worker too, and on waking uses
// up one check rather than the whole timeout.
const PROGRESS_CHECKS = 10;

/** Settings for a {@link WorkerPsiEngine}. */
export interface WorkerPsiEngineOptions {
  /**
   * How long a call may go without a processed-count tick or its reply before
   * the engine fails with a {@link ShardStalledError}, in milliseconds. Left
   * out, a call is waited for however long it runs.
   */
  readonly progressTimeoutMs?: number;
}

// The buffer to move with `bytes` where the caller gave it up; a shared
// buffer cannot move, so it is copied.
function transferList(
  bytes: Uint8Array,
  handOff: PsiFrameHandOff | undefined,
): ReadonlyArray<ArrayBuffer> | undefined {
  return handOff?.transfer === true && bytes.buffer instanceof ArrayBuffer
    ? [bytes.buffer]
    : undefined;
}

/**
 * A {@link PsiEngine} that runs the crypto in a worker reached through `handle`.
 *
 * Requests are correlated by a monotonically increasing id. The PSI exchange is
 * strictly lockstep -- each round awaits the partner's reply before the next crypto
 * call -- so at most one request is ever in flight; the id map exists to route the
 * reply and to fail every outstanding call at once on worker death or
 * {@link dispose}. That invariant is enforced, not merely assumed: {@link call}
 * rejects a second request while one is still in flight rather than letting two
 * replies race the id map. A worker crash / early exit is reported through
 * `onError` as a terminal rejection rather than a hang, and marks the engine
 * terminal so every later call fails fast with the crash cause instead of
 * posting to a dead worker; {@link dispose} rejects anything pending and
 * terminates the worker so a ref'd worker handle can never hold the process
 * open at teardown. A worker silent past
 * {@link WorkerPsiEngineOptions.progressTimeoutMs} is terminal the same way.
 */
export class WorkerPsiEngine implements PsiEngine {
  private readonly handle: PsiWorkerHandle;
  private nextId = 0;
  private readonly pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: unknown) => void }
  >();
  private disposed = false;
  private terminalError: Error | undefined;
  private onProcessed: PsiProcessedElementsReporter | undefined;
  private readonly progressTimeoutMs: number | undefined;
  private progressCheck: ReturnType<typeof setTimeout> | undefined;
  private readonly stopFlag: Int32Array | undefined =
    typeof SharedArrayBuffer === "function"
      ? new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT))
      : undefined;

  constructor(handle: PsiWorkerHandle, options: WorkerPsiEngineOptions = {}) {
    this.handle = handle;
    this.progressTimeoutMs = options.progressTimeoutMs;
    handle.setHandlers({
      onMessage: (response) => this.onResponse(response),
      onError: (error) => this.failAll(error),
    });
  }

  observeProcessedElements(report: PsiProcessedElementsReporter): void {
    this.onProcessed = report;
  }

  /** Whether the worker was silent past the progress timeout. */
  get stalled(): boolean {
    return this.terminalError instanceof ShardStalledError;
  }

  private watchProgress(): void {
    this.stopWatchingProgress();
    const timeoutMs = this.progressTimeoutMs;
    if (timeoutMs === undefined) return;
    let silentChecks = 0;
    const check = (): void => {
      silentChecks += 1;
      if (silentChecks === PROGRESS_CHECKS)
        this.failAll(shardStalledError(timeoutMs));
      else this.progressCheck = setTimeout(check, timeoutMs / PROGRESS_CHECKS);
    };
    this.progressCheck = setTimeout(check, timeoutMs / PROGRESS_CHECKS);
  }

  private stopWatchingProgress(): void {
    clearTimeout(this.progressCheck);
    this.progressCheck = undefined;
  }

  private onResponse(response: PsiWorkerResponse): void {
    const entry = this.pending.get(response.id);
    // A reply with no pending entry (a late reply after dispose, or a duplicate)
    // is ignored: dispose already rejected it, so there is nothing to settle.
    if (entry === undefined) return;
    // A progress tick leaves the call outstanding: it reports how far the
    // operation has got, not that it settled.
    if (!("ok" in response)) {
      this.watchProgress();
      this.onProcessed?.(response.processed);
      return;
    }
    this.pending.delete(response.id);
    this.stopWatchingProgress();
    if (response.ok) entry.resolve(response.result);
    else entry.reject(rebuildWorkerFailure(response));
  }

  // Both call sites hand over an Error -- the handle's onError is typed for one
  // -- so the coercion is a safety check for a JavaScript caller that ignores
  // the type. It keeps the original as `cause` rather than letting String()
  // stand alone, which reduces most non-Error values to "[object Object]".
  private failAll(error: unknown): void {
    const err =
      error instanceof Error
        ? error
        : new Error(String(error), { cause: error });
    this.terminalError ??= err;
    this.stopWatchingProgress();
    for (const entry of this.pending.values()) entry.reject(err);
    this.pending.clear();
  }

  private call<T>(
    body: PsiWorkerRequestBody,
    transfer?: ReadonlyArray<ArrayBuffer>,
  ): Promise<T> {
    if (this.disposed)
      return Promise.reject(new InternalConsistencyError(DISPOSED_MESSAGE));
    // A worker crash left the engine terminal: fail fast with the crash cause
    // rather than posting to a dead worker and hanging.
    if (this.terminalError) return Promise.reject(this.terminalError);
    // Enforce the strictly-lockstep invariant instead of only asserting it in the
    // class doc: a second request while one is still in flight is a caller bug, so
    // reject it rather than letting two replies race the single id map.
    if (this.pending.size > 0)
      return Promise.reject(
        new InternalConsistencyError(
          "PSI worker engine received a concurrent request; the exchange must be strictly lockstep",
        ),
      );
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
      });
      try {
        this.handle.postMessage(
          { id, body, stopFlag: this.stopFlag },
          transfer,
        );
      } catch (error) {
        // Left pending, the request would refuse every later one as concurrent.
        this.pending.delete(id);
        reject(error);
        return;
      }
      // A handle that answers within the post has left nothing to watch.
      if (this.pending.has(id)) this.watchProgress();
    });
  }

  // The caller keeps `values`: the buffers that move are packed for the call.
  // Async, so a failure to pack is a rejection, as a failed call is.
  private async callWithValues<T>(
    values: RoundValues,
    body: (packed: PackedValues) => PsiWorkerRequestBody,
  ): Promise<T> {
    const packed = packValues(values);
    return this.call(body(packed), [packed.bytes.buffer, packed.starts.buffer]);
  }

  createServerSetup(
    values: RoundValues,
  ): Promise<{ setup: Uint8Array; permutation: Array<number> }> {
    return this.callWithValues(values, (packed) => ({
      method: "createServerSetup",
      values: packed,
    }));
  }

  processClientRequest(
    requestBytes: Uint8Array,
    declaredElements?: number,
    width?: number,
    handOff?: PsiFrameHandOff,
  ): Promise<Uint8Array> {
    return this.call(
      {
        method: "processClientRequest",
        requestBytes,
        declaredElements,
        width,
      },
      transferList(requestBytes, handOff),
    );
  }

  createClientRequest(
    values: RoundValues,
    width?: number,
  ): Promise<Uint8Array> {
    return this.callWithValues(values, (packed) => ({
      method: "createClientRequest",
      values: packed,
      width,
    }));
  }

  receiveServerSetup(setupBytes: Uint8Array): Promise<void> {
    return this.call({ method: "receiveServerSetup", setupBytes });
  }

  receiveServerSetupPiece(
    piece: Uint8Array,
    handOff?: PsiFrameHandOff,
  ): Promise<void> {
    return this.call(
      { method: "receiveServerSetupPiece", piece },
      transferList(piece, handOff),
    );
  }

  completeServerSetup(): Promise<void> {
    return this.call({ method: "completeServerSetup" });
  }

  discardServerSetup(): Promise<void> {
    return this.call({ method: "discardServerSetup" });
  }

  computeAssociationTable(
    responseBytes: Uint8Array,
    handOff?: PsiFrameHandOff,
  ): Promise<[Array<number>, Array<number>]> {
    return this.call(
      { method: "computeAssociationTable", responseBytes },
      transferList(responseBytes, handOff),
    );
  }

  createPermutedSetup(
    values: RoundValues,
    width?: number,
  ): Promise<{ setup: Uint8Array; indexTable: Int32Array }> {
    return this.callWithValues(values, (packed) => ({
      method: "createPermutedSetup",
      values: packed,
      width,
    }));
  }

  receiveIndexTable(indexTable: Int32Array, width?: number): Promise<void> {
    return this.call({ method: "receiveIndexTable", indexTable, width });
  }

  matchPermutedRound(responseBytes: Uint8Array): Promise<void> {
    return this.call({ method: "matchPermutedRound", responseBytes });
  }

  finishPermutedCount(): Promise<number> {
    return this.call({ method: "finishPermutedCount" });
  }

  stopInFlight(): boolean {
    if (this.pending.size === 0 || this.stopFlag === undefined) return false;
    // Never cleared: a stop ends the engine's use, so a request posted after
    // it, racing the stopped one's reply, stops too.
    Atomics.store(this.stopFlag, 0, 1);
    return true;
  }

  /** Stop the operation in flight, fail every pending call, and terminate the worker. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopInFlight();
    this.failAll(new Error(DISPOSED_MESSAGE));
    this.handle.terminate();
  }
}

/**
 * Posts a reply to the host, moving each buffer in `transfer` rather than
 * copying it. One that moves none copies them, as structured clone does.
 */
export type PsiWorkerPost = (
  response: PsiWorkerResponse,
  transfer: ReadonlyArray<ArrayBuffer>,
) => void;

/**
 * The worker-side dispatcher: builds an {@link InProcessPsiEngine} from `library`
 * in `init`'s mode (so the secret key -- and with it the round's disclosure -- is
 * generated inside the worker, unless `options` gives it) and returns a handler that
 * answers each {@link PsiWorkerRequest} by calling the matching
 * engine method and posting the result -- or the error message -- back through
 * `post`. An operation over a set large enough to split also posts a
 * processed-count tick between chunks, which reaches the host while the
 * worker's thread is still inside the crypto, and a count-only round's search
 * repeats the last one while it runs. The worker's thread runs the
 * blocking crypto; the host's stays responsive. The CLI / browser worker entry
 * point loads the appropriate backend, calls this once, and routes its message
 * events into the returned handler.
 */
export function servePsiWorker(
  library: PackedEngine,
  init: PsiWorkerInit,
  post: PsiWorkerPost,
  /** The engine's settings. */
  options: InProcessPsiEngineOptions = {},
): (request: PsiWorkerRequest) => void {
  return servePsiEngine(
    new InProcessPsiEngine(library, init.role, init.id, init.mode, options),
    post,
  );
}

/**
 * The dispatcher {@link servePsiWorker} returns, over an engine the worker
 * entry point built itself: one whose key it hands to shard helpers, a
 * helper built from that key, or a {@link ./shardedPsiEngine.ShardedPsiEngine}
 * over the first and its helpers. The engine must not be shared with another
 * caller.
 */
export function servePsiEngine(
  engine: PsiEngine,
  post: PsiWorkerPost,
): (request: PsiWorkerRequest) => void {
  const run = (body: PsiWorkerRequestBody): Promise<unknown> => {
    switch (body.method) {
      case "createServerSetup":
        return engine.createServerSetup(new PackedRoundValues(body.values));
      case "processClientRequest":
        return engine.processClientRequest(
          body.requestBytes,
          body.declaredElements,
          body.width,
        );
      case "createClientRequest":
        return engine.createClientRequest(
          new PackedRoundValues(body.values),
          body.width,
        );
      case "receiveServerSetup":
        return engine.receiveServerSetup(body.setupBytes);
      case "receiveServerSetupPiece":
        return engine.receiveServerSetupPiece(body.piece);
      case "completeServerSetup":
        return engine.completeServerSetup();
      case "discardServerSetup":
        return engine.discardServerSetup();
      case "computeAssociationTable":
        return engine.computeAssociationTable(body.responseBytes);
      case "createPermutedSetup":
        return engine.createPermutedSetup(
          new PackedRoundValues(body.values),
          body.width,
        );
      case "receiveIndexTable":
        return engine.receiveIndexTable(body.indexTable, body.width);
      case "matchPermutedRound":
        return engine.matchPermutedRound(body.responseBytes);
      case "finishPermutedCount":
        return engine.finishPermutedCount();
    }
  };
  return (request: PsiWorkerRequest): void => {
    // Bind the engine's processed-count sink to the request now starting, so a
    // tick carries the id of the call it belongs to. The worker's thread is
    // inside the crypto when it posts, which is exactly when the host, whose
    // own thread is free, needs it.
    // A stop is raised from inside the engine's chunk loop or its search,
    // where this sink is called, so it unwinds the operation the same way a
    // failure does.
    const stopFlag = request.stopFlag;
    engine.observeProcessedElements?.((processed) => {
      if (stopFlag !== undefined && Atomics.load(stopFlag, 0) !== 0)
        throw new PsiOperationStoppedError();
      post({ id: request.id, processed }, []);
    });
    // run() may throw synchronously (an engine role guard) or reject; either way it
    // becomes a `{ ok: false }` reply, never an unhandled rejection in the worker.
    void Promise.resolve()
      .then(() => run(request.body))
      .then(
        (result) => {
          post({ id: request.id, ok: true, result }, resultBuffers(result));
          // Relieves the per-element JS<->native marshalling churn this op left
          // on the worker's heap (the dominant term in the single-pass
          // receiver's peak, per frameSize.ts) -- the worker-side counterpart
          // to relieveTransientMemory (singlePassLink.ts), since that churn
          // no longer reaches the host. A no-op unless the worker was launched with
          // --expose-gc (the CLI does); called once per op here, never per
          // element.
          relievePsiWorkerMemory();
        },
        (error: unknown) =>
          post(
            {
              id: request.id,
              ok: false,
              error: error instanceof Error ? error.message : String(error),
              libraryFailure: isPsiLibraryFailure(error),
              ...refusalOf(error),
              stopped: error instanceof PsiOperationStoppedError,
              shardStalled: error instanceof ShardStalledError,
            },
            [],
          ),
      );
  };
}

// The buffers of an operation's result that move to the host. An array that is
// a view of part of a buffer is copied, since moving it would take the rest of
// the buffer from whatever holds it.
function resultBuffers(result: unknown): Array<ArrayBuffer> {
  const parts: Array<unknown> =
    typeof result !== "object" || result === null || ArrayBuffer.isView(result)
      ? [result]
      : Object.values(result);
  return parts.flatMap((part) =>
    ArrayBuffer.isView(part) &&
    part.buffer instanceof ArrayBuffer &&
    part.byteLength === part.buffer.byteLength
      ? [part.buffer]
      : [],
  );
}

type WorkerRefusal =
  | { kind: "protocol" }
  | { kind: "partner-protocol"; olderVersion: OlderVersionSide | undefined };

function refusalOf(error: unknown): { refusal?: WorkerRefusal } {
  if (error instanceof PartnerProtocolRefusalError)
    return {
      refusal: { kind: "partner-protocol", olderVersion: error.olderVersion },
    };
  if (error instanceof ProtocolRefusalError)
    return { refusal: { kind: "protocol" } };
  return {};
}

// Rebuilds a failed reply into the error the host raises. Only the message
// crosses the boundary, so a library failure is re-tagged here from the
// reply's own flag, and a stop, a stalled split or a protocol refusal is
// rebuilt as the one it was.
function rebuildWorkerFailure(response: {
  error: string;
  libraryFailure?: boolean;
  refusal?: WorkerRefusal;
  stopped?: boolean;
  shardStalled?: boolean;
}): Error {
  if (response.stopped === true) return new PsiOperationStoppedError();
  if (response.shardStalled === true)
    return new ShardStalledError(response.error);
  if (response.refusal?.kind === "partner-protocol")
    return new PartnerProtocolRefusalError(response.error, {
      olderVersion: response.refusal.olderVersion,
    });
  if (response.refusal?.kind === "protocol")
    return new ProtocolRefusalError(response.error);
  const failure = new Error(response.error);
  if (response.libraryFailure === true) markPsiLibraryFailure(failure);
  return failure;
}

// Worker-side sibling of relieveTransientMemory (singlePassLink.ts): force a
// collection of the transient marshalling garbage a completed crypto op leaves on the worker heap. A
// no-op unless the runtime exposes a global gc (the CLI launches its PSI worker with
// --expose-gc; a browser Web Worker never exposes gc, exactly as the browser main
// thread does not today).
function relievePsiWorkerMemory(): void {
  (globalThis as typeof globalThis & { gc?: () => void }).gc?.();
}

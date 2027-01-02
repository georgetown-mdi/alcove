import type {
  PackedBytes,
  PackedEngine,
  PackedEngineError,
  PackedIndices,
  PackedKey,
  PackedMatch,
  PackedStatusCode,
  PackedSuites,
} from "@openmined/psi.js/packed";

import {
  PSI_ELEMENT_BYTES,
  psiSetElementCount,
} from "@alcove/connection/psiElementScan";
import {
  InternalConsistencyError,
  isPsiLibraryFailure,
  markPsiLibraryFailure,
  PartnerProtocolRefusalError,
} from "@alcove/errors/errors";
import { DistinctValues } from "@alcove/large-collections/distinctValues";
import {
  assertIndexTableNamesEachPseudonym,
  assertResponseElementsDistinct,
  atWidth,
  drawBlockOrders,
  HeldPermutation,
  PermutedCountReplay,
} from "./internal/countOnlyPermutation.ts";
import { chunkRangesOfSize, psiChunkRanges } from "./internal/psiChunks.ts";
import { packValues } from "./internal/packedValues.ts";

import type { RoundValues } from "./internal/packedValues.ts";
import type { PsiChunkRange } from "./internal/psiChunks.ts";
import type { Config } from "./internal/psiConfig.ts";

export type { PackedEngine };

/**
 * The vendored engine's identifier for {@link PSI_MASKING_SUITE}. The engine
 * bundles export its suite table as a type only, so the literal is held to
 * that type here.
 */
export const PSI_ENGINE_SUITE: (typeof PackedSuites)["P384"]["id"] = 0;

// The engine's status codes, held to the engine's type as above.
const ENGINE_STATUS: typeof PackedStatusCode = {
  INVALID_ARGUMENT: 3,
  RESOURCE_EXHAUSTED: 8,
  FAILED_PRECONDITION: 9,
  INTERNAL: 13,
};

// The partner's setup until it completes; `bytes` counts the bytes received.
interface SetupInProgress {
  readonly match: PackedMatch;
  bytes: number;
}

// The setup refusals the engine names by its status text, each raised as a
// protocol error. psiEngineStreamedMatch.test.ts pins them on every backend,
// so a re-vendored engine whose text differs fails there.
const ENGINE_SETUP_NOT_ASCENDING = /: the setup is not strictly ascending$/;
const ENGINE_SETUP_PARTIAL_POINT =
  /^the setup ends \d+ bytes into a \d+-byte point$/;

/**
 * The protocol refusal of a partner's setup whose elements are not strictly
 * ascending by bytes. The message holds no partner bytes.
 */
export function setupNotStrictlyAscendingError(
  id: string,
): PartnerProtocolRefusalError {
  return new PartnerProtocolRefusalError(
    `${id} protocol error: PSI server setup is not in strictly ascending element order`,
  );
}

/** The protocol refusal of a partner's setup that ends inside an element. */
export function setupNotWholePointsError(
  id: string,
): PartnerProtocolRefusalError {
  return new PartnerProtocolRefusalError(
    `${id} protocol error: PSI server setup is not a whole number of elements`,
  );
}

/**
 * Which disclosure a {@link PsiEngine} is built for.
 *
 * - `identifier-revealing` -- the `psi` construction: the round resolves to
 *   matched positions and an association table.
 * - `count-only-permuted` -- the psi-c construction over every agreed key
 *   (docs/spec/PSI_C.md, PSI-C): the sender reordering every response under
 *   one permutation it holds for the exchange and sending an index table of
 *   pseudonyms with every setup, and the receiver keeping every round's pairs
 *   and returning only the count.
 *
 * The mode is fixed when the engine is constructed, never chosen per call:
 * it fixes which operations the engine answers. The agreed terms fix the
 * mode for both parties; no PSI set states it.
 */
export type PsiEngineMode = "identifier-revealing" | "count-only-permuted";

/**
 * The mode an engine built with `mode` runs. TypeScript does not reach a JS
 * caller of the published package, which can pass a string outside
 * PsiEngineMode; any such value is refused rather than run as a hybrid of
 * two modes.
 *
 * @internal
 */
export function knownEngineMode(mode: PsiEngineMode): PsiEngineMode {
  if (mode === "identifier-revealing" || mode === "count-only-permuted")
    return mode;
  throw new InternalConsistencyError(
    "a PSI engine was asked for a mode that is neither identifier-revealing nor count-only-permuted",
  );
}

// Whether the engine raised `error`. The bundles export its class as a type
// only, so its name decides.
function isEngineError(error: unknown): error is PackedEngineError {
  return error instanceof Error && error.name === "PackedEngineError";
}

// `error`, tagged where it is the engine's refusal of a partner's data, which
// the frame boundary reports as the frame failing to decode
// (decodePsiBinaryFrame, psiBinaryFrame.ts).
function taggedDataRefusal(error: unknown): unknown {
  return isEngineError(error) &&
    error.code === ENGINE_STATUS.INVALID_ARGUMENT &&
    !error.engineStopped
    ? markPsiLibraryFailure(error)
    : error;
}

// Runs a PSI library call over a partner's frame, tagging its refusal of the
// data.
function fromLibrary<T>(call: () => T): T {
  try {
    return call();
  } catch (error) {
    throw taggedDataRefusal(error);
  }
}

// Runs the whole of one public operation, its cleanup included: a stopped
// engine throws from free() and delete() too. An engine error that leaves it
// is a fault on this computer, raised as this party's own sentence, unless it
// is a tagged refusal or names a call this party made wrongly.
function engineOperation<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (
      !isEngineError(error) ||
      isPsiLibraryFailure(error) ||
      ((error.code === ENGINE_STATUS.FAILED_PRECONDITION ||
        error.code === ENGINE_STATUS.INVALID_ARGUMENT) &&
        !error.engineStopped)
    )
      throw error;
    throw new Error(
      `The encryption stopped on this computer, which may be out of memory (${error.message.replace(/\.$/, "")}). Close other programs, or use a computer with more memory, and run the exchange again.`,
      { cause: error },
    );
  }
}

// Runs `use` over an engine buffer of `length` bytes, freeing it however
// `use` ends. A view of the buffer is valid only until the engine's next
// allocation, so `use` takes each view where it reads or writes.
function withBytes<T>(
  library: PackedEngine,
  length: number,
  use: (bytes: PackedBytes) => T,
): T {
  const bytes = library.allocateBytes(length);
  try {
    return use(bytes);
  } finally {
    bytes.free();
  }
}

// As withBytes, over an engine buffer of `length` 32-bit indices.
function withIndices<T>(
  library: PackedEngine,
  length: number,
  use: (indices: PackedIndices) => T,
): T {
  const indices = library.allocateIndices(length);
  try {
    return use(indices);
  } finally {
    indices.free();
  }
}

// An engine buffer holding a copy of `source`, which `use` is run over.
function withCopy<T>(
  library: PackedEngine,
  source: Uint8Array,
  use: (bytes: PackedBytes) => T,
): T {
  return withBytes(library, source.byteLength, (bytes) => {
    bytes.view().set(source);
    return use(bytes);
  });
}

/**
 * Takes the running count of elements the operation now in flight has finished
 * masking or matching. Reported between chunks and never after the last one,
 * so the figure is always short of the operation's own element count, which
 * its settle report states. A count and nothing else crosses this boundary: no
 * element, no value, no index.
 *
 * A match reports the response elements it has fed to the engine's streaming
 * match, between the pieces it feeds the response in. A count-only round's
 * search for its maximum matching repeats the last count reported, 0 where
 * none was, about once every {@link SEARCH_REPORT_INTERVAL_MS}: the repeat
 * says that the engine is still working and nothing of the search.
 */
export type PsiProcessedElementsReporter = (processed: number) => void;

/**
 * How long a count-only round's search runs between two reports. A working
 * value: a stop takes effect at a report, and the progress timeout
 * (psiProgressTimeout.ts) is minutes.
 */
export const SEARCH_REPORT_INTERVAL_MS = 1_000;

/** How a caller hands a partner frame's bytes to a {@link PsiEngine}. */
export interface PsiFrameHandOff {
  /**
   * The caller gives up the bytes' whole buffer, which nothing reads again:
   * a worker engine moves the buffer to its worker rather than copying it,
   * which leaves it detached here. An in-process engine ignores it.
   */
  readonly transfer: boolean;
}

/**
 * The PSI crypto core behind {@link ./participant.PSIParticipant}: it owns the
 * library's key object, and with it the secret key, and
 * runs each protocol step over bytes, value lists and index lists. No live
 * library handle crosses the interface, so a worker can host the engine, and
 * the joiner's setup stays inside it from its first piece to its match. The
 * participant bounds each partner frame's element count before calling it.
 * An operation only reads its `values`, and an engine keeps no hold on the
 * byte and index arrays it returns, so a worker can move them to its host.
 *
 * An engine is built for one {@link PsiEngineMode}; the other mode's
 * operations refuse. The PSI library's refusal of the data in a partner's
 * frame is tagged with `markPsiLibraryFailure` (`errors.ts`), and only that
 * failure, so the caller can report it as the frame failing to decode. A fault
 * of the library on this party's computer in any operation, such as a lack of
 * memory, is not tagged and is raised as an error that says the encryption
 * stopped on this computer.
 */
export interface PsiEngine {
  /**
   * Encrypts this party's values once under the server key, returning the
   * serialized setup message and the sorting permutation (see
   * {@link ./participant.PSIParticipant.createServerSetup}). Server role.
   * A count-only-permuted engine refuses: its setup is
   * {@link createPermutedSetup}.
   */
  createServerSetup(
    values: RoundValues,
  ): Promise<{ setup: Uint8Array; permutation: Array<number> }>;
  /**
   * Doubly-encrypts the client request `requestBytes` under the server key,
   * returning the response. Server role. A
   * count-only-permuted engine reads the request as one block of `width`
   * elements per receiver record (docs/spec/PSI_C.md, Candidate sets under
   * count-only) and reorders the response's blocks under `pi`, drawn on the
   * first request, so slot `s` answers request block `pi(s)`; within each
   * slot it orders the block's elements under a permutation it draws for that
   * slot in that round. A later request with another number of blocks is
   * refused as a protocol error.
   *
   * `declaredElements` is the record count the partner declared. A
   * count-only-permuted engine requires it and refuses, as a protocol error
   * and before it draws `pi`, a request whose element count is not
   * `declaredElements * width`; the identifier-revealing
   * mode ignores it and takes no width but 1.
   */
  processClientRequest(
    requestBytes: Uint8Array,
    declaredElements?: number,
    width?: number,
    handOff?: PsiFrameHandOff,
  ): Promise<Uint8Array>;
  /**
   * Encrypts this party's values once under the client key. Client role. A
   * count-only-permuted engine contributes every value, one block of `width`
   * consecutive values per receiver record, the blocks in request order;
   * values must be distinct, and every round's request must have as many
   * blocks. The identifier-revealing mode takes no width but 1.
   */
  createClientRequest(values: RoundValues, width?: number): Promise<Uint8Array>;
  /**
   * Takes the partner's whole serialized server setup as one piece and
   * completes it: {@link receiveServerSetupPiece} then
   * {@link completeServerSetup}. Client role.
   */
  receiveServerSetup(setupBytes: Uint8Array): Promise<void>;
  /**
   * Takes the next piece of the partner's serialized server setup, cut at any
   * byte, as its parts arrive; the first piece starts a setup. Client role.
   * The streamed match checks the setup's order as each piece arrives, so a
   * setup whose elements are not strictly ascending can be refused at the
   * piece that shows it.
   * A refusal discards the setup received so far. A piece while a completed
   * setup awaits its match is refused as an internal fault.
   */
  receiveServerSetupPiece(
    piece: Uint8Array,
    handOff?: PsiFrameHandOff,
  ): Promise<void>;
  /**
   * Ends the setup the pieces above started, refusing one that ends inside an
   * element, and holds it for
   * the match the engine's mode allows -- {@link computeAssociationTable} or
   * {@link matchPermutedRound}. Client role. Split from the match
   * so the joiner can validate the setup as it arrives (a fail-fast before it
   * sends its own request), while the response it matches against arrives a
   * round trip later.
   */
  completeServerSetup(): Promise<void>;
  /**
   * Frees the partner's setup, whether its pieces are still arriving or it
   * awaits its match, so a round a refusal ends holds none past the refusal.
   * A no-op when no setup is held. In the count-only-permuted mode, discarding
   * a held setup ends the exchange's count: later round calls and the count
   * refuse. With no setup held nothing is latched, so a caller ending the
   * exchange between rounds must not ask for the count. Client role.
   */
  discardServerSetup(): Promise<void>;
  /**
   * Removes this party's encryption layer from the partner's doubly-encrypted
   * response and compares it against the setup the preceding
   * {@link completeServerSetup} holds, returning
   * `[localIndices, partnerIndices]` ordered by partner index, ties by local
   * index. Client role; throws if no setup is held.
   * Identifier-revealing mode only: a count-only-permuted engine refuses
   * instead of returning a pairing.
   */
  computeAssociationTable(
    responseBytes: Uint8Array,
    handOff?: PsiFrameHandOff,
  ): Promise<[Array<number>, Array<number>]>;
  /**
   * Encrypts `values`, one block of `width` consecutive values per sender
   * record in record order, and returns the serialized setup with the round's
   * index table: entry `p` is the pseudonym `sigma` gives the record whose
   * block holds the element at setup position `p`, so each pseudonym occurs
   * `width` times. `sigma` is drawn on the first call and serves every later
   * one, which must have as many blocks; values must be distinct. Server
   * role, count-only-permuted mode only.
   */
  createPermutedSetup(
    values: RoundValues,
    width?: number,
  ): Promise<{ setup: Uint8Array; indexTable: Int32Array }>;
  /**
   * Takes the round's index table for the setup the preceding
   * {@link completeServerSetup} holds, refusing as a protocol error a table
   * whose length is not the setup's element count, or in which a pseudonym
   * does not occur exactly `width` times (a permutation at `width` 1), or
   * which names another number of pseudonyms than earlier rounds did. Client
   * role, count-only-permuted mode only.
   */
  receiveIndexTable(indexTable: Int32Array, width?: number): Promise<void>;
  /**
   * Matches the partner's permuted response against the held setup and index
   * table and replays the round's (slot, pseudonym) pairs into the count,
   * returning nothing: no pair, slot, pseudonym or per-round count leaves the
   * engine. A matched response position `q` names slot `floor(q / w)`, `w`
   * being the width of this party's request for the round. A response that
   * is not a list of `PSI_ELEMENT_BYTES`-byte elements or that repeats an
   * element is refused as a protocol error before any element is matched,
   * and one whose element count is not this party's request's after. An
   * element of that length that is not a valid point is refused by the
   * library during the match. Client role, count-only-permuted mode only.
   */
  matchPermutedRound(responseBytes: Uint8Array): Promise<void>;
  /**
   * Returns the count over every round matched, then discards the replay; no
   * round is matched after it. Once a round call has failed, this and every
   * later round call refuse: as a protocol error where the engine refused the
   * partner's setup, index table or response, and as an internal fault
   * otherwise. An exchange ended between rounds, with no setup held, latches
   * nothing, and this still returns the count over the earlier rounds, so
   * its caller must not ask for it then. Client role, count-only-permuted
   * mode only.
   */
  finishPermutedCount(): Promise<number>;
  /**
   * Register `report`, taking the running processed-element count while an
   * operation above is in flight. Optional: an engine that reports nothing
   * omits it, and the participant then shows an operation's element count and
   * elapsed time alone. One sink at a time -- a second registration replaces
   * the first.
   */
  observeProcessedElements?(report: PsiProcessedElementsReporter): void;
  /**
   * Ask the operation in flight to stop at its next chunk boundary, where it
   * rejects with a {@link ./psiWorkerEngine.PsiOperationStoppedError} instead
   * of running on, and return whether it will. A no-op returning false between
   * operations. Optional: an engine without it runs each operation to its end.
   */
  stopInFlight?(): boolean;
  /**
   * Release engine resources. The in-process engine frees the library's key
   * object -- a handle over engine memory holding the secret key, which JS
   * garbage collection does NOT reclaim (only its explicit `delete()` does) --
   * bounding the key's lifetime to the exchange; the
   * worker-backed engine terminates its worker (which frees that state with the
   * whole isolate). A count-only-permuted engine also zeroes and drops `pi`,
   * `sigma` and the receiver's replay. Terminal: no other method may be called
   * after dispose().
   */
  dispose(): void;
}

/**
 * The operation a {@link ./shardedPsiEngine.ShardedPsiEngine} in the
 * count-only-permuted mode runs on its primary to create a split request: the
 * primary masks the first part while the helpers mask the rest, and keeps the
 * receiver's record count and the round's failure.
 */
export interface PermutedShardPrimary {
  /** The mode the engine was built in. */
  readonly mode: PsiEngineMode;
  /**
   * Checks `values`, the whole of a receiver's request in blocks of `width`,
   * as {@link PsiEngine.createClientRequest} checks it, records it as the
   * exchange's request, and masks only its first `partElements` values,
   * returning that part as a request. Client role, count-only-permuted mode
   * only.
   */
  createRequestFirstPart(
    values: RoundValues,
    partElements: number,
    width?: number,
  ): Promise<Uint8Array>;
}

/** Settings for an {@link InProcessPsiEngine}. */
export interface InProcessPsiEngineOptions {
  /**
   * The secret key to build the engine from instead of generating one: the
   * bytes {@link InProcessPsiEngine.copySecretKey} returned on the engine a
   * shard helper masks for, so both mask to the same bytes. The library
   * copies the key into its own state; a key outside the curve's order is
   * refused there.
   */
  readonly secretKey?: Uint8Array;
  /**
   * @internal
   *
   * The chunk size each operation splits at, in place of the measured policy
   * in psiChunks.ts, and the response piece size a streamed match feeds. The
   * byte-identity suite sets it so the chunked path runs over a set a unit
   * test can afford, where the policy would take one chunk.
   */
  readonly chunkElements?: number;
}

/**
 * The default {@link PsiEngine}: runs the crypto synchronously on the
 * calling thread, wrapping the injected {@link PackedEngine}, extracted
 * behind the interface so a worker-backed engine can replace it without
 * disturbing {@link ./participant.PSIParticipant} or its callers. The
 * browser and every test use it directly; the CLI wraps a worker-backed
 * engine around the same per-thread logic.
 *
 * Each operation over a set large enough to split runs as a sequence of
 * chunks, reporting the running processed count between them, so a display has
 * a figure that moves through an operation the library would otherwise run as
 * one call lasting minutes. A set is packed points, so the chunk results
 * concatenate into the bytes the single call produces, and a setup is sorted
 * once over the whole set (psiChunks.ts states the sizing policy).
 */
export class InProcessPsiEngine implements PsiEngine, PermutedShardPrimary {
  private readonly library: PackedEngine;
  private readonly id: string;
  /** The mode the engine was built in. */
  readonly mode: PsiEngineMode;
  // The exchange's key, held as `server` in the starter role and as `client`
  // in the joiner role.
  private readonly server?: PackedKey;
  private readonly client?: PackedKey;
  // The joiner's setup from its first piece until it completes, then until
  // the match that consumes it. Undefined outside those windows. A completed
  // setup is a live library object, so the engine holds it, not its caller.
  private receivingSetup: SetupInProgress | undefined;
  private heldSetup: PackedMatch | undefined;
  private heldSetupElements = 0;
  // The count-only-permuted state, held for the exchange and discarded with
  // the engine: the sender's two permutations, and the receiver's record
  // counts, the round's index table, both widths of the round, and the
  // replay. The secret parts are JavaScript private fields, which no caller
  // can read at runtime.
  #pi: HeldPermutation | undefined;
  #sigma: HeldPermutation | undefined;
  private receiverRecords: number | undefined;
  private senderRecords: number | undefined;
  #heldIndexTable: Int32Array | undefined;
  private heldIndexTableWidth = 1;
  private roundRequestWidth: number | undefined;
  #replay: PermutedCountReplay | undefined;
  private countTaken = false;
  // Latched when a count-only-permuted receiver's round fails, on the
  // partner's input or here: the count over the rounds before it is not the
  // exchange's count, so no later round or count is answered.
  private failedRound: "partner" | "local" | undefined;
  // Latched by dispose() so freeing the library objects is idempotent.
  private disposed = false;
  // The sink the running processed count goes to, undefined while nothing
  // watches (see observeProcessedElements).
  private onProcessed: PsiProcessedElementsReporter | undefined;
  // The last count the operation in flight reported, 0 before its first.
  private lastProcessed = 0;
  private readonly chunkElements: number | undefined;

  constructor(
    library: PackedEngine,
    role: Config["role"],
    id: string,
    // Fixed here rather than per call, so a round's disclosure is fixed
    // together with its key. Required rather than defaulted, because a
    // default is a disclosure a caller can reach by forgetting: a revealing
    // round run under count-only terms is the substitution the mode exists
    // to prevent.
    mode: PsiEngineMode,
    options: InProcessPsiEngineOptions = {},
  ) {
    this.library = library;
    this.id = id;
    this.mode = knownEngineMode(mode);
    this.chunkElements = options.chunkElements;
    // The secret key for this exchange, generated fresh unless a shard
    // helper's is given, held inside the library's key object. An unresolved
    // ("either") role creates none; the role-guarded methods below then
    // reject.
    if (role !== "starter" && role !== "joiner") return;
    const secretKey = options.secretKey;
    const key = engineOperation(() =>
      secretKey === undefined
        ? library.generateKey(PSI_ENGINE_SUITE)
        : library.keyFromBytes(PSI_ENGINE_SUITE, secretKey),
    );
    if (role === "starter") this.server = key;
    else this.client = key;
  }

  // Refuses `operation` on an engine built for a mode outside `allowed`, as
  // this party's own fault.
  private requireMode(
    operation: string,
    ...allowed: ReadonlyArray<PsiEngineMode>
  ): void {
    if (!allowed.includes(this.mode))
      throw new Error(
        `${this.id}: ${operation} needs a PSI engine that is ${allowed.join(" or ")}; this one is ${this.mode}`,
      );
  }

  private requireServer(operation: string): PackedKey {
    if (!this.server)
      throw new Error(`${this.id}: ${operation} requires the server role`);
    return this.server;
  }

  private requireClient(operation: string): PackedKey {
    if (!this.client)
      throw new Error(`${this.id}: ${operation} requires the client role`);
    return this.client;
  }

  // Refuses `operation` before it draws a permutation dispose() would never
  // zero.
  private requireUndisposed(operation: string): void {
    if (this.disposed)
      throw new InternalConsistencyError(
        `${this.id}: ${operation} called on a disposed PSI engine`,
      );
  }

  private refuseAfterFailedRound(operation: string): void {
    if (this.failedRound === "partner")
      throw new PartnerProtocolRefusalError(
        `${this.id} protocol error: ${operation} called after the partner's input was refused`,
      );
    if (this.failedRound === "local")
      throw new InternalConsistencyError(
        `${this.id}: ${operation} called after a count-only round failed`,
      );
  }

  // Runs one step of a round. In the count-only-permuted mode, any failure
  // latches: a refusal of the partner's input, this engine's or the library's,
  // as the partner's, anything else as this party's. The latch discards the
  // replay and the round's setup.
  private latchingRoundFailure<T>(step: () => T): T {
    try {
      return step();
    } catch (error) {
      if (this.mode === "count-only-permuted") {
        this.latchFailedRound(
          error instanceof PartnerProtocolRefusalError ||
            isPsiLibraryFailure(error)
            ? "partner"
            : "local",
        );
      }
      throw error;
    }
  }

  private latchFailedRound(cause: "partner" | "local"): void {
    this.failedRound ??= cause;
    this.#replay?.discard();
    this.#replay = undefined;
    this.freeSetup();
  }

  // Refuses a set with a repeated value: each party's elements in a
  // count-only-permuted round are distinct, its caller putting a dummy where
  // a value repeats.
  private assertDistinctValues(operation: string, values: RoundValues): void {
    const distinct = new DistinctValues();
    for (const value of values) distinct.add(value);
    if (distinct.size !== values.length)
      throw new InternalConsistencyError(
        `${this.id}: ${operation} was given a repeated value`,
      );
  }

  // Refuses, as this party's own fault, a width that is not a whole number
  // of at least 1, one other than 1 outside the count-only-permuted mode, or,
  // where `elements` is given, one that does not divide it into blocks.
  private requireWidth(
    operation: string,
    width: number,
    elements?: number,
  ): void {
    if (
      !Number.isSafeInteger(width) ||
      width < 1 ||
      (width !== 1 && this.mode !== "count-only-permuted") ||
      (elements !== undefined && elements % width !== 0)
    )
      throw new InternalConsistencyError(
        `${this.id}: ${operation} cannot take ${elements === undefined ? "" : `${String(elements)} elements `}at width ${String(width)} in the ${this.mode} mode`,
      );
  }

  /**
   * A fresh copy of this engine's secret key, for building a shard helper
   * that masks under it (the {@link InProcessPsiEngineOptions.secretKey}
   * option). Each call returns its own buffer, which the caller transfers or
   * zeroes. A copy of the key bytes in the engine's own temporaries is out of
   * this code's reach. An engine with no resolved role, or a disposed one,
   * refuses.
   */
  copySecretKey(): Uint8Array {
    const holder = this.server ?? this.client;
    if (holder === undefined || this.disposed)
      throw new InternalConsistencyError(
        `${this.id}: a PSI engine with no role, or a disposed one, holds no secret key`,
      );
    return engineOperation(() => holder.exportBytes());
  }

  observeProcessedElements(report: PsiProcessedElementsReporter): void {
    this.onProcessed = report;
  }

  // How one operation over `total` elements is split: the measured policy,
  // unless a test set a chunk size of its own.
  private rangesFor(total: number): PsiChunkRange[] {
    return this.chunkElements === undefined
      ? psiChunkRanges(total)
      : chunkRangesOfSize(total, this.chunkElements);
  }

  // Runs `maskChunk` over each range in turn, reporting the running processed
  // count BETWEEN chunks -- never after the last, whose figure is the one the
  // operation's own settle report states.
  private overChunks<T>(
    ranges: ReadonlyArray<PsiChunkRange>,
    maskChunk: (range: PsiChunkRange) => T,
  ): Array<T> {
    const results: Array<T> = [];
    this.lastProcessed = 0;
    for (let index = 0; index < ranges.length; index += 1) {
      const range = ranges[index]!;
      results.push(maskChunk(range));
      if (index < ranges.length - 1) {
        this.lastProcessed = range.end;
        this.onProcessed?.(range.end);
      }
    }
    return results;
  }

  // Repeats the last processed count whenever a call comes
  // SEARCH_REPORT_INTERVAL_MS after the previous report.
  private stillWorkingReporter(): () => void {
    let reportedAt = performance.now();
    return () => {
      const now = performance.now();
      if (now - reportedAt < SEARCH_REPORT_INTERVAL_MS) return;
      reportedAt = now;
      this.onProcessed?.(this.lastProcessed);
    };
  }

  // Masks `values` under `key` chunk by chunk, handing each chunk's points,
  // in input order, to `take` with the chunk's range. The points are a view
  // of engine memory, valid only until `take` returns.
  private maskOverChunks(
    key: PackedKey,
    values: RoundValues,
    take: (points: Uint8Array, range: PsiChunkRange) => void,
  ): void {
    this.overChunks(this.rangesFor(values.length), (range) => {
      const { bytes, starts } = packValues(
        values.slice(range.start, range.end),
      );
      const count = range.end - range.start;
      const lib = this.library;
      withBytes(lib, bytes.byteLength, (packed) =>
        withIndices(lib, count + 1, (offsets) =>
          withBytes(lib, count * PSI_ELEMENT_BYTES, (out) => {
            packed.view().set(bytes);
            offsets.view().set(starts);
            key.maskValues(packed, offsets, out);
            take(out.view(), range);
          }),
        ),
      );
    });
  }

  createServerSetup(
    values: RoundValues,
  ): Promise<{ setup: Uint8Array; permutation: Array<number> }> {
    const server = this.requireServer("createServerSetup");
    this.requireMode("createServerSetup", "identifier-revealing");
    return Promise.resolve(
      engineOperation(() => this.maskSetup(server, values)),
    );
  }

  // The setup is the masked points sorted ascending by their bytes, and the
  // permutation maps each sorted position to its input index. The engine's
  // sort is not stable, so which input index a repeated value's position
  // takes is not fixed; the protocol masks distinct values
  // (singlePassLink.ts masks distinctValues).
  private maskSetup(
    server: PackedKey,
    values: RoundValues,
  ): { setup: Uint8Array; permutation: Array<number> } {
    const lib = this.library;
    return withBytes(lib, values.length * PSI_ELEMENT_BYTES, (sorted) => {
      this.maskOverChunks(server, values, (points, range) =>
        sorted.view().set(points, range.start * PSI_ELEMENT_BYTES),
      );
      return withIndices(lib, values.length, (permutation) => {
        lib.sortPoints(PSI_ENGINE_SUITE, sorted, permutation);
        return {
          setup: sorted.view().slice(),
          permutation: Array.from(permutation.view()),
        };
      });
    });
  }

  createPermutedSetup(
    values: RoundValues,
    width = 1,
  ): Promise<{ setup: Uint8Array; indexTable: Int32Array }> {
    return settled(() => {
      const server = this.requireServer("createPermutedSetup");
      this.requireMode("createPermutedSetup", "count-only-permuted");
      this.requireUndisposed("createPermutedSetup");
      this.requireWidth("createPermutedSetup", width, values.length);
      this.assertDistinctValues("createPermutedSetup", values);
      const records = values.length / width;
      const sigma = (this.#sigma ??= HeldPermutation.draw(records));
      if (sigma.size !== records)
        throw new InternalConsistencyError(
          `${this.id}: a count-only setup has ${blocksOf(values.length, width)} where the exchange's first had ${String(sigma.size)}`,
        );
      const { setup, permutation } = this.maskSetup(server, values);
      const indexTable = new Int32Array(permutation.length);
      for (let position = 0; position < permutation.length; position += 1)
        indexTable[position] = sigma.at(
          Math.floor(permutation[position]! / width),
        );
      permutation.fill(0);
      return { setup, indexTable };
    });
  }

  processClientRequest(
    requestBytes: Uint8Array,
    declaredElements?: number,
    width = 1,
  ): Promise<Uint8Array> {
    const server = this.requireServer("processClientRequest");
    this.requireUndisposed("processClientRequest");
    this.requireWidth("processClientRequest", width);
    let elements: number;
    try {
      elements = psiSetElementCount(requestBytes.byteLength);
    } catch {
      throw new PartnerProtocolRefusalError(
        `${this.id} protocol error: the partner's PSI request is not a whole number of elements`,
      );
    }
    if (this.mode === "count-only-permuted") {
      if (declaredElements === undefined)
        throw new InternalConsistencyError(
          `${this.id}: processClientRequest in the count-only-permuted mode needs the partner's declared record count`,
        );
      if (elements !== declaredElements * width)
        throw new PartnerProtocolRefusalError(
          `${this.id} protocol error: the partner's PSI request has ${String(elements)} elements for its ${String(declaredElements)} declared records${atWidth(width)}`,
        );
      return Promise.resolve(
        engineOperation(() =>
          this.permutedResponse(server, requestBytes, declaredElements, width),
        ),
      );
    }
    return Promise.resolve(
      engineOperation(() => this.reMask(server, requestBytes, elements)),
    );
  }

  // The partner's request re-masked under `server`, chunk by chunk, the
  // response answering it position by position.
  private reMask(
    server: PackedKey,
    requestBytes: Uint8Array,
    elements: number,
  ): Uint8Array {
    const response = new Uint8Array(requestBytes.byteLength);
    const lib = this.library;
    this.overChunks(this.rangesFor(elements), (range) => {
      const start = range.start * PSI_ELEMENT_BYTES;
      const end = range.end * PSI_ELEMENT_BYTES;
      withCopy(lib, requestBytes.subarray(start, end), (points) =>
        withBytes(lib, end - start, (out) => {
          fromLibrary(() => server.reMaskPoints(points, out));
          response.set(out.view(), start);
        }),
      );
    });
    return response;
  }

  // The response in request order, then reordered before any part of it
  // leaves the engine: slot `s` is the block at `pi(s)`, its elements in the
  // order a permutation drawn for the slot in this round gives them.
  private permutedResponse(
    server: PackedKey,
    requestBytes: Uint8Array,
    records: number,
    width: number,
  ): Uint8Array {
    const elements = records * width;
    const pi = (this.#pi ??= HeldPermutation.draw(records));
    if (pi.size !== records)
      throw new PartnerProtocolRefusalError(
        `${this.id} protocol error: the partner's PSI request has ${blocksOf(elements, width, "elements")} where the exchange's first had ${String(pi.size)}`,
      );
    const inOrder = this.reMask(server, requestBytes, elements);
    const permuted = new Uint8Array(inOrder.byteLength);
    const withinSlot = drawBlockOrders(records, width);
    try {
      for (let slot = 0; slot < records; slot += 1) {
        const block = pi.at(slot) * width;
        for (let place = 0; place < width; place += 1) {
          const from =
            (block + withinSlot[slot * width + place]!) * PSI_ELEMENT_BYTES;
          permuted.set(
            inOrder.subarray(from, from + PSI_ELEMENT_BYTES),
            (slot * width + place) * PSI_ELEMENT_BYTES,
          );
        }
      }
    } finally {
      withinSlot.fill(0);
      inOrder.fill(0);
    }
    return permuted;
  }

  createClientRequest(values: RoundValues, width = 1): Promise<Uint8Array> {
    const client = this.requireClient("createClientRequest");
    this.requireWidth("createClientRequest", width);
    if (this.mode === "count-only-permuted")
      this.recordPermutedRequest("createClientRequest", values, width);
    return Promise.resolve(
      engineOperation(() => this.maskRequest(client, values)),
    );
  }

  createRequestFirstPart(
    values: RoundValues,
    partElements: number,
    width = 1,
  ): Promise<Uint8Array> {
    return settled(() => {
      const client = this.requireClient("createRequestFirstPart");
      this.requireMode("createRequestFirstPart", "count-only-permuted");
      if (
        !Number.isSafeInteger(partElements) ||
        partElements < 0 ||
        partElements > values.length
      )
        throw new InternalConsistencyError(
          `${this.id}: the first part of a request cannot have ${String(partElements)} of its ${String(values.length)} values`,
        );
      this.recordPermutedRequest("createRequestFirstPart", values, width);
      return this.maskRequest(client, values.slice(0, partElements));
    });
  }

  // A count-only-permuted receiver's request: one block of distinct values
  // per record, the same record count in every round.
  private recordPermutedRequest(
    operation: string,
    values: RoundValues,
    width: number,
  ): void {
    this.refuseAfterFailedRound(operation);
    this.requireWidth(operation, width, values.length);
    this.assertDistinctValues(operation, values);
    const records = values.length / width;
    this.receiverRecords ??= records;
    if (this.receiverRecords !== records)
      throw new InternalConsistencyError(
        `${this.id}: a count-only request has ${blocksOf(values.length, width)} where the exchange's first had ${String(this.receiverRecords)}`,
      );
    this.roundRequestWidth = width;
  }

  // A request holds its points in input order.
  private maskRequest(client: PackedKey, values: RoundValues): Uint8Array {
    const request = new Uint8Array(values.length * PSI_ELEMENT_BYTES);
    this.maskOverChunks(client, values, (points, range) =>
      request.set(points, range.start * PSI_ELEMENT_BYTES),
    );
    return request;
  }

  receiveServerSetup(setupBytes: Uint8Array): Promise<void> {
    return this.receiveServerSetupPiece(setupBytes).then(() =>
      this.completeServerSetup(),
    );
  }

  receiveServerSetupPiece(piece: Uint8Array): Promise<void> {
    return settled(() =>
      this.latchingRoundFailure(() => this.takeSetupPiece(piece)),
    );
  }

  completeServerSetup(): Promise<void> {
    return settled(() => this.latchingRoundFailure(() => this.endSetup()));
  }

  discardServerSetup(): Promise<void> {
    return settled(() => {
      // A discarded setup is a round that never completes, so in the
      // count-only-permuted mode it latches as an aborted round would.
      if (
        this.mode === "count-only-permuted" &&
        (this.receivingSetup !== undefined || this.heldSetup !== undefined)
      )
        this.latchFailedRound("local");
      else this.freeSetup();
    });
  }

  // A streamed match holds its own copy of the client key in engine memory,
  // freed only by its delete().
  private freeSetup(): void {
    const receiving = this.receivingSetup;
    const held = this.heldSetup;
    this.receivingSetup = undefined;
    this.heldSetup = undefined;
    this.heldSetupElements = 0;
    this.#heldIndexTable?.fill(0);
    this.#heldIndexTable = undefined;
    receiving?.match.delete();
    held?.delete();
  }

  private takeSetupPiece(piece: Uint8Array): void {
    this.refuseAfterFailedRound("receiveServerSetupPiece");
    if (this.heldSetup !== undefined)
      throw new InternalConsistencyError(
        `${this.id}: a PSI server setup piece arrived while a completed setup awaits its match`,
      );
    let receiving = this.receivingSetup;
    if (receiving === undefined) {
      const client = this.client;
      if (!client)
        throw new Error(
          `${this.id}: receiveServerSetupPiece requires the client role`,
        );
      receiving = {
        match: fromLibrary(() => client.createMatch()),
        bytes: 0,
      };
      this.receivingSetup = receiving;
    }
    const match = receiving.match;
    this.setupStep(receiving, () =>
      withCopy(this.library, piece, (bytes) => match.addSetupPiece(bytes)),
    );
    receiving.bytes += piece.byteLength;
  }

  private endSetup(): void {
    this.refuseAfterFailedRound("completeServerSetup");
    const receiving = this.receivingSetup;
    if (receiving === undefined)
      throw new InternalConsistencyError(
        `${this.id}: completeServerSetup called before any setup piece`,
      );
    const match = receiving.match;
    this.setupStep(receiving, () => match.sealSetup());
    this.receivingSetup = undefined;
    this.heldSetup = match;
    this.heldSetupElements = receiving.bytes / PSI_ELEMENT_BYTES;
  }

  // A failure frees the setup and raises a protocol error for the condition
  // the engine names, or else the failure, tagged where it refuses the data.
  private setupStep(receiving: SetupInProgress, step: () => void): void {
    try {
      step();
    } catch (error) {
      this.receivingSetup = undefined;
      receiving.match.delete();
      const message = error instanceof Error ? error.message : "";
      if (ENGINE_SETUP_NOT_ASCENDING.test(message))
        throw setupNotStrictlyAscendingError(this.id);
      if (ENGINE_SETUP_PARTIAL_POINT.test(message))
        throw setupNotWholePointsError(this.id);
      throw taggedDataRefusal(error);
    }
  }

  // The client role, the mode, and the held setup each operation below requires,
  // checked in that order so a call the engine's construction rules out is refused
  // by name here, as this party's own fault, rather than deep in the library as a
  // failure on the partner's frame. The held setup is taken: one setup is matched
  // at most once.
  private beginMatch(
    operation: string,
    requiredMode: PsiEngineMode,
  ): PackedMatch {
    this.requireClient(operation);
    this.requireMode(operation, requiredMode);
    const match = this.heldSetup;
    if (match === undefined)
      throw new Error(
        `${this.id}: ${operation} called before the partner's setup completed`,
      );
    this.heldSetup = undefined;
    return match;
  }

  // The matched (response position, setup position) pairs, in response
  // order. Each response piece ends where the policy's element range ends.
  // Deletes the match however it ends.
  private matchStreamed(
    match: PackedMatch,
    responseBytes: Uint8Array,
  ): {
    responseCount: number;
    responsePositions: Uint32Array;
    setupPositions: Uint32Array;
  } {
    try {
      let responseCount: number;
      try {
        responseCount = psiSetElementCount(responseBytes.byteLength);
      } catch {
        throw new PartnerProtocolRefusalError(
          `${this.id} protocol error: malformed inbound PSI response frame`,
        );
      }
      const lib = this.library;
      this.overChunks(this.rangesFor(responseCount), (range) => {
        const piece = responseBytes.subarray(
          range.start * PSI_ELEMENT_BYTES,
          range.end * PSI_ELEMENT_BYTES,
        );
        withCopy(lib, piece, (bytes) =>
          fromLibrary(() => match.matchResponsePiece(bytes)),
        );
      });
      const counts = fromLibrary(() => match.finish());
      if (counts.responseCount !== responseCount)
        throw new InternalConsistencyError(
          `${this.id}: the PSI engine decrypted ${String(counts.responseCount)} response elements of the ${String(responseCount)} the response holds`,
        );
      return withIndices(lib, counts.matchCount, (responseIndices) =>
        withIndices(lib, counts.matchCount, (setupIndices) => {
          match.copyMatches(responseIndices, setupIndices);
          return {
            responseCount,
            responsePositions: responseIndices.view().slice(),
            setupPositions: setupIndices.view().slice(),
          };
        }),
      );
    } finally {
      match.delete();
    }
  }

  computeAssociationTable(
    responseBytes: Uint8Array,
  ): Promise<[Array<number>, Array<number>]> {
    return settled(() => this.associationTableOf(responseBytes));
  }

  private associationTableOf(
    responseBytes: Uint8Array,
  ): Promise<[Array<number>, Array<number>]> {
    const match = this.beginMatch(
      "computeAssociationTable",
      "identifier-revealing",
    );
    const pairs = this.matchStreamed(match, responseBytes);
    return Promise.resolve(
      this.inPartnerIndexOrder(pairs.responsePositions, pairs.setupPositions),
    );
  }

  // The streamed match's pairs, in response order, put in partner index
  // order, ties by local index. The counting sort
  // keeps response order among ties, which is local index order only if local
  // indices ascend, as checked here.
  private inPartnerIndexOrder(
    localIndices: Uint32Array,
    partnerIndices: Uint32Array,
  ): [Array<number>, Array<number>] {
    const pairs = localIndices.length;
    let largestPartner = -1;
    for (let index = 0; index < pairs; index += 1) {
      if (index > 0 && localIndices[index]! <= localIndices[index - 1]!)
        throw new InternalConsistencyError(
          `${this.id}: the PSI engine's association table is not in response order`,
        );
      largestPartner = Math.max(largestPartner, partnerIndices[index]!);
    }
    const next = new Uint32Array(largestPartner + 2);
    for (let index = 0; index < pairs; index += 1)
      next[partnerIndices[index]! + 1] += 1;
    for (let partner = 1; partner < next.length; partner += 1)
      next[partner] += next[partner - 1]!;
    const local = new Array<number>(pairs);
    const partner = new Array<number>(pairs);
    for (let index = 0; index < pairs; index += 1) {
      const at = next[partnerIndices[index]!]!;
      next[partnerIndices[index]!] = at + 1;
      local[at] = localIndices[index]!;
      partner[at] = partnerIndices[index]!;
    }
    return [local, partner];
  }

  receiveIndexTable(indexTable: Int32Array, width = 1): Promise<void> {
    return settled(() =>
      this.latchingRoundFailure(() => this.takeIndexTable(indexTable, width)),
    );
  }

  private takeIndexTable(indexTable: Int32Array, width: number): void {
    this.requireClient("receiveIndexTable");
    this.requireMode("receiveIndexTable", "count-only-permuted");
    this.refuseAfterFailedRound("receiveIndexTable");
    this.requireWidth("receiveIndexTable", width);
    if (this.heldSetup === undefined)
      throw new Error(
        `${this.id}: receiveIndexTable called before the partner's setup completed`,
      );
    if (this.#heldIndexTable !== undefined)
      throw new InternalConsistencyError(
        `${this.id}: a second index table arrived for one setup`,
      );
    const entries = indexTable.length;
    if (entries !== this.heldSetupElements)
      throw new PartnerProtocolRefusalError(
        `${this.id} protocol error: the partner's index table has ${String(entries)} entries for a setup of ${String(this.heldSetupElements)} elements`,
      );
    assertIndexTableNamesEachPseudonym(this.id, indexTable, width);
    const records = entries / width;
    if (this.senderRecords !== undefined && records !== this.senderRecords)
      throw new PartnerProtocolRefusalError(
        `${this.id} protocol error: the partner's index table has ${blocksOf(entries, width, "entries")} where the exchange's first had ${String(this.senderRecords)}`,
      );
    this.senderRecords = records;
    this.#heldIndexTable = indexTable.slice();
    this.heldIndexTableWidth = width;
  }

  matchPermutedRound(responseBytes: Uint8Array): Promise<void> {
    return settled(() =>
      this.latchingRoundFailure(() => this.permutedRoundOf(responseBytes)),
    );
  }

  private permutedRoundOf(responseBytes: Uint8Array): void {
    this.requireClient("matchPermutedRound");
    this.requireMode("matchPermutedRound", "count-only-permuted");
    this.refuseAfterFailedRound("matchPermutedRound");
    if (this.countTaken)
      throw new InternalConsistencyError(
        `${this.id}: matchPermutedRound called after the count was taken`,
      );
    const indexTable = this.#heldIndexTable;
    const receiverRecords = this.receiverRecords;
    const senderRecords = this.senderRecords;
    const requestWidth = this.roundRequestWidth;
    if (
      indexTable === undefined ||
      receiverRecords === undefined ||
      senderRecords === undefined ||
      requestWidth === undefined
    )
      throw new Error(
        `${this.id}: matchPermutedRound called before the round's index table and request`,
      );
    // Before any element is matched, so the refusal does not depend on a match.
    assertResponseElementsDistinct(this.id, responseBytes);
    const match = this.beginMatch("matchPermutedRound", "count-only-permuted");
    this.#heldIndexTable = undefined;
    this.roundRequestWidth = undefined;
    try {
      const { responseCount, responsePositions, setupPositions } =
        this.matchStreamed(match, responseBytes);
      const requestElements = receiverRecords * requestWidth;
      if (responseCount !== requestElements)
        throw new PartnerProtocolRefusalError(
          `${this.id} protocol error: the partner's PSI response has ${String(responseCount)} elements for a request of ${String(requestElements)}`,
        );
      const slots = new Int32Array(responsePositions.length);
      const pseudonyms = new Int32Array(setupPositions.length);
      for (let pair = 0; pair < setupPositions.length; pair += 1) {
        slots[pair] = Math.floor(responsePositions[pair]! / requestWidth);
        pseudonyms[pair] = indexTable[setupPositions[pair]!]!;
      }
      const replay = (this.#replay ??= new PermutedCountReplay(
        receiverRecords,
        senderRecords,
      ));
      try {
        replay.acceptRound(
          this.id,
          slots,
          pseudonyms,
          requestWidth > 1 || this.heldIndexTableWidth > 1,
          this.stillWorkingReporter(),
        );
      } finally {
        responsePositions.fill(0);
        setupPositions.fill(0);
        slots.fill(0);
        pseudonyms.fill(0);
      }
    } finally {
      indexTable.fill(0);
    }
  }

  finishPermutedCount(): Promise<number> {
    return settled(() => {
      this.requireClient("finishPermutedCount");
      this.requireMode("finishPermutedCount", "count-only-permuted");
      this.refuseAfterFailedRound("finishPermutedCount");
      const replay = this.#replay;
      if (replay === undefined || this.countTaken)
        throw new InternalConsistencyError(
          `${this.id}: finishPermutedCount called with no round matched, or a second time`,
        );
      if (this.receivingSetup !== undefined || this.heldSetup !== undefined)
        throw new InternalConsistencyError(
          `${this.id}: finishPermutedCount called while a round's setup awaits its match`,
        );
      const count = replay.count;
      replay.discard();
      this.#replay = undefined;
      this.countTaken = true;
      return count;
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.#pi?.discard();
    this.#sigma?.discard();
    this.#replay?.discard();
    this.#pi = undefined;
    this.#sigma = undefined;
    this.#replay = undefined;
    engineOperation(() => {
      this.freeSetup();
      // The key object holds the secret key in engine memory, which garbage
      // collection does not reclaim; only delete() frees it.
      this.server?.delete();
      this.client?.delete();
    });
  }
}

// `count` elements as a refusal states them: as they are at width 1, and as
// blocks of `width` otherwise.
function blocksOf(count: number, width: number, noun = "values"): string {
  return width === 1
    ? `${String(count)} ${noun}`
    : `${String(count / width)} blocks of ${String(width)} ${noun}`;
}

// The outcome of `run`, one engine operation, as a promise, a throw included,
// so a caller chaining on it sees every refusal as a rejection.
function settled<T>(run: () => T | PromiseLike<T>): Promise<T> {
  try {
    return Promise.resolve(engineOperation(run));
  } catch (error) {
    return Promise.reject(error);
  }
}

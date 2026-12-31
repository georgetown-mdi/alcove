import { setTimeout as sleep } from "node:timers/promises";
import { getHeapStatistics, setFlagsFromString } from "node:v8";

import { IMAGE_HEAP_LIMIT_MIB, suggestedHeapMiB } from "@alcove/cli-contract";
import { type InboundFrameMemoryCheck } from "@alcove/file-sync/fileSyncMessageLoop";
import { MAX_PSI_DECODE_ELEMENTS } from "@alcove/connection/frameSize";
import {
  inboundPsiFramePeakBytes,
  webRtcMessageReadBytes,
  webRtcMessageSendBytes,
  webRtcSinglePassHandOffBytes,
} from "@alcove/connection/inboundFrameMemory";
import { UsageError, markStatesItsOwnNextStep } from "@alcove/errors/errors";
import { columnCharacterBytes } from "@alcove/csv/packedRows";
import {
  type PreparedExchange,
  type SinglePassPartnerSize,
} from "@alcove/exchange/exchange";
import {
  failureCauseSentence,
  markFailureCause,
  type FailureCauseOfKind,
} from "@alcove/failure-causes/failureCause";
import {
  disclosedColumnNames,
  payloadSendStatedFromMetadata,
} from "@alcove/linkage-terms/metadata";
import { type PsiBackendSelection } from "@alcove/psi/psiBackend";
import { type JoinedSetCheck } from "@alcove/psi/psiSetParts";
import { formatCount } from "@alcove/failure-causes/formatCount";

import { exposeGc } from "./util/exposeGc";
import { readRuntimeEnv, type RuntimeEnvSnapshot } from "./util/runtimeEnv";

// The memory budget a CLI party's PSI round runs under: a heap ceiling sized to
// the largest set the protocol admits, and the estimates that warn a run it may
// run out of memory: of matching this party's own input and holding it, before
// any network contact, and of the partner's round once the terms are
// exchanged. The figures, their measurement, and the limits of the checks:
// docs/spec/FILE_SYNC_MEMORY.md, "Memory a PSI round needs".

/**
 * Peak process memory a PSI round holds per element of a set, in bytes: the
 * slope of the starter's setup creation, the steeper of the two roles' fits
 * over measured runs of the CLI's own worker engine.
 */
export const PSI_ROUND_BYTES_PER_ELEMENT = 307;

/**
 * The fixed part of a PSI round's peak process memory, in bytes: the process
 * before it reads any frame (214.8 MB) plus the intercept of the joiner's full
 * round (142.33 MB), the higher of the two roles' fits, rounded up.
 */
export const PSI_ROUND_FIXED_BYTES = 358_000_000;

/**
 * Memory the main thread holds per record of this party's input beside a PSI
 * round, in bytes (docs/spec/FILE_SYNC_MEMORY.md, "The input beside the round").
 */
export const INPUT_BYTES_PER_RECORD = 240;

/**
 * The fixed part of that memory, in bytes. An input of fewer than
 * {@link INPUT_FIXED_PART_RECORDS} records is counted a share of it.
 */
export const INPUT_FIXED_BYTES = 80_000_000;

/** The records from which {@link INPUT_FIXED_BYTES} is counted whole: the
 * smallest input the figure was fitted to. */
export const INPUT_FIXED_PART_RECORDS = 250_000;

/**
 * Memory each cell of the columns this party shares takes beside the records'
 * own, in bytes, and each byte of its characters: held as input, sent, and,
 * the partner sharing columns of the same size, received, half the records
 * matched (docs/spec/FILE_SYNC_MEMORY.md, "The columns a run shares").
 */
export const SHARED_CELL_BYTES = 26;
export const SHARED_CHARACTER_BYTE_BYTES = 3.1;

/**
 * Main-thread heap the same cells and characters take, in bytes: the strings
 * of the matched records this party sends.
 */
export const SHARED_CELL_HEAP_BYTES = 13;
export const SHARED_CHARACTER_BYTE_HEAP_BYTES = 0.5;

/**
 * The peak memory a single-pass party reached per value slot of the two
 * parties, in bytes, in the runs that fill the declared width
 * (docs/spec/SINGLE_PASS_CEILING.md, What the file-sync
 * limits were measured at): at most 9.78 GB over 10,850,000 slots, on
 * macOS, rounded up. The run
 * {@link SINGLE_PASS_WORST_SECONDS_PER_MILLION_SLOTS} is from took 456 bytes a
 * slot on Linux.
 */
export const SINGLE_PASS_WORST_BYTES_PER_SLOT = 1_000;

/**
 * The seconds a run filling the declared width took per million value slots
 * of the two parties: 911.7 s over 10,540,000 on a 6-CPU x86-64 host, rounded
 * up.
 */
export const SINGLE_PASS_WORST_SECONDS_PER_MILLION_SLOTS = 87;

/**
 * The set size a side the heap ceiling is sized for: the protocol's per-set
 * maximum, 2^24 elements.
 */
export const PSI_TARGET_ELEMENTS = MAX_PSI_DECODE_ELEMENTS;

/**
 * The memory a PSI round over `elements` a side needs, in bytes, at the
 * measured per-element cost plus the fixed part.
 */
export function psiRoundMemoryNeedBytes(elements: number): number {
  return PSI_ROUND_FIXED_BYTES + elements * PSI_ROUND_BYTES_PER_ELEMENT;
}

/** The size of the columns a party shares, over every record of its input. */
export interface SharedColumnsSize {
  cells: number;
  /** One a UTF-16 code unit, or two in a cell that has one over 0xff. */
  characterBytes: number;
}

/** The size of no columns. */
export const NO_SHARED_COLUMNS: SharedColumnsSize = {
  cells: 0,
  characterBytes: 0,
};

/** The size of the columns a run over `prepared` sends its partner. */
export function sharedColumnsSize({
  linkageTerms,
  metadata,
  rawRows,
}: Pick<
  PreparedExchange,
  "linkageTerms" | "metadata" | "rawRows"
>): SharedColumnsSize {
  if (!payloadSendStatedFromMetadata(linkageTerms)) return NO_SHARED_COLUMNS;
  const columns = disclosedColumnNames(metadata);
  return {
    cells: columns.length * rawRows.length,
    characterBytes: columns.reduce(
      (bytes, column) => bytes + columnCharacterBytes(rawRows, column),
      0,
    ),
  };
}

/**
 * The memory holding an input of `records` beside a PSI round needs, with what
 * the columns it shares add, in bytes.
 */
export function inputMemoryNeedBytes(
  records: number,
  shared: SharedColumnsSize = NO_SHARED_COLUMNS,
): number {
  const fixedShare = Math.min(1, records / INPUT_FIXED_PART_RECORDS);
  return (
    INPUT_FIXED_BYTES * fixedShare +
    records * INPUT_BYTES_PER_RECORD +
    shared.cells * SHARED_CELL_BYTES +
    shared.characterBytes * SHARED_CHARACTER_BYTE_BYTES
  );
}

/**
 * The heap ceiling the PSI engine runs under, in bytes: what a round over
 * {@link PSI_TARGET_ELEMENTS} a side needs. That resident-set figure bounds the
 * worker's heap because the heap in use is part of the resident set it covers.
 */
export const PSI_HEAP_CEILING_BYTES =
  psiRoundMemoryNeedBytes(PSI_TARGET_ELEMENTS);

/**
 * {@link PSI_HEAP_CEILING_BYTES} in the MiB `--max-old-space-size` takes,
 * rounded up.
 */
export const PSI_HEAP_CEILING_MIB = Math.ceil(PSI_HEAP_CEILING_BYTES / 2 ** 20);

export { IMAGE_HEAP_LIMIT_MIB };

/**
 * Peak V8 heap of the PSI worker per element of a set, in bytes, fitted over
 * measured joiner full rounds, the costlier role. Measured on the P-256 suite
 * and kept as an upper figure: on the P-384 suite the whole process, this heap
 * included, took at most {@link PSI_ROUND_BYTES_PER_ELEMENT} an element beyond
 * its fixed part.
 */
export const PSI_WORKER_HEAP_BYTES_PER_ELEMENT = 709;

/** The intercept of that fit, in bytes. */
export const PSI_WORKER_HEAP_FIXED_BYTES = 298_000_000;

/** The worker heap a PSI round over `elements` a side needs, in bytes. */
export function psiWorkerHeapNeedBytes(elements: number): number {
  return (
    PSI_WORKER_HEAP_FIXED_BYTES + elements * PSI_WORKER_HEAP_BYTES_PER_ELEMENT
  );
}

/**
 * Raise the V8 old-generation limit that PSI workers started after this call
 * get to `needBytes`, {@link PSI_HEAP_CEILING_BYTES} by default, unless this
 * process already runs under a larger one. A worker's `resourceLimits` and
 * `execArgv` cannot do this on Node 26.10; the flag set here is read when a
 * worker's heap is created, and leaves this thread's own limit as it is.
 */
export function raisePsiWorkerHeapLimit(
  needBytes: number = PSI_HEAP_CEILING_BYTES,
): void {
  const mib = Math.ceil(needBytes / 2 ** 20);
  if (getHeapStatistics().heap_size_limit >= mib * 2 ** 20) return;
  setFlagsFromString(`--max-old-space-size=${mib}`);
}

/** The memory figures a run's budget is checked against, in bytes. */
export interface MemoryReadings {
  /** The heap limit of the thread the PSI engine runs in. */
  engineHeapLimitBytes: number;
  /** Whether the PSI engine runs in a worker rather than on the main thread. */
  engineInWorker: boolean;
  /** The heap limit of this process's main thread, as measured. */
  mainThreadHeapLimitBytes: number;
  /** The host's total memory. */
  hostBytes: number;
  /** The container's memory limit, or `undefined` when none is set. */
  containerLimitBytes: number | undefined;
}

/**
 * Read this process's {@link MemoryReadings} from the runtime snapshot the run
 * banner states. `engineInWorker` says whether the PSI engine runs in a
 * worker, which {@link raisePsiWorkerHeapLimit} raises, or on this thread,
 * which keeps the process's own limit. The container limit is Node's
 * `process.constrainedMemory()`, the cgroup memory limit, counted only when
 * it is below the host's memory.
 */
export function readMemory(
  engineInWorker: boolean,
  snapshot: RuntimeEnvSnapshot = readRuntimeEnv(),
): MemoryReadings {
  const { heapLimitBytes, hostMemBytes, constrainedMemBytes } = snapshot;
  return {
    engineHeapLimitBytes: engineInWorker
      ? Math.max(heapLimitBytes, PSI_HEAP_CEILING_MIB * 2 ** 20)
      : heapLimitBytes,
    engineInWorker,
    mainThreadHeapLimitBytes: heapLimitBytes,
    hostBytes: hostMemBytes,
    containerLimitBytes:
      constrainedMemBytes > 0 && constrainedMemBytes < hostMemBytes
        ? constrainedMemBytes
        : undefined,
  };
}

/** What a run needs against what it has, from {@link assessPsiMemory}. */
export interface PsiMemoryAssessment {
  /** The elements a side of the round the need is for. */
  roundElements: number;
  /** {@link psiRoundMemoryNeedBytes} of {@link roundElements}. */
  matchingBytes: number;
  /** {@link inputMemoryNeedBytes} of this party's records and shared columns. */
  inputBytes: number;
  /** Whether {@link inputBytes} counts columns this party shares. */
  inputCountsSharedColumns: boolean;
  /**
   * What {@link availableBytes} is compared with: the matching and the input,
   * or the matching alone against the heap limit of a PSI worker.
   */
  needBytes: number;
  /** Whether {@link needBytes} counts columns this party shares. */
  countsSharedColumns: boolean;
  /** The least of the figures the need is held to. */
  availableBytes: number;
  /** Which figure {@link availableBytes} is. */
  limitedBy: "heap" | "host" | "container";
  /** The readings the assessment was made from. */
  readings: MemoryReadings;
}

/**
 * Compare a round over `roundElements` a side, beside this party's input of
 * `inputRecords` and `sharedColumns`, with the memory `readings` report. The
 * two together are held to the host's memory and the container's limit, and,
 * with the engine on the main thread, to that thread's heap limit. A PSI
 * worker's heap limit is held to the matching alone, and is the figure given
 * where only it is exceeded.
 */
export function assessPsiMemory(
  {
    roundElements,
    inputRecords,
    sharedColumns = NO_SHARED_COLUMNS,
  }: {
    roundElements: number;
    inputRecords: number;
    sharedColumns?: SharedColumnsSize;
  },
  readings: MemoryReadings,
): PsiMemoryAssessment {
  const matchingBytes = psiRoundMemoryNeedBytes(roundElements);
  const inputBytes = inputMemoryNeedBytes(inputRecords, sharedColumns);
  const inputCountsSharedColumns = sharedColumns.cells > 0;
  const figures = {
    roundElements,
    matchingBytes,
    inputBytes,
    inputCountsSharedColumns,
    readings,
  };
  const wholeRunLimits: Array<[PsiMemoryAssessment["limitedBy"], number]> = [
    ["host", readings.hostBytes],
  ];
  if (!readings.engineInWorker)
    wholeRunLimits.unshift(["heap", readings.engineHeapLimitBytes]);
  if (readings.containerLimitBytes !== undefined)
    wholeRunLimits.push(["container", readings.containerLimitBytes]);
  const [limitedBy, availableBytes] = wholeRunLimits.reduce((least, next) =>
    next[1] < least[1] ? next : least,
  );
  const needBytes = matchingBytes + inputBytes;
  if (
    readings.engineInWorker &&
    needBytes <= availableBytes &&
    matchingBytes > readings.engineHeapLimitBytes
  )
    return {
      ...figures,
      needBytes: matchingBytes,
      countsSharedColumns: false,
      availableBytes: readings.engineHeapLimitBytes,
      limitedBy: "heap",
    };
  return {
    ...figures,
    needBytes,
    countsSharedColumns: inputCountsSharedColumns,
    availableBytes,
    limitedBy,
  };
}

function gigabytes(bytes: number): string {
  return `${(bytes / 1e9).toFixed(2)} GB`;
}

/** A need a run may have over what this process has: a reason to warn, not to stop. */
export interface MemoryShortfall {
  /** What needs the memory, as a clause ending in its verb: "your 5 records need". */
  what: string;
  needBytes: number;
  availableBytes: number;
  /** Which figure `availableBytes` is; `available` is the memory free now. */
  limitedBy: PsiMemoryAssessment["limitedBy"] | "available";
  /** Set where the need counts columns this party shares. */
  countsSharedColumns?: boolean;
  /** Whose input to split, as a clause in lower case; unset where none helps. */
  split?: string;
}

/**
 * The parts of `found` that `said` does not already state: a need for heap, or
 * for memory, no larger than one stated says nothing new.
 */
export function unstatedShortfalls(
  found: readonly MemoryShortfall[],
  said: readonly MemoryShortfall[],
): MemoryShortfall[] {
  return found.filter(
    (next) =>
      !said.some(
        (earlier) =>
          (earlier.limitedBy === "heap") === (next.limitedBy === "heap") &&
          earlier.needBytes >= next.needBytes,
      ),
  );
}

function limitWords({ limitedBy, availableBytes }: MemoryShortfall): string {
  const has = gigabytes(availableBytes);
  switch (limitedBy) {
    case "heap":
      return `this process's limit is ${has}`;
    case "container":
      return `this container's limit is ${has}`;
    case "host":
      return `this machine has ${has}`;
    case "available":
      return `this machine has ${has} free now`;
  }
}

function raiseLimitStep({ limitedBy, needBytes }: MemoryShortfall): string {
  switch (limitedBy) {
    case "heap":
      return (
        `set NODE_OPTIONS=--max-old-space-size=${suggestedHeapMiB(needBytes)} ` +
        "in the environment"
      );
    case "container":
      return "give the container more memory";
    case "host":
    case "available":
      return "use a machine with more memory";
  }
}

/** The one warning for `shortfalls`, which holds at least one. */
export function memoryWarning(shortfalls: readonly MemoryShortfall[]): string {
  const needs = shortfalls.map(
    (shortfall) =>
      `${shortfall.what} about ${gigabytes(shortfall.needBytes)} of ` +
      `${shortfall.limitedBy === "heap" ? "heap" : "memory"}, and ` +
      limitWords(shortfall),
  );
  const steps = shortfalls.map(raiseLimitStep);
  if (shortfalls.some(({ countsSharedColumns }) => countsSharedColumns))
    steps.push("share fewer columns");
  const split = shortfalls.find((shortfall) => shortfall.split)?.split;
  if (split !== undefined) steps.push(split);
  const last = steps.pop();
  return (
    `This run may run out of memory before it finishes: ${needs.join("; ")}. ` +
    `If it does, ${steps.length > 0 ? `${steps.join(", ")}, or ` : ""}${last}.`
  );
}

/** The line every exchange logs once, before any network contact. */
export function psiMemoryStatement(assessment: PsiMemoryAssessment): string {
  const { readings } = assessment;
  const container =
    readings.containerLimitBytes === undefined
      ? "no container memory limit"
      : `container memory limit ${gigabytes(readings.containerLimitBytes)}`;
  const mainThread = gigabytes(readings.mainThreadHeapLimitBytes);
  const limits = readings.engineInWorker
    ? `the PSI engine runs in a worker thread under a heap limit of ` +
      `${gigabytes(readings.engineHeapLimitBytes)}, and this process's main ` +
      `thread, which reads the input, under ${mainThread}`
    : `the PSI engine runs on this process's main thread under a heap ` +
      `limit of ${mainThread}`;
  return (
    `memory: ${limits}; matching this run's ` +
    `${formatCount(assessment.roundElements)} records needs about ` +
    `${gigabytes(assessment.matchingBytes)} and holding them as its input` +
    `${assessment.inputCountsSharedColumns ? ", with the columns you share," : ""} ` +
    `about ${gigabytes(assessment.inputBytes)}, with host memory ` +
    `${gigabytes(readings.hostBytes)} and ${container}`
  );
}

/**
 * The memory reading the partner's PSI frame in a single-pass run can take, in
 * bytes, from the agreed counts: the larger of the reply's index table, which
 * no choice of values reduces, and the most the frame the counts allow takes
 * to read and hand to the PSI engine at the measured multiples, a request's
 * hand-off including the engine's masking of it, its read
 * charged under `envelopeVersion` as the file-sync read gate charges it, or
 * over WebRTC as a message in parts, with its hand-off copied to the worker.
 */
export function singlePassInboundPeakBytes(
  size: SinglePassPartnerSize,
  encrypted: boolean,
  envelopeVersion: number | undefined,
): number {
  const frameBytes = size.inboundFrameBytes;
  return Math.max(
    size.irreducibleReplyBytes,
    size.webRtc === undefined
      ? inboundPsiFramePeakBytes(
          frameBytes,
          size.inboundFrameUse,
          encrypted,
          envelopeVersion,
        )
      : Math.max(
          webRtcMessageReadBytes(frameBytes, size.webRtc.partBytes),
          frameBytes +
            webRtcSinglePassHandOffBytes(
              frameBytes,
              size.inboundFrameUse,
              size.webRtc.inboundInParts,
            ),
        ),
  );
}

/**
 * The memory sending this party's own single-pass message in parts over
 * WebRTC can take, in bytes, from the agreed counts, or 0 over file-sync.
 */
export function singlePassOutboundPeakBytes(
  size: SinglePassPartnerSize,
): number {
  return size.webRtc === undefined
    ? 0
    : webRtcMessageSendBytes(
        size.webRtc.outboundFrameBytes,
        size.webRtc.partBytes,
      );
}

/** The PSI library a run's engine uses: the native addon or the WebAssembly fallback. */
export type PsiBackend = PsiBackendSelection["backend"];

/** What a single-pass sender's own setup costs per element on one PSI library, in bytes. */
export interface SinglePassOwnSetupCost {
  /** The resident peak of creating the setup, beyond the process before it. */
  buildPeakBytesPerElement: number;
  /**
   * How much higher masking the partner's request peaks beside the setup than
   * beside a setup of 1,000 values.
   */
  maskingIncrementBytesPerElement: number;
}

/**
 * {@link SinglePassOwnSetupCost} on each library: the largest figure measured,
 * rounded up, at setups of 2^20 and 2^22 elements on the native library and,
 * on the P-256 suite, 2^20 to 2^23 on the WebAssembly library
 * (docs/spec/FILE_SYNC_MEMORY.md, "The sender's own setup").
 */
export const SINGLE_PASS_OWN_SETUP_COST: Readonly<
  Record<PsiBackend, SinglePassOwnSetupCost>
> = {
  native: {
    buildPeakBytesPerElement: 380,
    maskingIncrementBytesPerElement: 147,
  },
  wasm: {
    buildPeakBytesPerElement: 865,
    maskingIncrementBytesPerElement: 210,
  },
};

/** This party's own single-pass setup's two charges, in bytes. */
export interface SinglePassOwnSetupBytes {
  /** Creating the setup, before the partner's request is read. */
  buildPeakBytes: number;
  /** What the setup adds to the masking of the partner's request. */
  maskingIncrementBytes: number;
}

/**
 * The memory this party's own single-pass setup takes on `backend`, in bytes:
 * where it sends, its own value slots, the most elements its setup can hold,
 * at {@link SINGLE_PASS_OWN_SETUP_COST}; where it receives, none.
 */
export function singlePassOwnSetupBytes(
  size: SinglePassPartnerSize,
  backend: PsiBackend,
): SinglePassOwnSetupBytes {
  if (size.inboundFrameUse !== "decode")
    return { buildPeakBytes: 0, maskingIncrementBytes: 0 };
  const cost = SINGLE_PASS_OWN_SETUP_COST[backend];
  return {
    buildPeakBytes: size.localValueSlots * cost.buildPeakBytesPerElement,
    maskingIncrementBytes:
      size.localValueSlots * cost.maskingIncrementBytesPerElement,
  };
}

/**
 * What a single-pass run may need for the partner's declared size, at the terms
 * exchange. Reading the partner's PSI frame, a request with the engine's
 * masking of it, or over WebRTC sending this party's own, is charged
 * ({@link singlePassInboundPeakBytes}, {@link singlePassOutboundPeakBytes});
 * where this party sends, that charge plus what its own setup adds to the
 * masking, or the setup's creation if larger
 * ({@link singlePassOwnSetupBytes}, on `psiBackend`). Returns the charge where
 * it is over the memory available now. Every run states the partner's value
 * slots and its worst-case memory and time. `envelopeVersion` is the one the
 * key exchange negotiated, or `undefined` on an unencrypted connection.
 */
export function singlePassPartnerShortfall(params: {
  size: SinglePassPartnerSize;
  encrypted: boolean;
  envelopeVersion: number | undefined;
  psiBackend: PsiBackend;
  availableBytes: number;
  log: { info: (message: string) => void };
}): MemoryShortfall | undefined {
  const { size, availableBytes, log } = params;
  const ownSetup = singlePassOwnSetupBytes(size, params.psiBackend);
  const needBytes = Math.max(
    Math.max(
      singlePassInboundPeakBytes(
        size,
        params.encrypted,
        params.envelopeVersion,
      ),
      singlePassOutboundPeakBytes(size),
    ) + ownSetup.maskingIncrementBytes,
    ownSetup.buildPeakBytes,
  );
  const slots = size.partnerValueSlots + size.localValueSlots;
  const minutes = Math.ceil(
    ((slots / 1_000_000) * SINGLE_PASS_WORST_SECONDS_PER_MILLION_SLOTS) / 60,
  );
  log.info(
    `your partner declared ${formatCount(size.partnerValueSlots)} value slots, ` +
      `so it can test up to that many values against yours; at worst this run ` +
      `needs about ${gigabytes(slots * SINGLE_PASS_WORST_BYTES_PER_SLOT)} of ` +
      `memory and ${formatCount(minutes)} minute(s), at rates measured on one ` +
      `machine.`,
  );
  if (needBytes <= availableBytes) return undefined;
  return {
    what:
      `your partner's ${formatCount(size.partnerRecordCount)} records and ` +
      "yours can need",
    needBytes,
    availableBytes,
    limitedBy: "available",
    split: "split the larger input into smaller files",
  };
}

/**
 * What the partner's round may need over what the process has, once the terms
 * are exchanged: `partnerRoundValues` is an upper bound on the values a
 * conforming partner's set for one linkage key holds, weighed beside this
 * party's own input as the pre-contact estimate weighs its own round.
 */
export function partnerRoundShortfall(params: {
  partnerRoundValues: number;
  inputRecords: number;
  sharedColumns?: SharedColumnsSize;
  readings: MemoryReadings;
}): MemoryShortfall | undefined {
  const { needBytes, countsSharedColumns, availableBytes, limitedBy } =
    assessPsiMemory(
      {
        roundElements: params.partnerRoundValues,
        inputRecords: params.inputRecords,
        sharedColumns: params.sharedColumns,
      },
      params.readings,
    );
  if (needBytes <= availableBytes) return undefined;
  return {
    what:
      `matching the up to ${formatCount(params.partnerRoundValues)} values ` +
      "your partner sends for a linkage key" +
      `${countsSharedColumns ? ", with the columns you share," : ""} needs`,
    needBytes,
    countsSharedColumns,
    availableBytes,
    limitedBy,
    split: "ask your partner to split their input into smaller files",
  };
}

/**
 * Main-thread heap limit a single-pass link needs per distinct value of this
 * party's own, in bytes, with the PSI engine in a worker: the line through the
 * smallest passing limits measured at 500,000 and 2,999,990 values, rounded
 * up, which is above the points between.
 */
export const SINGLE_PASS_MAIN_HEAP_BYTES_PER_VALUE = 135;

/** The intercept of that line, in bytes, rounded up. */
export const SINGLE_PASS_MAIN_HEAP_FIXED_BYTES = 120_000_000;

/** The main-thread heap limit a single-pass link over `distinctValues` needs. */
export function singlePassMainHeapNeedBytes(distinctValues: number): number {
  return (
    SINGLE_PASS_MAIN_HEAP_FIXED_BYTES +
    distinctValues * SINGLE_PASS_MAIN_HEAP_BYTES_PER_VALUE
  );
}

/**
 * What a single-pass link's own distinct values may need over this thread's
 * heap limit, before anything is masked.
 */
export function singlePassOwnValuesShortfall(
  distinctValues: number,
  heapLimitBytes: number = getHeapStatistics().heap_size_limit,
): MemoryShortfall | undefined {
  const needBytes = singlePassMainHeapNeedBytes(distinctValues);
  if (needBytes <= heapLimitBytes) return undefined;
  return {
    what: `matching your ${formatCount(distinctValues)} distinct values needs`,
    needBytes,
    availableBytes: heapLimitBytes,
    limitedBy: "heap",
    split: "split the input into smaller files",
  };
}

/**
 * Weigh the memory a partner message needs (`needBytes`, for one of
 * `frameBytes`) against `availableBytes()`: a need over it is a
 * {@link UsageError} with the `partner-message` memory-shortfall cause, marked
 * as stating its own next step so an online setup's step beneath the remedy
 * gives only the key file's part. The file-sync read gate takes it before each
 * read, and the PSI worker before it takes a frame.
 */
export function inboundFrameMemoryCheck(
  availableBytes: () => number = () => process.availableMemory(),
): InboundFrameMemoryCheck {
  return (frameBytes, needBytes) => {
    const available = availableBytes();
    if (needBytes <= available) return;
    const cause: FailureCauseOfKind<"memory-shortfall"> = {
      kind: "memory-shortfall",
      check: "partner-message",
      messageBytes: frameBytes,
      needBytes,
      availableBytes: available,
    };
    throw markStatesItsOwnNextStep(
      markFailureCause(new UsageError(failureCauseSentence(cause)), cause),
    );
  };
}

/** What this process holds, as {@link joinedSetRoomBytes} reads it. */
export interface HeldMemoryReadings {
  /** The host's memory, or the container's limit where it is lower. */
  limitBytes: () => number;
  availableBytes: () => number;
  usage: () => Pick<
    NodeJS.MemoryUsage,
    "rss" | "heapTotal" | "heapUsed" | "arrayBuffers"
  >;
  collectGarbage: () => void;
}

const processMemoryReadings: HeldMemoryReadings = {
  limitBytes: () => {
    const { hostBytes, containerLimitBytes } = readMemory(true);
    return containerLimitBytes ?? hostBytes;
  },
  availableBytes: () => process.availableMemory(),
  usage: () => process.memoryUsage(),
  collectGarbage: () => exposeGc()(),
};

/**
 * The most memory this process can give a set it joins from parts, in bytes:
 * the limit less what it holds that receiving the set cannot free, or the
 * memory available now where that is more. This thread's array buffers are
 * not counted as held, since they include the set's parts already received,
 * nor is its heap's garbage; both make the memory available now read low
 * (docs/spec/TRANSPORT_BOUNDS.md, "A message too large to join").
 */
export function joinedSetRoomBytes(readings: HeldMemoryReadings): number {
  const before = readings.usage();
  readings.collectGarbage();
  const heldBytes =
    Math.max(0, before.rss - before.heapTotal - before.arrayBuffers) +
    readings.usage().heapUsed;
  return Math.max(readings.availableBytes(), readings.limitBytes() - heldBytes);
}

/** How many readings of {@link joinedSetRoomBytes} a refusal rests on. */
export const JOINED_SET_ROOM_READINGS = 4;

/**
 * The wait before each of those readings after the first. A buffer just freed
 * counts as held until it leaves the resident set; how long that takes,
 * measured: docs/spec/TRANSPORT_BOUNDS.md, "A message too large to join".
 */
export const JOINED_SET_READING_GAP_MS = 250;

/**
 * Refuses a partner's set that joining from its parts cannot fit: one whose
 * stated length alone, the least the join takes, is over
 * {@link joinedSetRoomBytes} at every one of {@link JOINED_SET_ROOM_READINGS}
 * readings, with {@link inboundFrameMemoryCheck}'s refusal. A set the memory
 * available now admits is not weighed further, and the first reading with room
 * admits. A connection that ends between readings ends the check with its error.
 */
export function joinedSetMemoryCheck(
  readings: HeldMemoryReadings = processMemoryReadings,
  wait: (ms: number) => Promise<void> = (ms) => sleep(ms),
): JoinedSetCheck {
  return async (setBytes, connectionEnd) => {
    if (setBytes <= readings.availableBytes()) return;
    let roomBytes = joinedSetRoomBytes(readings);
    for (
      let taken = 1;
      setBytes > roomBytes && taken < JOINED_SET_ROOM_READINGS;
      taken++
    ) {
      await wait(JOINED_SET_READING_GAP_MS);
      const ended = connectionEnd();
      if (ended !== undefined) throw ended;
      roomBytes = joinedSetRoomBytes(readings);
    }
    inboundFrameMemoryCheck(() => roomBytes)(setBytes, setBytes);
  };
}

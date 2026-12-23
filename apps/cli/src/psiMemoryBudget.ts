import { getHeapStatistics, setFlagsFromString } from "node:v8";

import {
  MAX_PSI_DECODE_ELEMENTS,
  RoundCapacityError,
  UsageError,
  failureCauseSentence,
  formatCount,
  inboundPsiFramePeakBytes,
  markFailureCause,
  markStatesItsOwnNextStep,
  memoryShortfallFinding,
  webRtcMessageReadBytes,
  webRtcMessageSendBytes,
  webRtcSinglePassHandOffBytes,
  type FailureCauseOfKind,
  type InboundFrameMemoryCheck,
  type MemoryShortfallFailure,
  type PsiBackendSelection,
  type SinglePassPartnerSize,
} from "@alcove/core";

import { readRuntimeEnv, type RuntimeEnvSnapshot } from "./util/runtimeEnv";

// The memory budget a CLI party's PSI round runs under: a heap ceiling sized to
// the largest set the protocol admits, a check, before any network contact,
// that matching this party's own input and holding it fit the memory the
// process has, and the same check against the partner's round once the terms
// are exchanged. The figures, their measurement, and the limits of the checks:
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
export const INPUT_BYTES_PER_RECORD = 1_060;

/**
 * The peak memory a single-pass party reached per value slot of the two
 * parties, in bytes, in the runs that fill the declared width
 * (docs/spec/PROTOCOL.md, What the file-sync limits were measured at): at most
 * 9.78 GB over 10,850,000 slots, on macOS, rounded up. The run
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

/** The memory holding an input of `records` beside a PSI round needs, in bytes. */
export function inputMemoryNeedBytes(records: number): number {
  return records * INPUT_BYTES_PER_RECORD;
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

/**
 * The `--max-old-space-size` value, in MiB, the container entrypoint starts
 * node with, which a unit test holds equal. It limits the main thread's heap
 * as well as the PSI worker's, so it is at least {@link PSI_HEAP_CEILING_MIB}
 * and at least what reading an input of {@link PSI_TARGET_ELEMENTS} records
 * needs.
 */
export const IMAGE_HEAP_LIMIT_MIB = 19_075;

/**
 * The `--max-old-space-size` value, in MiB, to tell an operator whose heap
 * limit is under `needBytes`: {@link IMAGE_HEAP_LIMIT_MIB}, or more when the
 * need is more.
 */
export function suggestedHeapMiB(needBytes: number): number {
  return Math.max(IMAGE_HEAP_LIMIT_MIB, Math.ceil(needBytes / 2 ** 20));
}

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
  /** {@link inputMemoryNeedBytes} of this party's records. */
  inputBytes: number;
  /**
   * What {@link availableBytes} is compared with: the matching and the input,
   * or the matching alone against the heap limit of a PSI worker.
   */
  needBytes: number;
  /** The least of the figures the need is held to. */
  availableBytes: number;
  /** Which figure {@link availableBytes} is. */
  limitedBy: "heap" | "host" | "container";
  /** The readings the assessment was made from. */
  readings: MemoryReadings;
}

/**
 * Compare a round over `roundElements` a side, beside this party's input of
 * `inputRecords`, with the memory `readings` report. The two together are held
 * to the host's memory and the container's limit, and, with the engine on the
 * main thread, to that thread's heap limit. A PSI worker's heap limit is held
 * to the matching alone, and is the figure given where only it is exceeded.
 */
export function assessPsiMemory(
  {
    roundElements,
    inputRecords,
  }: { roundElements: number; inputRecords: number },
  readings: MemoryReadings,
): PsiMemoryAssessment {
  const matchingBytes = psiRoundMemoryNeedBytes(roundElements);
  const inputBytes = inputMemoryNeedBytes(inputRecords);
  const figures = { roundElements, matchingBytes, inputBytes, readings };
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
      availableBytes: readings.engineHeapLimitBytes,
      limitedBy: "heap",
    };
  return { ...figures, needBytes, availableBytes, limitedBy };
}

/** The figures of `assessment` a round's memory-shortfall cause states. */
function roundShortfallFigures(assessment: PsiMemoryAssessment): {
  needBytes: number;
  inputBytes?: number;
  availableBytes: number;
  limitedBy: PsiMemoryAssessment["limitedBy"];
} {
  const { needBytes, matchingBytes, inputBytes, availableBytes, limitedBy } =
    assessment;
  return {
    needBytes,
    ...(needBytes > matchingBytes && { inputBytes }),
    availableBytes,
    limitedBy,
  };
}

/** The `own-round` cause for an `assessment` over this party's records. */
export function ownRoundShortfallCause(
  assessment: PsiMemoryAssessment,
): FailureCauseOfKind<"memory-shortfall"> {
  return memoryShortfallCause({
    check: "own-round",
    records: assessment.roundElements,
    ...roundShortfallFigures(assessment),
  });
}

/** The refusal for an `assessment` over this party's records. */
export function ownRoundShortfallRefusal(
  assessment: PsiMemoryAssessment,
): UsageError {
  const cause = ownRoundShortfallCause(assessment);
  return markFailureCause(new UsageError(failureCauseSentence(cause)), cause);
}

function gigabytes(bytes: number): string {
  return `${(bytes / 1e9).toFixed(2)} GB`;
}

function memoryShortfallCause(
  failure: MemoryShortfallFailure,
): FailureCauseOfKind<"memory-shortfall"> {
  return { kind: "memory-shortfall", ...failure };
}

/**
 * The warning for a run whose memory check found `cause` and that goes on
 * under `--allow-memory-shortfall`. A round or a single-pass task can run out
 * of memory partway through.
 */
export function memoryShortfallOverrideWarning(
  cause: FailureCauseOfKind<"memory-shortfall">,
): string {
  const partway =
    cause.check === "own-values-heap" || cause.check === "partner-message"
      ? ""
      : " partway through";
  return (
    `running with --allow-memory-shortfall: ${memoryShortfallFinding(cause)}. ` +
    `The exchange may run out of memory${partway}, which fails it for both ` +
    "parties."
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
    `${gigabytes(assessment.matchingBytes)} and holding them as its input ` +
    `about ${gigabytes(assessment.inputBytes)}, with host memory ` +
    `${gigabytes(readings.hostBytes)} and ${container}`
  );
}

/**
 * Log this run's memory statement -- at debug when the process has what the
 * matching and the input need, at info when it does not -- and hold the need
 * to what the process has: a need over it is a {@link UsageError} with the `own-round`
 * memory-shortfall cause, or, with `allowShortfall`, a warning passed to
 * `onShortfallWarning` and the run continues. Returns the assessment.
 */
export function checkPsiMemoryBudget(params: {
  records: number;
  allowShortfall: boolean;
  readings: MemoryReadings;
  log: {
    debug: (message: string) => void;
    info: (message: string) => void;
  };
  onShortfallWarning: (message: string) => void;
}): PsiMemoryAssessment {
  const assessment = assessPsiMemory(
    { roundElements: params.records, inputRecords: params.records },
    params.readings,
  );
  if (assessment.needBytes <= assessment.availableBytes) {
    params.log.debug(psiMemoryStatement(assessment));
    return assessment;
  }
  params.log.info(psiMemoryStatement(assessment));
  if (!params.allowShortfall) throw ownRoundShortfallRefusal(assessment);
  params.onShortfallWarning(
    memoryShortfallOverrideWarning(ownRoundShortfallCause(assessment)),
  );
  return assessment;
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
 * What a single-pass run does with the partner's declared size at the terms
 * exchange. Reading the partner's PSI frame, a request with the engine's
 * masking of it, or over WebRTC sending this party's own, is charged
 * ({@link singlePassInboundPeakBytes}, {@link singlePassOutboundPeakBytes});
 * where this party sends, that charge plus what its own setup adds to the
 * masking, or the setup's creation if larger
 * ({@link singlePassOwnSetupBytes}, on `psiBackend`). A charge over the memory
 * available now is a {@link RoundCapacityError} with the `single-pass-partner`
 * memory-shortfall cause, or, with `allowShortfall`, a warning and the run
 * continues. Every run states the partner's value slots and its worst-case
 * memory and time. `envelopeVersion` is the one the key exchange negotiated,
 * or `undefined` on an unencrypted connection.
 */
export function checkSinglePassPartnerMemory(params: {
  size: SinglePassPartnerSize;
  encrypted: boolean;
  envelopeVersion: number | undefined;
  psiBackend: PsiBackend;
  allowShortfall: boolean;
  availableBytes: number;
  log: { info: (message: string) => void };
  onShortfallWarning: (message: string) => void;
}): void {
  const { size, availableBytes, log } = params;
  const inboundBytes = singlePassInboundPeakBytes(
    size,
    params.encrypted,
    params.envelopeVersion,
  );
  const outboundBytes = singlePassOutboundPeakBytes(size);
  const partnerShareBytes = Math.max(inboundBytes, outboundBytes);
  const ownSetup = singlePassOwnSetupBytes(size, params.psiBackend);
  const maskingNeedBytes = partnerShareBytes + ownSetup.maskingIncrementBytes;
  const buildPeakBinds = ownSetup.buildPeakBytes > maskingNeedBytes;
  const needBytes = Math.max(maskingNeedBytes, ownSetup.buildPeakBytes);
  if (needBytes > availableBytes) {
    const decode = size.inboundFrameUse === "decode";
    const cause = memoryShortfallCause(
      buildPeakBinds
        ? {
            check: "single-pass-partner",
            partnerRecords: size.partnerRecordCount,
            task: "masking-own-values",
            taskBytes: ownSetup.buildPeakBytes,
            availableBytes,
          }
        : {
            check: "single-pass-partner",
            partnerRecords: size.partnerRecordCount,
            task:
              outboundBytes <= inboundBytes
                ? decode
                  ? "reading-and-masking"
                  : "reading"
                : decode
                  ? "sending-reply"
                  : "sending-values",
            taskBytes: partnerShareBytes,
            ...(ownSetup.maskingIncrementBytes > 0 && {
              ownMaskingBytes: ownSetup.maskingIncrementBytes,
            }),
            availableBytes,
          },
    );
    if (!params.allowShortfall)
      throw markFailureCause(
        new RoundCapacityError(failureCauseSentence(cause), "terms-exchange"),
        cause,
      );
    params.onShortfallWarning(memoryShortfallOverrideWarning(cause));
  }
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
}

/**
 * Hold the partner's round to what the process has, once the terms are
 * exchanged: `partnerRoundValues` is an upper bound on the values a
 * conforming partner's set for one linkage key holds, weighed beside this
 * party's own `inputRecords` as the pre-contact check weighs its own round. A
 * need over it is a {@link RoundCapacityError} with the
 * `partner-round` memory-shortfall cause, or, with `allowShortfall`, a
 * warning passed to `onShortfallWarning` and the run continues.
 */
export function checkPartnerRoundMemory(params: {
  partnerRoundValues: number;
  inputRecords: number;
  allowShortfall: boolean;
  readings: MemoryReadings;
  onShortfallWarning: (message: string) => void;
}): PsiMemoryAssessment {
  const assessment = assessPsiMemory(
    {
      roundElements: params.partnerRoundValues,
      inputRecords: params.inputRecords,
    },
    params.readings,
  );
  if (assessment.needBytes <= assessment.availableBytes) return assessment;
  const cause = memoryShortfallCause({
    check: "partner-round",
    partnerValues: assessment.roundElements,
    ...roundShortfallFigures(assessment),
  });
  if (!params.allowShortfall)
    throw markFailureCause(
      new RoundCapacityError(failureCauseSentence(cause), "terms-exchange"),
      cause,
    );
  params.onShortfallWarning(memoryShortfallOverrideWarning(cause));
  return assessment;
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
 * Hold a single-pass link's own distinct values to this thread's heap limit,
 * before anything is masked: a need over it is a {@link UsageError} with the
 * `own-values-heap` memory-shortfall cause, whose CLI remedy names the
 * `--max-old-space-size` that fits ({@link suggestedHeapMiB}), or, with
 * `allowShortfall`, a warning passed to `onShortfallWarning` and the run
 * continues.
 */
export function checkSinglePassOwnValuesHeap(params: {
  distinctValues: number;
  allowShortfall: boolean;
  onShortfallWarning: (message: string) => void;
  heapLimitBytes?: number;
}): void {
  const needBytes = singlePassMainHeapNeedBytes(params.distinctValues);
  const limit = params.heapLimitBytes ?? getHeapStatistics().heap_size_limit;
  if (needBytes <= limit) return;
  const cause = memoryShortfallCause({
    check: "own-values-heap",
    distinctValues: params.distinctValues,
    needBytes,
    heapLimitBytes: limit,
    suggestedHeapMiB: suggestedHeapMiB(needBytes),
  });
  if (!params.allowShortfall) throw memoryShortfallStatingItsStep(cause);
  params.onShortfallWarning(memoryShortfallOverrideWarning(cause));
}

/**
 * The {@link UsageError} for a shortfall found partway through a run, marked
 * as stating its own next step so an online setup's step beneath the remedy
 * gives only the key file's part.
 */
function memoryShortfallStatingItsStep(
  cause: FailureCauseOfKind<"memory-shortfall">,
): UsageError {
  return markStatesItsOwnNextStep(
    markFailureCause(new UsageError(failureCauseSentence(cause)), cause),
  );
}

/**
 * Weigh the memory a partner message needs (`needBytes`, for one of
 * `frameBytes`) against `availableBytes()`, by default
 * `process.availableMemory()`: a need over it is a {@link UsageError} with the
 * `partner-message` memory-shortfall cause, or,
 * with `allowShortfall`, a warning passed to `onShortfallWarning` and the run
 * continues. The file-sync read gate takes it before each read, and the PSI
 * worker before it takes a frame. Each check warns on its first shortfall only.
 */
export function inboundFrameMemoryCheck(params: {
  allowShortfall: boolean;
  onShortfallWarning: (message: string) => void;
  availableBytes?: () => number;
}): InboundFrameMemoryCheck {
  const availableBytes =
    params.availableBytes ?? (() => process.availableMemory());
  let warned = false;
  return (frameBytes, needBytes) => {
    const available = availableBytes();
    if (needBytes <= available) return;
    const cause = memoryShortfallCause({
      check: "partner-message",
      messageBytes: frameBytes,
      needBytes,
      availableBytes: available,
    });
    if (!params.allowShortfall) throw memoryShortfallStatingItsStep(cause);
    if (warned) return;
    warned = true;
    params.onShortfallWarning(memoryShortfallOverrideWarning(cause));
  };
}

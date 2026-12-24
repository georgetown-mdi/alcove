import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { MAX_PSI_DECODE_ELEMENTS } from "@alcove/core/connection/frameSize";
import {
  INBOUND_FRAME_MEMORY_MULTIPLES,
  WEBRTC_PART_MEMORY_MULTIPLES,
  type InboundPsiFrameUse,
} from "@alcove/core/connection/inboundFrameMemory";
import {
  RoundCapacityError,
  UsageError,
  statesItsOwnNextStep,
} from "@alcove/errors/errors";
import { failureCauseOf } from "@alcove/core/failureCause";

import {
  assessPsiMemory,
  checkPartnerRoundMemory,
  checkSinglePassOwnValuesHeap,
  checkSinglePassPartnerMemory,
  checkPsiMemoryBudget,
  IMAGE_HEAP_LIMIT_MIB,
  inboundFrameMemoryCheck,
  INPUT_BYTES_PER_RECORD,
  inputMemoryNeedBytes,
  PSI_HEAP_CEILING_BYTES,
  PSI_HEAP_CEILING_MIB,
  PSI_ROUND_BYTES_PER_ELEMENT,
  PSI_ROUND_FIXED_BYTES,
  PSI_TARGET_ELEMENTS,
  PSI_WORKER_HEAP_BYTES_PER_ELEMENT,
  PSI_WORKER_HEAP_FIXED_BYTES,
  psiMemoryStatement,
  psiRoundMemoryNeedBytes,
  psiWorkerHeapNeedBytes,
  readMemory,
  SINGLE_PASS_MAIN_HEAP_BYTES_PER_VALUE,
  SINGLE_PASS_MAIN_HEAP_FIXED_BYTES,
  SINGLE_PASS_OWN_SETUP_COST,
  singlePassMainHeapNeedBytes,
  singlePassOwnSetupBytes,
  type MemoryReadings,
  type PsiBackend,
} from "../../src/psiMemoryBudget";
import { startPsiWorkerThread } from "../../src/psiWorkerHost";
import { renderFailureForOperator } from "../../src/util/exit";

// A refusal as the CLI shows it: the catalog's sentence, then its remedy.
function shown(refusal: unknown): string {
  expect(failureCauseOf(refusal)?.kind).toBe("memory-shortfall");
  return renderFailureForOperator(refusal);
}

// What `run` throws, as the CLI shows it.
function shownThrown(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return shown(error);
  }
  throw new Error("expected a refusal");
}

const REPO_ROOT = path.resolve(__dirname, "../../../..");
const ENTRYPOINT = path.join(REPO_ROOT, "docker-entrypoint.sh");
const NATIVE_LAUNCHER = path.join(
  REPO_ROOT,
  "native/windows/launcher/alcove.c",
);

function statedHeapCeilings(file: string): number[] {
  const text = fs.readFileSync(file, "utf8");
  return [...text.matchAll(/--max-old-space-size=(\d+)/g)].map((match) =>
    Number(match[1]),
  );
}

const scratchDirs: string[] = [];
afterEach(() => {
  for (const dir of scratchDirs.splice(0)) fs.rmSync(dir, { recursive: true });
});

function scratchDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-heap-"));
  scratchDirs.push(dir);
  return dir;
}

// A worker entry that reports its own heap limit to its parent and exits.
const HEAP_REPORTING_WORKER = `
const { getHeapStatistics } = require("node:v8");
const { parentPort } = require("node:worker_threads");
parentPort.postMessage(getHeapStatistics().heap_size_limit);
`;

describe("the budget", () => {
  it("derives the ceiling from the measured cost at the 2^24 target", () => {
    expect(PSI_TARGET_ELEMENTS).toBe(16_777_216);
    expect(PSI_ROUND_BYTES_PER_ELEMENT).toBe(307);
    expect(PSI_ROUND_FIXED_BYTES).toBe(358_000_000);
    expect(PSI_HEAP_CEILING_BYTES).toBe(5_508_605_312);
    expect(PSI_HEAP_CEILING_MIB).toBe(5_254);
    expect(PSI_HEAP_CEILING_MIB * 2 ** 20).toBeGreaterThanOrEqual(
      PSI_HEAP_CEILING_BYTES,
    );
  });

  it("holds the heap ceiling to what a round at the protocol's per-set maximum needs", () => {
    expect(PSI_TARGET_ELEMENTS).toBe(MAX_PSI_DECODE_ELEMENTS);
    expect(PSI_HEAP_CEILING_BYTES).toBeGreaterThanOrEqual(
      psiRoundMemoryNeedBytes(MAX_PSI_DECODE_ELEMENTS),
    );
  });

  it("needs the fixed part plus the per-element cost", () => {
    expect(psiRoundMemoryNeedBytes(0)).toBe(358_000_000);
    expect(psiRoundMemoryNeedBytes(1_000)).toBe(358_307_000);
  });

  // Each party's peak in the whole runs the input's figure covers:
  // docs/spec/FILE_SYNC_MEMORY.md, "The input beside the round".
  it.each([
    ["starter", 2_000_000, 3_007_074_304],
    ["joiner", 2_000_000, 3_032_420_352],
    ["starter", 2_000_000, 2_945_327_104],
    ["joiner", 2_000_000, 2_966_728_704],
    ["starter", 4_000_000, 5_336_178_688],
    ["joiner", 4_000_000, 5_246_492_672],
  ])(
    "covers the %s's peak in a whole run over %i records, %i bytes",
    (_party, records, peakBytes) => {
      expect(
        psiRoundMemoryNeedBytes(records) + inputMemoryNeedBytes(records),
      ).toBeGreaterThanOrEqual(peakBytes);
    },
  );

  it("counts the matching and the input a record", () => {
    const { matchingBytes, inputBytes, needBytes } = assessPsiMemory(
      { roundElements: 3_000, inputRecords: 1_000 },
      {
        engineHeapLimitBytes: 20e9,
        engineInWorker: true,
        mainThreadHeapLimitBytes: 20e9,
        hostBytes: 64e9,
        containerLimitBytes: undefined,
      },
    );
    expect(matchingBytes).toBe(psiRoundMemoryNeedBytes(3_000));
    expect(inputBytes).toBe(1_000 * INPUT_BYTES_PER_RECORD);
    expect(needBytes).toBe(matchingBytes + inputBytes);
  });

  it("takes the least of host memory, the container limit and, with no worker, the heap limit", () => {
    const round = { roundElements: 10, inputRecords: 10 };
    const readings: MemoryReadings = {
      engineHeapLimitBytes: 20e9,
      engineInWorker: false,
      mainThreadHeapLimitBytes: 20e9,
      hostBytes: 64e9,
      containerLimitBytes: 8e9,
    };
    expect(assessPsiMemory(round, readings)).toMatchObject({
      availableBytes: 8e9,
      limitedBy: "container",
    });
    expect(
      assessPsiMemory(round, { ...readings, containerLimitBytes: undefined }),
    ).toMatchObject({ availableBytes: 20e9, limitedBy: "heap" });
    expect(
      assessPsiMemory(round, {
        ...readings,
        hostBytes: 4e9,
        containerLimitBytes: undefined,
      }),
    ).toMatchObject({ availableBytes: 4e9, limitedBy: "host" });
  });

  it("holds a worker's heap limit to the matching alone, and the main thread's to the input too", () => {
    const records = 1_000_000;
    const round = { roundElements: records, inputRecords: records };
    const matching = psiRoundMemoryNeedBytes(records);
    const readings: MemoryReadings = {
      engineHeapLimitBytes: matching,
      engineInWorker: true,
      mainThreadHeapLimitBytes: 20e9,
      hostBytes: 64e9,
      containerLimitBytes: undefined,
    };
    expect(assessPsiMemory(round, readings)).toMatchObject({
      needBytes: matching + inputMemoryNeedBytes(records),
      availableBytes: 64e9,
      limitedBy: "host",
    });
    expect(
      assessPsiMemory(round, {
        ...readings,
        engineHeapLimitBytes: matching - 1,
      }),
    ).toMatchObject({
      needBytes: matching,
      availableBytes: matching - 1,
      limitedBy: "heap",
    });
    expect(
      assessPsiMemory(round, { ...readings, engineInWorker: false }),
    ).toMatchObject({
      needBytes: matching + inputMemoryNeedBytes(records),
      availableBytes: matching,
      limitedBy: "heap",
    });
  });
});

describe("the readings", () => {
  const snapshot = {
    nodeVersion: "v26.10.0",
    hostMemBytes: 25e9,
    heapLimitBytes: 4_395_630_592,
    constrainedMemBytes: 2 ** 64,
  };

  it("takes the raised limit when the engine runs in a worker", () => {
    expect(readMemory(true, snapshot)).toEqual({
      engineHeapLimitBytes: PSI_HEAP_CEILING_MIB * 2 ** 20,
      engineInWorker: true,
      mainThreadHeapLimitBytes: 4_395_630_592,
      hostBytes: 25e9,
      containerLimitBytes: undefined,
    });
  });

  it("takes the process's own limit when the engine runs on this thread", () => {
    expect(readMemory(false, snapshot).engineHeapLimitBytes).toBe(
      4_395_630_592,
    );
  });

  it("keeps a larger limit the process was started with", () => {
    expect(
      readMemory(true, { ...snapshot, heapLimitBytes: 40e9 })
        .engineHeapLimitBytes,
    ).toBe(40e9);
  });

  it("counts a container limit only below the host's memory", () => {
    expect(
      readMemory(true, { ...snapshot, constrainedMemBytes: 8e9 })
        .containerLimitBytes,
    ).toBe(8e9);
    expect(
      readMemory(true, { ...snapshot, constrainedMemBytes: 0 })
        .containerLimitBytes,
    ).toBeUndefined();
  });
});

describe("the check", () => {
  const smallHost: MemoryReadings = {
    engineHeapLimitBytes: 4_395_630_592,
    engineInWorker: false,
    mainThreadHeapLimitBytes: 4_395_630_592,
    hostBytes: 2e9,
    containerLimitBytes: 512e6,
  };

  function run(records: number, allowShortfall: boolean) {
    const debugs: string[] = [];
    const infos: string[] = [];
    const warnings: string[] = [];
    const outcome = (() => {
      try {
        return checkPsiMemoryBudget({
          records,
          allowShortfall,
          readings: smallHost,
          log: {
            debug: (m) => debugs.push(m),
            info: (m) => infos.push(m),
          },
          onShortfallWarning: (m) => warnings.push(m),
        });
      } catch (error) {
        return error;
      }
    })();
    return { outcome, debugs, infos, warnings };
  }

  it("passes a small input on a small container, stating the figures once at debug", () => {
    const { outcome, debugs, infos, warnings } = run(1_000, false);
    expect(outcome).not.toBeInstanceOf(Error);
    expect(warnings).toEqual([]);
    expect(infos).toEqual([]);
    expect(debugs).toEqual([
      "memory: the PSI engine runs on this process's main thread under a " +
        "heap limit of 4.40 GB; matching this run's 1,000 records needs " +
        "about 0.36 GB and holding them as its input about 0.00 GB, with " +
        "host memory 2.00 GB and container memory limit 0.51 GB",
    ]);
  });

  // The installed CLI's two threads: the worker at the ceiling the flag sets,
  // and the main thread at whatever limit it measures.
  const inWorker = (mainThreadHeapLimitBytes: number): MemoryReadings => ({
    engineHeapLimitBytes: PSI_HEAP_CEILING_MIB * 2 ** 20,
    engineInWorker: true,
    mainThreadHeapLimitBytes,
    hostBytes: 64e9,
    containerLimitBytes: undefined,
  });

  it("states both threads' limits", () => {
    const statement = psiMemoryStatement(
      assessPsiMemory(
        { roundElements: 1_000, inputRecords: 1_000 },
        inWorker(20_102_250_496),
      ),
    );
    expect(statement).toBe(
      "memory: the PSI engine runs in a worker thread under a heap limit of " +
        "5.51 GB, and this process's main thread, which reads the input, " +
        "under 20.10 GB; matching this run's 1,000 records needs about " +
        "0.36 GB and holding them as its input about 0.00 GB, with host " +
        "memory 64.00 GB and no container memory limit",
    );
  });

  it("states the main thread's limit as measured, below the ceiling too", () => {
    const statement = psiMemoryStatement(
      assessPsiMemory(
        { roundElements: 1_000, inputRecords: 1_000 },
        inWorker(4_395_630_592),
      ),
    );
    expect(statement).toContain("under 4.40 GB; matching");
  });

  it("refuses a run short of memory, naming both parts of the need and the override", () => {
    const { outcome, infos, warnings } = run(2_000_000, false);
    expect(outcome).toBeInstanceOf(UsageError);
    expect(shown(outcome)).toBe(
      "This run needs about 0.97 GB of memory to match its 2,000,000 " +
        "records, plus 2.12 GB to hold them as its input, 3.09 GB in all, " +
        "and this process has 0.51 GB (its container's memory limit), so " +
        "nothing was sent.\nGive the run more memory - a larger host, or a " +
        "larger docker run --memory - or split the input into smaller files " +
        "and run one exchange for each. Pass --allow-memory-shortfall to run " +
        "anyway; the exchange may then run out of memory partway through, " +
        "which fails it for both parties.",
    );
    expect(infos).toHaveLength(1);
    expect(warnings).toEqual([]);
  });

  it("warns instead under the override, and still states the figures", () => {
    const { outcome, infos, warnings } = run(2_000_000, true);
    expect(outcome).not.toBeInstanceOf(Error);
    expect(infos).toHaveLength(1);
    expect(warnings).toEqual([
      "running with --allow-memory-shortfall: this run needs about 0.97 GB " +
        "of memory to match its 2,000,000 records, plus 2.12 GB to hold " +
        "them as its input, 3.09 GB in all, and this process has 0.51 GB " +
        "(its container's memory limit). The exchange may run out of memory partway through, which fails it for both " +
        "parties.",
    ]);
  });
});

describe("the partner's round", () => {
  const smallHost: MemoryReadings = {
    engineHeapLimitBytes: 4_395_630_592,
    engineInWorker: false,
    mainThreadHeapLimitBytes: 4_395_630_592,
    hostBytes: 2e9,
    containerLimitBytes: 512e6,
  };

  function run(
    partnerRoundValues: number,
    allowShortfall: boolean,
    inputRecords = 1_000_000,
  ) {
    const warnings: string[] = [];
    let outcome: unknown;
    try {
      outcome = checkPartnerRoundMemory({
        partnerRoundValues,
        inputRecords,
        allowShortfall,
        readings: smallHost,
        onShortfallWarning: (m) => warnings.push(m),
      });
    } catch (error) {
      outcome = error;
    }
    return { outcome, warnings };
  }

  it("passes a partner round the process has memory for", () => {
    const { outcome, warnings } = run(1_000, false, 1_000);
    expect(outcome).not.toBeInstanceOf(Error);
    expect(warnings).toEqual([]);
  });

  it("counts this party's own input beside the partner's round", () => {
    expect(run(1_000, false, 1_000_000).outcome).toBeInstanceOf(
      RoundCapacityError,
    );
  });

  it("refuses a partner round short of memory as this party's capacity, naming both figures and the remedies", () => {
    const { outcome, warnings } = run(2_000_000, false);
    expect(outcome).toBeInstanceOf(RoundCapacityError);
    expect(outcome).toBeInstanceOf(UsageError);
    expect(shown(outcome)).toBe(
      "Your partner's set for one linkage key can hold up to 2,000,000 " +
        "values, matching that many needs about 0.97 GB of memory, plus " +
        "1.06 GB to hold your own input, 2.03 GB in all, and this process " +
        "has 0.51 GB (its container's memory limit), so the exchange stopped before any linkage key was sent and told your " +
        "partner.\nRun the exchange on a host with more memory, or with a " +
        "larger docker run --memory, or ask your partner to split their " +
        "input into smaller files and run one exchange for each. Pass " +
        "--allow-memory-shortfall to run anyway; the exchange may then run " +
        "out of memory partway through, which fails it for both parties.",
    );
    expect(warnings).toEqual([]);
  });

  it("passes the per-set maximum on a host with exactly the memory a round of it and this party's input need", () => {
    // The core figure is held to the per-set maximum, so a host sized for it
    // admits every partner.
    const need =
      psiRoundMemoryNeedBytes(MAX_PSI_DECODE_ELEMENTS) +
      inputMemoryNeedBytes(1_000_000);
    const warnings: string[] = [];
    expect(() =>
      checkPartnerRoundMemory({
        partnerRoundValues: MAX_PSI_DECODE_ELEMENTS,
        inputRecords: 1_000_000,
        allowShortfall: false,
        readings: {
          engineHeapLimitBytes: need,
          engineInWorker: false,
          mainThreadHeapLimitBytes: need,
          hostBytes: need,
          containerLimitBytes: undefined,
        },
        onShortfallWarning: (m) => warnings.push(m),
      }),
    ).not.toThrow();
    expect(warnings).toEqual([]);
  });

  it("warns instead under the override", () => {
    const { outcome, warnings } = run(2_000_000, true);
    expect(outcome).not.toBeInstanceOf(Error);
    expect(warnings).toEqual([
      "running with --allow-memory-shortfall: your partner's set for one " +
        "linkage key can hold up to 2,000,000 values, matching that many " +
        "needs about 0.97 GB of memory, plus 1.06 GB to hold your own " +
        "input, 2.03 GB in all, and this process has 0.51 GB (its container's memory limit). The exchange may run out of memory " +
        "partway through, which fails it for both parties.",
    ]);
  });
});

describe("the limit reaches the thread that runs the engine", () => {
  it("raises the PSI worker's heap to the ceiling", async () => {
    const entry = path.join(scratchDir(), "worker.cjs");
    fs.writeFileSync(entry, HEAP_REPORTING_WORKER);
    const worker = startPsiWorkerThread(entry, {
      role: "starter",
      id: "heap-probe",
      backend: "wasm",
      mode: "identifier-revealing",
    });
    const limit = await new Promise<number>((resolve, reject) => {
      worker.once("message", (value: number) => resolve(value));
      worker.once("error", reject);
    });
    await worker.terminate();
    expect(limit).toBeGreaterThanOrEqual(PSI_HEAP_CEILING_BYTES);
  });

  it("states the images' heap limit, at least the ceiling, in the image entrypoint", () => {
    expect(statedHeapCeilings(ENTRYPOINT)).toEqual([IMAGE_HEAP_LIMIT_MIB]);
    expect(IMAGE_HEAP_LIMIT_MIB).toBeGreaterThanOrEqual(PSI_HEAP_CEILING_MIB);
  });

  it("states the images' heap limit in the native Windows launcher", () => {
    const image = statedHeapCeilings(ENTRYPOINT);
    expect(image).toHaveLength(1);
    expect(statedHeapCeilings(NATIVE_LAUNCHER)).toEqual(image);
  });

  // The real entrypoint under the real shell, with a `node` on PATH that runs
  // the real Node on a probe instead of the CLI or the console server, which
  // exist only in the image: the probe reports the heap limit of its main
  // thread and of a worker, and the NODE_OPTIONS it was started with.
  function runEntrypoint(
    nodeOptions: string | undefined,
    role: "exchange" | "serve" = "exchange",
  ): {
    main: number;
    worker: number;
    nodeOptions: string | null;
  } {
    const dir = scratchDir();
    const probe = path.join(dir, "probe.cjs");
    fs.writeFileSync(
      probe,
      `
const { getHeapStatistics } = require("node:v8");
const { Worker } = require("node:worker_threads");
const worker = new Worker(${JSON.stringify(
        HEAP_REPORTING_WORKER,
      )}, { eval: true });
worker.once("message", (limit) => {
  process.stdout.write(JSON.stringify({
    main: getHeapStatistics().heap_size_limit,
    worker: limit,
    nodeOptions: process.env.NODE_OPTIONS ?? null,
  }));
  worker.terminate();
});
`,
    );
    const stub = path.join(dir, "node");
    fs.writeFileSync(
      stub,
      `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(probe)}\n`,
    );
    fs.chmodSync(stub, 0o755);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: `${dir}${path.delimiter}${process.env.PATH ?? ""}`,
    };
    delete env.NODE_OPTIONS;
    if (nodeOptions !== undefined) env.NODE_OPTIONS = nodeOptions;
    const result = spawnSync("/bin/sh", [ENTRYPOINT, role], {
      encoding: "utf8",
      env,
    });
    expect(result.status, result.stderr).toBe(0);
    return JSON.parse(result.stdout) as {
      main: number;
      worker: number;
      nodeOptions: string | null;
    };
  }

  it.skipIf(process.platform === "win32")(
    "reaches the main thread and the worker in the image",
    () => {
      const limits = runEntrypoint(undefined);
      expect(limits.main).toBeGreaterThanOrEqual(
        IMAGE_HEAP_LIMIT_MIB * 2 ** 20,
      );
      expect(limits.worker).toBeGreaterThanOrEqual(
        IMAGE_HEAP_LIMIT_MIB * 2 ** 20,
      );
    },
  );

  it.skipIf(process.platform === "win32")(
    "yields to a larger limit the container is started with",
    () => {
      const limits = runEntrypoint("--max-old-space-size=30000");
      expect(limits.main).toBeGreaterThanOrEqual(30_000 * 2 ** 20);
      expect(limits.worker).toBeGreaterThanOrEqual(30_000 * 2 ** 20);
    },
  );

  // The console server passes its NODE_OPTIONS on to each CLI process it
  // starts, so the limit reaches a console-started exchange through it.
  it.skipIf(process.platform === "win32")(
    "reaches the console server, ahead of the container's own NODE_OPTIONS",
    () => {
      const started = runEntrypoint(undefined, "serve");
      expect(started.nodeOptions).toBe(
        `--max-old-space-size=${IMAGE_HEAP_LIMIT_MIB}`,
      );
      expect(started.main).toBeGreaterThanOrEqual(
        IMAGE_HEAP_LIMIT_MIB * 2 ** 20,
      );
      expect(
        runEntrypoint("--max-old-space-size=30000", "serve").nodeOptions,
      ).toBe(
        `--max-old-space-size=${IMAGE_HEAP_LIMIT_MIB} --max-old-space-size=30000`,
      );
    },
  );
});

describe("the single-pass partner size at the terms exchange", () => {
  const OWN_SLOTS = 350_000;
  const ownSetupCharges = (psiBackend: PsiBackend) => ({
    buildPeak:
      OWN_SLOTS *
      SINGLE_PASS_OWN_SETUP_COST[psiBackend].buildPeakBytesPerElement,
    maskingIncrement:
      OWN_SLOTS *
      SINGLE_PASS_OWN_SETUP_COST[psiBackend].maskingIncrementBytesPerElement,
  });
  const run = (
    params: {
      irreducibleReplyBytes?: number;
      inboundFrameBytes?: number;
      inboundFrameUse?: InboundPsiFrameUse;
      encrypted?: boolean;
      envelopeVersion?: number;
      psiBackend?: PsiBackend;
      webRtc?: {
        partBytes: number;
        outboundFrameBytes: number;
        inboundInParts: boolean;
      };
    },
    availableBytes: number,
    allowShortfall = false,
  ) => {
    const lines: Array<string> = [];
    const shortfall: Array<string> = [];
    checkSinglePassPartnerMemory({
      size: {
        partnerValueSlots: 10_500_000,
        localValueSlots: OWN_SLOTS,
        partnerRecordCount: 150_000,
        irreducibleReplyBytes: params.irreducibleReplyBytes ?? 0,
        inboundFrameBytes: params.inboundFrameBytes ?? 0,
        inboundFrameUse: params.inboundFrameUse ?? "stream",
        ...(params.webRtc === undefined ? {} : { webRtc: params.webRtc }),
      },
      encrypted: params.encrypted ?? true,
      envelopeVersion: params.envelopeVersion,
      psiBackend: params.psiBackend ?? "native",
      allowShortfall,
      availableBytes,
      log: { info: (message) => lines.push(message) },
      onShortfallWarning: (message) => shortfall.push(message),
    });
    return { lines, shortfall };
  };

  it("states the partner's value slots and the worst case on a run that fits", () => {
    const { lines, shortfall } = run(
      { irreducibleReplyBytes: 15_000_000 },
      15_000_000,
    );
    expect(shortfall).toEqual([]);
    expect(lines).toEqual([
      "your partner declared 10,500,000 value slots, so it can test up to " +
        "that many values against yours; at worst this run needs about " +
        "10.85 GB of memory and 16 minute(s), at rates measured on one machine.",
    ]);
  });

  it("refuses a reply whose index table alone cannot fit what is available", () => {
    const over = () => run({ irreducibleReplyBytes: 15_000_001 }, 15_000_000);
    expect(over).toThrow(RoundCapacityError);
    expect(shownThrown(over)).toMatch(
      /could take up to 0\.0\d GB of memory, but this machine has 0\.0\d GB available now.*--allow-memory-shortfall/s,
    );
  });

  // A reply read with its decryption under each envelope version, a reply
  // read without it and handed to the worker, and a request the worker masks,
  // with what this party's own setup of 350,000 value slots
  // adds to the masking. Version 1 opens a frame in one call, at four times its
  // size; version 2 one chunk at a time, at its size and the 101,023,744 bytes
  // the chunked open peaked at, as the file-sync read gate charges it. At 40 MB
  // the read is the larger charge, and at 100 MB under version 2 the hand-off
  // is.
  const SINGLE_CALL_ENVELOPE = 1;
  const CHUNKED_ENVELOPE = 2;
  it.each([
    [
      "a 40 MB encrypted reply under envelope version 1",
      40_000_000,
      "stream",
      true,
      SINGLE_CALL_ENVELOPE,
      160_000_000,
    ],
    [
      "a 40 MB encrypted reply under envelope version 2",
      40_000_000,
      "stream",
      true,
      CHUNKED_ENVELOPE,
      141_023_744,
    ],
    [
      "a 40 MB encrypted reply before a version is negotiated",
      40_000_000,
      "stream",
      true,
      undefined,
      160_000_000,
    ],
    [
      "a 100 MB encrypted reply under envelope version 1",
      100_000_000,
      "stream",
      true,
      SINGLE_CALL_ENVELOPE,
      400_000_000,
    ],
    [
      "a 100 MB encrypted reply under envelope version 2",
      100_000_000,
      "stream",
      true,
      CHUNKED_ENVELOPE,
      220_000_000,
    ],
    [
      "a 100 MB unencrypted reply",
      100_000_000,
      "stream",
      false,
      undefined,
      220_000_000,
    ],
    [
      "a 100 MB encrypted request under envelope version 1",
      100_000_000,
      "decode",
      true,
      SINGLE_CALL_ENVELOPE,
      400_000_000 + ownSetupCharges("native").maskingIncrement,
    ],
    [
      "a 100 MB encrypted request under envelope version 2",
      100_000_000,
      "decode",
      true,
      CHUNKED_ENVELOPE,
      400_000_000 + ownSetupCharges("native").maskingIncrement,
    ],
  ] as const)(
    "weighs %s the counts allow at the measured multiples",
    (
      _what,
      inboundFrameBytes,
      inboundFrameUse,
      encrypted,
      envelopeVersion,
      needBytes,
    ) => {
      const size = {
        inboundFrameBytes,
        inboundFrameUse,
        encrypted,
        envelopeVersion,
      };
      expect(() => run(size, needBytes)).not.toThrow();
      expect(() => run(size, needBytes - 1)).toThrow(RoundCapacityError);
    },
  );

  // Over WebRTC a message is read and sent in parts: the message and the
  // measured multiple of one part, the part being the smaller of the message
  // and the part size.
  const PART = 100_000_000;
  it.each([
    [
      "a reply read in parts, past one part",
      {
        inboundFrameBytes: 200_000_000,
        outboundFrameBytes: 1_000,
        inboundInParts: true,
      },
      200_000_000 + WEBRTC_PART_MEMORY_MULTIPLES.read * PART,
    ],
    [
      "a reply read in parts and handed to the worker whole",
      {
        inboundFrameBytes: 600_000_000,
        outboundFrameBytes: 1_000,
        inboundInParts: true,
      },
      600_000_000 +
        (INBOUND_FRAME_MEMORY_MULTIPLES.workerClone +
          INBOUND_FRAME_MEMORY_MULTIPLES.streamedSetup) *
          600_000_000,
    ],
    [
      "a reply read in one part",
      {
        inboundFrameBytes: 40_000_000,
        outboundFrameBytes: 1_000,
        inboundInParts: false,
      },
      Math.max(
        40_000_000 + WEBRTC_PART_MEMORY_MULTIPLES.read * 40_000_000,
        40_000_000 + INBOUND_FRAME_MEMORY_MULTIPLES.copiedReply * 40_000_000,
      ),
    ],
    [
      "a reply this party sends in parts",
      {
        inboundFrameBytes: 1_000,
        outboundFrameBytes: 900_000_000,
        inboundInParts: false,
      },
      900_000_000 + WEBRTC_PART_MEMORY_MULTIPLES.send * PART,
    ],
  ] as const)(
    "weighs %s over WebRTC at the measured part multiples",
    (_what, webRtc, needBytes) => {
      const size = {
        inboundFrameBytes: webRtc.inboundFrameBytes,
        inboundFrameUse: "stream" as const,
        envelopeVersion: 2,
        webRtc: {
          partBytes: PART,
          outboundFrameBytes: webRtc.outboundFrameBytes,
          inboundInParts: webRtc.inboundInParts,
        },
      };
      expect(() => run(size, needBytes)).not.toThrow();
      expect(() => run(size, needBytes - 1)).toThrow(RoundCapacityError);
    },
  );

  it.each([
    ["decode", "sending your reply"],
    ["stream", "sending your values"],
  ] as const)(
    "names what this party sends when sending it is the larger need (%s)",
    (inboundFrameUse, what) => {
      expect(() =>
        run(
          {
            inboundFrameBytes: 1_000,
            inboundFrameUse,
            webRtc: {
              partBytes: PART,
              outboundFrameBytes: 900_000_000,
              inboundInParts: false,
            },
          },
          1_000_000_000,
        ),
      ).toThrow(`declared 150,000 records, and ${what} could take up`);
    },
  );

  it("refuses with one plain message naming the override", () => {
    expect(
      shownThrown(() =>
        run(
          { inboundFrameBytes: 500_000_000, inboundFrameUse: "stream" },
          1_200_000_000,
        ),
      ),
    ).toBe(
      "Your partner declared 150,000 records, and reading what they send " +
        "could take up to 2.00 GB of memory, but this machine has 1.20 GB " +
        "available now, so the exchange stopped before any value was masked " +
        "and told your partner.\nRun the exchange on a host with more memory, " +
        "or ask your partner to split their input into smaller files and run " +
        "one exchange for each. Pass --allow-memory-shortfall to run anyway; " +
        "the exchange may then run out of memory partway through, which " +
        "fails it for both parties.",
    );
  });

  it("runs past that refusal under --allow-memory-shortfall, and still states the worst case", () => {
    const { lines, shortfall } = run(
      { irreducibleReplyBytes: 15_000_001 },
      15_000_000,
      true,
    );
    expect(shortfall).toHaveLength(1);
    expect(shortfall[0]).toMatch(/^running with --allow-memory-shortfall: /);
    expect(lines).toHaveLength(1);
  });

  describe("where this party sends, the partner's request with its masking", () => {
    // A partner's request read under envelope version 2 and handed over to
    // the worker.
    const REQUEST_BYTES = 140_000_002;
    const request = {
      inboundFrameBytes: REQUEST_BYTES,
      inboundFrameUse: "decode" as const,
      envelopeVersion: CHUNKED_ENVELOPE,
    };
    const ownIncrement = ownSetupCharges("native").maskingIncrement;
    const maskedWithoutOwnSetup =
      REQUEST_BYTES +
      REQUEST_BYTES * INBOUND_FRAME_MEMORY_MULTIPLES.handedOverRequest;
    const masked = maskedWithoutOwnSetup + ownIncrement;
    const heldTwice = 2 * REQUEST_BYTES;

    it("proceeds when the masking and what this party's own setup adds fit what is available", () => {
      const { shortfall } = run(request, masked);
      expect(shortfall).toEqual([]);
    });

    it("charges a large request at the request charge plus the setup's masking increment", () => {
      expect(ownIncrement).toBe(51_450_000);
      expect(ownSetupCharges("native").buildPeak).toBeLessThan(masked);
      expect(() => run(request, maskedWithoutOwnSetup)).toThrow(
        RoundCapacityError,
      );
      expect(() => run(request, masked - 1)).toThrow(RoundCapacityError);
    });

    // A small request on an unencrypted connection, whose masking is the
    // larger charge.
    const smallRequest = {
      ...request,
      inboundFrameBytes: 350_002,
      encrypted: false,
      envelopeVersion: undefined,
    };
    const smallRequestCharge =
      350_002 * (1 + INBOUND_FRAME_MEMORY_MULTIPLES.handedOverRequest);

    it("charges a small partner set at the setup's build peak", () => {
      const buildPeak = ownSetupCharges("native").buildPeak;
      expect(buildPeak).toBe(133_000_000);
      expect(() => run(smallRequest, buildPeak)).not.toThrow();
      expect(() => run(smallRequest, buildPeak - 1)).toThrow(
        RoundCapacityError,
      );
    });

    it("names the masking of this party's own values where the build peak is the larger charge", () => {
      expect(shownThrown(() => run(smallRequest, 100_000_000))).toContain(
        "Your partner declared 150,000 records, and masking your own values " +
          "to answer your partner's request could take up to 0.13 GB of " +
          "memory, but this machine has 0.10 GB available now, so the " +
          "exchange stopped before any value was masked and told your " +
          "partner.\nRun the exchange on a host with more memory, or split " +
          "your input into smaller files and run one exchange for each.",
      );
    });

    it.each(["native", "wasm"] as const)(
      "charges a small partner set at the build peak and a large one at the request plus the increment, on the %s library's figures",
      (psiBackend) => {
        const { buildPeak, maskingIncrement } = ownSetupCharges(psiBackend);
        expect(buildPeak).toBeGreaterThan(
          smallRequestCharge + maskingIncrement,
        );
        expect(maskedWithoutOwnSetup + maskingIncrement).toBeGreaterThan(
          buildPeak,
        );
        for (const [size, need] of [
          [smallRequest, buildPeak],
          [request, maskedWithoutOwnSetup + maskingIncrement],
        ] as const) {
          expect(() => run({ ...size, psiBackend }, need)).not.toThrow();
          expect(() => run({ ...size, psiBackend }, need - 1)).toThrow(
            RoundCapacityError,
          );
        }
      },
    );

    // The WebAssembly single runs, and the earlier batch's 2^22 run whose
    // creation peak sets the build figure, on the P-256 suite: the setup's
    // elements, then its creation's peak and the masking's high-water mark
    // beyond the run's baseline, in bytes, the masking beside a setup of 1,000
    // values having peaked at `maskedAlone` (docs/spec/FILE_SYNC_MEMORY.md,
    // "The sender's own setup").
    const maskedAlone = 4_104_970_240;
    it.each([
      [2 ** 20, 874_536_960, 4_088_532_992],
      [2 ** 21, 1_639_325_696, 4_163_276_800],
      [2 ** 22, 3_205_406_720, 4_333_965_312],
      [2 ** 22, 3_627_118_592, 4_283_363_328],
      [2 ** 23, 6_934_630_400, 5_863_034_880],
    ])(
      "charges a WebAssembly setup of %i elements at least its measured peak, in creation and in masking",
      (elements, buildPeak, maskingPeak) => {
        const size = {
          partnerValueSlots: 4_000_000,
          localValueSlots: elements,
          partnerRecordCount: 4_000_000,
          irreducibleReplyBytes: 0,
          inboundFrameBytes: REQUEST_BYTES,
          inboundFrameUse: "decode" as const,
        };
        const ownSetup = singlePassOwnSetupBytes(size, "wasm");
        expect(ownSetup.buildPeakBytes).toBeGreaterThanOrEqual(buildPeak);
        expect(ownSetup.maskingIncrementBytes).toBeGreaterThanOrEqual(
          maskingPeak - maskedAlone,
        );
        const check = (availableBytes: number) =>
          checkSinglePassPartnerMemory({
            size,
            encrypted: true,
            envelopeVersion: CHUNKED_ENVELOPE,
            psiBackend: "wasm",
            allowShortfall: false,
            availableBytes,
            log: { info: () => {} },
            onShortfallWarning: () => {},
          });
        expect(() => check(buildPeak - 1)).toThrow(RoundCapacityError);
      },
    );

    it("charges no own setup where this party receives", () => {
      const reply = { ...request, inboundFrameUse: "stream" as const };
      const replyNeed =
        REQUEST_BYTES +
        REQUEST_BYTES * INBOUND_FRAME_MEMORY_MULTIPLES.handedOverReply;
      expect(() => run(reply, replyNeed)).not.toThrow();
      expect(() => run(reply, replyNeed - 1)).toThrow(RoundCapacityError);
    });

    it("refuses a request whose masking is over what is available, naming both shares, the total and the override", () => {
      expect(shownThrown(() => run(request, heldTwice))).toBe(
        "Your partner declared 150,000 records, and reading and masking what " +
          "they send could take up to 0.56 GB of memory, plus 0.05 GB for " +
          "your own masked values, 0.61 GB in all, but this machine has " +
          "0.28 GB available now, so the exchange stopped before any value " +
          "was masked and told your partner.\nRun the exchange on a host with " +
          "more memory, or split your input, or ask your partner to split " +
          "theirs, into smaller files and run one exchange for each. Pass " +
          "--allow-memory-shortfall to run anyway; the exchange may then run " +
          "out of memory partway through, which fails it for both parties.",
      );
    });

    it("names this party's own share only where it has one", () => {
      const ownShare =
        /plus 0\.05 GB for your own masked values, 0\.61 GB in all/;
      expect(() => run(request, maskedWithoutOwnSetup)).toThrow(ownShare);
      const reply = { ...request, inboundFrameUse: "stream" as const };
      expect(shownThrown(() => run(reply, 1))).toMatch(
        /could take up to 0\.31 GB of memory, but this machine has .*ask your partner to split their input/s,
      );
      expect(() => run(reply, 1)).not.toThrow(/your own masked values/);
    });

    it("warns instead under --allow-memory-shortfall", () => {
      const { shortfall } = run(request, heldTwice, true);
      expect(shortfall).toEqual([
        "running with --allow-memory-shortfall: your partner declared " +
          "150,000 records, and reading and masking what they send could " +
          "take up to 0.56 GB of memory, plus 0.05 GB for your own masked " +
          "values, 0.61 GB in all, but this machine has 0.28 GB available " +
          "now. The exchange may run out of memory partway through, which " +
          "fails it for both parties.",
      ]);
    });

    it("over WebRTC, weighs the request copied to the worker and masked", () => {
      const overWebRtc = {
        ...request,
        webRtc: {
          partBytes: 1_000_000,
          outboundFrameBytes: 1_000,
          inboundInParts: true,
        },
      };
      const copied =
        REQUEST_BYTES +
        REQUEST_BYTES * INBOUND_FRAME_MEMORY_MULTIPLES.copiedRequest +
        ownIncrement;
      expect(() => run(overWebRtc, copied)).not.toThrow();
      expect(() => run(overWebRtc, copied - 1)).toThrow(RoundCapacityError);
    });
  });
});

describe("the partner's round in a cascade or count-only exchange", () => {
  it("is weighed at the round's measured cost, not the single-pass request's", () => {
    const readings: MemoryReadings = {
      engineHeapLimitBytes: 64e9,
      engineInWorker: true,
      mainThreadHeapLimitBytes: 64e9,
      hostBytes: 64e9,
      containerLimitBytes: undefined,
    };
    expect(
      checkPartnerRoundMemory({
        partnerRoundValues: 4_000_000,
        inputRecords: 0,
        allowShortfall: false,
        readings,
        onShortfallWarning: () => undefined,
      }).needBytes,
    ).toBe(PSI_ROUND_FIXED_BYTES + 4_000_000 * PSI_ROUND_BYTES_PER_ELEMENT);
    expect(PSI_ROUND_BYTES_PER_ELEMENT).toBe(307);
    expect(PSI_ROUND_FIXED_BYTES).toBe(358_000_000);
  });
});

describe("the memory check before a partner message is read or handed to the worker", () => {
  const check = (availableBytes: number, allowShortfall = false) => {
    const warnings: Array<string> = [];
    const weigh = inboundFrameMemoryCheck({
      allowShortfall,
      onShortfallWarning: (message) => warnings.push(message),
      availableBytes: () => availableBytes,
    });
    return { weigh, warnings };
  };

  it("lets a message through when what it needs is available", () => {
    const { weigh, warnings } = check(2_000_000_000);
    expect(() => weigh(500_000_000, 2_000_000_000)).not.toThrow();
    expect(warnings).toEqual([]);
  });

  it("refuses a message that needs more, saying what to do", () => {
    const { weigh } = check(1_200_000_000);
    let refusal: unknown;
    try {
      weigh(480_000_000, 1_920_000_000);
    } catch (err) {
      refusal = err;
    }
    expect(refusal).toBeInstanceOf(UsageError);
    expect(shown(refusal)).toBe(
      "Your partner's message is 480.0 MB and needs about 1.92 GB of memory " +
        "to process, but this machine has 1.20 GB available now, so the " +
        "exchange stopped.\nRun the exchange on a host with more memory, or " +
        "pass --allow-memory-shortfall to run anyway; the exchange may then " +
        "run out of memory, which fails it for both parties.",
    );
    expect(statesItsOwnNextStep(refusal)).toBe(true);
  });

  it("warns instead under --allow-memory-shortfall", () => {
    const { weigh, warnings } = check(1_200_000_000, true);
    expect(() => weigh(480_000_000, 1_920_000_000)).not.toThrow();
    expect(warnings).toEqual([
      "running with --allow-memory-shortfall: your partner's message is " +
        "480.0 MB and needs about 1.92 GB of memory to process, but this " +
        "machine has 1.20 GB available now. The exchange may run out of " +
        "memory, which fails it for both parties.",
    ]);
  });

  it("warns once under --allow-memory-shortfall however many messages fall short", () => {
    const { weigh, warnings } = check(1_200_000_000, true);
    weigh(480_000_000, 1_920_000_000);
    weigh(490_000_000, 1_960_000_000);
    expect(warnings).toHaveLength(1);
  });

  it("reads the memory available when no reading is given", () => {
    const weigh = inboundFrameMemoryCheck({
      allowShortfall: false,
      onShortfallWarning: () => undefined,
    });
    expect(() => weigh(1, 1)).not.toThrow();
    expect(() => weigh(1, Number.MAX_SAFE_INTEGER)).toThrow(UsageError);
  });
});

describe("the PSI worker's heap, from the counts", () => {
  it("is the measured worker heap per element of the larger set", () => {
    expect(PSI_WORKER_HEAP_BYTES_PER_ELEMENT).toBe(709);
    expect(PSI_WORKER_HEAP_FIXED_BYTES).toBe(298_000_000);
    expect(psiWorkerHeapNeedBytes(10_500_000)).toBe(7_742_500_000);
  });

  it("reaches a worker started for counts past the default ceiling", async () => {
    const heapBytes = psiWorkerHeapNeedBytes(40_000_000);
    expect(heapBytes).toBeGreaterThan(PSI_HEAP_CEILING_BYTES);
    const entry = path.join(scratchDir(), "worker.cjs");
    fs.writeFileSync(entry, HEAP_REPORTING_WORKER);
    const worker = startPsiWorkerThread(
      entry,
      {
        role: "joiner",
        id: "heap-probe",
        mode: "identifier-revealing",
        backend: "wasm",
      },
      heapBytes,
    );
    const limit = await new Promise<number>((resolve, reject) => {
      worker.once("message", (value: number) => resolve(value));
      worker.once("error", reject);
    });
    await worker.terminate();
    expect(limit).toBeGreaterThanOrEqual(heapBytes);
  });
});

describe("the main thread's heap, from this party's distinct values", () => {
  // The smallest heap limit a single-pass link completed under, both roles,
  // from docs/spec/FILE_SYNC_MEMORY.md, "The main thread's heap, from the values".
  const MEASURED: Array<[values: number, heapLimitMiB: number]> = [
    [500_000, 178],
    [1_000_000, 236],
    [2_000_000, 341],
    [2_999_990, 499],
  ];

  it("is at least each measured limit", () => {
    expect(SINGLE_PASS_MAIN_HEAP_BYTES_PER_VALUE).toBe(135);
    expect(SINGLE_PASS_MAIN_HEAP_FIXED_BYTES).toBe(120_000_000);
    for (const [values, mib] of MEASURED)
      expect(singlePassMainHeapNeedBytes(values)).toBeGreaterThanOrEqual(
        mib * 2 ** 20,
      );
  });

  const check = (heapLimitBytes: number, allowShortfall = false) => {
    const warnings: Array<string> = [];
    const run = () =>
      checkSinglePassOwnValuesHeap({
        distinctValues: 2_000_000,
        allowShortfall,
        onShortfallWarning: (message) => warnings.push(message),
        heapLimitBytes,
      });
    return { run, warnings };
  };

  it("lets a run through when its heap limit is enough", () => {
    const { run, warnings } = check(390_000_000);
    expect(run).not.toThrow();
    expect(warnings).toEqual([]);
  });

  it("refuses a run whose heap limit is short, naming the setting", () => {
    const { run } = check(300_000_000);
    let refusal: unknown;
    try {
      run();
    } catch (err) {
      refusal = err;
    }
    expect(refusal).toBeInstanceOf(UsageError);
    expect(shown(refusal)).toBe(
      "Matching your 2,000,000 distinct values needs about 0.39 GB of heap, " +
        "more than this process's limit of 0.30 GB, so the exchange stopped " +
        "and told your partner.\nSet NODE_OPTIONS=--max-old-space-size=" +
        `${IMAGE_HEAP_LIMIT_MIB} in the environment and run the exchange ` +
        "again, or pass --allow-memory-shortfall to run anyway; the exchange " +
        "may then run out of memory, which fails it for both parties.",
    );
    expect(statesItsOwnNextStep(refusal)).toBe(true);
  });

  it("states the heap figure its remedy names as a fact of the cause, never under the images' limit", () => {
    const causeOf = (distinctValues: number, heapLimitBytes: number) => {
      try {
        checkSinglePassOwnValuesHeap({
          distinctValues,
          allowShortfall: false,
          onShortfallWarning: () => undefined,
          heapLimitBytes,
        });
      } catch (err) {
        return failureCauseOf(err);
      }
      return undefined;
    };
    expect(causeOf(2_000_000, 300_000_000)).toMatchObject({
      check: "own-values-heap",
      suggestedHeapMiB: IMAGE_HEAP_LIMIT_MIB,
    });
    const huge = 1_000_000_000;
    expect(causeOf(huge, 300_000_000)).toMatchObject({
      check: "own-values-heap",
      suggestedHeapMiB: Math.ceil(singlePassMainHeapNeedBytes(huge) / 2 ** 20),
    });
  });

  it("warns instead under --allow-memory-shortfall", () => {
    const { run, warnings } = check(300_000_000, true);
    expect(run).not.toThrow();
    expect(warnings).toEqual([
      "running with --allow-memory-shortfall: matching your 2,000,000 " +
        "distinct values needs about 0.39 GB of heap, more than this " +
        "process's limit of 0.30 GB. The exchange may run out of memory, " +
        "which fails it for both parties.",
    ]);
  });

  it("reads this thread's heap limit when none is given", () => {
    expect(() =>
      checkSinglePassOwnValuesHeap({
        distinctValues: 1,
        allowShortfall: false,
        onShortfallWarning: () => undefined,
      }),
    ).not.toThrow();
  });
});

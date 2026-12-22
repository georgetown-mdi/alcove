import fs from "node:fs";
import path from "node:path";

import { describe, expect, test } from "vitest";

import {
  CHUNKED_OPEN_PEAK_BYTES,
  fileSyncSinglePassHandOffBytes,
  INBOUND_FRAME_MEMORY_MULTIPLES,
  inboundFrameReadBytes,
  inboundPsiFramePeakBytes,
  psiFrameHandlingBytes,
  WEBRTC_PART_MEMORY_MULTIPLES,
  webRtcMessageReadBytes,
  webRtcMessageSendBytes,
  webRtcSinglePassHandOffBytes,
} from "../../src/connection/inboundFrameMemory";
import {
  CHUNKED_ENVELOPE_VERSION,
  SINGLE_CALL_ENVELOPE_VERSION,
} from "../../src/connection/encryptedMessageConnection";

// Each multiple is a measured figure, stated with its measurement in the
// table of docs/spec/FILE_SYNC_MEMORY.md, "Memory an inbound frame takes", whose
// rows name the constant they state.
const SPEC = path.resolve(
  __dirname,
  "../../../../docs/spec/FILE_SYNC_MEMORY.md",
);

function specMultiples(): Record<string, number> {
  const text = fs.readFileSync(SPEC, "utf8");
  const start = text.indexOf("### Memory an inbound frame takes");
  const section = text.slice(start, text.indexOf("\n### ", start + 1));
  const rows: Record<string, number> = {};
  for (const line of section.split("\n")) {
    const row = /^\| .*\(`(\w+)`\) \| ([\d.]+) \| /.exec(line);
    if (row !== null) rows[row[1]] = Number(row[2]);
  }
  return rows;
}

describe("the measured multiples of an inbound frame", () => {
  test("are the figures the spec states with their measurements", () => {
    expect(INBOUND_FRAME_MEMORY_MULTIPLES).toEqual({
      aeadOpen: 4,
      streamedSetup: 1,
      workerClone: 1,
      handedOverReply: 1.2,
      copiedReply: 3.9,
      handedOverRequest: 3,
      copiedRequest: 3.5,
      copiedSetup: 3.1,
      copiedResponse: 2.2,
      // Held to the spec's row below, not restated here.
      copiedCountOnlyRequest: expect.any(Number),
    });
    expect(specMultiples()).toEqual(INBOUND_FRAME_MEMORY_MULTIPLES);
  });

  test("a read is the frame, or the frame with its decryption", () => {
    expect(inboundFrameReadBytes(100, false)).toBe(100);
    expect(inboundFrameReadBytes(100, true)).toBe(400);
    expect(inboundFrameReadBytes(100, false, CHUNKED_ENVELOPE_VERSION)).toBe(
      100,
    );
  });

  test("a version-1 read, or one before a version is negotiated, is at the aeadOpen multiple", () => {
    expect(inboundFrameReadBytes(100, true, SINGLE_CALL_ENVELOPE_VERSION)).toBe(
      100 * INBOUND_FRAME_MEMORY_MULTIPLES.aeadOpen,
    );
    expect(inboundFrameReadBytes(100, true, undefined)).toBe(
      100 * INBOUND_FRAME_MEMORY_MULTIPLES.aeadOpen,
    );
  });

  // The largest of three peaks above the loaded envelope at each size, in a
  // fresh process with no forced collection (docs/spec/TRANSPORT_BOUNDS.md,
  // Inbound frame-size bound).
  const MEASURED_CHUNKED_OPENS = [
    { envelopeBytes: 16_777_258, peakAboveEnvelopeBytes: 33_984_512 },
    { envelopeBytes: 67_108_954, peakAboveEnvelopeBytes: 83_263_488 },
    { envelopeBytes: 268_435_738, peakAboveEnvelopeBytes: 99_962_880 },
    { envelopeBytes: 1_073_742_874, peakAboveEnvelopeBytes: 100_077_568 },
    { envelopeBytes: 2_147_489_818, peakAboveEnvelopeBytes: 101_023_744 },
  ];

  test.each(MEASURED_CHUNKED_OPENS)(
    "a version-2 read of $envelopeBytes bytes covers the measured peak",
    ({ envelopeBytes, peakAboveEnvelopeBytes }) => {
      expect(
        inboundFrameReadBytes(envelopeBytes, true, CHUNKED_ENVELOPE_VERSION),
      ).toBeGreaterThanOrEqual(envelopeBytes + peakAboveEnvelopeBytes);
      expect(
        inboundFrameReadBytes(
          envelopeBytes,
          true,
          SINGLE_CALL_ENVELOPE_VERSION,
        ),
      ).toBe(envelopeBytes * INBOUND_FRAME_MEMORY_MULTIPLES.aeadOpen);
      expect(inboundFrameReadBytes(envelopeBytes, true, undefined)).toBe(
        envelopeBytes * INBOUND_FRAME_MEMORY_MULTIPLES.aeadOpen,
      );
    },
  );

  test("a version-2 read is the frame and the largest peak measured", () => {
    expect(CHUNKED_OPEN_PEAK_BYTES).toBe(
      Math.max(
        ...MEASURED_CHUNKED_OPENS.map((row) => row.peakAboveEnvelopeBytes),
      ),
    );
    expect(inboundFrameReadBytes(100, true, CHUNKED_ENVELOPE_VERSION)).toBe(
      100 + CHUNKED_OPEN_PEAK_BYTES,
    );
  });

  test("a copied request, setup or response is weighed at its own multiple", () => {
    expect(psiFrameHandlingBytes(100, "decode")).toBe(350);
    expect(psiFrameHandlingBytes(100, "setup")).toBe(
      100 * INBOUND_FRAME_MEMORY_MULTIPLES.copiedSetup,
    );
    expect(psiFrameHandlingBytes(100, "response")).toBe(
      100 * INBOUND_FRAME_MEMORY_MULTIPLES.copiedResponse,
    );
    expect(psiFrameHandlingBytes(100, "stream")).toBe(200);
  });

  test("a count-only engine's copied request has a multiple of its own", () => {
    const { copiedRequest, copiedCountOnlyRequest } =
      INBOUND_FRAME_MEMORY_MULTIPLES;
    expect(
      psiFrameHandlingBytes(100, "decode", false, "count-only-permuted"),
    ).toBe(100 * copiedCountOnlyRequest);
    expect(copiedCountOnlyRequest).toBeGreaterThan(copiedRequest);
  });

  test("a frame moved to the worker is weighed without the worker's copy", () => {
    expect(psiFrameHandlingBytes(100, "decode", true)).toBe(300);
    expect(
      psiFrameHandlingBytes(100, "decode", true, "count-only-permuted"),
    ).toBe(300);
    for (const use of ["setup", "response", "stream"] as const)
      expect(psiFrameHandlingBytes(100, use, true)).toBe(100);
  });

  test("a single-pass hand-off over file-sync is the request moved and masked, or the reply, at the measured multiples", () => {
    expect(fileSyncSinglePassHandOffBytes(100, "decode")).toBe(300);
    expect(fileSyncSinglePassHandOffBytes(100, "stream")).toBe(120);
  });

  test("the terms exchange charges a single-pass request what the hand-off check charges it", () => {
    expect(fileSyncSinglePassHandOffBytes(100, "decode")).toBe(
      psiFrameHandlingBytes(100, "decode", true),
    );
    expect(webRtcSinglePassHandOffBytes(100, "decode", false)).toBe(
      psiFrameHandlingBytes(100, "decode"),
    );
  });

  test("a frame's peak is the larger of its read and of the frame with its hand-off", () => {
    expect(
      inboundPsiFramePeakBytes(
        100,
        "decode",
        true,
        SINGLE_CALL_ENVELOPE_VERSION,
      ),
    ).toBe(400);
    expect(
      inboundPsiFramePeakBytes(
        100,
        "stream",
        true,
        SINGLE_CALL_ENVELOPE_VERSION,
      ),
    ).toBe(400);
    expect(inboundPsiFramePeakBytes(100, "stream", false, undefined)).toBe(220);
  });

  // Each measured run of a reply's or a request's hand-off, read from the
  // spec's tables: the frame, and the peak beyond it copied and handed over,
  // either one absent where the row states it was not measured.
  const handOffRuns = (
    frame: "Reply" | "Request" = "Reply",
  ): Array<{
    frameBytes: number;
    copied?: number;
    handedOver?: number;
  }> => {
    const text = fs.readFileSync(SPEC, "utf8");
    const pattern = new RegExp(
      `^\\| ${frame}, ([\\d,]+) bytes [^|]+\\| ([\\d.]+|not measured) \\| ([\\d.]+|not measured) \\|$`,
    );
    const figure = (cell: string) =>
      cell === "not measured" ? undefined : Number(cell);
    return text.split("\n").flatMap((line) => {
      const row = pattern.exec(line);
      return row === null
        ? []
        : [
            {
              frameBytes: Number(row[1]!.replaceAll(",", "")),
              copied: figure(row[2]!),
              handedOver: figure(row[3]!),
            },
          ];
    });
  };

  // The runs that measured the frame posted one way, of at least `atLeast`.
  const measuredRuns = (
    frame: "Reply" | "Request",
    way: "copied" | "handedOver",
    atLeast: number,
  ): Array<{ frameBytes: number; multiple: number }> => {
    const runs = handOffRuns(frame).flatMap((run) => {
      const multiple = run[way];
      return multiple === undefined
        ? []
        : [{ frameBytes: run.frameBytes, multiple }];
    });
    expect(runs.length).toBeGreaterThanOrEqual(atLeast);
    return runs;
  };

  test("the handed-over reply's multiple covers every measured run", () => {
    for (const { frameBytes, multiple } of measuredRuns(
      "Reply",
      "handedOver",
      2,
    ))
      expect(
        fileSyncSinglePassHandOffBytes(frameBytes, "stream"),
      ).toBeGreaterThan(frameBytes * multiple);
  });

  test("a reply in one frame over WebRTC is charged at least each measured copied run", () => {
    for (const { frameBytes, multiple } of measuredRuns("Reply", "copied", 2))
      expect(
        webRtcSinglePassHandOffBytes(frameBytes, "stream", false),
      ).toBeGreaterThan(frameBytes * multiple);
  });

  // The masking multiples are the largest run measured, rounded up to a tenth.
  const roundedUpToATenth = (figure: number): number =>
    Math.ceil(figure * 10) / 10;

  test("the handed-over request's multiple is the largest measured run, its masking included", () => {
    const runs = measuredRuns("Request", "handedOver", 1);
    expect(INBOUND_FRAME_MEMORY_MULTIPLES.handedOverRequest).toBe(
      roundedUpToATenth(Math.max(...runs.map((run) => run.multiple))),
    );
    for (const { frameBytes, multiple } of runs)
      expect(
        fileSyncSinglePassHandOffBytes(frameBytes, "decode"),
      ).toBeGreaterThan(frameBytes * multiple);
  });

  test("the copied request's multiple is the largest measured run, its masking included", () => {
    const runs = measuredRuns("Request", "copied", 3);
    expect(INBOUND_FRAME_MEMORY_MULTIPLES.copiedRequest).toBe(
      roundedUpToATenth(Math.max(...runs.map((run) => run.multiple))),
    );
    for (const { frameBytes, multiple } of runs)
      for (const inParts of [false, true])
        expect(
          webRtcSinglePassHandOffBytes(frameBytes, "decode", inParts),
        ).toBeGreaterThan(frameBytes * multiple);
  });

  test("over WebRTC, a request is copied and masked, and a reply in parts is the worker's copy and what the engine builds", () => {
    expect(webRtcSinglePassHandOffBytes(100, "stream", false)).toBe(390);
    expect(webRtcSinglePassHandOffBytes(100, "stream", true)).toBe(200);
    expect(webRtcSinglePassHandOffBytes(100, "decode", false)).toBe(350);
    expect(webRtcSinglePassHandOffBytes(100, "decode", true)).toBe(350);
  });

  test.each([
    ["version 1", SINGLE_CALL_ENVELOPE_VERSION, 400],
    ["no negotiated version", undefined, 400],
    ["version 2", CHUNKED_ENVELOPE_VERSION, 100 + CHUNKED_OPEN_PEAK_BYTES],
  ])(
    "a frame's read under %s is charged as the read gate charges it",
    (_what, envelopeVersion, readBytes) => {
      expect(
        inboundPsiFramePeakBytes(100, "stream", true, envelopeVersion),
      ).toBe(readBytes);
      expect(inboundFrameReadBytes(100, true, envelopeVersion)).toBe(readBytes);
    },
  );
});

// docs/spec/TRANSPORT_BOUNDS.md, "Memory a message in parts takes".
const TRANSPORT_SPEC = path.resolve(
  __dirname,
  "../../../../docs/spec/TRANSPORT_BOUNDS.md",
);

function transportSpecSection(): string {
  const text = fs.readFileSync(TRANSPORT_SPEC, "utf8");
  const start = text.indexOf("### Memory a message in parts takes");
  const end = text.indexOf("\n## ", start + 1);
  return text.slice(start, end === -1 ? undefined : end);
}

const MiB = 2 ** 20;
const PART_BYTES = 267_532_399;

describe("the measured multiples of a message in parts over WebRTC", () => {
  test("are the figures the spec states", () => {
    const rows: Record<string, number> = {};
    for (const line of transportSpecSection().split("\n")) {
      const row = /^\| .*\(`(\w+)`\) \| ([\d.]+) \| /.exec(line);
      if (row !== null) rows[row[1]] = Number(row[2]);
    }
    expect(WEBRTC_PART_MEMORY_MULTIPLES).toEqual({ read: 5, send: 5.2 });
    expect(rows).toEqual(WEBRTC_PART_MEMORY_MULTIPLES);
  });

  // Each measured run's message and the receiver's and the sender's peaks
  // over their baselines, in MiB, read from the spec's table.
  const measured = (): Array<[number, number, number]> =>
    transportSpecSection()
      .split("\n")
      .flatMap((line) => {
        const row =
          /^\| (\d+) MiB, \w+ parts? \| [^|]+ \| ([\d,.]+) MiB \| ([\d,.]+) MiB \|$/.exec(
            line,
          );
        if (row === null) return [];
        const mib = (s: string) => Number(s.replaceAll(",", ""));
        return [[Number(row[1]), mib(row[2]), mib(row[3])]];
      });

  test("cover every measured run", () => {
    const runs = measured();
    expect(runs).toHaveLength(7);
    for (const [messageMiB, receiverMiB, senderMiB] of runs) {
      const message = messageMiB * MiB;
      expect(webRtcMessageReadBytes(message, PART_BYTES)).toBeGreaterThan(
        receiverMiB * MiB,
      );
      // The sender's message is held before its baseline.
      expect(
        webRtcMessageSendBytes(message, PART_BYTES) - message,
      ).toBeGreaterThan(senderMiB * MiB);
    }
  });

  test("a message within one part is charged at its own size", () => {
    expect(webRtcMessageReadBytes(100, PART_BYTES)).toBe(600);
    expect(webRtcMessageSendBytes(100, PART_BYTES)).toBe(620);
    expect(webRtcMessageReadBytes(3 * PART_BYTES, PART_BYTES)).toBe(
      8 * PART_BYTES,
    );
  });
});

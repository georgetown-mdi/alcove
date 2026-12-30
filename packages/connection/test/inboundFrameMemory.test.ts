import fs from "node:fs";
import path from "node:path";

import { describe, expect, test } from "vitest";

import {
  fileSyncSinglePassHandOffBytes,
  INBOUND_FRAME_MEMORY_MULTIPLES,
  WEBRTC_PART_MEMORY_MULTIPLES,
  webRtcMessageReadBytes,
  webRtcMessageSendBytes,
  webRtcSinglePassHandOffBytes,
} from "../src/inboundFrameMemory.ts";

// Each multiple is a measured figure, stated with its measurement in the
// table of docs/spec/FILE_SYNC_MEMORY.md, "Memory an inbound frame takes", whose
// rows name the constant they state.
const SPEC = path.resolve(__dirname, "../../../docs/spec/FILE_SYNC_MEMORY.md");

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

/** A partner message whose hand-off the spec's tables give. */
type MeasuredFrame = "Reply" | "Request" | "Response";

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
      handedOverResponse: 1.4,
      copiedCountOnlyRequest: 3.8,
    });
    expect(specMultiples()).toEqual(INBOUND_FRAME_MEMORY_MULTIPLES);
  });

  test("a single-pass hand-off over file-sync is the request moved and masked, or the reply, at the measured multiples", () => {
    expect(fileSyncSinglePassHandOffBytes(100, "decode")).toBe(300);
    expect(fileSyncSinglePassHandOffBytes(100, "stream")).toBe(120);
  });

  // Each measured run of a partner message's hand-off, read from the
  // spec's tables: the frame, and the peak beyond it copied and handed over,
  // either one absent where the row states it was not measured.
  const handOffRuns = (
    frame: MeasuredFrame = "Reply",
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
    frame: MeasuredFrame,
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

  test("the handed-over response's multiple is the largest measured run, and the copied one's covers each", () => {
    const handedOver = measuredRuns("Response", "handedOver", 2);
    expect(INBOUND_FRAME_MEMORY_MULTIPLES.handedOverResponse).toBe(
      roundedUpToATenth(Math.max(...handedOver.map((run) => run.multiple))),
    );
    for (const { multiple } of measuredRuns("Response", "copied", 1))
      expect(INBOUND_FRAME_MEMORY_MULTIPLES.copiedResponse).toBeGreaterThan(
        multiple,
      );
  });

  test("over WebRTC, a request is copied and masked, and a reply in parts is the worker's copy and what the engine builds", () => {
    expect(webRtcSinglePassHandOffBytes(100, "stream", false)).toBe(390);
    expect(webRtcSinglePassHandOffBytes(100, "stream", true)).toBe(200);
    expect(webRtcSinglePassHandOffBytes(100, "decode", false)).toBe(350);
    expect(webRtcSinglePassHandOffBytes(100, "decode", true)).toBe(350);
  });
});

// docs/spec/TRANSPORT_BOUNDS.md, "Memory a message in parts takes".
const TRANSPORT_SPEC = path.resolve(
  __dirname,
  "../../../docs/spec/TRANSPORT_BOUNDS.md",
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

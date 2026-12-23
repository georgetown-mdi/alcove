import { describe, expect, test } from "vitest";

import { toFrameBytes, chunkPacked } from "@alcove/core/connection/peerjsWire";
import {
  BoundedInboundFrames,
  boundedInboundFramesWithBounds,
} from "@alcove/core/connection/webrtcInboundBounds";
import { ConnectionError } from "@alcove/errors/errors";
import {
  WEBRTC_CHUNK_ENVELOPE_FIXTURES,
  WEBRTC_CHUNK_SEQUENCE_FIXTURES,
  WEBRTC_INBOUND_FRAME_FIXTURES,
  WEBRTC_MALFORMED_DATAGRAM_FIXTURES,
  comparableVerdict,
  frameScanRefusal,
  preScanVerdict,
} from "@alcove/core/testing/connection/webrtcInboundFrameFixtures";

import type {
  CappedRule,
  FrameVerdict,
  WebrtcFrameFixture,
} from "@alcove/core/testing/connection/webrtcInboundFrameFixtures";

// The WebRTC inbound bound applies core's structural pre-scan
// (packages/core/src/connection/binaryPackBounds.ts), which decides what a frame
// costs and which rule refuses it, through core's reassembler, which calls that
// scan on each datagram and on each frame its chunks assemble into. The labelled
// fixture set is driven through both below and every divergence fails: a frame the
// scan refuses that the reassembler delivers, a frame the scan admits that the
// reassembler refuses, a refusal the two attribute to different rules, and a rule
// that fires on a whole frame but not on the same frame arriving in chunks.
//
// The set itself is in core's testing/ folder, shared with the web app's receive
// path, which is held to it the same way (apps/web/test/unit/psi/
// webrtcInboundParity.test.ts) -- so the two transports' verdicts are compared
// against one reference and therefore against each other. The assertion driving
// the reassembler lives in this app's test tree so that the reassembler and the
// scan it is driven against are the ones this app links.

/** A reassembler at a fixture's limits. Only the two limits the fixture set
 * varies are set; every other bound stays at its production default, as it does
 * on the web leg. */
function reassemblerFor(fixture: WebrtcFrameFixture): BoundedInboundFrames {
  return boundedInboundFramesWithBounds({
    maxReassemblyDepth: fixture.limits.maxDepth,
    maxStringBytes: fixture.limits.maxStringBytes,
  });
}

/** The reassembler's verdict on a fixture delivered as `datagrams`, in order. */
function reassemblerVerdict(
  fixture: WebrtcFrameFixture,
  datagrams: Array<Uint8Array>,
): FrameVerdict {
  const bounds = reassemblerFor(fixture);
  try {
    let outcome = { kind: "pending" } as ReturnType<
      BoundedInboundFrames["accept"]
    >;
    for (const datagram of datagrams) outcome = bounds.accept(datagram);
    return outcome.kind === "frame"
      ? { kind: "delivered", value: outcome.value }
      : { kind: "pending" };
  } catch (err) {
    if (!(err instanceof ConnectionError)) throw err;
    return { kind: "refused", errorKind: err.kind, message: err.message };
  }
}

/** A fixture split into the chunk envelopes a PeerJS sender would emit for it: three
 * of them whatever the frame's size, so the reassembly path always sees a partial
 * before it sees the whole. */
function chunkedDatagrams(fixture: WebrtcFrameFixture): Array<Uint8Array> {
  const datagrams = chunkPacked(
    fixture.frame,
    1,
    Math.ceil(fixture.frame.byteLength / 3),
  );
  expect(datagrams.length, `${fixture.label} did not chunk`).toBeGreaterThan(1);
  return datagrams;
}

describe("the WebRTC inbound frame fixtures", () => {
  test("draw the pre-scan rule each one is labelled with", () => {
    for (const fixture of WEBRTC_INBOUND_FRAME_FIXTURES) {
      expect(frameScanRefusal(fixture)?.rule, fixture.label).toBe(
        fixture.refusedBy,
      );
    }
  });

  test("place an admitted frame at each cap and a refused one just past it", () => {
    // A refused frame far past its cap passes a rule loosened by one; the pair on
    // either side is what pins where the cap sits.
    // Keyed by rule so a new capped rule fails this file's typecheck until listed.
    const cappedRules: Record<CappedRule, true> = {
      "nesting-depth": true,
      "string-bytes": true,
      "unbacked-elements": true,
      "total-elements": true,
    };
    for (const rule of Object.keys(cappedRules) as Array<CappedRule>) {
      const sides = WEBRTC_INBOUND_FRAME_FIXTURES.filter(
        (fixture) => fixture.cap?.rule === rule,
      ).map((fixture) => ({
        side: fixture.cap?.side,
        refusedBy: fixture.refusedBy,
      }));
      expect(sides, rule).toEqual(
        expect.arrayContaining([
          { side: "at", refusedBy: undefined },
          { side: "past", refusedBy: rule },
        ]),
      );
      expect(sides, rule).toHaveLength(2);
      const [first, second] = WEBRTC_INBOUND_FRAME_FIXTURES.filter(
        (fixture) => fixture.cap?.rule === rule,
      );
      expect(first?.limits, rule).toEqual(second?.limits);
    }
  });

  test("label both halves, under labels that identify one frame each", () => {
    // A refused-only set would pin nothing about what still gets through, and an
    // admitted-only set nothing about what is stopped; a repeated label would let one
    // fixture stand in for another in a failure message.
    expect(
      WEBRTC_INBOUND_FRAME_FIXTURES.some(
        ({ refusedBy }) => refusedBy !== undefined,
      ),
    ).toBe(true);
    expect(
      WEBRTC_INBOUND_FRAME_FIXTURES.some(
        ({ refusedBy }) => refusedBy === undefined,
      ),
    ).toBe(true);
    expect(
      new Set(WEBRTC_INBOUND_FRAME_FIXTURES.map(({ label }) => label)).size,
    ).toBe(WEBRTC_INBOUND_FRAME_FIXTURES.length);
  });
});

describe("the CLI reassembler against core's pre-scan", () => {
  test("refuses exactly what the pre-scan refuses, naming the same rule", () => {
    for (const fixture of WEBRTC_INBOUND_FRAME_FIXTURES) {
      expect(
        comparableVerdict(reassemblerVerdict(fixture, [fixture.frame])),
        fixture.label,
      ).toEqual(comparableVerdict(preScanVerdict(fixture)));
    }
  });

  test("reaches the same verdict on a frame delivered in chunks", () => {
    // The reassembler scans a datagram on arrival and the frame its chunks assemble
    // into again, so a rule that fires on a whole frame must fire on the assembled
    // bytes too -- otherwise chunking is a way past the bound.
    for (const fixture of WEBRTC_INBOUND_FRAME_FIXTURES) {
      expect(
        comparableVerdict(
          reassemblerVerdict(fixture, chunkedDatagrams(fixture)),
        ),
        fixture.label,
      ).toEqual(comparableVerdict(preScanVerdict(fixture)));
    }
  });

  test("holds a chunked frame pending until its last datagram", () => {
    // The verdicts above are read off the last datagram, which says nothing about the
    // ones before it: a reassembler that decided early would pass those tests while
    // delivering (or refusing) a frame it had not seen whole.
    for (const fixture of WEBRTC_INBOUND_FRAME_FIXTURES) {
      const bounds = reassemblerFor(fixture);
      for (const datagram of chunkedDatagrams(fixture).slice(0, -1)) {
        expect(bounds.accept(datagram), fixture.label).toEqual({
          kind: "pending",
        });
      }
    }
  });
});

describe("the CLI reassembler against the shared chunk envelopes", () => {
  test("refuses exactly the envelopes the web receive path refuses, in its words", () => {
    for (const fixture of WEBRTC_CHUNK_ENVELOPE_FIXTURES) {
      const bounds = new BoundedInboundFrames();
      let outcome: unknown;
      try {
        outcome = bounds.accept(fixture.datagram);
      } catch (err) {
        if (!(err instanceof ConnectionError)) throw err;
        outcome = { kind: err.kind, message: err.message };
      }
      expect(outcome, fixture.label).toEqual(
        fixture.message === undefined
          ? { kind: "pending" }
          : { kind: "protocol", message: fixture.message },
      );
    }
    expect(
      new Set(
        WEBRTC_CHUNK_ENVELOPE_FIXTURES.map(
          ({ message }) => message === undefined,
        ),
      ),
    ).toEqual(new Set([true, false]));
  });
});

describe("the CLI reassembler against the shared chunk sequences", () => {
  test("refuses a repeated chunk index as the web receive path does", () => {
    for (const fixture of WEBRTC_CHUNK_SEQUENCE_FIXTURES) {
      const bounds = new BoundedInboundFrames();
      const outcomes: Array<unknown> = [];
      for (const datagram of fixture.datagrams) {
        try {
          outcomes.push(bounds.accept(datagram));
        } catch (err) {
          if (!(err instanceof ConnectionError)) throw err;
          outcomes.push({ refused: err.kind });
        }
      }
      const held = fixture.datagrams.map(() => ({ kind: "pending" }));
      expect(outcomes, fixture.label).toEqual(
        fixture.refused
          ? [...held.slice(0, -1), { refused: "protocol" }]
          : held,
      );
    }
    expect(
      new Set(WEBRTC_CHUNK_SEQUENCE_FIXTURES.map(({ refused }) => refused)),
    ).toEqual(new Set([true, false]));
  });
});

describe("the CLI receive path against the shared malformed datagrams", () => {
  test("refuses each one in the words the web receive path uses", () => {
    // The channel's message handler feeds every datagram through
    // `toFrameBytes` and then the reassembler, so both are driven here.
    for (const fixture of WEBRTC_MALFORMED_DATAGRAM_FIXTURES) {
      const bounds =
        fixture.maxFrameBytes === undefined
          ? new BoundedInboundFrames()
          : boundedInboundFramesWithBounds({
              maxFrameBytes: fixture.maxFrameBytes,
            });
      let outcome: unknown;
      try {
        outcome = bounds.accept(toFrameBytes(fixture.datagram));
      } catch (err) {
        if (!(err instanceof ConnectionError)) throw err;
        outcome = { kind: err.kind, message: err.message };
      }
      expect(outcome, fixture.label).toEqual({
        kind: "protocol",
        message: fixture.message,
      });
    }
  });
});

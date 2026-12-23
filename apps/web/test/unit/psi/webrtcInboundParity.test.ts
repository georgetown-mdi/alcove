import { describe, expect, test } from "vitest";

import {
  WEBRTC_CHUNK_ENVELOPE_FIXTURES,
  WEBRTC_CHUNK_SEQUENCE_FIXTURES,
  WEBRTC_INBOUND_FRAME_FIXTURES,
  WEBRTC_MALFORMED_DATAGRAM_FIXTURES,
  comparableVerdict,
  packWithLibrary,
  preScanVerdict,
} from "@alcove/core/testing/connection/webrtcInboundFrameFixtures";
import { boundedInboundFramesWithBounds } from "@alcove/core/connection/webrtcInboundBounds";

import { boundChunkReassembly } from "../../../src/psi/transport/boundedReassembly.js";

import type {
  FrameVerdict,
  WebrtcFrameFixture,
} from "@alcove/core/testing/connection/webrtcInboundFrameFixtures";
import type { BoundedInboundFrames } from "@alcove/core/connection/webrtcInboundBounds";
import type { ConnectionError } from "@alcove/core/errors";
import type { DataConnection } from "peerjs";

// This app's receive path (src/psi/transport/boundedReassembly.ts) reads every
// datagram PeerJS's data channel delivers through core's reassembler, which calls
// core's structural pre-scan (packages/core/src/connection/binaryPackBounds.ts) on
// each datagram and on each frame its chunks assemble into. The fixture set on
// `@alcove/core/testing`, also driven by the CLI's own parity suite, is driven
// through that path here, and every divergence fails -- including a rule that
// fires on a whole frame but not the same frame in chunks.

/** PeerJS's chunk message ids start at 1: the receive dispatch keys off `__peerData`
 * being TRUTHY, so a chunk numbered 0 would be read as a plain application frame. */
const CHUNK_MESSAGE_ID = 1;

/**
 * A test double for the PeerJS binary connection's receive path: the method the
 * data channel hands each datagram to, `_handleDataMessage`, which the read under
 * test replaces, and the `data` event it emits a whole frame on. This double's
 * own `_handleDataMessage` is never reached.
 */
class FakePeerJsConnection {
  /** Each unpacked frame that reached the application. */
  delivered: Array<unknown> = [];

  _handleDataMessage = (_message: { data: unknown }): void => {
    throw new Error("the read replaces _handleDataMessage");
  };

  emit(event: string, value: unknown): boolean {
    if (event === "data") this.delivered.push(value);
    return true;
  }

  close(): void {}
}

/** A connection with the read installed over `bounds`, or over a reassembler at
 * the spec's limits. `failures` collects what the read latched, which is how it
 * reports a refusal (it calls `fail` rather than throwing). */
function readConnection(bounds?: BoundedInboundFrames): {
  conn: FakePeerJsConnection;
  failures: Array<ConnectionError>;
} {
  const conn = new FakePeerJsConnection();
  const failures: Array<ConnectionError> = [];
  boundChunkReassembly(
    conn as unknown as DataConnection,
    (error) => failures.push(error),
    { bounds },
  );
  return { conn, failures };
}

/** A connection read at a fixture's two structural limits, every other bound left
 * at its production default exactly as the CLI leg leaves them. */
function guardedConnection(fixture: WebrtcFrameFixture): {
  conn: FakePeerJsConnection;
  failures: Array<ConnectionError>;
} {
  return readConnection(
    boundedInboundFramesWithBounds({
      maxReassemblyDepth: fixture.limits.maxDepth,
      maxStringBytes: fixture.limits.maxStringBytes,
    }),
  );
}

/** The receive path's verdict on a fixture delivered as `datagrams`, in order. */
function receiveVerdict(
  fixture: WebrtcFrameFixture,
  datagrams: Array<Uint8Array>,
): FrameVerdict {
  const { conn, failures } = guardedConnection(fixture);
  for (const datagram of datagrams) conn._handleDataMessage({ data: datagram });

  expect(
    failures.length,
    `${fixture.label} failed the connection more than once`,
  ).toBeLessThanOrEqual(1);
  expect(
    conn.delivered.length,
    `${fixture.label} delivered more than one frame`,
  ).toBeLessThanOrEqual(1);

  if (failures.length > 0) {
    // Fail-closed, not fail-and-deliver: the refused frame must never have reached
    // the application, which a verdict read off the refusal alone would not show.
    expect(
      conn.delivered,
      `${fixture.label} delivered a frame it also refused`,
    ).toEqual([]);
    const [failure] = failures;
    return {
      kind: "refused",
      errorKind: failure.kind,
      message: failure.message,
    };
  }
  return conn.delivered.length === 1
    ? { kind: "delivered", value: conn.delivered[0] }
    : { kind: "pending" };
}

/** A fixture split into the chunk envelopes a PeerJS sender puts on the wire -- three
 * of them whatever the frame's size, so the reassembly path always sees a partial
 * before it sees the whole. Packed by the library's own packer, so the envelope's
 * four keys and their order are PeerJS's chunker's. */
function chunkedDatagrams(fixture: WebrtcFrameFixture): Array<Uint8Array> {
  const frame = fixture.frame;
  const mtu = Math.ceil(frame.byteLength / 3);
  const total = Math.ceil(frame.byteLength / mtu);
  const datagrams: Array<Uint8Array> = [];
  for (let start = 0; start < frame.byteLength; start += mtu) {
    datagrams.push(
      packWithLibrary({
        __peerData: CHUNK_MESSAGE_ID,
        n: datagrams.length,
        data: frame.subarray(start, Math.min(frame.byteLength, start + mtu)),
        total,
      }),
    );
  }
  expect(datagrams.length, `${fixture.label} did not chunk`).toBeGreaterThan(1);
  return datagrams;
}

describe("the web receive path against core's pre-scan", () => {
  test("refuses exactly what the pre-scan refuses, naming the same rule", () => {
    const observed = new Set<FrameVerdict["kind"]>();
    for (const fixture of WEBRTC_INBOUND_FRAME_FIXTURES) {
      const verdict = receiveVerdict(fixture, [fixture.frame]);
      observed.add(verdict.kind);
      expect(comparableVerdict(verdict), fixture.label).toEqual(
        comparableVerdict(preScanVerdict(fixture)),
      );
    }
    // The vacuity guard for this leg: a fixture set that had stopped holding one of
    // its halves -- or a read that refused or delivered everything -- would satisfy
    // every assertion above while pinning only one side of the bound.
    expect(observed).toEqual(new Set(["refused", "delivered"]));
  });

  test("reaches the same verdict on a frame delivered in chunks", () => {
    // The reassembler scans each chunk envelope as it arrives and the frame the
    // chunks assemble into again, so a rule that fires on a whole frame must fire
    // on the assembled bytes too -- otherwise chunking is a way past the bound.
    const observed = new Set<FrameVerdict["kind"]>();
    for (const fixture of WEBRTC_INBOUND_FRAME_FIXTURES) {
      const verdict = receiveVerdict(fixture, chunkedDatagrams(fixture));
      observed.add(verdict.kind);
      expect(comparableVerdict(verdict), fixture.label).toEqual(
        comparableVerdict(preScanVerdict(fixture)),
      );
    }
    expect(observed).toEqual(new Set(["refused", "delivered"]));
  });

  test("holds a chunked frame pending until its last datagram", () => {
    // The verdicts above are read off the last datagram, which says nothing about the
    // ones before it: a read that decided early would pass those tests while
    // delivering (or refusing) a frame it had not seen whole. It also holds the
    // fixture limits above what a chunk envelope itself costs -- a leg that refused
    // an envelope instead of the frame it holds would pass while testing nothing.
    for (const fixture of WEBRTC_INBOUND_FRAME_FIXTURES) {
      const { conn, failures } = guardedConnection(fixture);
      for (const datagram of chunkedDatagrams(fixture).slice(0, -1)) {
        conn._handleDataMessage({ data: datagram });
      }
      expect(failures, fixture.label).toEqual([]);
      expect(conn.delivered, fixture.label).toEqual([]);
    }
  });
});

describe("the web receive path against the shared chunk envelopes", () => {
  test("refuses exactly the envelopes the CLI reassembler refuses, in its words", () => {
    for (const fixture of WEBRTC_CHUNK_ENVELOPE_FIXTURES) {
      const { conn, failures } = readConnection();
      // As PeerJS's data channel delivers it: an ArrayBuffer.
      conn._handleDataMessage({ data: fixture.datagram.slice().buffer });

      expect(
        failures.map(({ kind, message }) => ({ kind, message })),
        fixture.label,
      ).toEqual(
        fixture.message === undefined
          ? []
          : [{ kind: "protocol", message: fixture.message }],
      );
      expect(conn.delivered, fixture.label).toEqual([]);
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

describe("the web receive path against the shared chunk sequences", () => {
  test("refuses a repeated chunk index as the CLI reassembler does", () => {
    for (const fixture of WEBRTC_CHUNK_SEQUENCE_FIXTURES) {
      const { conn, failures } = readConnection();
      const lastIndex = fixture.datagrams.length - 1;
      fixture.datagrams.forEach((datagram, position) => {
        conn._handleDataMessage({ data: datagram.slice().buffer });
        if (position < lastIndex) {
          expect(failures, fixture.label).toEqual([]);
        }
      });

      expect(
        failures.map(({ kind }) => kind),
        fixture.label,
      ).toEqual(fixture.refused ? ["protocol"] : []);
      expect(conn.delivered, fixture.label).toEqual([]);
    }
    expect(
      new Set(WEBRTC_CHUNK_SEQUENCE_FIXTURES.map(({ refused }) => refused)),
    ).toEqual(new Set([true, false]));
  });
});

describe("the web receive path against the shared malformed datagrams", () => {
  test("refuses each one in the words the CLI uses, delivering nothing", () => {
    for (const fixture of WEBRTC_MALFORMED_DATAGRAM_FIXTURES) {
      const { conn, failures } = readConnection(
        fixture.maxFrameBytes === undefined
          ? undefined
          : boundedInboundFramesWithBounds({
              maxFrameBytes: fixture.maxFrameBytes,
            }),
      );
      conn._handleDataMessage({ data: fixture.datagram });

      expect(
        failures.map(({ kind, message }) => ({ kind, message })),
        fixture.label,
      ).toEqual([{ kind: "protocol", message: fixture.message }]);
      expect(conn.delivered, fixture.label).toEqual([]);
    }
  });
});

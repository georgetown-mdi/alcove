import v8 from "node:v8";
import vm from "node:vm";

import { describe, expect, test, vi } from "vitest";

import { Peer } from "peerjs";

import {
  BoundedInboundFrames,
  boundedInboundFramesWithBounds,
} from "@alcove/webrtc/webrtcInboundBounds";
import {
  ConnectionError,
  InternalConsistencyError,
} from "@alcove/errors/errors";
import {
  PeerJsFrameEncoder,
  chunkPacked,
  packCloseSentinel,
} from "@alcove/webrtc/peerjsWire";
import { MAX_CSV_FILE_BYTES } from "@alcove/csv/file";
import { MAX_WEBRTC_STRING_BYTES } from "@alcove/connection/binaryPackBounds";
import { classifyFailure } from "@alcove/connection/failureClass";

import {
  boundChunkReassembly,
  checkDeliveredFrameBound,
} from "../../../src/psi/transport/boundedReassembly.js";

import type { DataConnection } from "peerjs";

// What the shared webrtcInboundFrameFixtures cannot reach: how the read
// installed over PeerJS's `_handleDataMessage` hands on what the reassembler
// returns, and how it fails. Every bound and every refusal the reassembler
// applies is driven through this read by webrtcInboundParity.test.ts.

/** The PeerJS binary connection surface the read is installed over. `delivered`
 * records each frame emitted to the `data` listeners, with the length it was
 * received at. */
class FakeDataConnection {
  delivered: Array<{ value: unknown; receivedBytes: unknown }> = [];
  closes = 0;
  /** A `data` listener of the test's own, run before the frame is recorded. */
  onData: (value: unknown) => void = () => {};
  onClose: () => void = () => {};

  _handleDataMessage = (_message: { data: unknown }): void => {
    throw new Error("the read replaces _handleDataMessage");
  };

  emit(event: string, value: unknown, receivedBytes?: unknown): boolean {
    if (event === "data") {
      this.onData(value);
      this.delivered.push({ value, receivedBytes });
    }
    return true;
  }

  close(): void {
    this.closes++;
    this.onClose();
  }
}

function install(
  conn: FakeDataConnection,
  options?: Parameters<typeof boundChunkReassembly>[2],
) {
  const fail = vi.fn();
  const inbound = boundChunkReassembly(
    conn as unknown as DataConnection,
    fail,
    options,
  );
  return { fail, inbound };
}

/** The datagrams a PeerJS sender puts on the wire for `value`. */
function datagrams(value: unknown, chunkMtu?: number): Array<Uint8Array> {
  return new PeerJsFrameEncoder(chunkMtu).encode(value);
}

/** As PeerJS's data channel hands a datagram over: an `ArrayBuffer`. */
function arrive(conn: FakeDataConnection, datagram: Uint8Array): void {
  conn._handleDataMessage({ data: datagram.slice().buffer });
}

describe("boundChunkReassembly: what the reassembler returns", () => {
  test("emits a whole frame to the data listeners with the length it arrived at", () => {
    const conn = new FakeDataConnection();
    const { fail } = install(conn);
    const [datagram] = datagrams({ step: "hello", n: 2 });

    arrive(conn, datagram);

    expect(fail).not.toHaveBeenCalled();
    expect(conn.delivered).toEqual([
      { value: { step: "hello", n: 2 }, receivedBytes: datagram.byteLength },
    ]);
  });

  test("reports each chunk kept toward a frame not yet whole, and emits the frame once whole", () => {
    const conn = new FakeDataConnection();
    const onPending = vi.fn();
    const { fail } = install(conn, { onPending });
    const chunks = datagrams(new Uint8Array(100).fill(3), 40);
    expect(chunks.length).toBeGreaterThan(2);

    for (const chunk of chunks.slice(0, -1)) arrive(conn, chunk);
    expect(onPending).toHaveBeenCalledTimes(chunks.length - 1);
    expect(conn.delivered).toEqual([]);

    arrive(conn, chunks[chunks.length - 1]);
    expect(onPending).toHaveBeenCalledTimes(chunks.length - 1);
    expect(fail).not.toHaveBeenCalled();
    expect(conn.delivered).toHaveLength(1);
    expect(Array.from(conn.delivered[0].value as Uint8Array)).toEqual(
      Array.from(new Uint8Array(100).fill(3)),
    );
  });

  test("closes the connection on the in-band close sentinel and emits nothing", () => {
    const conn = new FakeDataConnection();
    const { fail } = install(conn);

    arrive(conn, packCloseSentinel());

    expect(fail).not.toHaveBeenCalled();
    expect(conn.closes).toBe(1);
    expect(conn.delivered).toEqual([]);
  });

  test("after the peer's close, reads no later datagram and emits nothing", () => {
    const conn = new FakeDataConnection();
    const bounds = new BoundedInboundFrames();
    const accept = vi.spyOn(bounds, "accept");
    const onPending = vi.fn();
    const { fail } = install(conn, { bounds, onPending });
    const [first, ...rest] = datagrams(new Uint8Array(100).fill(3), 40);

    arrive(conn, first);
    arrive(conn, packCloseSentinel());
    for (const chunk of rest) arrive(conn, chunk);
    arrive(conn, datagrams({ step: "late" })[0]);

    expect(accept).toHaveBeenCalledTimes(2);
    expect(onPending).toHaveBeenCalledTimes(1);
    expect(conn.delivered).toEqual([]);
    expect(conn.closes).toBe(1);
    expect(fail).not.toHaveBeenCalled();
  });

  test("after the peer's close, holds no partial frame", async () => {
    v8.setFlagsFromString("--expose-gc");
    const collect = vm.runInNewContext("gc") as () => void;
    const conn = new FakeDataConnection();
    // In a function of its own, so no variable here holds the reassembler.
    const installHeld = (): WeakRef<BoundedInboundFrames> => {
      const bounds = new BoundedInboundFrames();
      install(conn, { bounds });
      return new WeakRef(bounds);
    };
    const reassembler = installHeld();
    const isHeld = async (): Promise<boolean> => {
      // A WeakRef keeps its target alive to the end of the turn that read it.
      await new Promise((resolve) => setImmediate(resolve));
      for (let pass = 0; pass < 5; pass++) collect();
      return reassembler.deref() !== undefined;
    };

    arrive(conn, datagrams(new Uint8Array(100).fill(3), 40)[0]);
    expect(await isHeld()).toBe(true);
    arrive(conn, packCloseSentinel());
    expect(await isHeld()).toBe(false);
    // The connection, with the read installed on it, is still reachable.
    arrive(conn, datagrams([1])[0]);
    expect(conn.delivered).toEqual([]);
  });

  test.each([
    ["null", [0xc0], null],
    ["undefined", [0xc1], undefined],
  ] as const)(
    "emits a frame that decodes to %s, as the CLI's receive path does",
    (_label, bytes, value) => {
      const conn = new FakeDataConnection();
      const { fail } = install(conn);

      arrive(conn, new Uint8Array(bytes));

      expect(fail).not.toHaveBeenCalled();
      expect(conn.delivered).toEqual([{ value, receivedBytes: 1 }]);
    },
  );
});

describe("boundChunkReassembly: failing the connection", () => {
  test("fails on the reassembler's refusal and reads nothing after it", () => {
    const conn = new FakeDataConnection();
    const onPending = vi.fn();
    const { fail } = install(conn, {
      bounds: boundedInboundFramesWithBounds({ maxFrameBytes: 8 }),
      onPending,
    });

    arrive(conn, datagrams([1, 2, 3, 4, 5, 6, 7, 8])[0]);
    arrive(conn, datagrams([1])[0]);
    arrive(conn, packCloseSentinel());

    expect(fail).toHaveBeenCalledTimes(1);
    const err = fail.mock.calls[0][0] as ConnectionError;
    expect(err).toBeInstanceOf(ConnectionError);
    expect(err.kind).toBe("protocol");
    expect(err.message).toBe(
      "inbound WebRTC frame exceeds its 8-byte size limit",
    );
    expect(conn.delivered).toEqual([]);
    expect(conn.closes).toBe(0);
    expect(onPending).not.toHaveBeenCalled();
  });

  test("forwards the requirement for binary frames to the reassembler", () => {
    const conn = new FakeDataConnection();
    const { fail, inbound } = install(conn);

    arrive(conn, datagrams({ kexMsg: "1" })[0]);
    inbound.requireBinaryFrames();
    arrive(conn, datagrams(new Uint8Array([1, 2, 3]))[0]);
    arrive(conn, datagrams({ kexMsg: "2" })[0]);

    expect(conn.delivered.map(({ value }) => value)).toEqual([
      { kexMsg: "1" },
      new Uint8Array([1, 2, 3]),
    ]);
    expect(fail).toHaveBeenCalledTimes(1);
    expect((fail.mock.calls[0][0] as ConnectionError).kind).toBe("security");
  });

  test.each([
    ["a plain error", new TypeError("a listener bug"), "unavailable"],
    [
      "an internal fault",
      new InternalConsistencyError("a listener fault"),
      "internal-fault",
    ],
  ] as const)(
    "fails with a data listener's throw of %s as itself, not as a frame the peer sent",
    (_label, thrown, failureClass) => {
      const conn = new FakeDataConnection();
      conn.onData = () => {
        throw thrown;
      };
      const { fail } = install(conn);

      arrive(conn, datagrams([1, 2])[0]);
      arrive(conn, datagrams([3, 4])[0]);

      expect(fail).toHaveBeenCalledTimes(1);
      const err = fail.mock.calls[0][0] as ConnectionError;
      expect(err.kind).toBe("transport");
      expect(err.cause).toBe(thrown);
      expect(err.message).not.toContain("malformed");
      expect(classifyFailure(err)).toBe(failureClass);
    },
  );

  test("fails with a data listener's throw on a reassembled frame as itself", () => {
    const conn = new FakeDataConnection();
    const listenerFault = new InternalConsistencyError("a listener fault");
    conn.onData = () => {
      throw listenerFault;
    };
    const { fail } = install(conn);

    for (const chunk of datagrams(new Uint8Array(100), 40)) arrive(conn, chunk);

    expect(fail).toHaveBeenCalledTimes(1);
    const err = fail.mock.calls[0][0] as ConnectionError;
    expect(err.kind).toBe("transport");
    expect(err.cause).toBe(listenerFault);
    expect(classifyFailure(err)).toBe("internal-fault");
  });

  test("passes a listener's own ConnectionError through unchanged", () => {
    const conn = new FakeDataConnection();
    const refusal = new ConnectionError(
      "the frame is out of order",
      "security",
    );
    conn.onData = () => {
      throw refusal;
    };
    const { fail } = install(conn);

    arrive(conn, datagrams([1])[0]);

    expect(fail).toHaveBeenCalledWith(refusal);
  });

  test("fails with a throw from the close as itself, not as a frame the peer sent", () => {
    const conn = new FakeDataConnection();
    const closeFault = new TypeError("close failed");
    conn.onClose = () => {
      throw closeFault;
    };
    const { fail } = install(conn);

    arrive(conn, packCloseSentinel());

    expect(fail).toHaveBeenCalledTimes(1);
    const err = fail.mock.calls[0][0] as ConnectionError;
    expect(err.kind).toBe("transport");
    expect(err.cause).toBe(closeFault);
  });

  test("throws when the PeerJS internal is absent", () => {
    expect(() =>
      boundChunkReassembly({} as unknown as DataConnection, vi.fn()),
    ).toThrow(/_handleDataMessage/);
  });
});

/**
 * An instance of the installed PeerJS binary connection class, with the read
 * installed over its own `_handleDataMessage`. The class is not exported, so it
 * is read from a `Peer`'s serializer table; in Node the `Peer` aborts as
 * browser-incompatible before opening its server socket.
 */
function realPeerJsConnection() {
  const peer = new Peer("reassembly-probe", {
    host: "127.0.0.1",
    port: 1,
    secure: false,
  });
  peer.on("error", () => {});
  const binaryConnection = (
    peer as unknown as {
      _serializers: Record<string, { prototype: object }>;
    }
  )._serializers.binary;
  peer.destroy();
  const conn = Object.create(binaryConnection.prototype) as {
    _handleDataMessage: (message: { data: unknown }) => void;
    emit: (event: string, value: unknown) => boolean;
  };
  const delivered: Array<unknown> = [];
  conn.emit = (event, value) => {
    if (event === "data") delivered.push(value);
    return true;
  };
  const fail = vi.fn();
  boundChunkReassembly(conn as unknown as DataConnection, fail);
  return { conn, delivered, fail };
}

describe("boundChunkReassembly over the real PeerJS connection class", () => {
  test("installs, and reassembles a frame whose chunks arrive out of order", () => {
    const { conn, delivered, fail } = realPeerJsConnection();
    const frame = new Uint8Array([0x93, 0x01, 0x02, 0x03]);
    const [head, tail] = chunkPacked(frame, 1, 2);

    conn._handleDataMessage({ data: tail.slice().buffer });
    conn._handleDataMessage({ data: head.slice().buffer });

    expect(fail).not.toHaveBeenCalled();
    expect(delivered).toEqual([[1, 2, 3]]);
  });
});

describe("checkDeliveredFrameBound", () => {
  test("returns a terminal protocol error for an over-cap binary frame", () => {
    const err = checkDeliveredFrameBound(new Uint8Array(9), 8);
    expect(err).toBeInstanceOf(ConnectionError);
    expect(err?.kind).toBe("protocol");
    expect(err?.message).toBe(
      "inbound WebRTC frame exceeds its 8-byte size limit",
    );
  });

  test("accepts an at-cap binary frame", () => {
    expect(checkDeliveredFrameBound(new Uint8Array(8), 8)).toBeUndefined();
  });

  test("bounds a raw ArrayBuffer as well as a typed-array view", () => {
    expect(checkDeliveredFrameBound(new ArrayBuffer(9), 8)).toBeInstanceOf(
      ConnectionError,
    );
  });

  test("does not bound a non-binary frame", () => {
    expect(
      checkDeliveredFrameBound({ theirIndex: 1, iteration: 0 }, 1),
    ).toBeUndefined();
    expect(checkDeliveredFrameBound([1, 2, 3], 1)).toBeUndefined();
  });

  test.each([
    ["an ArrayBuffer", new ArrayBuffer(64)],
    ["a Uint8Array", new Uint8Array(64)],
  ])(
    "does not measure an object that only inherits from %s, and does not throw",
    (_label, prototype) => {
      expect(
        checkDeliveredFrameBound(Object.create(prototype) as object, 1),
      ).toBeUndefined();
    },
  );
});

test("caps a single string at the file size the CSV intake accepts", () => {
  // The per-string cap is set to the intake cap because a payload cell is not
  // length-bounded upstream: a cell that reached the wire from an admitted file
  // must not be refused here.
  expect(MAX_WEBRTC_STRING_BYTES).toBe(MAX_CSV_FILE_BYTES);
});

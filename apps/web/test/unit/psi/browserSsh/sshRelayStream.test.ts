import { afterEach, describe, expect, test, vi } from "vitest";

import { SFTP_CONNECTIONS_REFUSED_LINE } from "@alcove/failure-causes/failureCause";
import { SftpRelayCloseCode } from "@alcove/sftp-relay/protocol";

import {
  BrowserSshClientClosedError,
  BrowserSshRelayClosedError,
  BrowserSshUnreadLimitError,
  RELAY_CLOSE_SERVER_UNREACHABLE,
} from "@psi/transport/browserSsh/browserSshErrors";
import {
  SSH_RELAY_MAX_MESSAGE_BYTES,
  SSH_RELAY_SEND_WINDOW_BYTES,
  SSH_RELAY_SEND_WINDOW_LOW_BYTES,
  SshRelayStream,
} from "@psi/transport/browserSsh/sshRelayStream";
import { Buffer } from "@psi/transport/browserSsh/sshLibrary";

import { FakeRelaySocket } from "./fakeRelaySocket";

async function openStream(): Promise<{
  socket: FakeRelaySocket;
  stream: SshRelayStream;
}> {
  const socket = new FakeRelaySocket();
  const opening = SshRelayStream.open("ws://relay.test/sftp", () => socket);
  socket.open();
  return { socket, stream: await opening };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("SshRelayStream", () => {
  test("asks for binary messages as ArrayBuffers", async () => {
    const { socket } = await openStream();
    expect(socket.binaryType).toBe("arraybuffer");
  });

  test("splits a write at the relay's message cap", async () => {
    const { socket, stream } = await openStream();
    await stream.write(Buffer.alloc(2 * SSH_RELAY_MAX_MESSAGE_BYTES + 10, 7));
    expect(socket.sent.map((message) => message.length)).toEqual([
      SSH_RELAY_MAX_MESSAGE_BYTES,
      SSH_RELAY_MAX_MESSAGE_BYTES,
      10,
    ]);
  });

  test("holds a write while the send buffer is above the window, until it drains to the low mark", async () => {
    vi.useFakeTimers();
    const { socket, stream } = await openStream();
    socket.bufferedAmount = SSH_RELAY_SEND_WINDOW_BYTES + 1;
    let written = false;
    const writing = stream.write(Buffer.from([1])).then(() => {
      written = true;
    });
    await vi.advanceTimersByTimeAsync(200);
    expect(written).toBe(false);
    socket.bufferedAmount = SSH_RELAY_SEND_WINDOW_LOW_BYTES + 1;
    await vi.advanceTimersByTimeAsync(200);
    expect(written).toBe(false);
    socket.bufferedAmount = SSH_RELAY_SEND_WINDOW_LOW_BYTES;
    await vi.advanceTimersByTimeAsync(200);
    await writing;
    expect(socket.sent).toHaveLength(1);
  });

  test("delivers received bytes to reads", async () => {
    const { socket, stream } = await openStream();
    socket.receive(new Uint8Array([1, 2, 3, 4]));
    expect([...(await stream.read(2))!]).toEqual([1, 2]);
    expect([...(await stream.read(10))!]).toEqual([3, 4]);
  });

  test.each([
    ["in one message", [SFTP_CONNECTIONS_REFUSED_LINE], true],
    ["split across messages", ["Not allowed ", "at this time\r\n"], true],
    ["followed by more", [SFTP_CONNECTIONS_REFUSED_LINE, "x"], false],
    ["behind other bytes", ["x", SFTP_CONNECTIONS_REFUSED_LINE], false],
    ["cut short", ["Not allowed at this time"], false],
    ["replaced by another line", ["Exceeded MaxStartups\r\n"], false],
  ])(
    "tells whether all the server sent is the refusal line: %s",
    async (_name, messages, refused) => {
      const { socket, stream } = await openStream();
      expect(stream.connectionsRefused).toBe(false);
      for (const message of messages)
        socket.receive(new TextEncoder().encode(message));
      expect(stream.connectionsRefused).toBe(refused);
    },
  );

  test("ends reads on the relay's normal close", async () => {
    const { socket, stream } = await openStream();
    const reading = stream.read(4);
    socket.remoteClose(1000);
    await expect(reading).resolves.toBeNull();
    expect(stream.closeError).toBeNull();
  });

  test.each([
    [1000, true],
    [4000, true],
    [1001, false],
    [1006, false],
    [4002, false],
  ])(
    "tells whether the relay's close %i reports the server's end",
    async (code, targetEnded) => {
      const { socket, stream } = await openStream();
      socket.remoteClose(code);
      expect(stream.targetEnded).toBe(targetEnded);
    },
  );

  test("reads no server's end into the close that answers this client's own", async () => {
    const { socket, stream } = await openStream();
    await stream.close();
    socket.remoteClose(1000);
    expect(stream.targetEnded).toBe(false);
  });

  test.each([
    [1000, true],
    [4000, true],
    [1001, false],
  ])(
    "waits for the close event of a socket the relay is closing with %i, over a write that failed and this client's own close",
    async (code, targetEnded) => {
      const { socket, stream } = await openStream();
      socket.readyState = 2;
      await expect(stream.write(Buffer.from([1]))).rejects.toBeInstanceOf(
        BrowserSshRelayClosedError,
      );
      await stream.close();
      let settled = false;
      const settling = stream.relayCloseSettled(60_000).then(() => {
        settled = true;
      });
      await Promise.resolve();
      expect(settled).toBe(false);
      expect(stream.targetEnded).toBe(false);
      socket.remoteClose(code);
      await settling;
      expect(stream.targetEnded).toBe(targetEnded);
    },
  );

  test("stops waiting for a close event at the bound", async () => {
    vi.useFakeTimers();
    const { socket, stream } = await openStream();
    socket.readyState = 2;
    let settled = false;
    const settling = stream.relayCloseSettled(500).then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(499);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await settling;
    expect(stream.targetEnded).toBe(false);
  });

  test.each([
    ["is open", () => undefined],
    ["this client closed", (stream: SshRelayStream) => stream.close()],
    [
      "has closed",
      (_stream: SshRelayStream, socket: FakeRelaySocket) =>
        socket.remoteClose(1001),
    ],
    [
      "a text message ended",
      (_stream: SshRelayStream, socket: FakeRelaySocket) =>
        socket.receive("text"),
    ],
  ])("waits for no close event of a socket that %s", async (_, end) => {
    vi.useFakeTimers();
    const { socket, stream } = await openStream();
    await end(stream, socket);
    await stream.relayCloseSettled(60_000);
    expect(vi.getTimerCount()).toBe(0);
  });

  test("fails reads and writes with the relay's close code", async () => {
    const { socket, stream } = await openStream();
    const reading = stream.read(4);
    socket.remoteClose(4001, "target unreachable");
    await expect(reading).rejects.toMatchObject({
      name: "BrowserSshRelayClosedError",
      code: 4001,
      reason: "target unreachable",
    });
    await expect(stream.write(Buffer.from([1]))).rejects.toBeInstanceOf(
      BrowserSshRelayClosedError,
    );
  });

  test("says a relay that could not reach the server did not, and what to do", () => {
    expect(RELAY_CLOSE_SERVER_UNREACHABLE).toBe(
      SftpRelayCloseCode.targetUnreachable,
    );
    const { message } = new BrowserSshRelayClosedError(
      RELAY_CLOSE_SERVER_UNREACHABLE,
      "",
      false,
    );
    expect(message).toBe(
      "The SFTP relay could not reach the SFTP server. Ask whoever runs the " +
        "relay to check that the server is running and that the relay has the " +
        "server's address and port, then run the exchange again.",
    );
  });

  test("refuses a text message", async () => {
    const { socket, stream } = await openStream();
    const reading = stream.read(4);
    socket.receive("hello");
    await expect(reading).rejects.toThrow(/text message/);
  });

  test("ends the stream at a text message: closes the socket and never reads the bytes after it", async () => {
    const { socket, stream } = await openStream();
    socket.receive("hello");
    socket.receive(new Uint8Array([1, 2, 3]));
    socket.remoteClose(1000);
    expect(socket.closedWith).toBe(1000);
    await expect(stream.read(4)).rejects.toThrow(/text message/);
    await expect(stream.read(4)).rejects.toThrow(/text message/);
    await expect(stream.write(Buffer.from([1]))).rejects.toThrow(
      /text message/,
    );
  });

  test("rejects the open with the close code when the socket closes first", async () => {
    const socket = new FakeRelaySocket();
    const opening = SshRelayStream.open("ws://relay.test/sftp", () => socket);
    socket.remoteClose(1006);
    await expect(opening).rejects.toMatchObject({
      name: "BrowserSshRelayClosedError",
      code: 1006,
      opened: false,
      message: "The connection to the SFTP relay did not open (code 1006).",
    });
  });

  test("closes the socket normally when the session closes the stream", async () => {
    const { socket, stream } = await openStream();
    await stream.close();
    expect(socket.closedWith).toBe(1000);
    await expect(stream.read(1)).rejects.toThrow();
  });

  test.each(["close", "dispose"] as const)(
    "fails a write after a local %s with this client's close",
    async (method) => {
      const { stream } = await openStream();
      await stream[method]();
      await expect(stream.write(Buffer.from([1]))).rejects.toBeInstanceOf(
        BrowserSshClientClosedError,
      );
    },
  );

  test("keeps the relay's close for a write after the relay closed and the client disposed", async () => {
    const { socket, stream } = await openStream();
    socket.remoteClose(4002, "idle");
    stream.dispose();
    await expect(stream.write(Buffer.from([1]))).rejects.toMatchObject({
      name: "BrowserSshRelayClosedError",
      code: 4002,
      reason: "idle",
    });
  });
});

describe("SshRelayStream's unread bytes", () => {
  const LIMIT = 200_000;

  function limitedStream(): {
    socket: FakeRelaySocket;
    stream: SshRelayStream;
  } {
    const socket = new FakeRelaySocket();
    const stream = new SshRelayStream(socket, LIMIT);
    socket.open();
    return { socket, stream };
  }

  /** Reads `count` bytes however they are split. */
  async function readAll(
    stream: SshRelayStream,
    count: number,
  ): Promise<Uint8Array> {
    const parts: Array<Uint8Array> = [];
    for (let left = count; left > 0;) {
      const part = (await stream.read(Math.min(left, 777)))!;
      parts.push(part);
      left -= part.length;
    }
    return Buffer.concat(parts);
  }

  test("counts what has arrived and not been read", async () => {
    const { socket, stream } = limitedStream();
    socket.receive(new Uint8Array(1_000));
    expect(stream.unreadBytes).toBe(1_000);
    await readAll(stream, 300);
    expect(stream.unreadBytes).toBe(700);
    const waiting = readAll(stream, 800);
    socket.receive(new Uint8Array(100));
    await waiting;
    expect(stream.unreadBytes).toBe(0);
  });

  test("gives back what arrived in order, in messages of every size, read as they come or not", async () => {
    const { socket, stream } = limitedStream();
    const sent = Uint8Array.from({ length: 3 * LIMIT }, (_, at) => at * 31);
    const sizes = [1, 2, 40_000, 3, SSH_RELAY_MAX_MESSAGE_BYTES, 1, 500];
    const got: Array<Uint8Array> = [];
    for (let at = 0, turn = 0; at < sent.length; turn += 1) {
      const message = sent.subarray(at, at + sizes[turn % sizes.length]);
      const pending = turn % 3 === 0 ? stream.unreadBytes : 0;
      const reading = readAll(stream, pending + (turn % 3 === 0 ? 1 : 0));
      socket.receive(message);
      at += message.length;
      got.push(await reading);
    }
    got.push(await readAll(stream, stream.unreadBytes));
    expect(Buffer.concat(got).equals(Buffer.from(sent))).toBe(true);
  });

  test("keeps the small messages that arrive unread in few buffers", () => {
    const { socket, stream } = limitedStream();
    for (let sent = 0; sent < LIMIT; sent += 1)
      socket.receive(Uint8Array.of(sent));
    const { incomingData } = stream as unknown as {
      incomingData: Array<unknown>;
    };
    expect(stream.unreadBytes).toBe(LIMIT);
    expect(incomingData.length).toBe(
      Math.floor(LIMIT / SSH_RELAY_MAX_MESSAGE_BYTES),
    );
  });

  test.each([1000, 1006])(
    "gives the bytes that came before the relay's close %i, then its end",
    async (code) => {
      const { socket, stream } = limitedStream();
      socket.receive(Uint8Array.of(1, 2, 3));
      socket.remoteClose(code);
      expect([...(await stream.read(10))!]).toEqual([1, 2, 3]);
      const end = stream.read(1);
      if (code === 1000) await expect(end).resolves.toBeNull();
      else await expect(end).rejects.toBeInstanceOf(BrowserSshRelayClosedError);
    },
  );

  test("closes the socket past the limit, and not at it, with its own error over every later one", async () => {
    const { socket, stream } = limitedStream();
    const closed: Array<Error | undefined> = [];
    stream.closed(({ error }) => closed.push(error));
    socket.receive(new Uint8Array(LIMIT));
    expect(stream.isDisposed).toBe(false);

    socket.bufferedAmount = Infinity;
    const stalled = stream.write(Buffer.from([1]));
    socket.receive(new Uint8Array(1));
    expect(socket.closedWith).toBe(1000);
    expect(closed).toHaveLength(1);
    expect(closed[0]).toBeInstanceOf(BrowserSshUnreadLimitError);
    expect(closed[0]).toMatchObject({ limitBytes: LIMIT });
    await expect(stalled).rejects.toBe(closed[0]);

    socket.receive(new Uint8Array(LIMIT));
    socket.receive("text");
    socket.remoteClose(1006);
    expect(stream.unreadBytes).toBe(LIMIT + 1);
    expect(stream.endError).toBe(closed[0]);
    expect(stream.targetEnded).toBe(false);
    await expect(stream.write(Buffer.from([1]))).rejects.toBe(closed[0]);
  });
});

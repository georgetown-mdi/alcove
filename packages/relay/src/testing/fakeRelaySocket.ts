/**
 * A `WebSocket` as the relay client uses it, standing in for the relay's side
 * of one socket: `close()` records the code and leaves the socket closing
 * until {@link closedByRelay}, which is the relay's close or its answer to
 * one. The real relay is driven by each application's own suite.
 */
export class FakeRelaySocket extends EventTarget {
  readonly url: string;
  binaryType: BinaryType = "blob";
  readyState = 0;
  bufferedAmount = 0;
  /** Set to make each binary send add to `bufferedAmount`. */
  buffers = false;
  readonly sent: Array<string | Uint8Array> = [];
  /** The code each `close` of an open or connecting socket passed, in order. */
  readonly closeCalls: Array<number | undefined> = [];

  constructor(url = "") {
    super();
    this.url = url;
  }

  send(data: string | Uint8Array): void {
    if (this.readyState !== 1) throw new Error("send on a socket not open");
    this.sent.push(typeof data === "string" ? data : new Uint8Array(data));
    if (this.buffers && typeof data !== "string")
      this.bufferedAmount += data.byteLength;
  }

  close(code?: number): void {
    if (this.readyState >= 2) return;
    this.closeCalls.push(code);
    this.readyState = 2;
  }

  open(): void {
    this.readyState = 1;
    this.dispatchEvent(new Event("open"));
  }

  /** A control frame of the relay's. */
  control(type: string): void {
    this.fromRelay(JSON.stringify({ type }));
  }

  /** A message of the relay's, binary or text. */
  fromRelay(data: string | Uint8Array): void {
    const payload =
      typeof data === "string" ? data : new Uint8Array(data).buffer;
    this.dispatchEvent(new MessageEvent("message", { data: payload }));
  }

  /** The code goes through as given, where a `CloseEvent` makes it whole. */
  closedByRelay(code: number, reason = ""): void {
    this.readyState = 3;
    this.dispatchEvent(Object.assign(new Event("close"), { code, reason }));
  }

  textSent(): Array<string> {
    return this.sent.filter((data): data is string => typeof data === "string");
  }

  /** The `type` of each text frame sent. */
  frameTypes(): Array<unknown> {
    return this.textSent().map(
      // eslint-disable-next-line no-restricted-properties -- the client's own frame
      (text) => (JSON.parse(text) as { type: unknown }).type,
    );
  }

  binarySent(): Array<Uint8Array> {
    return this.sent.filter(
      (data): data is Uint8Array => typeof data !== "string",
    );
  }
}

/** A `createSocket` making a {@link FakeRelaySocket} for each dial. */
export function fakeRelaySockets(): {
  sockets: Array<FakeRelaySocket>;
  createSocket: (url: string) => WebSocket;
  /** Resolves as the `count`th socket is made. */
  dialed: (count: number) => Promise<FakeRelaySocket>;
} {
  const sockets: Array<FakeRelaySocket> = [];
  const waiters: Array<() => void> = [];
  return {
    sockets,
    createSocket: (url) => {
      const socket = new FakeRelaySocket(url);
      sockets.push(socket);
      for (const wake of waiters.splice(0)) wake();
      return socket as unknown as WebSocket;
    },
    async dialed(count) {
      while (sockets.length < count)
        await new Promise<void>((wake) => waiters.push(wake));
      return sockets[count - 1];
    },
  };
}

class LinkedRelaySocket extends FakeRelaySocket {
  partner: LinkedRelaySocket | undefined;

  override send(data: string | Uint8Array): void {
    super.send(data);
    if (typeof data === "string") return;
    const bytes = new Uint8Array(data);
    setTimeout(() => this.partner?.fromRelay(bytes), 0);
  }
}

/** One party's end of {@link linkedRelaySockets}. */
export interface LinkedRelayEnd {
  socket: FakeRelaySocket;
  /** Opens the socket once dialed, paired and started. */
  createSocket: () => WebSocket;
}

/**
 * Two parties' sockets on one relay, each binary message of one reaching the
 * other in order, as the relay forwards it.
 */
export function linkedRelaySockets(): [LinkedRelayEnd, LinkedRelayEnd] {
  const first = new LinkedRelaySocket();
  const second = new LinkedRelaySocket();
  first.partner = second;
  second.partner = first;
  const endOf = (socket: FakeRelaySocket): LinkedRelayEnd => ({
    socket,
    createSocket: () => {
      setTimeout(() => {
        socket.open();
        socket.control("paired");
        socket.control("start");
      }, 0);
      return socket as unknown as WebSocket;
    },
  });
  return [endOf(first), endOf(second)];
}

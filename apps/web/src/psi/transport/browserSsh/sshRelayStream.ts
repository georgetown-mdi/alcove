import { SFTP_CONNECTIONS_REFUSED_LINE } from "@alcove/failure-causes/failureCause";

import { BaseStream, Buffer } from "./sshLibrary";
import {
  BrowserSshClientClosedError,
  BrowserSshRelayClosedError,
  BrowserSshRelayTextMessageError,
  BrowserSshUnreadLimitError,
} from "./browserSshErrors";
import { markRelayNotOpened } from "./browserSftpRelayFailure";
import { sshUnreadLimitBytes } from "./sshSessionConfiguration";

/**
 * The largest message the SFTP relay takes from a browser
 * (docs/spec/SFTP_RELAY.md, Forwarding); a larger write is split.
 */
export const SSH_RELAY_MAX_MESSAGE_BYTES = 64 * 1024;

/** The send window's marks: a write waits while the socket's
 * `bufferedAmount` is above the high mark, until it drains to the low. */
export const SSH_RELAY_SEND_WINDOW_BYTES = 1024 * 1024;
export const SSH_RELAY_SEND_WINDOW_LOW_BYTES = 256 * 1024;

/** How often a write waiting on the window re-reads `bufferedAmount`; a
 * browser `WebSocket` raises no event as its buffer drains. */
const SEND_WINDOW_POLL_INTERVAL_MS = 20;

const SOCKET_CONNECTING = 0;
const SOCKET_OPEN = 1;
const CLOSE_NORMAL = 1000;
/** The relay's close for a target whose connection failed after it was
 * accepted (docs/spec/SFTP_RELAY.md, Close codes). */
const CLOSE_TARGET_FAILED = 4000;
/** The close code a socket that never opened reports in a browser. */
const CLOSE_ABNORMAL = 1006;

/** The part of a browser `WebSocket` the stream uses. */
export type RelaySocket = Pick<
  WebSocket,
  | "binaryType"
  | "bufferedAmount"
  | "readyState"
  | "send"
  | "close"
  | "addEventListener"
  | "removeEventListener"
>;

/**
 * The SSH library's byte stream over a WebSocket to the SFTP relay. Writes are
 * split at the relay's message cap and wait on the socket's send buffer, and a
 * close other than 1000 fails pending reads with
 * {@link BrowserSshRelayClosedError} carrying the relay's code. A text message
 * closes the socket and fails every later read and write, so no byte after it
 * is read. Over `unreadLimitBytes` bytes received and not yet read, the stream
 * closes with {@link BrowserSshUnreadLimitError}.
 */
export class SshRelayStream extends BaseStream {
  #closeError: BrowserSshRelayClosedError | null = null;
  #textMessageError: Error | null = null;
  #relayClosed = false;
  #targetEnded = false;
  /** Whether this client closed the socket before the relay began to. */
  #closedLocally = false;
  /** The server's first bytes, one past the refusal line's length at most, so
   * a longer answer that starts with the line does not equal it. */
  #opening = "";
  #unreadLimitError: BrowserSshUnreadLimitError | null = null;
  #unreadBytes = 0;
  /** What arrived while nothing was reading, copied into one buffer of a
   * message's largest size: each message held on its own takes some hundreds
   * of bytes, however few it brings. It follows the library's queue. */
  #tail: Buffer | null = null;
  #tailBytes = 0;
  #reading = false;

  constructor(
    private readonly socket: RelaySocket,
    private readonly unreadLimitBytes: number = sshUnreadLimitBytes(),
  ) {
    super();
    socket.binaryType = "arraybuffer";
    socket.addEventListener("message", (event: MessageEvent) => {
      if (this.#textMessageError !== null || this.#unreadLimitError !== null)
        return;
      if (event.data instanceof ArrayBuffer) {
        const data = Buffer.from(event.data);
        const room =
          SFTP_CONNECTIONS_REFUSED_LINE.length + 1 - this.#opening.length;
        if (room > 0)
          this.#opening += data.subarray(0, room).toString("latin1");
        this.#receive(data);
        return;
      }
      this.#textMessageError = new BrowserSshRelayTextMessageError();
      this.#closeSocket();
      this.onError(this.#textMessageError);
    });
    socket.addEventListener("close", (event: CloseEvent) => {
      this.#relayClosed = true;
      if (this.#textMessageError !== null || this.#unreadLimitError !== null)
        return;
      this.#flushTail();
      // A 1000 that answers this client's own close says nothing of the target.
      this.#targetEnded =
        !this.#closedLocally &&
        (event.code === CLOSE_NORMAL || event.code === CLOSE_TARGET_FAILED);
      if (event.code === CLOSE_NORMAL) {
        this.onEnd();
        return;
      }
      this.#closeError = new BrowserSshRelayClosedError(
        event.code,
        event.reason,
        this.#opening !== "",
      );
      this.onError(this.#closeError);
    });
  }

  /**
   * Open a WebSocket to `url` and resolve once it is open. An abort of
   * `signal` before then closes the socket and rejects with its reason; an
   * already-aborted signal rejects without opening one.
   */
  static open(
    url: string,
    createSocket: (url: string) => RelaySocket = (target) =>
      new WebSocket(target),
    signal?: AbortSignal,
  ): Promise<SshRelayStream> {
    if (signal?.aborted) return Promise.reject(signal.reason as Error);
    const socket = createSocket(url);
    const stream = new SshRelayStream(socket);
    return new Promise((resolve, reject) => {
      const settle = () => {
        socket.removeEventListener("open", onOpen);
        socket.removeEventListener("close", onClose);
        signal?.removeEventListener("abort", onAbort);
      };
      const onOpen = () => {
        settle();
        resolve(stream);
      };
      const onClose = (event: CloseEvent) => {
        settle();
        reject(
          new BrowserSshRelayClosedError(
            event.code || CLOSE_ABNORMAL,
            event.reason,
            false,
            false,
          ),
        );
      };
      const onAbort = () => {
        settle();
        stream.dispose();
        markRelayNotOpened(signal!.reason);
        reject(signal!.reason as Error);
      };
      socket.addEventListener("open", onOpen, { once: true });
      socket.addEventListener("close", onClose, { once: true });
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  /** Whether all the server has sent is OpenSSH's refusal line. */
  get connectionsRefused(): boolean {
    return this.#opening === SFTP_CONNECTIONS_REFUSED_LINE;
  }

  /** The relay's close, once the socket has closed with a code other than 1000. */
  get closeError(): BrowserSshRelayClosedError | null {
    return this.#closeError;
  }

  /** Whether the relay closed to say that the server's connection ended. */
  get targetEnded(): boolean {
    return this.#targetEnded;
  }

  /** What ended the stream from the other side: a server over the unread
   * limit, or the relay's close with a code other than 1000 or text message. */
  get endError(): Error | null {
    return this.#unreadLimitError ?? this.#textMessageError ?? this.#closeError;
  }

  /** How many bytes have arrived and not been read. */
  get unreadBytes(): number {
    return this.#unreadBytes;
  }

  override async read(
    ...args: Parameters<BaseStream["read"]>
  ): ReturnType<BaseStream["read"]> {
    if (this.#unreadBytes === this.#tailBytes) this.#flushTail();
    this.#reading = true;
    try {
      const data = await super.read(...args);
      this.#unreadBytes -= data?.length ?? 0;
      return data;
    } finally {
      this.#reading = false;
    }
  }

  #receive(data: Buffer): void {
    if (this.disposed) return;
    this.#unreadBytes += data.length;
    if (this.#unreadBytes > this.unreadLimitBytes) {
      this.#unreadLimitError = new BrowserSshUnreadLimitError(
        this.unreadLimitBytes,
      );
      this.#tail = null;
      void this.close(this.#unreadLimitError);
      return;
    }
    if (this.#reading && this.#tailBytes === 0) {
      this.onData(data);
      return;
    }
    for (let offset = 0; offset < data.length;) {
      this.#tail ??= Buffer.alloc(SSH_RELAY_MAX_MESSAGE_BYTES);
      const copied = data.copy(this.#tail, this.#tailBytes, offset);
      this.#tailBytes += copied;
      offset += copied;
      if (this.#tailBytes === this.#tail.length) this.#flushTail();
    }
  }

  /** Hand the tail to the library's queue. */
  #flushTail(): void {
    if (this.#tail !== null && this.#tailBytes > 0)
      this.onData(this.#tail.subarray(0, this.#tailBytes));
    this.#tail = null;
    this.#tailBytes = 0;
  }

  /**
   * Wait, `boundMs` at most, for the close event of a socket the relay is
   * closing, after which {@link targetEnded} says whether the server's
   * connection ended. Resolves at once for a socket that is not closing, that
   * this client closed, or whose close event has come.
   */
  async relayCloseSettled(boundMs: number): Promise<void> {
    if (
      this.#relayClosed ||
      this.#closedLocally ||
      this.#textMessageError !== null ||
      this.#closable()
    )
      return;
    await new Promise<void>((resolve) => {
      const settle = () => {
        clearTimeout(timer);
        this.socket.removeEventListener("close", settle);
        resolve();
      };
      const timer = setTimeout(settle, boundMs);
      this.socket.addEventListener("close", settle);
    });
  }

  async write(data: Buffer): Promise<void> {
    for (
      let offset = 0;
      offset < data.length;
      offset += SSH_RELAY_MAX_MESSAGE_BYTES
    ) {
      if (this.socket.bufferedAmount > SSH_RELAY_SEND_WINDOW_BYTES)
        await this.#drain();
      this.#requireOpen();
      // `buffer`'s Buffer is backed by an ArrayBuffer, never a shared one.
      this.socket.send(
        data.subarray(
          offset,
          offset + SSH_RELAY_MAX_MESSAGE_BYTES,
        ) as Uint8Array<ArrayBuffer>,
      );
    }
  }

  close(error?: Error): Promise<void> {
    if (!this.disposed) {
      this.disposed = true;
      this.#closedLocally = this.#closeSocket();
      this.onError(error ?? new Error("The SSH stream was closed."));
      this.fireOnClose(error);
    }
    return Promise.resolve();
  }

  override dispose(): void {
    if (!this.disposed) {
      this.#closedLocally = this.#closeSocket();
    }
    super.dispose();
  }

  /** Whether the socket is one this client can still close. */
  #closable(): boolean {
    return (
      this.socket.readyState === SOCKET_OPEN ||
      this.socket.readyState === SOCKET_CONNECTING
    );
  }

  /** Close the socket, and tell whether this call is what closed it. */
  #closeSocket(): boolean {
    const closable = this.#closable();
    if (closable) this.socket.close(CLOSE_NORMAL);
    return closable;
  }

  #requireOpen(): void {
    if (this.socket.readyState === SOCKET_OPEN && !this.disposed) return;
    if (this.#unreadLimitError !== null) throw this.#unreadLimitError;
    if (this.#textMessageError !== null) throw this.#textMessageError;
    if (this.#closedLocally) throw new BrowserSshClientClosedError();
    throw (
      this.#closeError ??
      new BrowserSshRelayClosedError(
        CLOSE_ABNORMAL,
        "the socket is not open",
        this.#opening !== "",
      )
    );
  }

  async #drain(): Promise<void> {
    while (this.socket.bufferedAmount > SSH_RELAY_SEND_WINDOW_LOW_BYTES) {
      this.#requireOpen();
      await new Promise((resolve) =>
        setTimeout(resolve, SEND_WINDOW_POLL_INTERVAL_MS),
      );
    }
  }
}

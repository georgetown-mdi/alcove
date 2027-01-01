import net from "node:net";
import type { AddressInfo, Socket } from "node:net";

import type { SftpServerHandle } from "./types";

/**
 * A TCP relay in front of an SFTP server, which resets a connection (TCP RST)
 * instead of closing it. It reads nothing of the SSH traffic, so it serves the
 * in-process server and a native sshd alike.
 */
export interface ResettingRelay {
  /** `server`, reached through this relay. */
  handle: SftpServerHandle;
  /**
   * Reset the connection in place of passing on the next piece of the server's
   * traffic at which `when` holds, so the server has done what `when` reads and
   * the client never hears of it. Once; `when` runs again for each piece.
   */
  resetBeforeReply: (when: () => boolean) => void;
  /**
   * Reset the connection in place of passing on the client's next piece of
   * traffic, so the server never sees it. Once.
   */
  resetBeforeRequest: () => void;
  /** Whether a reset set up by either of the above has yet to happen. */
  resetPending: () => boolean;
  /**
   * Reset each of the next `count` connections in place of passing on the piece
   * of the server's traffic that takes its total past `afterBytes`. The pieces
   * before that one reach the client.
   */
  resetNextConnections: (count: number, afterBytes?: number) => void;
  /** Send each later connection to `server` instead. */
  forwardTo: (server: SftpServerHandle) => void;
  /** The connections accepted, each of which is one dial. */
  connections: () => number;
  /** The connections still open on the client's side. */
  openConnections: () => number;
  stop: () => Promise<void>;
}

/** Start a {@link ResettingRelay} in front of `server`. */
export async function startResettingRelay(
  server: SftpServerHandle,
): Promise<ResettingRelay> {
  let target = server;
  let accepted = 0;
  let replyReset: (() => boolean) | undefined;
  let requestReset = false;
  let connectionsToReset = 0;
  let resetAfterBytes = 0;
  const clients = new Set<Socket>();

  const listener = net.createServer((client) => {
    accepted += 1;
    clients.add(client);
    const upstream = net.connect(target.port, target.host);
    client.setNoDelay(true);
    upstream.setNoDelay(true);
    const resetsItself = connectionsToReset > 0;
    if (resetsItself) connectionsToReset -= 1;
    const bytesAllowed = resetAfterBytes;
    const reset = (): void => {
      client.resetAndDestroy();
      upstream.destroy();
    };
    client.on("error", () => {});
    upstream.on("error", () => {});
    client.on("close", () => {
      clients.delete(client);
      upstream.destroy();
    });
    upstream.on("end", () => client.end());
    upstream.on("close", () => client.destroySoon());
    client.on("data", (chunk) => {
      if (requestReset) {
        requestReset = false;
        reset();
      } else upstream.write(chunk);
    });
    upstream.on("data", (chunk) => {
      if (client.destroyed) return;
      if (resetsItself && upstream.bytesRead > bytesAllowed) reset();
      else if (replyReset?.() === true) {
        replyReset = undefined;
        reset();
      } else client.write(chunk);
    });
  });
  await new Promise<void>((listening) => {
    listener.listen(0, "127.0.0.1", () => listening());
  });

  return {
    handle: {
      ...server,
      host: "127.0.0.1",
      port: (listener.address() as AddressInfo).port,
    },
    resetBeforeReply: (when) => {
      replyReset = when;
    },
    resetBeforeRequest: () => {
      requestReset = true;
    },
    resetPending: () => requestReset || replyReset !== undefined,
    resetNextConnections: (count, afterBytes = 0) => {
      connectionsToReset = count;
      resetAfterBytes = afterBytes;
    },
    forwardTo: (next) => {
      target = next;
    },
    connections: () => accepted,
    openConnections: () => clients.size,
    stop: async () => {
      for (const client of clients) client.destroy();
      await new Promise<void>((closed) => listener.close(() => closed()));
    },
  };
}

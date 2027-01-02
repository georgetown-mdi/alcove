import { vi } from "vitest";

import { SshClientSession } from "@psi/transport/browserSsh/sshLibrary";

/** One SSH message a client session sent or received, by the library's class
 * name for it, in the order of the connection. */
export interface SshPacket {
  direction: "sent" | "received";
  name: string;
}

/** The name {@link SshPacket} gives channel data, the SFTP requests and
 * replies. */
export const CHANNEL_DATA = "ChannelDataMessage";

/** What a key exchange looks like in an {@link SshPacket} log. */
const KEX_INIT = "KeyExchangeInitMessage";
const NEW_KEYS = "NewKeysMessage";
const KEY_EXCHANGE_PACKETS: ReadonlyArray<string> = [
  KEX_INIT,
  "KeyExchangeDhInitMessage",
  NEW_KEYS,
];

/** One session {@link logSshSessions} saw connect. */
export interface LoggedSshSession {
  session: SshClientSession;
  packets: Array<SshPacket>;
}

/**
 * Log the packets of every client session that connects from here on, until
 * the test's mocks are restored. The library traces a sent packet as it writes
 * it, so the order is the one on the wire. `configure` sees each session
 * before it connects.
 */
export function logSshSessions(
  configure: (session: SshClientSession) => void = () => undefined,
): Array<LoggedSshSession> {
  const sessions: Array<LoggedSshSession> = [];
  const connect = SshClientSession.prototype.connect;
  vi.spyOn(SshClientSession.prototype, "connect").mockImplementation(function (
    this: SshClientSession,
    ...args
  ) {
    const packets: Array<SshPacket> = [];
    this.config.traceChannelData = true;
    this.trace = (_level, _eventId, message) => {
      // The library traces channel data as its bytes, `[<length>]` first, and
      // every other message by its class name.
      const packet = /^(Sending|Receiving) #\d+ (\w+|\[)/.exec(message);
      if (packet !== null)
        packets.push({
          direction: packet[1] === "Sending" ? "sent" : "received",
          name: packet[2] === "[" ? CHANNEL_DATA : packet[2],
        });
    };
    sessions.push({ session: this, packets });
    configure(this);
    return connect.apply(this, args);
  });
  return sessions;
}

/** What a log shows of its key exchanges. */
export interface KeyExchangeSummary {
  /** Exchanges that ended, the first one included. */
  completed: number;
  /** Of those, the later ones the server's message began. */
  startedByServer: number;
  /** Every other packet the client sent from its own KEXINIT until the
   * server's NEWKEYS, which RFC 4253, section 7.1, and the change of keys
   * both forbid. */
  sentDuring: Array<string>;
}

/** Read the key exchanges out of `packets`. */
export function keyExchangesIn(
  packets: ReadonlyArray<SshPacket>,
): KeyExchangeSummary {
  const summary: KeyExchangeSummary = {
    completed: 0,
    startedByServer: 0,
    sentDuring: [],
  };
  let clientStarted = false;
  let serverStarted = false;
  for (const { direction, name } of packets) {
    if (direction === "sent") {
      if (name === KEX_INIT) {
        clientStarted = true;
        if (serverStarted) summary.startedByServer += 1;
      } else if (clientStarted && !KEY_EXCHANGE_PACKETS.includes(name))
        summary.sentDuring.push(name);
    } else if (name === KEX_INIT) serverStarted = true;
    else if (name === NEW_KEYS) {
      summary.completed += 1;
      clientStarted = serverStarted = false;
    }
  }
  return summary;
}

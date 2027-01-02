import PSI from "@openmined/psi.js";
import { describe, expect, test, vi } from "vitest";

import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { ConnectionError } from "@alcove/errors/errors";
import { prepareForExchange, runExchange } from "@alcove/exchange/exchange";
import {
  exchangeRecordFromFailure,
  exchangeRecordOwedButUnbuilt,
} from "@alcove/exchange/failureRecords";
import {
  bothOutput,
  firstNameTerms,
} from "@alcove/linkage-terms/testing/minimalTerms";
import { linkedRelaySockets } from "@alcove/relay/testing/fakeRelaySocket";
import { EncryptedMessageConnection } from "@alcove/session/encryptedMessageConnection";
import { SEND_WINDOW_BYTES } from "@alcove/webrtc/framedTransport";
import { packCloseSentinel } from "@alcove/webrtc/peerjsWire";

import { webRtcMessageConnection } from "../../../src/connection/webrtc/webrtcMessageConnection";
import { openWebSocketRelayMessageConnection } from "../../../src/connection/webrtc/websocketRelayConnection";
import { webSocketRelayDialFor } from "../../../src/connection/webrtc/websocketRelayDial";

import type { RTCDataChannel } from "werift";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { PreparedExchange } from "@alcove/exchange/exchange";
import type { HandshakeRole } from "@alcove/connection/handshakeRole";
import type { WebRtcPeerSession } from "../../../src/connection/webrtc/weriftPeer";

/**
 * The exchange record of a run cut in the first part of its payload
 * (docs/spec/EXCHANGE_RECORD.md, When a record is owed), over the two
 * transports that hand a frame over a piece at a time: a whole encrypted
 * exchange between two parties whose channels are linked in memory, the part
 * larger than the send window.
 */

const psiLibrary = await PSI();

const SESSION_KEY = new Uint8Array(32).fill(0x47) as Uint8Array<ArrayBuffer>;
const SHORT_LIMIT_MS = 1_500;
const LONG_LIMIT_MS = 30_000;

/** One party's end of a linked pair, as the cuts below drive it. */
interface End {
  connection: MessageConnection;
  /** From here on the partner takes nothing, so the window fills; `full` says
   * it already has. */
  stopDraining: (full: boolean) => void;
  piecesHandedOver: () => number;
  /** The partner's process or network is gone. */
  partnerGone: () => void;
  /** The partner closed in turn. */
  partnerClosed: () => void;
  /** This party's operator stopped the run. */
  stopped: () => void;
}

type OpenPair = (limitMs: number) => Promise<[End, End]>;

class LinkedChannel {
  readyState = "open";
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  onmessage: ((event: { data: unknown }) => void) | undefined;
  onclose: (() => void) | undefined;
  partner: LinkedChannel | undefined;
  held = false;
  sent = 0;
  addEventListener(): void {}
  removeEventListener(): void {}
  send(data: Buffer): void {
    this.sent += 1;
    if (this.held) this.bufferedAmount += data.byteLength;
    setImmediate(() => this.partner?.onmessage?.({ data }));
  }
  close(): void {
    this.readyState = "closed";
  }
}

const openDataChannels: OpenPair = (limitMs) => {
  const channels = [new LinkedChannel(), new LinkedChannel()] as const;
  channels[0].partner = channels[1];
  channels[1].partner = channels[0];
  const ends = channels.map((channel, index): End => {
    let onLost: (() => void) | undefined;
    let connected = true;
    const session: WebRtcPeerSession = {
      channel: channel as unknown as RTCDataChannel,
      isConnected: () => connected,
      outboundAcknowledged: () => true,
      outboundTransmitted: () => true,
      onDisconnected: (handler) => (onLost = handler),
      close: () => Promise.resolve(),
    };
    return {
      connection: webRtcMessageConnection(session, {
        inactivityTimeoutMs: index === 0 ? limitMs : LONG_LIMIT_MS,
      }),
      stopDraining: (full) => {
        channel.held = true;
        if (full) channel.bufferedAmount = SEND_WINDOW_BYTES;
      },
      piecesHandedOver: () => channel.sent,
      partnerGone: () => {
        connected = false;
        onLost?.();
      },
      partnerClosed: () =>
        channel.onmessage?.({ data: Buffer.from(packCloseSentinel()) }),
      stopped: () => {},
    };
  });
  return Promise.resolve([ends[0], ends[1]]);
};

const openRelaySockets: OpenPair = async (limitMs) => {
  const secret = generateSharedSecret();
  const ends = await Promise.all(
    linkedRelaySockets().map(async ({ socket, createSocket }, index) => {
      const dial = await webSocketRelayDialFor(
        { websocketRelay: "wss://relay.example.org/relay" },
        secret,
        index === 0 ? "inviter" : "acceptor",
      );
      if (dial === undefined) throw new Error("no relay dial");
      const interrupted = new AbortController();
      const opening = openWebSocketRelayMessageConnection(dial, {
        createSocket,
        signal: interrupted.signal,
        inactivityTimeoutMs: index === 0 ? limitMs : LONG_LIMIT_MS,
      });
      const end: End = {
        connection: await opening,
        stopDraining: (full) => {
          socket.buffers = true;
          if (full) socket.bufferedAmount = SEND_WINDOW_BYTES;
        },
        piecesHandedOver: () => socket.binarySent().length,
        partnerGone: () => socket.closedByRelay(4000),
        partnerClosed: () =>
          socket.fromRelay(new Uint8Array(packCloseSentinel())),
        stopped: () => interrupted.abort(),
      };
      return end;
    }),
  );
  return [ends[0], ends[1]];
};

// Together more than the send window, in one part.
const ROWS = ["Carol", "Elizabeth", "Henry"].map((first_name) => ({
  first_name,
  note: first_name.padEnd(SEND_WINDOW_BYTES, "x"),
}));

const partyOf = (identity: string): PreparedExchange =>
  prepareForExchange(
    {
      metadata: [
        {
          name: "first_name",
          type: "first_name",
          role: "linkage",
          isPayload: false,
        },
        { name: "note", type: "other", role: "payload", isPayload: true },
      ],
      linkageTerms: { ...firstNameTerms, identity, output: bothOutput },
    },
    identity,
    ROWS,
    ["first_name", "note"],
  );

const CUTS = [
  ["the partner goes", (end) => end.partnerGone()],
  ["the partner closes", (end) => end.partnerClosed()],
  ["the time limit on a send passes", () => {}, SHORT_LIMIT_MS],
  [
    "a person stops the run",
    (end, messages) => {
      end.stopped();
      void messages.close().catch(() => {});
    },
  ],
] as ReadonlyArray<
  [string, (end: End, messages: MessageConnection) => void, number?]
>;

describe.each([
  ["the data channel", openDataChannels],
  ["the WebSocket relay", openRelaySockets],
] as const)("over %s", (_channel, openPair) => {
  describe.each(["initiator", "responder"] as const)(
    "on the %s's side",
    (role) => {
      describe.each([
        ["after some of the first part was handed over", false],
        ["with none of the first part handed over", true],
      ] as const)("%s", (_when, nothingHandedOver) => {
        test.each(CUTS)(
          `a run that ends where %s leaves ${nothingHandedOver ? "no record" : "a record"}`,
          async (_cut, cut, limitMs = LONG_LIMIT_MS) => {
            const [own, other] = await openPair(limitMs);
            const partnerRole: HandshakeRole =
              role === "initiator" ? "responder" : "initiator";
            const [messages, partnerMessages] = await Promise.all([
              EncryptedMessageConnection.create(
                own.connection,
                SESSION_KEY,
                role,
              ),
              EncryptedMessageConnection.create(
                other.connection,
                SESSION_KEY,
                partnerRole,
              ),
            ]);
            let handedOverBefore = 0;
            let pieces = 0;
            const partnerRun = runExchange(
              partnerMessages,
              partnerRole,
              partyOf("Partner Co"),
              { psiLibrary },
            ).catch((reason: unknown) => reason);
            const failed = new Promise<unknown>((resolve, reject) => {
              void runExchange(messages, role, partyOf("Own Co"), {
                psiLibrary,
                beforePayloadSend: () => {
                  own.stopDraining(nothingHandedOver);
                  handedOverBefore = own.piecesHandedOver();
                  const atTheWindow = nothingHandedOver
                    ? new Promise((resolve) => setTimeout(resolve, 50))
                    : vi.waitFor(() =>
                        expect(
                          own.piecesHandedOver() - handedOverBefore,
                        ).toBeGreaterThan(1),
                      );
                  void atTheWindow.then(() => {
                    pieces = own.piecesHandedOver() - handedOverBefore;
                    cut(own, messages);
                  }, reject);
                },
              }).then(
                () => reject(new Error("expected the cut to end the run")),
                resolve,
              );
            });
            const failure = await failed;

            expect(failure).toBeInstanceOf(ConnectionError);
            const kept = exchangeRecordFromFailure(failure);
            if (nothingHandedOver) {
              expect(pieces).toBe(0);
              expect(kept).toBeUndefined();
              expect(exchangeRecordOwedButUnbuilt(failure)).toBe(false);
            } else {
              expect(pieces).toBeGreaterThan(1);
              expect(kept?.record.outcome).toBe("receipt-swap-terminated");
              expect(kept?.record.governance.payloadSent).toEqual([
                { name: "note" },
              ]);
              expect(kept?.record.governance.payloadReceived).toEqual(
                role === "initiator" ? [] : [{ name: "note" }],
              );
            }

            other.partnerGone();
            await partnerRun;
          },
          20_000,
        );
      });
    },
  );
});

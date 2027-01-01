import {
  PSI_SET_PART_HEADER_BYTES,
  psiSetPartPayloadBytes,
} from "@alcove/psi/psiSetParts";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";

import { dial, listen, wrap } from "./wrappedRoundParty";

import type { DataConnection } from "peerjs";
import type { FailureCause } from "@alcove/failure-causes/failureCause";
import type { MessageConnection } from "@alcove/connection/messageConnection";

// Both pages of browserFullQueue.ts, bundled by it: the measured page, which
// receives over the web app's data-channel connection in the application wrap
// and reads nothing until the bench says so, and the partner's page, which
// sends binary frames back to back over the same.

/** What the measured page's connection ended with. */
export interface ConnectionEnd {
  readonly message: string;
  readonly cause?: FailureCause;
}

/** What reading the queue gave. */
export interface ReadOutcome {
  readonly framesRead: number;
  /** Every frame read was the one sent in its place, whole. */
  readonly everyFrameAsSent: boolean;
  readonly end?: ConnectionEnd;
}

/** The calls browserFullQueue.ts makes on its pages. */
export interface FullQueueProbe {
  listen: (brokerPort: number, sharedSecret: string) => Promise<void>;
  accept: (sessionKey: ReadonlyArray<number>) => Promise<void>;
  /** Makes the frame to send and answers its length. */
  makeFrame: () => number;
  send: (frames: number) => Promise<void>;
  connect: (
    brokerPort: number,
    sharedSecret: string,
    sessionKey: ReadonlyArray<number>,
  ) => Promise<void>;
  /** Resolves once the connection has failed, with what it failed with. */
  ended: () => Promise<ConnectionEnd>;
  /** Reads `frames` frames of `frameBytes`, or fewer where a read fails. */
  read: (frames: number, frameBytes: number) => Promise<ReadOutcome>;
}

// Exposed by the bench before the page loads.
declare function benchFrameArrived(receivedBytes: number): Promise<void>;
declare function benchFrameRead(): Promise<void>;

// The most bytes one `crypto.getRandomValues` call fills.
const RANDOM_FILL_BYTES = 65_536;

let channel: Promise<DataConnection> | undefined;
let connection: MessageConnection | undefined;
let frame = new Uint8Array(0);

function connected(): MessageConnection {
  if (!connection) throw new Error("the page is not connected");
  return connection;
}

function connectionEnd(error: unknown): ConnectionEnd {
  const cause = failureCauseOf(error);
  return { message: String(error), ...(cause === undefined ? {} : { cause }) };
}

function frameIndex(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, 4);
}

const probe: FullQueueProbe = {
  async listen(brokerPort, sharedSecret) {
    ({ channel } = await listen(brokerPort, sharedSecret));
  },
  async accept(sessionKey) {
    if (!channel) throw new Error("listen has not run");
    connection = await wrap(await channel, sessionKey, "responder");
  },
  makeFrame() {
    // The frame a PSI set part fills, the largest a sender sends.
    frame = new Uint8Array(
      PSI_SET_PART_HEADER_BYTES + psiSetPartPayloadBytes(connected()),
    );
    for (let at = 0; at < frame.length; at += RANDOM_FILL_BYTES)
      crypto.getRandomValues(frame.subarray(at, at + RANDOM_FILL_BYTES));
    return frame.length;
  },
  async send(frames) {
    for (let index = 0; index < frames; index++) {
      frameIndex(frame).setUint32(0, index);
      await connected().send(frame);
    }
  },
  async connect(brokerPort, sharedSecret, sessionKey) {
    const dialed = await dial(brokerPort, sharedSecret);
    // Before the connection's own listener, which ends the channel on the
    // frame it refuses. PeerJS types the event with one argument.
    (
      dialed.on as (
        event: "data",
        listener: (data: unknown, receivedBytes: number) => void,
      ) => unknown
    ).call(dialed, "data", (_data, receivedBytes) => {
      void benchFrameArrived(receivedBytes);
    });
    connection = await wrap(dialed, sessionKey, "initiator");
  },
  async ended() {
    const terminated = connected().terminated?.();
    if (!terminated) throw new Error("the connection does not report its end");
    return connectionEnd(await terminated);
  },
  async read(frames, frameBytes) {
    let framesRead = 0;
    let everyFrameAsSent = true;
    try {
      while (framesRead < frames) {
        const received = await connected().receive();
        everyFrameAsSent &&=
          received instanceof Uint8Array &&
          received.length === frameBytes &&
          frameIndex(received).getUint32(0) === framesRead;
        framesRead++;
        await benchFrameRead();
      }
    } catch (error) {
      return { framesRead, everyFrameAsSent, end: connectionEnd(error) };
    }
    return { framesRead, everyFrameAsSent };
  },
};

(
  globalThis as unknown as { fullQueueProbe: () => FullQueueProbe }
).fullQueueProbe = () => probe;

import { expect, test, vi } from "vitest";

import PSI from "@openmined/psi.js";

import {
  MAX_PSI_SET_WEBRTC_FRAMES,
  countOnlyRunAheadBytes,
  createMessagePipe,
  type MessageConnection,
} from "@alcove/connection/messageConnection";
import { PSI_ENCODED_ELEMENT_BYTES } from "@alcove/connection/webrtcOutboundBound";

import { PeerAbortError } from "@alcove/errors/errors";
import {
  connectionLayer,
  PARTNER_SET_OVER_CAPACITY_ABORT_REASON,
} from "@alcove/connection/partnerAbortFrame";
import { EncryptedMessageConnection } from "@alcove/session/encryptedMessageConnection";

import { runExchange } from "../src/exchange.ts";
import type { Output } from "@alcove/linkage-terms/linkageTermsSchema";

import { distinctFirstName, prepared } from "./preparedExchange.ts";

const psiLibrary = await PSI();

// A per-frame bound low enough that a few dozen values send both single-pass
// messages in parts, so no multi-gigabyte run is needed.
const LOWERED_FRAME_BOUND = 300;

function header(part: Uint8Array): {
  index: number;
  count: number;
  setBytes: number;
} {
  const view = new DataView(part.buffer, part.byteOffset, part.byteLength);
  return {
    index: view.getUint32(0),
    count: view.getUint32(4),
    setBytes: Number(view.getBigUint64(8)),
  };
}

// The queue byte bound the count-only crossing derives at the lowered bound.
const LOWERED_QUEUE_BYTES = countOnlyRunAheadBytes(
  MAX_PSI_SET_WEBRTC_FRAMES,
  LOWERED_FRAME_BOUND,
);

// One first-name row per name, prepared as `identity` for a single-pass run.
function singlePassRows(
  identity: string,
  names: Array<string>,
  output: Output,
): ReturnType<typeof prepared> {
  return prepared(
    identity,
    names.map((first_name) => ({ first_name })),
    { terms: { linkageStrategy: "single-pass", output } },
  );
}

// `conn` stating the lowered frame bound, recording each queue bound it holds.
function loweredRecordingHolds(
  conn: MessageConnection,
  holds: Array<number | undefined>,
): MessageConnection {
  const hold = conn.holdInboundQueueBytes?.bind(conn);
  return Object.assign(conn, {
    outboundWebRtcFrameBound: () => LOWERED_FRAME_BOUND,
    holdInboundQueueBytes: (bytes: number | undefined) => {
      holds.push(bytes);
      hold?.(bytes);
    },
  });
}

const sharedNames = Array.from({ length: 20 }, (_, i) => distinctFirstName(i));
const receiverNames = [
  ...sharedNames,
  ...Array.from({ length: 10 }, (_, i) => distinctFirstName(100 + i)),
];
const senderNames = [
  ...sharedNames,
  ...Array.from({ length: 20 }, (_, i) => distinctFirstName(200 + i)),
];
const bothOutput: Output = { expectsOutput: true, shareWithPartner: true };

test.each([
  ["the initiator", "is sent its table", true, false],
  ["the responder", "is sent its table", false, false],
  ["the initiator", "is sent no table", true, true],
  ["the responder", "is sent no table", false, true],
])(
  "a conforming exchange in parts whose reply receiver is %s and whose sender %s completes on a queue at the count-only bound",
  async (_receiver, _table, receiverIsInitiator, withheld) => {
    const [a, b] = createMessagePipe({ byteCapacity: LOWERED_QUEUE_BYTES });
    const holds: Array<number | undefined> = [];
    const receiverOutput: Output = withheld
      ? { expectsOutput: true, shareWithPartner: false }
      : bothOutput;
    const senderOutput: Output = withheld
      ? { expectsOutput: false, shareWithPartner: true }
      : bothOutput;
    const receiverParty = singlePassRows(
      receiverIsInitiator ? "Initiator Co" : "Responder Co",
      receiverNames,
      receiverOutput,
    );
    const senderParty = singlePassRows(
      receiverIsInitiator ? "Responder Co" : "Initiator Co",
      senderNames,
      senderOutput,
    );
    const [initiator, responder] = await Promise.all([
      runExchange(
        loweredRecordingHolds(a, holds),
        "initiator",
        receiverIsInitiator ? receiverParty : senderParty,
        { psiLibrary },
      ),
      runExchange(
        loweredRecordingHolds(b, holds),
        "responder",
        receiverIsInitiator ? senderParty : receiverParty,
        { psiLibrary },
      ),
    ]);
    const [receiverResult, senderResult] = receiverIsInitiator
      ? [initiator, responder]
      : [responder, initiator];
    expect(holds[0]).toBeGreaterThan(LOWERED_QUEUE_BYTES);
    expect(holds.slice(1)).toStrictEqual([undefined]);
    expect(receiverResult.associationTable?.[0]).toHaveLength(20);
    expect(senderResult.associationTable?.[0].length).toBe(
      withheld ? undefined : 20,
    );
  },
);

const manySenderNames = [
  ...senderNames,
  ...Array.from({ length: 60 }, (_, i) => distinctFirstName(300 + i)),
];

// An encrypted exchange in parts whose initiator receives the reply, each party
// given the check on the sets it joins and closing its connection as its run
// ends, settled as [receiver, sender]. `cutOff.party` sends the second part of
// its set of `cutOff.setBytes` bytes only once its partner has closed.
async function runWithJoinedSetChecks(
  strategy: "single-pass" | "cascade",
  receiverCheck: (setBytes: number) => void,
  senderCheck: (setBytes: number) => void,
  cutOff?: { party: "receiver" | "sender"; setBytes: number },
): Promise<Array<PromiseSettledResult<unknown>>> {
  const party = (identity: string, names: Array<string>) =>
    prepared(
      identity,
      names.map((first_name) => ({ first_name })),
      { terms: { linkageStrategy: strategy, output: bothOutput } },
    );
  const sessionKey = new Uint8Array(32).fill(7);
  const [rawA, rawB] = createMessagePipe();
  const [a, b] = await Promise.all([
    EncryptedMessageConnection.create(rawA, sessionKey, "initiator"),
    EncryptedMessageConnection.create(rawB, sessionKey, "responder"),
  ]);
  const inParts = (
    conn: MessageConnection,
    partner: MessageConnection,
    party: "receiver" | "sender",
  ): MessageConnection =>
    connectionLayer(conn, {
      outboundWebRtcFrameBound: () => LOWERED_FRAME_BOUND,
      send: async (frame) => {
        if (frame instanceof Uint8Array && cutOff?.party === party) {
          const { index, setBytes } = header(frame);
          if (index === 1 && setBytes === cutOff.setBytes)
            await partner.terminated?.();
        }
        return conn.send(frame);
      },
    });
  return Promise.allSettled([
    runExchange(
      inParts(a, b, "receiver"),
      "initiator",
      party("Initiator Co", receiverNames),
      { psiLibrary, checkJoinedSet: receiverCheck },
    ).finally(() => a.close()),
    runExchange(
      inParts(b, a, "sender"),
      "responder",
      party("Responder Co", manySenderNames),
      { psiLibrary, checkJoinedSet: senderCheck },
    ).finally(() => b.close()),
  ]);
}

const REQUEST_BYTES = receiverNames.length * PSI_ENCODED_ELEMENT_BYTES;
// The row count and one table word a sender row.
const TAIL_BYTES = 4 + 4 * manySenderNames.length;

test.each([
  ["single-pass", [REQUEST_BYTES, TAIL_BYTES]],
  ["cascade", [REQUEST_BYTES]],
] as const)(
  "a %s exchange weighs each set it joins at its stated length, and no setup",
  async (strategy, receiverWeighs) => {
    const receiverCheck = vi.fn();
    const senderCheck = vi.fn();
    const settled = await runWithJoinedSetChecks(
      strategy,
      receiverCheck,
      senderCheck,
    );
    expect(settled.map(({ status }) => status)).toEqual([
      "fulfilled",
      "fulfilled",
    ]);
    const weighed = (check: typeof receiverCheck) =>
      check.mock.calls.map(([setBytes]) => setBytes as unknown);
    expect(weighed(receiverCheck)).toEqual(receiverWeighs);
    expect(weighed(senderCheck)).toEqual([REQUEST_BYTES]);
  },
);

test.each([
  ["request", "the sender", REQUEST_BYTES],
  ["response", "the receiver", REQUEST_BYTES],
  ["reply tail", "the receiver", TAIL_BYTES],
])(
  "a single-pass %s too large for %s to join ends its run with the refusal, and the partner still sending it reads why",
  async (_set, refusing, refusedBytes) => {
    const refusal = new Error("too large to join");
    const refuse = (setBytes: number): void => {
      if (setBytes === refusedBytes) throw refusal;
    };
    const admit = (): void => {};
    const settled = await runWithJoinedSetChecks(
      "single-pass",
      refusing === "the receiver" ? refuse : admit,
      refusing === "the sender" ? refuse : admit,
      {
        party: refusing === "the sender" ? "receiver" : "sender",
        setBytes: refusedBytes,
      },
    );
    const [own, partner] = (
      refusing === "the receiver" ? settled : [...settled].reverse()
    ).map((run) => (run.status === "rejected" ? run.reason : undefined));
    expect(own).toBe(refusal);
    expect(partner).toBeInstanceOf(PeerAbortError);
    expect((partner as PeerAbortError).partnerReason).toBe(
      PARTNER_SET_OVER_CAPACITY_ABORT_REASON,
    );
  },
);

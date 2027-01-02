// The size limit on a JSON message read once the terms are agreed
// (docs/spec/PARSED_INPUT_BOUNDS.md, Per-message byte caps), through whole runs
// of two encrypted parties, one of whose messages a test replaces.

import PSI from "@openmined/psi.js";
import { describe, expect, test } from "vitest";

import { classifyFailure } from "@alcove/connection/failureClass";
import {
  createMessagePipe,
  fromEventConnection,
} from "@alcove/connection/messageConnection";
import {
  ABORT_REASONS_AFTER_TERMS,
  connectionLayer,
  decisionOnlyAbortFrame,
  LOCAL_FAULT_ABORT_REASON,
  throwIfPartnerAbort,
} from "@alcove/connection/partnerAbortFrame";
import {
  ConnectionError,
  PeerAbortError,
  ReceiptVerificationError,
  statesItsOwnNextStep,
} from "@alcove/errors/errors";
import { makeRendezvousPair } from "@alcove/file-sync/testing/fileSyncConnectionFixture";
import { payloadPartBody } from "@alcove/psi/testing/matchedListPartFrames";
import { LARGEST_RECEIPT_MESSAGE } from "@alcove/records/signedReceipt";
import {
  EncryptedMessageConnection,
  JSON_MESSAGE_OVER_LIMIT_MESSAGE,
} from "@alcove/session/encryptedMessageConnection";
import {
  computeCertificateFingerprint,
  generateSigningIdentity,
  signingKeyHandleFromIdentity,
} from "@alcove/signing/signingIdentity";

import { runExchange } from "../src/exchange.ts";
import type { ExchangeResult, RunExchangeOptions } from "../src/exchange.ts";
import { exchangeRecordFromFailure } from "../src/failureRecords.ts";
import {
  LARGEST_JSON_MESSAGE_AFTER_TERMS_BYTES,
  MAX_JSON_MESSAGE_AFTER_TERMS_BYTES,
} from "../src/internal/messagesAfterTerms.ts";
import { prepared, withSentNote } from "./preparedExchange.ts";

import type { HandshakeRole } from "@alcove/connection/handshakeRole";
import type { MessageConnection } from "@alcove/connection/messageConnection";

const psiLibrary = await PSI();

const SESSION_KEY = new Uint8Array(32).fill(0x42);
const INITIATOR_ID = "00000000-0000-4000-8000-000000000001";
const RESPONDER_ID = "ffffffff-ffff-4fff-bfff-ffffffffffff";
const NAMES = { initiator: "Initiator Co", responder: "Responder Co" } as const;

const rows = [
  { first_name: "Carol", note: "a" },
  { first_name: "Elizabeth", note: "b" },
];

const [initiatorIdentity, responderIdentity] = await Promise.all([
  generateSigningIdentity(NAMES.initiator),
  generateSigningIdentity(NAMES.responder),
]);
const SIGNING: Record<HandshakeRole, Partial<RunExchangeOptions>> = {
  initiator: {
    signer: await signingKeyHandleFromIdentity(initiatorIdentity),
    partnerFingerprint: await computeCertificateFingerprint(
      responderIdentity.certificate,
    ),
    sessionKey: SESSION_KEY,
  },
  responder: {
    signer: await signingKeyHandleFromIdentity(responderIdentity),
    partnerFingerprint: await computeCertificateFingerprint(
      initiatorIdentity.certificate,
    ),
    sessionKey: SESSION_KEY,
  },
};

const TRANSPORTS = {
  "file-sync": async (): Promise<[MessageConnection, MessageConnection]> => {
    const { connA, connB } = makeRendezvousPair(
      INITIATOR_ID,
      {},
      RESPONDER_ID,
      {},
    );
    await Promise.all([connA.synchronize(), connB.synchronize()]);
    const pair: [MessageConnection, MessageConnection] = [
      fromEventConnection(connA),
      fromEventConnection(connB),
    ];
    connA.start();
    connB.start();
    return pair;
  },
  "a channel with still-working frames": (): Promise<
    [MessageConnection, MessageConnection]
  > => Promise.resolve(createMessagePipe({ stillWorkingFrames: true })),
} as const;
type Transport = keyof typeof TRANSPORTS;
const EVERY_TRANSPORT = Object.keys(TRANSPORTS) as Transport[];

/** What the partner sends in place of `message`, or `message` itself. */
type Replacement = (message: unknown) => unknown;

interface RunOptions {
  transport?: Transport;
  encrypted?: boolean;
  signing?: boolean;
  replace: Replacement;
}

/** How a run of `role` ends whose partner sends what `replace` returns. */
async function runAgainst(
  role: HandshakeRole,
  {
    transport = "a channel with still-working frames",
    encrypted = true,
    signing = false,
    replace,
  }: RunOptions,
): Promise<{ result: ExchangeResult } | { failure: unknown }> {
  const [initiator, responder] = await TRANSPORTS[transport]();
  const conns = { initiator, responder };
  if (encrypted)
    [conns.initiator, conns.responder] = await Promise.all([
      EncryptedMessageConnection.create(initiator, SESSION_KEY, "initiator"),
      EncryptedMessageConnection.create(responder, SESSION_KEY, "responder"),
    ]);
  const partnerRole = role === "initiator" ? "responder" : "initiator";
  const partnerConn = conns[partnerRole];
  const run = (conn: MessageConnection, as: HandshakeRole) =>
    runExchange(conn, as, prepared(NAMES[as], rows, withSentNote), {
      psiLibrary,
      ...(signing ? SIGNING[as] : {}),
    });
  const partnerRun = run(
    connectionLayer(partnerConn, {
      send: (message) => partnerConn.send(replace(message)),
    }),
    partnerRole,
  ).catch((reason: unknown) => reason);
  const outcome = await run(conns[role], role).then(
    (result) => ({ result }),
    (failure: unknown) => ({ failure }),
  );
  await Promise.allSettled([conns[role].close(), partnerConn.close()]);
  await partnerRun;
  return outcome;
}

async function failureOf(
  role: HandshakeRole,
  options: RunOptions,
): Promise<unknown> {
  const outcome = await runAgainst(role, options);
  if ("result" in outcome) throw new Error("expected the run to fail");
  return outcome.failure;
}

const inPlaceOfPayload =
  (replacement: unknown): Replacement =>
  (message) =>
    payloadPartBody(message) === undefined ? message : replacement;

const inPlaceOfReceipt =
  (replacement: unknown): Replacement =>
  (message) =>
    typeof message === "object" && message !== null && "signature" in message
      ? replacement
      : message;

function jsonBytes(message: unknown): number {
  return new TextEncoder().encode(JSON.stringify(message)).length;
}

/** An abort padded to `bytes` of JSON, which a run that parses it reads as one. */
function abortOfBytes(bytes: number): unknown {
  const abort = {
    ...decisionOnlyAbortFrame([LOCAL_FAULT_ABORT_REASON]),
    padding: "",
  };
  const padded = { ...abort, padding: "x".repeat(bytes - jsonBytes(abort)) };
  expect(jsonBytes(padded)).toBe(bytes);
  return padded;
}

const OVER_LIMIT = abortOfBytes(MAX_JSON_MESSAGE_AFTER_TERMS_BYTES + 1);

function expectSizeRefusal(failure: unknown): void {
  expect(failure).toBeInstanceOf(ConnectionError);
  expect((failure as ConnectionError).message).toBe(
    JSON_MESSAGE_OVER_LIMIT_MESSAGE,
  );
  expect(classifyFailure(failure)).toBe("partner-refused");
  expect(statesItsOwnNextStep(failure, { ownOnly: true })).toBe(true);
}

// Each party's run, at the step where it has sent its payload and waits for a
// message of the partner's: the payload, which is binary, or the receipt.
const STEPS = [
  {
    step: "an initiator awaiting the payload",
    role: "initiator",
    signing: false,
    replace: inPlaceOfPayload,
    payloadReceived: [],
  },
  {
    step: "a signing responder awaiting the receipt",
    role: "responder",
    signing: true,
    replace: inPlaceOfReceipt,
    payloadReceived: [{ name: "note" }],
  },
] as const;

describe.each(EVERY_TRANSPORT)("over %s", (transport) => {
  test.each(STEPS)(
    "$step refuses a JSON message over the limit unread and keeps its record",
    async ({ role, signing, replace, payloadReceived }) => {
      const failure = await failureOf(role, {
        transport,
        signing,
        replace: replace(OVER_LIMIT),
      });

      expectSizeRefusal(failure);
      const kept = exchangeRecordFromFailure(failure);
      expect(kept?.record.governance.payloadSent).toEqual([{ name: "note" }]);
      expect(kept?.record.governance.payloadReceived).toEqual(payloadReceived);
    },
  );
});

test.each(STEPS)(
  "$step reads a JSON message of exactly the limit",
  async ({ role, signing, replace }) => {
    const failure = await failureOf(role, {
      signing,
      replace: replace(abortOfBytes(MAX_JSON_MESSAGE_AFTER_TERMS_BYTES)),
    });
    expect(failure).toBeInstanceOf(PeerAbortError);
  },
);

test.each(
  STEPS.flatMap((step) =>
    ABORT_REASONS_AFTER_TERMS.map((reason) => ({ ...step, reason })),
  ),
)(
  '$step reports the abort "$reason" as its own',
  async ({ role, signing, replace, reason }) => {
    const abort = decisionOnlyAbortFrame([reason]);
    let expected: unknown;
    try {
      throwIfPartnerAbort(abort);
    } catch (error) {
      expected = error;
    }
    const failure = await failureOf(role, { signing, replace: replace(abort) });
    expect(failure).toBeInstanceOf(PeerAbortError);
    expect((failure as PeerAbortError).message).toBe(
      (expected as PeerAbortError).message,
    );
    expect((failure as PeerAbortError).partnerReason).toBe(
      (expected as PeerAbortError).partnerReason,
    );
  },
);

describe("the receipt, the largest of these messages", () => {
  test("sets the limit", () => {
    const { receipt, ...others } = LARGEST_JSON_MESSAGE_AFTER_TERMS_BYTES;
    // The figure docs/spec/PARSED_INPUT_BOUNDS.md states.
    expect(MAX_JSON_MESSAGE_AFTER_TERMS_BYTES).toBe(23_243);
    expect(MAX_JSON_MESSAGE_AFTER_TERMS_BYTES).toBe(receipt);
    expect(receipt).toBe(jsonBytes(LARGEST_RECEIPT_MESSAGE));
    expect(Math.max(...Object.values(others))).toBeLessThan(receipt);
  });

  test.each(["initiator", "responder"] as const)(
    "reaches the receipt checks of the %s at its largest",
    async (role) => {
      const failure = await failureOf(role, {
        signing: true,
        replace: inPlaceOfReceipt(LARGEST_RECEIPT_MESSAGE),
      });
      expect(failure).toBeInstanceOf(ReceiptVerificationError);
    },
  );

  test.each(["initiator", "responder"] as const)(
    "is refused unread by the %s at one byte more",
    async (role) => {
      const failure = await failureOf(role, {
        signing: true,
        replace: inPlaceOfReceipt({
          ...LARGEST_RECEIPT_MESSAGE,
          signature: `${LARGEST_RECEIPT_MESSAGE.signature}A`,
        }),
      });
      expectSizeRefusal(failure);
    },
  );
});

describe("messages the limit does not reach", () => {
  test.each(["initiator", "responder"] as const)(
    "the %s reads terms messages over it",
    async (role) => {
      const padded: number[] = [];
      const outcome = await runAgainst(role, {
        replace: (message) => {
          if (
            typeof message !== "object" ||
            message === null ||
            !("linkageTerms" in message || "decision" in message)
          )
            return message;
          const longer = {
            ...message,
            padding: "x".repeat(MAX_JSON_MESSAGE_AFTER_TERMS_BYTES),
          };
          padded.push(jsonBytes(longer));
          return longer;
        },
      });
      expect(padded).toHaveLength(role === "initiator" ? 1 : 2);
      expect("result" in outcome && outcome.result.audit).toBeDefined();
    },
  );

  test("a run with no key exchange reads a JSON message over it", async () => {
    const failure = await failureOf("initiator", {
      encrypted: false,
      replace: inPlaceOfPayload(OVER_LIMIT),
    });
    expect(failure).toBeInstanceOf(PeerAbortError);
  });
});

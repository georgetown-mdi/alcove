import { expect, test } from "vitest";

import PSI from "@openmined/psi.js";

import { createMessagePipe } from "@alcove/connection/messageConnection";
import {
  connectionLayer,
  isPartnerAbortFrame,
  PARTNER_SET_OVER_CAPACITY_ABORT_REASON,
} from "@alcove/connection/partnerAbortFrame";
import { PeerAbortError, UsageError } from "@alcove/errors/errors";
import { markFailureCause } from "@alcove/failure-causes/failureCause";
import { EncryptedMessageConnection } from "@alcove/session/encryptedMessageConnection";
import { runExchange } from "../../src/exchange.ts";
import { InProcessPsiEngine } from "@alcove/psi/psiEngine";
import { distinctFirstName, prepared } from "../utils/preparedExchange.ts";
import { firstNameTerms } from "@alcove/linkage-terms/testing/minimalTerms";

import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { PsiEngine, PsiEngineMode } from "@alcove/psi/psiEngine";
import type { RunExchangeOptions } from "../../src/exchange.ts";

// A party refusing its partner's message for its own memory, after the terms
// exchange (docs/spec/TRANSPORT_BOUNDS.md, "A message too large to join").

const psiLibrary = await PSI();

// Low enough that every set the parties exchange takes several parts.
const LOWERED_FRAME_BOUND = 300;

const SINGLE_PASS: Partial<LinkageTerms> = { linkageStrategy: "single-pass" };
const CASCADE: Partial<LinkageTerms> = { linkageStrategy: "cascade" };
const COUNT_ONLY: Partial<LinkageTerms> = {
  algorithm: "psi-c",
  linkageStrategy: "cascade",
  linkageFields: [
    ...firstNameTerms.linkageFields,
    { name: "lastName", type: "last_name" },
  ],
  linkageKeys: [
    {
      name: "FN + LN",
      elements: [{ field: "firstName" }, { field: "lastName" }],
    },
    ...firstNameTerms.linkageKeys,
  ],
};

const memoryRefusal = (): UsageError =>
  markFailureCause(new UsageError("too large for this machine's memory"), {
    kind: "memory-shortfall",
    check: "partner-message",
    messageBytes: 2,
    needBytes: 4,
    availableBytes: 3,
  });

/** An in-process engine with `overrides` in place of its own methods. */
function engineWith(
  role: "starter" | "joiner",
  id: string,
  mode: PsiEngineMode,
  overrides: (engine: PsiEngine) => Partial<PsiEngine>,
): PsiEngine {
  const engine = new InProcessPsiEngine(psiLibrary, role, id, mode);
  return Object.assign(engine, overrides(engine));
}

type PartyOptions = Pick<
  RunExchangeOptions,
  "psiEngineFactory" | "checkJoinedSet"
> & {
  /** Awaited before each frame this party sends. */
  readonly beforeSend?: (frame: unknown) => Promise<unknown>;
};

interface PartyRun {
  readonly failure: unknown;
  readonly abortsSent: number;
}

/**
 * An encrypted exchange whose initiator is the PSI receiver, each party
 * closing its connection as its run ends. `options` is given a wait for the end
 * of each party's connection.
 */
async function runParties(
  terms: Partial<LinkageTerms>,
  options: (
    senderEnded: () => Promise<unknown>,
    receiverEnded: () => Promise<unknown>,
  ) => {
    receiver?: PartyOptions;
    sender?: PartyOptions;
  },
  overWebRtc = true,
): Promise<{ receiver: PartyRun; sender: PartyRun }> {
  const sessionKey = new Uint8Array(32).fill(7);
  const [rawReceiver, rawSender] = createMessagePipe();
  const [receiverConn, senderConn] = await Promise.all([
    EncryptedMessageConnection.create(rawReceiver, sessionKey, "initiator"),
    EncryptedMessageConnection.create(rawSender, sessionKey, "responder"),
  ]);
  const run = async (
    conn: EncryptedMessageConnection,
    role: "initiator" | "responder",
    recordCount: number,
    partyOptions: PartyOptions | undefined,
  ): Promise<PartyRun> => {
    let abortsSent = 0;
    const layer = connectionLayer(conn, {
      send: async (frame) => {
        if (isPartnerAbortFrame(frame)) abortsSent += 1;
        await partyOptions?.beforeSend?.(frame);
        return conn.send(frame);
      },
      ...(overWebRtc
        ? { outboundWebRtcFrameBound: () => LOWERED_FRAME_BOUND }
        : {}),
    });
    const rows = Array.from({ length: recordCount }, (_, i) => ({
      first_name: distinctFirstName(i),
      last_name: distinctFirstName(i),
    }));
    const failure = await runExchange(
      layer,
      role,
      prepared(role, rows, { terms, columns: ["first_name", "last_name"] }),
      { psiLibrary, ...partyOptions },
    ).then(
      () => undefined,
      (error: unknown) => error,
    );
    await conn.close();
    return { failure, abortsSent };
  };
  const { receiver, sender } = options(
    () => senderConn.terminated(),
    () => receiverConn.terminated(),
  );
  const [receiverRun, senderRun] = await Promise.all([
    run(receiverConn, "initiator", 20, receiver),
    run(senderConn, "responder", 60, sender),
  ]);
  return { receiver: receiverRun, sender: senderRun };
}

function expectToldOfRefusal(partner: PartyRun): void {
  expect(partner.failure).toBeInstanceOf(PeerAbortError);
  expect((partner.failure as PeerAbortError).partnerReason).toBe(
    PARTNER_SET_OVER_CAPACITY_ABORT_REASON,
  );
  expect(partner.abortsSent).toBe(0);
}

test("a single-pass receiver refusing the response tells the sender", async () => {
  const refusal = memoryRefusal();
  const { receiver, sender } = await runParties(SINGLE_PASS, () => ({
    receiver: {
      psiEngineFactory: (role, id, mode) =>
        engineWith(role, id, mode, () => ({
          computeAssociationTable: () => Promise.reject(refusal),
        })),
    },
  }));
  expect(receiver).toEqual({ failure: refusal, abortsSent: 1 });
  expectToldOfRefusal(sender);
});

test("a cascade sender refusing the request tells the receiver", async () => {
  const refusal = memoryRefusal();
  const { receiver, sender } = await runParties(CASCADE, () => ({
    sender: {
      psiEngineFactory: (role, id, mode) =>
        engineWith(role, id, mode, () => ({
          processClientRequest: () => Promise.reject(refusal),
        })),
    },
  }));
  expect(sender).toEqual({ failure: refusal, abortsSent: 1 });
  expectToldOfRefusal(receiver);
});

test("a count-only receiver refusing a response tells a sender masking the next round when the connection closes", async () => {
  const refusal = memoryRefusal();
  let setups = 0;
  const { receiver, sender } = await runParties(COUNT_ONLY, (senderEnded) => ({
    receiver: {
      psiEngineFactory: (role, id, mode) =>
        engineWith(role, id, mode, () => ({
          matchPermutedRound: () => Promise.reject(refusal),
        })),
    },
    sender: {
      psiEngineFactory: (role, id, mode) =>
        engineWith(role, id, mode, (engine) => {
          const createPermutedSetup = engine.createPermutedSetup.bind(engine);
          return {
            createPermutedSetup: async (values, width) => {
              setups += 1;
              if (setups === 2) await senderEnded();
              return createPermutedSetup(values, width);
            },
          };
        }),
    },
  }));
  expect(setups).toBe(2);
  expect(receiver).toEqual({ failure: refusal, abortsSent: 1 });
  expectToldOfRefusal(sender);
});

test("a refusal at a set's first part sends the partner one abort", async () => {
  const refusal = memoryRefusal();
  const { receiver, sender } = await runParties(SINGLE_PASS, () => ({
    sender: {
      checkJoinedSet: () => {
        throw refusal;
      },
    },
  }));
  expect(sender).toEqual({ failure: refusal, abortsSent: 1 });
  expectToldOfRefusal(receiver);
});

test("a party cut off mid-set ends on the abort that arrived before the close", async () => {
  const refusal = memoryRefusal();
  let partsSent = 0;
  const { receiver, sender } = await runParties(
    SINGLE_PASS,
    (_senderEnded, receiverEnded) => ({
      sender: {
        checkJoinedSet: () => {
          throw refusal;
        },
      },
      receiver: {
        // The second part waits until the sender has refused the first.
        beforeSend: async (frame) => {
          if (frame instanceof Uint8Array && partsSent++ > 0)
            await receiverEnded();
        },
      },
    }),
  );
  expect(partsSent).toBe(2);
  expect(sender).toEqual({ failure: refusal, abortsSent: 1 });
  expectToldOfRefusal(receiver);
});

test("a refusal over a connection that is not WebRTC sends no abort from the PSI phase", async () => {
  const refusal = memoryRefusal();
  const { sender } = await runParties(
    CASCADE,
    () => ({
      sender: {
        psiEngineFactory: (role, id, mode) =>
          engineWith(role, id, mode, () => ({
            processClientRequest: () => Promise.reject(refusal),
          })),
      },
    }),
    false,
  );
  expect(sender).toEqual({ failure: refusal, abortsSent: 0 });
});

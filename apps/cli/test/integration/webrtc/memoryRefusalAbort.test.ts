import { EventEmitter } from "node:events";

import PSI from "@openmined/psi.js";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";

import { generateSharedSecret } from "@alcove/connection-settings/connection";
import {
  LOCAL_FAULT_ABORT_REASON,
  PARTNER_SET_OVER_CAPACITY_ABORT_REASON,
  sendAbort,
} from "@alcove/connection/partnerAbortFrame";
import { EncryptedMessageConnection } from "@alcove/core/connection/encryptedMessageConnection";
import { boundedInboundFramesWithBounds } from "@alcove/core/connection/webrtcInboundBounds";
import { prepareForExchange, runExchange } from "@alcove/core/exchange";
import { servePsiWorker } from "@alcove/core/psi/psiWorkerEngine";
import { PeerAbortError, UsageError } from "@alcove/errors/errors";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";

import { openWebRtcMessageConnection } from "../../../src/connection/webrtc/webrtcMessageConnection";
import {
  inboundFrameMemoryCheck,
  joinedSetMemoryCheck,
} from "../../../src/psiMemoryBudget";
import { trackWorkerPsiEngine } from "../../../src/psiWorkerHost";
import { startBrokerProcess } from "../../signaling/brokerProcess";
import { startRefusingStunServer } from "./refusingStunServer";

import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { RunExchangeOptions } from "@alcove/core/exchange";
import type {
  PsiWorkerInit,
  PsiWorkerRequest,
} from "@alcove/core/psi/psiWorkerEngine";
import type { BrokerProcess } from "../../signaling/brokerProcess";
import type { RefusingStunServer } from "./refusingStunServer";

/**
 * What a CLI party's partner is told over real werift peers when the memory
 * checks stop a run, and what the party reports when its partner aborts while
 * a check waits (docs/spec/TRANSPORT_BOUNDS.md, "A message too large to join").
 */

const psiLibrary = await PSI();

const SESSION_KEY = new Uint8Array(32).fill(0x51) as Uint8Array<ArrayBuffer>;

/** Both sides' receive bound, at which each PSI set takes several parts. */
const TEST_FRAME_BYTES = 2_048;
const RECORDS = 200;

let broker: BrokerProcess;
let stunServer: RefusingStunServer;
const openConnections: Array<MessageConnection> = [];

beforeAll(async () => {
  stunServer = await startRefusingStunServer();
  broker = await startBrokerProcess();
}, 60_000);

afterEach(async () => {
  for (const connection of openConnections.splice(0))
    await connection.close().catch(() => {
      // Already terminal: the run that owned it closed or failed it.
    });
}, 60_000);

afterAll(async () => {
  await broker?.stop();
  await stunServer?.stop();
});

/** Two encrypted connections over real werift peers: the initiator's, then the responder's. */
async function connectedPair(): Promise<
  [EncryptedMessageConnection, EncryptedMessageConnection]
> {
  const common = {
    location: {
      host: "127.0.0.1",
      port: broker.port,
      path: broker.path,
      key: broker.key,
      secure: false,
    },
    sharedSecret: generateSharedSecret(),
    iceServers: stunServer.iceServers,
    rendezvousTimeoutMs: 60_000,
    channelOpenTimeoutMs: 30_000,
    closeFlushTimeoutMs: 5_000,
    inboundFrames: () =>
      boundedInboundFramesWithBounds({ maxFrameBytes: TEST_FRAME_BYTES }),
  };
  const [inviter, acceptor] = await Promise.all([
    openWebRtcMessageConnection({ ...common, role: "inviter" }),
    openWebRtcMessageConnection({ ...common, role: "acceptor" }),
  ]);
  openConnections.push(inviter, acceptor);
  return Promise.all([
    EncryptedMessageConnection.create(inviter, SESSION_KEY, "initiator"),
    EncryptedMessageConnection.create(acceptor, SESSION_KEY, "responder"),
  ]);
}

/**
 * One party's single-pass run, closing its connection as it ends, resolved to
 * the error it failed with. The initiator is the PSI receiver.
 */
async function runParty(
  conn: EncryptedMessageConnection,
  role: "initiator" | "responder",
  options: Partial<RunExchangeOptions> = {},
): Promise<unknown> {
  const rows = Array.from({ length: RECORDS }, (_, i) => ({
    ssn: `${100 + (i % 500)}${String(10 + (i % 89))}${String(1000 + i)}`,
  }));
  const failure = await runExchange(
    conn,
    role,
    prepareForExchange(
      {
        linkageTerms: {
          version: "1.0.0",
          identity: role,
          date: "2026-01-01",
          algorithm: "psi",
          linkageStrategy: "single-pass",
          output: { expectsOutput: true, shareWithPartner: true },
          deduplicate: false,
          linkageFields: [{ name: "ssn", type: "ssn" }],
          linkageKeys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
        },
      },
      role,
      rows,
      ["ssn"],
    ),
    { psiLibrary, ...options },
  ).then(
    () => undefined,
    (error: unknown) => error,
  );
  await conn.close().catch(() => {
    // The partner closed first.
  });
  return failure;
}

/** A PSI worker served on this thread, so the test needs no built bundle. */
class InThreadWorker extends EventEmitter {
  readonly #serve: (request: PsiWorkerRequest) => void;

  constructor(init: PsiWorkerInit) {
    super();
    this.#serve = servePsiWorker(psiLibrary, init, (response) => {
      queueMicrotask(() => this.emit("message", response));
    });
  }

  postMessage(request: PsiWorkerRequest): void {
    this.#serve(request);
  }

  terminate(): void {
    this.emit("exit", 1);
  }
}

test("a message refused for memory as it is handed to matching ends the partner's run with the reason", async () => {
  const [receiverConn, senderConn] = await connectedPair();
  const [receiverFailure, senderFailure] = await Promise.all([
    runParty(receiverConn, "initiator"),
    runParty(senderConn, "responder", {
      psiEngineFactory: (role, id, mode) =>
        trackWorkerPsiEngine(new InThreadWorker({ role, id, mode }), {
          check: inboundFrameMemoryCheck(() => 1_000),
          mode,
        }),
    }),
  ]);

  expect(senderFailure).toBeInstanceOf(UsageError);
  expect(failureCauseOf(senderFailure)).toMatchObject({
    kind: "memory-shortfall",
    check: "partner-message",
  });
  expect(receiverFailure).toBeInstanceOf(PeerAbortError);
  expect((receiverFailure as PeerAbortError).partnerReason).toBe(
    PARTNER_SET_OVER_CAPACITY_ABORT_REASON,
  );
}, 180_000);

test("a partner's abort and close while the first-part check waits end the run with the partner's reason", async () => {
  const [receiverConn, senderConn] = await connectedPair();
  let waits = 0;
  const checkJoinedSet = joinedSetMemoryCheck(
    {
      limitBytes: () => 0,
      availableBytes: () => 0,
      usage: () => ({ rss: 0, heapTotal: 0, heapUsed: 0, arrayBuffers: 0 }),
      collectGarbage: () => {},
    },
    async () => {
      waits += 1;
      await sendAbort(senderConn, [LOCAL_FAULT_ABORT_REASON]);
      await senderConn.close();
      await receiverConn.terminated();
    },
  );
  const [receiverFailure] = await Promise.all([
    runParty(receiverConn, "initiator", { checkJoinedSet }),
    runParty(senderConn, "responder"),
  ]);

  expect(waits).toBe(1);
  expect(receiverFailure).toBeInstanceOf(PeerAbortError);
  expect((receiverFailure as PeerAbortError).partnerReason).toBe(
    LOCAL_FAULT_ABORT_REASON,
  );
}, 180_000);

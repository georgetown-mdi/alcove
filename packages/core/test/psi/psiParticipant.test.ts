import { describe, expect, test, vi } from "vitest";

import PSI from "@openmined/psi.js";

import { PSIParticipant } from "../../src/psi/participant.ts";
import { partFrame } from "../utils/matchedListPartFrames.ts";
import { InProcessPsiEngine } from "../../src/psi/psiEngine.ts";
import { encodeIndexTable } from "../../src/internal/psi/countOnlyPermutation.ts";
import {
  InternalConsistencyError,
  ProtocolRefusalError,
  ConnectionError,
} from "@alcove/errors/errors";

import { createMessagePipe } from "../../src/connection/messageConnection.ts";
import type { MessageConnection } from "../../src/connection/messageConnection.ts";
import { sortAssociationTable } from "../../src/testing/associationTableOrder.ts";
import { UNBOUNDED_PSI_ELEMENTS } from "../utils/psiElementBounds.ts";
import { asOnePsiSetPart } from "../utils/psiSetPart.ts";
import { PSI_SET_PART_HEADER_BYTES } from "../../src/psi/psiSetParts.ts";
import {
  PSI_ELEMENT_BYTES,
  psiSetElementCount,
} from "../../src/internal/connection/psiElementScan.ts";
import { loadNativeAddonOrSkip } from "../utils/nativeAddon.ts";
import type { AssociationTable } from "../../src/psi/associationTable.ts";
import { makeParticipant } from "../utils/support.ts";

const psiLibrary = await PSI();

const serverData = [
  "Alice",
  "Bob",
  "Carol",
  "David",
  "Elizabeth",
  "Frank",
  "Greta",
];

const clientData = ["Carol", "Elizabeth", "Henry"];

// One identification over a fresh pipe, the server's call started first or
// second, returning [server table, client table] in the order the assertions
// align: the server's sorted by its own index, the client's by its partner's.
async function identify(
  serverFirst: boolean,
): Promise<[AssociationTable, AssociationTable]> {
  const [serverConn, clientConn] = createMessagePipe();
  const server = makeParticipant(psiLibrary, "starter");
  const client = makeParticipant(psiLibrary, "joiner");
  const runServer = () => server.identifyIntersection(serverConn, serverData);
  const runClient = () => client.identifyIntersection(clientConn, clientData);
  const [serverResult, clientResult] = serverFirst
    ? await Promise.all([runServer(), runClient()])
    : (await Promise.all([runClient(), runServer()])).reverse();
  return [
    sortAssociationTable(serverResult),
    sortAssociationTable(clientResult, true),
  ];
}

function expectCorrectMirroredTables([serverResult, clientResult]: [
  AssociationTable,
  AssociationTable,
]): void {
  expect(serverResult[0]).toStrictEqual([2, 4]);
  expect(serverResult[1]).toStrictEqual([0, 1]);
  expect(serverResult[0]).toStrictEqual(clientResult[1]);
  expect(serverResult[1]).toStrictEqual(clientResult[0]);
}

test("server and client yield identical, correct results", async () => {
  expectCorrectMirroredTables(await identify(true));
});

test("order doesn't matter", async () => {
  expectCorrectMirroredTables(await identify(false));
});

// --- the original-index list: the send-before-refusal site --------------------

// Replaces the value the Nth receive() on `conn` resolves with, leaving the send
// path and every other receive untouched. The real frame is still drained from
// the underlying connection so the pipe stays in lockstep.
function corruptNthReceive(
  conn: MessageConnection,
  n: number,
  replacement: unknown,
): MessageConnection {
  let count = 0;
  return {
    send: (data) => conn.send(data),
    receive: async (timeoutMs?: number) => {
      count += 1;
      const real = await conn.receive(timeoutMs);
      return count === n ? replacement : real;
    },
    close: () => conn.close(),
  };
}

test("joiner: a final frame whose count is past its bytes is refused after the acknowledgement", async () => {
  const [serverConn, clientConn] = createMessagePipe();
  const starter = new PSIParticipant(
    "starter",
    psiLibrary,
    { role: "starter", verbose: 0 },
    UNBOUNDED_PSI_ELEMENTS,
  );
  const joiner = new PSIParticipant(
    "joiner",
    psiLibrary,
    { role: "joiner", verbose: 0 },
    UNBOUNDED_PSI_ELEMENTS,
  );
  // The joiner's 3rd receive is the original-index list's one part; replacing
  // it with a part whose header declares the one entry the joiner admits and
  // whose body states that entry without holding it drives the joiner to
  // refuse the body while the real exchange otherwise proceeds.
  const pathological = partFrame([7]).subarray(0, -4);
  const [starterOutcome, joinerOutcome] = await Promise.allSettled([
    starter.identifyIntersection(serverConn, ["Alice", "Carol"]),
    joiner.identifyIntersection(
      corruptNthReceive(clientConn, 3, pathological),
      ["Carol"],
    ),
  ]);
  // The joiner acknowledges (status:completed) before refusing, so the starter
  // completes; only the joiner's part parse rejects.
  expect(starterOutcome.status).toBe("fulfilled");
  expect(joinerOutcome.status).toBe("rejected");
  const err = (joinerOutcome as PromiseRejectedResult).reason;
  expect(err).toBeInstanceOf(ConnectionError);
  expect((err as ConnectionError).kind).toBe("protocol");
  expect((err as Error).message).toBe(
    "joiner protocol error: inbound round original-index list part 0 is not " +
      "the length its entry counts state",
  );
});

// --- PSI set element-count guard ---------------------------------------------
// The participant reads a partner set's element count from its length and
// refuses a set over min(authenticated keyCount * recordCount,
// MAX_PSI_DECODE_ELEMENTS), or one that is not a whole number of
// PSI_ELEMENT_BYTES-byte elements, before any byte of it reaches the engine
// (internal/connection/psiElementScan.ts). These tests craft such a set and assert the
// refusal, with the bound tightened to stand in for a real count.

// A set holding far more elements than any bound the tests set: of
// full-length elements, or of two-byte ones, which are not a whole number of
// elements and are refused for their length.
const OVER_DECLARED_COUNT = 64;
const fullElements = () =>
  new Uint8Array(OVER_DECLARED_COUNT * PSI_ELEMENT_BYTES);
const tinyElements = () => new Uint8Array(OVER_DECLARED_COUNT * 2);

// A round holds a set to the bytes its element bound admits before its length
// is checked, so a round test bounds at 8: the set of two-byte elements is
// within those bytes, and the length check is what refuses it.
const ROUND_ELEMENT_BOUND = 8;

test("processClientRequest rejects a request declaring more elements than the bound", async () => {
  // Single-pass sender boundary: the starter would re-mask the receiver's
  // request.
  const sender = new PSIParticipant(
    "sender",
    psiLibrary,
    { role: "starter", verbose: 0 },
    { ...UNBOUNDED_PSI_ELEMENTS, request: 4 },
  );
  const bytes = fullElements();
  // The set is a few kilobytes, far within any byte cap, yet holds 64
  // elements against a bound of 4.
  expect(bytes.byteLength).toBeLessThan(4096);
  // The guard must fire before the engine takes the set: a spy on the engine
  // pins that ordering as a runtime check, not an inference from statement
  // order.
  const reMask = vi.spyOn(InProcessPsiEngine.prototype, "processClientRequest");
  try {
    await expect(sender.processClientRequest(bytes)).rejects.toThrow(
      /inbound PSI request declares more than 4 encrypted element\(s\)/,
    );
    await expect(sender.processClientRequest(bytes)).rejects.toBeInstanceOf(
      ProtocolRefusalError,
    );
    expect(reMask).not.toHaveBeenCalled();
  } finally {
    reMask.mockRestore();
  }
});

test("computeValueMatches rejects a setup declaring more elements than the bound", async () => {
  // Single-pass receiver boundary (setup): the joiner would hand the
  // sender's setup to the engine.
  const receiver = new PSIParticipant(
    "receiver",
    psiLibrary,
    { role: "joiner", verbose: 0 },
    { ...UNBOUNDED_PSI_ELEMENTS, setup: 4 },
  );
  // The response is never reached (the setup check fires first), so an empty
  // one suffices.
  await expect(
    receiver.computeValueMatches(fullElements(), new Uint8Array(0)),
  ).rejects.toThrow(
    /inbound PSI serverSetup declares more than 4 encrypted element\(s\)/,
  );
});

const EIGHT_VALUES = ["a", "b", "c", "d", "e", "f", "g", "h"];

test("computeValueMatches rejects an over-declared response of two-byte elements", async () => {
  // Single-pass receiver boundary (response): a within-bound setup, an
  // over-declared response within the request's bytes, so the response check
  // is what fires. A response of full-length elements that many is longer
  // than the request, and refused for its bytes.
  const receiver = new PSIParticipant(
    "receiver",
    psiLibrary,
    { role: "joiner", verbose: 0 },
    UNBOUNDED_PSI_ELEMENTS,
  );
  await receiver.createClientRequest(EIGHT_VALUES);
  const setup = new Uint8Array(PSI_ELEMENT_BYTES);
  await expect(
    receiver.computeValueMatches(setup, tinyElements()),
  ).rejects.toThrow(/malformed inbound PSI response frame/);
});

// A setup, a request, and the sender's real response to it, for the tests
// holding a response to the length of the request this party sent.
async function respondedRound(): Promise<{
  receiver: PSIParticipant;
  setup: Uint8Array;
  request: Uint8Array;
  response: Uint8Array;
}> {
  const sender = new InProcessPsiEngine(
    psiLibrary,
    "starter",
    "sender",
    "identifier-revealing",
  );
  const receiver = new PSIParticipant(
    "receiver",
    psiLibrary,
    { role: "joiner", verbose: 0 },
    UNBOUNDED_PSI_ELEMENTS,
  );
  const { setup } = await sender.createServerSetup(["Alice", "Carol"]);
  const request = await receiver.createClientRequest(["Carol", "Henry"]);
  const response = await sender.processClientRequest(request);
  sender.dispose();
  return { receiver, setup, request, response };
}

test("a response as long as the request this party sent proceeds", async () => {
  const { receiver, setup, request, response } = await respondedRound();
  expect(response.byteLength).toBe(request.byteLength);
  const [local, partner] = await receiver.computeValueMatches(setup, response);
  expect(local).toStrictEqual([0]);
  expect(partner).toHaveLength(1);
  receiver.dispose();
});

test("a response longer than the request this party sent is refused before decode", async () => {
  const { receiver, setup, request, response } = await respondedRound();
  const overLength = new Uint8Array(request.byteLength + 1);
  overLength.set(response);
  const deserialize = vi.spyOn(
    InProcessPsiEngine.prototype,
    "computeAssociationTable",
  );
  try {
    const refused = receiver.computeValueMatches(setup, overLength);
    await expect(refused).rejects.toBeInstanceOf(ProtocolRefusalError);
    await expect(refused).rejects.toThrow(
      `inbound PSI response is ${request.byteLength + 1} bytes, over the ` +
        `${request.byteLength} bytes of the request this party sent`,
    );
    expect(deserialize).not.toHaveBeenCalled();
  } finally {
    deserialize.mockRestore();
    receiver.dispose();
  }
});

test("a response before this party sent any request is refused", async () => {
  const receiver = new PSIParticipant(
    "receiver",
    psiLibrary,
    { role: "joiner", verbose: 0 },
    UNBOUNDED_PSI_ELEMENTS,
  );
  const { setup, response } = await respondedRound();
  await expect(receiver.computeValueMatches(setup, response)).rejects.toThrow(
    "inbound PSI response with no request of this party's awaiting one",
  );
});

test("a second response to an answered request is refused", async () => {
  const { receiver, setup, response } = await respondedRound();
  await receiver.computeValueMatches(setup, response);
  await expect(receiver.computeValueMatches(setup, response)).rejects.toThrow(
    "inbound PSI response with no request of this party's awaiting one",
  );
  receiver.dispose();
});

test("creating a request while the previous one has no response is an internal consistency error", async () => {
  const { receiver, setup, response } = await respondedRound();
  const unanswered = receiver.createClientRequest(["Carol"]);
  await expect(unanswered).rejects.toBeInstanceOf(InternalConsistencyError);
  await expect(unanswered).rejects.toThrow(
    "receiver: a PSI request was created while this party's previous " +
      "request had no response",
  );
  await receiver.computeValueMatches(setup, response);
  await expect(receiver.createClientRequest(["Carol"])).resolves.toBeInstanceOf(
    Uint8Array,
  );
  receiver.dispose();
});

const nativeLibrary = await loadNativeAddonOrSkip();
const RESPONSE_BOUND_SETS: ReadonlyArray<[string, Array<string>]> = [
  ["an empty set", []],
  ["a one-element set", ["Carol"]],
  ["a several-element set", ["Carol", "Elizabeth", "Henry", "Ivan", "Judy"]],
];

describe.each([
  ["wasm", psiLibrary],
  ["native", nativeLibrary],
] as const)("a real round on the %s backend", (_backend, library) => {
  describe.each(["identifier-revealing"] as const)("in %s mode", (mode) => {
    test.for(RESPONSE_BOUND_SETS)(
      "answers a request from %s with a response no longer than it, of its element count",
      async ([, receiverSet], ctx) => {
        if (library === undefined) {
          ctx.skip();
          return;
        }
        const [senderConn, receiverConn] = createMessagePipe();
        const senderEngine = new InProcessPsiEngine(
          library,
          "starter",
          "sender",
          mode,
        );
        const processRequest = vi.spyOn(senderEngine, "processClientRequest");
        const sender = new PSIParticipant(
          "sender",
          library,
          { role: "starter", verbose: 0 },
          UNBOUNDED_PSI_ELEMENTS,
          senderEngine,
        );
        const receiver = new PSIParticipant(
          "receiver",
          library,
          { role: "joiner", verbose: 0 },
          UNBOUNDED_PSI_ELEMENTS,
          new InProcessPsiEngine(library, "joiner", "receiver", mode),
        );
        const senderSet = ["Alice", "Carol", "Elizabeth"];
        await Promise.all([
          sender.identifyIntersection(senderConn, senderSet),
          receiver.identifyIntersection(receiverConn, receiverSet),
        ]);
        expect(processRequest).toHaveBeenCalledTimes(1);
        const request = processRequest.mock.calls[0][0];
        const response = await processRequest.mock.results[0].value;
        expect(response.byteLength).toBeLessThanOrEqual(request.byteLength);
        expect(psiSetElementCount(response.byteLength)).toBe(
          psiSetElementCount(request.byteLength),
        );
        sender.dispose();
        receiver.dispose();
      },
    );
  });
});

test("cascade identifyIntersection (joiner) refuses a response declaring more bytes than its request, at the first part", async () => {
  const [serverConn, clientConn] = createMessagePipe();
  const joiner = new PSIParticipant(
    "joiner",
    psiLibrary,
    { role: "joiner", verbose: 0 },
    UNBOUNDED_PSI_ELEMENTS,
  );
  const sender = new InProcessPsiEngine(
    psiLibrary,
    "starter",
    "sender",
    "identifier-revealing",
  );
  const { setup } = await sender.createServerSetup(["Alice", "Carol"]);
  sender.dispose();
  let requestBytes = 0;
  const run = joiner.identifyIntersection(
    {
      send: (data) => clientConn.send(data),
      receive: async (timeoutMs?: number) => {
        const frame = await clientConn.receive(timeoutMs);
        return requestBytes === 0
          ? frame
          : asOnePsiSetPart(new Uint8Array(requestBytes + 1));
      },
      close: () => clientConn.close(),
    },
    ["Carol", "Henry"],
  );
  await serverConn.send(asOnePsiSetPart(setup));
  const requestPart = (await serverConn.receive()) as Uint8Array;
  requestBytes = requestPart.byteLength - PSI_SET_PART_HEADER_BYTES;
  await serverConn.send(new Uint8Array([0]));
  await expect(run).rejects.toThrow(
    `inbound PSI response declares ${requestBytes + 1} bytes, over the ` +
      `${requestBytes} bytes of the request this party sent`,
  );
  joiner.dispose();
});

test("cascade identifyIntersection (starter) rejects an over-declared request frame", async () => {
  // Cascade path shares the same boundary: inject a malformed request as the
  // frame the starter reads (its 1st receive) and assert it aborts before the
  // engine takes it. The bound stands in for the authenticated keyCount *
  // receiverRecordCount.
  const [serverConn, clientConn] = createMessagePipe();
  const starter = new PSIParticipant(
    "starter",
    psiLibrary,
    { role: "starter", verbose: 0 },
    { ...UNBOUNDED_PSI_ELEMENTS, request: ROUND_ELEMENT_BOUND },
  );
  const run = starter.identifyIntersection(
    corruptNthReceive(serverConn, 1, asOnePsiSetPart(tinyElements())),
    ["Alice", "Carol"],
  );
  // The starter sends its setup, then reads the client request (its 1st receive).
  // corruptNthReceive still awaits a real frame before substituting, so send any
  // frame from the peer to unblock it; the over-declared request stands in.
  await clientConn.send(new Uint8Array([0]));
  await expect(run).rejects.toThrow(/malformed inbound PSI request frame/);
});

test("cascade identifyIntersection (joiner) rejects an over-declared server setup frame", async () => {
  // The mirror boundary: the joiner reads the sender's server setup on its
  // 1st receive. A malformed setup aborts before the engine takes it.
  const [serverConn, clientConn] = createMessagePipe();
  const joiner = new PSIParticipant(
    "joiner",
    psiLibrary,
    { role: "joiner", verbose: 0 },
    { ...UNBOUNDED_PSI_ELEMENTS, setup: ROUND_ELEMENT_BOUND },
  );
  const run = joiner.identifyIntersection(
    corruptNthReceive(clientConn, 1, asOnePsiSetPart(tinyElements())),
    ["Carol"],
  );
  // The joiner reads the server setup first (its 1st receive); send any frame
  // from the peer to unblock it, and the over-declared setup stands in.
  await serverConn.send(new Uint8Array([0]));
  await expect(run).rejects.toThrow(/malformed inbound PSI serverSetup frame/);
});

test("count-only countPermutedRound (joiner) rejects an over-declared response of two-byte elements", async () => {
  // The every-key count-only receive leg holds the response to the request this
  // party sent, as the single-pass leg does, before the engine matches it.
  const [serverConn, clientConn] = createMessagePipe();
  const joinerEngine = new InProcessPsiEngine(
    psiLibrary,
    "joiner",
    "joiner",
    "count-only-permuted",
  );
  const match = vi.spyOn(joinerEngine, "matchPermutedRound");
  const joiner = new PSIParticipant(
    "joiner",
    psiLibrary,
    { role: "joiner", verbose: 0 },
    UNBOUNDED_PSI_ELEMENTS,
    joinerEngine,
  );
  const sender = new InProcessPsiEngine(
    psiLibrary,
    "starter",
    "sender",
    "count-only-permuted",
  );
  const senderValues = ["Alice", "Carol"];
  const { setup, indexTable } = await sender.createPermutedSetup(senderValues);
  // The joiner reads the setup (1st receive) and the index table (2nd), sends
  // its request, then reads the response (3rd receive) -- the frame replaced
  // here.
  const run = joiner.countPermutedRound(
    corruptNthReceive(clientConn, 3, asOnePsiSetPart(tinyElements())),
    EIGHT_VALUES,
    {
      senderRecords: senderValues.length,
      receiverRecords: EIGHT_VALUES.length,
    },
  );
  await serverConn.send(asOnePsiSetPart(setup));
  await serverConn.send(encodeIndexTable(indexTable));
  // Drain the joiner's request and unblock its 3rd receive; the over-declared
  // response stands in for whatever this frame holds.
  await serverConn.receive();
  await serverConn.send(new Uint8Array([0]));
  try {
    await expect(run).rejects.toThrow(/malformed inbound PSI response frame/);
    await expect(run).rejects.toBeInstanceOf(ProtocolRefusalError);
    expect(match).not.toHaveBeenCalled();
  } finally {
    joiner.dispose();
    sender.dispose();
  }
});

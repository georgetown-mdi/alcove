import { expect, test } from "vitest";

import PSI from "@openmined/psi.js";

import { MAX_FRAME_SIZE_BYTES } from "@alcove/connection/frameSize";
import {
  createMessagePipe,
  type MessageConnection,
} from "@alcove/connection/messageConnection";

import { PSIParticipant } from "../src/participant.ts";
import { InProcessPsiEngine } from "../src/psiEngine.ts";
import {
  servePsiEngine,
  WorkerPsiEngine,
  type PsiWorkerRequest,
} from "../src/psiWorkerEngine.ts";
import { UNBOUNDED_PSI_ELEMENTS } from "../src/testing/psiElementBounds.ts";

// Which buffers of a cascade round move to the PSI worker and back, and that
// nothing reads one after it moved. Each message crosses as postMessage
// delivers it, so a moved buffer is detached on the side that sent it
// (docs/spec/FILE_SYNC_MEMORY.md, The hand-off over file-sync).

const psiLibrary = await PSI();

const STARTER_VALUES = ["Alice", "Bob", "Carol", "David", "Elizabeth"];
const JOINER_VALUES = ["Carol", "Elizabeth", "Henry"];

type Method = PsiWorkerRequest["body"]["method"];

interface Party {
  readonly participant: PSIParticipant;
  /** The bytes each buffer a request moved held, by the request's method. */
  readonly moved: Map<Method, Array<number>>;
}

function party(role: "starter" | "joiner"): Party {
  const moved: Party["moved"] = new Map();
  let deliver: (response: never) => void = () => undefined;
  const serve = servePsiEngine(
    new InProcessPsiEngine(psiLibrary, role, role, "identifier-revealing"),
    (response, transfer) =>
      deliver(structuredClone(response, { transfer: [...transfer] }) as never),
  );
  const engine = new WorkerPsiEngine({
    postMessage: (request, transfer = []) => {
      moved.set(
        request.body.method,
        transfer.map((buffer) => buffer.byteLength),
      );
      serve(structuredClone(request, { transfer: [...transfer] }));
    },
    setHandlers: ({ onMessage }) => {
      deliver = onMessage;
    },
    terminate: () => undefined,
  });
  return {
    participant: new PSIParticipant(
      role,
      psiLibrary,
      { role, verbose: -1 },
      UNBOUNDED_PSI_ELEMENTS,
      engine,
    ),
    moved,
  };
}

/** A received frame, as a second reader of it holds it. */
interface HeldFrame {
  readonly frame: Uint8Array;
  readonly bytesOnArrival: Uint8Array;
}

// `conn`, delivering each binary frame as `place` lays it out, with every
// frame also held here.
function holdingFrames(
  conn: MessageConnection,
  bounds: Partial<MessageConnection>,
  place: (frame: Uint8Array) => Uint8Array,
): { conn: MessageConnection; held: Array<HeldFrame> } {
  const held: Array<HeldFrame> = [];
  const receive = conn.receive.bind(conn);
  return {
    conn: Object.assign(conn, bounds, {
      receive: async (timeoutMs?: number) => {
        const message = await receive(timeoutMs);
        if (!(message instanceof Uint8Array)) return message;
        const frame = place(message);
        held.push({ frame, bytesOnArrival: Uint8Array.from(frame) });
        return frame;
      },
    }),
    held,
  };
}

const inOwnBuffer = (frame: Uint8Array): Uint8Array => Uint8Array.from(frame);
const inSharedBuffer = (frame: Uint8Array): Uint8Array => {
  const shared = new Uint8Array(frame.byteLength + 64);
  shared.set(frame, 32);
  return shared.subarray(32, 32 + frame.byteLength);
};

async function runRound(
  bounds: Partial<MessageConnection>,
  place: (frame: Uint8Array) => Uint8Array,
) {
  const [starterEnd, joinerEnd] = createMessagePipe();
  const starter = party("starter");
  const joiner = party("joiner");
  const toStarter = holdingFrames(starterEnd, bounds, place);
  const toJoiner = holdingFrames(joinerEnd, bounds, place);
  const starterValues = [...STARTER_VALUES];
  const joinerValues = [...JOINER_VALUES];
  const [starterTable, joinerTable] = await Promise.all([
    starter.participant.identifyIntersection(toStarter.conn, starterValues),
    joiner.participant.identifyIntersection(toJoiner.conn, joinerValues),
  ]);
  const pairs = joinerTable[0]
    .map((own, i) => [joinerValues[own], starterValues[joinerTable[1][i]!]])
    .sort();
  expect(pairs).toEqual([
    ["Carol", "Carol"],
    ["Elizabeth", "Elizabeth"],
  ]);
  expect(starterTable[0].map((own) => starterValues[own]).sort()).toEqual([
    "Carol",
    "Elizabeth",
  ]);
  expect(starterValues).toEqual(STARTER_VALUES);
  expect(joinerValues).toEqual(JOINER_VALUES);
  return { starter, joiner, toStarter, toJoiner };
}

const PART_HEADER_BYTES = 16;
const SET_BYTES = 49 * JOINER_VALUES.length;

function expectUnchanged(held: ReadonlyArray<HeldFrame>): void {
  expect(held.length).toBeGreaterThan(0);
  for (const { frame, bytesOnArrival } of held)
    expect(frame).toEqual(bytesOnArrival);
}

test("over file-sync, the request and the response move with their one frame's buffer", async () => {
  const { starter, joiner, toStarter, toJoiner } = await runRound(
    { outboundFileSyncFrameBound: () => MAX_FRAME_SIZE_BYTES },
    inOwnBuffer,
  );
  const frameBytes = [PART_HEADER_BYTES + SET_BYTES];
  expect(starter.moved.get("processClientRequest")).toEqual(frameBytes);
  expect(joiner.moved.get("computeAssociationTable")).toEqual(frameBytes);
  // The request is the first frame the starter reads; the joiner's second,
  // after the setup, which is copied, is the response.
  expect(toStarter.held[0]!.frame.byteLength).toBe(0);
  expect(joiner.moved.get("receiveServerSetupPiece")).toEqual([]);
  expect(toJoiner.held[0]!.frame.byteLength).toBeGreaterThan(0);
  expect(toJoiner.held[1]!.frame.byteLength).toBe(0);
});

test("elsewhere, a set of one part is copied, so a frame sharing its buffer stays readable", async () => {
  const { starter, joiner, toStarter, toJoiner } = await runRound(
    {},
    inSharedBuffer,
  );
  expect(starter.moved.get("processClientRequest")).toEqual([]);
  expect(joiner.moved.get("computeAssociationTable")).toEqual([]);
  expectUnchanged(toStarter.held);
  expectUnchanged(toJoiner.held);
});

test("a set of several parts moves in the buffer it was joined in, and its frames stay readable", async () => {
  const { starter, joiner, toStarter, toJoiner } = await runRound(
    { outboundWebRtcFrameBound: () => 128 },
    inSharedBuffer,
  );
  expect(starter.moved.get("processClientRequest")).toEqual([SET_BYTES]);
  expect(joiner.moved.get("computeAssociationTable")).toEqual([SET_BYTES]);
  expectUnchanged(toStarter.held);
  expectUnchanged(toJoiner.held);
});

import { describe, expect, test } from "vitest";

import PSI from "@openmined/psi.js";
import type { PackedEngine } from "@openmined/psi.js/packed";

import {
  InternalConsistencyError,
  isPsiLibraryFailure,
  PartnerProtocolRefusalError,
} from "@alcove/errors/errors";
import { PSI_ELEMENT_BYTES } from "@alcove/connection/psiElementScan";
import {
  ENGINE_CALLS,
  engineError,
  failingPsiLibrary,
  recordingPsiLibrary,
  stoppedEncryptionMessage,
  type EngineCall,
} from "./failingPsiLibrary.ts";
import { InProcessPsiEngine, type PsiEngineMode } from "../src/psiEngine.ts";
import {
  maskedSet,
  reMaskedSet,
  referenceSetup,
} from "../src/testing/packedPsiReference.ts";
import { psiTestKey } from "../src/testing/fixedKeyPsiLibrary.ts";

// Every engine call of each public operation fails in turn, and the operation
// raises this party's own sentence, whichever call it was.

const SERVER_KEY = psiTestKey(0x31);
const CLIENT_KEY = psiTestKey(0x42);
const SERVER_VALUES = ["a", "b", "c", "d", "e"];
const CLIENT_VALUES = ["b", "d", "x"];

const wasm = await PSI();

const request = maskedSet(wasm, CLIENT_KEY, CLIENT_VALUES);
const { setup } = referenceSetup(wasm, SERVER_KEY, SERVER_VALUES);
const response = reMaskedSet(wasm, SERVER_KEY, request);
const indexTable = Int32Array.from(SERVER_VALUES, (_, index) => index);
const notAPoint = new Uint8Array(PSI_ELEMENT_BYTES).fill(9);

type Role = "starter" | "joiner";
type Use = (engine: InProcessPsiEngine) => Promise<unknown>;

// An engine's whole life, its disposal last, as a run ends. Two elements a
// chunk, so each set is several.
async function life(
  library: PackedEngine,
  role: Role,
  mode: PsiEngineMode,
  secretKey: Uint8Array | undefined,
  use: Use,
): Promise<void> {
  const engine = new InProcessPsiEngine(library, role, role, mode, {
    chunkElements: 2,
    ...(secretKey === undefined ? {} : { secretKey }),
  });
  try {
    await use(engine);
  } finally {
    engine.dispose();
  }
}

const LIVES: ReadonlyArray<
  [
    name: string,
    role: Role,
    mode: PsiEngineMode,
    secretKey: Uint8Array | undefined,
    use: Use,
  ]
> = [
  [
    "a revealing sender",
    "starter",
    "identifier-revealing",
    undefined,
    async (engine) => {
      engine.copySecretKey();
      await engine.createServerSetup(SERVER_VALUES);
      await engine.processClientRequest(request);
    },
  ],
  [
    "a revealing receiver",
    "joiner",
    "identifier-revealing",
    CLIENT_KEY,
    async (engine) => {
      await engine.createClientRequest(CLIENT_VALUES);
      await engine.receiveServerSetup(setup);
      await engine.computeAssociationTable(response);
    },
  ],
  [
    "a receiver that discards a setup",
    "joiner",
    "identifier-revealing",
    CLIENT_KEY,
    async (engine) => {
      await engine.receiveServerSetup(setup);
      await engine.discardServerSetup();
    },
  ],
  [
    "a count-only sender",
    "starter",
    "count-only-permuted",
    undefined,
    async (engine) => {
      await engine.createPermutedSetup(SERVER_VALUES);
      await engine.processClientRequest(request, CLIENT_VALUES.length);
    },
  ],
  [
    "a count-only receiver",
    "joiner",
    "count-only-permuted",
    CLIENT_KEY,
    async (engine) => {
      await engine.createClientRequest(CLIENT_VALUES);
      await engine.receiveServerSetup(setup);
      await engine.receiveIndexTable(indexTable);
      await engine.matchPermutedRound(response);
      await engine.finishPermutedCount();
    },
  ],
  [
    "the first part of a split count-only request",
    "joiner",
    "count-only-permuted",
    CLIENT_KEY,
    (engine) => engine.createRequestFirstPart(CLIENT_VALUES, 2),
  ],
];

async function raisedBy(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  return undefined;
}

function expectStoppedHere(raised: unknown, failure: Error): void {
  expect(raised).toMatchObject({
    message: stoppedEncryptionMessage(failure.message),
  });
  expect((raised as Error).cause).toBe(failure);
  expect(isPsiLibraryFailure(raised)).toBe(false);
}

// Where each engine call comes in each life, counted from 0 over all its calls.
const positions = new Map<string, Map<EngineCall, Array<number>>>();
for (const [name, role, mode, secretKey, use] of LIVES) {
  const calls: Array<EngineCall> = [];
  await life(recordingPsiLibrary(wasm, calls), role, mode, secretKey, use);
  const ofCall = new Map<EngineCall, Array<number>>();
  calls.forEach((call, at) =>
    ofCall.set(call, [...(ofCall.get(call) ?? []), at]),
  );
  positions.set(name, ofCall);
}

test("the lives above make every engine call there is", () => {
  const made = [...positions.values()].flatMap((ofCall) => [...ofCall.keys()]);
  expect(new Set(made)).toStrictEqual(new Set(ENGINE_CALLS));
});

describe.each(LIVES)("%s", (name, role, mode, secretKey, use) => {
  const calls = [...positions.get(name)!];
  const failingAt = (at: number, failure: Error): Promise<unknown> =>
    raisedBy(() =>
      life(failingPsiLibrary(wasm, at, failure), role, mode, secretKey, use),
    );

  test.each(calls)(
    "an engine that stops in any %s is a fault on this computer",
    async (_call, ofCall) => {
      for (const at of ofCall) {
        const failure = engineError(13, true);
        expectStoppedHere(await failingAt(at, failure), failure);
      }
    },
  );

  test.each(
    calls.filter(
      ([call]) => !["view", "free", "deleteKey", "deleteMatch"].includes(call),
    ),
  )(
    "a lack of memory in any %s is a fault on this computer",
    async (_call, ofCall) => {
      for (const at of ofCall) {
        const failure = engineError(8, false);
        expectStoppedHere(await failingAt(at, failure), failure);
      }
    },
  );

  test.each(calls)(
    "%s keeps the engine's message where the engine says the call was wrong",
    async (_call, ofCall) => {
      for (const at of ofCall) {
        const failure = engineError(9, false);
        const raised = await failingAt(at, failure);
        expect(raised).toBe(failure);
        expect(isPsiLibraryFailure(raised)).toBe(false);
      }
    },
  );
});

test("an argument the engine refuses over this party's own values keeps the engine's message", async () => {
  const failure = engineError(3, false, "the buffers differ in length");
  const raised = await raisedBy(() =>
    life(
      failingPsiLibrary(wasm, "maskValues", failure),
      "starter",
      "identifier-revealing",
      undefined,
      (engine) => engine.createServerSetup(SERVER_VALUES),
    ),
  );
  expect(raised).toBe(failure);
  expect(isPsiLibraryFailure(raised)).toBe(false);
});

test("a key of the wrong length keeps the engine's message", async () => {
  const shortKey = CLIENT_KEY.subarray(1);
  const refusal = await raisedBy(async () => wasm.keyFromBytes(0, shortKey));
  expect(refusal).toMatchObject({ code: 3, engineStopped: false });

  const raised = await raisedBy(() =>
    life(wasm, "joiner", "identifier-revealing", shortKey, async () => {}),
  );
  expect(raised).toMatchObject({
    name: "PackedEngineError",
    message: (refusal as Error).message,
  });
  expect(isPsiLibraryFailure(raised)).toBe(false);
});

describe("a partner's data refused by an engine that then stops in the cleanup", () => {
  const descending = new Uint8Array(setup.byteLength);
  for (let at = 0; at < SERVER_VALUES.length; at += 1)
    descending.set(
      setup.subarray(at * PSI_ELEMENT_BYTES, (at + 1) * PSI_ELEMENT_BYTES),
      (SERVER_VALUES.length - 1 - at) * PSI_ELEMENT_BYTES,
    );
  const refusals: ReadonlyArray<
    [
      name: string,
      cleanup: EngineCall,
      role: Role,
      use: Use,
      refused: (error: unknown) => boolean,
    ]
  > = [
    [
      "a request",
      "free",
      "starter",
      (engine) => engine.processClientRequest(notAPoint),
      isPsiLibraryFailure,
    ],
    [
      "a setup",
      "deleteMatch",
      "joiner",
      (engine) => engine.receiveServerSetup(descending),
      (error) => error instanceof PartnerProtocolRefusalError,
    ],
    [
      "a response",
      "deleteMatch",
      "joiner",
      async (engine) => {
        await engine.receiveServerSetup(setup);
        await engine.computeAssociationTable(notAPoint);
      },
      isPsiLibraryFailure,
    ],
  ];

  test.each(refusals)(
    "%s, stopping in %s, is a fault on this computer",
    async (_name, cleanup, role, use, refused) => {
      const run = (library: PackedEngine): Promise<unknown> =>
        raisedBy(() =>
          life(library, role, "identifier-revealing", undefined, use),
        );
      expect(await run(wasm)).toSatisfy(refused);

      const failure = engineError(13, true);
      const raised = await run(failingPsiLibrary(wasm, cleanup, failure));
      expectStoppedHere(raised, failure);
    },
  );

  test("a count-only round is not recorded as refused for the partner's input", async () => {
    const engine = new InProcessPsiEngine(
      failingPsiLibrary(wasm, "deleteMatch", engineError(13, true)),
      "joiner",
      "joiner",
      "count-only-permuted",
      { secretKey: CLIENT_KEY },
    );
    await engine.createClientRequest(CLIENT_VALUES);
    await engine.receiveServerSetup(setup);
    await engine.receiveIndexTable(indexTable);
    await expect(engine.matchPermutedRound(notAPoint)).rejects.toThrow(
      /^The encryption stopped on this computer/,
    );
    await expect(engine.finishPermutedCount()).rejects.toBeInstanceOf(
      InternalConsistencyError,
    );
  });
});

test("a discard that fails is a rejection, which a caller ending a refused round can drop", async () => {
  const failure = engineError(13, true);
  const engine = new InProcessPsiEngine(
    failingPsiLibrary(wasm, "deleteMatch", failure),
    "joiner",
    "joiner",
    "identifier-revealing",
  );
  await engine.receiveServerSetup(setup);
  const discarded = engine.discardServerSetup();
  expectStoppedHere(await raisedBy(() => discarded), failure);
});

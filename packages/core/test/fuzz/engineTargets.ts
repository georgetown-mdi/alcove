// Fuzz targets for the PSI engine's readers of a partner's points, on the
// WebAssembly and the native build alike and through the calls core makes:
// a request, a streamed setup and response, and the rounds of a count-only
// exchange. Both parties' keys are fixed, so the reference knows what each
// point stands for (docs/spec/PROTOCOL.md, PSI set framing; docs/spec/PSI_C.md).

import { Buffer } from "node:buffer";
import { createECDH } from "node:crypto";

import loadWasm from "@openmined/psi.js";
import loadNative from "@openmined/psi.js/psi_native_node.js";

import { decodePsiBinaryFrame } from "../../src/internal/psi/psiBinaryFrame.ts";
import { InProcessPsiEngine } from "../../src/psi/psiEngine.ts";
import { PSIParticipant } from "../../src/psi/participant.ts";
import { ShardedPsiEngine } from "../../src/psi/shardedPsiEngine.ts";
import {
  curveRightHandSide,
  FIELD_PRIME,
  isSquare,
  P384_CURVE,
  toBigInt,
} from "@alcove/testkit/p384MaskingReference";
import { fixedKeyPsiLibrary, psiTestKey } from "../utils/fixedKeyPsiLibrary.ts";
import {
  countAllocation,
  expectBuildsAlike,
  expectEnding,
  Finding,
  frameBytes,
  REFUSED,
  sameContent,
  ScriptedConnection,
  settle,
  WAITING,
} from "./harness.ts";
import {
  mutatedFrames,
  nextBytes,
  referenceSet,
  setFrames,
} from "./partFrames.ts";

import type { PackedEngine } from "@openmined/psi.js/packed";
import type { Ending, FuzzTarget, Random } from "./harness.ts";

const ID = "fuzz";
const ELEMENT_BYTES = 49;
const MODE = "identifier-revealing";

/** The key each role holds in every case. */
export const SENDER_KEY = psiTestKey(0x3c);
export const RECEIVER_KEY = psiTestKey(0x5a);

// --- the two builds ----------------------------------------------------------

// `library` with every engine buffer counted against the reader running.
function counted(library: PackedEngine): PackedEngine {
  return {
    backend: library.backend,
    allocateBytes: (length) => {
      countAllocation(length);
      return library.allocateBytes(length);
    },
    allocateIndices: (length) => {
      countAllocation(4 * length);
      return library.allocateIndices(length);
    },
    generateKey: (suite) => library.generateKey(suite),
    keyFromBytes: (suite, key) => library.keyFromBytes(suite, key),
    sortPoints: (suite, points, permutation) =>
      library.sortPoints(suite, points, permutation),
  };
}

let backends: Promise<ReadonlyArray<PackedEngine>> | undefined;

/** The WebAssembly build and the native one, both of which must load. */
export function engineBackends(): Promise<ReadonlyArray<PackedEngine>> {
  backends ??= Promise.all([loadWasm(), loadNative()]).then((libraries) =>
    libraries.map(counted),
  );
  return backends;
}

// --- points the reference knows ----------------------------------------------

const VALUES = Array.from({ length: 48 }, (_, index) => `value ${index}`);

interface KnownPoints {
  /** Each value masked under the sender's key, as in a setup. */
  readonly setup: ReadonlyArray<Buffer>;
  /** Each value masked under the receiver's key, as in a request. */
  readonly request: ReadonlyArray<Buffer>;
  /** Each value masked under both, as in a response. */
  readonly response: ReadonlyArray<Buffer>;
  /** What re-masking a request point under the sender's key gives, by hex. */
  readonly reMasked: ReadonlyMap<string, string>;
  /** What a response point is under the sender's key alone, by hex. */
  readonly unmasked: ReadonlyMap<string, string>;
}

let known: KnownPoints;

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");

/** The elements a set holds, a last partial one included. */
function elementsOf(set: Uint8Array): Array<Buffer> {
  const held = Buffer.from(set);
  const elements: Array<Buffer> = [];
  for (let at = 0; at < held.byteLength; at += ELEMENT_BYTES)
    elements.push(held.subarray(at, at + ELEMENT_BYTES));
  return elements;
}

// The point with the same x and the other y.
function negated(point: Uint8Array): Buffer {
  const copy = Buffer.from(point);
  copy[0]! ^= 1;
  return copy;
}

// The x-coordinate of `key` times `point`, by OpenSSL.
function multipliedX(key: Uint8Array, point: Uint8Array): Buffer {
  const holder = createECDH(P384_CURVE);
  holder.setPrivateKey(key);
  return holder.computeSecret(point);
}

async function prepareKnownPoints(): Promise<void> {
  const [library] = await engineBackends();
  const engineOf = (role: "starter" | "joiner", secretKey: Uint8Array) =>
    new InProcessPsiEngine(library!, role, ID, MODE, {
      secretKey,
    });
  const sender = engineOf("starter", SENDER_KEY);
  const receiver = engineOf("joiner", RECEIVER_KEY);
  const { setup, permutation } = await sender.createServerSetup(VALUES);
  const sorted = elementsOf(setup);
  const inOrder: Array<Buffer> = [];
  permutation.forEach((value, at) => (inOrder[value] = sorted[at]!));
  const requestSet = await receiver.createClientRequest(VALUES);
  const request = elementsOf(requestSet);
  const response = elementsOf(await sender.processClientRequest(requestSet));
  sender.dispose();
  receiver.dispose();
  VALUES.forEach((_, value) => {
    const x = response[value]!.subarray(1);
    if (
      !multipliedX(SENDER_KEY, request[value]!).equals(x) ||
      !multipliedX(RECEIVER_KEY, inOrder[value]!).equals(x)
    )
      throw new Error("the engine's masking differs from OpenSSL's");
  });
  const pairs = (from: Array<Buffer>, to: Array<Buffer>) =>
    new Map(
      from.flatMap((point, at) => [
        [hex(point), hex(to[at]!)] as const,
        [hex(negated(point)), hex(negated(to[at]!))] as const,
      ]),
    );
  known = {
    setup: inOrder,
    request,
    response,
    reMasked: pairs(request, response),
    unmasked: pairs(response, inOrder),
  };
}

const canonicalPoints = new Map<string, boolean>();

// Whether `element` is a canonical compressed point of P-384.
function isCanonicalPoint(element: Uint8Array): boolean {
  if (element.byteLength !== ELEMENT_BYTES) return false;
  const key = hex(element);
  let canonical = canonicalPoints.get(key);
  if (canonical === undefined) {
    const x = toBigInt(element.subarray(1));
    canonical =
      (element[0] === 2 || element[0] === 3) &&
      x < FIELD_PRIME &&
      isSquare(curveRightHandSide(x));
    if (canonicalPoints.size > 50_000) canonicalPoints.clear();
    canonicalPoints.set(key, canonical);
  }
  return canonical;
}

// Forty-nine bytes that are likely no point, or a point of no known value.
function strangeElement(random: Random): Buffer {
  const element = Buffer.from(random.pick(known.setup));
  switch (random.below(7)) {
    case 0:
      element[0] = random.pick([0, 1, 4, 5, 6, 0x82, 0xff]);
      break;
    case 1:
      element[random.between(1, 48)]! ^= 1 << random.below(8);
      break;
    case 2: {
      // At and just past the field prime, where x is not reduced.
      const x = FIELD_PRIME + BigInt(random.below(40));
      element.write(x.toString(16), 1, "hex");
      break;
    }
    case 3:
      element.fill(0, random.below(2));
      break;
    case 4:
      element.fill(0xff, 1);
      break;
    case 5:
      element.set(random.bytes(48), 1);
      break;
  }
  return element;
}

// `points` drawn from `pool`: some negated, some repeated, some strange.
function drawnElements(
  random: Random,
  pool: ReadonlyArray<Buffer>,
  count: number,
): Array<Buffer> {
  const strange = random.pick([0, 0, 0, 0.1]);
  return Array.from({ length: count }, () =>
    random.chance(strange)
      ? strangeElement(random)
      : random.chance(0.05)
        ? negated(random.pick(pool))
        : random.pick(pool),
  );
}

// `set` as sent, or now and then cut or run on inside an element.
function mutatedLength(random: Random, set: Buffer): Uint8Array {
  if (random.chance(0.95)) return new Uint8Array(set);
  return new Uint8Array(
    random.chance(0.5)
      ? set.subarray(0, random.below(set.byteLength + 1))
      : Buffer.concat([set, random.bytes(random.between(1, 60))]),
  );
}

// Runs `read` on each build, reading its frame as a participant does, and
// holds every ending to `expected`.
async function onEachBackend(
  inputBytes: number,
  expected: Ending,
  read: (library: PackedEngine) => Promise<unknown>,
): Promise<void> {
  for (const library of await engineBackends())
    expectEnding(
      await settle(inputBytes, () =>
        decodePsiBinaryFrame(ID, "frame", () => read(library)),
      ),
      expected,
    );
}

// --- a request ---------------------------------------------------------------

const engineRequest: FuzzTarget = {
  name: "engine-request",
  sources: [
    "packages/core/src/psi/psiEngine.ts",
    "packages/core/src/psi/shardedPsiEngine.ts",
    "packages/core/src/internal/psi/psiBinaryFrame.ts",
    "packages/connection/src/psiElementScan.ts",
  ],
  pullRequestCases: 1_500,
  prepare: prepareKnownPoints,
  async run(random) {
    const request = mutatedLength(
      random,
      Buffer.concat(drawnElements(random, known.request, random.below(7))),
    );
    const elements = elementsOf(request);
    const chunkElements = random.pick([undefined, 1, 2, 3]);
    const helpers = random.pick([0, 0, 1, 2]);
    const expected: Ending = elements.every(isCanonicalPoint)
      ? { kind: "accepted", value: undefined }
      : REFUSED;
    const responses: Array<string> = [];
    await onEachBackend(request.byteLength, expected, async (library) => {
      const engineOf = () =>
        new InProcessPsiEngine(library, "starter", ID, MODE, {
          secretKey: SENDER_KEY,
          chunkElements,
        });
      const engine =
        helpers === 0
          ? engineOf()
          : new ShardedPsiEngine(
              ID,
              MODE,
              engineOf(),
              Array.from({ length: helpers }, engineOf),
              { minShardElements: 1 },
            );
      try {
        responses.push(hex(await engine.processClientRequest(request)));
      } finally {
        engine.dispose();
      }
    });
    if (new Set(responses).size > 1)
      throw new Finding("the two builds answered a request differently");
    if (responses.length > 0)
      elementsOf(Buffer.from(responses[0]!, "hex")).forEach((answer, at) => {
        const element = elements[at]!;
        const whole = known.reMasked.get(hex(element));
        if (
          whole === undefined
            ? !multipliedX(SENDER_KEY, element).equals(answer.subarray(1))
            : whole !== hex(answer)
        )
          throw new Finding("a request element was answered wrongly");
      });
    return expected.kind;
  },
};

// --- a setup and its response ------------------------------------------------

// The matches of `response` against `setup` as [response, setup] positions,
// in setup order and then response order.
function referencePairs(
  response: ReadonlyArray<Buffer>,
  setup: ReadonlyArray<Buffer>,
): Array<[number, number]> {
  const positions = new Map(setup.map((element, at) => [hex(element), at]));
  return response
    .flatMap((element, at): Array<[number, number]> => {
      const position = positions.get(known.unmasked.get(hex(element)) ?? "");
      return position === undefined ? [] : [[at, position]];
    })
    .sort((a, b) => a[1] - b[1] || a[0] - b[0]);
}

const isAscendingSetup = (set: Uint8Array): boolean =>
  set.byteLength % ELEMENT_BYTES === 0 &&
  elementsOf(set).every(
    (element, at, all) => at === 0 || Buffer.compare(all[at - 1]!, element) < 0,
  );

const engineMatch: FuzzTarget = {
  name: "engine-match",
  sources: [
    "packages/core/src/psi/psiEngine.ts",
    "packages/core/src/internal/psi/psiBinaryFrame.ts",
    "packages/connection/src/psiElementScan.ts",
  ],
  pullRequestCases: 1_500,
  prepare: prepareKnownPoints,
  async run(random) {
    const sorted = [
      ...new Set(drawnElements(random, known.setup, random.below(20)).map(hex)),
    ]
      .sort()
      .map((element) => Buffer.from(element, "hex"));
    if (random.chance(0.15) && sorted.length > 1) {
      const at = random.between(1, sorted.length - 1);
      if (random.chance(0.5)) sorted[at] = sorted[at - 1]!;
      else [sorted[at], sorted[at - 1]] = [sorted[at - 1]!, sorted[at]!];
    }
    const setup = mutatedLength(random, Buffer.concat(sorted));
    const response = mutatedLength(
      random,
      Buffer.concat(drawnElements(random, known.response, random.below(9))),
    );
    const cuts = [0, setup.byteLength];
    for (let left = random.below(5); left > 0; left--)
      cuts.push(random.below(setup.byteLength + 1));
    cuts.sort((a, b) => a - b);
    const chunkElements = random.pick([undefined, 1, 2, 5]);

    const setupHolds = isAscendingSetup(setup);
    const answers = elementsOf(response);
    let expected: Ending = REFUSED;
    if (setupHolds && answers.every(isCanonicalPoint)) {
      const pairs = referencePairs(answers, elementsOf(setup));
      expected = {
        kind: "accepted",
        value: [pairs.map((pair) => pair[0]), pairs.map((pair) => pair[1])],
      };
    }
    let setupTaken = 0;
    await onEachBackend(
      setup.byteLength + response.byteLength,
      expected,
      async (library) => {
        const engine = new InProcessPsiEngine(library, "joiner", ID, MODE, {
          secretKey: RECEIVER_KEY,
          chunkElements,
        });
        try {
          for (let piece = 1; piece < cuts.length; piece++)
            await engine.receiveServerSetupPiece(
              setup.subarray(cuts[piece - 1], cuts[piece]),
            );
          await engine.completeServerSetup();
          setupTaken += 1;
          return await engine.computeAssociationTable(response);
        } finally {
          engine.dispose();
        }
      },
    );
    if (setupTaken !== (setupHolds ? 2 : 0))
      throw new Finding("a setup was not refused before its response was read");
    return expected.kind;
  },
};

// --- the count-only rounds ---------------------------------------------------

// The size of a maximum matching of `pairs`, by augmenting paths.
function matchingSize(pairs: ReadonlyArray<readonly [number, number]>): number {
  const slotOf = new Map<number, number>();
  const augment = (slot: number, tried: Set<number>): boolean =>
    pairs.some(([from, to]) => {
      if (from !== slot || tried.has(to)) return false;
      tried.add(to);
      const holder = slotOf.get(to);
      if (holder !== undefined && !augment(holder, tried)) return false;
      slotOf.set(to, slot);
      return true;
    });
  return [...new Set(pairs.map(([slot]) => slot))].filter((slot) =>
    augment(slot, new Set()),
  ).length;
}

interface CountOnlyRound {
  readonly senderWidth: number;
  readonly receiverWidth: number;
  readonly values: ReadonlyArray<string>;
}

interface CountOnlyCase {
  readonly role: "starter" | "joiner";
  readonly declared: { senderRecords: number; receiverRecords: number };
  readonly rounds: ReadonlyArray<CountOnlyRound>;
  readonly bounds: { setup: number; request: number };
  readonly frames: ReadonlyArray<unknown>;
}

function drawnCountOnlyCase(random: Random): CountOnlyCase {
  const role = random.pick(["starter", "joiner"] as const);
  const [senderRecords, receiverRecords] = [random.below(5), random.below(5)];
  const sigma = random.permutation(senderRecords);
  const pi = random.permutation(receiverRecords);
  const frames: Array<unknown> = [];
  const rounds = Array.from({ length: random.between(1, 3) }, () => {
    const [senderWidth, receiverWidth] = random.chance(0.6)
      ? [1, 1]
      : [random.between(1, 3), random.between(1, 3)];
    const senderValues = random.distinct(senderRecords * senderWidth, 20);
    const receiverValues = random.distinct(receiverRecords * receiverWidth, 20);
    if (role === "starter") {
      const request = receiverValues.map((value) => known.request[value]!);
      if (random.chance(0.15) && request.length > 0)
        request[random.below(request.length)] = strangeElement(random);
      frames.push(...setFrames(random, Buffer.concat(request)));
    } else {
      const setup = senderValues
        .map((value, at) => ({
          element: known.setup[value]!,
          name: sigma[Math.floor(at / senderWidth)]!,
        }))
        .sort((a, b) => Buffer.compare(a.element, b.element));
      const table = Buffer.alloc(4 * setup.length);
      setup.forEach(({ name }, at) => table.writeInt32LE(name, 4 * at));
      const response = pi.flatMap((block) =>
        random
          .permutation(receiverWidth)
          .map(
            (place) =>
              known.response[receiverValues[block * receiverWidth + place]!]!,
          ),
      );
      if (random.chance(0.15) && response.length > 0)
        response[random.below(response.length)] = random.chance(0.5)
          ? strangeElement(random)
          : random.pick(known.response);
      frames.push(
        ...setFrames(
          random,
          Buffer.concat(setup.map(({ element }) => element)),
        ),
        new Uint8Array(table),
        ...setFrames(random, Buffer.concat(response)),
      );
    }
    const own = role === "starter" ? senderValues : receiverValues;
    return {
      senderWidth,
      receiverWidth,
      values: own.map((value) => VALUES[value]!),
    };
  });
  const widest = (side: "senderWidth" | "receiverWidth"): number =>
    rounds.reduce((sum, round) => sum + round[side], 0);
  return {
    role,
    declared: { senderRecords, receiverRecords },
    rounds,
    bounds: {
      setup: widest("senderWidth") * senderRecords,
      request: widest("receiverWidth") * receiverRecords,
    },
    frames: random.chance(0.4) ? frames : mutatedFrames(random, frames),
  };
}

// The receiver's count, as the spec's replay of the rounds gives it.
function referenceCount(played: CountOnlyCase): Ending {
  const { declared, rounds, bounds, frames } = played;
  const cursor = { frames, at: 0 };
  const leftSlots = new Set<number>();
  const leftNames = new Set<number>();
  let count = 0;
  for (const { senderWidth, receiverWidth } of rounds) {
    // A setup alone is checked before its last part: its length at the first
    // part, and its order at the part that shows it
    // (docs/spec/SINGLE_PASS_CEILING.md, The single-pass dataset ceiling:
    // receiver memory and masking compute).
    const setup = referenceSet(
      cursor,
      ELEMENT_BYTES * bounds.setup,
      (held, declaredBytes) =>
        declaredBytes % ELEMENT_BYTES === 0 &&
        isAscendingSetup(
          held.subarray(0, held.byteLength - (held.byteLength % ELEMENT_BYTES)),
        ),
    );
    if (setup.kind !== "accepted") return setup;
    const setupSet = setup.value as Uint8Array;
    const setupElements = declared.senderRecords * senderWidth;
    if (
      setupSet.byteLength !== setupElements * ELEMENT_BYTES ||
      !isAscendingSetup(setupSet)
    )
      return REFUSED;
    const table = nextBytes(cursor);
    if (table === "end") return WAITING;
    if (table === "other" || table.byteLength !== 4 * setupElements)
      return REFUSED;
    const names = Array.from({ length: setupElements }, (_, at) =>
      table.readInt32LE(4 * at),
    );
    for (let name = 0; name < declared.senderRecords; name++)
      if (names.filter((held) => held === name).length !== senderWidth)
        return REFUSED;
    const slots = declared.receiverRecords * receiverWidth;
    const response = referenceSet(cursor, ELEMENT_BYTES * slots);
    if (response.kind !== "accepted") return response;
    const elements = elementsOf(response.value as Uint8Array);
    if (
      (response.value as Uint8Array).byteLength !== slots * ELEMENT_BYTES ||
      new Set(elements.map(hex)).size !== elements.length ||
      !elements.every(isCanonicalPoint)
    )
      return REFUSED;
    const live = referencePairs(elements, elementsOf(setupSet))
      .map(
        ([at, position]) =>
          [Math.floor(at / receiverWidth), names[position]!] as const,
      )
      .filter(([slot, name]) => !leftSlots.has(slot) && !leftNames.has(name));
    count += matchingSize(live);
    for (const [slot, name] of live) {
      leftSlots.add(slot);
      leftNames.add(name);
    }
  }
  return { kind: "accepted", value: count };
}

// The sender's answers, each round's as its blocks in no order, an element of
// no known value standing as "unknown".
function referenceAnswers(played: CountOnlyCase): Ending {
  const { declared, rounds, bounds, frames } = played;
  const cursor = { frames, at: 0 };
  const answers: Array<Array<string>> = [];
  for (const { receiverWidth } of rounds) {
    const request = referenceSet(cursor, ELEMENT_BYTES * bounds.request);
    if (request.kind !== "accepted") return request;
    const set = request.value as Uint8Array;
    const elements = elementsOf(set);
    if (
      set.byteLength !==
        declared.receiverRecords * receiverWidth * ELEMENT_BYTES ||
      !elements.every(isCanonicalPoint)
    )
      return REFUSED;
    answers.push(
      blocksOf(
        elements.map(
          (element) => known.reMasked.get(hex(element)) ?? "unknown",
        ),
        receiverWidth,
      ),
    );
  }
  return { kind: "accepted", value: answers };
}

function blocksOf(
  elements: ReadonlyArray<string>,
  width: number,
): Array<string> {
  return Array.from({ length: elements.length / width }, (_, block) =>
    elements
      .slice(block * width, (block + 1) * width)
      .sort()
      .join(),
  ).sort();
}

const countOnlyRounds: FuzzTarget = {
  name: "count-only-rounds",
  sources: [
    "packages/core/src/psi/participant.ts",
    "packages/core/src/psi/psiEngine.ts",
    "packages/core/src/internal/psi/countOnlyPermutation.ts",
    "packages/core/src/psi/psiSetParts.ts",
  ],
  pullRequestCases: 1_500,
  prepare: prepareKnownPoints,
  async run(random) {
    const played = drawnCountOnlyCase(random);
    const { role, declared, rounds, bounds, frames } = played;
    const expected =
      role === "joiner" ? referenceCount(played) : referenceAnswers(played);
    const endings: Array<Ending> = [];
    const answered: Array<Array<Array<string>>> = [];
    for (const library of await engineBackends()) {
      const conn = new ScriptedConnection(frames);
      const ending = await settle(frameBytes(frames), async () => {
        const key = role === "starter" ? SENDER_KEY : RECEIVER_KEY;
        const participant = new PSIParticipant(
          ID,
          library,
          { role, verbose: -1 },
          bounds,
          new InProcessPsiEngine(library, role, ID, "count-only-permuted", {
            secretKey: key,
          }),
        );
        try {
          for (const { values, senderWidth, receiverWidth } of rounds)
            await participant.countPermutedRound(conn, values, declared, {
              senderWidth,
              receiverWidth,
            });
          return role === "joiner"
            ? await participant.finishPermutedCount(rounds.length)
            : undefined;
        } finally {
          participant.dispose();
        }
      });
      endings.push(ending);
      if (role === "joiner" || expected.kind !== "accepted")
        expectEnding(ending, expected);
      else expectEnding(ending, { kind: "accepted", value: undefined });
      if (role === "starter") answered.push(answersSent(conn, rounds));
    }
    expectBuildsAlike(endings);
    if (!sameContent(answered[0], answered[1]))
      throw new Finding("the two builds answered a request differently");
    if (role === "starter" && expected.kind === "accepted")
      expectAnswers(answered[0]!, expected.value as Array<Array<string>>);
    return expected.kind;
  },
};

// The answers sent, each as its blocks in no order. A round sends its setup,
// its index table and its response, each one frame.
function answersSent(
  conn: ScriptedConnection,
  rounds: ReadonlyArray<CountOnlyRound>,
): Array<Array<string>> {
  return rounds
    .slice(0, Math.floor(conn.sent.length / 3))
    .map(({ receiverWidth }, round) => {
      const response = (conn.sent[3 * round + 2] as Uint8Array).subarray(16);
      return blocksOf(elementsOf(response).map(hex), receiverWidth);
    });
}

function expectAnswers(
  answered: ReadonlyArray<ReadonlyArray<string>>,
  expected: ReadonlyArray<ReadonlyArray<string>>,
): void {
  expected.forEach((blocks, round) => {
    if (blocks.some((block) => block.includes("unknown"))) return;
    if (!sameContent(answered[round], blocks))
      throw new Finding("a count-only request was answered wrongly");
  });
}

/** Every target over the engine's readers. */
export const ENGINE_TARGETS: ReadonlyArray<FuzzTarget> = [
  engineRequest,
  engineMatch,
  countOnlyRounds,
];

/** `library` with every key it generates the fixed one of `role`. */
export function fixedKeyLibrary(
  library: PackedEngine,
  role: "starter" | "joiner",
): PackedEngine {
  return fixedKeyPsiLibrary(
    library,
    role === "starter" ? SENDER_KEY : RECEIVER_KEY,
  );
}

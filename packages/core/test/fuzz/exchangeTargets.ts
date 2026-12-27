// Fuzz targets over whole linkage runs: the frames an honest partner sent are
// recorded once for a seed, changed, and played to one party, which reaches the
// readers written inside linkViaPSI and linkViaSinglePassPSI. No reference
// replays a run, so an accepted table is held to what the spec fixes for any
// partner (docs/spec/LINKAGE_MESSAGES.md, Partner-supplied index tables are checked
// against local state), and the two engine builds to one ending.

import { Buffer } from "node:buffer";

import { createMessagePipe } from "@alcove/connection/messageConnection";
import { linkViaPSI } from "../../src/psi/cascadeLink.ts";
import { linkViaSinglePassPSI } from "../../src/psi/singlePassLink.ts";
import { psiElementBounds } from "../../src/internal/psi/singlePassSizing.ts";
import {
  declaredKeyWidths,
  mirrorCardinality,
} from "../utils/candidateSetBounds.ts";
import { makeParticipant } from "../utils/support.ts";
import { engineBackends, fixedKeyLibrary } from "./engineTargets.ts";
import {
  caseSeed,
  expectBuildsAlike,
  expectEnding,
  Finding,
  frameBytes,
  Random,
  sameContent,
  ScriptedConnection,
  settle,
} from "./harness.ts";
import { mutatedFrames, referenceList } from "./partFrames.ts";

import type { PackedEngine } from "@openmined/psi.js/packed";
import type { LinkageCardinality } from "@alcove/linkage-terms/linkageTermsPolicy";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { AssociationTable } from "../../src/psi/associationTable.ts";
import type { Column } from "../utils/candidateSetBounds.ts";
import type { Ending, FuzzTarget } from "./harness.ts";
import type { ReferenceList } from "./partFrames.ts";

type Strategy = "cascade" | "single-pass";
type Role = "starter" | "joiner";
const ROLES = ["starter", "joiner"] as const;

interface Setting {
  readonly strategy: Strategy;
  /** The starter's cardinality; the joiner holds its mirror. */
  readonly cardinality: LinkageCardinality;
  readonly keys: Readonly<Record<Role, ReadonlyArray<Column>>>;
  readonly keyWidths: ReadonlyArray<number>;
  readonly frameBound?: number;
}

interface Recorded extends Setting {
  readonly inbound: Readonly<Record<Role, ReadonlyArray<unknown>>>;
  readonly tables: Readonly<Record<Role, AssociationTable>>;
}

const SETTINGS_PER_STRATEGY = 48;
const LOWERED_FRAME_BOUND = 400;

const otherRole = (role: Role): Role =>
  role === "starter" ? "joiner" : "starter";

const recordsOf = (setting: Setting, role: Role): number =>
  setting.keys[role][0]!.length;

const cardinalityOf = (setting: Setting, role: Role): LinkageCardinality =>
  role === "starter"
    ? setting.cardinality
    : mirrorCardinality(setting.cardinality);

function drawnSetting(random: Random, strategy: Strategy): Setting {
  const keyCount = random.between(1, 3);
  const candidateSets = random.chance(0.4);
  const alphabet = random.between(2, 8);
  const cell = (): string | Set<string> | undefined => {
    if (random.chance(0.1)) return undefined;
    const value = (): string => `value ${random.below(alphabet)}`;
    return candidateSets && random.chance(0.5)
      ? new Set([value(), value()])
      : value();
  };
  const party = (): Array<Column> => {
    const records = random.between(1, 6);
    return Array.from({ length: keyCount }, () =>
      Array.from({ length: records }, cell),
    );
  };
  const keys = { starter: party(), joiner: party() };
  return {
    strategy,
    cardinality: random.pick([
      "one-to-one",
      "many-to-one",
      "one-to-many",
      "many-to-many",
    ] as const),
    keys,
    keyWidths: declaredKeyWidths(keys.starter, keys.joiner),
    frameBound: random.chance(0.3) ? LOWERED_FRAME_BOUND : undefined,
  };
}

function link(
  setting: Setting,
  role: Role,
  library: PackedEngine,
  conn: MessageConnection,
): Promise<AssociationTable> {
  const effectiveKeyCount = setting.keyWidths.reduce((a, b) => a + b, 0);
  const size = (party: Role) => ({
    effectiveKeyCount,
    recordCount: recordsOf(setting, party),
  });
  const participant = makeParticipant(
    fixedKeyLibrary(library, role),
    role,
    psiElementBounds(size("starter"), size("joiner")),
  );
  const cardinality = cardinalityOf(setting, role);
  const bounds = {
    partnerRecordCount: recordsOf(setting, otherRole(role)),
    keyWidths: setting.keyWidths,
  };
  const data = [...setting.keys[role]];
  const run =
    setting.strategy === "cascade"
      ? linkViaPSI({ cardinality }, participant, conn, data, bounds, -1)
      : linkViaSinglePassPSI(
          { cardinality },
          participant,
          conn,
          data,
          { ...bounds, localFanOutFactor: 1 },
          false,
          -1,
        );
  return run.finally(() => participant.dispose());
}

async function recordedRun(
  setting: Setting,
  library: PackedEngine,
): Promise<Recorded> {
  const pipe = createMessagePipe();
  const inbound = { starter: [] as unknown[], joiner: [] as unknown[] };
  const [starter, joiner] = await Promise.all(
    ROLES.map((role, side) => {
      const conn = pipe[side]!;
      const { frameBound } = setting;
      return link(setting, role, library, {
        send: (frame) => conn.send(frame),
        receive: async () => {
          const frame = await conn.receive();
          inbound[role].push(
            frame instanceof Uint8Array ? new Uint8Array(frame) : frame,
          );
          return frame;
        },
        close: () => conn.close(),
        ...(frameBound === undefined
          ? {}
          : { outboundWebRtcFrameBound: () => frameBound }),
      });
    }),
  );
  return {
    ...setting,
    inbound,
    tables: { starter: starter!, joiner: joiner! },
  };
}

// The entries of the script's last list of layout `tag`, or undefined where
// its frames hold no whole one.
function lastList(
  frames: ReadonlyArray<unknown>,
  tag: number,
): ReferenceList["entries"] | undefined {
  for (let at = frames.length - 1; at >= 0; at--) {
    const list = referenceList(
      { frames, at },
      { tags: [tag], maxEntries: 2 ** 32 },
    );
    if (list.kind === "accepted") {
      const first = frames[at];
      const bytes =
        first instanceof ArrayBuffer ? new Uint8Array(first) : first;
      if ((bytes as Uint8Array)[3] === 0)
        return (list.value as ReferenceList).entries;
    }
  }
  return undefined;
}

// What an accepted table holds whatever the partner sent.
function checkTable(
  recorded: Recorded,
  role: Role,
  frames: ReadonlyArray<unknown>,
  [mine, theirs]: AssociationTable,
): void {
  const fail = (what: string): never => {
    throw new Finding(`an accepted run's table ${what}`);
  };
  const cardinality = cardinalityOf(recorded, role);
  const localKeeps = cardinality.startsWith("many");
  const partnerKeeps = cardinality.endsWith("many");
  if (mine.length !== theirs.length) fail("has halves of two lengths");
  const inRange = (rows: ReadonlyArray<number>, bound: number): boolean =>
    rows.every((row) => Number.isInteger(row) && row >= 0 && row < bound);
  if (!inRange(mine, recordsOf(recorded, role)))
    fail("names a row this party does not hold");
  if (!inRange(theirs, recordsOf(recorded, otherRole(role))))
    fail("names a row the partner did not count");
  if (mine.some((row, at) => at > 0 && row < mine[at - 1]!))
    fail("is out of order");
  if (!partnerKeeps && new Set(mine).size !== mine.length)
    fail("pairs one of this party's rows twice");
  if (!localKeeps && new Set(theirs).size !== theirs.length)
    fail("pairs one of the partner's rows twice");
  if (new Set(mine.map((row, at) => `${row}:${theirs[at]}`)).size < mine.length)
    fail("holds one pair twice");

  const honest = recorded.inbound[role];
  const notBinary = (list: ReadonlyArray<unknown>): Array<unknown> =>
    asBytes(list).filter((frame) => !(frame instanceof Uint8Array));
  if (!sameContent(notBinary(frames), notBinary(honest)))
    fail("rests on a frame no round sends");
  if (recorded.strategy === "single-pass") {
    if (role === "joiner") {
      if (repliedRecords(frames) !== repliedRecords(honest))
        fail("rests on a reply for another record count");
      return;
    }
    const sent = lastList(frames, 7)?.map((entry) => entry.columns);
    if (
      !sameContent(
        sent,
        mine.map((row, at) => [row, theirs[at]]),
      )
    )
      fail("is not the one the partner sent");
    return;
  }
  const returned = lastList(frames, 6)?.map((entry) => entry.columns[0]);
  if (!sameContent(returned, theirs)) fail("is not the rows the partner sent");
  if (!sameContent(roundFrames(frames), roundFrames(honest))) return;
  // The rounds settled which of this party's records matched, so the list
  // naming them is held to the honest one: entry for entry in each round, or
  // position for position where a partner that keeps its duplicates omitted
  // its grouping (docs/spec/DEDUPLICATING_MATCHES.md, Deriving one table from
  // the exchanged association maps).
  const byPosition = partnerKeeps && lastList(honest, OMITTED_GROUPING);
  const named = (list: ReadonlyArray<unknown>): unknown =>
    (byPosition ? positionsNamed : entriesByRound)(lastList(list, 5) ?? []);
  if (!sameContent(named(frames), named(honest)))
    fail("rests on a list naming other matches than the rounds gave");
}

// The record count a single-pass reply states: the first word past its two
// sets, which a reply sent in parts leaves to a last frame of its own.
function repliedRecords(frames: ReadonlyArray<unknown>): number {
  const reply = Buffer.from(asBytes(frames).at(-1) as Uint8Array);
  if (frames.length > 1) return reply.readUInt32LE(0);
  const responseAt = 4 + reply.readUInt32LE(0);
  return reply.readUInt32LE(responseAt + 4 + reply.readUInt32LE(responseAt));
}

const OMITTED_GROUPING = 2;

const entriesByRound = (entries: ReferenceList["entries"]): unknown =>
  [...entries].sort((a, b) => a.columns[0]! - b.columns[0]!);

const positionsNamed = (entries: ReferenceList["entries"]): unknown =>
  [
    ...new Set(
      entries.flatMap(({ columns, values }) =>
        values.map((position) => `${columns[0]}:${position}`),
      ),
    ),
  ].sort();

// The frames before the first matched-element list.
function roundFrames(frames: ReadonlyArray<unknown>): ReadonlyArray<unknown> {
  const at = frames.findIndex(
    (_, from) =>
      referenceList({ frames, at: from }, { tags: [5], maxEntries: 2 ** 32 })
        .kind === "accepted",
  );
  return at < 0 ? frames : frames.slice(0, at);
}

function exchangeTarget(
  strategy: Strategy,
  name: string,
  pullRequestCases: number,
): FuzzTarget {
  let recordedRuns: ReadonlyArray<Recorded> = [];
  return {
    name,
    sources: [
      "packages/core/src/psi/cascadeLink.ts",
      "packages/core/src/psi/linkageCardinality.ts",
      "packages/core/src/psi/roundSet.ts",
      "packages/core/src/psi/singlePassIndexTable.ts",
      "packages/core/src/psi/singlePassLink.ts",
      "packages/core/src/psi/singlePassReplay.ts",
      "packages/core/src/psi/singlePassReplyCodec.ts",
      "packages/core/src/psi/participant.ts",
      "packages/core/src/internal/psi/roundTableParts.ts",
    ],
    pullRequestCases,
    async prepare(seed) {
      const [, native] = await engineBackends();
      const runs: Array<Recorded> = [];
      for (let index = 0; index < SETTINGS_PER_STRATEGY; index++) {
        const random = new Random(caseSeed(seed, `${name} setting`, index));
        runs.push(await recordedRun(drawnSetting(random, strategy), native!));
      }
      recordedRuns = runs;
    },
    async run(random) {
      const recorded = random.pick(recordedRuns);
      const role = random.pick(ROLES);
      const honest = recorded.inbound[role];
      const frames = mutatedFrames(random, honest);
      const endings: Array<Ending> = [];
      let framesRead = 0;
      for (const library of await engineBackends()) {
        const conn = new ScriptedConnection(frames, recorded.frameBound);
        endings.push(
          await settle(frameBytes(honest) + frameBytes(frames), () =>
            link(recorded, role, library, conn),
          ),
        );
        framesRead = conn.read;
      }
      expectBuildsAlike(endings);
      const ending = endings[0]!;
      if (sameContent(asBytes(frames), honest))
        expectEnding(ending, {
          kind: "accepted",
          value: recorded.tables[role],
        });
      if (ending.kind === "own-limit")
        throw new Finding("a run of a few records ended on a local limit");
      if (ending.kind === "accepted")
        checkTable(
          recorded,
          role,
          frames.slice(0, framesRead),
          ending.value as AssociationTable,
        );
      return ending.kind;
    },
  };
}

const asBytes = (frames: ReadonlyArray<unknown>): Array<unknown> =>
  frames.map((frame) =>
    frame instanceof ArrayBuffer ? new Uint8Array(frame) : frame,
  );

/** Every target over a whole run. */
export const EXCHANGE_TARGETS: ReadonlyArray<FuzzTarget> = [
  exchangeTarget("cascade", "cascade-exchange", 1_000),
  exchangeTarget("single-pass", "single-pass-exchange", 1_000),
];

// PSI participants, and a two-party cascade or single-pass run over an in-memory
// pipe.

import type { PackedEngine } from "@openmined/psi.js/packed";
import type { PsiElementBounds } from "../../src/internal/psi/singlePassSizing.ts";
import {
  createMessagePipe,
  type MessageConnection,
} from "@alcove/connection/messageConnection";
import { PSIParticipant } from "../../src/psi/participant.ts";
import type { EntityClusterSummary } from "../../src/psi/entityClosure.ts";
import { linkViaPSI } from "../../src/psi/cascadeLink.ts";
import { linkViaSinglePassPSI } from "../../src/psi/singlePassLink.ts";
import {
  type LinkageCardinality,
  candidateSetIsImplementedForStrategy,
} from "@alcove/linkage-terms/linkageTermsPolicy";
import type { AssociationTable } from "../../src/psi/associationTable.ts";
import {
  candidateSetBounds,
  declaredKeyWidths,
  mirrorCardinality,
  type Column,
} from "./candidateSetBounds.ts";
import {
  deviateListBody,
  roundFramesInbound,
} from "./matchedListPartFrames.ts";
import { UNBOUNDED_PSI_ELEMENTS } from "./psiElementBounds.ts";

/** One side of a two-party run. */
export type Party = "starter" | "joiner";

/**
 * A participant playing `role`, with element bounds that never reject unless
 * a test passes real ones.
 */
export function makeParticipant(
  library: PackedEngine,
  role: Party,
  elementBounds: PsiElementBounds = UNBOUNDED_PSI_ELEMENTS,
): PSIParticipant {
  return new PSIParticipant(
    role === "starter" ? "server" : "client",
    library,
    { role, verbose: -1 },
    elementBounds,
  );
}

/** A rewrite applied to each frame one party receives. */
export type Deviation = (frame: unknown) => unknown;

/**
 * `conn` with every inbound frame passed through `deviate` (a matched-record
 * list is rewritten as its JSON body), standing in for a partner that runs the
 * protocol correctly up to the frame under test.
 */
export function deviatingInbound(
  conn: MessageConnection,
  deviate: Deviation,
): MessageConnection {
  return {
    send: (data) => conn.send(data),
    receive: async (timeoutMs?: number) =>
      deviateListBody(await conn.receive(timeoutMs), deviate),
    close: () => conn.close(),
    setInboundFrameCap: conn.setInboundFrameCap?.bind(conn),
  };
}

/** What {@link runCascade} drives. */
export interface CascadeRunOptions {
  readonly library: PackedEngine;
  readonly starterKeys: ReadonlyArray<Column>;
  readonly joinerKeys: ReadonlyArray<Column>;
  /** The starter's cardinality, default one-to-one; the joiner runs its mirror. */
  readonly cardinality?: LinkageCardinality;
  /** Default: the widths the agreed terms declare for the keys. */
  readonly keyWidths?: ReadonlyArray<number>;
  /** Default: bounds that never reject. */
  readonly elementBounds?: PsiElementBounds;
  /** Wraps one party's end of the pipe, for a deviation or a recorder. */
  readonly wrap?: Partial<
    Record<Party, (conn: MessageConnection) => MessageConnection>
  >;
  /** Rewrites one party's inbound frames; shorthand for a `wrap`. */
  readonly deviate?: { readonly party: Party; readonly deviation: Deviation };
  /** A party unsettled after this long settles as an Error naming it. */
  readonly stallMs?: number;
}

/** Each party's table, or the error it ended with. */
export interface CascadeRun {
  readonly starter: AssociationTable | Error;
  readonly joiner: AssociationTable | Error;
  /** What each party reported through the entity-cluster callback, if any. */
  readonly starterClusters?: EntityClusterSummary;
  readonly joinerClusters?: EntityClusterSummary;
}

/**
 * `run`'s value, or the error it rejected with; with `stallMs`, an Error naming
 * `label` if it has not settled by then.
 */
export function settleWithin<T>(
  run: Promise<T>,
  label: string,
  stallMs: number | undefined,
): Promise<T | Error> {
  const settled = run.then(
    (value) => value,
    (err: unknown) =>
      err instanceof Error ? err : new Error(String(err), { cause: err }),
  );
  if (stallMs === undefined) return settled;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stalled = new Promise<Error>((resolve) => {
    timer = setTimeout(
      () => resolve(new Error(`${label} never settled`)),
      stallMs,
    );
  });
  return Promise.race([settled, stalled]).finally(() => clearTimeout(timer));
}

/**
 * Runs the cascade between a starter and a joiner over an in-memory pipe and
 * returns both outcomes; neither party's failure rejects.
 */
export async function runCascade(
  options: CascadeRunOptions,
): Promise<CascadeRun> {
  const { library, starterKeys, joinerKeys } = options;
  const cardinality = options.cardinality ?? "one-to-one";
  const keyWidths =
    options.keyWidths ?? declaredKeyWidths([...starterKeys], [...joinerKeys]);
  const [starterConn, joinerConn] = createMessagePipe();
  const connFor = (party: Party, conn: MessageConnection) => {
    const wrapped = options.wrap?.[party]?.(conn) ?? conn;
    return options.deviate?.party === party
      ? roundFramesInbound(
          wrapped,
          party,
          candidateSetIsImplementedForStrategy("cascade"),
          options.deviate.deviation,
        )
      : wrapped;
  };
  const reported: Partial<Record<Party, EntityClusterSummary>> = {};
  const run = (party: Party, conn: MessageConnection) => {
    const [own, partner] =
      party === "starter"
        ? [starterKeys, joinerKeys]
        : [joinerKeys, starterKeys];
    return settleWithin(
      linkViaPSI(
        {
          cardinality:
            party === "starter" ? cardinality : mirrorCardinality(cardinality),
        },
        makeParticipant(library, party, options.elementBounds),
        connFor(party, conn),
        [...own],
        candidateSetBounds(partner[0].length, keyWidths),
        -1,
        undefined,
        (summary) => (reported[party] = summary),
      ),
      `the cascade ${party}`,
      options.stallMs,
    );
  };
  const starterRun = run("starter", starterConn);
  const joinerRun = run("joiner", joinerConn);
  // A party that aborts leaves its partner parked on a frame it never sends, so
  // the pipe closes once the deviated party (else the starter) has settled.
  await (options.deviate?.party === "joiner" ? joinerRun : starterRun);
  await starterConn.close();
  return {
    starter: await starterRun,
    joiner: await joinerRun,
    starterClusters: reported.starter,
    joinerClusters: reported.joiner,
  };
}

/** Both tables of a run; rethrows the error a party ended with. */
export function tablesOf(run: CascadeRun): {
  starter: AssociationTable;
  joiner: AssociationTable;
} {
  if (run.starter instanceof Error) throw run.starter;
  if (run.joiner instanceof Error) throw run.joiner;
  return { starter: run.starter, joiner: run.joiner };
}

/**
 * Runs single-pass PSI between a starter and a joiner over an in-memory pipe,
 * each bounded by the partner's row count and a fan-out factor of 1, and
 * returns both tables; either party's failure rejects.
 */
export async function runSinglePass(
  options: Pick<
    CascadeRunOptions,
    "library" | "starterKeys" | "joinerKeys" | "cardinality"
  >,
): Promise<{ starter: AssociationTable; joiner: AssociationTable }> {
  const { library } = options;
  const starterKeys = [...options.starterKeys];
  const joinerKeys = [...options.joinerKeys];
  const cardinality = options.cardinality ?? "one-to-one";
  const [starterConn, joinerConn] = createMessagePipe();
  const keyWidths = declaredKeyWidths(starterKeys, joinerKeys);
  const [starter, joiner] = await Promise.all([
    linkViaSinglePassPSI(
      { cardinality },
      makeParticipant(library, "starter"),
      starterConn,
      starterKeys,
      {
        ...candidateSetBounds(joinerKeys[0].length, keyWidths),
        localFanOutFactor: 1,
      },
      false,
      -1,
    ),
    linkViaSinglePassPSI(
      { cardinality: mirrorCardinality(cardinality) },
      makeParticipant(library, "joiner"),
      joinerConn,
      joinerKeys,
      {
        ...candidateSetBounds(starterKeys[0].length, keyWidths),
        localFanOutFactor: 1,
      },
      false,
      -1,
    ),
  ]);
  return { starter, joiner };
}

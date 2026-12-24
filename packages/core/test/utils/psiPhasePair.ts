// Two parties' PSI phases (runPsiPhase) over agreed terms, run against each
// other in memory, with the roles fixed by the caller rather than resolved
// from the terms exchange. For terms the terms-exchange parse refuses, so a
// test can drive what the run does with them past the agreed-terms boundary.
import type { PackedEngine } from "@openmined/psi.js/packed";

import { MAX_PSI_DECODE_ELEMENTS } from "@alcove/connection/frameSize";
import { psiElementBounds } from "../../src/internal/psi/singlePassSizing.ts";
import {
  createMessagePipe,
  type MessageConnection,
} from "@alcove/connection/messageConnection";
import { runPsiPhase } from "../../src/internal/exchange/psiPhase.ts";
import {
  declaredEffectiveKeyCount,
  declaredKeyWidth,
} from "@alcove/linkage-terms/fanOutFunctions";
import { linkageRounds } from "@alcove/linkage-terms/linkageKeyCondition";
import { runsSinglePassLink } from "@alcove/linkage-terms/linkageTermsPolicy";
import {
  InProcessPsiEngine,
  type PsiEngine,
  type PsiEngineMode,
} from "../../src/psi/psiEngine.ts";
import { roundKeyIterable } from "@alcove/standardization/standardization";

import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { PreparedExchange } from "../../src/exchange.ts";
import type { AssociationTable } from "../../src/psi/associationTable.ts";

/** The set a party's engine was handed to encrypt, and which one it was. */
export interface EngineSet {
  readonly kind: "setup" | "request";
  readonly values: ReadonlyArray<string>;
}

/** One party's PSI phase, settled, with the frames it sent. */
export interface PhaseOutcome {
  readonly result: PromiseSettledResult<{
    associationTable: AssociationTable | undefined;
    intersectionCount: number | undefined;
  }>;
  readonly sent: Array<unknown>;
  readonly stages: Array<string>;
  readonly sets: Array<EngineSet>;
}

// The engine, with every set it is handed to encrypt recorded first.
function recordingSets(engine: PsiEngine, sets: Array<EngineSet>): PsiEngine {
  return new Proxy(engine, {
    get(target, property) {
      const member: unknown = Reflect.get(target, property, target);
      if (typeof member !== "function") return member;
      return (...args: Array<unknown>) => {
        if (
          property === "createPermutedSetup" ||
          property === "createServerSetup" ||
          property === "createClientRequest"
        )
          sets.push({
            kind: property === "createClientRequest" ? "request" : "setup",
            values: [...(args[0] as ReadonlyArray<string>)],
          });
        return (member as (...a: Array<unknown>) => unknown).apply(
          target,
          args,
        );
      };
    },
  });
}

function recording(
  conn: MessageConnection,
  sent: Array<unknown>,
  fileSyncFrameBound: number | undefined,
): MessageConnection {
  return {
    send: (data) => {
      sent.push(data);
      return conn.send(data);
    },
    receive: (timeoutMs?: number) => conn.receive(timeoutMs),
    close: () => conn.close(),
    ...(fileSyncFrameBound === undefined
      ? {}
      : { outboundFileSyncFrameBound: () => fileSyncFrameBound }),
  };
}

/** Builds a party's engine, as `psiEngineFactory` does. */
export type EngineFor = (
  role: "starter" | "joiner",
  id: string,
  mode: PsiEngineMode,
) => PsiEngine;

/**
 * Runs `receiver` and `sender` against each other through runPsiPhase over
 * `terms`, both parties' agreed terms. A party that fails closes its end,
 * so the other is not left waiting. `engineFor` builds each party's engine,
 * by default in process over `psiLibrary`. Given `fileSyncFrameBound`, each
 * party's connection states it as its file-sync frame bound. Given
 * `valueSlotCeiling`, both parties hold a single-pass run to it, as where a
 * browser is a party. `pipeOptions` builds both ends of the in-memory pipe.
 */
export async function runPsiPhasePair(
  psiLibrary: PackedEngine,
  terms: LinkageTerms,
  receiver: PreparedExchange,
  sender: PreparedExchange,
  engineFor: EngineFor = (role, id, mode) =>
    new InProcessPsiEngine(psiLibrary, role, id, mode),
  fileSyncFrameBound?: number,
  valueSlotCeiling?: number,
  pipeOptions?: Parameters<typeof createMessagePipe>[0],
): Promise<{ receiver: PhaseOutcome; sender: PhaseOutcome }> {
  const [receiverEnd, senderEnd] = createMessagePipe(pipeOptions);
  const countOnly = terms.algorithm === "psi-c";
  const rounds = linkageRounds(terms.linkageKeys);
  const effectiveKeyCount = declaredEffectiveKeyCount(terms);
  const elementBounds = psiElementBounds(
    { effectiveKeyCount, recordCount: sender.rowCount },
    { effectiveKeyCount, recordCount: receiver.rowCount },
  );

  const run = async (
    end: MessageConnection,
    own: PreparedExchange,
    partner: PreparedExchange,
    isReceiver: boolean,
  ): Promise<PhaseOutcome> => {
    const sent: Array<unknown> = [];
    const stages: Array<string> = [];
    const sets: Array<EngineSet> = [];
    const conn = recording(end, sent, fileSyncFrameBound);
    const result = await runPsiPhase({
      conn,
      psiLibrary,
      psiEngineFactory: (role, id, mode) =>
        recordingSets(engineFor(role, id, mode), sets),
      isReceiver,
      countOnly,
      verbosity: 0,
      elementBounds,
      onPsiProgress: undefined,
      roundsSentInParts: !runsSinglePassLink(terms),
      localReceiveCeiling: MAX_PSI_DECODE_ELEMENTS,
      partnerReceiveCeiling: MAX_PSI_DECODE_ELEMENTS,
      linkageKeyIterables: rounds.map((round) =>
        roundKeyIterable(round, own.dataset, own.rowCount, isReceiver),
      ),
      linkageTerms: terms,
      partnerTerms: terms,
      rowCount: own.rowCount,
      declaredRecordCount: own.rowCount,
      partnerRecordCount: partner.rowCount,
      cardinality: "one-to-one",
      singlePassBounds: {
        partnerRecordCount: partner.rowCount,
        keyWidths: rounds.map(({ key, keyIndex }) =>
          declaredKeyWidth(key, keyIndex),
        ),
        localFanOutFactor: 1,
        ...(valueSlotCeiling === undefined ? {} : { valueSlotCeiling }),
      },
      withholdSenderTable: false,
      onStage: (id) => stages.push(id),
    }).then(
      (value) => ({ status: "fulfilled" as const, value }),
      (reason: unknown) => {
        conn.close();
        return { status: "rejected" as const, reason };
      },
    );
    return { result, sent, stages, sets };
  };

  const [receiverOutcome, senderOutcome] = await Promise.all([
    run(receiverEnd, receiver, sender, true),
    run(senderEnd, sender, receiver, false),
  ]);
  return { receiver: receiverOutcome, sender: senderOutcome };
}

/** A settled phase's result, or its failure thrown. */
export function phaseResult(outcome: PhaseOutcome): {
  associationTable: AssociationTable | undefined;
  intersectionCount: number | undefined;
} {
  if (outcome.result.status === "rejected") throw outcome.result.reason;
  return outcome.result.value;
}

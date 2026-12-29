// The PSI phase of an exchange: the crypto engine and participant, the link
// run the agreed terms select, and the teardown that disposes the engine.
import {
  countOnlyWidthsOfRounds,
  linkViaCountOnlyPSI,
} from "@alcove/psi/countOnlyRounds";
import { PSIParticipant } from "@alcove/psi/participant";
import { InProcessPsiEngine } from "@alcove/psi/psiEngine";
import { reportsCountToSender } from "@alcove/psi/countReport";
import { linkViaPSI } from "@alcove/psi/cascadeLink";
import { linkViaSinglePassPSI } from "@alcove/psi/singlePassLink";
import { connectionEndReader } from "@alcove/connection/messageConnection";
import {
  abortSentOn,
  PARTNER_SET_OVER_CAPACITY_ABORT_REASON,
  partnerAbortOrConnectionEnd,
  sendAbort,
} from "@alcove/connection/partnerAbortFrame";
import { InternalConsistencyError } from "@alcove/errors/errors";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import { runsSinglePassLink } from "@alcove/linkage-terms/linkageTermsPolicy";
import {
  linkageRounds,
  roundMatchedKeyName,
} from "@alcove/linkage-terms/linkageKeyCondition";
import { getLogger } from "@alcove/untrusted-text/logger";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { operationPercentTracker } from "../../exchange/stillWorking.ts";

import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { PsiElementBounds } from "@alcove/psi/singlePassSizing";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { RunExchangeOptions } from "../../exchange.ts";
import type { EntityClusterSummary } from "@alcove/psi/entityClosure";
import type { SinglePassSessionBounds } from "@alcove/psi/singlePassLink";
import type { LinkageCardinality } from "@alcove/linkage-terms/linkageTermsPolicy";
import type {
  PackedEngine,
  PsiEngine,
  PsiEngineMode,
} from "@alcove/psi/psiEngine";
import type { StillWorkingLayer } from "../../exchange/stillWorking.ts";
import type { StandardizedKeyIterable } from "@alcove/standardization/standardization";
import type { AssociationTable } from "@alcove/linkage-terms/associationTable";

/** The id a party's PSI participant and its messages name it by. */
export function psiParticipantId(isReceiver: boolean): "client" | "server" {
  return isReceiver ? "client" : "server";
}

/**
 * Run the PSI phase of an exchange over the agreed terms: build this party's
 * crypto engine and participant, run the count-only, single-pass or cascade
 * link the terms select, and dispose the engine and close each round's row
 * reporting on every exit path. A link failure is rethrown unchanged, except
 * that a partner's abort which had arrived is raised in place of the failure
 * of the connection it closed. Over WebRTC the partner is told of a refusal of
 * its message for this party's memory ({@link tellPartnerOfMemoryRefusal}).
 *
 * `reportMatchedKeys` asks for `matchedKeyOfPair`: the name of the linkage
 * key each pair of the association table was matched on, entry for entry.
 * Only the cascade realizes it, since each party counts its own rounds there;
 * a single-pass sender is handed the resolved table and holds no round, and a
 * count-only run has no table. The caller refuses both before the run.
 *
 * `stillWorking`, given where the parties exchange still-working frames and
 * `conn` is its connection, starts sending before the engine is built and
 * ends on every exit path.
 */
export async function runPsiPhase(p: {
  conn: MessageConnection;
  psiLibrary: PackedEngine;
  psiEngineFactory:
    | ((
        role: "starter" | "joiner",
        id: string,
        mode: PsiEngineMode,
      ) => PsiEngine)
    | undefined;
  isReceiver: boolean;
  countOnly: boolean;
  verbosity: number;
  elementBounds: PsiElementBounds;
  onPsiProgress: RunExchangeOptions["onPsiProgress"];
  roundsSentInParts: boolean;
  localReceiveCeiling: number;
  partnerReceiveCeiling: number;
  stillWorking?: StillWorkingLayer;
  linkageKeyIterables: StandardizedKeyIterable[];
  linkageTerms: LinkageTerms;
  partnerTerms: LinkageTerms;
  rowCount: number;
  declaredRecordCount: number;
  partnerRecordCount: number;
  cardinality: LinkageCardinality;
  singlePassBounds: SinglePassSessionBounds;
  withholdSenderTable: boolean;
  onStage: (id: string) => void;
  reportMatchedKeys?: boolean;
  checkSinglePassOwnValues?: RunExchangeOptions["checkSinglePassOwnValues"];
  checkJoinedSet?: RunExchangeOptions["checkJoinedSet"];
}): Promise<{
  associationTable: AssociationTable | undefined;
  intersectionCount: number | undefined;
  entityClusters: EntityClusterSummary | undefined;
  matchedKeyOfPair: Array<string> | undefined;
}> {
  const {
    conn,
    psiLibrary,
    psiEngineFactory,
    isReceiver,
    countOnly,
    verbosity,
    elementBounds,
    onPsiProgress,
    roundsSentInParts,
    localReceiveCeiling,
    partnerReceiveCeiling,
    stillWorking,
    linkageKeyIterables,
    linkageTerms,
    partnerTerms,
    rowCount,
    declaredRecordCount,
    partnerRecordCount,
    cardinality,
    singlePassBounds,
    withholdSenderTable,
    onStage,
    reportMatchedKeys = false,
    checkSinglePassOwnValues,
    checkJoinedSet,
  } = p;

  if (
    reportMatchedKeys &&
    (countOnly || linkageTerms.linkageStrategy === "single-pass")
  )
    throw new InternalConsistencyError(
      "the matching key of each pair was asked for on a run that does not " +
        "count its own rounds",
    );

  // A count-only run takes its own rounds whichever strategy its terms declare
  // (docs/spec/PSI_C.md, PSI-C). Otherwise single-pass is allowlisted, and
  // any other value (including the default) runs the cascade. No mismatch
  // guard needed here -- validateCompatibility already aborted upstream if the
  // two parties' strategies differ. Single-pass takes the exchanged bounds
  // too: the partner's record count and both parties' effective key counts
  // derive the per-exchange frame cap, the abort-if-over-ceiling gate, and the
  // index-table layout, identically on both parties (see linkViaSinglePassPSI
  // and singlePassSizing.ts).
  //
  // The engine is built before the disposing try, so a throw in the
  // PSIParticipant constructor still reaches the finally that terminates its
  // worker; only the participant is built inside. The default in-process engine
  // is built from `psiLibrary` too, since it holds the secret key.
  const psiRole = isReceiver ? "joiner" : "starter";
  const psiId = psiParticipantId(isReceiver);
  // The disclosure this round is built for, fixed once from the agreed
  // algorithm and generated into the engine's key material rather than
  // chosen when the result is read: a count-only engine returns only the
  // count and refuses the operations that would name a match, and an
  // identifier-revealing one refuses the count-only rounds, so a round cannot
  // resolve to the disclosure the other mode's terms agreed on.
  const engineMode: PsiEngineMode = countOnly
    ? "count-only-permuted"
    : "identifier-revealing";
  // Started before the engine is built, so the partner reads this party's
  // first still-working frame ahead of any abort a failed start sends. The
  // participant reports progress only to a reporter it is given, so the
  // tracker that feeds the still-working frames is given even where the
  // caller renders nothing.
  const ownPercent =
    stillWorking === undefined ? undefined : operationPercentTracker();
  const reportPsiProgress: RunExchangeOptions["onPsiProgress"] =
    ownPercent === undefined
      ? onPsiProgress
      : (progress) => {
          ownPercent.report(progress);
          onPsiProgress?.(progress);
        };
  stillWorking?.start(ownPercent?.percent);
  let engine: PsiEngine;
  try {
    engine =
      psiEngineFactory?.(psiRole, psiId, engineMode) ??
      new InProcessPsiEngine(psiLibrary, psiRole, psiId, engineMode);
  } catch (err) {
    await stillWorking?.endPhase();
    throw err;
  }

  const connectionEnd = connectionEndReader(conn);
  let participant: PSIParticipant | undefined;
  let associationTable: AssociationTable | undefined;
  let intersectionCount: number | undefined;
  let entityClusters: EntityClusterSummary | undefined;
  let roundOfPair: Array<number> | undefined;
  try {
    participant = new PSIParticipant(
      psiId,
      psiLibrary,
      { role: psiRole, verbose: verbosity },
      elementBounds,
      engine,
      reportPsiProgress,
      roundsSentInParts
        ? { local: localReceiveCeiling, partner: partnerReceiveCeiling }
        : undefined,
      checkJoinedSet,
    );
    // A crypto step does not start once the connection has ended, since its
    // result has nowhere to go, and one in flight stops at its next chunk
    // boundary: terminating the CLI's worker inside a native backend call
    // aborts the process, so the worker stops itself between calls. The
    // operator is told of the loss when it happens rather than when the step
    // returns.
    participant.stopOperationsWhen(connectionEnd);
    const psiParticipant = participant; // narrowed for closure
    void conn.terminated?.().then((ended) => {
      const inFlight = psiParticipant.operationInFlight();
      const stopsAtChunk = psiParticipant.stopOperationInFlight();
      if (ended.kind !== "closed" && inFlight)
        getLogger("exchange").info(
          `the connection to the exchange partner ended ` +
            `(${sanitizeErrorForDisplay(ended)}) while a PSI crypto step was ` +
            "running; the run stops " +
            (stopsAtChunk
              ? "when the step's current chunk finishes."
              : "once the step finishes, which on a large input can take minutes."),
        );
    });
    if (countOnly)
      // The construction's rounds, resolving to the count and nothing that names
      // a match. The count-report leg is part of the same call: both parties
      // derive whether it runs from the agreed entitlements, so the receiver never
      // sends a frame the sender will not read and the sender never awaits one the
      // receiver will not send. The reported figure is bounded by the smaller of the
      // two exchanged record counts, which is authenticated session state on both
      // sides -- an intersection cannot exceed either party's dataset.
      intersectionCount = await linkViaCountOnlyPSI(
        participant,
        conn,
        linkageKeyIterables,
        reportsCountToSender(
          linkageTerms.output.expectsOutput,
          partnerTerms.output.expectsOutput,
        ),
        Math.min(rowCount, partnerRecordCount),
        {
          receiverRecords: isReceiver
            ? declaredRecordCount
            : partnerRecordCount,
          senderRecords: isReceiver ? partnerRecordCount : declaredRecordCount,
        },
        onStage,
        countOnlyWidthsOfRounds(linkageTerms),
      );
    else
      associationTable = runsSinglePassLink(linkageTerms)
        ? await linkViaSinglePassPSI(
            { cardinality },
            participant,
            conn,
            linkageKeyIterables,
            singlePassBounds,
            withholdSenderTable,
            verbosity,
            onStage,
            (summary) => {
              entityClusters = summary;
            },
            checkSinglePassOwnValues,
          )
        : await linkViaPSI(
            { cardinality },
            participant,
            conn,
            linkageKeyIterables,
            singlePassBounds,
            verbosity,
            onStage,
            (summary) => {
              entityClusters = summary;
            },
            reportMatchedKeys
              ? (rounds) => {
                  roundOfPair = rounds;
                }
              : undefined,
          );
  } catch (error) {
    const ended = connectionEnd();
    if (ended === undefined) await tellPartnerOfMemoryRefusal(conn, error);
    throw await partnerAbortOrConnectionEnd(conn, ended, error);
  } finally {
    // Dispose the crypto engine once the PSI phase is done (or has thrown); the
    // participant is not used past this point. Disposing the participant frees its
    // engine -- the default in-process engine frees its library server/client objects
    // (the secret key among the WASM-heap state they hold), and a worker-backed engine
    // terminates its worker, so a ref'd worker handle can never hold the process open
    // at teardown. If the constructor threw before the participant took ownership,
    // dispose the engine directly -- whether psiEngineFactory spawned a worker or the
    // default in-process engine was built above, it is a live engine here and never
    // orphaned.
    try {
      if (participant !== undefined) participant.dispose();
      else engine.dispose();
    } finally {
      // Every round has been read as far as it ever will be, so each one states
      // the drop and wide-row totals its per-row lines stopped short of. Inside
      // the finally so a round that reached either sink before the PSI phase
      // threw, or whose disposal threw, still reports it, and after the
      // disposal, which frees key material and is not to be risked on a
      // diagnostic line. closeRowReporting never throws, so this teardown's own
      // exception -- the failure the operator needs -- is never at risk of being
      // replaced by a diagnostic sink's.
      for (const round of linkageKeyIterables) round.closeRowReporting();
      await stillWorking?.endPhase();
    }
  }

  return {
    associationTable,
    intersectionCount,
    entityClusters,
    matchedKeyOfPair: reportMatchedKeys
      ? matchedKeyNames(linkageTerms, isReceiver, associationTable, roundOfPair)
      : undefined,
  };
}

/**
 * Where `error` refuses the partner's message for the memory this party has,
 * sends the partner on a WebRTC connection the abort the check at a set's
 * first part sends, unless that check sent it. Over file-sync the caller's
 * abort marker or local-fault abort tells the partner.
 */
async function tellPartnerOfMemoryRefusal(
  conn: MessageConnection,
  error: unknown,
): Promise<void> {
  const cause = failureCauseOf(error);
  if (
    cause?.kind !== "memory-shortfall" ||
    cause.check !== "partner-message" ||
    conn.outboundWebRtcFrameBound?.() === undefined ||
    abortSentOn(conn)
  )
    return;
  await sendAbort(conn, [PARTNER_SET_OVER_CAPACITY_ABORT_REASON]);
}

/**
 * The name of each pair's round ({@link roundMatchedKeyName}): the agreed
 * linkage key's name, and for a half of a key with a missing-field condition,
 * whose record lacked the field. A round count or table length that does not
 * line up is an internal fault, refused rather than written into a result
 * column that would name the wrong key.
 */
function matchedKeyNames(
  linkageTerms: LinkageTerms,
  isReceiver: boolean,
  associationTable: AssociationTable | undefined,
  roundOfPair: Array<number> | undefined,
): Array<string> {
  if (associationTable === undefined || roundOfPair === undefined)
    throw new InternalConsistencyError(
      "the cascade returned no round for its matched pairs",
    );
  if (roundOfPair.length !== associationTable[0].length)
    throw new InternalConsistencyError(
      `the cascade reported ${roundOfPair.length} round(s) for ` +
        `${associationTable[0].length} matched pair(s)`,
    );
  const rounds = linkageRounds(linkageTerms.linkageKeys);
  return roundOfPair.map((roundIndex) => {
    const round = rounds[roundIndex];
    if (round === undefined)
      throw new InternalConsistencyError(
        `a pair was matched in round ${roundIndex}, outside the ` +
          `${rounds.length} round(s) of the agreed linkage keys`,
      );
    return roundMatchedKeyName(round, isReceiver, linkageTerms.linkageFields);
  });
}

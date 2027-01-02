import {
  InvitationTermDivergenceError,
  PayloadDisclosureDivergenceError,
} from "@alcove/errors/errors";
import { declaresNoPayloadColumn } from "@alcove/linkage-terms/linkageTermsPolicy";
import {
  abortOnFailure,
  INVITATION_DEDUPLICATE_DIVERGENCE_ABORT_REASON,
  PAYLOAD_DISCLOSURE_DIVERGENCE_ABORT_REASON,
} from "@alcove/connection/partnerAbortFrame";

import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { PreparedExchange } from "../exchange.ts";

// The terms-time refusals one party can reach alone: the presented deduplicate
// held to the invitation, and the payload disclosure resolved both directions.

/**
 * Bind the `deduplicate` a partner presents at the terms exchange to the
 * value its invitation declared, for a run reached by accepting one: a
 * value presented as `true` where the invitation declared `false` widens
 * what this party's records disclose beyond what was consented to.
 * Refused before any key or payload moves. Scoped to the invitation path:
 * `undefined` ({@link PreparedExchange.expectedPartnerDeduplicate}) is a
 * no-op, since a config-authored exchange states no declaration to hold
 * the partner to.
 */
export function assertPresentedDeduplicateMatchesInvitation(
  invitationDeclared: boolean | undefined,
  presented: boolean,
): void {
  if (invitationDeclared === undefined) return;
  if (invitationDeclared === presented) return;
  throw new InvitationTermDivergenceError(
    "your partner presented linkage terms that differ from the invitation " +
      `you accepted: the invitation declared deduplicate ` +
      `${invitationDeclared}, and the terms your partner presented declare ` +
      `${presented}. None of your records were sent. Ask your partner for ` +
      "an invitation that declares the setting they will run, and accept " +
      "that one.",
  );
}

/**
 * Apply {@link assertPresentedDeduplicateMatchesInvitation}, sending the
 * partner an abort before its refusal propagates.
 */
export async function assertPresentedDeduplicateOrAbort(
  conn: MessageConnection,
  p: {
    expected: PreparedExchange["expectedPartnerDeduplicate"];
    presented: LinkageTerms["deduplicate"];
  },
): Promise<void> {
  // This refusal is one-sided -- only this party holds the declaration -- so
  // without the abort the partner would wait out its full peer-inactivity
  // budget (a full poll budget on a file channel) for rounds this party never
  // runs. The reason is a fixed literal about values the partner itself
  // declared, so the frame discloses nothing new. Whichever receive the partner
  // is parked on, the bootstrap frame or its first PSI round, reads the frame
  // as a peer abort before it parses what it awaited (partnerAbortFrame.ts), so
  // that run ends naming the termination.
  await abortOnFailure(
    conn,
    INVITATION_DEDUPLICATE_DIVERGENCE_ABORT_REASON,
    () => assertPresentedDeduplicateMatchesInvitation(p.expected, p.presented),
  );
}

/**
 * Resolve whether ONE direction of the exchange discloses payload -- the
 * party whose document is `disclosingPartyTerms` to the party whose document
 * is `receivingPartyTerms`. The agreed terms decide: it does where the
 * receiving party is entitled to output and the disclosing party's
 * `payload.send` names a column. An absent list and an empty one both resolve
 * to no disclosure. A conforming party states the list from what its metadata
 * transmits (`termsStatingDeclaredPayloadSend`).
 *
 * A direction whose RECEIVING party is entitled to no output discloses
 * nothing, whatever either document declares and whatever the disclosing
 * party asserts: the payload send gate transmits only to a partner entitled
 * to the result, so no column can move this way and there is nothing for a
 * declaration to contradict. Both parties read that entitlement off the same
 * agreed document, so both resolve the direction identically -- and false is
 * the value the withhold gate reads for a direction that moves no payload.
 *
 * The disclosing party's own assertion (`disclosingPartyAsserts`: its
 * `disclosesPayload` flag off the terms exchange, or this party's own metadata
 * for its own direction) can refuse the exchange and never decides the
 * direction. It refuses where the receiving party's `payload.receive` is
 * declared present and empty and the disclosing party's `payload.send` is not.
 *
 * Stated limit: where the receiver's terms leave `payload.receive` unset, a
 * party owed no result and set to send a column while its terms state none is
 * not refused here (docs/spec/PROTOCOL.md, Withholding the sender's table from a
 * blind helper).
 */
export function resolveDirectionDisclosesPayload(
  disclosingPartyAsserts: boolean,
  disclosingPartyTerms: LinkageTerms,
  receivingPartyTerms: LinkageTerms,
): boolean {
  if (!receivingPartyTerms.output.expectsOutput) return false;
  if (declaresNoPayloadColumn(disclosingPartyTerms.payload?.send)) return false;
  if (
    disclosingPartyAsserts &&
    declaresNoPayloadColumn(receivingPartyTerms.payload?.receive)
  )
    throw new PayloadDisclosureDivergenceError();
  return (disclosingPartyTerms.payload?.send ?? []).length > 0;
}

/** Which payload disclosure each direction of one exchange resolves to. */
export interface PayloadDisclosureDirections {
  /** Whether this party discloses payload to the partner. */
  localToPartner: boolean;
  /** Whether the partner discloses payload to this party. */
  partnerToLocal: boolean;
}

/**
 * Resolve BOTH directions of one exchange
 * ({@link resolveDirectionDisclosesPayload} applied twice), so a
 * `payload.receive` declared present and empty is held against the other
 * party's asserted disclosure whichever PSI seat role resolution goes on to
 * give either of them. Only which direction the single-pass
 * association-table withhold gate reads follows the seat
 * ({@link withholdsSenderAssociationTable}); the refusal does not.
 *
 * Both parties read the same pair of agreed documents, so a suppression and
 * a skip agree. They do not read the same pair of assertions: each takes its
 * own direction from its own metadata and the other direction from the
 * partner's advertised flag. Where a partner's advertisement diverges from its
 * own metadata one party can refuse alone, so the refusal's call site sends
 * the partner an abort before the throw.
 */
export function resolveBothDirectionsDisclosePayload(
  localAsserts: boolean,
  localTerms: LinkageTerms,
  partnerAsserts: boolean,
  partnerTerms: LinkageTerms,
): PayloadDisclosureDirections {
  return {
    localToPartner: resolveDirectionDisclosesPayload(
      localAsserts,
      localTerms,
      partnerTerms,
    ),
    partnerToLocal: resolveDirectionDisclosesPayload(
      partnerAsserts,
      partnerTerms,
      localTerms,
    ),
  };
}

/**
 * Apply {@link resolveBothDirectionsDisclosePayload}, sending the partner an
 * abort before its refusal propagates.
 */
export async function resolvePayloadDisclosureOrAbort(
  conn: MessageConnection,
  p: {
    localDisclosesPayload: boolean;
    localTerms: LinkageTerms;
    partnerDisclosesPayload: boolean;
    partnerTerms: LinkageTerms;
  },
): Promise<PayloadDisclosureDirections> {
  // The two parties read different assertions for the same direction -- the
  // disclosing party its own metadata, the other party the advertised flag --
  // so a partner whose advertisement diverges from its metadata fires this on
  // one side alone, and without the frame the other waits out its full
  // peer-inactivity budget. The reason is a fixed literal, disclosing nothing
  // new.
  return abortOnFailure(conn, PAYLOAD_DISCLOSURE_DIVERGENCE_ABORT_REASON, () =>
    resolveBothDirectionsDisclosePayload(
      p.localDisclosesPayload,
      p.localTerms,
      p.partnerDisclosesPayload,
      p.partnerTerms,
    ),
  );
}

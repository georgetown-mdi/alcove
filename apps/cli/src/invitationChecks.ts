// The checks `alcove accept` runs before its prompt whose outcome depends on
// the decoded invitation alone, shared with `accept --review-only` so the two
// refuse the same invitations
// (docs/spec/CLI_STDOUT_LINES.md#the-invitation-review-line).

import { UsageError } from "@alcove/errors/errors";
import type { InvitationToken } from "@alcove/exchange-file/invitation";

import type { InvitationRefusalReason } from "@alcove/cli-contract";

import {
  deriveAcceptedInvitationTerms,
  type AcceptedInvitationTerms,
} from "./acceptedTermsRecords";

/**
 * Run the check an acceptance runs before its prompt on an invitation that is
 * already read and validated (`readAndValidateInvitation`): derive the terms
 * this party accepts, refusing terms whose exchange cannot run.
 *
 * A refusal is rethrown as raised, after `onRefusal` is told its reason.
 *
 * @throws {UsageError} for the refusal above.
 */
export function checkDecodedInvitation(
  token: InvitationToken,
  params: {
    /** This party's label, substituted into the derived terms. */
    identity: string;
    /** This party's own side of the cardinality, `false` where omitted. */
    ownDeduplicate?: boolean;
    onRefusal?: (reason: InvitationRefusalReason) => void;
  },
): AcceptedInvitationTerms {
  try {
    return deriveAcceptedInvitationTerms(
      token,
      params.identity,
      params.ownDeduplicate ?? false,
    );
  } catch (error) {
    if (error instanceof UsageError) params.onRefusal?.("terms");
    throw error;
  }
}

// The checks `alcove accept` runs before its prompt whose outcome depends on
// the decoded invitation alone, shared with `accept --review-only` so the two
// refuse the same invitations
// (docs/spec/CLI_EVENTS.md#the-invitation-review-line).

import { UsageError } from "@alcove/errors/errors";
import type { InvitationToken } from "@alcove/core/config/invitation";

import type { InvitationRefusalReason } from "@alcove/cli-contract";

import {
  deriveAcceptedInvitationTerms,
  type AcceptedInvitationTerms,
} from "./acceptedTermsRecords";
import {
  dialedBrokerHostAndPort,
  type DialedBrokerHostAndPort,
} from "./connection/webrtc/brokerClient";
import { brokerLocationFromConnection } from "./connection/webrtc/weriftPeer";
import { connectionFromEndpoint } from "./invitationEndpoint";

/** What {@link checkDecodedInvitation} returns for an invitation it passes. */
export interface CheckedInvitation {
  /** The terms this party accepts, derived for `identity`. */
  accepted: AcceptedInvitationTerms;
  /**
   * The coordination server a webrtc endpoint's dial reaches, where the
   * broker check ran on one.
   */
  brokerAuthority?: DialedBrokerHostAndPort;
}

/**
 * Run the checks an acceptance runs on a decoded invitation before its
 * prompt, in `accept`'s order: derive the terms this party accepts, refusing
 * terms whose exchange cannot run, and, where `checksEndpointBroker` holds
 * and the endpoint is webrtc, resolve the coordination server the dial
 * would reach, refusing any locator the dial refuses (a delimiter in the
 * host or path, or a host that is not a bare authority).
 *
 * The broker check resolves the connection {@link connectionFromEndpoint}
 * builds, with the resolver the dial itself calls, so nothing here decides
 * what is dialable. Its warn callback is a no-op because a run dials in the
 * same process and emits the plaintext advisory itself.
 *
 * A refusal is rethrown as raised, after `onRefusal` is told its reason.
 *
 * @throws {UsageError} for each refusal above.
 */
export function checkDecodedInvitation(
  token: InvitationToken,
  params: {
    /** This party's label, substituted into the derived terms. */
    identity: string;
    /** This party's own side of the cardinality, `false` where omitted. */
    ownDeduplicate?: boolean;
    /**
     * False for an acceptance whose exchange the endpoint does not govern:
     * one keeping a configuration already at the path, whose own connection
     * block governs, and a URL-driven one, which dials the URL's server.
     */
    checksEndpointBroker: boolean;
    onRefusal?: (reason: InvitationRefusalReason) => void;
  },
): CheckedInvitation {
  const { identity, ownDeduplicate = false, checksEndpointBroker } = params;
  const refusedAs = <T>(reason: InvitationRefusalReason, check: () => T): T => {
    try {
      return check();
    } catch (error) {
      if (error instanceof UsageError) params.onRefusal?.(reason);
      throw error;
    }
  };
  const accepted = refusedAs("terms", () =>
    deriveAcceptedInvitationTerms(token, identity, ownDeduplicate),
  );
  if (!checksEndpointBroker) return { accepted };
  const { connection } = connectionFromEndpoint(token.connectionEndpoint);
  if (connection.channel !== "webrtc") return { accepted };
  const brokerAuthority = refusedAs("brokerLocation", () =>
    dialedBrokerHostAndPort(
      brokerLocationFromConnection(connection.server, () => {}),
    ),
  );
  return { accepted, brokerAuthority };
}

import {
  InvitationDecodeError,
  isInvitationExpired,
  rawDecodeErrorDescription,
  UsageError,
} from "@alcove/core";
import type { InvitationToken } from "@alcove/core";

import type { InvitationRefusalReason } from "@alcove/cli-contract";

import { decodeInvitationText } from "./invitationText";
import { resolveAtSignRefs } from "./util/atSignRefs";

/**
 * A refusal of a partner's invitation, classified by {@link reason} for
 * `accept --review-only`'s stdout line. A {@link UsageError}, so it exits 64
 * wherever it is raised.
 */
export class InvitationRefusedError extends UsageError {
  readonly reason: InvitationRefusalReason;
  constructor(
    reason: InvitationRefusalReason,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "InvitationRefusedError";
    this.reason = reason;
  }
}

/**
 * Resolve an `@path` reference, read the invitation in the argument's or
 * file's text, a web app accept link among other text or a bare invitation
 * alone (see {@link decodeInvitationText}), decode the invitation
 * (verifying the 4-byte checksum and the Zod schema), and reject an expired
 * token by name. All failures raise {@link InvitationRefusedError} (CLI exit
 * 64).
 *
 * Shared by `accept`'s pre-prompt gate, `accept --review-only`, and
 * `exchange --invitation`'s key-file provisioning, so each decodes a
 * partner-supplied invitation through one implementation rather than
 * separate copies of a security-sensitive decode path.
 */
export async function decodeAndValidateInvitation(
  rawArg: string,
): Promise<InvitationToken> {
  let encoded: unknown;
  try {
    encoded = resolveAtSignRefs(rawArg);
  } catch (err) {
    throw new InvitationRefusedError(
      "unreadable",
      `could not read invitation from ${rawArg}: ` +
        (err instanceof Error ? err.message : String(err)),
    );
  }
  if (typeof encoded !== "string")
    throw new InvitationRefusedError(
      "unreadable",
      "invitation must be a string",
    );

  let token: InvitationToken;
  try {
    token = await decodeInvitationText(encoded);
  } catch (err) {
    throw new InvitationRefusedError(
      err instanceof InvitationDecodeError ? err.failure : "schema",
      "invalid invitation: " + rawDecodeErrorDescription(err),
    );
  }

  if (isInvitationExpired(token.expires))
    throw new InvitationRefusedError(
      "expired",
      `invitation expired at ${token.expires}; ask your partner for a new ` +
        "invitation",
    );

  return token;
}

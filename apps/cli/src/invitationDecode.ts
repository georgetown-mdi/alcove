import {
  InvitationDecodeError,
  isInvitationExpired,
} from "@alcove/core/config/invitation";
import { UsageError } from "@alcove/errors/errors";
import { rawDecodeErrorDescription } from "@alcove/untrusted-text/describeDecodeError";
import type {
  InvitationTextRefusal,
  InvitationToken,
} from "@alcove/core/config/invitation";

import type { InvitationRefusalReason } from "@alcove/cli-contract";

import {
  decodeInvitationText,
  InvitationTextRefusedError,
  LinkTranscriptionFaultError,
} from "./invitationText";
import { EmptyAtSignRefError, resolveAtSignRefs } from "./util/atSignRefs";

/** The reason `accept --review-only` gives for each text the reader refuses. */
const TEXT_REFUSAL_REASONS = {
  empty: "empty",
  tooLong: "tooLong",
  noLink: "noLink",
  cutOffLink: "cutOffLink",
  differentLinks: "differentLinks",
} as const satisfies Record<InvitationTextRefusal, InvitationRefusalReason>;

function decodeRefusalReason(err: unknown): InvitationRefusalReason {
  if (err instanceof InvitationTextRefusedError)
    return TEXT_REFUSAL_REASONS[err.refusal];
  if (err instanceof LinkTranscriptionFaultError) return "cutOffLink";
  if (err instanceof InvitationDecodeError) return err.failure;
  return "schema";
}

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
  return (await readAndValidateInvitation(rawArg)).token;
}

/**
 * {@link decodeAndValidateInvitation}, with `linkOrigin`, the text of the
 * link before its `/accept#`, where the invitation was read from a link.
 */
export async function readAndValidateInvitation(
  rawArg: string,
): Promise<{ token: InvitationToken; linkOrigin?: string }> {
  const read = await readInvitation(rawArg);
  refuseExpiredInvitation(read.token);
  return read;
}

/**
 * {@link readAndValidateInvitation} without the expiry check, for a caller
 * that takes nothing from the invitation the expiry bounds.
 */
export async function readInvitation(
  rawArg: string,
): Promise<{ token: InvitationToken; linkOrigin?: string }> {
  let encoded: unknown;
  try {
    encoded = resolveAtSignRefs(rawArg);
  } catch (err) {
    throw new InvitationRefusedError(
      err instanceof EmptyAtSignRefError ? "empty" : "unreadable",
      `could not read invitation from ${rawArg}: ` +
        (err instanceof Error ? err.message : String(err)),
    );
  }
  if (typeof encoded !== "string")
    throw new InvitationRefusedError(
      "unreadable",
      "invitation must be a string",
    );

  let read: { token: InvitationToken; linkOrigin?: string };
  try {
    read = await decodeInvitationText(encoded);
  } catch (err) {
    throw new InvitationRefusedError(
      decodeRefusalReason(err),
      "invalid invitation: " + rawDecodeErrorDescription(err),
    );
  }

  return read;
}

/** Refuse `token` by name where its expiry has passed. */
export function refuseExpiredInvitation(token: InvitationToken): void {
  if (isInvitationExpired(token.expires))
    throw new InvitationRefusedError(
      "expired",
      `invitation expired at ${token.expires}; ask your partner for a ` +
        "new invitation",
    );
}

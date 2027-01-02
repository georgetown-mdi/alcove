import {
  InvitationDecodeError,
  isInvitationExpired,
} from "@alcove/exchange-file/invitation";
import {
  refuseUnusableInvitation,
  UnusableInvitationError,
} from "@alcove/exchange-file/unusableInvitation";
import { UsageError } from "@alcove/errors/errors";
import { localTimeText } from "@alcove/failure-causes/localTime";
import { rawDecodeErrorDescription } from "@alcove/untrusted-text/describeDecodeError";
import {
  keepOperatorSuppliedText,
  messageOfError,
} from "@alcove/untrusted-text/operatorSuppliedText";
import type {
  InvitationTextRefusal,
  InvitationToken,
} from "@alcove/exchange-file/invitation";

import type { InvitationRefusalReason } from "@alcove/cli-contract";

import {
  decodeInvitationText,
  InvitationTextRefusedError,
  LinkTranscriptionFaultError,
} from "./invitationText";
import { EmptyAtSignRefError, resolveAtSignArgument } from "./util/atSignRefs";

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
 * token, and one holding a setting no exchange can use, by name. All failures
 * raise {@link InvitationRefusedError} (CLI exit 64).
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
  refuseUnprovidingInvitation(read.token);
  return read;
}

/**
 * {@link readAndValidateInvitation} without
 * {@link refuseUnprovidingInvitation}, for a caller that may already hold the key
 * the invitation provided and then takes nothing else from it.
 */
export async function readInvitation(
  rawArg: string,
): Promise<{ token: InvitationToken; linkOrigin?: string }> {
  let encoded: string;
  try {
    encoded = resolveAtSignArgument(rawArg);
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    throw keepOperatorSuppliedText(
      new InvitationRefusedError(
        err instanceof EmptyAtSignRefError ? "empty" : "unreadable",
        err.message,
      ),
      messageOfError(err),
    );
  }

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

const IGNORED_SETTING_IN_INVITATION_REMEDY =
  "Ask your partner to delete each such setting and invite again. If your " +
  "alcove.yaml has it too, delete it there.";

/**
 * Refuse `token` by name where its expiry has passed, or where it holds a
 * setting no exchange can use.
 */
export function refuseUnprovidingInvitation(token: InvitationToken): void {
  if (token.expires !== undefined && isInvitationExpired(token.expires))
    throw new InvitationRefusedError(
      "expired",
      `the invitation expired ${localTimeText(token.expires)}; ask your ` +
        "partner for a new invitation",
    );
  try {
    refuseUnusableInvitation(token, IGNORED_SETTING_IN_INVITATION_REMEDY);
  } catch (err) {
    if (!(err instanceof UnusableInvitationError)) throw err;
    throw new InvitationRefusedError("unusableSetting", err.message);
  }
}

/**
 * The wire shape of `POST /api/jobs/invitation`, shared by the route and the
 * browser's client. Contract: docs/spec/SERVER_JOB_API.md, Endpoints,
 * `POST /api/jobs/invitation`.
 */

import { JOB_FILE_NAMES } from "./intentSchemas.ts";

import type { JobCreateRefusalReason } from "./jobCreateRefusal.ts";

/** The refusal a mint answers when `alcove invite` exited non-zero; the body
 * holds the CLI's message beside it ({@link InvitationRefusedBody}). */
export const INVITATION_REFUSED_REASON = "invitation-refused";

/** The names of the working folder's two exchange files, as a failed mint
 * reports the ones it could not remove. */
export const WORKING_FOLDER_EXCHANGE_FILE_NAMES = [
  JOB_FILE_NAMES.config,
  JOB_FILE_NAMES.key,
] as const;

/** One of {@link WORKING_FOLDER_EXCHANGE_FILE_NAMES}. */
export type WorkingFolderExchangeFileName =
  (typeof WORKING_FOLDER_EXCHANGE_FILE_NAMES)[number];

/** A refused mint's body: the reason, the cause link naming what the CLI last
 * wrote on stderr, raw apart from its control characters, or null where it
 * wrote nothing, the exchange files the console could not remove after it,
 * and those already in the working folder before it ran, which the console
 * left as they are. */
export interface InvitationRefusedBody {
  reason: typeof INVITATION_REFUSED_REASON;
  cliMessage: string | null;
  filesLeft: Array<WorkingFolderExchangeFileName>;
  filesKept: Array<WorkingFolderExchangeFileName>;
}

/** The refusal an acceptance's create answers when `alcove accept`
 * exited non-zero; the body holds the CLI's message beside it
 * ({@link AcceptanceRefusedBody}). Contract: docs/spec/SERVER_JOB_API.md,
 * Endpoints, `POST /api/jobs`. */
export const ACCEPTANCE_REFUSED_REASON = "acceptance-refused";

/** A refused acceptance's body, shaped as {@link InvitationRefusedBody}. */
export interface AcceptanceRefusedBody {
  reason: typeof ACCEPTANCE_REFUSED_REASON;
  cliMessage: string | null;
  filesLeft: Array<WorkingFolderExchangeFileName>;
  filesKept: Array<WorkingFolderExchangeFileName>;
}

/** The body of a mint that failed past the CLI's own refusals, where the
 * console could not remove the exchange files it left; any other such
 * failure is an empty `500`. */
export interface InvitationFailedBody {
  filesLeft: Array<WorkingFolderExchangeFileName>;
}

/** The `500` body of an acceptance's create that failed past
 * `alcove accept`'s own refusals, where the console could not remove the
 * exchange files it left: those files, and the refusal token the failure
 * would answer with no file left, where it answers one. */
export interface AcceptanceFailedBody {
  reason?: JobCreateRefusalReason;
  filesLeft: Array<WorkingFolderExchangeFileName>;
}

/** A minted invitation: the token `alcove invite` printed, and the exchange
 * files already in the working folder before it ran, which the console left
 * as they are; an `alcove.yaml` there set the invitation's terms.
 * `locklessRendezvous`, given only for a mint over such an `alcove.yaml`, is
 * whether that file turns the lockless rendezvous on, which the token does
 * not state; it is absent where the console could not read the file. */
export interface MintedConsoleInvitation {
  token: string;
  filesKept: Array<WorkingFolderExchangeFileName>;
  locklessRendezvous?: boolean;
}

/** The `201` body of `POST /api/jobs`: the created job's id, and the exchange
 * files an acceptance's `alcove accept` took the invitation into where they
 * were already in the working folder, which the console left as they are;
 * empty for every other create. */
export interface CreatedJob {
  id: string;
  filesKept: Array<WorkingFolderExchangeFileName>;
}

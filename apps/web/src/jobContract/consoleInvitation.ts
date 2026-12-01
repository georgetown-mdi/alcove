/**
 * The wire shape of `POST /api/jobs/invitation`, shared by the route and the
 * browser's client. Contract: docs/spec/SERVER_JOB_API.md, Endpoints,
 * `POST /api/jobs/invitation`.
 */

/** The refusal a mint answers when `alcove invite` exited non-zero; the body
 * holds the CLI's message beside it ({@link InvitationRefusedBody}). */
export const INVITATION_REFUSED_REASON = "invitation-refused";

/** A refused mint's body: the token, and the cause link naming what the CLI
 * last wrote on stderr, raw apart from its control characters, or null where
 * it wrote nothing. */
export interface InvitationRefusedBody {
  reason: typeof INVITATION_REFUSED_REASON;
  cliMessage: string | null;
}

/** A minted invitation: the id each of its runs names, and the token
 * `alcove invite` printed. */
export interface MintedConsoleInvitation {
  invitation: string;
  token: string;
}

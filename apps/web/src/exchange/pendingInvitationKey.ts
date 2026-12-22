/** The sessionStorage key the pending invitation is kept under. Its own module
 * so the app root can test for an entry without loading the reader. */
export const PENDING_INVITATION_STORAGE_KEY = "alcove-pending-invitation";

/** The sessionStorage key noting that a kept invitation was removed because
 * a relay url it lists is refused, until the inviter screen says so. It holds
 * no part of the invitation. */
export const PENDING_INVITATION_DROPPED_KEY =
  "alcove-pending-invitation-dropped";

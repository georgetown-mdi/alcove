import { useEffect } from "react";

import { forgetAcceptedInvitation } from "./acceptedInvitation";
import { invitationDecodeRefusal } from "./invitationDecodeRefusal";

import type { InvitationDecodeRefusal } from "./invitationDecodeRefusal";

/**
 * Open the invitation the accept screen was given once, failing closed: an
 * empty fragment, a bad checksum/schema, an expired token, or an endpoint this
 * build cannot drive is refused through `onRefused`, and the tab's kept copy of
 * a refused token is removed; only a valid invitation reaches the review step.
 * `read` opens it as the app does and resolves to what then changes the screen,
 * which is dropped where the screen has gone meanwhile.
 */
export function useInvitationRead(
  encoded: string | undefined,
  read: (encoded: string) => Promise<() => void>,
  onRefused: (refusal: InvitationDecodeRefusal) => void,
): void {
  useEffect(() => {
    if (encoded === undefined) return;
    if (encoded === "") {
      onRefused({ kind: "noToken" });
      return;
    }
    const controller = new AbortController();
    void (async () => {
      try {
        const show = await read(encoded);
        if (!controller.signal.aborted) show();
      } catch (error) {
        if (controller.signal.aborted) return;
        forgetAcceptedInvitation();
        onRefused(invitationDecodeRefusal(error));
      }
    })();
    return () => controller.abort();
  }, [encoded]);
}

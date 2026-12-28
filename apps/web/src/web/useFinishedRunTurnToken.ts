import { useEffect } from "react";

import type { OneOffTurnToken } from "@exchange/oneOffTurnKey";

/**
 * Drops a finished run's typed API token unless its screen is showing the
 * offer to save the exchange: at once where the run offers no save, and
 * otherwise when the person moves to another step. Unmounting the page drops
 * the token with its state.
 */
export function useFinishedRunTurnToken(
  finished: boolean,
  rotatedSecret: string | undefined,
  turnToken: OneOffTurnToken | undefined,
): void {
  const unused =
    finished &&
    turnToken !== undefined &&
    turnToken.token !== "" &&
    !(turnToken.saveOffered === true && rotatedSecret !== undefined);
  useEffect(() => {
    if (unused) turnToken.dropToken();
  });
}

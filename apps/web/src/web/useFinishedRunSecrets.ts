import { useEffect } from "react";

import type { HostedSftpRun } from "@exchange/hostedSftpRun";
import type { OneOffTurnToken } from "@exchange/oneOffTurnKey";

/**
 * Drops a finished run's typed API token, and what its SFTP run signed in with,
 * unless its screen is showing the offer to save the exchange with them: at
 * once where the run offers no save, and otherwise when the person moves to
 * another step, or, for the sign-in, saves the exchange. Unmounting the page
 * drops both with its state.
 */
export function useFinishedRunSecrets(
  finished: boolean,
  rotatedSecret: string | undefined,
  {
    turnToken,
    hostedSftp,
  }: {
    turnToken?: OneOffTurnToken | undefined;
    hostedSftp?:
      | Pick<HostedSftpRun, "signedInWith" | "saveOffered" | "dropSignedInWith">
      | undefined;
  },
): void {
  const unused = (saveOffered: boolean | undefined) =>
    finished && !(saveOffered === true && rotatedSecret !== undefined);
  useEffect(() => {
    if (
      turnToken !== undefined &&
      turnToken.token !== "" &&
      unused(turnToken.saveOffered)
    )
      turnToken.dropToken();
    if (
      hostedSftp?.signedInWith !== undefined &&
      unused(hostedSftp.saveOffered)
    )
      hostedSftp.dropSignedInWith();
  });
}

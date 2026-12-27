import { invitationUsable } from "@psi/formatting";
import { mintedInvitation } from "@psi/invitation";

import { initialRun, runWithFailure } from "./exchangeRun";
import { failureFor } from "./runFailure";
import { useExchangeRun } from "./useExchangeRun";

import type { AppExchangeRun, ShownExchangeRun } from "./useExchangeRun";
import type { InviterRunBasis } from "@psi/invitation";
import type { JobExchangeOptions } from "@alcove/console-job-api/intentSchemas";
import type { Transport } from "@psi/transportChooser";

/** An invite run as both apps show it. */
export interface InviterExchange extends ShownExchangeRun {
  tryAgain: () => void;
}

/**
 * What an invite run is in both apps, started the moment the invitation is
 * minted ({@link useExchangeRun}): its failure's copy and when it may be
 * retried. Each app conducts the run with a driver of its own and holds the
 * state only its runs have (`useWebInviterExchange`,
 * `useConsoleInviterExchange`). A regenerated invitation (a new object after
 * start-over) restarts the whole run.
 */
export function useInviterExchange({
  invitation,
  channel,
  options,
  ...appRun
}: AppExchangeRun<InviterRunBasis> & {
  invitation: InviterRunBasis | undefined;
  channel: Transport;
  /** The review step's file-handling choices, which a failure's copy reads. */
  options?: JobExchangeOptions;
}): InviterExchange {
  const { exchange, retry } = useExchangeRun({
    ...appRun,
    basis: invitation,
    freshRun: initialRun,
    // Whether this party's own file read as a single column, which chooses a
    // failure's copy, is taken from the columns the mint bound.
    raiseFailure: ({ setFailure, setRun }, minted, category, error, known) => {
      setFailure(
        failureFor(category, error, {
          channel,
          seat: "inviter",
          singleColumnInput: minted.columns.length === 1,
          thisSideNamed: options?.peerId !== undefined,
          retainFiles: options?.retainFiles === true,
          ...known,
        }),
      );
      setRun((current) => runWithFailure(current));
      appRun.dropRunSecrets?.();
    },
  });

  // Offered by the retryable-failure alert alone: the run is over (the
  // lifecycle tore down), so a fresh listen on the same invitation cannot race
  // it, and the same secret stays valid for the partner's original link --
  // the security category instead forces a fresh invitation, and an output
  // failure must not re-run an exchange that already succeeded. Gated on the
  // invitation's expiry as well: re-listening on a lapsed credential cannot
  // succeed (no peer can pass it) and would keep the dead link advertised.
  // A run of the opened configuration has no invitation to lapse.
  function tryAgain() {
    const minted = mintedInvitation(invitation);
    if (
      exchange.failure?.retry !== "offered" ||
      (minted !== undefined && !invitationUsable(minted.expires, new Date()))
    )
      return;
    retry();
  }

  return { ...exchange, tryAgain };
}

import { invitationUsable } from "@psi/formatting";

import { initialRun, runWithFailure } from "./exchangeRun";
import { failureFor } from "./runFailure";
import { useExchangeRun } from "./useExchangeRun";

import type {
  AcceptableInvitation,
  AcceptorDataEdits,
} from "@psi/acceptInvitation";
import type { AppExchangeRun, ShownExchangeRun } from "./useExchangeRun";
import type { AcceptedSignalingServer } from "@console/signalingServerModel";
import type { CSVRow } from "@alcove/csv/file";
import type { JobExchangeOptions } from "@alcove/console-job-api/intentSchemas";
import type { OwnRelay } from "@psi/transport/ownRelaySetting";
import type { ReceiptsIntentFields } from "@psi/receiptsModel";
import type { RunDiagnosticsIntentFields } from "@psi/runDiagnosticsModel";
import type { SigningKeyHandle } from "@alcove/core/records/signingIdentity";

/** Whether a failed acceptor run on an invitation with this `expires` may be
 * retried on the same invitation: only while it is still usable. A token with no
 * `expires` is refused, as the inviter's kept invitation is. */
export function acceptorRetryAllowed(
  expires: string | undefined,
  now: Date,
): boolean {
  return expires !== undefined && invitationUsable(expires, now);
}

/** Where the acceptor's own input comes from on a server-job run. `inline` holds
 * the browser's File; `workFile` holds only a REFERENCE to a file in the
 * console's mounted work-input directory (the console picker's profiled
 * snapshot), so no content transits the browser. The console's run
 * (`consoleAcceptorDriver`) resolves this to the driver's {@link JobInputSource}
 * -- reading `inline`'s text at run time into `{kind:"inline",csv}`, passing
 * `workFile` through. A browser run uses the retained `rawRows`/`columns` and
 * never reads it. */
export type AcceptorLaunchSource =
  { kind: "inline"; file: File } | { kind: "workFile"; name: string };

/** The launch the acceptor commits to on "Start exchange": the decoded
 * invitation, the committed name recorded in the exchange record, the acquired
 * CSV, the confirm-columns edits, and the input source. A fresh object per
 * launch keys the run effect, so a superseded or discarded launch aborts and
 * resets. */
export interface AcceptorLaunch {
  invitation: AcceptableInvitation;
  acceptorName: string;
  rawRows: Array<CSVRow>;
  columns: Array<string>;
  edits: AcceptorDataEdits;
  /** Where the console reads this party's input from on a server-job run
   * ({@link AcceptorLaunchSource}): the browser File on the hosted-shaped inline
   * path, or the console picker's mounted-file reference. The browser (WebRTC) path
   * uses the retained `rawRows`/`columns` and never reads it. Mirrors the inviter's
   * `inputSource`. */
  inputSource: AcceptorLaunchSource;
  /** Whether several of THIS party's records may match one of the partner's, as
   * the accepting operator set it at the terms-review seat. Fixed into the
   * launch like every other committed choice, so the run cannot be retuned under
   * itself, and carried on both the browser and the server-job path. */
  deduplicate: boolean;
  /** The relays this exchange may use, as the terms review step committed
   * them; unset restricts nothing. A browser run lists only the TURN urls they
   * keep (`relayPlanForRun`); a console WebRTC run sends them in its job
   * request (`acceptorWebrtcTransport`). */
  allowedRelays: ReadonlyArray<string> | undefined;
  /** The exchange's own relay, as the review step's Connection settings
   * committed it, which a browser run lists. */
  ownRelay?: OwnRelay;
  /** Whether the same settings turn on the relay server the build offers
   * switched off. */
  defaultRelayOn: boolean;
  /** The confirm-columns step's file-handling choices for a server-job accept,
   * already resolved through the retain-mode implication. Fixed into the launch
   * so the run cannot be retuned under itself; absent when the operator changed
   * nothing, and unused on the browser (WebRTC) path. */
  options?: JobExchangeOptions;
  /** The same step's per-run diagnostic and recovery choices, fixed into the
   * launch for the same reason and unused on the browser path. */
  runDiagnostics?: RunDiagnosticsIntentFields;
  /** The same step's receipt-signing and retention choices, fixed into the launch
   * for the same reason and unused on the browser path, which produces no CLI
   * config and signs through `signer`. */
  receipts?: ReceiptsIntentFields;
  /** The signing identity a browser run signs its receipt with; absent, it
   * signs none. Unused on a server-job run. */
  signer?: SigningKeyHandle;
  /** The field delimiter this party's file was read by at the consent gate,
   * written into its own result file so that file reads back the way its input
   * did, and passed to the CLI by a server-job accept.
   * Undefined reads and writes commas, the default for a party that named
   * none. */
  csvDelimiter?: string;
  /** For a console WebRTC accept, the coordination server the review step
   * showed, which the console is set to before the run is created. */
  signalingServer?: AcceptedSignalingServer;
}

/** An accept run as both apps show it. */
export interface AcceptorExchange extends ShownExchangeRun {
  tryAgain: () => void;
}

/**
 * What an accept run is in both apps, started the moment the launch appears
 * ({@link useExchangeRun}; the confirm-columns step's "Start exchange" is the
 * start): its failure's copy and when it may be retried. Each app conducts the
 * run with a driver of its own and holds the state only its runs have
 * (`useWebAcceptorExchange`, `useConsoleAcceptorExchange`).
 */
export function useAcceptorExchange({
  launch,
  ...appRun
}: AppExchangeRun<AcceptorLaunch> & {
  launch: AcceptorLaunch | undefined;
}): AcceptorExchange {
  const { exchange, retry } = useExchangeRun({
    ...appRun,
    basis: launch,
    freshRun: () => initialRun("acceptor"),
    raiseFailure: (
      { setFailure, setRun },
      { options },
      category,
      error,
      known,
    ) => {
      setRun((current) => runWithFailure(current));
      appRun.dropRunSecrets?.();
      setFailure(
        failureFor(category, error, {
          seat: "acceptor",
          thisSideNamed: options?.peerId !== undefined,
          retainFiles: options?.retainFiles === true,
          ...known,
        }),
      );
    },
  });

  // Offered by the retryable-failure alert alone: the run is over (the lifecycle
  // tore down), so a fresh dial on the same invitation cannot race it, and the
  // same secret stays valid for the original link -- the security category
  // instead forces a fresh invitation, and an output failure must not re-run an
  // exchange that already succeeded. Gated on the invitation's expiry as well:
  // re-dialing a lapsed credential cannot succeed (no peer can pass it).
  function tryAgain() {
    if (
      exchange.failure?.retry !== "offered" ||
      !acceptorRetryAllowed(launch?.invitation.terms.expires, new Date())
    )
      return;
    retry();
  }

  return { ...exchange, tryAgain };
}

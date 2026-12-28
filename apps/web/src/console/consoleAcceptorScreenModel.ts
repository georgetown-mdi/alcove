import {
  ACCEPTOR_SCREEN_INITIAL,
  acceptorLaunched,
  acceptorScreenReducer,
} from "@exchange/acceptorScreenModel";
import {
  RUN_DIAGNOSTICS_DEFAULT,
  runDiagnosticsAfterRetarget,
} from "@psi/runDiagnosticsModel";
import { RECEIPTS_DEFAULT } from "@psi/receiptsModel";
import { acceptorInitialColumnsState } from "@exchange/acceptorColumnsModel";
import { parseExchangeAllowedRelayLines } from "@psi/transport/relayRestriction";

import { EXCHANGE_FILES_DEFAULT } from "@exchange/exchangeFilesModel";

import { CONNECTION_TUNING_DEFAULT } from "./connectionTuningModel";

import type {
  AcceptorLaunchAction,
  AcceptorScreenAction,
  AcceptorScreenState,
} from "@exchange/acceptorScreenModel";
import type {
  JobRendezvousConfig,
  ProfiledJobInput,
} from "@psi/jobClient/workInputClient";
import type { AcceptableInvitation } from "@psi/acceptInvitation";
import type { AcceptorAcquiredCsv } from "@exchange/acceptorColumnsModel";
import type { ConnectionTuningDraft } from "./connectionTuningModel";
import type { ExchangeFilesDraft } from "@exchange/exchangeFilesModel";
import type { ReceiptsDraft } from "@psi/receiptsModel";
import type { RunDiagnosticsDraft } from "@psi/runDiagnosticsModel";
import type { SftpConnectionInfo } from "@psi/jobClient/serverJobExchangeDriver";
import type { SftpConnectionProjection } from "@alcove/console-job-api/sftpConnection";
import type { SignalingServerProjection } from "@alcove/console-job-api/signalingServer";

/** The console's accept screen: the state both apps hold and its own. */
export interface ConsoleAcceptorScreenState extends AcceptorScreenState {
  /** The console profile behind the acquired shape: the console reads the file, so
   * the browser holds only the profile (name, size, mtime, columns, samples, date
   * format), committed via the picker's "Use this file" before consent. It backs the
   * columns seed, the run's mounted-file reference, the coverage sweep, and the preview
   * samples. */
  consoleSource: ProfiledJobInput | undefined;
  /** The operator's file-handling choices for an accept the console conducts.
   * Authored on the confirm-columns step, beside the connection, and consumed by
   * the launch. */
  exchangeFiles: ExchangeFilesDraft;
  /** The operator's connection-tuning choices for the same accept, authored and
   * consumed alongside the file-handling draft. */
  connectionTuning: ConnectionTuningDraft;
  /** The operator's per-run diagnostic and recovery choices for the same run, held
   * beside the two drafts above for the same reasons. */
  runDiagnostics: RunDiagnosticsDraft;
  /** The operator's receipt-signing and retention choices for the same run, held
   * beside the three drafts above for the same reasons. */
  receipts: ReceiptsDraft;
  /** The console's own rendezvous mount, read before the terms are revealed.
   * Undefined until then; a filedrop accept is runnable only when
   * `configured` is true (the exchange runs against the mounted directory), and
   * `folderName` is this console's own name for that directory -- present only
   * where the console can name it, and the only value this seat may show as the
   * shared folder's name. */
  rendezvous: JobRendezvousConfig | undefined;
  /** The coordination server the console held when a WebRTC invitation was
   * read, null when none: what decides the scheme the accept dials. */
  heldSignalingServer: SignalingServerProjection | null;
  /** The console's effective SFTP connection for an accepted SFTP endpoint.
   * Undefined before the accept SFTP endpoint is known; `connection` is null when
   * none is authored, else the credential-free locator. An accepted SFTP exchange
   * is blocked from launch until this holds a connection. */
  sftpInfo: SftpConnectionInfo | undefined;
}

/** The console's screen before the invitation has been read, every per-run
 * draft at its default. */
export const CONSOLE_ACCEPTOR_SCREEN_INITIAL: ConsoleAcceptorScreenState = {
  ...ACCEPTOR_SCREEN_INITIAL,
  consoleSource: undefined,
  exchangeFiles: EXCHANGE_FILES_DEFAULT,
  connectionTuning: CONNECTION_TUNING_DEFAULT,
  runDiagnostics: RUN_DIAGNOSTICS_DEFAULT,
  receipts: RECEIPTS_DEFAULT,
  rendezvous: undefined,
  heldSignalingServer: null,
  sftpInfo: undefined,
};

/** Everything that moves the console's accept screen. */
export type ConsoleAcceptorScreenAction =
  | AcceptorScreenAction
  | AcceptorLaunchAction
  /** The operator continued from the review step: the Allowed relays field is
   * committed where every line reads, and nothing changes where one does not. */
  | { type: "review-continued" }
  /** The invitation validated, with the rendezvous mount read beside it: the
   * review step decides a console filedrop accept's runnability from the mount,
   * so the two land together rather than flashing "unavailable" while a fetch
   * settles. */
  | {
      type: "invitation-decoded";
      invitation: AcceptableInvitation;
      rendezvous: JobRendezvousConfig;
      heldSignalingServer?: SignalingServerProjection | null;
    }
  /** The console's CLI reviewed the invitation on the page again. */
  | { type: "invitation-reviewed-again"; invitation: AcceptableInvitation }
  /** The console committed a mounted file (the picker's "Use this file"). The
   * columns reseed unless this is a re-profile of the same file with the same
   * columns, which keeps the operator's remaps and cleaning edits. */
  | { type: "console-file-committed"; source: ProfiledJobInput }
  /** The delimiter moved under the file the console holds: the commit, the
   * columns seeded from it, and an acquired shape built from it all go, since
   * those columns were read by the previous choice. */
  | { type: "console-file-voided" }
  /** The consent gate passed, over a file already profiled: the
   * acquired shape is built from that profile (no rows, no parse), and the name
   * and this party's duplicate-matching value are committed beside it. */
  | {
      type: "console-accept-committed";
      name: string;
      csvDelimiter: string | undefined;
      acquired: AcceptorAcquiredCsv;
    }
  /** The accepted SFTP endpoint became known, or the operator cleared the
   * connection they had authored: either way the card stands unauthored and
   * launch blocks. A prior in-app connection is NOT assumed valid for this
   * partner -- the operator authors fresh, pre-filled from this invitation's
   * locator. */
  | { type: "accept-sftp-endpoint-resolved" }
  | { type: "sftp-connection-cleared" }
  /** The operator authored an in-console connection to the partner's server: a
   * freshly authored server is a different shared folder, so any sweep
   * confirmation is re-asked. */
  | { type: "sftp-connection-authored"; connection: SftpConnectionProjection }
  /** A per-run authoring draft was edited. */
  | { type: "exchange-files-chosen"; draft: ExchangeFilesDraft }
  | { type: "connection-tuning-chosen"; draft: ConnectionTuningDraft }
  | { type: "run-diagnostics-chosen"; draft: RunDiagnosticsDraft }
  | { type: "receipts-chosen"; draft: ReceiptsDraft };

/** Apply one action to the console's accept screen. */
export function consoleAcceptorScreenReducer(
  state: ConsoleAcceptorScreenState,
  action: ConsoleAcceptorScreenAction,
): ConsoleAcceptorScreenState {
  switch (action.type) {
    case "invitation-decoded":
      return {
        ...state,
        rendezvous: action.rendezvous,
        heldSignalingServer: action.heldSignalingServer ?? null,
        decode: { status: "ready", invitation: action.invitation },
      };
    case "invitation-reviewed-again":
      return {
        ...state,
        decode: { status: "ready", invitation: action.invitation },
      };
    case "console-file-committed": {
      const columnsUnchanged =
        state.consoleSource !== undefined &&
        state.consoleSource.name === action.source.name &&
        state.columnsState !== undefined &&
        state.consoleSource.columns.length === action.source.columns.length &&
        state.consoleSource.columns.every(
          (column, index) => column === action.source.columns[index],
        );
      return {
        ...state,
        sanitizedColumnPositions: action.source.sanitizedColumnPositions,
        parseAlert: undefined,
        fieldErrors: { ...state.fieldErrors, file: false },
        consoleSource: action.source,
        ...(columnsUnchanged
          ? {}
          : {
              columnsState: acceptorInitialColumnsState(action.source.columns),
              allowedBlankColumns: undefined,
            }),
      };
    }
    case "console-file-voided":
      return {
        ...state,
        consoleSource: undefined,
        acquired: undefined,
        columnsState: undefined,
        allowedBlankColumns: undefined,
        sanitizedColumnPositions: [],
        parseAlert: undefined,
      };
    case "console-accept-committed":
      return {
        ...state,
        fieldErrors: {},
        committedName: action.name,
        committedDeduplicate: state.acceptorDeduplicate,
        committedCsvDelimiter: action.csvDelimiter,
        acquired: action.acquired,
      };
    case "review-continued": {
      const lines = parseExchangeAllowedRelayLines(state.acceptorAllowedRelays);
      if (!lines.ok) return state;
      return {
        ...state,
        committedAllowedRelays:
          lines.entries !== undefined ? { allowedRelays: lines.entries } : {},
        allowedRelaysChangedAtStart: false,
      };
    }
    case "exchange-launched":
      return { ...state, launched: acceptorLaunched(state, action.edits) };
    case "accept-sftp-endpoint-resolved":
    case "sftp-connection-cleared":
      return { ...state, sftpInfo: { connection: null } };
    case "sftp-connection-authored":
      return {
        ...state,
        sftpInfo: { connection: action.connection },
        runDiagnostics: runDiagnosticsAfterRetarget(state.runDiagnostics),
      };
    case "exchange-files-chosen":
      return { ...state, exchangeFiles: action.draft };
    case "connection-tuning-chosen":
      return { ...state, connectionTuning: action.draft };
    case "run-diagnostics-chosen":
      return { ...state, runDiagnostics: action.draft };
    case "receipts-chosen":
      return { ...state, receipts: action.draft };
    default:
      return acceptorScreenReducer(state, action);
  }
}

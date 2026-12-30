/**
 * What the invitation of each transport names, decided at the press of Create:
 * where the partner meets this party, and what its accept instructions print.
 */

import {
  acceptKitEndpointForRendezvous,
  filedropEndpointForRendezvous,
  splitRendezvousRetainProblem,
} from "@console/filedropRendezvousChoice";
import { sftpEndpointForConnection } from "@console/sftpConnectionChoice";
import { webrtcEndpointForSignalingServer } from "@console/signalingServerModel";

import { invitingHostedSftpConnection } from "./hostedSftpConnection";

import type {
  FileDropEndpoint,
  SFTPEndpoint,
  WebRTCEndpoint,
} from "@alcove/exchange-file/invitation";
import type { AcceptKitEndpoint } from "./acceptKit";
import type { CommittedHostedSftp } from "./hostedSftpRun";
import type { HostedSftpConnectionValues } from "./hostedSftpConnection";
import type { JobRendezvousConfig } from "@psi/jobClient/workInputClient";
import type { SftpConnectionProjection } from "@alcove/console-job-api/sftpConnection";
import type { SftpRelayRead } from "@psi/transport/sftpRelaySetting";
import type { SignalingServerProjection } from "@alcove/console-job-api/signalingServer";
import type { Transport } from "@psi/transportChooser";

/** What the page holds for each transport at the press of Create. */
export interface MintPlanInputs {
  transport: Transport;
  /** The coordination server the console's run dials, as just read. */
  signalingServer: SignalingServerProjection | null | undefined;
  /** The SFTP connection typed for a run in this browser; undefined where SFTP
   * runs elsewhere. */
  hostedSftp:
    | {
        values: HostedSftpConnectionValues;
        relay: SftpRelayRead;
        passwordTyped: boolean;
      }
    | undefined;
  /** The SFTP connection the console holds. */
  sftpConnection: SftpConnectionProjection | null | undefined;
  /** The console's shared folder. */
  rendezvous: JobRendezvousConfig | undefined;
  /** Whether the run keeps every exchange file. */
  retainFiles: boolean;
}

/** The endpoint an invitation names, by transport. */
export type MintPlan =
  /** The mint names this page's own signaling address. */
  | { transport: "browser" }
  | {
      transport: "webrtc";
      connectionEndpoint: WebRTCEndpoint;
      /** The web app the invitation link opens in, where the server was found
       * through one. */
      linkOrigin: string | undefined;
    }
  | {
      transport: "sftp";
      connectionEndpoint: SFTPEndpoint;
      kitEndpoint: AcceptKitEndpoint;
      /** What a run in this browser starts on; undefined where SFTP runs
       * elsewhere. */
      hostedSftp: CommittedHostedSftp | undefined;
    }
  | {
      transport: "filedrop";
      connectionEndpoint: FileDropEndpoint;
      kitEndpoint: AcceptKitEndpoint | undefined;
    };

/**
 * The plan for an invitation over `inputs.transport`, or `undefined` where it
 * would name nowhere to meet or this party's run could not start. The create
 * gate holds each of those cases, and each is refused here again because what
 * follows is sent to the partner.
 *
 * The accept kit prints the locator minted into the token, taken from the one
 * place it is built, so the sheet shows only what the partner's own invitation
 * already contains.
 */
export function mintPlanFor(inputs: MintPlanInputs): MintPlan | undefined {
  switch (inputs.transport) {
    case "browser":
      return { transport: "browser" };
    case "webrtc": {
      const server = inputs.signalingServer;
      if (server == null) return undefined;
      return {
        transport: "webrtc",
        connectionEndpoint: webrtcEndpointForSignalingServer(server),
        linkOrigin: server.webAppOrigin,
      };
    }
    case "sftp":
      return inputs.hostedSftp !== undefined
        ? hostedSftpPlan(inputs.hostedSftp, inputs.retainFiles)
        : consoleSftpPlan(inputs.sftpConnection);
    case "filedrop":
      return filedropPlan(inputs.rendezvous, inputs.retainFiles);
  }
}

function hostedSftpPlan(
  { values, relay, passwordTyped }: NonNullable<MintPlanInputs["hostedSftp"]>,
  retainFiles: boolean,
): MintPlan | undefined {
  const connection = invitingHostedSftpConnection(values, retainFiles);
  if (connection === undefined || relay.kind !== "set" || !passwordTyped)
    return undefined;
  const located = sftpEndpointForConnection(connection.server);
  return {
    transport: "sftp",
    connectionEndpoint: { ...located, relayUrl: relay.url },
    kitEndpoint: located,
    hostedSftp: { connection, relayUrl: relay.url },
  };
}

// A missing connection means the fetch had not resolved or reported none.
function consoleSftpPlan(
  connection: MintPlanInputs["sftpConnection"],
): MintPlan | undefined {
  if (connection == null) return undefined;
  const located = sftpEndpointForConnection(connection);
  return {
    transport: "sftp",
    connectionEndpoint: located,
    kitEndpoint: located,
    hostedSftp: undefined,
  };
}

function filedropPlan(
  rendezvous: MintPlanInputs["rendezvous"],
  retainFiles: boolean,
): MintPlan | undefined {
  // Retain mode can be turned off after a split rendezvous was chosen, and the
  // run would refuse the pair without it.
  if (splitRendezvousRetainProblem(rendezvous, retainFiles) !== undefined)
    return undefined;
  // The invitation contains NAMES as its advisory locator -- one, or the split
  // pair -- never the console's absolute paths; the server decides which names
  // those are. The mounts are server-side, so a missing locator means the
  // rendezvous state changed mid-create.
  const connectionEndpoint = filedropEndpointForRendezvous(rendezvous);
  if (connectionEndpoint === undefined) return undefined;
  return {
    transport: "filedrop",
    connectionEndpoint,
    // The sheet is the one place that CALLS a locator the shared folder's name,
    // so it gets the names only where the console has them; where a locator is
    // the mount point it was bound at, the sheet says nothing rather than
    // asking the partner to match a name that is not the folder's.
    kitEndpoint: acceptKitEndpointForRendezvous(rendezvous),
  };
}

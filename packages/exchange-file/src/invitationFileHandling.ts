/**
 * How an acceptance's own connection follows from the file handling its
 * invitation states: the mirror-swapped folder pair and the retain-mode
 * options. The CLI and the web app both build the accepting side from here
 * (docs/spec/FILE_SYNC_MODES.md, Split inbound/outbound directories).
 */

import { InternalConsistencyError } from "@alcove/errors/errors";
import type {
  ConnectionConfig,
  FileSyncOptions,
} from "@alcove/connection-settings/connection";

import { endpointRequiresRetainedFiles } from "./invitation.ts";
import type { ConnectionEndpoint, InvitationToken } from "./invitation.ts";

/**
 * The options an acceptor's file-sync connection takes where the invitation
 * puts the inviter in retain mode ({@link invitationRequiresRetainedFiles}):
 * retain mode is bilateral, and the connection schema requires lockless
 * rendezvous and timestamped filenames with it.
 */
export const RETAIN_MODE_OPTIONS: Readonly<FileSyncOptions> = {
  retainFiles: true,
  locklessRendezvous: true,
  timestampInFilename: true,
};

/**
 * Whether an acceptance of `token` runs in retain mode: the inviter declared
 * it, or the endpoint's split pair requires it. The same two grounds the
 * consent display states the retention on (`disclosesRetainedFiles` in the
 * invitation summary).
 */
export function invitationRequiresRetainedFiles(
  token: Pick<InvitationToken, "connectionEndpoint" | "inviterRetainsFiles">,
): boolean {
  return (
    token.inviterRetainsFiles === true ||
    endpointRequiresRetainedFiles(token.connectionEndpoint)
  );
}

/**
 * Whether {@link withInvitationRetainMode} changes `connection`: it is a
 * file-sync connection and {@link invitationRequiresRetainedFiles} holds for
 * `token`.
 */
export function invitationRetainModeApplies(
  connection: ConnectionConfig,
  token: Pick<InvitationToken, "connectionEndpoint" | "inviterRetainsFiles">,
): boolean {
  return (
    (connection.channel === "sftp" || connection.channel === "filedrop") &&
    invitationRequiresRetainedFiles(token)
  );
}

/**
 * `connection` with the retain-mode trio merged over its options, where
 * {@link invitationRetainModeApplies}. Unchanged otherwise.
 */
export function withInvitationRetainMode<T extends ConnectionConfig>(
  connection: T,
  token: Pick<InvitationToken, "connectionEndpoint" | "inviterRetainsFiles">,
): T {
  if (!invitationRetainModeApplies(connection, token)) return connection;
  return {
    ...connection,
    options: { ...connection.options, ...RETAIN_MODE_OPTIONS },
  } as T;
}

/**
 * The inbound and outbound directories an acceptance takes from the
 * invitation's split endpoint, mirror-swapped to this party's side: inbound is
 * where the partner's files are read from, outbound where this party's files
 * are written.
 */
export interface EndpointDirectories {
  inboundPath: string;
  outboundPath: string;
}

/**
 * The accepting side's directories for a split endpoint, which names the
 * inviter's: the inviter's outbound is this party's inbound and the reverse.
 * `undefined` for an endpoint naming no pair. The one place the pair is
 * swapped.
 *
 * @throws {InternalConsistencyError} on an endpoint naming only one directory,
 *   which decode refuses.
 */
export function acceptorDirectories(
  endpoint: ConnectionEndpoint | undefined,
): EndpointDirectories | undefined {
  if (endpoint === undefined || endpoint.channel === "webrtc") return undefined;
  const { inboundPath, outboundPath } = endpoint;
  if (inboundPath === undefined && outboundPath === undefined) return undefined;
  if (inboundPath === undefined || outboundPath === undefined)
    throw new InternalConsistencyError(
      "split endpoint names only one of inbound_path and outbound_path",
    );
  return { inboundPath: outboundPath, outboundPath: inboundPath };
}

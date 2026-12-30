/**
 * What a kept invitation (`./pendingInvitation`) holds of an SFTP run beside
 * the invitation, which itself names the server, port, folders, relay and file
 * handling: the username, the server fingerprint where one was typed, and the
 * ids the last run and the partner it met named their files by. No password or
 * key is among the fields, and none is read from what they are built from.
 */

import { z } from "zod";

import { MAX_FILE_NAME_BYTES } from "@alcove/file-sync/fileSyncRendezvous";
import { invitationRequiresRetainedFiles } from "@alcove/exchange-file/invitationFileHandling";
import { maxCodeUnits } from "@alcove/document-schema/maxCodeUnits";
import { safeParseConnectionConfig } from "@alcove/connection-settings/connection";

import { invitingHostedSftpConnection } from "./hostedSftpConnection";

import type { CommittedHostedSftp } from "./hostedSftpRun";
import type { InvitationToken } from "@alcove/exchange-file/invitation";
import type { SFTPConnectionConfig } from "@alcove/connection-settings/connection";

/** The longest username or fingerprint list kept. */
const MAX_KEPT_FIELD_LENGTH = 4096;

const KeptFieldSchema = z
  .string()
  .min(1)
  .check(maxCodeUnits(MAX_KEPT_FIELD_LENGTH));

/** The last SFTP run started on a kept invitation. */
const StoredSftpRunSchema = z.strictObject({
  /** The id its files on the server are named by. */
  id: z.uuidv4(),
  /** The id the partner it met names its files by. */
  partnerId: z
    .string()
    .min(1)
    .check(maxCodeUnits(MAX_FILE_NAME_BYTES))
    .optional(),
});

const StoredSftpSchema = z.strictObject({
  username: KeptFieldSchema,
  hostKeyFingerprint: KeptFieldSchema.optional(),
  run: StoredSftpRunSchema.optional(),
});

export type StoredSftpRun = z.infer<typeof StoredSftpRunSchema>;
export type StoredSftp = z.infer<typeof StoredSftpSchema>;

/** The stored SFTP fields, or undefined where any is missing, malformed or not
 * one the writer sets. */
export function storedSftpOf(value: unknown): StoredSftp | undefined {
  const parsed = StoredSftpSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/** The fields kept of `connection`, the one the invitation was created on. */
export function sftpFieldsToKeep(
  connection: SFTPConnectionConfig,
): Pick<StoredSftp, "username" | "hostKeyFingerprint"> {
  const { username = "", hostKeyFingerprint } = connection.server;
  return {
    username,
    ...(hostKeyFingerprint !== undefined && {
      hostKeyFingerprint: [hostKeyFingerprint].flat().join(", "),
    }),
  };
}

/**
 * The connection and relay a run on the kept invitation uses, read by the
 * checks the connection form applies to typed values and then by the
 * connection schema; undefined where either refuses them, or where the
 * invitation names no SFTP server or no relay.
 */
export function hostedSftpOfKept(
  stored: StoredSftp,
  token: Pick<InvitationToken, "connectionEndpoint" | "inviterRetainsFiles">,
): CommittedHostedSftp | undefined {
  const endpoint = token.connectionEndpoint;
  if (endpoint?.channel !== "sftp" || endpoint.relayUrl === undefined)
    return undefined;
  const connection = invitingHostedSftpConnection(
    {
      host: endpoint.host,
      port: endpoint.port === undefined ? "" : String(endpoint.port),
      path: endpoint.inboundPath ?? endpoint.path ?? "",
      outboundPath: endpoint.outboundPath,
      username: stored.username,
      hostKeyFingerprint: stored.hostKeyFingerprint ?? "",
    },
    invitationRequiresRetainedFiles(token),
  );
  if (
    connection === undefined ||
    !safeParseConnectionConfig(connection).success
  )
    return undefined;
  return { connection, relayUrl: endpoint.relayUrl };
}

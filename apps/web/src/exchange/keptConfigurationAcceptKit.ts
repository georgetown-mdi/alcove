/**
 * The partner's accept kit for an invitation the console's `alcove invite`
 * minted over an `alcove.yaml` kept in the working folder. That file, not
 * the page's steps, decides the rendezvous and the file handling, so every
 * value the sheet states comes from what the mint reported: the locator, its
 * split shape and retain mode from the token, and the lockless rendezvous,
 * which no invitation states, from the console's read of the file after the
 * mint (docs/spec/SERVER_JOB_HANDOFF.md, The partner accept kit).
 */

import { JOB_FILE_NAMES } from "@alcove/console-job-api/intentSchemas";

import type { AcceptKitEndpoint, AcceptKitExchange } from "./acceptKit";
import type { InvitationToken } from "@alcove/core/config/invitation";
import type { JobRendezvousConfig } from "@psi/jobClient/workInputClient";
import type { WorkingFolderExchangeFileName } from "@alcove/console-job-api/consoleInvitation";

/**
 * The sheet's locator for the endpoint `token` names. A filedrop folder name
 * is printed only where it is the name this console has for that folder,
 * which the CLI was given; a name the CLI took from the file's own path may
 * be a mount point, so the sheet omits it, as it does on a fresh mint.
 */
function keptAcceptKitEndpoint(
  endpoint: InvitationToken["connectionEndpoint"],
  rendezvous: JobRendezvousConfig | undefined,
): AcceptKitEndpoint | undefined {
  if (endpoint?.channel === "sftp")
    return {
      channel: "sftp",
      host: endpoint.host,
      ...(endpoint.port !== undefined ? { port: endpoint.port } : {}),
      ...(endpoint.path !== undefined ? { path: endpoint.path } : {}),
      ...(endpoint.inboundPath !== undefined &&
      endpoint.outboundPath !== undefined
        ? {
            inboundPath: endpoint.inboundPath,
            outboundPath: endpoint.outboundPath,
          }
        : {}),
    };
  if (endpoint?.channel !== "filedrop") return undefined;
  const folderName = rendezvous?.folderName;
  if (endpoint.inboundPath === undefined || endpoint.outboundPath === undefined)
    return {
      channel: "filedrop",
      ...(folderName !== undefined && endpoint.path === folderName
        ? { path: folderName }
        : {}),
    };
  const outboundFolderName = rendezvous?.outboundFolderName;
  return {
    channel: "filedrop",
    split: true,
    ...(folderName !== undefined &&
    outboundFolderName !== undefined &&
    endpoint.inboundPath === folderName &&
    endpoint.outboundPath === outboundFolderName
      ? { inboundPath: folderName, outboundPath: outboundFolderName }
      : {}),
  };
}

/**
 * The accept kit's exchange for an invitation minted over a kept
 * `alcove.yaml`: `token` as the CLI printed it decoded, `locklessRendezvous`
 * as the console read it from that file, and the console's own `rendezvous`,
 * which decides only whether a folder name is printed. Undefined where the
 * token names no file-sync endpoint, which has no sheet, or where the
 * console could not read the lockless rendezvous, which the sheet would then
 * state wrongly.
 */
export function keptConfigurationAcceptKitExchange({
  token,
  locklessRendezvous,
  rendezvous,
}: {
  token: Pick<InvitationToken, "connectionEndpoint" | "inviterRetainsFiles">;
  locklessRendezvous: boolean | undefined;
  rendezvous: JobRendezvousConfig | undefined;
}): AcceptKitExchange | undefined {
  const endpoint = keptAcceptKitEndpoint(token.connectionEndpoint, rendezvous);
  if (endpoint === undefined || locklessRendezvous === undefined)
    return undefined;
  const retainFiles = token.inviterRetainsFiles === true;
  return {
    endpoint,
    retainFiles,
    locklessRendezvous: locklessRendezvous || retainFiles,
  };
}

/** Whether a console mint whose kept files were `filesKept` ran over an
 * `alcove.yaml` already in the working folder. */
export function mintedOverKeptConfiguration(
  filesKept: ReadonlyArray<WorkingFolderExchangeFileName>,
): boolean {
  return filesKept.includes(JOB_FILE_NAMES.config);
}

/**
 * The accept kit's exchange for a minted invitation: `pageExchange`, from the
 * page's own settings, unless the console's mint, `mint`, ran over an
 * `alcove.yaml` already in the working folder, where it is
 * {@link keptConfigurationAcceptKitExchange} of what that mint reported.
 */
export function mintedAcceptKitExchange({
  pageExchange,
  mint,
  rendezvous,
}: {
  pageExchange: AcceptKitExchange | undefined;
  mint:
    | {
        filesKept: ReadonlyArray<WorkingFolderExchangeFileName>;
        locklessRendezvous?: boolean;
        token: Pick<
          InvitationToken,
          "connectionEndpoint" | "inviterRetainsFiles"
        >;
      }
    | undefined;
  rendezvous: JobRendezvousConfig | undefined;
}): AcceptKitExchange | undefined {
  if (mint === undefined || !mintedOverKeptConfiguration(mint.filesKept))
    return pageExchange;
  return keptConfigurationAcceptKitExchange({
    token: mint.token,
    locklessRendezvous: mint.locklessRendezvous,
    rendezvous,
  });
}

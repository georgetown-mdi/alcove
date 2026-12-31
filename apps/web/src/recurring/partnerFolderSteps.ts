/**
 * The message a person sends their partner after a saved exchange went from one
 * SFTP folder to separate ones, or back: the partner's own folders, and how to
 * make the change in the web app, in the console and on the command line.
 */

import {
  EXCHANGE_FILES_HEADING,
  LOCKLESS_RENDEZVOUS_LABEL,
  RETAIN_FILES_LABEL,
  TIMESTAMPS_LABEL,
} from "@exchange/exchangeFilesModel";
import { OWN_FOLDER_LABEL, PARTNER_FOLDER_LABEL } from "@psi/sftpServerFields";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";
import { shellJoinCommand } from "@alcove/printed-run-commands/commandLineQuoting";

import type { SftpFoldersText } from "./managedSftpConnectionSettingsModel";

/** Longer than any path a server takes, so that no folder is cut. */
const MAX_FOLDER_LENGTH = 16_384;

/** `folder` as the message and the notice before the save show it: as it is,
 * since the partner uses it, unless it holds a control or invisible character,
 * which is escaped. */
export function folderText(folder: string): string {
  return /[\p{C}\p{Zl}\p{Zp}]/u.test(folder)
    ? sanitizeForDisplay(folder, { maxLength: MAX_FOLDER_LENGTH })
    : folder;
}

/** The `alcove config set` command that removes `unset` and writes `set`. */
function configSetCommand(
  unset: ReadonlyArray<string>,
  set: ReadonlyArray<string>,
): string {
  return shellJoinCommand([
    "alcove",
    "config",
    "set",
    ...unset.flatMap((name) => ["--unset", name]),
    ...set,
  ]);
}

function separateFoldersSteps(reads: string, writes: string): string {
  return [
    "Our exchange now uses two folders on the SFTP server instead of one. " +
      "Make the same change on your side before the next run. Runs fail " +
      "until you do.",
    `${PARTNER_FOLDER_LABEL} (you read from it): ${reads}\n` +
      `${OWN_FOLDER_LABEL}: ${writes}\n` +
      "If your account sees these folders under other paths, use those.",
    "In the web app: on the exchange's page, under Connection settings, " +
      "choose Use separate folders. Enter both folders, then choose Save " +
      "connection settings.",
    "In the console: open the exchange's alcove.yaml and, on the review " +
      "step, choose Edit connection, then Use separate folders. Enter both " +
      "folders and choose Use this connection. Under " +
      `${EXCHANGE_FILES_HEADING}, set "${TIMESTAMPS_LABEL}" and ` +
      `"${LOCKLESS_RENDEZVOUS_LABEL}" to "Automatic" if either is "Off", ` +
      "then choose Save changes to alcove.yaml.",
    "On the command line: in the folder that holds alcove.yaml, run\n" +
      configSetCommand(
        ["connection.server.path"],
        [
          `connection.server.inbound_path=${reads}`,
          `connection.server.outbound_path=${writes}`,
          "connection.options.retain_files=true",
        ],
      ),
    "In the console or on the command line, if alcove.yaml sets a peer_id " +
      "with no date and time fields, add them in the file, for example " +
      "site-%Y%m%d%H%M%S. Without them, the second run stops.",
  ].join("\n\n");
}

function oneFolderSteps(folder: string): string {
  return [
    "Our exchange now uses one folder on the SFTP server instead of two. " +
      "Make the same change on your side before the next run. Runs fail " +
      "until you do.",
    folder === ""
      ? "Folder: leave it blank, for our SFTP account's home folder. If you " +
        "sign in with another account, enter your path to that folder."
      : `Folder: ${folder}\n` +
        "If your account sees this folder under another path, use that.",
    "In the web app: on the exchange's page, under Connection settings, " +
      "choose Use one folder. Enter the folder, then choose Save connection " +
      "settings.",
    "In the console: open the exchange's alcove.yaml and, on the review " +
      "step, choose Edit connection, then Use one folder. Enter the folder " +
      `and choose Use this connection. Under ${EXCHANGE_FILES_HEADING}, turn ` +
      `off "${RETAIN_FILES_LABEL}" and set "${LOCKLESS_RENDEZVOUS_LABEL}" to ` +
      '"Automatic", then choose Save changes to alcove.yaml.',
    "On the command line: in the folder that holds alcove.yaml, run\n" +
      configSetCommand(
        [
          "connection.server.inbound_path",
          "connection.server.outbound_path",
          "connection.options.retain_files",
          "connection.options.lockless_rendezvous",
          ...(folder === "" ? ["connection.server.path"] : []),
        ],
        folder === "" ? [] : [`connection.server.path=${folder}`],
      ),
  ].join("\n\n");
}

/** The message for the partner of an exchange that now uses `saved`: the folder
 * this party writes to is the one they read from, and the reverse. */
export function partnerFolderSteps(saved: SftpFoldersText): string {
  const path = folderText(saved.path);
  return saved.outboundPath === undefined
    ? oneFolderSteps(path)
    : separateFoldersSteps(folderText(saved.outboundPath), path);
}

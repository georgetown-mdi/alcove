/**
 * The pure half of a saved SFTP exchange's Connection settings: its relay,
 * server, port, folders and username as its page shows them, read back into the
 * edits {@link ManagedSftpSettings} takes.
 */

import { causeChainSome } from "@alcove/errors/errors";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import {
  BrowserSshRelayClosedError,
  RELAY_CLOSE_SERVER_UNREACHABLE,
  RELAY_SERVER_UNREACHABLE_TEXT,
} from "@psi/transport/browserSsh/browserSshErrors";
import {
  managedSftpRunTarget,
  withoutUndefinedValues,
} from "@psi/managed/managedExchangeRecord";
import {
  sftpPortError,
  sftpServerAddressError,
  sftpUsernameError,
  splitDirectoryError,
} from "@psi/sftpServerFields";
import { parseSftpRelayUrl } from "@psi/transport/sftpRelaySetting";

import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { ManagedSftpSettings } from "@psi/managed/managedRecordConnection";

/** The fields of a saved SFTP exchange's Connection settings, as typed. */
export interface SftpSettingsText {
  relayUrl: string;
  host: string;
  port: string;
  /** The one folder both parties use, or the one this party reads where it
   * writes to {@link outboundPath}. */
  path: string;
  /** The folder this party writes to, absent for one shared folder. */
  outboundPath?: string;
  username: string;
}

/** Each field's error, where it has one. */
export type SftpSettingsErrors = Partial<
  Record<keyof SftpSettingsText, string>
>;

/** The fields in the order the page shows them. */
export const SFTP_SETTINGS_FIELDS = [
  "relayUrl",
  "host",
  "port",
  "path",
  "outboundPath",
  "username",
] as const satisfies ReadonlyArray<keyof SftpSettingsText>;

const RELAY_REQUIRED = "Enter the SFTP relay url.";
const INBOUND_FOLDER_REQUIRED = "Enter the folder your partner writes to.";
const OUTBOUND_FOLDER_REQUIRED = "Enter the folder you write to.";
const UNUSABLE_FOLDER =
  "This folder holds a character that no folder name can hold. Enter it again.";

/** Why a check of the server's key read none, with no step to run the exchange,
 * which is not what follows a check. */
export function serverKeyUnreadReason(error: unknown): string {
  if (
    causeChainSome(
      error,
      (link) =>
        link instanceof BrowserSshRelayClosedError &&
        link.code === RELAY_CLOSE_SERVER_UNREACHABLE,
    )
  )
    return RELAY_SERVER_UNREACHABLE_TEXT;
  // The probe's own error repeats its cause's words after its step.
  const { cause = error } = error as { cause?: unknown };
  return sanitizeErrorForDisplay(cause);
}

/** The stored settings of `record`, an exchange that runs over SFTP, as its
 * page's fields show them. */
export function sftpSettingsTextFrom(
  record: ManagedExchangeRecord,
): SftpSettingsText {
  const target = managedSftpRunTarget(record);
  if (target === undefined)
    throw new Error("this exchange does not run over SFTP here");
  const { host, port, path, inboundPath, outboundPath, username } =
    target.connection.server;
  return {
    relayUrl: target.relayUrl,
    host,
    port: port === undefined ? "" : String(port),
    path: (outboundPath === undefined ? path : inboundPath) ?? "",
    ...(outboundPath !== undefined && { outboundPath }),
    username: username ?? "",
  };
}

function folderErrors({
  path,
  outboundPath,
}: SftpSettingsText): SftpSettingsErrors {
  const errors: SftpSettingsErrors = {};
  if (outboundPath !== undefined) {
    if (path.trim() === "") errors.path = INBOUND_FOLDER_REQUIRED;
    if (outboundPath.trim() === "")
      errors.outboundPath = OUTBOUND_FOLDER_REQUIRED;
    if (path.trim() !== "" && outboundPath.trim() !== "") {
      const split = splitDirectoryError(path.trim(), outboundPath.trim());
      if (split !== undefined) errors.outboundPath = split.message;
    }
  }
  if (path.includes("\0")) errors.path = UNUSABLE_FOLDER;
  if (outboundPath?.includes("\0") === true)
    errors.outboundPath = UNUSABLE_FOLDER;
  return errors;
}

/** The errors `text` holds; empty where it can be saved. */
export function sftpSettingsErrors(text: SftpSettingsText): SftpSettingsErrors {
  const relay = parseSftpRelayUrl(text.relayUrl);
  return withoutUndefinedValues({
    relayUrl: relay.ok
      ? relay.url === undefined
        ? RELAY_REQUIRED
        : undefined
      : relay.message,
    host: sftpServerAddressError(text.host),
    port: sftpPortError(text.port),
    username: sftpUsernameError(text.username),
    ...folderErrors(text),
  });
}

/**
 * The settings to save where `text` was typed over `seed`: the fields that
 * differ, and no other, so a save changes nothing another window has saved
 * since. `text` holds no error ({@link sftpSettingsErrors}).
 */
export function sftpSettingsEdits(
  text: SftpSettingsText,
  seed: SftpSettingsText,
): ManagedSftpSettings {
  const typed = (field: keyof SftpSettingsText): string | undefined => {
    const value = text[field]?.trim();
    return text[field] === seed[field] || value === seed[field]
      ? undefined
      : value;
  };
  const orDrop = (value: string | undefined): string | null | undefined =>
    value === "" ? null : value;
  const port = orDrop(typed("port"));
  const path = typed("path");
  return withoutUndefinedValues<ManagedSftpSettings>({
    relayUrl: typed("relayUrl"),
    host: typed("host"),
    port: typeof port === "string" ? Number(port) : port,
    ...(seed.outboundPath === undefined
      ? { path: orDrop(path) }
      : { inboundPath: path, outboundPath: typed("outboundPath") }),
    username: typed("username"),
  });
}

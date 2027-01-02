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
} from "@psi/sftpServerFields";
import { hostedSftpFolderErrors } from "@exchange/hostedSftpConnection";
import { parseSftpRelayUrl } from "@psi/transport/sftpRelaySetting";
import { pathsResolveToSameDir } from "@alcove/connection-settings/pathCompare";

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
  outboundPath?: string | undefined;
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
        link.code === RELAY_CLOSE_SERVER_UNREACHABLE &&
        !link.serverAnswered,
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
  const errors: SftpSettingsErrors = hostedSftpFolderErrors({
    path,
    outboundPath,
  });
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

function hasSeparateFolders({ outboundPath }: SftpSettingsText): boolean {
  return outboundPath !== undefined;
}

/**
 * The settings to save where `text` was typed over `seed`: the fields that
 * differ, and no other, so a save changes nothing another window has saved
 * since. `stored` is what the exchange holds as the save is made. Where a
 * folder was changed, and `text` has one folder where `seed` or `stored` has
 * separate ones, or the reverse, the folders are written together. `text`
 * holds no error ({@link sftpSettingsErrors}).
 */
export function sftpSettingsEdits(
  text: SftpSettingsText,
  seed: SftpSettingsText,
  stored: SftpSettingsText = seed,
): ManagedSftpSettings {
  const typed = (field: keyof SftpSettingsText): string | undefined => {
    const value = text[field]?.trim();
    return text[field] === seed[field] || value === seed[field]
      ? undefined
      : value;
  };
  const orDrop = (value: string | undefined): string | null | undefined =>
    value === "" ? null : value;
  const shown = (field: "path" | "outboundPath"): string =>
    (text[field] === seed[field] ? text[field] : text[field]?.trim()) ?? "";
  const folders = (): ManagedSftpSettings => {
    const separate = hasSeparateFolders(text);
    const path = typed("path");
    const outboundPath = typed("outboundPath");
    const switched = separate !== hasSeparateFolders(seed);
    if (!switched && path === undefined && outboundPath === undefined)
      return {};
    if (switched || separate !== hasSeparateFolders(stored))
      return separate
        ? {
            path: null,
            inboundPath: shown("path"),
            outboundPath: shown("outboundPath"),
          }
        : {
            path: orDrop(shown("path")) ?? null,
            inboundPath: null,
            outboundPath: null,
          };
    return separate
      ? withoutUndefinedValues<ManagedSftpSettings>({
          inboundPath: path,
          outboundPath,
        })
      : withoutUndefinedValues<ManagedSftpSettings>({ path: orDrop(path) });
  };
  const relayUrl = (): string | undefined => {
    const value = typed("relayUrl");
    if (value === undefined) return undefined;
    const entry = parseSftpRelayUrl(value);
    const url = entry.ok ? entry.url : value;
    return url === seed.relayUrl ? undefined : url;
  };
  const port = orDrop(typed("port"));
  return withoutUndefinedValues<ManagedSftpSettings>({
    relayUrl: relayUrl(),
    host: typed("host"),
    port: typeof port === "string" ? Number(port) : port,
    ...folders(),
    username: typed("username"),
  });
}

/** The folders of {@link SftpSettingsText}: one, or two. */
export type SftpFoldersText = Pick<SftpSettingsText, "path" | "outboundPath">;

/**
 * What the folder fields hold after a press of the switch between one folder
 * and separate ones: `setAside`, the folders the last press took away, where
 * there are any. The first press over a stored pair leaves the one folder
 * blank, since both of the pair hold the files of earlier runs; one over a
 * stored folder keeps it as the folder the partner writes to. With nothing set
 * aside, a press to separate folders over a stored pair shows that pair.
 */
export function sftpFoldersSwitched(
  shown: SftpFoldersText,
  seed: SftpFoldersText,
  setAside: SftpFoldersText | undefined,
): SftpFoldersText {
  const toSeparate = shown.outboundPath === undefined;
  if (setAside !== undefined) {
    const { path, outboundPath } = setAside;
    if (toSeparate === (outboundPath !== undefined))
      return { path, outboundPath };
  }
  if (toSeparate && seed.outboundPath !== undefined)
    return { path: seed.path, outboundPath: seed.outboundPath };
  return toSeparate
    ? { path: shown.path, outboundPath: "" }
    : {
        path: seed.outboundPath === undefined ? seed.path : "",
        outboundPath: undefined,
      };
}

/** Whether the one folder typed in `text` is either of the separate ones
 * `stored` holds, whose files stop a run in one folder. */
export function isFolderOfPair(
  text: SftpFoldersText,
  stored: SftpFoldersText,
): boolean {
  const path = text.path.trim();
  return (
    path !== "" &&
    text.outboundPath === undefined &&
    stored.outboundPath !== undefined &&
    [stored.path, stored.outboundPath].some((folder) =>
      pathsResolveToSameDir(folder, path),
    )
  );
}

/** What a save of `text` changes the folders `stored` holds to: separate ones,
 * or one. Undefined where it changes neither to the other. */
export function sftpFoldersChange(
  text: SftpSettingsText,
  seed: SftpSettingsText,
  stored: SftpSettingsText,
): "separate" | "one" | undefined {
  const { outboundPath } = sftpSettingsEdits(text, seed, stored);
  if (outboundPath === undefined) return undefined;
  const separate = outboundPath !== null;
  if (separate === hasSeparateFolders(stored)) return undefined;
  return separate ? "separate" : "one";
}

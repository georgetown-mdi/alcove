/**
 * The paths a scheduled container run of a configuration mounts, and the log
 * it appends to: shared by the console's recurring-run
 * hand-off and the managed exchange's command-line export, which the
 * browser composes, so this module imports nothing from Node.
 */

import {
  CREDENTIAL_FILE_FIELDS,
  FILEDROP_FOLDER_FIELDS,
  HANDOFF_CREDENTIAL_PATH_PLACEHOLDER,
  HANDOFF_PASSPHRASE_PATH_PLACEHOLDER,
  credentialFileReference,
} from "./connectionPathFields.ts";

import { CONSOLE_MOUNT_POINTS } from "./containerMountPoints.ts";

import type { ExchangeSpec } from "@alcove/core/config/exchangeSpec";

import type {
  CredentialFileField,
  SftpServer,
} from "./connectionPathFields.ts";

/** A path the scheduled container run mounts, as the container reads it. */
export interface HandoffBindPath {
  path: string;
  /** Whether the run only reads it: a credential or signing identity file. */
  readOnly: boolean;
}

/** The log a scheduled run appends to in the folder it runs in, so an
 * unattended failure leaves its cause on disk. */
export const HANDOFF_LOG_FILE_NAME = "exchange.log";

/**
 * The placeholder the signing identity file is shown as in the exchange
 * config's `signing.identity_file`.
 *
 * The identity is a real file on the operator's host, but the console loads
 * it by the CONTAINER's path, which their host does not have -- whether that
 * is the mounted data root's default or the secrets-mount file the operator
 * chose, since the console resolves either to a container path. The template
 * names the file rather than the location, and the panel says which file to
 * point it at.
 */
export const HANDOFF_SIGNING_IDENTITY_PLACEHOLDER =
  "/path/to/your/signing-identity.json";

/** The placeholder for the shared folder on the scheduling machine, which a
 * Docker line mounts at its fixed mount point. */
export const HANDOFF_SHARED_DIRECTORY_PLACEHOLDER =
  "/path/to/your/shared-directory";

/** The placeholder for the inbound (peer-written) folder of a pair on the
 * scheduling machine. */
export const HANDOFF_INBOUND_DIRECTORY_PLACEHOLDER =
  "/path/to/your/inbound-directory";

/** The placeholder for the outbound (self-written) folder of a pair on the
 * scheduling machine. */
export const HANDOFF_OUTBOUND_DIRECTORY_PLACEHOLDER =
  "/path/to/your/outbound-directory";

/** The host paths a hand-off names as placeholders, which the operator
 * replaces with paths on the scheduling machine. */
export const HANDOFF_PATH_PLACEHOLDERS: ReadonlyArray<string> = [
  HANDOFF_SIGNING_IDENTITY_PLACEHOLDER,
  HANDOFF_CREDENTIAL_PATH_PLACEHOLDER.slice(1),
  HANDOFF_PASSPHRASE_PATH_PLACEHOLDER.slice(1),
  HANDOFF_SHARED_DIRECTORY_PLACEHOLDER,
  HANDOFF_INBOUND_DIRECTORY_PLACEHOLDER,
  HANDOFF_OUTBOUND_DIRECTORY_PLACEHOLDER,
];

/**
 * Where on the scheduling machine the bind path `path` of `bindPaths` is
 * mounted from: the shared folder's placeholder for a fixed mount point, named
 * for the direction where `bindPaths` holds a pair, and `path` itself for any
 * other.
 */
export function bindPathHostSource(
  path: string,
  bindPaths: ReadonlyArray<HandoffBindPath>,
): string {
  const { sharedFolder, outboundSharedFolder } = CONSOLE_MOUNT_POINTS;
  if (path === outboundSharedFolder)
    return HANDOFF_OUTBOUND_DIRECTORY_PLACEHOLDER;
  if (path !== sharedFolder) return path;
  return bindPaths.some((bound) => bound.path === outboundSharedFolder)
    ? HANDOFF_INBOUND_DIRECTORY_PLACEHOLDER
    : HANDOFF_SHARED_DIRECTORY_PLACEHOLDER;
}

/** A shared folder placeholder as a Windows line names it. */
function windowsPlaceholder(placeholder: string): string {
  return `C:${placeholder.replaceAll("/", "\\")}`;
}

/** The shared folder placeholders a Windows line names, which the operator
 * replaces with paths on the scheduling machine. */
export const WINDOWS_SHARED_FOLDER_PLACEHOLDERS: ReadonlyArray<string> = [
  HANDOFF_SHARED_DIRECTORY_PLACEHOLDER,
  HANDOFF_INBOUND_DIRECTORY_PLACEHOLDER,
  HANDOFF_OUTBOUND_DIRECTORY_PLACEHOLDER,
].map(windowsPlaceholder);

/**
 * {@link bindPathHostSource} on a Windows scheduling machine: the placeholder
 * for a shared folder at a fixed mount point, and undefined for any other
 * path, since a Windows path cannot be the same path inside the container.
 */
export function windowsBindPathHostSource(
  path: string,
  bindPaths: ReadonlyArray<HandoffBindPath>,
): string | undefined {
  const source = bindPathHostSource(path, bindPaths);
  return source === path ? undefined : windowsPlaceholder(source);
}

/**
 * The absolute paths `handoffSpec` names outside the folder the run starts in
 * (`JobHandoff.bindPaths` in `@alcove/console-job-api/jobHandoff`): each sftp
 * credential `@path`, each filedrop folder, and the signing identity.
 */
export function bindPathsIn(handoffSpec: ExchangeSpec): Array<HandoffBindPath> {
  const { connection, signing } = handoffSpec;
  const folders =
    connection.channel === "filedrop"
      ? FILEDROP_FOLDER_FIELDS.map((field) => connection[field])
      : [];
  return uniqueAbsoluteBindPaths([
    ...(connection.channel === "sftp"
      ? credentialBindPaths(connection.server)
      : []),
    ...folders.map((path) => ({ path, readOnly: false })),
    { path: signing?.identityFile, readOnly: true },
  ]);
}

/** The files a server's credential `@path` references name, read-only. */
export function credentialBindPaths(
  server: Pick<SftpServer, CredentialFileField>,
): Array<{ path: string; readOnly: boolean }> {
  return CREDENTIAL_FILE_FIELDS.flatMap((field) => {
    const path = credentialFileReference(server[field]);
    return path !== undefined ? [{ path, readOnly: true }] : [];
  });
}

/** The stated absolute paths, each once, read-write where any use writes it. */
export function uniqueAbsoluteBindPaths(
  candidates: ReadonlyArray<{ path: string | undefined; readOnly: boolean }>,
): Array<HandoffBindPath> {
  const byPath = new Map<string, boolean>();
  for (const { path, readOnly } of candidates) {
    if (path === undefined || !path.startsWith("/")) continue;
    byPath.set(path, (byPath.get(path) ?? true) && readOnly);
  }
  return [...byPath].map(([path, readOnly]) => ({ path, readOnly }));
}

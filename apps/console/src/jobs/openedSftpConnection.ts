/**
 * The change of an opened configuration's SFTP connection: the edit of
 * `connection.server` a settings save writes, and the files its pasted
 * credentials are kept in. Contract:
 * docs/spec/SERVER_JOB_CONFIGURATION.md, "Changing the SFTP connection".
 */

import { CREDENTIAL_FILE_FIELDS } from "@alcove/printed-run-commands/connectionPathFields";

import { credentialReferencePath } from "./consoleOwnedFiles";
import { mountedInPlaceConfiguration } from "./configLoad";
import { validateSuppliedCredential } from "./sftpServer";

import type { ExchangeSpec } from "@alcove/core/config/exchangeSpec";
import type { LoadedConfigurationResponse } from "./configLoad";
import type { OpenedSftpServerChange } from "@alcove/console-job-api/sftpConnection";
import type { OwnServerSettings } from "./ownSettingsEdit";
import type { SavedSftpConnection } from "@alcove/console-job-api/disclosedConfiguration";

/** Where a change's credentials are looked for and kept. */
export type CredentialPlaces = Parameters<typeof validateSuppliedCredential>[2];

/** The edit a change makes, what its credentials warn of, and the files its
 * pasted ones were written to. */
export interface OpenedServerEdit {
  server: OwnServerSettings;
  warnings: Array<string>;
  materializedPaths: Array<string>;
}

type SftpServer = Extract<
  ExchangeSpec["connection"],
  { channel: "sftp" }
>["server"];

/**
 * The edit of `stated`, the file's `connection.server`, that makes `change`.
 * A credential given replaces the file's primary one, whichever method it
 * signs in with, and the key passphrase; each is checked as one supplied for a
 * run is, and written as an `@path`. A setting to remove that the file does not
 * state is left out.
 *
 * @throws {JobApiConfigError} for a credential that cannot be used, naming the
 *   setting and never a value or a path, with no pasted file left behind.
 */
export function openedServerEdit(
  stated: SftpServer,
  { credential, privateKeyPassphrase, ...connection }: OpenedSftpServerChange,
  places: CredentialPlaces,
): OpenedServerEdit {
  const server: OwnServerSettings = { ...connection };
  const warnings: Array<string> = [];
  const materializedPaths: Array<string> = [];
  // The passphrase is a file reference, so it is checked before a pasted
  // credential is written to a file.
  if (privateKeyPassphrase !== undefined) {
    const checked = validateSuppliedCredential(
      "privateKeyPassphrase",
      { kind: "ref", ref: privateKeyPassphrase },
      places,
    );
    server.privateKeyPassphrase = checked.reference;
    warnings.push(...checked.warnings);
  }
  if (credential !== undefined) {
    const { credType, ...source } = credential;
    const [field, replaced] =
      credType === "password"
        ? (["password", "privateKey"] as const)
        : (["privateKey", "password"] as const);
    const checked = validateSuppliedCredential(field, source, places);
    server[field] = checked.reference;
    server[replaced] = null;
    server.privateKeyPassphrase ??= null;
    warnings.push(...checked.warnings);
    if (checked.materializedPath !== undefined)
      materializedPaths.push(checked.materializedPath);
  }
  return {
    server: Object.fromEntries(
      Object.entries(server).filter(
        ([name, value]) =>
          value !== null || stated[name as keyof SftpServer] !== undefined,
      ),
    ),
    warnings,
    materializedPaths,
  };
}

/**
 * The files the console wrote pasted credentials of a changed connection to,
 * each kept while `alcove.yaml` names it.
 */
export class OpenedPastedCredentials {
  private readonly paths = new Set<string>();

  /** Hold `written`, then remove from the held files, and return, each one the
   * `alcove.yaml` in `dataRoot` does not name: none where that file is no sftp
   * configuration the console can read. */
  releasedBy(dataRoot: string, written: ReadonlyArray<string>): Array<string> {
    for (const filePath of written) this.paths.add(filePath);
    if (this.paths.size === 0) return [];
    const mounted = mountedInPlaceConfiguration(dataRoot, "sftp");
    if (mounted === undefined) return [];
    const named = CREDENTIAL_FILE_FIELDS.map((field) =>
      credentialReferencePath(mounted.serverCredentials[field], dataRoot),
    );
    const released = [...this.paths].filter(
      (filePath) =>
        !named.includes(credentialReferencePath(`@${filePath}`, dataRoot)),
    );
    for (const filePath of released) this.paths.delete(filePath);
    return released;
  }
}

/** The connection a save that changed it answers with, off the reopened
 * file's own `response`; undefined where that is no sftp file. */
export function savedSftpConnection(
  response: LoadedConfigurationResponse,
): SavedSftpConnection | undefined {
  const server = response.document?.server;
  if (server === undefined) return undefined;
  const {
    warnings,
    inlineCredentials,
    consoleOwnedCredentials,
    unreadableCredentials,
    suppliedCredentials,
  } = response;
  return {
    server,
    warnings,
    ...(inlineCredentials !== undefined ? { inlineCredentials } : {}),
    ...(consoleOwnedCredentials !== undefined
      ? { consoleOwnedCredentials }
      : {}),
    ...(unreadableCredentials !== undefined ? { unreadableCredentials } : {}),
    ...(suppliedCredentials !== undefined ? { suppliedCredentials } : {}),
  };
}

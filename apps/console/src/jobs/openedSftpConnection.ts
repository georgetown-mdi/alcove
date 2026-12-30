/**
 * The change of an opened configuration's SFTP connection: the edit of
 * `connection.server` a settings save writes. Contract:
 * docs/spec/SERVER_JOB_CONFIGURATION.md, "Changing the SFTP connection".
 */

import {
  CREDENTIAL_FILE_FIELD_SPELLINGS,
  credentialFileReference,
} from "@alcove/printed-run-commands/connectionPathFields";
import { unusablePathForm } from "@alcove/cli-contract/config-paths";

import { JobApiConfigError } from "./gate";
import { removeSftpCredentialFile } from "./sftpScratch";
import { validateSuppliedCredential } from "./sftpServer";

import type {
  FieldCredential,
  OpenedSftpServerChange,
} from "@alcove/console-job-api/sftpConnection";
import type { CredentialFileField } from "@alcove/printed-run-commands/connectionPathFields";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { LoadedConfigurationResponse } from "./configLoad";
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

/** Refuse a typed reference Windows would read from the current drive's root,
 * which the edit cannot write, in words that hold no path. */
function refuseCurrentDrivePath(
  field: CredentialFileField,
  typed: string,
): void {
  const reference = credentialFileReference(typed);
  if (reference !== undefined && unusablePathForm(reference) === "rootRelative")
    throw new JobApiConfigError(
      `${CREDENTIAL_FILE_FIELD_SPELLINGS[field].yamlPath} must reference a ` +
        "path that starts with a drive letter or \\\\server\\share after the @",
    );
}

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
  const write = (field: CredentialFileField, source: FieldCredential): void => {
    if (source.kind === "ref") refuseCurrentDrivePath(field, source.ref);
    const checked = validateSuppliedCredential(field, source, places);
    server[field] = checked.reference;
    warnings.push(...checked.warnings);
    if (checked.materializedPath !== undefined)
      materializedPaths.push(checked.materializedPath);
  };
  try {
    if (privateKeyPassphrase !== undefined)
      write("privateKeyPassphrase", privateKeyPassphrase);
    if (credential !== undefined) {
      const { credType, ...source } = credential;
      const [field, replaced] =
        credType === "password"
          ? (["password", "privateKey"] as const)
          : (["privateKey", "password"] as const);
      write(field, source);
      server[replaced] = null;
      server.privateKeyPassphrase ??= null;
    }
  } catch (error) {
    materializedPaths.forEach(removeSftpCredentialFile);
    throw error;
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

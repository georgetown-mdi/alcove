import fs from "node:fs";

import {
  CREDENTIAL_FILE_FIELDS,
  credentialFileReference,
} from "@alcove/printed-run-commands/connectionPathFields";
import { resolveWrittenPath } from "@alcove/cli-contract/config-paths";

import type { CredentialFileField } from "@alcove/printed-run-commands/connectionPathFields";
import type { ExchangeSpec } from "@alcove/core/config/exchangeSpec";
import type { JobSftpServerEntry } from "@alcove/console-job-api/sftpConnection";

/**
 * The files holding a secret that the console's current connection and opened
 * configuration point at, as realpaths: the SFTP password, private key and
 * passphrase files, the configuration's signing identity file, and
 * `signingFolderIdentityPath`, the console's own outside its folder. The input
 * listing leaves these out, so a credential kept in the folder is never offered
 * as a file to profile.
 *
 * A credential `@path` that is relative is taken against `dataRoot`, the folder
 * the configuration sits in, joined to it as the CLI joins it and resolved by
 * the system, so each is the file the CLI opens. A reference that names no
 * file, or is an inline value rather than a path, adds nothing.
 */
export function referencedCredentialPaths(
  dataRoot: string,
  authoredServer: JobSftpServerEntry | undefined,
  openedDocument: ExchangeSpec | undefined,
  signingFolderIdentityPath?: string,
): Set<string> {
  const references: Array<string> = [];
  if (signingFolderIdentityPath !== undefined)
    references.push(signingFolderIdentityPath);
  const addCredentials = (
    server: Pick<JobSftpServerEntry, CredentialFileField>,
  ): void => {
    for (const field of CREDENTIAL_FILE_FIELDS) {
      const reference = credentialFileReference(server[field]);
      if (reference !== undefined) references.push(reference);
    }
  };
  if (authoredServer !== undefined) addCredentials(authoredServer);
  if (openedDocument !== undefined) {
    const { connection, signing } = openedDocument;
    if (connection.channel === "sftp") addCredentials(connection.server);
    if (signing?.identityFile !== undefined)
      references.push(signing.identityFile);
  }
  const realpaths = new Set<string>();
  for (const reference of references) {
    if (reference === "") continue;
    try {
      realpaths.add(
        fs.realpathSync.native(resolveWrittenPath(dataRoot, reference)),
      );
    } catch {
      continue;
    }
  }
  return realpaths;
}

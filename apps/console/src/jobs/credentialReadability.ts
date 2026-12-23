import fs from "node:fs";

import { CREDENTIAL_FILE_FIELDS } from "@alcove/printed-run-commands/connectionPathFields";

import { credentialReferencePath } from "./consoleOwnedFiles";

import type { CredentialFileField } from "@alcove/printed-run-commands/connectionPathFields";

/**
 * Whether the file at `filePath` is one the CLI child can read a credential
 * from: a regular file it can open, holding at least one byte. The descriptor
 * is opened without blocking, so a FIFO at the name cannot wedge the server,
 * and nothing is read from it.
 */
function credentialFileReadable(filePath: string): boolean {
  let fd: number;
  try {
    fd = fs.openSync(filePath, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  } catch {
    return false;
  }
  try {
    const stat = fs.fstatSync(fd);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * The credential fields among `credentials` whose `@path` reference the run
 * cannot read, the reference resolved from `referenceBase`, the folder holding
 * the configuration file the run reads. A value written inline is the
 * credential itself and is never among them.
 */
export function unreadableCredentialFields(
  credentials: Partial<Record<CredentialFileField, string>>,
  referenceBase: string,
): Array<CredentialFileField> {
  return CREDENTIAL_FILE_FIELDS.filter((field) => {
    const filePath = credentialReferencePath(credentials[field], referenceBase);
    return filePath !== undefined && !credentialFileReadable(filePath);
  });
}

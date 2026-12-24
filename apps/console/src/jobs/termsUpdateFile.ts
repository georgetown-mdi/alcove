/**
 * The terms update file the operator chooses in the working folder for
 * `alcove terms apply`, whose text the console reads once, inside the folder,
 * for the preview to check. Contract: docs/spec/SERVER_JOB_CONFIGURATION.md,
 * "Previewing a pasted terms update".
 */

import { MAX_TERMS_UPDATE_TEXT_LENGTH } from "@alcove/console-job-api/termsUpdate";

import { readWorkingFolderFileChoice } from "./workingFolderFileChoice";

import type { TermsUpdateFileStatus } from "@alcove/console-job-api/termsUpdate";

/**
 * The text of the file `name` the operator chose in `dataRoot`
 * ({@link readWorkingFolderFileChoice}), under
 * {@link MAX_TERMS_UPDATE_TEXT_LENGTH} bytes, the bound a pasted update is
 * taken under.
 */
export function readTermsUpdateFile(
  dataRoot: string,
  name: string,
): { kind: "text"; update: string } | { kind: TermsUpdateFileStatus } {
  const read = readWorkingFolderFileChoice(
    dataRoot,
    name,
    MAX_TERMS_UPDATE_TEXT_LENGTH,
  );
  return read.kind === "text" ? { kind: "text", update: read.contents } : read;
}

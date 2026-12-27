// The line `alcove terms update --json` prints on stdout, and the name of the
// file `alcove terms update` saves an update to. Contract:
// docs/spec/CLI_STDOUT_LINES.md#the-terms-update-line.

/** The `version` of the line `alcove terms update --json` prints. */
export const TERMS_UPDATE_OUTPUT_VERSION = 1;

/**
 * The name of the file `alcove terms update` saves a terms update to, in the
 * folder holding the configuration: `terms-update-` and the UTC time it was
 * made, to the second.
 */
export const TERMS_UPDATE_FILE_NAME_PATTERN =
  /^terms-update-\d{8}T\d{6}Z\.txt$/;

/**
 * The object `alcove terms update --json` prints as one JSON line: the `update`
 * the command made, and `updateFile`, the name of the file it saved the
 * update to in the folder holding the configuration, absent where it saved
 * none.
 */
export interface TermsUpdateOutput {
  version: typeof TERMS_UPDATE_OUTPUT_VERSION;
  update: string;
  updateFile?: string;
}

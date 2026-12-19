// The line `alcove check --json` prints on stdout. Contract:
// docs/spec/CLI_EVENTS.md#the-configuration-check-line.

/** The `version` of the line `alcove check --json` prints. */
export const CHECK_OUTPUT_VERSION = 1;

/**
 * What a problem's remedy asks of the operator: change a setting of the
 * configuration (`changeSetting`), run a command (`runCommand`), ask the
 * partner (`askPartner`), mount a folder where this process can reach it
 * (`mountFolder`), or give the user this process runs as access to a file or
 * folder (`grantAccess`).
 */
export const CHECK_REMEDY_KINDS = [
  "changeSetting",
  "runCommand",
  "askPartner",
  "mountFolder",
  "grantAccess",
] as const;

/** One of {@link CHECK_REMEDY_KINDS}. */
export type CheckRemedyKind = (typeof CHECK_REMEDY_KINDS)[number];

/**
 * A problem's remedy, one of {@link CHECK_REMEDY_KINDS} with its parameters:
 * the `setting` to change, as the configuration file spells it; the `command`
 * to run, as its words, the first `alcove`; the `setting` whose value came from
 * the partner; the `folder` to mount, as an absolute path; or the `path` of the
 * file or folder to give this process access to.
 */
export type CheckRemedy =
  | { kind: "changeSetting"; setting: string }
  | { kind: "runCommand"; command: string[] }
  | { kind: "askPartner"; setting: string }
  | { kind: "mountFolder"; folder: string }
  | { kind: "grantAccess"; path: string };

/**
 * Why a setting cannot be used as written: nothing is at the file it names
 * (`fileMissing`), something other than a file is (`notAFile`), or this
 * process cannot read it (`fileUnreadable`); nothing is at the folder it
 * names (`folderMissing`), something other than a folder is (`notAFolder`),
 * or this process could not read and write in it (`folderUnreachable`).
 */
export const CHECK_CAUSE_KINDS = [
  "fileMissing",
  "notAFile",
  "fileUnreadable",
  "folderMissing",
  "notAFolder",
  "folderUnreachable",
] as const;

/** One of {@link CHECK_CAUSE_KINDS}. */
export type CheckCauseKind = (typeof CHECK_CAUSE_KINDS)[number];

/**
 * A problem's cause, one of {@link CHECK_CAUSE_KINDS} with the absolute `path`
 * of the file or folder this process checked.
 */
export interface CheckCause {
  kind: CheckCauseKind;
  path: string;
}

/**
 * One problem the check found: the `setting` it is in, as the configuration
 * file spells it, its `cause`, and its `remedy`.
 */
export interface CheckProblem {
  setting: string;
  cause: CheckCause;
  remedy: CheckRemedy;
}

/** The object `alcove check --json` prints as one JSON line. */
export interface CheckOutput {
  version: typeof CHECK_OUTPUT_VERSION;
  problems: CheckProblem[];
}

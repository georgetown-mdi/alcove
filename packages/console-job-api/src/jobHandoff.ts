import type { HandoffBindPath } from "@alcove/printed-run-commands/handoffBindPaths";

/**
 * The recurring-run hand-off: a portable, secret-free template for running a
 * console exchange as a scheduled `alcove` command. Machine-independent
 * settings are filled in; machine-specific paths are placeholders, and the
 * shared folders are named at the fixed mount points (`CONSOLE_MOUNT_POINTS`
 * in `@alcove/printed-run-commands/containerMountPoints`). It never contains a
 * secret, or any other path of the console's but those in
 * {@link JobHandoffTemplate}'s `localArgv`
 * (`apps/console/src/jobs/handoff.ts`). Contract:
 * docs/spec/SERVER_JOB_HANDOFF.md, "The recurring-run hand-off".
 */
export interface JobHandoff {
  /** `exchange` (over a config and key file) or `zeroSetup` (the positional command). */
  mode: "exchange" | "zeroSetup";
  /** The channel the run used. */
  channel: "sftp" | "filedrop" | "webrtc";
  /**
   * Whether the run used the `.alcove.key` beside the working folder's
   * `alcove.yaml`, which it rotated in place and the operator must copy. False
   * for zero-setup, and where that file names a `key_store`.
   */
  usedKeyFile: boolean;
  /** Whether the SFTP credential was pasted rather than a file the operator owns. */
  credentialPasted: boolean;
  /**
   * Where the console keeps the pasted credential `alcove.yaml` names. Absent
   * where it does not keep it.
   */
  credentialKept?: HandoffKeptCredential;
  /**
   * Whether the run signed under a long-lived identity (`certificate` mode).
   * The scheduled run must load the same key file: a fresh `alcove signing
   * fingerprint` creates a key the partner's pin rejects.
   */
  usedSigningIdentity: boolean;
  /**
   * The absolute paths outside the exchange folder the template names, which
   * the published image reads only when a file or folder is mounted at each.
   */
  bindPaths: Array<HandoffBindPath>;
  /** The template itself. */
  template: JobHandoffTemplate;
}

/**
 * A kept credential's file: `account`, where an installed Alcove run by the
 * same account on the same computer reads it; `mount`, on a mount of the
 * console container's own, where a container with the same volume at the same
 * path reads it.
 */
export type HandoffKeptCredential = "account" | "mount";

/**
 * An exchange's `alcove exchange` argv, run on the working folder's own
 * `alcove.yaml` and `.alcove.key`, which hold the exchange's configuration as
 * the CLI left it; or the zero-setup command's argv.
 */
export type JobHandoffTemplate =
  | { kind: "workingFolder"; argv: Array<string> }
  | {
      kind: "command";
      argv: Array<string>;
      /**
       * The same command with this computer's own paths, from a console the
       * native launcher started: the shared folders, and each SFTP credential
       * file that outlasts the console. A pasted credential's file that does
       * not is its placeholder.
       */
      localArgv?: Array<string>;
    };

import type { HandoffBindPath } from "@alcove/printed-run-commands/handoffBindPaths";

/**
 * The recurring-run hand-off: a portable, secret-free template for running a
 * console exchange as a scheduled `alcove` command. Machine-independent
 * settings are filled in; machine-specific paths are placeholders, and the
 * shared folders are named at the fixed mount points (`CONSOLE_MOUNT_POINTS`
 * in `@alcove/printed-run-commands/containerMountPoints`). It never contains a
 * secret or any other container-internal path
 * (`apps/console/src/jobs/handoff.ts`). Contract:
 * docs/spec/SERVER_JOB_HANDOFF.md, "The recurring-run hand-off".
 */
export interface JobHandoff {
  /** `exchange` (config and key file) or `zeroSetup` (the positional command). */
  mode: "exchange" | "zeroSetup";
  /** The channel the run used. */
  channel: "sftp" | "filedrop" | "webrtc";
  /** Whether the run wrote a `.alcove.key` the operator must copy; false for zero-setup. */
  usedKeyFile: boolean;
  /**
   * Whether the run used the `.alcove.key` beside the working folder's
   * `alcove.yaml` -- an opened configuration's, or the one a webrtc run wrote
   * there -- which the run rotated in place. False for zero-setup.
   */
  keyFileBesideConfiguration: boolean;
  /** Whether the SFTP credential was pasted rather than a file the operator owns. */
  credentialPasted: boolean;
  /**
   * Where the console keeps the pasted credential `alcove.yaml` names. Absent
   * where it does not keep it.
   */
  credentialKept?: HandoffKeptCredential;
  /**
   * Whether the run signed under a long-lived identity (`certificate` mode).
   * The scheduled run must load the same key file: a fresh `alcove identity
   * fingerprint` creates a key the partner's pin rejects.
   */
  usedSigningIdentity: boolean;
  /**
   * The settings a `certificate`-mode signing block lacks and the CLI refuses
   * to run without, as the file spells them. Absent when there are none.
   */
  signingSettingsToSet?: Array<HandoffSigningSetting>;
  /**
   * The absolute paths outside the exchange folder the template names, which
   * the published image reads only when a file or folder is mounted at each.
   */
  bindPaths: Array<HandoffBindPath>;
  /** The template itself. */
  template: JobHandoffTemplate;
  /**
   * Where the launcher that started the console is, for a `workingFolder`
   * template's lines that run it again on the console's own machine. Absent on
   * any other template, and on a console started by hand. Contract:
   * docs/spec/SERVER_JOB_HANDOFF.md, "Running it on the console's machine".
   */
  launcher?: HandoffLauncher;
}

/**
 * The launcher that started the console and each folder it was started with,
 * as paths on the console's machine, written for the platform the launcher
 * runs on. `rendezvousOutboundDir`, `networkShare` and `volumeName` are the
 * Windows launcher's: a second shared folder, whether a shared folder is on a
 * network share, and the name of the volume the launcher made for it.
 */
export interface HandoffLauncher {
  platform: "posix" | "windows";
  launcherPath: string;
  dataRoot: string;
  inputDir?: string;
  rendezvousDir?: string;
  rendezvousOutboundDir?: string;
  networkShare: boolean;
  volumeName?: string;
}

/**
 * A kept credential's file: `account`, where an installed Alcove run by the
 * same account on the same computer reads it; `mount`, on a mount of the
 * console container's own, where a container with the same volume at the same
 * path reads it.
 */
export type HandoffKeptCredential = "account" | "mount";

/** A setting a `certificate`-mode signing block requires, as the file spells it. */
export type HandoffSigningSetting =
  "linkage_terms.identity" | "signing.identity_file";

/**
 * The exchange mode's `alcove.yaml` with the `alcove exchange` argv that
 * loads it; for a webrtc run, the `alcove exchange` argv alone, run on the
 * working folder's own `alcove.yaml` and `.alcove.key`, which hold the
 * exchange's configuration as the CLI left it; or the zero-setup command's
 * argv.
 */
export type JobHandoffTemplate =
  | { kind: "config"; yaml: string; argv: Array<string> }
  | { kind: "workingFolder"; argv: Array<string> }
  | { kind: "command"; argv: Array<string> };

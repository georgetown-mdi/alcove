import type { HandoffBindPath } from "./handoffBindPaths";

/**
 * The recurring-run hand-off: a portable, secret-free template for running a
 * console exchange as a scheduled `alcove` command. Machine-independent
 * settings are filled in; machine-specific paths are placeholders, or an
 * unconverted opened configuration's own paths. It never contains a secret or
 * a container-internal path (`@jobs/handoff`). Contract:
 * docs/spec/SERVER_JOB_API.md, "The recurring-run hand-off".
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
   * Whether the run signed under a long-lived identity (`certificate` mode).
   * The scheduled run must load the same key file: a fresh `alcove
   * fingerprint` creates a key the partner's pin rejects.
   */
  usedSigningIdentity: boolean;
  /**
   * The settings a `certificate`-mode signing block lacks and the CLI refuses
   * to run without, as the file spells them. Absent when there are none.
   */
  signingSettingsToSet?: Array<HandoffSigningSetting>;
  /** Which paths the template states as the opened configuration read them. */
  pathsAsRead: HandoffPathsAsRead;
  /**
   * The absolute paths outside the exchange folder the template names, which
   * the published image reads only when each is mounted at the same path.
   */
  bindPaths: Array<HandoffBindPath>;
  /** The template itself. */
  template: JobHandoffTemplate;
  /**
   * The commands running a `workingFolder` template on the console's own
   * machine over the folders the console mounts. Absent on any other
   * template.
   */
  sameMachine?: HandoffSameMachineLines;
}

/**
 * The commands that run the working folder's files on the console's own
 * machine: the published image with each folder the console mounts mounted at
 * the same path inside the container, each named on the host by the path its
 * launcher passed or by a placeholder. Composed by the server, which alone
 * holds those paths. Contract: docs/spec/SERVER_JOB_API.md, "Running it on
 * the console's machine".
 */
export interface HandoffSameMachineLines {
  /** The lines for Linux and macOS; absent where the launcher's host paths
   * are Windows paths. */
  posix?: {
    runCommand: string;
    cronLine: string;
    podmanRunCommand: string;
    podmanCronLine: string;
  };
  /** The lines for Windows, in PowerShell; absent where the launcher's host
   * paths are POSIX paths. */
  windows?: {
    runCommand: string;
    taskSchedulerLine: string;
  };
  /** Each placeholder the lines name for a folder the launcher passed no
   * host path or volume for. */
  placeholders: Array<string>;
  /** Each named volume the lines mount, as the console mounts it. */
  volumes: Array<string>;
  /** Whether the run reads its input from an input folder rather than from
   * the working folder. */
  inputFolder: boolean;
  /** Present where the run's SFTP credential is in no folder the lines
   * mount: pasted into the console, or a file outside every mount. */
  credential?: HandoffSameMachineCredential;
}

/** Where a scheduled run on the console's machine needs its SFTP credential
 * that the console's own run read from outside every mount. */
export interface HandoffSameMachineCredential {
  /** Each `alcove.yaml` setting naming a credential file the lines do not
   * mount, as the file spells it. */
  settings: Array<string>;
  /** The secrets folder's path inside the container, where the console
   * mounts one. */
  secretsFolder?: string;
}

/**
 * Per path kind, whether the template states the opened configuration's own
 * value rather than a placeholder.
 */
export interface HandoffPathsAsRead {
  /** False on filedrop, and when any credential field is a placeholder. */
  credential: boolean;
  /** The shared folder, or both folders of a split pair. False on sftp. */
  sharedDirectory: boolean;
  /** The `signing` block's identity file. */
  signing: boolean;
}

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

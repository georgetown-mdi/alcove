/**
 * The container paths every command Alcove shows mounts a folder at, and an
 * operator's `alcove.yaml` names, so a configuration written with one command
 * runs with the next (docs/CONSOLE.md, Running the container).
 */

/** The image's working directory, where the working folder is mounted. */
export const CONTAINER_WORK_FOLDER = "/work";

/**
 * The fixed paths of the optional folders. The console's server uses each only
 * where a directory is mounted there and its variable is unset
 * (`readJobDirectory` in `apps/console/src/jobs/jobEnv.ts`).
 */
export const CONSOLE_MOUNT_POINTS = {
  /** The input folder, mounted read-only. */
  input: "/input",
  /** The shared folder, or the inbound one of a pair. */
  sharedFolder: "/rendezvous",
  /** The outbound shared folder of a pair. */
  outboundSharedFolder: "/rendezvous-out",
} as const;

/** Where the signing key's own folder is mounted: the value the image gives
 * `ALCOVE_SIGNING_DIR`. */
export const SIGNING_FOLDER_MOUNT_POINT = "/run/signing";

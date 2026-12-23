/**
 * The container paths the console's optional folders are mounted at
 * (docs/CONSOLE.md, Running the container). The server uses each only where a
 * directory is mounted there and its variable is unset (`readJobDirectory` in
 * `apps/console/src/jobs/jobEnv.ts`), and the console's copy names them as the
 * place to mount a folder. An operator's `alcove.yaml` names the same paths.
 */
export const CONSOLE_MOUNT_POINTS = {
  /** The input folder, mounted read-only. */
  input: "/input",
  /** The shared folder, or the inbound one of a pair. */
  sharedFolder: "/rendezvous",
  /** The outbound shared folder of a pair. */
  outboundSharedFolder: "/rendezvous-out",
} as const;

import { CONTROL_OR_DIRECTION_CHARACTER } from "@alcove/printed-run-commands/dockerRunCommand";

import type {
  HandoffLauncher,
  JobHandoff,
} from "@alcove/console-job-api/jobHandoff";

/**
 * The launcher's own path on the host, which a launcher passes each time it
 * starts the console. Server-side configuration; reaches the browser only
 * inside the hand-off's `launcher`.
 */
const JOB_LAUNCHER_PATH_ENV = "JOB_LAUNCHER_PATH";

/** Each folder's path on the host, passed beside {@link JOB_LAUNCHER_PATH_ENV}
 * for each folder the launcher was started with. */
const FOLDER_ENV = {
  dataRoot: "JOB_DATA_ROOT_HOST_PATH",
  inputDir: "JOB_INPUT_DIR_HOST_PATH",
  rendezvousDir: "JOB_RENDEZVOUS_DIR_HOST_PATH",
  rendezvousOutboundDir: "JOB_RENDEZVOUS_OUTBOUND_DIR_HOST_PATH",
} as const;

/** Set to `1` by the Windows launcher when a shared folder is on a network
 * share, whose scheduled run waits on where the share password is kept. */
const JOB_LAUNCHER_NETWORK_SHARE_ENV = "JOB_LAUNCHER_NETWORK_SHARE";

/** The name the Windows launcher was started with for the network-share
 * volume it makes, which a later run with `-Exchange` looks up by that name. */
const JOB_LAUNCHER_VOLUME_NAME_ENV = "JOB_LAUNCHER_VOLUME_NAME";

/** A Windows path from a drive letter, or a network path. */
const WINDOWS_ABSOLUTE_PATH = /^(?:[A-Za-z]:\\|\\\\[^\\])/;

type LauncherPlatform = HandoffLauncher["platform"];

/** The platform an absolute host path is written for, or undefined for a
 * path a command line cannot show. */
function hostPathPlatform(path: string): LauncherPlatform | undefined {
  if (CONTROL_OR_DIRECTION_CHARACTER.test(path)) return undefined;
  if (path.startsWith("/")) return "posix";
  if (WINDOWS_ABSOLUTE_PATH.test(path)) return "windows";
  return undefined;
}

/**
 * The launcher the environment names, or undefined unless the launcher and
 * working folder are set and every folder that is set is an absolute path
 * written for the launcher's platform: a console started by hand gets none.
 * The outbound folder, the network-share flag and the volume name are the
 * Windows launcher's.
 */
export function resolveLauncher(
  env: NodeJS.ProcessEnv = process.env,
): HandoffLauncher | undefined {
  const launcherPath = env[JOB_LAUNCHER_PATH_ENV] ?? "";
  const platform = hostPathPlatform(launcherPath);
  if (platform === undefined) return undefined;
  const folders: Partial<Record<keyof typeof FOLDER_ENV, string>> = {};
  for (const [key, name] of Object.entries(FOLDER_ENV) as Array<
    [keyof typeof FOLDER_ENV, string]
  >) {
    const value = env[name] ?? "";
    if (value === "") continue;
    if (hostPathPlatform(value) !== platform) return undefined;
    folders[key] = value;
  }
  const { dataRoot, ...others } = folders;
  if (dataRoot === undefined) return undefined;
  if (platform === "posix" && others.rendezvousOutboundDir !== undefined)
    return undefined;
  const volumeName =
    platform === "windows" ? (env[JOB_LAUNCHER_VOLUME_NAME_ENV] ?? "") : "";
  if (CONTROL_OR_DIRECTION_CHARACTER.test(volumeName)) return undefined;
  return {
    platform,
    launcherPath,
    dataRoot,
    ...others,
    networkShare:
      platform === "windows" && env[JOB_LAUNCHER_NETWORK_SHARE_ENV] === "1",
    ...(volumeName === "" ? {} : { volumeName }),
  };
}

/**
 * `handoff` with the launcher added, where it runs the working folder's files
 * and a launcher started this console; otherwise `handoff` as it is.
 */
export function withLauncher(
  handoff: JobHandoff,
  env: NodeJS.ProcessEnv = process.env,
): JobHandoff {
  if (handoff.template.kind !== "workingFolder") return handoff;
  const launcher = resolveLauncher(env);
  return launcher === undefined ? handoff : { ...handoff, launcher };
}

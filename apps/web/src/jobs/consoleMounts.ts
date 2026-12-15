import path from "node:path";

import {
  BIDI_CONTROL_PATTERN,
  TEXT_CONTROL_CHAR_PATTERN,
  getLogger,
} from "@alcove/core";

import { isJobApiEnabled, readJobApiConfig } from "./gate";
import { readJobDirectory } from "./jobEnv";

import type { JobDirectory } from "./jobEnv";

const log = getLogger("job-api");

/** A folder the console mounts, named by what the console uses it for. */
export type ConsoleMountFolder =
  "working" | "input" | "shared" | "outbound" | "secrets";

/** One mount. */
export interface ConsoleMount {
  folder: ConsoleMountFolder;
  /** The absolute path inside the container the mount is at. */
  path: string;
  /** The folder's absolute path on the host, where the launcher passed one. */
  hostPath?: string;
  /** The named volume mounted at {@link path}, where the launcher passed one
   * and no host path. */
  hostVolume?: string;
}

/** The console's mounts, and where the run reads its input. */
export interface ConsoleMounts {
  /** Each mount, the working folder's first. */
  mounts: Array<ConsoleMount>;
  /** The input folder's container path, where one apart from the working
   * folder is set, whether it is a mount of its own or inside another. */
  inputPath?: string;
  /** The working folder's own container path, where a run starts, when it is
   * not the working folder's mount point: a folder within a named volume.
   * Unset where the two are the same. */
  workdir?: string;
}

/** Why a path cannot be named in a `--mount` option the hand-off shows. */
type MountPathProblem = "notAbsolute" | "control" | "comma" | "quote";

/** Why a volume variable's value cannot be used. */
type VolumeProblem = "notVolume" | "notFolder";

/** Why a folder's host path or volume cannot be mounted where it names. */
type MountProblem = MountPathProblem | VolumeProblem | "conflict";

/** The line and paragraph separators and the implicit direction marks
 * (LRM, RLM, ALM), which the shared control and bidirectional classes leave
 * out. */
const SEPARATOR_OR_DIRECTION_MARK = /[\u2028\u2029\u200e\u200f\u061c]/u;

/** Whether `value` holds a control character, a line or paragraph separator,
 * or a text-direction character. */
function holdsControlOrDirectionCharacter(value: string): boolean {
  return (
    TEXT_CONTROL_CHAR_PATTERN.test(value) ||
    BIDI_CONTROL_PATTERN.test(value) ||
    SEPARATOR_OR_DIRECTION_MARK.test(value)
  );
}

/** A Windows drive path, `C:\...` or `C:/...`. */
const WINDOWS_DRIVE_PATH = /^[A-Za-z]:[\\/]/;

/** The name pattern Docker states for a named volume. */
const VOLUME_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

/** Whether `hostPath` is a Windows drive path rather than a POSIX one. */
export function isWindowsHostPath(hostPath: string): boolean {
  return WINDOWS_DRIVE_PATH.test(hostPath);
}

/**
 * Why `mountPath` cannot be the source or target of a `--mount` option: it
 * must be absolute (a POSIX path, or a Windows drive path where
 * `windowsAllowed`), and hold no control or text-direction character, which a
 * scheduled command cannot hold, and no `,` or `"`, which `--mount` reads as
 * CSV. Undefined when it can.
 */
function mountPathProblem(
  mountPath: string,
  windowsAllowed: boolean,
): MountPathProblem | undefined {
  if (!(
    mountPath.startsWith("/") ||
    (windowsAllowed && isWindowsHostPath(mountPath))
  ))
    return "notAbsolute";
  if (holdsControlOrDirectionCharacter(mountPath)) return "control";
  if (mountPath.includes(",")) return "comma";
  if (mountPath.includes('"')) return "quote";
  return undefined;
}

/**
 * A volume variable's value read against the folder's container path: a
 * volume name, mounted at the folder, or a volume name followed by `/` and
 * the folder's path within the volume, mounted where that path ends the
 * folder's container path. The problem where neither holds.
 */
function readHostVolume(
  value: string,
  folderPath: string | undefined,
): { volume: string; mountPath: string } | VolumeProblem {
  const separator = value.indexOf("/");
  const volume = separator === -1 ? value : value.slice(0, separator);
  const within = separator === -1 ? "" : value.slice(separator + 1);
  if (!VOLUME_NAME.test(volume)) return "notVolume";
  if (
    within !== "" &&
    within
      .split("/")
      .some((segment) => segment === "" || segment === "." || segment === "..")
  )
    return "notVolume";
  if (folderPath === undefined) return { volume, mountPath: "" };
  if (within === "") return { volume, mountPath: folderPath };
  const suffix = `/${within}`;
  const mountPath = folderPath.slice(0, -suffix.length);
  if (!folderPath.endsWith(suffix) || mountPath === "") return "notFolder";
  return { volume, mountPath };
}

/**
 * Each mounted folder's `JOB_*` directory and the variables a launcher names
 * its host path or named volume in. Server-side configuration, read at each
 * hand-off and never written to disk or sent anywhere but the hand-off.
 */
const MOUNT_VARIABLES: ReadonlyArray<{
  folder: ConsoleMountFolder;
  directory: JobDirectory;
  hostPathVariable: string;
  hostVolumeVariable: string;
}> = [
  {
    folder: "working",
    directory: "dataRoot",
    hostPathVariable: "JOB_DATA_ROOT_HOST_PATH",
    hostVolumeVariable: "JOB_DATA_ROOT_HOST_VOLUME",
  },
  {
    folder: "input",
    directory: "inputDir",
    hostPathVariable: "JOB_INPUT_DIR_HOST_PATH",
    hostVolumeVariable: "JOB_INPUT_DIR_HOST_VOLUME",
  },
  {
    folder: "shared",
    directory: "rendezvousDir",
    hostPathVariable: "JOB_RENDEZVOUS_DIR_HOST_PATH",
    hostVolumeVariable: "JOB_RENDEZVOUS_DIR_HOST_VOLUME",
  },
  {
    folder: "outbound",
    directory: "rendezvousOutboundDir",
    hostPathVariable: "JOB_RENDEZVOUS_OUTBOUND_DIR_HOST_PATH",
    hostVolumeVariable: "JOB_RENDEZVOUS_OUTBOUND_DIR_HOST_VOLUME",
  },
  {
    folder: "secrets",
    directory: "secretsDir",
    hostPathVariable: "JOB_SECRETS_DIR_HOST_PATH",
    hostVolumeVariable: "JOB_SECRETS_DIR_HOST_VOLUME",
  },
];

/** `variable`'s value in `env`, trimmed, or undefined when unset or blank. */
function hostPathValue(
  env: NodeJS.ProcessEnv,
  variable: string,
): string | undefined {
  const value = (env[variable] ?? "").trim();
  return value.length > 0 ? value : undefined;
}

/** Whether `child` is `parent` or a folder inside it. */
export function isWithin(child: string, parent: string): boolean {
  const relative = path.relative(parent, child);
  return !relative.startsWith("..") && !path.isAbsolute(relative);
}

/** The container path `env` sets for a folder: the working folder's, or
 * another folder's where its own variable sets it. */
function folderContainerPath(
  env: NodeJS.ProcessEnv,
  folder: ConsoleMountFolder,
  directory: JobDirectory,
): string | undefined {
  const read = readJobDirectory(env, directory);
  if (read === undefined) return undefined;
  if (folder !== "working" && !read.fromOwnVariable) return undefined;
  return path.resolve(read.path);
}

/**
 * The console's mounts, read from the environment, the working folder first:
 * the working folder, and each other folder set by its own variable rather
 * than falling back to the working folder. Each is named on the host by the
 * host path its launcher passed, or else by the named volume it passed, which
 * may hold the folder at a path within it. A mount at the same path as one
 * listed before it, or a folder inside one with neither of its own, is left
 * out: that mount already reaches it. A folder whose host path or volume
 * differs from that of the mount listed at the same path is a conflict: it
 * gets a mount of its own at its container path with neither, so its
 * command names a placeholder rather than the first one's volume. A value a
 * `--mount` option cannot name is read as unset, and
 * {@link warnConsoleMounts} names it and each conflict at startup.
 * Undefined when the job API has no working folder, or a container path
 * cannot be named in a `--mount` option.
 */
export function resolveConsoleMounts(
  env: NodeJS.ProcessEnv = process.env,
): ConsoleMounts | undefined {
  return readConsoleMounts(env).consoleMounts;
}

/** Whether two mounts name different sources on the host. */
function differentSource(a: ConsoleMount, b: ConsoleMount): boolean {
  return a.hostPath !== b.hostPath || a.hostVolume !== b.hostVolume;
}

/** {@link resolveConsoleMounts}'s result, with the variable that names the
 * source of each folder in conflict with an earlier one. */
function readConsoleMounts(env: NodeJS.ProcessEnv): {
  consoleMounts: ConsoleMounts | undefined;
  conflicts: Array<string>;
} {
  const mounts: Array<ConsoleMount> = [];
  const conflicts: Array<string> = [];
  let inputPath: string | undefined;
  let workdir: string | undefined;
  for (const {
    folder,
    directory,
    hostPathVariable,
    hostVolumeVariable,
  } of MOUNT_VARIABLES) {
    const containerPath = folderContainerPath(env, folder, directory);
    if (containerPath === undefined) continue;
    if (mountPathProblem(containerPath, false) !== undefined)
      return { consoleMounts: undefined, conflicts: [] };
    if (folder === "working") workdir = containerPath;
    if (folder === "input" && containerPath !== mounts[0]?.path)
      inputPath = containerPath;
    const value = hostPathValue(env, hostPathVariable);
    const hostPath =
      value !== undefined && mountPathProblem(value, true) === undefined
        ? value
        : undefined;
    const volumeValue = hostPathValue(env, hostVolumeVariable);
    const volume =
      hostPath === undefined && volumeValue !== undefined
        ? readHostVolume(volumeValue, containerPath)
        : undefined;
    const mount: ConsoleMount =
      hostPath !== undefined
        ? { folder, path: containerPath, hostPath }
        : typeof volume === "object"
          ? { folder, path: volume.mountPath, hostVolume: volume.volume }
          : { folder, path: containerPath };
    const listedAtPath = mounts.find(
      ({ path: listed }) => listed === mount.path,
    );
    const hasSource =
      mount.hostPath !== undefined || mount.hostVolume !== undefined;
    if (listedAtPath !== undefined) {
      const listedHasSource =
        listedAtPath.hostPath !== undefined ||
        listedAtPath.hostVolume !== undefined;
      if (
        hasSource &&
        listedHasSource &&
        differentSource(mount, listedAtPath)
      ) {
        conflicts.push(
          mount.hostPath !== undefined ? hostPathVariable : hostVolumeVariable,
        );
        if (containerPath !== listedAtPath.path)
          mounts.push({ folder, path: containerPath });
      }
      continue;
    }
    if (
      !hasSource &&
      mounts.some(({ path: listed }) => isWithin(mount.path, listed))
    )
      continue;
    mounts.push(mount);
  }
  if (mounts[0]?.folder !== "working")
    return { consoleMounts: undefined, conflicts };
  return {
    consoleMounts: {
      mounts,
      ...(inputPath !== undefined ? { inputPath } : {}),
      ...(workdir !== undefined && workdir !== mounts[0].path
        ? { workdir }
        : {}),
    },
    conflicts,
  };
}

/** What each problem means, as the startup warning states it. */
const HOST_PATH_PROBLEM_TEXT: Record<MountProblem, string> = {
  conflict:
    "names a different host folder or volume than another folder mounted at the same place in the container",
  notAbsolute: "is not an absolute path",
  control:
    "contains a line break, another control character, or a text-direction character",
  comma: "contains a comma, which a --mount option cannot hold",
  quote: "contains a double quote, which a --mount option cannot hold",
  notVolume:
    "is not a volume name, or a volume name followed by the folder's path within the volume",
  notFolder:
    "names a path within the volume that does not end the folder's path in the container",
};

/**
 * Log a startup warning for each host path or volume variable set to a value
 * the hand-off cannot use, or naming a different source than a folder
 * mounted at the same place, naming the variable and not its value.
 * Non-fatal: the hand-off then shows a placeholder for that folder. A no-op
 * when the job API is disabled.
 */
export function warnConsoleMounts(env: NodeJS.ProcessEnv = process.env): void {
  if (!isJobApiEnabled(readJobApiConfig(env))) return;
  const { conflicts } = readConsoleMounts(env);
  const warn = (variable: string, problem: MountProblem) =>
    log.warn(
      `${variable} ${HOST_PATH_PROBLEM_TEXT[problem]}; the commands the ` +
        "console shows for a scheduled run on this machine name a " +
        "placeholder for that folder.",
    );
  for (const {
    folder,
    directory,
    hostPathVariable,
    hostVolumeVariable,
  } of MOUNT_VARIABLES) {
    const value = hostPathValue(env, hostPathVariable);
    const problem =
      value === undefined ? undefined : mountPathProblem(value, true);
    if (problem !== undefined) warn(hostPathVariable, problem);
    if (conflicts.includes(hostPathVariable))
      warn(hostPathVariable, "conflict");
    const volumeValue = hostPathValue(env, hostVolumeVariable);
    if (volumeValue === undefined) continue;
    const volume = readHostVolume(
      volumeValue,
      folderContainerPath(env, folder, directory),
    );
    if (typeof volume === "string") warn(hostVolumeVariable, volume);
    if (conflicts.includes(hostVolumeVariable))
      warn(hostVolumeVariable, "conflict");
  }
}

import path from "node:path";

import { getLogger } from "@alcove/core";

import { isJobApiEnabled, readJobApiConfig } from "./gate";
import { readJobDirectory } from "./jobEnv";

import type { JobDirectory } from "./jobEnv";

const log = getLogger("job-api");

/** A folder the console mounts, named by what the console uses it for. */
export type ConsoleMountFolder =
  "working" | "input" | "shared" | "outbound" | "secrets";

/** One mounted folder. */
export interface ConsoleMount {
  folder: ConsoleMountFolder;
  /** The folder's absolute path inside the container. */
  path: string;
  /** The folder's absolute path on the host, where the launcher passed one. */
  hostPath?: string;
}

/** Why a path cannot be named in a `--mount` option the hand-off shows. */
type MountPathProblem = "notAbsolute" | "control" | "comma" | "quote";

/** A control character, or a bidirectional override or isolate character. */
const CONTROL_OR_DIRECTION_CHARACTER =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;

/** A Windows drive path, `C:\...` or `C:/...`. */
const WINDOWS_DRIVE_PATH = /^[A-Za-z]:[\\/]/;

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
  if (CONTROL_OR_DIRECTION_CHARACTER.test(mountPath)) return "control";
  if (mountPath.includes(",")) return "comma";
  if (mountPath.includes('"')) return "quote";
  return undefined;
}

/**
 * Each mounted folder's `JOB_*` directory and the variable a launcher names
 * its host path in. Server-side configuration, read at each hand-off and
 * never written to disk or sent anywhere but the hand-off.
 */
const MOUNT_VARIABLES: ReadonlyArray<{
  folder: ConsoleMountFolder;
  directory: JobDirectory;
  hostPathVariable: string;
}> = [
  {
    folder: "working",
    directory: "dataRoot",
    hostPathVariable: "JOB_DATA_ROOT_HOST_PATH",
  },
  {
    folder: "input",
    directory: "inputDir",
    hostPathVariable: "JOB_INPUT_DIR_HOST_PATH",
  },
  {
    folder: "shared",
    directory: "rendezvousDir",
    hostPathVariable: "JOB_RENDEZVOUS_DIR_HOST_PATH",
  },
  {
    folder: "outbound",
    directory: "rendezvousOutboundDir",
    hostPathVariable: "JOB_RENDEZVOUS_OUTBOUND_DIR_HOST_PATH",
  },
  {
    folder: "secrets",
    directory: "secretsDir",
    hostPathVariable: "JOB_SECRETS_DIR_HOST_PATH",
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
function isWithin(child: string, parent: string): boolean {
  const relative = path.relative(parent, child);
  return !relative.startsWith("..") && !path.isAbsolute(relative);
}

/**
 * The console's mounts, read from the environment, the working folder first:
 * the working folder, and each other folder set by its own variable rather
 * than falling back to the working folder. A folder at the same path as one
 * listed before it, or inside one with no host path of its own, is left out:
 * that mount already reaches it. A host path a `--mount` option cannot name
 * is read as unset, and {@link warnConsoleMounts} names it at startup.
 * Undefined when the job API has no working folder, or a container path
 * cannot be named in a `--mount` option.
 */
export function resolveConsoleMounts(
  env: NodeJS.ProcessEnv = process.env,
): Array<ConsoleMount> | undefined {
  const mounts: Array<ConsoleMount> = [];
  for (const { folder, directory, hostPathVariable } of MOUNT_VARIABLES) {
    const read = readJobDirectory(env, directory);
    if (read === undefined) continue;
    if (folder !== "working" && !read.fromOwnVariable) continue;
    const containerPath = path.resolve(read.path);
    if (mountPathProblem(containerPath, false) !== undefined) return undefined;
    const value = hostPathValue(env, hostPathVariable);
    const hostPath =
      value !== undefined && mountPathProblem(value, true) === undefined
        ? value
        : undefined;
    if (mounts.some((mount) => mount.path === containerPath)) continue;
    if (
      hostPath === undefined &&
      mounts.some((mount) => isWithin(containerPath, mount.path))
    )
      continue;
    mounts.push(
      hostPath === undefined
        ? { folder, path: containerPath }
        : { folder, path: containerPath, hostPath },
    );
  }
  return mounts[0]?.folder === "working" ? mounts : undefined;
}

/** What each problem means, as the startup warning states it. */
const HOST_PATH_PROBLEM_TEXT: Record<MountPathProblem, string> = {
  notAbsolute: "is not an absolute path",
  control:
    "contains a line break, another control character, or a text-direction character",
  comma: "contains a comma, which a --mount option cannot hold",
  quote: "contains a double quote, which a --mount option cannot hold",
};

/**
 * Log a startup warning for each host path variable set to a value the
 * hand-off cannot use, naming the variable and not its value. Non-fatal: the
 * hand-off then shows a placeholder for that folder. A no-op when the job API
 * is disabled.
 */
export function warnConsoleMounts(env: NodeJS.ProcessEnv = process.env): void {
  if (!isJobApiEnabled(readJobApiConfig(env))) return;
  for (const { hostPathVariable } of MOUNT_VARIABLES) {
    const value = hostPathValue(env, hostPathVariable);
    if (value === undefined) continue;
    const problem = mountPathProblem(value, true);
    if (problem !== undefined)
      log.warn(
        `${hostPathVariable} ${HOST_PATH_PROBLEM_TEXT[problem]}; the ` +
          "commands the console shows for a scheduled run on this machine " +
          "name a placeholder for that folder.",
      );
  }
}

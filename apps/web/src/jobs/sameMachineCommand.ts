import {
  HANDOFF_INBOUND_DIRECTORY_PLACEHOLDER,
  HANDOFF_OUTBOUND_DIRECTORY_PLACEHOLDER,
  HANDOFF_SHARED_DIRECTORY_PLACEHOLDER,
} from "@jobContract/handoffBindPaths";
import {
  POSIX_ENGINE_PROGRAMS,
  operatorAccountOption,
} from "@psi/containerAccount";
import {
  SECRETS_FOLDER_PLACEHOLDER,
  WINDOWS_SECRETS_FOLDER_PLACEHOLDER,
  WINDOWS_WORKING_FOLDER_PLACEHOLDER,
  WORKING_FOLDER_PLACEHOLDER,
  alcoveArgs,
  buildImageReference,
  handoffInputName,
  mountOption,
  shellJoinRunArgv,
} from "@psi/dockerRunCommand";
import { cronLine, taskSchedulerLine } from "@psi/scheduleTemplates";
import {
  powerShellJoinCommand,
  windowsJoinCommand,
} from "@psi/managed/recurringHandoff";

import { isWindowsHostPath, resolveConsoleMounts } from "./consoleMounts";
import { resolveConsoleImage } from "./consoleImage";

import type { ConsoleMount, ConsoleMountFolder } from "./consoleMounts";
import type {
  HandoffSameMachineLines,
  JobHandoff,
} from "@jobContract/jobHandoff";
import type { ContainerEngine } from "@psi/containerAccount";

/**
 * The commands that run a working-folder exchange on the console's own machine:
 * the published image with each folder the console mounts mounted again at the
 * same path inside the container, so the working folder's `alcove.yaml` and
 * `.alcove.key` run as they stand. Each folder is named on the host by the path
 * the launcher passed, or by a placeholder where it passed none. Composed here
 * rather than in the browser, so the console's mount paths reach the browser
 * only inside these lines.
 */

/** The input folder's placeholder on a POSIX host. */
export const INPUT_FOLDER_PLACEHOLDER = "/path/to/your/input-folder";

/** Each folder's placeholder on a POSIX host. */
const POSIX_PLACEHOLDERS: Record<ConsoleMountFolder, string> = {
  working: WORKING_FOLDER_PLACEHOLDER,
  input: INPUT_FOLDER_PLACEHOLDER,
  shared: HANDOFF_SHARED_DIRECTORY_PLACEHOLDER,
  outbound: HANDOFF_OUTBOUND_DIRECTORY_PLACEHOLDER,
  secrets: SECRETS_FOLDER_PLACEHOLDER,
};

/** Each folder's placeholder on a Windows host. */
const WINDOWS_PLACEHOLDERS: Record<ConsoleMountFolder, string> = {
  working: WINDOWS_WORKING_FOLDER_PLACEHOLDER,
  input: "C:\\path\\to\\your\\input-folder",
  shared: "C:\\path\\to\\your\\shared-directory",
  outbound: "C:\\path\\to\\your\\outbound-directory",
  secrets: WINDOWS_SECRETS_FOLDER_PLACEHOLDER,
};

/** The shared folder's placeholder on a console with an outbound folder,
 * where it is the inbound one. */
const INBOUND_PLACEHOLDERS = {
  posix: HANDOFF_INBOUND_DIRECTORY_PLACEHOLDER,
  windows: "C:\\path\\to\\your\\inbound-directory",
};

/** The folders a run only reads, mounted read-only. */
const READ_ONLY_FOLDERS: ReadonlySet<ConsoleMountFolder> = new Set([
  "input",
  "secrets",
]);

/** Which host the launcher's paths are on: Windows where any is a drive
 * path, POSIX where any other was passed, and unknown where none was. */
function hostPlatform(
  mounts: ReadonlyArray<ConsoleMount>,
): "posix" | "windows" | "unknown" {
  const hostPaths = mounts.flatMap(({ hostPath }) =>
    hostPath === undefined ? [] : [hostPath],
  );
  if (hostPaths.some(isWindowsHostPath)) return "windows";
  return hostPaths.length > 0 ? "posix" : "unknown";
}

/** The host side of each mount for one platform's lines. */
function sourcesFor(
  mounts: ReadonlyArray<ConsoleMount>,
  platform: "posix" | "windows",
): Map<ConsoleMountFolder, string> {
  const split = mounts.some(({ folder }) => folder === "outbound");
  const placeholders =
    platform === "windows" ? WINDOWS_PLACEHOLDERS : POSIX_PLACEHOLDERS;
  return new Map(
    mounts.map(({ folder, hostPath }) => {
      if (hostPath !== undefined) return [folder, hostPath];
      if (folder === "shared" && split)
        return [folder, INBOUND_PLACEHOLDERS[platform]];
      return [folder, placeholders[folder]];
    }),
  );
}

/** The `alcove` arguments, with the input read from the input folder where
 * the console mounts one apart from the working folder. */
function containerArgs(
  argv: ReadonlyArray<string>,
  mounts: ReadonlyArray<ConsoleMount>,
): Array<string> {
  const args = alcoveArgs(argv);
  const input = mounts.find(({ folder }) => folder === "input");
  if (input === undefined) return args;
  const folder = input.path.endsWith("/") ? input.path : `${input.path}/`;
  args[args.length - 2] = `${folder}${handoffInputName(argv)}`;
  return args;
}

/** The `run` argv over the console's mounts, in the working folder. */
function runArgv(
  program: string,
  engine: ContainerEngine | undefined,
  mounts: ReadonlyArray<ConsoleMount>,
  sources: Map<ConsoleMountFolder, string>,
  image: string,
  args: ReadonlyArray<string>,
): Array<string> {
  const working = mounts.find(({ folder }) => folder === "working");
  if (working === undefined) throw new Error("no working folder mount");
  return [
    program,
    "run",
    "--rm",
    ...(engine !== undefined ? operatorAccountOption(engine) : []),
    "--workdir",
    working.path,
    ...mounts.flatMap(({ folder, path }) =>
      mountOption(
        sources.get(folder) ?? "",
        path,
        READ_ONLY_FOLDERS.has(folder),
      ),
    ),
    image,
    ...args,
  ];
}

/** The Windows `docker run` argv {@link sameMachineRunLines} joins, for the
 * tests that run it.
 *
 * @internal */
export function sameMachineWindowsArgv(
  argv: ReadonlyArray<string>,
  mounts: ReadonlyArray<ConsoleMount>,
  image: string,
): Array<string> {
  return runArgv(
    "docker",
    undefined,
    mounts,
    sourcesFor(mounts, "windows"),
    image,
    containerArgs(argv, mounts),
  );
}

/**
 * The commands running `argv` (the hand-off's `alcove exchange` argv) on this
 * machine over `mounts`, the working folder first, for the host the
 * launcher's paths are on, or both where it passed none. A token holding a
 * placeholder is double-quoted, so the path put in its place may hold a
 * space; a token holding a host path is quoted as the shell needs.
 */
export function sameMachineRunLines(
  argv: ReadonlyArray<string>,
  mounts: ReadonlyArray<ConsoleMount>,
  image: string,
): HandoffSameMachineLines {
  const platform = hostPlatform(mounts);
  const args = containerArgs(argv, mounts);
  const placeholders: Array<string> = [];
  const holdsPlaceholder = (token: string) =>
    placeholders.some((placeholder) => token.includes(placeholder));
  const notePlaceholders = (sources: Map<ConsoleMountFolder, string>) => {
    for (const { folder, hostPath } of mounts) {
      const source = sources.get(folder);
      if (hostPath === undefined && source !== undefined)
        placeholders.push(source);
    }
  };

  let posix: HandoffSameMachineLines["posix"];
  if (platform !== "windows") {
    const sources = sourcesFor(mounts, "posix");
    notePlaceholders(sources);
    const join = (program: string, engine: ContainerEngine) =>
      shellJoinRunArgv(
        runArgv(program, engine, mounts, sources, image, args),
        holdsPlaceholder,
      );
    posix = {
      runCommand: join("docker", "docker"),
      cronLine: cronLine(
        join(POSIX_ENGINE_PROGRAMS.docker, "docker"),
        undefined,
      ),
      podmanRunCommand: join("podman", "podman"),
      podmanCronLine: cronLine(
        join(POSIX_ENGINE_PROGRAMS.podman, "podman"),
        undefined,
      ),
    };
  }

  let windows: HandoffSameMachineLines["windows"];
  if (platform !== "posix") {
    const sources = sourcesFor(mounts, "windows");
    notePlaceholders(sources);
    const windowsArgv = runArgv(
      "docker",
      undefined,
      mounts,
      sources,
      image,
      args,
    );
    windows = {
      runCommand: powerShellJoinCommand(windowsArgv, holdsPlaceholder),
      taskSchedulerLine: taskSchedulerLine(
        windowsJoinCommand(windowsArgv, holdsPlaceholder),
        undefined,
        sources.get("working"),
      ),
    };
  }

  return {
    ...(posix !== undefined ? { posix } : {}),
    ...(windows !== undefined ? { windows } : {}),
    placeholders,
    inputFolder: mounts.some(({ folder }) => folder === "input"),
  };
}

/**
 * `handoff` as the hand-off route answers it: a `workingFolder` template with
 * the commands that run it on this machine over the console's mounts, as
 * `env` states them at the time of the request. Any other template, or a
 * console whose mounts cannot be named in a command, is answered unchanged.
 */
export function withSameMachineLines(
  handoff: JobHandoff,
  env: NodeJS.ProcessEnv = process.env,
): JobHandoff {
  if (handoff.template.kind !== "workingFolder") return handoff;
  const mounts = resolveConsoleMounts(env);
  if (mounts === undefined) return handoff;
  return {
    ...handoff,
    sameMachine: sameMachineRunLines(
      handoff.template.argv,
      mounts,
      buildImageReference(resolveConsoleImage(env).registry),
    ),
  };
}

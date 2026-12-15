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
import { CREDENTIAL_FILE_FIELD_SPELLINGS } from "@jobContract/connectionPathFields";

import {
  isWindowsHostPath,
  isWithin,
  resolveConsoleMounts,
} from "./consoleMounts";
import { resolveConsoleImage } from "./consoleImage";

import type {
  ConsoleMount,
  ConsoleMountFolder,
  ConsoleMounts,
} from "./consoleMounts";
import type {
  HandoffSameMachineCredential,
  HandoffSameMachineLines,
  JobHandoff,
} from "@jobContract/jobHandoff";
import type { ContainerEngine } from "@psi/containerAccount";
import type { CredentialFileField } from "@jobContract/connectionPathFields";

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

/** The folder the Task Scheduler line starts in where the working folder is
 * a named volume, which has no folder on the host. */
const WINDOWS_VOLUME_START_FOLDER = "%USERPROFILE%";

/** The folders a run only reads, mounted read-only. */
const READ_ONLY_FOLDERS: ReadonlySet<ConsoleMountFolder> = new Set([
  "input",
  "secrets",
]);

/** A credential file a working folder's `alcove.yaml` names, by the setting
 * naming it and its path inside the container. */
export interface HandoffCredentialFile {
  field: CredentialFileField;
  path: string;
}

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

/** The host side of each mount for one platform's lines: its host path, its
 * volume's name, or a placeholder. */
function sourcesFor(
  mounts: ReadonlyArray<ConsoleMount>,
  platform: "posix" | "windows",
): Map<ConsoleMountFolder, string> {
  const split = mounts.some(({ folder }) => folder === "outbound");
  const placeholders =
    platform === "windows" ? WINDOWS_PLACEHOLDERS : POSIX_PLACEHOLDERS;
  return new Map(
    mounts.map(({ folder, hostPath, hostVolume }) => {
      if (hostPath !== undefined) return [folder, hostPath];
      if (hostVolume !== undefined) return [folder, hostVolume];
      if (folder === "shared" && split)
        return [folder, INBOUND_PLACEHOLDERS[platform]];
      return [folder, placeholders[folder]];
    }),
  );
}

/** The `alcove` arguments, with the input read from the input folder where
 * the console reads it from one apart from the working folder. */
function containerArgs(
  argv: ReadonlyArray<string>,
  inputPath: string | undefined,
): Array<string> {
  const args = alcoveArgs(argv);
  if (inputPath === undefined) return args;
  const folder = inputPath.endsWith("/") ? inputPath : `${inputPath}/`;
  args[args.length - 2] = `${folder}${handoffInputName(argv)}`;
  return args;
}

/** The `--mount` option for one mount: a named volume by name, any other
 * folder as a bind mount of its host side. */
function consoleMountOption(
  { folder, path, hostVolume }: ConsoleMount,
  source: string,
): Array<string> {
  const readOnly = READ_ONLY_FOLDERS.has(folder);
  if (hostVolume === undefined) return mountOption(source, path, readOnly);
  return [
    "--mount",
    `type=volume,src=${hostVolume},dst=${path}${readOnly ? ",readonly" : ""}`,
  ];
}

/** The `run` argv over the console's mounts, in the working folder's own
 * container path. */
function runArgv(
  program: string,
  engine: ContainerEngine | undefined,
  { mounts, workdir }: ConsoleMounts,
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
    workdir ?? working.path,
    ...mounts.flatMap((mount) =>
      consoleMountOption(mount, sources.get(mount.folder) ?? ""),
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
  consoleMounts: ConsoleMounts,
  image: string,
): Array<string> {
  const { mounts, inputPath } = consoleMounts;
  return runArgv(
    "docker",
    undefined,
    consoleMounts,
    sourcesFor(mounts, "windows"),
    image,
    containerArgs(argv, inputPath),
  );
}

/**
 * The commands running `argv` (the hand-off's `alcove exchange` argv) on this
 * machine over `consoleMounts`, for the host the launcher's paths are on, or
 * both where it passed none. A token holding a placeholder is double-quoted,
 * so the path put in its place may hold a space; a token holding a host path
 * is quoted as the shell needs.
 */
export function sameMachineRunLines(
  argv: ReadonlyArray<string>,
  consoleMounts: ConsoleMounts,
  image: string,
): HandoffSameMachineLines {
  const { mounts, inputPath } = consoleMounts;
  const platform = hostPlatform(mounts);
  const args = containerArgs(argv, inputPath);
  const placeholders: Array<string> = [];
  const holdsPlaceholder = (token: string) =>
    placeholders.some((placeholder) => token.includes(placeholder));
  const notePlaceholders = (sources: Map<ConsoleMountFolder, string>) => {
    for (const { folder, hostPath, hostVolume } of mounts) {
      const source = sources.get(folder);
      if (
        hostPath === undefined &&
        hostVolume === undefined &&
        source !== undefined
      )
        placeholders.push(source);
    }
  };

  let posix: HandoffSameMachineLines["posix"];
  if (platform !== "windows") {
    const sources = sourcesFor(mounts, "posix");
    notePlaceholders(sources);
    const join = (program: string, engine: ContainerEngine) =>
      shellJoinRunArgv(
        runArgv(program, engine, consoleMounts, sources, image, args),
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
      consoleMounts,
      sources,
      image,
      args,
    );
    const working = mounts.find(({ folder }) => folder === "working");
    windows = {
      runCommand: powerShellJoinCommand(windowsArgv, holdsPlaceholder),
      taskSchedulerLine: taskSchedulerLine(
        windowsJoinCommand(windowsArgv, holdsPlaceholder),
        undefined,
        working?.hostVolume !== undefined
          ? WINDOWS_VOLUME_START_FOLDER
          : sources.get("working"),
      ),
    };
  }

  return {
    ...(posix !== undefined ? { posix } : {}),
    ...(windows !== undefined ? { windows } : {}),
    placeholders,
    volumes: [
      ...new Set(
        mounts.flatMap(({ hostVolume }) =>
          hostVolume === undefined ? [] : [hostVolume],
        ),
      ),
    ],
    inputFolder: inputPath !== undefined,
  };
}

/**
 * Where a scheduled run needs the SFTP credential `credentialFiles` name,
 * where it is in no mount: pasted into the console (`credentialPasted`), or
 * a file outside every mount. Undefined where every file is in a mount.
 */
function credentialOutsideMounts(
  credentialPasted: boolean,
  credentialFiles: ReadonlyArray<HandoffCredentialFile>,
  mounts: ReadonlyArray<ConsoleMount>,
): HandoffSameMachineCredential | undefined {
  const outside = credentialFiles.filter(
    ({ path }) => !mounts.some((mount) => isWithin(path, mount.path)),
  );
  if (!credentialPasted && outside.length === 0) return undefined;
  const secrets = mounts.find(({ folder }) => folder === "secrets");
  return {
    settings: [
      ...new Set(
        outside.map(
          ({ field }) => CREDENTIAL_FILE_FIELD_SPELLINGS[field].yamlPath,
        ),
      ),
    ],
    ...(secrets !== undefined ? { secretsFolder: secrets.path } : {}),
  };
}

/**
 * `handoff` as the hand-off route answers it: a `workingFolder` template with
 * the commands that run it on this machine over the console's mounts, as
 * `env` states them at the time of the request, and, where the SFTP
 * credential the run used is in none of them, where the scheduled run needs
 * it. `credentialFiles` are the credential files the run's `alcove.yaml`
 * names. Any other template, or a console whose mounts cannot be named in a
 * command, is answered unchanged.
 */
export function withSameMachineLines(
  handoff: JobHandoff,
  credentialFiles: ReadonlyArray<HandoffCredentialFile>,
  env: NodeJS.ProcessEnv = process.env,
): JobHandoff {
  if (handoff.template.kind !== "workingFolder") return handoff;
  const consoleMounts = resolveConsoleMounts(env);
  if (consoleMounts === undefined) return handoff;
  const credential =
    handoff.channel === "sftp"
      ? credentialOutsideMounts(
          handoff.credentialPasted,
          credentialFiles,
          consoleMounts.mounts,
        )
      : undefined;
  return {
    ...handoff,
    sameMachine: {
      ...sameMachineRunLines(
        handoff.template.argv,
        consoleMounts,
        buildImageReference(resolveConsoleImage(env).registry),
      ),
      ...(credential !== undefined ? { credential } : {}),
    },
  };
}

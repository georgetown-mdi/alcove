import {
  DEFAULT_IMAGE_REGISTRY,
  imageReference,
  releaseVersion,
} from "./alcoveImage.ts";
import {
  OPERATOR_ACCOUNT_VALUE,
  operatorAccountOption,
} from "./containerAccount.ts";
import {
  powerShellJoinCommand,
  shellJoinCommand,
} from "./commandLineQuoting.ts";

import { CONTAINER_WORK_FOLDER } from "./containerMountPoints.ts";
import { bindPathHostSource } from "./handoffBindPaths.ts";

import type { ContainerEngine } from "./containerAccount.ts";
import type { HandoffBindPath } from "./handoffBindPaths.ts";
import type { ImageRegistry } from "./alcoveImage.ts";

/**
 * The `docker run` command running Alcove's published image over a folder,
 * which every command line the app shows a console operator is composed
 * through: the recurring-run hand-offs' and each command-line step the
 * console's copy names ({@link workingFolderCommand}).
 */

/** The console's working folder placeholder, in a one-off command its copy
 * names. */
export const WORKING_FOLDER_PLACEHOLDER = "/path/to/your/working-folder";

/** The console's secrets folder placeholder, in a one-off command its copy
 * names. */
export const SECRETS_FOLDER_PLACEHOLDER = "/path/to/your/secrets-folder";

/** The placeholder for the folder the signing key is kept in, in a one-off
 * command the console's copy names. */
export const SIGNING_FOLDER_PLACEHOLDER = "/path/to/your/signing-folder";

/** The image a build's commands name: `version`, the release the build
 * belongs to, else the floating tag, on `registry` -- the one the console was
 * started with, where its start command names one. */
export function buildImageReference(
  version: string | undefined,
  registry: ImageRegistry = DEFAULT_IMAGE_REGISTRY,
): string {
  return imageReference(releaseVersion(version), registry);
}

/** What the lines are composed from: the hand-off's argv and bind paths, and
 * the image reference this build names. */
export interface ScheduledRunSource {
  /** `alcove`, its command, and the input and output positionals last, as
   * `parseHandoff` admits it. */
  argv: ReadonlyArray<string>;
  bindPaths: ReadonlyArray<HandoffBindPath>;
  image: string;
}

/** The argv's arguments, without the program token it starts on. */
export function alcoveArgs(argv: ReadonlyArray<string>): Array<string> {
  return argv.slice(1);
}

/** Whether a bind path is written plainly: no `.` or `..` segment, no
 * repeated slash, and no trailing slash other than the root itself. */
function isPlainBindPath(bindPath: string): boolean {
  if (bindPath === "/") return true;
  return bindPath
    .split("/")
    .slice(1)
    .every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/** A control character, or a bidirectional override or isolate character: the
 * class `NAME_CONTROL_CHAR_PATTERN` in `@alcove/untrusted-text/nameControls`
 * matches. */
export const CONTROL_OR_DIRECTION_CHARACTER =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;

/** Why a bind path cannot be mounted at its own path by a `--mount` option. */
export type UnmountableReason =
  "control" | "comma" | "quote" | "dots" | "workFolder" | "root";

/** A bind path the Docker lines cannot mount, and why. */
export interface UnmountableBindPath {
  path: string;
  reason: UnmountableReason;
}

/**
 * The bind paths a `--mount` option cannot state at their own path: `--mount`
 * is a comma-separated list read as CSV, so a `,` ends the path and a `"`
 * starts a quoted field, and a path at or under `/work` lands inside the
 * exchange folder's mount. A control or text-direction character is refused:
 * a crontab ends an entry at a line break whatever the shell quoting, and the
 * path can come from a partner's invitation. The filesystem root `/` is
 * refused too: binding it would give the container the whole host
 * filesystem. A path not written
 * plainly is refused rather than rewritten, so the mount binds exactly the
 * path the configuration names.
 */
export function unmountableBindPaths(
  bindPaths: ReadonlyArray<HandoffBindPath>,
): Array<UnmountableBindPath> {
  return bindPaths.flatMap(({ path }): Array<UnmountableBindPath> => {
    if (CONTROL_OR_DIRECTION_CHARACTER.test(path))
      return [{ path, reason: "control" }];
    if (path.includes(",")) return [{ path, reason: "comma" }];
    if (path.includes('"')) return [{ path, reason: "quote" }];
    if (!isPlainBindPath(path)) return [{ path, reason: "dots" }];
    if (path === "/") return [{ path, reason: "root" }];
    if (
      path === CONTAINER_WORK_FOLDER ||
      path.startsWith(`${CONTAINER_WORK_FOLDER}/`)
    )
      return [{ path, reason: "workFolder" }];
    return [];
  });
}

/** The `--mount` option binding `source` on the host at `target`. */
function mountOption(
  source: string,
  target: string,
  readOnly: boolean,
): Array<string> {
  return [
    "--mount",
    `type=bind,src=${source},dst=${target}${readOnly ? ",readonly" : ""}`,
  ];
}

/**
 * A command's argv joined into one line for a POSIX shell, with the operator
 * account value left for the shell to expand ({@link operatorAccountOption})
 * and each token `alwaysQuote` accepts double-quoted ({@link shellJoinCommand}).
 */
export function shellJoinRunArgv(
  argv: ReadonlyArray<string>,
  alwaysQuote?: (token: string) => boolean,
): string {
  return shellJoinCommand(
    argv,
    (token) => token === OPERATOR_ACCOUNT_VALUE,
    alwaysQuote,
  );
}

/**
 * The `docker run` argv over `folder`: the folder mounted at the image's
 * working directory and each bind path at the path the configuration names,
 * from that path on the host or, for a shared folder at a fixed mount point,
 * from its placeholder ({@link bindPathHostSource}). `interactive` gives the
 * run a terminal.
 * `operatorAccountFor` runs the container as the operator's own account under
 * that engine, for a Linux host, whose mounted folder the image's own account
 * cannot write. Undefined when a bind path cannot be mounted
 * ({@link unmountableBindPaths}).
 */
export function dockerRunArgv(
  { argv, bindPaths, image }: ScheduledRunSource,
  program: string,
  folder: string,
  {
    interactive = false,
    operatorAccountFor,
    bindPathSource = (path) => bindPathHostSource(path, bindPaths),
  }: {
    interactive?: boolean;
    operatorAccountFor?: ContainerEngine;
    /** The host side of a bind path's mount, or undefined to leave the path
     * unmounted. */
    bindPathSource?: (path: string) => string | undefined;
  } = {},
): Array<string> | undefined {
  if (unmountableBindPaths(bindPaths).length > 0) return undefined;
  return [
    program,
    "run",
    "--rm",
    ...(interactive ? ["-it"] : []),
    ...(operatorAccountFor !== undefined
      ? operatorAccountOption(operatorAccountFor)
      : []),
    ...mountOption(folder, CONTAINER_WORK_FOLDER, false),
    ...bindPaths.flatMap(({ path, readOnly }) => {
      const source = bindPathSource(path);
      return source === undefined ? [] : mountOption(source, path, readOnly);
    }),
    image,
    ...alcoveArgs(argv),
  ];
}

/** A folder a working-folder command mounts besides the working folder: a
 * placeholder, mounted at `path` from `hostPath` on Linux and macOS, which is
 * `path` itself unless given, and from `windowsPath` on Windows. */
interface WorkingFolderBindPath extends HandoffBindPath {
  hostPath?: string;
  windowsPath: string;
}

/** The console's working folder placeholder on Windows. */
const WINDOWS_WORKING_FOLDER_PLACEHOLDER = "C:\\path\\to\\your\\working-folder";

/** The console's secrets folder placeholder on Windows. */
export const WINDOWS_SECRETS_FOLDER_PLACEHOLDER =
  "C:\\path\\to\\your\\secrets-folder";

/** {@link SIGNING_FOLDER_PLACEHOLDER} on Windows. */
export const WINDOWS_SIGNING_FOLDER_PLACEHOLDER =
  "C:\\path\\to\\your\\signing-folder";

/** The name a one-off command states for the identity string, which the
 * operator replaces with their own. */
export const IDENTITY_NAME_PLACEHOLDER = "NAME";

/** The argument stating {@link IDENTITY_NAME_PLACEHOLDER}, one token so a name
 * that starts with a dash is not read as a flag. */
export const IDENTITY_NAME_ARGUMENT = `--identity=${IDENTITY_NAME_PLACEHOLDER}`;

/** The path placeholders a one-off command names, which the operator replaces
 * with paths of their own. */
export const WORKING_FOLDER_PATH_PLACEHOLDERS: ReadonlyArray<string> = [
  WORKING_FOLDER_PLACEHOLDER,
  SECRETS_FOLDER_PLACEHOLDER,
  SIGNING_FOLDER_PLACEHOLDER,
  WINDOWS_WORKING_FOLDER_PLACEHOLDER,
  WINDOWS_SECRETS_FOLDER_PLACEHOLDER,
  WINDOWS_SIGNING_FOLDER_PLACEHOLDER,
];

/** Whether a one-off command's token holds a placeholder the operator
 * replaces, which is double-quoted so what they put in its place may hold a
 * space. */
function holdsOneOffPlaceholder(token: string): boolean {
  return (
    token === IDENTITY_NAME_ARGUMENT ||
    WORKING_FOLDER_PATH_PLACEHOLDERS.some((placeholder) =>
      token.includes(placeholder),
    )
  );
}

/**
 * A one-off command over the operator's working folder, per shell: Docker on
 * Linux and macOS, as the operator's own account; Docker Desktop on Windows in
 * PowerShell, which takes no account option; and rootless Podman.
 */
export interface WorkingFolderCommandLines {
  runCommand: string;
  windowsRunCommand: string;
  podmanRunCommand: string;
}

/**
 * The command running `alcove` with `args` once from the image over the
 * operator's working folder, as the console's copy names a command-line step:
 * the folder mounted at the image's working directory, so a file name in
 * `args` is read from it, and each of `bindPaths` at its path inside the
 * container. `interactive` gives the run a terminal, for a command that asks
 * before it writes. Each token holding a placeholder the operator replaces is
 * double-quoted in every shell.
 */
export function workingFolderCommand(
  args: ReadonlyArray<string>,
  {
    interactive = false,
    bindPaths = [],
    image,
  }: {
    interactive?: boolean;
    bindPaths?: ReadonlyArray<WorkingFolderBindPath>;
    image: string;
  },
): WorkingFolderCommandLines {
  const source: ScheduledRunSource = {
    argv: ["alcove", ...args],
    bindPaths,
    image,
  };
  const windowsPaths = new Map(
    bindPaths.map(({ path, windowsPath }) => [path, windowsPath]),
  );
  const hostPaths = new Map(
    bindPaths.map(({ path, hostPath }) => [path, hostPath ?? path]),
  );
  const bindPathSource = (path: string) => hostPaths.get(path);
  const posix = dockerRunArgv(source, "docker", WORKING_FOLDER_PLACEHOLDER, {
    interactive,
    operatorAccountFor: "docker",
    bindPathSource,
  });
  const podman = dockerRunArgv(source, "podman", WORKING_FOLDER_PLACEHOLDER, {
    interactive,
    operatorAccountFor: "podman",
    bindPathSource,
  });
  const windows = dockerRunArgv(
    source,
    "docker",
    WINDOWS_WORKING_FOLDER_PLACEHOLDER,
    {
      interactive,
      bindPathSource: (path) => windowsPaths.get(path) ?? path,
    },
  );
  if (posix === undefined || podman === undefined || windows === undefined)
    throw new Error("a working-folder command names an unmountable path");
  return {
    runCommand: shellJoinRunArgv(posix, holdsOneOffPlaceholder),
    windowsRunCommand: powerShellJoinCommand(windows, holdsOneOffPlaceholder),
    podmanRunCommand: shellJoinRunArgv(podman, holdsOneOffPlaceholder),
  };
}

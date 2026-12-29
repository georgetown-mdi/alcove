// Where this party's signing identity is read and created, for the CLI that
// signs with it and the console that runs the CLI: a path the operator names
// first, then the default folder, then a file beside the configuration. A
// named path is never replaced by a default one. Node-only, so it is a
// subpath of its own and not part of the package's browser-safe index.

import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";

import { configFileFolder, pathInFolder } from "./configPaths.ts";

/**
 * The environment variable the container images set to the folder they keep
 * the signing identity in. An empty value is treated as unset.
 */
export const SIGNING_FOLDER_VARIABLE = "ALCOVE_SIGNING_DIR";

/** The identity file's name in the default folder. */
export const SIGNING_IDENTITY_FILE_NAME = "alcove-signing-identity.json";

/** The identity file's name beside the configuration. */
export const BESIDE_CONFIGURATION_IDENTITY_FILE_NAME =
  ".alcove-signing-identity.json";

/**
 * Where a resolved path came from: `--identity-file`, the configuration's
 * `signing.identity_file`, the default folder, or the folder holding the
 * configuration.
 */
export type SigningIdentitySource =
  "flag" | "configuration" | "signingFolder" | "besideConfiguration";

/** What {@link locateSigningIdentity} reads the environment through. */
export interface SigningIdentityEnvironment {
  /** The environment variables; the process's by default. */
  environment?: Readonly<Record<string, string | undefined>>;
  /** The platform the paths are built for; the process's by default. */
  platform?: NodeJS.Platform;
  /** The home folder; the process's by default. */
  homeDirectory?: string;
}

/** The default folder and whether the image's variable named it. */
export interface DefaultSigningFolder {
  folder: string;
  /** The folder is the one `ALCOVE_SIGNING_DIR` names, which is not created. */
  inImage: boolean;
}

function nonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value === "" ? undefined : value;
}

/**
 * Alcove's own folder in a Windows account: `%LOCALAPPDATA%\alcove`, or that
 * folder under the home folder's `AppData\Local` where the variable is unset
 * or not absolute.
 */
export function windowsAccountFolder(
  options: Pick<
    SigningIdentityEnvironment,
    "environment" | "homeDirectory"
  > = {},
): string {
  const localAppData = nonEmpty(
    (options.environment ?? process.env)["LOCALAPPDATA"],
  );
  return path.win32.join(
    localAppData !== undefined && path.win32.isAbsolute(localAppData)
      ? localAppData
      : path.win32.join(options.homeDirectory ?? homedir(), "AppData", "Local"),
    "alcove",
  );
}

/**
 * The default signing folder: `ALCOVE_SIGNING_DIR` where set; on Windows
 * `%LOCALAPPDATA%\alcove`, never the roaming `%APPDATA%`; elsewhere
 * `$XDG_CONFIG_HOME/alcove`, or `~/.config/alcove` where that variable is
 * unset or not absolute.
 */
export function defaultSigningFolder(
  options: SigningIdentityEnvironment = {},
): DefaultSigningFolder {
  const environment = options.environment ?? process.env;
  const platform = options.platform ?? process.platform;
  const inImage = nonEmpty(environment[SIGNING_FOLDER_VARIABLE]);
  if (inImage !== undefined) return { folder: inImage, inImage: true };
  if (platform === "win32")
    return { folder: windowsAccountFolder(options), inImage: false };
  const home = options.homeDirectory ?? homedir();
  const xdg = nonEmpty(environment["XDG_CONFIG_HOME"]);
  return {
    folder: pathInFolder(
      xdg !== undefined && path.posix.isAbsolute(xdg)
        ? xdg
        : pathInFolder(home, ".config", platform),
      "alcove",
      platform,
    ),
    inImage: false,
  };
}

/**
 * Where to read a signing identity, and where `alcove signing fingerprint`
 * creates one.
 */
export interface SigningIdentityLocation {
  kind: "located";
  path: string;
  source: SigningIdentitySource;
  /** The default folder, where `source` is one of the two defaults. */
  folder?: DefaultSigningFolder;
  /**
   * Where `source` is `besideConfiguration` because nothing is at the image's
   * folder: that folder, which `alcove signing fingerprint` names when it creates the identity.
   */
  unmountedFolder?: string;
  /**
   * Where `source` is `signingFolder` and a different identity file is also
   * beside the configuration: that file, which a warning names.
   */
  alsoBesideConfiguration?: string;
}

/**
 * The image's folder is not there and no configuration is in use, so there
 * is nowhere to keep an identity that outlives the run.
 */
export interface SigningIdentityUnavailable {
  kind: "unavailable";
  unmountedFolder: string;
}

/** What {@link locateSigningIdentity} takes. */
export interface SigningIdentityLocationInput extends SigningIdentityEnvironment {
  /** `--identity-file`, already made absolute or as the caller reads it. */
  flagPath?: string;
  /** `signing.identity_file`, resolved against the configuration's folder. */
  configuredPath?: string;
  /** The configuration file in use, where one is. */
  configFile?: string;
  /**
   * False leaves `alsoBesideConfiguration` out, so that no file is opened;
   * true by default.
   */
  compareCopies?: boolean;
}

function entryAt(filePath: string): boolean {
  try {
    lstatSync(filePath);
    return true;
  } catch {
    return false;
  }
}

function isFolder(folder: string): boolean {
  try {
    return statSync(folder).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Whether both paths name regular files with the same bytes, as a key and its
 * copy are. False where that cannot be told ({@link compareFileContent}).
 */
export function sameFileContent(first: string, second: string): boolean {
  return compareFileContent(first, second) === "same";
}

/**
 * Whether the regular files at `first` and `second` have the same bytes.
 * Undefined where that cannot be told: either cannot be opened or read or is
 * not a regular file, or both are of one size over `maxBytes`, and are not
 * read. The open waits on no pipe's writer (`O_NONBLOCK`, absent on Windows),
 * and a pipe is never read.
 */
export function compareFileContent(
  first: string,
  second: string,
  maxBytes: number = Number.POSITIVE_INFINITY,
): "same" | "different" | undefined {
  const descriptors: number[] = [];
  const open = (filePath: string) => {
    const fd = openSync(
      filePath,
      constants.O_RDONLY | (constants.O_NONBLOCK ?? 0),
    );
    descriptors.push(fd);
    return { fd, stats: fstatSync(fd) };
  };
  try {
    const one = open(first);
    const other = open(second);
    if (!one.stats.isFile() || !other.stats.isFile()) return undefined;
    if (one.stats.size !== other.stats.size) return "different";
    if (one.stats.size > maxBytes) return undefined;
    return readFileSync(one.fd).equals(readFileSync(other.fd))
      ? "same"
      : "different";
  } catch {
    return undefined;
  } finally {
    for (const fd of descriptors) closeSync(fd);
  }
}

/**
 * The identity file's path in `folder`, a default signing folder
 * ({@link defaultSigningFolder}), whether or not a file is there.
 */
export function signingFolderIdentityPath(
  folder: DefaultSigningFolder,
  platform?: NodeJS.Platform,
): string {
  return pathInFolder(folder.folder, SIGNING_IDENTITY_FILE_NAME, platform);
}

/**
 * Where this party's signing identity is: `flagPath`, else `configuredPath`,
 * each as given whether or not a file is there. Else the identity file in the
 * default folder ({@link defaultSigningFolder}), which in the image counts only
 * where that folder exists; where no file is there and one is beside the
 * configuration, that one. In the image with no folder there, the file beside
 * the configuration, and with no configuration, nothing.
 */
export function locateSigningIdentity(
  input: SigningIdentityLocationInput,
): SigningIdentityLocation | SigningIdentityUnavailable {
  if (input.flagPath !== undefined)
    return { kind: "located", path: input.flagPath, source: "flag" };
  if (input.configuredPath !== undefined)
    return {
      kind: "located",
      path: input.configuredPath,
      source: "configuration",
    };
  const folder = defaultSigningFolder(input);
  const besideConfiguration =
    input.configFile === undefined
      ? undefined
      : pathInFolder(
          configFileFolder(input.configFile),
          BESIDE_CONFIGURATION_IDENTITY_FILE_NAME,
        );
  if (folder.inImage && !isFolder(folder.folder))
    return besideConfiguration === undefined
      ? { kind: "unavailable", unmountedFolder: folder.folder }
      : {
          kind: "located",
          path: besideConfiguration,
          source: "besideConfiguration",
          folder,
          unmountedFolder: folder.folder,
        };
  const inFolder = signingFolderIdentityPath(folder, input.platform);
  const besideFound =
    besideConfiguration !== undefined && entryAt(besideConfiguration)
      ? besideConfiguration
      : undefined;
  if (besideFound !== undefined && !entryAt(inFolder))
    return {
      kind: "located",
      path: besideFound,
      source: "besideConfiguration",
      folder,
    };
  return {
    kind: "located",
    path: inFolder,
    source: "signingFolder",
    folder,
    ...(besideFound !== undefined &&
      input.compareCopies !== false &&
      !sameFileContent(inFolder, besideFound) && {
        alsoBesideConfiguration: besideFound,
      }),
  };
}

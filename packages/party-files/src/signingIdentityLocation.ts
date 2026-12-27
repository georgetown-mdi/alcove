import { existsSync, statSync } from "node:fs";
import path from "node:path";

import {
  configFileFolder,
  resolveWrittenPath,
} from "@alcove/cli-contract/config-paths";
import {
  BESIDE_CONFIGURATION_IDENTITY_FILE_NAME,
  defaultSigningFolder,
  locateSigningIdentity,
  SIGNING_IDENTITY_FILE_NAME,
  signingFolderIdentityPath,
} from "@alcove/cli-contract/signing-identity-location";
import type {
  SigningIdentityLocation as ContractSigningIdentityLocation,
  SigningIdentityLocationInput,
  SigningIdentitySource,
  SigningIdentityUnavailable,
} from "@alcove/cli-contract/signing-identity-location";
import { withCommandsToCopy } from "@alcove/errors/commandsToCopy";
import { UsageError } from "@alcove/errors/errors";
import {
  keepOperatorSuppliedText,
  messageWithOperatorText,
  operatorSuppliedText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import type { MessageWithOperatorText } from "@alcove/untrusted-text/operatorSuppliedText";

import { expandTilde } from "./fileUtils.ts";
import {
  configFileArgument,
  DEFAULT_CONFIG_PATH,
  shownPath,
  wholeCommandArgument,
} from "./commandLine.ts";
import { pathForSystem, systemRealPath } from "./realPath.ts";

const PATH_SEPARATORS = path.sep === "\\" ? /[\\/]+/ : /\/+/;

// The CLI's side of the shared rule for where the signing identity is
// (@alcove/cli-contract/signing-identity-location): the words a run uses to
// name the file it signs with, and the warnings and refusals a default
// location brings.

export type { SigningIdentityUnavailable };

/**
 * Where the signing identity is. A path the operator named is already
 * resolved by {@link locateOwnSigningIdentity}, and `namedAs` holds it as the
 * operator wrote it where that differs.
 */
export type SigningIdentityLocation = ContractSigningIdentityLocation & {
  namedAs?: string;
};

/**
 * What the operator reads about signing when an identity is first made: what
 * it is, and that it is optional.
 */
export const SIGNING_IDENTITY_EXPLAINED =
  "Your signing key is the private key that signs a receipt of each " +
  "exchange, so someone else can check later what you and your partner " +
  "agreed. It is optional: an exchange that does not sign still writes its " +
  "own record. A partner who signs refuses a partner who does not.";

const SOURCE_WORDS: Readonly<Record<SigningIdentitySource, string>> = {
  flag: "named by --identity-file",
  configuration: "named by signing.identity_file",
  signingFolder: "in your signing folder",
  besideConfiguration: "beside your configuration",
};

/** Where a resolved path came from, as a line naming the file says it. */
export function signingIdentitySourceWords(
  source: SigningIdentitySource,
): string {
  return SOURCE_WORDS[source];
}

/** Whether no flag or setting named the path. */
export function isDefaultLocation(location: SigningIdentityLocation): boolean {
  return (
    location.source === "signingFolder" ||
    location.source === "besideConfiguration"
  );
}

/**
 * This party's signing identity location: `--identity-file` (`flag`, a `~`
 * expanded), else `signing.identity_file` (`configured`, already resolved
 * against the configuration's folder), else a default one, with `configFile`
 * the configuration in use. A named path is resolved here, through the links
 * and `..` of its folders, so every command reads and writes the one place it
 * names. A link at the file's own name stays as named.
 */
export function locateOwnSigningIdentity(params: {
  flag?: string | undefined;
  configured?: string | undefined;
  configFile?: string | undefined;
  environment?: SigningIdentityLocationInput["environment"];
}): SigningIdentityLocation | SigningIdentityUnavailable {
  const located = locateSigningIdentity({
    ...(params.flag !== undefined && { flagPath: expandTilde(params.flag) }),
    ...(params.configured !== undefined && {
      configuredPath: expandTilde(params.configured),
    }),
    ...(params.configFile !== undefined && { configFile: params.configFile }),
    ...(params.environment !== undefined && {
      environment: params.environment,
    }),
  });
  if (
    located.kind !== "located" ||
    (located.source !== "flag" && located.source !== "configuration")
  )
    return located;
  const resolved = resolveNamedFile(located.path);
  return resolved === located.path
    ? located
    : { ...located, path: resolved, namedAs: located.path };
}

/**
 * The flag that has `alcove signing fingerprint` act on the key at `keyPath`,
 * for a command line a message prints: empty where the command, run from this
 * folder, uses that key with no flag, else `--config-file` for `configPath`,
 * the configuration whose key it is, or `--identity-file` where none is given.
 */
export function signingKeyArgument(
  keyPath: string,
  configPath?: string,
): string {
  if (!existsSync(DEFAULT_CONFIG_PATH)) {
    const unflagged = locateOwnSigningIdentity({});
    if (unflagged.kind === "located" && unflagged.path === keyPath) return "";
  }
  return configPath === undefined
    ? ` --identity-file=${wholeCommandArgument(keyPath)}`
    : configFileArgument(configPath);
}

/** The signing identity files of a party, for a run of a configuration. */
export interface OwnSigningIdentityFiles {
  /**
   * Where a signing run would read its key, whether or not a file is there:
   * the file `signing.identity_file` names, else the default location.
   */
  inUse?: string;
  /**
   * The places with a file at them, of the one `signing.identity_file` names,
   * the signing folder's, and the one beside the configuration.
   */
  present: readonly string[];
}

/**
 * The signing identity files this party has for a run of the configuration at
 * `configFile`, whether or not the run signs, with `configured` its
 * `signing.identity_file`, as written or resolved. Found by path alone, with
 * no file opened.
 */
export function ownSigningIdentityFiles(params: {
  configured?: string | undefined;
  configFile: string;
}): OwnSigningIdentityFiles {
  const { configured, configFile } = params;
  const folder = configFileFolder(configFile);
  const named =
    configured === undefined
      ? undefined
      : resolveNamedFile(expandTilde(resolveWrittenPath(folder, configured)));
  const located = locateSigningIdentity({
    ...(named !== undefined && { configuredPath: named }),
    configFile,
    compareCopies: false,
  });
  const places = [
    ...(named === undefined ? [] : [named]),
    signingFolderIdentityPath(defaultSigningFolder()),
    path.join(folder, BESIDE_CONFIGURATION_IDENTITY_FILE_NAME),
  ];
  return {
    ...(located.kind === "located" && { inUse: located.path }),
    present: [...new Set(places)].filter((place) => existsSync(place)),
  };
}

/** The line a signing run logs before it connects, naming the file. */
export function signingWithLine(location: SigningIdentityLocation): string {
  return `signing with ${shownPath(location.path)} (${signingIdentitySourceWords(
    location.source,
  )})`;
}

/** The line a verification run logs, naming the file that anchors this party's certificate. */
export function anchoringWithLine(location: SigningIdentityLocation): string {
  return `checking this party's certificate against ${shownPath(location.path)} (${signingIdentitySourceWords(
    location.source,
  )})`;
}

/**
 * What `alcove signing fingerprint` says once, when it creates the identity beside the
 * configuration for want of a mount at the image's signing folder: where the
 * file went, that a folder of its own is optional, and how to give it one.
 */
export function signingFolderOptionalNote(
  location: SigningIdentityLocation,
): string | undefined {
  if (location.unmountedFolder === undefined) return undefined;
  return (
    `Your signing key is beside your configuration because nothing is ` +
    `mounted at ` +
    `${shownPath(location.unmountedFolder)}. A folder of its own is optional. ` +
    `To give it one, mount a folder at ${shownPath(location.unmountedFolder)} ` +
    `and move the file into it, renamed to ${SIGNING_IDENTITY_FILE_NAME}.`
  );
}

/**
 * Warn, on every run that uses it, of a default location the operator should
 * know about: the identity is beside the configuration though the signing
 * folder is there, or a different identity is beside the configuration from
 * the one in the signing folder. An identity beside the configuration because
 * nothing is mounted at the image's folder draws no warning on a run.
 */
export function warnOfSigningIdentityLocation(
  location: SigningIdentityLocation,
  log: { warn: (message: string) => void },
): void {
  if (
    location.source === "besideConfiguration" &&
    location.folder !== undefined &&
    location.unmountedFolder === undefined
  ) {
    log.warn(
      location.folder.inImage
        ? "Your signing key is beside your configuration, at " +
            `${shownPath(location.path)}, not in the signing folder mounted at ` +
            `${shownPath(location.folder.folder)}. Move the file into that ` +
            `folder, renamed to ${SIGNING_IDENTITY_FILE_NAME}.`
        : "Your signing key is beside your configuration, at " +
            `${shownPath(location.path)}, not in your signing folder, ` +
            `${shownPath(location.folder.folder)}. Move it into your signing ` +
            `folder, renamed to ${SIGNING_IDENTITY_FILE_NAME}, or name it with ` +
            "signing.identity_file to keep it where it is.",
    );
  }
  if (location.alsoBesideConfiguration !== undefined)
    log.warn(
      `this run uses the signing key in your signing folder, ` +
        `${shownPath(location.path)}, and a different one is beside your ` +
        `configuration, at ${shownPath(location.alsoBesideConfiguration)}. ` +
        "Keep the one your partner pinned in your signing folder and remove " +
        "the other.",
    );
}

/**
 * The refusal of `alcove signing fingerprint` in the image with nothing at its
 * signing folder and no configuration: the identity would be written where
 * it is lost when the run ends.
 */
export function unavailableSigningIdentityError(
  unavailable: SigningIdentityUnavailable,
): UsageError {
  const message = messageWithOperatorText`nothing is mounted at ${operatorSuppliedText(
    unavailable.unmountedFolder,
  )} and no configuration was found, so there is nowhere to keep a signing key after this run ends; nothing was written. Mount a folder at ${operatorSuppliedText(
    unavailable.unmountedFolder,
  )}, or run this where your alcove.yaml is (or give --config-file) to keep it beside your configuration.`;
  return keepOperatorSuppliedText(new UsageError(message.text), message);
}

/**
 * The refusal to write a signing key to the identity file beside the
 * configuration where that file is inside a folder the exchange shares with
 * the partner. It states the configuration's own folder and not the shared
 * folder's text, which a partner's invitation may have written. `namedWith`
 * is how the command that makes the key takes another path.
 */
export function configurationInSharedFolderError(
  location: SigningIdentityLocation,
  namedWith = NAMED_WITH_EITHER,
): UsageError {
  const folder = path.dirname(location.path);
  const message = messageWithOperatorText`your signing key would be written beside your configuration, in ${operatorSuppliedText(
    path.isAbsolute(folder) ? folder : path.resolve(folder),
  )}. That folder is, or is inside, the shared folder, ${outsideSharedFolderRemedy(location, namedWith)}`;
  return keepOperatorSuppliedText(new UsageError(message.text), message);
}

const NAMED_WITH_EITHER = "signing.identity_file or --identity-file";

/** What a key in the shared folder risks, and where to keep it instead. */
function outsideSharedFolderRemedy(
  location: SigningIdentityLocation,
  namedWith: string,
): MessageWithOperatorText {
  const instead =
    location.unmountedFolder !== undefined
      ? messageWithOperatorText`Mount a folder at ${operatorSuppliedText(
          location.unmountedFolder,
        )} to keep it in`
      : messageWithOperatorText`Move the file into your signing folder, ${operatorSuppliedText(
          location.folder?.folder ?? "",
        )}, renamed to ${SIGNING_IDENTITY_FILE_NAME}`;
  return messageWithOperatorText`where your partner can read its private key and sign as you; nothing was written. ${instead}, or name a path outside the shared folder with ${namedWith}.`;
}

/**
 * `named` with its links followed and its `..` applied the way the operating
 * system reads it: the deepest existing part of the path is resolved through
 * its links, and what follows it, which names nothing yet, has its `.`, `..`
 * and repeated separators applied as written.
 */
export function resolveNamedPath(named: string): string {
  const absolute = pathForSystem(named);
  const { root } = path.parse(absolute);
  const parts = absolute
    .slice(root.length)
    .split(PATH_SEPARATORS)
    .filter((part) => part !== "" && part !== ".");
  for (let existing = parts.length; existing >= 0; existing -= 1) {
    let base: string;
    try {
      base = systemRealPath(root + parts.slice(0, existing).join(path.sep));
    } catch {
      continue;
    }
    return parts
      .slice(existing)
      .reduce(
        (resolved, part) =>
          part === ".." ? path.dirname(resolved) : path.join(resolved, part),
        base,
      );
  }
  return path.resolve(named);
}

/**
 * `named` with the folder it is in resolved by {@link resolveNamedPath} and
 * its own name kept, so a link at the identity file stays a link. Every
 * command that opens a path the operator named for a signing identity opens
 * this.
 */
export function resolveNamedFile(named: string): string {
  const name = path.basename(named);
  if (name === "" || name === "." || name === "..")
    return resolveNamedPath(named);
  return path.join(resolveNamedPath(path.dirname(named)), name);
}

/**
 * A signing identity file as a message names it: `typed`, as the operator
 * wrote it, and where `resolved` ({@link resolveNamedFile}) is another file
 * than `typed` writes, where it resolves to.
 */
export function namedIdentityFile(
  typed: string,
  resolved: string | undefined,
): MessageWithOperatorText {
  const expanded = expandTilde(typed);
  return resolved === undefined ||
    resolved === (path.isAbsolute(expanded) ? expanded : path.resolve(expanded))
    ? messageWithOperatorText`${operatorSuppliedText(typed)}`
    : messageWithOperatorText`${operatorSuppliedText(typed)} (which resolves to ${operatorSuppliedText(resolved)})`;
}

/**
 * The image's signing folder, where `location` is a path the operator named
 * that is the folder or lies under it while nothing is mounted there;
 * `undefined` otherwise, and always outside the image. Both paths are compared
 * after {@link resolveNamedPath}.
 */
export function unmountedSigningFolderHolding(
  location: SigningIdentityLocation,
  environment?: SigningIdentityLocationInput["environment"],
): string | undefined {
  if (location.source !== "flag" && location.source !== "configuration")
    return undefined;
  const folder = defaultSigningFolder(
    environment === undefined ? {} : { environment },
  );
  if (!folder.inImage) return undefined;
  try {
    if (statSync(folder.folder).isDirectory()) return undefined;
  } catch {
    // Nothing is there, which is the case this looks for.
  }
  const relative = path.relative(
    resolveNamedPath(folder.folder),
    resolveNamedPath(location.path),
  );
  return relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
    ? folder.folder
    : undefined;
}

/**
 * The refusal to write a signing key to a path the operator named under `unmountedFolder`, the image's signing folder with
 * nothing mounted at it, where the file is lost when the container is removed.
 */
export function identityInUnmountedFolderError(
  location: SigningIdentityLocation,
  unmountedFolder: string,
  namedWith = "signing.identity_file or --identity-file",
): UsageError {
  const named = location.namedAs ?? location.path;
  const resolved = resolveNamedPath(location.path);
  const message = messageWithOperatorText`your signing key would be written at ${operatorSuppliedText(
    named,
  )}${
    named === resolved
      ? ""
      : messageWithOperatorText`, which resolves to ${operatorSuppliedText(resolved)}`
  }, under ${operatorSuppliedText(
    unmountedFolder,
  )} where nothing is mounted, so it would be kept inside the container and lost when the container is removed; nothing was written. Mount a folder at ${operatorSuppliedText(
    unmountedFolder,
  )}, or name a path in a folder that is mounted with ${namedWith}.`;
  return keepOperatorSuppliedText(new UsageError(message.text), message);
}

/**
 * The command that makes the key a run of the configuration `configPath` signs
 * with, for the name `suppliedIdentity`, or without it the configuration's.
 */
export function makeSigningKeyCommand(
  configPath: string,
  suppliedIdentity: string | undefined,
): string {
  return (
    `alcove signing fingerprint${configFileArgument(configPath)}` +
    (suppliedIdentity === undefined
      ? ""
      : ` --identity=${wholeCommandArgument(suppliedIdentity)}`)
  );
}

/**
 * The refusal of a run that signs from a default location with no identity
 * there, with the `alcove signing fingerprint` command that makes one on a
 * line of its own. `configPath` is the configuration the run was given, and
 * `suppliedIdentity` the `--identity` it was given in place of the
 * configuration's name, if any.
 */
export function missingDefaultIdentityError(
  location: SigningIdentityLocation,
  configPath: string,
  suppliedIdentity?: string,
): UsageError {
  const message = messageWithOperatorText`signing is configured (mode: certificate) but no signing key was found at ${operatorSuppliedText(
    location.path,
  )}, ${signingIdentitySourceWords(location.source)}. Create one with the command below, then run this command again. If you lost the file a partner pinned, they must trust your new fingerprint on their side, from their refusal of it. Or set signing.mode to "none" to run unsigned.`;
  return withCommandsToCopy(
    keepOperatorSuppliedText(new UsageError(message.text), message),
    [makeSigningKeyCommand(configPath, suppliedIdentity)],
  );
}

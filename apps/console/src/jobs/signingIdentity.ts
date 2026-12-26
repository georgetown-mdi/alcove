import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  anchoredPath,
  resolveWrittenPath,
  settledPath,
} from "@alcove/cli-contract/config-paths";
import {
  defaultSigningFolder,
  locateSigningIdentity,
  sameFileContent,
} from "@alcove/cli-contract/signing-identity-location";
import { FINGERPRINT_OUTPUT_VERSION } from "@alcove/cli-contract";
import { FINGERPRINT_REGEX } from "@alcove/core/config/signing";
import { MAX_SIGNING_IDENTITY_DOCUMENT_BYTES } from "@alcove/core/records/signingIdentity";
import { MAX_TEXT_LENGTH } from "@alcove/linkage-terms/linkageTermsSchema";
import { parseBoundedJson } from "@alcove/untrusted-text/boundedJson";

import {
  JOB_FILE_NAMES,
  SIGNING_CERTIFICATE_FILE_NAME,
  SIGNING_IDENTITY_FILE_NAME,
} from "@alcove/console-job-api/intentSchemas";

import {
  WORKDIR_MODE,
  jobFileExists,
  jobPathPresent,
  jobTargetPresent,
  resolveWorkdirFile,
} from "./workdir";
import { identityFlag, runCapturedCliChild } from "./capturedCliChild";
import { linkTargetOrAsNamed, resolveMountPath } from "./mountBrowse";
import { readBoundedMountedBytes } from "./boundedMountedFile";

import type { InPlaceSigningIdentity } from "@alcove/console-job-api/disclosedConfiguration";
import type { JobSigningIdentityLocation } from "@alcove/console-job-api/intentSchemas";

import type { CapturedChildStop } from "./capturedCliChild";

/**
 * The console's signing-identity driver. It spawns the CLI's `signing
 * fingerprint` subcommand -- the same binary the exchange runs -- rather than
 * re-implementing key generation, certificate binding, or the fingerprint
 * digest. What the console shows of an identity file is that command's
 * answer.
 *
 * The command is create-or-reuse (`apps/cli/src/commands/fingerprint.ts`),
 * a read where no name is given ({@link readSigningKey}), or `--upgrade` at
 * the console's default location; the console never passes `--force`.
 *
 * The child prints its result as the `--json` line (`@alcove/cli-contract`,
 * `FingerprintOutput`), decoded as untrusted input with each fingerprint
 * re-validated against core's canonical regex; stderr is discarded (it can
 * name filesystem paths), and the child is watchdog-bounded.
 */

export { SIGNING_CERTIFICATE_FILE_NAME };

/**
 * A fixed-name file's absolute path in the console's mounted data root,
 * resolved through the same containment check a job artifact's path takes
 * ({@link resolveWorkdirFile}) rather than joined. Both names below are
 * server constants; a null resolution is a caller bug and throws here
 * rather than falling back to a path outside the mount.
 */
function mountFilePath(dataRoot: string, name: string): string {
  const filePath = resolveWorkdirFile(dataRoot, name);
  if (filePath === null)
    throw new Error(`${name} did not resolve inside the mounted data root`);
  return filePath;
}

/**
 * The signing identity file's absolute path under `dataRoot`, the console's
 * single mounted working directory.
 */
export function signingIdentityPath(dataRoot: string): string {
  return mountFilePath(dataRoot, SIGNING_IDENTITY_FILE_NAME);
}

/** The console's default signing identity ({@link defaultSigningIdentity}). */
export interface DefaultSigningIdentity {
  path: string;
  /** Whether it is in the signing folder rather than the working folder. */
  inSigningFolder: boolean;
  /** Whether that signing folder is the one the image names, which a person
   * mounts, rather than a folder of the account's own. */
  folderInImage: boolean;
  /** Whether it is in the signing folder while the working folder holds a
   * different one. */
  alsoInWorkingFolder: boolean;
}

/**
 * The signing identity this console reads and creates where the operator
 * picked no location: the one the CLI uses for the working folder's
 * `alcove.yaml` where that file names none ({@link locateSigningIdentity}).
 * Read per call, since a key can appear, or a folder be mounted, between one
 * request and the next.
 */
export function defaultSigningIdentity(
  dataRoot: string,
): DefaultSigningIdentity {
  const located = locateSigningIdentity({
    configFile: path.resolve(dataRoot, JOB_FILE_NAMES.config),
    environment: process.env,
  });
  if (located.kind === "located" && located.source === "signingFolder")
    return {
      path: path.resolve(located.path),
      inSigningFolder: true,
      folderInImage: located.folder?.inImage === true,
      alsoInWorkingFolder: located.alsoBesideConfiguration !== undefined,
    };
  return {
    path: signingIdentityPath(dataRoot),
    inSigningFolder: false,
    folderInImage: false,
    alsoInWorkingFolder: false,
  };
}

/**
 * The signing folder of the account's own that the default signing identity is
 * in, which is made owner-only before a key is written there. Undefined where
 * the default is in the working folder, or in the folder the image names, which
 * a person mounts.
 */
export function ownerOnlySigningFolder(dataRoot: string): string | undefined {
  const {
    path: identityPath,
    inSigningFolder,
    folderInImage,
  } = defaultSigningIdentity(dataRoot);
  return inSigningFolder && !folderInImage
    ? path.dirname(identityPath)
    : undefined;
}

/**
 * Every path the console's own signing identity can be at: the working
 * folder's, and the signing folder's where that is the default. What refuses
 * or leaves out the identity covers each.
 */
export function consoleSigningIdentityPaths(dataRoot: string): Array<string> {
  const { path: defaultPath, inSigningFolder } =
    defaultSigningIdentity(dataRoot);
  return [
    signingIdentityPath(dataRoot),
    ...(inSigningFolder ? [defaultPath] : []),
  ];
}

/**
 * Whether an entry of `folder` is the signing identity in the signing
 * folder, which a listing to pick a credential from leaves out. Never where
 * the default is the working folder's, whose fixed name those listings know.
 */
export function signingFolderIdentityEntryTest(
  dataRoot: string,
  folder: string,
): (name: string) => boolean {
  const { path: defaultPath, inSigningFolder } =
    defaultSigningIdentity(dataRoot);
  if (!inSigningFolder) return () => false;
  const identity = realOrLexicalPath(defaultPath);
  return (name) => realOrLexicalPath(path.join(folder, name)) === identity;
}

/**
 * `filePath` with its links resolved: the real path of what is there, else the
 * real path of its directory joined with its name, else the absolute path as
 * written where neither is there ({@link anchoredPath}).
 */
function realOrLexicalPath(filePath: string): string {
  try {
    return fs.realpathSync.native(filePath);
  } catch {
    try {
      return path.join(
        fs.realpathSync.native(path.dirname(filePath)),
        path.basename(filePath),
      );
    } catch {
      return anchoredPath(filePath);
    }
  }
}

/**
 * Whether a configuration's `signing.identity_file`, as the file spells it,
 * names the identity at `identityPath`. The path is resolved as the CLI
 * resolves it ({@link resolveWrittenPath}): a relative one from
 * `configFolder`, the folder holding the configuration the run reads, and a
 * `~` one from the home directory. Both sides are compared as real paths
 * ({@link realOrLexicalPath}), so a file naming the identity through a linked
 * mount names it.
 */
export function namesSigningIdentity(
  identityFile: string,
  identityPath: string,
  configFolder: string,
): boolean {
  return (
    realOrLexicalPath(resolveWrittenPath(configFolder, identityFile)) ===
    realOrLexicalPath(identityPath)
  );
}

/**
 * Which of the console's own identity locations a configuration's
 * `signing.identity_file` names, as a location the receipts card can hold: the
 * default, the working folder's own key where that is not the default, or a
 * path in the signing folder or the secrets mount that resolves to the same
 * file, spelled relative to that folder as the file spells it where it can be,
 * else as its real path is. Undefined for any other path. A relative path is
 * taken from `mounts.dataRoot`, the folder of the configuration the console
 * runs in place ({@link namesSigningIdentity}).
 */
export function consoleSigningIdentityLocation(
  identityFile: string,
  mounts: { dataRoot: string; secretsDir: string | undefined },
): InPlaceSigningIdentity["consoleLocation"] {
  const { dataRoot, secretsDir } = mounts;
  const names = (identityPath: string): boolean =>
    namesSigningIdentity(identityFile, identityPath, dataRoot);
  if (names(defaultSigningIdentity(dataRoot).path)) return { mount: "folder" };
  if (names(signingIdentityPath(dataRoot))) return { mount: "workingFolder" };
  const inSigningFolder = subPathNaming(
    identityFile,
    defaultSigningFolder().folder,
    dataRoot,
  );
  if (inSigningFolder !== undefined)
    return { mount: "signingFolder", subPath: inSigningFolder };
  const inSecrets =
    secretsDir === undefined
      ? undefined
      : subPathNaming(identityFile, secretsDir, dataRoot);
  return inSecrets === undefined
    ? undefined
    : { mount: "secrets", subPath: inSecrets };
}

/** The path under `folder` that resolves to the file `identityFile` names
 * ({@link consoleSigningIdentityLocation}), or undefined where none does. */
function subPathNaming(
  identityFile: string,
  folder: string,
  dataRoot: string,
): Array<string> | undefined {
  const written = settledPath(resolveWrittenPath(dataRoot, identityFile));
  const spellings: Array<[string, string]> = [
    [path.resolve(folder), path.resolve(written)],
    [realOrLexicalPath(folder), realOrLexicalPath(written)],
  ];
  for (const [root, file] of spellings) {
    const relative = path.relative(root, file);
    if (
      relative === "" ||
      relative === ".." ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    )
      continue;
    const subPath = relative.split(path.sep);
    const resolved = resolveMountPath(folder, subPath);
    if (
      resolved !== null &&
      namesSigningIdentity(identityFile, resolved.absolutePath, dataRoot)
    )
      return subPath;
  }
  return undefined;
}

/**
 * The exported certificate's absolute path in the mounted data root -- always
 * there, never beside the identity file. The operator may keep the identity in
 * a read-only mount of its own, where an export would fail; the data root is
 * the one directory the console writes to, and the certificate is the artifact
 * they are meant to find and hand over.
 */
export function signingCertificatePath(dataRoot: string): string {
  return mountFilePath(dataRoot, SIGNING_CERTIFICATE_FILE_NAME);
}

/**
 * The directories a signing identity file sits in: the one its name is in and,
 * where the name is a link, the one the file it names is in
 * ({@link linkTargetOrAsNamed}, as a picked location is resolved).
 *
 * What a partner syncs is a directory, and a sync of either can copy the key,
 * so the checks against the shared folders compare both.
 */
export function signingIdentityDirectories(
  identityPath: string,
): Array<string> {
  const files = [identityPath, linkTargetOrAsNamed(identityPath)];
  return [...new Set(files.map((file) => path.dirname(file)))];
}

/**
 * Whether a signing identity file is at the given path. The warning about a
 * key in a shared folder is about a file that is there: with no identity yet,
 * a file-sync exchange over its directory publishes no key.
 *
 * Presence, never readability ({@link jobPathPresent}): a key the console's own
 * uid cannot open is a key the partner's sync copies all the same.
 */
export function signingIdentityExists(identityPath: string): boolean {
  return jobPathPresent(identityPath);
}

/**
 * Whether an identity file is at the end of the given path, following a symlink
 * to its target ({@link jobTargetPresent}).
 *
 * The question a READ of a location the operator picked asks. The presence test
 * above counts a link, since it is about a key the partner's sync copies; a
 * read has the opposite need -- a link with nothing at its end is nothing to
 * read, and counting it present hands the create-or-reuse child a name it would
 * create THROUGH, into whatever directory the link points at.
 */
export function signingIdentityTargetExists(identityPath: string): boolean {
  return jobTargetPresent(identityPath);
}

/**
 * Why a configured identity location does not name a file on this console. The
 * message names the field and a shape reason only, never a resolved path or a
 * mount name, on the discipline every authoring rejection keeps.
 */
export class SigningIdentityLocationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SigningIdentityLocationError";
  }
}

/**
 * The absolute path of the signing identity file this console reads, from the
 * operator's configured location.
 *
 * An absent `location` is the console's default
 * ({@link defaultSigningIdentity}), which is where the identity is created on
 * demand. A location in the signing folder or the secrets mount is resolved
 * server-side against that folder -- admitted segment by segment, the parent
 * re-confined by
 * realpath -- and the file it names need NOT exist: whether an identity is
 * there is the caller's question to ask and the operator's to answer, since
 * the console creates nothing there apart from the
 * file-removed-between-check-and-read exception a read-only mount closes.
 *
 * @throws {SigningIdentityLocationError} when the console has no secrets mount
 *   for a location in it, or the segments do not resolve inside the folder.
 */
export function resolveSigningIdentityPath(args: {
  dataRoot: string;
  secretsDir: string | undefined;
  location: JobSigningIdentityLocation | undefined;
}): string {
  const { dataRoot, location } = args;
  if (location === undefined) return defaultSigningIdentity(dataRoot).path;
  if (location.mount === "workingFolder") return signingIdentityPath(dataRoot);
  const inSigningFolder = location.mount === "signingFolder";
  const folder = inSigningFolder
    ? defaultSigningFolder().folder
    : args.secretsDir;
  if (folder === undefined)
    throw new SigningIdentityLocationError(
      "identityLocation names the secrets mount, which is not configured on " +
        "this console",
    );
  const resolved = resolveMountPath(folder, location.subPath);
  if (resolved === null)
    throw new SigningIdentityLocationError(
      "identityLocation.subPath does not name a path in the " +
        (inSigningFolder ? "signing folder" : "secrets mount"),
    );
  return resolved.absolutePath;
}

/** A signing identity file the console knows, as the working folder's own, the
 * signing folder's, or the file a location names. */
export type KnownSigningIdentity = "workingFolder" | "signingFolder" | "picked";

/** Which known signing identity a file is, and whether it is the one an
 * exchange signs with: that file, or a copy of it. */
export interface KnownSigningIdentityUse {
  place: KnownSigningIdentity;
  /** Absent where the console cannot tell which key a kept file names. */
  signs?: boolean;
  /** Set where a kept file names the key the exchange signs with, so a new one
   * has to be named there. */
  namedInFile?: true;
}

/**
 * The signing identity a kept `alcove.yaml` signs with: the file it names, as
 * it spells it, the default where it names none, or `unknown` where the console
 * cannot tell.
 */
export type KeptFileSigningIdentity =
  | { kind: "named"; identityFile: string }
  | { kind: "default" }
  | { kind: "unknown" };

/**
 * The signing identity files that are there among those the console knows: the
 * one `location` names, and its own ({@link consoleSigningIdentityPaths}),
 * keeping the names `isListed` takes. A file two of them name is reported once,
 * under the first name taken. An exchange signs with the one `keptFile` states,
 * for a run over a kept file, else the one `location` names, or the default; a
 * copy is told by its content, as {@link locateSigningIdentity} tells one.
 */
export function presentSigningIdentities(args: {
  dataRoot: string;
  secretsDir: string | undefined;
  location: JobSigningIdentityLocation | undefined;
  keptFile?: KeptFileSigningIdentity;
  isListed: (identityPath: string) => boolean;
}): Array<KnownSigningIdentityUse> {
  const { dataRoot, location, keptFile, isListed } = args;
  const locatedPath = resolveSigningIdentityPath(args);
  const standard = defaultSigningIdentity(dataRoot);
  const known: Array<{ place: KnownSigningIdentity; path: string }> = [
    { place: "workingFolder", path: signingIdentityPath(dataRoot) },
    ...(standard.inSigningFolder
      ? [{ place: "signingFolder" as const, path: standard.path }]
      : []),
    ...(location !== undefined
      ? [{ place: "picked" as const, path: locatedPath }]
      : []),
  ];
  const signingPath =
    keptFile === undefined
      ? locatedPath
      : keptFile.kind === "named"
        ? resolveWrittenPath(dataRoot, keptFile.identityFile)
        : keptFile.kind === "default"
          ? standard.path
          : undefined;
  const signingReal =
    signingPath === undefined ? undefined : realOrLexicalPath(signingPath);
  const seen = new Set<string>();
  return known.flatMap(({ place, path: identityPath }) => {
    const real = realOrLexicalPath(identityPath);
    if (
      seen.has(real) ||
      !signingIdentityExists(identityPath) ||
      !isListed(identityPath)
    )
      return [];
    seen.add(real);
    if (signingPath === undefined) return [{ place }];
    const signs =
      real === signingReal || sameFileContent(identityPath, signingPath);
    return [
      {
        place,
        signs,
        ...(signs && keptFile?.kind === "named" && { namedInFile: true }),
      },
    ];
  });
}

/**
 * Refuse an export path that resolves to the identity file itself, matching
 * the CLI's own `--export-certificate` guard
 * (`apps/cli/src/commands/fingerprint.ts`): overwriting it would destroy the
 * private key and every partner pin.
 *
 * Comparison is lexical on resolved paths: the export's `rename()` replaces
 * a symlink rather than following it, so only a path naming the identity
 * file itself needs catching.
 */
export function assertExportPathDistinct(
  identityPath: string,
  exportPath: string,
): void {
  if (path.resolve(exportPath) === path.resolve(identityPath))
    throw new Error(
      "the certificate export path is the signing identity file itself; " +
        "exporting there would overwrite the private key with the public " +
        "certificate",
    );
}

/**
 * The server-side watchdog for a fingerprint child. Key generation and a file
 * write are fast and local -- there is no network leg at all -- so the budget is
 * generous rather than tuned, and its only job is to keep a wedged child from
 * holding the endpoint open. The SIGTERM-then-SIGKILL escalation it feeds belongs
 * to the shared spawn boundary ({@link runCapturedCliChild}); only the budget is
 * this driver's.
 */
const FINGERPRINT_SIGTERM_MS = 15_000;
/** The grace before the watchdog escalates SIGTERM to SIGKILL. */
const FINGERPRINT_SIGKILL_GRACE_MS = 5_000;

/**
 * The cap on the line the child prints, in UTF-16 code units: the longest name
 * the CLI binds with every unit a six-character `\uXXXX` escape, and room for
 * the other members.
 */
const FINGERPRINT_STDOUT_CAP = 6 * MAX_TEXT_LENGTH + 1024;

/**
 * The reconciled outcome of a fingerprint attempt:
 * - `ok`: identity created or loaded, fingerprint read. `created`
 *   distinguishes the two; `certificateExported` is true only when an
 *   export was requested and the child exited cleanly. `boundIdentity` is the
 *   party name the identity is bound to, as the child states it. A reused
 *   identity keeps the name it was created with, which the label this request
 *   sent does not rebind, so it is the only way the console can tell the run's
 *   agreed terms and the certificate apart. `upgradable` is set where the
 *   child reported that `alcove signing fingerprint --upgrade` can add an
 *   ML-DSA-87 key. `replacedFingerprint` is set where an upgrade replaced the
 *   identity, and names the one it replaced. An upgrade whose child did not
 *   succeed after replacing the identity file is `ok` too, with
 *   `certificateExportFailed` set where an export was asked for
 *   ({@link failedUpgradeResult}).
 * - `refused`: the CLI exited 64 (usage error). The request is schema-valid
 *   and every path is server-composed, so the cause is a condition in the
 *   console's mounted working directory (an unreadable or unparsable
 *   identity file, a create/delete race, a failed certificate-export
 *   write, or a malformed default `alcove.yaml`; see
 *   {@link runSigningFingerprint}) -- not distinguishable here since stderr
 *   is discarded, so all are reported as one category. An upgrade answers it
 *   only as {@link failedUpgradeResult} allows.
 * - `sharedFolder`: no child ran. The identity would have been written into
 *   a folder the exchange the request is for shares with the partner
 *   ({@link JobManager.resolveSigningFingerprint}).
 * - `openExchange`: no child ran. The identity would have been written into a
 *   folder shared by another exchange, the one open on this console.
 * - `absent`: no child ran. The operator configured an identity location of
 *   their own and nothing is at it. The console creates an identity only at
 *   its default location, so a configured one is read and its absence
 *   reported ({@link JobManager.resolveSigningFingerprint}).
 * - `timeout`: the watchdog killed the child.
 * - `error`: any other non-zero exit, no valid fingerprint line, the child
 *   could not be spawned, or a failed upgrade whose outcome is not known.
 */
export type SigningFingerprintResult =
  | {
      kind: "ok";
      fingerprint: string;
      created: boolean;
      certificateExported: boolean;
      boundIdentity: string;
      upgradable?: true;
      replacedFingerprint?: string;
      certificateExportFailed?: true;
    }
  | { kind: "refused" }
  | { kind: "sharedFolder" }
  | { kind: "openExchange" }
  | { kind: "absent" }
  | { kind: "timeout" }
  | { kind: "error" };

/** What the console reads off the child's `--json` line. */
export interface FingerprintReport {
  fingerprint: string;
  boundIdentity: string;
  upgradable: boolean;
  replacedFingerprint?: string;
}

/**
 * Decode the child's stdout as the one `alcove signing fingerprint --json`
 * line, or undefined unless it is a single line holding the version this
 * reader takes, a canonical fingerprint, a `boundIdentity` that is not empty,
 * a boolean `upgradable`, and either no `replacedFingerprint` or a canonical
 * one other than the fingerprint.
 * A field this reader does not know is ignored.
 *
 * @internal exported for testing
 */
export function parseFingerprintStdout(
  stdout: string,
): FingerprintReport | undefined {
  const line = stdout.endsWith("\n") ? stdout.slice(0, -1) : stdout;
  if (line.length === 0 || line.includes("\n")) return undefined;
  let parsed: unknown;
  try {
    parsed = parseBoundedJson(line);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    return undefined;
  const {
    version,
    fingerprint,
    boundIdentity,
    upgradable,
    replacedFingerprint,
  } = parsed as Record<string, unknown>;
  if (
    version !== FINGERPRINT_OUTPUT_VERSION ||
    typeof fingerprint !== "string" ||
    !FINGERPRINT_REGEX.test(fingerprint) ||
    typeof boundIdentity !== "string" ||
    boundIdentity.length === 0 ||
    typeof upgradable !== "boolean"
  )
    return undefined;
  const report = { fingerprint, boundIdentity, upgradable };
  if (replacedFingerprint === undefined) return report;
  return typeof replacedFingerprint === "string" &&
    FINGERPRINT_REGEX.test(replacedFingerprint) &&
    replacedFingerprint !== fingerprint
    ? { ...report, replacedFingerprint }
    : undefined;
}

/**
 * Reconcile the fingerprint child's exit. Exit 64 is the CLI's usage-error code,
 * reported as the actionable `refused` rather than a generic failure -- what that
 * category covers, and why its causes are not told apart, is on
 * {@link SigningFingerprintResult}. `stdout` is undefined when the read overflowed
 * the cap.
 *
 * @internal exported for testing
 */
export function reconcileFingerprintExit(
  code: number | null,
  stdout: string | undefined,
  context: { created: boolean; exportRequested: boolean },
): SigningFingerprintResult {
  if (code === 64) return { kind: "refused" };
  if (code !== 0 || stdout === undefined) return { kind: "error" };
  const report = parseFingerprintStdout(stdout);
  if (report === undefined) return { kind: "error" };
  return {
    kind: "ok",
    fingerprint: report.fingerprint,
    created: context.created,
    certificateExported: context.exportRequested,
    boundIdentity: report.boundIdentity,
    ...(report.upgradable && { upgradable: true as const }),
    ...(report.replacedFingerprint !== undefined && {
      replacedFingerprint: report.replacedFingerprint,
    }),
  };
}

/**
 * What a fingerprint run does: create-or-reuse under the operator's identity
 * label, or upgrade the identity there, which keeps the label it has.
 */
export type FingerprintAction =
  { identityLabel: string; upgrade?: false } | { upgrade: true };

/**
 * The argv a fingerprint run drives: a fixed template, with `--json` so the
 * result is the contract line, plus two server-composed absolute paths and
 * the operator's identity label, or `--upgrade` in its place. Each
 * value-bearing flag is a single `--flag=value` token so a `-`-leading label
 * cannot be misparsed by yargs as its own flag; the label is quoted
 * ({@link identityFlag}) so none reads as absent for the working folder's
 * `alcove.yaml` to supply.
 *
 * No `--config-file`: the CLI falls back to `./alcove.yaml` relative to
 * the child's cwd, bounded by the pinned `cwd` ({@link runSigningFingerprint}).
 * No `--force`.
 *
 * @internal exported for testing
 */
export function fingerprintArgv(
  args: {
    binaryPath: string;
    identityPath: string;
    exportPath?: string;
  } & FingerprintAction,
): Array<string> {
  return [
    ...signingKeyReadArgv(args),
    args.upgrade === true ? "--upgrade" : identityFlag(args.identityLabel),
    ...(args.exportPath !== undefined
      ? [`--export-certificate=${args.exportPath}`]
      : []),
  ];
}

/**
 * The argv that reads the identity at `identityPath` and gives no name to
 * bind a new one to.
 *
 * @internal exported for testing
 */
export function signingKeyReadArgv(args: {
  binaryPath: string;
  identityPath: string;
}): Array<string> {
  return [
    args.binaryPath,
    "signing",
    "fingerprint",
    "--json",
    `--identity-file=${args.identityPath}`,
  ];
}

/** What a fingerprint child is run with, whichever argv it is given. */
interface FingerprintChildRun {
  binaryPath: string;
  identityPath: string;
  childEnv?: NodeJS.ProcessEnv;
  sigtermMs?: number;
  sigkillGraceMs?: number;
  stop?: CapturedChildStop;
}

/** Run a fingerprint child in `cwd` through the shared captured-child
 * boundary, under this driver's budgets and cap. */
function spawnFingerprintChild(
  args: FingerprintChildRun,
  argv: Array<string>,
  cwd: string,
): ReturnType<typeof runCapturedCliChild> {
  return runCapturedCliChild({
    argv,
    cwd,
    ...(args.childEnv !== undefined ? { childEnv: args.childEnv } : {}),
    stdoutCap: FINGERPRINT_STDOUT_CAP,
    sigtermMs: args.sigtermMs ?? FINGERPRINT_SIGTERM_MS,
    sigkillGraceMs: args.sigkillGraceMs ?? FINGERPRINT_SIGKILL_GRACE_MS,
    ...(args.stop !== undefined ? { stop: args.stop } : {}),
  });
}

/**
 * What a read of a signing key finds: its public facts, `absent` where
 * nothing is at the path, and `unreadable` where the command did not answer
 * for the file there: it refused it, failed, ran out of time, or printed no
 * line this reader takes.
 */
export type SigningKeyRead =
  | { kind: "ok"; fingerprint: string; boundIdentity: string }
  | { kind: "absent" }
  | { kind: "unreadable" };

/**
 * The public facts of the signing key at `args.identityPath`, as `alcove
 * signing fingerprint --json` states them. The command makes a key where none
 * is there and it has a name to bind, so nothing is run where no file is
 * there, and the child runs in a new empty folder: no `alcove.yaml` there
 * gives it a name, for a file removed since the check, or refuses the read.
 */
export async function readSigningKey(
  args: FingerprintChildRun,
): Promise<SigningKeyRead> {
  const identityPath = path.resolve(args.identityPath);
  if (!signingIdentityTargetExists(identityPath)) return { kind: "absent" };
  if (args.stop?.signal.aborted === true) return { kind: "unreadable" };
  let emptyFolder: string;
  try {
    emptyFolder = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-key-read-"));
  } catch {
    return { kind: "unreadable" };
  }
  try {
    const outcome = await spawnFingerprintChild(
      args,
      signingKeyReadArgv({ binaryPath: args.binaryPath, identityPath }),
      emptyFolder,
    );
    if (
      outcome.kind !== "exited" ||
      outcome.code !== 0 ||
      outcome.stdout === undefined
    )
      return { kind: "unreadable" };
    const report = parseFingerprintStdout(outcome.stdout);
    return report === undefined
      ? { kind: "unreadable" }
      : {
          kind: "ok",
          fingerprint: report.fingerprint,
          boundIdentity: report.boundIdentity,
        };
  } finally {
    fs.rmSync(emptyFolder, { recursive: true, force: true });
  }
}

/**
 * Spawn the CLI's `signing fingerprint` subcommand against the console's
 * mounted identity file and reconcile its outcome via the shared spawn boundary
 * ({@link runCapturedCliChild}): array argv with no shell, capped stdout,
 * discarded stderr, and the watchdog. This driver owns the argv, the two
 * budgets, and the exit-to-result mapping.
 *
 * `created` is read from the identity file before and after the child runs
 * ({@link signingIdentityDigest}), not from its stderr banner, which this
 * boundary discards: the child makes a new key where the file was removed after
 * the caller found it. The bound party name, whether the identity can be
 * upgraded, and the fingerprint a successful upgrade replaced are the child's
 * own report on its `--json` line. An upgrade's child that does not succeed prints no line, so the key is
 * read before every upgrade and again after one that failed
 * ({@link failedUpgradeResult}).
 *
 * The child's cwd is `dataRoot` rather than inherited, and rather than the
 * identity's own directory: an inherited cwd would let an unmounted
 * `alcove.yaml` decide the CLI's default config lookup, and the identity's
 * directory is the operator's secrets mount whenever they configured a
 * location of their own, which would make a document there the child's
 * config. The data root is created if missing, owner-only, and so is
 * `ownerOnlyFolder`, where given: the command makes no folder owner-only for a
 * path `--identity-file` names. An existing folder keeps its mode.
 *
 * @throws {Error} synchronously, before any child spawns, when the export
 *   path names the identity file ({@link assertExportPathDistinct}) -- a
 *   caller bug, not a run outcome; the manager's `async` wrapper turns it
 *   into a rejection for its own callers.
 */
export function runSigningFingerprint(
  args: SigningFingerprintRun,
): Promise<SigningFingerprintResult> {
  if (args.exportPath !== undefined)
    assertExportPathDistinct(args.identityPath, args.exportPath);
  const childCwd = path.resolve(args.dataRoot);
  try {
    fs.mkdirSync(childCwd, { recursive: true, mode: WORKDIR_MODE });
  } catch {
    // A mount path occupied by a regular file returns a result kind rather
    // than rejecting: the endpoint reconciles kinds, and the one rejection this
    // driver raises is the export-path caller bug above.
    return Promise.resolve({ kind: "error" });
  }
  if (args.ownerOnlyFolder !== undefined)
    try {
      fs.mkdirSync(args.ownerOnlyFolder, {
        recursive: true,
        mode: WORKDIR_MODE,
      });
    } catch {
      // The child cannot write there either, and its exit is the answer.
    }
  return runFingerprintChild(args, childCwd);
}

/** The digest of the identity file at `identityPath`, or undefined where no
 * regular file of an identity's size can be read there. */
function signingIdentityDigest(identityPath: string): string | undefined {
  const read = readBoundedMountedBytes(
    identityPath,
    MAX_SIGNING_IDENTITY_DOCUMENT_BYTES,
  );
  return read.outcome === "read"
    ? createHash("sha256").update(read.bytes).digest("hex")
    : undefined;
}

/** The inputs of {@link runSigningFingerprint}. */
type SigningFingerprintRun = FingerprintChildRun & {
  dataRoot: string;
  exportPath?: string;
  /** A folder to make owner-only where it is not there
   * ({@link ownerOnlySigningFolder}). */
  ownerOnlyFolder?: string;
} & FingerprintAction;

/**
 * The result for an upgrade child that did not succeed, from the key as read
 * before it and as read now. The CLI replaces the identity before it writes
 * the certificate export, so an export that fails exits non-zero with the
 * identity changed: two fingerprints that differ are the upgraded result.
 * `failed` stands where the two are the same, or no file was there either
 * time. Any other pair leaves the outcome unknown, which is `error` unless the
 * child timed out.
 */
async function failedUpgradeResult(
  args: SigningFingerprintRun,
  before: SigningKeyRead,
  failed: SigningFingerprintResult,
): Promise<SigningFingerprintResult> {
  const after = await readSigningKey(args);
  if (before.kind === "ok" && after.kind === "ok") {
    if (after.fingerprint === before.fingerprint) return failed;
    return {
      kind: "ok",
      fingerprint: after.fingerprint,
      created: false,
      certificateExported: false,
      boundIdentity: after.boundIdentity,
      replacedFingerprint: before.fingerprint,
      ...(args.exportPath !== undefined && {
        certificateExportFailed: true as const,
      }),
    };
  }
  if (before.kind === "absent" && after.kind === "absent") return failed;
  return failed.kind === "timeout" ? failed : { kind: "error" };
}

/** The child half of {@link runSigningFingerprint}, once its checks passed. */
async function runFingerprintChild(
  args: SigningFingerprintRun,
  childCwd: string,
): Promise<SigningFingerprintResult> {
  const before = args.upgrade === true ? await readSigningKey(args) : undefined;
  if (args.stop?.signal.aborted === true) return { kind: "error" };

  const wasThere = jobFileExists(args.identityPath);
  const digestBefore = signingIdentityDigest(args.identityPath);
  const outcome = await spawnFingerprintChild(
    args,
    fingerprintArgv(args),
    childCwd,
  );
  const digestAfter = signingIdentityDigest(args.identityPath);
  const created =
    args.upgrade !== true &&
    (!wasThere || (digestAfter !== undefined && digestAfter !== digestBefore));
  if (outcome.kind === "spawnFailed") return { kind: "error" };
  const result: SigningFingerprintResult =
    outcome.kind === "timedOut"
      ? { kind: "timeout" }
      : reconcileFingerprintExit(outcome.code, outcome.stdout, {
          created,
          exportRequested: args.exportPath !== undefined,
        });
  return before === undefined || result.kind === "ok"
    ? result
    : failedUpgradeResult(args, before, result);
}

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  anchoredPath,
  resolveWrittenPath,
  settledPath,
} from "@alcove/cli-contract/config-paths";
import { FINGERPRINT_OUTPUT_VERSION } from "@alcove/cli-contract";
import { FINGERPRINT_REGEX } from "@alcove/core/config/signing";
import { HANDOFF_SIGNING_IDENTITY_PLACEHOLDER } from "@alcove/printed-run-commands/handoffBindPaths";
import { MAX_SIGNING_IDENTITY_DOCUMENT_BYTES } from "@alcove/core/records/signingIdentity";
import { MAX_TEXT_LENGTH } from "@alcove/linkage-terms/linkageTermsSchema";
import { locateSigningIdentity } from "@alcove/cli-contract/signing-identity-location";
import { parseBoundedJson } from "@alcove/untrusted-text/boundedJson";
import { parseSensitiveYaml } from "@alcove/document-schema/sensitiveFile";

import {
  JOB_FILE_NAMES,
  SIGNING_IDENTITY_FILE_NAME,
} from "@alcove/console-job-api/intentSchemas";

import {
  MAX_CONFIGURATION_FILE_BYTES,
  readBoundedMountedBytes,
  readBoundedMountedFile,
} from "./boundedMountedFile";
import {
  WORKDIR_MODE,
  jobFileExists,
  jobPathPresent,
  jobTargetPresent,
  resolveWorkdirFile,
} from "./workdir";
import { identityFlag, runCapturedCliChild } from "./capturedCliChild";
import { linkTargetOrAsNamed, resolveMountPath } from "./mountBrowse";

import type { InPlaceSigningIdentity } from "@alcove/console-job-api/disclosedConfiguration";
import type { JobSigningIdentityLocation } from "@alcove/console-job-api/intentSchemas";
import type { PartnerOriginText } from "@alcove/untrusted-text/partnerOriginText";

import type { CapturedChildStop } from "./capturedCliChild";

/**
 * The console's signing-identity driver. It spawns the CLI's `signing
 * fingerprint` subcommand -- the same binary the exchange runs -- rather than
 * re-implementing key generation, certificate binding, or the fingerprint
 * digest. What the console shows of an identity file is that command's
 * answer.
 *
 * The command is create-or-reuse (`apps/cli/src/commands/fingerprint.ts`), and
 * a read where no name is given ({@link readSigningKeyAt}); the console never
 * passes `--force`.
 *
 * The child prints its result as the `--json` line (`@alcove/cli-contract`,
 * `FingerprintOutput`), decoded as untrusted input with each fingerprint
 * re-validated against core's canonical regex; stderr is discarded where the
 * command can create (it can name filesystem paths) and kept as the reason of a
 * refused read, and the child is watchdog-bounded.
 */

/**
 * A fixed-name file's absolute path in the console's mounted data root,
 * resolved through the same containment check a job artifact's path takes
 * ({@link resolveWorkdirFile}) rather than joined. `name` is a
 * server constant; a null resolution is a caller bug and throws here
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

function isMapping(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The `signing.identity_file` the working folder's `alcove.yaml` states now, as
 * it spells it, under either spelling of the key and in any signing mode. Read
 * without the schema, so a key named in a file the console refuses to open is
 * covered too. Undefined where the file names none, names the hand-off's
 * placeholder, or cannot be read as YAML.
 */
export function namedIdentityFile(dataRoot: string): string | undefined {
  const read = readBoundedMountedFile(
    path.resolve(dataRoot, JOB_FILE_NAMES.config),
    MAX_CONFIGURATION_FILE_BYTES,
  );
  if (read.outcome !== "read") return undefined;
  let document: unknown;
  try {
    document = parseSensitiveYaml(read.source, "exchange configuration");
  } catch {
    return undefined;
  }
  const signing = isMapping(document) ? document.signing : undefined;
  if (!isMapping(signing)) return undefined;
  const written = signing.identity_file ?? signing.identityFile;
  return typeof written === "string" &&
    written !== "" &&
    written !== HANDOFF_SIGNING_IDENTITY_PLACEHOLDER
    ? written
    : undefined;
}

/** The absolute path `identityFile` names, as the CLI run in the working folder
 * resolves the `signing.identity_file` of its `alcove.yaml`
 * ({@link resolveWrittenPath}). */
function namedIdentityPath(identityFile: string, dataRoot: string): string {
  return settledPath(resolveWrittenPath(path.resolve(dataRoot), identityFile));
}

/**
 * Every path a signing identity of this party can be at: the working folder's
 * fixed name, the signing folder's where that is the default, and the file the
 * working folder's `alcove.yaml` names. What refuses or leaves out the identity
 * covers each.
 */
export function consoleSigningIdentityPaths(dataRoot: string): Array<string> {
  const { path: defaultPath, inSigningFolder } =
    defaultSigningIdentity(dataRoot);
  const named = namedIdentityFile(dataRoot);
  return [
    signingIdentityPath(dataRoot),
    ...(inSigningFolder ? [defaultPath] : []),
    ...(named !== undefined ? [namedIdentityPath(named, dataRoot)] : []),
  ];
}

/**
 * Whether an entry of `folder` is one of this party's signing identities
 * ({@link consoleSigningIdentityPaths}), which a listing to pick another file
 * from leaves out. The paths are read once, for every entry of one listing.
 */
export function signingIdentityEntryTest(
  dataRoot: string,
  folder: string,
): (name: string) => boolean {
  const identities = new Set(
    consoleSigningIdentityPaths(dataRoot).map(realOrLexicalPath),
  );
  return (name) => identities.has(realOrLexicalPath(path.join(folder, name)));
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
 * The location the receipts card holds for the file a configuration's
 * `signing.identity_file` names: the default; a path in the secrets mount that
 * resolves to the same file, as a pick there is held, spelled relative to that
 * folder as the file spells it where it can be, else as its real path is; or
 * the setting itself. A relative path is taken from `mounts.dataRoot`, the
 * folder of the configuration the console runs in place
 * ({@link namesSigningIdentity}).
 */
export function consoleSigningIdentityLocation(
  identityFile: string,
  mounts: { dataRoot: string; secretsDir: string | undefined },
): InPlaceSigningIdentity["consoleLocation"] {
  const { dataRoot, secretsDir } = mounts;
  if (
    namesSigningIdentity(
      identityFile,
      defaultSigningIdentity(dataRoot).path,
      dataRoot,
    )
  )
    return { mount: "folder" };
  const inSecrets =
    secretsDir === undefined
      ? undefined
      : subPathNaming(identityFile, secretsDir, dataRoot);
  return inSecrets === undefined
    ? { mount: "configuration", identityFile }
    : { mount: "secrets", subPath: inSecrets };
}

/** The path under `folder` that resolves to the file `identityFile` names
 * ({@link consoleSigningIdentityLocation}), or undefined where none does. */
function subPathNaming(
  identityFile: string,
  folder: string,
  dataRoot: string,
): Array<string> | undefined {
  const written = namedIdentityPath(identityFile, dataRoot);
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
 * The question a READ asks. The presence test above counts a link, since it is
 * about a key the partner's sync copies; a link with nothing at its end is
 * nothing to read.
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

/** A `configuration` location names a file `alcove.yaml` does not name now. The
 * message is for the operator. */
export class NamedSigningIdentityChangedError extends SigningIdentityLocationError {
  constructor() {
    super(
      "The alcove.yaml in your working folder no longer names the signing " +
        "key file this page read from it. Open the configuration again, then " +
        "try again.",
    );
    this.name = "NamedSigningIdentityChangedError";
  }
}

/**
 * The absolute path of the signing identity file this console reads, from the
 * operator's configured location.
 *
 * An absent `location` is the console's default
 * ({@link defaultSigningIdentity}), which is where the identity is created on
 * demand. A `configuration` one is the file `alcove.yaml` names now, wherever
 * that is, as the CLI resolves it; the request's own spelling is only compared
 * with the file's. One in the secrets mount is resolved server-side against
 * that folder -- admitted segment by segment, the parent re-confined by
 * realpath. The file need not exist: whether an identity is there is the
 * caller's question to ask, since the console creates nothing at either.
 *
 * @throws {NamedSigningIdentityChangedError} when `alcove.yaml` does not name
 *   the location's `identityFile`.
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
  if (location.mount === "configuration") {
    if (namedIdentityFile(dataRoot) !== location.identityFile)
      throw new NamedSigningIdentityChangedError();
    return namedIdentityPath(location.identityFile, dataRoot);
  }
  if (args.secretsDir === undefined)
    throw new SigningIdentityLocationError(
      "identityLocation names the secrets mount, which is not configured on " +
        "this console",
    );
  const resolved = resolveMountPath(args.secretsDir, location.subPath);
  if (resolved === null)
    throw new SigningIdentityLocationError(
      "identityLocation.subPath does not name a path in the secrets mount",
    );
  return resolved.absolutePath;
}

/** A signing identity file the console knows, as the working folder's own, the
 * signing folder's, the one `alcove.yaml` names, or one picked in the secrets
 * mount. */
export type KnownSigningIdentity =
  "workingFolder" | "signingFolder" | "configuration" | "picked";

/** A signing identity file that is there. */
export interface PresentSigningIdentity {
  place: KnownSigningIdentity;
}

/**
 * The signing identity files that are there among those the console knows: its
 * own and the one `alcove.yaml` names, whether or not it is open
 * ({@link consoleSigningIdentityPaths}), and the one `location` picks, keeping
 * the names `isListed` takes. A file two of them name is reported once, under
 * the first name taken.
 */
export function presentSigningIdentities(args: {
  dataRoot: string;
  secretsDir: string | undefined;
  location: JobSigningIdentityLocation | undefined;
  isListed: (identityPath: string) => boolean;
}): Array<PresentSigningIdentity> {
  const { dataRoot, location, isListed } = args;
  const standard = defaultSigningIdentity(dataRoot);
  const named = namedIdentityFile(dataRoot);
  const known: Array<PresentSigningIdentity & { path: string }> = [
    { place: "workingFolder", path: signingIdentityPath(dataRoot) },
    ...(standard.inSigningFolder
      ? [{ place: "signingFolder" as const, path: standard.path }]
      : []),
    ...(named !== undefined
      ? [
          {
            place: "configuration" as const,
            path: namedIdentityPath(named, dataRoot),
          },
        ]
      : []),
    ...(location?.mount === "secrets"
      ? [{ place: "picked" as const, path: resolveSigningIdentityPath(args) }]
      : []),
  ];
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
    return [{ place }];
  });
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
 *   distinguishes the two. `boundIdentity` is the
 *   party name the identity is bound to, as the child states it. A reused
 *   identity keeps the name it was created with, which the label this request
 *   sent does not rebind, so it is the only way the console can tell the run's
 *   agreed terms and the certificate apart.
 * - `refused`: the CLI exited 64 (usage error). At the default location the
 *   request is schema-valid and every path is server-composed, so the cause is
 *   a condition in the console's mounted working directory (an unreadable or
 *   unparsable identity file, a create/delete race, or a malformed default
 *   `alcove.yaml`; see {@link runSigningFingerprint}) -- not distinguishable
 *   here since stderr is discarded, so all are reported as one category. For a
 *   read, `stderrTail` is the CLI's own reason, which names the file.
 * - `sharedFolder`: no child ran. The identity would have been written into
 *   a folder the exchange the request is for shares with the partner
 *   ({@link JobManager.resolveSigningFingerprint}).
 * - `openExchange`: no child ran. The identity would have been written into a
 *   folder shared by another exchange, the one open on this console.
 * - `absent`: no child ran. The request names an identity location and nothing
 *   is at it. The console creates an identity only at its default location, so
 *   any other is read and its absence reported ({@link readSigningKeyAt}).
 * - `timeout`: the watchdog killed the child.
 * - `error`: any other non-zero exit, no valid fingerprint line, or the child
 *   could not be spawned.
 */
export type SigningFingerprintResult =
  | {
      kind: "ok";
      fingerprint: string;
      created: boolean;
      boundIdentity: string;
    }
  | { kind: "refused"; stderrTail?: PartnerOriginText | null }
  | { kind: "sharedFolder" }
  | { kind: "openExchange" }
  | { kind: "absent" }
  | { kind: "timeout" }
  | { kind: "error" };

/** What the console reads off the child's `--json` line. */
export interface FingerprintReport {
  fingerprint: string;
  boundIdentity: string;
}

/**
 * Decode the child's stdout as the one `alcove signing fingerprint --json`
 * line, or undefined unless it is a single line holding the version this
 * reader takes, a canonical fingerprint, and a `boundIdentity` that is not
 * empty.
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
  const { version, fingerprint, boundIdentity } = parsed as Record<
    string,
    unknown
  >;
  if (
    version !== FINGERPRINT_OUTPUT_VERSION ||
    typeof fingerprint !== "string" ||
    !FINGERPRINT_REGEX.test(fingerprint) ||
    typeof boundIdentity !== "string" ||
    boundIdentity.length === 0
  )
    return undefined;
  return { fingerprint, boundIdentity };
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
  context: { created: boolean },
): SigningFingerprintResult {
  if (code === 64) return { kind: "refused" };
  if (code !== 0 || stdout === undefined) return { kind: "error" };
  const report = parseFingerprintStdout(stdout);
  if (report === undefined) return { kind: "error" };
  return {
    kind: "ok",
    fingerprint: report.fingerprint,
    created: context.created,
    boundIdentity: report.boundIdentity,
  };
}

/**
 * The argv a fingerprint run drives: a fixed template, with `--json` so the
 * result is the contract line, plus a server-composed absolute path and
 * the operator's identity label. Each value-bearing flag is a single
 * `--flag=value` token so a `-`-leading label cannot be misparsed by yargs as
 * its own flag; the label is quoted ({@link identityFlag}) so none reads as
 * absent for the working folder's `alcove.yaml` to supply.
 *
 * No `--config-file`: the CLI falls back to `./alcove.yaml` relative to
 * the child's cwd, bounded by the pinned `cwd` ({@link runSigningFingerprint}).
 * No `--force`.
 *
 * @internal exported for testing
 */
export function fingerprintArgv(args: {
  binaryPath: string;
  identityPath: string;
  identityLabel: string;
}): Array<string> {
  return [...signingKeyReadArgv(args), identityFlag(args.identityLabel)];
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
  { keepStderr }: { keepStderr?: true } = {},
): ReturnType<typeof runCapturedCliChild> {
  return runCapturedCliChild({
    argv,
    cwd,
    ...(args.childEnv !== undefined ? { childEnv: args.childEnv } : {}),
    stdoutCap: FINGERPRINT_STDOUT_CAP,
    sigtermMs: args.sigtermMs ?? FINGERPRINT_SIGTERM_MS,
    sigkillGraceMs: args.sigkillGraceMs ?? FINGERPRINT_SIGKILL_GRACE_MS,
    ...(args.stop !== undefined ? { stop: args.stop } : {}),
    ...(keepStderr !== undefined ? { keepStderr } : {}),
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
 * Read the signing key at `args.identityPath` with `alcove signing fingerprint
 * --json`, making none. The command makes a key where none is there and it has
 * a name to bind, so nothing is run where no file is there, no name is given,
 * and the child runs in a new empty folder: no `alcove.yaml` there gives it a
 * name, for a file removed since the check, or refuses the read.
 */
export async function readSigningKeyAt(
  args: FingerprintChildRun,
): Promise<SigningFingerprintResult> {
  const identityPath = path.resolve(args.identityPath);
  if (!signingIdentityTargetExists(identityPath)) return { kind: "absent" };
  if (args.stop?.signal.aborted === true) return { kind: "error" };
  let emptyFolder: string;
  try {
    emptyFolder = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-key-read-"));
  } catch {
    return { kind: "error" };
  }
  try {
    const outcome = await spawnFingerprintChild(
      args,
      signingKeyReadArgv({ binaryPath: args.binaryPath, identityPath }),
      emptyFolder,
      { keepStderr: true },
    );
    if (outcome.kind === "spawnFailed") return { kind: "error" };
    if (outcome.kind === "timedOut") return { kind: "timeout" };
    const result = reconcileFingerprintExit(outcome.code, outcome.stdout, {
      created: false,
    });
    return result.kind === "refused"
      ? { ...result, stderrTail: outcome.stderrTail ?? null }
      : result;
  } finally {
    fs.rmSync(emptyFolder, { recursive: true, force: true });
  }
}

/** {@link readSigningKeyAt} as the accept page takes it: the key's public
 * facts, or whether there is none or none the command answered for. */
export async function readSigningKey(
  args: FingerprintChildRun,
): Promise<SigningKeyRead> {
  const result = await readSigningKeyAt(args);
  switch (result.kind) {
    case "ok":
      return {
        kind: "ok",
        fingerprint: result.fingerprint,
        boundIdentity: result.boundIdentity,
      };
    case "absent":
      return { kind: "absent" };
    default:
      return { kind: "unreadable" };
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
 * ({@link signingIdentityBytes}), not from its stderr banner, which this
 * boundary discards: the child makes a new key where the file was removed after
 * the caller found it. The bound party name is the child's own report on its
 * `--json` line.
 *
 * The child's cwd is `dataRoot` rather than inherited: an inherited cwd would
 * let an unmounted `alcove.yaml` decide the CLI's default config lookup. The
 * data root is created if missing, owner-only, and so is
 * `ownerOnlyFolder`, where given: the command makes no folder owner-only for a
 * path `--identity-file` names. An existing folder keeps its mode.
 */
export function runSigningFingerprint(
  args: SigningFingerprintRun,
): Promise<SigningFingerprintResult> {
  const childCwd = path.resolve(args.dataRoot);
  try {
    fs.mkdirSync(childCwd, { recursive: true, mode: WORKDIR_MODE });
  } catch {
    // A mount path occupied by a regular file returns a result kind rather
    // than rejecting: the endpoint reconciles kinds.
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

/** The bytes of the identity file at `identityPath`, or undefined where no
 * regular file of an identity's size can be read there. */
function signingIdentityBytes(identityPath: string): Buffer | undefined {
  const read = readBoundedMountedBytes(
    identityPath,
    MAX_SIGNING_IDENTITY_DOCUMENT_BYTES,
  );
  return read.outcome === "read" ? read.bytes : undefined;
}

/** The inputs of {@link runSigningFingerprint}. */
type SigningFingerprintRun = FingerprintChildRun & {
  dataRoot: string;
  identityLabel: string;
  /** A folder to make owner-only where it is not there
   * ({@link ownerOnlySigningFolder}). */
  ownerOnlyFolder?: string;
};

/** The child half of {@link runSigningFingerprint}, once its checks passed. */
async function runFingerprintChild(
  args: SigningFingerprintRun,
  childCwd: string,
): Promise<SigningFingerprintResult> {
  const wasThere = jobFileExists(args.identityPath);
  const bytesBefore = signingIdentityBytes(args.identityPath);
  const outcome = await spawnFingerprintChild(
    args,
    fingerprintArgv(args),
    childCwd,
  );
  const bytesAfter = signingIdentityBytes(args.identityPath);
  const created =
    !wasThere ||
    (bytesBefore !== undefined &&
      bytesAfter !== undefined &&
      !bytesAfter.equals(bytesBefore));
  if (outcome.kind === "spawnFailed") return { kind: "error" };
  return outcome.kind === "timedOut"
    ? { kind: "timeout" }
    : reconcileFingerprintExit(outcome.code, outcome.stdout, {
        created,
      });
}

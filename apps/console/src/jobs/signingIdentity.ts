import fs from "node:fs";
import path from "node:path";

import {
  anchoredPath,
  resolveWrittenPath,
  settledPath,
} from "@alcove/cli-contract/config-paths";
import {
  certificateFromIdentityDocument,
  computeCertificateFingerprint,
} from "@alcove/core/records/signingIdentity";
import { FINGERPRINT_OUTPUT_VERSION } from "@alcove/cli-contract";
import { FINGERPRINT_REGEX } from "@alcove/core/config/signing";
import { locateSigningIdentity } from "@alcove/cli-contract/signing-identity-location";
import { parseBoundedJson } from "@alcove/untrusted-text/boundedJson";
import { parseSensitiveJson } from "@alcove/document-schema/sensitiveFile";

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

import type { InPlaceSigningIdentity } from "@alcove/console-job-api/disclosedConfiguration";
import type { JobSigningIdentityLocation } from "@alcove/console-job-api/intentSchemas";
import type { SigningCertificate } from "@alcove/core/records/signingIdentity";

import type { CapturedChildStop } from "./capturedCliChild";

/**
 * The console's signing-identity driver. It spawns the CLI's `identity
 * fingerprint` subcommand -- the same binary the exchange runs -- rather than
 * re-implementing key generation, certificate binding, or the fingerprint
 * digest.
 *
 * The command is create-or-reuse (`apps/cli/src/commands/fingerprint.ts`),
 * or `--upgrade` at the console's default location; the console never passes
 * `--force`.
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
 * single mounted working directory: the default everywhere but on Windows
 * ({@link defaultSigningIdentity}).
 */
export function signingIdentityPath(dataRoot: string): string {
  return mountFilePath(dataRoot, SIGNING_IDENTITY_FILE_NAME);
}

/** The console's default signing identity ({@link defaultSigningIdentity}). */
export interface DefaultSigningIdentity {
  path: string;
  /** Whether it is in the account's signing folder rather than the working
   * folder. */
  inAccountFolder: boolean;
  /** Whether it is in the account's signing folder while the working folder
   * holds a different one. */
  alsoInWorkingFolder: boolean;
}

/**
 * The signing identity this console reads and creates where the operator
 * picked no location. On Windows, the one the CLI uses for the working
 * folder's `alcove.yaml` ({@link locateSigningIdentity}): the account's signing
 * folder, or the working folder's key while that folder has none. Elsewhere,
 * the working folder's. Read per call, since a key can appear between one
 * request and the next.
 */
export function defaultSigningIdentity(
  dataRoot: string,
): DefaultSigningIdentity {
  if (process.platform === "win32") {
    const located = locateSigningIdentity({
      configFile: path.resolve(dataRoot, JOB_FILE_NAMES.config),
      environment: process.env,
    });
    if (located.kind === "located" && located.source === "signingFolder")
      return {
        path: path.resolve(located.path),
        inAccountFolder: true,
        alsoInWorkingFolder: located.alsoBesideConfiguration !== undefined,
      };
  }
  return {
    path: signingIdentityPath(dataRoot),
    inAccountFolder: false,
    alsoInWorkingFolder: false,
  };
}

/**
 * Every path the console's own signing identity can be at: the working
 * folder's, and the account's where that is the default. What refuses or
 * leaves out the identity covers each.
 */
export function consoleSigningIdentityPaths(dataRoot: string): Array<string> {
  const { path: defaultPath, inAccountFolder } =
    defaultSigningIdentity(dataRoot);
  return [
    signingIdentityPath(dataRoot),
    ...(inAccountFolder ? [defaultPath] : []),
  ];
}

/**
 * Whether an entry of `folder` is the signing identity in the account's
 * folder, which a listing to pick a credential from leaves out. Never where
 * the default is the working folder's, whose fixed name those listings know.
 */
export function accountSigningIdentityEntryTest(
  dataRoot: string,
  folder: string,
): (name: string) => boolean {
  const { path: defaultPath, inAccountFolder } =
    defaultSigningIdentity(dataRoot);
  if (!inAccountFolder) return () => false;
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
 * default, or the secrets-mount path that resolves to the same
 * file, spelled relative to the mount as the file spells it where it can be,
 * else as its real path is. Undefined for any other path. A relative path is
 * taken from `mounts.dataRoot`, the folder of the configuration the console
 * runs in place ({@link namesSigningIdentity}).
 */
export function consoleSigningIdentityLocation(
  identityFile: string,
  mounts: { dataRoot: string; secretsDir: string | undefined },
): InPlaceSigningIdentity["consoleLocation"] {
  const written = settledPath(
    resolveWrittenPath(mounts.dataRoot, identityFile),
  );
  if (
    namesSigningIdentity(
      identityFile,
      defaultSigningIdentity(mounts.dataRoot).path,
      mounts.dataRoot,
    )
  )
    return { mount: "folder" };
  const { secretsDir } = mounts;
  if (secretsDir === undefined) return undefined;
  const spellings: Array<[string, string]> = [
    [path.resolve(secretsDir), path.resolve(written)],
    [realOrLexicalPath(secretsDir), realOrLexicalPath(written)],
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
    const resolved = resolveMountPath(secretsDir, subPath);
    if (
      resolved !== null &&
      namesSigningIdentity(identityFile, resolved.absolutePath, mounts.dataRoot)
    )
      return { mount: "secrets", subPath };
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
 * Whether a signing identity file is at the given path. The private key the
 * pre-run refusal is about is a file that is there or is not: with no identity
 * yet, a file-sync exchange over its directory publishes no key.
 *
 * Presence, never readability ({@link jobPathPresent}): a key the console's own
 * uid cannot open is a key the partner's sync copies all the same, so an
 * unreadable identity file must refuse the run rather than be treated as absent.
 */
export function signingIdentityExists(identityPath: string): boolean {
  return jobPathPresent(identityPath);
}

/**
 * Whether an identity file is at the end of the given path, following a symlink
 * to its target ({@link jobTargetPresent}).
 *
 * The question a READ of a location the operator picked asks. The refusal above
 * keeps counting a link, since it is about a key the partner's sync copies; a
 * read has the opposite need -- a link with nothing at its end is nothing to
 * read, and counting it present hands the create-or-reuse child a name it would
 * create THROUGH, into whatever directory the link points at.
 */
export function signingIdentityTargetExists(identityPath: string): boolean {
  return jobTargetPresent(identityPath);
}

/**
 * The party name the signing identity at `identityPath` is bound to, or
 * undefined when this console cannot read one there: no file, an unreadable
 * one, a document of an unrecognized format, or a certificate that does not
 * validate.
 *
 * Read for one question -- whether the identity this run would sign under is
 * bound to the party the agreed terms name -- and it answers that question with
 * a value, never with a verdict: undefined means "nothing to compare", never
 * "the two agree". The run's own refusal at identity load
 * (`assertIdentityMatchesAgreedTerms`, `apps/cli`) stays the authority on
 * whether a diverging run may proceed.
 *
 * The CERTIFICATE half of the file, on the terms the CLI's own
 * `loadSigningCertificate` reads it (`packages/party-files/src/signingIdentityFile.ts`):
 * the version literal around the certificate is checked so an unrecognized
 * format is not mined for one, and the private key beside it is never imported.
 * The document holds that key, so it is parsed through the sensitive-file
 * chokepoint, which reports path-only.
 *
 * Both loaders are driven over one set of documents
 * (`packages/core/src/testing/records/signingIdentityDocuments.ts`, this leg `apps/console/test/unit/jobs/boundIdentityParity.test.ts`), so a
 * document the CLI comes to refuse is not left reported here as a name.
 */
export async function readBoundIdentity(
  identityPath: string,
): Promise<string | undefined> {
  return (await readIdentityCertificate(identityPath))?.identity;
}

/**
 * The certificate of the signing identity at `identityPath`, read as
 * {@link readBoundIdentity} reads it, or undefined where none can be read.
 */
/** What {@link readDefaultSigningKey} finds. */
export type DefaultSigningKeyRead =
  | { kind: "ok"; fingerprint: string; boundIdentity: string }
  | { kind: "absent" }
  | { kind: "unreadable" };

/** The public facts of the signing key at the console's default location
 * ({@link defaultSigningIdentity}). It makes no key and starts no child. */
export async function readDefaultSigningKey(
  dataRoot: string,
): Promise<DefaultSigningKeyRead> {
  const { path: identityPath } = defaultSigningIdentity(dataRoot);
  if (!signingIdentityTargetExists(identityPath)) return { kind: "absent" };
  const certificate = await readIdentityCertificate(identityPath);
  const fingerprint = await fingerprintOf(certificate);
  return certificate === undefined || fingerprint === undefined
    ? { kind: "unreadable" }
    : { kind: "ok", fingerprint, boundIdentity: certificate.identity };
}

async function readIdentityCertificate(
  identityPath: string,
): Promise<SigningCertificate | undefined> {
  let document: unknown;
  try {
    document = parseSensitiveJson(
      fs.readFileSync(identityPath, "utf8"),
      `signing identity at ${identityPath}`,
    );
  } catch {
    return undefined;
  }
  try {
    return await certificateFromIdentityDocument(document);
  } catch {
    return undefined;
  }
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
 * demand. A location the
 * operator picked in the secrets browse is resolved server-side against
 * `secretsDir` -- admitted segment by segment, the parent re-confined by
 * realpath -- and the file it names need NOT exist: whether an identity is
 * there is the caller's question to ask and the operator's to answer, since
 * the console creates nothing there apart from the
 * file-removed-between-check-and-read exception a read-only mount closes.
 *
 * @throws {SigningIdentityLocationError} when the console has no secrets mount,
 *   or the segments do not resolve inside it.
 */
export function resolveSigningIdentityPath(args: {
  dataRoot: string;
  secretsDir: string | undefined;
  location: JobSigningIdentityLocation | undefined;
}): string {
  if (args.location === undefined)
    return defaultSigningIdentity(args.dataRoot).path;
  if (args.secretsDir === undefined)
    throw new SigningIdentityLocationError(
      "identityLocation names the secrets mount, which is not configured on " +
        "this console",
    );
  const resolved = resolveMountPath(args.secretsDir, args.location.subPath);
  if (resolved === null)
    throw new SigningIdentityLocationError(
      "identityLocation.subPath does not name a path in the secrets mount",
    );
  return resolved.absolutePath;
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
 * The reconciled outcome of a fingerprint attempt:
 * - `ok`: identity created or loaded, fingerprint read. `created`
 *   distinguishes the two; `certificateExported` is true only when an
 *   export was requested and the child exited cleanly. `boundIdentity` is the
 *   party name the identity is bound to, absent when the file names none this
 *   console can read ({@link readBoundIdentity}). It is the value a reused
 *   identity was bound to when it was created, which the label this request
 *   sent does not rebind, so it is the only way the console can tell the run's
 *   agreed terms and the certificate apart. `upgradable` is set where the
 *   child reported that `alcove identity fingerprint --upgrade` can add an
 *   ML-DSA-87 key. `replacedFingerprint` is set where an upgrade replaced the
 *   identity, and names the one it replaced. An upgrade whose child did not
 *   succeed after replacing the identity file is `ok` too, with
 *   `certificateExportFailed` set where an export was asked for
 *   ({@link upgradedDespiteFailure}).
 * - `refused`: the CLI exited 64 (usage error). The request is schema-valid
 *   and every path is server-composed, so the cause is a condition in the
 *   console's mounted working directory (an unreadable or unparsable
 *   identity file, a create/delete race, a failed certificate-export
 *   write, or a malformed default `alcove.yaml`; see
 *   {@link runSigningFingerprint}) -- not distinguishable here since stderr
 *   is discarded, so all are reported as one category.
 * - `syncing`: no child ran. Creating the identity would have written the
 *   private key into a folder a live file-drop exchange is syncing to the
 *   partner ({@link JobManager.resolveSigningFingerprint}).
 * - `absent`: no child ran. The operator configured an identity location of
 *   their own and nothing is at it. The console creates an identity only at
 *   its default location, so a configured one is read and its absence
 *   reported ({@link JobManager.resolveSigningFingerprint}).
 * - `timeout`: the watchdog killed the child.
 * - `error`: any other non-zero exit, no valid fingerprint line, or the
 *   child could not be spawned.
 */
export type SigningFingerprintResult =
  | {
      kind: "ok";
      fingerprint: string;
      created: boolean;
      certificateExported: boolean;
      boundIdentity?: string;
      upgradable?: true;
      replacedFingerprint?: string;
      certificateExportFailed?: true;
    }
  | { kind: "refused" }
  | { kind: "syncing" }
  | { kind: "absent" }
  | { kind: "timeout" }
  | { kind: "error" };

/** What the console reads off the child's `--json` line. */
export interface FingerprintReport {
  fingerprint: string;
  upgradable: boolean;
  replacedFingerprint?: string;
}

/**
 * Decode the child's stdout as the one `alcove identity fingerprint --json`
 * line, or undefined unless it is a single line holding the version this
 * reader takes, a canonical fingerprint, a boolean `upgradable`, and either
 * no `replacedFingerprint` or a canonical one other than the fingerprint.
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
  const { version, fingerprint, upgradable, replacedFingerprint } =
    parsed as Record<string, unknown>;
  if (
    version !== FINGERPRINT_OUTPUT_VERSION ||
    typeof fingerprint !== "string" ||
    !FINGERPRINT_REGEX.test(fingerprint) ||
    typeof upgradable !== "boolean"
  )
    return undefined;
  if (replacedFingerprint === undefined) return { fingerprint, upgradable };
  return typeof replacedFingerprint === "string" &&
    FINGERPRINT_REGEX.test(replacedFingerprint) &&
    replacedFingerprint !== fingerprint
    ? { fingerprint, upgradable, replacedFingerprint }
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
    args.binaryPath,
    "identity",
    "fingerprint",
    "--json",
    `--identity-file=${args.identityPath}`,
    args.upgrade === true ? "--upgrade" : identityFlag(args.identityLabel),
    ...(args.exportPath !== undefined
      ? [`--export-certificate=${args.exportPath}`]
      : []),
  ];
}

/** The fingerprint of `certificate`, or undefined where there is none. */
async function fingerprintOf(
  certificate: SigningCertificate | undefined,
): Promise<string | undefined> {
  return certificate === undefined
    ? undefined
    : await computeCertificateFingerprint(certificate);
}

/**
 * Spawn the CLI's `identity fingerprint` subcommand against the console's
 * mounted identity file and reconcile its outcome via the shared spawn boundary
 * ({@link runCapturedCliChild}): array argv with no shell, capped stdout,
 * discarded stderr, and the watchdog. This driver owns the argv, the two
 * budgets, and the exit-to-result mapping.
 *
 * `created` is read from the identity file's presence before the child
 * runs, not from its stderr banner, which this boundary discards. The bound
 * party name is read from the file after it ({@link readBoundIdentity}), and a
 * file that names none this console can read leaves the field absent rather
 * than failing an attempt the child completed. Whether the identity can be
 * upgraded, and the fingerprint a successful upgrade replaced, are the
 * child's own report on its `--json` line. The file's fingerprint is read
 * before an upgrade's child only for a child that did not succeed
 * ({@link upgradedDespiteFailure}), which prints no line.
 *
 * The child's cwd is `dataRoot` rather than inherited, and rather than the
 * identity's own directory: an inherited cwd would let an unmounted
 * `alcove.yaml` decide the CLI's default config lookup, and the identity's
 * directory is the operator's secrets mount whenever they configured a
 * location of their own, which would make a document there the child's
 * config. The data root is created if missing, owner-only.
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
  const created = !jobFileExists(args.identityPath);
  const childCwd = path.resolve(args.dataRoot);
  try {
    fs.mkdirSync(childCwd, { recursive: true, mode: WORKDIR_MODE });
  } catch {
    // A mount path occupied by a regular file returns a result kind rather
    // than rejecting: the endpoint reconciles kinds, and the one rejection this
    // driver raises is the export-path caller bug above.
    return Promise.resolve({ kind: "error" });
  }
  return runFingerprintChild(args, childCwd, created);
}

/** The inputs of {@link runSigningFingerprint}. */
type SigningFingerprintRun = {
  binaryPath: string;
  dataRoot: string;
  identityPath: string;
  exportPath?: string;
  childEnv?: NodeJS.ProcessEnv;
  sigtermMs?: number;
  sigkillGraceMs?: number;
  stop?: CapturedChildStop;
} & FingerprintAction;

/**
 * The upgraded result for an upgrade child that did not succeed, where it
 * had already replaced the identity file: the CLI replaces the identity
 * before it writes the certificate export, so an export that fails exits
 * non-zero with the identity changed. Undefined where the file is as it was.
 */
async function upgradedDespiteFailure(
  args: SigningFingerprintRun,
  fingerprintBefore: string | undefined,
): Promise<SigningFingerprintResult | undefined> {
  if (args.upgrade !== true || fingerprintBefore === undefined)
    return undefined;
  const certificate = await readIdentityCertificate(args.identityPath);
  const fingerprint = await fingerprintOf(certificate);
  if (
    certificate === undefined ||
    fingerprint === undefined ||
    fingerprint === fingerprintBefore
  )
    return undefined;
  return {
    kind: "ok",
    fingerprint,
    created: false,
    certificateExported: false,
    boundIdentity: certificate.identity,
    replacedFingerprint: fingerprintBefore,
    ...(args.exportPath !== undefined && {
      certificateExportFailed: true as const,
    }),
  };
}

/** The child half of {@link runSigningFingerprint}, once its checks passed. */
async function runFingerprintChild(
  args: SigningFingerprintRun,
  childCwd: string,
  created: boolean,
): Promise<SigningFingerprintResult> {
  const fingerprintBefore =
    args.upgrade === true
      ? await fingerprintOf(await readIdentityCertificate(args.identityPath))
      : undefined;

  const outcome = await runCapturedCliChild({
    argv: fingerprintArgv(args),
    cwd: childCwd,
    ...(args.childEnv !== undefined ? { childEnv: args.childEnv } : {}),
    sigtermMs: args.sigtermMs ?? FINGERPRINT_SIGTERM_MS,
    sigkillGraceMs: args.sigkillGraceMs ?? FINGERPRINT_SIGKILL_GRACE_MS,
    ...(args.stop !== undefined ? { stop: args.stop } : {}),
  });
  if (outcome.kind === "spawnFailed") return { kind: "error" };
  const result: SigningFingerprintResult =
    outcome.kind === "timedOut"
      ? { kind: "timeout" }
      : reconcileFingerprintExit(outcome.code, outcome.stdout, {
          created,
          exportRequested: args.exportPath !== undefined,
        });
  if (result.kind !== "ok")
    return (await upgradedDespiteFailure(args, fingerprintBefore)) ?? result;
  // Read after the child, not before: on a first run the file the bound name
  // is in does not exist until the child writes it.
  const boundIdentity = await readBoundIdentity(args.identityPath);
  return {
    ...result,
    ...(boundIdentity !== undefined && { boundIdentity }),
  };
}

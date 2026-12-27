import fs from "node:fs/promises";
import path from "node:path";

import type { Argv, Arguments } from "yargs";
import { ZodError } from "zod";

import {
  CHECK_OUTPUT_VERSION,
  CHECK_PROBLEMS_EXIT_CODE,
  type CheckCauseKind,
  type CheckOutput,
  type CheckPathCauseKind,
  type CheckProblem,
  type CheckRelayCauseKind,
  type CheckRemedy,
  type CheckSigning,
  type CheckUnfinishedRun,
  type CheckWarning,
} from "@alcove/cli-contract";
import { defaultSigningFolder } from "@alcove/cli-contract/signing-identity-location";
import { CONSOLE_MOUNT_POINTS } from "@alcove/printed-run-commands/containerMountPoints";
import {
  unusedCommonIdColumns,
  unusedCommonIdNote,
} from "@alcove/standardization/standardization";
import { DEFAULT_SERVER_CONNECT_TIMEOUT_MS } from "@alcove/connection-settings/connection";
import { keyFileRefusedAsNewer } from "@alcove/core/config/keyFile";
import { unusableSettings } from "@alcove/core/config/unusableSettings";
import { UsageError } from "@alcove/errors/errors";
import { WebSocketRelayCloseCode } from "@alcove/relay-protocol/websocketRelayCloseCodes";
import { reasonTermsCannotStateIdentity } from "@alcove/linkage-terms/linkageTermsSchema";
import { unnamedPartyIdentity } from "@alcove/linkage-terms/partyIdentityLabel";
import { normalizeFiledropPath } from "@alcove/core/connection/fileSyncConnection";
import { classifyFailure } from "@alcove/core/failureClass";
import {
  changeSettingStep,
  EXPIRED_KEY_STEP,
  grantAccessStep,
  LOCAL_CHECK_CAUSE_SENTENCES,
  mountFolderStep,
  mountPointStep,
  NEW_SHARED_SECRET_STEP,
  signInToShareStep,
  UPDATE_ALCOVE_STEP,
} from "@alcove/failure-causes/checkProblem";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import { withTimeout } from "@alcove/connection-settings/promise";
import { proxyFailureSteps } from "@alcove/connection-settings/environmentProxy";
import { redactAndSanitizeForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";
import type { ExchangeSpec } from "@alcove/core/config/exchangeSpec";
import type { CertificateBody } from "@alcove/core/records/signingIdentity";
import {
  readConfigAsWritten,
  type ConfigAsWritten,
} from "@alcove/party-files/configAsWritten";
import {
  localPathsNamed,
  resolveConfigFilePath,
  resolveUnreadConfigFilePath,
  settingsUnreadBy,
} from "@alcove/party-files/configFilePaths";
import {
  FORCE_MAKES_A_NEW_KEY,
  IdentityFormatVersionError,
  readableBoundLabel,
  signingIdentityRefusalReason,
} from "@alcove/party-files/signingIdentityFile";
import {
  locateOwnSigningIdentity,
  signingIdentitySourceWords,
  signingKeyArgument,
} from "@alcove/party-files/signingIdentityLocation";
import type { SigningIdentityLocation } from "@alcove/party-files/signingIdentityLocation";
import {
  configFileArgument,
  shownCommandWord,
  shownPath,
} from "@alcove/party-files/commandLine";
import { schemaIssueLocation } from "@alcove/party-files/configDocument";
import { pathForSystem } from "@alcove/party-files/realPath";

import { loadExistingCertificateModeIdentity } from "../certificateModeIdentity";
import { DEFAULT_CONFIG_PATH } from "../config";
import {
  repeatedPayloadSend,
  shownWarning,
  unusedAuthentication,
  unusedConnectionSettings,
} from "../config/unusedSettings";
import {
  assertFolderLists,
  checkFiledropDirectory,
} from "../connection/localFSClient";
import {
  emptyStunListWarning,
  gatherRelayCandidate,
} from "../connection/webrtc/weriftPeer";
import { CHECK_DOC_URL } from "../docLinks";
import {
  checkKeyFileExpiry,
  DEFAULT_KEY_FILE_HELP,
  defaultKeyFileFor,
  type KeyFile,
  OVERSIZED_READ_CODES,
} from "../keyFile";
import {
  INSTEAD_OF_THE_KEY_FILE_ALONE,
  keyFileIsMountPoint,
} from "../keyFilePreflight";
import { classifyKeyPath } from "../keyPathClassification";
import { fileKeyStore } from "../keyStore";
import {
  askRelays,
  RELAY_CHECK_ROLE_REQUIRED,
  type RelayCandidateGathering,
  type RelayCheckEnrollment,
  type TurnAnswerCause,
  turnAnswerCause,
} from "../doctor/relay";
import type {
  WebSocketRelayAnswer,
  WebSocketRelayAsking,
} from "../doctor/websocketRelay";
import {
  addLoggingOptions,
  configFileFlag,
  keyFileFlag,
} from "../optionDefinitions";
import { isUnnamedNetworkFolderError } from "../networkFolder";
import { isUnnamedSuppliedIdentity } from "../partyIdentity";
import { ownTermsRefusals } from "../refusedRuns";
import {
  REGISTRAR_SETTING,
  RELAY_REGISTRAR_SETTING,
  registrarRemedy,
  turnRelayRemedy,
  webSocketRelayRemedy,
  webSocketRelaySetting,
} from "../doctor/relayRemedy";
import type {
  RelayCheckFiles,
  RelayRemedyContext,
} from "../doctor/relayRemedy";
import {
  accessAlreadyOpenStep,
  askAboutRelayCertificate,
  outboundAccessStep,
  TRUST_THE_NETWORK_CA,
} from "../outboundAccess";
import { assertIdentityMatchesAgreedTerms } from "@alcove/party-files/signingIdentityDivergence";
import {
  readUnfinishedRunNote,
  unfinishedRunNoteBesideKeyFile,
  unfinishedRunNotice,
} from "../unfinishedRunNote";
import { settleWithinCeiling } from "../util/ceiling";
import { renderFailureForOperator, runOrExit } from "../util/exit";
import { PROCESS_RETURN_BUDGET_MS } from "../util/exitGate";
import { singleValue } from "../util/flags";
import { asciiSafeJsonText } from "../util/jsonLine";
import { configureLogging, logLevelFlag } from "../util/logging";
import {
  SERVICE_ACCOUNT_TOKEN_SETTING,
  serviceAccountTokenReference,
} from "../vaultKeyStore";
import { certificateModeIdentityLocation } from "./exchange";
import { prepareRelayCheck, type PreparedRelayCheck } from "./relayCheck";

/** The setting each folder field of a `filedrop` connection is written at. */
const FOLDER_SETTINGS = [
  ["path", "connection.path"],
  ["inboundPath", "connection.inbound_path"],
  ["outboundPath", "connection.outbound_path"],
] as const;

/** A folder or file the configuration names, at the setting naming it. */
interface Named {
  setting: string;
  path: string;
}

/** The shared folders a run of `spec` reads and writes, as it opens them. */
function foldersNamed(spec: ExchangeSpec): Named[] {
  const { connection } = spec;
  if (connection.channel !== "filedrop") return [];
  return FOLDER_SETTINGS.flatMap(([field, setting]) => {
    const written = connection[field];
    return written === undefined
      ? []
      : [{ setting, path: normalizeFiledropPath(written) }];
  });
}

/**
 * The local files a run of `spec`, read from `configFile`, opens: each one a
 * setting the run reads names, resolved as the run resolves it.
 *
 * @throws {UsageError} for a path written in a form that cannot name a file
 *   here, as a run refuses it.
 */
function filesNamed(spec: ExchangeSpec, configFile: string): Named[] {
  const unread = settingsUnreadBy(spec, {});
  const written = localPathsNamed(spec)
    .filter(({ setting }) => !unread.has(setting))
    .map(({ setting, written, shown }) => ({
      setting,
      path: resolveConfigFilePath(configFile, setting, written, shown),
    }));
  return [...written, ...defaultTokenNamed(spec)];
}

/**
 * The service account token file a run signs in to Vault with where the
 * configuration does not write one, at the setting that would name it.
 */
function defaultTokenNamed(spec: ExchangeSpec): Named[] {
  if (spec.keyStore === undefined) return [];
  const { reference, byDefault } = serviceAccountTokenReference(
    spec.keyStore.auth,
  );
  if (!byDefault) return [];
  return [{ setting: SERVICE_ACCOUNT_TOKEN_SETTING, path: reference.slice(1) }];
}

function errnoOf(err: unknown): unknown {
  return (err as { code?: unknown } | null)?.code;
}

/** Whether `err` is the system refusing this process access to a path. */
function accessRefused(err: unknown): boolean {
  const code = errnoOf(err);
  return code === "EACCES" || code === "EPERM";
}

function problem(
  setting: string,
  kind: CheckPathCauseKind,
  checked: string,
  remedy: CheckRemedy,
): CheckProblem {
  return { setting, cause: { kind, path: checked }, remedy };
}

/** Whether nothing at all is at `checked`. */
async function nothingAt(checked: string): Promise<boolean> {
  try {
    await fs.stat(checked);
    return false;
  } catch (err) {
    return errnoOf(err) === "ENOENT";
  }
}

/**
 * The problem with the file `named` names, if any. A missing file whose
 * folder is not there either is remedied by mounting that folder, and one
 * this process is refused access to by granting it. A link to a missing file
 * is something other than a file. The path is opened and
 * closed with nothing read: on Windows `fs.access` does not read access lists,
 * so only opening a file shows a refusal. The open does not wait for a named
 * pipe's writer (`O_NONBLOCK`, absent on Windows).
 */
async function fileProblem({
  setting,
  path: file,
}: Named): Promise<CheckProblem | undefined> {
  const changeSetting: CheckRemedy = { kind: "changeSetting", setting };
  const unreadable = (err: unknown): CheckProblem =>
    problem(
      setting,
      "fileUnreadable",
      file,
      accessRefused(err) ? { kind: "grantAccess", path: file } : changeSetting,
    );
  let isFile: boolean;
  try {
    const opened = await fs.open(
      file,
      fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0),
    );
    try {
      isFile = (await opened.stat()).isFile();
    } finally {
      await opened.close();
    }
  } catch (err) {
    const code = errnoOf(err);
    if (code !== "ENOENT" && code !== "ENOTDIR") {
      const found = await fs.stat(file).catch(() => undefined);
      return found && !found.isFile()
        ? problem(setting, "notAFile", file, changeSetting)
        : unreadable(err);
    }
    if (
      await fs.lstat(file).then(
        () => true,
        () => false,
      )
    )
      return problem(setting, "notAFile", file, changeSetting);
    const folder = path.dirname(file);
    return problem(
      setting,
      "fileMissing",
      file,
      (await nothingAt(folder))
        ? { kind: "mountFolder", folder }
        : changeSetting,
    );
  }
  return isFile ? undefined : problem(setting, "notAFile", file, changeSetting);
}

/**
 * The remedy for a `folder` the run's folder check could not use. That check
 * reports the failure without its code, so its calls are made again to read
 * it.
 */
async function unreachableFolderRemedy(folder: string): Promise<CheckRemedy> {
  try {
    await fs.access(folder, fs.constants.R_OK | fs.constants.W_OK);
    await assertFolderLists(folder);
  } catch (err) {
    if (accessRefused(err)) return { kind: "grantAccess", path: folder };
    if (isUnnamedNetworkFolderError(folder, err))
      return { kind: "signInToShare", path: folder };
  }
  return { kind: "mountFolder", folder };
}

/** The fixed mount point each shared folder setting's folder goes at in a
 * container. */
const FIXED_MOUNT_POINTS: Partial<Record<string, string>> = {
  "connection.path": CONSOLE_MOUNT_POINTS.sharedFolder,
  "connection.inbound_path": CONSOLE_MOUNT_POINTS.sharedFolder,
  "connection.outbound_path": CONSOLE_MOUNT_POINTS.outboundSharedFolder,
};

/** The fixed mount point to offer for `setting`'s missing `folder`: undefined
 * outside the image, which alone has mount points, and for a folder already at
 * or under one. */
function mountPointToOffer(
  setting: string,
  folder: string,
): string | undefined {
  const { sharedFolder, outboundSharedFolder } = CONSOLE_MOUNT_POINTS;
  const atMountPoint = [sharedFolder, outboundSharedFolder].some(
    (mountPoint) =>
      folder === mountPoint || folder.startsWith(`${mountPoint}/`),
  );
  return atMountPoint || !defaultSigningFolder().inImage
    ? undefined
    : FIXED_MOUNT_POINTS[setting];
}

/**
 * The problem with the shared folder `named` names, if any, as the run's own
 * folder check finds it ({@link checkFiledropDirectory}).
 */
async function folderProblem({
  setting,
  path: folder,
}: Named): Promise<CheckProblem | undefined> {
  try {
    await checkFiledropDirectory(folder);
    return undefined;
  } catch (err) {
    const cause = failureCauseOf(err);
    if (cause?.kind === "folder-missing" && cause.code === "ENOTDIR")
      return problem(setting, "notAFolder", folder, {
        kind: "changeSetting",
        setting,
      });
    if (cause?.kind === "folder-missing") {
      const mountPoint = mountPointToOffer(setting, folder);
      return problem(setting, "folderMissing", folder, {
        kind: "mountFolder",
        folder,
        ...(mountPoint !== undefined && { mountPoint }),
      });
    }
    return problem(
      setting,
      "folderUnreachable",
      folder,
      await unreachableFolderRemedy(folder),
    );
  }
}

/** A check's problem, if any, and whether it was abandoned on its time limit. */
interface Checked {
  found: CheckProblem | undefined;
  abandoned: boolean;
}

/**
 * `check` of `named`, a file or folder that does not answer within
 * `timeoutMs` reported as one this process cannot use.
 */
async function bounded(
  named: Named,
  check: (named: Named) => Promise<CheckProblem | undefined>,
  unanswered: CheckPathCauseKind,
  timeoutMs: number,
): Promise<Checked> {
  try {
    const found = await withTimeout(
      check(named),
      timeoutMs,
      `timed out checking ${named.path} after ${timeoutMs} ms`,
    );
    return { found, abandoned: false };
  } catch {
    const found = problem(
      named.setting,
      unanswered,
      named.path,
      unanswered === "folderUnreachable"
        ? { kind: "mountFolder", folder: named.path }
        : { kind: "changeSetting", setting: named.setting },
    );
    return { found, abandoned: true };
  }
}

const IDENTITY_SETTING = "signing.identity_file";

/**
 * The command that makes a new signing identity for `configFile`. Replacing
 * one (`replacing`) takes `--force` and the terms' identity as `--identity`,
 * since a re-key otherwise keeps the label the old identity is bound to. With
 * no terms identity, and no name in the file the command would keep
 * (`keptName`), the command has no name to bind, so the remedy is to give one.
 * A terms identity `--identity` would refuse ({@link isUnnamedSuppliedIdentity})
 * counts as none, as does a kept name naming no party.
 */
function identityCommand(
  configFile: string,
  replacing: boolean,
  termsIdentity: string | undefined,
  keptName: () => string | undefined = () => undefined,
): CheckRemedy {
  const named = isUnnamedSuppliedIdentity(termsIdentity)
    ? undefined
    : termsIdentity;
  if (
    named === undefined &&
    (!replacing || unnamedPartyIdentity(keptName()) !== undefined)
  )
    return { kind: "nameIdentity" };
  return {
    kind: "runCommand",
    command: [
      "alcove",
      "signing",
      "fingerprint",
      `--config-file=${configFile}`,
      ...(replacing
        ? ["--force", ...(named === undefined ? [] : [`--identity=${named}`])]
        : []),
    ],
  };
}

/** A certificate bound to a name other than the terms identity. */
class NameDiffers extends Error {
  constructor(
    readonly termsCannotStateIt: boolean,
    options: ErrorOptions,
  ) {
    super("the signing certificate is bound to another name", options);
  }
}

/**
 * The run's refusal of a certificate bound to a name other than
 * `termsIdentity` ({@link assertIdentityMatchesAgreedTerms}), as a
 * {@link NameDiffers} naming whether the terms can hold the certificate's name.
 */
function refuseNameDiffering(
  certificate: CertificateBody,
  termsIdentity: string | undefined,
  keyArgument: string,
): void {
  try {
    assertIdentityMatchesAgreedTerms(certificate, termsIdentity, keyArgument);
  } catch (err) {
    throw new NameDiffers(
      reasonTermsCannotStateIdentity(certificate.identity) !== undefined,
      { cause: err },
    );
  }
}

/**
 * The problem a run of `spec` meets loading the signing identity at
 * `identityPath` through the run's own load
 * ({@link loadExistingCertificateModeIdentity}), each refusal of it read as
 * its cause. `asWritten` is the path as `signing.identity_file` writes it.
 */
async function identityLoadProblem(
  spec: ExchangeSpec,
  configFile: string,
  identityPath: string,
  asWritten: string | undefined,
): Promise<CheckProblem | undefined> {
  const found = (kind: CheckPathCauseKind, remedy: CheckRemedy) =>
    problem(IDENTITY_SETTING, kind, identityPath, remedy);
  const changeSetting: CheckRemedy = {
    kind: "changeSetting",
    setting: IDENTITY_SETTING,
  };
  const replace = (): CheckRemedy =>
    identityCommand(configFile, true, spec.linkageTerms?.identity, () =>
      readableBoundLabel(identityPath),
    );
  try {
    const identity = await loadExistingCertificateModeIdentity(
      identityPath,
      spec.linkageTerms?.identity,
      asWritten,
      (certificate, termsIdentity) =>
        refuseNameDiffering(
          certificate,
          termsIdentity,
          signingKeyArgument(identityPath, configFile),
        ),
    );
    return identity === undefined
      ? found("fileMissing", changeSetting)
      : undefined;
  } catch (err) {
    if (err instanceof NameDiffers)
      return found(
        "identityNameDiffers",
        err.termsCannotStateIt
          ? replace()
          : { kind: "changeSetting", setting: "linkage_terms.identity" },
      );
    if (err instanceof IdentityFormatVersionError)
      return err.age === "newer"
        ? found("identityFormatNewer", { kind: "updateAlcove" })
        : found("identityFormatOlder", replace());
    switch (signingIdentityRefusalReason(err)) {
      case "unreadable":
        return found("fileUnreadable", changeSetting);
      case "malformed":
        return found("identityMalformed", changeSetting);
      case "unmovable":
        return found("identityFormatOlder", replace());
      case "unsignable":
        return found("identityKeyUnsupported", replace());
      case undefined:
        throw err;
    }
  }
}

/**
 * The problem a run of `spec` meets with its signing identity, where it signs
 * with one (`signing.mode: certificate`), found where the run finds it. A
 * `signing.identity_file` whose file `fileProblems` already reports is left
 * there. An identity at the default location is first checked as a file,
 * one that is not there remedied by making it. Whether its check as a file was
 * abandoned on its time limit is reported with the problem, and where the
 * identity loads, the location it loaded from.
 */
async function identityProblem(
  spec: ExchangeSpec,
  configFile: string,
  files: readonly Named[],
  fileProblems: readonly CheckProblem[],
  timeoutMs: number,
): Promise<Checked & { loaded?: SigningIdentityLocation }> {
  const none: Checked = { found: undefined, abandoned: false };
  const { signing } = spec;
  if (signing?.mode !== "certificate") return none;
  if (fileProblems.some(({ setting }) => setting === IDENTITY_SETTING))
    return none;
  const configured = files.find(
    ({ setting }) => setting === IDENTITY_SETTING,
  )?.path;
  const location = certificateModeIdentityLocation(
    { ...signing, identityFile: configured },
    configFile,
  );
  if (location === undefined) return none;
  if (configured === undefined) {
    const asFile = await bounded(
      { setting: IDENTITY_SETTING, path: location.path },
      fileProblem,
      "fileUnreadable",
      timeoutMs,
    );
    if (asFile.found?.cause.kind === "fileMissing")
      return {
        found: {
          ...asFile.found,
          remedy: identityCommand(
            configFile,
            false,
            spec.linkageTerms?.identity,
          ),
        },
        abandoned: asFile.abandoned,
      };
    if (asFile.found !== undefined) return asFile;
  }
  const found = await identityLoadProblem(
    spec,
    configFile,
    location.path,
    signing.identityFile,
  );
  return {
    found,
    abandoned: false,
    ...(found === undefined && { loaded: location }),
  };
}

/** What `alcove check` reports of signed receipts beside the problems. */
export type SignedReceipts =
  /** The configuration signs, with the key that loaded from `key`. */
  | { state: "on"; key: SigningIdentityLocation }
  /**
   * The configuration signs and nothing is at the path it names: `problem`
   * says so, and `make` is how to make a key there.
   */
  | { state: "missing"; problem: CheckProblem; make: CheckRemedy }
  /** The configuration does not sign; `key` is a file a signing run would read. */
  | { state: "off"; key?: SigningIdentityLocation };

/**
 * Signed receipts as off, with the key file already where a run of `spec`
 * would look for one if it signed. The report does not check that the file
 * loads. Whether looking for it was abandoned on its time limit is reported
 * with it.
 */
async function signedReceiptsOff(
  spec: ExchangeSpec,
  configFile: string,
  timeoutMs: number,
): Promise<{ receipts: SignedReceipts; abandoned: boolean }> {
  const none = { receipts: { state: "off" } as const, abandoned: false };
  const written = spec.signing?.identityFile;
  let configured: string | undefined;
  try {
    configured =
      written === undefined
        ? undefined
        : resolveUnreadConfigFilePath(configFile, IDENTITY_SETTING, written);
  } catch (err) {
    // No run reads this setting while signing is off, so it is no problem.
    if (err instanceof UsageError) return none;
    throw err;
  }
  const location = locateOwnSigningIdentity({ configured, configFile });
  if (location.kind === "unavailable") return none;
  const { found, abandoned } = await bounded(
    { setting: IDENTITY_SETTING, path: location.path },
    fileProblem,
    "fileUnreadable",
    timeoutMs,
  );
  return found === undefined
    ? { receipts: { state: "off", key: location }, abandoned }
    : { ...none, abandoned };
}

/**
 * What the report says of signed receipts for a configuration that signs,
 * given the problems found and the location a key loaded from: nothing where
 * a problem other than a missing key at a named path already covers it.
 */
function signedReceiptsOn(
  spec: ExchangeSpec,
  configFile: string,
  problems: readonly CheckProblem[],
  loaded: SigningIdentityLocation | undefined,
): SignedReceipts | undefined {
  if (loaded !== undefined) return { state: "on", key: loaded };
  const missing = problems.find(
    ({ setting, cause, remedy }) =>
      setting === IDENTITY_SETTING &&
      cause.kind === "fileMissing" &&
      remedy.kind === "changeSetting",
  );
  return (
    missing && {
      state: "missing",
      problem: missing,
      make: identityCommand(configFile, false, spec.linkageTerms?.identity),
    }
  );
}

const KEY_SETTING = "key_store";

/**
 * The problem with the folder `named` names, which holds the key file, if
 * this process cannot write in it: a run writes the rotated key there, and
 * refuses a folder it cannot write before it connects. Tested with
 * `fs.access`, which writes nothing, so a run's own test, which creates a
 * file, is not made.
 */
async function keyFolderProblem({
  setting,
  path: folder,
}: Named): Promise<CheckProblem | undefined> {
  try {
    await fs.access(folder, fs.constants.W_OK);
    return undefined;
  } catch (err) {
    return problem(
      setting,
      "folderUnreachable",
      folder,
      accessRefused(err)
        ? { kind: "grantAccess", path: folder }
        : { kind: "mountFolder", folder },
    );
  }
}

/**
 * The problem with where a run saves the rotated key, for a key file at
 * `checked` that holds a key a run uses: a key file that is a mount point of
 * its own, which a run decides with {@link keyFileIsMountPoint}, or a folder
 * holding it that this process cannot write in. A mount point is reported
 * alone, since mounting the folder in its place mends both. A link is followed to the file
 * it names, as a run follows it. Whether the check was abandoned on its time
 * limit is reported with the problem.
 */
async function keySaveProblem(
  checked: string,
  timeoutMs: number,
): Promise<Checked> {
  const where = classifyKeyPath(checked);
  if (where.kind !== "regular-file")
    return { found: undefined, abandoned: false };
  const folder = path.dirname(where.target);
  if (keyFileIsMountPoint(where.target))
    return {
      found: problem(KEY_SETTING, "keyFileMounted", where.target, {
        kind: "mountFolder",
        folder,
      }),
      abandoned: false,
    };
  return bounded(
    { setting: KEY_SETTING, path: folder },
    keyFolderProblem,
    "folderUnreachable",
    timeoutMs,
  );
}

/**
 * The problem a run of `spec` meets with the key file at `keyFile`, where no
 * `key_store` keeps the key: checked as a file, then read as a run reads it
 * ({@link fileKeyStore}) and held to the run's refusal of an expired secret
 * ({@link checkKeyFileExpiry}). Where nothing a run could use is there, or
 * what is there is no key or an expired one, the remedy is a new invitation;
 * a file that did not answer is remedied by mounting its folder. A key a run
 * uses is then checked for where the run saves it back ({@link keySaveProblem}).
 * Whether a check was abandoned on its time limit is reported with the
 * problem.
 */
async function keyFileProblem(
  spec: ExchangeSpec,
  keyFile: string,
  timeoutMs: number,
): Promise<Checked> {
  if (spec.keyStore !== undefined)
    return { found: undefined, abandoned: false };
  const checked = pathForSystem(keyFile);
  const found = (kind: CheckPathCauseKind, remedy: CheckRemedy): Checked => ({
    found: problem(KEY_SETTING, kind, checked, remedy),
    abandoned: false,
  });
  const newInvitation: CheckRemedy = { kind: "newInvitation" };
  const asFile = await bounded(
    { setting: KEY_SETTING, path: checked },
    fileProblem,
    "fileUnreadable",
    timeoutMs,
  );
  if (asFile.found !== undefined) {
    const { cause, remedy } = asFile.found;
    if (remedy.kind !== "changeSetting") return asFile;
    return {
      found: {
        ...asFile.found,
        remedy:
          cause.kind === "fileUnreadable"
            ? { kind: "mountFolder", folder: path.dirname(checked) }
            : newInvitation,
      },
      abandoned: asFile.abandoned,
    };
  }
  let key: KeyFile | undefined;
  try {
    key = fileKeyStore(keyFile).startingContents();
  } catch (err) {
    if (err instanceof ZodError && keyFileRefusedAsNewer(err))
      return found("keyFormatNewer", { kind: "updateAlcove" });
    const code = errnoOf(err);
    if (typeof code !== "string" || OVERSIZED_READ_CODES.has(code))
      return found("keyMalformed", newInvitation);
    return found(
      "fileUnreadable",
      accessRefused(err)
        ? { kind: "grantAccess", path: checked }
        : { kind: "mountFolder", folder: path.dirname(checked) },
    );
  }
  if (key === undefined) return found("fileMissing", newInvitation);
  if (checkKeyFileExpiry(key, Date.now()) === "expired")
    return found("keyExpired", newInvitation);
  return keySaveProblem(checked, timeoutMs);
}

/** What `alcove check --relay` is handed to ask the relays a run uses. */
export interface RelayAsking {
  /** Writes one line of the relay check's host statement. */
  writeStatementLine: (line: string) => void;
  gather?: RelayCandidateGathering;
  askWebSocket?: WebSocketRelayAsking;
  fetch?: typeof globalThis.fetch;
  boundMs?: number;
  now?: Date;
}

const TURN_CAUSES: Readonly<
  Record<Exclude<TurnAnswerCause, "gathered">, CheckRelayCauseKind>
> = {
  credentialRefused: "relayRefused",
  notReached: "relayNotReached",
  causeNotReported: "relayNoAddress",
};

const WEBSOCKET_CAUSES: Readonly<
  Record<
    Exclude<WebSocketRelayAnswer["outcome"], "admitted">,
    CheckRelayCauseKind
  >
> = {
  not_admitted: "relayRefused",
  not_reached: "relayNotReached",
  certificate_not_verified: "relayCertificateNotVerified",
  unexpected_message: "relayUnexpectedAnswer",
};

/**
 * The problem of a failed enrollment at the invitation's `registrar`: one it
 * answered is refused, one it did not is not reached.
 */
function registrarProblem(
  registrar: string,
  outcome: Extract<RelayCheckEnrollment["outcome"], { kind: "failed" }>,
): CheckProblem {
  return {
    setting: REGISTRAR_SETTING,
    cause: {
      kind: outcome.answer === undefined ? "relayNotReached" : "relayRefused",
      url: registrar,
      partnerRunsRelay: true,
    },
    remedy: registrarRemedy(outcome),
  };
}

/** What `alcove check --relay` learned of the relays beside their problems. */
export interface RelayFindings {
  /** The url of each relay that answered and took what a run presents. */
  answered: string[];
  /** Why no relay was asked, where a `relaysNotAsked` problem is reported. */
  refusal?: unknown;
  /** The problems of a WebSocket relay holding another key for the exchange,
   * which the problem's members do not tell from one holding none. */
  otherKeyHeld?: ReadonlySet<CheckProblem>;
}

/**
 * {@link prepareRelayCheck}, or, where `reported` problems were found before
 * it, the refusal it threw, so that the refusal does not hide them.
 *
 * @throws what the preparation throws where nothing was found before it, and a
 *   fault in Alcove itself always.
 */
async function prepareRelays(
  files: RelayCheckFiles,
  asking: RelayAsking,
  reported: readonly CheckProblem[],
): Promise<PreparedRelayCheck | { refusal: unknown }> {
  try {
    return await prepareRelayCheck({
      ...files,
      unusedReported: true,
      writeStatementLine: asking.writeStatementLine,
      ...(asking.fetch !== undefined && { fetch: asking.fetch }),
      ...(asking.now !== undefined && { now: asking.now }),
    });
  } catch (err) {
    if (reported.length === 0 || classifyFailure(err) === "internal-fault")
      throw err;
    return { refusal: err };
  }
}

/** Whether `refusal` is of the missing `role` {@link statedProblems} reports. */
function refusesMissingRole(refusal: unknown): boolean {
  return (
    refusal instanceof Error && refusal.message === RELAY_CHECK_ROLE_REQUIRED
  );
}

/** The problem of a configuration `alcove relay check` refuses. */
function relaysNotAskedProblem(files: RelayCheckFiles): CheckProblem {
  return {
    setting: "connection",
    cause: { kind: "relaysNotAsked" },
    remedy: {
      kind: "runCommand",
      command: [
        "alcove",
        "relay",
        "check",
        `--config-file=${files.configFile}`,
        `--key-file=${files.keyFile}`,
      ],
    },
  };
}

/**
 * The problems a run meets at the relays it uses, asked as
 * `alcove relay check` asks them ({@link askRelays}), each with the remedy that
 * check reports, and the relays with none. A failed enrollment at the
 * invitation's registrar comes first.
 */
async function askPreparedRelays(
  { plan, enrollment, enrollMissing }: PreparedRelayCheck,
  files: RelayCheckFiles,
  asking: RelayAsking,
): Promise<{ problems: CheckProblem[] } & Omit<RelayFindings, "refusal">> {
  const context: RelayRemedyContext = { files, enrollMissing };
  const answers = await askRelays(
    plan,
    asking.gather ?? gatherRelayCandidate,
    asking.boundMs,
    asking.askWebSocket,
  );
  const problems: CheckProblem[] =
    enrollment?.outcome.kind === "failed"
      ? [registrarProblem(enrollment.registrar, enrollment.outcome)]
      : [];
  const answered: string[] = [];
  const otherKeyHeld = new Set<CheckProblem>();
  const { contacted } = plan;
  if (contacted !== undefined && answers.turn !== undefined) {
    const turnCause = turnAnswerCause(answers.turn);
    if (turnCause === "gathered") answered.push(contacted.server.url);
    else
      problems.push({
        setting: contacted.setting,
        cause: {
          kind: TURN_CAUSES[turnCause],
          url: contacted.server.url,
          partnerRunsRelay: contacted.partnerRunsRelay,
        },
        remedy: turnRelayRemedy(contacted, turnCause, context),
      });
  }
  plan.websocket.forEach((relay, index) => {
    const answer = answers.websocket[index];
    if (answer === undefined) return;
    if (answer.outcome === "admitted") {
      answered.push(relay.url);
      return;
    }
    const found: CheckProblem = {
      setting: webSocketRelaySetting(relay),
      cause: {
        kind: WEBSOCKET_CAUSES[answer.outcome],
        url: relay.url,
        partnerRunsRelay: relay.partnerRunsRelay,
      },
      remedy: webSocketRelayRemedy(relay, answer, context),
    };
    problems.push(found);
    if (
      answer.outcome === "not_admitted" &&
      answer.closeCode === WebSocketRelayCloseCode.proofRefused
    )
      otherKeyHeld.add(found);
  });
  return { problems, answered, otherKeyHeld };
}

/**
 * The columns the configuration declares as common IDs that no linkage key of
 * its terms reads.
 */
function commonIdsInNoKey({
  metadata,
  linkageTerms,
  standardization,
}: ExchangeSpec): string[] {
  if (metadata === undefined) return [];
  return unusedCommonIdColumns(metadata, linkageTerms, standardization);
}

const ROLE_SETTING = "connection.role";

/** The problems a run of `spec` is refused for before it opens anything: a
 * webrtc connection with no `role`, each setting no run can use, and terms
 * every exchange is refused under. */
function statedProblems({
  spec,
  document,
}: Pick<ConfigAsWritten, "spec" | "document">): CheckProblem[] {
  const changeSetting = (
    setting: string,
    cause: CheckProblem["cause"],
  ): CheckProblem => ({
    setting,
    cause,
    remedy: { kind: "changeSetting", setting },
  });
  const { connection } = spec;
  return [
    ...(connection.channel === "webrtc" && connection.role === undefined
      ? [changeSetting(ROLE_SETTING, { kind: "connectionRoleMissing" })]
      : []),
    ...unusableSettings(spec, { document }).map(({ path, message }) =>
      changeSetting(schemaIssueLocation({ path }, "camelized").path.join("."), {
        kind: "settingUnusable",
        reason: message,
      }),
    ),
    ...ownTermsRefusals(spec.linkageTerms).map(({ setting, reason }) =>
      changeSetting(setting, { kind: "termsRefused", reason }),
    ),
  ];
}

/** The settings the configuration writes that a run does not use, in the words
 * a run warns with. The line for an empty `stun` list can quote a TURN url, so
 * it is not given while an entry of `connection.turn` is refused: that url may
 * hold a credential, which the refusal withholds. */
function unusedSettings({
  spec,
  document,
  injectedAuth,
}: ConfigAsWritten): CheckWarning[] {
  const { connection } = spec;
  const turnRefused = unusableSettings(spec, { document }).some(
    ({ path: [block, setting] }) =>
      block === "connection" && setting === "turn",
  );
  const stun =
    connection.channel === "webrtc" && !turnRefused
      ? emptyStunListWarning(connection)
      : undefined;
  return [
    ...unusedAuthentication(
      injectedAuth,
      spec.keyStore === undefined ? "file" : "vault",
    ),
    ...repeatedPayloadSend(document),
    ...unusedConnectionSettings(connection, document),
    ...(stun === undefined ? [] : [stun]),
  ];
}

/** What {@link configurationProblems} checks beyond the files and folders. */
export interface CheckOptions {
  /** The key file a run reads; unset, the one beside the configuration. */
  keyFile?: string;
  /** Ask the relays a run uses; unset, no host is contacted. */
  relay?: RelayAsking;
}

/**
 * The problems a run of the configuration at `configFile` would meet, as this
 * process sees them: each shared folder, then each file a setting names, then
 * the signing identity's load, then the key file, then a missing
 * `connection.role`, settings no run can use, and terms every exchange is
 * refused under, then, with `options.relay`, a key file with no problem and no
 * unusable setting, a failed enrollment at the invitation's registrar and each
 * relay a run uses, with whether any check of a file or folder was abandoned on
 * its time limit, and what was learned of the relays where a run uses them and
 * they were to be asked. The common ID columns no linkage key reads are
 * returned beside the problems, not as one, as is what to report of signed
 * receipts, the note an earlier run left beside the key file, and the settings
 * a run does not use.
 * Each file and folder is checked under the connection's
 * `server_connect_timeout_ms`, the bound a run's folder check has. Nothing is
 * written, and the signing identity is loaded only where the configuration
 * signs.
 *
 * @throws {OperatorConfigError} where the file is missing, cannot be read or
 *   parsed, or is not a valid configuration, naming the file and the cause.
 * @throws {UsageError} for a path written in a form that cannot name a file
 *   here, as a run refuses it, and, where no other problem was found, for a
 *   configuration whose relays `alcove relay check` refuses to ask.
 */
export async function configurationProblems(
  configFile: string,
  options: CheckOptions = {},
): Promise<{
  problems: CheckProblem[];
  abandoned: boolean;
  signing: CheckSigning;
  relays?: RelayFindings;
  unusedCommonIds: string[];
  signedReceipts?: SignedReceipts;
  unfinishedRun?: CheckUnfinishedRun;
  warnings: CheckWarning[];
}> {
  const asWritten = readConfigAsWritten(configFile);
  const { spec, document } = asWritten;
  const timeoutMs =
    spec.connection.options?.serverConnectTimeoutMs ??
    DEFAULT_SERVER_CONNECT_TIMEOUT_MS;
  // Resolving a path stats it synchronously, so it runs before any timer starts.
  const files = filesNamed(spec, configFile);
  const folders = foldersNamed(spec);
  const checked = await Promise.all([
    ...folders.map((named) =>
      bounded(named, folderProblem, "folderUnreachable", timeoutMs),
    ),
    ...files.map((named) =>
      bounded(named, fileProblem, "fileUnreadable", timeoutMs),
    ),
  ]);
  const problems = checked.flatMap(({ found }) => (found ? [found] : []));
  const identity = await identityProblem(
    spec,
    configFile,
    files,
    problems,
    timeoutMs,
  );
  if (identity.found !== undefined) problems.push(identity.found);
  const signs = spec.signing?.mode === "certificate";
  const off = signs
    ? undefined
    : await signedReceiptsOff(spec, configFile, timeoutMs);
  const signedReceipts =
    off?.receipts ??
    signedReceiptsOn(spec, configFile, problems, identity.loaded);
  const keyFile = options.keyFile ?? defaultKeyFileFor(configFile);
  if (options.relay !== undefined && spec.connection.channel !== "webrtc")
    options.relay.writeStatementLine(
      `The channel is ${spec.connection.channel}, which uses no relay, so --relay has nothing to check.`,
    );
  const key = await keyFileProblem(spec, keyFile, timeoutMs);
  const unfinishedRun =
    spec.keyStore !== undefined || key.abandoned
      ? undefined
      : readUnfinishedRunNote(
          unfinishedRunNoteBesideKeyFile(pathForSystem(keyFile)),
        );
  let relays: RelayFindings | undefined;
  if (key.found !== undefined) problems.push(key.found);
  problems.push(...statedProblems({ spec, document }));
  if (
    key.found === undefined &&
    options.relay !== undefined &&
    spec.connection.channel === "webrtc" &&
    problems.some(({ cause }) => cause.kind === "settingUnusable")
  )
    options.relay.writeStatementLine(
      "The relays were not checked, since a run refuses this configuration.",
    );
  else if (
    key.found === undefined &&
    options.relay !== undefined &&
    spec.connection.channel === "webrtc"
  ) {
    const relayFiles = { configFile, keyFile };
    const prepared = await prepareRelays(relayFiles, options.relay, problems);
    if ("refusal" in prepared && refusesMissingRole(prepared.refusal))
      options.relay.writeStatementLine(
        "The relays were not checked, since connection.role is not set.",
      );
    else if ("refusal" in prepared) {
      problems.push(relaysNotAskedProblem(relayFiles));
      relays = { answered: [], refusal: prepared.refusal };
    } else {
      const asked = await askPreparedRelays(
        prepared,
        relayFiles,
        options.relay,
      );
      const { problems: atRelays, ...findings } = asked;
      problems.push(...atRelays);
      relays = findings;
    }
  }
  return {
    problems,
    abandoned: [...checked, identity, off, key].some(
      (result) => result?.abandoned === true,
    ),
    signing: {
      mode: signs ? "certificate" : "none",
      ...(spec.signing?.identityFile !== undefined && {
        identityFile: spec.signing.identityFile,
      }),
    },
    ...(relays !== undefined && { relays }),
    unusedCommonIds: commonIdsInNoKey(spec),
    ...(signedReceipts !== undefined && { signedReceipts }),
    ...(unfinishedRun !== undefined && { unfinishedRun }),
    warnings: unusedSettings(asWritten),
  };
}

/**
 * What each cause tells the operator happened, at the path or url shown, or
 * for the refusal or reason shown.
 */
const CAUSE_TEXT: Readonly<Record<CheckCauseKind, (shown: string) => string>> =
  {
    ...LOCAL_CHECK_CAUSE_SENTENCES,
    relayNotReached: (shown) =>
      `Nothing on this host reached the relay at ${shown}.`,
    relayNoAddress: (shown) =>
      `The relay at ${shown} gave no relay address and did not say why.`,
    relayRefused: (shown) =>
      `The relay at ${shown} refused what a run presents there.`,
    relayCertificateNotVerified: (shown) =>
      `The relay at ${shown} presented a TLS certificate that does not ` +
      "verify on this host.",
    relayUnexpectedAnswer: (shown) =>
      `${shown} did not answer as an Alcove WebSocket relay does.`,
    relaysNotAsked: (shown) => `The relays were not checked: ${shown}`,
  };

/** What a cause at the invitation's registrar tells the operator happened. */
const REGISTRAR_CAUSE_TEXT: Readonly<
  Partial<Record<CheckCauseKind, (shown: string) => string>>
> = {
  relayNotReached: (shown) =>
    `Nothing on this host reached the relay registrar at ${shown}.`,
  relayRefused: (shown) =>
    `The relay registrar at ${shown} answered and did not enroll this ` +
    "exchange.",
};

/** What a problem of `cause` at `setting` tells the operator happened. */
function causeText(
  setting: string,
  cause: CheckCauseKind,
): (shown: string) => string {
  return (
    (setting === REGISTRAR_SETTING ? REGISTRAR_CAUSE_TEXT[cause] : undefined) ??
    CAUSE_TEXT[cause]
  );
}

/** Whether `remedy` for a problem of `cause` replaces the signing identity. */
function replacesIdentity(remedy: CheckRemedy, cause: CheckCauseKind): boolean {
  return remedy.kind === "runCommand"
    ? remedy.command[0] === "alcove" &&
        remedy.command[1] === "signing" &&
        remedy.command.includes("--force")
    : remedy.kind === "nameIdentity" && cause !== "fileMissing";
}

/**
 * What a new invitation asks of the operator for a key file problem of
 * `cause`: a key file elsewhere is named with `--key-file`, anything at the
 * path other than a missing file is removed before the invitation, and for a
 * missing file an invitation the partner already sent is used with
 * `alcove exchange --invitation`.
 */
function newInvitationText(cause: CheckCauseKind): string {
  if (cause === "keyExpired") return EXPIRED_KEY_STEP;
  if (cause === "fileMissing")
    return (
      "if your key file is elsewhere, name it with --key-file; if your " +
      "partner sent you an invitation, run alcove exchange --invitation " +
      "with it, which saves the key; otherwise " +
      NEW_SHARED_SECRET_STEP
    );
  return (
    "if your key file is elsewhere, name it with --key-file; otherwise " +
    `remove what is at that path and ${NEW_SHARED_SECRET_STEP}`
  );
}

/** The configuration block an acceptance writes from the invitation's relay. */
const INVITATION_RELAY_BLOCK = "connection.invitation_relay.";

/**
 * `command` ending a line of the report, followed by the files `given` names.
 * With none it ends in a full stop, which after a path would be read as part
 * of it.
 */
function commandOverGivenFiles(
  command: string,
  given: Partial<RelayCheckFiles>,
): string {
  const words = [
    ...(given.configFile === undefined
      ? []
      : [`--config-file=${given.configFile}`]),
    ...(given.keyFile === undefined ? [] : [`--key-file=${given.keyFile}`]),
  ].map((word) => ` ${shownCommandWord(word)}`);
  return `${command}${words.join("") || "."}`;
}

/** The path, url, reason, or refusal a problem's cause is shown with. */
function shownCause(
  cause: CheckProblem["cause"],
  relays: RelayFindings | undefined,
): string {
  if ("path" in cause) return shownPath(cause.path);
  if ("url" in cause) return redactAndSanitizeForDisplay(cause.url);
  if ("reason" in cause) return sanitizeForDisplay(cause.reason);
  if (cause.kind === "connectionRoleMissing") return "";
  return renderFailureForOperator(relays?.refusal).replaceAll("\n", "\n    ");
}

/**
 * What each remedy tells the operator to do about a problem of `cause` in the
 * configuration at `configFile`. `given` and `replaceRelayKey` shape the
 * `alcove relay enroll` that follows setting a `relay_registrar`, and
 * `newInvitation` says another problem is remedied by a new invitation.
 */
function remedyText(
  remedy: CheckRemedy,
  setting: string,
  cause: CheckProblem["cause"],
  configFile: string,
  given: Partial<RelayCheckFiles>,
  replaceRelayKey: boolean,
  newInvitation: boolean,
): string {
  const partnerRunsRelay = "url" in cause && cause.partnerRunsRelay;
  switch (remedy.kind) {
    case "nameIdentity":
      return (
        "run alcove signing fingerprint " +
        shownCommandWord(`--config-file=${configFile}`) +
        `${cause.kind === "fileMissing" ? "" : " --force"} --identity followed ` +
        "by your name, organization, and contact."
      );
    case "changeSetting":
      return remedy.setting === RELAY_REGISTRAR_SETTING
        ? `set ${RELAY_REGISTRAR_SETTING} in the config file, then run ` +
            commandOverGivenFiles(
              replaceRelayKey
                ? "alcove relay enroll --replace-relay-key"
                : "alcove relay enroll",
              given,
            )
        : changeSettingStep(
            cause.kind,
            sanitizeForDisplay(remedy.setting),
            newInvitation,
          );
    case "runCommand":
      return (
        (cause.kind === "relaysNotAsked" ? "follow that message, then " : "") +
        `run ${remedy.command.map(shownCommandWord).join(" ")}`
      );
    case "askPartner":
      return (
        `ask your partner about ${sanitizeForDisplay(remedy.setting)}, ` +
        (remedy.setting.startsWith(INVITATION_RELAY_BLOCK)
          ? "which their invitation set."
          : "which names the same relay as their invitation.")
      );
    case "mountFolder":
      if (remedy.mountPoint !== undefined)
        return mountPointStep(
          shownPath(remedy.folder),
          remedy.mountPoint,
          setting,
        );
      if (cause.kind === "keyFileMounted")
        return `mount the folder ${shownPath(remedy.folder)}${INSTEAD_OF_THE_KEY_FILE_ALONE}.`;
      return mountFolderStep(
        cause.kind,
        shownPath(remedy.folder),
        setting === KEY_SETTING,
      );
    case "grantAccess":
      return grantAccessStep(cause.kind, shownPath(remedy.path));
    case "signInToShare":
      return signInToShareStep(shownPath(remedy.path));
    case "updateAlcove":
      return UPDATE_ALCOVE_STEP;
    case "openOutboundAccess":
      return (
        `${outboundAccessStep({
          ...remedy,
          host: sanitizeForDisplay(remedy.host),
        })}.` +
        (setting === REGISTRAR_SETTING
          ? ""
          : ` ${accessAlreadyOpenStep(partnerRunsRelay)}.`) +
        (cause.kind === "relayNotReached" && cause.url.startsWith("turns:")
          ? ` If this network intercepts TLS, ${TRUST_THE_NETWORK_CA}.`
          : "")
      );
    case "newInvitation":
      return newInvitationText(cause.kind);
    case "fixClock":
      return (
        "correct this device's clock, then run the check again. If the " +
        "relay still refuses, ask " +
        (partnerRunsRelay
          ? "your partner to have the relay's operator check its clock."
          : "the relay's operator to check its clock.")
      );
    case "runAgainLater":
      return "run the check again later.";
    case "checkNetworkPath":
      return (
        "check the network path to the relay, including any proxy, then " +
        "run the check again."
      );
    case "askRelayOperator":
      return (
        (cause.kind === "relayNoAddress"
          ? "ask the relay's operator to fix the relay, "
          : "ask the relay's operator to check the relay and its key " +
            "table, ") + "then run the check again."
      );
    case "trustCertificateAuthority":
      return (
        `if this network intercepts TLS, ${TRUST_THE_NETWORK_CA}, then run ` +
        "the check again. Otherwise " +
        askAboutRelayCertificate(partnerRunsRelay)
      );
  }
}

/** The signing key's path, and how that place was chosen. */
function shownKey({ path: file, source }: SigningIdentityLocation): string {
  return `${shownPath(file)} (${signingIdentitySourceWords(source)})`;
}

/** The report's line on signed receipts, where no problem line covers it. */
function signedReceiptsLines(
  receipts: SignedReceipts | undefined,
  configFile: string,
): string[] {
  switch (receipts?.state) {
    case "on":
      return [
        `Signed receipts are on, with the signing key at ${shownKey(receipts.key)}.`,
      ];
    case "off":
      return [
        "Signed receipts are off. With them on, your signing key, a private " +
          "key, signs a receipt of each exchange. They are optional, but a " +
          "partner who signs refuses a run that does not." +
          (receipts.key === undefined
            ? ""
            : ` You already have a signing key file at ${shownKey(receipts.key)}.`) +
          (receipts.key === undefined
            ? " To turn them on, and make your signing key if you have none, "
            : " To turn them on, ") +
          "run alcove config " +
          `set${configFileArgument(configFile)} signing.mode=certificate`,
      ];
    default:
      return [];
  }
}

/** Ends every report on Windows, where `fs.access` reads no access list. */
const WRITE_UNCHECKED_LINE = "Write access to folders was not checked.";

/**
 * The report `alcove check` prints for the configuration at `configFile`: a
 * line naming the file and the count, then each problem as its setting and
 * cause, with the remedy on a line under it, and under a remedy that replaces
 * the signing identity, what that means for partners. Where the relays were
 * asked, a line then names each that answered. Each of `warnings` then gets a
 * line. A line then says of
 * `signedReceipts` whether they are on or off, where the signing key is, and
 * for off the command that turns them on; for a key missing from a named
 * path, how to make one goes under that problem. `given` holds the files the
 * command line named, for the
 * `alcove relay` commands this report words itself. The note
 * `unfinishedRun` an earlier run left then gets a line. The report
 * ends with the
 * note for each of `unusedCommonIds`, and how a key added for one reaches a
 * partner who has the terms, unless a problem found is remedied by a new
 * invitation, which gives the partner the terms.
 */
export function problemsReport(
  configFile: string,
  problems: readonly CheckProblem[],
  relays?: RelayFindings,
  given: Partial<RelayCheckFiles> = {},
  unusedCommonIds: readonly string[] = [],
  signedReceipts?: SignedReceipts,
  unfinishedRun?: CheckUnfinishedRun,
  warnings: readonly CheckWarning[] = [],
): string {
  const file = shownPath(configFile);
  const count =
    problems.length === 0
      ? "no problems"
      : problems.length === 1
        ? "1 problem"
        : `${problems.length} problems`;
  const lines = [`Checked config file ${file}: ${count} found.`];
  const newInvitation = problems.some(
    ({ remedy }) => remedy.kind === "newInvitation",
  );
  for (const found of problems) {
    const { setting, cause, remedy } = found;
    lines.push(
      `  ${sanitizeForDisplay(setting)}: ${causeText(
        setting,
        cause.kind,
      )(shownCause(cause, relays))}`,
      `    To fix, ${remedyText(
        remedy,
        setting,
        cause,
        configFile,
        given,
        relays?.otherKeyHeld?.has(found) === true,
        newInvitation,
      )}`,
    );
    if (replacesIdentity(remedy, cause.kind))
      lines.push(`    ${FORCE_MAKES_A_NEW_KEY}`);
    if (signedReceipts?.state === "missing" && signedReceipts.problem === found)
      lines.push(
        `    If you have no signing key yet, ${remedyText(
          signedReceipts.make,
          setting,
          cause,
          configFile,
          given,
          false,
          newInvitation,
        )}`,
      );
  }
  if (relays !== undefined && relays.refusal === undefined)
    lines.push(
      ...relays.answered.map(
        (url) => `The relay at ${redactAndSanitizeForDisplay(url)} answered.`,
      ),
      `For more on each relay, run ${commandOverGivenFiles("alcove relay check", given)}`,
    );
  lines.push(...warnings.map(({ message }) => shownWarning(message)));
  lines.push(...signedReceiptsLines(signedReceipts, configFile));
  if (unfinishedRun !== undefined)
    lines.push(unfinishedRunNotice(unfinishedRun, "check"));
  lines.push(
    ...unusedCommonIds.map((column) =>
      unusedCommonIdNote(
        "linkage key",
        sanitizeForDisplay(column),
        "linkage_terms.linkage_keys in the config file",
      ),
    ),
  );
  if (unusedCommonIds.length > 0 && !newInvitation)
    lines.push(
      "If your partner has already accepted these terms, then run " +
        commandOverGivenFiles("alcove terms update", given),
    );
  return lines.join("\n");
}

export function builder(cmd: Argv): Argv {
  return addLoggingOptions(
    cmd
      .usage(
        "Usage: $0 check [--config-file FILE] [--key-file FILE] [--relay] [--json]\n\n" +
          "Check that a run of alcove.yaml can use the files and folders it\n" +
          "names, as this process sees them (inside the container when run\n" +
          "there): each file is there and readable, the shared folder is\n" +
          "there and can be read and written, the signing key loads,\n" +
          "and, where no key_store is set, the key file holds a shared\n" +
          "secret that has not expired. Also report a webrtc connection\n" +
          "with no role, a setting whose value no run can use, and terms\n" +
          "every exchange is refused under: an expired legal agreement, or\n" +
          "no result for either party. On Windows, write access to folders\n" +
          "is not checked. Also say where an earlier run left a note that\n" +
          "it may have sent data and saved no exchange record, and name each\n" +
          "setting a run does not use. Neither is a problem. With --relay,\n" +
          "also ask each relay a run uses whether it answers, as alcove\n" +
          "relay check does. Each problem is printed with its setting, its\n" +
          "cause, and what to do, and the command then exits 78. Runs no\n" +
          "exchange and writes no file.\n" +
          "--relay can enroll the exchange's relay key at the registrar\n" +
          "your partner's invitation names, as a run does; without it, the\n" +
          "command contacts no host, and reads no credential file's\n" +
          "contents.",
      )
      .epilog(`See ${CHECK_DOC_URL}`)
      .option("config-file", {
        type: "string",
        describe: `the configuration to check (default: ${DEFAULT_CONFIG_PATH})`,
      })
      .option("relay", {
        type: "boolean",
        default: false,
        describe:
          "also ask the relays a WebRTC run uses, contacting the hosts a " +
          "run contacts, after naming them",
      })
      .option("key-file", {
        type: "string",
        describe:
          "the key file a run reads the shared secret from (default: " +
          `${DEFAULT_KEY_FILE_HELP})`,
      })
      .option("json", {
        type: "boolean",
        default: false,
        describe:
          "print one JSON line on stdout in place of the report: each " +
          "problem's setting, cause, and remedy",
      }),
  );
}

/**
 * Write `text` to stdout, resolving once it has left the process or the write
 * failed: the write's own callback, the one the result CSV's drain to stdout
 * waits on for its last line (`../util/dataIo`).
 */
function writeToStdout(text: string): Promise<void> {
  return new Promise((resolve) => {
    process.stdout.write(text, () => resolve());
  });
}

export async function handler(argv: Arguments): Promise<void> {
  let closeLogging: (() => void) | undefined;
  let writtenBeforeExit: Promise<void> | undefined;
  try {
    await runOrExit("check", async () => {
      const { log, writePlainLine, close } = configureLogging({
        logLevel: logLevelFlag(argv),
        logFile: singleValue(argv, "log-file") as string | undefined,
        name: "check",
      });
      closeLogging = close;
      const configPath = configFileFlag(argv);
      const keyFile = keyFileFlag(argv);
      const {
        problems,
        abandoned,
        signing,
        relays,
        unusedCommonIds,
        signedReceipts,
        unfinishedRun,
        warnings,
      } = await configurationProblems(configPath, {
        keyFile,
        ...(argv["relay"] === true && {
          relay: {
            writeStatementLine: (line) =>
              writePlainLine(redactAndSanitizeForDisplay(line)),
          },
        }),
      });
      if (argv["json"] === true && relays?.refusal !== undefined)
        log.error(renderFailureForOperator(relays.refusal));
      if (relays !== undefined && relays.refusal === undefined)
        for (const step of proxyFailureSteps())
          log.warn(redactAndSanitizeForDisplay(step));
      const output: CheckOutput = {
        version: CHECK_OUTPUT_VERSION,
        problems,
        signing,
        ...(unfinishedRun !== undefined && { unfinishedRun }),
        ...(warnings.length > 0 && { warnings }),
      };
      const unchecked =
        process.platform === "win32" ? `${WRITE_UNCHECKED_LINE}\n` : "";
      const written = writeToStdout(
        argv["json"] === true
          ? `${asciiSafeJsonText(JSON.stringify(output))}\n`
          : `${problemsReport(
              configPath,
              problems,
              relays,
              {
                ...(argv["config-file"] !== undefined && {
                  configFile: configPath,
                }),
                ...(argv["key-file"] !== undefined && { keyFile }),
              },
              unusedCommonIds,
              signedReceipts,
              unfinishedRun,
              warnings,
            )}\n${unchecked}`,
      );
      // Not process.exit: the report may still be draining to a pipe.
      if (problems.length > 0) process.exitCode = CHECK_PROBLEMS_EXIT_CODE;
      if (abandoned) writtenBeforeExit = written;
    });
  } finally {
    closeLogging?.();
  }
  if (writtenBeforeExit === undefined) return;
  // An abandoned check's file-system request holds the event loop until the
  // mount answers, so the process ends here once the report is out.
  const report = writtenBeforeExit;
  await settleWithinCeiling(PROCESS_RETURN_BUDGET_MS, () => report);
  process.exit(process.exitCode);
}

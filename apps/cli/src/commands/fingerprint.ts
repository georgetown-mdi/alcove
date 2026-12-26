import type { Argv, Arguments } from "yargs";
import fs from "node:fs";
import path from "node:path";

import { FINGERPRINT_OUTPUT_VERSION } from "@alcove/cli-contract";
import type { FingerprintOutput } from "@alcove/cli-contract";
import { UsageError } from "@alcove/errors/errors";
import { RUNTIME_ML_DSA_87_SUPPORT } from "@alcove/core/records/mlDsa87";
import { redactAndDisplayPartyIdentity } from "@alcove/core/records/partyIdentityDisplay";
import {
  computeCertificateFingerprint,
  createSuccessionStatement,
  generateSigningIdentity,
  isDualCertificate,
  parseSigningIdentity,
  serializeSigningIdentity,
  SIGNING_IDENTITY_V2_VERSION,
  signingKeyHandleFromIdentity,
} from "@alcove/core/records/signingIdentity";
import { getLogger } from "@alcove/untrusted-text/logger";
import {
  keepOperatorSuppliedText,
  messageWithOperatorText,
  operatorSuppliedText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import { redactAndRenderOperatorSuppliedText } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type { MlDsa87Support } from "@alcove/core/records/mlDsa87";
import type {
  SigningCertificate,
  SigningIdentity,
  SigningIdentityV2,
} from "@alcove/core/records/signingIdentity";
import { resolveConfigFilePath } from "@alcove/party-files/configFilePaths";
import {
  expandTilde,
  rewriteFileOwnerOnly,
  warnIfHardLinked,
} from "@alcove/party-files/fileUtils";
import { loadSigningIdentityFile } from "@alcove/party-files/signingIdentityFile";
import type { LoadedSigningIdentityFile } from "@alcove/party-files/signingIdentityFile";
import {
  isDefaultLocation,
  locateOwnSigningIdentity,
  SIGNING_IDENTITY_EXPLAINED,
  signingFolderOptionalNote,
  signingIdentitySourceWords,
  unavailableSigningIdentityError,
  warnOfSigningIdentityLocation,
} from "@alcove/party-files/signingIdentityLocation";
import type { SigningIdentityLocation } from "@alcove/party-files/signingIdentityLocation";
import { systemRealPath } from "@alcove/party-files/realPath";

import { DEFAULT_CONFIG_PATH, readConfigDocument } from "../config";
import {
  addLoggingOptions,
  EXCHANGE_CONFIG_FILE_DESCRIPTION,
  namedConfigFileFlag,
} from "../optionDefinitions";
import { optionalIdentity } from "../partyIdentity";
import type { SharedFolderConnection } from "../resultFile";
import { parseSensitiveJson } from "../sensitiveFile";
import {
  assertBindableIdentity,
  ownerOnlySigningFolder,
  resolveSigningIdentity,
  signingKeyWriteRefusal,
  usageErrorNamingPath,
  warnOfKeyFolder,
} from "../signingKey";
import type { SigningIdentityAction } from "../signingKey";
import { declarePositionals } from "../util/positionals";
import { runOrExit } from "../util/exit";
import { identityFlag, parseOrExit, singleValue } from "../util/flags";
import { asciiSafeJsonText } from "../util/jsonLine";
import { configureLogging, logLevelFlag } from "../util/logging";

// The signing identity is made here, and by `alcove config set` where it turns
// signed receipts on (../signingKey), not at exchange time, since an
// invitation states the inviter's fingerprint before any signed exchange.
// Creation is announced, never silent; regeneration is a gated action
// (`--force`) because it invalidates pins.
//
// Where the identity is kept: the path --identity-file or
// signing.identity_file names, else the default location
// (@alcove/cli-contract/signing-identity-location).

export function builder(cmd: Argv): Argv {
  const beforeLogging = declarePositionals(cmd, {
    command: "signing fingerprint",
    usage: "",
  })
    .usage(
      "Usage: $0 signing fingerprint [options]\n\n" +
        "Print the fingerprint of this party's signing key, making the key\n" +
        "first if there is none. It is kept in\n" +
        "~/.config/alcove (%LOCALAPPDATA%\\alcove on Windows, /run/signing in\n" +
        "the container image), or at --identity-file or signing.identity_file.\n" +
        "An invitation you create states the fingerprint, and a partner who\n" +
        "accepts it pins it.\n\n" +
        "With --upgrade, replace a signing key that signs with ECDSA P-256\n" +
        "alone with one that also signs with ML-DSA-87. Partners who pinned\n" +
        "the old fingerprint accept the new one on their next exchange.",
    )
    .option("identity", {
      type: "string",
      describe:
        "identity string to bind to a NEW signing key (name, org, " +
        "contact); defaults to linkage_terms.identity from the config. Ignored " +
        "when a signing key already exists unless --force is given",
    })
    .option("identity-file", {
      type: "string",
      describe:
        "path to the signing key file, created there if absent; " +
        "overrides signing.identity_file in the config and the default " +
        "location",
    })
    .option("config-file", {
      type: "string",
      describe: EXCHANGE_CONFIG_FILE_DESCRIPTION,
    })
    .option("force", {
      type: "boolean",
      default: false,
      describe:
        "regenerate the signing key even if one exists. This creates a " +
        "NEW key with a NEW fingerprint and INVALIDATES any fingerprint a " +
        "partner has already pinned. A partner who pinned the old one " +
        "refuses the new one until they check it with you and trust it on " +
        "their side",
    })
    .option("upgrade", {
      type: "boolean",
      default: false,
      describe:
        "replace the signing key with one that also signs with " +
        "ML-DSA-87, keeping its name. The new key has a new fingerprint " +
        "and a statement signed with the old key, from which a partner who " +
        "pinned the old fingerprint accepts the new one. Not with --force or " +
        "--identity",
    })
    .option("json", {
      type: "boolean",
      default: false,
      describe:
        "print one JSON line on stdout instead of the fingerprint alone: " +
        "the fingerprint, the name the signing key is bound to, whether " +
        "--upgrade can add an ML-DSA-87 key, and after --upgrade the " +
        "fingerprint it replaced",
    });
  return addLoggingOptions(beforeLogging);
}

interface ConfigHints {
  /** The configuration file read, where one was there. */
  configFile?: string;
  identityFile?: string;
  /** `identityFile` as the config writes it. */
  identityFileAsWritten?: string;
  identity?: string;
  /** The config's `connection` channel and the folders it shares. */
  connection?: SharedFolderConnection;
}

function sharedFolderConnection(
  value: unknown,
): SharedFolderConnection | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const fields = value as Record<string, unknown>;
  const channel = fields["channel"];
  if (typeof channel !== "string") return undefined;
  const connection: SharedFolderConnection = { channel };
  const folders = [
    ["path", "path", "path"],
    ["inboundPath", "inbound_path", "inboundPath"],
    ["outboundPath", "outbound_path", "outboundPath"],
  ] as const;
  for (const [field, snake, camel] of folders) {
    const folder = fields[snake] ?? fields[camel];
    if (typeof folder === "string") connection[field] = folder;
  }
  return connection;
}

// Read identity-file and identity hints from the config without requiring a
// fully valid exchange spec: the fingerprint command may run before the rest of
// the config exists. A missing default config is silently ignored; a missing
// EXPLICIT --config-file, or malformed YAML, is a usage error.
//
// The returned `identityFile` is absolute, a relative one resolved against the
// config's folder, while `--identity-file` resolves against the working
// directory, so the handler expands only the flag's value. With
// `identityFileReplaced` the config's value is not read, so it is neither
// resolved nor refused.
/** @internal exported for testing */
export function readConfigHints(
  configFile: string | undefined,
  explicit: boolean,
  identityFileReplaced = false,
): ConfigHints {
  const target = expandTilde(configFile ?? DEFAULT_CONFIG_PATH);
  const raw = readConfigDocument(target, {
    whenMissing: explicit ? "refuse" : "absent",
  });
  const root = (raw ?? {}) as Record<string, unknown>;
  const signing = (root["signing"] ?? {}) as Record<string, unknown>;
  const linkageTerms = (root["linkage_terms"] ??
    root["linkageTerms"] ??
    {}) as Record<string, unknown>;
  const identityFile = signing["identity_file"] ?? signing["identityFile"];
  const identity = linkageTerms["identity"];
  const read = typeof identityFile === "string" && !identityFileReplaced;
  const connection = sharedFolderConnection(root["connection"]);
  return {
    ...(connection !== undefined && { connection }),
    ...(raw !== undefined && { configFile: target }),
    identityFile: read
      ? resolveConfigFilePath(target, "signing.identity_file", identityFile)
      : undefined,
    ...(read && { identityFileAsWritten: identityFile }),
    identity: typeof identity === "string" ? identity : undefined,
  };
}

/**
 * What `alcove signing fingerprint` tells the operator of an identity without
 * an ML-DSA-87 key, only where this runtime signs with ML-DSA-87
 * (docs/spec/SIGNED_RECEIPT.md, "Earlier certificate and identity versions").
 */
const UPGRADE_AVAILABLE_NOTICE =
  "This signing key file has no ML-DSA-87 key. Add one with 'alcove signing " +
  "fingerprint --upgrade' on the same signing key file: a partner who pinned " +
  "this fingerprint accepts the upgraded one on its next exchange with you.";

/**
 * Whether `--upgrade` can add an ML-DSA-87 key to the identity `certificate`
 * belongs to: it has none, and this runtime signs with ML-DSA-87.
 */
async function upgradeCanAddMlDsa87Key(
  certificate: SigningCertificate,
  mlDsa87: MlDsa87Support,
): Promise<boolean> {
  return !isDualCertificate(certificate) && (await mlDsa87.signs());
}

/**
 * Print the command's result on stdout, regardless of log level: the bare
 * fingerprint, so `FP=$(alcove signing fingerprint)` captures a clean value,
 * or with `--json` the {@link FingerprintOutput} line.
 */
function printResult(
  json: boolean,
  result: Omit<FingerprintOutput, "version">,
): void {
  if (!json) {
    console.log(result.fingerprint);
    return;
  }
  const output: FingerprintOutput = {
    version: FINGERPRINT_OUTPUT_VERSION,
    ...result,
  };
  console.log(asciiSafeJsonText(JSON.stringify(output)));
}

// All diagnostics route through the logger, leaving stdout to the result.
async function report(
  log: ReturnType<typeof getLogger>,
  action: SigningIdentityAction,
  location: SigningIdentityLocation,
  identity: SigningIdentity,
  fingerprint: string,
  mlDsa87: MlDsa87Support,
  json: boolean,
  newKeyWarned: boolean,
): Promise<void> {
  const cert = identity.certificate;
  const where = isDefaultLocation(location)
    ? `, ${signingIdentitySourceWords(location.source)}`
    : "";
  log.info(
    `${action} signing key at ${redactAndRenderOperatorSuppliedText(
      operatorSuppliedText(location.path),
    )}${where}. It signs with ${signsWith(cert)}.`,
  );
  log.info(`  Identity: ${redactAndDisplayPartyIdentity(cert.identity)}`);
  if (action === "Created") {
    log.info(SIGNING_IDENTITY_EXPLAINED);
    const optional = signingFolderOptionalNote(location);
    if (optional !== undefined) log.info(optional);
  }
  // The regeneration warning goes through the logger, not an ungated stderr
  // write: it obeys --log-level and --log-file like every other warning, and
  // leaves stdout holding only the value a caller captures.
  if (action === "Regenerated" && !newKeyWarned)
    log.warn(
      "This is a new signing key with a new fingerprint. A partner who pinned " +
        "the previous one refuses it until they trust this one: their run " +
        "stops and shows both fingerprints, so check this fingerprint with " +
        "them.",
    );
  log.info(
    "An invitation you create states this fingerprint, and a partner who " +
      "accepts it pins it as signing.partner_fingerprint. Keep the signing key " +
      "file private (it holds your signing private key).",
  );
  const upgradable = await upgradeCanAddMlDsa87Key(cert, mlDsa87);
  if (upgradable) log.info(UPGRADE_AVAILABLE_NOTICE);
  // Printed last so on an interactive terminal it follows the line about the
  // invitation stating it.
  printResult(json, {
    fingerprint,
    boundIdentity: cert.identity,
    upgradable,
  });
}

/** What a certificate's holder signs with, as the report names it. */
function signsWith(certificate: SigningCertificate): string {
  return isDualCertificate(certificate)
    ? "ECDSA P-256 and ML-DSA-87"
    : "ECDSA P-256 alone";
}

/** The certificate an identity's `succession` names as its predecessor. */
function successionPredecessor(
  identity: SigningIdentity | undefined,
): SigningCertificate | undefined {
  return identity?.version === SIGNING_IDENTITY_V2_VERSION
    ? identity.succession?.certificate
    : undefined;
}

const UPGRADE_WITH_FORCE_REFUSAL =
  "--upgrade cannot be combined with --force; nothing was changed. Run " +
  "--upgrade alone to keep your partners' pins working, or --force alone to " +
  "make a new signing key, which every partner must pin again.";

const UPGRADE_WITH_IDENTITY_REFUSAL =
  "--upgrade cannot be combined with --identity: the upgraded key keeps " +
  "the name the current one is bound to; nothing was changed. Run --upgrade " +
  "without --identity, or make a new signing key under another name with " +
  "--force --identity NAME, which every partner must pin again.";

/**
 * Replace the v1 or ECDSA-only identity `loaded` with a dual successor under
 * the same label, whose `succession` the predecessor's P-256 key signs
 * (docs/spec/SIGNED_RECEIPT.md, "Where it is made"). The new document is
 * parsed as a load parses it before it is written, and is written owner-only,
 * atomically, only if the file still holds the bytes `loaded` was read from.
 *
 * @throws {UsageError} where this runtime cannot sign with ML-DSA-87, the
 *   label fails {@link assertBindableIdentity}, or the file changed.
 */
async function upgradeSigningIdentity(
  identityPath: string,
  loaded: LoadedSigningIdentityFile,
  mlDsa87: MlDsa87Support,
  writeIdentity: IdentityWriter,
  log: ReturnType<typeof getLogger>,
): Promise<SigningIdentityV2> {
  const predecessor = loaded.identity;
  if (!(await mlDsa87.signs()))
    throw usageErrorNamingPath(
      messageWithOperatorText`this runtime cannot make an ML-DSA-87 key, so the signing key at ${operatorSuppliedText(
        identityPath,
      )} was not upgraded and is unchanged. Run the upgrade where alcove signs with ML-DSA-87, such as the alcove image (not the -fips image). The key keeps working here as it is.`,
    );
  const label = predecessor.certificate.identity;
  assertBindableIdentity(label, true);
  const successor = await generateSigningIdentity(label, {
    format: "v2",
    mlDsa87,
  });
  if (!isDualCertificate(successor.certificate))
    throw new Error("the upgrade made a signing key without an ML-DSA-87 key");
  const document: SigningIdentityV2 = {
    ...successor,
    succession: await createSuccessionStatement(
      await signingKeyHandleFromIdentity(predecessor, { mlDsa87 }),
      successor.certificate,
    ),
  };
  const serialized = serializeSigningIdentity(document);
  const upgraded = await parseSigningIdentity(
    parseSensitiveJson(serialized, "the upgraded signing key"),
    { mlDsa87 },
  );
  // Best effort: a write landing between this read and the rename below is
  // still replaced.
  let onDiskNow: Buffer | undefined;
  try {
    onDiskNow = fs.readFileSync(identityPath);
  } catch {
    onDiskNow = undefined;
  }
  if (onDiskNow === undefined || !onDiskNow.equals(loaded.bytes))
    throw usageErrorNamingPath(
      messageWithOperatorText`the signing key file at ${operatorSuppliedText(
        identityPath,
      )} changed while the upgrade ran, so the upgrade was not written. Check what changed it, then run the upgrade again.`,
    );
  warnIfHardLinked(
    identityPath,
    "signing key file",
    "signing private key",
    log,
  );
  try {
    writeIdentity(identityPath, serialized);
  } catch (err) {
    throw await identityWriteFailure(
      identityPath,
      loaded.bytes,
      serialized,
      predecessor,
      upgraded,
      err,
    );
  }
  return upgraded;
}

/** Writes an identity file's content atomically, owner-only. */
type IdentityWriter = (path: string, content: string) => void;

const DELETE_REPLACED_COPIES =
  "Delete every other copy of the replaced signing key file, including the " +
  "original a copy was upgraded from and any other name a hard link gave " +
  "the replaced file: its key can still move your partners' pins.";

/**
 * The hint that the folder the upgrade writes into must be writable: the
 * folder of the identity file, or of the file a link at `identityPath` names,
 * since the write goes through the link.
 */
function identityFolderMustBeWritable(
  identityPath: string,
): ReturnType<typeof messageWithOperatorText> {
  let written = identityPath;
  let throughLink = false;
  try {
    const isLink = fs.lstatSync(identityPath).isSymbolicLink();
    written = systemRealPath(identityPath);
    throughLink = isLink;
  } catch {
    /* the folder of the path as given is the best that can be named */
  }
  const folder = operatorSuppliedText(path.dirname(written));
  return throughLink
    ? messageWithOperatorText` The upgrade writes a new file beside the file the link at that path names, so ${folder} must be writable.`
    : messageWithOperatorText` The upgrade writes a new file beside the signing key file, so ${folder} must be writable.`;
}

/**
 * The error for a failed write of the upgraded identity, by what is on disk
 * once it has failed: the file still as it was (`original`), already the new
 * one (the write fails after its rename where the flush does), or neither. It
 * is not a {@link UsageError}, so the run exits as it does for any failed write.
 */
async function identityWriteFailure(
  identityPath: string,
  original: Buffer,
  serialized: string,
  predecessor: SigningIdentity,
  upgraded: SigningIdentityV2,
  cause: unknown,
): Promise<Error> {
  let onDisk: Buffer | undefined;
  try {
    onDisk = fs.readFileSync(identityPath);
  } catch {
    onDisk = undefined;
  }
  const reason = cause instanceof Error ? cause.message : String(cause);
  const code = (cause as NodeJS.ErrnoException | undefined)?.code;
  let message: ReturnType<typeof messageWithOperatorText>;
  if (onDisk?.equals(Buffer.from(serialized, "utf8")) === true) {
    message = messageWithOperatorText`the signing key at ${operatorSuppliedText(
      identityPath,
    )} was upgraded, but writing it did not finish: ${reason}. Replaced fingerprint: ${await computeCertificateFingerprint(
      predecessor.certificate,
    )}. New fingerprint: ${await computeCertificateFingerprint(
      upgraded.certificate,
    )}. ${DELETE_REPLACED_COPIES}`;
  } else if (onDisk === undefined || !onDisk.equals(original)) {
    const unknown =
      onDisk === undefined
        ? "The file could not be read afterwards"
        : "The file holds neither the key it held before nor the upgrade";
    message = messageWithOperatorText`writing the upgraded signing key to ${operatorSuppliedText(
      identityPath,
    )} failed: ${reason}. ${unknown}, so check what the file holds before running anything that uses it.`;
  } else {
    const writable =
      code === "EACCES" || code === "EPERM" || code === "EROFS"
        ? identityFolderMustBeWritable(identityPath)
        : messageWithOperatorText``;
    message = messageWithOperatorText`the signing key at ${operatorSuppliedText(
      identityPath,
    )} is unchanged: writing the upgrade failed: ${reason}.${writable}`;
  }
  return keepOperatorSuppliedText(new Error(message.text), message);
}

/**
 * `alcove signing fingerprint --upgrade`: upgrade the identity at
 * `identityPath`, or answer an identity that already has an ML-DSA-87 key with
 * its fingerprint and no change. Prints the resulting fingerprint on stdout,
 * alone or, with `json`, in the {@link FingerprintOutput} line.
 */
async function runUpgrade(input: {
  identityPath: string;
  identityFileAsWritten: string | undefined;
  mlDsa87: MlDsa87Support;
  writeIdentity: IdentityWriter;
  log: ReturnType<typeof getLogger>;
  /** Thrown, with nothing written, where the upgrade would write. */
  writeRefusal: UsageError | undefined;
  json: boolean;
}): Promise<void> {
  const { identityPath, mlDsa87, writeIdentity, log } = input;
  const loaded = await loadSigningIdentityFile(
    identityPath,
    input.identityFileAsWritten,
    { mlDsa87 },
  );
  if (loaded === undefined)
    throw usageErrorNamingPath(
      messageWithOperatorText`there is no signing key at ${operatorSuppliedText(
        identityPath,
      )} to upgrade; nothing was written. Check the path, or run 'alcove signing fingerprint' without --upgrade to make a new signing key there.`,
    );
  const before = loaded.identity;
  const alreadyDual = isDualCertificate(before.certificate);
  if (!alreadyDual && input.writeRefusal !== undefined)
    throw input.writeRefusal;
  const identity = alreadyDual
    ? before
    : await upgradeSigningIdentity(
        identityPath,
        loaded,
        mlDsa87,
        writeIdentity,
        log,
      );

  const fingerprint = await computeCertificateFingerprint(identity.certificate);
  let replacedFingerprint: string | undefined;
  if (alreadyDual) {
    const predecessor = successionPredecessor(identity);
    log.info(
      `the signing key at ${redactAndRenderOperatorSuppliedText(
        operatorSuppliedText(identityPath),
      )} already signs with ${signsWith(identity.certificate)}; nothing was ` +
        "changed." +
        (predecessor === undefined
          ? ""
          : ` The fingerprint its upgrade replaced is ${await computeCertificateFingerprint(predecessor)}.`),
    );
  } else {
    log.info(
      `Upgraded the signing key at ${redactAndRenderOperatorSuppliedText(
        operatorSuppliedText(identityPath),
      )}. It signs with ${signsWith(identity.certificate)}.`,
    );
    replacedFingerprint = await computeCertificateFingerprint(
      before.certificate,
    );
    log.warn(
      "Replaced fingerprint: " +
        `${replacedFingerprint}. New ` +
        `fingerprint: ${fingerprint}. A partner who pinned the replaced ` +
        "fingerprint accepts the new one on its next exchange with you, " +
        "from a statement the signing key file keeps, signed with the replaced " +
        "key, and its run shows both fingerprints. An invitation you create " +
        "states the new fingerprint. Leave the statement in the file until " +
        "every partner has run with you since the upgrade or been re-invited. " +
        DELETE_REPLACED_COPIES,
    );
  }
  printResult(input.json, {
    fingerprint,
    boundIdentity: identity.certificate.identity,
    upgradable: await upgradeCanAddMlDsa87Key(identity.certificate, mlDsa87),
    ...(replacedFingerprint !== undefined && { replacedFingerprint }),
  });
}

/**
 * The `alcove signing fingerprint` command. `options.mlDsa87` is what this
 * runtime does with ML-DSA-87, the process's probes by default;
 * `options.writeIdentity` is how an upgraded identity is written, an owner-only
 * atomic write by default.
 */
export async function handler(
  argv: Arguments,
  options: { mlDsa87?: MlDsa87Support; writeIdentity?: IdentityWriter } = {},
): Promise<void> {
  // No logger yet: parseOrExit, not runOrExit, reports a bad --log-level.
  const logLevel = parseOrExit(() => logLevelFlag(argv));
  // Diagnostics stay off stdout: report() prints only the bare fingerprint
  // through console.log.
  const { log, close: closeLogging } = parseOrExit(() =>
    configureLogging({
      logLevel,
      logFile: singleValue(argv, "log-file") as string | undefined,
      name: "identity-fingerprint",
    }),
  );

  try {
    await runOrExit(log, async () => {
      // Read the single-value flags through singleValue inside the boundary so
      // a repeated flag raises a UsageError mapped to exit 64.
      // `force` and `upgrade` are booleans (last-one-wins on repeat), so they
      // keep a plain cast.
      const typedIdentity = identityFlag(argv);
      // Bound as typed: a certificate matches linkage_terms.identity byte for byte.
      const identityArg =
        optionalIdentity(typedIdentity) === undefined
          ? undefined
          : typedIdentity;
      const identityFileArg = singleValue(argv, "identity-file") as
        string | undefined;
      const configFileArg = namedConfigFileFlag(argv);
      const force = argv["force"] as boolean;
      const upgrade = argv["upgrade"] === true;
      const json = argv["json"] === true;
      if (upgrade && force) throw new UsageError(UPGRADE_WITH_FORCE_REFUSAL);
      if (upgrade && identityArg !== undefined)
        throw new UsageError(UPGRADE_WITH_IDENTITY_REFUSAL);
      const mlDsa87 = options.mlDsa87 ?? RUNTIME_ML_DSA_87_SUPPORT;
      const hints = readConfigHints(
        configFileArg,
        configFileArg !== undefined,
        identityFileArg !== undefined,
      );
      const location = locateOwnSigningIdentity({
        flag: identityFileArg,
        configured: hints.identityFile,
        configFile: hints.configFile,
      });
      if (location.kind === "unavailable")
        throw unavailableSigningIdentityError(location);
      const identityPath = location.path;
      const { identityFileAsWritten } = hints;
      const writeRefusal = signingKeyWriteRefusal(location, hints.connection);
      if (
        writeRefusal !== undefined &&
        !upgrade &&
        (force || !fs.existsSync(identityPath))
      )
        throw writeRefusal;
      warnOfSigningIdentityLocation(location, log);
      if (upgrade) {
        await runUpgrade({
          identityPath,
          identityFileAsWritten,
          mlDsa87,
          writeIdentity: options.writeIdentity ?? rewriteFileOwnerOnly,
          log,
          writeRefusal,
          json,
        });
        return;
      }
      const { identity, action, newKeyWarned } = await resolveSigningIdentity({
        identityPath,
        ...(identityFileAsWritten !== undefined && { identityFileAsWritten }),
        identityArg,
        configIdentity: hints.identity,
        force,
        log,
        mlDsa87,
        ownerOnlyFolder: ownerOnlySigningFolder(location),
      });
      if (action === "Created")
        warnOfKeyFolder(location, hints.connection, log);

      const fingerprint = await computeCertificateFingerprint(
        identity.certificate,
      );

      await report(
        log,
        action,
        location,
        identity,
        fingerprint,
        mlDsa87,
        json,
        newKeyWarned === true,
      );
    });
  } finally {
    closeLogging();
  }
}

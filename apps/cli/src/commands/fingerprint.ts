import type { Argv, Arguments } from "yargs";
import fs from "node:fs";

import { FINGERPRINT_OUTPUT_VERSION } from "@alcove/cli-contract";
import type { FingerprintOutput } from "@alcove/cli-contract";
import { RUNTIME_ML_DSA_87_SUPPORT } from "@alcove/core/records/mlDsa87";
import { redactAndDisplayPartyIdentity } from "@alcove/core/records/partyIdentityDisplay";
import {
  computeCertificateFingerprint,
  isDualCertificate,
} from "@alcove/core/records/signingIdentity";
import { getLogger } from "@alcove/untrusted-text/logger";
import { operatorSuppliedText } from "@alcove/untrusted-text/operatorSuppliedText";
import { redactAndRenderOperatorSuppliedText } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type { MlDsa87Support } from "@alcove/core/records/mlDsa87";
import type {
  SigningCertificate,
  SigningIdentity,
} from "@alcove/core/records/signingIdentity";
import {
  pathsNameOneFile,
  resolveConfigFilePath,
} from "@alcove/party-files/configFilePaths";
import { expandTilde } from "@alcove/party-files/fileUtils";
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

import { DEFAULT_CONFIG_PATH, readConfigDocument } from "../config";
import {
  addLoggingOptions,
  EXCHANGE_CONFIG_FILE_DESCRIPTION,
  namedConfigFileFlag,
} from "../optionDefinitions";
import { optionalIdentity } from "../partyIdentity";
import type { SharedFolderConnection } from "../resultFile";
import {
  ownerOnlySigningFolder,
  previousFingerprintNote,
  resolveSigningIdentity,
  signingKeyWriteRefusal,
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
        "accepts it pins it.",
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
        "their side. A warning states the old fingerprint where it can be " +
        "read: keep a note of it, since receipts signed with the old key " +
        "verify only with it",
    })
    .option("json", {
      type: "boolean",
      default: false,
      describe:
        "print one JSON line on stdout instead of the fingerprint alone: " +
        "the fingerprint and the name the signing key is bound to",
    });
  return addLoggingOptions(beforeLogging);
}

interface ConfigHints {
  /** The configuration file read, where one was there. */
  configFile?: string;
  identityFile?: string;
  /** `identityFile` as the config writes it. */
  identityFileAsWritten?: string;
  /** What the config writes at `signing.identity_file`, also where a flag
   * replaces it. */
  configuredIdentityFile?: string;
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
    ...(typeof identityFile === "string" && {
      configuredIdentityFile: identityFile,
    }),
    identity: typeof identity === "string" ? identity : undefined,
  };
}

/** Whether a run of the configuration `hints` was read from signs with the key
 * at `identityPath`. */
function runLoadsKey(identityPath: string, hints: ConfigHints): boolean {
  const { configFile, configuredIdentityFile } = hints;
  if (configFile === undefined) return false;
  if (configuredIdentityFile !== undefined)
    return pathsNameOneFile(configuredIdentityFile, configFile, identityPath);
  const location = locateOwnSigningIdentity({ configFile });
  return (
    location.kind === "located" &&
    pathsNameOneFile(location.path, configFile, identityPath)
  );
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
function report(
  log: ReturnType<typeof getLogger>,
  action: SigningIdentityAction,
  location: SigningIdentityLocation,
  identity: SigningIdentity,
  fingerprint: string,
  json: boolean,
  replaced: { newKeyWarned: boolean; previousFingerprint?: string },
): void {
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
  if (action === "Regenerated" && !replaced.newKeyWarned)
    log.warn(
      "This is a new signing key with a new fingerprint. A partner who pinned " +
        "the previous one refuses it until they trust this one: their run " +
        "stops and shows both fingerprints, so check this fingerprint with " +
        "them." +
        (replaced.previousFingerprint === undefined
          ? ""
          : ` ${previousFingerprintNote(replaced.previousFingerprint)}`),
    );
  log.info(
    "An invitation you create states this fingerprint, and a partner who " +
      "accepts it pins it as signing.partner_fingerprint. Keep the signing key " +
      "file private (it holds your signing private key).",
  );
  // Printed last so on an interactive terminal it follows the line about the
  // invitation stating it.
  printResult(json, { fingerprint, boundIdentity: cert.identity });
}

/** What a certificate's holder signs with, as the report names it. */
function signsWith(certificate: SigningCertificate): string {
  return isDualCertificate(certificate)
    ? "ECDSA P-256 and ML-DSA-87"
    : "ECDSA P-256 alone";
}

/**
 * The `alcove signing fingerprint` command. `options.mlDsa87` is what this
 * runtime does with ML-DSA-87, the process's probes by default.
 */
export async function handler(
  argv: Arguments,
  options: { mlDsa87?: MlDsa87Support } = {},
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
      // `force` is a boolean (last-one-wins on repeat), so it keeps a plain
      // cast.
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
      const json = argv["json"] === true;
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
      if (writeRefusal !== undefined && (force || !fs.existsSync(identityPath)))
        throw writeRefusal;
      warnOfSigningIdentityLocation(location, log);
      const { identity, action, newKeyWarned, previousFingerprint } =
        await resolveSigningIdentity({
          identityPath,
          ...(identityFileArg === undefined
            ? { configFile: hints.configFile }
            : { runLoadsKey: () => runLoadsKey(identityPath, hints) }),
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

      report(log, action, location, identity, fingerprint, json, {
        newKeyWarned: newKeyWarned === true,
        ...(previousFingerprint !== undefined && { previousFingerprint }),
      });
    });
  } finally {
    closeLogging();
  }
}

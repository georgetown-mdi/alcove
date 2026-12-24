import type { Argv, Arguments } from "yargs";
import fs from "node:fs";
import path from "node:path";

import { FINGERPRINT_OUTPUT_VERSION } from "@alcove/cli-contract";
import type { FingerprintOutput } from "@alcove/cli-contract";
import { anchoredPath } from "@alcove/cli-contract/config-paths";
import {
  MAX_TEXT_LENGTH,
  PRIVATE_KEY_IDENTITY_MESSAGE,
  reasonTermsCannotStateIdentity,
  TEXT_CONTROL_CHAR_MESSAGE,
  TEXT_CONTROL_CHAR_PATTERN,
  TEXT_DIRECTION_MESSAGE,
} from "@alcove/linkage-terms/linkageTermsSchema";
import { UsageError } from "@alcove/errors/errors";
import { RUNTIME_ML_DSA_87_SUPPORT } from "@alcove/core/records/mlDsa87";
import { redactAndDisplayPartyIdentity } from "@alcove/core/records/partyIdentityDisplay";
import {
  computeCertificateFingerprint,
  createSuccessionStatement,
  generateSigningIdentity,
  isDualCertificate,
  parseSigningIdentity,
  serializeCertificate,
  serializeSigningIdentity,
  SIGNING_IDENTITY_V2_VERSION,
  signingKeyHandleFromIdentity,
} from "@alcove/core/records/signingIdentity";
import { getLogger } from "@alcove/untrusted-text/logger";
import { BIDI_CONTROL_PATTERN } from "@alcove/untrusted-text/nameControls";
import {
  keepOperatorSuppliedText,
  messageWithOperatorText,
  operatorSuppliedText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import {
  holdsPrivateKeyMaterial,
  redactAndRenderOperatorSuppliedText,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type { MlDsa87Support } from "@alcove/core/records/mlDsa87";
import type {
  SigningCertificate,
  SigningIdentity,
  SigningIdentityV2,
} from "@alcove/core/records/signingIdentity";

import { DEFAULT_CONFIG_PATH, readConfigDocument } from "../config";
import { resolveConfigFilePath } from "../config/configFilePaths";
import {
  expandTilde,
  FileExistsError,
  rewriteFileOwnerOnly,
  warnIfHardLinked,
  writeFileAtomic,
} from "../fileUtils";
import {
  addLoggingOptions,
  EXCHANGE_CONFIG_FILE_DESCRIPTION,
  namedConfigFileFlag,
} from "../optionDefinitions";
import { classifyKeyPath } from "../keyPathClassification";
import { sharedFolderHolding } from "../resultFile";
import type { SharedFolderConnection } from "../resultFile";
import { parseSensitiveJson } from "../sensitiveFile";
import { declarePositionals } from "../util/positionals";
import { warnOnIdentityDivergence } from "../signingIdentityDivergence";
import {
  FORCE_MAKES_A_NEW_KEY,
  IdentityFormatVersionError,
  loadSigningIdentity,
  loadSigningIdentityFile,
  readableBoundLabel,
  saveSigningIdentity,
  signingIdentityRefusalReason,
} from "../signingIdentityFile";
import type { LoadedSigningIdentityFile } from "../signingIdentityFile";
import {
  identityInSharedFolderError,
  identityInUnmountedFolderError,
  isDefaultLocation,
  locateOwnSigningIdentity,
  SIGNING_IDENTITY_EXPLAINED,
  signingFolderOptionalNote,
  signingIdentitySourceWords,
  unavailableSigningIdentityError,
  unmountedSigningFolderHolding,
  warnOfSigningIdentityLocation,
} from "../signingIdentityLocation";
import type { SigningIdentityLocation } from "../signingIdentityLocation";
import { runOrExit } from "../util/exit";
import { parseOrExit, singleValue } from "../util/flags";
import { configureLogging, logLevelFlag } from "../util/logging";
import { systemRealPath } from "../util/realPath";

// `alcove identity fingerprint` is the front door to the signing identity:
// generation is lazy and anchored here, not at exchange time, since an
// invitation states the inviter's fingerprint before any signed exchange.
// Creation is announced, never silent; regeneration is a gated action
// (`--force`) because it invalidates pins.
//
// Where the identity is kept: the path --identity-file or
// signing.identity_file names, else the default location
// (@alcove/cli-contract/signing-identity-location). This command is the only
// one that creates an identity.

export function builder(cmd: Argv): Argv {
  const beforeLogging = declarePositionals(cmd, {
    command: "identity fingerprint",
    usage: "",
  })
    .usage(
      "Usage: $0 identity fingerprint [options]\n\n" +
        "Print the fingerprint of this party's signing certificate, creating\n" +
        "the signing identity first if it does not exist yet. It is kept in\n" +
        "~/.config/alcove (%LOCALAPPDATA%\\alcove on Windows, /run/signing in\n" +
        "the container image), or at --identity-file or signing.identity_file.\n" +
        "An invitation you create states the fingerprint, and a partner who\n" +
        "accepts it pins it.\n\n" +
        "With --upgrade, replace an identity that signs with ECDSA P-256\n" +
        "alone with one that also signs with ML-DSA-87. Partners who pinned\n" +
        "the old fingerprint accept the new one on their next exchange.",
    )
    .option("identity", {
      type: "string",
      describe:
        "identity string to bind to a NEW signing identity (name, org, " +
        "contact); defaults to linkage_terms.identity from the config. Ignored " +
        "when an identity already exists unless --force is given",
    })
    .option("identity-file", {
      type: "string",
      describe:
        "path to the signing identity file, created there if absent; " +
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
        "regenerate the signing identity even if one exists. This creates a " +
        "NEW key with a NEW fingerprint and INVALIDATES any fingerprint a " +
        "partner has already pinned. A partner who pinned the old one " +
        "refuses the new one until they check it with you and trust it on " +
        "their side",
    })
    .option("upgrade", {
      type: "boolean",
      default: false,
      describe:
        "replace the signing identity with one that also signs with " +
        "ML-DSA-87, keeping its name. The new identity has a new fingerprint " +
        "and a statement signed with the old key, from which a partner who " +
        "pinned the old fingerprint accepts the new one. Not with --force or " +
        "--identity",
    })
    .option("export-certificate", {
      type: "string",
      describe:
        "also write this party's public certificate (no private key) to the " +
        "given path, for sharing with a partner. A file there holding this " +
        "identity's certificate from before its upgrade is replaced. Any " +
        "other file already at the path is replaced only with --force, which " +
        "also regenerates the signing identity and invalidates every " +
        "partner's pin; remove the stale file yourself to replace only the " +
        "export",
    })
    .option("json", {
      type: "boolean",
      default: false,
      describe:
        "print one JSON line on stdout instead of the fingerprint alone: " +
        "the fingerprint, whether --upgrade can add an ML-DSA-87 key, and " +
        "after --upgrade the fingerprint it replaced",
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
 * Hold an identity label to the shape a linkage-terms document holds its
 * `identity` to, before it is bound into a certificate.
 *
 * The label reaches this command from `--identity` or `linkage_terms.identity`
 * without passing through `LinkageTermsSchema`, which is where every other
 * route into that field is bounded and refused its three content rules; the
 * console's fingerprint route applies the same rules at its own boundary.
 * Unchecked here, the CLI would mint certificates holding labels the terms
 * document itself refuses -- and this one is not a transient: it is bound into
 * a long-lived certificate, read back and DISPLAYED by whoever pinned the
 * fingerprint, long after the run that chose it.
 *
 * Applied to the value actually being bound, whichever source supplied it, the
 * binding continued by a `--force` re-key included: what a new certificate
 * holds is what the check is about.
 *
 * It holds the length bound and all three content rules the terms document
 * holds that field to: the control characters
 * ({@link TEXT_CONTROL_CHAR_PATTERN}), the nine text-direction embedding,
 * override and isolate characters ({@link BIDI_CONTROL_PATTERN}), one of which
 * opens a layout scope that reorders the copy the certificate's identity is
 * displayed beside, and private key material
 * ({@link holdsPrivateKeyMaterial}), which a terms document refuses so a
 * redaction marker cannot stand where a party names itself. The implicit marks
 * U+200E, U+200F and U+061C stay admitted, as they do there.
 *
 * No message echoes the label. The offending value is the operator's own text
 * and naming it back adds nothing to a rule about its shape, which is the
 * discipline the terms document's own refusals keep -- and a label holding a
 * key must not be written back out at all.
 *
 * An upgrade binds the label the identity already has, since no succession
 * statement renames a party, so its refusals name the new identity
 * `--force --identity` makes instead.
 */
function assertBindableIdentity(identity: string, upgrade = false): void {
  const remedy = (supply: string): string =>
    upgrade ? UPGRADE_LABEL_REMEDY : supply;
  if (TEXT_CONTROL_CHAR_PATTERN.test(identity))
    throw new UsageError(
      "the identity to bind into the signing certificate cannot be used: " +
        `${TEXT_CONTROL_CHAR_MESSAGE}. ` +
        remedy(
          "Supply one that has none, through --identity or " +
            "linkage_terms.identity.",
        ),
    );
  if (BIDI_CONTROL_PATTERN.test(identity))
    throw new UsageError(
      "the identity to bind into the signing certificate cannot be used: " +
        `${TEXT_DIRECTION_MESSAGE}. ` +
        remedy(
          "Supply one that has none, through --identity or " +
            "linkage_terms.identity.",
        ),
    );
  if (holdsPrivateKeyMaterial(identity))
    throw new UsageError(
      "the identity to bind into the signing certificate cannot be used: " +
        `${PRIVATE_KEY_IDENTITY_MESSAGE}. ` +
        remedy(
          "Supply this party's name, through --identity or " +
            "linkage_terms.identity.",
        ),
    );
  if (identity.length > MAX_TEXT_LENGTH)
    throw new UsageError(
      "the identity to bind into the signing certificate is too long: it must " +
        `be at most ${MAX_TEXT_LENGTH} characters, the bound the linkage ` +
        "terms hold the same value to." +
        (upgrade ? ` ${UPGRADE_LABEL_REMEDY}` : ""),
    );
}

/** What an upgrade refused for the label it would keep says to do. */
const UPGRADE_LABEL_REMEDY =
  "An upgrade keeps the identity the certificate is bound to, so the " +
  "identity was not upgraded. Make a new one with 'alcove identity " +
  "fingerprint --force --identity NAME' instead, which every partner must " +
  "pin again.";

/** Why the identity file a `--force` run replaces did not load, as `err` says. */
function whyNotLoaded(err: unknown): string {
  if (err instanceof IdentityFormatVersionError)
    return `${err.age === "newer" ? "a newer" : "an older"} version of Alcove wrote it`;
  switch (signingIdentityRefusalReason(err)) {
    case "unreadable":
      return "it could not be read";
    case "unmovable":
      return "it is in an older format this version cannot use";
    case "unsignable":
      return "its ML-DSA-87 key cannot sign here";
    default:
      return "it is not a signing identity this version can read";
  }
}

/**
 * The refusal of a `--force` run over an identity file that did not load
 * (`err`), where no name is available to bind the new key to.
 */
function cannotReplaceUnnamedError(
  identityPath: string,
  err: unknown,
): UsageError {
  return usageErrorNamingPath(
    messageWithOperatorText`Cannot replace the signing identity at ${operatorSuppliedText(
      identityPath,
    )}: ${whyNotLoaded(err)}, and it states no name this command can use. Nothing was changed. Run again with --force --identity "Name, Organization, contact".`,
  );
}

/** The signing-identity action taken by {@link resolveSigningIdentity}. */
export type SigningIdentityAction = "Created" | "Regenerated" | "Loaded";

/** Inputs to {@link resolveSigningIdentity}, with paths/strings already
 * resolved from CLI flags and config hints. */
export interface ResolveSigningIdentityInput {
  identityPath: string;
  /** `identityPath` as the config's `signing.identity_file` writes it. */
  identityFileAsWritten?: string;
  /** `--identity`; binds a new identity, or (with no existing file) names it. */
  identityArg?: string;
  /** `linkage_terms.identity` from the config, used when no `--identity`, and
   * the value the resolved identity is checked for divergence against. */
  configIdentity?: string;
  /** `--force`: regenerate even if an identity already exists. */
  force: boolean;
  log: { warn: (message: string) => void; info: (message: string) => void };
  /** The identity file as the caller already loaded it, read instead. */
  onDisk?: { identity: SigningIdentity | undefined };
  /** What this runtime does with ML-DSA-87; the process's probes by default.
   * A new identity is dual where it signs, and ECDSA-only where it cannot. */
  mlDsa87?: MlDsa87Support;
  /** The default folder `identityPath` is in, made owner-only where it is
   * missing before a new identity is written. */
  ownerOnlyFolder?: string;
}

/**
 * The lazy load-or-create decision behind `alcove identity fingerprint`,
 * factored out so it is unit-testable without the CLI plumbing. Loads the
 * identity at `identityPath`; if absent (or `force`), generates and persists a
 * new v2 one, dual where this runtime signs with ML-DSA-87 and ECDSA-only where
 * not. A `--force` regeneration of an existing identity re-keys it under the
 * same bound identity unless `--identity` overrides; one that does not load,
 * under the name {@link readableBoundLabel} reads from it, else
 * `configIdentity`, and with a warning that the key is new before it is
 * replaced (`newKeyWarned`). Every path warns and proceeds when the identity
 * it resolves differs from `configIdentity`, a created binding and a loaded
 * one alike (see {@link warnOnIdentityDivergence}). Returns the identity and
 * the action taken; never auto-creates at any path other than this one.
 *
 * @throws {UsageError} if no identity is available to bind a new key, before
 *   a replacement is announced or a file is written, or if the one available fails
 *   {@link assertBindableIdentity}.
 * @internal exported for testing
 */
export async function resolveSigningIdentity(
  input: ResolveSigningIdentityInput,
): Promise<{
  identity: SigningIdentity;
  action: SigningIdentityAction;
  newKeyWarned?: true;
}> {
  const mlDsa87 = input.mlDsa87 ?? RUNTIME_ML_DSA_87_SUPPORT;
  const warnIfDivergent = (identity: SigningIdentity): void => {
    warnOnIdentityDivergence(
      identity.certificate,
      input.configIdentity,
      input.log,
    );
  };

  // With --force, a file that does not load is replaced rather than refused,
  // under the name its certificate states where that can be read.
  let existing: SigningIdentity | undefined;
  let unloadable: { error: unknown } | undefined;
  try {
    existing =
      input.onDisk !== undefined
        ? input.onDisk.identity
        : await loadSigningIdentity(
            input.identityPath,
            input.identityFileAsWritten,
            { mlDsa87 },
          );
  } catch (err) {
    if (!input.force) throw err;
    unloadable = { error: err };
  }

  if (existing !== undefined && !input.force) {
    if (
      input.identityArg !== undefined &&
      input.identityArg !== existing.certificate.identity
    ) {
      // The bound label is never written out raw. One the linkage terms cannot
      // state is named by its class alone -- it may hold a private key -- and
      // any other reaches this log sink under the redaction and single escape
      // pass every party identity takes (CONTRIBUTING.md, Operator-facing
      // escaping).
      const unstatable = reasonTermsCannotStateIdentity(
        existing.certificate.identity,
      );
      input.log.warn(
        "--identity is ignored: the existing identity is bound to " +
          (unstatable === undefined
            ? `"${redactAndDisplayPartyIdentity(existing.certificate.identity)}"`
            : `a label the linkage terms cannot state - ${unstatable}`) +
          ". Use --force to regenerate (this invalidates any fingerprint your " +
          "partner has pinned).",
      );
    }
    warnIfDivergent(existing);
    return { identity: existing, action: "Loaded" };
  }
  // Create (no existing file) or regenerate (--force). For a re-key the identity
  // string defaults to the one already bound, so --force alone rotates the key
  // without changing the identity.
  const identityString =
    input.identityArg ??
    (existing !== undefined
      ? existing.certificate.identity
      : ((unloadable !== undefined
          ? readableBoundLabel(input.identityPath)
          : undefined) ?? input.configIdentity));
  if (identityString === undefined || identityString.length === 0) {
    if (unloadable !== undefined)
      throw cannotReplaceUnnamedError(input.identityPath, unloadable.error);
    throw new UsageError(
      "no identity available to create a signing identity; pass " +
        '--identity "Name, Organization, contact" or set ' +
        "linkage_terms.identity in the config",
    );
  }
  assertBindableIdentity(identityString);
  assertIdentityPathCanBeWritten(input.identityPath);
  if (unloadable !== undefined)
    input.log.warn(
      `Replacing the signing identity at ${redactAndRenderOperatorSuppliedText(
        operatorSuppliedText(input.identityPath),
      )}: ${whyNotLoaded(unloadable.error)}. ${FORCE_MAKES_A_NEW_KEY}`,
    );
  if (input.ownerOnlyFolder !== undefined)
    fs.mkdirSync(input.ownerOnlyFolder, { recursive: true, mode: 0o700 });
  const identity = await generateSigningIdentity(identityString, {
    format: "v2",
    mlDsa87,
  });

  // A genuine first creation (no file on disk at all) is exclusive, so two
  // concurrent invocations cannot both generate and silently overwrite each
  // other. A --force regenerate (over a valid OR an unreadable file) is an
  // overwrite by design.
  if (existing === undefined && unloadable === undefined) {
    // First-time creation is an atomic create-if-absent so two concurrent
    // first-time creators cannot both win. Under a race three things can happen:
    // we win (Created); we lose and the winner's file is present (adopt it,
    // Loaded); or we lose but the winner's file vanishes again before we can read
    // it (a create/delete flap). In that last case the path is free once more, so
    // retrying the exclusive create is exactly the right response -- bound the
    // retries so a pathological flap cannot spin forever, and report it as a
    // usage error rather than re-throwing a stale "already exists" for a file
    // that no longer exists.
    const MAX_CREATE_ATTEMPTS = 5;
    for (let attempt = 1; ; attempt++) {
      try {
        saveSigningIdentity(input.identityPath, identity, { exclusive: true });
        warnIfDivergent(identity);
        return { identity, action: "Created" };
      } catch (err) {
        if (!(err instanceof FileExistsError)) throw err;
        const winner = await loadSigningIdentity(
          input.identityPath,
          input.identityFileAsWritten,
          { mlDsa87 },
        );
        if (winner !== undefined) {
          input.log.info(
            "another process created the signing identity concurrently; " +
              "using the existing file rather than overwriting it.",
          );
          // The winner's binding is the one in effect, so it -- not this
          // invocation's discarded intent -- is what the config is compared
          // against.
          warnIfDivergent(winner);
          return { identity: winner, action: "Loaded" };
        }
        // The winner's file disappeared between our failed create and our read,
        // so the path is free again; retry unless the flap persists.
        if (attempt >= MAX_CREATE_ATTEMPTS) {
          const message = messageWithOperatorText`the signing identity file at ${operatorSuppliedText(
            input.identityPath,
          )} is being created and removed concurrently; re-run the command once the conflicting process has finished.`;
          throw keepOperatorSuppliedText(new UsageError(message.text), message);
        }
      }
    }
  }

  warnIfHardLinked(
    input.identityPath,
    "signing identity file",
    "signing private key",
    input.log,
  );
  saveSigningIdentity(input.identityPath, identity);
  warnIfDivergent(identity);
  return {
    identity,
    action: "Regenerated",
    ...(unloadable !== undefined && { newKeyWarned: true }),
  };
}

/**
 * Refuse, before a key is generated, an identity path the write cannot
 * replace: a symbolic link that names no file or cannot be followed, or a path
 * (or the file a link at it names) that is not a regular file. An absent path
 * that is not a link passes, as does one this check cannot examine, which the
 * write then reports.
 *
 * @throws {UsageError} naming the path, with nothing written.
 */
function assertIdentityPathCanBeWritten(identityPath: string): void {
  const classification = classifyKeyPath(identityPath);
  if (
    classification.kind === "unreadable" ||
    classification.kind === "regular-file"
  )
    return;
  if (classification.kind === "not-regular-file") {
    const through =
      classification.target === identityPath
        ? messageWithOperatorText``
        : messageWithOperatorText`, through a link to ${operatorSuppliedText(classification.target)}`;
    throw usageErrorNamingPath(
      messageWithOperatorText`signing identity file ${operatorSuppliedText(
        identityPath,
      )} exists but is not a regular file (${classification.entry}${through}). Remove or rename it, or name another identity file; nothing was written.`,
    );
  }
  const code = (classification.error as NodeJS.ErrnoException).code;
  const why =
    code === "ENOENT"
      ? messageWithOperatorText`names no file`
      : messageWithOperatorText`cannot be followed (${code ?? String(classification.error)})`;
  throw usageErrorNamingPath(
    messageWithOperatorText`signing identity file ${operatorSuppliedText(
      identityPath,
    )} is a symbolic link that ${why}. Point the link at the identity file, or name the identity file itself; nothing was written.`,
  );
}

/**
 * What `alcove identity fingerprint` tells the operator of an identity without
 * an ML-DSA-87 key, only where this runtime signs with ML-DSA-87
 * (docs/spec/SIGNED_RECEIPT.md, "Earlier certificate and identity versions").
 */
const UPGRADE_AVAILABLE_NOTICE =
  "This identity has no ML-DSA-87 key. Add one with 'alcove identity " +
  "fingerprint --upgrade' on the same identity file: a partner who pinned " +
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
 * fingerprint, so `FP=$(alcove identity fingerprint)` captures a clean value,
 * or with `--json` the {@link FingerprintOutput} line.
 */
function printResult(
  json: boolean,
  fingerprint: string,
  upgradable: boolean,
  replacedFingerprint?: string,
): void {
  if (!json) {
    console.log(fingerprint);
    return;
  }
  const output: FingerprintOutput = {
    version: FINGERPRINT_OUTPUT_VERSION,
    fingerprint,
    upgradable,
    ...(replacedFingerprint !== undefined && { replacedFingerprint }),
  };
  console.log(JSON.stringify(output));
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
    `${action} signing identity at ${redactAndRenderOperatorSuppliedText(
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
      "This is a new identity with a new fingerprint. A partner who pinned " +
        "the previous one refuses it until they trust this one: their run " +
        "stops and shows both fingerprints, so check this fingerprint with " +
        "them.",
    );
  log.info(
    "An invitation you create states this fingerprint, and a partner who " +
      "accepts it pins it as signing.partner_fingerprint. Keep the identity " +
      "file private (it holds your signing private key).",
  );
  const upgradable = await upgradeCanAddMlDsa87Key(cert, mlDsa87);
  if (upgradable) log.info(UPGRADE_AVAILABLE_NOTICE);
  // Printed last so on an interactive terminal it follows the line about the
  // invitation stating it.
  printResult(json, fingerprint, upgradable);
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
  "make a new identity, which every partner must pin again.";

const UPGRADE_WITH_IDENTITY_REFUSAL =
  "--upgrade cannot be combined with --identity: the upgraded identity keeps " +
  "the name the current one is bound to; nothing was changed. Run --upgrade " +
  "without --identity, or make a new identity under another name with " +
  "--force --identity NAME, which every partner must pin again.";

function usageErrorNamingPath(
  message: ReturnType<typeof messageWithOperatorText>,
): UsageError {
  return keepOperatorSuppliedText(new UsageError(message.text), message);
}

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
  exportRequested: boolean,
  log: ReturnType<typeof getLogger>,
): Promise<SigningIdentityV2> {
  const predecessor = loaded.identity;
  if (!(await mlDsa87.signs()))
    throw usageErrorNamingPath(
      messageWithOperatorText`this runtime cannot make an ML-DSA-87 key, so the signing identity at ${operatorSuppliedText(
        identityPath,
      )} was not upgraded and is unchanged. Run the upgrade where alcove signs with ML-DSA-87, such as the alcove image (not the -fips image). The identity keeps working here as it is.`,
    );
  const label = predecessor.certificate.identity;
  assertBindableIdentity(label, true);
  const successor = await generateSigningIdentity(label, {
    format: "v2",
    mlDsa87,
  });
  if (!isDualCertificate(successor.certificate))
    throw new Error("the upgrade made an identity without an ML-DSA-87 key");
  const document: SigningIdentityV2 = {
    ...successor,
    succession: await createSuccessionStatement(
      await signingKeyHandleFromIdentity(predecessor, { mlDsa87 }),
      successor.certificate,
    ),
  };
  const serialized = serializeSigningIdentity(document);
  const upgraded = await parseSigningIdentity(
    parseSensitiveJson(serialized, "the upgraded signing identity"),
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
      messageWithOperatorText`the signing identity file at ${operatorSuppliedText(
        identityPath,
      )} changed while the upgrade ran, so the upgrade was not written. Check what changed it, then run the upgrade again.`,
    );
  warnIfHardLinked(
    identityPath,
    "signing identity file",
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
      exportRequested,
      err,
    );
  }
  return upgraded;
}

/** Writes an identity file's content atomically, owner-only. */
type IdentityWriter = (path: string, content: string) => void;

/** An identity file this run replaced, and the two fingerprints it moved between. */
interface UpgradedIdentity {
  readonly path: string;
  readonly replacedFingerprint: string;
  readonly newFingerprint: string;
}

const DELETE_REPLACED_COPIES =
  "Delete every other copy of the replaced identity file, including the " +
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
    : messageWithOperatorText` The upgrade writes a new file beside the identity file, so ${folder} must be writable.`;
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
  exportRequested: boolean,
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
    message = messageWithOperatorText`the signing identity at ${operatorSuppliedText(
      identityPath,
    )} was upgraded, but writing it did not finish: ${reason}. Replaced fingerprint: ${await computeCertificateFingerprint(
      predecessor.certificate,
    )}. New fingerprint: ${await computeCertificateFingerprint(
      upgraded.certificate,
    )}. ${DELETE_REPLACED_COPIES}${exportRequested ? " Run the same command again to write the certificate export." : ""}`;
  } else if (onDisk === undefined || !onDisk.equals(original)) {
    const unknown =
      onDisk === undefined
        ? "The file could not be read afterwards"
        : "The file holds neither the identity it held before nor the upgrade";
    message = messageWithOperatorText`writing the upgraded signing identity to ${operatorSuppliedText(
      identityPath,
    )} failed: ${reason}. ${unknown}, so check what the file holds before running anything that uses it.`;
  } else {
    const writable =
      code === "EACCES" || code === "EPERM" || code === "EROFS"
        ? identityFolderMustBeWritable(identityPath)
        : messageWithOperatorText``;
    message = messageWithOperatorText`the signing identity at ${operatorSuppliedText(
      identityPath,
    )} is unchanged: writing the upgrade failed: ${reason}.${writable}`;
  }
  return keepOperatorSuppliedText(new Error(message.text), message);
}

/**
 * `alcove identity fingerprint --upgrade`: upgrade the identity at
 * `identityPath`, or answer an identity that already has an ML-DSA-87 key with
 * its fingerprint and no change. Prints the resulting fingerprint on stdout,
 * alone or, with `json`, in the {@link FingerprintOutput} line.
 */
async function runUpgrade(input: {
  identityPath: string;
  identityFileAsWritten: string | undefined;
  exportPath: string | undefined;
  mlDsa87: MlDsa87Support;
  writeIdentity: IdentityWriter;
  log: ReturnType<typeof getLogger>;
  /** Thrown, with nothing written, where the upgrade would write. */
  writeRefusal: UsageError | undefined;
  json: boolean;
}): Promise<void> {
  const { identityPath, exportPath, mlDsa87, writeIdentity, log } = input;
  const loaded = await loadSigningIdentityFile(
    identityPath,
    input.identityFileAsWritten,
    { mlDsa87 },
  );
  if (loaded === undefined)
    throw usageErrorNamingPath(
      messageWithOperatorText`there is no signing identity at ${operatorSuppliedText(
        identityPath,
      )} to upgrade; nothing was written. Check the path, or run 'alcove identity fingerprint' without --upgrade to make a new identity there.`,
    );
  const before = loaded.identity;
  const alreadyDual = isDualCertificate(before.certificate);
  if (!alreadyDual && input.writeRefusal !== undefined)
    throw input.writeRefusal;
  const replacesExport =
    exportPath === undefined
      ? undefined
      : alreadyDual
        ? preflightExport(
            exportPath,
            before.certificate,
            successionPredecessor(before),
          )
        : preflightExport(exportPath, undefined, before.certificate);

  const identity = alreadyDual
    ? before
    : await upgradeSigningIdentity(
        identityPath,
        loaded,
        mlDsa87,
        writeIdentity,
        exportPath !== undefined,
        log,
      );

  const fingerprint = await computeCertificateFingerprint(identity.certificate);
  let upgraded: UpgradedIdentity | undefined;
  if (alreadyDual) {
    const predecessor = successionPredecessor(identity);
    log.info(
      `the signing identity at ${redactAndRenderOperatorSuppliedText(
        operatorSuppliedText(identityPath),
      )} already signs with ${signsWith(identity.certificate)}; nothing was ` +
        "changed." +
        (predecessor === undefined
          ? ""
          : ` The fingerprint its upgrade replaced is ${await computeCertificateFingerprint(predecessor)}.`),
    );
  } else {
    log.info(
      `Upgraded the signing identity at ${redactAndRenderOperatorSuppliedText(
        operatorSuppliedText(identityPath),
      )}. It signs with ${signsWith(identity.certificate)}.`,
    );
    const replacedFingerprint = await computeCertificateFingerprint(
      before.certificate,
    );
    upgraded = {
      path: identityPath,
      replacedFingerprint,
      newFingerprint: fingerprint,
    };
    log.warn(
      "Replaced fingerprint: " +
        `${replacedFingerprint}. New ` +
        `fingerprint: ${fingerprint}. A partner who pinned the replaced ` +
        "fingerprint accepts the new one on its next exchange with you, " +
        "from a statement the identity file keeps, signed with the replaced " +
        "key, and its run shows both fingerprints. An invitation you create " +
        "states the new fingerprint. Leave the statement in the file until " +
        "every partner has run with you since the upgrade or been re-invited. " +
        DELETE_REPLACED_COPIES,
    );
  }
  if (exportPath !== undefined)
    writeExport(exportPath, identity.certificate, {
      force: false,
      replaces: replacesExport,
      log,
      ...(upgraded !== undefined && { upgraded }),
    });
  printResult(
    input.json,
    fingerprint,
    await upgradeCanAddMlDsa87Key(identity.certificate, mlDsa87),
    upgraded?.replacedFingerprint,
  );
}

/**
 * Decide, before the identity changes, what an existing file at the export
 * path allows: `undefined` where the path is free or already holds `current`,
 * the file's bytes where they are `replaceable`, which the export then
 * replaces. Any other file is refused. Files are compared as bytes: two
 * different byte sequences can decode to the same text.
 */
function preflightExport(
  exportPath: string,
  current: SigningCertificate | undefined,
  replaceable: SigningCertificate | undefined,
): Buffer | undefined {
  const existing = readExistingExport(exportPath);
  if (existing === undefined) return undefined;
  if (current !== undefined && holdsCertificate(existing, current))
    return undefined;
  if (replaceable !== undefined && holdsCertificate(existing, replaceable))
    return existing;
  throw exportWouldReplaceFileError(exportPath);
}

/** Whether `existing` is, byte for byte, the serialized `certificate`. */
function holdsCertificate(
  existing: Buffer | null,
  certificate: SigningCertificate,
): existing is Buffer {
  return (
    existing !== null &&
    existing.equals(Buffer.from(serializeCertificate(certificate), "utf8"))
  );
}

/**
 * Write `certificate` to the export path: over any file with `force`, over
 * the file {@link preflightExport} found replaceable where it is still there,
 * and otherwise as an exclusive create that leaves a file already holding
 * the certificate in place and refuses any other.
 */
function writeExport(
  exportPath: string,
  certificate: SigningCertificate,
  options: {
    force: boolean;
    replaces: Buffer | undefined;
    log: ReturnType<typeof getLogger>;
    /** The identity file this run replaced just before, when it did. */
    upgraded?: UpgradedIdentity;
  },
): void {
  const serialized = serializeCertificate(certificate);
  const afterUpgrade =
    options.upgraded === undefined
      ? ""
      : messageWithOperatorText`the signing identity at ${operatorSuppliedText(
          options.upgraded.path,
        )} was upgraded (replaced fingerprint ${options.upgraded.replacedFingerprint}, new fingerprint ${options.upgraded.newFingerprint}) and only the certificate export failed: `;
  const deleteCopies =
    options.upgraded === undefined ? "" : ` ${DELETE_REPLACED_COPIES}`;
  const existingBeforeWrite = readExistingExport(exportPath);
  const replacing =
    options.replaces !== undefined &&
    existingBeforeWrite instanceof Buffer &&
    existingBeforeWrite.equals(options.replaces);
  try {
    // Public, shareable artifact: world-readable and atomic, NOT owner-only.
    writeFileAtomic(exportPath, serialized, undefined, {
      exclusive: !options.force && !replacing,
    });
  } catch (err) {
    if (err instanceof FileExistsError) {
      if (
        !holdsCertificate(readExistingExport(exportPath) ?? null, certificate)
      )
        throw exportWouldReplaceFileError(
          exportPath,
          afterUpgrade,
          deleteCopies,
        );
      return;
    }
    const message = messageWithOperatorText`${afterUpgrade}could not write certificate to ${operatorSuppliedText(
      exportPath,
    )}: ${err instanceof Error ? err.message : String(err)}${options.upgraded === undefined ? "" : "."}${deleteCopies}`;
    throw keepOperatorSuppliedText(new UsageError(message.text), message);
  }
  if (replacing)
    options.log.info(
      `replaced the certificate at ${redactAndRenderOperatorSuppliedText(
        operatorSuppliedText(exportPath),
      )}, which held this identity's certificate from before its upgrade, ` +
        "with its current one.",
    );
}

/** Whether no entry, not even a link, is at `filePath`. */
function nothingAt(filePath: string): boolean {
  try {
    fs.lstatSync(filePath);
    return false;
  } catch {
    return true;
  }
}

/** Whether two stats describe one inode. */
function sameInode(statA: fs.Stats, statB: fs.Stats): boolean {
  return statA.ino !== 0 && statA.dev === statB.dev && statA.ino === statB.ino;
}

/**
 * Whether a rename onto `exportPath` would replace the file `identityPath`
 * holds the private key in. Beyond a lexical match, the export's entry is
 * compared by device and inode through `lstat`, which resolves every directory
 * on the way (a symlinked parent, `/var` against `/private/var`) and the name's
 * case as the filesystem itself does, but not a symlink in the final
 * component: renaming onto such a link replaces the link and leaves its target
 * intact. The identity side is compared both as its own entry and, when it is
 * a symlink, as the file the link resolves to.
 */
function exportReplacesIdentity(
  exportPath: string,
  identityPath: string,
): boolean {
  if (anchoredPath(exportPath) === anchoredPath(identityPath)) return true;
  let exportStat: fs.Stats;
  let identityStat: fs.Stats;
  try {
    exportStat = fs.lstatSync(exportPath);
    identityStat = fs.lstatSync(identityPath);
  } catch {
    return false;
  }
  if (sameInode(exportStat, identityStat)) return true;
  if (!identityStat.isSymbolicLink()) return false;
  try {
    return sameInode(exportStat, fs.statSync(identityPath));
  } catch {
    return false;
  }
}

/**
 * The bytes of an existing file at the export path: `undefined` when the path
 * is free, `null` when something is there that cannot be read (a folder, an
 * unreadable file).
 */
function readExistingExport(exportPath: string): Buffer | null | undefined {
  try {
    return fs.readFileSync(exportPath);
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT" ? undefined : null;
  }
}

/** The refusal an export onto a different existing file gets. */
function exportWouldReplaceFileError(
  exportPath: string,
  afterUpgrade: ReturnType<typeof messageWithOperatorText> | "" = "",
  deleteCopies = "",
): UsageError {
  const message = messageWithOperatorText`${afterUpgrade}--export-certificate path ${operatorSuppliedText(
    exportPath,
  )}${EXPORT_OVER_EXISTING_REMEDY}${deleteCopies}`;
  return keepOperatorSuppliedText(new UsageError(message.text), message);
}

/** What {@link exportWouldReplaceFileError} states behind the path. */
const EXPORT_OVER_EXISTING_REMEDY =
  " already holds a different file; nothing was written to it. Choose a " +
  "path that does not exist yet, or move that file away and run the " +
  "command again.";

/** What the export refusal states behind the path it was asked to write. */
const EXPORT_OVER_IDENTITY_REMEDY =
  " is the signing identity file itself; refusing to overwrite the private " +
  "key with the public certificate. Choose a different path for the export.";

/**
 * The `alcove identity fingerprint` command. `options.mlDsa87` is what this
 * runtime does with ML-DSA-87, the process's probes by default;
 * `options.writeIdentity` is how an upgraded identity is written, an owner-only
 * atomic write by default.
 */
export async function handler(
  argv: Arguments,
  options: { mlDsa87?: MlDsa87Support; writeIdentity?: IdentityWriter } = {},
): Promise<void> {
  // This command resolves and applies the log level before the logger exists, so
  // a bad --log-level is reported on stderr and exited 64 here (via the shared
  // parseOrExit boundary, the same one exchange/zeroSetup use) rather than
  // through the logger-based runOrExit below. Both usage errors -- a repeated
  // flag and an unrecognized value -- reach that boundary as UsageErrors out of
  // logLevelFlag; the command reads only the log-level flag through it rather
  // than the shared bootstrap parser, which a fingerprint run does not need.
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
      const identityArg = singleValue(argv, "identity") as string | undefined;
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
      const exportCertificate = singleValue(argv, "export-certificate") as
        string | undefined;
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
      // Only the default location is refused inside a shared folder: a path
      // the operator names is written where it names, but not under the
      // image's signing folder with nothing mounted at it.
      const sharedFolder =
        location.source === "besideConfiguration" &&
        hints.connection !== undefined
          ? sharedFolderHolding(hints.connection, identityPath)
          : undefined;
      const unmountedFolder = unmountedSigningFolderHolding(location);
      const writeRefusal =
        sharedFolder !== undefined
          ? identityInSharedFolderError(location, sharedFolder)
          : unmountedFolder !== undefined
            ? identityInUnmountedFolderError(location, unmountedFolder)
            : undefined;
      if (
        writeRefusal !== undefined &&
        !upgrade &&
        (force || nothingAt(identityPath))
      )
        throw writeRefusal;
      warnOfSigningIdentityLocation(location, log);
      const exportPath =
        exportCertificate !== undefined
          ? expandTilde(exportCertificate)
          : undefined;
      // Pointing --export-certificate at the identity file would replace the
      // private key with the public certificate, destroying the key and every
      // partner's pin.
      if (
        exportPath !== undefined &&
        exportReplacesIdentity(exportPath, identityPath)
      ) {
        const message = messageWithOperatorText`--export-certificate path ${operatorSuppliedText(
          exportPath,
        )}${EXPORT_OVER_IDENTITY_REMEDY}`;
        throw keepOperatorSuppliedText(new UsageError(message.text), message);
      }
      if (upgrade) {
        await runUpgrade({
          identityPath,
          identityFileAsWritten,
          exportPath,
          mlDsa87,
          writeIdentity: options.writeIdentity ?? rewriteFileOwnerOnly,
          log,
          writeRefusal,
          json,
        });
        return;
      }
      // An existing file at the export path is replaced only on --force, or
      // where it holds the certificate the identity's `succession` names as
      // its predecessor. One already holding the certificate of the identity
      // on disk is left as it is, so a repeated run succeeds. Decided before
      // anything may change the identity.
      let onDisk: { identity: SigningIdentity | undefined } | undefined;
      let replacesExport: Buffer | undefined;
      if (exportPath !== undefined && !force) {
        onDisk = {
          identity: await loadSigningIdentity(
            identityPath,
            identityFileAsWritten,
            { mlDsa87 },
          ),
        };
        replacesExport = preflightExport(
          exportPath,
          onDisk.identity?.certificate,
          successionPredecessor(onDisk.identity),
        );
      }

      const { identity, action, newKeyWarned } = await resolveSigningIdentity({
        identityPath,
        ...(identityFileAsWritten !== undefined && { identityFileAsWritten }),
        identityArg,
        configIdentity: hints.identity,
        force,
        log,
        mlDsa87,
        ...(onDisk !== undefined ? { onDisk } : {}),
        ...(location.source === "signingFolder" &&
          location.folder?.inImage === false && {
            ownerOnlyFolder: path.dirname(identityPath),
          }),
      });

      const fingerprint = await computeCertificateFingerprint(
        identity.certificate,
      );

      if (exportPath !== undefined)
        writeExport(exportPath, identity.certificate, {
          force,
          replaces: replacesExport,
          log,
        });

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

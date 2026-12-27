import fs from "node:fs";
import path from "node:path";
import { getSystemErrorMap } from "node:util";

import {
  brokenIdentityRule,
  LONE_SURROGATE_MESSAGE,
  MAX_TEXT_LENGTH,
  PRIVATE_KEY_IDENTITY_MESSAGE,
  reasonTermsCannotStateIdentity,
  TEXT_CONTROL_CHAR_MESSAGE,
  TEXT_DIRECTION_MESSAGE,
} from "@alcove/linkage-terms/linkageTermsSchema";
import { unnamedPartyIdentity } from "@alcove/linkage-terms/partyIdentityLabel";
import { UsageError } from "@alcove/errors/errors";
import { RUNTIME_ML_DSA_87_SUPPORT } from "@alcove/core/records/mlDsa87";
import { redactAndDisplayPartyIdentity } from "@alcove/core/records/partyIdentityDisplay";
import {
  computeCertificateFingerprint,
  generateSigningIdentity,
} from "@alcove/core/records/signingIdentity";
import {
  keepOperatorSuppliedText,
  messageWithOperatorText,
  operatorSuppliedText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import { redactAndRenderOperatorSuppliedText } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type { IdentityRule } from "@alcove/linkage-terms/linkageTermsSchema";
import type { MlDsa87Support } from "@alcove/core/records/mlDsa87";
import type { SigningIdentity } from "@alcove/core/records/signingIdentity";
import { configFileArgument, shownPath } from "@alcove/party-files/commandLine";
import { resolveConfigFilePath } from "@alcove/party-files/configFilePaths";
import {
  FileExistsError,
  warnIfHardLinked,
} from "@alcove/party-files/fileUtils";
import {
  FORCE_MAKES_A_NEW_KEY,
  IdentityFormatVersionError,
  loadSigningIdentity,
  readableBoundLabel,
  readableCertificateFingerprint,
  saveSigningIdentity,
  signingIdentityRefusalReason,
} from "@alcove/party-files/signingIdentityFile";
import {
  warnOnIdentityDivergence,
  warnOnNewKeyForAnotherName,
} from "@alcove/party-files/signingIdentityDivergence";
import {
  configurationInSharedFolderError,
  identityInUnmountedFolderError,
  locateOwnSigningIdentity,
  resolveNamedFile,
  signingIdentitySourceWords,
  signingKeyArgument,
  unavailableSigningIdentityError,
  unmountedSigningFolderHolding,
  warnOfSigningIdentityLocation,
} from "@alcove/party-files/signingIdentityLocation";
import type { SigningIdentityLocation } from "@alcove/party-files/signingIdentityLocation";

import { classifyKeyPath } from "./keyPathClassification";
import { sharedFolderHolding } from "./resultFile";
import type { SharedFolderConnection } from "./resultFile";

// How this party's signing identity is made, for the commands that make one:
// `alcove signing fingerprint`, and `alcove config set` and `alcove accept`
// where they turn signed receipts on.

/**
 * Why a new key may not be written at `location`, or undefined where it may:
 * a default location inside a folder `connection` shares with the partner, or
 * a named path under the image's signing folder with nothing mounted at it. A
 * path the operator names is otherwise written where it names. `namedWith` is
 * how the command takes such a path.
 */
export function signingKeyWriteRefusal(
  location: SigningIdentityLocation,
  connection: SharedFolderConnection | undefined,
  namedWith?: string,
): UsageError | undefined {
  if (
    location.source === "besideConfiguration" &&
    connection !== undefined &&
    sharedFolderHolding(connection, location.path) !== undefined
  )
    return configurationInSharedFolderError(location, namedWith);
  const unmountedFolder = unmountedSigningFolderHolding(location);
  return unmountedFolder === undefined
    ? undefined
    : identityInUnmountedFolderError(location, unmountedFolder, namedWith);
}

/**
 * The configuration's folder, where a key at `location` goes in it and
 * `connection` is over a shared folder. Only the operator can say whether it
 * is that folder under a path `connection` does not name.
 */
export function keyFolderToCheck(
  location: SigningIdentityLocation,
  connection: SharedFolderConnection | undefined,
): string | undefined {
  return location.source === "besideConfiguration" &&
    connection?.channel === "filedrop"
    ? path.resolve(path.dirname(location.path))
    : undefined;
}

/** Name the folder a key was just made in, where {@link keyFolderToCheck}
 * finds one to check. */
export function warnOfKeyFolder(
  location: SigningIdentityLocation,
  connection: SharedFolderConnection | undefined,
  log: { warn: (message: string) => void },
): void {
  const folder = keyFolderToCheck(location, connection);
  if (folder !== undefined)
    log.warn(
      `The key is in ${shownPath(folder)}. If that is the folder you share ` +
        "with your partner, your partner can read the key and sign as you.",
    );
}

/** The key {@link signingKeyForReceipts} found or made. */
export interface SigningKeyForReceipts {
  location: SigningIdentityLocation;
  fingerprint: string;
  made: boolean;
}

/** The settings of a configuration that decide its signing key. */
interface SigningKeySettings {
  connection: SharedFolderConnection;
  linkageTerms: { identity?: string | undefined };
  signing?: { identityFile?: string | undefined } | undefined;
}

/** Why a key may not be written at `location` for `connection`, if it may not
 * ({@link signingKeyWriteRefusal}), in the words of the command making it. */
export type KeyWriteRefusalFor = (
  location: SigningIdentityLocation,
  connection: SharedFolderConnection,
) => UsageError | undefined;

/**
 * The signing key the configuration `spec`, at `configPath`, signs receipts
 * with, made where the location it resolves to holds none. A key already
 * there is loaded and left as it is. `askedAbout` is the place a question
 * named for the key ({@link signingKeyPlaceNow}).
 *
 * @throws {UsageError} for a location other than `askedAbout`, for a file
 *   there that does not load as a key, and where the key may not or cannot be
 *   made, with nothing written.
 * @throws {Error} where the file system refuses the new key's folder or file.
 */
export async function signingKeyForReceipts(
  configPath: string,
  spec: SigningKeySettings,
  log: ResolveSigningIdentityInput["log"],
  writeRefusal: KeyWriteRefusalFor = (location, connection) =>
    signingKeyWriteRefusal(location, connection, "signing.identity_file"),
  askedAbout?: SigningKeyPlace,
): Promise<SigningKeyForReceipts> {
  const asWritten = spec.signing?.identityFile;
  const location = locateOwnSigningIdentity({
    configured:
      asWritten === undefined
        ? undefined
        : resolveConfigFilePath(configPath, "signing.identity_file", asWritten),
    configFile: configPath,
  });
  if (location.kind === "unavailable")
    throw unavailableSigningIdentityError(location);
  if (askedAbout !== undefined) refuseChangedPlace(askedAbout, location);
  const name = namingLabel(spec.linkageTerms.identity);
  // False for a link that names no file, which is no key either.
  if (!fs.existsSync(location.path)) {
    const refusal = writeRefusal(location, spec.connection);
    if (refusal !== undefined) throw refusal;
    if (name === undefined)
      throw usageErrorNamingPath(
        messageWithOperatorText`Your signing key needs your name, so nothing was written: set linkage_terms.identity in ${operatorSuppliedText(
          configPath,
        )} to your name and organization, then run this command again.`,
      );
  }
  warnOfSigningIdentityLocation(location, log);
  const { identity, action } = await resolveSigningIdentity({
    identityPath: location.path,
    configFile: configPath,
    ...(asWritten !== undefined && { identityFileAsWritten: asWritten }),
    ...(name !== undefined && { configIdentity: name }),
    force: false,
    log,
    ownerOnlyFolder: ownerOnlySigningFolder(location),
  });
  if (name === undefined)
    log.warn(
      `${shownPath(configPath)} states no name for you, so a run is refused ` +
        "unless you pass --identity. To set it, put your name and " +
        "organization in linkage_terms.identity in that file.",
    );
  return {
    location,
    fingerprint: await computeCertificateFingerprint(identity.certificate),
    made: action === "Created",
  };
}

/** A signing key's location as a question named it, and the file it was then,
 * with the links of its folders followed. */
export interface SigningKeyPlace {
  path: string;
  file: string;
}

/** `location` as {@link signingKeyForReceipts} compares it later. */
export function signingKeyPlaceNow(
  location: SigningIdentityLocation,
): SigningKeyPlace {
  return { path: location.path, file: resolveNamedFile(location.path) };
}

/** Refuse a key at `location` where the question named another place, or
 * where a link has since moved the place it named. */
function refuseChangedPlace(
  askedAbout: SigningKeyPlace,
  location: SigningIdentityLocation,
): void {
  const { path: place, file } = signingKeyPlaceNow(location);
  if (place === askedAbout.path && file === askedAbout.file) return;
  const [before, after] =
    place === askedAbout.path
      ? [askedAbout.file, file]
      : [askedAbout.path, place];
  throw usageErrorNamingPath(
    messageWithOperatorText`the place for your signing key changed after you were asked about it, from ${operatorSuppliedText(
      before,
    )} to ${operatorSuppliedText(
      after,
    )}, so no key was made and nothing was written. Run this command again to be asked about the place it goes in.`,
  );
}

/** Where `key` is, and how that place was chosen. */
export function signingKeyPlace({ location }: SigningKeyForReceipts): string {
  return `${shownPath(location.path)} (${signingIdentitySourceWords(location.source)})`;
}

/** Tell the operator which key signs once signed receipts are turned on. */
export function reportSigningKey(
  key: SigningKeyForReceipts,
  log: { info: (text: string) => void },
): void {
  log.info(
    key.made
      ? `Made your signing key at ${signingKeyPlace(key)}.`
      : `Your receipts are signed with the signing key already at ${signingKeyPlace(key)}.`,
  );
  log.info(`Its fingerprint is ${key.fingerprint}.`);
  log.info("Send your partner the fingerprint, so they can check it.");
}

/** `identity` where it names a party, else undefined. */
function namingLabel(identity: string | undefined): string | undefined {
  return unnamedPartyIdentity(identity) === undefined ? identity : undefined;
}

/**
 * The per-user signing folder `location` is in, which is made owner-only
 * before a key is written there; undefined at any other location.
 */
export function ownerOnlySigningFolder(
  location: SigningIdentityLocation,
): string | undefined {
  return location.source === "signingFolder" &&
    location.folder?.inImage === false
    ? path.dirname(location.path)
    : undefined;
}

/** A usage error whose message names a path the operator supplied. */
export function usageErrorNamingPath(
  message: ReturnType<typeof messageWithOperatorText>,
): UsageError {
  return keepOperatorSuppliedText(new UsageError(message.text), message);
}

/**
 * Hold an identity label to the shape a linkage-terms document holds its
 * `identity` to, before it is bound into a certificate.
 *
 * The label reaches this command from `--identity` or `linkage_terms.identity`
 * without passing through `LinkageTermsSchema`, which is where every other
 * route into that field is bounded and refused its four content rules; the
 * console's fingerprint route applies all but the surrogate rule at its own
 * boundary.
 * Unchecked here, the CLI would mint certificates holding labels the terms
 * document itself refuses -- and this one is not a transient: it is bound into
 * a long-lived certificate, read back and DISPLAYED by whoever pinned the
 * fingerprint, long after the run that chose it.
 *
 * Applied to the value actually being bound, whichever source supplied it, the
 * binding continued by a `--force` re-key included: what a new certificate
 * holds is what the check is about.
 *
 * It holds the length bound and all four content rules the terms document
 * holds that field to ({@link brokenIdentityRule}): the control characters,
 * the nine text-direction embedding, override and isolate characters, one of
 * which opens a layout scope that reorders the copy the certificate's identity
 * is displayed beside, private key material, which a terms document refuses so
 * a redaction marker cannot stand where a party names itself, and an unpaired
 * UTF-16 surrogate, which no certificate can encode. The implicit marks
 * U+200E, U+200F and U+061C stay admitted, as they do there.
 *
 * No message echoes the label. The offending value is the operator's own text
 * and naming it back adds nothing to a rule about its shape, which is the
 * discipline the terms document's own refusals keep -- and a label holding a
 * key must not be written back out at all.
 */
export function assertBindableIdentity(identity: string): void {
  const rule = brokenIdentityRule(identity);
  if (rule === undefined) return;
  const refusal = (message: string, supply: string): string =>
    "the name to bind to the signing key cannot be used: " +
    `${message}. ${supply}`;
  const oneWithNone =
    "Supply one that has none, through --identity or linkage_terms.identity.";
  const refusals: Record<IdentityRule, string> = {
    control: refusal(TEXT_CONTROL_CHAR_MESSAGE, oneWithNone),
    direction: refusal(TEXT_DIRECTION_MESSAGE, oneWithNone),
    "private-key": refusal(
      PRIVATE_KEY_IDENTITY_MESSAGE,
      "Supply this party's name, through --identity or " +
        "linkage_terms.identity.",
    ),
    surrogate: refusal(LONE_SURROGATE_MESSAGE, oneWithNone),
    length:
      "the name to bind to the signing key is too long: it must " +
      `be at most ${MAX_TEXT_LENGTH} characters, the bound the linkage ` +
      "terms hold the same value to.",
  };
  throw new UsageError(refusals[rule]);
}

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
      return "it is not a signing key file this version can read";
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
    messageWithOperatorText`Cannot replace the signing key at ${operatorSuppliedText(
      identityPath,
    )}: ${whyNotLoaded(err)}, and it states no name this command can use. Nothing was changed. Run again with --force --identity "Name, Organization, contact".`,
  );
}

/**
 * What a warning that a key is replaced says of the key's own fingerprint,
 * which nothing keeps once the file is overwritten.
 */
export function previousFingerprintNote(fingerprint: string): string {
  return (
    `The previous fingerprint is ${fingerprint}. Receipts the previous key ` +
    "signed verify only with it, so keep a note of it."
  );
}

/** The signing-identity action taken by {@link resolveSigningIdentity}. */
export type SigningIdentityAction = "Created" | "Regenerated" | "Loaded";

/** Inputs to {@link resolveSigningIdentity}, with paths/strings already
 * resolved from CLI flags and config hints. */
interface ResolveSigningIdentityInput {
  identityPath: string;
  /** The configuration whose key is at `identityPath`; absent where a flag
   * names the file. */
  configFile?: string | undefined;
  /** `identityPath` as the config's `signing.identity_file` writes it. */
  identityFileAsWritten?: string;
  /** Whether a run of the configuration loads the key at `identityPath`, asked
   * once a new one is written; absent where the configuration named the path. */
  runLoadsKey?: () => boolean;
  /** `--identity`; binds a new identity, or (with no existing file) names it. */
  identityArg?: string;
  /** `linkage_terms.identity` from the config, used when no `--identity`, and
   * the value the resolved identity is checked for divergence against. */
  configIdentity?: string;
  /** `--force`: regenerate even if an identity already exists. */
  force: boolean;
  log: { warn: (message: string) => void; info: (message: string) => void };
  /** What this runtime does with ML-DSA-87; the process's probes by default.
   * A new identity is dual where it signs, and ECDSA-only where it cannot. */
  mlDsa87?: MlDsa87Support;
  /** The default folder `identityPath` is in, made owner-only where it is
   * missing before a new identity is written. */
  ownerOnlyFolder?: string | undefined;
}

/**
 * The lazy load-or-create decision behind `alcove signing fingerprint`,
 * factored out so it is unit-testable without the CLI plumbing. Loads the
 * identity at `identityPath`; if absent (or `force`), generates and persists a
 * new v2 one, dual where this runtime signs with ML-DSA-87 and ECDSA-only where
 * not. A `--force` regeneration of an existing identity re-keys it under the
 * same bound identity unless `--identity` overrides; one that does not load,
 * under the name {@link readableBoundLabel} reads from it, else
 * `configIdentity`, and with a warning that the key is new before it is
 * replaced (`newKeyWarned`), which states the replaced key's fingerprint
 * where {@link readableCertificateFingerprint} reads it; a regeneration of one
 * that loads returns it as `previousFingerprint`. A label from any source that
 * names no party ({@link unnamedPartyIdentity}) counts as none. Every path warns
 * and proceeds when the identity it resolves differs from `configIdentity`, a
 * created binding and a loaded one alike ({@link warnOnIdentityDivergence}, or
 * {@link warnOnNewKeyForAnotherName} where `--identity` named the new key).
 * Returns the identity and the action taken; never auto-creates at any path other than this one.
 *
 * @throws {UsageError} if no identity is available to bind a new key, before
 *   a replacement is announced or a file is written, or if the one available fails
 *   {@link assertBindableIdentity}.
 * @throws {Error} naming `identityPath`, where the file system refuses a new
 *   identity's owner-only folder or its write.
 * @internal exported for testing
 */
export async function resolveSigningIdentity(
  input: ResolveSigningIdentityInput,
): Promise<{
  identity: SigningIdentity;
  action: SigningIdentityAction;
  newKeyWarned?: true;
  previousFingerprint?: string;
}> {
  const mlDsa87 = input.mlDsa87 ?? RUNTIME_ML_DSA_87_SUPPORT;
  const configIdentity = namingLabel(input.configIdentity);
  const warnIfDivergent = (identity: SigningIdentity): void => {
    warnOnIdentityDivergence(
      identity.certificate,
      configIdentity,
      input.log,
      input.configFile === undefined
        ? signingKeyArgument(input.identityPath)
        : configFileArgument(input.configFile),
    );
  };
  const warnIfNewKeyDivergent = (identity: SigningIdentity): void => {
    if (input.identityArg === undefined) warnIfDivergent(identity);
    else
      warnOnNewKeyForAnotherName(
        identity.certificate,
        configIdentity,
        input.log,
        input.runLoadsKey?.() === false ? input.identityPath : undefined,
      );
  };

  // With --force, a file that does not load is replaced rather than refused,
  // under the name its certificate states where that can be read.
  let existing: SigningIdentity | undefined;
  let unloadable: { error: unknown } | undefined;
  try {
    existing = await loadSigningIdentity(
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
        "--identity is ignored: the existing signing key is bound to " +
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
    input.identityArg !== undefined
      ? namingLabel(input.identityArg)
      : (namingLabel(
          existing !== undefined
            ? existing.certificate.identity
            : unloadable !== undefined
              ? readableBoundLabel(input.identityPath)
              : undefined,
        ) ?? configIdentity);
  if (identityString === undefined || identityString.length === 0) {
    if (unloadable !== undefined)
      throw cannotReplaceUnnamedError(input.identityPath, unloadable.error);
    throw new UsageError(
      "no identity available to create a signing key; pass " +
        '--identity "Name, Organization, contact" or set ' +
        "linkage_terms.identity in the config",
    );
  }
  assertBindableIdentity(identityString);
  const unwritable = identityPathRefusal(input.identityPath);
  if (unwritable !== undefined) throw unwritable;
  if (unloadable !== undefined) {
    const previous = await readableCertificateFingerprint(input.identityPath, {
      mlDsa87,
    });
    input.log.warn(
      `Replacing the signing key at ${redactAndRenderOperatorSuppliedText(
        operatorSuppliedText(input.identityPath),
      )}: ${whyNotLoaded(unloadable.error)}. ${FORCE_MAKES_A_NEW_KEY}` +
        (previous === undefined ? "" : ` ${previousFingerprintNote(previous)}`),
    );
  }
  if (input.ownerOnlyFolder !== undefined) {
    try {
      fs.mkdirSync(input.ownerOnlyFolder, { recursive: true, mode: 0o700 });
    } catch (err) {
      throw keyWriteFailure(input.identityPath, err);
    }
  }
  const identity = await generateSigningIdentity(identityString, {
    format: "v2",
    mlDsa87,
  });

  // A genuine first creation (no file on disk at all) is exclusive, so two
  // concurrent invocations cannot both generate and silently overwrite each
  // other. A --force regenerate (over a valid OR an unreadable file) is an
  // overwrite by design.
  if (existing === undefined && unloadable === undefined) {
    // The winner's file can vanish before it is read, so retries are bounded.
    const MAX_CREATE_ATTEMPTS = 5;
    for (let attempt = 1; ; attempt++) {
      try {
        saveSigningIdentity(input.identityPath, identity, { exclusive: true });
        warnIfNewKeyDivergent(identity);
        return { identity, action: "Created" };
      } catch (err) {
        if (!(err instanceof FileExistsError))
          throw keyWriteFailure(input.identityPath, err);
        const winner = await loadSigningIdentity(
          input.identityPath,
          input.identityFileAsWritten,
          { mlDsa87 },
        );
        if (winner !== undefined) {
          input.log.info(
            "another process created the signing key concurrently; " +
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
          const message = messageWithOperatorText`the signing key file at ${operatorSuppliedText(
            input.identityPath,
          )} is being created and removed concurrently; re-run the command once the conflicting process has finished.`;
          throw keepOperatorSuppliedText(new UsageError(message.text), message);
        }
      }
    }
  }

  warnIfHardLinked(
    input.identityPath,
    "signing key file",
    "signing private key",
    input.log,
  );
  try {
    saveSigningIdentity(input.identityPath, identity);
  } catch (err) {
    throw keyWriteFailure(input.identityPath, err);
  }
  warnIfNewKeyDivergent(identity);
  return {
    identity,
    action: "Regenerated",
    ...(unloadable !== undefined && { newKeyWarned: true }),
    ...(existing !== undefined && {
      previousFingerprint: await computeCertificateFingerprint(
        existing.certificate,
      ),
    }),
  };
}

/**
 * What to throw for `err`, raised writing a new key at `identityPath`: a file
 * system error as one naming the path, the reason and what to check, and any
 * other error as it is.
 */
function keyWriteFailure(identityPath: string, err: unknown): unknown {
  const { code, errno, syscall } = err as NodeJS.ErrnoException;
  // A child process that did not start (`spawnSync whoami`) is no refusal of
  // the folder.
  if (
    typeof code !== "string" ||
    typeof syscall !== "string" ||
    syscall.startsWith("spawn")
  )
    return err;
  const reason = getSystemErrorMap().get(errno ?? 0)?.[1];
  const message = messageWithOperatorText`the signing key could not be written to ${operatorSuppliedText(
    identityPath,
  )}: ${reason === undefined ? code : `${reason} (${code})`}. Check that you can write to that folder.`;
  return keepOperatorSuppliedText(new Error(message.text), message);
}

/**
 * Why no key can be written at an identity path: a symbolic link that names no
 * file or cannot be followed, or a path (or the file a link at it names) that
 * is not a regular file. Undefined for an absent path that is not a link, and
 * for one this check cannot examine, which the write then reports.
 */
export function identityPathRefusal(
  identityPath: string,
): UsageError | undefined {
  const classification = classifyKeyPath(identityPath);
  if (
    classification.kind === "unreadable" ||
    classification.kind === "regular-file"
  )
    return undefined;
  if (classification.kind === "not-regular-file") {
    const through =
      classification.target === identityPath
        ? messageWithOperatorText``
        : messageWithOperatorText`, through a link to ${operatorSuppliedText(classification.target)}`;
    return usageErrorNamingPath(
      messageWithOperatorText`signing key file ${operatorSuppliedText(
        identityPath,
      )} exists but is not a regular file (${classification.entry}${through}). Remove or rename it, or name another signing key file; no key was written.`,
    );
  }
  const code = (classification.error as NodeJS.ErrnoException).code;
  const why =
    code === "ENOENT"
      ? messageWithOperatorText`names no file`
      : messageWithOperatorText`cannot be followed (${code ?? String(classification.error)})`;
  return usageErrorNamingPath(
    messageWithOperatorText`signing key file ${operatorSuppliedText(
      identityPath,
    )} is a symbolic link that ${why}. Remove the link, point it at the signing key file, or name the signing key file itself; no key was written.`,
  );
}

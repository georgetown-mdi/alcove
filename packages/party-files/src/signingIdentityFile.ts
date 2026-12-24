import fs from "node:fs";

import { FormatMigrationError } from "@alcove/document-schema/formatMigration";
import { reasonTermsCannotStateIdentity } from "@alcove/linkage-terms/linkageTermsSchema";
import { withCommandsToCopy } from "@alcove/errors/commandsToCopy";
import { UsageError } from "@alcove/errors/errors";
import {
  certificateFromIdentityDocument,
  MlDsa87SigningUnavailableError,
  ownCertificateFingerprints,
  parseSigningIdentity,
  READABLE_SIGNING_IDENTITY_VERSIONS,
  serializeSigningIdentity,
  SIGNING_IDENTITY_V2_VERSION,
} from "@alcove/core/records/signingIdentity";
import {
  keepOperatorSuppliedText,
  messageWithOperatorText,
  operatorSuppliedText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import type { MlDsa87Support } from "@alcove/core/records/mlDsa87";
import type {
  OwnCertificateFingerprints,
  SigningCertificate,
  SigningIdentity,
  SigningIdentityV2,
} from "@alcove/core/records/signingIdentity";
import type { MessageWithOperatorText } from "@alcove/untrusted-text/operatorSuppliedText";

import {
  rewriteFileOwnerOnly,
  warnIfFileOverPermissive,
  writeFileOwnerOnly,
} from "./fileUtils.ts";
import { parseSensitiveJson } from "@alcove/document-schema/sensitiveFile";
import { shownCommandArgument } from "./commandLine.ts";

// File custody for the long-lived signing identity (private key + self-signed
// certificate), kept separate from the rotating key file (`.alcove.key`):
// the shared secret rotates every exchange; the signing key must stay stable
// so a partner's pinned fingerprint keeps matching.
//
// This module reads and writes the path it is given; where that path is comes
// from signingIdentityLocation.ts.

/**
 * `signing.identity_file` and the path as the configuration file writes it,
 * `asWritten`, ahead of a refusal naming `identityPath`, where the two differ.
 */
function identityFileAsWritten(
  identityPath: string,
  asWritten: string | undefined,
): MessageWithOperatorText {
  return asWritten === undefined || asWritten === identityPath
    ? messageWithOperatorText``
    : messageWithOperatorText`signing.identity_file '${operatorSuppliedText(
        asWritten,
      )}': `;
}

/**
 * Why a signing identity file that is there was refused, other than its
 * format version ({@link IdentityFormatVersionError}): it could not be read
 * (`unreadable`), is not an identity this version takes (`malformed`), is an
 * older format this version could not move to its own (`unmovable`), or has
 * an ML-DSA-87 key this runtime cannot sign with (`unsignable`).
 */
export type SigningIdentityRefusalReason =
  "unreadable" | "malformed" | "unmovable" | "unsignable";

const refusalReasons = new WeakMap<object, SigningIdentityRefusalReason>();

function refusedFor<E extends Error>(
  err: E,
  reason: SigningIdentityRefusalReason,
): E {
  refusalReasons.set(err, reason);
  return err;
}

/**
 * The {@link SigningIdentityRefusalReason} a loader of this module refused a
 * file for with `err`, or `undefined` for any other error.
 */
export function signingIdentityRefusalReason(
  err: unknown,
): SigningIdentityRefusalReason | undefined {
  return err !== null && typeof err === "object"
    ? refusalReasons.get(err)
    : undefined;
}

// The identity file read both loaders share, parsed only as far as JSON. A read
// failure holds only a path and errno (no file content), safe to show. The
// JSON parse can echo a span of the source, and this file holds the P-256
// private key, so it routes through parseSensitiveJson, which reports path-only
// (see sensitiveFile.ts). The wrapper distinguishes an absent file from one
// whose JSON is `null`.
function readIdentityDocument(
  identityPath: string,
  asWritten: string | undefined,
): { document: unknown; bytes: Buffer } | undefined {
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(identityPath);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    const message = messageWithOperatorText`${identityFileAsWritten(
      identityPath,
      asWritten,
    )}signing identity at ${operatorSuppliedText(
      identityPath,
    )} could not be read: ${err instanceof Error ? err.message : String(err)}`;
    throw refusedFor(
      keepOperatorSuppliedText(new UsageError(message.text), message),
      "unreadable",
    );
  }
  // Warned about on the read rather than on a successful parse: a file whose
  // JSON or version a loader goes on to reject was still read off disk, and it
  // holds the private key whether or not this process could make sense of it.
  warnIfFileOverPermissive(identityPath, "signing private key");
  let document: unknown;
  try {
    document = parseSensitiveJson(
      bytes.toString("utf8"),
      messageWithOperatorText`${identityFileAsWritten(
        identityPath,
        asWritten,
      )}signing identity at ${operatorSuppliedText(identityPath)}`,
    );
  } catch (err: unknown) {
    throw err instanceof Error ? refusedFor(err, "malformed") : err;
  }
  const version =
    document !== null && typeof document === "object"
      ? (document as Record<string, unknown>)["version"]
      : undefined;
  if (typeof version === "string") {
    const age = identityFormatAge(version);
    if (age !== undefined)
      throw identityFormatVersionError(identityPath, version, age, asWritten);
  }
  return { document, bytes };
}

// The identity format's version family, taken from the literal this build
// reads so the two cannot drift apart.
const IDENTITY_VERSION_FAMILY = SIGNING_IDENTITY_V2_VERSION.slice(
  0,
  SIGNING_IDENTITY_V2_VERSION.lastIndexOf("/") + 1,
);

// The label after the family that a release writes: `v` and a decimal number
// with no leading zero, so each number has one spelling.
const VERSION_LABEL = /^v(0|[1-9][0-9]{0,8})$/;

/**
 * The format number of an identity format version (`1` for
 * `alcove-signing-identity/v1`), or `undefined` for any value outside that
 * family.
 * @internal exported for testing
 */
export function identityFormatNumber(version: unknown): number | undefined {
  if (
    typeof version !== "string" ||
    !version.startsWith(IDENTITY_VERSION_FAMILY)
  )
    return undefined;
  const label = VERSION_LABEL.exec(
    version.slice(IDENTITY_VERSION_FAMILY.length),
  );
  return label === null ? undefined : Number(label[1]);
}

/** Whether an identity file's format is newer or older than this build's. */
export type IdentityFormatAge = "newer" | "older";

const READ_FORMAT_NUMBERS = READABLE_SIGNING_IDENTITY_VERSIONS.map(
  identityFormatNumber,
).filter((formatNumber) => formatNumber !== undefined);

/**
 * The identity format versions this build reads, oldest first, as a refusal
 * names them.
 */
const READ_IDENTITY_VERSIONS_TEXT = [...READ_FORMAT_NUMBERS]
  .sort((a, b) => a - b)
  .map((formatNumber) => `${IDENTITY_VERSION_FAMILY}v${formatNumber}`)
  .join(" and ");

/**
 * How an identity file's stated format version compares with the ones this
 * build reads, or `undefined` for a version this build reads and for any value
 * outside the family, which takes the shape refusal instead. The one
 * comparison behind every refusal and warning naming another format version.
 * @internal exported for testing
 */
export function identityFormatAge(
  version: unknown,
): IdentityFormatAge | undefined {
  const found = identityFormatNumber(version);
  if (
    found === undefined ||
    READ_FORMAT_NUMBERS.length === 0 ||
    READ_FORMAT_NUMBERS.includes(found)
  )
    return undefined;
  return found > Math.max(...READ_FORMAT_NUMBERS) ? "newer" : "older";
}

/**
 * A signing identity file a newer or an older version of Alcove wrote, in a
 * format this build does not read. A usage error, so the CLI exits 64.
 */
export class IdentityFormatVersionError extends UsageError {
  /** The format version the file states. */
  readonly foundVersion: string;
  /** Whether that format is newer or older than this build's. */
  readonly age: IdentityFormatAge;

  constructor(message: string, foundVersion: string, age: IdentityFormatAge) {
    super(message);
    this.name = "IdentityFormatVersionError";
    this.foundVersion = foundVersion;
    this.age = age;
  }
}

function identityFormatVersionError(
  identityPath: string,
  foundVersion: string,
  age: IdentityFormatAge,
  asWritten: string | undefined,
): IdentityFormatVersionError {
  const setting = identityFileAsWritten(identityPath, asWritten);
  const message =
    age === "newer"
      ? messageWithOperatorText`${setting}signing identity at ${operatorSuppliedText(
          identityPath,
        )} was written by a newer version of Alcove: its format is ${foundVersion}, and this version reads ${READ_IDENTITY_VERSIONS_TEXT}. Run the newer version of Alcove that wrote it.`
      : messageWithOperatorText`${setting}signing identity at ${operatorSuppliedText(
          identityPath,
        )} was written by an older version of Alcove: its format is ${foundVersion}, and this version reads ${READ_IDENTITY_VERSIONS_TEXT}. ${replaceIdentityStep()}`;
  const error = keepOperatorSuppliedText(
    new IdentityFormatVersionError(message.text, foundVersion, age),
    message,
  );
  return age === "newer"
    ? error
    : withCommandsToCopy(error, [replaceIdentityCommand(identityPath)]);
}

/** The command that replaces the identity at `identityPath`, to copy. */
function replaceIdentityCommand(identityPath: string): string {
  return `alcove identity fingerprint --identity-file=${shownCommandArgument(identityPath)} --force --identity NAME`;
}

function replaceIdentityStep(): string {
  return "Replace it with the command below, with NAME the identity your agreed terms name (linkage_terms.identity). The replacement is a new identity: a new key with a new fingerprint, which every partner who pinned the old one refuses until they trust the new one on their side, from their refusal of it.";
}

function unmovableIdentity(
  identityPath: string,
  err: FormatMigrationError,
  asWritten: string | undefined,
): UsageError {
  // The reason holds no value from the file (FormatMigrationStep.migrate).
  const message = messageWithOperatorText`${identityFileAsWritten(
    identityPath,
    asWritten,
  )}signing identity at ${operatorSuppliedText(
    identityPath,
  )} is format version ${operatorSuppliedText(String(err.fromVersion))}, and this version of Alcove could not move it to version ${String(err.toVersion)}: ${err.reason}. The file was not changed. ${replaceIdentityStep()}`;
  return refusedFor(
    withCommandsToCopy(
      keepOperatorSuppliedText(new UsageError(message.text), message),
      [replaceIdentityCommand(identityPath)],
    ),
    "unmovable",
  );
}

// The schema issue codes whose message is built from the schema alone: a type
// or literal the schema expects, a bound, a pattern, or a rule's own text.
const IDENTITY_ISSUE_CODES_WITH_FIXED_MESSAGE: ReadonlySet<string> = new Set([
  "invalid_type",
  "invalid_value",
  "too_small",
  "too_big",
  "invalid_format",
  "invalid_union",
  "custom",
]);

/**
 * The first issue of a schema failure at the identity file as `path: message`,
 * naming where in the file and what kind of problem, never a key name or value
 * the file holds: a schema issue's path holds only keys the schema defines or
 * an array index, since an unknown key is stripped or reported as an
 * unrecognized key at its parent's path, and an issue whose message could quote
 * the file, such as an unrecognized key, gets a fixed description. An error with no issues keeps its own message, which core
 * writes with no file content.
 */
function identityFirstIssue(err: unknown): string {
  const issues = (
    err as {
      issues?: Array<{ code?: string; path?: unknown[]; message: string }>;
    }
  ).issues;
  if (!Array.isArray(issues) || issues.length === 0)
    return err instanceof Error ? err.message : String(err);
  const issue = issues[0];
  const at =
    Array.isArray(issue.path) && issue.path.length > 0
      ? `${issue.path.map((segment) => String(segment)).join(".")}: `
      : "";
  if (issue.code === "unrecognized_keys")
    return `${at}has a member the identity format does not define`;
  return `${at}${
    issue.code !== undefined &&
    IDENTITY_ISSUE_CODES_WITH_FIXED_MESSAGE.has(issue.code)
      ? issue.message
      : "does not match the identity format"
  }`;
}

function malformedIdentity(
  identityPath: string,
  err: unknown,
  asWritten: string | undefined,
): UsageError {
  if (err instanceof FormatMigrationError)
    return unmovableIdentity(identityPath, err, asWritten);
  const message = messageWithOperatorText`${identityFileAsWritten(
    identityPath,
    asWritten,
  )}signing identity at ${operatorSuppliedText(
    identityPath,
  )} is malformed or unsupported: ${identityFirstIssue(err)}`;
  return refusedFor(
    keepOperatorSuppliedText(new UsageError(message.text), message),
    "malformed",
  );
}

function unsignableDualIdentity(identityPath: string): UsageError {
  const message = messageWithOperatorText`signing identity at ${operatorSuppliedText(
    identityPath,
  )} has an ML-DSA-87 key, and this runtime cannot sign with ML-DSA-87. Sign with it where ML-DSA-87 signing is available, or replace it with the command below, with NAME the identity your agreed terms name (linkage_terms.identity). The replacement has a new key without ML-DSA-87 and a new fingerprint, which every partner who pinned the old one must pin again.`;
  return refusedFor(
    withCommandsToCopy(
      keepOperatorSuppliedText(new UsageError(message.text), message),
      [replaceIdentityCommand(identityPath)],
    ),
    "unsignable",
  );
}

/**
 * Load and validate the signing identity at `identityPath`. Resolves
 * `undefined` if the file does not exist (so a caller can lazily create it).
 * Rejects with a {@link UsageError} on a malformed, unreadable, or inconsistent
 * file -- the same exit-64 classification a malformed key file gets -- and
 * with its {@link IdentityFormatVersionError} subclass on a file a newer or an
 * older version of Alcove wrote in a different format it does not read. A v1
 * file is read through its migration step, in memory: the file is never
 * rewritten. A dual identity is refused where this runtime cannot sign with
 * ML-DSA-87. Warns (advisory) if the file is readable by other users.
 * Validation reaches `crypto.subtle`, so the load is asynchronous; the file
 * read itself is not.
 *
 * For a caller that will SIGN with the identity. One that only needs to know
 * whose certificate the file holds takes {@link loadSigningCertificate}, which
 * never imports the private key.
 *
 * `asWritten` is the path as a configuration file's `signing.identity_file`
 * writes it, where `identityPath` came from one, for a read refusal to name.
 * `options.mlDsa87` is what this runtime does with ML-DSA-87, the process's
 * probes by default.
 */
export async function loadSigningIdentity(
  identityPath: string,
  asWritten?: string,
  options: { mlDsa87?: MlDsa87Support } = {},
): Promise<SigningIdentity | undefined> {
  return (await loadSigningIdentityFile(identityPath, asWritten, options))
    ?.identity;
}

/** A signing identity as loaded, beside the bytes of the file it was read
 * from. */
export interface LoadedSigningIdentityFile {
  identity: SigningIdentityV2;
  bytes: Buffer;
}

/**
 * {@link loadSigningIdentity}, also returning the bytes the identity was read
 * from, for a caller that replaces the file only if it has not changed since.
 */
export async function loadSigningIdentityFile(
  identityPath: string,
  asWritten?: string,
  options: { mlDsa87?: MlDsa87Support } = {},
): Promise<LoadedSigningIdentityFile | undefined> {
  const read = readIdentityDocument(identityPath, asWritten);
  if (read === undefined) return undefined;
  let identity: SigningIdentityV2;
  try {
    identity = await parseSigningIdentity(read.document, options);
  } catch (err: unknown) {
    if (err instanceof MlDsa87SigningUnavailableError)
      throw unsignableDualIdentity(identityPath);
    throw malformedIdentity(identityPath, err, asWritten);
  }
  return { identity, bytes: read.bytes };
}

/**
 * Load the CERTIFICATE half of the signing identity at `identityPath`: the
 * file's format version and its certificate (key encoding and self-signature)
 * are checked, the private key stored beside it is neither imported nor
 * compared against the certificate. The whole document is read and parsed
 * either way, so this is a narrower USE of the file, not a narrower read of it.
 * Resolves `undefined` if the file does not exist; rejects and warns on the
 * same terms as {@link loadSigningIdentity}, the permission warning included --
 * the file holds the private key whichever half was taken from it.
 *
 * For a caller that only needs to know WHOSE certificate the file holds -- a
 * fingerprint to compare, an identity to name -- rather than to sign with it.
 * A caller that will sign takes {@link loadSigningIdentity}, whose consistency
 * check is what refuses a private key that no longer matches its certificate.
 *
 * The console asks the same question of the same file before a run it launches,
 * through a reader of its own, so the two are driven over one set of documents
 * (`packages/core/src/testing/records/signingIdentityDocuments.ts`, this leg
 * `apps/cli/test/unit/boundIdentityParity.test.ts`): tightening what this
 * accepts fails that set until the console's reader follows.
 *
 * `asWritten` is as {@link loadSigningIdentity} takes it.
 */
export async function loadSigningCertificate(
  identityPath: string,
  asWritten?: string,
): Promise<SigningCertificate | undefined> {
  const read = readIdentityDocument(identityPath, asWritten);
  if (read === undefined) return undefined;
  try {
    return await certificateFromIdentityDocument(read.document);
  } catch (err: unknown) {
    throw malformedIdentity(identityPath, err, asWritten);
  }
}

/**
 * The fingerprints of the certificates the signing identity at `identityPath`
 * makes its holder's own: its certificate's, and its `succession`
 * predecessor's where it has one ({@link ownCertificateFingerprints}). Read
 * and refused as {@link loadSigningCertificate} reads and refuses, and a
 * `succession` failing a load check is refused too. Resolves `undefined` if
 * the file does not exist. `asWritten` is as {@link loadSigningIdentity}
 * takes it.
 */
export async function loadOwnCertificateFingerprints(
  identityPath: string,
  asWritten?: string,
): Promise<OwnCertificateFingerprints | undefined> {
  const read = readIdentityDocument(identityPath, asWritten);
  if (read === undefined) return undefined;
  try {
    return await ownCertificateFingerprints(read.document);
  } catch (err: unknown) {
    throw malformedIdentity(identityPath, err, asWritten);
  }
}

/** What replacing an identity with `--force` means for partners. */
export const FORCE_MAKES_A_NEW_KEY =
  "--force makes a new key, and partners who saved the old fingerprint must " +
  "trust the new one.";

/**
 * The name the certificate in the identity file at `identityPath` is bound to,
 * read without loading the file as an identity, for replacing a file this
 * version cannot load under the name it had: the string at
 * `certificate.identity`, where every identity format Alcove has written keeps
 * it, when linkage terms could state it. `undefined` where the file cannot be
 * read or parsed as JSON, or states no such name. The name is not checked
 * against the certificate's signature, since the file is this party's own.
 */
export function readableBoundLabel(identityPath: string): string | undefined {
  let document: unknown;
  try {
    document = parseSensitiveJson(
      fs.readFileSync(identityPath, "utf8"),
      messageWithOperatorText`signing identity at ${operatorSuppliedText(
        identityPath,
      )}`,
    );
  } catch {
    return undefined;
  }
  if (document === null || typeof document !== "object") return undefined;
  const certificate = (document as Record<string, unknown>)["certificate"];
  if (certificate === null || typeof certificate !== "object") return undefined;
  const label = (certificate as Record<string, unknown>)["identity"];
  return typeof label === "string" &&
    label.length > 0 &&
    reasonTermsCannotStateIdentity(label) === undefined
    ? label
    : undefined;
}

/**
 * Write `identity` to `identityPath` owner-read-only, via the shared atomic
 * owner-only write path (`0600` on Unix, a restricted ACL on Windows). Creates
 * parent directories as needed. Pass `exclusive` when first creating the
 * identity so a concurrent creator cannot silently overwrite it (a regenerate
 * overwrites by design and omits it, writing through a symlink to the file it
 * names: {@link rewriteFileOwnerOnly}).
 */
export function saveSigningIdentity(
  identityPath: string,
  identity: SigningIdentity,
  options: { exclusive?: boolean } = {},
): void {
  const serialized = serializeSigningIdentity(identity);
  if (options.exclusive === true)
    writeFileOwnerOnly(identityPath, serialized, options);
  else rewriteFileOwnerOnly(identityPath, serialized);
}

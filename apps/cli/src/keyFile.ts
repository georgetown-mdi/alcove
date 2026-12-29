import fs from "node:fs";
import path from "node:path";
import { ZodError } from "zod";
import {
  failureCauseOf,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import { besideFile } from "@alcove/cli-contract/config-paths";
import { NEW_INVITATION_REMEDY } from "@alcove/session/auth";
import { SHARED_SECRET_REGEX } from "@alcove/connection-settings/connection";
import {
  keyFileRefusedAsNewer,
  KEY_FILE_SHARED_SECRET_FORMAT_MESSAGE,
  KeyFileSchema,
  rotatedKeyExpires,
  serializeKeyFile,
} from "@alcove/session/keyFile";
import {
  InternalConsistencyError,
  markStatesItsOwnNextStep,
  UsageError,
} from "@alcove/errors/errors";
import {
  annotate,
  annotationKey,
  annotationOf,
} from "@alcove/errors/failureAnnotation";
import {
  deriveHistoryVerifier,
  isHistoryVerifierOf,
  pruneRotationHistory,
} from "@alcove/session/rotationHistory";
import { MS_PER_DAY } from "@alcove/session/msPerDay";
import {
  keepOperatorSuppliedText,
  messageWithOperatorText,
  operatorSuppliedText,
} from "@alcove/untrusted-text/operatorSuppliedText";

import { OUT_OF_SYNC_TOKENS_DOC_URL } from "./docLinks";
import {
  readInvitation,
  refuseUnprovidingInvitation,
} from "./invitationDecode";
import { sentenceWithOwnValue } from "./ownValueSentence";
import { parseSensitiveJson, type SensitiveFileLabel } from "./sensitiveFile";

import type { InvitationToken } from "@alcove/core/config/invitation";
import type { KeyFile } from "@alcove/session/keyFile";
import type { HandshakeRole } from "@alcove/connection/handshakeRole";
import type { RotationHistoryEntry } from "@alcove/session/rotationHistory";
import type {
  FailureCauseOfKind,
  KeyFileUnusableFailure,
} from "@alcove/failure-causes/failureCause";
import { shownPath } from "@alcove/party-files/commandLine";
import {
  DEFAULT_KEY_FILE_NAME,
  EXPORTED_KEY_FILE_NAME,
  warnOfDefaultKeyFileConflict,
  warnOfUnusedExportedKeyFile,
} from "@alcove/party-files/configFilePaths";
import {
  detectFileConflicts,
  FileExistsError,
  rewriteFileOwnerOnly,
  warnIfFileOverPermissive,
  writeFileOwnerOnly,
} from "@alcove/party-files/fileUtils";
import { withOwnPathMarked } from "@alcove/party-files/ownPathError";
import { pathForSystem } from "@alcove/party-files/realPath";

import type { KeyStore } from "./keyStore";
import { keyStoreWords, sentenceStart } from "./keyStoreWords";

export type { KeyFile } from "@alcove/session/keyFile";

/** A store's kind and location, all a message about it reads. */
type StoreNamed = Pick<KeyStore, "kind" | "location">;

/** Where a new key file is written without `--key-file`, as help states it. */
export const NEW_KEY_FILE_HELP = `${DEFAULT_KEY_FILE_NAME} beside the configuration file`;

/** Where `--key-file` defaults to for a command that reads the key file, as
 * its help states it. */
export const DEFAULT_KEY_FILE_HELP = `${NEW_KEY_FILE_HELP}, else ${EXPORTED_KEY_FILE_NAME} there`;

/** Whether nothing is at `filePath`, a link not followed; `false` where that
 * cannot be told, so a file that cannot be looked at is not passed over. */
function isAbsent(filePath: string): boolean {
  try {
    fs.lstatSync(filePath);
    return false;
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException;
    return code === "ENOENT" || code === "ENOTDIR";
  }
}

/**
 * The key file a command uses for the configuration file `configFile` where
 * no `--key-file` is given: `.alcove.key` in the folder holding it, or, where
 * nothing has that name, an `alcove.key` that is there, the name of the web
 * app's download. With neither, `.alcove.key`, the name a new key is written
 * under. A command reads the key from the path this returned and saves the
 * next one to it.
 */
export function defaultKeyFileFor(configFile: string): string {
  const keyFile = besideConfiguration(configFile, DEFAULT_KEY_FILE_NAME);
  if (!isAbsent(keyFile)) return keyFile;
  const exported = besideConfiguration(configFile, EXPORTED_KEY_FILE_NAME);
  return isAbsent(exported) ? keyFile : exported;
}

function besideConfiguration(configFile: string, name: string): string {
  return path.dirname(configFile) === "."
    ? `./${name}`
    : besideFile(configFile, name);
}

/**
 * Whether a command printed to run later over `configFile` can leave out
 * `--key-file`: `keyFile` is the `.alcove.key` beside it. An `alcove.key` is
 * named, since a `.alcove.key` that appears before then would be used instead.
 */
export function needsNoKeyFileFlag(
  configFile: string,
  keyFile: string,
): boolean {
  return keyFile === besideConfiguration(configFile, DEFAULT_KEY_FILE_NAME);
}

// The default key files this process uses, each with the configuration file
// it is beside, so a read or write of one warns where the working directory
// holds another (warnOfDefaultKeyFileConflict) or that folder does
// (warnOfUnusedExportedKeyFile).
const configFileOfDefaultKeyFile = new Map<string, string>();

/**
 * {@link defaultKeyFileFor} for a command that reads or writes it: the first
 * read or write of the returned path warns, once each, where the working
 * directory holds a different key file, and where the configuration's folder
 * holds an `alcove.key` it does not use.
 */
export function useDefaultKeyFileFor(configFile: string): string {
  const keyFile = defaultKeyFileFor(configFile);
  configFileOfDefaultKeyFile.set(keyFile, configFile);
  return keyFile;
}

function warnIfDefaultKeyFileConflicts(
  keyFilePath: string,
  operation: "read" | "write",
): void {
  const configFile = configFileOfDefaultKeyFile.get(keyFilePath);
  if (configFile === undefined) return;
  warnOfDefaultKeyFileConflict(configFile, keyFilePath, operation);
  warnOfUnusedExportedKeyFile(configFile, keyFilePath);
}

// The key files this process loaded under `savesNextSecret`, found readable by
// other users, and has not saved since.
const keyFilesLeftReadable = new Set<string>();

/** Whether no file is at `filePath`, links followed; `false` where that cannot
 * be told, so a file that cannot be looked at is still warned about. */
function isRemoved(filePath: string): boolean {
  try {
    fs.statSync(filePath);
    return false;
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException;
    return code === "ENOENT" || code === "ENOTDIR";
  }
}

/**
 * Give the over-permissive-file warning for each key file {@link loadKeyFile}
 * reported as information, for a run that ends without having saved over it.
 * The file is checked again, so one restricted or removed since is not warned
 * about.
 * Warns once for a load, and never throws.
 */
export function warnOfKeyFilesLeftReadable(): void {
  for (const keyFilePath of keyFilesLeftReadable) {
    keyFilesLeftReadable.delete(keyFilePath);
    if (isRemoved(keyFilePath)) continue;
    try {
      warnIfFileOverPermissive(keyFilePath, "shared secret");
    } catch {
      // The warning is advisory: the run's own outcome is what is reported.
    }
  }
}

const KEY_FILE_LOAD_FAILURE = annotationKey<Error>("key file load failure");

/** The `key-file-unusable` cause `err` holds, else `undefined`. */
export function keyFileUnusableCauseOf(
  err: unknown,
): FailureCauseOfKind<"key-file-unusable"> | undefined {
  const cause = failureCauseOf(err);
  return cause?.kind === "key-file-unusable" ? cause : undefined;
}

/**
 * The refusal of the key file at `keyFilePath`: the sentence `alcove check`
 * states for `failure`, holding the `key-file-unusable` cause, whose step the
 * command boundary adds. It states nothing read from the file.
 */
function keyFileUnusableError(
  keyFilePath: string,
  failure: KeyFileUnusableFailure,
  options?: ErrorOptions,
): UsageError {
  const file = pathForSystem(keyFilePath);
  const cause = { kind: "key-file-unusable", path: file, ...failure } as const;
  const message = sentenceWithOwnValue(cause);
  return markFailureCause(
    keepOperatorSuppliedText(new UsageError(message.text, options), message),
    cause,
  );
}

/** Whether something other than a file is at `keyFilePath`, links followed. */
function isNotAFile(keyFilePath: string): boolean {
  try {
    return !fs.statSync(keyFilePath).isFile();
  } catch {
    return false;
  }
}

/** Whether a link is at `keyFilePath`; `false` where a folder on the way to
 * it cannot be followed. */
function isLink(keyFilePath: string): boolean {
  try {
    return fs.lstatSync(keyFilePath).isSymbolicLink();
  } catch {
    return false;
  }
}

/** The refusal of a key file whose read failed with `err`. */
function keyFileReadError(keyFilePath: string, err: unknown): UsageError {
  const code = String((err as NodeJS.ErrnoException).code);
  if (code === "ENOTDIR")
    return keyFileUnusableError(keyFilePath, { problem: "missing" });
  if (code === "ELOOP")
    return keyFileUnusableError(
      keyFilePath,
      { problem: isLink(keyFilePath) ? "not-a-file" : "missing" },
      { cause: withOwnPathMarked(err) },
    );
  if (isNotAFile(keyFilePath))
    return keyFileUnusableError(keyFilePath, { problem: "not-a-file" });
  if (OVERSIZED_READ_CODES.has(code))
    return keyFileUnusableError(keyFilePath, { problem: "malformed" });
  return keyFileUnusableError(
    keyFilePath,
    {
      problem: "unreadable",
      ...(PERMISSION_ERROR_CODES.has(code) && { accessRefused: true }),
    },
    { cause: withOwnPathMarked(err) },
  );
}

/**
 * The refusal of a run whose key file {@link loadKeyFile} found absent: a
 * link to a missing file is something other than a file, not a missing one.
 */
export function absentKeyFileError(keyFilePath: string): UsageError {
  return keyFileUnusableError(keyFilePath, {
    problem:
      detectFileConflicts([keyFilePath]).length > 0 ? "not-a-file" : "missing",
  });
}

/**
 * Load and parse a `.alcove.key` file; returns `undefined` if absent.
 *
 * `warnOnPermissive` (default `true`) emits the over-permissive-file warning. Set
 * it `false` only when re-reading a file already loaded (and warned about) this
 * run -- e.g. the post-exchange expiry re-check -- so the warning is not doubled.
 * `savesNextSecret` is for a run that saves the next secret over this file,
 * which leaves it owner-only: the note is then information, and the caller
 * calls {@link warnOfKeyFilesLeftReadable} as the run ends.
 *
 * @throws {UsageError} (exit 64) holding the `key-file-unusable` cause where
 *   the file cannot be read or is not a key file this version reads.
 */
export function loadKeyFile(
  keyFilePath: string,
  opts: { warnOnPermissive?: boolean; savesNextSecret?: boolean } = {},
): KeyFile | undefined {
  warnIfDefaultKeyFileConflicts(keyFilePath, "read");
  let source: string;
  try {
    source = fs.readFileSync(keyFilePath, "utf8");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw annotate(
      keyFileReadError(keyFilePath, err),
      KEY_FILE_LOAD_FAILURE,
      err as NodeJS.ErrnoException,
    );
  }
  const result = parseKeyFile(source, keyFilePath);
  if (opts.warnOnPermissive !== false) {
    const readableByOthers = warnIfFileOverPermissive(
      keyFilePath,
      "shared secret",
      { correctedByRun: opts.savesNextSecret },
    );
    if (readableByOthers && opts.savesNextSecret === true)
      keyFilesLeftReadable.add(keyFilePath);
  }
  return result;
}

/**
 * The key in `source`, a key file's contents wherever they are stored, or the
 * problem that leaves none to read. `failure` names the fields refused, and
 * is not for a message about the problem. `label` names `source` in it.
 */
export function readKeyDocument(
  source: string,
  label: SensitiveFileLabel,
):
  | { keyFile: KeyFile }
  | { problem: "malformed" | "newer"; failure: UsageError | ZodError } {
  try {
    // A JSON parse can echo a span of the source, which holds the shared
    // secret, so it goes through the sensitive-file chokepoint.
    return { keyFile: KeyFileSchema.parse(parseSensitiveJson(source, label)) };
  } catch (err) {
    if (!(err instanceof UsageError || err instanceof ZodError)) throw err;
    const newer = err instanceof ZodError && keyFileRefusedAsNewer(err);
    return { problem: newer ? "newer" : "malformed", failure: err };
  }
}

/**
 * The key file `source`, read from `keyFilePath`. The parse failure and the
 * schema's issues are left out of the refusal's cause chain, which is shown.
 */
function parseKeyFile(source: string, keyFilePath: string): KeyFile {
  const read = readKeyDocument(
    source,
    messageWithOperatorText`key file at ${operatorSuppliedText(keyFilePath)}`,
  );
  if ("keyFile" in read) return read.keyFile;
  throw annotate(
    keyFileUnusableError(keyFilePath, { problem: read.problem }),
    KEY_FILE_LOAD_FAILURE,
    read.failure,
  );
}

/**
 * Build the `.alcove.key` contents to persist after a successful key exchange.
 * When `tokenMaxAgeDays` is set, `expires` is stamped by @alcove/session's
 * {@link rotatedKeyExpires}; when omitted, the rotated token holds no
 * `expires`.
 *
 * @throws {UsageError} (exit 64, bad input) when `tokenMaxAgeDays` is one
 *   {@link rotatedKeyExpires} refuses, so a broken expiry never reaches disk.
 */
export function buildRotatedKeyFile(
  rotatedSecret: string,
  tokenMaxAgeDays: number | undefined,
  now: number,
): KeyFile {
  if (tokenMaxAgeDays === undefined) return { sharedSecret: rotatedSecret };
  let expires: string;
  try {
    expires = rotatedKeyExpires(tokenMaxAgeDays, now);
  } catch (err: unknown) {
    if (err instanceof RangeError)
      throw new UsageError(`buildRotatedKeyFile: ${err.message}`);
    throw err;
  }
  return { sharedSecret: rotatedSecret, expires };
}

/** What a key file held at the start of the run whose rotation replaces it. */
export type KeyFileAtRunStart = Pick<
  KeyFile,
  | "sharedSecret"
  | "expires"
  | "previousSharedSecret"
  | "previousExpires"
  | "invitationVerifier"
> & { rotationHistory?: ReadonlyArray<RotationHistoryEntry> };

/**
 * The `.alcove.key` contents a rotation write stores, given what the file held
 * when the run started (docs/spec/EXCHANGE_FILE.md, "The previous secret and
 * the rotation history"):
 *
 * - the next secret, with the `expires` {@link buildRotatedKeyFile} stamps;
 * - on the initiator, the secret the handshake used and its `expires` as the
 *   previous secret, kept until the partner's frame shows it stored too; the
 *   responder's store keeps none;
 * - the history, with the verifier of the retired current secret added at its
 *   newest end, then pruned ({@link pruneRotationHistory}). A handshake
 *   completed under the previous secret adds nothing: that secret's verifier
 *   was added when it was retired, and the partner saved the current secret
 *   it replaces only where removing the previous one had failed;
 * - the verifier of the invitation the key was provisioned from, unchanged.
 *
 * @throws {UsageError} as {@link buildRotatedKeyFile} does.
 */
export async function rotationWriteContents(params: {
  rotatedSecret: string;
  tokenMaxAgeDays: number | undefined;
  now: number;
  role: HandshakeRole;
  usedPrevious: boolean;
  atRunStart: KeyFileAtRunStart;
}): Promise<KeyFile> {
  const { rotatedSecret, tokenMaxAgeDays, now, role, usedPrevious } = params;
  const { atRunStart } = params;
  const rotated = buildRotatedKeyFile(rotatedSecret, tokenMaxAgeDays, now);
  if (usedPrevious && atRunStart.previousSharedSecret === undefined)
    throw new InternalConsistencyError(
      "rotationWriteContents: the handshake used a previous secret the key " +
        "file did not hold",
    );
  const used = usedPrevious
    ? {
        sharedSecret: atRunStart.previousSharedSecret!,
        expires: atRunStart.previousExpires,
      }
    : { sharedSecret: atRunStart.sharedSecret, expires: atRunStart.expires };
  const history = atRunStart.rotationHistory ?? [];
  const retired: RotationHistoryEntry[] = usedPrevious
    ? []
    : [
        {
          verifier: await deriveHistoryVerifier(atRunStart.sharedSecret),
          ...(atRunStart.expires !== undefined && {
            expires: atRunStart.expires,
          }),
        },
      ];
  const rotationHistory = pruneRotationHistory(
    [...retired, ...history],
    now,
    (value) => new Date(value).getTime(),
  );
  return {
    ...rotated,
    ...(role === "initiator" && {
      previousSharedSecret: used.sharedSecret,
      ...(used.expires !== undefined && { previousExpires: used.expires }),
    }),
    ...(rotationHistory.length > 0 && { rotationHistory }),
    ...(atRunStart.invitationVerifier !== undefined && {
      invitationVerifier: atRunStart.invitationVerifier,
    }),
  };
}

/**
 * Remove the previous secret from the key file at `keyFilePath` once the
 * partner's first frame after the terms exchange shows it stored the next
 * secret, through the same atomic owner-only write the rotation used. Nothing
 * is written when the file holds a secret other than `sharedSecret` or no
 * previous secret.
 */
export function dropPreviousSecret(
  keyFilePath: string,
  sharedSecret: string,
): void {
  const next = withoutPreviousSecret(
    loadKeyFile(keyFilePath, { warnOnPermissive: false }),
    sharedSecret,
  );
  if (next !== undefined) saveKeyFile(keyFilePath, next);
}

/**
 * The contents {@link dropPreviousSecret} writes over `current`, or
 * `undefined` where it writes nothing.
 */
export function withoutPreviousSecret(
  current: KeyFile | undefined,
  sharedSecret: string,
): KeyFile | undefined {
  if (current === undefined || current.sharedSecret !== sharedSecret)
    return undefined;
  if (
    current.previousSharedSecret === undefined &&
    current.previousExpires === undefined
  )
    return undefined;
  const {
    previousSharedSecret: _secret,
    previousExpires: _expires,
    ...confirmed
  } = current;
  return confirmed;
}

/** Result of {@link checkKeyFileExpiry}. */
export type KeyFileExpiryStatus = "ok" | "expiring-soon" | "expired";

/**
 * Classify a key file's expiry against the current time. Pure -- a function of
 * the key file and `now` only -- so it is straightforward to unit-test.
 *
 * - `"expired"`: `expires` is set and at or before `now`.
 * - `"expiring-soon"`: `expires` is set, still in the future, and the remaining
 *   time is at most `warnThresholdDays` days. Reachable only when a threshold is
 *   supplied; without one, an unexpired token is always `"ok"`.
 * - `"ok"`: no `expires`, `expires` far enough out, or no threshold given.
 *
 * `warnThresholdDays` is a key-file-agnostic input: the max-age policy
 * (`tokenMaxAgeDays`) is a connection-config concern, so the caller computes the
 * threshold and passes it here rather than this helper knowing the policy field.
 * Absent threshold means the caller cannot determine "expiring soon" (no max-age
 * policy is in force), so only the unconditional `"expired"` hard stop applies.
 */
export function checkKeyFileExpiry(
  keyFile: KeyFile,
  now: number,
  opts: { warnThresholdDays?: number } = {},
): KeyFileExpiryStatus {
  if (keyFile.expires === undefined) return "ok";
  const expiresMs = new Date(keyFile.expires).getTime();
  // Fail closed on an unparseable timestamp: loadKeyFile validates `expires`
  // as an ISO datetime, so this path only reaches a caller that bypasses that
  // validation directly. NaN <= now is false, so an unguarded compare would
  // read a malformed value as "ok"; the hard stop is the default for a
  // security control (see keyFile.test.ts, "checkKeyFileExpiry treats an
  // unparseable expires as expired (fail closed)").
  if (Number.isNaN(expiresMs) || expiresMs <= now) return "expired";
  const { warnThresholdDays } = opts;
  if (
    warnThresholdDays !== undefined &&
    expiresMs - now <= warnThresholdDays * MS_PER_DAY
  )
    return "expiring-soon";
  return "ok";
}

/**
 * Serialize and write a {@link KeyFile} to disk, owner-read-only. Overwrites an
 * existing file by default, as key rotation (`buildRotatedKeyFile` and its
 * callers) requires, writing through a symlink to the file it names
 * ({@link rewriteFileOwnerOnly}). Pass `exclusive: true` to instead refuse --
 * atomically, closing the window a separate existence pre-check would leave
 * open -- when a key file already exists at `keyFilePath`; the caller maps the
 * resulting {@link FileExistsError} to its own user-facing message (see
 * {@link saveInvitedKeyFile}).
 */
export function saveKeyFile(
  keyFilePath: string,
  data: KeyFile,
  options: { exclusive?: boolean } = {},
): void {
  // Belt-and-suspenders runtime validation before the write: the type system
  // does not enforce the base64url format, and a caller other than
  // runProtocol (`invite` / `accept`, via provisionConfigAndKey) can supply a
  // malformed shared secret that loadKeyFile would later reject. UsageError
  // (not a plain Error) so the CLI classifies it as bad input (exit 64)
  // rather than a transport failure (exit 69).
  if (!SHARED_SECRET_REGEX.test(data.sharedSecret))
    throw new UsageError(
      "saveKeyFile: " + KEY_FILE_SHARED_SECRET_FORMAT_MESSAGE,
    );
  warnIfDefaultKeyFileConflicts(keyFilePath, "write");
  if (options.exclusive === true)
    writeFileOwnerOnly(keyFilePath, serializeKeyFile(data), options);
  else rewriteFileOwnerOnly(keyFilePath, serializeKeyFile(data));
  keyFilesLeftReadable.delete(keyFilePath);
}

/**
 * Record in the key file at `keyFilePath` that a key exchange is starting, before
 * it can rotate the secret the file holds. The rotated-secret write
 * ({@link buildRotatedKeyFile}) holds no marker, so the same atomic write that
 * stores the new secret clears it.
 *
 * A marker already present is kept with its first instant: the rotation it
 * records has not completed since. Nothing is written when no key file is at the
 * path, or when it holds a secret other than `sharedSecret` -- the online
 * `invite` and `accept` write their key file only after the handshake, so there
 * is no stored secret to mark.
 *
 * A throw leaves the shared secret unchanged, but not always the file: the
 * write renames into place before it flushes the directory, so a failed flush
 * can leave the marker written.
 */
export function markRotationInFlight(
  keyFilePath: string,
  sharedSecret: string,
  now: number,
): void {
  const next = withRotationInFlight(
    loadKeyFile(keyFilePath, { warnOnPermissive: false }),
    sharedSecret,
    now,
  );
  if (next !== undefined) saveKeyFile(keyFilePath, next);
}

/**
 * The contents {@link markRotationInFlight} writes over `current`, or
 * `undefined` where it writes nothing.
 */
export function withRotationInFlight(
  current: KeyFile | undefined,
  sharedSecret: string,
  now: number,
): KeyFile | undefined {
  if (current === undefined || current.sharedSecret !== sharedSecret)
    return undefined;
  if (current.rotationInFlightSince !== undefined) return undefined;
  return { ...current, rotationInFlightSince: new Date(now).toISOString() };
}

/**
 * Remove the rotation-in-flight marker from the key file at `keyFilePath`
 * through the same atomic owner-only write that set it, once the key exchange
 * has failed closed: this side did not rotate, and that failure is the outcome
 * the operator reads. Nothing is written when the file holds no marker or a
 * secret other than `sharedSecret`.
 */
export function clearRotationInFlight(
  keyFilePath: string,
  sharedSecret: string,
): void {
  const next = withoutRotationInFlight(
    loadKeyFile(keyFilePath, { warnOnPermissive: false }),
    sharedSecret,
  );
  if (next !== undefined) saveKeyFile(keyFilePath, next);
}

/**
 * The contents {@link clearRotationInFlight} writes over `current`, or
 * `undefined` where it writes nothing.
 */
export function withoutRotationInFlight(
  current: KeyFile | undefined,
  sharedSecret: string,
): KeyFile | undefined {
  if (current === undefined || current.sharedSecret !== sharedSecret)
    return undefined;
  if (current.rotationInFlightSince === undefined) return undefined;
  const { rotationInFlightSince: _cleared, ...unmarked } = current;
  return unmarked;
}

/**
 * Remove the pending relay registration from the key file at `keyFilePath`
 * once the registrar has confirmed it holds the relay key derived from
 * `sharedSecret`. Nothing is written when the file holds no pending
 * registration or a secret other than `sharedSecret`.
 */
export function clearRelayRegistrationPending(
  keyFilePath: string,
  sharedSecret: string,
): void {
  const next = withoutRelayRegistrationPending(
    loadKeyFile(keyFilePath, { warnOnPermissive: false }),
    sharedSecret,
  );
  if (next !== undefined) saveKeyFile(keyFilePath, next);
}

/**
 * The contents {@link clearRelayRegistrationPending} writes over `current`,
 * or `undefined` where it writes nothing.
 */
export function withoutRelayRegistrationPending(
  current: KeyFile | undefined,
  sharedSecret: string,
): KeyFile | undefined {
  if (current === undefined || current.sharedSecret !== sharedSecret)
    return undefined;
  if (current.relayRegistrationPendingSince === undefined) return undefined;
  const { relayRegistrationPendingSince: _cleared, ...confirmed } = current;
  return confirmed;
}

/**
 * What a run states when its key file holds a rotation-in-flight marker: an
 * earlier key exchange began and did not save its rotated secret, so the
 * partner may hold a secret this file does not. A new invitation needs both
 * parties to remove their key material, so the step is stated as conditional
 * on the failures it predicts and sends the operator to the documented
 * recovery first (docs/CLI.md, "Out-of-sync tokens").
 */
export function rotationInFlightNotice(
  store: StoreNamed,
  since: string,
): string {
  const { lead } = keyStoreWords(store.kind);
  const location = shownPath(store.location);
  return (
    `${sentenceStart(`${lead}${location}`)} records a key exchange that ` +
    `began at ${since} and did not finish. The next run usually completes ` +
    "it. If this run fails authentication or never meets your partner, see " +
    `${OUT_OF_SYNC_TOKENS_DOC_URL} before asking for a new invitation.`
  );
}

/**
 * The key a store keeps for an invitation's secret and `expires`: the two,
 * and the verifier that records which invitation the key came from.
 */
export async function invitedKeyContents(
  sharedSecret: string,
  expires?: string,
): Promise<KeyFile> {
  return {
    sharedSecret,
    ...(expires !== undefined && { expires }),
    invitationVerifier: await deriveHistoryVerifier(sharedSecret),
  };
}

/** Why `exchange --invitation` refuses a store that holds a key. */
export type InvitationKeyRefusal =
  | "different-invitation"
  | "no-invitation-record"
  | "unreadable-entry"
  | "saved-since-check";

/** The refusal {@link invitationKeyRefusalError} returns. */
export class InvitationKeyRefusalError extends UsageError {
  readonly store: StoreNamed;
  readonly reason: InvitationKeyRefusal;
  readonly detail: UnreadableEntryDetail | undefined;
  constructor(
    message: string,
    store: StoreNamed,
    reason: InvitationKeyRefusal,
    detail: UnreadableEntryDetail | undefined,
    cause: unknown,
  ) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "InvitationKeyRefusalError";
    this.store = store;
    this.reason = reason;
    this.detail = detail;
  }
}

/**
 * The refusal of a store holding a key `exchange --invitation` does not run
 * from, stating why: a key from a different invitation, a key that records
 * no invitation, an entry that is not a key file the run can read, or a key
 * saved after the run found the store empty. For an unreadable entry,
 * `detail` states why the run cannot read it (the field and rule that failed,
 * or the error code), never a value, and the refusal then ends with the
 * remedy for an entry to fix or move aside, unless the detail states its own.
 * `cause` is the error the refusal reports.
 */
export function invitationKeyRefusalError(
  store: StoreNamed,
  reason: InvitationKeyRefusal,
  detail?: UnreadableEntryDetail,
  cause?: unknown,
): InvitationKeyRefusalError {
  const message = messageWithOperatorText`--invitation wrote nothing: ${
    keyStoreWords(store.kind).lead
  }${operatorSuppliedText(store.location)} ${invitationKeyRefusalText(reason, detail)}`;
  return keepOperatorSuppliedText(
    new InvitationKeyRefusalError(message.text, store, reason, detail, cause),
    message,
  );
}

/**
 * {@link invitationKeyRefusalError}'s refusal restated for a run that wrote
 * the partner's signing fingerprint into the configuration at `configPath`
 * before the key store refused the key.
 */
export function invitationKeyRefusalAfterPin(
  refusal: InvitationKeyRefusalError,
  configPath: string,
): UsageError {
  const message = messageWithOperatorText`--invitation recorded your partner's signing fingerprint in the configuration at ${operatorSuppliedText(
    configPath,
  )} and wrote no key: ${keyStoreWords(refusal.store.kind).lead}${operatorSuppliedText(
    refusal.store.location,
  )} ${invitationKeyRefusalText(refusal.reason, refusal.detail)}`;
  return keepOperatorSuppliedText(
    new UsageError(
      message.text,
      refusal.cause === undefined ? undefined : { cause: refusal.cause },
    ),
    message,
  );
}

function invitationKeyRefusalText(
  reason: InvitationKeyRefusal,
  detail: UnreadableEntryDetail | undefined,
): string {
  return reason === "unreadable-entry" && detail !== undefined
    ? `holds an entry that is not a key file this run can read. ${detail.text}` +
        (detail.statesRemedy === true ? "" : ` ${UNREADABLE_ENTRY_REMEDY}`)
    : INVITATION_KEY_REFUSALS[reason];
}

/**
 * Why a key file cannot be read, as {@link invitationKeyRefusalError} states
 * it. `statesRemedy` is set where `text` ends with its own remedy, which a
 * remedy to fix the entry or move it aside would contradict.
 */
export interface UnreadableEntryDetail {
  readonly text: string;
  readonly statesRemedy?: boolean;
}

const UNREADABLE_ENTRY_REMEDY =
  "Fix that entry or, if no exchange has run with this invitation yet, move " +
  "it aside. Then run the same command again.";

const RUN_WITH_STORED_KEY = "To run with the key it holds, drop --invitation.";
const REPLACE_WITH_ACCEPT =
  "To replace that key with this invitation's, run 'alcove accept' with " +
  "this invitation.";

const INVITATION_KEY_REFUSALS: {
  readonly [R in InvitationKeyRefusal]: string;
} = {
  "different-invitation":
    "holds a key from a different invitation. " +
    `${REPLACE_WITH_ACCEPT} ${RUN_WITH_STORED_KEY}`,
  "no-invitation-record":
    "holds a key that does not record which invitation it came from, so " +
    "this run cannot tell whether it came from this one. " +
    `${RUN_WITH_STORED_KEY} ${REPLACE_WITH_ACCEPT}`,
  "unreadable-entry":
    "holds an entry that is not a key file this run can read, such as a " +
    `link to a missing file. ${UNREADABLE_ENTRY_REMEDY}`,
  "saved-since-check":
    "holds a key saved after this run found it empty. Run the same command " +
    "again.",
};

/**
 * What `exchange --invitation` does with the store it was given: write the
 * key the invitation provides, with the decoded invitation the run checks
 * against its configuration before the write, or run from the key the store
 * holds from that same invitation, writing nothing.
 */
export type InvitationProvisioning =
  | {
      readonly kind: "write";
      readonly keyFile: KeyFile;
      readonly token: InvitationToken;
    }
  | { readonly kind: "stored" };

/**
 * Decode an invitation code (the same encoded token `alcove accept` takes;
 * `@path`-capable) and decide what `exchange --invitation` does with
 * `keyStore`. Writes nothing: the store's `saveInvited` writes a key to write.
 *
 * - An empty store: the invitation is refused where it has expired or holds a
 *   setting no exchange can use, and the key it provides
 *   ({@link invitedKeyContents}) is returned to write, beside the decoded
 *   invitation.
 * - A store whose `invitationVerifier` is the verifier of this invitation's
 *   secret, compared in constant time: `stored`, and nothing of the
 *   invitation is used past that comparison, its expiry included. So is a
 *   store whose key records no invitation but holds this invitation's secret,
 *   compared the same way through its verifier.
 * - A store with an entry that is not a readable key, such as a link to a
 *   missing file, and any other store holding a key: refused
 *   ({@link invitationKeyRefusalError}).
 *
 * The ordering and the expiry contrast with `accept`'s acceptor copy:
 * docs/spec/EXCHANGE_FILE.md, "exchange --invitation fail-closed ordering"
 * and "The secret's path".
 */
export async function keyFileFromInvitation(
  invitation: string,
  keyStore: KeyStore,
): Promise<InvitationProvisioning> {
  const { token } = await readInvitation(invitation);
  const holdsEntry = await keyStore.holdsKey();
  const stored = holdsEntry ? await loadStoredKey(keyStore) : undefined;
  if (stored === undefined) {
    if (holdsEntry) {
      const refusal = invitationKeyRefusalError(keyStore, "unreadable-entry");
      throw keyStore.kind === "file"
        ? withKeyFileCause(refusal, absentKeyFileError(keyStore.location))
        : refusal;
    }
    refuseUnprovidingInvitation(token);
    return {
      kind: "write",
      keyFile: await invitedKeyContents(token.sharedSecret, token.expires),
      token,
    };
  }
  if (stored.invitationVerifier === undefined) {
    const holdsInvitationSecret = await isHistoryVerifierOf(
      await deriveHistoryVerifier(stored.sharedSecret),
      token.sharedSecret,
    );
    if (!holdsInvitationSecret)
      throw invitationKeyRefusalError(keyStore, "no-invitation-record");
    return { kind: "stored" };
  }
  if (
    !(await isHistoryVerifierOf(stored.invitationVerifier, token.sharedSecret))
  )
    throw invitationKeyRefusalError(keyStore, "different-invitation");
  return { kind: "stored" };
}

/**
 * `refusal`, which states its own step, holding the `key-file-unusable` cause
 * of the load's failure `err`, where it has one.
 */
function withKeyFileCause(
  refusal: InvitationKeyRefusalError,
  err: unknown,
): InvitationKeyRefusalError {
  const cause = keyFileUnusableCauseOf(err);
  return cause === undefined
    ? refusal
    : markFailureCause(markStatesItsOwnNextStep(refusal), cause);
}

const KEY_FILE_PARSE_FAILURE_SUFFIX = "could not be parsed as JSON";

/**
 * The stored key, with a key file the run cannot read refused as an
 * unreadable entry (exit 64): a file that does not parse as JSON, a failure of
 * `@alcove/session`'s key-file schema (a newer format included), or a system
 * error of the read. The refusal carries a cause only for the system error; the
 * others' text is already the detail. Any other error the load raises, and any
 * failure of a secrets manager, which states its own class and message, pass
 * through.
 */
async function loadStoredKey(keyStore: KeyStore): Promise<KeyFile | undefined> {
  try {
    return await keyStore.load({ warnOnPermissive: false });
  } catch (err) {
    const failure = annotationOf(err, KEY_FILE_LOAD_FAILURE) ?? err;
    const detail =
      keyStore.kind === "file"
        ? unreadableEntryDetail(failure, keyStore.location)
        : undefined;
    if (detail === undefined) throw err;
    throw withKeyFileCause(
      invitationKeyRefusalError(
        keyStore,
        "unreadable-entry",
        detail,
        isSystemError(failure) ? failure : undefined,
      ),
      err,
    );
  }
}

/** Node's codes for a file too large to read into one string. */
const OVERSIZED_READ_CODES: ReadonlySet<string> = new Set([
  "ERR_STRING_TOO_LONG",
  "ERR_FS_FILE_TOO_LARGE",
]);

/** A Node system error, as `fs` raises it: a numeric `errno` and a string
 * `syscall` beside the string `code`. */
function isSystemError(err: unknown): err is NodeJS.ErrnoException & {
  code: string;
} {
  if (typeof err !== "object" || err === null) return false;
  const { errno, syscall, code } = err as NodeJS.ErrnoException;
  return (
    typeof errno === "number" &&
    typeof syscall === "string" &&
    typeof code === "string"
  );
}

const PERMISSION_ERROR_CODES: ReadonlySet<string> = new Set([
  "EACCES",
  "EPERM",
]);

const MAKE_KEY_FILE_REACHABLE =
  "Make the folder holding the key file reachable again, then run the same " +
  "command again.";

const MAKE_KEY_FILE_READABLE =
  "Make the key file readable by the account this run uses, then run the " +
  "same command again.";

/**
 * Why a key file cannot be read, as its schema issues (field and rule, never
 * a value), its parse failure or its system error code; `undefined` for an
 * error that is not the file's own unreadability.
 */
function unreadableEntryDetail(
  err: unknown,
  keyFilePath: string,
): UnreadableEntryDetail | undefined {
  if (err instanceof InternalConsistencyError) return undefined;
  if (err instanceof UsageError)
    return err.message.endsWith(KEY_FILE_PARSE_FAILURE_SUFFIX)
      ? { text: "It could not be parsed as JSON." }
      : undefined;
  if (err instanceof ZodError)
    return {
      text:
        err.issues
          .map((issue) => {
            const field = issue.path.map(String).join(".");
            const message = issue.message.endsWith(NEW_INVITATION_REMEDY)
              ? issue.message.slice(0, -NEW_INVITATION_REMEDY.length).trimEnd()
              : issue.message;
            const named = field === "" || message.startsWith(field);
            return `${named ? "" : `${field}: `}${message}`.replace(/\.$/, "");
          })
          .join("; ") + ".",
      statesRemedy: keyFileRefusedAsNewer(err),
    };
  if (
    err instanceof Error &&
    OVERSIZED_READ_CODES.has(String((err as NodeJS.ErrnoException).code))
  )
    return { text: "It is too large to be a key file." };
  if (!isSystemError(err)) return undefined;
  return PERMISSION_ERROR_CODES.has(err.code)
    ? {
        text: `It could not be read (${err.code}). ${MAKE_KEY_FILE_READABLE}`,
        statesRemedy: true,
      }
    : err.code === "EISDIR" || (err.code === "ELOOP" && isLink(keyFilePath))
      ? { text: `It could not be read (${err.code}).` }
      : {
          text: `It could not be read (${err.code}). ${MAKE_KEY_FILE_REACHABLE}`,
          statesRemedy: true,
        };
}

/** The line a run states where it writes the key an invitation provides. */
export function invitedKeySavedNotice(store: StoreNamed): string {
  return `saved the key from the invitation to ${storeForDisplay(store)}`;
}

/** The line a run states where it runs from the key an invitation provided
 * an earlier run. */
export function storedInvitationKeyNotice(store: StoreNamed): string {
  return (
    `using the key already saved in ${storeForDisplay(store)}, which came ` +
    "from this invitation, rather than writing it again"
  );
}

function storeForDisplay(store: StoreNamed): string {
  return `${keyStoreWords(store.kind).lead}${shownPath(store.location)}`;
}

/**
 * Write the key file {@link keyFileFromInvitation} decoded, owner-only, and
 * refuse rather than overwrite one that now exists at `keyFilePath`.
 */
export function saveInvitedKeyFile(
  keyFilePath: string,
  keyFile: KeyFile,
): void {
  try {
    saveKeyFile(keyFilePath, keyFile, { exclusive: true });
  } catch (err) {
    if (err instanceof FileExistsError)
      throw invitationKeyRefusalError(
        { kind: "file", location: keyFilePath },
        "saved-since-check",
      );
    throw err;
  }
}

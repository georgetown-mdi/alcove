import { useEffect, useRef } from "react";

import {
  MAX_ENCODED_INVITATION_LENGTH,
  decodeInvitation,
} from "@alcove/exchange-file/invitation";
import {
  isRelayUrlRefusalIssue,
  normalizeAllowedRelay,
} from "@alcove/connection-settings/connection";
import { CSV_LINE_BYTE_CEILING } from "@alcove/csv/file";
import { FINGERPRINT_REGEX } from "@alcove/signing/signing";
import { MAX_FILE_NAME_BYTES } from "@alcove/file-sync/fileSyncRendezvous";
import { MAX_TEXT_LENGTH } from "@alcove/linkage-terms/linkageTermsSchema";
import { getLogger } from "@alcove/untrusted-text/logger";
import { isCsvDelimiterChoice } from "@alcove/csv/csvDelimiter";
import { parseBoundedJson } from "@alcove/untrusted-text/boundedJson";
import { safeParseMetadata } from "@alcove/linkage-terms/metadata";
import { safeParseStandardization } from "@alcove/linkage-terms/standardizationSchema";

import { OwnRelaySchema } from "@psi/transport/ownRelaySetting";
import { deepLinkFor } from "@psi/invitation";
import { invitationUsable } from "@psi/formatting";
import { loadCSVFileOffMainThread } from "@psi/workers/csvParseController";
import { whenDiagnostic } from "@utils/diagnostics";

import { ZodError } from "zod";

import {
  PENDING_INVITATION_DROPPED_KEY,
  PENDING_INVITATION_STORAGE_KEY,
} from "./pendingInvitationKey";
import {
  hostedSftpOfKept,
  sftpFieldsToKeep,
  storedSftpOf,
} from "./pendingInvitationSftp";
import { fileReadFailureMessage } from "./fileReadFailure";

import type {
  Metadata,
  OwnColumnSelection,
} from "@alcove/linkage-terms/metadata";
import type { StoredSftp, StoredSftpRun } from "./pendingInvitationSftp";
import type { CommittedHostedSftp } from "./hostedSftpRun";
import type { GeneratedInvitation } from "@psi/invitation";
import type { OwnRelay } from "@psi/transport/ownRelaySetting";
import type { RunFailure } from "./runFailure";
import type { RunOutputs } from "@psi/runOutputs";
import type { SftpRunRecord } from "@psi/transport/sftpRunConnection";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

/**
 * The invitation a browser inviter is waiting on, kept in this tab's
 * sessionStorage so a reload can wait on it again. It holds the encoded
 * invitation (and with it the shared secret) and this party's own settings for
 * the run, never a row of the file: a resume reads the file again. Of the
 * signing identity a run signs with, it keeps the certificate's fingerprint
 * alone, never key material, and of an SFTP run's sign-in the username, never
 * the password or the server key confirmed at the run. Every read re-validates
 * it, and removes an entry that is malformed or expired.
 */

const log = getLogger("pendingInvitation");

const STORAGE_KEY = PENDING_INVITATION_STORAGE_KEY;

/** The entry's schema version; any other version is treated as absent. */
const RECORD_VERSION = 2;

/** What a resume needs beside the file the operator chooses again. */
export interface PendingInvitation {
  /** The invitation as it was minted, less the file rows. */
  invitation: Omit<GeneratedInvitation, "rawRows">;
  /** The name the inviter gave, which signs the message offered for sharing. */
  inviterName: string;
  /** The name of the file the invitation was created from. */
  fileName: string;
  /** The number of data rows that file held. */
  rowCount: number;
  /** The field delimiter that file was read by; absent for a comma. */
  csvDelimiter?: string;
  /** The fingerprint of the browser signing identity the run signs its
   * receipt with; absent for a run that signs none. */
  signingFingerprint?: string;
  /** What the run connects with where the invitation is over SFTP; the
   * password is typed again. */
  hostedSftp?: CommittedHostedSftp;
}

/** This party's own settings a kept invitation is written with. */
export interface PendingInvitationContext {
  inviterName: string;
  fileName: string;
  csvDelimiter?: string;
  /** See {@link PendingInvitation.signingFingerprint}. */
  signingFingerprint?: string;
  /** What an SFTP run started on; undefined for a run over WebRTC. */
  hostedSftp?: CommittedHostedSftp;
}

interface StoredRecord {
  v: typeof RECORD_VERSION;
  encoded: string;
  deepLink: string;
  inviterName: string;
  fileName: string;
  columns: Array<string>;
  rowCount: number;
  csvDelimiter?: string;
  metadata?: Metadata;
  standardization?: Standardization;
  includeOwnColumns?: OwnColumnSelection;
  includeMatchingKey?: true;
  allowedBlankColumns?: Array<string>;
  allowedRelays?: Array<string>;
  ownRelay?: OwnRelay;
  defaultRelayOn?: true;
  signingFingerprint?: string;
  sftp?: StoredSftp;
}

function storage(): Storage | undefined {
  try {
    return globalThis.sessionStorage;
  } catch {
    return undefined;
  }
}

/**
 * Keep `invitation` for a resume, best-effort: a storage failure is
 * dev-logged and the run goes on without a resume.
 */
export function writePendingInvitation(
  invitation: GeneratedInvitation,
  context: PendingInvitationContext,
): void {
  const record: StoredRecord = {
    v: RECORD_VERSION,
    encoded: invitation.encoded,
    deepLink: invitation.deepLink,
    inviterName: context.inviterName,
    fileName: context.fileName,
    columns: invitation.columns,
    rowCount: invitation.rawRows.length,
    ...(context.csvDelimiter !== undefined
      ? { csvDelimiter: context.csvDelimiter }
      : {}),
    ...(invitation.metadata !== undefined
      ? { metadata: invitation.metadata }
      : {}),
    ...(invitation.standardization !== undefined
      ? { standardization: invitation.standardization }
      : {}),
    ...(invitation.includeOwnColumns !== undefined
      ? { includeOwnColumns: invitation.includeOwnColumns }
      : {}),
    ...(invitation.includeMatchingKey !== undefined
      ? { includeMatchingKey: invitation.includeMatchingKey }
      : {}),
    ...(invitation.allowedBlankColumns !== undefined
      ? { allowedBlankColumns: invitation.allowedBlankColumns }
      : {}),
    ...(invitation.allowedRelays !== undefined
      ? { allowedRelays: [...invitation.allowedRelays] }
      : {}),
    ...(invitation.ownRelay !== undefined
      ? { ownRelay: invitation.ownRelay }
      : {}),
    ...(invitation.defaultRelayOn === true ? { defaultRelayOn: true } : {}),
    ...(context.signingFingerprint !== undefined
      ? { signingFingerprint: context.signingFingerprint }
      : {}),
    ...(context.hostedSftp !== undefined
      ? { sftp: sftpToWrite(invitation.encoded, context.hostedSftp) }
      : {}),
  };
  try {
    storage()?.setItem(STORAGE_KEY, JSON.stringify(record));
  } catch (error) {
    whenDiagnostic(() => log.warn("pending invitation write failed:", error));
    return;
  }
  releasePendingInvitationClaims(invitation.encoded);
  // The result is not needed: no other tab holds a fresh invitation's claim,
  // and a resumed one's is already this tab's.
  void claimPendingInvitation(invitation.encoded);
}

/** An invitation waited on again is written over its own entry, whose last run
 * is still to be cleared from the server. */
function sftpToWrite(
  encoded: string,
  hostedSftp: CommittedHostedSftp,
): StoredSftp {
  const run = lastSftpRun(encoded);
  return {
    ...sftpFieldsToKeep(hostedSftp.connection),
    ...(run !== undefined ? { run } : {}),
  };
}

/** The stored entry as it stands and its SFTP fields, where it keeps
 * `encoded` and those fields read. */
function keptSftpEntry(
  encoded: string,
): { entry: Record<string, unknown>; sftp: StoredSftp } | undefined {
  try {
    const raw = storage()?.getItem(STORAGE_KEY) ?? null;
    if (raw === null) return undefined;
    const entry = parseBoundedJson(raw) as Record<string, unknown> | null;
    if (entry?.encoded !== encoded) return undefined;
    const sftp = storedSftpOf(entry.sftp);
    return sftp === undefined ? undefined : { entry, sftp };
  } catch {
    return undefined;
  }
}

/** The SFTP runs of this page that may have left something on the server, by
 * encoded invitation: what the next run clears where storage refused the
 * entry. */
const runsOfThisPage = new Map<string, StoredSftpRun>();

/** The close of the last SFTP connection this page opened on an invitation,
 * by encoded invitation, until it settles. */
const closesOfThisPage = new Map<string, Promise<void>>();

function lastSftpRun(encoded: string): StoredSftpRun | undefined {
  return runsOfThisPage.get(encoded) ?? keptSftpEntry(encoded)?.sftp.run;
}

function keepSftpRun(encoded: string, run: StoredSftpRun | undefined): void {
  if (run === undefined) runsOfThisPage.delete(encoded);
  else runsOfThisPage.set(encoded, run);
  const kept = keptSftpEntry(encoded);
  if (kept === undefined) return;
  const { run: _earlier, ...fields } = kept.sftp;
  const sftp: StoredSftp = { ...fields, ...(run !== undefined ? { run } : {}) };
  try {
    storage()?.setItem(STORAGE_KEY, JSON.stringify({ ...kept.entry, sftp }));
  } catch (error) {
    whenDiagnostic(() => log.warn("pending invitation write failed:", error));
  }
}

/**
 * The record of the last SFTP run on the invitation `encoded`, held in this
 * page and in the invitation's kept entry, so that the next run, on this page
 * or after a reload, can clear what it left on the server. A run is dropped
 * only once its own close found nothing left to clear; whatever else ended it,
 * it stays until a later run takes its place, having cleared it. The page also
 * holds the close under way, which a next run waits for.
 */
export function keptSftpRunRecord(encoded: string): SftpRunRecord {
  return {
    interrupted: () => lastSftpRun(encoded),
    began: (id) => keepSftpRun(encoded, { id }),
    partnerMet: (id, partnerId) => keepSftpRun(encoded, { id, partnerId }),
    nothingLeft: (id) => {
      if (lastSftpRun(encoded)?.id === id) keepSftpRun(encoded, undefined);
    },
    opened: (closed) => {
      closesOfThisPage.set(encoded, closed);
      void closed.then(() => {
        if (closesOfThisPage.get(encoded) === closed)
          closesOfThisPage.delete(encoded);
      });
    },
    earlierClosed: () => closesOfThisPage.get(encoded) ?? Promise.resolve(),
  };
}

/** Remove the kept invitation, best-effort, and give up this tab's claim on
 * it. */
export function clearPendingInvitation(): void {
  try {
    storage()?.removeItem(STORAGE_KEY);
  } catch (error) {
    whenDiagnostic(() => log.warn("pending invitation clear failed:", error));
  }
  releasePendingInvitationClaims();
}

const CLAIM_LOCK_PREFIX = "alcove-pending-invitation:";

/** The Web Locks name of the claim on the invitation `encoded`: a digest, so
 * the name does not hold the invitation's secret. */
export async function pendingInvitationLockName(
  encoded: string,
): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(encoded),
  );
  const hex = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return `${CLAIM_LOCK_PREFIX}${hex}`;
}

interface Claim {
  /** True once the lock is granted; false where another tab holds it. */
  granted: Promise<boolean>;
  release: () => void;
  /** Settles once the lock is released or was never granted. */
  settled: Promise<unknown>;
}

/** This tab's claims, by encoded invitation. */
const claims = new Map<string, Claim>();
/** Claims released whose lock may not be released yet, by encoded
 * invitation; a new claim on the same invitation waits for it. */
const releasing = new Map<string, Promise<unknown>>();

/** How long a claim found held waits before it asks once more: a reloaded
 * tab's old document can still hold the lock while the new one asks. */
const CLAIM_RETRY_MS = 300;

function lockManager(): LockManager | undefined {
  try {
    return (globalThis.navigator as Navigator | undefined)?.locks;
  } catch {
    return undefined;
  }
}

/**
 * Whether this tab holds, or now takes, the claim on the invitation
 * `encoded`. A duplicated tab starts with a copy of its original's session
 * storage, kept invitation included, so two tabs could offer to wait on the
 * same invitation: the tab that keeps or offers it holds a Web Lock named for
 * it until it removes the entry or closes, and a tab that finds the lock held,
 * twice {@link CLAIM_RETRY_MS} apart, offers nothing. Where no lock can be
 * taken, the tab offers it.
 */
function claimPendingInvitation(encoded: string): Promise<boolean> {
  const existing = claims.get(encoded);
  if (existing !== undefined) return existing.granted;
  const locks = lockManager();
  if (locks === undefined) return Promise.resolve(true);
  const state = { released: false };
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => {
    release = () => {
      state.released = true;
      resolve();
    };
  });
  let grant = (_granted: boolean): void => undefined;
  const granted = new Promise<boolean>((resolve) => {
    grant = resolve;
  });
  const settled = (async () => {
    await releasing.get(encoded);
    const name = await pendingInvitationLockName(encoded);
    const ask = () =>
      locks.request(name, { ifAvailable: true }, async (lock) => {
        if (lock === null || state.released) return false;
        grant(true);
        await held;
        return true;
      });
    if (await ask()) return;
    if (!state.released) {
      await new Promise((resolve) => setTimeout(resolve, CLAIM_RETRY_MS));
      if (await ask()) return;
    }
    grant(false);
  })().catch((error: unknown) => {
    whenDiagnostic(() => log.warn("pending invitation claim failed:", error));
    // Fail open: where no lock can be taken, every tab offers the invitation.
    grant(true);
  });
  const claim: Claim = { granted, release, settled };
  claims.set(encoded, claim);
  void granted.then((result) => {
    if (!result && claims.get(encoded) === claim) claims.delete(encoded);
  });
  return granted;
}

/** Give up this tab's claims, but for the one on `keep`. */
function releasePendingInvitationClaims(keep?: string): void {
  for (const [encoded, claim] of claims) {
    if (encoded === keep) continue;
    claims.delete(encoded);
    claim.release();
    releasing.set(encoded, claim.settled);
    void claim.settled.then(() => {
      if (releasing.get(encoded) === claim.settled) releasing.delete(encoded);
    });
  }
}

/** Every member a written entry may hold; an entry with any other is
 * refused. */
const STORED_MEMBERS: ReadonlySet<string> = new Set(
  Object.keys({
    v: true,
    encoded: true,
    deepLink: true,
    inviterName: true,
    fileName: true,
    columns: true,
    rowCount: true,
    csvDelimiter: true,
    metadata: true,
    standardization: true,
    includeOwnColumns: true,
    includeMatchingKey: true,
    allowedBlankColumns: true,
    allowedRelays: true,
    ownRelay: true,
    defaultRelayOn: true,
    signingFingerprint: true,
    sftp: true,
  } satisfies Record<keyof StoredRecord, true>),
);

/** The most columns a header line within {@link CSV_LINE_BYTE_CEILING} names:
 * each column has a name of at least one byte and all but the last a
 * delimiter after it. */
const MAX_STORED_COLUMNS = Math.ceil(CSV_LINE_BYTE_CEILING / 2);

function isBoundedString(value: unknown, maxLength: number): value is string {
  return typeof value === "string" && value.length <= maxLength;
}

/** The longest file name kept. Alcove bounds its own file names at
 * MAX_FILE_NAME_BYTES UTF-8 bytes; the browser hands a file name over as code
 * points, so this bound reuses the number in that unit. */
const MAX_FILE_NAME_CODE_POINTS = MAX_FILE_NAME_BYTES;

/** A string of at most `maxCodePoints` code points. */
function isCodePointBoundedString(
  value: unknown,
  maxCodePoints: number,
): value is string {
  return (
    isBoundedString(value, 2 * maxCodePoints) &&
    Array.from(value).length <= maxCodePoints
  );
}

function isColumnList(value: unknown): value is Array<string> {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= MAX_STORED_COLUMNS &&
    value.every((entry) => isBoundedString(entry, CSV_LINE_BYTE_CEILING))
  );
}

/** An allowed-relays list as the mint holds it: each entry in the library's
 * normalized `connection.allowed_relays` form, none repeated. */
function isAllowedRelayList(value: unknown): value is Array<string> {
  return (
    Array.isArray(value) &&
    value.every(
      (entry) =>
        typeof entry === "string" && normalizeAllowedRelay(entry) === entry,
    ) &&
    new Set(value).size === value.length
  );
}

/** The deep link this page builds for `encoded`, or undefined off a page. */
function ownDeepLink(encoded: string): string | undefined {
  const origin = (globalThis as { location?: { origin?: unknown } }).location
    ?.origin;
  return typeof origin === "string" ? deepLinkFor(origin, encoded) : undefined;
}

/**
 * The stored fields, or undefined where any is missing, malformed, longer than
 * this app writes, or not one the writer sets. Each string is bounded by what
 * the app can write: the encoded invitation by the library's decoder, the deep
 * link by being the one this page builds, the name by a terms party identity,
 * the file name by 255 code points, the column names by the header line the CSV
 * read accepts, each allowed relay by the library's entry rule, and the signing
 * fingerprint by the library's fingerprint form. The SFTP fields are read here
 * and checked against the invitation in {@link pendingInvitationOf}. An own
 * relay whose url the Connection settings refuse is {@link RELAY_URL_REFUSED}.
 */
function storedRecordOf(
  value: unknown,
): StoredRecord | typeof RELAY_URL_REFUSED | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const fields = value as Record<string, unknown>;
  if (Object.keys(fields).some((key) => !STORED_MEMBERS.has(key)))
    return undefined;
  const { v, encoded, deepLink, inviterName, fileName, columns, rowCount } =
    fields;
  if (v !== RECORD_VERSION) return undefined;
  if (!isBoundedString(encoded, MAX_ENCODED_INVITATION_LENGTH))
    return undefined;
  if (typeof deepLink !== "string" || deepLink !== ownDeepLink(encoded))
    return undefined;
  if (
    !isBoundedString(inviterName, MAX_TEXT_LENGTH) ||
    !isCodePointBoundedString(fileName, MAX_FILE_NAME_CODE_POINTS)
  )
    return undefined;
  if (!isColumnList(columns)) return undefined;
  if (
    typeof rowCount !== "number" ||
    !Number.isSafeInteger(rowCount) ||
    rowCount < 0
  )
    return undefined;
  const { csvDelimiter, includeOwnColumns, includeMatchingKey, allowedRelays } =
    fields;
  if (includeMatchingKey !== undefined && includeMatchingKey !== true)
    return undefined;
  const { allowedBlankColumns } = fields;
  if (
    allowedBlankColumns !== undefined &&
    (!isColumnList(allowedBlankColumns) ||
      allowedBlankColumns.some((name) => !columns.includes(name)))
  )
    return undefined;
  if (allowedRelays !== undefined && !isAllowedRelayList(allowedRelays))
    return undefined;
  if (fields.defaultRelayOn !== undefined && fields.defaultRelayOn !== true)
    return undefined;
  const { signingFingerprint } = fields;
  if (
    signingFingerprint !== undefined &&
    (typeof signingFingerprint !== "string" ||
      !FINGERPRINT_REGEX.test(signingFingerprint))
  )
    return undefined;
  let sftp: StoredSftp | undefined;
  if (fields.sftp !== undefined) {
    sftp = storedSftpOf(fields.sftp);
    if (sftp === undefined) return undefined;
  }
  let ownRelay: OwnRelay | undefined;
  if (fields.ownRelay !== undefined) {
    const parsed = OwnRelaySchema.safeParse(fields.ownRelay);
    if (!parsed.success)
      return refusesRelayUrl(parsed.error) ? RELAY_URL_REFUSED : undefined;
    ownRelay = parsed.data;
  }
  if (
    csvDelimiter !== undefined &&
    (typeof csvDelimiter !== "string" || !isCsvDelimiterChoice(csvDelimiter))
  )
    return undefined;
  if (
    includeOwnColumns !== undefined &&
    includeOwnColumns !== "disclosed" &&
    includeOwnColumns !== "all"
  )
    return undefined;
  let metadata: Metadata | undefined;
  if (fields.metadata !== undefined) {
    const parsed = safeParseMetadata(fields.metadata);
    if (!parsed.success) return undefined;
    metadata = parsed.data;
  }
  let standardization: Standardization | undefined;
  if (fields.standardization !== undefined) {
    const parsed = safeParseStandardization(fields.standardization);
    if (!parsed.success) return undefined;
    standardization = parsed.data;
  }
  return {
    v,
    encoded,
    deepLink,
    inviterName,
    fileName,
    columns,
    rowCount,
    ...(csvDelimiter !== undefined ? { csvDelimiter } : {}),
    ...(metadata !== undefined ? { metadata } : {}),
    ...(standardization !== undefined ? { standardization } : {}),
    ...(includeOwnColumns !== undefined ? { includeOwnColumns } : {}),
    ...(includeMatchingKey !== undefined ? { includeMatchingKey } : {}),
    ...(allowedBlankColumns !== undefined ? { allowedBlankColumns } : {}),
    ...(allowedRelays !== undefined ? { allowedRelays } : {}),
    ...(ownRelay !== undefined ? { ownRelay } : {}),
    ...(fields.defaultRelayOn === true ? { defaultRelayOn: true } : {}),
    ...(signingFingerprint !== undefined ? { signingFingerprint } : {}),
    ...(sftp !== undefined ? { sftp } : {}),
  };
}

/** A kept invitation that lists a relay url this build refuses: in its own
 * relay, or in the relay the invitation names. */
const RELAY_URL_REFUSED = "relay-url-refused";

function refusesRelayUrl(error: unknown): boolean {
  return (
    error instanceof ZodError &&
    error.issues.some((issue) => isRelayUrlRefusalIssue(issue))
  );
}

/**
 * The kept invitation, or undefined where none is kept, it no longer reads, or
 * it has expired. An entry that does not read or has expired is removed, and
 * one removed because it lists a relay url this build refuses is noted
 * for {@link offerPendingInvitation} to report.
 */
export async function readPendingInvitation(
  now: Date,
): Promise<PendingInvitation | undefined> {
  let raw: string | null;
  try {
    raw = storage()?.getItem(STORAGE_KEY) ?? null;
  } catch {
    return undefined;
  }
  if (raw === null) return undefined;
  const record = await pendingInvitationOf(raw, now);
  if (record !== undefined && record !== RELAY_URL_REFUSED) return record;
  clearPendingInvitation();
  if (record === RELAY_URL_REFUSED) noteDroppedForRelayUrl();
  return undefined;
}

function noteDroppedForRelayUrl(): void {
  try {
    storage()?.setItem(PENDING_INVITATION_DROPPED_KEY, RELAY_URL_REFUSED);
  } catch (error) {
    whenDiagnostic(() => log.warn("pending invitation note failed:", error));
  }
}

/** Whether a kept invitation was removed for a refused relay url since the
 * last call; the note is removed as it is read. */
function takeDroppedForRelayUrl(): boolean {
  try {
    const noted = storage()?.getItem(PENDING_INVITATION_DROPPED_KEY) ?? null;
    if (noted === null) return false;
    storage()?.removeItem(PENDING_INVITATION_DROPPED_KEY);
    return noted === RELAY_URL_REFUSED;
  } catch {
    return false;
  }
}

async function pendingInvitationOf(
  raw: string,
  now: Date,
): Promise<PendingInvitation | typeof RELAY_URL_REFUSED | undefined> {
  let stored: StoredRecord | typeof RELAY_URL_REFUSED | undefined;
  try {
    stored = storedRecordOf(parseBoundedJson(raw));
  } catch {
    return undefined;
  }
  if (stored === undefined || stored === RELAY_URL_REFUSED) return stored;
  let token;
  try {
    token = await decodeInvitation(stored.encoded);
  } catch (error) {
    return refusesRelayUrl(error) ? RELAY_URL_REFUSED : undefined;
  }
  const { expires } = token;
  if (expires === undefined || !invitationUsable(expires, now))
    return undefined;
  // The page runs an invitation over WebRTC or over SFTP, and only the second
  // has a sign-in to keep.
  const hostedSftp =
    stored.sftp === undefined
      ? undefined
      : hostedSftpOfKept(stored.sftp, token);
  if (
    hostedSftp === undefined &&
    (stored.sftp !== undefined || token.connectionEndpoint?.channel === "sftp")
  )
    return undefined;
  return {
    invitation: {
      encoded: stored.encoded,
      deepLink: stored.deepLink,
      sharedSecret: token.sharedSecret,
      expires,
      linkageTerms: token.linkageTerms,
      columns: stored.columns,
      ...(stored.metadata !== undefined ? { metadata: stored.metadata } : {}),
      ...(stored.standardization !== undefined
        ? { standardization: stored.standardization }
        : {}),
      ...(stored.includeOwnColumns !== undefined
        ? { includeOwnColumns: stored.includeOwnColumns }
        : {}),
      ...(stored.includeMatchingKey !== undefined
        ? { includeMatchingKey: stored.includeMatchingKey }
        : {}),
      ...(stored.allowedBlankColumns !== undefined
        ? { allowedBlankColumns: stored.allowedBlankColumns }
        : {}),
      ...(token.connectionEndpoint !== undefined
        ? { connectionEndpoint: token.connectionEndpoint }
        : {}),
      ...(stored.allowedRelays !== undefined
        ? { allowedRelays: stored.allowedRelays }
        : {}),
      ...(stored.ownRelay !== undefined ? { ownRelay: stored.ownRelay } : {}),
      ...(stored.defaultRelayOn === true ? { defaultRelayOn: true } : {}),
    },
    inviterName: stored.inviterName,
    fileName: stored.fileName,
    rowCount: stored.rowCount,
    ...(stored.csvDelimiter !== undefined
      ? { csvDelimiter: stored.csvDelimiter }
      : {}),
    ...(stored.signingFingerprint !== undefined
      ? { signingFingerprint: stored.signingFingerprint }
      : {}),
    ...(hostedSftp !== undefined ? { hostedSftp } : {}),
  };
}

/** Remove a kept invitation that has expired or no longer reads, leaving one
 * that can still be waited on. */
export async function prunePendingInvitation(now: Date): Promise<void> {
  await readPendingInvitation(now);
}

/** What the inviter's file step shows of a kept invitation. */
export type PendingInvitationOffer =
  | { kind: "offer"; pending: PendingInvitation }
  /** Another tab of this browser keeps or offers the same invitation. */
  | { kind: "open-elsewhere" }
  /** The kept invitation was removed because a relay url it lists is not
   * valid; offered once. */
  | { kind: "dropped-relay-url" };

/**
 * The kept invitation to offer for a resume, claimed for this tab, or the
 * note that another tab holds it, or that it was removed for a relay url;
 * undefined where none is kept.
 */
export async function offerPendingInvitation(
  now: Date,
): Promise<PendingInvitationOffer | undefined> {
  const pending = await readPendingInvitation(now);
  if (pending === undefined)
    return takeDroppedForRelayUrl() ? { kind: "dropped-relay-url" } : undefined;
  return (await claimPendingInvitation(pending.invitation.encoded))
    ? { kind: "offer", pending }
    : { kind: "open-elsewhere" };
}

/** The longest delay `setTimeout` holds; a longer one fires at once. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * Call `onExpired` once `expires` has passed, and return the function that
 * stops waiting. A wait longer than one timer holds is armed in steps, and
 * the expiry is checked again whenever the page is shown or focused, since a
 * hidden or suspended page's timers fire late.
 */
export function onInvitationExpiry(
  expires: string,
  onExpired: () => void,
): () => void {
  const at = Date.parse(expires);
  const pageDocument = (globalThis as { document?: Document }).document;
  const pageWindow = (globalThis as { window?: Window }).window;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let waiting = true;
  const stop = () => {
    waiting = false;
    clearTimeout(timer);
    pageDocument?.removeEventListener("visibilitychange", check);
    pageWindow?.removeEventListener("focus", check);
    pageWindow?.removeEventListener("pageshow", check);
  };
  function arm() {
    clearTimeout(timer);
    const remainingMs = Math.max(0, at - Date.now());
    timer = setTimeout(check, Math.min(remainingMs, MAX_TIMER_MS));
  }
  function check() {
    if (!waiting) return;
    if (invitationUsable(expires, new Date())) {
      arm();
      return;
    }
    stop();
    onExpired();
  }
  pageDocument?.addEventListener("visibilitychange", check);
  pageWindow?.addEventListener("focus", check);
  pageWindow?.addEventListener("pageshow", check);
  arm();
  return stop;
}

/** The names of the errors a read gives where the file's content is not a CSV
 * it can read. Compared by name: a parse in a worker rebuilds its error. */
const CSV_CONTENT_ERRORS: ReadonlySet<string> = new Set([
  "CsvLineByteCeilingError",
  "CsvRowParseError",
]);

/** What reading the file chosen again for a resume found. */
export type ResumeFileOutcome =
  | { kind: "resumed"; invitation: GeneratedInvitation }
  /** The file could not be loaded; `message` says why and what to do. */
  | { kind: "not-loaded"; message: string }
  /** The file was loaded and could not be read as a CSV. */
  | { kind: "unreadable" }
  /** The file's columns, in order, or its number of rows differ from the
   * file the invitation was created from. */
  | { kind: "mismatch" }
  /** The invitation has expired; the kept entry is removed. */
  | { kind: "expired" };

/**
 * Read the file the operator chose again, by the delimiter the invitation's
 * file was read by, and resume the kept invitation on its rows only where it
 * has the same columns in the same order and the same number of rows: the
 * invitation's terms and this party's settings name those columns. An
 * invitation that has expired, checked before and after the read, is refused
 * and the kept entry removed.
 */
export async function resumeFromChosenFile(
  pending: PendingInvitation,
  file: Parameters<typeof loadCSVFileOffMainThread>[0],
): Promise<ResumeFileOutcome> {
  if (expiredAndRemoved(pending)) return { kind: "expired" };
  let result;
  try {
    result = await loadCSVFileOffMainThread(file, {
      ...(pending.csvDelimiter !== undefined
        ? { delimiter: pending.csvDelimiter }
        : {}),
    });
  } catch (error) {
    whenDiagnostic(() => log.warn("resume file read failed:", error));
    if (error instanceof Error && CSV_CONTENT_ERRORS.has(error.name))
      return { kind: "unreadable" };
    return {
      kind: "not-loaded",
      message: fileReadFailureMessage(
        error,
        "Choose it again, or discard the invitation and create a new one.",
      ),
    };
  }
  // A single-column file reports UndetectableDelimiter, and the invitation's
  // own read accepted it; any other code is a fault.
  if (result.errors.some((error) => error.code !== "UndetectableDelimiter"))
    return { kind: "unreadable" };
  const columns = result.meta.fields ?? [];
  const expected = pending.invitation.columns;
  if (
    columns.length !== expected.length ||
    columns.some((column, index) => column !== expected[index]) ||
    result.data.length !== pending.rowCount
  )
    return { kind: "mismatch" };
  if (expiredAndRemoved(pending)) return { kind: "expired" };
  return {
    kind: "resumed",
    invitation: { ...pending.invitation, rawRows: result.data },
  };
}

function expiredAndRemoved(pending: PendingInvitation): boolean {
  if (invitationUsable(pending.invitation.expires, new Date())) return false;
  clearPendingInvitation();
  return true;
}

/**
 * Keep the live browser run's invitation for a resume while it can still be
 * waited on: written when the invitation is set, removed when the run
 * completes, when it fails in a way the same invitation cannot retry, when
 * the invitation expires, and when the screen drops the invitation. Leaving
 * the screen keeps it, so coming back offers the resume.
 */
export function usePendingInvitationRecord({
  invitation,
  context,
  outputs,
  failure,
}: {
  /** The invitation to keep, or undefined where nothing is kept: no
   * invitation, or a run this record does not cover. */
  invitation: GeneratedInvitation | undefined;
  context: PendingInvitationContext;
  outputs: RunOutputs | undefined;
  failure: RunFailure | undefined;
}): void {
  const contextRef = useRef(context);
  contextRef.current = context;
  const kept = useRef<GeneratedInvitation | undefined>(undefined);
  useEffect(() => {
    if (invitation === undefined) {
      if (kept.current !== undefined) clearPendingInvitation();
      kept.current = undefined;
      return;
    }
    kept.current = invitation;
    writePendingInvitation(invitation, contextRef.current);
    return onInvitationExpiry(invitation.expires, clearPendingInvitation);
  }, [invitation]);
  const finished =
    invitation !== undefined &&
    (outputs !== undefined ||
      (failure !== undefined &&
        (failure.retry !== "offered" ||
          !invitationUsable(invitation.expires, new Date()))));
  useEffect(() => {
    if (finished) clearPendingInvitation();
  }, [finished]);
}

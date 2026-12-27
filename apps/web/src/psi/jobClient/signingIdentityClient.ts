import { FINGERPRINT_REGEX } from "@alcove/core/config/signing";
import { MAX_TEXT_LENGTH } from "@alcove/linkage-terms/linkageTermsSchema";

import {
  MAX_CLI_MESSAGE_RESPONSE_BYTES,
  MAX_JOB_STATUS_RESPONSE_BYTES,
  isRecord,
  readJsonOrNull,
} from "./jobApiBody";

import type {
  JobSharedFolders,
  JobSigningIdentityLocation,
} from "@alcove/console-job-api/intentSchemas";

/**
 * The browser-side client for the console's signing-identity surface
 * (`/api/jobs/signing/fingerprint` and `/api/jobs/signing/shared`). Each call
 * is one same-origin fetch to a `gateJobRoute`-protected endpoint; off the
 * console it answers 404, so a hosted build never reaches it.
 *
 * The response is validated defensively -- the console is trusted, but a
 * malformed body degrades to an accurate error state rather than filling a
 * shareable fingerprint with a bad value.
 */

/**
 * The outcome of a create-or-reuse fingerprint request:
 * - `ok`: the identity exists and its fingerprint was read (re-checked
 *   client-side, defense in depth over the server check). `created` says whether
 *   this call minted it, so the card can distinguish "here is your fingerprint"
 *   from "your signing identity was just created". The file name is the mount's,
 *   for copy that tells the operator what to look for, absent for the file
 *   `alcove.yaml` names, whose location states it.
 *   `identityFolder` is the path of the folder the key is in, which the console
 *   states where that can be outside the working folder.
 *   `boundIdentity` is the party name the identity is bound to, which a reused
 *   identity holds from when it was created rather than from this request's
 *   label: it is what the console compares with the run's agreed terms.
 * - `refused`: the console's own `signing fingerprint` run refused the
 *   request (the CLI's exit 64). A read of a key at a location has the CLI's
 *   reason in `cliMessage`, null where it gave none. At the default place none
 *   of the causes, all in the operator's mounted folder, is distinguishable
 *   from the console (`SigningFingerprintResult` states which and why), so
 *   `cliMessage` is absent and the copy points at that folder.
 * - `sharedFolder`: the identity was not created, because the new key would
 *   be in a folder this exchange shares. Distinct from
 *   `refused` because the operator's answer is to give the key a folder of its
 *   own, not to go looking at the folder's contents.
 * - `openExchange`: the same, for a folder shared by another exchange, the one
 *   open on this console. The operator's answer is to close that exchange.
 * - `absent`: no identity is at the location the request names. The console
 *   reads a location and never creates there, so this is an answer rather than
 *   a failure: the remedy is to create the identity with `alcove signing
 *   fingerprint` at that path, or to put or pick the file that holds one.
 * - `invalid`: a `400` -- the label was malformed; `message` is the server's
 *   field-path-only reason, safe to show.
 * - `busy`: a `409` -- a request is already running; the operator can retry.
 * - `timeout`: the console's own budget was exceeded.
 * - `disabled`: a `404` -- the job API is off (a hosted build).
 * - `error`: another non-2xx, a network fault, or a malformed body.
 */
export type SigningFingerprintOutcome =
  | {
      kind: "ok";
      fingerprint: string;
      created: boolean;
      identityFileName?: string;
      identityFolder?: string;
      boundIdentity: string;
    }
  | { kind: "refused"; cliMessage?: string | null }
  | { kind: "sharedFolder" }
  | { kind: "openExchange" }
  | { kind: "absent" }
  | { kind: "invalid"; message: string }
  | { kind: "busy" }
  | { kind: "timeout" }
  | { kind: "disabled" }
  | { kind: "error" };

/** Read the fingerprint body defensively: re-check the digest against the
 * canonical regex client-side, require a file name to be a non-empty single
 * segment -- it is rendered as a name the operator goes looking for, so a
 * separator-bearing value is a malformed body rather than something to show --
 * and require the bound party name, no longer than a terms document admits. */
function fingerprintOutcomeOf(body: unknown): SigningFingerprintOutcome {
  if (!isRecord(body)) return { kind: "error" };
  const { status } = body;
  if (status === "refused") {
    const { cliMessage } = body;
    return typeof cliMessage === "string" || cliMessage === null
      ? { kind: "refused", cliMessage }
      : { kind: "refused" };
  }
  if (status === "sharedFolder") return { kind: "sharedFolder" };
  if (status === "openExchange") return { kind: "openExchange" };
  if (status === "absent") return { kind: "absent" };
  if (status === "timeout") return { kind: "timeout" };
  if (status !== "ok") return { kind: "error" };
  const {
    fingerprint,
    created,
    identityFileName,
    identityFolder,
    boundIdentity,
  } = body;
  if (typeof fingerprint !== "string" || !FINGERPRINT_REGEX.test(fingerprint))
    return { kind: "error" };
  if (typeof created !== "boolean") return { kind: "error" };
  if (identityFileName !== undefined && !isPlainFileName(identityFileName))
    return { kind: "error" };
  if (
    identityFolder !== undefined &&
    (typeof identityFolder !== "string" || identityFolder.length === 0)
  )
    return { kind: "error" };
  if (!isBoundIdentity(boundIdentity)) return { kind: "error" };
  return {
    kind: "ok",
    fingerprint,
    created,
    ...(identityFileName !== undefined ? { identityFileName } : {}),
    ...(identityFolder !== undefined ? { identityFolder } : {}),
    boundIdentity,
  };
}

/**
 * Whether a value is a party name a certificate can be bound to: a non-empty
 * string within the length a terms document's `identity` admits. A longer one is
 * a malformed body rather than a name to compare, since the divergence it would
 * report cannot be reconciled by naming it in the terms. The card escapes what
 * passes here; this is the bound, not the escape.
 */
function isBoundIdentity(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_TEXT_LENGTH
  );
}

/** Whether a value is a bare file name: a non-empty single segment containing no
 * separator and no `..`, so what is rendered names a file in one directory rather
 * than describing a location. */
export function isPlainFileName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 255 &&
    !value.includes("/") &&
    !value.includes("\\") &&
    value !== "." &&
    value !== ".."
  );
}

/** Read the field-path-only message off a `400` body, or a fixed fallback. The
 * message is generated from field paths and fixed reasons (never a value), so it
 * is safe to display. */
function validationMessage(body: unknown): string {
  if (isRecord(body) && typeof body.error === "string" && body.error.length > 0)
    return body.error;
  return "Your identity could not be read. Check it and try again.";
}

/**
 * Create-or-reuse this party's signing identity on the console and read its
 * fingerprint, through `POST /api/jobs/signing/fingerprint`. Sends the
 * operator's identity label and, where the key is not the default one, its
 * location: the segments they picked, which the server resolves against its own
 * secrets mount, or the file the opened `alcove.yaml` names, which the server
 * takes from that file itself.
 *
 * A location is READ. Nothing there answers `absent` rather than minting a key
 * in a directory the operator keeps their own way.
 *
 * There is no regenerate call, here or on the server: re-keying invalidates every
 * fingerprint a partner has pinned, so it stays a command-line action.
 */
export async function resolveSigningFingerprint(
  identity: string,
  options: {
    /** Where the identity is; omitted for the console default. */
    identityLocation?: JobSigningIdentityLocation;
    /** For a shared-folder exchange, whose folders it shares. */
    sharedFolders?: JobSharedFolders;
  } = {},
  fetchImpl: typeof fetch = fetch,
): Promise<SigningFingerprintOutcome> {
  const { identityLocation, sharedFolders } = options;
  return postFingerprintRequest(
    {
      identity,
      ...(identityLocation !== undefined ? { identityLocation } : {}),
      ...(sharedFolders !== undefined ? { sharedFolders } : {}),
    },
    fetchImpl,
  );
}

/** The signing key already at the console's default location. */
export interface HeldConsoleSigningKey {
  fingerprint: string;
  /** The party name the key is bound to. */
  boundIdentity: string;
}

/** Read that key through `GET /api/jobs/signing/fingerprint`, which makes none.
 * Undefined where there is none, or none could be read. */
export async function fetchHeldSigningKey(
  fetchImpl: typeof fetch = fetch,
): Promise<HeldConsoleSigningKey | undefined> {
  let response: Response;
  try {
    response = await fetchImpl("/api/jobs/signing/fingerprint");
  } catch {
    return undefined;
  }
  if (!response.ok) return undefined;
  const body = await readJsonOrNull(response, MAX_JOB_STATUS_RESPONSE_BYTES);
  if (!isRecord(body) || body.status !== "ok") return undefined;
  const { fingerprint, boundIdentity } = body;
  return typeof fingerprint === "string" &&
    FINGERPRINT_REGEX.test(fingerprint) &&
    isBoundIdentity(boundIdentity)
    ? { fingerprint, boundIdentity }
    : undefined;
}

/** A signing key of this party as `POST /api/jobs/signing/shared` names it: the
 * working folder's, the signing folder's, the one `alcove.yaml` names, or the
 * one picked in the secrets folder. */
export interface SharedSigningKey {
  place: "workingFolder" | "signingFolder" | "configuration" | "picked";
}

/** Which signing keys a shared-folder exchange shares with the partner, or
 * `unanswered` where the console did not say. */
export type SharedSigningKeysAnswer =
  | { kind: "answered"; sharedKeys: Array<SharedSigningKey> }
  | { kind: "unanswered" };

const isSharedSigningKey = (value: unknown): value is SharedSigningKey =>
  isRecord(value) &&
  (value.place === "workingFolder" ||
    value.place === "signingFolder" ||
    value.place === "configuration" ||
    value.place === "picked");

/** How long the console has to say which signing keys are shared before it
 * counts as no answer. An arbitrary working value. */
export const SHARED_SIGNING_KEYS_TIMEOUT_MS = 30_000;

/** Ask the console which signing keys an exchange over `sharedFolders`, signing
 * with the key at `identityLocation`, shares with the partner. It changes
 * nothing there, and is `unanswered` where the whole answer has not arrived
 * within {@link SHARED_SIGNING_KEYS_TIMEOUT_MS}. */
export async function fetchSharedSigningKeys(
  sharedFolders: JobSharedFolders,
  identityLocation: JobSigningIdentityLocation | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<SharedSigningKeysAnswer> {
  try {
    const response = await fetchImpl("/api/jobs/signing/shared", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sharedFolders,
        ...(identityLocation !== undefined ? { identityLocation } : {}),
      }),
      signal: AbortSignal.timeout(SHARED_SIGNING_KEYS_TIMEOUT_MS),
    });
    if (!response.ok) return { kind: "unanswered" };
    const body = await readJsonOrNull(response, MAX_JOB_STATUS_RESPONSE_BYTES);
    return isRecord(body) &&
      Array.isArray(body.sharedKeys) &&
      body.sharedKeys.every(isSharedSigningKey)
      ? {
          kind: "answered",
          sharedKeys: body.sharedKeys.map(({ place }) => ({ place })),
        }
      : { kind: "unanswered" };
  } catch {
    return { kind: "unanswered" };
  }
}

/** Post a fingerprint request body and read its outcome. */
async function postFingerprintRequest(
  body: Record<string, unknown>,
  fetchImpl: typeof fetch,
): Promise<SigningFingerprintOutcome> {
  let response: Response;
  try {
    response = await fetchImpl("/api/jobs/signing/fingerprint", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    return { kind: "error" };
  }
  if (response.status === 404) return { kind: "disabled" };
  if (response.status === 409) return { kind: "busy" };
  if (response.status === 400)
    return {
      kind: "invalid",
      message: validationMessage(
        await readJsonOrNull(response, MAX_JOB_STATUS_RESPONSE_BYTES),
      ),
    };
  if (!response.ok) return { kind: "error" };
  return fingerprintOutcomeOf(
    await readJsonOrNull(response, MAX_CLI_MESSAGE_RESPONSE_BYTES),
  );
}

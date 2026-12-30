import {
  ACCEPTANCE_CHOICES_REFUSED_REASON,
  ACCEPTANCE_REFUSED_REASON,
  INVITATION_REFUSED_REASON,
  KEPT_CONFIGURATION_REFUSED_REASON,
  WORKING_FOLDER_EXCHANGE_FILE_NAMES,
} from "@alcove/console-job-api/consoleInvitation";
import { isJobCreateRefusalReason } from "@alcove/console-job-api/jobCreateRefusal";

import {
  MAX_INVITATION_MINT_RESPONSE_BYTES,
  isRecord,
  readJsonOrNull,
} from "./jobApiBody";

import type {
  MintedConsoleInvitation,
  WorkingFolderExchangeFileName,
} from "@alcove/console-job-api/consoleInvitation";
import type { JobCreateRefusalReason } from "@alcove/console-job-api/jobCreateRefusal";
import type { JobInvitationRequest } from "@alcove/console-job-api/intentSchemas";

/**
 * Why the console minted no invitation:
 * - `cli-refused`: `alcove invite` exited non-zero; `cliMessage` is its
 *   labelled stderr link, raw apart from control characters, which the one
 *   sink showing it escapes, or null where it wrote nothing.
 * - `kept-file-refused`: the console could not read the `alcove.yaml` already
 *   in the working folder; `detail` is why, raw, which the one sink showing it
 *   escapes.
 * - `settings-refused`: the library refused the `alcove.yaml` composed from the
 *   request's settings, and why, raw, for the one sink that escapes it.
 * - `console-state`: a refusal token about the console's own state, as a
 *   job create names it.
 * - `busy`: an exchange holds the console, another invitation is being
 *   created, or a settings save, a terms apply or a terms update is using
 *   `alcove.yaml`.
 * - `failed`: any other answer, or none.
 *
 * `filesLeft` names the exchange files the console could not remove after a
 * refused or failed mint; empty where it removed them, or did not say.
 * `filesKept` names those already in the working folder before a refused
 * mint ran, which the console left as they are.
 */
export type ConsoleInvitationRefusal =
  | {
      kind: "cli-refused";
      cliMessage: string | null;
      filesLeft: ReadonlyArray<WorkingFolderExchangeFileName>;
      filesKept: ReadonlyArray<WorkingFolderExchangeFileName>;
    }
  | { kind: "kept-file-refused"; detail: string }
  | { kind: "settings-refused"; detail: string }
  | { kind: "console-state"; reason: JobCreateRefusalReason }
  | { kind: "busy" }
  | {
      kind: "failed";
      filesLeft: ReadonlyArray<WorkingFolderExchangeFileName>;
    };

/** Thrown by {@link mintConsoleInvitation} for an answer other than a mint. */
export class ConsoleInvitationMintError extends Error {
  constructor(readonly refusal: ConsoleInvitationRefusal) {
    super(`the console created no invitation (${refusal.kind})`);
    this.name = "ConsoleInvitationMintError";
  }
}

const FAILED: ConsoleInvitationRefusal = { kind: "failed", filesLeft: [] };

/** The exchange file names `value` lists, in their own order and once each;
 * anything else in it is dropped. */
export function exchangeFilesOf(
  value: unknown,
): ReadonlyArray<WorkingFolderExchangeFileName> {
  if (!Array.isArray(value)) return [];
  const listed: ReadonlyArray<unknown> = value;
  return WORKING_FOLDER_EXCHANGE_FILE_NAMES.filter((name) =>
    listed.includes(name),
  );
}

/** The files a created job's `201` body names as kept from before
 * `alcove accept` ran; empty where it names none. */
export function createdJobFilesKeptOf(
  body: unknown,
): ReadonlyArray<WorkingFolderExchangeFileName> {
  return isRecord(body) ? exchangeFilesOf(body.filesKept) : [];
}

/** A refused acceptance's CLI message and the files kept from before it, read
 * off a create's `400` body, or undefined where the body is not one. */
export function acceptanceRefusalOf(body: unknown):
  | {
      cliMessage: string | null;
      filesKept: ReadonlyArray<WorkingFolderExchangeFileName>;
    }
  | undefined {
  if (
    !isRecord(body) ||
    body.reason !== ACCEPTANCE_REFUSED_REASON ||
    (typeof body.cliMessage !== "string" && body.cliMessage !== null)
  )
    return undefined;
  return {
    cliMessage: body.cliMessage,
    filesKept: exchangeFilesOf(body.filesKept),
  };
}

/** Why the choices of an accepted invitation could not be saved, raw, read off
 * a create's `400` body, or undefined where the body is not that refusal. */
export function acceptanceChoicesRefusalOf(body: unknown): string | undefined {
  return isRecord(body) &&
    body.reason === ACCEPTANCE_CHOICES_REFUSED_REASON &&
    typeof body.detail === "string"
    ? body.detail
    : undefined;
}

function refusalOf(status: number, body: unknown): ConsoleInvitationRefusal {
  if (status === 409) return { kind: "busy" };
  if (!isRecord(body)) return FAILED;
  if (
    status === 400 &&
    body.reason === INVITATION_REFUSED_REASON &&
    (typeof body.cliMessage === "string" || body.cliMessage === null)
  )
    return {
      kind: "cli-refused",
      cliMessage: body.cliMessage,
      filesLeft: exchangeFilesOf(body.filesLeft),
      filesKept: exchangeFilesOf(body.filesKept),
    };
  if (
    status === 400 &&
    body.reason === KEPT_CONFIGURATION_REFUSED_REASON &&
    typeof body.detail === "string"
  )
    return { kind: "kept-file-refused", detail: body.detail };
  if (
    (status === 400 || status === 500) &&
    isJobCreateRefusalReason(body.reason)
  )
    return { kind: "console-state", reason: body.reason };
  if (status === 400 && typeof body.error === "string" && body.error !== "")
    return { kind: "settings-refused", detail: body.error };
  if (status === 500)
    return { kind: "failed", filesLeft: exchangeFilesOf(body.filesLeft) };
  return FAILED;
}

/**
 * `POST /api/jobs/invitation`: have the console's `alcove invite` mint an
 * invitation over the settings `request` states.
 *
 * @throws {ConsoleInvitationMintError} for any answer but a mint.
 */
export async function mintConsoleInvitation(
  request: JobInvitationRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<MintedConsoleInvitation> {
  let response: Response;
  try {
    response = await fetchImpl("/api/jobs/invitation", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
    });
  } catch {
    throw new ConsoleInvitationMintError(FAILED);
  }
  const body = await readJsonOrNull(
    response,
    MAX_INVITATION_MINT_RESPONSE_BYTES,
  );
  if (response.status !== 201)
    throw new ConsoleInvitationMintError(refusalOf(response.status, body));
  if (!isRecord(body) || typeof body.token !== "string")
    throw new ConsoleInvitationMintError(FAILED);
  return {
    token: body.token,
    filesKept: [...exchangeFilesOf(body.filesKept)],
    ...(typeof body.locklessRendezvous === "boolean"
      ? { locklessRendezvous: body.locklessRendezvous }
      : {}),
  };
}

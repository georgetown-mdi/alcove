import { INVITATION_REFUSED_REASON } from "@jobContract/consoleInvitation";
import { isJobCreateRefusalReason } from "@jobContract/jobCreateRefusal";

import {
  MAX_INVITATION_MINT_RESPONSE_BYTES,
  isRecord,
  readJsonOrNull,
} from "./jobApiBody";

import type { JobCreateRefusalReason } from "@jobContract/jobCreateRefusal";
import type { JobWebrtcInvitationRequest } from "@jobContract/intentSchemas";
import type { MintedConsoleInvitation } from "@jobContract/consoleInvitation";

/**
 * Why the console minted no invitation:
 * - `cli-refused`: `alcove invite` exited non-zero; `cliMessage` is its
 *   labelled stderr link, raw apart from control characters, which the one
 *   sink showing it escapes, or null where it wrote nothing.
 * - `console-state`: a refusal token about the console's own state, as a
 *   job create names it.
 * - `busy`: an exchange holds the console, or another invitation is being
 *   created.
 * - `failed`: any other answer, or none.
 */
export type ConsoleInvitationRefusal =
  | { kind: "cli-refused"; cliMessage: string | null }
  | { kind: "console-state"; reason: JobCreateRefusalReason }
  | { kind: "busy" }
  | { kind: "failed" };

/** Thrown by {@link mintConsoleInvitation} for an answer other than a mint. */
export class ConsoleInvitationMintError extends Error {
  constructor(readonly refusal: ConsoleInvitationRefusal) {
    super(`the console created no invitation (${refusal.kind})`);
    this.name = "ConsoleInvitationMintError";
  }
}

function refusalOf(status: number, body: unknown): ConsoleInvitationRefusal {
  if (status === 409) return { kind: "busy" };
  if (!isRecord(body)) return { kind: "failed" };
  if (
    status === 400 &&
    body.reason === INVITATION_REFUSED_REASON &&
    (typeof body.cliMessage === "string" || body.cliMessage === null)
  )
    return { kind: "cli-refused", cliMessage: body.cliMessage };
  if (
    (status === 400 || status === 500) &&
    isJobCreateRefusalReason(body.reason)
  )
    return { kind: "console-state", reason: body.reason };
  return { kind: "failed" };
}

/**
 * `POST /api/jobs/invitation`: have the console's `alcove invite` mint a
 * webrtc invitation over the settings `request` states.
 *
 * @throws {ConsoleInvitationMintError} for any answer but a mint.
 */
export async function mintConsoleInvitation(
  request: JobWebrtcInvitationRequest,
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
    throw new ConsoleInvitationMintError({ kind: "failed" });
  }
  const body = await readJsonOrNull(
    response,
    MAX_INVITATION_MINT_RESPONSE_BYTES,
  );
  if (response.status !== 201)
    throw new ConsoleInvitationMintError(refusalOf(response.status, body));
  if (
    !isRecord(body) ||
    typeof body.invitation !== "string" ||
    typeof body.token !== "string"
  )
    throw new ConsoleInvitationMintError({ kind: "failed" });
  return { invitation: body.invitation, token: body.token };
}

/**
 * The `alcove accept --review-only` child that reviews an invitation the
 * operator pasted on the start page or chose there as a file. The text
 * reaches the CLI as an `@path` file, so the CLI reads, decodes and checks
 * it; the console answers from the line it prints and its exit code, reads
 * nothing of the text itself, and writes nothing but that file, which it
 * removes once the child exits.
 * Contract: docs/spec/SERVER_JOB_SUBPROCESS.md, "Invitation review
 * invocation".
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  INVITATION_REFUSAL_REASONS,
  INVITATION_REVIEW_OUTPUT_VERSION,
} from "@alcove/cli-contract";
import { parseBoundedJson } from "@alcove/core";

import { MAX_INVITATION_REVIEW_LINE_BYTES } from "@jobContract/invitationFile";

import { runCapturedCliChild } from "./capturedCliChild";

import type {
  InvitationRefusalReason,
  ReviewedInvitation,
} from "@alcove/cli-contract";
import type {
  InvitationTextStatus,
  JobInvitationReviewResponse,
} from "@jobContract/invitationFile";
import type { PartnerOriginText } from "@alcove/core";

import type { CapturedChildStop } from "./capturedCliChild";

/** The child's budget: a local read and decode, as a pasted terms update's
 * preview. */
const REVIEW_SIGTERM_MS = 15_000;

const REVIEW_SIGKILL_GRACE_MS = 5_000;

/** The stderr kept for a refusal, whose reason the CLI writes last. */
const REVIEW_STDERR_TAIL_CAP = 8192;

/** The name of the file the text is written to, in a directory of its own. */
const REVIEWED_FILE_NAME = "invitation";

/**
 * How the child ended: `review` when it exited 0 having printed a review,
 * with the reviewed `invitation` its line states and whether it was read
 * from a demo-site link; `refused` when it exited
 * non-zero having printed a refusal, with its `reason` and what it last
 * wrote on stderr; `timeout` when the watchdog killed it; `failed` when the
 * text could not be written for it, it could not be spawned, a signal ended
 * it, or it printed no line this reader takes or one its exit code
 * contradicts.
 */
export type InvitationReviewChildResult =
  | { kind: "review"; invitation: ReviewedInvitation; demoSiteLink: boolean }
  | {
      kind: "refused";
      reason: InvitationRefusalReason;
      stderrTail: PartnerOriginText | null;
    }
  | { kind: "timeout" }
  | { kind: "failed" };

/**
 * The child's argv: a fixed template whose every element is a server
 * constant or the server-chosen path the text was written to. No request
 * value reaches it, and the text is read from its file, never from the
 * command line. The log level keeps stderr to warnings and the refusal.
 */
function invitationReviewArgv(args: {
  binaryPath: string;
  invitationPath: string;
}): Array<string> {
  return [
    args.binaryPath,
    "accept",
    "--log-level=warn",
    "--review-only",
    `@${args.invitationPath}`,
  ];
}

const REFUSAL_REASONS: ReadonlyArray<unknown> = INVITATION_REFUSAL_REASONS;

/**
 * The status, and the reviewed invitation or the refusal reason, of the line
 * a review child printed, or undefined unless stdout is one line holding an
 * invitation review line of the version this reader takes. The reviewed
 * invitation is checked to be an object and passed on as the CLI printed it;
 * the accept page reads its members.
 */
function reviewLineOf(
  stdout: string,
):
  | { status: "review"; invitation: ReviewedInvitation; demoSiteLink: boolean }
  | { status: "refused"; reason: InvitationRefusalReason }
  | undefined {
  const line = stdout.endsWith("\n") ? stdout.slice(0, -1) : stdout;
  if (line.length === 0 || line.includes("\n")) return undefined;
  let parsed: unknown;
  try {
    parsed = parseBoundedJson(line);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    return undefined;
  const { version, status, reason, invitation, demoSiteLink } =
    parsed as Record<string, unknown>;
  if (version !== INVITATION_REVIEW_OUTPUT_VERSION) return undefined;
  if (status === "review")
    return typeof invitation === "object" &&
      invitation !== null &&
      !Array.isArray(invitation) &&
      typeof demoSiteLink === "boolean"
      ? { status, invitation: invitation as ReviewedInvitation, demoSiteLink }
      : undefined;
  if (status === "refused" && REFUSAL_REASONS.includes(reason))
    return { status, reason: reason as InvitationRefusalReason };
  return undefined;
}

/**
 * Write `text` to an owner-only file in a new directory under `tempRoot`
 * (the system temporary directory by default), run `alcove accept
 * --review-only` on it through the shared captured-child boundary, and
 * remove the directory once the child has exited, however it ended.
 */
export async function runInvitationReview(args: {
  binaryPath: string;
  invitationText: string;
  tempRoot?: string;
  childEnv?: NodeJS.ProcessEnv;
  stop?: CapturedChildStop;
}): Promise<InvitationReviewChildResult> {
  let reviewDir: string;
  try {
    reviewDir = fs.mkdtempSync(
      path.join(args.tempRoot ?? os.tmpdir(), "alcove-review-"),
    );
  } catch {
    return { kind: "failed" };
  }
  try {
    const invitationPath = path.join(reviewDir, REVIEWED_FILE_NAME);
    fs.writeFileSync(invitationPath, args.invitationText, {
      flag: "wx",
      mode: 0o600,
    });
    const outcome = await runCapturedCliChild({
      argv: invitationReviewArgv({
        binaryPath: args.binaryPath,
        invitationPath,
      }),
      cwd: reviewDir,
      ...(args.childEnv !== undefined ? { childEnv: args.childEnv } : {}),
      stdoutCap: MAX_INVITATION_REVIEW_LINE_BYTES,
      sigtermMs: REVIEW_SIGTERM_MS,
      sigkillGraceMs: REVIEW_SIGKILL_GRACE_MS,
      stderrTailCap: REVIEW_STDERR_TAIL_CAP,
      ...(args.stop !== undefined ? { stop: args.stop } : {}),
    });
    if (outcome.kind === "timedOut") return { kind: "timeout" };
    if (
      outcome.kind !== "exited" ||
      outcome.code === null ||
      outcome.stdout === undefined
    )
      return { kind: "failed" };
    const line = reviewLineOf(outcome.stdout);
    if (line?.status === "review" && outcome.code === 0)
      return {
        kind: "review",
        invitation: line.invitation,
        demoSiteLink: line.demoSiteLink,
      };
    if (line?.status === "refused" && outcome.code !== 0)
      return {
        kind: "refused",
        reason: line.reason,
        stderrTail: outcome.stderrTail ?? null,
      };
    return { kind: "failed" };
  } catch {
    return { kind: "failed" };
  } finally {
    fs.rmSync(reviewDir, { recursive: true, force: true });
  }
}

/**
 * How the start page words each refusal of the CLI's: as an
 * {@link InvitationTextStatus} where the CLI found no invitation in the text,
 * `refused` for an invitation the CLI read and refused, shown with the CLI's
 * message, and `failed` for a file the CLI could not read, which the console
 * wrote itself.
 */
const REFUSAL_ANSWER = {
  unreadable: "failed",
  empty: "not-invitation",
  noLink: "not-invitation",
  differentLinks: "different-links",
  cutOffLink: "cut-off-link",
  tooLong: "too-long",
  tooShort: "damaged-code",
  notBase64Url: "damaged-code",
  checksumMismatch: "damaged-code",
  notJson: "unreadable-code",
  schema: "refused",
  expired: "refused",
  terms: "refused",
  brokerLocation: "refused",
} as const satisfies Record<
  InvitationRefusalReason,
  InvitationTextStatus | "refused" | "failed"
>;

/**
 * What the start page is answered, given how its review child ended: the
 * CLI decides whether the text holds an invitation it takes and why not,
 * and what the review states. A reviewed text is given to `hold`, which
 * answers the reference the console holds it under. `refused` keeps the
 * CLI's stderr tail for the caller to word.
 */
export function invitationReviewAnswer(
  result: InvitationReviewChildResult,
  hold: (reviewed: {
    review: ReviewedInvitation;
    demoSiteLink: boolean;
  }) => string,
): InvitationReviewAnswer {
  switch (result.kind) {
    case "review":
      return {
        kind: "answer",
        answer: {
          status: "read",
          invitationReference: hold({
            review: result.invitation,
            demoSiteLink: result.demoSiteLink,
          }),
          demoSiteLink: result.demoSiteLink,
          review: result.invitation,
        },
      };
    case "refused": {
      const answer = REFUSAL_ANSWER[result.reason];
      if (answer === "refused") return result;
      if (answer === "failed") return { kind: "failed" };
      return { kind: "answer", answer: { status: answer } };
    }
    default:
      return result;
  }
}

/**
 * {@link invitationReviewAnswer}'s result: the `answer` the start page is
 * given, or how the child ended where the caller words it, a refusal with
 * the CLI's stderr tail among them.
 */
export type InvitationReviewAnswer =
  | {
      kind: "answer";
      answer: Exclude<JobInvitationReviewResponse, { status: "refused" }>;
    }
  | Extract<
      InvitationReviewChildResult,
      { kind: "refused" | "timeout" | "failed" }
    >;

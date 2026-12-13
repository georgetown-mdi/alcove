/**
 * The `alcove accept --review-only` child that reviews an invitation the
 * operator pasted on the start page or chose there as a file. The text
 * reaches the CLI as an `@path` file, so the CLI reads, decodes and checks
 * it; the console answers from the line it prints and its exit code, and
 * writes nothing but that file, which it removes once the child exits.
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
import { parseBoundedJson, readInvitationText } from "@alcove/core";

import { MAX_INVITATION_REVIEW_LINE_BYTES } from "@jobContract/invitationFile";
import { isDemoSiteLinkOrigin } from "@psi/demoSiteLink";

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
 * with the reviewed `invitation` its line states; `refused` when it exited
 * non-zero having printed a refusal, with its `reason` and what it last
 * wrote on stderr; `timeout` when the watchdog killed it; `failed` when the
 * text could not be written for it, it could not be spawned, a signal ended
 * it, or it printed no line this reader takes or one its exit code
 * contradicts.
 */
export type InvitationReviewChildResult =
  | { kind: "review"; invitation: ReviewedInvitation }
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
  | { status: "review"; invitation: ReviewedInvitation }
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
  const { version, status, reason, invitation } = parsed as Record<
    string,
    unknown
  >;
  if (version !== INVITATION_REVIEW_OUTPUT_VERSION) return undefined;
  if (status === "review")
    return typeof invitation === "object" &&
      invitation !== null &&
      !Array.isArray(invitation)
      ? { status, invitation: invitation as ReviewedInvitation }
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
      return { kind: "review", invitation: line.invitation };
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
 * {@link InvitationTextStatus} where the CLI found no invitation in the text;
 * `transcription` for an invitation cut or changed in transit, which is
 * `cut-off-link` where it was read from a link and `damaged-code`
 * otherwise; `refused` for an invitation the CLI read and refused, shown
 * with the CLI's message; and `blank` for a file the CLI could not read. The
 * console wrote that file itself, and the CLI refuses a blank `@path` file
 * as unreadable, so a blank text is `not-invitation` and any other `failed`.
 */
const REFUSAL_ANSWER = {
  unreadable: "blank",
  empty: "not-invitation",
  noLink: "not-invitation",
  differentLinks: "different-links",
  tooLong: "too-long",
  tooShort: "transcription",
  notBase64Url: "transcription",
  checksumMismatch: "transcription",
  notJson: "unreadable-code",
  schema: "refused",
  expired: "refused",
  terms: "refused",
  brokerLocation: "refused",
} as const satisfies Record<
  InvitationRefusalReason,
  InvitationTextStatus | "transcription" | "refused" | "blank"
>;

/**
 * What the start page is answered for `text`, given how its review child
 * ended: the CLI decides whether the text holds an invitation it takes and
 * why not, and the review the accept page shows. Core's
 * `readInvitationText`, the reader the CLI runs on the same text, supplies
 * only what the CLI's line does not state: the token the browser opens,
 * whether it was read from a demo-site link, and whether a transcription
 * fault was in a link. `refused` keeps the CLI's stderr tail
 * for the caller to word; `failed` also where the reader and the CLI
 * disagree.
 */
export function invitationReviewAnswer(
  text: string,
  result: InvitationReviewChildResult,
): InvitationReviewAnswer {
  if (result.kind !== "review" && result.kind !== "refused") return result;
  const reading = readInvitationText(text.trim());
  if (result.kind === "review")
    return reading.kind === "invitation"
      ? {
          kind: "answer",
          answer: {
            status: "read",
            token: reading.invitation,
            demoSiteLink: isDemoSiteLinkOrigin(reading.linkOrigin),
            review: result.invitation,
          },
        }
      : { kind: "failed" };
  const answer = REFUSAL_ANSWER[result.reason];
  switch (answer) {
    case "refused":
      return result;
    case "blank":
      return text.trim() === ""
        ? { kind: "answer", answer: { status: "not-invitation" } }
        : { kind: "failed" };
    case "transcription": {
      const fromLink =
        reading.kind === "invitation"
          ? reading.linkOrigin !== undefined
          : reading.refusal === "cutOffLink";
      return {
        kind: "answer",
        answer: { status: fromLink ? "cut-off-link" : "damaged-code" },
      };
    }
    default:
      return { kind: "answer", answer: { status: answer } };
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

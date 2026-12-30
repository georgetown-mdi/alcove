import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import { INVITATION_REVIEW_OUTPUT_VERSION } from "@alcove/cli-contract";
import { MAX_RAW_INVITATION_LENGTH } from "@alcove/exchange-file/invitation";

import { runInvitationReview } from "@jobs/invitationReview";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

// The review child's stdout is cut off at 16 times the longest raw invitation,
// in UTF-16 code units; the stub below prints a valid review line of an exact
// length so a cap one unit too small or too large changes the answer.

const REVIEW_STDOUT_CAP = 16 * MAX_RAW_INVITATION_LENGTH;

const STUB_SOURCE = `
const total = Number(process.env.STUB_STDOUT_LENGTH);
const line = (padding) =>
  JSON.stringify({
    version: ${INVITATION_REVIEW_OUTPUT_VERSION},
    status: "review",
    demoSiteLink: false,
    invitation: { padding },
  });
const padding = "x".repeat(total - 1 - line("").length);
process.stdout.write(line(padding) + "\\n");
`;

const { scratchDir, cleanup: removeScratchDirs } = trackScratchDirs();

afterEach(removeScratchDirs);

function reviewWithStdoutLength(length: number) {
  const dir = scratchDir("invitation-review-cap");
  const binaryPath = path.join(dir, "stub.cjs");
  fs.writeFileSync(binaryPath, STUB_SOURCE);
  return runInvitationReview({
    binaryPath,
    invitationText: "alcove invitation text",
    tempRoot: dir,
    childEnv: { STUB_STDOUT_LENGTH: String(length) },
  });
}

describe("the invitation review child's stdout cap", () => {
  test("a line of exactly the cap in code units is read", async () => {
    const result = await reviewWithStdoutLength(REVIEW_STDOUT_CAP);
    expect(result.kind).toBe("review");
  });

  test("a line one code unit past the cap fails the review", async () => {
    const result = await reviewWithStdoutLength(REVIEW_STDOUT_CAP + 1);
    expect(result).toEqual({ kind: "failed" });
  });
});

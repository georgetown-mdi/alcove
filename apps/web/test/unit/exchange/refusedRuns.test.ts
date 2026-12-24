import { expect, test } from "vitest";

import { refusedRunsOf, refusedRunsWarning } from "@exchange/refusedRunsModel";
import { consoleAcceptReview } from "@exchange/consoleAcceptReview";

import { REVIEWED_TERMS } from "@alcove/testkit/reviewedInvitation";

import type { ReviewedRefusedRuns } from "@alcove/cli-contract";

function opened(refusedRuns?: ReviewedRefusedRuns) {
  const review = consoleAcceptReview(
    {
      kind: "held",
      invitationReference: "00000000-0000-4000-8000-000000000001",
      demoSiteLink: false,
      review: REVIEWED_TERMS,
      ...(refusedRuns !== undefined ? { refusedRuns } : {}),
    },
    new Date("2026-01-01T00:00:00.000Z"),
  );
  if (review.kind !== "ready") throw new Error("not opened");
  return review.invitation;
}

test("an invitation a run could take has no warning", () => {
  expect(refusedRunsOf(opened())).toBeUndefined();
});

test.each([
  "legal agreement expired on 2000-01-01",
  "neither you nor your partner expects output",
])("the page warns with the CLI's reason: %s", (reason) => {
  const refused = refusedRunsOf(opened({ reasons: [reason], settings: [] }));
  if (refused === undefined) throw new Error("no warning");
  expect(refusedRunsWarning(refused)).toEqual({
    invitation:
      `Every exchange under this invitation would be refused: ${reason}. ` +
      "You can still accept it, but ask your partner to correct this and " +
      "send a terms update or a new invitation.",
    settings: [],
  });
});

test("the page lists each setting of the kept file to change, both ways", () => {
  expect(
    refusedRunsWarning({
      reasons: [],
      settings: [
        {
          setting: "linkage_terms.output.expects_output",
          kept: "true",
          required: "false",
        },
      ],
    }),
  ).toEqual({
    invitation: undefined,
    settings: [
      [
        { code: "linkage_terms.output.expects_output" },
        ": from ",
        { code: "true" },
        " to ",
        { code: "false" },
      ],
    ],
  });
});

import { describe, expect, test } from "vitest";

import {
  INVITATION_PASTE_NOT_READ_TEXT,
  invitationRefusedByCliText,
} from "@exchange/invitationFile";
import { NO_DRIVABLE_ENDPOINT_REFUSAL } from "@psi/acceptInvitation";
import { consoleAcceptReview } from "@exchange/consoleAcceptReview";

import { REVIEWED_TERMS } from "../../utils/reviewedInvitationFixture";

import type { InvitationFileRead } from "@psi/jobClient/invitationFileClient";

// The console's accept page opens an invitation from what its CLI's review
// reported, and decodes nothing: each outcome of the review maps to the
// invitation the page opens or the refusal it shows.

const ENCODED = "encoded-invitation";

describe("consoleAcceptReview", () => {
  test("a valid invitation opens on the review's terms, the encoded invitation kept unread", () => {
    const outcome = consoleAcceptReview(ENCODED, {
      kind: "token",
      token: "the-servers-token",
      demoSiteLink: false,
      review: REVIEWED_TERMS,
    });
    expect(outcome).toEqual({
      kind: "ready",
      invitation: {
        source: "reviewed",
        terms: REVIEWED_TERMS,
        endpoint: REVIEWED_TERMS.connectionEndpoint,
        encoded: ENCODED,
      },
    });
    expect(JSON.stringify(outcome)).not.toContain("the-servers-token");
  });

  test("an invitation whose review names no endpoint is refused as the hosted page refuses it", () => {
    const { connectionEndpoint: _endpoint, ...noEndpoint } = REVIEWED_TERMS;
    expect(
      consoleAcceptReview(ENCODED, {
        kind: "token",
        token: ENCODED,
        demoSiteLink: false,
        review: noEndpoint,
      }),
    ).toEqual({
      kind: "refused",
      refusal: { kind: "console", message: NO_DRIVABLE_ENDPOINT_REFUSAL },
    });
  });

  test("an invitation the CLI refused shows the CLI's reason", () => {
    const cliMessage = "invalid invitation: this invitation has expired";
    const outcome = consoleAcceptReview(ENCODED, {
      kind: "refused",
      reason: "expired",
      cliMessage,
    });
    expect(outcome).toEqual({
      kind: "refused",
      refusal: {
        kind: "console",
        message: invitationRefusedByCliText(cliMessage),
      },
    });
    expect(JSON.stringify(outcome)).toContain("this invitation has expired.");
    expect(
      consoleAcceptReview(ENCODED, {
        kind: "refused",
        reason: "schema",
        cliMessage: null,
      }),
    ).toEqual({
      kind: "refused",
      refusal: { kind: "console", message: invitationRefusedByCliText(null) },
    });
  });

  test.each([
    "not-invitation",
    "cut-off-link",
    "different-links",
    "damaged-code",
    "unreadable-code",
    "too-long",
  ] as const)(
    "a text holding no invitation the CLI read (%s) shows what the start page says of a paste",
    (kind) => {
      expect(consoleAcceptReview(ENCODED, { kind })).toEqual({
        kind: "refused",
        refusal: {
          kind: "console",
          message: INVITATION_PASTE_NOT_READ_TEXT[kind],
        },
      });
    },
  );

  test.each<InvitationFileRead>([
    { kind: "error" },
    { kind: "file-unavailable" },
    { kind: "text", contents: ENCODED },
  ])("a review that did not complete says so", (read) => {
    expect(consoleAcceptReview(ENCODED, read)).toEqual({
      kind: "refused",
      refusal: {
        kind: "console",
        message: INVITATION_PASTE_NOT_READ_TEXT.error,
      },
    });
  });
});

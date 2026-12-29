import { describe, expect, test } from "vitest";

import {
  INVITATION_EXPIRED_REFUSAL,
  NO_DRIVABLE_ENDPOINT_REFUSAL,
} from "@psi/acceptInvitation";
import {
  INVITATION_NOT_HELD_TEXT,
  consoleAcceptPageReview,
  consoleAcceptReview,
} from "@console/consoleAcceptReview";
import {
  INVITATION_PASTE_NOT_READ_TEXT,
  heldInvitationFragment,
  invitationRefusedByCliText,
} from "@exchange/invitationFile";

import {
  REVIEWED_INVITATION,
  REVIEWED_TERMS,
} from "@alcove/testkit/reviewedInvitation";

import type {
  HeldInvitationLookup,
  InvitationFileRead,
} from "@psi/jobClient/invitationFileClient";

// The console's accept page opens an invitation from what its CLI's review
// reported, and decodes nothing: each outcome of the review maps to the
// invitation the page opens or the refusal it shows.

const REFERENCE = "00000000-0000-4000-8000-000000000001";

const HELD = {
  kind: "held",
  invitationReference: REFERENCE,
  demoSiteLink: false,
  review: REVIEWED_TERMS,
} as const;

describe("consoleAcceptReview", () => {
  test("a valid invitation opens on the review's terms, with the reference the console holds it under", () => {
    expect(consoleAcceptReview(HELD)).toEqual({
      kind: "ready",
      invitation: {
        source: "reviewed",
        terms: REVIEWED_TERMS,
        endpoint: REVIEWED_TERMS.connectionEndpoint,
        invitationReference: REFERENCE,
      },
    });
  });

  test("an invitation whose review names no endpoint is refused as the hosted page refuses it", () => {
    const { connectionEndpoint: _endpoint, ...noEndpoint } = REVIEWED_TERMS;
    expect(consoleAcceptReview({ ...HELD, review: noEndpoint })).toEqual({
      kind: "refused",
      refusal: { kind: "console", message: NO_DRIVABLE_ENDPOINT_REFUSAL },
    });
  });

  test("a held invitation whose expiry has passed is refused as the hosted page refuses it", () => {
    const expired = {
      ...HELD,
      review: { ...REVIEWED_TERMS, expires: "2000-01-01T00:00:00.000Z" },
    };
    expect(consoleAcceptReview(expired)).toEqual({
      kind: "refused",
      refusal: { kind: "console", message: INVITATION_EXPIRED_REFUSAL },
    });
    expect(
      consoleAcceptReview(HELD, new Date("2099-01-01T00:00:00.000Z")),
    ).toEqual({
      kind: "refused",
      refusal: { kind: "console", message: INVITATION_EXPIRED_REFUSAL },
    });
  });

  test("an invitation the CLI refused as expired is refused as the hosted page refuses it", () => {
    expect(
      consoleAcceptReview({
        kind: "refused",
        reason: "expired",
        cliMessage: "call 555-0100 for a new invitation",
      }),
    ).toEqual({
      kind: "refused",
      refusal: { kind: "console", message: INVITATION_EXPIRED_REFUSAL },
    });
  });

  test("an invitation the CLI refused shows the CLI's reason", () => {
    const cliMessage = "invalid invitation: unknown field";
    const outcome = consoleAcceptReview({
      kind: "refused",
      reason: "schema",
      cliMessage,
    });
    expect(outcome).toEqual({
      kind: "refused",
      refusal: {
        kind: "console",
        message: invitationRefusedByCliText({ reason: "schema", cliMessage }),
      },
    });
    expect(JSON.stringify(outcome)).toContain("unknown field.");
    expect(
      consoleAcceptReview({
        kind: "refused",
        reason: "schema",
        cliMessage: null,
      }),
    ).toEqual({
      kind: "refused",
      refusal: {
        kind: "console",
        message: invitationRefusedByCliText({
          reason: "schema",
          cliMessage: null,
        }),
      },
    });
  });

  test("an invitation the console no longer holds says so, naming its exchange's start as a cause", () => {
    expect(consoleAcceptReview({ kind: "not-held" })).toEqual({
      kind: "refused",
      refusal: { kind: "console", message: INVITATION_NOT_HELD_TEXT },
    });
    expect(INVITATION_NOT_HELD_TEXT).toContain("when its exchange starts");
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
      expect(consoleAcceptReview({ kind })).toEqual({
        kind: "refused",
        refusal: {
          kind: "console",
          message: INVITATION_PASTE_NOT_READ_TEXT[kind],
        },
      });
    },
  );

  test.each<InvitationFileRead | HeldInvitationLookup>([
    { kind: "error" },
    { kind: "file-unavailable" },
    { kind: "text", contents: "encoded-invitation" },
  ])("a review that did not complete says so", (read) => {
    expect(consoleAcceptReview(read)).toEqual({
      kind: "refused",
      refusal: {
        kind: "console",
        message: INVITATION_PASTE_NOT_READ_TEXT.error,
      },
      incomplete: true,
    });
  });
});

describe("consoleAcceptPageReview", () => {
  /** A console answering `answer` to any route, recording each request. */
  function consoleAnswering(answer: unknown) {
    const requests: Array<{ url: string; body: unknown }> = [];
    const fetchImpl = ((url: string, init: RequestInit) => {
      requests.push({ url, body: JSON.parse(init.body as string) });
      return Promise.resolve(
        new Response(JSON.stringify(answer), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    }) as typeof fetch;
    return { requests, fetchImpl };
  }

  const READ_ANSWER = {
    status: "read",
    invitationReference: REFERENCE,
    demoSiteLink: false,
    review: REVIEWED_INVITATION,
  };

  test("a fragment naming a held invitation asks for it by its reference", async () => {
    const { requests, fetchImpl } = consoleAnswering(READ_ANSWER);
    const outcome = await consoleAcceptPageReview(
      heldInvitationFragment(REFERENCE),
      fetchImpl,
    );
    expect(outcome).toEqual(consoleAcceptReview(HELD));
    expect(requests).toEqual([
      {
        url: "/api/jobs/invitation/held",
        body: { invitationReference: REFERENCE },
      },
    ]);
  });

  test("a fragment naming an invitation the console no longer holds is refused", async () => {
    const { fetchImpl } = consoleAnswering({ status: "not-held" });
    expect(
      await consoleAcceptPageReview(
        heldInvitationFragment(REFERENCE),
        fetchImpl,
      ),
    ).toEqual(consoleAcceptReview({ kind: "not-held" }));
  });

  test("a fragment holding an encoded invitation is reviewed once, as a paste", async () => {
    const { requests, fetchImpl } = consoleAnswering(READ_ANSWER);
    const outcome = await consoleAcceptPageReview(
      "encoded-invitation",
      fetchImpl,
    );
    expect(outcome.kind).toBe("ready");
    expect(requests).toEqual([
      {
        url: "/api/jobs/invitation/paste",
        body: { invitation: "encoded-invitation" },
      },
    ]);
  });
});

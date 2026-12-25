import { describe, expect, test } from "vitest";

import {
  INVITATION_PASTE_NOT_READ_TEXT,
  invitationPasteReview,
} from "@exchange/invitationFile";
import {
  readConsoleInvitationFile,
  readHeldConsoleInvitation,
  reviewConsoleInvitationPaste,
} from "@psi/jobClient/invitationFileClient";

import {
  REVIEWED_INVITATION,
  REVIEWED_TERMS,
} from "@alcove/testkit/reviewedInvitation";

// The console's answer is re-validated on the way in, and anything malformed
// is the client's `error`, never a throw or text the start page would take.

/** A fetch answering every request with `body` as JSON at `status`, or with
 * no body where `body` is undefined. */
function answering(body: unknown, status = 200): typeof fetch {
  const text = body === undefined ? null : JSON.stringify(body);
  return () => Promise.resolve(new Response(text, { status }));
}

const failing: typeof fetch = () => Promise.reject(new TypeError("offline"));

const REFERENCE = "00000000-0000-4000-8000-000000000001";

/** The console's `read` answer, `overrides` merged over it. */
function readAnswer(overrides: Record<string, unknown> = {}): unknown {
  return {
    status: "read",
    invitationReference: REFERENCE,
    demoSiteLink: true,
    review: REVIEWED_INVITATION,
    ...overrides,
  };
}

const HELD = {
  kind: "held",
  invitationReference: REFERENCE,
  demoSiteLink: true,
  review: REVIEWED_TERMS,
};

describe("readConsoleInvitationFile", () => {
  test("posts the chosen name to the route", async () => {
    let seen: { url: string; init: RequestInit | undefined } | undefined;
    await readConsoleInvitationFile("invitation.txt", (input, init) => {
      seen = { url: String(input), init };
      return Promise.resolve(new Response(null, { status: 400 }));
    });
    expect(seen?.url).toBe("/api/jobs/invitation/file");
    expect(seen?.init?.method).toBe("POST");
    expect(JSON.parse(String(seen?.init?.body))).toEqual({
      file: "invitation.txt",
    });
  });

  test.each<[string, typeof fetch, unknown]>([
    [
      "a read file, its reference, demo-site check and review as answered",
      answering(readAnswer()),
      HELD,
    ],
    [
      "a read with no review",
      answering(readAnswer({ review: undefined })),
      { kind: "error" },
    ],
    [
      "a read whose review the page cannot read",
      answering(readAnswer({ review: { ...REVIEWED_INVITATION, expires: 1 } })),
      { kind: "error" },
    ],
    [
      "a read with a token in place of a reference",
      answering(readAnswer({ invitationReference: undefined, token: "abc" })),
      { kind: "error" },
    ],
    [
      "a read whose reference is not of a review's form",
      answering(readAnswer({ invitationReference: `${REFERENCE}#x` })),
      { kind: "error" },
    ],
    [
      "a read with no demo-site check",
      answering(readAnswer({ demoSiteLink: undefined })),
      { kind: "error" },
    ],
    [
      "a file no longer there",
      answering({ status: "file-unavailable" }),
      { kind: "file-unavailable" },
    ],
    [
      "a file the console may not read",
      answering({ status: "file-unreadable" }),
      { kind: "file-unreadable" },
    ],
    [
      "a file past the bound",
      answering({ status: "file-too-large" }),
      { kind: "file-too-large" },
    ],
    [
      "a file that is not an invitation",
      answering({ status: "not-invitation" }),
      { kind: "not-invitation" },
    ],
    [
      "a bare code cut or changed in transit",
      answering({ status: "damaged-code" }),
      { kind: "damaged-code" },
    ],
    [
      "a bare code that decodes to no invitation",
      answering({ status: "unreadable-code" }),
      { kind: "unreadable-code" },
    ],
    [
      "a text over the length bound",
      answering({ status: "too-long" }),
      { kind: "too-long" },
    ],
    [
      "an invitation status with a different spelling",
      answering({ status: "too_long" }),
      { kind: "error" },
    ],
    [
      "a 413, which is no review of a file",
      answering(undefined, 413),
      { kind: "error" },
    ],
    [
      "an invitation the CLI refused, with its reason and message",
      answering({ status: "refused", reason: "expired", cliMessage: "late" }),
      { kind: "refused", reason: "expired", cliMessage: "late" },
    ],
    [
      "a refusal the CLI gave no message for",
      answering({ status: "refused", reason: "schema", cliMessage: null }),
      { kind: "refused", reason: "schema", cliMessage: null },
    ],
    [
      "a refusal with a reason this client does not know",
      answering({ status: "refused", reason: "other", cliMessage: null }),
      { kind: "error" },
    ],
    [
      "a refusal with no message",
      answering({ status: "refused", reason: "schema" }),
      { kind: "error" },
    ],
    [
      "a read with no contents",
      answering({ status: "read" }),
      { kind: "error" },
    ],
    [
      "a status this client does not know",
      answering({ status: "busy" }),
      { kind: "error" },
    ],
    ["a body that is not an object", answering(["read"]), { kind: "error" }],
    ["a 400", answering(undefined, 400), { kind: "error" }],
    ["a 404 off the console", answering(undefined, 404), { kind: "error" }],
    ["a request that did not complete", failing, { kind: "error" }],
  ])("%s", async (_name, fetchImpl, expected) => {
    expect(
      await readConsoleInvitationFile("from-partner.txt", fetchImpl),
    ).toEqual(expected);
  });
});

describe("reviewConsoleInvitationPaste", () => {
  test("posts the paste, as pasted, to the paste route and reads the answer as a file's", async () => {
    let seen: { url: string; init: RequestInit | undefined } | undefined;
    const read = await reviewConsoleInvitationPaste(
      "\n  abc \n",
      (input, init) => {
        seen = { url: String(input), init };
        return Promise.resolve(new Response(JSON.stringify(readAnswer())));
      },
    );
    expect(seen?.url).toBe("/api/jobs/invitation/paste");
    expect(seen?.init?.method).toBe("POST");
    expect(JSON.parse(String(seen?.init?.body))).toEqual({
      invitation: "\n  abc \n",
    });
    expect(read).toEqual(HELD);
  });

  test("a 413 is too long, and any other refusal of the request is an error", async () => {
    expect(
      await reviewConsoleInvitationPaste("abc", answering(undefined, 413)),
    ).toEqual({ kind: "too-long" });
    expect(
      invitationPasteReview(
        await reviewConsoleInvitationPaste("abc", answering(undefined, 413)),
        false,
      ),
    ).toEqual({
      kind: "refused",
      message: INVITATION_PASTE_NOT_READ_TEXT["too-long"],
    });
    for (const status of [400, 404, 500, 503])
      expect(
        await reviewConsoleInvitationPaste("abc", answering(undefined, status)),
        String(status),
      ).toEqual({ kind: "error" });
  });

  test("a request that did not complete is an error", async () => {
    expect(await reviewConsoleInvitationPaste("abc", failing)).toEqual({
      kind: "error",
    });
  });
});

describe("readHeldConsoleInvitation", () => {
  test("posts the reference to the held route and reads the held invitation", async () => {
    let seen: { url: string; init: RequestInit | undefined } | undefined;
    const read = await readHeldConsoleInvitation(REFERENCE, (input, init) => {
      seen = { url: String(input), init };
      return Promise.resolve(new Response(JSON.stringify(readAnswer())));
    });
    expect(seen?.url).toBe("/api/jobs/invitation/held");
    expect(JSON.parse(String(seen?.init?.body))).toEqual({
      invitationReference: REFERENCE,
    });
    expect(read).toEqual(HELD);
  });

  test.each<[string, typeof fetch, unknown]>([
    ["not held", answering({ status: "not-held" }), { kind: "not-held" }],
    [
      "refused, by a review made again",
      answering({ status: "refused", reason: "expired", cliMessage: "why" }),
      { kind: "refused", reason: "expired", cliMessage: "why" },
    ],
    [
      "a read naming no reference",
      answering(readAnswer({ invitationReference: undefined })),
      { kind: "error" },
    ],
    ["a 413", answering(undefined, 413), { kind: "error" }],
    ["a 400", answering(undefined, 400), { kind: "error" }],
    ["a request that did not complete", failing, { kind: "error" }],
  ])("%s", async (_name, fetchImpl, expected) => {
    expect(await readHeldConsoleInvitation(REFERENCE, fetchImpl)).toEqual(
      expected,
    );
  });
});

import { describe, expect, test } from "vitest";

import { readConsoleInvitationFile } from "@psi/jobClient/invitationFileClient";

// The console's answer is re-validated on the way in, and anything malformed
// is the client's `error`, never a throw or text the start page would take.

/** A fetch answering every request with `body` as JSON at `status`, or with
 * no body where `body` is undefined. */
function answering(body: unknown, status = 200): typeof fetch {
  const text = body === undefined ? null : JSON.stringify(body);
  return () => Promise.resolve(new Response(text, { status }));
}

const failing: typeof fetch = () => Promise.reject(new TypeError("offline"));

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
      "a read file, its token and demo-site check as answered",
      answering({ status: "read", token: "abc", demoSiteLink: true }),
      { kind: "token", token: "abc", demoSiteLink: true },
    ],
    [
      "a read with contents in place of a token",
      answering({ status: "read", contents: "abc" }),
      { kind: "error" },
    ],
    [
      "a read with no demo-site check",
      answering({ status: "read", token: "abc" }),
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

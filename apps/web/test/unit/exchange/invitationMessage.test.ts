import { expect, test } from "vitest";

import {
  encodeInvitation,
  readInvitationText,
} from "@alcove/core/config/invitation";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import { invitationMessage } from "@exchange/invitationMessage";
import { invitationReview } from "@exchange/invitationFile";

const base = {
  deepLink: "https://app.example.org/accept#TOKEN",
  expires: "2026-10-02T12:00:00Z",
};

test("the message holds the link, the expiry, and the sender", () => {
  const message = invitationMessage({
    ...base,
    inviterName: "  County Health Department ",
    practiceOrigin: "https://app.example.org",
  });
  expect(message).toContain("\nhttps://app.example.org/accept#TOKEN\n");
  expect(message).toContain("The link works until October 2, 2026");
  expect(message).toContain("https://app.example.org/quick");
  expect(message.endsWith("\n\nCounty Health Department")).toBe(true);
});

test("the link stands alone on its line with a blank line after it, so a reader finds where it ends", () => {
  for (const practiceOrigin of ["https://app.example.org", undefined]) {
    const lines = invitationMessage({
      ...base,
      inviterName: "Ann",
      practiceOrigin,
    }).split("\n");
    const at = lines.indexOf(base.deepLink);
    expect(at).toBeGreaterThan(0);
    expect(lines[at + 1]).toBe("");
  }
});

test("the whole message reads as the link it holds, pasted on the start page or in a console file", async () => {
  const token = await encodeInvitation({
    version: "1",
    linkageTerms: getDefaultLinkageTerms("County Health Department"),
    sharedSecret: generateSharedSecret(),
    expires: new Date(Date.now() + 3_600_000).toISOString(),
  });
  const message = invitationMessage({
    deepLink: `https://app.example.org/accept#${token}`,
    expires: base.expires,
    inviterName: "County Health Department",
    practiceOrigin: "https://app.example.org",
  });
  expect(invitationReview(message, true)).toEqual({
    kind: "review",
    fragment: token,
  });
  expect(readInvitationText(message)).toEqual({
    kind: "invitation",
    invitation: token,
    linkOrigin: "https://app.example.org",
  });
});

test("the practice pointer and signature drop when there is nothing to name", () => {
  const message = invitationMessage({
    ...base,
    inviterName: "",
    practiceOrigin: undefined,
  });
  expect(message).not.toContain("sample data");
  expect(message.endsWith("when you plan to open it.")).toBe(true);
});

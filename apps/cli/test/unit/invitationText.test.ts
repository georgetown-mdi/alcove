import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeAll, describe, expect, test } from "vitest";

import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { encodeInvitation } from "@alcove/exchange-file/invitation";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { UsageError } from "@alcove/errors/errors";

import { decodeAndValidateInvitation } from "../../src/invitationDecode";
import {
  INVITATION_TEXT_REFUSAL_TEXT,
  LINK_TRANSCRIPTION_FAULT_TEXT,
} from "../../src/invitationText";

// The CLI reads an invitation argument or @-file through @alcove/exchange-file's
// readInvitationText, as the web start page and the console's invitation
// file route do; these drive decodeAndValidateInvitation on the texts an
// invitation arrives in.

let encoded: string;
let sharedSecret: string;
let link: string;
const dirs: Array<string> = [];

beforeAll(async () => {
  sharedSecret = generateSharedSecret();
  encoded = await encodeInvitation({
    version: "1",
    linkageTerms: getDefaultLinkageTerms("Inviter Org"),
    sharedSecret,
    expires: new Date(Date.now() + 3_600_000).toISOString(),
  });
  link = `https://app.example.org/accept#${encoded}`;
});

afterEach(() => {
  for (const dir of dirs.splice(0))
    fs.rmSync(dir, { recursive: true, force: true });
});

/** `text` written to a file, as the `@`-file reference naming it. */
function atFile(text: string): string {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invitation-text-"));
  dirs.push(dir);
  const file = path.join(dir, "invitation.txt");
  fs.writeFileSync(file, text);
  return `@${file}`;
}

/** The message the web app offers an inviter to copy, in the layout its own
 * test pins (apps/web/test/unit/web/invitationMessage.test.ts): the link
 * alone on its line, then a blank line. */
function webInvitationMessage(deepLink: string): string {
  return [
    "Hello,",
    "I am inviting you to link our records with Alcove. Alcove finds the " +
      "records we both hold without either of us seeing the other's data.",
    `Open this link to review the terms and accept:\n${deepLink}`,
    "The link works until October 2, 2026 at 12:00 PM. It contains a " +
      "one-time secret, so please do not forward it.",
    "County Health Department",
  ].join("\n\n");
}

async function refusal(arg: string): Promise<string> {
  const err = await decodeAndValidateInvitation(arg).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(UsageError);
  return (err as Error).message;
}

describe("an invitation among other text", () => {
  test("the web app's whole message reads, as an argument and as an @-file", async () => {
    const message = webInvitationMessage(link);
    for (const arg of [message, atFile(message)])
      expect((await decodeAndValidateInvitation(arg)).sharedSecret).toBe(
        sharedSecret,
      );
  });

  test("a link with text above it, or after a blank line, reads", async () => {
    for (const text of [
      `Here is the invitation:\n${link}\n`,
      `${link}\n\nThanks,\nAnn\n`,
      `> ${link}\n\n${link}\n`,
    ])
      expect((await decodeAndValidateInvitation(text)).sharedSecret).toBe(
        sharedSecret,
      );
  });

  test("a bare invitation with text around it says to use just the link", async () => {
    expect(await refusal(`Here it is: ${encoded}`)).toBe(
      `invalid invitation: ${INVITATION_TEXT_REFUSAL_TEXT.noLink}`,
    );
  });

  test("an empty invitation and one with no link name the code as well as the link", async () => {
    expect(await refusal("  \n")).toBe(
      "invalid invitation: the invitation is empty; give the invitation link or code your partner sent",
    );
    expect(await refusal("Here it is: not an invitation")).toBe(
      "invalid invitation: no invitation was found; the link may have been changed in transit, as some email programs do, or other text may be around it; use just the invitation code or link, or the invitation file",
    );
  });

  test("two different links say to use the newest message's", async () => {
    const other = `https://app.example.org/accept#${encoded.slice(1)}`;
    expect(await refusal(`${link}\n\n${other}`)).toBe(
      `invalid invitation: ${INVITATION_TEXT_REFUSAL_TEXT.differentLinks}`,
    );
  });

  test("a cut-off link is told apart from text with no link", async () => {
    expect(await refusal(link.slice(0, -10))).toBe(
      `invalid invitation: ${LINK_TRANSCRIPTION_FAULT_TEXT}`,
    );
    for (const after of ["\nThanks", "  Thanks"])
      expect(await refusal(`${link}${after}`)).toBe(
        `invalid invitation: ${LINK_TRANSCRIPTION_FAULT_TEXT}`,
      );
    expect(LINK_TRANSCRIPTION_FAULT_TEXT).toBe(
      "the invitation link is cut off, changed, or runs into text after it on the same line or the next; use just the whole link from your partner's message, or ask your partner to send it again",
    );
    expect(await refusal("https://app.example.org/accept#")).toBe(
      `invalid invitation: ${INVITATION_TEXT_REFUSAL_TEXT.cutOffLink}`,
    );
    const bareCutOff = await refusal(encoded.slice(0, -10));
    expect(bareCutOff).toMatch(/^invalid invitation: /);
    expect(bareCutOff).not.toContain(LINK_TRANSCRIPTION_FAULT_TEXT);
  });
});

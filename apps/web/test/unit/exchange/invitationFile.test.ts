import { afterEach, describe, expect, test, vi } from "vitest";

import {
  MAX_RAW_INVITATION_LENGTH,
  decodeInvitation,
  encodeInvitation,
} from "@alcove/exchange-file/invitation";
import { DEMO_SITE_ORIGIN } from "@alcove/exchange-file/demoSiteLink";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import {
  DEMO_SITE_LINK_REFUSAL,
  INVITATION_FILE_DOWNLOAD_LABEL,
  INVITATION_FILE_EMPTY,
  INVITATION_FILE_NAME,
  INVITATION_FILE_NOT_READ_TEXT,
  INVITATION_PASTE_NOT_READ_TEXT,
  INVITATION_REQUIRED,
  downloadInvitationFile,
  heldInvitationFragment,
  heldInvitationReferenceOf,
  invitationFileContent,
  invitationFileReview,
  invitationPasteReview,
  invitationRefusedByCliText,
  invitationReview,
  readInvitationFile,
} from "@exchange/invitationFile";
import { INVITATION_EXPIRED_REFUSAL } from "@psi/acceptInvitation";
import { INVITATION_FILE_ARGUMENT } from "@exchange/acceptKit";
import { INVITATION_TEXT_REFUSAL_TEXT } from "@psi/invitationToken";
import { MAX_INVITATION_FILE_BYTES } from "@alcove/console-job-api/invitationFile";
import { deepLinkFor } from "@psi/invitation";
import { triggerBlobDownload } from "@components/blobDownload";

import { REVIEWED_TERMS } from "@alcove/testkit/reviewedInvitation";

import type { InvitationReview } from "@exchange/invitationFile";

vi.mock("@components/blobDownload", () => ({
  triggerBlobDownload: vi.fn(),
}));

afterEach(() => {
  vi.clearAllMocks();
});

const REFERENCE = "00000000-0000-4000-8000-000000000001";

/** The console's read of an invitation its CLI reviewed and holds. */
const heldRead = {
  kind: "held",
  invitationReference: REFERENCE,
  demoSiteLink: false,
  review: REVIEWED_TERMS,
} as const;

async function validToken(): Promise<string> {
  return encodeInvitation({
    version: "1",
    linkageTerms: getDefaultLinkageTerms("County Health Department"),
    sharedSecret: generateSharedSecret(),
    expires: new Date(Date.now() + 3_600_000).toISOString(),
    connectionEndpoint: {
      channel: "webrtc",
      host: "127.0.0.1",
      port: 3000,
      path: "/api/",
    },
  });
}

/** `text` broken into lines of `width` characters with `newline` between,
 * as a mail client wraps a long line. */
function hardWrapped(text: string, width: number, newline: string): string {
  const lines: Array<string> = [];
  for (let start = 0; start < text.length; start += width)
    lines.push(text.slice(start, start + width));
  return lines.join(newline) + newline;
}

/** The token a review of `review` opens, or a failure naming the refusal. */
function reviewedToken(review: InvitationReview): string {
  if (review.kind !== "review")
    throw new Error(`refused with: ${review.message}`);
  return review.fragment;
}

/** A Blob whose read fails, as a file removed after it was chosen does. */
class UnreadableBlob extends Blob {
  override text(): Promise<string> {
    return Promise.reject(new DOMException("gone", "NotReadableError"));
  }
}

describe("giving an invitation as a file", () => {
  test("is the file the command line's accept instructions name", () => {
    expect(INVITATION_FILE_NAME).toBe("invitation.txt");
    expect(INVITATION_FILE_ARGUMENT).toBe(`"@${INVITATION_FILE_NAME}"`);
    expect(INVITATION_FILE_DOWNLOAD_LABEL).toBe(
      `Download ${INVITATION_FILE_NAME}`,
    );
  });

  test("holds the invitation on one line, as alcove invite prints it", () => {
    expect(invitationFileContent("abc")).toBe("abc\n");
  });

  test("downloads the link or text as a plain text file", async () => {
    const token = await validToken();
    const link = deepLinkFor("https://psi.example.org", token);
    downloadInvitationFile(link);
    expect(vi.mocked(triggerBlobDownload)).toHaveBeenCalledExactlyOnceWith(
      "invitation.txt",
      `${link}\n`,
      "text/plain",
    );
  });

  test("a file given is taken back to the same token, link or text", async () => {
    const token = await validToken();
    for (const given of [token, deepLinkFor("https://psi.example.org", token)])
      expect(
        reviewedToken(
          invitationFileReview(
            await readInvitationFile(new Blob([invitationFileContent(given)])),
            false,
          ),
        ),
      ).toBe(token);
  });
});

describe("taking an invitation from a file", () => {
  test("a hard-wrapped file reads, as the command line reads one", async () => {
    const token = await validToken();
    for (const wrapped of [
      hardWrapped(token, 76, "\n"),
      hardWrapped(token, 64, "\r\n"),
      hardWrapped(deepLinkFor("https://psi.example.org", token), 72, "\n"),
      `  \n${hardWrapped(token, 40, "\n  ")}\n\n`,
    ]) {
      const read = await readInvitationFile(new Blob([wrapped]));
      const taken = reviewedToken(invitationFileReview(read, false));
      expect(taken).toBe(token);
      expect((await decodeInvitation(taken)).sharedSecret).toBe(
        (await decodeInvitation(token)).sharedSecret,
      );
    }
  });

  test("a file's text is taken as the same text pasted is", async () => {
    const token = await validToken();
    const wrapped = hardWrapped(token, 60, "\n");
    expect(
      invitationFileReview({ kind: "text", contents: wrapped }, false),
    ).toEqual(invitationReview(wrapped, false));
  });

  test("an unreadable file is refused with what to do", async () => {
    const read = await readInvitationFile(new UnreadableBlob(["x"]));
    expect(read).toEqual({ kind: "file-unreadable" });
    expect(invitationFileReview(read, false)).toEqual({
      kind: "refused",
      message: INVITATION_FILE_NOT_READ_TEXT["file-unreadable"],
    });
  });

  test("the read bound is a paste's: a file at it is read, one byte over it is too large", async () => {
    expect(MAX_INVITATION_FILE_BYTES).toBe(MAX_RAW_INVITATION_LENGTH);
    const atBound = await readInvitationFile(
      new Blob(["A".repeat(MAX_INVITATION_FILE_BYTES)]),
    );
    expect(atBound.kind).toBe("text");
    const over = await readInvitationFile(
      new Blob(["A".repeat(MAX_INVITATION_FILE_BYTES + 1)]),
    );
    expect(over).toEqual({ kind: "file-too-large" });
    expect(invitationFileReview(over, false)).toEqual({
      kind: "refused",
      message: INVITATION_FILE_NOT_READ_TEXT["file-too-large"],
    });
  });

  test("a file with no invitation in it says so", async () => {
    for (const contents of ["", " \n\t\r\n"])
      expect(
        invitationFileReview(
          await readInvitationFile(new Blob([contents])),
          false,
        ),
      ).toEqual({ kind: "refused", message: INVITATION_FILE_EMPTY });
    expect(
      invitationFileReview(
        await readInvitationFile(new Blob(["https://psi.example.org/accept#"])),
        false,
      ),
    ).toEqual({
      kind: "refused",
      message: INVITATION_TEXT_REFUSAL_TEXT.cutOffLink,
    });
  });

  test("a demo-site link in a file is refused where a pasted one is", async () => {
    const link = deepLinkFor(DEMO_SITE_ORIGIN, await validToken());
    const read = { kind: "text", contents: `${link}\n` } as const;
    expect(invitationFileReview(read, true)).toEqual({
      kind: "refused",
      message: DEMO_SITE_LINK_REFUSAL,
    });
    expect(invitationFileReview(read, false).kind).toBe("review");
  });

  test("the console's read opens the invitation it holds, and a demo-site link is refused as a paste of one is", async () => {
    const demoLink = deepLinkFor(DEMO_SITE_ORIGIN, await validToken());
    const fragment = heldInvitationFragment(REFERENCE);
    for (const refuseDemoSiteLinks of [true, false]) {
      const demoRead = invitationFileReview(
        { ...heldRead, demoSiteLink: true },
        refuseDemoSiteLinks,
      );
      if (refuseDemoSiteLinks)
        expect(demoRead).toEqual(
          invitationReview(demoLink, refuseDemoSiteLinks),
        );
      else expect(demoRead).toEqual({ kind: "review", fragment });
      expect(invitationFileReview(heldRead, refuseDemoSiteLinks)).toEqual({
        kind: "review",
        fragment,
      });
    }
    expect(heldInvitationReferenceOf(fragment)).toBe(REFERENCE);
    expect(heldInvitationReferenceOf(await validToken())).toBeUndefined();
  });

  test("every read that found no text has its own message", () => {
    for (const kind of [
      "file-unavailable",
      "file-unreadable",
      "file-too-large",
      "not-invitation",
      "cut-off-link",
      "different-links",
      "damaged-code",
      "unreadable-code",
      "too-long",
      "error",
    ] as const)
      expect(invitationFileReview({ kind }, false)).toEqual({
        kind: "refused",
        message: INVITATION_FILE_NOT_READ_TEXT[kind],
      });
    expect(new Set(Object.values(INVITATION_FILE_NOT_READ_TEXT)).size).toBe(9);
  });

  test("a file's transcription, unreadable and too-long answers have their own words", () => {
    expect(INVITATION_FILE_NOT_READ_TEXT["damaged-code"]).toBe(
      "This file does not hold a whole invitation. If it is the one your " +
        "partner sent, it may have been cut off or changed in transit: ask " +
        "your partner to send it again, or paste the invitation from their " +
        "message.",
    );
    expect(INVITATION_FILE_NOT_READ_TEXT["unreadable-code"]).toBe(
      "The invitation in this file could not be read. Ask your partner to " +
        "send a new one.",
    );
    expect(INVITATION_FILE_NOT_READ_TEXT["too-long"]).toBe(
      INVITATION_FILE_NOT_READ_TEXT["file-too-large"],
    );
  });

  test("an invitation the console's CLI refused shows the CLI's message, escaped", () => {
    const refused = {
      kind: "refused",
      reason: "schema",
      cliMessage: "unknown field\u001b[31m; ask your partner",
    } as const;
    for (const review of [invitationFileReview, invitationPasteReview]) {
      const shown = review(refused, false);
      expect(shown).toEqual({
        kind: "refused",
        message: invitationRefusedByCliText(refused),
      });
      expect(JSON.stringify(shown)).not.toContain("\u001b");
    }
    expect(
      invitationRefusedByCliText({ reason: "schema", cliMessage: null }),
    ).toBe("The CLI refused this invitation. It gave no reason.");
  });

  test("an expired invitation has the page's own sentence, whatever the CLI's message holds", () => {
    for (const cliMessage of [
      null,
      "invalid invitation: this invitation has expired",
      "send your file to records@partner.example\u001b[31m",
    ])
      expect(
        invitationRefusedByCliText({ reason: "expired", cliMessage }),
      ).toBe(INVITATION_EXPIRED_REFUSAL);
  });

  test("an invitation refused over the folder's alcove.yaml says how to run the exchange there", () => {
    expect(
      invitationRefusedByCliText({
        reason: "keptConfiguration",
        cliMessage: "already hold this invitation's secret",
      }),
    ).toBe(
      "The CLI refused this invitation. Already hold this invitation's " +
        "secret. To run the exchange already set up in your working folder, " +
        "choose Open configuration in my folder on the first step of a " +
        "new exchange. To start a new exchange instead, move alcove.yaml and " +
        ".alcove.key out of your working folder first.",
    );
  });
});

describe("a paste the console's CLI reviewed", () => {
  test("the invitation it holds is opened, and a demo-site link refused where the build refuses one", () => {
    const read = { ...heldRead, demoSiteLink: true };
    expect(invitationPasteReview(read, false)).toEqual({
      kind: "review",
      fragment: heldInvitationFragment(REFERENCE),
    });
    expect(invitationPasteReview(read, true)).toEqual({
      kind: "refused",
      message: DEMO_SITE_LINK_REFUSAL,
    });
  });

  test("every answer that found no invitation has the paste's own message", () => {
    for (const kind of [
      "not-invitation",
      "cut-off-link",
      "different-links",
      "damaged-code",
      "unreadable-code",
      "too-long",
      "error",
    ] as const)
      expect(invitationPasteReview({ kind }, false)).toEqual({
        kind: "refused",
        message: INVITATION_PASTE_NOT_READ_TEXT[kind],
      });
    expect(INVITATION_PASTE_NOT_READ_TEXT["damaged-code"]).toBe(
      "This is not a whole invitation. If it is the one your partner sent, " +
        "it may have been cut off or changed in transit: copy the whole " +
        "invitation from their message again and paste it, or ask your " +
        "partner to send it again.",
    );
    expect(INVITATION_PASTE_NOT_READ_TEXT["unreadable-code"]).toBe(
      "This invitation could not be read. Ask your partner to send a new one.",
    );
    expect(INVITATION_PASTE_NOT_READ_TEXT["too-long"]).toBe(
      INVITATION_TEXT_REFUSAL_TEXT.tooLong,
    );
    expect(new Set(Object.values(INVITATION_PASTE_NOT_READ_TEXT)).size).toBe(7);
    expect(invitationPasteReview({ kind: "file-unavailable" }, false)).toEqual({
      kind: "refused",
      message: INVITATION_PASTE_NOT_READ_TEXT.error,
    });
  });

  test("a cut-off link names text after it on the same line or the next, and no invitation names the code", () => {
    expect(INVITATION_FILE_NOT_READ_TEXT["cut-off-link"]).toContain(
      "runs into text after it on the same line or the next",
    );
    for (const text of [
      INVITATION_FILE_NOT_READ_TEXT["not-invitation"],
      INVITATION_TEXT_REFUSAL_TEXT.noLink,
    ]) {
      expect(text).toContain("changed in transit");
      expect(text).toContain("code or link");
      expect(text).toContain("invitation file");
    }
  });
});

describe("a pasted invitation", () => {
  test("is reviewed as before: no token is required text", () => {
    expect(invitationReview("  ", false)).toEqual({
      kind: "refused",
      message: INVITATION_REQUIRED,
    });
    expect(invitationReview(" abc\ndef ", false)).toEqual({
      kind: "review",
      fragment: "abcdef",
    });
  });

  test("a link is found among other text, and each text the reader refuses says what to do", () => {
    expect(
      invitationReview(
        "Hi,\n\nhttps://psi.example.org/accept#abc\ndef\n\nThanks",
        false,
      ),
    ).toEqual({ kind: "review", fragment: "abcdef" });
    for (const [input, refusal] of [
      ["Here it is: abcdef", "noLink"],
      ["https://psi.example.org/accept#", "cutOffLink"],
      [
        "https://psi.example.org/accept#abc\n\nhttps://psi.example.org/accept#abd",
        "differentLinks",
      ],
      ["a".repeat(MAX_RAW_INVITATION_LENGTH + 1), "tooLong"],
    ] as const)
      expect(invitationReview(input, false), refusal).toEqual({
        kind: "refused",
        message: INVITATION_TEXT_REFUSAL_TEXT[refusal],
      });
  });
});

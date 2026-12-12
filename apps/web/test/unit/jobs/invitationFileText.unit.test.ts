import { beforeEach, describe, expect, test, vi } from "vitest";
import { ZodError } from "zod";

import {
  InvitationDecodeError,
  KeyFoldCollisionError,
  NestingDepthExceededError,
  UsageError,
} from "@alcove/core";

import { invitationInFileText } from "@jobs/invitationFileText";

import type * as AlcoveCore from "@alcove/core";

// invitationInFileText answers the file's token only for the refusals core's
// decodeInvitation raises after the checksum; any other error is rethrown so
// the route answers with an error and the file's text stays on the server.
// The decode is replaced so each error class can be raised on demand.
const decode = vi.hoisted(() => ({
  next: vi.fn<(encoded: string) => Promise<unknown>>(),
}));
vi.mock("@alcove/core", async (importOriginal) => {
  const actual = await importOriginal<typeof AlcoveCore>();
  return {
    ...actual,
    decodeInvitation: (encoded: string) => decode.next(encoded),
  };
});

const CONTENTS = "  AbCd-_1234\n";
const TOKEN = "AbCd-_1234";

beforeEach(() => {
  decode.next.mockReset();
});

const READ = { status: "read", token: TOKEN, demoSiteLink: false };
const NOT_INVITATION = { status: "not-invitation" };
const CUT_OFF_LINK = { status: "cut-off-link" };

describe("invitationInFileText", () => {
  test("answers the token of a file the decode accepts", async () => {
    decode.next.mockResolvedValue({});
    expect(await invitationInFileText(CONTENTS)).toEqual(READ);
    expect(decode.next).toHaveBeenCalledWith(TOKEN);
  });

  test("answers the token of a link among other text", async () => {
    decode.next.mockResolvedValue({});
    expect(
      await invitationInFileText(
        `Hello,\n\nhttps://demo.data-bridge.org/accept#${TOKEN}\n\nAnn\n`,
      ),
    ).toEqual({ ...READ, demoSiteLink: true });
  });

  test("a link whose invitation fails the checksum is cut off, a bare one is not an invitation", async () => {
    decode.next.mockRejectedValue(
      new InvitationDecodeError("checksumMismatch", "checksum mismatch"),
    );
    expect(
      await invitationInFileText(`https://example.org/accept#${TOKEN}`),
    ).toEqual(CUT_OFF_LINK);
    expect(await invitationInFileText(CONTENTS)).toEqual(NOT_INVITATION);
  });

  test("a link with text after it on its line is cut off, as the text after it on the next line is", async () => {
    decode.next.mockRejectedValue(
      new InvitationDecodeError("checksumMismatch", "checksum mismatch"),
    );
    for (const after of ["  Thanks", "\nThanks"])
      expect(
        await invitationInFileText(
          `https://example.org/accept#${TOKEN}${after}`,
        ),
      ).toEqual(CUT_OFF_LINK);
    expect(decode.next).toHaveBeenCalledWith(`${TOKEN}Thanks`);
  });

  test("a link a newer Alcove would read is not an invitation rather than cut off", async () => {
    decode.next.mockRejectedValue(
      new InvitationDecodeError("notJson", "not json"),
    );
    expect(
      await invitationInFileText(`https://example.org/accept#${TOKEN}`),
    ).toEqual(NOT_INVITATION);
  });

  test.each([
    ["an empty link", "https://example.org/accept#\n", CUT_OFF_LINK],
    [
      "two different links",
      `https://example.org/accept#${TOKEN}\n\nhttps://example.org/accept#X${TOKEN}`,
      { status: "different-links" },
    ],
    ["text with no link", `Here it is: ${TOKEN}`, NOT_INVITATION],
  ])("answers %s without decoding", async (_name, contents, answer) => {
    expect(await invitationInFileText(contents)).toEqual(answer);
    expect(decode.next).not.toHaveBeenCalled();
  });

  test.each([
    ["ZodError", () => new ZodError([])],
    ["UsageError", () => new UsageError("refused")],
    [
      "NestingDepthExceededError, a UsageError",
      () => new NestingDepthExceededError(),
    ],
    [
      "KeyFoldCollisionError",
      () => new KeyFoldCollisionError([], ["my_key", "myKey"], "myKey"),
    ],
  ])("answers the token where the decode throws a %s", async (_name, make) => {
    decode.next.mockRejectedValue(make());
    expect(await invitationInFileText(CONTENTS)).toEqual(READ);
  });

  test("answers no invitation for a blank file, without decoding", async () => {
    expect(await invitationInFileText(" \n\t ")).toEqual(NOT_INVITATION);
    expect(decode.next).not.toHaveBeenCalled();
  });

  test.each([
    ["a plain Error", new Error("unexpected")],
    ["a TypeError", new TypeError("unexpected")],
    ["a RangeError", new RangeError("unexpected")],
    ["a thrown string", "unexpected"],
  ])("rethrows %s and returns no token", async (_name, thrown) => {
    decode.next.mockRejectedValue(thrown);
    await expect(invitationInFileText(CONTENTS)).rejects.toBe(thrown);
  });
});

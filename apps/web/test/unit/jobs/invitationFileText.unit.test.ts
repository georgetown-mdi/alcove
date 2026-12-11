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

describe("invitationInFileText", () => {
  test("answers the token of a file the decode accepts", async () => {
    decode.next.mockResolvedValue({});
    expect(await invitationInFileText(CONTENTS)).toEqual({
      token: TOKEN,
      demoSiteLink: false,
    });
    expect(decode.next).toHaveBeenCalledWith(TOKEN);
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
    expect(await invitationInFileText(CONTENTS)).toEqual({
      token: TOKEN,
      demoSiteLink: false,
    });
  });

  test("answers nothing where the decode throws an InvitationDecodeError", async () => {
    decode.next.mockRejectedValue(
      new InvitationDecodeError("checksumMismatch", "checksum mismatch"),
    );
    expect(await invitationInFileText(CONTENTS)).toBeUndefined();
  });

  test("answers nothing for a file with no token, without decoding", async () => {
    expect(await invitationInFileText(" \n\t ")).toBeUndefined();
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

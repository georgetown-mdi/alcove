import { describe, expect, test } from "vitest";

import { decodeInvitation } from "../src/invitation.ts";

import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import { encodeRawInvitation } from "../src/testing/rawInvitation.ts";

const SECRET = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

// Each `expires` a history entry is written with is read through one of these
// schemas or stamped by rotatedKeyExpires as toISOString, so a history holds
// the "Z" form only, and the two apps' instant parsers agree on every entry.
describe("an instant a history entry takes is read in the Z form only", () => {
  const Z = "2030-01-01T00:00:00.000Z";
  const notZ = ["2030-01-01T00:00:00.000+00:00", "2030-01-01T00:00:00.000"];

  test("the invitation", async () => {
    const encoded = (instant: string) =>
      encodeRawInvitation({
        version: "1",
        linkageTerms: getDefaultLinkageTerms("Inviter Org"),
        sharedSecret: SECRET,
        expires: instant,
      });
    expect((await decodeInvitation(await encoded(Z))).expires).toBe(Z);
    for (const instant of notZ)
      await expect(decodeInvitation(await encoded(instant))).rejects.toThrow();
  });
});

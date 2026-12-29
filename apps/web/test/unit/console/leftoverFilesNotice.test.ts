import { describe, expect, test } from "vitest";

import { leftoverFilesNotice } from "@console/consoleInvitationModel";

describe("what step 1 says of exchange files already in the working folder", () => {
  test("nothing where there are none", () => {
    expect(leftoverFilesNotice([])).toBeUndefined();
  });

  test("an alcove.yaml alone sets the invitation's settings, and refuses nothing", () => {
    const notice = leftoverFilesNotice(["alcove.yaml"]);
    expect(notice?.refusesInvitation).toBe(false);
    expect(notice?.lines).toEqual([
      "An invitation created here uses that file's terms, connection, and " +
        "settings, not the ones on these steps.",
      "To run the exchange already set up, choose Open configuration in my " +
        "folder below.",
      "To set up a new exchange, move alcove.yaml out of your working folder.",
    ]);
  });

  test("a key file alone is moved out, with no configuration to open", () => {
    const notice = leftoverFilesNotice([".alcove.key"]);
    expect(notice?.refusesInvitation).toBe(true);
    expect(notice?.lines).toHaveLength(2);
    expect(notice?.lines.join(" ")).not.toContain("Open configuration");
    expect(notice?.lines[1]).toContain("and keep it:");
  });
});

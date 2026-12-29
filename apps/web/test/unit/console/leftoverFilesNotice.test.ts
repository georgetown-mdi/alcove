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

  test("an alcove.yaml the console cannot read is fixed or moved out", () => {
    const notice = leftoverFilesNotice(["alcove.yaml"], true);
    expect(notice?.refusesInvitation).toBe(true);
    expect(notice?.lines).toEqual([
      "The console could not read alcove.yaml, so no invitation can be " +
        "created while it is in your working folder.",
      "Fix alcove.yaml, or move it out of your working folder.",
    ]);
  });

  test("beside a key file, an unreadable alcove.yaml is fixed before it is opened", () => {
    const notice = leftoverFilesNotice(["alcove.yaml", ".alcove.key"], true);
    expect(notice?.refusesInvitation).toBe(true);
    expect(notice?.lines).toEqual([
      "A new invitation cannot be created while .alcove.key is there: it " +
        "holds the secret of an exchange already set up.",
      "The console could not read alcove.yaml. To run the exchange already " +
        "set up, fix that file, then choose Open configuration in my folder " +
        "below.",
      "To set up a new exchange, move alcove.yaml and .alcove.key out of " +
        "your working folder and keep them: the exchange already set up " +
        "cannot run without its .alcove.key.",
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

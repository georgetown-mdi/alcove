import { describe, expect, test } from "vitest";

import { managedHealNote } from "@psi/managed/managedHealNote";

// The live heal note, per channel. The run history's note is driven through
// runHistoryEntries in test/unit/recurring/managedDetailModel.test.ts.

const AHEAD = { local: "previous", partner: "current" } as const;
const BEHIND = { local: "current", partner: "previous" } as const;
const NEITHER = { local: "current", partner: "current" } as const;

describe("managedHealNote", () => {
  test("over WebRTC, the ahead side asks to be re-invited and the behind side re-invites", () => {
    expect(managedHealNote(AHEAD, false)).toBe(
      "This run recovered from the last run, cut off before your partner " +
        "saved the new secret. If no run stopped partway, ask your partner " +
        "whether they ran another copy. If they did, ask your partner to " +
        "re-invite you, so that only one copy runs.",
    );
    expect(managedHealNote(BEHIND, false)).toBe(
      "This run recovered from a run that stopped partway. If no run of " +
        "yours did, check whether this exchange also runs from another copy. " +
        "If it does, re-invite your partner, so that only one copy runs.",
    );
  });

  test("over SFTP, either side's note names neither party and a re-invite from either side", () => {
    const ahead = managedHealNote(AHEAD, true);
    expect(ahead).toContain(
      "re-invite your partner, or ask them to re-invite you",
    );
    expect(ahead).not.toMatch(/one-off|cut off before/);
    expect(managedHealNote(BEHIND, true)).toBe(ahead);
  });

  test.each([false, true])(
    "a key exchange both completed under the current secret states none (over SFTP: %s)",
    (overSftp) => {
      expect(managedHealNote(NEITHER, overSftp)).toBeUndefined();
    },
  );
});

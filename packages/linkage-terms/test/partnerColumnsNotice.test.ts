import {
  WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import { describe, expect, test } from "vitest";

import { partnerColumnsNotice } from "../src/partnerColumnsNotice.ts";

const TAIL = "The names were saved.";

describe("partnerColumnsNotice", () => {
  test("counts the columns taken beyond the ones it was given", () => {
    expect(partnerColumnsNotice(["a", "b"], "finished", TAIL, 5)).toBe(
      `Your partner sent: "a", "b", and 3 more. ${TAIL}`,
    );
    expect(partnerColumnsNotice(["a", "b"], "declared", TAIL)).toBe(
      `Your partner declares these columns for you to receive: "a", "b". ${TAIL}`,
    );
  });

  test("leaves every name raw but for its quotes and a private key, for the sink's one escape", () => {
    expect(
      partnerColumnsNotice(
        ["back\\slash", 'say "hi"', "-----BEGIN RSA PRIVATE KEY-----", "zip"],
        "finished",
        TAIL,
      ),
    ).toBe(
      'Your partner sent: "back\\slash", "say ""hi""", ' +
        `"[redacted private key]", "zip". ${TAIL}`,
    );
  });

  test("measures its length as the sink escapes it, and always ends on the tail", () => {
    const names = Array.from(
      { length: 40 },
      (_, index) => `${String(index)}${"\u202e".repeat(200)}`,
    );
    const shown = sanitizeForDisplay(
      partnerColumnsNotice(names, "finished", TAIL),
      { maxLength: Number.POSITIVE_INFINITY },
    );
    expect(shown.length).toBeLessThanOrEqual(
      WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
    );
    expect(shown).toMatch(/", and \d+ more\. The names were saved\.$/);
  });
});

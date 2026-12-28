import { describe, expect, test } from "vitest";

import { localTimeText } from "../src/localTime.ts";

describe("localTimeText", () => {
  test("names the moment in the zone given, with the zone", () => {
    const instant = "2026-07-08T19:32:00.000Z";
    expect(localTimeText(instant, "America/New_York")).toBe(
      "July 8, 2026 at 3:32 PM EDT",
    );
    expect(localTimeText(instant, "UTC")).toBe("July 8, 2026 at 7:32 PM UTC");
    // A date the zone moves across midnight.
    expect(localTimeText("2026-01-01T00:00:00Z", "America/New_York")).toBe(
      "December 31, 2025 at 7:00 PM EST",
    );
  });

  test("takes this computer's zone where none is given", () => {
    const instant = "2026-07-08T19:32:00.000Z";
    expect(localTimeText(instant)).toBe(
      localTimeText(instant, Intl.DateTimeFormat().resolvedOptions().timeZone),
    );
  });

  test("returns text that is not a date and time as it is", () => {
    expect(localTimeText("soon")).toBe("soon");
    expect(localTimeText("")).toBe("");
  });
});

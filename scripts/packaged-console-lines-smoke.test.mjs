import { describe, expect, it } from "vitest";

import { consoleLines, filledIn } from "./packaged-console-lines-smoke.mjs";

// What the lines do in PowerShell is native_package.yaml's to show.

const VALUES = {
  secretsFolder: "C:\\Users\\pat\\Secrets folder",
  file: "signing key.json",
  name: "Example Agency",
};

describe("the lines the Windows job runs", () => {
  it("are the page's own, with only what the page says to replace replaced", async () => {
    const { signingKey, applyTerms } = await consoleLines();
    expect(filledIn(signingKey, VALUES)).toBe(
      'alcove signing fingerprint --identity-file "C:\\Users\\pat\\Secrets folder\\signing key.json" "--identity=Example Agency"',
    );
    expect(applyTerms).toBe('alcove terms apply "@alcove.proposed-terms"');
  }, 30_000);

  it("are refused where the line lacks a placeholder the job fills in", () => {
    expect(() =>
      filledIn('alcove signing fingerprint "--identity=NAME"', VALUES),
    ).toThrow("expected FILE once in the line");
  });
});

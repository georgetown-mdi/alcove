import { describe, expect, test } from "vitest";

import { consoleVerifyView } from "@console/consoleVerifyModel";

// What the console verify page shows for each answer of its server's
// `alcove verify-receipt` child: the verdict with the CLI's report, and on a
// run with no verdict, the CLI's message and what to do.

describe("consoleVerifyView", () => {
  test.each([
    ["verified", "success", "Verified"],
    ["failed", "error", "Verification failed"],
    ["incomplete", "warn", "Some checks could not run"],
  ] as const)(
    "shows the %s verdict with the report",
    (verdict, color, title) => {
      const view = consoleVerifyView({
        status: "verdict",
        verdict,
        report: "HEADLINE\n  a check line",
        cliMessage: null,
      });
      expect(view).toEqual({
        color,
        title,
        message: "The report from alcove verify-receipt follows.",
        report: "HEADLINE\n  a check line",
      });
    },
  );

  test("adds what the CLI noted on stderr beside a verdict", () => {
    const view = consoleVerifyView({
      status: "verdict",
      verdict: "incomplete",
      report: "INCOMPLETE",
      cliMessage: "the CLI last wrote on stderr: the terms file is invalid",
    });
    expect(view.message).toContain("It also noted:");
    expect(view.message).toContain("the terms file is invalid");
  });

  test("shows the CLI's message and what to do when it gave no verdict", () => {
    const view = consoleVerifyView({
      status: "refused",
      cliMessage: "the CLI last wrote on stderr: record file is not valid",
    });
    expect(view.color).toBe("error");
    expect(view.report).toBeUndefined();
    expect(view.message).toContain("record file is not valid");
    expect(view.message).toMatch(
      /Check the files you chose, then verify again\.$/,
    );
  });

  test("escapes the CLI's message where it shows it", () => {
    const view = consoleVerifyView({
      status: "refused",
      cliMessage: "bad \u202efile",
    });
    expect(view.message).not.toContain("\u202e");
  });

  test.each(["file-not-in-folder", "busy", "failed", "error"] as const)(
    "names what to do after %s",
    (status) => {
      expect(consoleVerifyView({ status }).message).toMatch(
        /(verify again|choose it again)/i,
      );
    },
  );
});

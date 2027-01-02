import { readFileSync, readdirSync } from "node:fs";

import { describe, expect, test } from "vitest";

import { DATA_FILE_ACCEPT } from "@components/csvIntake";

const SOURCE = new URL("../../../src/", import.meta.url);

const sources = readdirSync(SOURCE, { recursive: true, encoding: "utf8" })
  .filter((path) => path.endsWith(".tsx"))
  .map((path) => ({ path, text: readFileSync(new URL(path, SOURCE), "utf8") }));

describe("the controls that take a person's data file", () => {
  test("accept a CSV, a text file, and the type Excel gives a CSV on Windows", () => {
    expect(DATA_FILE_ACCEPT).toBe(
      "text/csv,.csv,text/plain,.txt,application/vnd.ms-excel",
    );
  });

  test("take their types from the one constant", () => {
    const namingTheirOwn = sources
      .filter(({ text }) =>
        /\baccept(?:=|:)[^>;]*(?:text\/csv|\.csv)/.test(text),
      )
      .map(({ path }) => path);
    expect(namingTheirOwn).toEqual([]);
    expect(
      sources
        .filter(({ text }) => /\baccept(?:=\{|: )DATA_FILE_/.test(text))
        .map(({ path }) => path)
        .sort(),
    ).toEqual([
      "recurring/ManagedRunSurface.tsx",
      "recurring/ManagedTermsReview.tsx",
      "recurring/ManagedTermsUpdate.tsx",
      "web/DroppedFileIntake.tsx",
      "web/ResumeInvitation.tsx",
      "web/VerifyReceiptScreen.tsx",
      "web/WebAcceptorConsentStep.tsx",
    ]);
  });
});

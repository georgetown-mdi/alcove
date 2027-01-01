import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";

import {
  CLEANING_DOC_URL,
  DECLARE_COLUMN_TYPE_DOC_URL,
  NATIVE_FILE_SERVER_DOC_URL,
  OUT_OF_SYNC_TOKENS_DOC_URL,
  OWN_SETTINGS_DOC_URL,
  RELAY_CHECK_DOC_URL,
  SAVED_COLUMNS_DOC_URL,
  NATIVE_SHARE_CHECK_DOC_URL,
  SHARED_FOLDER_CHECK_DOC_URL,
  SLOWER_MATCHING_DOC_URL,
  TERMS_CHANGE_DOC_URL,
  TURN_RELAY_DOC_URL,
  WINDOWS_TROUBLESHOOTING_URL,
  windowsTroubleshootingSection,
} from "../../src/docLinks";

const REPO_ROOT = path.resolve(__dirname, "../../../..");

/** The headings of a Markdown file in the repository, `#` markers dropped. */
function headingsOf(relativePath: string): string[] {
  return fs
    .readFileSync(path.join(REPO_ROOT, relativePath), "utf8")
    .split("\n")
    .filter((line) => /^#{1,6} /.test(line))
    .map((line) => line.replace(/^#{1,6} /, "").trim());
}

describe("the CLI's documentation links are full URLs", () => {
  test.each([
    [
      SHARED_FOLDER_CHECK_DOC_URL,
      "https://alcoveproject.org/docs/CLI#checking-a-network-shared-folder",
      "Checking a network shared folder",
    ],
    [
      TERMS_CHANGE_DOC_URL,
      "https://alcoveproject.org/docs/CLI#changing-the-terms-of-an-established-partnership",
      "Changing the terms of an established partnership",
    ],
    [
      OWN_SETTINGS_DOC_URL,
      "https://alcoveproject.org/docs/CLI#changing-your-own-settings",
      "Changing your own settings",
    ],
    [TURN_RELAY_DOC_URL, "https://alcoveproject.org/docs/CLI#turn", "TURN"],
    [
      RELAY_CHECK_DOC_URL,
      "https://alcoveproject.org/docs/CLI#checking-the-relay-of-a-webrtc-exchange",
      "Checking the relay of a WebRTC exchange",
    ],
    [
      DECLARE_COLUMN_TYPE_DOC_URL,
      "https://alcoveproject.org/docs/CLI#declaring-a-columns-type",
      "Declaring a column's type",
    ],
    [
      SAVED_COLUMNS_DOC_URL,
      "https://alcoveproject.org/docs/CLI#the-columns-and-cleaning-a-run-saves",
      "The columns and cleaning a run saves",
    ],
    [
      SLOWER_MATCHING_DOC_URL,
      "https://alcoveproject.org/docs/CLI#when-the-faster-matching-engine-does-not-load",
      "When the faster matching engine does not load",
    ],
  ])("%s names a section docs/CLI.md has", (url, expected, heading) => {
    expect(url).toBe(expected);
    expect(headingsOf("docs/CLI.md")).toContain(heading);
  });

  test.each([
    [
      NATIVE_FILE_SERVER_DOC_URL,
      "https://alcoveproject.org/docs/NATIVE_INSTALL#when-the-file-server-cannot-be-reached",
      "When the file server cannot be reached",
    ],
    [
      NATIVE_SHARE_CHECK_DOC_URL,
      "https://alcoveproject.org/docs/NATIVE_INSTALL#check-a-network-shared-folder",
      "Check a network shared folder",
    ],
  ])(
    "%s names a section docs/NATIVE_INSTALL.md has",
    (url, expected, heading) => {
      expect(url).toBe(expected);
      expect(headingsOf("docs/NATIVE_INSTALL.md")).toContain(heading);
    },
  );

  test("the cleaning of a field is a section docs/EXCHANGE_REFERENCE.md has", () => {
    expect(CLEANING_DOC_URL).toBe(
      "https://alcoveproject.org/docs/EXCHANGE_REFERENCE#data-standardizing-transformations",
    );
    expect(headingsOf("docs/EXCHANGE_REFERENCE.md")).toContain(
      "Data standardizing transformations",
    );
  });

  test("the re-invite steps are a section docs/WHEN_A_RUN_FAILS.md has", () => {
    expect(OUT_OF_SYNC_TOKENS_DOC_URL).toBe(
      "https://alcoveproject.org/docs/WHEN_A_RUN_FAILS#out-of-sync-tokens",
    );
    expect(headingsOf("docs/WHEN_A_RUN_FAILS.md")).toContain(
      "Out-of-sync tokens",
    );
  });

  test("the troubleshooting page is linked where the repository holds it", () => {
    expect(WINDOWS_TROUBLESHOOTING_URL).toBe(
      "https://github.com/georgetown-mdi/alcove/blob/main/support/" +
        "windows-network-filedrop/troubleshooting.md",
    );
    expect(
      fs.existsSync(
        path.join(
          REPO_ROOT,
          "support/windows-network-filedrop/troubleshooting.md",
        ),
      ),
    ).toBe(true);
  });
});

describe("each troubleshooting section the doctor names exists", () => {
  // Read from the doctor's sources, so a section added there is checked
  // without a list here to keep in step.
  const doctorDir = path.join(REPO_ROOT, "apps/cli/src/doctor");
  const named = fs
    .readdirSync(doctorDir)
    .filter((name) => name.endsWith(".ts"))
    .flatMap((name) =>
      [
        ...fs
          .readFileSync(path.join(doctorDir, name), "utf8")
          .matchAll(/windowsTroubleshootingSection\(\s*"([^"]+)"/g),
      ].map((match) => match[1]),
    );
  const headings = headingsOf(
    "support/windows-network-filedrop/troubleshooting.md",
  );

  test("the doctor names at least one", () => {
    expect(named.length).toBeGreaterThan(0);
  });

  test.each([...new Set(named)])("'%s' is a heading of the page", (heading) => {
    expect(headings).toContain(heading);
  });

  test("a pointer ends in the URL, so no punctuation sticks to it", () => {
    expect(windowsTroubleshootingSection("Synced folders")).toBe(
      "'Synced folders' on the troubleshooting page, " +
        "https://github.com/georgetown-mdi/alcove/blob/main/support/" +
        "windows-network-filedrop/troubleshooting.md",
    );
  });
});

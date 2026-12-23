import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import { MAX_ENCODED_TERMS_UPDATE_LENGTH } from "@alcove/core/config/termsUpdate";

import {
  isWorkingFolderFileChoice,
  resolveWorkingFolderFileChoice,
} from "@jobs/workingFolderFileChoice";
import { MAX_TERMS_UPDATE_TEXT_LENGTH } from "@alcove/console-job-api/termsUpdate";
import { readTermsUpdateFile } from "@jobs/termsUpdateFile";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

const { scratchDir, cleanup: removeScratchDirs } = trackScratchDirs();

afterEach(() => {
  removeScratchDirs();
});

const UPDATE = "eyJraW5kIjoidGVybXMtdXBkYXRlIn0.bWFjLXRhZw";

describe("a terms update file the operator chose", () => {
  test("only a name without a leading dot that is not the console's own is a choice", () => {
    expect(isWorkingFolderFileChoice("terms-update.txt")).toBe(true);
    for (const name of [
      ".update",
      ".alcove.key",
      "alcove.yaml",
      "alcove.yaml.previous",
      "alcove-certificate.json",
      "3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e",
      "../update",
      "sub/update",
      "",
    ])
      expect(isWorkingFolderFileChoice(name), name).toBe(false);
  });

  test("resolves to its real path in the folder", () => {
    const root = scratchDir("terms-update-choice");
    fs.writeFileSync(path.join(root, "from-partner.txt"), `${UPDATE}\n`);
    expect(resolveWorkingFolderFileChoice(root, "from-partner.txt")).toEqual({
      kind: "file",
      path: path.join(fs.realpathSync(root), "from-partner.txt"),
    });
  });

  test("a link out of the folder, a folder, a missing name and a console file are unavailable", () => {
    const root = scratchDir("terms-update-choice");
    const outside = path.join(scratchDir("outside"), "update.txt");
    fs.writeFileSync(outside, UPDATE);
    fs.symlinkSync(outside, path.join(root, "linked.txt"));
    fs.mkdirSync(path.join(root, "a-folder"));
    fs.writeFileSync(path.join(root, "alcove.yaml"), "x");
    fs.writeFileSync(path.join(root, ".hidden"), UPDATE);
    for (const name of [
      "linked.txt",
      "a-folder",
      "missing.txt",
      "alcove.yaml",
      ".hidden",
      "../outside/update.txt",
    ]) {
      expect(resolveWorkingFolderFileChoice(root, name), name).toEqual({
        kind: "file-unavailable",
      });
      expect(readTermsUpdateFile(root, name), name).toEqual({
        kind: "file-unavailable",
      });
    }
  });

  test("a link to the key file, alcove.yaml, a dot file or a file in a subfolder is unavailable and not read", () => {
    const root = scratchDir("terms-update-choice");
    fs.writeFileSync(path.join(root, ".alcove.key"), '{"secret":"KEY"}');
    fs.writeFileSync(path.join(root, "alcove.yaml"), "linkage_terms: {}\n");
    fs.writeFileSync(path.join(root, ".hidden"), UPDATE);
    fs.mkdirSync(path.join(root, "inbox"));
    fs.writeFileSync(path.join(root, "inbox", "nested.txt"), UPDATE);
    const links = {
      "key.txt": ".alcove.key",
      "config.txt": "alcove.yaml",
      "hidden.txt": ".hidden",
      "nested.txt": path.join("inbox", "nested.txt"),
    };
    for (const [link, target] of Object.entries(links))
      fs.symlinkSync(path.join(root, target), path.join(root, link));
    for (const link of Object.keys(links)) {
      expect(isWorkingFolderFileChoice(link), link).toBe(true);
      expect(resolveWorkingFolderFileChoice(root, link), link).toEqual({
        kind: "file-unavailable",
      });
      expect(readTermsUpdateFile(root, link), link).toEqual({
        kind: "file-unavailable",
      });
    }
  });

  test("a link to a file at the top of the folder resolves to that file and is read as its text", () => {
    const root = scratchDir("terms-update-choice");
    fs.writeFileSync(path.join(root, "from-partner.txt"), `${UPDATE}\n`);
    fs.symlinkSync(
      path.join(root, "from-partner.txt"),
      path.join(root, "linked.txt"),
    );
    expect(resolveWorkingFolderFileChoice(root, "linked.txt")).toEqual({
      kind: "file",
      path: path.join(fs.realpathSync(root), "from-partner.txt"),
    });
    expect(readTermsUpdateFile(root, "linked.txt")).toEqual({
      kind: "text",
      update: `${UPDATE}\n`,
    });
  });

  test("is read as its text, bytes as written", () => {
    const root = scratchDir("terms-update-choice");
    fs.writeFileSync(path.join(root, "from-partner.txt"), `\n  ${UPDATE}\r\n`);
    expect(readTermsUpdateFile(root, "from-partner.txt")).toEqual({
      kind: "text",
      update: `\n  ${UPDATE}\r\n`,
    });
  });

  test("a file the console may not read is unreadable, not unavailable", () => {
    const root = scratchDir("terms-update-choice");
    const file = path.join(root, "from-partner.txt");
    fs.writeFileSync(file, UPDATE);
    fs.chmodSync(file, 0o000);
    let readable = true;
    try {
      fs.accessSync(file, fs.constants.R_OK);
    } catch {
      readable = false;
    }
    expect(resolveWorkingFolderFileChoice(root, "from-partner.txt")).toEqual({
      kind: "file",
      path: path.join(fs.realpathSync(root), "from-partner.txt"),
    });
    expect(readTermsUpdateFile(root, "from-partner.txt")).toEqual(
      readable ? { kind: "text", update: UPDATE } : { kind: "file-unreadable" },
    );
    expect(readTermsUpdateFile(root, "missing.txt")).toEqual({
      kind: "file-unavailable",
    });
    fs.chmodSync(file, 0o600);
  });

  test("the read bound is a paste's: a file at it is read, one byte over it is too large", () => {
    const root = scratchDir("terms-update-choice");
    fs.writeFileSync(
      path.join(root, "at-bound.txt"),
      "A".repeat(MAX_TERMS_UPDATE_TEXT_LENGTH),
    );
    fs.writeFileSync(
      path.join(root, "over-bound.csv"),
      "A".repeat(MAX_TERMS_UPDATE_TEXT_LENGTH + 1),
    );
    const atBound = readTermsUpdateFile(root, "at-bound.txt");
    expect(atBound.kind).toBe("text");
    expect(atBound.kind === "text" ? atBound.update.length : 0).toBe(
      MAX_TERMS_UPDATE_TEXT_LENGTH,
    );
    expect(readTermsUpdateFile(root, "over-bound.csv")).toEqual({
      kind: "file-too-large",
    });
    expect(resolveWorkingFolderFileChoice(root, "over-bound.csv").kind).toBe(
      "file",
    );
    expect(MAX_TERMS_UPDATE_TEXT_LENGTH).toBe(
      2 * MAX_ENCODED_TERMS_UPDATE_LENGTH,
    );
  });
});

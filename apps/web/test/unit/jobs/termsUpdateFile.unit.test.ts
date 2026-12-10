import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import { MAX_ENCODED_TERMS_UPDATE_LENGTH } from "@alcove/core";

import {
  MAX_TERMS_UPDATE_TEXT_LENGTH,
  TERMS_UPDATE_FILE_NAME_PATTERN,
} from "@jobContract/termsUpdate";
import {
  isTermsUpdateFileChoice,
  readTermsUpdateFile,
  resolveTermsUpdateFile,
  termsUpdateFileName,
  writeTermsUpdateFile,
} from "@jobs/termsUpdateFile";

import { trackScratchDirs } from "../../utils/jobFixtures";

const { scratchDir, cleanup: removeScratchDirs } = trackScratchDirs();

afterEach(() => {
  removeScratchDirs();
});

const UPDATE = "eyJraW5kIjoidGVybXMtdXBkYXRlIn0.bWFjLXRhZw";
const MADE_AT = new Date("2026-12-09T18:33:07.512Z");

describe("the file a made terms update is written to", () => {
  test("is named for the UTC second it was made", () => {
    expect(termsUpdateFileName(MADE_AT)).toBe(
      "terms-update-20261209T183307Z.txt",
    );
    expect(
      TERMS_UPDATE_FILE_NAME_PATTERN.test(termsUpdateFileName(MADE_AT)),
    ).toBe(true);
  });

  test("holds the update and nothing else, owner-only", () => {
    const root = scratchDir("terms-update-file");
    expect(writeTermsUpdateFile(root, UPDATE, MADE_AT)).toEqual({
      name: "terms-update-20261209T183307Z.txt",
      written: true,
    });
    const filePath = path.join(root, "terms-update-20261209T183307Z.txt");
    expect(fs.readFileSync(filePath, "utf8")).toBe(UPDATE);
    expect(fs.statSync(filePath).mode & 0o777).toBe(0o600);
  });

  test("a second update in the same second is not written and leaves the first", () => {
    const root = scratchDir("terms-update-file");
    writeTermsUpdateFile(root, UPDATE, MADE_AT);
    expect(
      writeTermsUpdateFile(
        root,
        "c2Vjb25k.bWFj",
        new Date("2026-12-09T18:33:07.999Z"),
      ),
    ).toEqual({
      name: "terms-update-20261209T183307Z.txt",
      written: false,
      reason: "exists",
    });
    expect(
      fs.readFileSync(
        path.join(root, "terms-update-20261209T183307Z.txt"),
        "utf8",
      ),
    ).toBe(UPDATE);
  });

  test("never writes through a link at the name", () => {
    const root = scratchDir("terms-update-file");
    const outside = path.join(scratchDir("outside"), "target.txt");
    fs.symlinkSync(outside, path.join(root, termsUpdateFileName(MADE_AT)));
    expect(writeTermsUpdateFile(root, UPDATE, MADE_AT)).toMatchObject({
      written: false,
      reason: "exists",
    });
    expect(fs.existsSync(outside)).toBe(false);
  });

  test.skipIf(process.getuid?.() === 0)(
    "a folder the console may not write answers not-permitted",
    () => {
      const root = scratchDir("terms-update-file");
      fs.chmodSync(root, 0o500);
      expect(writeTermsUpdateFile(root, UPDATE, MADE_AT)).toEqual({
        name: "terms-update-20261209T183307Z.txt",
        written: false,
        reason: "not-permitted",
      });
    },
  );

  test("a folder that is gone answers failed", () => {
    const root = path.join(scratchDir("terms-update-file"), "missing");
    expect(writeTermsUpdateFile(root, UPDATE, MADE_AT)).toMatchObject({
      written: false,
      reason: "failed",
    });
  });
});

describe("a terms update file the operator chose", () => {
  test("only a name without a leading dot that is not the console's own is a choice", () => {
    expect(isTermsUpdateFileChoice("terms-update.txt")).toBe(true);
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
      expect(isTermsUpdateFileChoice(name), name).toBe(false);
  });

  test("resolves to its real path in the folder", () => {
    const root = scratchDir("terms-update-choice");
    fs.writeFileSync(path.join(root, "from-partner.txt"), `${UPDATE}\n`);
    expect(resolveTermsUpdateFile(root, "from-partner.txt")).toEqual({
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
      expect(resolveTermsUpdateFile(root, name), name).toEqual({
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
      expect(isTermsUpdateFileChoice(link), link).toBe(true);
      expect(resolveTermsUpdateFile(root, link), link).toEqual({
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
    expect(resolveTermsUpdateFile(root, "linked.txt")).toEqual({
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
    expect(resolveTermsUpdateFile(root, "from-partner.txt")).toEqual({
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
    expect(resolveTermsUpdateFile(root, "over-bound.csv").kind).toBe("file");
    expect(MAX_TERMS_UPDATE_TEXT_LENGTH).toBe(
      2 * MAX_ENCODED_TERMS_UPDATE_LENGTH,
    );
  });
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { expect, test } from "vitest";

import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import { openInputSource } from "../../../src/util/dataIo";
import { InputNotFoundError } from "../../../src/util/exit";

test("openInputSource: a missing input that is a URL is not repeated", () => {
  let thrown: unknown;
  try {
    openInputSource("sfpt://alice:hunter2@host.example/drop");
  } catch (err) {
    thrown = err;
  }
  expect(thrown).toBeInstanceOf(InputNotFoundError);
  const rendered = sanitizeErrorForDisplay(thrown);
  expect(rendered).toBe(
    "The input given is not the name of a file Alcove can read. Name a file " +
      "on this computer.",
  );
  expect(rendered).not.toContain("alice");
  expect(rendered).not.toContain("hunter2");
});

test("openInputSource: a missing file is named with the folder it belongs in", () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-data-io-"));
  try {
    const refusal = (input: string): string => {
      try {
        openInputSource(input);
      } catch (err) {
        return sanitizeErrorForDisplay(err);
      }
      throw new Error("a missing input was opened");
    };
    expect(refusal(path.join(folder, "in.csv"))).toBe(
      `The folder "${folder}" has no file named in.csv. Put your input there ` +
        "as in.csv, or name another file.",
    );
    const inner = path.join(folder, "gone");
    expect(refusal(path.join(inner, "in.csv"))).toBe(
      `There is no folder "${inner}". Create or mount it and put your input ` +
        "there as in.csv, or name another file.",
    );
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

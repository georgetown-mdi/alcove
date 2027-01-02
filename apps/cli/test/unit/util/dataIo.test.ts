import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { expect, test } from "vitest";

import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import { mayHoldSecret, openInputSource } from "../../../src/util/dataIo";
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

test.each([
  " sftp://user:SECRETZ@host:99999999/x",
  "<sftp://user:SECRETZ@host/x>",
  "sftp:/user:SECRETZ@host/x",
  "sftp//user:SECRETZ@host/x",
  "user:SECRETZ@host/x",
  "u:SECRETZ@host/x",
  "sftp//u:SECRETZ@host/x",
  "user:SEC\nRETZ@host/x",
  "a".repeat(200),
])("mayHoldSecret: %j may hold one", (input) => {
  expect(mayHoldSecret(input)).toBe(true);
});

test.each([
  "C:\\Users\\me@agency\\data.csv",
  "C:/Users/me@agency/data.csv",
  "me@agency/data.csv",
  "me@agency/2026:data.csv",
  "data:2026.csv",
  "a".repeat(199),
])("mayHoldSecret: the file name %j does not", (input) => {
  expect(mayHoldSecret(input)).toBe(false);
});

test("openInputSource: a missing Windows path holding an @ is named", () => {
  const input = "C:\\Users\\me@agency\\data.csv";
  let thrown: unknown;
  try {
    openInputSource(input);
  } catch (err) {
    thrown = err;
  }
  expect(thrown).toBeInstanceOf(InputNotFoundError);
  expect(sanitizeErrorForDisplay(thrown)).toContain("data.csv");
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

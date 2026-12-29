import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { withOwnPathMarked } from "../src/ownPathError.ts";

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-own-path-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function raised(act: () => void): NodeJS.ErrnoException {
  try {
    act();
  } catch (error) {
    return error as NodeJS.ErrnoException;
  }
  throw new Error("nothing was raised");
}

describe("withOwnPathMarked", () => {
  test("shows the path a file system call failed on as typed", () => {
    const missing = path.join(dir, "a\\b.txt");
    const error = raised(() => fs.readFileSync(missing));
    expect(sanitizeErrorForDisplay(withOwnPathMarked(error))).toBe(
      `ENOENT: no such file or directory, open '${missing}'`,
    );
  });

  test("shows both paths of a rename as typed", () => {
    const from = path.join(dir, "a\\b.txt");
    const to = path.join(dir, "a\\c.txt");
    const error = raised(() => fs.renameSync(from, to));
    expect(sanitizeErrorForDisplay(withOwnPathMarked(error))).toBe(
      `ENOENT: no such file or directory, rename '${from}' -> '${to}'`,
    );
  });

  test("escapes the rest of the message", () => {
    const error = Object.assign(new Error("the server said x\\y at C:\\a"), {
      path: "C:\\a",
    });
    expect(sanitizeErrorForDisplay(withOwnPathMarked(error))).toBe(
      "the server said x\\\\y at C:\\a",
    );
  });

  test.each([
    ["no path", new Error("at C:\\a")],
    ["a path its message does not name", { path: "C:\\b" }],
    ["an empty path", { path: "" }],
  ])("leaves an error with %s escaped whole", (_label, fields) => {
    const error = Object.assign(new Error("at C:\\a"), fields);
    expect(sanitizeErrorForDisplay(withOwnPathMarked(error))).toBe(
      "at C:\\\\a",
    );
  });

  test("returns a value that is no error as it stands", () => {
    expect(withOwnPathMarked("C:\\a")).toBe("C:\\a");
  });
});

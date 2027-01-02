import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  messageWithOperatorText,
  operatorSuppliedText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  errnoClause,
  isSystemCallError,
  namesOwnPath,
  withOwnPathMarked,
} from "../src/ownPathError.ts";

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

describe("errnoClause", () => {
  test.each([
    ["EACCES", " (permission denied, EACCES)"],
    ["ENOENT", " (no such file or directory, ENOENT)"],
    ["EROFS", " (read-only file system, EROFS)"],
    ["ENOTSUP", " (operation not supported, ENOTSUP)"],
    ["ERR_FS_FILE_TOO_LARGE", " (ERR_FS_FILE_TOO_LARGE)"],
  ])("states %s as%s, taking nothing from the message", (code, clause) => {
    const error = Object.assign(new Error(`${code}: in words, open 'a\\b'`), {
      code,
    });
    expect(errnoClause(error)).toBe(clause);
  });

  test.each([
    ["an error with no code", new Error("failed on a\\b")],
    ["a code that is no string", { code: 5 }],
    ["nothing", undefined],
    ["null", null],
  ])("states nothing for %s", (_label, failure) => {
    expect(errnoClause(failure)).toBe("");
  });
});

describe("namesOwnPath", () => {
  test("is true where a marked part is the path", () => {
    expect(
      namesOwnPath(
        messageWithOperatorText`file ${operatorSuppliedText("a\\b")} failed`,
        "a\\b",
      ),
    ).toBe(true);
  });

  test.each([
    ["holds the path's letters unmarked", messageWithOperatorText`whoami`],
    [
      "marks a longer path",
      messageWithOperatorText`file ${operatorSuppliedText("/d/a")} failed`,
    ],
  ])("is false of a message that %s", (_label, message) => {
    expect(namesOwnPath(message, "a")).toBe(false);
  });
});

describe("isSystemCallError", () => {
  test("is true of a failed file system call", () => {
    expect(
      isSystemCallError(raised(() => fs.readFileSync(path.join(dir, "no")))),
    ).toBe(true);
  });

  test("is true of a failed socket call", () => {
    expect(
      isSystemCallError(
        Object.assign(new Error("connect ECONNREFUSED"), {
          code: "ECONNREFUSED",
          syscall: "connect",
        }),
      ),
    ).toBe(true);
  });

  test.each([
    ["an error with no code", new Error("x")],
    [
      "a program that did not start",
      Object.assign(new Error("spawnSync whoami ENOENT"), {
        code: "ENOENT",
        syscall: "spawnSync whoami",
      }),
    ],
    ["a value that is no error", { code: "EACCES", syscall: "open" }],
  ])("is false of %s", (_label, failure) => {
    expect(isSystemCallError(failure)).toBe(false);
  });
});

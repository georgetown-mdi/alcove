import { describe, expect, test } from "vitest";

import { joinFileSyncPath } from "../../src/internal/connection/fileSyncPath.ts";

describe("joinFileSyncPath", () => {
  test("keeps a name relative in the login directory", () => {
    expect(joinFileSyncPath("", "hello.json")).toBe("hello.json");
  });

  test("joins under a directory, the root, and a drive root", () => {
    expect(joinFileSyncPath("drop", "x")).toBe("drop/x");
    expect(joinFileSyncPath("/srv/drop", "x")).toBe("/srv/drop/x");
    expect(joinFileSyncPath("/", "x")).toBe("/x");
    expect(joinFileSyncPath("C:/", "x")).toBe("C:/x");
  });
});

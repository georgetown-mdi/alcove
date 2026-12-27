import { afterEach, describe, expect, test } from "vitest";
import type { FileDropConnectionConfig } from "@alcove/connection-settings/connection";

import { connectionFromURL } from "../../src/connectionFromUrl";
import { diffConnectionAgainstTarget } from "../../src/reconcile";
import { setPlatform } from "../stubPlatform";

let restorePlatform: (() => void) | undefined;

afterEach(() => {
  restorePlatform?.();
  restorePlatform = undefined;
});

const kept = (
  folders: Omit<FileDropConnectionConfig, "channel">,
): FileDropConnectionConfig => ({ channel: "filedrop", ...folders });

describe("a kept file-drop folder on Windows", () => {
  test.each([
    ["\\\\FileSrv\\share\\folder", "file://FileSrv/share/folder"],
    ["\\\\FILESRV\\Share\\Folder", "file://filesrv/share/folder"],
    ["c:\\share\\drop", "file:///C:/share/drop"],
  ])("takes %s against %s", (path, url) => {
    restorePlatform = setPlatform("win32");
    const target = connectionFromURL(new URL(url), {});
    expect(diffConnectionAgainstTarget(kept({ path }), target)).toEqual({
      conflicts: [],
      warnings: [],
    });
  });

  test("takes a split pair that differs only in letter case", () => {
    restorePlatform = setPlatform("win32");
    const target = connectionFromURL(new URL("file://FileSrv/share/In"), {
      options: { retainFiles: true },
      server: { outboundPath: "d:\\Share\\Out" },
    });
    const existing = kept({
      inboundPath: "\\\\FileSrv\\share\\in",
      outboundPath: "D:\\share\\out",
    });
    expect(diffConnectionAgainstTarget(existing, target).conflicts).toEqual([]);
  });

  test("still refuses a different folder", () => {
    restorePlatform = setPlatform("win32");
    const target = connectionFromURL(
      new URL("file://FileSrv/share/folder"),
      {},
    );
    const { conflicts } = diffConnectionAgainstTarget(
      kept({ path: "\\\\FileSrv\\share\\Other" }),
      target,
    );
    expect(conflicts).toEqual([
      {
        field: "connection.path",
        existing: '"\\\\FileSrv\\share\\Other"',
        incoming: '"\\\\filesrv\\share\\folder"',
      },
    ]);
  });
});

describe("a kept file-drop folder off Windows", () => {
  test("refuses folders that differ only in letter case", () => {
    restorePlatform = setPlatform("linux");
    const target = connectionFromURL(new URL("file:///mnt/share/drop"), {});
    const { conflicts } = diffConnectionAgainstTarget(
      kept({ path: "/mnt/Share/drop" }),
      target,
    );
    expect(conflicts.map((conflict) => conflict.field)).toEqual([
      "connection.path",
    ]);
  });
});

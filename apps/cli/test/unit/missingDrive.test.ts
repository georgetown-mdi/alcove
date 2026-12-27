import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";

import { problemsReport } from "../../src/commands/check";
import { runMountChecks } from "../../src/doctor/mount";
import { driveRoots, missingDrive } from "../../src/missingDrive";
import { renderFailureForOperator } from "../../src/util/exit";
import { setPlatform } from "../stubPlatform";

const FOLDER = "V:\\folder";
const UNC_FOLDER = "\\\\server\\share\\folder";
const STEP =
  "use the folder's network path, such as \\\\server\\share\\folder, since a " +
  "scheduled task does not have the drives you connected; or reconnect the " +
  "drive.";

/** What `doctor mount`, the exchange, and `alcove check` say of `folder`. */
function reports(folder: string) {
  const mount = runMountChecks(folder, { marker: "", token: "" }).checks[0];
  const cause = {
    kind: "folder-missing",
    path: folder,
    code: "ENOENT",
  } as const;
  return {
    mount,
    exchange: renderFailureForOperator(
      markFailureCause(new Error(failureCauseSentence(cause)), cause),
    ),
    check: problemsReport("alcove.yaml", [
      {
        setting: "connection.path",
        cause: { kind: "folderMissing", path: folder },
        remedy: { kind: "mountFolder", folder },
      },
    ]),
  };
}

let restorePlatform: (() => void) | undefined;

function onPlatform(platform: NodeJS.Platform, driveIsThere: boolean) {
  restorePlatform = setPlatform(platform);
  return vi.spyOn(driveRoots, "exists").mockReturnValue(driveIsThere);
}

afterEach(() => {
  restorePlatform?.();
  restorePlatform = undefined;
  vi.restoreAllMocks();
});

describe("a folder on a drive Windows does not have", () => {
  let exists: ReturnType<typeof onPlatform>;
  beforeEach(() => {
    exists = onPlatform("win32", false);
  });

  test("doctor mount names the drive and the network path", () => {
    const { mount } = reports(FOLDER);
    expect(exists).toHaveBeenCalledWith("V:\\");
    expect(mount.summary).toBe(`${FOLDER} could not be read (ENOENT).`);
    expect(mount.meaning).toBe("this session has no drive V:.");
    expect(mount.action).toBe(STEP);
  });

  test("the exchange says the same", () => {
    expect(reports(FOLDER).exchange).toContain(
      "This session has no drive V:. " + `U${STEP.slice(1)} Then run again.`,
    );
  });

  test("the configuration check says the same", () => {
    const { check } = reports(FOLDER);
    expect(check).toContain(" This session has no drive V:.\n");
    expect(check).toContain(`To fix, ${STEP}`);
  });

  test("the drive letter is read in either case and with either slash", () => {
    expect(missingDrive("v:/folder")).toBe("V:");
    expect(missingDrive("V:")).toBe("V:");
  });
});

describe("every other missing folder keeps its text", () => {
  test.each([
    ["on a drive that is there", "win32", true, FOLDER],
    ["on a network path", "win32", false, UNC_FOLDER],
    ["outside Windows, in a folder named V:", "linux", false, "V:/folder"],
  ] as const)("%s", (_name, platform, driveIsThere, folder) => {
    onPlatform(platform, driveIsThere);
    const { mount, exchange, check } = reports(folder);
    expect(mount.meaning).toContain("the folder the exchange runs in");
    expect(mount.action).toContain("check the path");
    expect(exchange).toContain(
      "Create or mount the folder, or correct its path, then run again.",
    );
    expect(check).toContain("so this process can reach it");
    expect(`${exchange}${check}`).not.toContain("no drive");
  });
});

test("a drive root that is there is found, and one that is not is not", () => {
  expect(driveRoots.exists(process.cwd())).toBe(true);
  expect(driveRoots.exists("/alcove-no-such-root")).toBe(false);
});

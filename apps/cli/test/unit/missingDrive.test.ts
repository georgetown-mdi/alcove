import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";

import { getLogger } from "@alcove/untrusted-text/logger";

import { problemsReport } from "../../src/commands/check";
import { buildTemplateData } from "../../src/commands/init";
import {
  FILE_URL_SOURCE,
  markFolderSource,
} from "../../src/connection/folderSources";
import { nodeMountFs, runMountChecks } from "../../src/doctor/mount";
import { preflightKeyFilePath } from "../../src/keyFilePreflight";
import { driveRoots, missingDrive } from "../../src/missingDrive";
import { openInputSource } from "../../src/util/dataIo";
import {
  exitCodeForError,
  renderFailureForOperator,
} from "../../src/util/exit";
import { setPlatform } from "../stubPlatform";

const FOLDER = "V:\\folder";
const UNC_FOLDER = "\\\\server\\share\\folder";
const stepFor = (what: string, example: string, within = "") =>
  `check the drive letter${within}. For ${what}, use its network path, such ` +
  `as ${example}.`;
const FOLDER_EXAMPLE = "\\\\server\\share\\folder";
const URL_EXAMPLE = "file://server/share/folder";
const STEP = stepFor("a network folder", FOLDER_EXAMPLE);

const sentence = (text: string) => text[0].toUpperCase() + text.slice(1);

function missingFolder(folder: string): Error {
  const cause = {
    kind: "folder-missing",
    path: folder,
    code: "ENOENT",
  } as const;
  return markFailureCause(new Error(failureCauseSentence(cause)), cause);
}

/** What `alcove check` prints for a problem remedied by mounting `folder`. */
function checkReport(
  kind: "folderMissing" | "fileMissing" | "folderUnreachable",
  path: string,
  folder = path,
): string {
  return problemsReport("alcove.yaml", [
    {
      setting: "connection.path",
      cause: { kind, path },
      remedy: { kind: "mountFolder", folder },
    },
  ]);
}

const missingFolderFs = {
  ...nodeMountFs,
  readDirectory: () => {
    throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  },
};

/** What `doctor mount`, the exchange, and `alcove check` say of a `folder` the
 * system reports as not there. Real Windows answers a network path on a server
 * it cannot reach with an error of its own (doctorMount.test.ts). */
function reports(folder: string) {
  return {
    mount: runMountChecks(folder, { marker: "", token: "" }, missingFolderFs)
      .checks[0],
    exchange: renderFailureForOperator(missingFolder(folder)),
    check: checkReport("folderMissing", folder),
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
    expect(mount.summary).toBe(
      `${FOLDER} could not be read (no such file or directory, ENOENT).`,
    );
    expect(mount.meaning).toBe("this session has no drive V:.");
    expect(mount.action).toBe(STEP);
  });

  test.each([
    ["no recorded source", undefined, "the folder's path", FOLDER_EXAMPLE],
    ["a setting", "connection.path", "connection.path", FOLDER_EXAMPLE],
    ["--outbound-path", "--outbound-path", "--outbound-path", FOLDER_EXAMPLE],
    ["a file:// URL", FILE_URL_SOURCE, "the file:// URL", URL_EXAMPLE],
  ])("the exchange names what to check: %s", (_name, source, named, path) => {
    const err = missingFolder(FOLDER);
    if (source !== undefined) markFolderSource(err, source);
    expect(renderFailureForOperator(err)).toContain(
      "This session has no drive V:. " +
        `${sentence(stepFor("a network folder", path, ` in ${named}`))} ` +
        "Then run again.",
    );
  });

  test("the configuration check says the same", () => {
    const { check } = reports(FOLDER);
    expect(check).toContain(" This session has no drive V:.\n");
    expect(check).toContain(`To fix, ${STEP}`);
  });

  test("a file on the drive is asked for by a file's network path", () => {
    const check = checkReport(
      "fileMissing",
      "V:/secrets/sftp-password.txt",
      "V:/secrets",
    );
    expect(check).toContain(" This session has no drive V:.\n");
    expect(check).toContain(
      `To fix, ${stepFor("a file in a network folder", `${FOLDER_EXAMPLE}\\file`)}`,
    );
    expect(check).not.toContain("mount");
  });

  const FILE_REPORT =
    "This session has no drive V:. " +
    sentence(stepFor("a file in a network folder", `${FOLDER_EXAMPLE}\\file`));

  const failureOf = async (run: () => unknown): Promise<unknown> => {
    try {
      await run();
    } catch (err) {
      return err;
    }
    throw new Error("expected a failure");
  };

  test("a run says the same of its input file, and still exits 66", async () => {
    const input = "V:/in/input.csv";
    const err = await failureOf(() => openInputSource(input));
    expect(renderFailureForOperator(err)).toContain(
      `${input} does not exist. ${FILE_REPORT}`,
    );
    expect(exitCodeForError(err)).toBe(66);
    expect(
      renderFailureForOperator(
        await failureOf(() => buildTemplateData(input, "Agency A")),
      ),
    ).toContain(`${input} does not exist. ${FILE_REPORT}`);
  });

  test("a run says the same of its key file, not to make a new shared secret", () => {
    const cause = {
      kind: "key-file-unusable",
      path: "V:\\keys\\.alcove.key",
      problem: "missing",
    } as const;
    const report = renderFailureForOperator(
      markFailureCause(new Error(failureCauseSentence(cause)), cause),
    );
    expect(report).toContain(FILE_REPORT);
    expect(report).not.toContain("alcove invite");
    expect(report).not.toContain("invitation");
  });

  test("a key file to be written there is refused the same way", async () => {
    const keyFile = "V:/keys/.alcove.key";
    const err = await failureOf(() =>
      preflightKeyFilePath(keyFile, getLogger("test")),
    );
    expect(renderFailureForOperator(err)).toContain(
      `key file parent directory V:/keys does not exist. ${FILE_REPORT}`,
    );
    expect(exitCodeForError(err)).toBe(64);
  });

  test("a drive that did not answer in time is not asked about", () => {
    expect(checkReport("folderUnreachable", FOLDER)).not.toContain("no drive");
    expect(exists).not.toHaveBeenCalled();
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

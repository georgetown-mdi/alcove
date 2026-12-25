import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import {
  bootSftpCredentialScratchDir,
  registerJobManagerShutdown,
} from "@jobs/index";
import { createWorkdir, generateJobId, writeJobFile } from "@jobs/workdir";
import {
  materializeSftpCredential,
  removeOwnSftpCredentialScratchDir,
  resolveSftpCredentialScratchDir,
  setupSftpCredentialScratchDir,
} from "@jobs/sftpScratch";
import { JOB_SFTP_CREDENTIAL_DIR_ENV } from "@jobs/jobEnv";

import { createCloseHooks } from "../../../src/server/shutdown";

import { stubIcacls } from "../../utils/stubIcacls";
import { stubPlatform } from "../../utils/stubPlatform";

import type { IcaclsRun } from "../../utils/stubIcacls";

// The platform and icacls are stubbed, so these show what the console asks
// Windows for and which folders it removes. What the access list then grants
// is scripts/packaged-console-smoke.mjs's to show.

const { scratchDir, cleanup } = trackScratchDirs();

let icaclsRuns: () => Array<IcaclsRun>;

beforeEach(() => {
  stubPlatform("win32");
  icaclsRuns = stubIcacls(scratchDir("windows-icacls"));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  globalThis.jobSftpCredentialScratchDir = undefined;
  cleanup();
});

/** The id of a process that has ended. */
function endedPid(): number {
  return spawnSync(process.execPath, ["-e", "0"]).pid;
}

/** The file `run` was given was empty as its access list was narrowed to one
 * account. */
function expectNarrowedWhileEmpty(run: IcaclsRun): void {
  expect(run.bytes).toBe(0);
  expect(run.options).toEqual([
    "/inheritance:r",
    "/grant:r",
    expect.stringMatching(/^\S+:\(M\)$/),
  ]);
}

describe("the credential folder on Windows", () => {
  test("defaults to the account's own Alcove folder", () => {
    expect(
      resolveSftpCredentialScratchDir({
        LOCALAPPDATA: "C:\\Users\\op\\AppData\\Local",
      }),
    ).toBe("C:\\Users\\op\\AppData\\Local\\alcove\\sftp-credentials");
  });

  test("does not follow the variable that names the signing folder", () => {
    expect(
      resolveSftpCredentialScratchDir({
        LOCALAPPDATA: "C:\\Users\\op\\AppData\\Local",
        ALCOVE_SIGNING_DIR: "D:\\signing",
      }),
    ).toBe("C:\\Users\\op\\AppData\\Local\\alcove\\sftp-credentials");
  });

  test("is the override where one is set", () => {
    expect(
      resolveSftpCredentialScratchDir({
        LOCALAPPDATA: "C:\\Users\\op\\AppData\\Local",
        [JOB_SFTP_CREDENTIAL_DIR_ENV]: "D:\\credentials",
      }),
    ).toBe("D:\\credentials");
  });

  test("the sweep keeps a running console's credentials and no others", () => {
    const base = scratchDir("windows-sweep");
    const shared = path.join(base, "sftp-credentials");
    const running = path.join(shared, String(process.ppid), "credential");
    const removed = [
      path.join(shared, String(endedPid()), "credential"),
      path.join(shared, String(process.pid), "credential"),
      path.join(shared, "not-a-console", "credential"),
      path.join(shared, "0", "credential"),
    ];
    for (const file of [running, ...removed]) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, "secret");
    }
    fs.writeFileSync(path.join(shared, "loose"), "secret");

    const own = setupSftpCredentialScratchDir(
      shared,
      path.join(base, "data-root"),
      [],
    );

    expect(own).toBe(path.join(shared, String(process.pid)));
    expect(fs.readdirSync(own)).toEqual([]);
    expect(fs.readdirSync(shared).sort()).toEqual(
      [String(process.ppid), String(process.pid)].sort(),
    );
    expect(fs.readFileSync(running, "utf8")).toBe("secret");
  });

  test("a console of another account counts as running", () => {
    const base = scratchDir("windows-sweep-eperm");
    const shared = path.join(base, "sftp-credentials");
    fs.mkdirSync(path.join(shared, "4242"), { recursive: true });
    vi.spyOn(process, "kill").mockImplementation(() => {
      throw Object.assign(new Error("not permitted"), { code: "EPERM" });
    });
    setupSftpCredentialScratchDir(shared, path.join(base, "data-root"), []);
    expect(fs.existsSync(path.join(shared, "4242"))).toBe(true);
  });

  test("the folder shared by every console must be outside the working folder", () => {
    const base = scratchDir("windows-contained");
    // The working folder is another console's subfolder, not this one's.
    expect(() =>
      setupSftpCredentialScratchDir(
        path.join(base, "sftp-credentials"),
        path.join(base, "sftp-credentials", "4242"),
        [],
      ),
    ).toThrow("your working folder");
  });

  test("a pasted credential's access list is narrowed before it is written", () => {
    const own = scratchDir("windows-materialize");
    const file = materializeSftpCredential(own, "hunter2");
    expect(fs.readFileSync(file, "utf8")).toBe("hunter2");
    expect(fs.readdirSync(own)).toEqual([path.basename(file)]);
    const runs = icaclsRuns();
    expect(runs).toHaveLength(1);
    expect(runs[0].file.startsWith(file)).toBe(true);
    expectNarrowedWhileEmpty(runs[0]);
  });

  test("a credential whose access list cannot be narrowed is not kept", () => {
    const own = scratchDir("windows-materialize-refused");
    const failing = scratchDir("windows-icacls-failing");
    fs.writeFileSync(path.join(failing, "icacls"), "#!/bin/sh\nexit 5\n", {
      mode: 0o755,
    });
    vi.stubEnv("PATH", `${failing}${path.delimiter}${process.env.PATH}`);
    expect(() => materializeSftpCredential(own, "hunter2")).toThrow();
    expect(fs.readdirSync(own)).toEqual([]);
  });

  test("the server's close removes this console's credentials alone", async () => {
    const base = scratchDir("windows-close");
    const shared = path.join(base, "sftp-credentials");
    bootSftpCredentialScratchDir({
      VITE_DEPLOYMENT_PROFILE: "console",
      JOB_DATA_ROOT: path.join(base, "data-root"),
      [JOB_SFTP_CREDENTIAL_DIR_ENV]: shared,
    });
    materializeSftpCredential(
      globalThis.jobSftpCredentialScratchDir!,
      "hunter2",
    );
    const other = path.join(shared, String(process.ppid));
    fs.mkdirSync(other);
    const hooks = createCloseHooks();
    registerJobManagerShutdown(hooks, []);

    await hooks.callClose();

    expect(fs.readdirSync(shared)).toEqual([path.basename(other)]);
  });
});

test("elsewhere the close leaves the folder to the container", () => {
  stubPlatform("linux");
  const directory = scratchDir("container-close");
  removeOwnSftpCredentialScratchDir(directory);
  expect(fs.existsSync(directory)).toBe(true);
});

test("a run's files have their access lists narrowed before they are written", async () => {
  const { workdir } = await createWorkdir(
    scratchDir("windows-workdir"),
    generateJobId(),
  );
  const file = await writeJobFile(workdir, ".alcove.key", "secret");
  expect(fs.readFileSync(file, "utf8")).toBe("secret");
  expect(fs.readdirSync(workdir)).toEqual([".alcove.key"]);
  const runs = icaclsRuns();
  expect(runs).toHaveLength(1);
  expectNarrowedWhileEmpty(runs[0]);
});

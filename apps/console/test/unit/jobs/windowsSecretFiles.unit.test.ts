import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import {
  WorkingFolderFilesRefusedError,
  createWorkingFolderConfiguration,
} from "@jobs/workingFolderExchangeFiles";
import {
  bootSftpCredentialScratchDir,
  registerJobManagerShutdown,
} from "@jobs/index";
import { createWorkdir, generateJobId, writeJobFile } from "@jobs/workdir";
import {
  materializeSftpCredential,
  resolveSftpCredentialScratchDir,
  setupSftpCredentialScratchDir,
  sweepPastedCredentials,
} from "@jobs/sftpScratch";
import {
  runPastedTermsApply,
  runPastedTermsPreview,
} from "@jobs/pastedTermsApply";
import { AuthoredResources } from "@jobs/authoredResources";
import { JOB_SFTP_CREDENTIAL_DIR_ENV } from "@jobs/jobEnv";
import { validateSuppliedCredential } from "@jobs/sftpServer";

import { createCloseHooks } from "../../../src/server/shutdown";

import {
  loggedWarnings,
  refuseRecordWrite,
} from "../../utils/credentialWarnings";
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

/** Run `work` as the console whose process id is `pid`. */
function asConsole(pid: number, work: () => void): void {
  const own = Object.getOwnPropertyDescriptor(process, "pid")!;
  Object.defineProperty(process, "pid", { ...own, value: pid });
  try {
    work();
  } finally {
    Object.defineProperty(process, "pid", own);
  }
}

/** `runs` narrowed to one account the folder the file at a path that starts
 * with `destination` was created in, and then that file, each while empty. */
function expectNarrowedWhileEmpty(
  runs: Array<IcaclsRun>,
  destination: string,
): void {
  const narrowed = (kind: IcaclsRun["kind"], grant: RegExp) => ({
    kind,
    held: 0,
    options: ["/inheritance:r", "/grant:r", expect.stringMatching(grant)],
  });
  expect(runs).toMatchObject([
    narrowed("folder", /^\S+:\(OI\)\(M\)$/),
    narrowed("file", /^\S+:\(M\)$/),
  ]);
  const [folder, file] = runs;
  expect(folder.target.startsWith(destination)).toBe(true);
  expect(path.dirname(file.target)).toBe(folder.target);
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
    ];
    const notMadeByAConsole = [
      path.join(shared, "not-a-console", "credential"),
      path.join(shared, "0", "credential"),
    ];
    for (const file of [running, ...removed, ...notMadeByAConsole]) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, "secret");
    }
    fs.writeFileSync(path.join(shared, "loose"), "secret");

    expect(
      setupSftpCredentialScratchDir(shared, path.join(base, "data-root"), []),
    ).toBe(shared);

    expect(fs.readdirSync(shared).sort()).toEqual(
      ["0", "not-a-console", String(process.ppid)].sort(),
    );
    for (const file of [running, ...notMadeByAConsole])
      expect(fs.readFileSync(file, "utf8")).toBe("secret");
  });

  test("the folder an ended console's interrupted write left is removed with its subfolder", () => {
    const base = scratchDir("windows-interrupted");
    const shared = path.join(base, "sftp-credentials");
    const [running, ended] = [process.ppid, endedPid()].map((pid) =>
      path.join(shared, String(pid), `${randomUUID()}.tmp.${pid}`),
    );
    for (const folder of [running, ended]) {
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, "alcove.tmp"), "secr");
    }

    setupSftpCredentialScratchDir(shared, path.join(base, "data-root"), []);

    expect(fs.readdirSync(shared)).toEqual([String(process.ppid)]);
    expect(fs.readdirSync(running)).toEqual(["alcove.tmp"]);
  });

  test("a directory inside an ended console's subfolder keeps that subfolder", () => {
    const base = scratchDir("windows-nested");
    const shared = path.join(base, "sftp-credentials");
    const own = path.join(shared, String(endedPid()));
    const nested = path.join(own, "4242", "credential");
    fs.mkdirSync(path.dirname(nested), { recursive: true });
    fs.writeFileSync(nested, "secret");
    fs.writeFileSync(path.join(own, "loose"), "secret");

    setupSftpCredentialScratchDir(shared, path.join(base, "data-root"), []);

    expect(fs.readdirSync(own)).toEqual(["4242"]);
    expect(fs.readFileSync(nested, "utf8")).toBe("secret");
  });

  test("a credential alcove.yaml names outlasts the console that wrote it", () => {
    const base = scratchDir("windows-kept");
    const shared = path.join(base, "sftp-credentials");
    const dataRoot = path.join(base, "data-root");
    fs.mkdirSync(dataRoot);
    const [kept, unnamed] = [randomUUID(), randomUUID()].map((name) =>
      path.join(shared, String(endedPid()), name),
    );
    for (const file of [kept, unnamed]) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, "secret");
    }
    fs.writeFileSync(
      path.join(dataRoot, "alcove.yaml"),
      `connection:\n  channel: sftp\n  server:\n    password: "@${kept}"\n`,
    );

    setupSftpCredentialScratchDir(shared, dataRoot, []);
    sweepPastedCredentials(shared, dataRoot);

    expect(fs.readFileSync(kept, "utf8")).toBe("secret");
    expect(fs.existsSync(unnamed)).toBe(false);
    // The record beside it is this account's alone too.
    expectNarrowedWhileEmpty(icaclsRuns(), `${kept}.`);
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

  test("a copy opened beside a running console counts as naming the credential", () => {
    const base = scratchDir("windows-copy");
    const shared = path.join(base, "sftp-credentials");
    const first = path.join(base, "first");
    const copy = path.join(base, "copy");
    fs.mkdirSync(first);
    const naming = (credential: string) =>
      fs.writeFileSync(
        path.join(first, "alcove.yaml"),
        `connection:\n  channel: sftp\n  server:\n    password: "@${credential}"\n`,
      );
    const credential = materializeSftpCredential(shared, "hunter2");
    naming(credential);
    sweepPastedCredentials(shared, first);
    fs.cpSync(first, copy, { recursive: true });

    // The second console starts and stops while the first still runs.
    asConsole(process.ppid, () => {
      setupSftpCredentialScratchDir(shared, copy, []);
      sweepPastedCredentials(shared, copy);
    });
    naming("/secrets/password.txt");
    sweepPastedCredentials(shared, first);

    expect(fs.readFileSync(credential, "utf8")).toBe("hunter2");
  });

  test("nothing in a running console's subfolder is deleted", () => {
    const base = scratchDir("windows-running");
    const shared = path.join(base, "sftp-credentials");
    const dataRoot = path.join(base, "data-root");
    const running = path.join(shared, String(process.ppid));
    fs.mkdirSync(dataRoot);
    fs.mkdirSync(running, { recursive: true });
    const [named, unnamed] = [randomUUID(), randomUUID()];
    const files = [named, unnamed, `${unnamed}.tmp.12`];
    for (const file of files)
      fs.writeFileSync(path.join(running, file), "secret");
    fs.writeFileSync(
      path.join(dataRoot, "alcove.yaml"),
      `connection:\n  channel: sftp\n  server:\n    password: "@${path.join(running, named)}"\n`,
    );

    setupSftpCredentialScratchDir(shared, dataRoot, []);
    sweepPastedCredentials(shared, dataRoot);

    const left = fs.readdirSync(running);
    expect(left).toEqual(expect.arrayContaining(files));
    // The one file added is the record of the credential alcove.yaml names.
    expect(left.filter((name) => !files.includes(name))).toEqual([
      expect.stringMatching(new RegExp(`^${named}\\.\\d+-\\d+$`)),
    ]);
  });

  test("a running console's credential whose record fails is one to keep", () => {
    const warnings = loggedWarnings();
    const base = scratchDir("windows-running-unnoted");
    const shared = path.join(base, "sftp-credentials");
    const dataRoot = path.join(base, "data-root");
    const name = randomUUID();
    const credential = path.join(shared, String(process.ppid), name);
    fs.mkdirSync(dataRoot);
    fs.mkdirSync(path.dirname(credential), { recursive: true });
    fs.writeFileSync(credential, "secret");
    fs.writeFileSync(
      path.join(dataRoot, "alcove.yaml"),
      `connection:\n  channel: sftp\n  server:\n    password: "@${credential}"\n`,
    );
    refuseRecordWrite(credential);

    setupSftpCredentialScratchDir(shared, dataRoot, []);
    sweepPastedCredentials(shared, dataRoot);

    expect(fs.readdirSync(path.dirname(credential))).toEqual([name]);
    const line =
      `Could not note that ${name} in the console's credential folder is in ` +
      "use (ENOSPC). Keep the file: alcove.yaml names it. The console tries " +
      "again later.";
    expect(warnings()).toEqual([line, line]);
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
    const shared = scratchDir("windows-materialize");
    const own = path.join(shared, String(process.pid));
    const file = materializeSftpCredential(shared, "hunter2");
    expect(fs.readFileSync(file, "utf8")).toBe("hunter2");
    expect(path.dirname(file)).toBe(own);
    expect(fs.readdirSync(own)).toEqual([path.basename(file)]);
    expectNarrowedWhileEmpty(icaclsRuns(), file);
  });

  test("a credential whose access list cannot be narrowed is not kept", () => {
    const shared = scratchDir("windows-materialize-refused");
    const failingRuns = stubIcacls(scratchDir("windows-icacls-failing"), 5);
    expect(() => materializeSftpCredential(shared, "hunter2")).toThrow();
    expect(failingRuns()).toHaveLength(1);
    expect(fs.readdirSync(path.join(shared, String(process.pid)))).toEqual([]);
  });

  test("a path in another console's subfolder is a pasted credential", () => {
    const base = scratchDir("windows-other-console");
    const dataRoot = path.join(base, "data-root");
    fs.mkdirSync(dataRoot);
    const shared = setupSftpCredentialScratchDir(
      path.join(base, "sftp-credentials"),
      dataRoot,
      [],
    );
    const swept = path.join(shared, String(endedPid()), "credential");
    const resources = new AuthoredResources(
      { dataRoot, jobSecretsDir: undefined, credentialScratchDir: shared },
      {
        rendezvousLegs: () => [],
        openedDocument: () => undefined,
        shutdownCompleted: () => false,
      },
    );
    expect(
      resources.namedPastedCredentials({ password: `@${swept}` }, dataRoot),
    ).toEqual([swept]);

    const running = path.join(shared, String(process.ppid), "credential");
    fs.mkdirSync(path.dirname(running));
    fs.writeFileSync(running, "secret");
    expect(() =>
      validateSuppliedCredential(
        "password",
        { kind: "ref", ref: `@${running}` },
        {
          dataRoot,
          rendezvousDirs: [],
          scratchDir: shared,
          identityPaths: [],
        },
      ),
    ).toThrow("belongs to the console");
  });

  test("the server's close removes this console's unnamed credentials alone", async () => {
    const base = scratchDir("windows-close");
    const shared = path.join(base, "sftp-credentials");
    vi.stubEnv("VITE_DEPLOYMENT_PROFILE", "console");
    vi.stubEnv("JOB_DATA_ROOT", path.join(base, "data-root"));
    vi.stubEnv(JOB_SFTP_CREDENTIAL_DIR_ENV, shared);
    bootSftpCredentialScratchDir();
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

test("a run's files have their access lists narrowed before they are written", async () => {
  const { workdir } = await createWorkdir(
    scratchDir("windows-workdir"),
    generateJobId(),
  );
  const file = writeJobFile(workdir, ".alcove.key", "secret");
  expect(fs.readFileSync(file, "utf8")).toBe("secret");
  expect(fs.readdirSync(workdir)).toEqual([".alcove.key"]);
  expectNarrowedWhileEmpty(icaclsRuns(), file);
});

describe("the alcove.yaml of a console's invitation", () => {
  const CONFIG = "connection:\n  channel: webrtc\n";

  test("is created for this user only", () => {
    const root = scratchDir("windows-configuration");
    expect(createWorkingFolderConfiguration(root, CONFIG)).toBe(true);
    const file = path.join(root, "alcove.yaml");
    expect(fs.readFileSync(file, "utf8")).toBe(CONFIG);
    expect(fs.readdirSync(root)).toEqual(["alcove.yaml"]);
    expectNarrowedWhileEmpty(icaclsRuns(), file);
  });

  test("is not kept where its access list cannot be narrowed", () => {
    const root = scratchDir("windows-configuration-refused");
    const failingRuns = stubIcacls(scratchDir("windows-icacls-failing"), 5);
    expect(() => createWorkingFolderConfiguration(root, CONFIG)).toThrow(
      new WorkingFolderFilesRefusedError("unwritable"),
    );
    expect(failingRuns()).toHaveLength(1);
    expect(fs.readdirSync(root)).toEqual([]);
  });

  test("is not written over a file already there", () => {
    const root = scratchDir("windows-configuration-present");
    const file = path.join(root, "alcove.yaml");
    fs.writeFileSync(file, "the operator's file\n");
    expect(createWorkingFolderConfiguration(root, CONFIG)).toBe(false);
    expect(fs.readFileSync(file, "utf8")).toBe("the operator's file\n");
    expect(fs.readdirSync(root)).toEqual(["alcove.yaml"]);
  });
});

describe.each([
  ["preview", runPastedTermsPreview, "preview"],
  ["apply", runPastedTermsApply, "applied"],
])("the pasted terms update's file for the %s", (_name, run, succeeded) => {
  /** Run a CLI that records the file it is given on a pasted update, and
   * return the answer, that record, and what is left in the temporary folder.
   * The shared stub CLI waits for the end of its standard input, which stays
   * open on Windows. */
  async function runOnUpdate() {
    const tempRoot = scratchDir("windows-terms-temp");
    const scripts = scratchDir("windows-terms-cli");
    const binaryPath = path.join(scripts, "cli.mjs");
    const record = path.join(scripts, "record.json");
    fs.writeFileSync(
      binaryPath,
      `import fs from "node:fs";
const file = process.argv.at(-1).slice("@".length);
const update = fs.readFileSync(file, "utf8");
fs.writeFileSync(process.env.RECORD, JSON.stringify({ file, update }));
console.log('{"version":1,"otherTerms":[],"stated":[]}');
`,
    );
    const result = await run({
      binaryPath,
      configPath: "/data/alcove.yaml",
      keyPath: "/data/.alcove.key",
      update: "the update",
      cwd: scripts,
      tempRoot,
      childEnv: { RECORD: record },
    });
    return {
      kind: result.kind,
      given: fs.existsSync(record)
        ? (JSON.parse(fs.readFileSync(record, "utf8")) as {
            file: string;
            update: string;
          })
        : undefined,
      left: fs.readdirSync(tempRoot),
    };
  }

  test("is created for this user only, and removed after the child", async () => {
    const { kind, given, left } = await runOnUpdate();
    expect(kind).toBe(succeeded);
    expect(given?.update).toBe("the update");
    expectNarrowedWhileEmpty(icaclsRuns(), given!.file);
    expect(left).toEqual([]);
  });

  test("runs no child and is removed where its access list cannot be narrowed", async () => {
    const failingRuns = stubIcacls(scratchDir("windows-icacls-failing"), 5);
    const { kind, given, left } = await runOnUpdate();
    expect(kind).toBe("failed");
    expect(given).toBeUndefined();
    expect(failingRuns()).toHaveLength(1);
    expect(left).toEqual([]);
  });
});

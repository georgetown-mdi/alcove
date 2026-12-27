import { execFileSync } from "node:child_process";
import fs from "node:fs";
import fsPromises from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import YAML from "yaml";
import {
  CHECK_OUTPUT_VERSION,
  CHECK_PROBLEMS_EXIT_CODE,
  type CheckOutput,
  type CheckProblem,
  type CheckRemedy,
} from "@alcove/cli-contract";
import {
  BESIDE_CONFIGURATION_IDENTITY_FILE_NAME,
  SIGNING_FOLDER_VARIABLE,
  SIGNING_IDENTITY_FILE_NAME,
} from "@alcove/cli-contract/signing-identity-location";
import {
  computeCertificateFingerprint,
  generateSigningIdentity,
  SIGNING_IDENTITY_V2_VERSION,
  SIGNING_IDENTITY_VERSION,
} from "@alcove/core/records/signingIdentity";
import type { SigningIdentity } from "@alcove/core/records/signingIdentity";
import {
  loadSigningIdentity,
  saveSigningIdentity,
} from "@alcove/party-files/signingIdentityFile";

import { buildCli } from "../../../src/cliParser";
import { problemsReport } from "../../../src/commands/check";
import { DEFAULT_CONFIG_PATH } from "../../../src/config";
import { saveKeyFile } from "../../../src/keyFile";
import { IDENTITY_EXAMPLE } from "../../../src/partyIdentity";
import {
  denyDirectoryWrites,
  restoreDirectoryWrites,
} from "../../directoryWriteAccess";
import { captureProcessExit } from "../../exitCapture";
import { captureStdio } from "../../loggingTestSupport";
import { signedReceiptsOffLine } from "../../signedReceiptsOffLine";
import {
  checkStdoutLines,
  pathAsShellWord,
  sharedFolderAsOpened,
} from "../../platformPaths";
import { denyReads, restoreReads } from "../../readAccess";
import { printedCommandWords } from "../../printedCommand";
import {
  configHomeVariables,
  expectNoSigningFolder,
  withConfigHome,
} from "../../signingEnvironment";

const LINKAGE_TERMS = {
  version: "1.0.0",
  identity: "Test Party",
  date: "2025-01-01",
  algorithm: "psi",
  output: { expects_output: true, share_with_partner: false },
  deduplicate: false,
  linkage_fields: [{ name: "ssn", type: "ssn" }],
  linkage_keys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
};

// A process running as root reads and writes whatever its permissions say.
const runsAsRoot = process.getuid?.() === 0;

/** The system's error where it fails a call with `code`. */
function refusedWith(code: string): Error {
  return Object.assign(new Error(`${code}: refused`), { code });
}

let dir: string;
let configFile: string;
let shared: string;
let identity: SigningIdentity;

beforeAll(async () => {
  identity = await generateSigningIdentity(LINKAGE_TERMS.identity, {
    format: "v2",
  });
});

/** Write `written` (this party's identity by default) at `file`, owner-only. */
function writeIdentity(file: string, written: object = identity): void {
  if (written === identity) saveSigningIdentity(file, identity);
  else fs.writeFileSync(file, JSON.stringify(written), { mode: 0o600 });
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-check-"));
  configFile = path.join(dir, "alcove.yaml");
  shared = path.join(dir, "shared");
  fs.mkdirSync(shared);
  saveKeyFile(path.join(dir, ".alcove.key"), {
    sharedSecret: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM",
  });
});

afterEach(() => {
  process.exitCode = undefined;
  fs.rmSync(dir, { recursive: true, force: true });
});

function writeConfig(config: object): void {
  fs.writeFileSync(configFile, YAML.stringify(config));
}

function filedropConfig(connection: object = { path: shared }): object {
  return {
    connection: { channel: "filedrop", ...connection },
    linkage_terms: LINKAGE_TERMS,
  };
}

function certificateConfig(identityFile: string): object {
  return {
    ...filedropConfig(),
    signing: { mode: "certificate", identity_file: identityFile },
  };
}

async function check(...args: string[]): Promise<{
  exit: string;
  exitCode: number | string | null | undefined;
  stdout: string;
  stderr: string;
}> {
  const exitSpy = captureProcessExit();
  const stdio = captureStdio();
  let exit = "";
  let exitCode: number | string | null | undefined;
  try {
    await buildCli([
      "check",
      `--config-file=${configFile}`,
      ...args,
    ]).parseAsync();
  } catch (err) {
    exit = err instanceof Error ? err.message : String(err);
  } finally {
    exitCode = process.exitCode;
    process.exitCode = undefined;
    stdio.restore();
    exitSpy.mockRestore();
  }
  return {
    exit,
    exitCode,
    stdout: stdio.stdoutWrites.join(""),
    stderr: stdio.stderrWrites.join(""),
  };
}

async function checkJson(): Promise<CheckOutput> {
  const { exit, stdout } = await check("--json");
  expect(exit).toBe("");
  expect(stdout.endsWith("\n")).toBe(true);
  expect(stdout.trimEnd().split("\n")).toHaveLength(1);
  return JSON.parse(stdout) as CheckOutput;
}

/** The one problem the configuration has, with the exit code it set. */
async function onlyProblem(): Promise<CheckProblem> {
  const output = await checkJson();
  expect(output.version).toBe(CHECK_OUTPUT_VERSION);
  expect(output.problems).toHaveLength(1);
  return output.problems[0];
}

describe("alcove check, a configuration with no problems", () => {
  test("prints no problems in either form and exits 0", async () => {
    writeIdentity(path.join(dir, "identity.json"));
    writeConfig(certificateConfig("./identity.json"));
    const json = await check("--json");
    expect(json.exitCode).toBeUndefined();
    expect(JSON.parse(json.stdout)).toEqual({
      version: CHECK_OUTPUT_VERSION,
      problems: [],
      signing: { mode: "certificate", identityFile: "./identity.json" },
    });
    const report = await check();
    expect(report.exit).toBe("");
    expect(report.exitCode).toBeUndefined();
    expect(report.stdout).toBe(
      checkStdoutLines(
        `Checked config file ${configFile}: no problems found.`,
        `Signed receipts are on, with the signing key at ${path.join(dir, "identity.json")} (named by signing.identity_file).`,
      ).join("\n"),
    );
  });

  test.each([
    ["no signing block", undefined, { mode: "none" }],
    [
      "signing.mode: none and an identity file",
      { mode: "none", identity_file: "./identity.json" },
      { mode: "none", identityFile: "./identity.json" },
    ],
    [
      "signing.mode: certificate and no identity file",
      { mode: "certificate" },
      { mode: "certificate" },
    ],
  ])(
    "the line states the signing settings of a file with %s",
    async (_file, signing, stated) => {
      writeConfig({ ...filedropConfig(), signing });
      expect((await checkJson()).signing).toEqual(stated);
    },
  );

  test("resolves a relative path against the configuration's folder", async () => {
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-cwd-"));
    const cwd = process.cwd();
    writeIdentity(path.join(dir, "identity.json"));
    writeConfig(certificateConfig("./identity.json"));
    try {
      process.chdir(elsewhere);
      expect((await checkJson()).problems).toEqual([]);
    } finally {
      process.chdir(cwd);
      fs.rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  test.skipIf(process.platform === "win32")(
    "reads a --key-file with a .. after a linked folder through the link",
    async () => {
      const linked = path.join(dir, "a");
      fs.mkdirSync(path.join(linked, "b"), { recursive: true });
      fs.symlinkSync(path.join(linked, "b"), path.join(dir, "alias"));
      fs.renameSync(
        path.join(dir, ".alcove.key"),
        path.join(linked, ".alcove.key"),
      );
      writeConfig(filedropConfig());
      const { stdout } = await check(
        "--json",
        "--key-file",
        `${dir}${path.sep}alias${path.sep}..${path.sep}.alcove.key`,
      );
      expect((JSON.parse(stdout) as CheckOutput).problems).toEqual([]);
    },
  );

  test("does not check a file a run with the other settings does not read", async () => {
    writeConfig({
      ...filedropConfig(),
      signing: { mode: "none", identity_file: "./absent.json" },
    });
    expect((await checkJson()).problems).toEqual([]);
  });
});

describe("alcove check, a Common ID in no linkage key", () => {
  const matched = { role: "linkage", is_payload: false };
  const SSN = { name: "ssn", type: "ssn", ...matched };
  const CIN = { name: "CIN", type: "common_id", ...matched };
  const NOTE =
    'No linkage key uses the Common ID column "CIN"; to match on it, add a ' +
    "key in linkage_terms.linkage_keys in the config file.";
  const TERMS_UPDATE =
    "If your partner has already accepted these terms, then run alcove terms " +
    "update";

  test("ends the report saying so, and is no problem", async () => {
    writeConfig({ ...filedropConfig(), metadata: [SSN, CIN] });
    const report = await check();
    expect(report.exit).toBe("");
    expect(report.exitCode).toBeUndefined();
    expect(report.stdout).toBe(
      checkStdoutLines(
        `Checked config file ${configFile}: no problems found.`,
        signedReceiptsOffLine(configFile),
        NOTE,
        `${TERMS_UPDATE} --config-file=${pathAsShellWord(configFile)}`,
      ).join("\n"),
    );
    expect(await checkJson()).toEqual({
      version: CHECK_OUTPUT_VERSION,
      problems: [],
      signing: { mode: "none" },
    });
  });

  test("names no terms update where a new invitation is needed", async () => {
    fs.rmSync(path.join(dir, ".alcove.key"));
    writeConfig({ ...filedropConfig(), metadata: [SSN, CIN] });
    const { stdout } = await check();
    expect(stdout).toContain(NOTE);
    expect(stdout).not.toContain("terms update");
  });

  test("names the terms update once for several columns", () => {
    const report = problemsReport("alcove.yaml", [], undefined, {}, [
      "CIN",
      "case",
    ]);
    expect(report.match(/^No linkage key uses/gm)).toHaveLength(2);
    expect(report.split("\n").slice(-1)).toEqual([`${TERMS_UPDATE}.`]);
  });

  test("is not said where a key reads the column", async () => {
    writeConfig({
      ...filedropConfig(),
      linkage_terms: {
        ...LINKAGE_TERMS,
        linkage_fields: [{ name: "member", type: "common_id" }],
        linkage_keys: [{ name: "member", elements: [{ field: "member" }] }],
      },
      metadata: [SSN, CIN],
    });
    expect((await check()).stdout).toBe(
      checkStdoutLines(
        `Checked config file ${configFile}: no problems found.`,
        signedReceiptsOffLine(configFile),
      ).join("\n"),
    );
  });

  test("is not said of a configuration that declares no columns", async () => {
    writeConfig(filedropConfig());
    expect((await check()).stdout).toBe(
      checkStdoutLines(
        `Checked config file ${configFile}: no problems found.`,
        signedReceiptsOffLine(configFile),
      ).join("\n"),
    );
  });

  test("escapes the column's name for the terminal", async () => {
    writeConfig({
      ...filedropConfig(),
      metadata: [SSN, { ...CIN, name: "C\u0406N" }],
    });
    const { stdout, stderr } = await check();
    expect(stderr).toBe("");
    expect(stdout).toContain("No linkage key uses the Common ID column");
    expect(stdout).not.toContain("\u0406");
  });
});

describe("alcove check on Windows, a folder's write access", () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;

  beforeEach(() => {
    writeIdentity(path.join(dir, "identity.json"));
  });

  afterEach(() => {
    Object.defineProperty(process, "platform", platform);
  });

  /** The report of `config` with the process saying it is on Windows. */
  async function reportOnWindows(config: object): Promise<string[]> {
    writeConfig(config);
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    return (await check()).stdout.trimEnd().split("\n");
  }

  test("ends the report of a configuration with a shared folder saying it was not checked", async () => {
    expect((await reportOnWindows(filedropConfig())).at(-1)).toBe(
      "Write access to folders was not checked.",
    );
  });

  test("a network folder that fails with an unnamed error is remedied by the account's sign-in", async () => {
    const share = "//host/share/folder";
    const realAccess = fsPromises.access.bind(fsPromises);
    const access = vi
      .spyOn(fsPromises, "access")
      .mockImplementation((target, mode) =>
        target === share
          ? Promise.reject(refusedWith("UNKNOWN"))
          : realAccess(target, mode),
      );
    try {
      const report = await reportOnWindows(filedropConfig({ path: share }));
      expect(report).toContain(
        "  connection.path: This process could not read and write in the folder //host/share/folder.",
      );
      expect(report).toContain(
        "    To fix, run 'alcove doctor mount' on //host/share/folder as the account that will run the exchange. That account needs its own sign-in to the share, even if the folder opens for you in File Explorer. If it has none, ask whoever runs the file server to give it one. If it has one, check the path, and that this computer can reach the file server.",
      );
      expect((await onlyProblem()).remedy).toEqual({
        kind: "signInToShare",
        path: share,
      });
    } finally {
      access.mockRestore();
    }
  });

  test("ends the report of a configuration with no shared folder the same way", async () => {
    const report = await reportOnWindows({
      connection: { channel: "sftp", server: { host: "sftp.example.org" } },
      linkage_terms: LINKAGE_TERMS,
    });
    expect(report.at(-1)).toBe("Write access to folders was not checked.");
  });
});

describe("alcove check, the shared folder", () => {
  test("reports a folder that is not there, naming the setting and the folder, with a mount remedy", async () => {
    const missing = path.join(dir, "not-mounted");
    writeConfig(filedropConfig({ path: missing }));
    const shown = sharedFolderAsOpened(missing);
    expect(await onlyProblem()).toEqual({
      setting: "connection.path",
      cause: { kind: "folderMissing", path: shown },
      remedy: { kind: "mountFolder", folder: shown },
    });
    const report = await check();
    expect(report.exitCode).toBe(CHECK_PROBLEMS_EXIT_CODE);
    expect(report.stdout.split("\n")).toEqual(
      checkStdoutLines(
        `Checked config file ${configFile}: 1 problem found.`,
        `  connection.path: There is no folder at ${shown}.`,
        `    To fix, mount ${shown} so this process can reach it; in a container, mount it at that path.`,
        signedReceiptsOffLine(configFile),
      ),
    );
  });

  test("reports a path that names a file, with a change-setting remedy", async () => {
    const file = path.join(dir, "a-file");
    fs.writeFileSync(file, "");
    writeConfig(filedropConfig({ path: file }));
    expect(await onlyProblem()).toEqual({
      setting: "connection.path",
      cause: { kind: "notAFolder", path: sharedFolderAsOpened(file) },
      remedy: { kind: "changeSetting", setting: "connection.path" },
    });
  });

  // The check writes no probe file, and on Windows only a write shows that the
  // folder's access list refuses one.
  test.skipIf(runsAsRoot || process.platform === "win32")(
    "reports a folder this process cannot write in, with a grant-access remedy",
    async () => {
      const shown = sharedFolderAsOpened(shared);
      writeConfig(filedropConfig());
      denyDirectoryWrites(shared);
      try {
        expect(await onlyProblem()).toEqual({
          setting: "connection.path",
          cause: { kind: "folderUnreachable", path: shown },
          remedy: { kind: "grantAccess", path: shown },
        });
      } finally {
        restoreDirectoryWrites(shared);
      }
    },
  );

  test.skipIf(runsAsRoot)(
    "reports a folder this process cannot read, with a grant-access remedy",
    async () => {
      const shown = sharedFolderAsOpened(shared);
      writeConfig(filedropConfig());
      denyReads(shared);
      try {
        expect(await onlyProblem()).toEqual({
          setting: "connection.path",
          cause: { kind: "folderUnreachable", path: shown },
          remedy: { kind: "grantAccess", path: shown },
        });
        expect((await check()).stdout.split("\n")).toEqual(
          checkStdoutLines(
            `Checked config file ${configFile}: 1 problem found.`,
            `  connection.path: This process could not read and write in the folder ${shown}.`,
            `    To fix, give the user this process runs as permission to read and write in ${shown}; in a container, that is the user the container runs as.`,
            signedReceiptsOffLine(configFile),
          ),
        );
      } finally {
        restoreReads(shared);
      }
    },
  );

  test("reports a folder whose listing alone is refused, with a grant-access remedy", async () => {
    const opendir = vi
      .spyOn(fsPromises, "opendir")
      .mockRejectedValue(refusedWith("EPERM"));
    const shown = sharedFolderAsOpened(shared);
    writeConfig(filedropConfig());
    try {
      expect(await onlyProblem()).toEqual({
        setting: "connection.path",
        cause: { kind: "folderUnreachable", path: shown },
        remedy: { kind: "grantAccess", path: shown },
      });
    } finally {
      opendir.mockRestore();
    }
  });

  describe("in the image", () => {
    beforeEach(() => {
      vi.stubEnv(SIGNING_FOLDER_VARIABLE, "/run/signing");
    });
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    /** The lines telling the operator what to do. */
    async function fixLines(config: object): Promise<string[]> {
      writeConfig(config);
      const report = await check();
      expect(report.exitCode).toBe(CHECK_PROBLEMS_EXIT_CODE);
      return report.stdout
        .split("\n")
        .filter((line) => line.startsWith("    To fix, "));
    }

    test("offers the fixed mount point for a folder missing outside it", async () => {
      const shown = sharedFolderAsOpened("/sync");
      expect(await fixLines(filedropConfig({ path: "/sync" }))).toEqual([
        `    To fix, mount the folder at ${shown}, or mount it at /rendezvous ` +
          "and set connection.path to /rendezvous in the config file.",
      ]);
      expect(await onlyProblem()).toEqual({
        setting: "connection.path",
        cause: { kind: "folderMissing", path: shown },
        remedy: {
          kind: "mountFolder",
          folder: shown,
          mountPoint: "/rendezvous",
        },
      });
    });

    test("offers each folder of a pair its own fixed mount point", async () => {
      const pair = filedropConfig({
        inbound_path: "/sync-in",
        outbound_path: "/sync-out",
        options: {
          retain_files: true,
          timestamp_in_filename: true,
          lockless_rendezvous: true,
        },
      });
      expect(await fixLines(pair)).toEqual([
        `    To fix, mount the folder at ${sharedFolderAsOpened("/sync-in")}, ` +
          "or mount it at /rendezvous and set connection.inbound_path to " +
          "/rendezvous in the config file.",
        `    To fix, mount the folder at ${sharedFolderAsOpened("/sync-out")}, ` +
          "or mount it at /rendezvous-out and set connection.outbound_path " +
          "to /rendezvous-out in the config file.",
      ]);
    });

    test.each(["/rendezvous", "/rendezvous/county", "/rendezvous-out"])(
      "asks for the mount alone where the missing folder is %s",
      async (folder) => {
        const shown = sharedFolderAsOpened(folder);
        expect(await fixLines(filedropConfig({ path: folder }))).toEqual([
          `    To fix, mount ${shown} so this process can reach it; in a ` +
            "container, mount it at that path.",
        ]);
        expect((await onlyProblem()).remedy).toEqual({
          kind: "mountFolder",
          folder: shown,
        });
      },
    );
  });

  test("checks each folder of a split pair at its own setting", async () => {
    const outbound = path.join(dir, "outbound");
    writeConfig(
      filedropConfig({
        inbound_path: shared,
        outbound_path: outbound,
        options: {
          retain_files: true,
          timestamp_in_filename: true,
          lockless_rendezvous: true,
        },
      }),
    );
    expect(await onlyProblem()).toEqual({
      setting: "connection.outbound_path",
      cause: {
        kind: "folderMissing",
        path: sharedFolderAsOpened(outbound),
      },
      remedy: {
        kind: "mountFolder",
        folder: sharedFolderAsOpened(outbound),
      },
    });
  });
});

describe("alcove check, a file the configuration names", () => {
  test("reports a missing file whose folder is there, with a change-setting remedy", async () => {
    writeConfig(certificateConfig("./identity.json"));
    expect(await onlyProblem()).toEqual({
      setting: "signing.identity_file",
      cause: { kind: "fileMissing", path: path.join(dir, "identity.json") },
      remedy: { kind: "changeSetting", setting: "signing.identity_file" },
    });
    expect((await check()).stdout.split("\n")).toEqual(
      checkStdoutLines(
        `Checked config file ${configFile}: 1 problem found.`,
        `  signing.identity_file: There is no file at ${path.join(dir, "identity.json")}.`,
        "    To fix, set signing.identity_file in the config file.",
        `    If you have no signing key yet, run alcove signing fingerprint --config-file=${pathAsShellWord(configFile)}`,
      ),
    );
  });

  test("reports a missing file whose folder is not there, with a mount remedy for the folder", async () => {
    const secrets = path.join(dir, "secrets");
    writeConfig({
      connection: {
        channel: "sftp",
        server: {
          host: "sftp.example.org",
          username: "agency",
          private_key: `@${path.join(secrets, "id_ed25519")}`,
        },
      },
      linkage_terms: LINKAGE_TERMS,
    });
    expect(await onlyProblem()).toEqual({
      setting: "connection.server.private_key",
      cause: { kind: "fileMissing", path: path.join(secrets, "id_ed25519") },
      remedy: { kind: "mountFolder", folder: secrets },
    });
  });

  test("reports a path that names a folder, with a change-setting remedy", async () => {
    fs.mkdirSync(path.join(dir, "identity"));
    writeConfig(certificateConfig("./identity"));
    expect(await onlyProblem()).toEqual({
      setting: "signing.identity_file",
      cause: { kind: "notAFile", path: path.join(dir, "identity") },
      remedy: { kind: "changeSetting", setting: "signing.identity_file" },
    });
  });

  test.skipIf(runsAsRoot)(
    "reports a folder this process cannot read as not a file",
    async () => {
      const folder = path.join(dir, "identity");
      fs.mkdirSync(folder);
      writeConfig(certificateConfig("./identity"));
      denyReads(folder);
      try {
        expect(await onlyProblem()).toEqual({
          setting: "signing.identity_file",
          cause: { kind: "notAFile", path: folder },
          remedy: { kind: "changeSetting", setting: "signing.identity_file" },
        });
      } finally {
        restoreReads(folder);
      }
    },
  );

  test.skipIf(runsAsRoot)(
    "reports a file this process cannot read, with a grant-access remedy",
    async () => {
      const locked = path.join(dir, "locked.txt");
      fs.writeFileSync(locked, "x");
      writeConfig(certificateConfig("./locked.txt"));
      denyReads(locked);
      try {
        expect(await onlyProblem()).toEqual({
          setting: "signing.identity_file",
          cause: { kind: "fileUnreadable", path: locked },
          remedy: { kind: "grantAccess", path: locked },
        });
        expect((await check()).stdout.split("\n")).toEqual(
          checkStdoutLines(
            `Checked config file ${configFile}: 1 problem found.`,
            `  signing.identity_file: This process cannot read ${locked}.`,
            `    To fix, give the user this process runs as permission to read ${locked}; in a container, that is the user the container runs as.`,
          ),
        );
      } finally {
        restoreReads(locked);
      }
    },
  );

  test.each(["EACCES", "EPERM"])(
    "reports a file whose opening alone is refused (%s), with a grant-access remedy",
    async (code) => {
      const file = path.join(dir, "identity.json");
      writeIdentity(file);
      writeConfig(certificateConfig("./identity.json"));
      const realOpen = fsPromises.open;
      const open = vi
        .spyOn(fsPromises, "open")
        .mockImplementation((target, ...rest) =>
          target === file
            ? Promise.reject(refusedWith(code))
            : realOpen(target, ...rest),
        );
      try {
        expect(await onlyProblem()).toEqual({
          setting: "signing.identity_file",
          cause: { kind: "fileUnreadable", path: file },
          remedy: { kind: "grantAccess", path: file },
        });
      } finally {
        open.mockRestore();
      }
    },
  );

  // Windows has no named pipe in a folder.
  test.skipIf(process.platform === "win32")(
    "reports a named pipe as not a file, without waiting for its writer",
    async () => {
      const pipe = path.join(dir, "pipe");
      execFileSync("mkfifo", [pipe]);
      writeConfig(certificateConfig("./pipe"));
      expect((await onlyProblem()).cause).toEqual({
        kind: "notAFile",
        path: pipe,
      });
    },
  );

  // Windows lets every user pass through a folder whose access list refuses them.
  test.skipIf(runsAsRoot || process.platform === "win32")(
    "reports a file in a folder this process cannot search, with a grant-access remedy",
    async () => {
      const locked = path.join(dir, "locked");
      fs.mkdirSync(locked);
      fs.writeFileSync(path.join(locked, "identity.json"), "{}");
      writeConfig(certificateConfig("./locked/identity.json"));
      denyReads(locked);
      try {
        expect(await onlyProblem()).toEqual({
          setting: "signing.identity_file",
          cause: {
            kind: "fileUnreadable",
            path: path.join(locked, "identity.json"),
          },
          remedy: {
            kind: "grantAccess",
            path: path.join(locked, "identity.json"),
          },
        });
      } finally {
        restoreReads(locked);
      }
    },
  );

  test("lists the folders, then the files, each problem once", async () => {
    const missing = path.join(dir, "not-mounted");
    writeConfig({
      ...certificateConfig("./identity.json"),
      connection: { channel: "filedrop", path: missing },
    });
    const output = await checkJson();
    expect(output.problems.map((found) => found.setting)).toEqual([
      "connection.path",
      "signing.identity_file",
    ]);
    expect((await check()).stdout).toContain(": 2 problems found.\n");
  });
});

const IDENTITY_FAMILY = SIGNING_IDENTITY_V2_VERSION.slice(
  0,
  SIGNING_IDENTITY_V2_VERSION.lastIndexOf("/") + 1,
);

/** The `alcove signing fingerprint` command for the configuration. */
function fingerprintCommand(...flags: string[]): CheckRemedy {
  return {
    kind: "runCommand",
    command: [
      "alcove",
      "signing",
      "fingerprint",
      `--config-file=${configFile}`,
      ...flags,
    ],
  };
}

/**
 * Each signing identity file that is there and readable and does not load,
 * as the file at `./identity.json` written by `arrange`, with the cause and
 * the remedy the check gives it and the cause's line in the report.
 */
const IDENTITY_CASES: Array<{
  name: string;
  arrange: (file: string) => Promise<void> | void;
  kind: string;
  remedy: () => CheckRemedy;
  line: (file: string) => string;
}> = [
  {
    name: "a file that is not a signing identity",
    arrange: (file) =>
      writeIdentity(file, {
        version: SIGNING_IDENTITY_V2_VERSION,
        privateKey: identity.privateKey,
      }),
    kind: "identityMalformed",
    remedy: () => ({ kind: "changeSetting", setting: "signing.identity_file" }),
    line: (file) =>
      `${file} is not a signing key file this version of Alcove can read.`,
  },
  {
    name: "a file that is not JSON",
    arrange: (file) =>
      fs.writeFileSync(file, `{"privateKey": ${identity.privateKey.d}`, {
        mode: 0o600,
      }),
    kind: "identityMalformed",
    remedy: () => ({ kind: "changeSetting", setting: "signing.identity_file" }),
    line: (file) =>
      `${file} is not a signing key file this version of Alcove can read.`,
  },
  {
    name: "an identity a newer version wrote",
    arrange: (file) =>
      writeIdentity(file, { ...identity, version: `${IDENTITY_FAMILY}v99` }),
    kind: "identityFormatNewer",
    remedy: () => ({ kind: "updateAlcove" }),
    line: (file) =>
      `The signing key file at ${file} was written by a newer version of Alcove, in a format this version cannot read.`,
  },
  {
    name: "an identity in a format older than this version reads",
    arrange: (file) =>
      writeIdentity(file, { ...identity, version: `${IDENTITY_FAMILY}v0` }),
    kind: "identityFormatOlder",
    remedy: () =>
      fingerprintCommand("--force", `--identity=${LINKAGE_TERMS.identity}`),
    line: (file) =>
      `The signing key file at ${file} is in an older format this version of Alcove cannot use.`,
  },
  {
    name: "an older-format identity this version cannot move to its own",
    arrange: (file) =>
      writeIdentity(file, { ...identity, version: SIGNING_IDENTITY_VERSION }),
    kind: "identityFormatOlder",
    remedy: () =>
      fingerprintCommand("--force", `--identity=${LINKAGE_TERMS.identity}`),
    line: (file) =>
      `The signing key file at ${file} is in an older format this version of Alcove cannot use.`,
  },
  {
    name: "an identity bound to a name other than linkage_terms.identity",
    arrange: async (file) =>
      saveSigningIdentity(
        file,
        await generateSigningIdentity("Another Party", { format: "v2" }),
      ),
    kind: "identityNameDiffers",
    remedy: () => ({
      kind: "changeSetting",
      setting: "linkage_terms.identity",
    }),
    line: (file) =>
      `The signing key at ${file} is bound to a name other than linkage_terms.identity, so your partner would refuse it.`,
  },
  {
    name: "an identity bound to a name linkage terms cannot hold",
    arrange: async (file) =>
      saveSigningIdentity(
        file,
        await generateSigningIdentity("Test\u0007Party", { format: "v2" }),
      ),
    kind: "identityNameDiffers",
    remedy: () =>
      fingerprintCommand("--force", `--identity=${LINKAGE_TERMS.identity}`),
    line: (file) =>
      `The signing key at ${file} is bound to a name other than linkage_terms.identity, so your partner would refuse it.`,
  },
];

/** The command the line on signed receipts being off gives. */
function turnOnCommand(): CheckRemedy {
  return {
    kind: "runCommand",
    command: [
      "alcove",
      "config",
      "set",
      `--config-file=${configFile}`,
      "signing.mode=certificate",
    ],
  };
}

/** The words of `remedy` run through the real `alcove`, as pasted. */
async function runRemedy(remedy: CheckRemedy): Promise<void> {
  if (remedy.kind !== "runCommand") throw new Error("not a command");
  const [program, ...words] = remedy.command;
  expect(program).toBe("alcove");
  await runAlcove(words);
}

async function runAlcove(words: string[]): Promise<void> {
  const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  const exitSpy = captureProcessExit();
  const stdio = captureStdio();
  try {
    await buildCli(words).parseAsync();
    expect(process.exitCode).toBeUndefined();
  } finally {
    process.exitCode = undefined;
    stdio.restore();
    exitSpy.mockRestore();
    logSpy.mockRestore();
  }
}

describe("alcove check, the signing identity", () => {
  test.each(IDENTITY_CASES)(
    "reports $name as $kind, with its remedy",
    async ({ arrange, kind, remedy, line }) => {
      const file = path.join(dir, "identity.json");
      await arrange(file);
      writeConfig(certificateConfig("./identity.json"));
      expect(await onlyProblem()).toEqual({
        setting: "signing.identity_file",
        cause: { kind, path: file },
        remedy: remedy(),
      });
      const report = await check();
      expect(report.exitCode).toBe(CHECK_PROBLEMS_EXIT_CODE);
      expect(report.stdout.split("\n")[1]).toBe(
        `  signing.identity_file: ${line(file)}`,
      );
    },
  );

  describe("the command that replaces an identity", () => {
    const REPLACING = IDENTITY_CASES.filter(({ remedy }) => {
      const given = remedy();
      return given.kind === "runCommand" && given.command.includes("--force");
    });

    test.each(REPLACING)(
      "succeeds for $name, and the check then finds no problem",
      async ({ arrange, remedy }) => {
        const file = path.join(dir, "identity.json");
        await arrange(file);
        writeConfig(certificateConfig("./identity.json"));
        const found = await onlyProblem();
        expect(found.remedy).toEqual(remedy());
        await runRemedy(found.remedy);
        expect((await checkJson()).problems).toEqual([]);
      },
    );

    test.skipIf(process.platform === "win32")(
      "as printed, replaces the key the configuration names and leaves the default folder alone",
      async () => {
        const configHome = path.join(dir, "config home");
        fs.mkdirSync(configHome);
        const folder = path.join(dir, "job folder");
        fs.mkdirSync(folder);
        const file = path.join(folder, "identity.json");
        saveSigningIdentity(
          file,
          await generateSigningIdentity("Test\u0007Party", { format: "v2" }),
        );
        fs.copyFileSync(
          path.join(dir, ".alcove.key"),
          path.join(folder, ".alcove.key"),
        );
        configFile = path.join(folder, "alcove.yaml");
        writeConfig(certificateConfig("./identity.json"));
        await withConfigHome(configHome, async () => {
          const refused = await check();
          expect(refused.exitCode).toBe(CHECK_PROBLEMS_EXIT_CODE);
          await runAlcove(printedCommandWords(refused.stdout));
          expect((await checkJson()).problems).toEqual([]);
        });
        expect((await loadSigningIdentity(file))?.certificate.identity).toBe(
          LINKAGE_TERMS.identity,
        );
        expectNoSigningFolder(configHome);
      },
    );

    test("passes an identity holding spaces and commas as one argument", async () => {
      const termsIdentity = "Test Party, Test Org, test@example.org";
      const file = path.join(dir, "identity.json");
      writeIdentity(file, {
        ...(await generateSigningIdentity(termsIdentity, { format: "v2" })),
        version: `${IDENTITY_FAMILY}v0`,
      });
      writeConfig({
        ...certificateConfig("./identity.json"),
        linkage_terms: { ...LINKAGE_TERMS, identity: termsIdentity },
      });
      const found = await onlyProblem();
      expect(found.remedy).toEqual(
        fingerprintCommand("--force", `--identity=${termsIdentity}`),
      );
      expect((await check()).stdout.split("\n")[2]).toBe(
        `    To fix, run alcove signing fingerprint --config-file=${pathAsShellWord(configFile)} --force --identity=${pathAsShellWord(termsIdentity)}`,
      );
      await runRemedy(found.remedy);
      expect((await checkJson()).problems).toEqual([]);
    });

    test("passes a padded, decomposed name as written, and the check then finds no problem", async () => {
      const termsIdentity = "  Rene\u0301 Test Party  ";
      const file = path.join(dir, "identity.json");
      writeIdentity(file, { ...identity, version: `${IDENTITY_FAMILY}v0` });
      writeConfig({
        ...certificateConfig("./identity.json"),
        linkage_terms: { ...LINKAGE_TERMS, identity: termsIdentity },
      });
      const found = await onlyProblem();
      expect(found.remedy).toEqual(
        fingerprintCommand("--force", `--identity=${termsIdentity}`),
      );
      await runRemedy(found.remedy);
      expect((await checkJson()).problems).toEqual([]);
      const replaced = await loadSigningIdentity(file);
      expect(replaced?.certificate.identity).toBe(termsIdentity);
    });

    test("never passes the example name as --identity, and the command given is accepted", async () => {
      const file = path.join(dir, "identity.json");
      writeIdentity(file, { ...identity, version: `${IDENTITY_FAMILY}v0` });
      writeConfig({
        ...certificateConfig("./identity.json"),
        linkage_terms: { ...LINKAGE_TERMS, identity: IDENTITY_EXAMPLE },
      });
      const found = await onlyProblem();
      expect(found.remedy).toEqual(fingerprintCommand("--force"));
      await runRemedy(found.remedy);
      expect(await onlyProblem()).toMatchObject({
        cause: { kind: "identityNameDiffers" },
        remedy: { kind: "changeSetting", setting: "linkage_terms.identity" },
      });
    });

    test("passes a path and a name beginning with '-' as one argument each", async () => {
      const termsIdentity = "-Test Party";
      writeIdentity(path.join(dir, "identity.json"), {
        ...(await generateSigningIdentity(termsIdentity, { format: "v2" })),
        version: `${IDENTITY_FAMILY}v0`,
      });
      const cwd = process.cwd();
      try {
        process.chdir(dir);
        configFile = "-alcove.yaml";
        writeConfig({
          ...certificateConfig("./identity.json"),
          linkage_terms: { ...LINKAGE_TERMS, identity: termsIdentity },
        });
        const found = await onlyProblem();
        expect(found.remedy).toEqual({
          kind: "runCommand",
          command: [
            "alcove",
            "signing",
            "fingerprint",
            "--config-file=-alcove.yaml",
            "--force",
            "--identity=-Test Party",
          ],
        });
        expect((await check()).stdout.split("\n")[2]).toBe(
          `    To fix, run alcove signing fingerprint --config-file=${pathAsShellWord("-alcove.yaml")} --force --identity=${pathAsShellWord("-Test Party")}`,
        );
        await runRemedy(found.remedy);
        expect((await checkJson()).problems).toEqual([]);
      } finally {
        process.chdir(cwd);
      }
    });

    test("never passes the placeholder as --identity under terms that still hold it", async () => {
      const file = path.join(dir, "identity.json");
      writeIdentity(file, { ...identity, version: `${IDENTITY_FAMILY}v0` });
      writeConfig({
        ...certificateConfig("./identity.json"),
        linkage_terms: {
          ...LINKAGE_TERMS,
          identity: "REPLACE_WITH_YOUR_IDENTITY",
        },
      });
      const remedies = (await checkJson()).problems
        .filter(({ setting }) => setting === "signing.identity_file")
        .map(({ remedy }) => remedy);
      expect(remedies).toEqual([fingerprintCommand("--force")]);
    });

    describe("under terms that name no identity", () => {
      const { identity: _named, ...UNNAMED_TERMS } = LINKAGE_TERMS;

      function writeUnnamedConfig(): void {
        writeConfig({
          ...certificateConfig("./identity.json"),
          linkage_terms: UNNAMED_TERMS,
        });
      }

      test.each(REPLACING.filter(({ kind }) => kind === "identityFormatOlder"))(
        "gives --force alone for $name, which keeps the file's name, and succeeds as written",
        async ({ arrange }) => {
          const file = path.join(dir, "identity.json");
          await arrange(file);
          writeUnnamedConfig();
          const found = await onlyProblem();
          expect(found.remedy).toEqual(fingerprintCommand("--force"));
          const lines = (await check()).stdout.split("\n");
          expect(lines.slice(2, 4)).toEqual([
            `    To fix, run alcove signing fingerprint --config-file=${pathAsShellWord(configFile)} --force`,
            "    --force makes a new key, and partners who saved the old fingerprint must trust the new one.",
          ]);
          await runRemedy(found.remedy);
          expect((await checkJson()).problems).toEqual([]);
          const replaced = await loadSigningIdentity(file);
          expect(replaced?.certificate.identity).toBe(LINKAGE_TERMS.identity);
        },
      );

      test.each([
        ["cannot be read", undefined],
        ["is the placeholder", "REPLACE_WITH_YOUR_IDENTITY"],
        ["is blank", "   "],
      ])(
        "asks for a name, in words, for a file whose name %s",
        async (_, name) => {
          const file = path.join(dir, "identity.json");
          writeIdentity(file, {
            ...identity,
            version: `${IDENTITY_FAMILY}v0`,
            certificate: { ...identity.certificate, identity: name },
          });
          writeUnnamedConfig();
          expect(await onlyProblem()).toEqual({
            setting: "signing.identity_file",
            cause: { kind: "identityFormatOlder", path: file },
            remedy: { kind: "nameIdentity" },
          });
          const lines = (await check()).stdout.split("\n");
          expect(lines.slice(2)).toEqual(
            checkStdoutLines(
              `    To fix, run alcove signing fingerprint --config-file=${pathAsShellWord(configFile)} --force --identity followed by your name, organization, and contact.`,
              "    --force makes a new key, and partners who saved the old fingerprint must trust the new one.",
            ),
          );
        },
      );
    });
  });

  test("tells the operator to run the newer Alcove that wrote the identity", async () => {
    const file = path.join(dir, "identity.json");
    writeIdentity(file, { ...identity, version: `${IDENTITY_FAMILY}v99` });
    writeConfig(certificateConfig("./identity.json"));
    expect((await check()).stdout.split("\n")[2]).toBe(
      "    To fix, run the newer version of Alcove that wrote it.",
    );
    expect((await checkJson()).problems[0]?.remedy).toEqual({
      kind: "updateAlcove",
    });
  });

  test("does not load an identity a run in another signing mode does not read", async () => {
    writeIdentity(path.join(dir, "identity.json"), { version: "unread" });
    writeConfig({
      ...filedropConfig(),
      signing: { mode: "none", identity_file: "./identity.json" },
    });
    expect((await checkJson()).problems).toEqual([]);
  });

  describe("at the default location", () => {
    let signingFolder: string;

    beforeEach(() => {
      signingFolder = path.join(dir, "signing");
      fs.mkdirSync(signingFolder);
      vi.stubEnv(SIGNING_FOLDER_VARIABLE, signingFolder);
    });

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    function defaultLocationConfig(): object {
      return { ...filedropConfig(), signing: { mode: "certificate" } };
    }

    test("loads the identity the run finds there", async () => {
      writeIdentity(path.join(signingFolder, SIGNING_IDENTITY_FILE_NAME));
      writeConfig(defaultLocationConfig());
      expect((await checkJson()).problems).toEqual([]);
    });

    test("reports a missing identity, with the command that makes one, which runs as written", async () => {
      writeConfig(defaultLocationConfig());
      const file = path.join(signingFolder, SIGNING_IDENTITY_FILE_NAME);
      const found = await onlyProblem();
      expect(found).toEqual({
        setting: "signing.identity_file",
        cause: { kind: "fileMissing", path: file },
        remedy: fingerprintCommand(),
      });
      expect((await check()).stdout.split("\n").slice(2)).toEqual(
        checkStdoutLines(
          `    To fix, run alcove signing fingerprint --config-file=${pathAsShellWord(configFile)}`,
        ),
      );
      await runRemedy(found.remedy);
      expect((await checkJson()).problems).toEqual([]);
    });

    test("gives a missing identity's command a path beginning with '-' that runs as written", async () => {
      const cwd = process.cwd();
      try {
        process.chdir(dir);
        configFile = "-alcove.yaml";
        writeConfig(defaultLocationConfig());
        const found = await onlyProblem();
        expect(found.remedy).toEqual({
          kind: "runCommand",
          command: [
            "alcove",
            "signing",
            "fingerprint",
            "--config-file=-alcove.yaml",
          ],
        });
        await runRemedy(found.remedy);
        expect((await checkJson()).problems).toEqual([]);
      } finally {
        process.chdir(cwd);
      }
    });

    test("asks for a name, in words, for a missing identity under terms that name none", async () => {
      const { identity: _named, ...unnamedTerms } = LINKAGE_TERMS;
      writeConfig({ ...defaultLocationConfig(), linkage_terms: unnamedTerms });
      const file = path.join(signingFolder, SIGNING_IDENTITY_FILE_NAME);
      expect(await onlyProblem()).toEqual({
        setting: "signing.identity_file",
        cause: { kind: "fileMissing", path: file },
        remedy: { kind: "nameIdentity" },
      });
      expect((await check()).stdout.split("\n").slice(2)).toEqual(
        checkStdoutLines(
          `    To fix, run alcove signing fingerprint --config-file=${pathAsShellWord(configFile)} --identity followed by your name, organization, and contact.`,
        ),
      );
    });

    test.skipIf(runsAsRoot)(
      "reports an identity this process cannot read, with a grant-access remedy",
      async () => {
        const file = path.join(signingFolder, SIGNING_IDENTITY_FILE_NAME);
        writeIdentity(file);
        writeConfig(defaultLocationConfig());
        denyReads(file);
        try {
          expect(await onlyProblem()).toEqual({
            setting: "signing.identity_file",
            cause: { kind: "fileUnreadable", path: file },
            remedy: { kind: "grantAccess", path: file },
          });
        } finally {
          restoreReads(file);
        }
      },
    );

    test("reports an identity that does not load", async () => {
      const file = path.join(signingFolder, SIGNING_IDENTITY_FILE_NAME);
      writeIdentity(file, { ...identity, version: `${IDENTITY_FAMILY}v99` });
      writeConfig(defaultLocationConfig());
      expect((await onlyProblem()).cause).toEqual({
        kind: "identityFormatNewer",
        path: file,
      });
    });
  });
});

describe("alcove check, the auth file of a provision block", () => {
  const AUTH = "connection.server.provision.auth";
  const problemSettings = async (
    connection: object,
    mode: string,
    auth: object,
  ): Promise<string[]> => {
    writeConfig({
      connection: {
        ...connection,
        server: {
          host: "server.example.org",
          username: "agency",
          provision: { mode, host: "api.example.org", auth },
        },
      },
      linkage_terms: LINKAGE_TERMS,
    });
    return (await checkJson()).problems.map(({ setting }) => setting);
  };

  test.each([
    ["sftp", { channel: "sftp" }],
    ["webrtc", { channel: "webrtc", role: "inviter" }],
  ])(
    "on %s is reported missing in mode start and not in mode create",
    async (_channel, connection) => {
      for (const [field, auth] of [
        ["bearer", { bearer: "@./absent" }],
        ["password", { username: "agency", password: "@./absent" }],
      ] as Array<[string, object]>) {
        expect(await problemSettings(connection, "start", auth)).toEqual([
          `${AUTH}.${field}`,
        ]);
        expect(await problemSettings(connection, "create", auth)).toEqual([]);
      }
    },
  );
});

describe("alcove check, a secret", () => {
  const TYPED_PASSWORD = "typed-sftp-password-value";
  const TYPED_SHARED_SECRET = "typed-shared-secret-value";
  const KEY_IN_FILE = "private-key-in-a-file-value";
  const TURN_CREDENTIAL = "turn-static-credential-value";
  const TURN_API_TOKEN = "turn-provider-api-token-value";
  const SERVER_KEY = "coordination-server-key-value";
  const PROVIDER_OPTION = "provider-option-value";
  const OPTION_IN_FILE = "provider-option-in-a-file-value";
  const SECRETS = [
    TYPED_PASSWORD,
    TYPED_SHARED_SECRET,
    KEY_IN_FILE,
    TURN_CREDENTIAL,
    TURN_API_TOKEN,
    SERVER_KEY,
    PROVIDER_OPTION,
    OPTION_IN_FILE,
  ];

  function sftpConfig(): object {
    return {
      connection: {
        channel: "sftp",
        server: {
          host: "sftp.example.org",
          username: "agency",
          password: TYPED_PASSWORD,
          provision: {
            host: "api.example.org",
            path: "/sftp/start",
            auth: { bearer: "@./absent-bearer" },
          },
        },
      },
      linkage_terms: LINKAGE_TERMS,
      authentication: { shared_secret: TYPED_SHARED_SECRET },
    };
  }

  function sftpKeyConfig(): object {
    fs.writeFileSync(path.join(dir, "key"), KEY_IN_FILE);
    return {
      connection: {
        channel: "sftp",
        server: {
          host: "sftp.example.org",
          username: "agency",
          private_key: "@./key",
          private_key_passphrase: "@./absent-passphrase",
        },
      },
      linkage_terms: LINKAGE_TERMS,
    };
  }

  function webrtcConfig(): object {
    fs.writeFileSync(path.join(dir, "option"), OPTION_IN_FILE);
    return {
      connection: {
        channel: "webrtc",
        server: { host: "broker.example.org", key: SERVER_KEY },
        role: "acceptor",
        turn: [
          {
            url: "turn:turn.example.org:3478",
            username: "alcove",
            credential: TURN_CREDENTIAL,
          },
          {
            provider: "cloudflare",
            key_id: "key-id",
            api_token: TURN_API_TOKEN,
          },
          {
            url: "turn:other.example.org:3478",
            username: "alcove",
            credential: "@./absent-credential",
          },
        ],
        provider_options: {
          typed: PROVIDER_OPTION,
          read: "@./option",
          absent: "@./absent-option",
        },
      },
      linkage_terms: LINKAGE_TERMS,
    };
  }

  test.each([
    ["sftp", sftpConfig],
    ["sftp key", sftpKeyConfig],
    ["webrtc", webrtcConfig],
  ])(
    "of each kind in the %s configuration appears in neither form",
    async (_channel, config) => {
      writeConfig(config());
      const report = await check();
      const json = await check("--json");
      expect(JSON.parse(json.stdout).problems.length).toBeGreaterThan(0);
      for (const output of [report, json])
        for (const secret of SECRETS) {
          expect(output.stdout).not.toContain(secret);
          expect(output.stderr).not.toContain(secret);
        }
    },
  );

  test.each([
    { name: "an identity that loads", arrange: writeIdentity },
    ...IDENTITY_CASES,
  ])(
    "of the signing key, $name, appears in neither form",
    async ({ arrange }) => {
      const file = path.join(dir, "identity.json");
      await arrange(file);
      writeConfig(certificateConfig("./identity.json"));
      const secrets = [
        identity.privateKey.d,
        ...[
          ...fs.readFileSync(file, "utf8").matchAll(/"d"\s*:\s*"([^"]+)"/g),
        ].map((match) => match[1]),
      ];
      expect(secrets.length).toBeGreaterThan(0);
      for (const output of [await check(), await check("--json")])
        for (const secret of secrets) {
          expect(output.stdout).not.toContain(secret);
          expect(output.stderr).not.toContain(secret);
        }
    },
  );
});

describe("alcove check refuses", () => {
  const refusals: Array<[string, () => void, RegExp]> = [
    ["a missing configuration", () => undefined, /does not exist/],
    [
      "a configuration that is not YAML",
      () => fs.writeFileSync(configFile, "connection: [unclosed\n"),
      /could not be parsed as YAML/,
    ],
    [
      "an invalid configuration",
      () =>
        writeConfig({
          ...filedropConfig(),
          connection: { channel: "ftp", path: shared },
        }),
      /is not a valid exchange spec: connection/,
    ],
  ];

  test.each(refusals)(
    "%s, naming the file and the cause, with nothing on stdout",
    async (_name, arrange, cause) => {
      arrange();
      for (const args of [[], ["--json"]]) {
        const { exit, stdout, stderr } = await check(...args);
        expect(exit).toBe("exit:64");
        expect(stdout).toBe("");
        expect(stderr).toContain(configFile);
        expect(stderr).toMatch(cause);
      }
    },
  );
});

describe("alcove check's report", () => {
  const REMEDY_LINES: Array<[CheckRemedy, string]> = [
    [
      { kind: "changeSetting", setting: "connection.path" },
      "To fix, set connection.path in the config file.",
    ],
    [
      { kind: "runCommand", command: ["alcove", "relay", "enroll"] },
      "To fix, run alcove relay enroll",
    ],
    [
      { kind: "askPartner", setting: "connection.invitation_relay.turn" },
      "To fix, ask your partner about connection.invitation_relay.turn, which their invitation set.",
    ],
    [
      { kind: "mountFolder", folder: "/mnt/share" },
      "To fix, mount /mnt/share so this process can reach it; in a container, mount it at that path.",
    ],
    [
      { kind: "grantAccess", path: "/mnt/share/key" },
      "To fix, give the user this process runs as permission to read /mnt/share/key; in a container, that is the user the container runs as.",
    ],
    [
      { kind: "updateAlcove" },
      "To fix, run the newer version of Alcove that wrote it.",
    ],
  ];

  test.each(REMEDY_LINES)("words the %o remedy", (remedy, line) => {
    const report = problemsReport("alcove.yaml", [
      {
        setting: "connection.path",
        cause: { kind: "fileUnreadable", path: "/mnt/share" },
        remedy,
      },
    ]);
    expect(report.split("\n")[2]).toBe(`    ${line}`);
  });

  test.each<[string, boolean, string]>([
    [
      "connection.turn[0]",
      false,
      " If this host already has that access, check that the url names the relay's address and port.",
    ],
    [
      "connection.turn[0]",
      true,
      " If this host already has that access, ask your partner whether the relay is up.",
    ],
    ["connection.invitation_relay.registrar", true, ""],
  ])(
    "words outbound access at %s, partnerRunsRelay %s",
    (setting, partnerRunsRelay, ending) => {
      const report = problemsReport("alcove.yaml", [
        {
          setting,
          cause: {
            kind: "relayNotReached",
            url: "turn:relay.example.org",
            partnerRunsRelay,
          },
          remedy: {
            kind: "openOutboundAccess",
            host: "relay.example.org",
            port: 3478,
            protocol: "udp",
          },
        },
      ]);
      expect(report.split("\n")[2]).toBe(
        "    To fix, give this host outbound access to relay.example.org on UDP port 3478: have that port opened in this network's firewall or proxy, or run from a network that allows it." +
          ending,
      );
    },
  );

  test.each([
    [true, "ask your partner to have the relay's operator check its clock."],
    [false, "ask the relay's operator to check its clock."],
  ])(
    "words a clock to correct, partnerRunsRelay %s",
    (partnerRunsRelay, asked) => {
      const report = problemsReport("alcove.yaml", [
        {
          setting: "connection.websocket_relay",
          cause: {
            kind: "relayRefused",
            url: "wss://relay.example.org",
            partnerRunsRelay,
          },
          remedy: { kind: "fixClock" },
        },
      ]);
      expect(report.split("\n")[2]).toBe(
        "    To fix, correct this device's clock, then run the check again. " +
          `If the relay still refuses, ${asked}`,
      );
    },
  );

  test.each<[string, CheckProblem["cause"]["kind"], CheckRemedy, string[]]>([
    [
      "a name to make a missing identity with",
      "fileMissing",
      { kind: "nameIdentity" },
      [
        `    To fix, run alcove signing fingerprint --config-file=${pathAsShellWord("alcove.yaml")} --identity followed by your name, organization, and contact.`,
      ],
    ],
    [
      "a name to replace an identity with",
      "identityFormatOlder",
      { kind: "nameIdentity" },
      [
        `    To fix, run alcove signing fingerprint --config-file=${pathAsShellWord("alcove.yaml")} --force --identity followed by your name, organization, and contact.`,
        "    --force makes a new key, and partners who saved the old fingerprint must trust the new one.",
      ],
    ],
    [
      "the command that replaces an identity",
      "identityKeyUnsupported",
      {
        kind: "runCommand",
        command: ["alcove", "signing", "fingerprint", "--force"],
      },
      [
        "    To fix, run alcove signing fingerprint --force",
        "    --force makes a new key, and partners who saved the old fingerprint must trust the new one.",
      ],
    ],
  ])("words %s", (_name, kind, remedy, lines) => {
    const report = problemsReport("alcove.yaml", [
      {
        setting: "signing.identity_file",
        cause: { kind, path: "/w/identity.json" } as CheckProblem["cause"],
        remedy,
      },
    ]);
    expect(report.split("\n").slice(2)).toEqual(lines);
  });

  test("escapes a setting, a path, and a command word for the terminal", () => {
    const report = problemsReport("alcove.yaml", [
      {
        setting: "connection.provider_options.a\u001b[2Jb",
        cause: { kind: "fileMissing", path: "/tmp/x\u001b[2Jy" },
        remedy: { kind: "runCommand", command: ["alcove", "a\u001b[2Jb"] },
      },
      {
        setting: "connection.invitation_relay.turn[0]",
        cause: {
          kind: "relayNotReached",
          url: "turn:relay.example.org",
          partnerRunsRelay: true,
        },
        remedy: {
          kind: "openOutboundAccess",
          host: "relay\u001b[2J\u202Eexample.org",
          port: 3478,
          protocol: "udp",
        },
      },
    ]);
    expect(report).not.toContain("\u001b");
    expect(report).not.toContain("\u202E");
  });
});

describe.each([
  {
    reason: "legal agreement expired on 2000-01-01",
    setting: "linkage_terms.legal_agreement.expiration_date",
    change: {
      legal_agreement: { reference: "DSA-1", expiration_date: "2000-01-01" },
    },
  },
  {
    reason: "neither you nor your partner expects output",
    setting: "linkage_terms.output",
    change: {
      output: { expects_output: false, share_with_partner: false },
    },
  },
])(
  "alcove check, terms every exchange is refused under: $reason",
  ({ reason, setting, change }) => {
    const problemLine = `  ${setting}: Every exchange under these terms would be refused: ${reason}.`;

    beforeEach(() => {
      writeConfig({
        ...filedropConfig(),
        linkage_terms: { ...LINKAGE_TERMS, ...change },
      });
    });

    test("reports it as one problem and exits 78", async () => {
      expect(await onlyProblem()).toEqual({
        setting,
        cause: { kind: "termsRefused", reason },
        remedy: { kind: "changeSetting", setting },
      });
      const { exit, exitCode, stdout } = await check();
      expect(exit).toBe("");
      expect(exitCode).toBe(CHECK_PROBLEMS_EXIT_CODE);
      expect(stdout).toBe(
        checkStdoutLines(
          `Checked config file ${configFile}: 1 problem found.`,
          problemLine,
          `    To fix, agree with your partner on a correction to ${setting}: one of you changes it and runs 'alcove terms update', and the other applies that with 'alcove terms apply'.`,
          signedReceiptsOffLine(configFile),
        ).join("\n"),
      );
    });

    test("names a new invitation where there is no key", async () => {
      fs.rmSync(path.join(dir, ".alcove.key"));
      const { stdout } = await check();
      expect(stdout).toContain(problemLine);
      expect(stdout).toContain(
        `    To fix, agree with your partner on a correction to ${setting}, then set the exchange up from a new invitation.`,
      );
      expect(stdout).not.toContain("alcove terms update");
    });
  },
);

test("alcove check reports no problem for an agreement that has not expired", async () => {
  writeConfig({
    ...filedropConfig(),
    linkage_terms: {
      ...LINKAGE_TERMS,
      legal_agreement: { reference: "DSA-1", expiration_date: "2999-01-01" },
    },
  });
  expect((await checkJson()).problems).toEqual([]);
});

// The image's signing folder as the image sets it, which no test machine has.
const IMAGE_SIGNING_FOLDER = "/run/signing";

describe.each(["image", "native"] as const)(
  "alcove check, signed receipts, %s signing folder",
  (form) => {
    let signingFolder: string;

    beforeEach(() => {
      const configHome = path.join(dir, "config-home");
      signingFolder = path.join(configHome, "alcove");
      if (form === "image") {
        signingFolder = path.join(dir, "run-signing");
        vi.stubEnv(SIGNING_FOLDER_VARIABLE, signingFolder);
      } else {
        for (const [name, value] of Object.entries(
          configHomeVariables(configHome),
        ))
          vi.stubEnv(name, value);
      }
    });

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    function inSigningFolder(): string {
      fs.mkdirSync(signingFolder, { recursive: true });
      return path.join(signingFolder, SIGNING_IDENTITY_FILE_NAME);
    }

    function besideConfiguration(): string {
      return path.join(dir, BESIDE_CONFIGURATION_IDENTITY_FILE_NAME);
    }

    const signing = { mode: "certificate" };

    /** Both forms of a check with no problem, and the report's last line. */
    async function lineWithNoProblem(config: {
      signing?: { mode: string; identity_file?: string };
    }): Promise<string> {
      writeConfig(config);
      const json = await check("--json");
      expect(json.exitCode).toBeUndefined();
      expect(JSON.parse(json.stdout)).toEqual({
        version: CHECK_OUTPUT_VERSION,
        problems: [],
        signing: {
          mode: config.signing?.mode ?? "none",
          ...(config.signing?.identity_file !== undefined && {
            identityFile: config.signing.identity_file,
          }),
        },
      });
      const report = await check();
      expect(report.exit).toBe("");
      expect(report.exitCode).toBeUndefined();
      const [header, line, ...rest] = report.stdout.split("\n");
      expect(header).toBe(
        `Checked config file ${configFile}: no problems found.`,
      );
      expect(rest).toEqual(checkStdoutLines());
      const all = json.stdout + report.stdout + report.stderr;
      expect(all).not.toContain(identity.privateKey.d);
      expect(all).not.toContain(
        await computeCertificateFingerprint(identity.certificate),
      );
      return line;
    }

    function onLine(file: string, source: string): string {
      return `Signed receipts are on, with the signing key at ${file} (${source}).`;
    }

    function offLine(file: string, source: string): string {
      return signedReceiptsOffLine(configFile, `${file} (${source})`);
    }

    test("signs with a key the configuration names", async () => {
      writeIdentity(path.join(dir, "identity.json"));
      expect(
        await lineWithNoProblem(certificateConfig("./identity.json")),
      ).toBe(
        onLine(
          path.join(dir, "identity.json"),
          "named by signing.identity_file",
        ),
      );
    });

    test("signs with the key in the signing folder", async () => {
      const file = inSigningFolder();
      writeIdentity(file);
      expect(await lineWithNoProblem({ ...filedropConfig(), signing })).toBe(
        onLine(file, "in your signing folder"),
      );
    });

    test("signs with the key beside the configuration", async () => {
      writeIdentity(besideConfiguration());
      expect(await lineWithNoProblem({ ...filedropConfig(), signing })).toBe(
        onLine(besideConfiguration(), "beside your configuration"),
      );
    });

    test.each([
      ["no signing block", undefined],
      ["signing.mode none", { mode: "none" }],
    ])(
      "says receipts are off with %s and no key, creating nothing",
      async (_name, block) => {
        expect(
          await lineWithNoProblem({ ...filedropConfig(), signing: block }),
        ).toBe(signedReceiptsOffLine(configFile));
        expect(fs.existsSync(signingFolder)).toBe(false);
        expect(fs.existsSync(besideConfiguration())).toBe(false);
      },
    );

    test("with receipts off, names the key in the signing folder", async () => {
      const file = inSigningFolder();
      writeIdentity(file);
      expect(await lineWithNoProblem(filedropConfig())).toBe(
        offLine(file, "in your signing folder"),
      );
    });

    test("with receipts off, names the key beside the configuration", async () => {
      writeIdentity(besideConfiguration());
      expect(await lineWithNoProblem(filedropConfig())).toBe(
        offLine(besideConfiguration(), "beside your configuration"),
      );
    });

    test("with receipts off, names the key signing.identity_file names", async () => {
      writeIdentity(path.join(dir, "identity.json"));
      expect(
        await lineWithNoProblem({
          ...filedropConfig(),
          signing: { mode: "none", identity_file: "./identity.json" },
        }),
      ).toBe(
        offLine(
          path.join(dir, "identity.json"),
          "named by signing.identity_file",
        ),
      );
    });

    test("with receipts off, does not report a folder at the key's path as a key", async () => {
      fs.mkdirSync(inSigningFolder());
      expect(await lineWithNoProblem(filedropConfig())).toBe(
        signedReceiptsOffLine(configFile),
      );
    });

    test.skipIf(process.platform === "win32")(
      "the command the line gives, pasted, makes a key where there is none",
      async () => {
        const line = await lineWithNoProblem(filedropConfig());
        expect(line).toBe(signedReceiptsOffLine(configFile));
        const pasted = line.split("if you have none, run ")[1];
        const command = execFileSync("sh", ["-c", `printf '%s\\n' ${pasted}`], {
          encoding: "utf8",
        })
          .split("\n")
          .filter((word) => word !== "");
        const file = path.join(signingFolder, SIGNING_IDENTITY_FILE_NAME);
        if (form === "image") inSigningFolder();
        await runRemedy({ kind: "runCommand", command });
        expect((await check()).stdout.split("\n")[1]).toBe(
          onLine(file, "in your signing folder"),
        );
      },
    );

    test("the command the line gives leaves an existing key as it is", async () => {
      const file = inSigningFolder();
      writeIdentity(file);
      const before = fs.readFileSync(file);
      writeConfig(filedropConfig());
      await runRemedy(turnOnCommand());
      expect(fs.readFileSync(file).equals(before)).toBe(true);
      expect((await check()).stdout.split("\n")[1]).toBe(
        onLine(file, "in your signing folder"),
      );
    });

    test.each([
      ["none", false],
      ["certificate", true],
    ])(
      "with signing.mode %s, warns of the working directory's identity file: %s",
      async (mode, warns) => {
        const file = path.join(dir, "identity.json");
        writeIdentity(file);
        const elsewhere = path.join(dir, "elsewhere");
        fs.mkdirSync(elsewhere);
        fs.writeFileSync(path.join(elsewhere, "identity.json"), "{}");
        writeConfig({
          ...filedropConfig(),
          signing: { mode, identity_file: "./identity.json" },
        });
        const cwd = process.cwd();
        process.chdir(elsewhere);
        try {
          const report = await check();
          expect(report.stderr.includes("so this run reads")).toBe(warns);
          expect(report.stdout).toContain(
            `${file} (named by signing.identity_file)`,
          );
        } finally {
          process.chdir(cwd);
        }
      },
    );

    test("says receipts are off beside a problem, which alone sets the exit code", async () => {
      writeConfig(filedropConfig({ path: path.join(dir, "absent") }));
      expect((await onlyProblem()).setting).toBe("connection.path");
      const report = await check();
      expect(report.exitCode).toBe(CHECK_PROBLEMS_EXIT_CODE);
      expect(report.stdout.split("\n")).toContain(
        signedReceiptsOffLine(configFile),
      );
    });

    test("reports a key missing from the default place with where it looked and the command", async () => {
      const file = inSigningFolder();
      writeConfig({ ...filedropConfig(), signing });
      expect(await onlyProblem()).toEqual({
        setting: "signing.identity_file",
        cause: { kind: "fileMissing", path: file },
        remedy: fingerprintCommand(),
      });
      expect((await check()).stdout.split("\n")).toEqual(
        checkStdoutLines(
          `Checked config file ${configFile}: 1 problem found.`,
          `  signing.identity_file: There is no file at ${file}.`,
          `    To fix, run alcove signing fingerprint --config-file=${pathAsShellWord(configFile)}`,
        ),
      );
      expect(fs.existsSync(file)).toBe(false);
    });

    test("reports a key missing from a named path with a command that makes one there", async () => {
      const file = path.join(dir, "identity.json");
      writeConfig(certificateConfig("./identity.json"));
      expect(await onlyProblem()).toEqual({
        setting: "signing.identity_file",
        cause: { kind: "fileMissing", path: file },
        remedy: { kind: "changeSetting", setting: "signing.identity_file" },
      });
      expect((await check()).stdout.split("\n")).toEqual(
        checkStdoutLines(
          `Checked config file ${configFile}: 1 problem found.`,
          `  signing.identity_file: There is no file at ${file}.`,
          "    To fix, set signing.identity_file in the config file.",
          `    If you have no signing key yet, run alcove signing fingerprint --config-file=${pathAsShellWord(configFile)}`,
        ),
      );
      expect(fs.existsSync(file)).toBe(false);
      await runRemedy(fingerprintCommand());
      expect((await check()).stdout.split("\n")[1]).toBe(
        onLine(file, "named by signing.identity_file"),
      );
    });

    test("asks for a name, in words, for a key missing from a named path under terms that name none", async () => {
      const { identity: _named, ...unnamedTerms } = LINKAGE_TERMS;
      writeConfig({
        ...certificateConfig("./identity.json"),
        linkage_terms: unnamedTerms,
      });
      expect((await check()).stdout.split("\n")[3]).toBe(
        `    If you have no signing key yet, run alcove signing fingerprint --config-file=${pathAsShellWord(configFile)} --identity followed by your name, organization, and contact.`,
      );
    });
  },
);

describe("alcove check, signed receipts in the image with nothing mounted", () => {
  beforeEach(() => {
    vi.stubEnv(SIGNING_FOLDER_VARIABLE, IMAGE_SIGNING_FOLDER);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test.each([
    ["on", { mode: "certificate" }, "Signed receipts are on, with the"],
    ["off", undefined, "You already have a signing key file at"],
  ])(
    "with receipts %s, names the key beside the configuration",
    async (_state, signing, words) => {
      const file = path.join(dir, BESIDE_CONFIGURATION_IDENTITY_FILE_NAME);
      writeIdentity(file);
      writeConfig({ ...filedropConfig(), signing });
      expect((await checkJson()).problems).toEqual([]);
      const line = (await check()).stdout.split("\n")[1];
      expect(line).toContain(words);
      expect(line).toContain(`${file} (beside your configuration).`);
    },
  );

  test("reports a missing key beside the configuration, where a run looks", async () => {
    writeConfig({ ...filedropConfig(), signing: { mode: "certificate" } });
    const file = path.join(dir, BESIDE_CONFIGURATION_IDENTITY_FILE_NAME);
    expect(await onlyProblem()).toEqual({
      setting: "signing.identity_file",
      cause: { kind: "fileMissing", path: file },
      remedy: fingerprintCommand(),
    });
    expect((await check()).stdout).not.toContain("Signed receipts");
  });
});

test("alcove check gives the command with no --config-file for the default configuration", () => {
  expect(
    problemsReport(DEFAULT_CONFIG_PATH, [], undefined, {}, [], {
      state: "off",
    }),
  ).toMatch(/ run alcove config set signing\.mode=certificate$/);
});

test("alcove check passes over a signing.identity_file no run reads that cannot name a file here", async () => {
  writeConfig({
    ...filedropConfig(),
    signing: { mode: "none", identity_file: "C:identity.json" },
  });
  expect((await checkJson()).problems).toEqual([]);
  expect((await check()).stdout.split("\n")[1]).toBe(
    signedReceiptsOffLine(configFile),
  );
});

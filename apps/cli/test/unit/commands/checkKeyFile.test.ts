import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import YAML from "yaml";
import {
  CHECK_PROBLEMS_EXIT_CODE,
  type CheckOutput,
  type CheckProblem,
} from "@alcove/cli-contract";

import { buildCli } from "../../../src/cliParser";
import { configurationProblems } from "../../../src/commands/check";
import { loadConfig } from "../../../src/config/exchangeConfig";
import { saveKeyFile } from "../../../src/keyFile";
import {
  unfinishedRunNoteBesideKeyFile,
  unfinishedRunNoteText,
} from "../../../src/unfinishedRunNote";
import { captureProcessExit } from "../../exitCapture";
import { captureStdio } from "../../loggingTestSupport";
import { denyReads, restoreReads } from "../../readAccess";

const SECRET = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM";
const DAY_MS = 24 * 60 * 60 * 1000;

// A process running as root reads whatever its permissions say.
const runsAsRoot = process.getuid?.() === 0;

let dir: string;
let configFile: string;
let keyFile: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-check-key-"));
  configFile = path.join(dir, "alcove.yaml");
  keyFile = path.join(dir, ".alcove.key");
  fs.mkdirSync(path.join(dir, "shared"));
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
  fs.rmSync(dir, { recursive: true, force: true });
});

function writeConfig(extra: object = {}): void {
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      connection: { channel: "filedrop", path: path.join(dir, "shared") },
      linkage_terms: {
        version: "1.0.0",
        identity: "Test Party",
        date: "2025-01-01",
        algorithm: "psi",
        output: { expects_output: true, share_with_partner: false },
        deduplicate: false,
        linkage_fields: [{ name: "ssn", type: "ssn" }],
        linkage_keys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
      },
      ...extra,
    }),
  );
}

async function check(...args: string[]): Promise<{
  exit: string;
  exitCode: number | string | null | undefined;
  stdout: string;
}> {
  const exitSpy = captureProcessExit();
  const stdio = captureStdio();
  let exit = "";
  let exitCode: number | string | null | undefined;
  try {
    await buildCli([
      "check",
      "--config-file",
      configFile,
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
  return { exit, exitCode, stdout: stdio.stdoutWrites.join("") };
}

async function problems(...args: string[]): Promise<CheckProblem[]> {
  const { exit, exitCode, stdout } = await check("--json", ...args);
  expect(exit).toBe("");
  const { problems: found } = JSON.parse(stdout) as CheckOutput;
  expect(exitCode).toBe(
    found.length === 0 ? undefined : CHECK_PROBLEMS_EXIT_CODE,
  );
  return found;
}

/** The report's lines for one problem at the key file. */
async function reportLines(): Promise<string[]> {
  return (await check()).stdout.split("\n").slice(1, 3);
}

describe("alcove check, the key file", () => {
  test("finds no problem with a key file a run can use", async () => {
    writeConfig();
    saveKeyFile(keyFile, { sharedSecret: SECRET });
    expect(await problems()).toEqual([]);
  });

  test("reports the note an earlier run left, as a line and not a problem", async () => {
    writeConfig();
    saveKeyFile(keyFile, { sharedSecret: SECRET });
    const notePath = unfinishedRunNoteBesideKeyFile(keyFile);
    const startedAt = "2026-01-02T03:04:05.000Z";
    fs.writeFileSync(notePath, unfinishedRunNoteText(startedAt, "Partner"));

    const json = await check("--json");
    expect(json.exitCode).toBeUndefined();
    expect(JSON.parse(json.stdout)).toEqual({
      version: 1,
      problems: [],
      signing: { mode: "none" },
      unfinishedRun: { path: notePath, startedAt },
    });
    const report = await check();
    expect(report.exitCode).toBeUndefined();
    expect(report.stdout).toContain("no problems found.");
    expect(report.stdout.split("\n")).toContain(
      `An earlier run may have sent your data to your partner at ${startedAt}, ` +
        "and no exchange record of it was saved. If that run is still going, " +
        "it saves its record when it ends. If not, and you keep an account " +
        "of what you disclose, add that run to it. Its note is at " +
        `${notePath}, and the next run reports it and then replaces it.`,
    );
  });

  test.skipIf(runsAsRoot || process.platform === "win32")(
    "says nothing of a note where the key file's folder cannot be read",
    async () => {
      const locked = path.join(dir, "locked");
      fs.mkdirSync(locked);
      writeConfig();
      fs.chmodSync(locked, 0o000);
      try {
        const { stdout } = await check(
          "--json",
          "--key-file",
          path.join(locked, ".alcove.key"),
        );
        const output = JSON.parse(stdout) as CheckOutput;
        expect(output.problems).not.toEqual([]);
        expect(output.unfinishedRun).toBeUndefined();
      } finally {
        fs.chmodSync(locked, 0o700);
      }
    },
  );

  test("says nothing of a note where a key_store keeps the key", async () => {
    fs.writeFileSync(path.join(dir, "token"), "jwt");
    writeConfig({
      key_store: {
        backend: "vault",
        address: "https://vault.example.org:8200",
        path: "alcove/agency-b",
        auth: {
          method: "kubernetes",
          role: "alcove",
          service_account_token: "@./token",
        },
      },
    });
    fs.writeFileSync(
      unfinishedRunNoteBesideKeyFile(keyFile),
      unfinishedRunNoteText("2026-01-02T03:04:05.000Z", undefined),
    );
    expect((await configurationProblems(configFile)).unfinishedRun).toBe(
      undefined,
    );
  });

  test("reports a missing key file whose folder is there, with a new invitation", async () => {
    writeConfig();
    expect(await problems()).toEqual([
      {
        setting: "key_store",
        cause: { kind: "fileMissing", path: keyFile },
        remedy: { kind: "newInvitation" },
      },
    ]);
    expect(await reportLines()).toEqual([
      `  key_store: There is no file at ${keyFile}.`,
      "    To fix, if your key file is elsewhere, name it with --key-file; " +
        "if your partner sent you an invitation, run alcove exchange " +
        "--invitation with it, which saves the key; otherwise make a new " +
        "shared secret with your partner: one of you runs alcove invite, " +
        "and the other runs alcove accept with that invitation.",
    ]);
    expect((await reportLines())[1]).toContain("--invitation");
  });

  test("reports a link to a missing file as not a file, to be moved aside", async () => {
    writeConfig();
    fs.symlinkSync(path.join(dir, "gone.key"), keyFile);
    expect(await problems()).toEqual([
      {
        setting: "key_store",
        cause: { kind: "notAFile", path: keyFile },
        remedy: { kind: "newInvitation" },
      },
    ]);
    expect((await reportLines())[1]).toContain(
      "move what is at that path aside",
    );
  });

  test.skipIf(process.platform === "win32")(
    "reports a link that loops as not a file, as a run does",
    async () => {
      writeConfig();
      fs.symlinkSync(keyFile, keyFile);
      expect(await problems()).toEqual([
        {
          setting: "key_store",
          cause: { kind: "notAFile", path: keyFile },
          remedy: { kind: "newInvitation" },
        },
      ]);
    },
  );

  test("reports a missing key file whose folder is not there, with a mount remedy", async () => {
    writeConfig();
    const absent = path.join(dir, "mnt", ".alcove.key");
    expect(await problems("--key-file", absent)).toEqual([
      {
        setting: "key_store",
        cause: { kind: "fileMissing", path: absent },
        remedy: { kind: "mountFolder", folder: path.join(dir, "mnt") },
      },
    ]);
  });

  test("reports a folder at the key file's path as not a file", async () => {
    writeConfig();
    fs.mkdirSync(keyFile);
    expect(await problems()).toEqual([
      {
        setting: "key_store",
        cause: { kind: "notAFile", path: keyFile },
        remedy: { kind: "newInvitation" },
      },
    ]);
    expect((await reportLines())[1]).toBe(
      "    To fix, if your key file is elsewhere, name it with --key-file; " +
        "otherwise move what is at that path aside and make a new shared " +
        "secret with your partner: one of you runs alcove invite, and the " +
        "other runs alcove accept with that invitation.",
    );
  });

  test.skipIf(runsAsRoot)(
    "reports a key file this process cannot read, with a grant-access remedy",
    async () => {
      writeConfig();
      saveKeyFile(keyFile, { sharedSecret: SECRET });
      denyReads(keyFile);
      try {
        expect(await problems()).toEqual([
          {
            setting: "key_store",
            cause: { kind: "fileUnreadable", path: keyFile },
            remedy: { kind: "grantAccess", path: keyFile },
          },
        ]);
      } finally {
        restoreReads(keyFile);
      }
    },
  );

  test("reports a key file whose read alone is refused, with a grant-access remedy", async () => {
    writeConfig();
    saveKeyFile(keyFile, { sharedSecret: SECRET });
    const read = fs.readFileSync;
    vi.spyOn(fs, "readFileSync").mockImplementation(((
      file: fs.PathOrFileDescriptor,
      ...rest: unknown[]
    ) => {
      if (file === keyFile)
        throw Object.assign(new Error("EACCES: refused"), {
          code: "EACCES",
          syscall: "open",
        });
      return (read as (...a: unknown[]) => unknown)(file, ...rest);
    }) as typeof fs.readFileSync);
    expect(
      (await configurationProblems(configFile, { keyFile })).problems,
    ).toEqual([
      {
        setting: "key_store",
        cause: { kind: "fileUnreadable", path: keyFile },
        remedy: { kind: "grantAccess", path: keyFile },
      },
    ]);
  });

  test("reports a key file that holds no key, with a new invitation", async () => {
    writeConfig();
    fs.writeFileSync(keyFile, "not a key", { mode: 0o600 });
    expect(await problems()).toEqual([
      {
        setting: "key_store",
        cause: { kind: "keyMalformed", path: keyFile },
        remedy: { kind: "newInvitation" },
      },
    ]);
    expect(await reportLines()).toEqual([
      `  key_store: ${keyFile} is not a key file this version of Alcove can read.`,
      "    To fix, if your key file is elsewhere, name it with --key-file; " +
        "otherwise repair the key file (do not put an older copy in its " +
        "place). If you cannot, move it aside and make a new shared secret " +
        "with your partner: one of you runs alcove invite, and the other " +
        "runs alcove accept with that invitation.",
    ]);
  });

  test("reports a key file a newer version wrote, with the update remedy and no removal", async () => {
    writeConfig();
    fs.writeFileSync(
      keyFile,
      JSON.stringify({ version: 99, sharedSecret: SECRET }),
      { mode: 0o600 },
    );
    expect(await problems()).toEqual([
      {
        setting: "key_store",
        cause: { kind: "keyFormatNewer", path: keyFile },
        remedy: { kind: "updateAlcove" },
      },
    ]);
    const lines = await reportLines();
    expect(lines[0]).toBe(
      `  key_store: The key file at ${keyFile} was written by a newer ` +
        "version of Alcove, in a format this version cannot read.",
    );
    expect(lines.join("\n")).not.toContain("remove");
  });

  test("reports a key file too large to read as one that holds no key", async () => {
    writeConfig();
    saveKeyFile(keyFile, { sharedSecret: SECRET });
    const read = fs.readFileSync;
    vi.spyOn(fs, "readFileSync").mockImplementation(((
      file: fs.PathOrFileDescriptor,
      ...rest: unknown[]
    ) => {
      if (file === keyFile)
        throw Object.assign(new Error("file too large"), {
          code: "ERR_FS_FILE_TOO_LARGE",
        });
      return (read as (...a: unknown[]) => unknown)(file, ...rest);
    }) as typeof fs.readFileSync);
    expect(
      (await configurationProblems(configFile, { keyFile })).problems,
    ).toEqual([
      {
        setting: "key_store",
        cause: { kind: "keyMalformed", path: keyFile },
        remedy: { kind: "newInvitation" },
      },
    ]);
  });

  test("reports an expired key, which a run refuses, with a new invitation", async () => {
    writeConfig();
    const expires = new Date(Date.now() - DAY_MS).toISOString();
    saveKeyFile(keyFile, { sharedSecret: SECRET, expires });
    expect(() => loadConfig({ configFile, keyFile })).toThrow(/expired at/);
    expect(await problems()).toEqual([
      {
        setting: "key_store",
        cause: { kind: "keyExpired", path: keyFile },
        remedy: { kind: "newInvitation" },
      },
    ]);
    expect(await reportLines()).toEqual([
      `  key_store: The shared secret in ${keyFile} has expired.`,
      "    To fix, remove the expired key file and make a new shared secret " +
        "with your partner: one of you runs alcove invite, and the other " +
        "runs alcove accept with that invitation.",
    ]);
  });

  test("does not report a key expiring within the run's warning window, which a run uses", async () => {
    writeConfig({ authentication: { token_max_age_days: 90 } });
    const expires = new Date(Date.now() + DAY_MS).toISOString();
    saveKeyFile(keyFile, { sharedSecret: SECRET, expires });
    expect(() => loadConfig({ configFile, keyFile })).not.toThrow();
    expect(await problems()).toEqual([]);
  });

  test("skips the key file where a key_store is set", async () => {
    fs.writeFileSync(path.join(dir, "token"), "jwt");
    writeConfig({
      key_store: {
        backend: "vault",
        address: "https://vault.example.org:8200",
        path: "alcove/agency-b",
        auth: {
          method: "kubernetes",
          role: "alcove",
          service_account_token: "@./token",
        },
      },
    });
    fs.mkdirSync(keyFile);
    expect(await problems()).toEqual([]);
  });

  test("checks the key file --key-file names, without --relay", async () => {
    writeConfig();
    const elsewhere = path.join(dir, "elsewhere.key");
    saveKeyFile(elsewhere, { sharedSecret: SECRET });
    expect(await problems("--key-file", elsewhere)).toEqual([]);
    const expired = path.join(dir, "expired.key");
    saveKeyFile(expired, {
      sharedSecret: SECRET,
      expires: new Date(Date.now() - DAY_MS).toISOString(),
    });
    expect(await problems("--key-file", expired)).toEqual([
      {
        setting: "key_store",
        cause: { kind: "keyExpired", path: expired },
        remedy: { kind: "newInvitation" },
      },
    ]);
  });

  describe("where the run saves the rotated key", () => {
    /** Serve `mountinfo` as /proc/self/mountinfo. */
    function serveMountInfo(mountinfo: string): void {
      const read = fs.readFileSync;
      vi.spyOn(fs, "readFileSync").mockImplementation(((
        file: fs.PathOrFileDescriptor,
        ...rest: unknown[]
      ) =>
        file === "/proc/self/mountinfo"
          ? mountinfo
          : (read as (...a: unknown[]) => unknown)(
              file,
              ...rest,
            )) as typeof fs.readFileSync);
    }

    /** Refuse write access to `folder` with `code`, as the system does. */
    function refuseWrites(folder: string, code: string): void {
      const access = fsp.access;
      vi.spyOn(fsp, "access").mockImplementation(((
        target: string,
        mode?: number,
      ) =>
        target === folder && mode === fs.constants.W_OK
          ? Promise.reject(Object.assign(new Error(code), { code }))
          : access(target, mode)) as typeof fsp.access);
    }

    test("reports a key file that is a mount point of its own, with the run's remedy", async () => {
      writeConfig();
      saveKeyFile(keyFile, { sharedSecret: SECRET });
      const entry = path.join(fs.realpathSync(dir), ".alcove.key");
      serveMountInfo(
        "165 148 0:47 /secrets /run/secrets rw,relatime - virtiofs virtiofs2 rw\n" +
          `166 148 0:47 /secrets/key ${entry} rw,relatime - virtiofs virtiofs2 rw\n`,
      );
      expect(await problems()).toEqual([
        {
          setting: "key_store",
          cause: { kind: "keyFileMounted", path: keyFile },
          remedy: { kind: "mountFolder", folder: dir },
        },
      ]);
      expect(await reportLines()).toEqual([
        `  key_store: The key file ${keyFile} is a mount point of its own, ` +
          "and saving the rotated key renames a new file over it, which a " +
          "mount point refuses.",
        `    To fix, mount the folder ${dir} instead of the key file alone, ` +
          "and name the key file inside it with --key-file.",
      ]);
    });

    test("reports a key file that is a mount point in an unwritable folder as the mount point alone", async () => {
      writeConfig();
      saveKeyFile(keyFile, { sharedSecret: SECRET });
      const entry = path.join(fs.realpathSync(dir), ".alcove.key");
      serveMountInfo(
        `166 148 0:47 /secrets/key ${entry} rw,relatime - virtiofs virtiofs2 rw\n`,
      );
      refuseWrites(dir, "EROFS");
      expect(await problems()).toEqual([
        {
          setting: "key_store",
          cause: { kind: "keyFileMounted", path: keyFile },
          remedy: { kind: "mountFolder", folder: dir },
        },
      ]);
    });

    test("does not report a key file inside a mounted folder", async () => {
      writeConfig();
      saveKeyFile(keyFile, { sharedSecret: SECRET });
      serveMountInfo(
        `165 148 0:47 /secrets ${fs.realpathSync(dir)} rw,relatime - virtiofs virtiofs2 rw\n`,
      );
      expect(await problems()).toEqual([]);
    });

    test("reports a key folder this process cannot write in, with a grant-access remedy", async () => {
      writeConfig();
      saveKeyFile(keyFile, { sharedSecret: SECRET });
      refuseWrites(dir, "EACCES");
      expect(await problems()).toEqual([
        {
          setting: "key_store",
          cause: { kind: "folderUnreachable", path: dir },
          remedy: { kind: "grantAccess", path: dir },
        },
      ]);
      expect(await reportLines()).toEqual([
        `  key_store: This process could not read and write in the folder ${dir}.`,
        `    To fix, give the user this process runs as permission to read and write in ${dir}; in a container, that is the user the container runs as.`,
      ]);
    });

    test("reports a key folder the system refuses writes in for another reason, with a mount remedy", async () => {
      writeConfig();
      saveKeyFile(keyFile, { sharedSecret: SECRET });
      refuseWrites(dir, "EROFS");
      expect(await problems()).toEqual([
        {
          setting: "key_store",
          cause: { kind: "folderUnreachable", path: dir },
          remedy: { kind: "mountFolder", folder: dir },
        },
      ]);
      expect(await reportLines()).toEqual([
        `  key_store: This process could not read and write in the folder ${dir}.`,
        `    To fix, mount the folder ${dir} that holds the key file at that ` +
          "path, writable (for example without :ro): the run saves the " +
          "rotated key there, and this process could not write in it.",
      ]);
    });

    test.skipIf(runsAsRoot || process.platform === "win32")(
      "reports a key folder whose permissions refuse writes, and writes nothing",
      async () => {
        writeConfig();
        saveKeyFile(keyFile, { sharedSecret: SECRET });
        const folder = path.join(dir, "keys");
        const key = path.join(folder, "the.key");
        fs.mkdirSync(folder);
        saveKeyFile(key, { sharedSecret: SECRET });
        fs.chmodSync(folder, 0o500);
        try {
          expect(await problems("--key-file", key)).toEqual([
            {
              setting: "key_store",
              cause: { kind: "folderUnreachable", path: folder },
              remedy: { kind: "grantAccess", path: folder },
            },
          ]);
          expect(fs.readdirSync(folder)).toEqual(["the.key"]);
        } finally {
          fs.chmodSync(folder, 0o700);
        }
      },
    );

    test("reports only a missing key file, not the folder that would hold it, which cannot be written in", async () => {
      writeConfig();
      refuseWrites(dir, "EACCES");
      expect(await problems()).toEqual([
        {
          setting: "key_store",
          cause: { kind: "fileMissing", path: keyFile },
          remedy: { kind: "newInvitation" },
        },
      ]);
    });

    test("finds no problem where the key file is in a writable folder that is no mount point", async () => {
      writeConfig();
      saveKeyFile(keyFile, { sharedSecret: SECRET });
      serveMountInfo("165 148 0:47 / / rw,relatime - overlay overlay rw\n");
      expect(await problems()).toEqual([]);
    });
  });
});

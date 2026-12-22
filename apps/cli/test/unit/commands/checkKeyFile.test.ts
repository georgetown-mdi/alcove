import fs from "node:fs";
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

  test("reports a link to a missing file as not a file, with removal in the remedy", async () => {
    writeConfig();
    fs.symlinkSync(path.join(dir, "gone.key"), keyFile);
    expect(await problems()).toEqual([
      {
        setting: "key_store",
        cause: { kind: "notAFile", path: keyFile },
        remedy: { kind: "newInvitation" },
      },
    ]);
    expect((await reportLines())[1]).toContain("remove what is at that path");
  });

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
        "otherwise remove what is at that path and make a new shared secret " +
        "with your partner: one of you runs alcove invite, and the other " +
        "runs alcove accept with that invitation.",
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
    expect((await reportLines())[0]).toBe(
      `  key_store: ${keyFile} is not a key file this version of Alcove can read.`,
    );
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
});

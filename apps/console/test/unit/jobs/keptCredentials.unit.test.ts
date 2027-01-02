import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { endNaming, recordNaming } from "@jobs/keptCredentials";
import {
  materializeSftpCredential,
  pastedCredentialPlace,
  setupSftpCredentialScratchDir,
  sweepPastedCredentials,
} from "@jobs/sftpScratch";
import { SIGNING_IDENTITY_FILE_NAME } from "@alcove/cli-contract/signing-identity-location";
import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import {
  loggedWarnings,
  refuseRecordWrite,
} from "../../utils/credentialWarnings";
import { stubPlatform } from "../../utils/stubPlatform";

const { scratchDir, cleanup } = trackScratchDirs();

let base: string;
let scratch: string;
let work: string;

beforeEach(() => {
  base = scratchDir("kept-credentials");
  scratch = path.join(base, "credentials");
  work = path.join(base, "work");
  fs.mkdirSync(scratch);
  fs.mkdirSync(work);
});

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

function configurationNaming(credential: string): string {
  return [
    "connection:",
    "  channel: sftp",
    "  server:",
    "    host: sftp.example.org",
    `    password: "@${credential}"`,
    "",
  ].join("\n");
}

function writeConfiguration(folder: string, text: string): string {
  const configPath = path.join(folder, "alcove.yaml");
  fs.writeFileSync(configPath, text);
  return configPath;
}

/** A pasted credential the `alcove.yaml` in `folder` names, recorded as the
 * console records it. */
function savedCredential(folder = work): string {
  const credential = materializeSftpCredential(scratch, "pasted-secret");
  recordNaming(credential, folder);
  writeConfiguration(folder, configurationNaming(credential));
  return credential;
}

/** Start a console on `folder`. */
function start(folder = work): void {
  setupSftpCredentialScratchDir(scratch, folder, []);
}

describe("a start", () => {
  test("keeps a named credential, owner-only, beside a record of the path alone", () => {
    const credential = savedCredential();
    start();
    start();
    expect(fs.readFileSync(credential, "utf8")).toBe("pasted-secret");
    const [name, record, ...others] = fs.readdirSync(scratch).sort();
    expect(others).toEqual([]);
    expect(name).toBe(path.basename(credential));
    expect(fs.readFileSync(path.join(scratch, record), "utf8")).toBe(
      path.join(work, "alcove.yaml"),
    );
    for (const file of [name, record])
      expect(fs.statSync(path.join(scratch, file)).mode & 0o777).toBe(0o600);
  });

  test("deletes one that was never saved, and what an interrupted write left", () => {
    const credential = materializeSftpCredential(scratch, "pasted-secret");
    fs.writeFileSync(`${credential}.tmp.12`, "pasted-sec");
    // As macOS and Windows leave it, for a credential and for a record.
    for (const folder of [`${credential}.tmp.13`, `${credential}.1-2.tmp.13`]) {
      fs.mkdirSync(folder);
      fs.writeFileSync(path.join(folder, "alcove.tmp"), "pasted-sec");
    }
    start();
    expect(fs.readdirSync(scratch)).toEqual([]);
  });

  test("goes on past an interrupted write's folder that holds another file, and logs it", () => {
    const warnings = loggedWarnings();
    const credential = materializeSftpCredential(scratch, "pasted-secret");
    const folder = `${credential}.tmp.13`;
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, "alcove.tmp"), "pasted-sec");
    fs.writeFileSync(path.join(folder, ".DS_Store"), "another program's");

    start();

    expect(fs.readdirSync(scratch)).toEqual([path.basename(folder)]);
    expect(fs.readdirSync(folder)).toEqual([".DS_Store"]);
    expect(fs.readFileSync(path.join(folder, ".DS_Store"), "utf8")).toBe(
      "another program's",
    );
    sweepPastedCredentials(scratch, work);
    const line =
      `Could not check or delete ${path.basename(folder)} in the console's ` +
      "credential folder (ENOTEMPTY). The console tries again later; to " +
      "remove it now, delete it yourself.";
    expect(warnings()).toEqual([line, line]);
  });

  test("refuses the start where an interrupted write's folder cannot be removed", () => {
    const folder = `${materializeSftpCredential(scratch, "pasted-secret")}.tmp.13`;
    fs.mkdirSync(folder);
    const rmdirSync = fs.rmdirSync;
    vi.spyOn(fs, "rmdirSync").mockImplementation((target) => {
      if (target === folder)
        throw Object.assign(new Error("EPERM"), { code: "EPERM" });
      rmdirSync(target);
    });
    expect(() => start()).toThrow("swept (EPERM)");
  });

  test("keeps a folder of any other name", () => {
    const others = ["lost+found", "mine.tmp.13"];
    for (const name of others) {
      fs.mkdirSync(path.join(scratch, name));
      fs.writeFileSync(path.join(scratch, name, "alcove.tmp"), "x");
    }
    start();
    expect(fs.readdirSync(scratch).sort()).toEqual(others);
  });

  test.each([
    ["another credential", configurationNaming("/secrets/password.txt")],
    [
      "a comment",
      configurationNaming("/other").concat("# CREDENTIAL is the old one\n"),
    ],
    ["another channel", "connection:\n  channel: filedrop\n  path: /share\n"],
  ])("deletes one whose alcove.yaml names %s instead", (_name, text) => {
    const credential = savedCredential();
    writeConfiguration(work, text.replace("CREDENTIAL", credential));
    start();
    expect(fs.readdirSync(scratch)).toEqual([]);
  });

  test.each([
    ["gone", (file: string) => fs.rmSync(file)],
    ["empty", (file: string) => fs.writeFileSync(file, "")],
    ["not YAML", (file: string) => fs.writeFileSync(file, "a: [b\n")],
    [
      "not a file",
      (file: string) => {
        fs.rmSync(file);
        fs.mkdirSync(file);
      },
    ],
  ])("keeps one whose alcove.yaml is %s", (_name, change) => {
    const credential = savedCredential();
    change(path.join(work, "alcove.yaml"));
    start();
    expect(fs.existsSync(credential)).toBe(true);
  });

  test("keeps a signing key where the credential folder is the signing folder", () => {
    const key = path.join(scratch, SIGNING_IDENTITY_FILE_NAME);
    fs.writeFileSync(key, "{}");
    fs.writeFileSync(path.join(scratch, "other.json"), "{}");
    start();
    sweepPastedCredentials(scratch, work);
    expect(fs.readdirSync(scratch)).toEqual([SIGNING_IDENTITY_FILE_NAME]);
  });

  test("on another folder keeps one, whether or not the first can be reached", () => {
    const credential = savedCredential();
    const other = path.join(base, "other");
    fs.mkdirSync(other);
    writeConfiguration(other, configurationNaming("/secrets/password.txt"));
    start(other);
    expect(fs.existsSync(credential)).toBe(true);
    fs.renameSync(work, path.join(base, "unplugged"));
    start(other);
    expect(fs.existsSync(credential)).toBe(true);
  });

  test("on another folder at the same path keeps one", () => {
    const credential = savedCredential();
    fs.renameSync(work, path.join(base, "first-mount"));
    fs.mkdirSync(work);
    writeConfiguration(work, configurationNaming("/secrets/password.txt"));
    start();
    expect(fs.existsSync(credential)).toBe(true);
  });

  test("on the credential folder at another path keeps one and its record", () => {
    const credential = savedCredential();
    const before = fs.readdirSync(scratch).sort();
    expect(before).toEqual([
      path.basename(credential),
      expect.stringContaining(`${path.basename(credential)}.`),
    ]);
    const moved = path.join(base, "moved");
    fs.renameSync(scratch, moved);
    setupSftpCredentialScratchDir(moved, work, []);
    sweepPastedCredentials(moved, work);
    expect(fs.readdirSync(moved).sort()).toEqual(before);
  });

  test("on a copy of the folder keeps one the first folder stops naming", () => {
    const credential = savedCredential();
    const copy = path.join(base, "copy");
    fs.cpSync(work, copy, { recursive: true });
    start(copy);
    writeConfiguration(work, configurationNaming("/secrets/password.txt"));
    start();
    expect(fs.existsSync(credential)).toBe(true);
    writeConfiguration(copy, configurationNaming("/secrets/password.txt"));
    start();
    expect(fs.readdirSync(scratch)).toEqual([]);
  });

  // Node gives a bigint stat field as signed, so one with its top bit set
  // reads negative.
  test.each([
    ["an inode of 2^63 or more", { ino: BigInt.asIntN(64, 2n ** 63n + 5n) }],
    ["a creation time before 1970", { birthtimeNs: -5n }],
  ])("recognizes the record of a folder with %s", (_name, fields) => {
    stubFolderStat(work, fields);
    const credential = savedCredential();
    const other = path.join(base, "other");
    fs.mkdirSync(other);
    start(other);
    expect(fs.existsSync(credential)).toBe(true);
  });

  test("keeps one its alcove.yaml names where no record is recognized", () => {
    const credential = savedCredential();
    const readdirSync = fs.readdirSync;
    vi.spyOn(fs, "readdirSync").mockImplementation(((target, options) =>
      options === undefined
        ? readdirSync(target).filter(
            (name) => name === path.basename(credential),
          )
        : readdirSync(
            target,
            options as { withFileTypes: true },
          )) as typeof fs.readdirSync);
    start();
    expect(fs.existsSync(credential)).toBe(true);
  });
});

/** Answer a bigint stat of `folder` with `fields` in place of its own. */
function stubFolderStat(
  folder: string,
  fields: { ino?: bigint; birthtimeNs?: bigint },
): void {
  const statSync = fs.statSync;
  vi.spyOn(fs, "statSync").mockImplementation(((target, options) => {
    const stats = statSync(target, options);
    return target === folder && options?.bigint === true
      ? Object.assign(stats as object, fields)
      : stats;
  }) as typeof fs.statSync);
}

describe("a write that ends without naming the credential", () => {
  test("drops the record it made where no file is there", () => {
    const credential = materializeSftpCredential(scratch, "pasted-secret");
    endNaming(credential, work, recordNaming(credential, work));
    sweepPastedCredentials(scratch, work);
    expect(fs.readdirSync(scratch)).toEqual([]);
  });

  test("leaves an earlier record, whose file the operator may have moved", () => {
    const credential = savedCredential();
    fs.rmSync(path.join(work, "alcove.yaml"));
    endNaming(credential, work, recordNaming(credential, work));
    sweepPastedCredentials(scratch, work);
    expect(fs.existsSync(credential)).toBe(true);
  });
});

/** Make every delete of `entry` fail as a file this account may not
 * delete does. */
function refuseDelete(entry: string): void {
  const rmSync = fs.rmSync;
  vi.spyOn(fs, "rmSync").mockImplementation((target, options) => {
    if (target === entry)
      throw Object.assign(new Error(`EPERM: ${entry}`), { code: "EPERM" });
    rmSync(target, options);
  });
}

describe("an entry a sweep cannot handle", () => {
  test("refuses the start where it is a credential that cannot be deleted", () => {
    const credential = materializeSftpCredential(scratch, "pasted-secret");
    refuseDelete(credential);
    expect(() => start()).toThrow(
      expect.objectContaining({
        name: "JobApiConfigError",
        message: expect.stringContaining("swept (EPERM)") as string,
      }) as Error,
    );
  });

  test("is logged after startup by name and errno, and the others are swept", () => {
    const warnings = loggedWarnings();
    const [stuck, other] = [1, 2].map(() =>
      materializeSftpCredential(scratch, "pasted-secret"),
    );
    refuseDelete(stuck);
    sweepPastedCredentials(scratch, work);
    expect(fs.readdirSync(scratch)).toEqual([path.basename(stuck)]);
    expect(fs.existsSync(other)).toBe(false);
    expect(warnings()).toEqual([
      `Could not check or delete ${path.basename(stuck)} in the console's ` +
        "credential folder (EPERM). The console tries again later; to " +
        "remove it now, delete it yourself.",
    ]);
  });

  test("is a warning to keep a named credential whose record fails", () => {
    const warnings = loggedWarnings();
    const credential = materializeSftpCredential(scratch, "pasted-secret");
    writeConfiguration(work, configurationNaming(credential));
    refuseRecordWrite(credential);
    start();
    sweepPastedCredentials(scratch, work);
    expect(fs.readdirSync(scratch)).toEqual([path.basename(credential)]);
    const line =
      `Could not note that ${path.basename(credential)} in the console's ` +
      "credential folder is in use (ENOSPC). Keep the file: alcove.yaml " +
      "names it. The console tries again later.";
    expect(warnings()).toEqual([line, line]);
  });

  test("is logged where it is a record a write cannot drop", () => {
    const warnings = loggedWarnings();
    const credential = materializeSftpCredential(scratch, "pasted-secret");
    const recordedHere = recordNaming(credential, work);
    const [record] = fs
      .readdirSync(scratch)
      .filter((name) => name !== path.basename(credential));
    refuseDelete(path.join(scratch, record));
    expect(() => endNaming(credential, work, recordedHere)).not.toThrow();
    expect(warnings()).toEqual([expect.stringContaining(record)]);
  });

  test("is never a directory the console did not make", () => {
    const warnings = loggedWarnings();
    const lost = path.join(scratch, "lost+found");
    fs.mkdirSync(path.join(scratch, "77"), { recursive: true });
    fs.mkdirSync(lost);
    fs.writeFileSync(path.join(lost, "found"), "data");
    fs.chmodSync(lost, 0o000);
    try {
      start();
      sweepPastedCredentials(scratch, work);
    } finally {
      fs.chmodSync(lost, 0o700);
    }
    expect(fs.readdirSync(scratch).sort()).toEqual(["77", "lost+found"]);
    expect(fs.readdirSync(lost)).toEqual(["found"]);
    expect(warnings()).toEqual([]);
  });
});

describe("where a pasted credential's file lasts", () => {
  const ROOT = "1 0 0:63 / / rw - overlay overlay rw";

  test.each([
    ["container", [ROOT]],
    ["container", [ROOT, "2 1 0:9 / /run rw - tmpfs tmpfs rw"]],
    ["container", [ROOT, "2 1 254:1 /v/_data /run/other rw - ext4 /dev/a rw"]],
    ["mount", [ROOT, "2 1 254:1 /v /run/alcove rw master:1 - ext4 /dev/a rw"]],
    [
      "mount",
      [
        ROOT,
        "2 1 0:9 / /run rw - tmpfs tmpfs rw",
        "3 2 254:1 /v /run/alcove/a\\040b rw - ext4 /dev/a rw",
      ],
    ],
  ])("is the %s for %j", (place, lines) => {
    stubPlatform("linux");
    expect(
      pastedCredentialPlace("/run/alcove/a b", () => lines.join("\n")),
    ).toBe(place);
  });

  test("is the container where the mounts cannot be read", () => {
    stubPlatform("linux");
    expect(
      pastedCredentialPlace("/run/alcove/x", () => {
        throw new Error("denied");
      }),
    ).toBe("container");
  });

  test("is the account on a native install", () => {
    stubPlatform("win32");
    expect(pastedCredentialPlace("C:\\creds")).toBe("account");
  });
});

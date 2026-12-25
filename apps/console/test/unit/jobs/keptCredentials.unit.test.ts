import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { endNaming, recordNaming } from "@jobs/keptCredentials";
import {
  materializeSftpCredential,
  pastedCredentialPlace,
  setupSftpCredentialScratchDir,
  sweepPastedCredentials,
} from "@jobs/sftpScratch";
import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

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

afterEach(cleanup);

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
    fs.mkdirSync(path.join(scratch, "77", "deeper"), { recursive: true });
    fs.writeFileSync(path.join(scratch, "77", "deeper", "left"), "secret");
    start();
    expect(fs.readdirSync(scratch)).toEqual([]);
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
});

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

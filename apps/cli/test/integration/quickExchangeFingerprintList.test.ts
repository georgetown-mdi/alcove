import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
  vi,
} from "vitest";

import { describeCliRun, startCli } from "../cliProcess";
import type { FinishedCli } from "../cliProcess";
import {
  localPath,
  remotePath,
  serverAuth,
  sftpServer,
} from "../sftpServer/testContext";

/**
 * The quick exchange's `--server-host-key-fingerprint`, given more than once:
 * each value is a pin, the server's key must match one of them, and a key
 * matching none ends the run before any credential is sent. Two `alcove`
 * processes against the test SFTP server, as an operator types them.
 */

vi.setConfig({ testTimeout: 120_000 });

const RUN_BUDGET_MS = 90_000;

const INPUT_A =
  "first_name,last_name,date_of_birth\n" +
  "Bob,Jones,1990-01-02\n" +
  "Carol,Lee,1985-07-16\n";
const INPUT_B =
  "first_name,last_name,date_of_birth\n" +
  "Zoe,Adams,2001-03-03\n" +
  "Bob,Jones,1990-01-02\n";

const srv = sftpServer();
const LOCAL_ROOT = localPath(srv, "fingerprintlist");
const REMOTE_ROOT = remotePath(srv, "fingerprintlist");

let work: string;

beforeAll(async () => {
  await fsp.rm(LOCAL_ROOT, { recursive: true, force: true });
  await fsp.mkdir(LOCAL_ROOT, { recursive: true });
});

afterAll(async () => {
  await fsp.rm(LOCAL_ROOT, { recursive: true, force: true });
});

beforeEach(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-fingerprint-list-"));
});

afterEach(() => {
  fs.rmSync(work, { recursive: true, force: true });
});

/** A well-formed fingerprint that differs from `real` in one base64 digit. */
function otherFingerprint(real: string): string {
  const prefix = "SHA256:";
  const body = real.slice(prefix.length);
  const flipped = body[5] === "A" ? "B" : "A";
  return `${prefix}${body.slice(0, 5)}${flipped}${body.slice(6)}`;
}

/** Run one party of a quick exchange, pinning each fingerprint in `pins`. */
function runParty(
  tag: string,
  side: "a" | "b",
  pins: string[],
): Promise<FinishedCli> {
  const user = side === "a" ? srv.usera : srv.userb;
  const { hostKeyFingerprint: _unusedPin, ...auth } = serverAuth(user);
  const cwd = path.join(work, side);
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd, "in.csv"), side === "a" ? INPUT_A : INPUT_B);
  const credentialFlag =
    auth.password !== undefined ? "--server-password" : "--server-private-key";
  const credentialFile = path.join(work, `${side}-credential`);
  fs.writeFileSync(credentialFile, auth.password ?? auth.privateKey ?? "", {
    mode: 0o600,
  });
  return startCli({
    args: [
      "--identity",
      `party ${side}`,
      ...pins.flatMap((pin) => ["--server-host-key-fingerprint", pin]),
      credentialFlag,
      `@${credentialFile}`,
      "--polling-frequency",
      "200ms",
      `sftp://${auth.username}@${srv.host}:${srv.port}${REMOTE_ROOT}/${tag}`,
      "in.csv",
      "out",
    ],
    cwd,
    timeoutMs: RUN_BUDGET_MS,
  }).finished;
}

test("a key matching either of two pinned fingerprints is accepted, whichever is listed first", async () => {
  const tag = "either";
  await fsp.mkdir(path.join(LOCAL_ROOT, tag), { recursive: true });
  const other = otherFingerprint(srv.hostKeyFingerprint);
  const [a, b] = await Promise.all([
    runParty(tag, "a", [srv.hostKeyFingerprint, other]),
    runParty(tag, "b", [other, srv.hostKeyFingerprint]),
  ]);
  expect(a.exitCode, describeCliRun("party a", a)).toBe(0);
  expect(b.exitCode, describeCliRun("party b", b)).toBe(0);
});

test("a key matching neither of two pinned fingerprints is refused", async () => {
  const tag = "neither";
  await fsp.mkdir(path.join(LOCAL_ROOT, tag), { recursive: true });
  const first = otherFingerprint(srv.hostKeyFingerprint);
  const second = "SHA256:" + "A".repeat(43);
  expect(second).not.toBe(srv.hostKeyFingerprint);
  const run = await runParty(tag, "a", [first, second]);
  expect(run.exitCode, describeCliRun("party a", run)).not.toBe(0);
  expect(run.stderr).toMatch(/SFTP host-key verification failed/);
  expect(run.stderr).toMatch(/does not match any of the 2 pinned fingerprints/);
});

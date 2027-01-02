import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, beforeEach, expect, test } from "vitest";
import YAML from "yaml";

import { describeCliRun, startCli } from "../../cliProcess";

import type { FinishedCli, RunningCli } from "../../cliProcess";

/**
 * Accepting a shared-folder invitation without naming a folder of one's own:
 * the command that `alcove accept` prints, and that every refusal of the file
 * repeats, sets the folder. Every step is a real child process.
 */

const DEADLINE_MS = 90_000;
const TEST_TIMEOUT_MS = 240_000;

const CSV =
  "ssn,first_name,last_name,date_of_birth\n" + "123456789,Ann,Lee,1990-01-02\n";

let work: string;
let share: string;
let inviterDir: string;
let acceptorDir: string;
let configFile: string;
const started: RunningCli[] = [];

beforeEach(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-accepted-folder-"));
  share = path.join(work, "share");
  inviterDir = path.join(work, "inviter");
  acceptorDir = path.join(work, "acceptor");
  for (const dir of [share, inviterDir, acceptorDir]) fs.mkdirSync(dir);
  for (const dir of [inviterDir, acceptorDir])
    fs.writeFileSync(path.join(dir, "input.csv"), CSV);
  configFile = path.join(acceptorDir, "alcove.yaml");
});

afterEach(async () => {
  await Promise.all(started.splice(0).map((running) => running.stop()));
  fs.rmSync(work, { recursive: true, force: true });
}, 30_000);

async function run(
  cwd: string,
  args: string[],
  exitCode = 0,
): Promise<FinishedCli> {
  const running = startCli({ args, cwd, timeoutMs: DEADLINE_MS });
  started.push(running);
  const finished = await running.finished;
  expect(finished.exitCode, describeCliRun(args.join(" "), finished)).toBe(
    exitCode,
  );
  return finished;
}

/** Mint an invitation over `connection`, and accept it naming no folder. */
async function accept(connection?: object): Promise<FinishedCli> {
  await run(inviterDir, [
    "init",
    "--identity",
    "Agency A",
    pathToFileURL(share).href,
    "input.csv",
  ]);
  if (connection !== undefined) {
    const file = path.join(inviterDir, "alcove.yaml");
    const doc = YAML.parseDocument(fs.readFileSync(file, "utf8"));
    doc.set("connection", connection);
    fs.writeFileSync(file, doc.toString());
  }
  const { stdout } = await run(inviterDir, ["invite"]);
  fs.writeFileSync(path.join(acceptorDir, "invitation.txt"), stdout);
  return run(acceptorDir, [
    "accept",
    "--consent-to-terms",
    "--identity",
    "Agency B",
    "@invitation.txt",
    "input.csv",
  ]);
}

const REFUSED_COMMANDS = [
  ["check"],
  ["config", "show"],
  ["exchange", "input.csv"],
];

test(
  "the command accept prints sets the one folder, and check then passes",
  async () => {
    const command = "alcove config set connection.path=PATH";
    const accepted = await accept();
    expect(accepted.stderr).toContain(`\n  ${command}\n`);
    for (const args of REFUSED_COMMANDS) {
      const { stderr } = await run(acceptorDir, args, 64);
      expect(stderr).toContain('connection.path is "share", not a full path.');
      expect(stderr).toContain(command);
    }

    await run(acceptorDir, ["config", "set", `connection.path=${share}`]);

    expect(YAML.parse(fs.readFileSync(configFile, "utf8"))).toMatchObject({
      connection: { channel: "filedrop", path: share },
    });
    await run(acceptorDir, ["check"]);
  },
  TEST_TIMEOUT_MS,
);

test(
  "the command accept prints sets the two folders, and check then passes",
  async () => {
    const toInviter = path.join(work, "to-inviter");
    const fromInviter = path.join(work, "from-inviter");
    for (const dir of [toInviter, fromInviter]) fs.mkdirSync(dir);
    const command =
      "alcove config set connection.inbound_path=PATH connection.outbound_path=PATH";
    const accepted = await accept({
      channel: "filedrop",
      inbound_path: toInviter,
      outbound_path: fromInviter,
      options: {
        retain_files: true,
        timestamp_in_filename: true,
        lockless_rendezvous: true,
      },
    });
    expect(accepted.stderr).toContain(`\n  ${command}\n`);
    for (const args of REFUSED_COMMANDS) {
      const { stderr } = await run(acceptorDir, args, 64);
      expect(stderr).toContain(
        'connection.inbound_path is "from-inviter" and ' +
          'connection.outbound_path is "to-inviter", not full paths.',
      );
      expect(stderr).toContain(command);
    }

    const inbound = `connection.inbound_path=${fromInviter}`;
    const asAccepted = fs.readFileSync(configFile, "utf8");
    const one = await run(acceptorDir, ["config", "set", inbound], 64);
    expect(one.stderr).toContain("connection.outbound_path");
    expect(fs.readFileSync(configFile, "utf8")).toBe(asAccepted);

    await run(acceptorDir, [
      "config",
      "set",
      inbound,
      `connection.outbound_path=${toInviter}`,
    ]);

    expect(YAML.parse(fs.readFileSync(configFile, "utf8"))).toMatchObject({
      connection: { inbound_path: fromInviter, outbound_path: toInviter },
    });
    await run(acceptorDir, ["check"]);
  },
  TEST_TIMEOUT_MS,
);

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import YAML from "yaml";

import { parseExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import { safeParseMetadata } from "@alcove/linkage-terms/metadata";

import { describeCliRun, startCli } from "../../cliProcess";
import type { FinishedCli, RunningCli } from "../../cliProcess";
import { ACCEPT_NEEDS_TERMINAL } from "../../../src/commands/accept";
import { configPlaceholderFields } from "../../../src/config";

/**
 * First-time authoring as an operator types it: `alcove init` given a server
 * URL, the refusal an exchange gives a file that still holds a placeholder,
 * and an acceptance run without a terminal. Each run is a real `alcove`
 * process over its own argv, so the positional and flag parsing under test
 * is the CLI's own. No server is contacted: init reads none, and the two
 * refusals come before any connection.
 */

const RUN_BUDGET_MS = 60_000;

// A test here runs up to three cold `alcove` processes. The slowest full-suite
// run measured under container load (load average ~26 on 10 cores) took 40 s,
// for the three-process acceptance test; 60 s is a 1.5x margin over it.
vi.setConfig({ testTimeout: 60_000 });

const INPUT_CSV =
  "member_id,first_name,last_name,dob,score,notes\n" +
  "M-1,Alice,Smith,1990-01-02,5,first\n";

/** One `alcove` run a test started, kept for the account a failure gives. */
interface StartedRun {
  command: string;
  startedAt: number;
  running: RunningCli;
  ended?: { run: FinishedCli; at: number };
}

let work: string;
let started: Array<StartedRun>;

beforeEach(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-init-authoring-"));
  fs.writeFileSync(path.join(work, "in.csv"), INPUT_CSV);
  started = [];
});

// A failed test, a timeout included, also fails here with every run it
// started and how long each took, stopping and describing one still going, so
// runs slowed by load can be told from a run that stalled. vitest takes no
// annotation once a test has failed, and a hook's error is reported with it.
afterEach(async ({ task }) => {
  const account =
    task.result?.state === "fail"
      ? await describeStartedRuns(started)
      : undefined;
  fs.rmSync(work, { recursive: true, force: true });
  if (account !== undefined)
    throw new Error(`the alcove runs this test started:\n${account}`);
});

async function alcove(args: string[], stdin = ""): Promise<FinishedCli> {
  const running = startCli({
    args,
    cwd: work,
    stdin,
    timeoutMs: RUN_BUDGET_MS,
  });
  const entry: StartedRun = {
    command: args[0] ?? "",
    startedAt: performance.now(),
    running,
  };
  started.push(entry);
  const run = await running.finished;
  entry.ended = { run, at: performance.now() };
  return run;
}

async function describeStartedRuns(runs: Array<StartedRun>): Promise<string> {
  const now = performance.now();
  const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
  const lines: Array<string> = [];
  for (const { command, startedAt, running, ended } of runs) {
    if (ended !== undefined) {
      lines.push(
        `${command}: exit ${ended.run.exitCode ?? "none"}` +
          `${ended.run.timedOut ? ", killed on its deadline," : ""}` +
          ` after ${seconds(ended.at - startedAt)}`,
      );
      continue;
    }
    lines.push(
      describeCliRun(
        `${command} (still running after ${seconds(now - startedAt)}, then stopped)`,
        await running.stop(),
      ),
    );
  }
  return lines.length === 0 ? "no alcove run started" : lines.join("\n");
}

test("init from an sftp URL writes a connection block that needs only a credential", async () => {
  const run = await alcove([
    "init",
    "sftp://alice@sftp.example.org:2222/exchanges/drop",
    "in.csv",
    "--identity",
    "Agency A, Health Dept, data@agency-a.example",
    "--config-file",
    "alcove.yaml",
  ]);
  expect(run.exitCode, describeCliRun("init", run)).toBe(0);
  expect(run.stderr).toContain(
    "1. Under connection.server, add the password or the private_key you " +
      "sign in to the server with.",
  );
  expect(run.stderr).not.toContain("replace the placeholder");
  expect(run.stderr).not.toContain("holds a credential as typed");

  if (process.platform !== "win32")
    expect(fs.statSync(path.join(work, "alcove.yaml")).mode & 0o077).toBe(0);
  const written = fs.readFileSync(path.join(work, "alcove.yaml"), "utf8");
  const spec = parseExchangeSpec(YAML.parse(written));
  expect(spec.connection).toMatchObject({
    channel: "sftp",
    server: {
      host: "sftp.example.org",
      port: 2222,
      username: "alice",
      path: "/exchanges/drop",
    },
  });
  expect(configPlaceholderFields(spec, [])).toEqual([]);

  // The columns the inference did not declare are listed, commented, and
  // uncommenting them yields metadata the schema accepts, each one sent.
  const lines = written.split("\n");
  const start = lines.indexOf("metadata:");
  const end = lines.findIndex(
    (line, index) => index > start && /^\S/.test(line),
  );
  const uncommented = lines
    .slice(start, end)
    .map((line) => line.replace(/^( {2})# (- name: | {2})/, "$1$2"))
    .join("\n");
  const metadata = (YAML.parse(uncommented) as { metadata: unknown }).metadata;
  const parsedMetadata = safeParseMetadata(metadata);
  expect(parsedMetadata.success).toBe(true);
  const declared = parsedMetadata.success ? parsedMetadata.data : [];
  for (const name of ["score", "notes"])
    expect(declared.find((column) => column.name === name)).toMatchObject({
      role: "payload",
      isPayload: true,
    });
});

test("an exchange refuses an init template's placeholder, naming the field", async () => {
  const init = await alcove([
    "init",
    "--channel",
    "filedrop",
    "--identity",
    "Agency A",
    "--config-file",
    "alcove.yaml",
  ]);
  expect(init.exitCode, describeCliRun("init", init)).toBe(0);
  expect(init.stderr).toMatch(
    /replace the placeholders? in:\n +connection\.path\n/,
  );

  const run = await alcove([
    "exchange",
    "--config-file",
    "alcove.yaml",
    "--key-file",
    ".alcove.key",
    "in.csv",
    "out",
  ]);
  expect(run.exitCode, describeCliRun("exchange", run)).toBe(64);
  expect(run.stderr).toContain(
    "still has a REPLACE_WITH_... placeholder as connection.path",
  );
});

test("init writes a password from the URL owner-only and warns about it", async () => {
  const run = await alcove([
    "init",
    "sftp://alice:s3cretPW@sftp.example.org/drop",
    "--config-file",
    "alcove.yaml",
  ]);
  expect(run.exitCode, describeCliRun("init", run)).toBe(0);
  expect(run.stderr).not.toContain("s3cretPW");
  expect(run.stderr).toContain(
    "the configuration saved to alcove.yaml holds a credential as typed in " +
      "connection.server.password",
  );
  expect(run.stderr).toContain('password: "@./sftp-password.txt"');
  expect(run.stderr).toContain(
    "the command line holds a credential as typed in the URL",
  );
  expect(run.stderr).not.toContain("Under connection.server, add");

  const configPath = path.join(work, "alcove.yaml");
  if (process.platform !== "win32")
    expect(fs.statSync(configPath).mode & 0o077).toBe(0);
  const spec = parseExchangeSpec(
    YAML.parse(fs.readFileSync(configPath, "utf8")),
  );
  expect(spec.connection).toMatchObject({
    channel: "sftp",
    server: { username: "alice", password: "s3cretPW" },
  });
});

test("accept with no terminal and no --consent-to-terms exits 64 before the terms", async () => {
  const invite = await alcove([
    "init",
    pathToFileURL(path.join(work, "drop")).href,
    "in.csv",
    "--identity",
    "Agency A",
    "--config-file",
    "inviter.yaml",
  ]);
  expect(invite.exitCode, describeCliRun("init", invite)).toBe(0);
  const minted = await alcove([
    "invite",
    "--config-file",
    "inviter.yaml",
    "--key-file",
    "inviter.key",
  ]);
  expect(minted.exitCode, describeCliRun("invite", minted)).toBe(0);
  const invitation = minted.stdout.trim().split("\n")[0]!;

  // A piped answer is not a terminal: the acceptance refuses rather than
  // reading the line, and shows none of the terms it cannot ask about.
  const run = await alcove(
    [
      "accept",
      invitation,
      "in.csv",
      "--identity",
      "Agency B",
      "--config-file",
      "acceptor.yaml",
      "--key-file",
      "acceptor.key",
    ],
    "y\n",
  );
  expect(run.exitCode, describeCliRun("accept", run)).toBe(64);
  expect(run.stderr).toContain(ACCEPT_NEEDS_TERMINAL);
  expect(run.stdout + run.stderr).not.toContain("linkage keys");
  expect(fs.existsSync(path.join(work, "acceptor.yaml"))).toBe(false);
  expect(fs.existsSync(path.join(work, "acceptor.key"))).toBe(false);
});

test.each([
  ["a space in the host", "sftp://user:pwDISTINCT7@ho st/x"],
  ["a port out of range", "sftp://user:pwDISTINCT7@host:99999/x"],
  ["a single slash after the scheme", "sftp:/user:pwDISTINCT7@host/x"],
])(
  "init refuses an unparsable URL with %s and prints none of it",
  async (_label, url) => {
    const run = await alcove([
      "init",
      url,
      "--config-file",
      "alcove.yaml",
      "--log-file",
      "run.log",
    ]);
    expect(run.exitCode, describeCliRun("init", run)).toBe(64);
    const log = fs.readFileSync(path.join(work, "run.log"), "utf8");
    expect(log).toMatch(/could not (read|use) the URL/);
    for (const text of [run.stdout, run.stderr, log])
      expect(text).not.toContain("pwDISTINCT7");
    expect(fs.existsSync(path.join(work, "alcove.yaml"))).toBe(false);
  },
);

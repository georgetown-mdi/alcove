import { spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterEach, beforeEach, expect, test } from "vitest";

import { encodeInvitation } from "@alcove/exchange-file/invitation";
import { prepareForExchange } from "@alcove/exchange/exchange";
import { deriveHistoryVerifier } from "@alcove/session/rotationHistory";
import type { ConnectionConfig } from "@alcove/connection-settings/connection";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";

import { saveConfig } from "../../../src/config";
import { saveKeyFile } from "../../../src/keyFile";
import { FUTURE, sampleToken } from "../../invitationDisplayTestSupport";
import { denyReads, restoreReads } from "../../readAccess";

/**
 * A failed run under --event-stream, as a supervisor sees it: the CLI as a
 * child process with fd 3 wired to a pipe, its exit status, and every line it
 * wrote there. The child loads tsx in its own process rather than through
 * `tsx/cli`, which runs the entry point in a second process that does not
 * inherit fd 3. Some failures are reported at the command's exit boundary --
 * the configuration load among them -- the others inside the protocol
 * lifecycle; each ends the stream with one `error` event whose `exitCode` is
 * the status the process exits with.
 */

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const cliEntry = path.join(here, "../../../src/index.ts");

/** 32 zero bytes as base64url: a valid shared secret. */
const SHARED_SECRET = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

const CSV_FIELDS = ["ssn", "last_name", "first_name", "date_of_birth"];
const CSV =
  "ssn,last_name,first_name,date_of_birth\n" +
  "223456789,SMITH,JOHN,19900115\n" +
  "234567890,JONES,MARY,19850623\n";

const RUN_DEADLINE_MS = 60_000;

let work: string;

beforeEach(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-terminal-error-"));
  fs.writeFileSync(path.join(work, "input.csv"), CSV);
  saveKeyFile(path.join(work, "alcove.key"), { sharedSecret: SHARED_SECRET });
});

afterEach(() => {
  fs.rmSync(work, { recursive: true, force: true });
});

function writeConfig(connection: ConnectionConfig): void {
  const prepared = prepareForExchange(
    {},
    "config",
    [
      {
        ssn: "223456789",
        last_name: "SMITH",
        first_name: "JOHN",
        date_of_birth: "19900115",
      },
    ],
    CSV_FIELDS,
  );
  const spec: ExchangeSpec = {
    connection,
    linkageTerms: prepared.linkageTerms,
    metadata: prepared.metadata,
  };
  saveConfig(path.join(work, "alcove.yaml"), spec);
}

interface FailedRun {
  status: number | null;
  stdout: string;
  stderr: string;
  events: Array<Record<string, unknown>>;
}

/** Run `alcove exchange` non-interactively with fd 3 wired to a pipe, on the
 * configuration and key file called `name`. */
function runExchange(
  extra: Array<string> = [],
  { name = "alcove", peerTimeout = "5s" } = {},
): Promise<FailedRun> {
  return runCli([
    "exchange",
    path.join(work, "input.csv"),
    path.join(work, `${name}-out`),
    "--config-file",
    path.join(work, `${name}.yaml`),
    "--key-file",
    path.join(work, `${name}.key`),
    "--no-record",
    "--peer-timeout",
    peerTimeout,
    "--event-stream",
    ...extra,
  ]);
}

/** Run the CLI on `args` non-interactively with fd 3 wired to a pipe. */
function runCli(args: Array<string>): Promise<FailedRun> {
  const child = spawn(
    process.execPath,
    ["--import", pathToFileURL(require.resolve("tsx")).href, cliEntry, ...args],
    { cwd: work, stdio: ["ignore", "pipe", "pipe", "pipe"] },
  );
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (data: Buffer) => {
    stdout += data.toString("utf8");
  });
  const fd3: Buffer[] = [];
  child.stderr?.on("data", (data: Buffer) => {
    stderr += data.toString("utf8");
  });
  (child.stdio[3] as NodeJS.ReadableStream).on("data", (data: Buffer) => {
    fd3.push(data);
  });
  const deadline = setTimeout(() => child.kill("SIGKILL"), RUN_DEADLINE_MS);
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (status) => {
      clearTimeout(deadline);
      resolve({
        status,
        stdout,
        stderr,
        events: Buffer.concat(fd3)
          .toString("utf8")
          .split("\n")
          .filter((line) => line.length > 0)
          .map((line) => JSON.parse(line) as Record<string, unknown>),
      });
    });
  });
}

function expectOneTerminalError(
  run: FailedRun,
  loggerName = "exchange",
): Record<string, unknown> {
  const errors = run.events.filter((event) => event.type === "error");
  expect(errors, run.stderr).toHaveLength(1);
  const terminal = run.events.at(-1);
  expect(terminal).toBe(errors[0]);
  expect(terminal?.exitCode).toBe(run.status);
  expect(run.events.some((event) => event.type === "result")).toBe(false);
  // The field is the text of stderr's error line after its log prefix, byte
  // for byte (docs/spec/CLI_EVENTS.md, the error event's `message`).
  expect(run.stderr).toContain(
    `[ERROR] [${loggerName}] ${String(terminal?.message)}\n`,
  );
  return terminal ?? {};
}

test(
  "an unpinned SFTP host on a non-interactive run ends the stream with exitCode 64",
  async () => {
    writeConfig({
      channel: "sftp",
      server: { host: "127.0.0.1", port: 1, username: "alcove" },
    } as ConnectionConfig);
    const run = await runExchange();
    expect(run.status).toBe(64);
    const terminal = expectOneTerminalError(run);
    expect(terminal.message).toContain(
      "No host key is pinned for the SFTP server",
    );
    expect(terminal.cause).toEqual({ kind: "sftp-host-key-not-pinned" });
  },
  RUN_DEADLINE_MS + 10_000,
);

test(
  "a shared folder that does not exist ends the stream before the protocol lifecycle",
  async () => {
    writeConfig({
      channel: "filedrop",
      path: path.join(work, "no-such-directory"),
    } as ConnectionConfig);
    const run = await runExchange();
    expect(run.status).toBe(66);
    expect(run.events.some((event) => event.type === "metrics")).toBe(false);
    const terminal = expectOneTerminalError(run);
    expect(terminal.cause).toEqual({
      kind: "folder-missing",
      path: path.join(work, "no-such-directory"),
      code: "ENOENT",
    });
    expect(terminal.recoveryHint).toBe(true);
  },
  RUN_DEADLINE_MS + 10_000,
);

test(
  "a failure inside the protocol lifecycle, a partner that never arrives, ends the stream with the cause and the wait",
  async () => {
    fs.mkdirSync(path.join(work, "shared"));
    writeConfig({
      channel: "filedrop",
      path: path.join(work, "shared"),
    } as ConnectionConfig);
    const run = await runExchange();
    expect(run.events.some((event) => event.type === "metrics")).toBe(true);
    const terminal = expectOneTerminalError(run);
    expect(terminal.cause).toEqual({
      kind: "partner-never-arrived",
      channel: "filedrop",
      waitedMs: 5000,
    });
    expect(terminal.recoveryHint).toBe(true);
    expect(terminal.message).toContain("--peer-timeout");
  },
  RUN_DEADLINE_MS + 10_000,
);

test(
  "a configuration that is not YAML ends the stream with a config error",
  async () => {
    fs.writeFileSync(path.join(work, "alcove.yaml"), "connection: [unclosed\n");
    const run = await runExchange();
    expect(run.status).toBe(64);
    expect(run.events.some((event) => event.type === "metrics")).toBe(false);
    const terminal = expectOneTerminalError(run);
    expect(terminal.category).toBe("config");
    expect(terminal.message).toContain("could not be parsed as YAML");
  },
  RUN_DEADLINE_MS + 10_000,
);

test(
  "a configuration the schema refuses ends the stream with a config error",
  async () => {
    fs.writeFileSync(
      path.join(work, "alcove.yaml"),
      "connection:\n  channel: carrier-pigeon\n",
    );
    const run = await runExchange();
    expect(run.status).toBe(64);
    const terminal = expectOneTerminalError(run);
    expect(terminal.category).toBe("config");
    expect(terminal.message).toContain("has a mistake");
  },
  RUN_DEADLINE_MS + 10_000,
);

test(
  "a missing configuration ends the stream with a config error",
  async () => {
    const run = await runExchange();
    expect(run.status).toBe(64);
    const terminal = expectOneTerminalError(run);
    expect(terminal.category).toBe("config");
    expect(terminal.message).toContain("does not exist");
  },
  RUN_DEADLINE_MS + 10_000,
);

/** A recognisable stand-in for each secret value a key file holds. */
const FAKE_SECRET = "FAKEsecretFAKEsecretFAKEsecretFAKEsecretFAK";
const FAKE_VERIFIER = "FAKEverifierFAKEverifierFAKEverifierFAKEver";

/** Each key file fault: the file's text, the problem its cause names, and
 * what the report states. */
const KEY_FILE_FAULTS: ReadonlyArray<{
  name: string;
  source?: string;
  unreadable?: true;
  problem: string;
  says: string;
  step: string;
}> = [
  {
    name: "malformed",
    source: JSON.stringify({
      sharedSecret: `${FAKE_SECRET}!!`,
      expires: FAKE_SECRET,
      rotationHistory: [{ verifier: `${FAKE_VERIFIER}!` }],
    }),
    problem: "malformed",
    says: "is not a key file this version of Alcove can read.",
    step: "repair the key file (do not put an older copy in its place)",
  },
  {
    name: "cut off",
    source: `${FAKE_SECRET} ${FAKE_VERIFIER}`,
    problem: "malformed",
    says: "is not a key file this version of Alcove can read.",
    step: "repair the key file (do not put an older copy in its place)",
  },
  {
    name: "newer",
    source: JSON.stringify({ version: 99, sharedSecret: FAKE_SECRET }),
    problem: "newer",
    says: "was written by a newer version of Alcove",
    step: "Run the newer version of Alcove that wrote it.",
  },
  {
    name: "unreadable",
    source: JSON.stringify({ sharedSecret: FAKE_SECRET }),
    unreadable: true,
    problem: "unreadable",
    says: "This process cannot read ",
    step: "permission",
  },
  {
    name: "missing",
    problem: "missing",
    says: "There is no file at ",
    step: "run alcove exchange --invitation with it",
  },
];

/** Put `fault` at the key file's path while `run` is under way. */
async function withKeyFileFault(
  { source, unreadable }: (typeof KEY_FILE_FAULTS)[number],
  run: () => Promise<void>,
): Promise<void> {
  const keyFile = path.join(work, "alcove.key");
  if (source === undefined) fs.rmSync(keyFile);
  else fs.writeFileSync(keyFile, source);
  if (unreadable === true) denyReads(keyFile);
  try {
    await run();
  } finally {
    if (unreadable === true) restoreReads(keyFile);
  }
}

function expectNothingReadShown(...outputs: Array<string>): void {
  for (const output of outputs) {
    expect(output).not.toMatch(/FAKE(secret|verifier)/);
    expect(output).not.toContain("invalid_format");
  }
}

test.each(KEY_FILE_FAULTS)(
  "a $name key file ends the stream with its cause and step, and shows nothing read from it",
  async (fault) => {
    fs.mkdirSync(path.join(work, "shared"));
    writeConfig({
      channel: "filedrop",
      path: path.join(work, "shared"),
    } as ConnectionConfig);
    await withKeyFileFault(fault, async () => {
      const logFile = path.join(work, "run.log");
      const run = await runExchange(["--log-file", logFile]);
      expect(run.status).toBe(64);
      const terminal = expectOneTerminalError(run);
      expect(terminal.cause).toEqual({
        kind: "key-file-unusable",
        path: path.join(work, "alcove.key"),
        problem: fault.problem,
        ...(fault.unreadable === true ? { accessRefused: true } : {}),
      });
      expect(terminal.message).toContain(fault.says);
      expect(terminal.nextStep).toContain(fault.step);
      const logged = fs.readFileSync(logFile, "utf8");
      expect(logged).toContain(fault.says);
      expectNothingReadShown(
        run.stdout,
        run.stderr,
        logged,
        JSON.stringify(run.events),
      );
    });
  },
  RUN_DEADLINE_MS + 10_000,
);

test.each(KEY_FILE_FAULTS)(
  "relay check over a $name key file states the fault and its step",
  async (fault) => {
    writeConfig({
      channel: "webrtc",
      role: "inviter",
      server: { host: "peer.example.org" },
      turn: [
        { url: "turns:turn.example.org:5349", username: "u", credential: "c" },
      ],
    } as ConnectionConfig);
    await withKeyFileFault(fault, async () => {
      const run = await runCli([
        "relay",
        "check",
        "--json",
        "--config-file",
        path.join(work, "alcove.yaml"),
        "--key-file",
        path.join(work, "alcove.key"),
      ]);
      expect(run.status).toBe(64);
      expect(run.stderr).toContain(fault.says);
      expect(run.stderr).toContain(fault.step);
      expectNothingReadShown(run.stdout, run.stderr);
    });
  },
  RUN_DEADLINE_MS + 10_000,
);

test(
  "a quick exchange refused before it reads its input ends the stream",
  async () => {
    fs.mkdirSync(path.join(work, "shared"));
    const run = await runCli([
      pathToFileURL(path.join(work, "shared")).href,
      path.join(work, "input.csv"),
      "--save",
      "--key-file",
      path.join(work, "alcove.key"),
      "--event-stream",
    ]);
    expect(run.status).toBe(64);
    const terminal = expectOneTerminalError(run, "alcove");
    expect(terminal.message).toContain("alcove.key");
  },
  RUN_DEADLINE_MS + 10_000,
);

test(
  "a partner's refusal over an unsent column gives the stream the step stderr shows",
  async () => {
    const shared = path.join(work, "shared");
    fs.mkdirSync(shared);
    const columns = [...CSV_FIELDS, "notes"];
    fs.writeFileSync(
      path.join(work, "input.csv"),
      `${columns.join(",")}\n223456789,SMITH,JOHN,19900115,n\n`,
    );
    const { linkageTerms } = prepareForExchange(
      {},
      "config",
      [
        {
          ssn: "223456789",
          last_name: "SMITH",
          first_name: "JOHN",
          date_of_birth: "19900115",
        },
      ],
      CSV_FIELDS,
    );
    const connection = {
      channel: "filedrop",
      path: shared,
    } as ConnectionConfig;
    saveConfig(path.join(work, "alcove.yaml"), {
      connection,
      linkageTerms: { ...linkageTerms, payload: { send: [{ name: "notes" }] } },
    });
    saveConfig(path.join(work, "partner.yaml"), {
      connection,
      linkageTerms: {
        ...linkageTerms,
        payload: { send: [], receive: [{ name: "notes" }] },
      },
    });
    for (const name of ["alcove.key", "partner.key"]) {
      fs.rmSync(path.join(work, name), { force: true });
      saveKeyFile(path.join(work, name), {
        sharedSecret: SHARED_SECRET,
        invitationVerifier: await deriveHistoryVerifier(SHARED_SECRET),
      });
    }
    const [run] = await Promise.all([
      runExchange([], { peerTimeout: "40s" }),
      runExchange([], { name: "partner", peerTimeout: "40s" }),
    ]);
    expect(run.status).toBe(76);
    const terminal = expectOneTerminalError(run);
    expect(terminal.nextStep).toMatch(
      /^Your partner asked for a column that your configuration does not send\.\nIf you agreed to send it, add the lines in .*alcove\.proposed-columns\.yaml to .*alcove\.yaml, each part where its note says\. .* cannot run again: .*\nThe column:\n {2}- notes$/,
    );
  },
  RUN_DEADLINE_MS + 10_000,
);

test(
  "a quick exchange's refusal over a contact column gives the stream the line stderr shows",
  async () => {
    const shared = path.join(work, "shared");
    fs.mkdirSync(shared);
    fs.writeFileSync(
      path.join(work, "phone.csv"),
      `${CSV_FIELDS.join(",")},phone\n223456789,SMITH,JOHN,19900115,2125550101\n`,
    );
    const quick = (input: string): Promise<FailedRun> =>
      runCli([
        pathToFileURL(shared).href,
        path.join(work, input),
        path.join(work, `${input}-out`),
        "--no-record",
        "--peer-timeout",
        "40s",
        "--event-stream",
      ]);
    const [run] = await Promise.all([quick("phone.csv"), quick("input.csv")]);
    const terminal = expectOneTerminalError(run, "alcove");
    expect(terminal.nextStep).toContain(
      `\nYour file's column "phone" (phone number) is matched on.`,
    );
  },
  RUN_DEADLINE_MS + 10_000,
);

/** Run a URL-form `alcove accept` that would run, unattended. */
async function runUrlAccept(extra: Array<string>): Promise<FailedRun> {
  const input = path.join(work, "accept-input.csv");
  fs.writeFileSync(
    input,
    "first_name,last_name,dob,ssn\nAlice,Smith,1990-01-02,223456789\n",
  );
  return runCli([
    "accept",
    "--consent-to-terms",
    "--identity",
    "Agency B",
    "sftp://127.0.0.1/drop",
    await encodeInvitation(sampleToken(FUTURE())),
    input,
    "--config-file",
    path.join(work, "accept.yaml"),
    "--key-file",
    path.join(work, "accept.key"),
    ...extra,
    "--event-stream",
  ]);
}

test(
  "an acceptance refused after consent, before its exchange, ends the stream",
  async () => {
    // An unpinned SFTP host with no terminal to ask at: refused after the
    // stream opens at consent, before any connection. At `error` the terms
    // display stays off stderr, whose tens of kilobytes a slow pipe reader
    // can leave unwritten when the process exits.
    const run = await runUrlAccept(["--log-level", "error"]);
    expect(run.status).toBe(64);
    const terminal = expectOneTerminalError(run, "accept");
    expect(terminal.message).toContain("127.0.0.1");
    expect(fs.existsSync(path.join(work, "accept.yaml"))).toBe(false);
  },
  RUN_DEADLINE_MS + 10_000,
);

test(
  "an acceptance refused at its credential read, before consent, writes nothing to the stream",
  async () => {
    const run = await runUrlAccept([
      "--server-password",
      `@${path.join(work, "missing-password")}`,
    ]);
    expect(run.status).toBe(64);
    expect(run.stderr).toContain(
      "there is no file at the path given for the SFTP password.",
    );
    expect(run.stderr).not.toContain("missing-password");
    expect(run.stderr).not.toContain("--consent-to-terms given");
    expect(run.events).toEqual([]);
  },
  RUN_DEADLINE_MS + 10_000,
);

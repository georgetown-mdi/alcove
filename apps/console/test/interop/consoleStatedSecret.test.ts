import { format } from "node:util";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  cliEntry,
  expectCliSucceeded,
  fillInFileDropConnection,
  invitationFrom,
  pairsFromResultCsv,
  resultFileIn,
  sharedSecretIn,
  startCli,
} from "@alcove/testkit/cliParty";
import {
  getLogger,
  setDiagnosticSink,
  setLogLevel,
} from "@alcove/untrusted-text/logger";
import { decodeInvitation } from "@alcove/core/config/invitation";

import { JOB_FILE_NAMES } from "@alcove/console-job-api/intentSchemas";
import { JobManager } from "@jobs/jobManager";

import {
  resetConsoleServerTests,
  scratchDir,
  send,
  startServer,
} from "../unit/server/serverHarness";
import { awaitJobSucceeded } from "../utils/jobFixtures";
import { jobRoutes } from "../../src/server/routeTable";

import type { Answer } from "../unit/server/serverHarness";
import type { CheckOutput } from "@alcove/cli-contract";
import type { CliRun } from "@alcove/testkit/cliParty";
import type { LoadedConfigurationResponse } from "@jobs/configLoad";
import type { MintedConsoleInvitation } from "@alcove/console-job-api/consoleInvitation";

/**
 * An `alcove.yaml` stating `authentication.shared_secret` and `expires`, which
 * the command line ignores, in the working folder of a console server: opened,
 * saved, checked and run in place, and kept around an invitation and an
 * acceptance, each beside the real `alcove` doing the same over a file stating
 * the same. After each, no answer of the server, line of its log, or other
 * file of the working folder holds the value stated.
 */

const CSV =
  "ssn,first_name,last_name,date_of_birth\n" +
  "111223333,bob,smith,1990-01-02\n";
const CONSOLE_CSV =
  "ssn,first_name,last_name,date_of_birth\n" +
  "444556666,erin,park,1970-07-07\n" +
  "111223333,bob,smith,1990-01-02\n";

const CLI_DEADLINE_MS = 150_000;

/** What every value stated here holds, and nothing else does. */
const MARK = "stated-secret-";
/** One the schema takes as a shared secret. */
const WELL_FORMED = MARK.padEnd(42, "s") + "A";
/** One it does not. */
const MALFORMED = MARK;

/** Logged at the start, so an empty log means the capture failed. */
const LOG_CAPTURED = "the test reads the server's log";

const linesStating = (secret: string) =>
  `authentication:\n  shared_secret: ${secret} # kept by hand\n` +
  "  expires: 2031-02-03T04:05:06.000Z\n";

let dropDir: string;
let partnerDir: string;
let dataRoot: string;
let configPath: string;
let manager: JobManager;
let port: number;
let answers: Array<{ request: string; answer: Answer }>;
let logged: Array<string>;

beforeEach(async () => {
  dropDir = scratchDir("stated-drop");
  partnerDir = scratchDir("stated-partner");
  dataRoot = scratchDir("stated-console");
  configPath = path.join(dataRoot, JOB_FILE_NAMES.config);
  fs.writeFileSync(path.join(partnerDir, "input.csv"), CSV);
  fs.writeFileSync(path.join(dataRoot, "input.csv"), CONSOLE_CSV);
  vi.stubEnv("XDG_CONFIG_HOME", scratchDir("stated-config"));
  vi.stubEnv("ALCOVE_SIGNING_DIR", "");
  vi.stubEnv("VITE_DEPLOYMENT_PROFILE", "console");
  vi.stubEnv("JOB_DATA_ROOT", dataRoot);
  vi.stubEnv("JOB_RENDEZVOUS_DIR", dropDir);
  manager = new JobManager({
    dataRoot,
    binaryPath: cliEntry,
    jobInputDir: dataRoot,
    jobRendezvousDir: dropDir,
    jobRendezvousFolderNames: { folderName: "agency-drop" },
  });
  globalThis.jobManagerInstance = manager;
  port = await startServer();
  answers = [];
  logged = [];
  setLogLevel("trace");
  setDiagnosticSink((_level, prefix, args) => {
    logged.push(format(prefix, ...args));
  });
  getLogger("console-server").debug(LOG_CAPTURED);
});

afterEach(async () => {
  setDiagnosticSink(undefined);
  await resetConsoleServerTests();
});

/** Run the real `alcove` in `cwd` as an operator there does. */
async function alcove(cwd: string, ...args: Array<string>): Promise<CliRun> {
  const run = await startCli({ args, cwd, timeoutMs: CLI_DEADLINE_MS });
  expectCliSucceeded(run, args.join(" "));
  return run;
}

/** Ask the console server, keeping its answer. */
async function ask(
  method: string,
  requestPath: string,
  body?: object,
): Promise<Answer> {
  const answer = await send(port, {
    method,
    path: requestPath,
    ...(body !== undefined
      ? {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }
      : {}),
  });
  answers.push({ request: `${method} ${requestPath}`, answer });
  return answer;
}

/** The JSON body of an answer with `status`. */
async function answered<T>(status: number, asked: Promise<Answer>): Promise<T> {
  const answer = await asked;
  expect(answer.status, answer.body).toBe(status);
  return JSON.parse(answer.body) as T;
}

/** Ask every route that answers a `GET`, those of a job for `jobId`, holding
 * each to answer but those with nothing to answer here. */
async function askEveryGet(jobId: string): Promise<void> {
  const unanswered: Array<string> = [];
  for (const { path: routePath, handlers } of jobRoutes) {
    if (handlers.GET === undefined) continue;
    const answer = await ask("GET", routePath.replace("$jobId", jobId));
    if (answer.status !== 200) unanswered.push(routePath);
  }
  // The first is the native install's, the next two take a file's name, and
  // the run signs no receipt.
  expect(unanswered.sort()).toEqual([
    "/api/jobs/$jobId/receipt",
    "/api/jobs/console-id",
    "/api/jobs/inputs/first-rows",
    "/api/jobs/inputs/profile",
  ]);
}

function filesUnder(folder: string): Array<string> {
  return fs
    .readdirSync(folder, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name));
}

function expectValueNowhereElse(): void {
  expect(
    answers
      .filter(({ answer }) => JSON.stringify(answer).includes(MARK))
      .map(({ request }) => request),
  ).toEqual([]);
  expect(logged.join("\n")).toContain(LOG_CAPTURED);
  expect(logged.filter((line) => line.includes(MARK))).toEqual([]);
  expect(
    [...filesUnder(dataRoot), ...filesUnder(dropDir)].filter((file) =>
      fs.readFileSync(file).includes(MARK),
    ),
  ).toEqual([configPath]);
}

/** Add the lines stating `secret` to the `alcove.yaml` in `folder`, and
 * return them. */
function state(folder: string, secret: string): string {
  const file = path.join(folder, JOB_FILE_NAMES.config);
  const text = fs.readFileSync(file, "utf8");
  expect(text).not.toMatch(/^authentication:/m);
  const lines = linesStating(secret);
  fs.writeFileSync(file, text.trimEnd() + "\n" + lines);
  return lines;
}

/** Point the `alcove.yaml` in `folder` at the shared folder, polled often. */
function overSharedFolder(folder: string): void {
  fillInFileDropConnection({
    configPath: path.join(folder, JOB_FILE_NAMES.config),
    dropDir,
    pollIntervalMs: 20,
    peerTimeoutMs: 60_000,
  });
}

/** The files an earlier invitation of the partner's leaves in the working
 * folder, accepted on the command line, both sides over the shared folder. */
async function establishPartnership(): Promise<void> {
  await alcove(
    partnerDir,
    "init",
    "--identity",
    "Agency A, a@agency-a.example",
    pathToFileURL(dropDir).href,
    "input.csv",
  );
  overSharedFolder(partnerDir);
  await alcove(
    dataRoot,
    "accept",
    "--consent-to-terms",
    "--no-run",
    "--identity",
    "Agency B, b@agency-b.example",
    invitationFrom(await alcove(partnerDir, "invite")),
    "input.csv",
  );
  overSharedFolder(dataRoot);
}

const openFile = () =>
  answered<LoadedConfigurationResponse>(200, ask("GET", "/api/jobs/config"));

test.each([
  ["the schema takes", WELL_FORMED],
  ["the schema does not take", MALFORMED],
])(
  "a file stating a secret %s opens and runs in place, as the command line runs one",
  async (_what, secret) => {
    await establishPartnership();
    const lines = state(dataRoot, secret);
    state(partnerDir, secret);

    const opened = await openFile();
    const checked = await answered<CheckOutput>(
      200,
      ask("GET", "/api/jobs/config/check"),
    );
    expect(checked.warnings?.map(({ setting }) => setting)).toEqual([
      "authentication.shared_secret",
      "authentication.expires",
    ]);
    expect(checked.problems).toEqual([]);

    const { id } = await answered<{ id: string }>(
      201,
      ask("POST", "/api/jobs", {
        channel: "filedrop",
        side: "acceptor",
        linkageTerms: opened.document!.linkageTerms,
        inputFile: { name: "input.csv" },
        mountedConfigurationOpened: true,
        diagnosticRun: true,
      }),
    );
    const partner = alcove(partnerDir, "exchange", "input.csv", "out/");
    await awaitJobSucceeded(manager, id, CLI_DEADLINE_MS);
    await partner;
    await askEveryGet(id);

    expect(pairsFromResultCsv(manager.getJobView(id)!.outputPath!)).toEqual([
      [1, 0],
    ]);
    expect(
      pairsFromResultCsv(resultFileIn(path.join(partnerDir, "out"))),
    ).toEqual([[0, 1]]);
    expect(sharedSecretIn(dataRoot)).toBe(sharedSecretIn(partnerDir));
    expect(fs.readFileSync(configPath, "utf8")).toContain(lines);
    expectValueNowhereElse();
  },
);

test.each([
  ["the schema takes is written, its lines kept", WELL_FORMED, 0],
  ["the schema does not take is refused", MALFORMED, 64],
])(
  "a save over a file stating a secret %s, as alcove config set does",
  async (_what, secret, exitCode) => {
    await establishPartnership();
    state(dataRoot, secret);
    const stated = fs.readFileSync(configPath, "utf8");
    await openFile();
    const saved = await ask("POST", "/api/jobs/config", {
      retentionDisposition: "Filed in 2026.",
    });
    expect(saved.status, saved.body).toBe(exitCode === 0 ? 200 : 400);
    const afterSave = fs.readFileSync(configPath, "utf8");
    expectValueNowhereElse();

    fs.writeFileSync(configPath, stated);
    const set = await startCli({
      args: ["config", "set", "retention_disposition=Filed in 2026."],
      cwd: dataRoot,
      timeoutMs: CLI_DEADLINE_MS,
    });
    expect(set.exitCode, set.output).toBe(exitCode);
    expect(fs.readFileSync(configPath, "utf8")).toBe(afterSave);
    expect(afterSave).toContain(linesStating(secret));
  },
);

test.each([
  ["the schema takes", WELL_FORMED],
  ["the schema does not take", MALFORMED],
])(
  "an invitation over a kept file stating a secret %s is made as alcove invite makes one",
  async (_what, secret) => {
    await establishPartnership();
    fs.rmSync(path.join(dataRoot, JOB_FILE_NAMES.key));
    const lines = state(dataRoot, secret);
    const cliDir = scratchDir("stated-cli");
    fs.cpSync(dataRoot, cliDir, { recursive: true });

    await alcove(cliDir, "invite");
    const { token } = await answered<MintedConsoleInvitation>(
      201,
      ask("POST", "/api/jobs/invitation", {
        channel: "filedrop",
        side: "inviter",
        inputFile: { name: "input.csv" },
        lifetimeSeconds: 3600,
      }),
    );
    expect(sharedSecretIn(cliDir)).not.toBe(secret);
    expect((await decodeInvitation(token)).sharedSecret).toBe(
      sharedSecretIn(dataRoot),
    );
    expect(fs.readFileSync(configPath, "utf8")).toContain(lines);
    expectValueNowhereElse();
  },
);

/** The partner's new invitation, over the files it already holds. */
async function newInvitation(): Promise<string> {
  fs.rmSync(path.join(partnerDir, JOB_FILE_NAMES.key));
  return invitationFrom(await alcove(partnerDir, "invite"));
}

test("an acceptance over a kept file stating a secret takes the invitation's, as alcove accept does, and runs", async () => {
  await establishPartnership();
  const invitation = await newInvitation();
  const lines = state(dataRoot, WELL_FORMED);
  const cliDir = scratchDir("stated-cli");
  fs.cpSync(dataRoot, cliDir, { recursive: true });
  await alcove(cliDir, "accept", "--consent-to-terms", "--no-run", invitation);
  expect(sharedSecretIn(cliDir)).toBe(sharedSecretIn(partnerDir));

  const reviewed = await answered<{
    status: string;
    invitationReference: string;
  }>(200, ask("POST", "/api/jobs/invitation/paste", { invitation }));
  expect(reviewed.status).toBe("read");
  const { id } = await answered<{ id: string }>(
    201,
    ask("POST", "/api/jobs", {
      channel: "filedrop",
      side: "acceptor",
      invitationReference: reviewed.invitationReference,
      inputFile: { name: "input.csv" },
      diagnosticRun: true,
    }),
  );
  const partner = alcove(partnerDir, "exchange", "input.csv", "out/");
  await awaitJobSucceeded(manager, id, CLI_DEADLINE_MS);
  await partner;
  await askEveryGet(id);

  const configPaths = [dataRoot, cliDir].map((folder) =>
    path.join(folder, JOB_FILE_NAMES.config),
  );
  const [afterConsole, afterCli] = configPaths.map((file) =>
    fs.readFileSync(file, "utf8"),
  );
  expect(afterConsole).toBe(afterCli);
  expect(afterConsole).toContain(lines);
  expectValueNowhereElse();
});

test("an acceptance over a kept file stating a secret the schema does not take is refused at review, as alcove accept refuses it", async () => {
  await establishPartnership();
  const invitation = await newInvitation();
  state(dataRoot, MALFORMED);
  const before = fs.readFileSync(configPath, "utf8");
  const reason = "authentication: sharedSecret must be a base64url-encoded";
  const cli = await startCli({
    args: ["accept", "--consent-to-terms", "--no-run", invitation],
    cwd: dataRoot,
    timeoutMs: CLI_DEADLINE_MS,
  });
  expect(cli.exitCode, cli.output).toBe(64);
  expect(cli.output).toContain(reason);

  const reviewed = await answered<{ status: string; cliMessage: string }>(
    200,
    ask("POST", "/api/jobs/invitation/paste", { invitation }),
  );
  expect(reviewed.status).toBe("refused");
  expect(reviewed.cliMessage).toContain(reason);
  expect(fs.readFileSync(configPath, "utf8")).toBe(before);
  expectValueNowhereElse();
});

test.each([
  ["the schema takes", WELL_FORMED, true],
  ["the schema does not take", MALFORMED, false],
])(
  "over a file stating a secret %s, a terms update is made and a partner's applied where alcove terms apply takes it",
  async (_what, secret, taken) => {
    await establishPartnership();
    const partnerConfig = path.join(partnerDir, JOB_FILE_NAMES.config);
    const agreed = fs.readFileSync(partnerConfig, "utf8");
    expect(agreed).toContain("\n  deduplicate: false");
    fs.writeFileSync(
      partnerConfig,
      agreed.replace("\n  deduplicate: false", "\n  deduplicate: true"),
    );
    const update = (await alcove(partnerDir, "terms", "update")).output
      .split("\n")
      .find((line) =>
        /^[A-Za-z0-9_-]{200,}\.[A-Za-z0-9_-]+$/.test(line.trim()),
      );
    if (update === undefined) throw new Error("the partner made no update");
    const lines = state(dataRoot, secret);
    const cli = await startCli({
      args: ["terms", "apply", "--dry-run", update],
      cwd: dataRoot,
      timeoutMs: CLI_DEADLINE_MS,
    });
    expect(cli.exitCode, cli.output).toBe(taken ? 0 : 64);

    await openFile();
    const made = await answered<{ status: string }>(
      200,
      ask("POST", "/api/jobs/config/terms-update"),
    );
    expect(made.status).toBe("made");
    const previewed = await answered<{
      status: string;
      update: string;
      previewDigest: string;
    }>(200, ask("POST", "/api/jobs/config/preview-terms", { update }));
    expect(previewed.status).toBe(taken ? "preview" : "refused");
    const applied = await answered<{ status: string }>(
      200,
      ask("POST", "/api/jobs/config/apply-terms", {
        update,
        previewDigest: taken ? previewed.previewDigest : "0".repeat(64),
      }),
    );
    expect(applied.status).toBe(taken ? "applied" : "refused");
    expect(fs.readFileSync(configPath, "utf8")).toContain(lines);
    expectValueNowhereElse();
  },
);

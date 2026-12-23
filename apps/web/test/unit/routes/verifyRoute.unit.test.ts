import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { waitFor } from "@alcove/testkit/waitFor";

import { JobManager } from "@jobs/jobManager";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import { route as VerifyRoute } from "../../../server/console/routes/verify";

import {
  STUB_CLI_PATH,
  TEST_HOST_KEY_FINGERPRINT,
} from "../../utils/jobFixtures";

// POST /api/jobs/verify runs `alcove receipt verify` over files the operator
// picked in the working folder: it answers the CLI's verdict and report, or
// the CLI's message when it gave none, and refuses a path outside the folder
// before any child runs.

type Handler = (ctx: {
  request: Request;
  params: Record<string, string>;
}) => unknown;

const { scratchDir, cleanup } = trackScratchDirs();
const RUN_FOLDER = "3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e";

beforeEach(() => {
  vi.stubEnv("VITE_DEPLOYMENT_PROFILE", "console");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  const seeded = (globalThis as { jobManagerInstance?: JobManager })
    .jobManagerInstance;
  await seeded?.shutdown();
  (globalThis as { jobManagerInstance?: unknown }).jobManagerInstance =
    undefined;
  cleanup();
});

/** Seed the global manager over a working folder holding a run's record,
 * and return the folder and the file the stub records its argv in. */
function seedManager(
  childEnv: Record<string, string> = {},
  jobInputDir?: string,
): {
  root: string;
  argvFile: string;
} {
  const { root, argvFile } = seedManagerWithManager(childEnv, jobInputDir);
  return { root, argvFile };
}

/** As {@link seedManager}, also returning the seeded manager. */
function seedManagerWithManager(
  childEnv: Record<string, string> = {},
  jobInputDir?: string,
): {
  root: string;
  argvFile: string;
  manager: JobManager;
} {
  const root = scratchDir("routes-verify");
  fs.mkdirSync(path.join(root, RUN_FOLDER));
  fs.writeFileSync(path.join(root, RUN_FOLDER, "alcove-record-1.json"), "{}");
  fs.writeFileSync(path.join(root, "clients.csv"), "id\n1\n");
  fs.writeFileSync(path.join(root, RUN_FOLDER, "alcove-results-1.csv"), "");
  const argvFile = path.join(scratchDir("routes-verify-argv"), "argv.json");
  vi.stubEnv("JOB_DATA_ROOT", root);
  const manager = new JobManager({
    dataRoot: root,
    binaryPath: STUB_CLI_PATH,
    childEnv: { STUB_VERIFY_RECORD_FILE: argvFile, ...childEnv },
    jobInputDir: jobInputDir ?? root,
  });
  (globalThis as { jobManagerInstance?: JobManager }).jobManagerInstance =
    manager;
  return { root, argvFile, manager };
}

/** A separate input folder holding `clients.csv`, and a file the console
 * writes, which the input listing leaves out. */
function seedInputFolder(): string {
  const inputDir = scratchDir("routes-verify-input");
  fs.writeFileSync(path.join(inputDir, "clients.csv"), "id\n1\n");
  fs.writeFileSync(path.join(inputDir, "alcove.yaml"), "");
  fs.mkdirSync(path.join(inputDir, "nested"));
  return inputDir;
}

/** The argv the stub child recorded. */
function recordedArgv(argvFile: string): Array<string> {
  return (
    JSON.parse(fs.readFileSync(argvFile, "utf8")) as { argv: Array<string> }
  ).argv;
}

async function postVerify(
  body: unknown,
  signal?: AbortSignal,
): Promise<Response> {
  const handler = (VerifyRoute.handlers as Record<string, Handler>).POST;
  return (await handler({
    request: new Request("http://localhost/api/jobs/verify", {
      method: "POST",
      headers: { host: "localhost", "content-type": "application/json" },
      body: JSON.stringify(body),
      ...(signal !== undefined ? { signal } : {}),
    }),
    params: {},
  })) as Response;
}

/** Whether a process with this pid still runs (a reaped child does not). */
function processRuns(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** The pid a stub child wrote to `pidFile`, once it has written it. */
async function pidIn(pidFile: string): Promise<number> {
  await waitFor(
    () => fs.existsSync(pidFile) && fs.readFileSync(pidFile, "utf8") !== "",
  );
  return Number(fs.readFileSync(pidFile, "utf8"));
}

const RECORD = [RUN_FOLDER, "alcove-record-1.json"];

describe("POST /api/jobs/verify", () => {
  test("runs the CLI in the working folder and answers its verdict and report", async () => {
    const { root, argvFile } = seedManager({
      STUB_EXIT_CODE: "66",
      STUB_VERIFY_STDOUT: "INCOMPLETE: some checks could not run.\n",
    });

    const response = await postVerify({
      files: {
        record: RECORD,
        input: ["clients.csv"],
        result: [RUN_FOLDER, "alcove-results-1.csv"],
      },
      partnerFingerprints: ["-starts-with-a-dash"],
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      status: "verdict",
      verdict: "incomplete",
      report: "INCOMPLETE: some checks could not run.",
      cliMessage: null,
    });
    const recorded = JSON.parse(fs.readFileSync(argvFile, "utf8")) as {
      argv: Array<string>;
      cwd: string;
    };
    expect(recorded.cwd).toBe(fs.realpathSync(root));
    expect(recorded.argv).toEqual([
      "receipt",
      "verify",
      "--log-level=warn",
      "--partner-fingerprint=-starts-with-a-dash",
      `./${RUN_FOLDER}/alcove-record-1.json`,
      "./clients.csv",
      `./${RUN_FOLDER}/alcove-results-1.csv`,
    ]);
  });

  test("answers the CLI's message when it gave no verdict", async () => {
    seedManager({
      STUB_EXIT_CODE: "64",
      STUB_VERIFY_STDOUT: "",
      STUB_STDERR: "error: the record has an unrecognized version\n",
    });

    const response = await postVerify({ files: { record: RECORD } });

    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.status).toBe("refused");
    expect(body.cliMessage).toContain("the record has an unrecognized version");
  });

  test("refuses a path outside the working folder, and runs nothing", async () => {
    const { root, argvFile } = seedManager();
    const outside = scratchDir("routes-verify-outside");
    fs.writeFileSync(path.join(outside, "record.json"), "{}");
    fs.symlinkSync(path.join(outside, "record.json"), path.join(root, "link"));

    for (const record of [["link"], ["..", "record.json"], ["absent.json"]]) {
      const response = await postVerify({ files: { record } });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        reason: "file-not-in-folder",
        field: "record",
      });
    }
    expect(fs.existsSync(argvFile)).toBe(false);
  });

  test("answers an unreadable working folder as that, not as a missing record", async () => {
    const { root, argvFile } = seedManager();
    fs.renameSync(
      root,
      path.join(scratchDir("routes-verify-moved"), "working-folder"),
    );

    const response = await postVerify({ files: { record: RECORD } });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "folder-unreadable" });
    expect(fs.existsSync(argvFile)).toBe(false);
  });

  test("names the one field whose path is outside the folder, not the path", async () => {
    const { argvFile } = seedManager();

    const response = await postVerify({
      files: { record: RECORD, identityFile: ["..", "identity.json"] },
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      reason: "file-not-in-folder",
      field: "identityFile",
    });
    expect(fs.existsSync(argvFile)).toBe(false);
  });

  test("passes --csv-delimiter only when the request has one", async () => {
    const { argvFile } = seedManager();
    const files = {
      record: RECORD,
      input: ["clients.csv"],
      result: [RUN_FOLDER, "alcove-results-1.csv"],
    };
    const argvOf = async (body: unknown): Promise<Array<string>> => {
      expect((await postVerify(body)).status).toBe(200);
      return (
        JSON.parse(fs.readFileSync(argvFile, "utf8")) as {
          argv: Array<string>;
        }
      ).argv;
    };

    expect(
      (await argvOf({ files })).some((arg) =>
        arg.startsWith("--csv-delimiter"),
      ),
    ).toBe(false);
    expect(await argvOf({ files, csvDelimiter: ";" })).toContain(
      "--csv-delimiter=;",
    );
  });

  test.each([
    ["an input without its result", { record: RECORD, input: ["clients.csv"] }],
    ["an unknown file field", { record: RECORD, output: ["clients.csv"] }],
    ["a path given as one string", { record: "run/alcove-record-1.json" }],
  ])("refuses %s as a bad request", async (_, files) => {
    const { argvFile } = seedManager();
    expect((await postVerify({ files })).status).toBe(400);
    expect(fs.existsSync(argvFile)).toBe(false);
  });

  test("stops the child when the request is aborted, and takes the next check", async () => {
    const pidFile = path.join(scratchDir("routes-verify-pid"), "pid");
    seedManager({ STUB_DELAY_MS: "30000", STUB_PID_FILE: pidFile });

    const first = new AbortController();
    const firstResponse = postVerify(
      { files: { record: RECORD } },
      first.signal,
    );
    const firstPid = await pidIn(pidFile);
    first.abort();
    expect(await (await firstResponse).json()).toEqual({ status: "failed" });
    expect(processRuns(firstPid)).toBe(false);

    fs.rmSync(pidFile);
    const second = new AbortController();
    const secondResponse = postVerify(
      { files: { record: RECORD } },
      second.signal,
    );
    const secondPid = await pidIn(pidFile);
    expect(secondPid).not.toBe(firstPid);
    second.abort();
    expect((await secondResponse).status).toBe(200);
  });

  test("reads an input from a separate input folder in place", async () => {
    const inputDir = seedInputFolder();
    const { root, argvFile } = seedManager({}, inputDir);
    const workingFolderBefore = fs.readdirSync(root).sort();

    const response = await postVerify({
      files: { record: RECORD, result: [RUN_FOLDER, "alcove-results-1.csv"] },
      inputFile: { name: "clients.csv" },
      csvDelimiter: ";",
    });

    expect(response.status).toBe(200);
    expect(recordedArgv(argvFile)).toEqual([
      "receipt",
      "verify",
      "--log-level=warn",
      "--csv-delimiter=;",
      `./${RUN_FOLDER}/alcove-record-1.json`,
      path.join(inputDir, "clients.csv"),
      `./${RUN_FOLDER}/alcove-results-1.csv`,
    ]);
    expect(fs.readdirSync(root).sort()).toEqual(workingFolderBefore);
  });

  test.each([
    ["a name absent from the input folder", "absent.csv"],
    ["a file the input listing leaves out", "alcove.yaml"],
    ["a folder", "nested"],
    ["a working-folder file", "alcove-record-1.json"],
  ])("refuses %s as the input, and runs nothing", async (_, name) => {
    const { argvFile } = seedManager({}, seedInputFolder());
    const response = await postVerify({
      files: {
        record: RECORD,
        result: [RUN_FOLDER, "alcove-results-1.csv"],
      },
      inputFile: { name },
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      reason: "file-not-in-folder",
      field: "input",
    });
    expect(fs.existsSync(argvFile)).toBe(false);
  });

  test.each([
    [
      "an input-folder name that is a path",
      {
        files: { record: RECORD, result: [RUN_FOLDER, "alcove-results-1.csv"] },
        inputFile: { name: "../clients.csv" },
      },
    ],
    [
      "an input from both folders",
      {
        files: {
          record: RECORD,
          input: ["clients.csv"],
          result: [RUN_FOLDER, "alcove-results-1.csv"],
        },
        inputFile: { name: "clients.csv" },
      },
    ],
    [
      "an input-folder input without its result",
      { files: { record: RECORD }, inputFile: { name: "clients.csv" } },
    ],
  ])("refuses %s as a bad request", async (_, body) => {
    const { argvFile } = seedManager({}, seedInputFolder());
    expect((await postVerify(body)).status).toBe(400);
    expect(fs.existsSync(argvFile)).toBe(false);
  });

  test.each([
    ["an absolute path", "/etc/passwd"],
    ["a name with a separator", "a/b"],
    ["the console's own key file", ".alcove.key"],
  ])("refuses %s as the input name as a bad request", async (_, name) => {
    const { argvFile } = seedManager({}, seedInputFolder());
    const response = await postVerify({
      files: {
        record: RECORD,
        result: [RUN_FOLDER, "alcove-results-1.csv"],
      },
      inputFile: { name },
    });
    expect(response.status).toBe(400);
    expect(await response.text()).toBe("");
    expect(fs.existsSync(argvFile)).toBe(false);
  });

  test.each([
    ["a credential file the configuration references", false],
    ["a link to a credential file the configuration references", true],
  ])("refuses %s as the input, and runs nothing", async (_, viaLink) => {
    const inputDir = seedInputFolder();
    const { argvFile, manager } = seedManagerWithManager({}, inputDir);
    const credential = path.join(inputDir, "sftp-password");
    fs.writeFileSync(credential, "s3cret\n");
    manager.authorSftpServer({
      host: "authored.partner.example",
      hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
      credential: { kind: "ref", ref: `@${credential}`, credType: "password" },
    });
    if (viaLink) {
      fs.symlinkSync(credential, path.join(inputDir, "link-to-password"));
    }

    const response = await postVerify({
      files: {
        record: RECORD,
        result: [RUN_FOLDER, "alcove-results-1.csv"],
      },
      inputFile: { name: viaLink ? "link-to-password" : "sftp-password" },
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      reason: "file-not-in-folder",
      field: "input",
    });
    expect(fs.existsSync(argvFile)).toBe(false);
  });

  test("refuses a third fingerprint", async () => {
    seedManager();
    const response = await postVerify({
      files: { record: RECORD },
      partnerFingerprints: ["a", "b", "c"],
    });
    expect(response.status).toBe(400);
  });
});

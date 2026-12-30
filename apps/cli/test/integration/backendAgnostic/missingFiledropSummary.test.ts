import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { encodeInvitation } from "@alcove/exchange-file/invitation";

import { buildCli } from "../../../src/cliParser";
import { captureProcessExit } from "../../exitCapture";
import { FUTURE, sampleToken } from "../../invitationDisplayTestSupport";
import { captureStdio } from "../../loggingTestSupport";

// A filedrop directory that is not there is the likeliest filedrop
// misconfiguration. The run refuses it on the first attempt, with exit 66 (an
// input that is not there yet) and the shared folder sentence plus the CLI's
// remedy, and reports no connection retries: there were none.
//
// Driven through the real parser (buildCli, the zero-setup command as `$0`)
// rather than runProtocol, because the operator's reading of it comes off the
// command line: the argv, the connection options it resolves, and the stderr
// the run leaves behind.

// Recognizable linkage columns, so the terms infer a linkage key and the run
// reaches the connection rather than being refused before it.
const INPUT_CSV = "FirstName,LastName,DOB\nJames,Heard,7/16/1975\n";

// A retry budget the run must not spend on a missing folder.
const MAX_RECONNECT_ATTEMPTS = "3";

let work: string;
let exitSpy: ReturnType<typeof captureProcessExit> | undefined;

beforeEach(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-missing-drop-"));
  exitSpy = captureProcessExit();
});

afterEach(() => {
  exitSpy?.mockRestore();
  exitSpy = undefined;
  try {
    if (work) fs.rmSync(work, { recursive: true, force: true });
  } catch {
    // best-effort
  }
});

test("a run whose shared folder does not exist fails at once with exit 66", async () => {
  const input = path.join(work, "in.csv");
  fs.writeFileSync(input, INPUT_CSV);
  // Never created: the directory the URL names must not exist when the run
  // opens it.
  const missing = path.join(work, "not-a-directory");

  const stdio = captureStdio();
  // The trapped exit unwinds through yargs, which reports an escaping error by
  // printing the usage banner and the throw itself to console.error; capture
  // both console halves so that harness noise stays out of the suite's output
  // and off the summary this test reads from the log sink.
  const consoleSpies = (["error", "log"] as const).map((method) =>
    vi.spyOn(console, method).mockImplementation(() => {}),
  );
  let exit = "";
  try {
    await buildCli([
      pathToFileURL(missing).href,
      input,
      path.join(work, "out"),
      "--max-reconnect-attempts",
      MAX_RECONNECT_ATTEMPTS,
    ]).parseAsync();
  } catch (err) {
    exit = err instanceof Error ? err.message : String(err);
  } finally {
    for (const spy of consoleSpies) spy.mockRestore();
    stdio.restore();
  }

  const stderr = stdio.stderrWrites.join("");
  expect(exit).toBe("exit:66");
  expect(stderr).toContain(
    `The folder ${missing} does not exist (ENOENT).\n` +
      "Create or mount the folder, or correct the file:// URL, then run again.",
  );
  expect(stderr).not.toContain("connection.path");
  expect(stderr).not.toContain("connecting was retried");
  expect(stderr).not.toContain("re-established");
});

/** Run `argv`, which ends the process, and return what it wrote. */
async function refusedRun(argv: string[]) {
  const stdio = captureStdio();
  const consoleSpies = (["error", "log"] as const).map((method) =>
    vi.spyOn(console, method).mockImplementation(() => {}),
  );
  const logged = consoleSpies[1];
  let exit = "";
  try {
    await buildCli(argv).parseAsync();
  } catch (err) {
    exit = err instanceof Error ? err.message : String(err);
  }
  // Read before the restore, which clears the calls.
  const printed = [
    stdio.stdoutWrites.join(""),
    ...logged.mock.calls.map((call) => call.join(" ")),
  ].join("\n");
  for (const spy of consoleSpies) spy.mockRestore();
  stdio.restore();
  return {
    exit,
    printed,
    stderr: stdio.stderrWrites.join(""),
  };
}

/** An invitation code or link, on a line of its own. */
const INVITATION_LINE = /^\S{100,}$/m;

const onlineRun = (command: string, name: string) => [
  command,
  "--identity",
  name,
  "--config-file",
  path.join(work, `${command}.yaml`),
  "--key-file",
  path.join(work, `${command}.key`),
  "--retain-files",
];

test("online invite and accept name the folder that does not exist, and invite prints no invitation", async () => {
  const input = path.join(work, "in.csv");
  fs.writeFileSync(input, INPUT_CSV);
  const present = path.join(work, "present");
  fs.mkdirSync(present);
  const missing = path.join(work, "not-a-directory");
  const said = (named: string) =>
    `The folder ${missing} does not exist (ENOENT).\n` +
    `Create or mount the folder, or correct ${named}, then run again.`;

  const invited = await refusedRun([
    ...onlineRun("invite", "Agency A"),
    `--outbound-path=${missing}`,
    pathToFileURL(present).href,
    input,
  ]);
  expect(invited.exit).toBe("exit:66");
  expect(invited.stderr).toContain(said("--outbound-path"));
  expect(invited.printed).not.toMatch(INVITATION_LINE);

  exitSpy?.mockRestore();
  exitSpy = captureProcessExit();
  const fromUrl = await refusedRun([
    ...onlineRun("invite", "Agency A"),
    `--outbound-path=${present}`,
    pathToFileURL(missing).href,
    input,
  ]);
  expect(fromUrl.stderr).toContain(said("the file:// URL"));
  expect(fromUrl.printed).not.toMatch(INVITATION_LINE);

  exitSpy?.mockRestore();
  exitSpy = captureProcessExit();
  const acceptInput = path.join(work, "accept.csv");
  fs.writeFileSync(
    acceptInput,
    "first_name,last_name,dob,ssn\nAlice,Smith,1990-01-02,223456789\n",
  );
  const accepted = await refusedRun([
    ...onlineRun("accept", "Agency B"),
    "--consent-to-terms",
    `--outbound-path=${missing}`,
    pathToFileURL(present).href,
    await encodeInvitation(sampleToken(FUTURE())),
    acceptInput,
  ]);
  expect(accepted.stderr).toContain(said("--outbound-path"));
});

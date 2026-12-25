import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Driven against a stub console that answers as a good one does, but for the
// answers a case overrides. What an installed console does is
// native_package.yaml's to show.

const SCRIPT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "packaged-console-smoke.mjs",
);

const STUB_CONSOLE = `
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { json } from "node:stream/consumers";
const answers = JSON.parse(process.env.STUB_ANSWERS);
const waiting = join(process.env.JOB_RENDEZVOUS_DIR, "waiting.json");
const pasted = join(process.env.JOB_SFTP_CREDENTIAL_DIR, "pasted");
mkdirSync(process.env.JOB_SFTP_CREDENTIAL_DIR, { recursive: true });
const configuration = join(process.env.JOB_DATA_ROOT, "alcove.yaml");
const sweep = () => {
  const named = existsSync(configuration) &&
    readFileSync(configuration, "utf8").includes(pasted);
  if (named && answers.keepsNamed) writeFileSync(pasted + ".1", configuration, { mode: 0o600 });
  else rmSync(pasted, { force: true });
};
let events;
let terminal = null;
const stopRun = () => {
  if (answers.cleansUp) rmSync(waiting, { force: true });
};
console.log("stub console started");
createServer(async (request, response) => {
  const route = request.method + " " + request.url;
  if (route === "POST /api/jobs") {
    writeFileSync(waiting, "");
    response.end('{"id":"run"}');
  } else if (route === "GET /api/jobs/run/events") {
    events = response;
    if (answers.cliEvent)
      response.write('data: {"type":"warning","source":"runFilesInSharedFolder"}\\n\\n');
    else response.flushHeaders();
  } else if (route === "POST /api/jobs/run/cancel") {
    stopRun();
    terminal = { exitCode: answers.exitCode };
    events.end('data: {"type":"error","cancelled":true}\\n\\n');
    response.end();
  } else if (route === "PUT /api/jobs/sftp") {
    const { credential } = await json(request);
    writeFileSync(pasted, credential.value, { mode: 0o600 });
    response.end("{}");
  } else if (route === "DELETE /api/jobs/sftp") {
    if (answers.removesCredential) rmSync(pasted);
    response.end();
  } else if (route === "POST /api/jobs/signing/fingerprint") {
    const identityFileName = ".alcove-signing-identity.json";
    writeFileSync(join(process.env.JOB_DATA_ROOT, identityFileName), "{}", {
      mode: answers.keyMode,
    });
    response.end(JSON.stringify({ status: "ok", created: true, identityFileName }));
  } else if (route === "GET /api/jobs/run") {
    response.end(JSON.stringify({ status: terminal ? answers.status : "running", terminal }));
  } else response.end("{}");
}).listen(Number(process.env.PORT), "127.0.0.1");
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => {
    stopRun();
    sweep();
    process.exit(0);
  });
`;

const GOOD = {
  cleansUp: true,
  cliEvent: true,
  exitCode: 130,
  keepsNamed: true,
  keyMode: 0o600,
  removesCredential: true,
  status: "cancelled",
};

let stubDirectory;
let stub;

beforeAll(() => {
  stubDirectory = mkdtempSync(join(tmpdir(), "alcove-packaged-console-"));
  stub = join(stubDirectory, "console.mjs");
  writeFileSync(stub, STUB_CONSOLE);
});

afterAll(() => {
  rmSync(stubDirectory, { recursive: true, force: true });
});

function smoke(answers = {}) {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [SCRIPT, process.execPath, stub],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        STUB_ANSWERS: JSON.stringify({ ...GOOD, ...answers }),
      },
    },
  );
  return { status, output: `${stdout}${stderr}` };
}

describe("packaged-console-smoke.mjs", () => {
  it("passes when every run cleans up, without the server's output", () => {
    const { status, output } = smoke();
    expect(output.match(/^ok: /gm)).toHaveLength(6);
    expect(output).not.toContain("stub console started");
    expect(status).toBe(0);
  }, 60_000);

  it("fails every run's check when a run ends without cleaning up", () => {
    const { status, output } = smoke({ cleansUp: false });
    expect(output.match(/^FAILED: /gm)).toHaveLength(3);
    expect(output).toContain(
      'the run\'s files in the shared folder is ["waiting.json"], expected []',
    );
    expect(output).toContain("stub console started");
    expect(status).toBe(1);
  }, 60_000);

  it.each([
    [{ status: "failed" }, "the run's status"],
    [{ exitCode: 1 }, "the CLI's exit code"],
    [{ cliEvent: false }, "no warning of the CLI's among the events: error"],
  ])(
    "fails the cancelled run on %j",
    (answers, reason) => {
      const { status, output } = smoke(answers);
      expect(output).toContain(reason);
      expect(output.match(/^ok: /gm)).toHaveLength(5);
      expect(status).toBe(1);
    },
    60_000,
  );

  it("fails the pasted password's check alone when its file is left", () => {
    const { status, output } = smoke({ removesCredential: false });
    expect(output.match(/^FAILED: .*/gm)).toEqual([
      expect.stringMatching(
        /^FAILED: a pasted password's file .*: the pasted files left is \[".*pasted"\], expected \[\]$/,
      ),
    ]);
    expect(output.match(/^ok: /gm)).toHaveLength(5);
    expect(status).toBe(1);
  }, 60_000);

  it("fails the kept password's check alone when a stop removes its file", () => {
    const { status, output } = smoke({ keepsNamed: false });
    expect(output.match(/^FAILED: .*/gm)).toEqual([
      expect.stringMatching(
        /^FAILED: a pasted password alcove.yaml names .*: the files left after SIGINT is 0, expected 2$/,
      ),
    ]);
    expect(output.match(/^ok: /gm)).toHaveLength(5);
    expect(status).toBe(1);
  }, 60_000);

  it("fails the signing key's check alone when others can read the key", () => {
    const { status, output } = smoke({ keyMode: 0o644 });
    expect(output.match(/^FAILED: .*/gm)).toEqual([
      expect.stringMatching(/^FAILED: the signing key .*: the mode of /),
    ]);
    expect(output.match(/^ok: /gm)).toHaveLength(5);
    expect(status).toBe(1);
  }, 60_000);

  it("refuses to run without a command", () => {
    const { status, stderr } = spawnSync(process.execPath, [SCRIPT], {
      encoding: "utf8",
    });
    expect(stderr).toContain("Usage:");
    expect(status).toBe(2);
  });
});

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
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const answers = JSON.parse(process.env.STUB_ANSWERS);
const waiting = join(process.env.JOB_RENDEZVOUS_DIR, "waiting.json");
let events;
let terminal = null;
const stopRun = () => {
  if (answers.cleansUp) rmSync(waiting, { force: true });
};
console.log("stub console started");
createServer((request, response) => {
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
  } else if (route === "GET /api/jobs/run") {
    response.end(JSON.stringify({ status: terminal ? answers.status : "running", terminal }));
  } else response.end("{}");
}).listen(Number(process.env.PORT), "127.0.0.1");
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => {
    stopRun();
    process.exit(0);
  });
`;

const GOOD = {
  cleansUp: true,
  cliEvent: true,
  exitCode: 130,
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
    expect(output.match(/^ok: /gm)).toHaveLength(3);
    expect(output).not.toContain("stub console started");
    expect(status).toBe(0);
  }, 60_000);

  it("fails every check when a run ends without cleaning up", () => {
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
      expect(output.match(/^ok: /gm)).toHaveLength(2);
      expect(status).toBe(1);
    },
    60_000,
  );

  it("refuses to run without a command", () => {
    const { status, stderr } = spawnSync(process.execPath, [SCRIPT], {
      encoding: "utf8",
    });
    expect(stderr).toContain("Usage:");
    expect(status).toBe(2);
  });
});

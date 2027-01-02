import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PARTIES, SHARED_RECORDS } from "./packaged-exchange-smoke.mjs";

// Driven against a stub console and a stub CLI that answer as good ones do, but
// for the answers a case overrides. What an installed console does is
// native_package.yaml's to show.

const SCRIPT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "packaged-console-smoke.mjs",
);

const STUB_CLI = `
import { mkdirSync, writeFileSync } from "node:fs";
const answers = JSON.parse(process.env.STUB_ANSWERS);
const [command] = process.argv.slice(2);
if (command === "invite") {
  console.log("A".repeat(300));
  writeFileSync("alcove.yaml", "connection:\\n  channel: sftp\\n");
}
if (command === "exchange") {
  mkdirSync("results");
  writeFileSync("results/alcove-results-1.csv", answers.results.inviter);
  console.error("stub alcove ran exchange");
  process.exitCode = answers.partnerExitCode;
}
`;

const STUB_CONSOLE = `
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { json } from "node:stream/consumers";
const answers = JSON.parse(process.env.STUB_ANSWERS);
const lastFolder = join(process.env.LOCALAPPDATA ?? "", "last-folder");
let folder = process.env.JOB_DATA_ROOT ?? readFileSync(lastFolder, "utf8");
const changeFolder = (path) => {
  const pasted = path.trim().replaceAll('"', "");
  const reason = !pasted.startsWith("/") ? "not-a-full-path"
    : !existsSync(pasted) ? "not-a-folder"
    : process.env.JOB_SFTP_CREDENTIAL_DIR.startsWith(pasted) ? "holds-credential-folder"
    : undefined;
  if (reason === undefined || answers.movesAnyway) {
    folder = pasted;
    if (answers.remembers) writeFileSync(lastFolder, folder);
  }
  return reason === undefined ? { status: "changed" } : { status: "refused", reason };
};
const waiting = join(process.env.JOB_RENDEZVOUS_DIR, "waiting.json");
const pasted = join(process.env.JOB_SFTP_CREDENTIAL_DIR, "pasted");
mkdirSync(process.env.JOB_SFTP_CREDENTIAL_DIR, { recursive: true });
const configuration = join(folder, "alcove.yaml");
const sweep = () => {
  const named = existsSync(configuration) &&
    readFileSync(configuration, "utf8").includes(pasted);
  if (named && answers.keepsNamed) writeFileSync(pasted + ".1", configuration, { mode: 0o600 });
  else rmSync(pasted, { force: true });
};
const keyFolder = join(process.env.XDG_CONFIG_HOME, "alcove");
const keyName = "alcove-signing-identity.json";
let events;
let accepting = false;
let terminal = null;
const stopRun = () => {
  if (answers.cleansUp) rmSync(waiting, { force: true });
};
console.log("stub console started");
createServer(async (request, response) => {
  const route = request.method + " " + request.url;
  if (route === "GET /api/jobs/working-folder") {
    response.end(JSON.stringify({ folder }));
  } else if (route === "PUT /api/jobs/working-folder") {
    response.end(JSON.stringify(changeFolder((await json(request)).folder)));
  } else if (route === "GET /api/jobs/inputs") {
    const files = readdirSync(folder).map((name) => ({ name }));
    response.end(JSON.stringify({ files }));
  } else if (route === "POST /api/jobs/invitation/paste") {
    response.end('{"status":"read","invitationReference":"held"}');
  } else if (route === "POST /api/jobs/invitation") {
    writeFileSync(configuration, "", { mode: answers.configurationMode });
    writeFileSync(join(folder, ".alcove.key"), "", { mode: 0o600 });
    response.end('{"token":"invitation","filesKept":[]}');
  } else if (route === "POST /api/jobs") {
    accepting = (await json(request)).invitationReference === "held";
    if (!accepting) writeFileSync(waiting, "");
    response.end('{"id":"run"}');
  } else if (route === "GET /api/jobs/run/result") {
    response.end(answers.results.acceptor);
  } else if (route === "GET /api/jobs/run/events" && accepting) {
    terminal = {};
    response.end('data: {"type":"complete"}\\n\\n');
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
  } else if (route === "GET /api/jobs/rendezvous") {
    response.end(JSON.stringify({ signingFolderIdentity: {
      folder: keyFolder,
      fileName: keyName,
      inSharedFolder: false,
      inSharedFolderUncertain: false,
      alsoInWorkingFolder: false,
    } }));
  } else if (route === "POST /api/jobs/signing/fingerprint") {
    const left = ".alcove-signing-identity.json";
    if (!existsSync(join(keyFolder, keyName)) && existsSync(join(folder, left))) {
      response.end(JSON.stringify({ status: "ok", created: false, identityFileName: left }));
      return;
    }
    mkdirSync(keyFolder, { recursive: true });
    writeFileSync(join(keyFolder, keyName), "{}", { mode: answers.keyMode });
    response.end(JSON.stringify({ status: "ok", created: true, identityFileName: keyName, identityFolder: keyFolder }));
  } else if (route === "GET /api/jobs/run") {
    response.end(JSON.stringify({ status: accepting ? answers.acceptedStatus : terminal ? answers.status : "running", terminal }));
  } else response.end("{}");
}).listen(Number(process.env.PORT), "127.0.0.1");
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => {
    stopRun();
    sweep();
    process.exit(0);
  });
`;

const resultText = (role) =>
  [
    PARTIES[role].header,
    ...SHARED_RECORDS.map(
      (record) => `${record.id},${record[PARTIES[role].partnerRow]}`,
    ),
  ].join("\n");

const GOOD = {
  acceptedStatus: "succeeded",
  cleansUp: true,
  cliEvent: true,
  configurationMode: 0o600,
  exitCode: 130,
  keepsNamed: true,
  keyMode: 0o600,
  movesAnyway: false,
  partnerExitCode: 0,
  remembers: true,
  results: {
    inviter: resultText("inviter"),
    acceptor: resultText("acceptor"),
  },
  removesCredential: true,
  status: "cancelled",
};

let stubDirectory;
let stub;
let stubCli;

beforeAll(() => {
  stubDirectory = mkdtempSync(join(tmpdir(), "alcove-packaged-console-"));
  stub = join(stubDirectory, "console.mjs");
  writeFileSync(stub, STUB_CONSOLE);
  stubCli = join(stubDirectory, "alcove.mjs");
  writeFileSync(stubCli, STUB_CLI);
});

afterAll(() => {
  rmSync(stubDirectory, { recursive: true, force: true });
});

function smoke(answers = {}) {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [SCRIPT, process.execPath, stub, "--", process.execPath, stubCli],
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
    expect(output.match(/^ok: /gm)).toHaveLength(9);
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
      expect(output.match(/^ok: /gm)).toHaveLength(8);
      expect(status).toBe(1);
    },
    60_000,
  );

  it.each([
    [
      "a failed console run",
      { acceptedStatus: "failed" },
      "the console's run is failed, expected succeeded",
    ],
    [
      "a failed terminal run",
      { partnerExitCode: 69 },
      "the terminal alcove's exit code is 69",
    ],
    [
      "a wrong console result",
      { results: { ...GOOD.results, acceptor: resultText("inviter") } },
      "the acceptor's result starts with the columns",
    ],
    [
      "a wrong terminal result",
      { results: { ...GOOD.results, inviter: resultText("acceptor") } },
      "the inviter's result starts with the columns",
    ],
  ])(
    "fails the completed exchange alone, with what both parties said, on %s",
    (_name, answers, reason) => {
      const { status, output } = smoke(answers);
      expect(output.match(/^FAILED: .*/gm)).toEqual([
        expect.stringMatching(/^FAILED: an exchange between the console /),
      ]);
      expect(output).toContain(reason);
      expect(output).toContain('last events: [{"type":"complete"}]');
      expect(output).toContain("stub alcove ran exchange");
      expect(status).toBe(1);
    },
    60_000,
  );

  it.each([
    [{ movesAnyway: true }, "the working folder after not-a-full-path is"],
    [{ remembers: false }, "the server exited 1 before it answered"],
  ])(
    "fails the folder change alone on %j",
    (answers, reason) => {
      const { status, output } = smoke(answers);
      expect(output.match(/^FAILED: .*/gm)).toEqual([
        expect.stringMatching(/^FAILED: a pasted path moves the console/),
      ]);
      expect(output).toContain(reason);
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
    expect(output.match(/^ok: /gm)).toHaveLength(8);
    expect(status).toBe(1);
  }, 60_000);

  it("fails the kept password's check alone when a stop removes its file", () => {
    const { status, output } = smoke({ keepsNamed: false });
    expect(output.match(/^FAILED: .*/gm)).toEqual([
      expect.stringMatching(
        /^FAILED: a pasted password alcove.yaml names .*: the files left after SIGINT is 0, expected 2$/,
      ),
    ]);
    expect(output.match(/^ok: /gm)).toHaveLength(8);
    expect(status).toBe(1);
  }, 60_000);

  it("fails the signing key's check alone when others can read the key", () => {
    const { status, output } = smoke({ keyMode: 0o644 });
    expect(output.match(/^FAILED: .*/gm)).toEqual([
      expect.stringMatching(/^FAILED: the signing key .*: the mode of /),
    ]);
    expect(output.match(/^ok: /gm)).toHaveLength(8);
    expect(status).toBe(1);
  }, 60_000);

  it("fails the invitation's check alone when others can read alcove.yaml", () => {
    const { status, output } = smoke({ configurationMode: 0o644 });
    expect(output.match(/^FAILED: .*/gm)).toEqual([
      expect.stringMatching(
        /^FAILED: the files of an invitation .*: the mode of .*alcove\.yaml is /,
      ),
    ]);
    expect(output.match(/^ok: /gm)).toHaveLength(8);
    expect(status).toBe(1);
  }, 60_000);

  it.each([[[]], [["console"]], [["console", "--"]], [["--", "alcove"]]])(
    "refuses to run on %j, which lacks a command",
    (args) => {
      const { status, stderr } = spawnSync(
        process.execPath,
        [SCRIPT, ...args],
        { encoding: "utf8" },
      );
      expect(stderr).toContain("Usage:");
      expect(status).toBe(2);
    },
  );
});

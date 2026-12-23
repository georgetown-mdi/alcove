import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { workflowDocument } from "./lib/workflows.mjs";

// Driven against a stub engine on PATH that records each call and answers as a
// good exchange does, but for the answers a case overrides. What the image's
// own commands do is image_smoke.yaml's to show.

const here = dirname(fileURLToPath(import.meta.url));
const SCRIPT = resolve(here, "signed-exchange-smoke.mjs");
const IMAGE = "alcove:stub";
const STAMP = "2026-01-02T03-04-05-006Z";

const GOOD = {
  exchangeStatus: "0",
  verifyStatus: 0,
  identityLine:
    "signing with /run/signing/alcove-signing-identity.json (in your signing folder)",
  kept: [
    `alcove-receipt-${STAMP}.json`,
    `alcove-record-${STAMP}.json`,
    `alcove-record-${STAMP}.keys.json`,
    `alcove-record-${STAMP}.terms.json`,
    `alcove-results-${STAMP}.csv`,
  ],
  lines: 11,
};

const STUB_ENGINE = `#!${process.execPath}
const { appendFileSync } = require("node:fs");
const args = process.argv.slice(2);
const answers = JSON.parse(process.env.STUB_ANSWERS);
appendFileSync(process.env.STUB_CALLS, JSON.stringify(args) + "\\n");
const command = args.slice(args.indexOf("${IMAGE}") + 1);
if (args[0] === "wait") console.log(answers.exchangeStatus);
else if (args[0] === "logs") console.error(answers.identityLine);
else if (args[0] === "run" && args.includes("sh"))
  console.log([...answers.kept, answers.lines].join("\\n"));
else if (args[0] === "run" && command[0] === "receipt")
  process.exitCode = answers.verifyStatus;
`;

let stubDirectory;

beforeEach(() => {
  stubDirectory = mkdtempSync(join(tmpdir(), "alcove-signed-smoke-"));
  const engine = join(stubDirectory, "docker");
  writeFileSync(engine, STUB_ENGINE);
  chmodSync(engine, 0o755);
});

afterEach(() => {
  rmSync(stubDirectory, { recursive: true, force: true });
});

function smoke(answers = {}) {
  const callsFile = join(stubDirectory, "calls");
  const result = spawnSync(process.execPath, [SCRIPT, IMAGE], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${stubDirectory}:${process.env.PATH}`,
      STUB_CALLS: callsFile,
      STUB_ANSWERS: JSON.stringify({ ...GOOD, ...answers }),
    },
    timeout: 60_000,
  });
  const calls = readFileSync(callsFile, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  return { ...result, calls };
}

/** What each `docker run` handed the image's own entrypoint. */
const alcoveCommands = (calls) =>
  calls
    .filter((args) => args[0] === "run" && !args.includes("--entrypoint"))
    .map((args) => args.slice(args.indexOf(IMAGE) + 1));

function expectNothingLeft(calls) {
  const named = calls
    .filter((args) => args[0] === "run")
    .map((args) => args[args.indexOf("--name") + 1]);
  const volumes = calls
    .filter((args) => args[0] === "volume" && args[1] === "create")
    .map((args) => args[2]);
  expect(new Set(named).size).toBe(named.length);
  expect(volumes).toHaveLength(5);
  expect(calls.at(-2)).toEqual(["rm", "-f", ...named]);
  expect(calls.at(-1)).toEqual(["volume", "rm", "-f", ...volumes]);
}

describe("signed-exchange-smoke.mjs", () => {
  it("signs with the identity each party made in the folder at /run/signing, naming no file", () => {
    const { status, calls } = smoke();
    expect(status).toBe(0);
    const commands = alcoveCommands(calls);
    expect(commands.map(([first]) => first)).toEqual([
      "identity",
      "identity",
      "--save",
      "--save",
      "config",
      "config",
      "exchange",
      "exchange",
      "receipt",
      "receipt",
    ]);
    expect(commands.flat()).not.toContain("--identity-file");
    for (const args of calls.filter((call) => call[0] === "run")) {
      const signing = args.find((arg) => arg.includes(":/run/signing"));
      if (args.includes("fingerprint"))
        expect(signing).toMatch(/:\/run\/signing$/);
      else if (!args.includes("chown"))
        expect(signing).toMatch(/:\/run\/signing:ro$/);
    }
    expect(commands.at(-1)).toEqual([
      "receipt",
      "verify",
      `signed/alcove-record-${STAMP}.json`,
      "/input/input.csv",
      `signed/alcove-results-${STAMP}.csv`,
      "--signed-record",
      `signed/alcove-receipt-${STAMP}.json`,
      "--config-file",
      "alcove.yaml",
    ]);
    expectNothingLeft(calls);
  });

  it.each([
    [
      "a party exits non-zero",
      { exchangeStatus: "76" },
      "a party did not exit 0",
    ],
    [
      "a party signs with an identity from elsewhere",
      { identityLine: "signing with /work/.alcove-signing-identity.json (x)" },
      "did not say it signs with /run/signing/alcove-signing-identity.json",
    ],
    [
      "no receipt is written",
      { kept: GOOD.kept.filter((name) => !name.includes("receipt")) },
      "has 0 files matching",
    ],
    ["nothing is linked", { lines: 1 }, "has 1 lines, expected 11"],
    ["a receipt does not verify", { verifyStatus: 66 }, "exited 66"],
  ])("fails when %s, and removes what it made", (_label, answers, message) => {
    const { status, stderr, calls } = smoke(answers);
    expect(status).toBe(1);
    expect(stderr).toContain(message);
    expectNothingLeft(calls);
  });
});

describe("the images it runs on", () => {
  const { jobs } = workflowDocument(
    resolve(here, ".."),
    ".github/workflows/image_smoke.yaml",
  );

  it.each([
    ["smoke", "ubuntu-26.04"],
    ["arm64", "ubuntu-26.04-arm"],
  ])("are both Alcove images in the %s job", (id, runner) => {
    const job = jobs[id];
    expect(job["runs-on"]).toBe(runner);
    expect(
      job.strategy.matrix.include.map(({ dockerfile }) => dockerfile),
    ).toEqual(["Dockerfile", "Dockerfile.fips"]);
    const steps = job.steps.filter(({ run }) =>
      run?.includes("scripts/signed-exchange-smoke.mjs"),
    );
    expect(steps).toHaveLength(1);
    expect(steps[0].run).toBe(
      "node scripts/signed-exchange-smoke.mjs ${{ matrix.tag }}",
    );
    expect(steps[0].if).toBeUndefined();
  });
});

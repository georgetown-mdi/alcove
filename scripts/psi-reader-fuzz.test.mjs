import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { PartnerProtocolRefusalError } from "../packages/core/src/errors.ts";
import { Finding, settle } from "../packages/core/test/fuzz/harness.ts";

const RUNNER = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../packages/core/test/fuzz/psiReaders.ts",
);

// Makes every child the runner starts exit with status 7 once it has reported.
const FAILING_CHILD =
  "--import=data:text/javascript," +
  encodeURIComponent(
    'if (process.argv.includes("--child")) process.on("exit", () => { process.exitCode = 7; });',
  );

function run(args, nodeOptions = "") {
  return spawnSync(process.execPath, [RUNNER, ...args], {
    encoding: "utf8",
    env: { ...process.env, NODE_OPTIONS: nodeOptions },
    timeout: 60_000,
  });
}

describe("the PSI reader fuzz runner", () => {
  it("reports a process that fails after its last case, with its rerun", () => {
    const { status, stdout } = run(
      ["--target", "count-report", "--seed", "3", "--from", "5", "--cases=9"],
      FAILING_CHILD,
    );
    expect(stdout).toContain("the process ended after the last case");
    expect(stdout).toContain(
      "--target count-report --seed 3 --from 5 --cases 9 --detail",
    );
    expect(status).toBe(1);
  });

  it("refuses a mistyped number without reporting a finding", () => {
    const { status, stdout, stderr } = run(["--cases", "abc"]);
    expect(stderr).toContain('--cases takes a whole number, not "abc"');
    expect(stdout).not.toContain("FINDING");
    expect(status).toBe(1);
  });
});

describe("sorting a fuzzed reader's ending", () => {
  it("raises a finding that a refusal was wrapped around", async () => {
    const found = new Finding("planted");
    const wrapped = new PartnerProtocolRefusalError("the frame did not decode");
    wrapped.cause = new Error("the library failed", { cause: found });
    await expect(
      settle(0, () => {
        throw wrapped;
      }),
    ).rejects.toThrow(Finding);
  });
});

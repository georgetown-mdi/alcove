import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { describeCliRun, startCli } from "../../cliProcess";
import type { RunningCli } from "../../cliProcess";

/**
 * A quick exchange whose output folder is lost while it waits for its partner,
 * each party a process of its own. The exchange completes, so what the
 * operator and a supervisor read must say so: the linkage completed, not to
 * run it again, and which folder to fix, on stderr and on the event stream.
 * The record goes to the same folder, so its warning is read here too.
 */

vi.setConfig({ testTimeout: 120_000 });

const RUN_BUDGET_MS = 90_000;
const INPUT = "first_name,last_name,date_of_birth\nBob,Jones,1990-01-02\n";

let work: string;

beforeEach(() => {
  work = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "alcove-result-folder-")),
  );
  fs.mkdirSync(path.join(work, "drop"));
});

afterEach(() => {
  fs.rmSync(work, { recursive: true, force: true });
});

function startParty(name: string): RunningCli {
  const cwd = path.join(work, name);
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd, "in.csv"), INPUT);
  return startCli({
    args: [
      "--identity",
      name,
      "--event-stream",
      `file://${path.join(work, "drop")}`,
      "in.csv",
      "out",
    ],
    cwd,
    timeoutMs: RUN_BUDGET_MS,
    eventStream: true,
  });
}

test("a run whose output folder is lost says that the exchange completed and which folder to fix", async () => {
  const first = startParty("first");
  const out = path.join(work, "first", "out");
  await vi.waitFor(
    () => {
      expect(fs.existsSync(out)).toBe(true);
      expect(fs.readdirSync(path.join(work, "drop"))).not.toEqual([]);
    },
    { timeout: 60_000, interval: 50 },
  );
  // A file in the folder's place refuses every write, for any account and on
  // every platform.
  fs.rmSync(out, { recursive: true });
  fs.writeFileSync(out, "");

  const [lost, partner] = await Promise.all([
    first.finished,
    startParty("second").finished,
  ]);
  expect(partner.exitCode, describeCliRun("partner", partner)).toBe(0);
  expect(lost.exitCode, describeCliRun("run", lost)).toBe(73);

  const events = (lost.fd3 ?? "")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  const terminal = events.at(-1) ?? {};
  expect(terminal).toMatchObject({
    type: "error",
    category: "output",
    exitCode: 73,
    cause: { kind: "result-file-not-written" },
  });
  const nextStep = String(terminal.nextStep);
  expect(nextStep).toContain(
    "The linkage completed and your partner has their part, so do not run " +
      "this exchange again",
  );
  expect(nextStep).toContain("This run's results were not kept.");
  expect(lost.stderr).toContain(nextStep);
  expect(lost.stderr).toContain(
    "the exchange completed, but its exchange record could not be written",
  );
  expect(lost.stderr).not.toMatch(/results (above|succeeded)|need not be/);
  const recordLoss = events.find((event) => event.source === "persistenceLoss");
  expect(recordLoss?.message).toContain(
    "the exchange completed, so do not run it again",
  );
});

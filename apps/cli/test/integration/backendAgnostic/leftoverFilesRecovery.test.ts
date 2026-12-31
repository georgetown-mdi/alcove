import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test } from "vitest";
import { prepareForExchange } from "@alcove/exchange/exchange";
import { CLEAR_LEFTOVER_FILES_STEP } from "@alcove/failure-causes/failureCause";
import { isMessageName } from "@alcove/file-sync/fileSyncNames";

import { saveConfig } from "../../../src/config";
import { saveKeyFile } from "../../../src/keyFile";
import { describeCliRun, startCli } from "../../cliProcess";
import type { FinishedCli, RunningCli } from "../../cliProcess";
import { waitFor } from "../../support";

// Two real `alcove` processes over one shared folder are killed, and the step
// the next run's exit-64 text gives is then followed as written.

const INITIAL_SECRET = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const RUN_BUDGET_MS = 60_000;
const FIELDS = ["ssn", "last_name", "first_name", "date_of_birth"];
const ROWS = [
  {
    ssn: "223456789",
    last_name: "SMITH",
    first_name: "JOHN",
    date_of_birth: "19900115",
  },
];

type Party = "a" | "b";

let work: string;
let dropDir: string;
let input: string;
let running: RunningCli[];

beforeEach(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-leftovers-"));
  dropDir = path.join(work, "drop");
  fs.mkdirSync(dropDir);
  input = path.join(work, "input.csv");
  fs.writeFileSync(
    input,
    `${FIELDS.join(",")}\n${Object.values(ROWS[0]).join(",")}\n`,
  );
  running = [];
});

afterEach(async () => {
  await Promise.all(running.map((run) => run.kill()));
  fs.rmSync(work, { recursive: true, force: true });
});

function configure(fixedPeerId: boolean): void {
  for (const party of ["a", "b"] as const) {
    const prepared = prepareForExchange({}, `Party ${party}`, ROWS, FIELDS);
    saveConfig(path.join(work, `${party}.yaml`), {
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: fixedPeerId
          ? { peerId: `site_${party}`, timestampInFilename: true }
          : {},
      },
      linkageTerms: prepared.linkageTerms,
      metadata: prepared.metadata,
    });
    saveKeyFile(path.join(work, `${party}.key`), {
      sharedSecret: INITIAL_SECRET,
    });
  }
}

/** The event stream makes the process killed the CLI itself, not a wrapper. */
function start(party: Party, ...flags: string[]): RunningCli {
  const run = startCli({
    args: [
      "exchange",
      input,
      path.join(work, `${party}-out`),
      `--config-file=${path.join(work, `${party}.yaml`)}`,
      `--key-file=${path.join(work, `${party}.key`)}`,
      "--event-stream",
      "--peer-timeout=40s",
      "--inactivity-timeout=40s",
      ...flags,
    ],
    cwd: work,
    timeoutMs: RUN_BUDGET_MS,
    eventStream: true,
  });
  running.push(run);
  return run;
}

const folderHolds = (what: string, matches: (name: string) => boolean) =>
  waitFor(() => fs.readdirSync(dropDir).some(matches), {
    timeoutMs: 30_000,
    intervalMs: 2,
    what,
  });

const helloWritten = () =>
  folderHolds("a hello file", (name) => /-hello-\d+\.json$/.test(name));

/** `run` was refused, naming `named`, and left the folder's files alone. */
function expectRefused(
  run: FinishedCli,
  files: string[],
  named = files.filter(isMessageName),
): void {
  expect(run.exitCode, describeCliRun("next run", run)).toBe(64);
  expect(run.stderr).toContain(CLEAR_LEFTOVER_FILES_STEP);
  for (const name of named) expect(run.stderr).toContain(name);
  expect(fs.readdirSync(dropDir).sort()).toEqual([...files].sort());
}

async function expectOneSweepCompletes(): Promise<void> {
  const writtenAt = (name: string) =>
    fs.statSync(path.join(dropDir, name), { throwIfNoEntry: false })?.mtimeMs;
  const leftAt = new Map(
    fs.readdirSync(dropDir).map((name) => [name, writtenAt(name)]),
  );
  const sweeping = start(
    "a",
    "--sweep-exchange-files",
    "--polling-frequency=100ms",
  );
  // A fixed peer_id gives the new hello the leftover one's name.
  await folderHolds("the sweeping run's hello", (name) => {
    const at = writtenAt(name);
    return (
      /-hello-\d+\.json$/.test(name) &&
      at !== undefined &&
      at !== leftAt.get(name)
    );
  });
  const other = await start("b", "--polling-frequency=100ms").finished;
  const swept = await sweeping.finished;
  expect(swept.exitCode, describeCliRun("sweeping run", swept)).toBe(0);
  expect(other.exitCode, describeCliRun("other run", other)).toBe(0);
  expect(fs.readdirSync(dropDir)).toEqual([]);
  for (const party of ["a", "b"])
    expect(
      fs
        .readdirSync(path.join(work, `${party}-out`))
        .filter((name) => name.startsWith("alcove-results-")),
    ).toHaveLength(1);
}

test.each([
  ["no peer_id", false],
  ["a fixed peer_id", true],
])(
  "both sides killed mid-run, with %s: every run stops until one sweeps, then the exchange completes",
  async (_, fixedPeerId) => {
    configure(fixedPeerId);
    // A message stays unread for up to a poll, so the kill lands before that.
    const a = start("a", "--polling-frequency=2s");
    await helloWritten();
    const b = start("b", "--polling-frequency=2s");
    await folderHolds("a message", isMessageName);
    await Promise.all([a.kill(), b.kill()]);
    const left = fs
      .readdirSync(dropDir)
      .filter((name) => name.endsWith(".json"));
    expect(left.some(isMessageName)).toBe(true);

    expectRefused(await start("a").finished, left);
    expectRefused(await start("b").finished, left);
    await expectOneSweepCompletes();
  },
  150_000,
);

test("killed while waiting, with a fixed peer_id: this side stops until it sweeps, then the exchange completes", async () => {
  configure(true);
  const a = start("a");
  await helloWritten();
  await a.kill();
  const left = fs.readdirSync(dropDir);

  const next = await start("a").finished;
  expectRefused(next, left, left);
  expect(next.stderr).toContain(
    "If this happens again, both parties may have set the same peer_id",
  );
  await expectOneSweepCompletes();
}, 150_000);

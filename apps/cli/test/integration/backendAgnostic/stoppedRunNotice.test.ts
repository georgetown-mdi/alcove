import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { prepareForExchange } from "@alcove/exchange/exchange";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";

import { saveConfig } from "../../../src/config";
import { saveKeyFile } from "../../../src/keyFile";
import { describeCliRun, startCli } from "../../cliProcess";
import type { FinishedCli, RunningCli } from "../../cliProcess";

// Two real `alcove` processes exchange over one folder and one of them gets a
// real signal, as from Ctrl-C or a supervisor. On a run with a shared secret the
// other's silence timeout is far past the time these tests allow it, so it ends
// in time only by reading what the stopped run left.

const INITIAL_SECRET = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const RUN_BUDGET_MS = 60_000;
const CASE_TIMEOUT_MS = 120_000;
/** A stopped run's partner reports it by then; its own timeout is minutes away. */
const TOLD_WITHIN_MS = 5_000;
const FIELDS = ["ssn", "last_name", "first_name", "date_of_birth"];
const ROWS = [
  {
    ssn: "223456789",
    last_name: "SMITH",
    first_name: "JOHN",
    date_of_birth: "19900115",
  },
];
const INPUT_CSV = `${FIELDS.join(",")}\n${Object.values(ROWS[0]).join(",")}\n`;
const MATCHING_BEGAN = /"type":"stage","id":"stage 1/;
const PARTNER_STOPPED = "Your partner stopped the exchange.";

let work: string;
let dropDir: string;
let input: string;
const running: RunningCli[] = [];

beforeEach(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-stopped-run-"));
  dropDir = path.join(work, "drop");
  fs.mkdirSync(dropDir);
  input = path.join(work, "input.csv");
  fs.writeFileSync(input, INPUT_CSV);
});

afterEach(async () => {
  await Promise.all(running.splice(0).map((run) => run.kill()));
  fs.rmSync(work, { recursive: true, force: true });
});

type Party = "first" | "second";

function start(args: string[]): RunningCli {
  // The event stream makes the spawned process the CLI itself, not a wrapper
  // the signal would reach in its place.
  const run = startCli({
    args: [...args, "--event-stream", "--peer-timeout=5m"],
    cwd: work,
    timeoutMs: RUN_BUDGET_MS,
    eventStream: true,
  });
  running.push(run);
  return run;
}

function saveParty(party: Party, options: Record<string, unknown> = {}): void {
  const prepared = prepareForExchange({}, party, ROWS, FIELDS);
  const spec: ExchangeSpec = {
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: { pollIntervalMs: 20, ...options },
    },
    linkageTerms: prepared.linkageTerms,
    metadata: prepared.metadata,
  };
  saveConfig(path.join(work, `${party}.yaml`), spec);
  saveKeyFile(path.join(work, `${party}.key`), {
    sharedSecret: INITIAL_SECRET,
  });
}

const recurring = (party: Party): string[] => [
  "exchange",
  input,
  path.join(work, `${party}-out`),
  `--config-file=${path.join(work, `${party}.yaml`)}`,
  `--key-file=${path.join(work, `${party}.key`)}`,
];

const quick = (party: Party): string[] => [
  pathToFileURL(dropDir).href,
  input,
  path.join(work, `${party}-out`),
  `--identity=${party}`,
  "--polling-frequency=20ms",
  // How long the partner of a stopped run waits: nothing tells it of the stop.
  "--inactivity-timeout=8s",
];

/** Start both, the second once the first waits in the folder, so which of the
 * two takes which role does not depend on scheduling. */
async function startBoth(
  args: (party: Party) => string[],
): Promise<Record<Party, RunningCli>> {
  const before = new Set(fs.readdirSync(dropDir));
  const first = start(args("first"));
  let ended: FinishedCli | undefined;
  void first.finished.then((run) => (ended = run));
  await vi.waitFor(
    () => {
      if (ended === undefined)
        expect(
          fs
            .readdirSync(dropDir)
            .filter((name) => !before.has(name) && /-hello-/.test(name)),
        ).not.toEqual([]);
    },
    { timeout: 30_000, interval: 20 },
  );
  if (ended !== undefined) throw new Error(describeCliRun("first", ended));
  return { first, second: start(args("second")) };
}

const markers = (): string[] =>
  fs.readdirSync(dropDir).filter((name) => /-abort-\d+\.json$/.test(name));

const results = (party: Party): string[] => {
  const out = path.join(work, `${party}-out`);
  return fs.existsSync(out)
    ? fs.readdirSync(out).filter((name) => name.startsWith("alcove-results-"))
    : [];
};

function expectToldByStop(partner: FinishedCli): void {
  expect(partner.exitCode, describeCliRun("partner", partner)).toBe(76);
  expect(partner.stderr).toContain(PARTNER_STOPPED);
}

async function expectBothComplete(
  runs: Record<Party, RunningCli>,
): Promise<void> {
  for (const party of ["first", "second"] as const) {
    const run = await runs[party].finished;
    expect(run.exitCode, describeCliRun(party, run)).toBe(0);
    expect(results(party)).toHaveLength(1);
  }
}

/** Stop `stopped` in matching, and return how each run ended. */
async function stopInMatching(
  args: (party: Party) => string[],
  stopped: Party,
  signal: NodeJS.Signals,
): Promise<{ stopped: FinishedCli; partner: FinishedCli; toldMs: number }> {
  const runs = await startBoth(args);
  await runs[stopped].eventMatching(MATCHING_BEGAN, 30_000);
  const at = Date.now();
  runs[stopped].signal(signal);
  const partner = runs[stopped === "first" ? "second" : "first"];
  await partner.eventMatching(/"type":"error"/, 30_000);
  const toldMs = Date.now() - at;
  return {
    stopped: await runs[stopped].finished,
    partner: await partner.finished,
    toldMs,
  };
}

test.each([
  ["first", "SIGINT", 130],
  ["second", "SIGTERM", 143],
] as const)(
  "a run the %s party stops with %s ends the partner's run at once",
  async (party, signal, exitCode) => {
    saveParty("first");
    saveParty("second");
    const ended = await stopInMatching(recurring, party, signal);
    expect(
      ended.stopped.exitCode,
      describeCliRun("stopped", ended.stopped),
    ).toBe(exitCode);
    expectToldByStop(ended.partner);
    expect(ended.toldMs).toBeLessThan(TOLD_WITHIN_MS);
    expect(markers()).toHaveLength(1);
    expect(results("first")).toEqual([]);
    expect(results("second")).toEqual([]);
  },
  CASE_TIMEOUT_MS,
);

test(
  "a quick exchange one party stops leaves the partner to its inactivity timeout",
  async () => {
    const ended = await stopInMatching(quick, "first", "SIGINT");
    expect(
      ended.stopped.exitCode,
      describeCliRun("stopped", ended.stopped),
    ).toBe(130);
    expect(
      ended.partner.exitCode,
      describeCliRun("partner", ended.partner),
    ).toBe(69);
    expect(ended.partner.stderr).not.toContain(PARTNER_STOPPED);
    expect(markers()).toEqual([]);
    expect(results("first")).toEqual([]);
    expect(results("second")).toEqual([]);
  },
  CASE_TIMEOUT_MS,
);

test.each([
  ["deletes the exchange files", {}],
  [
    "keeps the exchange files",
    {
      retainFiles: true,
      locklessRendezvous: true,
      timestampInFilename: true,
    },
  ],
] as const)(
  "the next run completes over a stopped run's marker in a folder that %s",
  async (_case, options) => {
    saveParty("first", options);
    saveParty("second", options);
    expectToldByStop(
      (await stopInMatching(recurring, "first", "SIGINT")).partner,
    );
    expect(markers()).toHaveLength(1);

    await expectBothComplete(await startBoth(recurring));
  },
  CASE_TIMEOUT_MS,
);

test(
  "a stopped run's marker, put back under the name the next run reads, does not end that run",
  async () => {
    // One peer_id for every run gives the old marker the name the partner of
    // the next run looks for; that run's start-up clears the marker itself.
    for (const party of ["first", "second"] as const)
      saveParty(party, { peerId: `${party}-id`, timestampInFilename: true });
    expectToldByStop(
      (await stopInMatching(recurring, "first", "SIGINT")).partner,
    );
    const [name] = markers();
    expect(name).toMatch(/^first-id-abort-/);
    const old = fs.readFileSync(path.join(dropDir, name));

    const next = await startBoth(recurring);
    await next.second.eventMatching(MATCHING_BEGAN, 30_000);
    expect(markers()).toEqual([]);
    fs.writeFileSync(path.join(dropDir, name), old);
    await expectBothComplete(next);
    expect(fs.readFileSync(path.join(dropDir, name))).toEqual(old);
  },
  CASE_TIMEOUT_MS,
);

test.each(["first", "second"] as const)(
  "a run the %s party stops once its exchange has completed leaves no marker, and the partner completes",
  async (party) => {
    saveParty("first");
    saveParty("second");
    const runs = await startBoth(recurring);
    await runs[party].eventMatching(/"type":"result"/, 45_000);
    runs[party].signal("SIGINT");
    const partner = await runs[party === "first" ? "second" : "first"].finished;
    const stopped = await runs[party].finished;
    // 0 where the process had already closed its connection.
    expect([130, 0]).toContain(stopped.exitCode);
    expect(partner.exitCode, describeCliRun("partner", partner)).toBe(0);
    expect(markers()).toEqual([]);
    expect(results("first")).toHaveLength(1);
    expect(results("second")).toHaveLength(1);
  },
  CASE_TIMEOUT_MS,
);

test.each([
  ["a run with a secret", recurring],
  ["a quick exchange", quick],
] as const)(
  "a second signal ends %s at once while its partner reads nothing",
  async (_case, args) => {
    saveParty("first");
    saveParty("second");
    const { first, second } = await startBoth(args);
    await first.eventMatching(MATCHING_BEGAN, 30_000);
    second.signal("SIGSTOP");
    first.signal("SIGINT");
    // The first signal alone leaves the process waiting on the partner.
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    const at = Date.now();
    first.signal("SIGINT");
    const stopped = await first.finished;
    expect(stopped.exitCode, describeCliRun("stopped", stopped)).toBe(130);
    expect(Date.now() - at).toBeLessThan(2_000);
  },
  CASE_TIMEOUT_MS,
);

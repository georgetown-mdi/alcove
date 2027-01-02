import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { prepareForExchange } from "@alcove/exchange/exchange";
import { parseExchangeRecord } from "@alcove/records/exchangeRecord";
import { saveSigningIdentity } from "@alcove/party-files/signingIdentityFile";
import { generateSigningIdentity } from "@alcove/signing/signingIdentity";

import { saveConfig } from "../../../src/config";
import { saveKeyFile } from "../../../src/keyFile";
import { describeCliRun, heldResultWrite, startCli } from "../../cliProcess";
import { waitFor } from "../../support";
import type { FinishedCli, RunningCli } from "../../cliProcess";

/**
 * Two real `alcove` processes complete an exchange, and one of them gets a real
 * signal while it writes its result: to a folder that stops taking rows
 * part-way, or to a pipe whose reader stops.
 */

const RUN_BUDGET_MS = 60_000;
const CASE_TIMEOUT_MS = 120_000;
/** A stopped run exits by then, whatever its result is waiting for. */
const STOPPED_WITHIN_MS = 15_000;
/** How long a stopped run gives its result. */
const SAVE_LIMIT_MS = 3_000;
const SECRET = "A".repeat(43);
const FIELDS = ["ssn", "last_name", "first_name", "date_of_birth", "note"];
// The result is about 2 MB, past what a pipe and a stream hold between them.
const NOTE = "n".repeat(1_000);
const ROWS = Array.from({ length: 1_000 }, (_, index) => ({
  ssn: String(223_450_000 + index),
  last_name: "SMITH",
  first_name: "JOHN",
  date_of_birth: "19900115",
  note: NOTE,
}));
const INPUT_CSV =
  [FIELDS, ...ROWS.map((row) => Object.values(row))]
    .map((cells) => cells.join(","))
    .join("\n") + "\n";
const COMPLETED = "The exchange completed, but ";
const AGREE_FIRST = "Do not run it again before you agree that with your";
const LEFTOVER =
  "What this run had written of its result may still be in the output folder";

type Party = "stopped" | "partner";
type Destination = "folder" | "pipe";

let work: string;
const running: RunningCli[] = [];

beforeEach(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-stopped-result-"));
  fs.mkdirSync(path.join(work, "drop"));
});

afterEach(async () => {
  await Promise.all(running.splice(0).map((run) => run.kill()));
  fs.rmSync(work, { recursive: true, force: true });
});

const home = (party: Party): string => path.join(work, party);

async function saveRecurring(party: Party): Promise<void> {
  const { linkageTerms, metadata } = prepareForExchange(
    {},
    party,
    ROWS,
    FIELDS,
  );
  const identityFile = path.join(home(party), "signing.json");
  saveSigningIdentity(identityFile, await generateSigningIdentity(party));
  saveConfig(path.join(home(party), "alcove.yaml"), {
    connection: {
      channel: "filedrop",
      path: path.join(work, "drop"),
      options: { pollIntervalMs: 20 },
    },
    linkageTerms,
    metadata: [
      ...metadata.filter(({ name }) => name !== "note"),
      { name: "note", type: "other", role: "payload", isPayload: true },
    ],
    signing: { mode: "certificate", identityFile },
  });
  saveKeyFile(path.join(home(party), ".alcove.key"), { sharedSecret: SECRET });
}

const RECURRING = ["exchange", "in.csv"];
const quick = (party: Party): string[] => [
  pathToFileURL(path.join(work, "drop")).href,
  "in.csv",
  `--identity=${party}`,
  "--polling-frequency=20ms",
  "--save",
];

/** Start both parties, and return once the partner has finished and the other
 * is part-way through writing its result. */
async function stopPoint(
  args: (party: Party) => string[],
  destination: Destination,
  blockedCall?: "write" | "removal",
): Promise<RunningCli> {
  const fifo = path.join(work, "full");
  if (blockedCall !== undefined) execFileSync("mkfifo", [fifo]);
  const start = (party: Party): RunningCli => {
    const toFolder = party === "partner" || destination === "folder";
    const run = startCli({
      args: [
        ...args(party),
        ...(toFolder ? ["out"] : []),
        "--event-stream",
        "--peer-timeout=40s",
      ],
      cwd: home(party),
      timeoutMs: RUN_BUDGET_MS,
      // The spawned process is then the CLI itself, which the signals reach.
      eventStream: true,
      ...(party === "stopped" &&
        (toFolder
          ? {
              env: heldResultWrite(
                50_000,
                path.join(work, "release"),
                blockedCall && { call: blockedCall, fifo },
              ),
            }
          : { stopReadingStdout: true })),
    });
    running.push(run);
    return run;
  };
  const partner = start("partner");
  const stopped = start("stopped");
  const ended = await partner.finished;
  expect(ended.exitCode, describeCliRun("partner", ended)).toBe(0);
  if (destination === "pipe") await stopped.firstStdoutLine(20_000);
  else
    await waitFor(
      () =>
        filesIn("out").some(
          (name) =>
            name.includes(".csv.tmp") &&
            fs.statSync(path.join(home("stopped"), "out", name)).size > 50_000,
        ),
      { timeoutMs: 20_000, what: "the part-written result" },
    );
  return stopped;
}

/** Let the stopped run write the rest of its result. */
const letGo = (run: RunningCli, destination: Destination): void => {
  if (destination === "pipe") run.readStdoutOn();
  else fs.writeFileSync(path.join(work, "release"), "");
};

/** The stopped run's files in `folder` of its own. */
const filesIn = (folder: string): string[] => {
  const at = path.join(home("stopped"), folder);
  return fs.existsSync(at) ? fs.readdirSync(at) : [];
};

const artifacts = (folder: string): string[] =>
  filesIn(folder)
    .filter((name) => /^alcove-(record|receipt|results)-/.test(name))
    .map((name) => name.replace(/-\d{4}.*?Z/, ""))
    .sort();

const WITH_RECEIPT = [
  "alcove-receipt.json",
  "alcove-record.json",
  "alcove-record.keys.json",
];

async function endOf(run: RunningCli, code: RegExp): Promise<FinishedCli> {
  const deadline = delay(STOPPED_WITHIN_MS, undefined, { ref: false });
  const ended = await Promise.race([run.finished, deadline]);
  if (ended === undefined)
    throw new Error(`the run did not stop:\n${run.stderrSoFar()}`);
  expect(String(ended.exitCode), describeCliRun("stopped", ended)).toMatch(
    code,
  );
  return ended;
}

const inputs = (): void => {
  for (const party of ["stopped", "partner"] as const) {
    fs.mkdirSync(home(party));
    fs.writeFileSync(path.join(home(party), "in.csv"), INPUT_CSV);
  }
};

async function recurringStopPoint(
  destination: Destination,
  {
    flags = [],
    blockedCall,
  }: { flags?: string[]; blockedCall?: "write" | "removal" } = {},
): Promise<RunningCli> {
  inputs();
  await saveRecurring("stopped");
  await saveRecurring("partner");
  return stopPoint(
    (party) => [...RECURRING, ...(party === "stopped" ? flags : [])],
    destination,
    blockedCall,
  );
}

test.each([
  ["SIGINT", "folder", /^130$/],
  ["SIGTERM", "folder", /^143$/],
  ["SIGINT", "pipe", /^130$/],
  ["SIGTERM", "pipe", /^143$/],
] as const)(
  "a run stopped by %s whose result to a %s is not taken ends at the limit with its record, keys and receipt, and no rows",
  async (signal, destination, code) => {
    const run = await recurringStopPoint(destination);
    const folder = destination === "folder" ? "out" : ".";
    expect(artifacts(folder).filter((name) => !name.includes(".tmp."))).toEqual(
      WITH_RECEIPT,
    );
    const signalledAt = performance.now();
    run.signal(signal);
    const ended = await endOf(run, code);
    expect(performance.now() - signalledAt).toBeGreaterThan(
      SAVE_LIMIT_MS - 100,
    );
    expect(artifacts(folder)).toEqual(WITH_RECEIPT);
    expect(filesIn(folder).filter((name) => name.includes(".tmp."))).toEqual(
      [],
    );
    const record = filesIn(folder).find((name) =>
      /^alcove-record-[^.]+\.json$/.test(name),
    );
    expect(
      parseExchangeRecord(
        JSON.parse(
          fs.readFileSync(path.join(home("stopped"), folder, record!), "utf8"),
        ),
      ).outcome,
    ).toBe("completed");
    expect(ended.stderr.split(COMPLETED)).toHaveLength(2);
    expect(ended.stderr).toContain(AGREE_FIRST);
    expect(ended.stderr).not.toContain(LEFTOVER);
    expect(ended.stderr).not.toContain("--save");
  },
  CASE_TIMEOUT_MS,
);

test.each([
  ["SIGINT", "folder", /^130$/],
  ["SIGTERM", "folder", /^143$/],
  ["SIGINT", "pipe", /^130$/],
  ["SIGTERM", "pipe", /^143$/],
] as const)(
  "a run stopped by %s whose %s takes the rest of its result a second later saves it",
  async (signal, destination, code) => {
    const run = await recurringStopPoint(destination);
    const folder = destination === "folder" ? "out" : ".";
    run.signal(signal);
    await delay(1_000);
    letGo(run, destination);
    const ended = await endOf(run, code);
    expect(artifacts(folder)).toEqual(
      destination === "folder"
        ? [...WITH_RECEIPT, "alcove-results.csv"]
        : WITH_RECEIPT,
    );
    const result = filesIn(folder).find((name) => name.endsWith(".csv"));
    const rows =
      destination === "folder"
        ? fs.readFileSync(path.join(home("stopped"), folder, result!), "utf8")
        : ended.stdout;
    expect(rows.trimEnd().split("\n")).toHaveLength(ROWS.length + 1);
    expect(ended.stderr).not.toContain(COMPLETED);
    const events = ended.fd3!.trim().split("\n");
    expect(JSON.parse(events.at(-1)!)).toMatchObject({ type: "result" });
  },
  CASE_TIMEOUT_MS,
);

test(
  "a second signal at once leaves the same",
  async () => {
    const run = await recurringStopPoint("folder");
    run.signal("SIGINT");
    run.signal("SIGTERM");
    await endOf(run, /^(130|143)$/);
    expect(artifacts("out")).toEqual(WITH_RECEIPT);
    expect(filesIn("out")).toHaveLength(WITH_RECEIPT.length);
  },
  CASE_TIMEOUT_MS,
);

test.each(["folder", "pipe"] as const)(
  "a second signal as a stopped run waits for its result ends it at once (result to a %s)",
  async (destination) => {
    const run = await recurringStopPoint(destination);
    run.signal("SIGINT");
    await delay(1_000);
    const secondAt = performance.now();
    run.signal("SIGTERM");
    const ended = await endOf(run, /^143$/);
    expect(performance.now() - secondAt).toBeLessThan(SAVE_LIMIT_MS - 1_500);
    expect(filesIn(destination === "folder" ? "out" : ".")).not.toContainEqual(
      expect.stringContaining(".tmp."),
    );
    expect(ended.stderr.split(COMPLETED)).toHaveLength(2);
  },
  CASE_TIMEOUT_MS,
);

// The rows wait in a system call, as on a network folder that stops answering.
// `process.exit` would wait for that call.
describe.skipIf(process.platform === "win32")(
  "with a call to the output folder that never returns",
  { timeout: CASE_TIMEOUT_MS },
  () => {
    test.each([
      ["SIGINT", /^130$/],
      ["SIGTERM", /^143$/],
    ] as const)(
      "a run stopped by %s ends at the limit, with no rows left",
      async (signal, code) => {
        const run = await recurringStopPoint("folder", {
          blockedCall: "write",
        });
        const signalledAt = performance.now();
        run.signal(signal);
        const ended = await endOf(run, code);
        const tookMs = performance.now() - signalledAt;
        expect(tookMs).toBeGreaterThan(SAVE_LIMIT_MS - 100);
        expect(tookMs).toBeLessThan(SAVE_LIMIT_MS + 1_500);
        expect(filesIn("out")).toHaveLength(WITH_RECEIPT.length);
        expect(ended.stderr.split(COMPLETED)).toHaveLength(2);
        expect(ended.stderr).not.toContain(LEFTOVER);
      },
    );

    test.each([
      ["SIGINT", /^130$/],
      ["SIGTERM", /^143$/],
    ] as const)(
      "a second signal, %s, a second after the first ends it at once",
      async (signal, code) => {
        const run = await recurringStopPoint("folder", {
          blockedCall: "write",
        });
        run.signal("SIGINT");
        await delay(1_000);
        const secondAt = performance.now();
        run.signal(signal);
        const ended = await endOf(run, code);
        expect(performance.now() - secondAt).toBeLessThan(1_500);
        expect(filesIn("out")).toHaveLength(WITH_RECEIPT.length);
        expect(ended.stderr.split(COMPLETED)).toHaveLength(2);
      },
    );

    test("a removal of the temp file that never returns holds the end for a second, the rows let go in it are not saved, and the run names the file", async () => {
      const run = await recurringStopPoint("folder", {
        blockedCall: "removal",
      });
      run.signal("SIGINT");
      await waitFor(() => run.stderrSoFar().includes(COMPLETED), {
        timeoutMs: SAVE_LIMIT_MS + 5_000,
        what: "the message that the result was not saved",
      });
      const saidAt = performance.now();
      letGo(run, "folder");
      const ended = await endOf(run, /^130$/);
      const tookMs = performance.now() - saidAt;
      expect(tookMs).toBeGreaterThan(500);
      expect(tookMs).toBeLessThan(2_500);
      expect(filesIn("out").filter((name) => name.endsWith(".csv"))).toEqual(
        [],
      );
      const left = filesIn("out").filter((name) => name.includes(".tmp."));
      expect(left).toHaveLength(1);
      const file = path.join(fs.realpathSync(home("stopped")), "out", left[0]);
      expect(ended.stderr).toContain(
        `${LEFTOVER} and can hold matched rows: ${file}. Delete it.`,
      );
      expect(ended.stderr.split(LEFTOVER)).toHaveLength(2);
    });
  },
);

test(
  "a stopped run that writes no record leaves its receipt and no rows",
  async () => {
    const run = await recurringStopPoint("folder", {
      flags: ["--no-record"],
    });
    run.signal("SIGINT");
    await endOf(run, /^130$/);
    expect(filesIn("out")).toHaveLength(1);
    expect(artifacts("out")).toEqual(["alcove-receipt.json"]);
  },
  CASE_TIMEOUT_MS,
);

test.each(["folder", "pipe"] as const)(
  "a stopped quick exchange with --save says that it saved no configuration or key (result to a %s)",
  async (destination) => {
    inputs();
    const run = await stopPoint(quick, destination);
    run.signal("SIGINT");
    const ended = await endOf(run, /^130$/);
    expect(ended.stderr.split(COMPLETED)).toHaveLength(2);
    expect(ended.stderr).toContain(AGREE_FIRST);
    expect(ended.stderr).toContain("your partner may have saved theirs");
    for (const name of ["alcove.yaml", ".alcove.key"]) {
      expect(fs.existsSync(path.join(home("stopped"), name))).toBe(false);
      expect(fs.existsSync(path.join(home("partner"), name))).toBe(true);
    }
  },
  CASE_TIMEOUT_MS,
);

test.each([true, false])(
  "a stopped quick exchange with --save whose result is saved saves its configuration and key too (they can be written: %s)",
  async (writable) => {
    inputs();
    const run = await stopPoint(quick, "folder");
    const config = path.join(home("stopped"), "alcove.yaml");
    if (!writable) fs.writeFileSync(config, "mine");
    run.signal("SIGINT");
    await delay(1_000);
    letGo(run, "folder");
    const ended = await endOf(run, /^130$/);
    expect(artifacts("out")).toContain("alcove-results.csv");
    expect(ended.stderr).not.toContain(COMPLETED);
    expect(fs.existsSync(path.join(home("stopped"), ".alcove.key"))).toBe(
      writable,
    );
    expect(fs.readFileSync(config, "utf8") === "mine").toBe(!writable);
    expect(
      ended.stderr.split("the exchange completed and its results are written")
        .length - 1,
    ).toBe(writable ? 0 : 1);
  },
  CASE_TIMEOUT_MS,
);

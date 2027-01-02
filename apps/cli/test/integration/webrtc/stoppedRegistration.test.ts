import { execFileSync } from "node:child_process";
import fs from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { afterEach, beforeEach, expect, test } from "vitest";

import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { prepareForExchange } from "@alcove/exchange/exchange";
import { deriveRelayKey } from "@alcove/relay/relayCredential";
import {
  loopbackTlsCert,
  requireLoopbackTlsCert,
} from "@alcove/testkit/loopbackTlsCert";
import {
  ALLOW_MISSING_PREREQUISITES_ENV,
  prerequisitesAreRequired,
} from "@alcove/testkit/prerequisiteGate";
import { REFUSED_LOOPBACK_PORT } from "@alcove/testkit/refusedPort";

import { saveConfig } from "../../../src/config";
import { loadKeyFile, saveKeyFile } from "../../../src/keyFile";
import { describeCliRun, heldResultWrite, startCli } from "../../cliProcess";
import { startBrokerProcess } from "../../signaling/brokerProcess";
import { waitFor } from "../../support";

import type { AddressInfo } from "node:net";
import type { ServerResponse } from "node:http";
import type { KeyFile } from "../../../src/keyFile";
import type { FinishedCli, RunningCli } from "../../cliProcess";

/**
 * A run stopped after its exchange completed gives the registration of its
 * rotated relay key what is left of its time (docs/spec/EXCHANGE_RECORD.md, A
 * run that is stopped): two real `alcove` processes over a direct connection,
 * and a registrar that answers when the test says so.
 */

if (loopbackTlsCert === null && prerequisitesAreRequired(process.env))
  throw new Error(
    "no loopback TLS certificate could be minted here, which the " +
      "registrar's `https://` address needs. Install `openssl`, or set " +
      `${ALLOW_MISSING_PREREQUISITES_ENV}=1 to skip these cases.`,
  );

const RUN_BUDGET_MS = 60_000;
const CASE_TIMEOUT_MS = 120_000;
const LIMIT_MS = 3_000;
/** What a loaded machine adds to the time a stopped run takes. */
const SLACK_MS = 2_500;
const FIELDS = ["ssn", "last_name", "first_name", "date_of_birth", "note"];
const ROWS = [
  {
    ssn: "223456789",
    last_name: "SMITH",
    first_name: "JOHN",
    date_of_birth: "19900115",
    note: "seen twice",
  },
];
const INPUT_CSV = `${FIELDS.join(",")}\n${Object.values(ROWS[0]).join(",")}\n`;
const NOT_REGISTERED = "did not register the relay key";

type Party = "inviter" | "acceptor";

let work: string;
let broker: Awaited<ReturnType<typeof startBrokerProcess>>;
let registrar: https.Server;
/** Each registration the registrar was sent, not answered until the test does. */
let requests: { body: string; response: ServerResponse }[];
const running: RunningCli[] = [];

beforeEach(async () => {
  if (loopbackTlsCert === null) return;
  work = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-stopped-registration-"));
  requests = [];
  registrar = https.createServer(requireLoopbackTlsCert(), (req, response) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => (body += chunk));
    req.on("end", () => requests.push({ body, response }));
  });
  await new Promise<void>((resolve) =>
    registrar.listen(0, "127.0.0.1", resolve),
  );
  broker = await startBrokerProcess();
}, 60_000);

afterEach(async () => {
  if (loopbackTlsCert === null) return;
  await Promise.all(running.splice(0).map((run) => run.kill()));
  await broker.stop();
  registrar.closeAllConnections();
  await new Promise((resolve) => registrar.close(resolve));
  fs.rmSync(work, { recursive: true, force: true });
}, 60_000);

/** Start one party; the inviter is the one that registers its relay key. */
function start(
  party: Party,
  secret: string,
  env: Record<string, string> = {},
  registrarHost = "127.0.0.1",
): RunningCli {
  const cwd = path.join(work, party);
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd, "in.csv"), INPUT_CSV);
  const ca = path.join(cwd, "ca.pem");
  fs.writeFileSync(ca, requireLoopbackTlsCert().cert);
  const { linkageTerms, metadata } = prepareForExchange(
    {},
    party,
    ROWS,
    FIELDS,
  );
  const { port } = registrar.address() as AddressInfo;
  saveConfig(path.join(cwd, "alcove.yaml"), {
    connection: {
      channel: "webrtc",
      server: {
        host: "127.0.0.1",
        port: broker.port,
        path: "/api",
        secure: false,
      },
      role: party,
      stun: [`stun:127.0.0.1:${REFUSED_LOOPBACK_PORT}`],
      ...(party === "inviter" && {
        turn: [{ url: `turn:127.0.0.1:${REFUSED_LOOPBACK_PORT}` }],
        relayRegistrar: {
          url: `https://${registrarHost}:${port}`,
          exchangeId: "exchange-1",
        },
      }),
    },
    linkageTerms,
    metadata: [
      ...metadata,
      { name: "note", type: "other", role: "payload", isPayload: true },
    ],
  });
  saveKeyFile(path.join(cwd, ".alcove.key"), { sharedSecret: secret });
  const run = startCli({
    args: ["exchange", "in.csv", "out", "--event-stream"],
    cwd,
    env: { NODE_EXTRA_CA_CERTS: ca, ...env },
    timeoutMs: RUN_BUDGET_MS,
    // The spawned process is then the CLI itself, which the signal reaches.
    eventStream: true,
  });
  running.push(run);
  return run;
}

function startBoth(
  env?: Record<string, string>,
  registrarHost?: string,
): RunningCli {
  const secret = generateSharedSecret();
  start("acceptor", secret);
  return start("inviter", secret, env, registrarHost);
}

const registrationSent = (): Promise<void> =>
  waitFor(() => requests.length === 1, {
    timeoutMs: RUN_BUDGET_MS,
    what: "a registration",
  });

/** Resolve once the run holds its result's temp file open. */
async function resultOpened(): Promise<void> {
  const out = path.join(work, "inviter", "out");
  await waitFor(
    () =>
      fs.existsSync(out) &&
      fs.readdirSync(out).some((name) => name.includes(".csv.tmp")),
    { timeoutMs: RUN_BUDGET_MS, what: "the opened result file" },
  );
  await delay(200);
}

function confirmRegistration(): void {
  requests[0].response
    .writeHead(200, { "Content-Type": "application/json" })
    .end(
      JSON.stringify({
        message: "exchange-1 registered",
        maxAgeDays: null,
        lapsesAt: null,
      }),
    );
}

const keyFile = (): KeyFile | undefined =>
  loadKeyFile(path.join(work, "inviter", ".alcove.key"));

const results = (): string[] => {
  const out = path.join(work, "inviter", "out");
  return fs.existsSync(out)
    ? fs
        .readdirSync(out)
        .filter((name) => /^alcove-results-.*\.csv$/.test(name))
    : [];
};

const eventsOf = (ended: FinishedCli): { type: string; source?: string }[] =>
  (ended.fd3 ?? "")
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as { type: string; source?: string });

/** The result and the relay key are both in place, and the run said so. */
async function expectCompleted(ended: FinishedCli): Promise<void> {
  const said = describeCliRun("inviter", ended);
  const events = eventsOf(ended);
  expect(events.at(-1)?.type, said).toBe("result");
  expect(events.map(({ source }) => source)).not.toContain("persistenceLoss");
  expect(ended.stderr).not.toContain(NOT_REGISTERED);
  expect(results(), said).toHaveLength(1);
  expect(requests).toHaveLength(1);
  const stored = keyFile();
  expect(stored?.relayRegistrationPendingSince, said).toBeUndefined();
  expect(JSON.parse(requests[0].body)).toMatchObject({
    key: await deriveRelayKey(stored!.sharedSecret),
  });
}

test.skipIf(loopbackTlsCert === null).each([
  ["SIGINT", 130],
  ["SIGTERM", 143],
] as const)(
  "a registration answered 1 s after %s completes",
  async (signal, exitCode) => {
    const run = startBoth();
    await registrationSent();
    run.signal(signal);
    const signalledAt = performance.now();
    await delay(1_000);
    confirmRegistration();
    const ended = await run.finished;
    const took = performance.now() - signalledAt;
    expect(ended.exitCode, describeCliRun("inviter", ended)).toBe(exitCode);
    await expectCompleted(ended);
    expect(took).toBeLessThan(LIMIT_MS);
  },
  CASE_TIMEOUT_MS,
);

test.skipIf(loopbackTlsCert === null)(
  "a registration never answered is given up at the limit, with a warning and the result event last",
  async () => {
    const run = startBoth();
    await registrationSent();
    run.signal("SIGINT");
    const signalledAt = performance.now();
    const ended = await run.finished;
    const took = performance.now() - signalledAt;
    const said = describeCliRun("inviter", ended);
    expect(ended.exitCode, said).toBe(130);
    expect(took).toBeGreaterThan(LIMIT_MS - 100);
    expect(took).toBeLessThan(LIMIT_MS + SLACK_MS);
    const events = eventsOf(ended);
    expect(events.at(-1)?.type, said).toBe("result");
    expect(
      events.filter(({ source }) => source === "persistenceLoss"),
    ).toHaveLength(1);
    expect(ended.stderr).toContain(NOT_REGISTERED);
    expect(ended.stderr).toContain(
      "The next run retries the registration before it dials",
    );
    expect(ended.stderr).toContain("exchange complete: 1 record matched");
    expect(ended.stderr).not.toContain("its result was not saved");
    expect(results(), said).toHaveLength(1);
    expect(keyFile()?.relayRegistrationPendingSince).toBeDefined();
  },
  CASE_TIMEOUT_MS,
);

test.skipIf(loopbackTlsCert === null)(
  "a registration inside a name lookup that never returns is given up at the limit",
  async () => {
    const fifo = path.join(work, "full");
    execFileSync("mkfifo", [fifo]);
    const run = startBoth(
      heldResultWrite(Infinity, "", { call: "lookup", fifo }),
      "localhost",
    );
    await waitFor(() => results().length === 1, {
      timeoutMs: RUN_BUDGET_MS,
      what: "the result",
    });
    await delay(500);
    run.signal("SIGINT");
    const signalledAt = performance.now();
    const ended = await run.finished;
    const took = performance.now() - signalledAt;
    const said = describeCliRun("inviter", ended);
    expect(ended.exitCode, said).toBe(130);
    expect(took).toBeGreaterThan(LIMIT_MS - 100);
    expect(took).toBeLessThan(LIMIT_MS + SLACK_MS);
    expect(eventsOf(ended).at(-1)?.type, said).toBe("result");
    expect(ended.stderr).toContain(NOT_REGISTERED);
    expect(requests).toHaveLength(0);
  },
  CASE_TIMEOUT_MS,
);

test.skipIf(loopbackTlsCert === null)(
  "a second signal gives the registration up at once",
  async () => {
    const run = startBoth();
    await registrationSent();
    run.signal("SIGINT");
    await delay(500);
    run.signal("SIGTERM");
    const signalledAt = performance.now();
    const ended = await run.finished;
    expect(performance.now() - signalledAt).toBeLessThan(1_500);
    expect(ended.exitCode, describeCliRun("inviter", ended)).toBe(143);
    expect(results()).toHaveLength(1);
    expect(keyFile()?.relayRegistrationPendingSince).toBeDefined();
  },
  CASE_TIMEOUT_MS,
);

test.skipIf(loopbackTlsCert === null)(
  "a run whose result is not saved by the limit says so then, and registers nothing",
  async () => {
    const run = startBoth(heldResultWrite(0, path.join(work, "release")));
    await resultOpened();
    run.signal("SIGINT");
    const signalledAt = performance.now();
    const ended = await run.finished;
    expect(performance.now() - signalledAt).toBeLessThan(LIMIT_MS + SLACK_MS);
    expect(ended.exitCode, describeCliRun("inviter", ended)).toBe(130);
    expect(ended.stderr).toContain("its result was not saved");
    expect(ended.stderr).not.toContain(NOT_REGISTERED);
    expect(results()).toHaveLength(0);
    expect(requests).toHaveLength(0);
    expect(keyFile()?.relayRegistrationPendingSince).toBeDefined();
  },
  CASE_TIMEOUT_MS,
);

test.skipIf(loopbackTlsCert === null)(
  "a run stopped as it writes its result saves it, then registers its relay key",
  async () => {
    const release = path.join(work, "release");
    const run = startBoth(heldResultWrite(0, release));
    await resultOpened();
    expect(results()).toHaveLength(0);
    run.signal("SIGINT");
    await delay(500);
    expect(requests).toHaveLength(0);
    fs.writeFileSync(release, "");
    await registrationSent();
    await delay(1_000);
    confirmRegistration();
    const ended = await run.finished;
    expect(ended.exitCode, describeCliRun("inviter", ended)).toBe(130);
    await expectCompleted(ended);
  },
  CASE_TIMEOUT_MS,
);

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test } from "vitest";

import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { prepareForExchange } from "@alcove/exchange/exchange";
import {
  deriveRelayExchangeId,
  deriveRelayKey,
} from "@alcove/relay/relayCredential";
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
import { saveKeyFile } from "../../../src/keyFile";
import { describeCliRun, startCli } from "../../cliProcess";
import { startTlsBrokerFront } from "../../signaling/tlsBrokerFront";
import { startWebSocketRelayProcess } from "../../signaling/websocketRelayProcess";
import { waitFor } from "../../support";

import type { RunningCli } from "../../cliProcess";
import type { TlsBrokerFront } from "../../signaling/tlsBrokerFront";
import type { WebSocketRelayProcess } from "../../signaling/websocketRelayProcess";

/**
 * The record of a run a person stops while its payload, larger than the send
 * window, is partly handed over (docs/spec/EXCHANGE_RECORD.md, When a record is
 * owed): two real `alcove` processes over the repository's real WebSocket
 * relay, which the sender's uploads no longer reach.
 */

if (loopbackTlsCert === null && prerequisitesAreRequired(process.env))
  throw new Error(
    "no loopback TLS certificate could be minted here, which the relay's " +
      "`wss://` address needs. Install `openssl`, or set " +
      `${ALLOW_MISSING_PREREQUISITES_ENV}=1 to skip these cases.`,
  );

const RUN_BUDGET_MS = 100_000;
const CASE_TIMEOUT_MS = 120_000;
const FIELDS = ["ssn", "last_name", "first_name", "date_of_birth", "note"];
// Far past the send window and the buffers of the sockets on the way.
const ROWS = Array.from({ length: 48 }, (_, index) => ({
  ssn: `2234567${String(index + 10)}`,
  last_name: "SMITH",
  first_name: "JOHN",
  date_of_birth: "19900115",
  note: "x".repeat(500_000),
}));
const INPUT_CSV = [FIELDS, ...ROWS.map((row) => Object.values(row))]
  .map((cells) => `${cells.join(",")}\n`)
  .join("");

type Party = "inviter" | "acceptor";

let work: string;
let relay: WebSocketRelayProcess;
let fronts: Record<Party, TlsBrokerFront>;
let secret: string;
const running: RunningCli[] = [];

beforeEach(async () => {
  if (loopbackTlsCert === null) return;
  work = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-cut-relay-"));
  fs.writeFileSync(path.join(work, "ca.pem"), loopbackTlsCert.cert);
  secret = generateSharedSecret();
  relay = await startWebSocketRelayProcess({
    [await deriveRelayExchangeId(secret)]: await deriveRelayKey(secret),
  });
  const port = Number(new URL(relay.socketUrl).port);
  const front = () => startTlsBrokerFront(requireLoopbackTlsCert(), port);
  fronts = { inviter: await front(), acceptor: await front() };
}, 60_000);

afterEach(async () => {
  if (loopbackTlsCert === null) return;
  await Promise.all(running.splice(0).map((run) => run.kill()));
  await Promise.all(Object.values(fronts).map((front) => front.stop()));
  await relay.stop();
  fs.rmSync(work, { recursive: true, force: true });
}, 60_000);

function start(party: Party): RunningCli {
  const cwd = path.join(work, party);
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd, "in.csv"), INPUT_CSV);
  const { linkageTerms, metadata } = prepareForExchange(
    {},
    party,
    ROWS,
    FIELDS,
  );
  saveConfig(path.join(cwd, "alcove.yaml"), {
    connection: {
      channel: "webrtc",
      // No coordination server, so the two meet at the relay alone.
      server: { host: "127.0.0.1", port: REFUSED_LOOPBACK_PORT },
      role: party,
      stun: [`stun:127.0.0.1:${REFUSED_LOOPBACK_PORT}`],
      websocketRelay: `wss://127.0.0.1:${fronts[party].port}/relay`,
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
    env: { NODE_EXTRA_CA_CERTS: path.join(work, "ca.pem") },
    timeoutMs: RUN_BUDGET_MS,
    // The spawned process is then the CLI itself, which the signal reaches.
    eventStream: true,
  });
  running.push(run);
  return run;
}

test.skipIf(loopbackTlsCert === null).each([
  ["SIGINT", 130],
  ["SIGTERM", 143],
] as const)(
  "a run stopped with %s once some of its payload was handed over leaves a record",
  async (signal, exitCode) => {
    // More than all that comes before the payload, and far less than it.
    for (const front of Object.values(fronts))
      front.holdUploadsAfter(4 * 1024 * 1024);
    const runs = { inviter: start("inviter"), acceptor: start("acceptor") };
    const saidBy = (party: Party, line: string): boolean =>
      runs[party].stderrSoFar().includes(line);
    const held = (party: Party): boolean => fronts[party].holdsUploads();
    await waitFor(() => held("inviter") || held("acceptor"), {
      timeoutMs: RUN_BUDGET_MS,
      what: "a payload partly handed over",
    });
    const sender: Party = held("inviter") ? "inviter" : "acceptor";
    expect(saidBy(sender, "about to send data to the partner")).toBe(true);
    expect(saidBy(sender, "exchange record")).toBe(false);
    runs[sender].signal(signal);
    await waitFor(() => saidBy(sender, "exchange record"), {
      timeoutMs: 20_000,
      what: "the stopped run's line about its record",
    });
    // The first signal leaves the run closing its connection; a second ends it.
    runs[sender].signal(signal);
    const ended = await runs[sender].finished;
    const said = describeCliRun(sender, ended);
    expect(ended.exitCode, said).toBe(exitCode);
    expect(ended.stderr, said).toContain("exchange record written for the run");
    expect(ended.stderr, said).not.toContain("no exchange record is needed");
    expect(
      fs
        .readdirSync(path.join(work, sender, "out"))
        .filter((name) => /^alcove-record-[^.]+\.json$/.test(name)),
    ).toHaveLength(1);
  },
  CASE_TIMEOUT_MS,
);

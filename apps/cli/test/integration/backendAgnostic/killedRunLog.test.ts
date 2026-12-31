import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { prepareForExchange } from "@alcove/exchange/exchange";
import { PeerAbortError } from "@alcove/errors/errors";
import type * as PayloadExchange from "@alcove/exchange/payloadExchange";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";

import { saveConfig } from "../../../src/config";
import { loadKeyFile, saveKeyFile } from "../../../src/keyFile";
import { fileKeyStore } from "../../../src/keyStore";
import { runProtocol } from "../../../src/protocol";
import { unfinishedRunNotice } from "../../../src/unfinishedRun";
import { describeCliRun, startCli } from "../../cliProcess";
import type { FinishedCli } from "../../cliProcess";

// A real `alcove` process is killed with SIGKILL once its partner, run here,
// has read the first part of its payload, so the payload was handed to the
// transport and the process had no way to write anything after it.

const partner = vi.hoisted(() => ({
  handshakeRole: undefined as string | undefined,
  onPayloadPartRead: undefined as (() => Promise<void>) | undefined,
}));

vi.mock("@alcove/exchange/payloadExchange", async (importOriginal) => {
  const actual = await importOriginal<typeof PayloadExchange>();
  const exchangePayloads: typeof actual.exchangePayloads = (
    conn,
    handshakeRole,
    ...rest
  ) => {
    partner.handshakeRole = handshakeRole;
    return actual.exchangePayloads(
      new Proxy(conn, {
        get(target, property) {
          if (property !== "receive") {
            const value: unknown = Reflect.get(target, property, target);
            return typeof value === "function"
              ? (value.bind(target) as unknown)
              : value;
          }
          return async (timeoutMs?: number) => {
            const frame = await target.receive(timeoutMs);
            await partner.onPayloadPartRead?.();
            return frame;
          };
        },
      }),
      handshakeRole,
      ...rest,
    );
  };
  return { ...actual, exchangePayloads };
});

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
const INPUT_CSV = `${FIELDS.join(",")}\n${Object.values(ROWS[0]).join(",")}\n`;

let work: string;
let dropDir: string;
let input: string;
let out: string;
let config: string;
let childKey: string;
let partnerKey: string;
let log: string;

beforeEach(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-killed-run-"));
  dropDir = path.join(work, "drop");
  fs.mkdirSync(dropDir);
  input = path.join(work, "input.csv");
  fs.writeFileSync(input, INPUT_CSV);
  out = path.join(work, "out");
  config = path.join(work, "alcove.yaml");
  childKey = path.join(work, "child.key");
  partnerKey = path.join(work, "partner.key");
  log = path.join(work, "exchange.log");
  const prepared = prepareForExchange({}, "Child", ROWS, FIELDS);
  const spec: ExchangeSpec = {
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: { pollIntervalMs: 5 },
    },
    linkageTerms: prepared.linkageTerms,
    metadata: prepared.metadata,
  };
  saveConfig(config, spec);
  saveKeyFile(childKey, { sharedSecret: INITIAL_SECRET });
  saveKeyFile(partnerKey, { sharedSecret: INITIAL_SECRET });
});

afterEach(() => {
  partner.onPayloadPartRead = undefined;
  partner.handshakeRole = undefined;
  fs.rmSync(work, { recursive: true, force: true });
});

const RECURRING = (keyFile = childKey): string[] => [
  "exchange",
  input,
  out,
  `--config-file=${config}`,
  `--key-file=${keyFile}`,
];

const ONE_OFF = (folder = dropDir): string[] => [
  pathToFileURL(folder).href,
  input,
  out,
  "--identity=Child",
  "--polling-frequency=100ms",
];

/** Run `args` as a process, with a partner here, until the kill. */
async function killAfterPayloadHandOff(
  args: string[],
  authenticated: boolean,
): Promise<FinishedCli> {
  // The event stream makes the spawned process the CLI itself, not a wrapper
  // that a SIGKILL would end while the CLI went on.
  const child = startCli({
    args: [...args, "--event-stream", "--peer-timeout=30s"],
    cwd: work,
    timeoutMs: RUN_BUDGET_MS,
    eventStream: true,
  });
  let killed = false;
  partner.onPayloadPartRead = async () => {
    killed = true;
    await child.kill();
    // The one failure this party does not tell the killed process of.
    throw new PeerAbortError();
  };
  await expect(
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: {
          pollIntervalMs: 5,
          peerTimeoutMs: 30_000,
          inactivityTimeoutMs: 30_000,
        },
      },
      auth: authenticated
        ? {
            sharedSecret: loadKeyFile(partnerKey)!.sharedSecret,
            keyStore: fileKeyStore(partnerKey),
          }
        : null,
      ...(!authenticated && { saveIntent: false }),
      prepared: prepareForExchange({}, "Partner", ROWS, FIELDS),
      output: path.join(work, "partner-out"),
      verbosity: -1,
      loggerName: "killed-run-partner",
    }),
  ).rejects.toThrow();
  const run = await child.finished;
  expect(killed, describeCliRun("child", run)).toBe(true);
  // The process sends first, so it was waiting for this party's payload and
  // could not finish before the kill.
  expect(partner.handshakeRole).toBe("responder");
  expect(run.signal, describeCliRun("child", run)).toBe("SIGKILL");
  return run;
}

/**
 * The `unfinishedRun` warnings of a run of `args` that meets no partner; they
 * come before it looks for one.
 */
async function nextRunWarnings(args: string[]): Promise<string[]> {
  for (const name of fs.readdirSync(dropDir))
    fs.rmSync(path.join(dropDir, name), { recursive: true, force: true });
  const run = await startCli({
    args: [...args, "--event-stream", "--peer-timeout=1s"],
    cwd: work,
    timeoutMs: RUN_BUDGET_MS,
    eventStream: true,
  }).finished;
  expect(run.exitCode, describeCliRun("next run", run)).toBe(69);
  return (run.fd3 ?? "")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as { source?: string; message: string })
    .filter(({ source }) => source === "unfinishedRun")
    .map(({ message }) => message);
}

test.each([
  ["a recurring run", RECURRING, true, () => path.join(work, "other.key")],
  ["a quick exchange", ONE_OFF, false, () => path.join(work, "other-drop")],
] as const)(
  "%s killed after its payload is sent is reported by the next run with the same log, and by no other",
  async (_case, argsFor, authenticated, otherExchange) => {
    const withLog = (args: string[]) => [
      ...args,
      `--log-file=${log}`,
      "--log-level=error",
    ];
    await killAfterPayloadHandOff(withLog(argsFor()), authenticated);
    expect(fs.readdirSync(out)).toEqual([]);
    expect(
      fs.readdirSync(work).filter((name) => name.includes("unfinished")),
    ).toEqual([]);
    const at = /about to send data to the partner at (\S+) \(exchange /.exec(
      fs.readFileSync(log, "utf8"),
    )?.[1];
    expect(at).toBeDefined();

    expect(await nextRunWarnings(argsFor())).toEqual([]);

    if (authenticated)
      saveKeyFile(otherExchange(), { sharedSecret: INITIAL_SECRET });
    else fs.mkdirSync(otherExchange());
    expect(await nextRunWarnings(withLog(argsFor(otherExchange())))).toEqual(
      [],
    );

    expect(await nextRunWarnings(withLog(argsFor()))).toEqual([
      unfinishedRunNotice(at),
    ]);

    fs.renameSync(log, `${log}.1`);
    expect(await nextRunWarnings(withLog(argsFor()))).toEqual([]);
  },
  120_000,
);

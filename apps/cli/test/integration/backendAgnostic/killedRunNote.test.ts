import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { prepareForExchange } from "@alcove/core/exchange";
import { PeerAbortError } from "@alcove/errors/errors";
import { pathForSystem } from "@alcove/party-files/realPath";
import type * as PayloadExchange from "@alcove/core/payloadExchange";
import type { ExchangeSpec } from "@alcove/core/config/exchangeSpec";

import { configurationProblems } from "../../../src/commands/check";
import { saveConfig } from "../../../src/config";
import { loadKeyFile, saveKeyFile } from "../../../src/keyFile";
import { fileKeyStore } from "../../../src/keyStore";
import { runProtocol } from "../../../src/protocol";
import {
  readUnfinishedRunNote,
  unfinishedRunNoteBesideKeyFile,
  unfinishedRunNoteText,
} from "../../../src/unfinishedRunNote";
import { describeCliRun, startCli } from "../../cliProcess";
import type { FinishedCli } from "../../cliProcess";

// A real `alcove` process is killed with SIGKILL once its partner, run here,
// has read the first part of its payload, so the payload was handed to the
// transport and the process had no way to write anything after it.

const partner = vi.hoisted(() => ({
  handshakeRole: undefined as string | undefined,
  onPayloadPartRead: undefined as (() => Promise<void>) | undefined,
}));

vi.mock("@alcove/core/payloadExchange", async (importOriginal) => {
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
    ssn: "123456789",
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

const RECURRING = (): string[] => [
  "exchange",
  input,
  out,
  `--config-file=${config}`,
  `--key-file=${childKey}`,
];

const ONE_OFF = (): string[] => [
  pathToFileURL(dropDir).href,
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
    throw new PeerAbortError("the killed run's partner stops here");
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

/** When the note at `notePath` says its run started, its text checked whole. */
function savedNote(notePath: string): string {
  const { startedAt } = readUnfinishedRunNote(notePath) ?? {};
  expect(startedAt).toBeDefined();
  const text = fs.readFileSync(notePath, "utf8");
  expect(text).toBe(unfinishedRunNoteText(startedAt!, "Partner"));
  return startedAt!;
}

test("a recurring run killed after its payload is sent leaves its note, which alcove check reports", async () => {
  await killAfterPayloadHandOff(RECURRING(), true);
  const notePath = unfinishedRunNoteBesideKeyFile(childKey);
  const startedAt = savedNote(notePath);
  expect(fs.readdirSync(out)).toEqual([]);

  const { problems, unfinishedRun } = await configurationProblems(config, {
    keyFile: childKey,
  });
  expect(problems).toEqual([]);
  expect(unfinishedRun).toEqual({
    path: pathForSystem(notePath),
    startedAt,
  });
}, 90_000);

test("a quick exchange killed after its payload is sent leaves its note in the output folder", async () => {
  await killAfterPayloadHandOff(ONE_OFF(), false);
  const left = fs.readdirSync(out);
  expect(left).toEqual([
    expect.stringMatching(/^alcove-unfinished-run-[0-9a-f]{12}\.txt$/),
  ]);
  savedNote(path.join(out, left[0]));
}, 90_000);

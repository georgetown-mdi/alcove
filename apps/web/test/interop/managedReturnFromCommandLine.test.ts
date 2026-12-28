import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { stringify as stringifyYaml } from "yaml";

import { parseSensitiveYaml } from "@alcove/document-schema/sensitiveFile";

import {
  ManagedImportStoredCopyError,
  importManagedCommandLinePair,
} from "@psi/managed/managedExchangeImport";
import { composeManagedCronExport } from "@psi/managed/managedCronExport";
import { listManagedExchanges } from "@psi/managed/managedExchangeStore";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";

import {
  expectCliSucceeded,
  fillInConnection,
  fillInFileDropConnection,
  invitationFrom,
  startCli,
} from "@alcove/testkit/cliParty";

import { createFakeIndexedDb } from "../utils/fakeIndexedDb";

import type { CliRun } from "@alcove/testkit/cliParty";

/**
 * A saved exchange exported to the command line, run there once by the command
 * the export gives, and imported back: the files that run left are recognized
 * as an exchange this browser already has, whatever columns the run recorded
 * that the partner sends.
 *
 * A record this app runs is a webrtc exchange, which needs a signaling server
 * this suite does not stand up, so the exported file's connection is replaced
 * with a shared folder's for the run and put back after it. The relay settings
 * of such a file are read by the command line's own `check` and `config show`,
 * which contact no server.
 */

const OWN_CSV =
  "ssn,first_name,last_name,date_of_birth\n" +
  "444556667,erin,park,1970-07-07\n" +
  "111223334,bob,smith,1990-01-02\n";

const PARTNER_CSV =
  "ssn,first_name,last_name,date_of_birth,program\n" +
  "111223334,bob,smith,1990-01-02,housing\n" +
  "333445556,dave,lee,1979-04-02,nutrition\n";

const WEBRTC_CONNECTION = [
  "connection:",
  "  channel: webrtc",
  "  role: inviter",
  "  server:",
  "    host: signaling.example.org",
].join("\n");

const POLL_INTERVAL_MS = 20;
const PEER_TIMEOUT_MS = 60_000;
const CLI_DEADLINE_MS = 150_000;

let root: string;
let dropDir: string;
let partnerDir: string;
/** Where the exchange is set up before the browser holds it. */
let setupDir: string;
/** The folder the exported files are saved to and run from. */
let exportDir: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "alcove-managed-return-"));
  dropDir = path.join(root, "drop");
  partnerDir = path.join(root, "partner");
  setupDir = path.join(root, "setup");
  exportDir = path.join(root, "exported");
  for (const dir of [dropDir, partnerDir, setupDir, exportDir]) mkdirSync(dir);
  writeFileSync(path.join(partnerDir, "input.csv"), PARTNER_CSV);
  writeFileSync(path.join(setupDir, "input.csv"), OWN_CSV);
  writeFileSync(path.join(exportDir, "input.csv"), OWN_CSV);
  vi.stubGlobal("indexedDB", createFakeIndexedDb().factory);
});

afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(root, { recursive: true, force: true });
});

async function cli(
  args: Array<string>,
  cwd: string,
  what: string,
): Promise<CliRun> {
  const run = await startCli({ args, cwd, timeoutMs: CLI_DEADLINE_MS });
  expectCliSucceeded(run, what);
  return run;
}

interface CliConfiguration {
  metadata: Array<{ name: string; [setting: string]: unknown }>;
  linkage_terms: { payload?: { receive?: unknown } };
}

function configurationAt(configPath: string): CliConfiguration {
  return parseSensitiveYaml(
    readFileSync(configPath, "utf8"),
    "CLI configuration",
  ) as CliConfiguration;
}

/** Have the partner's configuration send its `program` column. */
function sendProgramColumn(configPath: string): void {
  const config = configurationAt(configPath);
  config.metadata = [
    ...config.metadata.filter(({ name }) => name !== "program"),
    { name: "program", type: "other", role: "payload", is_payload: true },
  ];
  writeFileSync(configPath, stringifyYaml(config));
}

describe("a saved exchange brought back after a command-line run", () => {
  test.each([
    { sends: "no column", program: false, received: [] },
    { sends: "a column", program: true, received: [{ name: "program" }] },
  ])(
    "is recognized where the partner sends $sends",
    async ({ program, received }) => {
      const invite = await cli(
        ["invite", "--identity", "Agency A", "input.csv"],
        setupDir,
        "invite",
      );
      await cli(
        [
          "accept",
          "--identity",
          "Agency B",
          "--consent-to-terms",
          invitationFrom(invite),
          "input.csv",
        ],
        partnerDir,
        "accept",
      );
      const setupConfig = path.join(setupDir, "alcove.yaml");
      fillInConnection(setupConfig, WEBRTC_CONNECTION);
      const { record: saved } = await importManagedCommandLinePair(
        readFileSync(setupConfig, "utf8"),
        readFileSync(path.join(setupDir, ".alcove.key"), "utf8"),
      );
      expect(saved.exchangeFile.linkageTerms.payload?.receive).toBeUndefined();

      const exported = composeManagedCronExport(
        runnableManagedExchangeOrRefuse(saved),
      );
      const configPath = path.join(exportDir, exported.config.fileName);
      const keyPath = path.join(exportDir, exported.key.fileName);
      writeFileSync(configPath, exported.config.text);
      writeFileSync(keyPath, exported.key.text, { mode: 0o600 });

      const connection = {
        dropDir,
        pollIntervalMs: POLL_INTERVAL_MS,
        peerTimeoutMs: PEER_TIMEOUT_MS,
      };
      const partnerConfig = path.join(partnerDir, "alcove.yaml");
      if (program) sendProgramColumn(partnerConfig);
      fillInFileDropConnection({ configPath: partnerConfig, ...connection });
      fillInFileDropConnection({ configPath, ...connection });
      const [partnerRun, exportedRun] = await Promise.all([
        startCli({
          args: ["exchange", "input.csv", "out/"],
          cwd: partnerDir,
          timeoutMs: CLI_DEADLINE_MS,
        }),
        startCli({
          args: exported.argv.slice(1),
          cwd: exportDir,
          timeoutMs: CLI_DEADLINE_MS,
        }),
      ]);
      expectCliSucceeded(exportedRun, "exchange (exported)");
      expectCliSucceeded(partnerRun, "exchange (partner)");

      expect(
        configurationAt(configPath).linkage_terms.payload?.receive,
      ).toEqual(received);
      fillInConnection(configPath, WEBRTC_CONNECTION);
      const refusal: unknown = await importManagedCommandLinePair(
        readFileSync(configPath, "utf8"),
        readFileSync(keyPath, "utf8"),
      ).catch((error: unknown) => error);

      expect(refusal).toBeInstanceOf(ManagedImportStoredCopyError);
      expect(
        (refusal as ManagedImportStoredCopyError).copies.map(({ id }) => id),
      ).toEqual([saved.id]);
      expect(await listManagedExchanges()).toEqual([saved]);
    },
  );
});

describe("a saved exchange with its own relay settings", () => {
  const ownRelay = {
    turn: ["turns:relay.example.org:443?transport=tcp"],
    stun: ["stun:stun.example.org:3478"],
    websocket: "wss://relay.example.org/relay",
  };
  const connection = [
    WEBRTC_CONNECTION,
    "  turn:",
    `    - url: ${ownRelay.turn[0]}`,
    "  stun:",
    `    - ${ownRelay.stun[0]}`,
    `  websocket_relay: ${ownRelay.websocket}`,
    "  options:",
    "    peer_timeout_ms: 120000",
  ].join("\n");

  test("exports a file the command line reads them from, and imports it back with the same ones", async () => {
    await cli(
      ["invite", "--identity", "Agency A", "input.csv"],
      setupDir,
      "invite",
    );
    const setupConfig = path.join(setupDir, "alcove.yaml");
    fillInConnection(setupConfig, connection);
    const { record: saved } = await importManagedCommandLinePair(
      readFileSync(setupConfig, "utf8"),
      readFileSync(path.join(setupDir, ".alcove.key"), "utf8"),
    );
    expect(saved.ownRelay).toEqual(ownRelay);

    const exported = composeManagedCronExport(
      runnableManagedExchangeOrRefuse(saved),
    );
    const configPath = path.join(exportDir, exported.config.fileName);
    const keyPath = path.join(exportDir, exported.key.fileName);
    writeFileSync(configPath, exported.config.text);
    writeFileSync(keyPath, exported.key.text, { mode: 0o600 });

    await cli(
      ["check", "--key-file", exported.key.fileName],
      exportDir,
      "check",
    );
    const shown = await cli(
      ["config", "show", "--json"],
      exportDir,
      "config show",
    );
    const shownSettings = new Map(
      (
        JSON.parse(shown.output) as {
          settings: Array<{ key: string; value?: unknown }>;
        }
      ).settings.map(({ key, value }) => [key, value]),
    );
    expect(shownSettings.get("connection.turn[0].url")).toBe(ownRelay.turn[0]);
    expect(shownSettings.get("connection.stun")).toEqual(ownRelay.stun);
    expect(shownSettings.get("connection.websocket_relay")).toBe(
      ownRelay.websocket,
    );
    expect(shownSettings.get("connection.options.peer_timeout_ms")).toBe(
      120_000,
    );

    vi.stubGlobal("indexedDB", createFakeIndexedDb().factory);
    const { record: returned } = await importManagedCommandLinePair(
      readFileSync(configPath, "utf8"),
      readFileSync(keyPath, "utf8"),
    );
    expect(returned.ownRelay).toEqual(ownRelay);
    expect(returned.exchangeFile).toEqual(saved.exchangeFile);
    expect(returned.exchangeFile.connection).toMatchObject({
      options: { peerTimeoutMs: 120_000 },
    });
  });
});

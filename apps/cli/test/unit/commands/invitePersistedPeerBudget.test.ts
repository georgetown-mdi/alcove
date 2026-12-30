import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, expect, test, vi } from "vitest";
import type { Arguments } from "yargs";
import YAML from "yaml";
import {
  type ConnectionConfig,
  MAX_TIMEOUT_SECONDS,
} from "@alcove/connection-settings/connection";
import {
  decodeInvitation,
  INVITATION_LIFETIME_SECONDS,
} from "@alcove/exchange-file/invitation";

// These tests write configurations and URLs naming folders this machine does
// not have; missingFolders.test.ts drives the check itself.
vi.mock("../../../src/connection/missingFolders", () => ({
  refuseMissingFolders: vi.fn(),
  refuseMissingUrlFolders: vi.fn(),
}));

// Only runProtocol is mocked: the handshake "succeeds" through its
// configuration step and the terms exchange's receive-list fill, with no
// connection opened. Everything from argv to the file on disk is real, so the
// accept budget reaches the file only through the connection the command
// builds and the bootstrap writes, then edits in place -- asserting on just one
// write could miss a stale value left by the other.
vi.mock("../../../src/protocol", async (importActual) => ({
  ...(await importActual<typeof import("../../../src/protocol")>()),
  runProtocol: vi.fn(),
}));

vi.mock("../../../src/serverProvision", async (importActual) => ({
  ...(await importActual<typeof import("../../../src/serverProvision")>()),
  wakeServerThrough: vi.fn(async () => {}),
}));

import { handler as inviteHandler } from "../../../src/commands/invite";
import { runProtocol } from "../../../src/protocol";
import type { RunProtocolOptions } from "../../../src/protocol";
import { wakeServerThrough } from "../../../src/serverProvision";
import { captureStdio } from "../../loggingTestSupport";
import { captureProcessExit } from "../../exitCapture";

const tmpDirs: string[] = [];
afterEach(() => {
  vi.mocked(runProtocol).mockReset();
  for (const d of tmpDirs.splice(0))
    fs.rmSync(d, { recursive: true, force: true });
});

/** The options object a mocked runProtocol call received. */
function optionsArg(callArgs: unknown[]): RunProtocolOptions {
  return callArgs[0] as RunProtocolOptions;
}

/** runProtocol's onlineSetup.writeConfig, which the bootstrap always supplies. */
function writeConfigArg(callArgs: unknown[]): () => void | Promise<void> {
  const hook = optionsArg(callArgs).onlineSetup?.writeConfig;
  expect(hook).toBeTypeOf("function");
  return hook as () => void | Promise<void>;
}

/** The receive-list recorder the bootstrap supplies: it edits the config the
 *  acceptance hook wrote in place, which is where a mutation of the persisted
 *  connection would show. */
function receiveFillRecorder(
  callArgs: unknown[],
): NonNullable<RunProtocolOptions["recordPayloadReceiveFill"]> {
  const recorder = optionsArg(callArgs).recordPayloadReceiveFill;
  expect(recorder).toBeTypeOf("function");
  return recorder as NonNullable<
    RunProtocolOptions["recordPayloadReceiveFill"]
  >;
}

/** The partner's declared send set the mocked terms exchange fills from. */
const FILLED_RECEIVE_COLUMNS = ["notes"];

/**
 * Drive one online `alcove invite` to completion against the mocked exchange,
 * returning the FINAL configuration on disk (raw, as YAML.parse yields it --
 * not through the schema, which would fill in defaults the command never
 * wrote) and the connection the run itself was conducted over. Both the
 * bootstrap's write and the fill's in-place edit are driven.
 */
async function inviteOnline(
  url: string,
  extraArgv: Record<string, unknown> = {},
): Promise<{
  saved: Record<string, unknown>;
  ran: ConnectionConfig;
  options: RunProtocolOptions;
}> {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-budget-"));
  tmpDirs.push(dir);
  const input = path.join(dir, "input.csv");
  fs.writeFileSync(
    input,
    "first_name,last_name,dob,ssn\nAlice,Smith,1990-01-02,223456789\n",
  );
  const configFile = path.join(dir, "alcove.yaml");
  vi.mocked(runProtocol).mockImplementation((async (...callArgs: unknown[]) => {
    await writeConfigArg(callArgs)();
    await receiveFillRecorder(callArgs)(FILLED_RECEIVE_COLUMNS);
    return {};
  }) as never);

  const exit = captureProcessExit();
  const stdio = captureStdio();
  try {
    await inviteHandler({
      _: [],
      $0: "alcove",
      identity: "Agency A",
      args: [url, input],
      "config-file": configFile,
      "key-file": path.join(dir, ".alcove.key"),
      "log-level": "silent",
      record: false,
      ...extraArgv,
    } as unknown as Arguments);
    expect(exit).not.toHaveBeenCalled();
  } finally {
    stdio.restore();
    exit.mockRestore();
  }

  const saved = YAML.parse(fs.readFileSync(configFile, "utf8")) as Record<
    string,
    unknown
  >;
  // The filled list, which only the in-place edit could have put there: what
  // every assertion below reads is therefore the edited configuration, not
  // the acceptance hook's first draft. The input discloses no column, so the
  // send list the invitation stated is empty.
  const terms = saved["linkage_terms"] as Record<string, unknown>;
  expect(terms["payload"]).toEqual({
    send: [],
    receive: FILLED_RECEIVE_COLUMNS.map((name) => ({ name })),
  });
  const options = vi.mocked(runProtocol).mock.lastCall?.[0];
  if (options === undefined) throw new Error("the exchange never ran");
  return {
    saved,
    ran: options.connection as ConnectionConfig,
    options,
  };
}

/** The `connection.options` block of a written configuration, as written. */
function savedConnectionOptions(
  saved: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const connection = saved["connection"] as Record<string, unknown>;
  return connection["options"] as Record<string, unknown> | undefined;
}

test("an online file-sync invite writes no peer_timeout_ms from its accept wait", async () => {
  // The wait on the invitation is a window for one operator waiting at a
  // terminal; the configuration this invite leaves behind is what every later
  // unattended `alcove exchange` runs on. Written as that config's peer
  // budget, it would silently become the peer budget of runs nobody chose it
  // for, so the field is absent and those runs take the documented default
  // instead.
  const { saved, ran } = await inviteOnline(
    `file://${path.join(tmpdir(), "alcove-invite-budget-drop")}`,
  );
  expect(savedConnectionOptions(saved)?.["peer_timeout_ms"]).toBeUndefined();
  // The run's own budget is the lifetime of the invitation it waits on.
  expect(ran.options?.peerTimeoutMs).toBe(INVITATION_LIFETIME_SECONDS * 1000);
});

test("an online webrtc invite writes no peer_timeout_ms from its accept wait", async () => {
  // Same claim on the channel whose connection block holds nothing but the
  // shared timeouts: the accept budget was the whole of its options block, so
  // stripping it must leave no block at all rather than an empty one.
  const { saved, ran } = await inviteOnline("wss://peers.example.org/psi");
  expect(savedConnectionOptions(saved)?.["peer_timeout_ms"]).toBeUndefined();
  expect(ran.options?.peerTimeoutMs).toBe(INVITATION_LIFETIME_SECONDS * 1000);
});

test("an online invite writes the operator's own --peer-timeout as the later budget", async () => {
  // The flag the operator DID choose for the recurring runs is written, and is
  // not what this run waited on -- the two timeouts bound different lifetimes,
  // and each reaches exactly one of them.
  const { saved, ran } = await inviteOnline("wss://peers.example.org/psi", {
    "peer-timeout": "60s",
  });
  expect(savedConnectionOptions(saved)?.["peer_timeout_ms"]).toBe(60_000);
  expect(ran.options?.peerTimeoutMs).toBe(INVITATION_LIFETIME_SECONDS * 1000);
});

test("an online invite applies --inactivity-timeout to its own run and the saved configuration", async () => {
  // Unlike --peer-timeout, whose wait --accept-timeout replaces on this run,
  // the silence budget bounds this run once the partner accepts, so the run
  // and the later runs share the one value.
  for (const url of [
    "wss://peers.example.org/psi",
    `file://${path.join(tmpdir(), "alcove-invite-inactivity")}`,
  ]) {
    const { saved, ran } = await inviteOnline(url, {
      "inactivity-timeout": "2h",
    });
    expect(savedConnectionOptions(saved)?.["inactivity_timeout_ms"]).toBe(
      7_200_000,
    );
    expect(ran.options?.inactivityTimeoutMs).toBe(7_200_000);
  }
});

const DROP_URL = `file://${path.join(tmpdir(), "alcove-invite-wait-drop")}`;

test.each([
  ["neither option", {}, 3_600, 3_600],
  ["--accept-timeout alone", { "accept-timeout": "20m" }, 1_200, 1_200],
  ["--expires-in alone", { "expires-in": "2h" }, 7_200, 7_200],
  [
    "both, the wait shorter",
    { "accept-timeout": "20m", "expires-in": "2h" },
    7_200,
    1_200,
  ],
  [
    "both, the wait longer",
    { "accept-timeout": "2h", "expires-in": "20m" },
    1_200,
    1_200,
  ],
  [
    "an expiry past the longest timer",
    { "expires-in": "60d" },
    60 * 86_400,
    MAX_TIMEOUT_SECONDS,
  ],
])(
  "an online invite with %s waits no longer than the expiry its partner is shown",
  async (_, flags, lifetimeSeconds, waitSeconds) => {
    for (const url of [DROP_URL, "wss://peers.example.org/psi"]) {
      const before = Date.now();
      const { ran, options } = await inviteOnline(url, flags);
      const after = Date.now();
      expect(ran.options?.peerTimeoutMs).toBe(waitSeconds * 1000);
      const expires = Date.parse(options.auth?.expires ?? "");
      expect(expires).toBeGreaterThanOrEqual(before + lifetimeSeconds * 1000);
      expect(expires).toBeLessThanOrEqual(after + lifetimeSeconds * 1000);
    }
  },
);

const STARTED_ON_DEMAND = {
  "server-provision": "https://wake.example.org/start",
  "accept-timeout": "10m",
};

test.each([
  [
    "sftp",
    "sftp://host/drop",
    {
      ...STARTED_ON_DEMAND,
      "server-host-key-fingerprint": "SHA256:" + "A".repeat(43),
    },
  ],
  ["webrtc", "wss://peers.example.org/psi", STARTED_ON_DEMAND],
])(
  "over %s, a server that takes longer to start than the whole --accept-timeout leaves the invitation its full time",
  async (_, url, flags) => {
    const startedAt = Date.now();
    const serverUpAt = startedAt + 11 * 60_000;
    vi.useFakeTimers({ toFake: ["Date"], now: startedAt });
    const printed: string[] = [];
    vi.mocked(wakeServerThrough).mockImplementationOnce(async () => {
      expect(printed).toEqual([]);
      vi.setSystemTime(serverUpAt);
    });
    const logSpy = vi
      .spyOn(console, "log")
      .mockImplementation((line: string) => void printed.push(line));
    try {
      const { ran, options } = await inviteOnline(url, flags);
      options.onSignalingRegistered?.();
      expect(printed).toHaveLength(1);
      const { expires } = await decodeInvitation(printed[0]);
      expect(expires).toBe(new Date(serverUpAt + 600_000).toISOString());
      expect(options.auth?.expires).toBe(expires);
      expect(ran.options?.peerTimeoutMs).toBe(600_000);
    } finally {
      logSpy.mockRestore();
      vi.useRealTimers();
    }
  },
);

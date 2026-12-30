import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { AddressInfo, Socket } from "node:net";

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { encodeInvitation } from "@alcove/exchange-file/invitation";
import { prepareForExchange } from "@alcove/exchange/exchange";
import { REFUSED_LOOPBACK_PORT } from "@alcove/testkit/refusedPort";

import { saveConfig } from "../../../src/config";
import { saveKeyFile } from "../../../src/keyFile";
import { describeCliRun, startCli } from "../../cliProcess";

/**
 * What each command that dials an SFTP server tells the person who ran it to
 * do when nothing listens on the port, or a listener answers nothing: a step
 * naming what that command took its settings from. Each is a process of its
 * own, and none reaches an SFTP server, so the SFTP backend has no bearing.
 */

vi.setConfig({ testTimeout: 60_000 });

const RUN_BUDGET_MS = 45_000;
const PIN = `SHA256:${"A".repeat(43)}`;
const FIELDS = ["first_name", "last_name", "date_of_birth"];
const ROW = {
  first_name: "Bob",
  last_name: "Jones",
  date_of_birth: "1990-01-02",
};

let work: string;
let silent: net.Server;
let accepted: Socket[];

beforeEach(async () => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-sftp-steps-"));
  fs.writeFileSync(
    path.join(work, "in.csv"),
    `${FIELDS.join(",")}\n${Object.values(ROW).join(",")}\n`,
  );
  fs.writeFileSync(path.join(work, "password"), "unused", { mode: 0o600 });
  accepted = [];
  silent = net.createServer((socket) => {
    accepted.push(socket);
    socket.on("error", () => {});
  });
  await new Promise<void>((listening) => {
    silent.listen(0, "127.0.0.1", () => listening());
  });
});

afterEach(async () => {
  for (const socket of accepted) socket.destroy();
  await new Promise<void>((closed) => silent.close(() => closed()));
  fs.rmSync(work, { recursive: true, force: true });
});

/** Write this party's configuration for the server on `port`. */
function saveConfiguration(port: number): void {
  const { linkageTerms, metadata } = prepareForExchange(
    {},
    "Ana",
    [ROW],
    FIELDS,
  );
  saveConfig(path.join(work, "alcove.yaml"), {
    connection: {
      channel: "sftp",
      server: {
        host: "127.0.0.1",
        port,
        username: "ana",
        hostKeyFingerprint: PIN,
        path: "/exchange",
      },
      options: { serverConnectTimeoutMs: 1_000, maxReconnectAttempts: 0 },
    },
    linkageTerms,
    metadata,
  });
}

function configuredExchange(port: number): string[] {
  saveConfiguration(port);
  saveKeyFile(path.join(work, ".alcove.key"), {
    sharedSecret: "A".repeat(43),
  });
  return ["exchange", "in.csv", "out"];
}

/** The server settings a command takes on its command line. */
const serverOptions = (pin: string[]): string[] => [
  ...pin,
  "--server-password",
  `@${path.join(work, "password")}`,
  "--max-reconnect-attempts",
  "0",
  "--connection-timeout",
  "1s",
];

const PINNED = ["--server-host-key-fingerprint", PIN];

const address = (port: number, scheme = "sftp"): string =>
  `${scheme}://ana@127.0.0.1:${port}/exchange`;

const quickExchange = (port: number, pin = PINNED): string[] => [
  ...serverOptions(pin),
  address(port),
  "in.csv",
  "out",
];

const onlineInvite = (port: number, pin = PINNED): string[] => [
  "invite",
  ...serverOptions(pin),
  "--identity",
  "Ana",
  address(port),
  "in.csv",
  "out",
];

async function onlineAccept(port: number, pin = PINNED): Promise<string[]> {
  const { linkageTerms } = prepareForExchange({}, "Ben", [ROW], FIELDS);
  return [
    "accept",
    ...serverOptions(pin),
    "--identity",
    "Ana",
    "--consent-to-terms",
    address(port),
    await encodeInvitation({
      version: "1",
      linkageTerms,
      sharedSecret: "A".repeat(43),
      expires: new Date(Date.now() + 3_600_000).toISOString(),
    }),
    "in.csv",
    "out",
  ];
}

const doctorHostKey = (port: number): string[] => [
  "doctor",
  "host-key",
  `sftp://127.0.0.1:${port}`,
  "--connect-timeout",
  "1s",
];

const HOST_AND_PORT_GIVEN =
  "Check the host and port in the server address you gave (or in " +
  "--server-port), ";
const CHECK_NETWORK =
  "and that this computer's network lets it connect there, then run again.";
const CHECK_FIREWALL =
  "and that no firewall stops this computer connecting there. If the server " +
  "is only slow, raise";

const COMMAND_LINE = {
  refused: `${HOST_AND_PORT_GIVEN}${CHECK_NETWORK}`,
  unanswered:
    `${HOST_AND_PORT_GIVEN}${CHECK_FIREWALL} --connection-timeout. ` +
    "Then run again.",
};

test.each<{
  command: string;
  args: (port: number) => string[] | Promise<string[]>;
  refused: string;
  unanswered: string;
}>([
  {
    command: "alcove exchange",
    args: configuredExchange,
    refused: `Check the server's host and port (connection.server), ${CHECK_NETWORK}`,
    unanswered:
      "Check the server's host and port (connection.server), " +
      `${CHECK_FIREWALL} --connection-timeout. Then run again.`,
  },
  { command: "a quick exchange", args: quickExchange, ...COMMAND_LINE },
  {
    command: "a quick exchange over ssh://",
    args: (port) =>
      quickExchange(port).map((arg) =>
        arg === address(port) ? address(port, "ssh") : arg,
      ),
    ...COMMAND_LINE,
  },
  { command: "an online alcove invite", args: onlineInvite, ...COMMAND_LINE },
  { command: "an online alcove accept", args: onlineAccept, ...COMMAND_LINE },
  {
    command: "an online alcove accept that keeps a configuration",
    args: (port) => {
      saveConfiguration(port);
      return onlineAccept(port, []);
    },
    ...COMMAND_LINE,
  },
  {
    command: "alcove doctor host-key",
    args: doctorHostKey,
    refused:
      "Check the host and port in the server address you gave, " +
      CHECK_NETWORK,
    unanswered:
      "Check the host and port in the server address you gave, " +
      `${CHECK_FIREWALL} --connect-timeout. Then run again.`,
  },
])(
  "$command names its own settings where the server is not reached",
  async ({ args, refused, unanswered }) => {
    const { port } = silent.address() as AddressInfo;
    for (const [target, sentence, step] of [
      [REFUSED_LOOPBACK_PORT, "could not be reached (ECONNREFUSED).", refused],
      [port, "did not complete the connection within 1 second.", unanswered],
    ] as const) {
      fs.rmSync(path.join(work, "alcove.yaml"), { force: true });
      const finished = await startCli({
        args: await args(target),
        cwd: work,
        timeoutMs: RUN_BUDGET_MS,
      }).finished;
      const described = describeCliRun("run", finished);
      expect(finished.exitCode, described).toBe(69);
      expect(finished.stderr, described).toContain(
        `The SFTP server at 127.0.0.1 port ${target} ${sentence}`,
      );
      expect(finished.stderr, described).toContain(step);
    }
  },
);

test.each<{
  command: string;
  args: (port: number) => string[] | Promise<string[]>;
}>([
  { command: "a quick exchange", args: (port) => quickExchange(port, []) },
  {
    command: "a quick exchange with --save",
    args: (port) => ["--save", ...quickExchange(port, [])],
  },
  {
    command: "an online alcove invite",
    args: (port) => onlineInvite(port, []),
  },
  {
    command: "an online alcove accept",
    args: (port) => onlineAccept(port, []),
  },
])(
  "$command with no pinned key and no terminal is told to pass the key",
  async ({ args }) => {
    const finished = await startCli({
      args: await args(REFUSED_LOOPBACK_PORT),
      cwd: work,
      timeoutMs: RUN_BUDGET_MS,
    }).finished;
    const described = describeCliRun("run", finished);
    expect(finished.exitCode, described).toBe(64);
    expect(finished.stderr, described).toContain(
      "HOST being the host in the server address you gave",
    );
    expect(finished.stderr, described).toContain(
      "--server-host-key-fingerprint SHA256:...",
    );
    expect(finished.stderr, described).not.toContain("connection.server");
  },
);

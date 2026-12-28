import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { AddressInfo, Socket } from "node:net";

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { prepareForExchange } from "@alcove/core/exchange";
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

function configuredExchange(port: number): string[] {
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
  saveKeyFile(path.join(work, ".alcove.key"), {
    sharedSecret: "A".repeat(43),
  });
  return ["exchange", "in.csv", "out"];
}

const quickExchange = (port: number): string[] => [
  "--server-host-key-fingerprint",
  PIN,
  "--server-password",
  `@${path.join(work, "password")}`,
  "--max-reconnect-attempts",
  "0",
  "--connection-timeout",
  "1s",
  `sftp://ana@127.0.0.1:${port}/exchange`,
  "in.csv",
  "out",
];

const doctorHostKey = (port: number): string[] => [
  "doctor",
  "host-key",
  `sftp://127.0.0.1:${port}`,
  "--connect-timeout",
  "1s",
];

const CHECK_NETWORK =
  "and that this computer's network lets it connect there, then run again.";
const CHECK_FIREWALL =
  "and that no firewall stops this computer connecting there. If the server " +
  "is only slow, raise";

test.each<{
  command: string;
  args: (port: number) => string[];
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
  {
    command: "a quick exchange",
    args: quickExchange,
    refused:
      "Check the host and port in the sftp:// address you gave, " +
      CHECK_NETWORK,
    unanswered:
      "Check the host and port in the sftp:// address you gave, " +
      `${CHECK_FIREWALL} --connection-timeout. Then run again.`,
  },
  {
    command: "alcove doctor host-key",
    args: doctorHostKey,
    refused:
      "Check the host and port in the sftp:// address you gave, " +
      CHECK_NETWORK,
    unanswered:
      "Check the host and port in the sftp:// address you gave, " +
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
      const finished = await startCli({
        args: args(target),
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

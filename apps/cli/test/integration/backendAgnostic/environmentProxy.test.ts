import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";

import { afterEach, beforeEach, expect, test } from "vitest";
import YAML from "yaml";

import {
  AUTHENTICATION_FAILED_EXIT_CODE,
  CHECK_PROBLEMS_EXIT_CODE,
  UNAVAILABLE_EXIT_CODE,
} from "@alcove/cli-contract";
import { startConnectProxy } from "@alcove/testkit/connectProxy";
import type { ConnectProxy } from "@alcove/testkit/connectProxy";
import {
  loopbackTlsCert,
  requireLoopbackTlsCert,
} from "@alcove/testkit/loopbackTlsCert";
import type { AddressInfo } from "node:net";

import { saveKeyFile } from "../../../src/keyFile";
import { startCli } from "../../cliProcess";
import type { FinishedCli } from "../../cliProcess";

/**
 * The network's proxy as an operator meets it: `alcove` as a process under
 * HTTPS_PROXY or HTTP_PROXY, against a proxy that refuses every connection, and
 * under Node's own proxy switches.
 * What goes through the proxy and what does not is measured on the shared
 * module (packages/connection-settings/test/environmentProxy.test.ts).
 */

const SHARED_SECRET = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const PASSWORD = "pr0xy-secret";
const DEADLINE_MS = 60_000;

const LINKAGE_TERMS = {
  version: "1.0.0",
  identity: "Test Party",
  date: "2025-01-01",
  algorithm: "psi",
  output: { expects_output: true, share_with_partner: false },
  deduplicate: false,
  linkage_fields: [{ name: "ssn", type: "ssn" }],
  linkage_keys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
};

const VAULT = {
  backend: "vault",
  address: "https://vault.invalid:8200",
  path: "alcove/agency-b",
  auth: { method: "kubernetes", role: "alcove", service_account_token: "" },
};

let work: string;
let proxy: ConnectProxy;

beforeEach(async () => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-network-"));
  fs.writeFileSync(path.join(work, "input.csv"), "ssn\n223456789\n234567890\n");
  fs.writeFileSync(path.join(work, "token"), "service-account-token\n");
  proxy = await startConnectProxy({ refuse: true });
});

afterEach(async () => {
  fs.rmSync(work, { recursive: true, force: true });
  await proxy.close();
});

function writeConfig(connection: object, keyStore = false): void {
  fs.writeFileSync(
    path.join(work, "alcove.yaml"),
    YAML.stringify({
      connection,
      linkage_terms: LINKAGE_TERMS,
      ...(keyStore && {
        key_store: {
          ...VAULT,
          auth: {
            ...VAULT.auth,
            service_account_token: `@${path.join(work, "token")}`,
          },
        },
      }),
    }),
  );
  if (!keyStore)
    saveKeyFile(path.join(work, ".alcove.key"), {
      sharedSecret: SHARED_SECRET,
    });
}

const webrtc = {
  channel: "webrtc",
  role: "inviter",
  server: { host: "peers.invalid", port: 443, path: "/api" },
};

/** Run `alcove <args>` with `env` naming its proxy, writing a log file. */
async function run(
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<FinishedCli & { log: string }> {
  const logFile = path.join(work, "run.log");
  const finished = await startCli({
    args: [...args, "--log-file", logFile],
    cwd: work,
    env,
    timeoutMs: DEADLINE_MS,
    eventStream: true,
  }).finished;
  const log = fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8") : "";
  const everything = JSON.stringify({ ...finished, log });
  expect(everything).not.toContain(PASSWORD);
  expect(everything).not.toContain("proxyuser");
  return { ...finished, log };
}

const exchange = [
  "exchange",
  "input.csv",
  "out",
  "--no-record",
  "--peer-timeout",
  "5s",
  "--event-stream",
];

const eventsOf = ({ fd3 = "" }: FinishedCli): Array<Record<string, unknown>> =>
  fd3
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as Record<string, unknown>);

const occurrences = (text: string, part: string): number =>
  text.split(part).length - 1;

const inUse = (variable: string): string =>
  `HTTP and WebSocket connections go through the proxy ${proxy.address}, ` +
  `which ${variable} names. If a host must be reached directly, list it in ` +
  "NO_PROXY.";

const notAProxy =
  "HTTPS_PROXY does not hold the address of a proxy, so it is not used. " +
  "Set it to an address such as http://proxy.example:8080, or unset it.";

const failed = (host: string, port: number, variable: string): string =>
  `The connection to ${host}:${port} went through the proxy ` +
  `${proxy.address}, which ${variable} names. Check that the proxy allows ` +
  `it. If ${host} must be reached directly, list it in NO_PROXY.`;

test(
  "a webrtc run states the proxy once and names it where the coordination server is not reached",
  async () => {
    writeConfig(webrtc);

    const ran = await run(exchange, {
      HTTPS_PROXY: `http://proxyuser:${PASSWORD}@${proxy.address}`,
    });

    expect(proxy.reached[0]).toBe("peers.invalid:443");
    expect(ran.exitCode, ran.log).toBe(UNAVAILABLE_EXIT_CODE);
    expect(occurrences(ran.log, inUse("HTTPS_PROXY"))).toBe(1);
    expect(ran.log).toContain(failed("peers.invalid", 443, "HTTPS_PROXY"));
    expect(ran.stdout).toBe("");
    const events = eventsOf(ran);
    expect(
      events.filter((event) => event.source === "networkProxy"),
    ).toMatchObject([{ type: "warning", message: inUse("HTTPS_PROXY") }]);
    expect(events.at(-1)).toMatchObject({
      type: "error",
      exitCode: UNAVAILABLE_EXIT_CODE,
      nextStep: expect.stringContaining(
        failed("peers.invalid", 443, "HTTPS_PROXY"),
      ),
      proxySteps: [failed("peers.invalid", 443, "HTTPS_PROXY")],
    });
  },
  DEADLINE_MS + 10_000,
);

test(
  "a Vault key store behind the proxy is named with NO_PROXY, in a run and in its check",
  async () => {
    writeConfig({ channel: "filedrop", path: path.join(work, "shared") }, true);
    fs.mkdirSync(path.join(work, "shared"));
    const env = {
      https_proxy: `http://proxyuser:${PASSWORD}@${proxy.address}`,
    };

    const ran = await run(exchange, env);
    const checked = await run(["doctor", "key-store", "--json"], env);

    const step = failed("vault.invalid", 8200, "https_proxy");
    expect(ran.exitCode, ran.log).toBe(UNAVAILABLE_EXIT_CODE);
    expect(ran.log).toContain(step);
    const verdict = JSON.parse(checked.stdout) as {
      checks: Array<{ action?: string }>;
    };
    expect(verdict.checks[0]?.action).toContain(step);
  },
  2 * DEADLINE_MS + 10_000,
);

test(
  "a relay the proxy refuses is named by relay check and by check --relay",
  async () => {
    writeConfig({ ...webrtc, websocket_relay: "wss://relay.invalid/relay" });
    const env = { HTTPS_PROXY: `http://${proxy.address}` };

    const relay = await run(["relay", "check", "--json"], env);
    const check = await run(["check", "--relay"], env);

    const step = failed("relay.invalid", 443, "HTTPS_PROXY");
    const verdict = JSON.parse(relay.stdout) as {
      checks: Array<{ id: string; action?: string }>;
    };
    expect(
      verdict.checks.find(({ id }) => id === "websocket_1")?.action,
    ).toContain(step);
    expect(check.exitCode).toBe(CHECK_PROBLEMS_EXIT_CODE);
    expect(check.log).toContain(step);
  },
  2 * DEADLINE_MS + 10_000,
);

test.each([
  `proxyuser:${PASSWORD}@proxy.example:8080`,
  `http://proxyuser:${PASSWORD}/x@proxy.example:8080`,
])(
  "a value that names no proxy is reported in plain words: %s",
  async (value) => {
    writeConfig(webrtc);

    const ran = await run(exchange, { HTTPS_PROXY: value });

    expect(ran.exitCode, ran.log).toBe(UNAVAILABLE_EXIT_CODE);
    expect(ran.log).toContain(`[WARN] [proxy] ${notAProxy}`);
    expect(ran.log).toContain(`\n${notAProxy}`);
    expect(`${ran.log}${ran.stderr}`).not.toContain("    at ");
  },
  DEADLINE_MS + 10_000,
);

test(
  "a shared-folder run and a check that contacts no host state no proxy",
  async () => {
    fs.mkdirSync(path.join(work, "shared"));
    writeConfig({ channel: "filedrop", path: path.join(work, "shared") });
    const env = { HTTPS_PROXY: `http://${proxy.address}` };

    const ran = await run(exchange, env);
    const check = await run(["check"], env);

    expect(proxy.reached).toEqual([]);
    for (const { log, stderr, stdout, fd3 } of [ran, check])
      expect(`${log}${stderr}${stdout}${fd3}`).not.toMatch(
        /\[proxy\]|NO_PROXY|networkProxy/,
      );
  },
  2 * DEADLINE_MS + 10_000,
);

/** A listener standing where the proxy would be, and a coordination server
 * whose certificate nothing here trusts, each counting its connections. */
async function startRecorder(
  server: net.Server,
): Promise<{ port: number; connections: () => number; close: () => void }> {
  let connections = 0;
  server.on("connection", (socket) => {
    connections += 1;
    socket.on("error", () => {});
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as AddressInfo).port,
    connections: () => connections,
    close: () => void server.close(),
  };
}

const startUntrustedServer = () =>
  startRecorder(tls.createServer(requireLoopbackTlsCert()));

const webrtcAt = (port: number) => ({
  ...webrtc,
  server: { host: "127.0.0.1", port, path: "/api" },
});

const socks = (listener: string): string =>
  `socks5://proxyuser:${PASSWORD}@${listener}`;

// Node installs its own proxy from these before alcove runs, a socks5 one
// included.
test.skipIf(loopbackTlsCert === null).each([
  {
    setting: "NODE_USE_ENV_PROXY=1 and a socks5 address",
    switches: { NODE_USE_ENV_PROXY: "1" },
    value: socks,
  },
  {
    setting: "NODE_USE_ENV_PROXY=1 and a password holding a slash",
    switches: { NODE_USE_ENV_PROXY: "1" },
    value: (listener: string) =>
      `socks5://${listener}/${PASSWORD}@proxy.invalid:1080`,
  },
  {
    setting: "--use-env-proxy and a socks5 address",
    switches: { NODE_OPTIONS: "--use-env-proxy" },
    value: socks,
  },
])(
  "a value said not to be used is not used under $setting",
  async ({ switches, value }) => {
    const listener = await startRecorder(
      net.createServer((socket) => socket.destroy()),
    );
    const coordination = await startUntrustedServer();
    try {
      writeConfig(webrtcAt(coordination.port));

      const ran = await run(exchange, {
        ...switches,
        HTTPS_PROXY: value(`127.0.0.1:${listener.port}`),
      });

      expect(listener.connections()).toBe(0);
      expect(ran.log).toContain(`[WARN] [proxy] ${notAProxy}`);
      expect(ran.exitCode, ran.log).toBe(AUTHENTICATION_FAILED_EXIT_CODE);
      expect(ran.log).toContain("certificate check reported: ");
      // The run's own dial, then the certificate check.
      expect(coordination.connections()).toBe(2);
    } finally {
      listener.close();
      coordination.close();
    }
  },
  DEADLINE_MS + 10_000,
);

test.skipIf(loopbackTlsCert === null)(
  "NODE_USE_ENV_PROXY=0 turns the proxy off where --use-env-proxy is set too",
  async () => {
    const working = await startConnectProxy();
    const coordination = await startUntrustedServer();
    try {
      writeConfig(webrtcAt(coordination.port));
      const address = `http://proxyuser:${PASSWORD}@${working.address}`;

      const ran = await run(exchange, {
        NODE_USE_ENV_PROXY: "0",
        NODE_OPTIONS: "--use-env-proxy",
        HTTPS_PROXY: address,
        HTTP_PROXY: address,
      });

      expect(working.reached).toEqual([]);
      expect(ran.exitCode, ran.log).toBe(AUTHENTICATION_FAILED_EXIT_CODE);
      expect(ran.log).toContain("certificate check reported: ");
      expect(coordination.connections()).toBe(2);
      expect(ran.log).not.toMatch(/\[proxy\]|NO_PROXY/);
    } finally {
      coordination.close();
      await working.close();
    }
  },
  DEADLINE_MS + 10_000,
);

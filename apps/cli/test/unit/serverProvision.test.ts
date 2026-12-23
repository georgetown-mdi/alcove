import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, expect, test, vi } from "vitest";
import { InternalConsistencyError, UsageError } from "@alcove/errors/errors";
import type { ConnectionConfig } from "@alcove/connection-settings/connection";

import {
  createProvisionedServer,
  startModeProvisionAsRead,
  wakeServerThrough,
  wakeProvisionedServer,
} from "../../src/serverProvision";

/** Stub the global fetch the wake call sends through, answering `status`. */
function stubProvisionFetch(status: number) {
  const fetch = vi.fn(
    async (_input: URL | RequestInfo, _init?: RequestInit) =>
      new Response(null, { status }),
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

function sftpConnectionWithProvision(host: string): ConnectionConfig {
  return {
    channel: "sftp",
    server: {
      host: "sftp.example.org",
      provision: { host, path: "/start" },
    },
  };
}

function mockLog() {
  return { info: vi.fn() };
}

test("a refused host produces no waking log line", async () => {
  // "127.1" is a shortened IPv4 form the URL parser would rewrite to
  // "127.0.0.1", which provisionRequest refuses before a request is ever
  // built -- the same refusal callProvisionEndpoint raises internally.
  const log = mockLog();
  await expect(
    wakeProvisionedServer(sftpConnectionWithProvision("127.1"), log),
  ).rejects.toBeInstanceOf(UsageError);
  expect(log.info).not.toHaveBeenCalled();
});

test("a valid provision block logs the waking line before sending the request", async () => {
  const log = mockLog();
  const fetch = stubProvisionFetch(200);
  await wakeProvisionedServer(
    sftpConnectionWithProvision("wake.example.org"),
    log,
  );
  expect(log.info).toHaveBeenCalledTimes(1);
  expect(log.info.mock.calls[0][0]).toContain(
    "waking the server through the provisioning endpoint at wake.example.org:443",
  );
  const [logged] = log.info.mock.invocationCallOrder;
  const [sent] = fetch.mock.invocationCallOrder;
  expect(logged).toBeLessThan(sent);
});

test("a connection stating no provision block is a no-op", async () => {
  const log = mockLog();
  await wakeProvisionedServer({ channel: "filedrop" }, log);
  expect(log.info).not.toHaveBeenCalled();
});

function withMode(
  connection: ConnectionConfig,
  mode: "start" | "create",
): ConnectionConfig {
  if (connection.channel === "filedrop") return connection;
  const provision = connection.server.provision;
  if (provision === undefined) return connection;
  return {
    ...connection,
    server: { ...connection.server, provision: { ...provision, mode } },
  } as ConnectionConfig;
}

test("a create-mode block sends no wake call", async () => {
  const log = mockLog();
  const fetch = stubProvisionFetch(200);
  await wakeProvisionedServer(
    withMode(sftpConnectionWithProvision("create.example.org"), "create"),
    log,
  );
  expect(fetch).not.toHaveBeenCalled();
  expect(log.info).not.toHaveBeenCalled();
});

test("a start-mode block sends no create call", async () => {
  const log = mockLog();
  const fetch = stubProvisionFetch(200);
  await expect(
    createProvisionedServer(
      withMode(sftpConnectionWithProvision("wake.example.org"), "start"),
      "alcove.yaml",
      log,
    ),
  ).resolves.toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
});

test("a create-mode block reads its bearer file from the configuration's folder, logs the call, and resolves to the returned address", async () => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-create-server-"));
  try {
    const tokenFile = path.join(dir, "token");
    fs.writeFileSync(tokenFile, "create-token\n");
    const fetch = vi.fn(
      async (_input: URL | RequestInfo, _init?: RequestInit) =>
        new Response('{"host":"sftp-3.example.org"}', { status: 201 }),
    );
    vi.stubGlobal("fetch", fetch);
    const log = mockLog();
    const address = await createProvisionedServer(
      {
        channel: "sftp",
        server: {
          host: "pending",
          provision: {
            mode: "create",
            host: "create.example.org",
            auth: { bearer: "@token" },
          },
        },
      },
      path.join(dir, "alcove.yaml"),
      log,
    );
    expect(address).toEqual({ host: "sftp-3.example.org" });
    expect(
      new Headers(fetch.mock.calls[0][1]?.headers).get("authorization"),
    ).toBe("Bearer create-token");
    expect(log.info.mock.calls[0][0]).toContain(
      "creating a server through the provisioning endpoint at create.example.org:443",
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("startModeProvisionAsRead takes the read block for a start-mode connection only", () => {
  const read = {
    host: "wake.example.org",
    path: "/start",
    auth: { bearer: "wake-token" },
  };
  const connection = sftpConnectionWithProvision("wake.example.org");
  expect(startModeProvisionAsRead(connection, read)).toBe(read);
  expect(
    startModeProvisionAsRead(withMode(connection, "create"), read),
  ).toBeUndefined();
  expect(
    startModeProvisionAsRead({ channel: "filedrop" }, undefined),
  ).toBeUndefined();
  expect(() => startModeProvisionAsRead(connection, undefined)).toThrow(
    InternalConsistencyError,
  );
});

test("wakeServerThrough sends nothing for a connection stating no start-mode block", async () => {
  const log = mockLog();
  const fetch = stubProvisionFetch(200);
  await wakeServerThrough(undefined, log);
  expect(fetch).not.toHaveBeenCalled();
  expect(log.info).not.toHaveBeenCalled();
});

import net from "node:net";

import { afterEach, expect, test, vi } from "vitest";

import { SSH2SFTPClientAdapter } from "../../src/connection/ssh2SftpAdapter";
import { serverAuth, sftpServer } from "../sftpServer/testContext";

afterEach(() => {
  vi.restoreAllMocks();
});

test("a dial sets no-delay on its socket before it writes anything", async () => {
  const calls: string[] = [];
  const dialed = new Set<net.Socket>();
  const { connect, setNoDelay, write } = net.Socket.prototype;
  vi.spyOn(net.Socket.prototype, "connect").mockImplementation(function (
    this: net.Socket,
    ...args: unknown[]
  ) {
    dialed.add(this);
    return Reflect.apply(connect, this, args) as net.Socket;
  });
  vi.spyOn(net.Socket.prototype, "setNoDelay").mockImplementation(function (
    this: net.Socket,
    enable?: boolean,
  ) {
    if (dialed.has(this)) calls.push(`setNoDelay(${String(enable)})`);
    return setNoDelay.call(this, enable);
  });
  vi.spyOn(net.Socket.prototype, "write").mockImplementation(function (
    this: net.Socket,
    ...args: unknown[]
  ) {
    if (dialed.has(this)) calls.push("write");
    return Reflect.apply(write, this, args) as boolean;
  });

  const server = sftpServer();
  const { hostKeyFingerprint: _, ...credential } = serverAuth(server.usera);
  const adapter = new SSH2SFTPClientAdapter();
  try {
    await adapter.connect({
      host: server.host,
      port: server.port,
      ...credential,
      hostVerifier: () => true,
    });
  } finally {
    await adapter.end();
  }

  expect(dialed.size).toBe(1);
  expect(calls).toContain("write");
  expect(calls[0]).toBe("setNoDelay(true)");
  expect(calls.filter((call) => call !== "write")).toHaveLength(1);
});

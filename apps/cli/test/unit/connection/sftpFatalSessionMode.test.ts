import fs from "node:fs/promises";
import path from "node:path";

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { FileSyncConnection } from "@alcove/file-sync/fileSyncConnection";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { withCapturedLogs } from "@alcove/untrusted-text/testing/capturedLogs";

import { SSH2SFTPClientAdapter } from "../../../src/connection/ssh2SftpAdapter";
import { startInProcessSftpServer } from "../../sftpServer/inProcessServer";
import { startResettingRelay } from "../../sftpServer/resettingRelay";
import { serverAuth } from "../../sftpServer/testContext";
import type {
  InjectedAnswer,
  InProcessSftpServer,
} from "../../sftpServer/types";

// Whether a fatal SFTP protocol error ends the adapter for good, which turns on
// whether a later operation signs in again. Driven against the in-process
// server, which sends the malformed reply over ssh2's own protocol boundary.

describe("a fatal packet, by whether a later operation signs in again", () => {
  let srv: InProcessSftpServer;
  const adapters: SSH2SFTPClientAdapter[] = [];

  beforeAll(async () => {
    srv = await startInProcessSftpServer();
  });

  afterAll(async () => {
    await srv.stop();
  });

  afterEach(async () => {
    srv.inject.answerInstead = null;
    await Promise.all(adapters.splice(0).map((a) => a.end().catch(() => {})));
  });

  const remote = (name: string): string => `${srv.handle.remoteRoot}/${name}`;

  const cutShortNextFolderRead = (
    answer: InjectedAnswer = "truncated-name",
  ): void => {
    srv.inject.answerInstead = ({ op }) => {
      if (op !== "READDIR") return undefined;
      srv.inject.answerInstead = null;
      return answer;
    };
  };

  const expectFatalError = async (
    adapter: SSH2SFTPClientAdapter,
  ): Promise<void> => {
    const err = await adapter.list(remote("modes")).catch((e: unknown) => e);
    expect(sanitizeErrorForDisplay(err)).toContain("Malformed NAME packet");
  };

  /** A connected adapter whose latest listing a fatal packet answered. */
  async function adapterAfterFatalPacket(
    ephemeralSessions: boolean,
    answer: InjectedAnswer = "truncated-name",
  ): Promise<SSH2SFTPClientAdapter> {
    await fs.mkdir(path.join(srv.handle.backingDir, "modes"), {
      recursive: true,
    });
    const adapter = new SSH2SFTPClientAdapter({
      ephemeralSessions,
      stallDeadlineMs: 500,
    });
    adapters.push(adapter);
    await adapter.connect({
      host: srv.handle.host,
      port: srv.handle.port,
      ...serverAuth(srv.handle.usera),
      maxReconnectAttempts: 0,
    });
    await adapter.list(remote("modes"));
    cutShortNextFolderRead(answer);
    await expect(adapter.list(remote("modes"))).rejects.toThrow("stalled");
    return adapter;
  }

  test("with a session for each poll, the release leaves it able to go on", async () => {
    const adapter = await adapterAfterFatalPacket(true);
    await adapter.releaseForIdle();
    expect(adapter.endedForGood()).toBe(false);
    await expect(adapter.list(remote("modes"))).resolves.toEqual([]);
    expect(adapter.endedForGood()).toBe(false);
  });

  test("with one session kept, it has ended for good", async () => {
    const adapter = await adapterAfterFatalPacket(false);
    await adapter.releaseForIdle();
    expect(adapter.endedForGood()).toBe(true);
    await expectFatalError(adapter);
  });

  test("with a session for each poll and that session not let go, it has ended for good", async () => {
    const adapter = await adapterAfterFatalPacket(true);
    expect(adapter.endedForGood()).toBe(true);
    await adapter.ensureConnected();
    await expectFatalError(adapter);
  });

  test("with a session for each poll that the server dropped first, it has ended until the next sign-in", async () => {
    const adapter = await adapterAfterFatalPacket(
      true,
      "truncated-name-then-drop",
    );
    const { client } = adapter as unknown as { client: { sftp?: unknown } };
    await vi.waitFor(() => expect(client.sftp).toBeFalsy());
    await adapter.releaseForIdle();
    expect(adapter.endedForGood()).toBe(true);
    await expectFatalError(adapter);
    await adapter.ensureConnected();
    expect(adapter.endedForGood()).toBe(false);
    await expect(adapter.list(remote("modes"))).resolves.toEqual([]);
  });

  test("with a session for each poll, the wait at close goes on past it until the partner takes the message", async () => {
    const folder = path.join(srv.handle.backingDir, "close");
    await fs.mkdir(folder);
    const relay = await startResettingRelay(srv.handle);
    try {
      let looksServed = 0;
      let message: string | undefined;
      let takenAtLook: number | undefined;
      let tookMs = 0;
      const [, logs] = await withCapturedLogs(
        async () => {
          const adapter = new SSH2SFTPClientAdapter({
            ephemeralSessions: true,
            stallDeadlineMs: 500,
          });
          adapters.push(adapter);
          const conn = new FileSyncConnection(adapter, {
            pollingFrequency: 20,
            verbose: 0,
          });
          await conn.open({
            channel: "sftp",
            server: {
              host: relay.handle.host,
              port: relay.handle.port,
              ...serverAuth(relay.handle.usera),
              path: remote("close"),
            },
            options: {
              inactivityTimeoutMs: 10_000,
              maxReconnectAttempts: 0,
            },
          });
          conn.peerId = "stub-peer";
          await conn.send({ terminal: true });
          [message] = await fs.readdir(folder);

          cutShortNextFolderRead();
          await expect(adapter.list(remote("close"))).rejects.toThrow();
          await adapter.releaseForIdle();

          // The dial ahead of the wait and the one for its first look fail.
          relay.resetNextConnections(2);
          srv.inject.answerInstead = async ({ op }) => {
            if (op !== "OPENDIR") return undefined;
            if (++looksServed === 2) {
              takenAtLook = looksServed;
              await fs.rm(path.join(folder, message!));
            }
            return undefined;
          };
          const startedAt = Date.now();
          await conn.close();
          tookMs = Date.now() - startedAt;
        },
        (level) => level === "INFO",
      );
      expect(message).toBeDefined();
      expect(takenAtLook).toBe(2);
      expect(tookMs).toBeLessThan(10_000);
      expect(relay.connections()).toBe(4);
      expect(
        logs.filter((entry) => entry.message.includes("did not pick up")),
      ).toEqual([]);
      expect(
        logs.filter((entry) => entry.message.includes("could not check")),
      ).toEqual([]);
    } finally {
      srv.inject.answerInstead = null;
      await relay.stop();
    }
  });
});

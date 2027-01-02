/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, expect, test, vi } from "vitest";
import { commands } from "vitest/browser";

import { BrowserSftpTransport } from "@psi/transport/browserSsh/browserSftpTransport";
import { Buffer } from "@psi/transport/browserSsh/sshLibrary";
import { NonExtractableEcdsaP256KeyPair } from "@psi/transport/browserSsh/nonExtractableEcdsaKey";

import { keyExchangesIn, logSshSessions } from "../utils/sshPacketLog";

import type {
  SshTarget,
  SshTargetOptions,
} from "../devServer/sshTargetCommands";

/**
 * The browser SFTP file transport on a real OpenSSH sshd that renews the
 * session's keys often (`RekeyLimit`), through the SFTP relay
 * (test/devServer/sshTargetCommands.ts).
 */

declare module "vitest/internal/browser" {
  interface BrowserCommands {
    sshTargetAvailable: () => Promise<boolean>;
    startSshTarget: (options: SshTargetOptions) => Promise<SshTarget>;
    authorizeSshKey: (id: number, line: string) => Promise<void>;
    stopSshTarget: (id: number) => Promise<void>;
  }
}

// Without an sshd these skip, and the run's prerequisite gate
// (test/requireTestPrerequisites.ts) names it, failing the run in CI.
const sshTest = test.skipIf(!(await commands.sshTargetAvailable()));

const CASE_TIMEOUT_MS = 60_000;
/** The file moved, and the server's data limit. */
const FILE_BYTES = 10_000_000;
const REKEY_LIMIT = "1M";
/** The fewest exchanges that show a transfer going on after one. The 2 MiB a
 * transfer keeps in flight can pass between two, so how many there are
 * depends on timing. */
const EXCHANGES_EXPECTED = 2;

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.restoreAllMocks();
});

async function connectedTransport(
  rekeyLimit: string,
): Promise<{ transport: BrowserSftpTransport; root: string }> {
  const target = await commands.startSshTarget({
    origin: location.origin,
    extraDirectives: [`RekeyLimit ${rekeyLimit}`],
  });
  cleanups.push(() => commands.stopSshTarget(target.id));
  const key = await NonExtractableEcdsaP256KeyPair.generate();
  await commands.authorizeSshKey(target.id, await key.authorizedKeysLine());
  const transport = new BrowserSftpTransport({
    relayUrl: target.relayUrl,
    key,
  });
  await transport.connect({
    username: target.username,
    hostVerifier: (_blob: Uint8Array, verdict: (ok: boolean) => void) =>
      verdict(true),
  });
  cleanups.push(() => transport.end());
  return { transport, root: target.remoteRoot };
}

function randomBytes(length: number): Buffer<ArrayBuffer> {
  const bytes = Buffer.alloc(length);
  for (let offset = 0; offset < length; offset += 65_536)
    crypto.getRandomValues(bytes.subarray(offset, offset + 65_536));
  return bytes;
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

sshTest(
  "a write and a read each past the server's data limit finish on one session",
  async () => {
    const sessions = logSshSessions();
    const { transport, root } = await connectedTransport(REKEY_LIMIT);
    const path = `${root}/large`;
    const data = randomBytes(FILE_BYTES);

    await transport.put(data, path);
    const written = keyExchangesIn(sessions[0].packets);
    expect(written.startedByServer).toBeGreaterThanOrEqual(EXCHANGES_EXPECTED);
    expect(written.sentDuring).toEqual([]);

    const read = await transport.get(path, { maxBytes: FILE_BYTES });
    const both = keyExchangesIn(sessions[0].packets);
    expect(
      both.startedByServer - written.startedByServer,
    ).toBeGreaterThanOrEqual(EXCHANGES_EXPECTED);
    expect(both.sentDuring).toEqual([]);

    expect(await sha256(read)).toBe(await sha256(data));
    expect(sessions).toHaveLength(1);
  },
  CASE_TIMEOUT_MS,
);

sshTest(
  "writes and reads past the server's time limit go on over one session",
  async () => {
    const sessions = logSshSessions();
    const { transport, root } = await connectedTransport("default 1");
    const path = `${root}/repeated`;
    const data = randomBytes(FILE_BYTES);
    const exchanges = () => keyExchangesIn(sessions[0].packets);

    while (exchanges().startedByServer < EXCHANGES_EXPECTED) {
      await transport.put(data, path);
      const read = await transport.get(path, { maxBytes: FILE_BYTES });
      expect(await sha256(read)).toBe(await sha256(data));
    }

    expect(exchanges().sentDuring).toEqual([]);
    expect(sessions).toHaveLength(1);
  },
  CASE_TIMEOUT_MS,
);

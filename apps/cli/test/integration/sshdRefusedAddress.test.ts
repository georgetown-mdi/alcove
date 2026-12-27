import { execFile } from "node:child_process";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import ssh2 from "ssh2";
import { afterEach, expect, test, vi } from "vitest";

import {
  type NativeSshdHandle,
  type NativeSshdServer,
  nativeSshdSourcePenaltiesSupported,
  startNativeSshdServer,
} from "@alcove/testkit/nativeSshd";

import {
  probeDiagnosisJsonLine,
  probeHostKeyLines,
} from "../../src/commands/probeHostKey";
import {
  observePeerAnswer,
  peerIdentificationDiagnosisOf,
} from "../../src/connection/sftpPeerIdentification";

import { selectedBackend, selectedNativeProfile } from "../sftpServer";

// What a real sshd sends an address it refuses after a failed sign-in, read
// through the command the console probes with. Its own server, so the refusal
// reaches no other test; run once, on the baseline native leg.
const nativeBaselineOnly = test.skipIf(
  !(selectedBackend() === "native" && selectedNativeProfile() === "baseline"),
);

const execFileAsync = promisify(execFile);

const started: Array<NativeSshdServer> = [];
const tempDirs: Array<string> = [];

afterEach(async () => {
  await Promise.all(started.splice(0).map((server) => server.stop()));
  await Promise.all(
    tempDirs
      .splice(0)
      .map((dir) => fsp.rm(dir, { recursive: true, force: true })),
  );
});

/** Sign in with the key the server has authorized. */
async function signIn(handle: NativeSshdHandle): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const client = new ssh2.Client();
    client.once("ready", () => {
      client.end();
      resolve();
    });
    client.on("error", reject);
    client.connect({
      host: handle.host,
      port: handle.port,
      username: handle.usera.username,
      privateKey: handle.usera.privateKey,
      readyTimeout: 15_000,
    });
  });
}

/** Sign in with a key the server has not authorized. */
async function failToSignIn(handle: NativeSshdHandle): Promise<void> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "alcove-refused-"));
  tempDirs.push(dir);
  const keyPath = path.join(dir, "unauthorized_id_ed25519");
  await execFileAsync("ssh-keygen", [
    "-t",
    "ed25519",
    "-f",
    keyPath,
    "-N",
    "",
    "-q",
  ]);
  const privateKey = await fsp.readFile(keyPath, "utf8");
  await new Promise<void>((resolve, reject) => {
    const client = new ssh2.Client();
    client.once("ready", () => {
      client.end();
      reject(new Error("the unauthorized key signed in"));
    });
    client.on("error", () => {});
    client.once("close", () => resolve());
    client.connect({
      host: handle.host,
      port: handle.port,
      username: handle.usera.username,
      privateKey,
      readyTimeout: 15_000,
    });
  });
}

nativeBaselineOnly(
  "an address sshd refuses after a failed sign-in is reported as that",
  async (context) => {
    if (!(await nativeSshdSourcePenaltiesSupported()))
      context.skip(
        "this sshd has no PerSourcePenalties (OpenSSH before 9.8), so it " +
          "refuses no address",
      );
    // `min` is above what the connections that never sign in add up to here,
    // so only the failed sign-in starts the refusal.
    const server = await startNativeSshdServer({
      extraDirectives: ["PerSourcePenalties authfail:60s min:30s max:120s"],
    });
    started.push(server);
    const { handle } = server;

    await failToSignIn(handle);
    // sshd records the penalty once the session's process has exited.
    await vi.waitFor(
      async () => {
        expect(await observePeerAnswer(handle, 2_000)).toEqual({
          kind: "connections-refused",
        });
      },
      { timeout: 15_000, interval: 200 },
    );

    const raised = await probeHostKeyLines({
      sftpUrl: `sftp://${handle.host}:${handle.port}`,
      connectTimeoutSeconds: 10,
      json: true,
      verbosity: -1,
    }).then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(probeDiagnosisJsonLine(peerIdentificationDiagnosisOf(raised)!)).toBe(
      '{"diagnosis":"connections_refused"}',
    );
  },
  60_000,
);

nativeBaselineOnly(
  "trying the port and reading the host key do not get the sign-in that follows refused",
  async (context) => {
    if (!(await nativeSshdSourcePenaltiesSupported()))
      context.skip(
        "this sshd has no PerSourcePenalties (OpenSSH before 9.8), so it " +
          "refuses no address",
      );
    const server = await startNativeSshdServer({
      extraDirectives: ["PerSourcePenalties yes"],
    });
    started.push(server);
    const { handle } = server;

    // What a first run against a server it starts does before it signs in.
    expect(await observePeerAnswer(handle, 10_000)).toEqual({
      kind: "identified",
    });
    await probeHostKeyLines({
      sftpUrl: `sftp://${handle.host}:${handle.port}`,
      connectTimeoutSeconds: 10,
      json: true,
      verbosity: -1,
    });
    // sshd records a penalty once the session's process has exited.
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    await signIn(handle);
    expect(await observePeerAnswer(handle, 10_000)).toEqual({
      kind: "identified",
    });
  },
  60_000,
);

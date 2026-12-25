import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { EncryptedMessageConnection } from "@alcove/core/connection/encryptedMessageConnection";
import { serializeKeyFile } from "@alcove/core/config/keyFile";
import { withCapturedLogs } from "@alcove/untrusted-text/testing/capturedLogs";

import { LocalFSClient } from "../../../src/connection/localFSClient";
import { loadKeyFile, saveKeyFile } from "../../../src/keyFile";
import { fileKeyStore, type KeyStore } from "../../../src/keyStore";
import { runProtocol } from "../../../src/protocol";
import { renderFailureForOperator } from "../../../src/util/exit";
import { vaultKeyStore } from "../../../src/vaultKeyStore";
import { fakeVault } from "../../fakeVault";
import { preparedFor, waitFor } from "../../support";
import { TransportWriteIndeterminateError } from "@alcove/errors/errors";

// A responder whose proceed frame ends in an unconfirmed write stops between
// sending its value and reading the initiator's decision, so its partner may
// hold the next shared secret. The error states its own step, which says
// nothing of that.

const SHARED_SECRET = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

const CLEAN_DIRECTORY_STEP =
  "Re-run the exchange in a clean directory; both parties must start the " +
  "new exchange fresh.";

const PLAIN_LINE =
  "This side had not saved the next shared secret when this error occurred, " +
  "and your partner may already have saved it, so the next run may need a " +
  "new invitation from your partner.";

const setupLine = (saved: string) =>
  `The run stopped before this side ${saved}, and your partner may already ` +
  "have saved the next shared secret. The next run needs a new invitation.";

let work: string;

beforeEach(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-proceed-write-"));
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(work, { recursive: true, force: true });
});

/**
 * Fail the rename that publishes the responder's proceed frame, so the write
 * of that one message is unconfirmed.
 */
function failProceedWrite(): void {
  let proceeding = false;
  const send = EncryptedMessageConnection.prototype.send;
  vi.spyOn(EncryptedMessageConnection.prototype, "send").mockImplementation(
    function (this: EncryptedMessageConnection, data: unknown) {
      if (
        typeof data === "object" &&
        data !== null &&
        "decision" in data &&
        "responderValue" in data
      )
        proceeding = true;
      return send.call(this, data);
    },
  );
  const rename = LocalFSClient.prototype.rename;
  vi.spyOn(LocalFSClient.prototype, "rename").mockImplementation(function (
    this: LocalFSClient,
    from: string,
    to: string,
  ) {
    if (!proceeding) return rename.call(this, from, to);
    proceeding = false;
    return Promise.reject(
      new TransportWriteIndeterminateError("the rename was not confirmed", {
        cause: new Error("the connection was lost"),
      }),
    );
  });
}

async function responderStore(
  store: "file" | "vault",
  online: boolean,
): Promise<KeyStore> {
  if (store === "file") {
    const keyFile = path.join(work, "b.key");
    if (!online) saveKeyFile(keyFile, { sharedSecret: SHARED_SECRET });
    return fileKeyStore(keyFile);
  }
  const server = fakeVault();
  if (!online) server.seed(serializeKeyFile({ sharedSecret: SHARED_SECRET }));
  const vault = vaultKeyStore(
    {
      backend: "vault",
      address: "https://vault.example.org:8200",
      path: "alcove/agency-b",
      auth: { method: "kubernetes", role: "alcove-agency-b" },
    },
    { fetch: server.fetch, readServiceAccountToken: () => "eyJfake-for-tests" },
  );
  await vault.open();
  return vault;
}

test.each([
  { form: "a plain exchange", online: false, store: "file", line: PLAIN_LINE },
  { form: "a plain exchange", online: false, store: "vault", line: PLAIN_LINE },
  {
    form: "an online setup",
    online: true,
    store: "file",
    line: setupLine("saved its key file"),
  },
  {
    form: "an online setup",
    online: true,
    store: "vault",
    line: setupLine("saved its key in the Vault secret"),
  },
] as const)(
  "$form with a $store key store, its proceed write unconfirmed, is told its partner may hold the next secret",
  async ({ online, store, line }) => {
    const dropDir = path.join(work, "drop");
    fs.mkdirSync(dropDir);
    const keyFileA = path.join(work, "a.key");
    if (!online) saveKeyFile(keyFileA, { sharedSecret: SHARED_SECRET });
    const storeB = await responderStore(store, online);
    failProceedWrite();
    const run = (name: string, keyStore: KeyStore) =>
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: {
            pollIntervalMs: 5,
            peerTimeoutMs: 30_000,
            inactivityTimeoutMs: 30_000,
          },
        },
        auth: {
          sharedSecret: SHARED_SECRET,
          keyStore,
          ...(online && { saveKeyFileExclusively: true }),
        },
        ...(online && {
          onlineSetup: {
            configPath: path.join(work, `${name}-alcove.yaml`),
            kept: false,
            accepting: name === "b",
            writeConfig: () => {},
          },
        }),
        prepared: preparedFor(name),
        output: undefined,
        verbosity: -1,
        loggerName: `proceed-write-${name}`,
      });

    const [[first, responder], logs] = await withCapturedLogs(
      async () => {
        const b = run("b", storeB);
        await waitFor(() => fs.readdirSync(dropDir).length > 0, {
          what: "the responder's hello",
        });
        const a = run("a", fileKeyStore(keyFileA));
        return Promise.allSettled([a, b]);
      },
      (level) => level === "WARN" || level === "ERROR",
    );

    expect(first.status).toBe("rejected");
    expect(responder.status).toBe("rejected");
    if (responder.status !== "rejected") return;
    const messages = logs.map((entry) => entry.message);
    expect(
      messages.filter((m) => m.includes("may already have saved")),
    ).toEqual([expect.stringContaining(line)]);
    const rendered = renderFailureForOperator(responder.reason);
    expect(rendered.split("\n").at(-1)).toBe(CLEAN_DIRECTORY_STEP);
    expect(rendered).not.toContain("may already have saved");
    if (online) expect(await storeB.load()).toBeUndefined();
    else if (store === "file")
      expect(loadKeyFile(storeB.location)?.sharedSecret).toBe(SHARED_SECRET);
  },
  60_000,
);

import { describe, expect, test } from "vitest";

import { COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH } from "@alcove/untrusted-text/sanitizeForDisplay";
import { PROTOCOL_VERSION } from "@alcove/connection/versionHello";
import { createMessagePipe } from "@alcove/connection/messageConnection";
import { exchangeTerms } from "@alcove/exchange/protocolSetup";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import { BrowserSshRelayClosedError } from "@psi/transport/browserSsh/browserSshErrors";
import { browserSftpHostKeyProbe } from "@psi/transport/sftpRunConnection";
import { serverRefusalOf } from "@psi/transport/serverRefusalRetry";
import { webFailureMessage } from "@exchange/webFailureRemedy";

import type { FileTransportClient } from "@alcove/file-sync/fileSyncConnection";

/** What the app's own probe throws where the connect rejects with `refusal`. */
async function probeFailure(refusal: Error): Promise<unknown> {
  const transport = {
    connect: () => Promise.reject(refusal),
    end: () => Promise.resolve(),
  } as unknown as FileTransportClient;
  return browserSftpHostKeyProbe({
    relayUrl: "wss://relay.example.org/sftp",
    transport: () => transport,
  })({
    channel: "sftp",
    server: { host: "sftp.example.org", username: "ana" },
  }).catch((error: unknown) => error);
}

describe("a server key this browser could not read", () => {
  test("states its cause once, and is classified on its whole chain", async () => {
    const error = await probeFailure(
      new BrowserSshRelayClosedError(4000, "", false),
    );
    expect(webFailureMessage(error)).toBe(
      "could not read the server's host key: The SFTP relay closed the " +
        "connection (code 4000).",
    );
    expect(serverRefusalOf(error)).toBe("unstated");
  });

  test("keeps what lies behind the cause it states", async () => {
    const refusal = new Error("the relay closed \x1b[31m", {
      cause: new Error("socket closed"),
    });
    expect(webFailureMessage(await probeFailure(refusal))).toBe(
      "could not read the server's host key: the relay closed \\x1b[31m\n" +
        "caused by: socket closed",
    );
  });

  test("keeps a cause its own message was too long to show whole", async () => {
    const long = `reason ${"x".repeat(2 * COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH)}`;
    expect(webFailureMessage(await probeFailure(new Error(long)))).toContain(
      "\ncaused by: reason ",
    );
  });
});

test("a partner's reason is shown though the terms it sent end in the same words", async () => {
  const reason = 'do not rerun"';
  const agreement = (reference: string) => ({
    ...getDefaultLinkageTerms("County Health Dept"),
    legalAgreement: { reference, expirationDate: "2099-12-31" },
  });
  const [ours, theirs] = createMessagePipe();
  const run = exchangeTerms(ours, "initiator", agreement("MOU-1"), 100).catch(
    (error: unknown) => error,
  );
  await theirs.receive();
  await theirs.send({
    linkageTerms: agreement("MOU-2: 1. reason your partner gave: do not rerun"),
    decision: "abort",
    protocolVersion: PROTOCOL_VERSION,
    abortReasons: ["the linkage terms differ in legal agreement", reason],
  });
  const [message, ...causes] = webFailureMessage(await run).split(
    "\ncaused by: ",
  );
  expect(message).toContain(`: 1. reason your partner gave: ${reason}`);
  expect(causes).toEqual([`1. reason your partner gave: ${reason}`]);
});

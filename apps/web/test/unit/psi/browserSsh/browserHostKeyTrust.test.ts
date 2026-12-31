import { describe, expect, test, vi } from "vitest";

import { UsageError } from "@alcove/errors/errors";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";

import {
  BrowserHostKeyFirstUseRefusedError,
  establishBrowserHostKeyTrust,
} from "@psi/transport/browserSsh/browserHostKeyTrust";
import { webFailureMessage } from "@exchange/webFailureRemedy";

import type { BrowserHostKeyTrustDeps } from "@psi/transport/browserSsh/browserHostKeyTrust";
import type { SFTPConnectionConfig } from "@alcove/connection-settings/connection";

const PRESENTED = `SHA256:${"P".repeat(42)}A`;
const PUBLISHED = `SHA256:${"Q".repeat(42)}A`;

function sftpConnection(
  hostKeyFingerprint?: string | Array<string>,
): SFTPConnectionConfig {
  return {
    channel: "sftp",
    server: {
      host: "sftp.example.org",
      username: "exchange",
      ...(hostKeyFingerprint === undefined ? {} : { hostKeyFingerprint }),
    },
  };
}

function deps(answers: { confirm?: boolean } = {}): BrowserHostKeyTrustDeps {
  return {
    probe: vi.fn(() =>
      Promise.resolve({ fingerprint: PRESENTED, keyType: "ssh-ed25519" }),
    ),
    confirmPresentedKey: vi.fn(() => Promise.resolve(answers.confirm ?? false)),
  };
}

describe("establishBrowserHostKeyTrust", () => {
  test.each([
    ["a lone file reference", "@host_key.txt"],
    ["a file reference beside a valid pin", [PUBLISHED, "@host_key.txt"]],
  ])("refuses %s before reaching the server", async (_name, pin) => {
    const steps = deps({ confirm: true });
    await expect(
      establishBrowserHostKeyTrust(
        sftpConnection(pin),
        { attended: true },
        steps,
      ),
    ).rejects.toThrow(
      new UsageError(
        "The server's fingerprint is given as a file reference, " +
          "which the browser cannot read. Enter the fingerprint itself, a " +
          "SHA256: value, as the SFTP server's fingerprint, then run the " +
          "exchange again.",
      ),
    );
    expect(steps.probe).not.toHaveBeenCalled();
  });

  test.each([true, false])(
    "leaves a pinned connection as it is and asks nothing (attended: %s)",
    async (attended) => {
      const steps = deps();
      const connection = sftpConnection(PUBLISHED);
      const trust = await establishBrowserHostKeyTrust(
        connection,
        { attended },
        steps,
      );
      expect(trust).toEqual({ connection });
      expect(steps.probe).not.toHaveBeenCalled();
      expect(steps.confirmPresentedKey).not.toHaveBeenCalled();
    },
  );

  test.each([
    ["no pin", undefined],
    ["an empty pin list", []],
  ])(
    "refuses an unattended run with %s without reaching the server",
    async (_name, pin) => {
      const steps = deps({ confirm: true });
      const refusal = await establishBrowserHostKeyTrust(
        sftpConnection(pin),
        { attended: false },
        steps,
      ).then(
        () => undefined,
        (thrown: unknown) => thrown,
      );
      expect(refusal).toBeInstanceOf(UsageError);
      expect(failureCauseOf(refusal)).toEqual({
        kind: "sftp-host-key-not-pinned",
      });
      expect(webFailureMessage(refusal)).toBe(
        "No fingerprint is saved for the SFTP server, and this run cannot ask " +
          "anyone to trust the one the server presents, so it did not " +
          "connect. Open the exchange, run it once, and trust the server's " +
          "fingerprint when asked.",
      );
      expect(steps.probe).not.toHaveBeenCalled();
    },
  );

  test("takes the first-use route for an attended run with an empty pin list", async () => {
    const trust = await establishBrowserHostKeyTrust(
      sftpConnection([]),
      { attended: true },
      deps({ confirm: true }),
    );
    expect(trust.newPin).toBe(PRESENTED);
    expect(trust.connection.server.hostKeyFingerprint).toBe(PRESENTED);
  });

  test("pins the presented key on a yes", async () => {
    const steps = deps({ confirm: true });
    const connection = sftpConnection();
    const trust = await establishBrowserHostKeyTrust(
      connection,
      { attended: true },
      steps,
    );
    expect(steps.confirmPresentedKey).toHaveBeenCalledWith(
      { fingerprint: PRESENTED, keyType: "ssh-ed25519" },
      { host: "sftp.example.org" },
    );
    expect(trust.newPin).toBe(PRESENTED);
    expect(trust.connection.server.hostKeyFingerprint).toBe(PRESENTED);
    expect(connection.server.hostKeyFingerprint).toBeUndefined();
  });

  test("names the server's port where the connection sets one", async () => {
    const steps = deps({ confirm: true });
    const connection = sftpConnection();
    await establishBrowserHostKeyTrust(
      { ...connection, server: { ...connection.server, port: 2222 } },
      { attended: true },
      steps,
    );
    expect(steps.confirmPresentedKey).toHaveBeenCalledWith(expect.anything(), {
      host: "sftp.example.org",
      port: 2222,
    });
  });

  test("a no pins nothing", async () => {
    const refusal = establishBrowserHostKeyTrust(
      sftpConnection(),
      { attended: true },
      deps({ confirm: false }),
    );
    await expect(refusal).rejects.toThrow(
      "The SFTP server's fingerprint was not trusted, so this run did not " +
        "sign in, and saved no fingerprint.",
    );
    await expect(refusal).rejects.toBeInstanceOf(
      BrowserHostKeyFirstUseRefusedError,
    );
    const error: unknown = await refusal.catch((thrown: unknown) => thrown);
    expect(failureCauseOf(error)).toEqual({
      kind: "sftp-host-key-not-trusted",
    });
    expect(webFailureMessage(error)).toBe(
      "The SFTP server's fingerprint was not trusted, so this run did not " +
        "sign in, and saved no fingerprint. Ask the server's administrator " +
        "for its fingerprint, then run again, and trust the one shown only " +
        "if it is the same.",
    );
  });
});

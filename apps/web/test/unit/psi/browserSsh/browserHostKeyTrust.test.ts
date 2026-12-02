import { describe, expect, test, vi } from "vitest";

import { UsageError } from "@alcove/core";

import {
  BrowserHostKeyFirstUseRefusedError,
  establishBrowserHostKeyTrust,
} from "@psi/transport/browserSsh/browserHostKeyTrust";

import type { BrowserHostKeyTrustDeps } from "@psi/transport/browserSsh/browserHostKeyTrust";
import type { SFTPConnectionConfig } from "@alcove/core";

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

function deps(
  answers: { confirm?: boolean; entered?: string } = {},
): BrowserHostKeyTrustDeps {
  return {
    probe: vi.fn(() =>
      Promise.resolve({ fingerprint: PRESENTED, keyType: "ssh-ed25519" }),
    ),
    confirmPresentedKey: vi.fn(() => Promise.resolve(answers.confirm ?? false)),
    enterServerFingerprint: vi.fn(() => Promise.resolve(answers.entered)),
  };
}

describe("establishBrowserHostKeyTrust", () => {
  test.each([
    ["a lone file reference", "@host_key.txt"],
    ["a file reference beside a valid pin", [PUBLISHED, "@host_key.txt"]],
  ])("refuses %s before reaching the server", async (_name, pin) => {
    const steps = deps({ confirm: true, entered: PUBLISHED });
    await expect(
      establishBrowserHostKeyTrust(
        sftpConnection(pin),
        { attended: true, relay: "own" },
        steps,
      ),
    ).rejects.toThrow(
      new UsageError(
        "The server's host key fingerprint is given as a file reference, " +
          "which the browser cannot read. Enter the fingerprint itself, a " +
          "SHA256: value, in the exchange's connection settings, then run " +
          "the exchange again.",
      ),
    );
    expect(steps.probe).not.toHaveBeenCalled();
    expect(steps.enterServerFingerprint).not.toHaveBeenCalled();
  });

  test("leaves a pinned connection as it is and asks nothing", async () => {
    const steps = deps();
    const connection = sftpConnection(PUBLISHED);
    const trust = await establishBrowserHostKeyTrust(
      connection,
      { attended: false, relay: "invitation" },
      steps,
    );
    expect(trust).toEqual({ connection });
    expect(steps.probe).not.toHaveBeenCalled();
    expect(steps.confirmPresentedKey).not.toHaveBeenCalled();
    expect(steps.enterServerFingerprint).not.toHaveBeenCalled();
  });

  test.each(["own", "invitation"] as const)(
    "refuses an unattended run with an empty pin list through the %s relay without reaching the server",
    async (relay) => {
      const steps = deps({ confirm: true, entered: PUBLISHED });
      await expect(
        establishBrowserHostKeyTrust(
          sftpConnection([]),
          { attended: false, relay },
          steps,
        ),
      ).rejects.toThrow(/host key is not pinned/);
      expect(steps.probe).not.toHaveBeenCalled();
      expect(steps.enterServerFingerprint).not.toHaveBeenCalled();
    },
  );

  test("takes the first-use route for an attended run with an empty pin list", async () => {
    const trust = await establishBrowserHostKeyTrust(
      sftpConnection([]),
      { attended: true, relay: "own" },
      deps({ confirm: true }),
    );
    expect(trust.newPin).toBe(PRESENTED);
    expect(trust.connection.server.hostKeyFingerprint).toBe(PRESENTED);
  });

  test.each(["own", "invitation"] as const)(
    "refuses an unattended first use through the %s relay without reaching the server",
    async (relay) => {
      const steps = deps({ confirm: true, entered: PUBLISHED });
      await expect(
        establishBrowserHostKeyTrust(
          sftpConnection(),
          { attended: false, relay },
          steps,
        ),
      ).rejects.toThrow(
        new UsageError(
          "The SFTP server's host key is not pinned, so a scheduled run " +
            "cannot check the server and did not connect. Open the exchange " +
            "and run it once to pin the server's host key.",
        ),
      );
      expect(steps.probe).not.toHaveBeenCalled();
    },
  );

  test("through the party's own relay, pins the presented key on a yes", async () => {
    const steps = deps({ confirm: true });
    const connection = sftpConnection();
    const trust = await establishBrowserHostKeyTrust(
      connection,
      { attended: true, relay: "own" },
      steps,
    );
    expect(steps.confirmPresentedKey).toHaveBeenCalledWith(
      { fingerprint: PRESENTED, keyType: "ssh-ed25519" },
      { host: "sftp.example.org" },
    );
    expect(trust.newPin).toBe(PRESENTED);
    expect(trust.connection.server.hostKeyFingerprint).toBe(PRESENTED);
    expect(connection.server.hostKeyFingerprint).toBeUndefined();
    expect(steps.enterServerFingerprint).not.toHaveBeenCalled();
  });

  test("through the party's own relay, names the server's port where the connection sets one", async () => {
    const steps = deps({ confirm: true });
    const connection = sftpConnection();
    await establishBrowserHostKeyTrust(
      { ...connection, server: { ...connection.server, port: 2222 } },
      { attended: true, relay: "own" },
      steps,
    );
    expect(steps.confirmPresentedKey).toHaveBeenCalledWith(expect.anything(), {
      host: "sftp.example.org",
      port: 2222,
    });
  });

  test("through the party's own relay, a no pins nothing", async () => {
    const refusal = establishBrowserHostKeyTrust(
      sftpConnection(),
      { attended: true, relay: "own" },
      deps({ confirm: false }),
    );
    await expect(refusal).rejects.toThrow(
      /was not trusted\. Check its fingerprint/,
    );
    await expect(refusal).rejects.toBeInstanceOf(
      BrowserHostKeyFirstUseRefusedError,
    );
  });

  test("through the invitation's relay, pins the entered fingerprint and never the presented key", async () => {
    const steps = deps({ confirm: true, entered: `  ${PUBLISHED}\n` });
    const trust = await establishBrowserHostKeyTrust(
      sftpConnection(),
      { attended: true, relay: "invitation" },
      steps,
    );
    expect(trust.newPin).toBe(PUBLISHED);
    expect(trust.connection.server.hostKeyFingerprint).toBe(PUBLISHED);
    expect(steps.probe).not.toHaveBeenCalled();
    expect(steps.confirmPresentedKey).not.toHaveBeenCalled();
  });

  test.each([
    ["nothing entered", undefined, /No host key fingerprint was entered/],
    ["a blank entry", "   ", /No host key fingerprint was entered/],
    [
      "a signing fingerprint",
      "Q".repeat(42) + "A",
      /is not a host key fingerprint/,
    ],
    [
      "a non-canonical last character",
      `SHA256:${"Q".repeat(42)}B`,
      /is not a host key fingerprint/,
    ],
  ])(
    "through the invitation's relay, refuses %s",
    async (_name, entered, message) => {
      const refusal = establishBrowserHostKeyTrust(
        sftpConnection(),
        { attended: true, relay: "invitation" },
        deps({ entered }),
      );
      await expect(refusal).rejects.toThrow(message);
      await expect(refusal).rejects.toBeInstanceOf(
        BrowserHostKeyFirstUseRefusedError,
      );
    },
  );
});

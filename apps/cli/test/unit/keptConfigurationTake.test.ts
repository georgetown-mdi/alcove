import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { UsageError } from "@alcove/errors/errors";
import { deriveHistoryVerifier } from "@alcove/session/rotationHistory";
import type { ConnectionConfig } from "@alcove/connection-settings/connection";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";

import { fileKeyStore } from "../../src/keyStore";
import {
  keyFileUnusableCauseOf,
  loadKeyFile,
  saveKeyFile,
} from "../../src/keyFile";
import {
  invitationRelayChange,
  keptSettingDifferences,
  openKeptKey,
  retainModeSettingsTaken,
  takenKeyContents,
  takenSecretExpires,
  writeKeptConfigurationTake,
  type KeptConfigurationTake,
} from "../../src/keptConfigurationTake";
import {
  exitCodeForError,
  renderFailureForOperator,
} from "../../src/util/exit";
import {
  CATALOG_STEP_PARTS,
  LOADED_KEY_FILE_PROBLEMS,
  withKeyFileProblem,
} from "../keyFileFaults";

const DAY = 86_400_000;
const NOW = Date.parse("2027-01-01T00:00:00.000Z");

describe("a kept key file that does not load", () => {
  let dir: string;
  let keyPath: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-kept-key-"));
    keyPath = path.join(dir, ".alcove.key");
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const STEPS = {
    malformed:
      "If your key file is elsewhere, name it with --key-file; otherwise " +
      "repair the key file (do not put an older copy in its place), or move " +
      "it aside if you cannot, then accept the invitation again.",
    "not-a-file":
      "If your key file is elsewhere, name it with --key-file; otherwise " +
      "move what is at that path aside, then accept the invitation again.",
    newer:
      "Run the newer version of Alcove that wrote the key file, then accept " +
      "the invitation again.",
    unreadable:
      "Give the user this process runs as permission to read the key file, " +
      "then accept the invitation again.",
  } as const;

  const kept = {} as ExchangeSpec;

  /** What the operator is shown of the failure `act` ends with. */
  async function shownOf(act: () => Promise<unknown>): Promise<string> {
    const err = await act().then(
      () => {
        throw new Error("the key file loaded");
      },
      (failure: unknown) => failure,
    );
    expect(exitCodeForError(err)).toBe(64);
    expect(keyFileUnusableCauseOf(err)).toBeDefined();
    return renderFailureForOperator(err);
  }

  function expectOneStep(shown: string, step: string): void {
    expect(shown.split("\n")[0]).toBe(
      `the key file at ${keyPath} could not be read, so this invitation ` +
        `cannot be taken into it. ${step}`,
    );
    for (const part of CATALOG_STEP_PARTS) expect(shown).not.toContain(part);
  }

  test.each(LOADED_KEY_FILE_PROBLEMS)(
    "%s: the acceptance states the one step for it",
    async (problem) => {
      await withKeyFileProblem(problem, keyPath, async () => {
        expectOneStep(
          await shownOf(() => openKeptKey(kept, "alcove.yaml", keyPath)),
          STEPS[problem],
        );
      });
    },
  );

  // Windows reports a path under a file as absent.
  test.skipIf(process.platform === "win32")(
    "missing, under a path that is a file: the acceptance asks for the key file's path",
    async () => {
      const file = path.join(dir, "file");
      fs.writeFileSync(file, "");
      keyPath = path.join(file, ".alcove.key");
      const shown = await shownOf(() =>
        openKeptKey(kept, "alcove.yaml", keyPath),
      );
      expectOneStep(
        shown,
        "Name the key file with --key-file, then accept the invitation again.",
      );
    },
  );

  test("an absent key file is no failure, so the acceptance can write one", async () => {
    const { current } = await openKeptKey(kept, "alcove.yaml", keyPath);
    expect(current).toBeUndefined();
  });

  test.each(LOADED_KEY_FILE_PROBLEMS)(
    "%s when the take is written: the same step, and nothing is written",
    async (problem) => {
      const writeRecords = vi.fn();
      const saveKey = vi.fn();
      await withKeyFileProblem(problem, keyPath, async () => {
        const take = {
          kept: {
            store: fileKeyStore(keyPath),
            current: { sharedSecret: generateSharedSecret() },
          },
        } as unknown as KeptConfigurationTake;
        expectOneStep(
          await shownOf(() =>
            writeKeptConfigurationTake({
              configPath: path.join(dir, "alcove.yaml"),
              take,
              writeRecords,
              saveKey,
              onRestoreFailure: vi.fn(),
            }),
          ),
          STEPS[problem],
        );
      });
      expect(writeRecords).not.toHaveBeenCalled();
      expect(saveKey).not.toHaveBeenCalled();
    },
  );
});

describe("retainModeSettingsTaken", () => {
  const sftp: ConnectionConfig = {
    channel: "sftp",
    server: { host: "sftp.example.org" },
  };

  test("is each retain-mode setting the configuration does not set, where the inviter keeps the files", () => {
    expect(retainModeSettingsTaken(sftp, true)).toEqual([
      "retain_files",
      "lockless_rendezvous",
      "timestamp_in_filename",
    ]);
    expect(
      retainModeSettingsTaken(
        { ...sftp, options: { locklessRendezvous: true } },
        true,
      ),
    ).toEqual(["retain_files", "timestamp_in_filename"]);
    expect(
      retainModeSettingsTaken(
        {
          ...sftp,
          options: {
            retainFiles: true,
            locklessRendezvous: true,
            timestampInFilename: true,
          },
        },
        true,
      ),
    ).toEqual([]);
  });

  test("is none where the inviter does not keep the files, or on webrtc", () => {
    expect(retainModeSettingsTaken(sftp, false)).toEqual([]);
    expect(
      retainModeSettingsTaken(
        { channel: "webrtc", server: { host: "peers.example.org" } },
        true,
      ),
    ).toEqual([]);
  });
});

describe("takenSecretExpires", () => {
  test("is the earlier of the invitation's expiry and the token_max_age_days bound", () => {
    const soon = new Date(NOW + 3_600_000).toISOString();
    const late = new Date(NOW + 30 * DAY).toISOString();
    expect(takenSecretExpires(soon, 7, NOW)).toBe(soon);
    expect(takenSecretExpires(late, 7, NOW)).toBe(
      new Date(NOW + 7 * DAY).toISOString(),
    );
  });

  test("is whichever one is set, and none where neither is", () => {
    const soon = new Date(NOW + 3_600_000).toISOString();
    expect(takenSecretExpires(soon, undefined, NOW)).toBe(soon);
    expect(takenSecretExpires(undefined, 2, NOW)).toBe(
      new Date(NOW + 2 * DAY).toISOString(),
    );
    expect(takenSecretExpires(undefined, undefined, NOW)).toBeUndefined();
  });

  test("refuses a bound outside the representable range as a usage error", () => {
    expect(() => takenSecretExpires(undefined, 1e12, NOW)).toThrow(UsageError);
  });
});

describe("takenKeyContents", () => {
  test("keeps the new secret and expiry, adds the retired secret's verifier first, records the new invitation, and drops the rest", async () => {
    const retired = generateSharedSecret();
    const older = await deriveHistoryVerifier(generateSharedSecret());
    const taken = generateSharedSecret();
    const expires = new Date(NOW + DAY).toISOString();
    const retiredExpires = new Date(NOW + 2 * DAY).toISOString();
    const next = await takenKeyContents({
      current: {
        sharedSecret: retired,
        expires: retiredExpires,
        previousSharedSecret: generateSharedSecret(),
        rotationInFlightSince: new Date(NOW).toISOString(),
        relayRegistrationPendingSince: new Date(NOW).toISOString(),
        rotationHistory: [{ verifier: older }],
        invitationVerifier: await deriveHistoryVerifier(generateSharedSecret()),
      },
      sharedSecret: taken,
      expires,
      now: NOW,
    });
    expect(next).toEqual({
      sharedSecret: taken,
      expires,
      rotationHistory: [
        {
          verifier: await deriveHistoryVerifier(retired),
          expires: retiredExpires,
        },
        { verifier: older },
      ],
      invitationVerifier: await deriveHistoryVerifier(taken),
    });
  });

  test("prunes a retired secret whose expiry has passed", async () => {
    const next = await takenKeyContents({
      current: {
        sharedSecret: generateSharedSecret(),
        expires: new Date(NOW - DAY).toISOString(),
      },
      sharedSecret: generateSharedSecret(),
      expires: undefined,
      now: NOW,
    });
    expect(next.rotationHistory).toBeUndefined();
    expect(next.expires).toBeUndefined();
  });
});

describe("keptSettingDifferences", () => {
  const sftp: ConnectionConfig = {
    channel: "sftp",
    server: { host: "SFTP.example.org", path: "/drop" },
    sftpRelay: "wss://relay.example.org/sftp",
  };

  test("names nothing where the invitation names the same server, port, folder and relay", () => {
    expect(
      keptSettingDifferences(sftp, {
        channel: "sftp",
        host: "sftp.example.org",
        port: 22,
        path: "/drop",
        relayUrl: "wss://relay.example.org/sftp",
      }),
    ).toEqual([]);
    expect(keptSettingDifferences(sftp, undefined)).toEqual([]);
  });

  test("names a different port, folder pair and relay, keeping the configuration's own text", () => {
    expect(
      keptSettingDifferences(sftp, {
        channel: "sftp",
        host: "sftp.example.org",
        port: 2222,
        inboundPath: "/in",
        outboundPath: "/out",
        relayUrl: "wss://other.example.org/sftp",
      }).map(({ setting, kept }) => [setting, kept]),
    ).toEqual([
      ["sftpServer", "SFTP.example.org"],
      ["folder", "/drop"],
      ["sftpRelay", "wss://relay.example.org/sftp"],
    ]);
  });

  test("names a different coordination server on a webrtc connection", () => {
    const webrtc: ConnectionConfig = {
      channel: "webrtc",
      server: { host: "peer.example.org", path: "/psi" },
    };
    expect(
      keptSettingDifferences(webrtc, {
        channel: "webrtc",
        host: "peer.example.org",
        path: "/psi",
      }),
    ).toEqual([]);
    expect(
      keptSettingDifferences(webrtc, {
        channel: "webrtc",
        host: "other.example.org",
        path: "/psi",
      }),
    ).toEqual([
      {
        setting: "coordinationServer",
        invitation: "other.example.org/psi",
        kept: "peer.example.org/psi",
      },
    ]);
  });

  const coordinationDifferences = (
    keptServer: { port?: number; path?: string; secure?: boolean },
    invited: { port?: number; path?: string },
  ) =>
    keptSettingDifferences(
      {
        channel: "webrtc",
        server: { host: "peer.example.org", ...keptServer },
      },
      { channel: "webrtc", host: "peer.example.org", ...invited },
    );

  test.each([
    ["the default port, written in the configuration", { port: 443 }, {}],
    ["the default port, written in the invitation", {}, { port: 443 }],
    ["the default path, written in the configuration", { path: "/" }, {}],
    ["the default path, written in the invitation", {}, { path: "/" }],
    [
      "a trailing slash in the configuration",
      { path: "/psi/" },
      { path: "/psi" },
    ],
    ["a trailing slash in the invitation", { path: "/psi" }, { path: "/psi/" }],
    ["a plaintext port left to its default", { secure: false }, {}],
    [
      "the plaintext default port, written in the invitation",
      { secure: false },
      { port: 80 },
    ],
  ])("names no other coordination server for %s", (_, keptServer, invited) => {
    expect(coordinationDifferences(keptServer, invited)).toEqual([]);
  });

  test.each([
    [
      "the TLS default port against a plaintext configuration",
      { secure: false },
      { port: 443 },
      "peer.example.org:443",
      "peer.example.org",
    ],
    [
      "another port in the configuration",
      { port: 8443 },
      {},
      "peer.example.org",
      "peer.example.org:8443",
    ],
    [
      "another port in the invitation",
      { path: "/psi" },
      { port: 8443, path: "/psi" },
      "peer.example.org:8443/psi",
      "peer.example.org/psi",
    ],
    [
      "a second trailing slash",
      { path: "/psi//" },
      { path: "/psi" },
      "peer.example.org/psi",
      "peer.example.org/psi//",
    ],
  ])(
    "names another coordination server for %s",
    (_, keptServer, invited, invitationText, keptText) => {
      expect(coordinationDifferences(keptServer, invited)).toEqual([
        {
          setting: "coordinationServer",
          invitation: invitationText,
          kept: keptText,
        },
      ]);
    },
  );

  test("compares no folder of a shared-folder connection", () => {
    expect(
      keptSettingDifferences(
        { channel: "filedrop", path: "/mnt/share" },
        { channel: "filedrop", path: "exchange" },
      ),
    ).toEqual([]);
  });
});

describe("invitationRelayChange", () => {
  const relay = { turn: ["turn:relay.example.org:3478"] };

  test("is set or removed only on a webrtc connection whose relay changes", () => {
    const webrtc: ConnectionConfig = {
      channel: "webrtc",
      server: { host: "peer.example.org" },
    };
    expect(invitationRelayChange(webrtc, relay)).toBe("set");
    expect(invitationRelayChange(webrtc, undefined)).toBeUndefined();
    expect(
      invitationRelayChange({ ...webrtc, invitationRelay: relay }, relay),
    ).toBeUndefined();
    expect(
      invitationRelayChange({ ...webrtc, invitationRelay: relay }, undefined),
    ).toBe("removed");
    expect(
      invitationRelayChange(
        { channel: "sftp", server: { host: "sftp.example.org" } },
        relay,
      ),
    ).toBeUndefined();
  });
});

describe("writeKeptConfigurationTake", () => {
  let dir: string;
  let configPath: string;
  let keyPath: string;
  const CONFIG = "linkage_terms: {}\n";

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-kept-take-"));
    configPath = path.join(dir, "alcove.yaml");
    keyPath = path.join(dir, ".alcove.key");
    fs.writeFileSync(configPath, CONFIG);
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function takeOver(current: string): KeptConfigurationTake {
    const store = fileKeyStore(keyPath);
    return {
      kept: { store, current: { sharedSecret: current } },
      next: { sharedSecret: generateSharedSecret() },
      keptSettings: [],
    };
  }

  test("writes the records, then the key", async () => {
    const current = generateSharedSecret();
    saveKeyFile(keyPath, { sharedSecret: current });
    const take = takeOver(current);
    await writeKeptConfigurationTake({
      configPath,
      take,
      writeRecords: () => fs.writeFileSync(configPath, "changed\n"),
      saveKey: (store, next) => store.save(next),
      onRestoreFailure: () => {},
    });
    expect(fs.readFileSync(configPath, "utf8")).toBe("changed\n");
    expect(loadKeyFile(keyPath)?.sharedSecret).toBe(take.next.sharedSecret);
  });

  test("refuses a key whose secret changed since it was read, writing nothing", async () => {
    const take = takeOver(generateSharedSecret());
    const since = generateSharedSecret();
    saveKeyFile(keyPath, { sharedSecret: since });
    const writeRecords = vi.fn();
    const saveKey = vi.fn();
    await expect(
      writeKeptConfigurationTake({
        configPath,
        take,
        writeRecords,
        saveKey,
        onRestoreFailure: () => {},
      }),
    ).rejects.toThrow("changed after this acceptance read it");
    expect(writeRecords).not.toHaveBeenCalled();
    expect(saveKey).not.toHaveBeenCalled();
    expect(fs.readFileSync(configPath, "utf8")).toBe(CONFIG);
    expect(loadKeyFile(keyPath)?.sharedSecret).toBe(since);
  });

  test("writes the configuration back as it was where the key write fails", async () => {
    const current = generateSharedSecret();
    saveKeyFile(keyPath, { sharedSecret: current });
    const failure = new Error("key write failed");
    await expect(
      writeKeptConfigurationTake({
        configPath,
        take: takeOver(current),
        writeRecords: () => fs.writeFileSync(configPath, "changed\n"),
        saveKey: () => Promise.reject(failure),
        onRestoreFailure: () => {},
      }),
    ).rejects.toBe(failure);
    expect(fs.readFileSync(configPath, "utf8")).toBe(CONFIG);
    expect(loadKeyFile(keyPath)?.sharedSecret).toBe(current);
  });

  test("reports a write back that fails, then raises the first error", async () => {
    const current = generateSharedSecret();
    saveKeyFile(keyPath, { sharedSecret: current });
    const failure = new Error("key write failed");
    const onRestoreFailure = vi.fn();
    await expect(
      writeKeptConfigurationTake({
        configPath,
        take: takeOver(current),
        // The records leave a directory where the file was, which the write
        // back cannot replace.
        writeRecords: () => {
          fs.rmSync(configPath);
          fs.mkdirSync(configPath);
        },
        saveKey: () => Promise.reject(failure),
        onRestoreFailure,
      }),
    ).rejects.toBe(failure);
    expect(onRestoreFailure).toHaveBeenCalledTimes(1);
  });
});

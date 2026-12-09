import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import { getDefaultLinkageTerms, snakeizeKeys } from "@alcove/core";

import {
  AcceptanceRefusedError,
  CONFIGURATION_CHANGED_SINCE_OPENED_MESSAGE,
  CONFIGURATION_TERMS_APPLY_MESSAGE,
  EXCHANGE_RUNNING_SAVE_MESSAGE,
  HAND_BACK_CHANNEL_MESSAGE,
  JobManager,
  MountedSigningIdentityMismatchError,
  OpenedConfigurationNotRunnableError,
  SignalingServerChangedError,
  SignalingServerUnavailableError,
} from "@jobs/jobManager";
import {
  JOB_FILE_NAMES,
  SIGNING_IDENTITY_FILE_NAME,
  jobCreateIntentSchema,
} from "@jobContract/intentSchemas";
import { HANDOFF_SIGNING_IDENTITY_PLACEHOLDER } from "@jobContract/handoffBindPaths";
import { WorkingFolderFilesRefusedError } from "@jobs/workingFolderExchangeFiles";
import { partnerCertificatePinnedNotice } from "@jobs/partnerPinNotice";
import { signingIdentityPath } from "@jobs/signingIdentity";

import {
  STUB_CLI_PATH,
  STUB_CONFIG_FILE_TOKEN,
  TEST_ACCEPTED_INVITATION,
  TEST_INVITE_INPUT_NAME,
  TEST_SIGNALING_ADDRESS,
  TEST_SIGNALING_SERVER,
  VALID_SHARED_SECRET,
  acceptStubEnv,
  inviteInputDir,
  trackScratchDirs,
  validWebrtcAcceptanceIntent,
  validWebrtcIntent,
} from "../../utils/jobFixtures";

import type { ComposedJobSigningChoice } from "@jobContract/intentSchemas";
import type { JobRecord } from "@jobs/jobManager";

// A console WebRTC acceptance runs `alcove accept`, which writes its
// alcove.yaml and .alcove.key into the working folder, then runs the CLI on
// them, which rotates the key in place. A retry runs over them only while
// their bytes are the ones this console recorded.

const OTHER_INVITATION = "T3RoZXItaW52aXRhdGlvbg";
const ORIGINAL_KEY = JSON.stringify({ sharedSecret: VALID_SHARED_SECRET });
const ROTATED_KEY = JSON.stringify({ sharedSecret: "C".repeat(42) + "A" });
const ADOPTED_FINGERPRINT = "E".repeat(42) + "A";

const HANDSHAKE = {
  v: 1,
  type: "stage",
  id: "confirming protocol",
  label: "Confirming protocol",
};
const DROPPED = {
  v: 1,
  type: "error",
  category: "exchange",
  message: "the connection to the partner dropped",
};
const RESULT = { v: 1, type: "result", resultWritten: true };

const { scratchDir, cleanup } = trackScratchDirs();
const managers: Array<JobManager> = [];

afterEach(async () => {
  for (const manager of managers.splice(0)) await manager.shutdown();
  cleanup();
});

async function managerFor(
  childEnv: Record<string, string>,
  dataRoot = scratchDir("webrtc-folder"),
): Promise<{ manager: JobManager; dataRoot: string }> {
  const manager = new JobManager({
    dataRoot,
    jobInputDir: inviteInputDir(scratchDir),
    binaryPath: STUB_CLI_PATH,
    childEnv: { ...acceptStubEnv(), ...childEnv },
  });
  managers.push(manager);
  await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
  return { manager, dataRoot };
}

/** The record of job `id` once its child has exited. */
async function exited(manager: JobManager, id: string): Promise<JobRecord> {
  await vi.waitFor(() => expect(manager.getJob(id)?.terminal).not.toBeNull(), {
    timeout: 20_000,
  });
  return manager.getJob(id)!;
}

async function discard(manager: JobManager, id: string): Promise<void> {
  await manager.deleteJob(id);
  await vi.waitFor(() => expect(manager.occupiedSlotId()).toBeNull(), {
    timeout: 20_000,
  });
}

function configPathIn(dataRoot: string): string {
  return path.join(dataRoot, JOB_FILE_NAMES.config);
}

function keyPathIn(dataRoot: string): string {
  return path.join(dataRoot, JOB_FILE_NAMES.key);
}

function exchangeFilesIn(dataRoot: string): Array<string> {
  return fs
    .readdirSync(dataRoot)
    .filter(
      (name) => name === JOB_FILE_NAMES.config || name === JOB_FILE_NAMES.key,
    )
    .sort();
}

const BOTH_FILES = [JOB_FILE_NAMES.config, JOB_FILE_NAMES.key].sort();

function argvFlag(argvFile: string, flag: string): string {
  const argv = JSON.parse(fs.readFileSync(argvFile, "utf8")) as Array<string>;
  return argv[argv.indexOf(flag) + 1];
}

/** Where the stub records an `alcove config set` run. */
function configSetRecordFile(): string {
  return path.join(scratchDir("config-set"), "record.json");
}

/** What the stub recorded of an `alcove config set` run: its argv after the
 * binary, and the `--terms-file` it was given, with that file's mode. */
function configSetRecord(file: string): {
  argv: Array<string>;
  terms?: string;
  termsMode?: number;
} {
  return JSON.parse(fs.readFileSync(file, "utf8")) as {
    argv: Array<string>;
    terms?: string;
    termsMode?: number;
  };
}

async function refusalOf(
  manager: JobManager,
  invitation = TEST_ACCEPTED_INVITATION,
): Promise<unknown> {
  return manager
    .createJob(validWebrtcAcceptanceIntent({ invitation }))
    .catch((error: unknown) => error);
}

describe("when the run starts", () => {
  test("the pair is written owner-only into the working folder and the CLI runs on it", async () => {
    const argvFile = path.join(scratchDir("webrtc-argv"), "argv.json");
    const { manager, dataRoot } = await managerFor({
      STUB_ARGV_FILE: argvFile,
      STUB_FD3_EVENTS: JSON.stringify([]),
    });
    const id = await manager.createJob(validWebrtcAcceptanceIntent());
    await exited(manager, id);
    expect(fs.readFileSync(keyPathIn(dataRoot), "utf8")).toBe(ORIGINAL_KEY);
    for (const file of [configPathIn(dataRoot), keyPathIn(dataRoot)])
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(argvFlag(argvFile, "--config-file")).toBe(configPathIn(dataRoot));
    expect(argvFlag(argvFile, "--key-file")).toBe(keyPathIn(dataRoot));
    expect(fs.readdirSync(path.join(dataRoot, id))).not.toContain(
      JOB_FILE_NAMES.key,
    );
  });

  test.each([JOB_FILE_NAMES.config, JOB_FILE_NAMES.key])(
    "a file or a link already at %s refuses the run and nothing is written",
    async (name) => {
      const { manager, dataRoot } = await managerFor({
        STUB_FD3_EVENTS: JSON.stringify([]),
      });
      const outside = scratchDir("webrtc-outside");
      const live = path.join(outside, "live");
      fs.writeFileSync(live, "the operator's file\n");
      const plant: Array<(at: string) => void> = [
        (at) => fs.writeFileSync(at, "another exchange's file\n"),
        (at) => fs.symlinkSync(live, at),
        (at) => fs.symlinkSync(path.join(outside, "dangling"), at),
      ];
      for (const planted of plant) {
        planted(path.join(dataRoot, name));
        const refusal = await refusalOf(manager);
        expect(refusal).toBeInstanceOf(WorkingFolderFilesRefusedError);
        expect(refusal).toMatchObject({
          fault: "present",
          heldByConsoleExchange: false,
        });
        expect(fs.readdirSync(dataRoot)).toEqual([name]);
        expect(manager.occupiedSlotId()).toBeNull();
        fs.rmSync(path.join(dataRoot, name));
      }
      expect(fs.readFileSync(live, "utf8")).toBe("the operator's file\n");
      expect(fs.readdirSync(outside)).toEqual(["live"]);
    },
  );
});

describe("before the handshake", () => {
  test("a failed run leaves its pair, and discarding it removes the unchanged pair", async () => {
    const { manager, dataRoot } = await managerFor({
      STUB_FD3_EVENTS: JSON.stringify([DROPPED]),
      STUB_EXIT_CODE: "69",
    });
    const id = await manager.createJob(validWebrtcAcceptanceIntent());
    await exited(manager, id);
    expect(exchangeFilesIn(dataRoot)).toEqual(BOTH_FILES);

    await discard(manager, id);
    expect(fs.readdirSync(dataRoot)).toEqual([]);
    const fresh = await manager.createJob(
      validWebrtcAcceptanceIntent({ invitation: OTHER_INVITATION }),
    );
    await exited(manager, fresh);
    expect(exchangeFilesIn(dataRoot)).toEqual(BOTH_FILES);
  });

  test("a run discarded while it waits removes its unchanged pair once it has stopped", async () => {
    const { manager, dataRoot } = await managerFor({
      STUB_FD3_EVENTS: JSON.stringify([]),
      STUB_DELAY_MS: "5000",
    });
    const id = await manager.createJob(validWebrtcAcceptanceIntent());
    await discard(manager, id);
    expect(fs.readdirSync(dataRoot)).toEqual([]);
  });

  test("discarding leaves a pair whose bytes changed since the run wrote it", async () => {
    const { manager, dataRoot } = await managerFor({
      STUB_FD3_EVENTS: JSON.stringify([DROPPED]),
      STUB_EXIT_CODE: "69",
    });
    const id = await manager.createJob(validWebrtcAcceptanceIntent());
    await exited(manager, id);
    fs.appendFileSync(configPathIn(dataRoot), "# the operator's note\n");
    const config = fs.readFileSync(configPathIn(dataRoot), "utf8");

    await discard(manager, id);
    expect(exchangeFilesIn(dataRoot)).toEqual(BOTH_FILES);
    expect(fs.readFileSync(configPathIn(dataRoot), "utf8")).toBe(config);
    expect(fs.readFileSync(keyPathIn(dataRoot), "utf8")).toBe(ORIGINAL_KEY);
  });

  test("a retry runs over the pair the run changed without rotating the key", async () => {
    const argvFile = path.join(scratchDir("webrtc-argv"), "argv.json");
    const { manager, dataRoot } = await managerFor({
      STUB_PARTNER_PIN: ADOPTED_FINGERPRINT,
      STUB_ARGV_FILE: argvFile,
      STUB_FD3_EVENTS: JSON.stringify([DROPPED]),
      STUB_EXIT_CODE: "69",
    });
    const first = await manager.createJob(validWebrtcAcceptanceIntent());
    await exited(manager, first);
    await discard(manager, first);
    expect(exchangeFilesIn(dataRoot)).toEqual(BOTH_FILES);

    const retry = await manager.createJob(validWebrtcAcceptanceIntent());
    await exited(manager, retry);
    expect(argvFlag(argvFile, "--config-file")).toBe(configPathIn(dataRoot));
    expect(argvFlag(argvFile, "--key-file")).toBe(keyPathIn(dataRoot));
    expect(fs.readFileSync(keyPathIn(dataRoot), "utf8")).toBe(ORIGINAL_KEY);
  });
});

describe("the run's allowed relays", () => {
  test("are written into the pair's alcove.yaml, which a retry runs over as the run left it", async () => {
    const argvFile = path.join(scratchDir("webrtc-argv"), "argv.json");
    const { manager, dataRoot } = await managerFor({
      STUB_PARTNER_PIN: ADOPTED_FINGERPRINT,
      STUB_ARGV_FILE: argvFile,
      STUB_FD3_EVENTS: JSON.stringify([DROPPED]),
      STUB_EXIT_CODE: "69",
    });
    const intent = validWebrtcAcceptanceIntent({
      allowedRelays: ["relay.example.org"],
    });
    const first = await manager.createJob(intent);
    await exited(manager, first);
    const config = fs.readFileSync(configPathIn(dataRoot), "utf8");
    expect(
      (parseYaml(config) as { connection: Record<string, unknown> }).connection
        .allowed_relays,
    ).toEqual(["relay.example.org"]);
    await discard(manager, first);

    const retry = await manager.createJob(intent);
    await exited(manager, retry);
    expect(argvFlag(argvFile, "--config-file")).toBe(configPathIn(dataRoot));
    expect(fs.readFileSync(configPathIn(dataRoot), "utf8")).toBe(config);
  });

  /** A manager whose first run, stating `allowedRelays`, rotated the key and
   * failed, then was discarded, so the pair stays held for a retry. The
   * stub never writes the configuration. */
  async function afterRunWithAllowedRelays(
    allowedRelays: Array<string> | undefined,
  ): Promise<{ manager: JobManager; dataRoot: string }> {
    const prepared = await managerFor({
      STUB_KEY_FILE: ROTATED_KEY,
      STUB_FD3_EVENTS: JSON.stringify([HANDSHAKE, DROPPED]),
      STUB_EXIT_CODE: "69",
    });
    const first = await prepared.manager.createJob(
      validWebrtcAcceptanceIntent({
        ...(allowedRelays !== undefined ? { allowedRelays } : {}),
      }),
    );
    await exited(prepared.manager, first);
    await discard(prepared.manager, first);
    return prepared;
  }

  function allowedRelaysIn(dataRoot: string): unknown {
    return (
      parseYaml(fs.readFileSync(configPathIn(dataRoot), "utf8")) as {
        connection: Record<string, unknown>;
      }
    ).connection.allowed_relays;
  }

  test("a retry with a changed list writes it into the held alcove.yaml before its run, every other line kept", async () => {
    const { manager, dataRoot } = await afterRunWithAllowedRelays([
      "relay.example.org",
    ]);
    const before = fs.readFileSync(configPathIn(dataRoot), "utf8");

    const retry = await manager.createJob(
      validWebrtcAcceptanceIntent({
        allowedRelays: ["other.example.org:443"],
      }),
    );
    expect(fs.readFileSync(configPathIn(dataRoot), "utf8")).toBe(
      before.replace("- relay.example.org\n", "- other.example.org:443\n"),
    );
    expect(fs.statSync(configPathIn(dataRoot)).mode & 0o777).toBe(0o600);
    await exited(manager, retry);
    await discard(manager, retry);

    // A retry committing no list removes the key, and still runs over the
    // pair the console rewrote.
    const cleared = await manager.createJob(validWebrtcAcceptanceIntent());
    expect(allowedRelaysIn(dataRoot)).toBeUndefined();
    await exited(manager, cleared);
    expect(exchangeFilesIn(dataRoot)).toEqual(BOTH_FILES);
  });

  test("a retry with an unchanged list leaves the held alcove.yaml byte for byte as it was", async () => {
    const { manager, dataRoot } = await afterRunWithAllowedRelays([
      "relay.example.org",
    ]);
    const before = fs.readFileSync(configPathIn(dataRoot));
    const inode = fs.statSync(configPathIn(dataRoot)).ino;

    const retry = await manager.createJob(
      validWebrtcAcceptanceIntent({
        allowedRelays: ["relay.example.org"],
      }),
    );
    expect(fs.readFileSync(configPathIn(dataRoot)).equals(before)).toBe(true);
    expect(fs.statSync(configPathIn(dataRoot)).ino).toBe(inode);
    await exited(manager, retry);
  });

  test("a retry that fails before its run leaves the rewritten alcove.yaml held for the next retry", async () => {
    const { manager, dataRoot } = await afterRunWithAllowedRelays([
      "relay.example.org",
    ]);
    // No child runs, so only the write itself records the new bytes.
    vi.spyOn(
      manager as unknown as { startJobInWorkdir: () => Promise<string> },
      "startJobInWorkdir",
    ).mockRejectedValueOnce(new Error("the run did not start"));
    const changed = validWebrtcAcceptanceIntent({
      allowedRelays: ["other.example.org:443"],
    });
    await expect(manager.createJob(changed)).rejects.toThrow(
      "the run did not start",
    );
    expect(allowedRelaysIn(dataRoot)).toEqual(["other.example.org:443"]);

    const retry = await manager.createJob(changed);
    await exited(manager, retry);
    expect(exchangeFilesIn(dataRoot)).toEqual(BOTH_FILES);
  });
});

describe("after the handshake", () => {
  const rotatingRun = {
    STUB_KEY_FILE: ROTATED_KEY,
    STUB_FD3_EVENTS: JSON.stringify([HANDSHAKE, DROPPED]),
    STUB_EXIT_CODE: "69",
  };

  /** A manager whose first run rotated the key and failed, then was
   * discarded. */
  async function afterRotatedRun(
    childEnv: Record<string, string> = {},
  ): Promise<{ manager: JobManager; dataRoot: string }> {
    const prepared = await managerFor({ ...rotatingRun, ...childEnv });
    const first = await prepared.manager.createJob(
      validWebrtcAcceptanceIntent(),
    );
    await exited(prepared.manager, first);
    await discard(prepared.manager, first);
    return prepared;
  }

  test("discarding the run leaves the rotated pair", async () => {
    const { dataRoot } = await afterRotatedRun();
    expect(exchangeFilesIn(dataRoot)).toEqual(BOTH_FILES);
    expect(fs.readFileSync(keyPathIn(dataRoot), "utf8")).toBe(ROTATED_KEY);
  });

  test("each retry of the same invitation runs over the pair as the last run left it", async () => {
    const argvFile = path.join(scratchDir("webrtc-argv"), "argv.json");
    const { manager, dataRoot } = await afterRotatedRun({
      STUB_ARGV_FILE: argvFile,
    });
    for (let attempt = 0; attempt < 2; attempt++) {
      fs.rmSync(argvFile, { force: true });
      const retry = await manager.createJob(validWebrtcAcceptanceIntent());
      await exited(manager, retry);
      expect(argvFlag(argvFile, "--config-file")).toBe(configPathIn(dataRoot));
      expect(argvFlag(argvFile, "--key-file")).toBe(keyPathIn(dataRoot));
      expect(fs.readdirSync(path.join(dataRoot, retry))).not.toContain(
        JOB_FILE_NAMES.key,
      );
      await discard(manager, retry);
      expect(fs.readFileSync(keyPathIn(dataRoot), "utf8")).toBe(ROTATED_KEY);
    }
  });

  test("a fresh invitation is refused while the folder holds the pair, naming the console's exchange", async () => {
    const { manager, dataRoot } = await afterRotatedRun();
    const refusal = await refusalOf(manager, OTHER_INVITATION);
    expect(refusal).toBeInstanceOf(WorkingFolderFilesRefusedError);
    expect(refusal).toMatchObject({
      fault: "present",
      heldByConsoleExchange: true,
    });
    expect(manager.occupiedSlotId()).toBeNull();

    // Moving the pair out of the folder lets the new exchange start.
    for (const name of exchangeFilesIn(dataRoot))
      fs.rmSync(path.join(dataRoot, name));
    const fresh = await manager.createJob(
      validWebrtcAcceptanceIntent({ invitation: OTHER_INVITATION }),
    );
    await exited(manager, fresh);
  });

  test.each([
    ["both files", true, true],
    ["the key file", false, true],
    ["the configuration", true, false],
  ])(
    "a retry over a pair with %s swapped in is refused, and the files keep their bytes",
    async (_, swapConfig, swapKey) => {
      const { manager, dataRoot } = await afterRotatedRun();
      // The operator moved the pair out and put another exchange's in its place.
      const otherConfig = "connection:\n  channel: filedrop\n";
      const otherKey = JSON.stringify({ sharedSecret: "D".repeat(42) + "A" });
      if (swapConfig) {
        fs.rmSync(configPathIn(dataRoot));
        fs.writeFileSync(configPathIn(dataRoot), otherConfig);
      }
      if (swapKey) {
        fs.rmSync(keyPathIn(dataRoot));
        fs.writeFileSync(keyPathIn(dataRoot), otherKey);
      }
      const config = fs.readFileSync(configPathIn(dataRoot), "utf8");
      const key = fs.readFileSync(keyPathIn(dataRoot), "utf8");

      const refusal = await refusalOf(manager);
      expect(refusal).toBeInstanceOf(WorkingFolderFilesRefusedError);
      expect(refusal).toMatchObject({
        fault: "present",
        heldByConsoleExchange: false,
      });
      expect(manager.occupiedSlotId()).toBeNull();
      expect(fs.readFileSync(configPathIn(dataRoot), "utf8")).toBe(config);
      expect(fs.readFileSync(keyPathIn(dataRoot), "utf8")).toBe(key);
    },
  );

  test("a retry after the console restarts is refused", async () => {
    const { dataRoot } = await afterRotatedRun();
    const { manager: restarted } = await managerFor(rotatingRun, dataRoot);
    const refusal = await refusalOf(restarted);
    expect(refusal).toMatchObject({
      fault: "present",
      heldByConsoleExchange: false,
    });
    expect(fs.readFileSync(keyPathIn(dataRoot), "utf8")).toBe(ROTATED_KEY);
  });

  test("the first-contact notice reads the pin back from the working folder's alcove.yaml", async () => {
    const { manager, dataRoot } = await managerFor({
      STUB_KEY_FILE: ROTATED_KEY,
      STUB_PARTNER_PIN: ADOPTED_FINGERPRINT,
      STUB_FD3_EVENTS: JSON.stringify([
        HANDSHAKE,
        {
          v: 1,
          type: "warning",
          source: "partnerCertificatePinned",
          message: `Pinned ${ADOPTED_FINGERPRINT} in ${STUB_CONFIG_FILE_TOKEN}.`,
        },
        RESULT,
      ]),
    });
    const id = await manager.createJob(
      validWebrtcAcceptanceIntent({ signing: { mode: "certificate" } }),
    );
    const record = await exited(manager, id);
    const notice = record.events
      .map((entry) => entry.event)
      .find((event) => event.type === "warning");
    expect(notice?.message).toBe(
      partnerCertificatePinnedNotice(ADOPTED_FINGERPRINT, true),
    );
    expect(notice?.message).not.toContain(dataRoot);
    expect(fs.readFileSync(configPathIn(dataRoot), "utf8")).toContain(
      ADOPTED_FINGERPRINT,
    );
  });

  test("a certificate-mode run's hand-off runs the working folder's alcove.yaml, which holds the pin, and offers no template without it", async () => {
    const { manager, dataRoot } = await managerFor({
      STUB_KEY_FILE: ROTATED_KEY,
      STUB_PARTNER_PIN: ADOPTED_FINGERPRINT,
      STUB_FD3_EVENTS: JSON.stringify([HANDSHAKE, RESULT]),
    });
    const id = await manager.createJob(
      validWebrtcAcceptanceIntent({ signing: { mode: "certificate" } }),
    );
    await exited(manager, id);
    expect(fs.readFileSync(configPathIn(dataRoot), "utf8")).toContain(
      ADOPTED_FINGERPRINT,
    );
    const handoff = manager.getJobHandoff(id);
    expect(handoff?.template).toEqual({
      kind: "workingFolder",
      argv: [
        "alcove",
        "exchange",
        "--log-file=exchange.log",
        TEST_INVITE_INPUT_NAME,
        "./",
      ],
    });
    expect(handoff?.keyFileBesideConfiguration).toBe(true);
    expect(handoff?.usedSigningIdentity).toBe(true);
    expect(JSON.stringify(handoff)).not.toContain("partner_fingerprint");
  });
});

describe("the coordination server the invitation names", () => {
  test("a pair naming another server is removed and refused, and the slot is free", async () => {
    const { manager, dataRoot } = await managerFor({
      ...acceptStubEnv({
        server: { ...TEST_SIGNALING_SERVER, host: "elsewhere.test" },
      }),
      STUB_FD3_EVENTS: JSON.stringify([]),
    });
    await expect(
      manager.createJob(validWebrtcAcceptanceIntent()),
    ).rejects.toBeInstanceOf(SignalingServerChangedError);
    expect(fs.readdirSync(dataRoot)).toEqual([]);
    expect(manager.occupiedSlotId()).toBeNull();
  });

  test("a console that holds no server refuses before alcove accept runs", async () => {
    const dataRoot = scratchDir("webrtc-no-server");
    const record = path.join(scratchDir("webrtc-accept"), "accept.json");
    const manager = new JobManager({
      dataRoot,
      jobInputDir: inviteInputDir(scratchDir),
      binaryPath: STUB_CLI_PATH,
      childEnv: { ...acceptStubEnv(), STUB_ACCEPT_RECORD_FILE: record },
    });
    managers.push(manager);
    await expect(
      manager.createJob(validWebrtcAcceptanceIntent()),
    ).rejects.toBeInstanceOf(SignalingServerUnavailableError);
    expect(fs.readdirSync(dataRoot)).toEqual([]);
    expect(fs.existsSync(record)).toBe(false);
  });
});

describe("alcove accept", () => {
  test("runs offline in the working folder over the invitation, this party's label and delimiter, and the mounted input", async () => {
    const record = path.join(scratchDir("webrtc-accept"), "accept.json");
    const inputs = inviteInputDir(scratchDir);
    const dataRoot = scratchDir("webrtc-folder");
    const manager = new JobManager({
      dataRoot,
      jobInputDir: inputs,
      binaryPath: STUB_CLI_PATH,
      childEnv: {
        ...acceptStubEnv(),
        STUB_ACCEPT_RECORD_FILE: record,
        STUB_FD3_EVENTS: JSON.stringify([]),
      },
    });
    managers.push(manager);
    await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
    const id = await manager.createJob(
      validWebrtcAcceptanceIntent({ csvDelimiter: ";" }),
    );
    await exited(manager, id);
    const accepted = JSON.parse(fs.readFileSync(record, "utf8")) as {
      argv: Array<string>;
      cwd: string;
      invitationPath: string;
      invitation: string;
    };
    expect(accepted.argv).toEqual([
      "accept",
      "--consent-to-terms",
      "--no-run",
      `--config-file=${configPathIn(dataRoot)}`,
      `--key-file=${keyPathIn(dataRoot)}`,
      "--identity=Accepting Org",
      "--csv-delimiter=;",
      `@${accepted.invitationPath}`,
      fs.realpathSync(path.join(inputs, TEST_INVITE_INPUT_NAME)),
    ]);
    expect(fs.realpathSync(accepted.cwd)).toBe(fs.realpathSync(dataRoot));
    expect(accepted.invitation).toBe(TEST_ACCEPTED_INVITATION);
    expect(path.dirname(accepted.invitationPath)).not.toBe(dataRoot);
    expect(fs.existsSync(path.dirname(accepted.invitationPath))).toBe(false);
  });

  test("this party's choices the command takes no flag for are set in the alcove.yaml it wrote, the rest kept", async () => {
    const { manager, dataRoot } = await managerFor({
      STUB_FD3_EVENTS: JSON.stringify([]),
    });
    const metadata = [
      {
        name: "ssn",
        type: "ssn" as const,
        role: "linkage" as const,
        isPayload: false,
      },
      {
        name: "notes",
        type: "other" as const,
        role: "ignored" as const,
        isPayload: true,
      },
    ];
    const id = await manager.createJob(
      validWebrtcAcceptanceIntent({
        deduplicate: true,
        metadata,
        includeMatchingKey: true,
      }),
    );
    await exited(manager, id);
    const config = fs.readFileSync(configPathIn(dataRoot), "utf8");
    const document = parseYaml(config) as Record<string, unknown> & {
      linkage_terms: Record<string, unknown>;
    };
    expect(document.linkage_terms.deduplicate).toBe(true);
    expect(document.linkage_terms.identity).toBe("Accepting Org");
    expect(document.expected_partner_deduplicate).toBe(false);
    expect(document.include_matching_key).toBe(true);
    expect(document.metadata).toEqual(snakeizeKeys(metadata));
    expect(config).toMatch(/^#/m);
    expect(fs.statSync(configPathIn(dataRoot)).mode & 0o777).toBe(0o600);
  });

  describe("of an invitation stating the inviter's signing fingerprint", () => {
    const INVITER_FINGERPRINT = "I".repeat(42) + "A";

    async function acceptedSigning(
      signing: NonNullable<
        Parameters<typeof validWebrtcAcceptanceIntent>[0]
      >["signing"],
    ): Promise<{ signing: unknown; dataRoot: string }> {
      const { manager, dataRoot } = await managerFor({
        ...acceptStubEnv({ inviterSigningFingerprint: INVITER_FINGERPRINT }),
        STUB_FD3_EVENTS: JSON.stringify([]),
      });
      const id = await manager.createJob(
        validWebrtcAcceptanceIntent({ signing }),
      );
      await exited(manager, id);
      const document = parseYaml(
        fs.readFileSync(configPathIn(dataRoot), "utf8"),
      ) as { signing?: unknown };
      return { signing: document.signing, dataRoot };
    }

    test("a signed acceptance keeps the pin alcove accept wrote", async () => {
      const { signing, dataRoot } = await acceptedSigning({
        mode: "certificate",
      });
      expect(signing).toEqual({
        mode: "certificate",
        identity_file: signingIdentityPath(dataRoot),
        partner_fingerprint: INVITER_FINGERPRINT,
      });
    });

    test("an unsigned acceptance leaves the block alcove accept wrote", async () => {
      const { signing } = await acceptedSigning({ mode: "none" });
      expect(signing).toEqual({
        mode: "none",
        partner_fingerprint: INVITER_FINGERPRINT,
      });
    });

    test("no partner pin on the intent replaces it, and the create schema refuses one", async () => {
      const entered: ComposedJobSigningChoice = {
        mode: "certificate",
        partnerFingerprint: "O".repeat(42) + "A",
      };
      expect(
        jobCreateIntentSchema.safeParse(
          validWebrtcAcceptanceIntent({ signing: entered }),
        ).success,
      ).toBe(false);
      const { signing } = await acceptedSigning(entered);
      expect(signing).toMatchObject({
        partner_fingerprint: INVITER_FINGERPRINT,
      });
    });
  });

  test("a refusal leaves nothing in the working folder and frees the slot for the next acceptance", async () => {
    const { manager, dataRoot } = await managerFor({
      STUB_ACCEPT_EXIT_CODE: "65",
      STUB_ACCEPT_STDERR: "error: the invitation has expired\n",
    });
    const refusal = await refusalOf(manager);
    expect(refusal).toBeInstanceOf(AcceptanceRefusedError);
    expect((refusal as AcceptanceRefusedError).cliMessage).toContain(
      "the invitation has expired",
    );
    expect((refusal as AcceptanceRefusedError).filesLeft).toEqual([]);
    expect(fs.readdirSync(dataRoot)).toEqual([]);
    expect(manager.occupiedSlotId()).toBeNull();
  });

  test("a pair alcove.yaml core refuses with this party's choices set is removed", async () => {
    const { manager, dataRoot } = await managerFor({
      STUB_ACCEPT_CONFIG: "connection:\n  channel: webrtc\n",
      STUB_FD3_EVENTS: JSON.stringify([]),
    });
    await expect(
      manager.createJob(validWebrtcAcceptanceIntent()),
    ).rejects.toThrow();
    expect(fs.readdirSync(dataRoot)).toEqual([]);
    expect(manager.occupiedSlotId()).toBeNull();
  });

  test("a discard while it runs stops it and leaves nothing", async () => {
    const pidFile = path.join(scratchDir("webrtc-accept"), "pid");
    const { manager, dataRoot } = await managerFor({
      STUB_ACCEPT_DELAY_MS: "10000",
      STUB_PID_FILE: pidFile,
    });
    const creating = manager.createJob(validWebrtcAcceptanceIntent());
    await vi.waitFor(() => expect(fs.existsSync(pidFile)).toBe(true), {
      timeout: 20_000,
    });
    await manager.shutdown();
    await expect(creating).rejects.toThrow();
    expect(fs.readdirSync(dataRoot)).toEqual([]);
  });
});

describe("a run of the webrtc configuration the operator opened", () => {
  /** The operator's own alcove.yaml, as the command line wrote it, over the
   * server the console holds unless `server` names another. */
  function operatorConfiguration(
    connection: Record<string, unknown> = {},
    settings: Record<string, unknown> = {},
  ): string {
    return stringifyYaml({
      connection: {
        channel: "webrtc",
        role: "acceptor",
        server: { host: "peers.test", path: "/psi/" },
        ...connection,
      },
      linkage_terms: snakeizeKeys(getDefaultLinkageTerms("County Health")),
      ...settings,
    });
  }

  /** A manager over a folder holding the operator's pair, opened. */
  async function opened(
    childEnv: Record<string, string>,
    connection: Record<string, unknown> = {},
    settings: Record<string, unknown> = {},
    dataRoot?: string,
  ): Promise<{ manager: JobManager; dataRoot: string }> {
    const prepared = await managerFor(childEnv, dataRoot);
    fs.writeFileSync(
      configPathIn(prepared.dataRoot),
      operatorConfiguration(connection, settings),
    );
    fs.writeFileSync(keyPathIn(prepared.dataRoot), ORIGINAL_KEY);
    prepared.manager.openMountedConfiguration();
    return prepared;
  }

  const openedRun = validWebrtcIntent({
    side: "acceptor",
    sharedSecret: undefined,
    mountedConfigurationOpened: true,
  });

  test("runs the folder's own files in place, and discarding it leaves both", async () => {
    const argvFile = path.join(scratchDir("webrtc-argv"), "argv.json");
    const { manager, dataRoot } = await opened({
      STUB_ARGV_FILE: argvFile,
      STUB_FD3_EVENTS: JSON.stringify([DROPPED]),
      STUB_EXIT_CODE: "69",
    });
    const before = fs.readFileSync(configPathIn(dataRoot), "utf8");
    const id = await manager.createJob(openedRun);
    await exited(manager, id);
    expect(argvFlag(argvFile, "--config-file")).toBe(configPathIn(dataRoot));
    expect(argvFlag(argvFile, "--key-file")).toBe(keyPathIn(dataRoot));
    await discard(manager, id);
    expect(fs.readFileSync(configPathIn(dataRoot), "utf8")).toBe(before);
    expect(fs.readFileSync(keyPathIn(dataRoot), "utf8")).toBe(ORIGINAL_KEY);
    const retry = await manager.createJob(openedRun);
    await exited(manager, retry);
  });

  test("runs a file naming another coordination server than the console's, naming none itself", async () => {
    const argvFile = path.join(scratchDir("webrtc-argv"), "argv.json");
    const { manager, dataRoot } = await opened(
      {
        STUB_ARGV_FILE: argvFile,
        STUB_FD3_EVENTS: JSON.stringify([DROPPED]),
        STUB_EXIT_CODE: "69",
      },
      { server: { host: "Elsewhere.Test", secure: false } },
    );
    manager.clearAuthoredSignalingServer();
    const id = await manager.createJob(
      validWebrtcIntent({
        side: "acceptor",
        sharedSecret: undefined,
        mountedConfigurationOpened: true,
        signalingServer: undefined,
      }),
    );
    await exited(manager, id);
    expect(argvFlag(argvFile, "--config-file")).toBe(configPathIn(dataRoot));
  });

  test("runs a file stating a relay in place, as the file states it", async () => {
    const argvFile = path.join(scratchDir("webrtc-argv"), "argv.json");
    const { manager, dataRoot } = await opened(
      {
        STUB_ARGV_FILE: argvFile,
        STUB_FD3_EVENTS: JSON.stringify([DROPPED]),
        STUB_EXIT_CODE: "69",
      },
      {
        role: "inviter",
        turn: [{ url: "turns:relay.example.org:5349" }],
        relay_registrar: {
          url: "https://registrar.example.org",
          exchange_id: "q3-linkage-7f2c",
        },
        allowed_relays: ["turn.example.org"],
      },
    );
    const before = fs.readFileSync(configPathIn(dataRoot), "utf8");
    const id = await manager.createJob(openedRun);
    await exited(manager, id);
    expect(argvFlag(argvFile, "--config-file")).toBe(configPathIn(dataRoot));
    expect(fs.readFileSync(configPathIn(dataRoot), "utf8")).toBe(before);
  });

  test("is refused once the file is gone", async () => {
    const { manager, dataRoot } = await opened({});
    fs.rmSync(configPathIn(dataRoot));
    await expect(manager.createJob(openedRun)).rejects.toBeInstanceOf(
      OpenedConfigurationNotRunnableError,
    );
  });

  describe("signed with a certificate", () => {
    const signedRun = validWebrtcIntent({
      side: "acceptor",
      sharedSecret: undefined,
      mountedConfigurationOpened: true,
      signing: { mode: "certificate" },
    });

    function signedBy(identityFile: string): Record<string, unknown> {
      return { signing: { mode: "certificate", identity_file: identityFile } };
    }

    test("is refused, converted or not, over a file signing with another identity than the console's", async () => {
      const { manager, dataRoot } = await opened(
        {},
        {},
        signedBy("/home/operator/.alcove/identity.json"),
      );
      const before = fs.readFileSync(configPathIn(dataRoot), "utf8");
      for (const intent of [
        signedRun,
        { ...signedRun, mountedConfigurationConverted: true },
      ])
        await expect(manager.createJob(intent)).rejects.toBeInstanceOf(
          MountedSigningIdentityMismatchError,
        );
      expect(fs.readFileSync(configPathIn(dataRoot), "utf8")).toBe(before);
      expect(manager.occupiedSlotId()).toBeNull();
    });

    test("is refused over a file naming the console's identity file by a relative path", async () => {
      const { manager } = await opened(
        {},
        {},
        signedBy(SIGNING_IDENTITY_FILE_NAME),
      );
      await expect(manager.createJob(signedRun)).rejects.toBeInstanceOf(
        MountedSigningIdentityMismatchError,
      );
    });

    test("runs a file signing with the console's own identity", async () => {
      const argvFile = path.join(scratchDir("webrtc-argv"), "argv.json");
      const dataRoot = scratchDir("webrtc-folder");
      const { manager } = await opened(
        {
          STUB_ARGV_FILE: argvFile,
          STUB_FD3_EVENTS: JSON.stringify([DROPPED]),
          STUB_EXIT_CODE: "69",
        },
        {},
        signedBy(signingIdentityPath(dataRoot)),
        dataRoot,
      );
      const id = await manager.createJob(signedRun);
      await exited(manager, id);
      expect(argvFlag(argvFile, "--config-file")).toBe(configPathIn(dataRoot));
    });

    /** The hand-back a Start with the signed receipt on sends. */
    const signedSave = {
      linkageTerms: getDefaultLinkageTerms("County Health"),
      signing: { mode: "certificate" as const },
    };

    test("a signed start over a file naming the hand-off's placeholder gives the console's identity, and answers the command's refusal", async () => {
      const dataRoot = scratchDir("webrtc-folder");
      const record = configSetRecordFile();
      const { manager } = await opened(
        {
          STUB_CONFIG_SET_RECORD_FILE: record,
          STUB_CONFIG_SET_EXIT_CODE: "64",
          STUB_CONFIG_SET_STDERR:
            "alcove: alcove.yaml already names a signing identity file\n",
        },
        {},
        {
          signing: {
            mode: "certificate",
            identity_file: HANDOFF_SIGNING_IDENTITY_PLACEHOLDER,
          },
        },
        dataRoot,
      );
      const before = fs.readFileSync(configPathIn(dataRoot), "utf8");
      const saved = await manager.handBackOpenedConfiguration(signedSave);
      expect(saved.kind).toBe("cli-refused");
      expect(configSetRecord(record).argv).toContain(
        `--identity-file=${signingIdentityPath(dataRoot)}`,
      );
      expect(fs.readFileSync(configPathIn(dataRoot), "utf8")).toBe(before);
    });

    test.each([
      ["names no signing block", {}],
      ["names no identity file", { signing: { mode: "none" } }],
    ])(
      "a signed start over a file that %s gives alcove config set the console's identity, and runs what it wrote",
      async (_label, settings) => {
        const dataRoot = scratchDir("webrtc-folder");
        const record = configSetRecordFile();
        const { manager } = await opened(
          {
            STUB_CONFIG_SET_RECORD_FILE: record,
            STUB_CONFIG_SET_CONTENT: operatorConfiguration(
              {},
              signedBy(signingIdentityPath(dataRoot)),
            ),
            STUB_FD3_EVENTS: JSON.stringify([DROPPED]),
            STUB_EXIT_CODE: "69",
          },
          {},
          settings,
          dataRoot,
        );
        expect(await manager.handBackOpenedConfiguration(signedSave)).toEqual({
          kind: "saved",
        });
        expect(configSetRecord(record).argv).toContain(
          `--identity-file=${signingIdentityPath(dataRoot)}`,
        );
        const id = await manager.createJob(signedRun);
        await exited(manager, id);
      },
    );

    test("a signed start gives alcove config set the secrets-mount identity the card holds", async () => {
      const dataRoot = scratchDir("webrtc-folder");
      const secretsDir = scratchDir("webrtc-secrets");
      fs.writeFileSync(path.join(secretsDir, "identity.json"), "{}\n");
      const identityPath = fs.realpathSync(
        path.join(secretsDir, "identity.json"),
      );
      const record = configSetRecordFile();
      const manager = new JobManager({
        dataRoot,
        jobSecretsDir: secretsDir,
        binaryPath: STUB_CLI_PATH,
        childEnv: {
          STUB_CONFIG_SET_RECORD_FILE: record,
          STUB_CONFIG_SET_CONTENT: operatorConfiguration(
            {},
            signedBy(identityPath),
          ),
          STUB_FD3_EVENTS: JSON.stringify([DROPPED]),
          STUB_EXIT_CODE: "69",
        },
      });
      managers.push(manager);
      fs.writeFileSync(configPathIn(dataRoot), operatorConfiguration());
      fs.writeFileSync(keyPathIn(dataRoot), ORIGINAL_KEY);
      manager.openMountedConfiguration();
      const identityLocation = {
        mount: "secrets" as const,
        subPath: ["identity.json"],
      };
      expect(
        await manager.handBackOpenedConfiguration({
          ...signedSave,
          signing: { mode: "certificate", identityLocation },
        }),
      ).toEqual({ kind: "saved" });
      expect(configSetRecord(record).argv).toContain(
        `--identity-file=${identityPath}`,
      );
      const id = await manager.createJob({
        ...signedRun,
        signing: { mode: "certificate", identityLocation },
      });
      await exited(manager, id);
    });

    test("a signed start over a file naming an identity file gives no identity", async () => {
      const record = configSetRecordFile();
      const { manager } = await opened(
        { STUB_CONFIG_SET_RECORD_FILE: record },
        {},
        { csv_delimiter: ";", ...signedBy("/home/operator/identity.json") },
      );
      await manager.handBackOpenedConfiguration(signedSave);
      expect(
        configSetRecord(record).argv.some((token) =>
          token.startsWith("--identity-file"),
        ),
      ).toBe(false);
    });

    test("is refused over a file signing with another identity, whatever the intent's signing says", async () => {
      const { manager, dataRoot } = await opened(
        {},
        {},
        signedBy("/home/operator/.alcove/identity.json"),
      );
      const before = fs.readFileSync(configPathIn(dataRoot), "utf8");
      await expect(
        manager.createJob({ ...signedRun, signing: { mode: "none" } }),
      ).rejects.toBeInstanceOf(MountedSigningIdentityMismatchError);
      expect(fs.readFileSync(configPathIn(dataRoot), "utf8")).toBe(before);
      expect(manager.occupiedSlotId()).toBeNull();
    });

    test("runs unsigned over a file signing with the console's own identity", async () => {
      const dataRoot = scratchDir("webrtc-folder");
      const { manager } = await opened(
        {
          STUB_FD3_EVENTS: JSON.stringify([DROPPED]),
          STUB_EXIT_CODE: "69",
        },
        {},
        signedBy(signingIdentityPath(dataRoot)),
        dataRoot,
      );
      const id = await manager.createJob({
        ...signedRun,
        signing: { mode: "none" },
      });
      await exited(manager, id);
    });
  });

  test("a partner terms change it stops on is applied to the file it ran", async () => {
    const { manager, dataRoot } = await opened({
      STUB_EXIT_CODE: "64",
      STUB_TERMS_PROPOSAL: "proposal",
      STUB_FD3_EVENTS: JSON.stringify([
        {
          v: 1,
          type: "error",
          category: "config",
          message: "this run is not attended.",
          termsChange: { proposalWritten: true, otherTerms: [] },
        },
      ]),
    });
    const id = await manager.createJob(openedRun);
    const record = await exited(manager, id);
    expect(record.termsProposal).toBe("available");
    expect(fs.existsSync(path.join(dataRoot, "alcove.proposed-terms"))).toBe(
      true,
    );
    const before = fs.readFileSync(configPathIn(dataRoot), "utf8");
    expect(await manager.applyTermsProposal(id)).toEqual({ kind: "applied" });
    expect(fs.readFileSync(configPathIn(dataRoot), "utf8")).not.toBe(before);
  });

  test("a save sent while a terms change is being applied is refused, and the apply's write is kept", async () => {
    const { manager, dataRoot } = await opened({
      STUB_EXIT_CODE: "64",
      STUB_TERMS_PROPOSAL: "proposal",
      STUB_APPLY_DELAY_MS: "300",
      STUB_FD3_EVENTS: JSON.stringify([
        {
          v: 1,
          type: "error",
          category: "config",
          message: "this run is not attended.",
          termsChange: { proposalWritten: true, otherTerms: [] },
        },
      ]),
    });
    const id = await manager.createJob(openedRun);
    await exited(manager, id);
    const applying = manager.applyTermsProposal(id);
    const save = {
      linkageTerms: getDefaultLinkageTerms("County Health"),
      csvDelimiter: ";",
      signing: { mode: "none" as const },
    };
    expect(await manager.handBackOpenedConfiguration(save)).toEqual({
      kind: "refused",
      message: CONFIGURATION_TERMS_APPLY_MESSAGE,
    });
    expect(await applying).toEqual({ kind: "applied" });
    const applied = fs.readFileSync(configPathIn(dataRoot), "utf8");
    expect(applied).toContain("# applied by the stub");
    expect(applied).not.toContain("csv_delimiter");
  });

  test("a save is refused while the run uses the file, and after it recorded a pin there", async () => {
    const { manager, dataRoot } = await opened({
      STUB_PARTNER_PIN: ADOPTED_FINGERPRINT,
      STUB_DELAY_MS: "300",
      STUB_FD3_EVENTS: JSON.stringify([HANDSHAKE, RESULT]),
    });
    const handBack = {
      linkageTerms: getDefaultLinkageTerms("County Health"),
      signing: { mode: "certificate" as const },
    };
    const id = await manager.createJob(openedRun);
    expect(await manager.handBackOpenedConfiguration(handBack)).toEqual({
      kind: "refused",
      message: EXCHANGE_RUNNING_SAVE_MESSAGE,
    });
    await exited(manager, id);
    const pinned = fs.readFileSync(configPathIn(dataRoot), "utf8");
    expect(pinned).toContain(ADOPTED_FINGERPRINT);
    expect(await manager.handBackOpenedConfiguration(handBack)).toEqual({
      kind: "refused",
      message: CONFIGURATION_CHANGED_SINCE_OPENED_MESSAGE,
      reason: "configuration-changed",
    });
    expect(fs.readFileSync(configPathIn(dataRoot), "utf8")).toBe(pinned);
  });

  test("opened again after a run recorded a pin, the next start leaves the pin and runs", async () => {
    const folder = scratchDir("webrtc-folder");
    const record = configSetRecordFile();
    const { manager, dataRoot } = await opened(
      {
        STUB_PARTNER_PIN: ADOPTED_FINGERPRINT,
        STUB_FD3_EVENTS: JSON.stringify([HANDSHAKE, RESULT]),
        STUB_CONFIG_SET_RECORD_FILE: record,
      },
      {},
      {
        signing: {
          mode: "certificate",
          identity_file: signingIdentityPath(folder),
        },
      },
      folder,
    );
    const first = await manager.createJob(openedRun);
    await exited(manager, first);
    await discard(manager, first);
    const pinned = fs.readFileSync(configPathIn(dataRoot), "utf8");
    manager.openMountedConfiguration();
    expect(
      await manager.handBackOpenedConfiguration({
        linkageTerms: getDefaultLinkageTerms("County Health"),
        signing: { mode: "certificate" },
      }),
    ).toEqual({ kind: "unchanged" });
    const { argv } = configSetRecord(record);
    expect(argv.some((token) => token.includes("fingerprint"))).toBe(false);
    expect(fs.readFileSync(configPathIn(dataRoot), "utf8")).toBe(pinned);
    const second = await manager.createJob(openedRun);
    await exited(manager, second);
  });

  test("a start that changes nothing leaves the operator's file and writes nothing beside it", async () => {
    const { manager, dataRoot } = await opened({});
    const before = fs.readFileSync(configPathIn(dataRoot), "utf8");
    const names = fs.readdirSync(dataRoot).sort();
    expect(
      await manager.handBackOpenedConfiguration({
        linkageTerms: getDefaultLinkageTerms("County Health"),
        signing: { mode: "none" },
      }),
    ).toEqual({ kind: "unchanged" });
    expect(fs.readFileSync(configPathIn(dataRoot), "utf8")).toBe(before);
    expect(fs.readdirSync(dataRoot).sort()).toEqual(names);
  });

  test("a save gives alcove config set the steps' terms in an owner-only file, removed once it exits, and the settings that changed", async () => {
    const record = configSetRecordFile();
    const { manager, dataRoot } = await opened({
      STUB_CONFIG_SET_RECORD_FILE: record,
    });
    const linkageTerms = {
      ...getDefaultLinkageTerms("County Health"),
      identity: "County Health West",
    };
    await manager.handBackOpenedConfiguration({
      linkageTerms,
      csvDelimiter: ";",
      signing: { mode: "none" },
    });
    const { argv, terms, termsMode } = configSetRecord(record);
    const termsToken = argv.at(-1)!;
    expect(argv).toEqual([
      "config",
      "set",
      `--config-file=${configPathIn(dataRoot)}`,
      "--csv-delimiter=;",
      termsToken,
    ]);
    expect(termsToken.startsWith("--terms-file=")).toBe(true);
    const termsPath = termsToken.slice("--terms-file=".length);
    expect(path.dirname(path.dirname(termsPath))).not.toBe(dataRoot);
    expect(fs.existsSync(path.dirname(termsPath))).toBe(false);
    expect(termsMode).toBe(0o600);
    expect(JSON.parse(terms!)).toEqual({
      linkage_terms: snakeizeKeys(linkageTerms),
      metadata: null,
      standardization: null,
    });
  });

  test("a save over a filedrop configuration is refused, running nothing", async () => {
    const record = configSetRecordFile();
    const { manager, dataRoot } = await managerFor({
      STUB_CONFIG_SET_RECORD_FILE: record,
    });
    fs.writeFileSync(
      configPathIn(dataRoot),
      stringifyYaml({
        connection: { channel: "filedrop", path: "/srv/exchange" },
        linkage_terms: snakeizeKeys(getDefaultLinkageTerms("County Health")),
      }),
    );
    manager.openMountedConfiguration();
    expect(
      await manager.handBackOpenedConfiguration({
        linkageTerms: getDefaultLinkageTerms("County Health"),
        signing: { mode: "none" },
      }),
    ).toEqual({ kind: "refused", message: HAND_BACK_CHANNEL_MESSAGE });
    expect(fs.existsSync(record)).toBe(false);
  });
});

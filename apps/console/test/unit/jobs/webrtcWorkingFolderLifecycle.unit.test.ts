import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";

import {
  AcceptanceFilesLeftError,
  AcceptanceRefusedError,
  InvitationNotHeldError,
  JobIntentUncomposableError,
  MountedSigningIdentityMismatchError,
  OpenedConfigurationNotRunnableError,
  SignalingServerChangedError,
  SignalingServerUnavailableError,
} from "@jobs/jobErrors";
import {
  CONFIGURATION_CHANGED_SINCE_OPENED_MESSAGE,
  CONFIGURATION_TERMS_APPLY_MESSAGE,
  EXCHANGE_RUNNING_SAVE_MESSAGE,
  HAND_BACK_CHANNEL_MESSAGE,
  JobManager,
} from "@jobs/jobManager";
import {
  JOB_FILE_NAMES,
  SIGNING_IDENTITY_FILE_NAME,
  jobCreateIntentSchema,
} from "@alcove/console-job-api/intentSchemas";
import { HANDOFF_SIGNING_IDENTITY_PLACEHOLDER } from "@alcove/printed-run-commands/handoffBindPaths";
import { partnerCertificatePinnedNotice } from "@jobs/partnerPinNotice";
import { signingIdentityPath } from "@jobs/signingIdentity";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import {
  OTHER_ACCEPTED_INVITATION,
  OTHER_INVITATION_REFERENCE,
  STUB_CLI_PATH,
  STUB_CONFIG_FILE_TOKEN,
  TEST_ACCEPTED_INVITATION,
  TEST_INVITATION_REFERENCE,
  TEST_INVITE_INPUT_NAME,
  TEST_SIGNALING_ADDRESS,
  TEST_SIGNALING_SERVER,
  VALID_SHARED_SECRET,
  acceptStubEnv,
  acceptedConfigDocument,
  holdTestInvitation,
  inviteInputDir,
  testHeldInvitations,
  validWebrtcAcceptanceIntent,
  validWebrtcIntent,
} from "../../utils/jobFixtures";

import type { ComposedJobSigningChoice } from "@alcove/console-job-api/intentSchemas";
import type { HeldInvitations } from "@jobs/heldInvitations";
import type { JobRecord } from "@jobs/jobManager";

// A console WebRTC acceptance runs `alcove accept`, which writes its
// alcove.yaml and .alcove.key into the working folder, then runs the CLI on
// them, which rotates the key in place. A retry runs over them only while
// their bytes are the ones this console recorded.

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

/** A manager over `dataRoot`, with the environment its stub children read,
 * which a test may change between one child and the next. */
async function managerFor(
  childEnv: Record<string, string>,
  dataRoot = scratchDir("webrtc-folder"),
): Promise<{
  manager: JobManager;
  dataRoot: string;
  env: Record<string, string>;
  heldInvitations: HeldInvitations;
}> {
  const env = { ...acceptStubEnv(), ...childEnv };
  const heldInvitations = testHeldInvitations();
  const manager = new JobManager({
    dataRoot,
    jobInputDir: inviteInputDir(scratchDir),
    binaryPath: STUB_CLI_PATH,
    heldInvitations,
    childEnv: env,
  });
  managers.push(manager);
  await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
  return { manager, dataRoot, env, heldInvitations };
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
  invitationReference = TEST_INVITATION_REFERENCE,
): Promise<unknown> {
  return manager
    .createJob(validWebrtcAcceptanceIntent({ invitationReference }))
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

  test("a file or a link already at .alcove.key alone is alcove accept's refusal, and the console leaves it as it is", async () => {
    const { manager, dataRoot } = await managerFor({
      STUB_FD3_EVENTS: JSON.stringify([]),
    });
    const outside = scratchDir("webrtc-outside");
    const live = path.join(outside, "live");
    fs.writeFileSync(live, "the operator's file\n");
    const plant: Array<(at: string) => void> = [
      (at) => fs.writeFileSync(at, "another exchange's file\n"),
      (at) => fs.symlinkSync(live, at),
    ];
    for (const planted of plant) {
      planted(keyPathIn(dataRoot));
      const refusal = await refusalOf(manager);
      expect(refusal).toBeInstanceOf(AcceptanceRefusedError);
      expect(refusal).toMatchObject({
        filesLeft: [],
        filesKept: [JOB_FILE_NAMES.key],
      });
      expect((refusal as AcceptanceRefusedError).cliMessage).toContain(
        "refusing to overwrite existing file",
      );
      expect(fs.readdirSync(dataRoot)).toEqual([JOB_FILE_NAMES.key]);
      expect(manager.occupiedSlotId()).toBeNull();
      fs.rmSync(keyPathIn(dataRoot));
    }
    expect(fs.readFileSync(live, "utf8")).toBe("the operator's file\n");
    expect(fs.readdirSync(outside)).toEqual(["live"]);
  });

  test("an alcove.yaml already there alone is the one alcove accept takes the invitation into, keeping its connection and settings", async () => {
    const record = configSetRecordFile();
    const { manager, dataRoot } = await managerFor({
      STUB_FD3_EVENTS: JSON.stringify([]),
      STUB_CONFIG_SET_RECORD_FILE: record,
    });
    // Another coordination server than the console holds, which the console
    // would refuse in a configuration it wrote itself.
    const kept = acceptedConfigDocument({
      server: { host: "signal.elsewhere.example", path: "/" },
    });
    fs.writeFileSync(configPathIn(dataRoot), kept);

    const id = await manager.createJob(
      validWebrtcAcceptanceIntent({ allowedRelays: ["relay.example.org"] }),
    );
    await exited(manager, id);
    expect(fs.readFileSync(configPathIn(dataRoot), "utf8")).toBe(kept);
    expect(fs.readFileSync(keyPathIn(dataRoot), "utf8")).toBe(ORIGINAL_KEY);
    expect(fs.existsSync(record)).toBe(false);

    await discard(manager, id);
    expect(exchangeFilesIn(dataRoot)).toEqual(BOTH_FILES);
    expect(fs.readFileSync(configPathIn(dataRoot), "utf8")).toBe(kept);
  });

  describe("a run that fails to start after alcove accept took the invitation into kept files", () => {
    // Valid YAML the stub keeps, which no exchange configuration parses as,
    // so the create fails after the acceptance.
    const UNRUNNABLE_CONFIG = "linkage_terms: 1\n";

    test("removes the key the accept wrote and keeps the alcove.yaml as it was", async () => {
      const { manager, dataRoot } = await managerFor({
        STUB_FD3_EVENTS: JSON.stringify([]),
      });
      fs.writeFileSync(configPathIn(dataRoot), UNRUNNABLE_CONFIG);
      await expect(
        manager.createJob(validWebrtcAcceptanceIntent()),
      ).rejects.toThrow();
      expect(exchangeFilesIn(dataRoot)).toEqual([JOB_FILE_NAMES.config]);
      expect(fs.readFileSync(configPathIn(dataRoot), "utf8")).toBe(
        UNRUNNABLE_CONFIG,
      );
      expect(manager.occupiedSlotId()).toBeNull();
    });

    test("removes nothing where both files were kept, and leaves what the take wrote into them", async () => {
      const { manager, dataRoot } = await managerFor({
        STUB_FD3_EVENTS: JSON.stringify([]),
        STUB_ACCEPT_KEY: ROTATED_KEY,
      });
      fs.writeFileSync(configPathIn(dataRoot), UNRUNNABLE_CONFIG);
      fs.writeFileSync(keyPathIn(dataRoot), ORIGINAL_KEY);
      await expect(
        manager.createJob(validWebrtcAcceptanceIntent()),
      ).rejects.toThrow();
      expect(exchangeFilesIn(dataRoot)).toEqual(BOTH_FILES);
      expect(
        parseYaml(fs.readFileSync(configPathIn(dataRoot), "utf8")),
      ).toEqual({ linkage_terms: 1, expected_partner_deduplicate: false });
      expect(fs.readFileSync(keyPathIn(dataRoot), "utf8")).toBe(ROTATED_KEY);
      expect(manager.occupiedSlotId()).toBeNull();
    });

    test("names the key in filesLeft where its removal fails", async () => {
      const { manager, dataRoot } = await managerFor({
        STUB_FD3_EVENTS: JSON.stringify([]),
      });
      fs.writeFileSync(configPathIn(dataRoot), UNRUNNABLE_CONFIG);
      const realRemove = fs.rmSync;
      const remove = vi
        .spyOn(fs, "rmSync")
        .mockImplementation((target, options) => {
          if (target === keyPathIn(dataRoot))
            throw new Error("the key cannot be removed");
          realRemove(target, options);
        });
      try {
        const failure = await manager
          .createJob(validWebrtcAcceptanceIntent())
          .catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(AcceptanceFilesLeftError);
        expect((failure as AcceptanceFilesLeftError).filesLeft).toEqual([
          JOB_FILE_NAMES.key,
        ]);
      } finally {
        remove.mockRestore();
      }
      expect(fs.readFileSync(configPathIn(dataRoot), "utf8")).toBe(
        UNRUNNABLE_CONFIG,
      );
      expect(manager.occupiedSlotId()).toBeNull();
    });
  });

  test("the hand-off of a run over a kept alcove.yaml states that file's signing, not the review's", async () => {
    const { manager, dataRoot } = await managerFor({
      STUB_FD3_EVENTS: JSON.stringify([HANDSHAKE, RESULT]),
    });
    const document = parseYaml(acceptedConfigDocument()) as Record<
      string,
      unknown
    >;
    fs.writeFileSync(
      configPathIn(dataRoot),
      stringifyYaml({
        ...document,
        signing: { mode: "certificate", identity_file: "./identity.pem" },
      }),
    );
    const id = await manager.createJob(validWebrtcAcceptanceIntent());
    await exited(manager, id);
    const handoff = manager.getJobHandoff(id);
    expect(handoff?.usedSigningIdentity).toBe(true);
    expect(handoff?.template.kind).toBe("workingFolder");
  });

  test("a create alcove accept took into kept files names them, and one into files it wrote names none", async () => {
    const kept = await managerFor({ STUB_FD3_EVENTS: JSON.stringify([]) });
    fs.writeFileSync(configPathIn(kept.dataRoot), acceptedConfigDocument());
    const over = await kept.manager.createJobWithFilesKept(
      validWebrtcAcceptanceIntent(),
    );
    expect(over.filesKept).toEqual([JOB_FILE_NAMES.config]);
    await exited(kept.manager, over.id);

    const fresh = await managerFor({ STUB_FD3_EVENTS: JSON.stringify([]) });
    const written = await fresh.manager.createJobWithFilesKept(
      validWebrtcAcceptanceIntent(),
    );
    expect(written.filesKept).toEqual([]);
    await exited(fresh.manager, written.id);
  });

  test("a failed alcove accept over a kept alcove.yaml removes the key it wrote and keeps the file", async () => {
    const pidFile = path.join(scratchDir("webrtc-accept"), "pid");
    const { manager, dataRoot } = await managerFor({
      STUB_ACCEPT_DELAY_MS: "10000",
      STUB_PID_FILE: pidFile,
    });
    const kept = acceptedConfigDocument();
    fs.writeFileSync(configPathIn(dataRoot), kept);
    const creating = manager.createJob(validWebrtcAcceptanceIntent());
    await vi.waitFor(
      () => {
        expect(fs.existsSync(pidFile)).toBe(true);
        expect(fs.existsSync(keyPathIn(dataRoot))).toBe(true);
      },
      { timeout: 20_000 },
    );
    await manager.shutdown();
    await expect(creating).rejects.toThrow("alcove accept did not complete");
    expect(fs.readdirSync(dataRoot)).toEqual([JOB_FILE_NAMES.config]);
    expect(fs.readFileSync(configPathIn(dataRoot), "utf8")).toBe(kept);
  });

  test("alcove accept over a kept alcove.yaml that leaves no usable key is refused, keeping the file and removing a key it wrote", async () => {
    const { manager, dataRoot, env } = await managerFor({
      STUB_FD3_EVENTS: JSON.stringify([]),
    });
    const kept = acceptedConfigDocument();
    for (const key of [undefined, "not a key file\n"]) {
      fs.writeFileSync(configPathIn(dataRoot), kept);
      if (key === undefined) delete env.STUB_ACCEPT_KEY;
      else env.STUB_ACCEPT_KEY = key;
      await expect(
        manager.createJob(validWebrtcAcceptanceIntent()),
      ).rejects.toThrow("alcove accept left no key file");
      expect(fs.readdirSync(dataRoot)).toEqual([JOB_FILE_NAMES.config]);
      expect(fs.readFileSync(configPathIn(dataRoot), "utf8")).toBe(kept);
      expect(manager.occupiedSlotId()).toBeNull();
    }
  });
});

describe("alcove accept over a kept alcove.yaml naming a key_store", () => {
  const KEY_STORE = {
    backend: "vault",
    address: "https://vault.example.org:8200",
    path: "alcove/county",
    auth: { method: "kubernetes", role: "alcove-county" },
  };

  test("saves the secret in the store and writes no key file, and the console starts the run and a retry over it", async () => {
    const argvFile = path.join(scratchDir("webrtc-argv"), "argv.json");
    const { manager, dataRoot } = await managerFor({
      STUB_ARGV_FILE: argvFile,
      STUB_FD3_EVENTS: JSON.stringify([DROPPED]),
      STUB_EXIT_CODE: "69",
    });
    fs.writeFileSync(
      configPathIn(dataRoot),
      stringifyYaml({
        ...(parseYaml(acceptedConfigDocument()) as Record<string, unknown>),
        key_store: KEY_STORE,
      }),
    );
    const id = await manager.createJob(validWebrtcAcceptanceIntent());
    await exited(manager, id);
    expect(exchangeFilesIn(dataRoot)).toEqual([JOB_FILE_NAMES.config]);
    expect(argvFlag(argvFile, "--config-file")).toBe(configPathIn(dataRoot));
    await discard(manager, id);
    expect(exchangeFilesIn(dataRoot)).toEqual([JOB_FILE_NAMES.config]);

    fs.rmSync(argvFile);
    const retry = await manager.createJob(validWebrtcAcceptanceIntent());
    await exited(manager, retry);
    expect(argvFlag(argvFile, "--config-file")).toBe(configPathIn(dataRoot));
    expect(
      JSON.parse(fs.readFileSync(argvFile, "utf8")) as Array<string>,
    ).not.toContain("accept");
    expect(exchangeFilesIn(dataRoot)).toEqual([JOB_FILE_NAMES.config]);
  });
});

describe("a run over a kept alcove.yaml records its receipt and pin from that file", () => {
  function keptWithSigning(signing: Record<string, unknown>): string {
    return stringifyYaml({
      ...(parseYaml(acceptedConfigDocument()) as Record<string, unknown>),
      signing,
    });
  }

  async function recordOver(
    kept: string,
    intent = validWebrtcAcceptanceIntent(),
  ): Promise<JobRecord> {
    const { manager, dataRoot } = await managerFor({
      STUB_FD3_EVENTS: JSON.stringify([]),
    });
    fs.writeFileSync(configPathIn(dataRoot), kept);
    return exited(manager, await manager.createJob(intent));
  }

  test("a kept file that signs requests a receipt where the intent asks for none", async () => {
    const record = await recordOver(
      keptWithSigning({ mode: "certificate", identity_file: "./identity.pem" }),
    );
    expect(record.receiptRequested).toBe(true);
    expect(record.partnerFingerprintPinnedAtCreation).toBe(false);
  });

  test("a kept file that does not sign requests no receipt where the intent signs", async () => {
    const record = await recordOver(
      acceptedConfigDocument(),
      validWebrtcAcceptanceIntent({ signing: { mode: "certificate" } }),
    );
    expect(record.receiptRequested).toBe(false);
  });

  test("a kept file holding a partner pin starts the run as no first contact", async () => {
    const record = await recordOver(
      acceptedConfigDocument({
        inviterSigningFingerprint: ADOPTED_FINGERPRINT,
      }),
    );
    expect(record.partnerFingerprintPinnedAtCreation).toBe(true);
    expect(record.receiptRequested).toBe(false);
  });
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
      validWebrtcAcceptanceIntent({
        invitationReference: OTHER_INVITATION_REFERENCE,
      }),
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
  /** The argv the last `alcove config set` child ran with, after the
   * binary. */
  function configSetArgvIn(record: string): Array<string> {
    return (
      JSON.parse(fs.readFileSync(record, "utf8")) as { argv: Array<string> }
    ).argv;
  }

  function configSetOf(dataRoot: string, ...tokens: Array<string>) {
    return [
      "config",
      "set",
      `--config-file=${configPathIn(dataRoot)}`,
      ...tokens,
    ];
  }

  test("are set by alcove config set on the accepted alcove.yaml, and a retry runs over the pair as the run left it", async () => {
    const argvFile = path.join(scratchDir("webrtc-argv"), "argv.json");
    const record = path.join(scratchDir("config-set-record"), "set.json");
    const { manager, dataRoot } = await managerFor({
      STUB_PARTNER_PIN: ADOPTED_FINGERPRINT,
      STUB_ARGV_FILE: argvFile,
      STUB_FD3_EVENTS: JSON.stringify([DROPPED]),
      STUB_EXIT_CODE: "69",
      STUB_CONFIG_SET_RECORD_FILE: record,
    });
    const intent = validWebrtcAcceptanceIntent({
      allowedRelays: ["relay.example.org", "other.example.org:443"],
    });
    const first = await manager.createJob(intent);
    await exited(manager, first);
    expect(configSetArgvIn(record)).toEqual(
      configSetOf(
        dataRoot,
        "connection.allowed_relays=relay.example.org,other.example.org:443",
      ),
    );
    const config = fs.readFileSync(configPathIn(dataRoot), "utf8");
    await discard(manager, first);
    fs.rmSync(record);

    const retry = await manager.createJob(intent);
    await exited(manager, retry);
    expect(configSetArgvIn(record)).toEqual(
      configSetOf(
        dataRoot,
        "connection.allowed_relays=relay.example.org,other.example.org:443",
      ),
    );
    expect(argvFlag(argvFile, "--config-file")).toBe(configPathIn(dataRoot));
    expect(fs.readFileSync(configPathIn(dataRoot), "utf8")).toBe(config);
  });

  /** A manager whose first run, stating `allowedRelays`, rotated the key and
   * failed, then was discarded, so the pair stays held for a retry. */
  async function afterRunWithAllowedRelays(
    allowedRelays: Array<string> | undefined,
    childEnv: Record<string, string> = {},
  ): Promise<{
    manager: JobManager;
    dataRoot: string;
    env: Record<string, string>;
  }> {
    const prepared = await managerFor({
      STUB_KEY_FILE: ROTATED_KEY,
      STUB_FD3_EVENTS: JSON.stringify([HANDSHAKE, DROPPED]),
      STUB_EXIT_CODE: "69",
      ...childEnv,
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

  test("a retry stating an empty list sets one, and a retry stating none removes the list", async () => {
    const record = path.join(scratchDir("config-set-record"), "set.json");
    const { manager, dataRoot } = await afterRunWithAllowedRelays(
      ["relay.example.org"],
      { STUB_CONFIG_SET_RECORD_FILE: record },
    );
    const empty = await manager.createJob(
      validWebrtcAcceptanceIntent({ allowedRelays: [] }),
    );
    expect(configSetArgvIn(record)).toEqual(
      configSetOf(dataRoot, "connection.allowed_relays="),
    );
    await exited(manager, empty);
    await discard(manager, empty);

    const cleared = await manager.createJob(validWebrtcAcceptanceIntent());
    expect(configSetArgvIn(record)).toEqual(
      configSetOf(dataRoot, "--unset=connection.allowed_relays"),
    );
    await exited(manager, cleared);
    expect(exchangeFilesIn(dataRoot)).toEqual(BOTH_FILES);
  });

  test("a retry that fails before its run holds the bytes alcove config set wrote for the next retry", async () => {
    const { manager, dataRoot, env } = await afterRunWithAllowedRelays([
      "relay.example.org",
    ]);
    const rewritten = `${fs.readFileSync(configPathIn(dataRoot), "utf8")}# set by alcove config set\n`;
    env.STUB_CONFIG_SET_CONTENT = rewritten;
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
    expect(fs.readFileSync(configPathIn(dataRoot), "utf8")).toBe(rewritten);

    const retry = await manager.createJob(changed);
    await exited(manager, retry);
    expect(exchangeFilesIn(dataRoot)).toEqual(BOTH_FILES);
  });

  test("a refused alcove config set refuses the retry with the command's message, leaving the pair and the slot free", async () => {
    const { manager, dataRoot, env } = await afterRunWithAllowedRelays([
      "relay.example.org",
    ]);
    env.STUB_CONFIG_SET_EXIT_CODE = "64";
    env.STUB_CONFIG_SET_STDERR =
      "error: connection.allowed_relays takes relay hosts separated by commas\n";
    const refusal = await manager
      .createJob(
        validWebrtcAcceptanceIntent({ allowedRelays: ["relay.example.org"] }),
      )
      .catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(JobIntentUncomposableError);
    expect((refusal as JobIntentUncomposableError).detail).toContain(
      "takes relay hosts separated by commas",
    );
    expect(exchangeFilesIn(dataRoot)).toEqual(BOTH_FILES);
    expect(manager.occupiedSlotId()).toBeNull();
  });

  test("a retry over files alcove accept took into a kept alcove.yaml runs no alcove config set and leaves that file as it is", async () => {
    const argvFile = path.join(scratchDir("webrtc-argv"), "argv.json");
    const record = path.join(scratchDir("config-set-record"), "set.json");
    const { manager, dataRoot } = await managerFor({
      STUB_ARGV_FILE: argvFile,
      STUB_FD3_EVENTS: JSON.stringify([DROPPED]),
      STUB_EXIT_CODE: "69",
      STUB_CONFIG_SET_RECORD_FILE: record,
    });
    const kept = acceptedConfigDocument();
    fs.writeFileSync(configPathIn(dataRoot), kept);
    const first = await manager.createJob(
      validWebrtcAcceptanceIntent({ allowedRelays: ["relay.example.org"] }),
    );
    await exited(manager, first);
    await discard(manager, first);
    fs.rmSync(argvFile);

    for (const allowedRelays of [["other.example.org:443"], [], undefined]) {
      const retry = await manager.createJob(
        validWebrtcAcceptanceIntent(
          allowedRelays !== undefined ? { allowedRelays } : {},
        ),
      );
      await exited(manager, retry);
      expect(argvFlag(argvFile, "--config-file")).toBe(configPathIn(dataRoot));
      await discard(manager, retry);
      fs.rmSync(argvFile);
    }
    expect(fs.existsSync(record)).toBe(false);
    expect(fs.readFileSync(configPathIn(dataRoot), "utf8")).toBe(kept);
    expect(exchangeFilesIn(dataRoot)).toEqual(BOTH_FILES);
  });

  test("a retry over a pair whose alcove.yaml changed since the run is not run over it, and alcove config set does not run", async () => {
    const record = path.join(scratchDir("config-set-record"), "set.json");
    const { manager, dataRoot } = await afterRunWithAllowedRelays(
      ["relay.example.org"],
      { STUB_CONFIG_SET_RECORD_FILE: record },
    );
    fs.rmSync(record);
    fs.appendFileSync(configPathIn(dataRoot), "# the operator's note\n");
    await expect(
      manager.createJob(
        validWebrtcAcceptanceIntent({ allowedRelays: ["relay.example.org"] }),
      ),
    ).rejects.toBeInstanceOf(InvitationNotHeldError);
    expect(fs.existsSync(record)).toBe(false);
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
  ): Promise<{
    manager: JobManager;
    dataRoot: string;
    env: Record<string, string>;
    heldInvitations: HeldInvitations;
  }> {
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

  test("the same invitation opened again under a new reference runs over the pair its first acceptance wrote", async () => {
    const argvFile = path.join(scratchDir("webrtc-argv"), "argv.json");
    const { manager, dataRoot, heldInvitations } = await afterRotatedRun({
      STUB_ARGV_FILE: argvFile,
    });
    expect(manager.heldInvitation(TEST_INVITATION_REFERENCE)).toEqual({
      status: "not-held",
    });

    const reopened = holdTestInvitation(
      heldInvitations,
      TEST_ACCEPTED_INVITATION,
    );
    fs.rmSync(argvFile, { force: true });
    const retry = await manager.createJob(
      validWebrtcAcceptanceIntent({ invitationReference: reopened }),
    );
    await exited(manager, retry);
    expect(argvFlag(argvFile, "--config-file")).toBe(configPathIn(dataRoot));
    expect(argvFlag(argvFile, "--key-file")).toBe(keyPathIn(dataRoot));
    expect(fs.readFileSync(keyPathIn(dataRoot), "utf8")).toBe(ROTATED_KEY);
    expect(manager.heldInvitation(reopened)).toEqual({ status: "not-held" });
  });

  test("the same invitation held as a link inside other text runs over the pair, and another invitation in such a text runs alcove accept over it", async () => {
    const argvFile = path.join(scratchDir("webrtc-argv"), "argv.json");
    const acceptRecord = path.join(scratchDir("accept-record"), "accept.json");
    const { manager, dataRoot, env, heldInvitations } = await afterRotatedRun({
      STUB_ARGV_FILE: argvFile,
      STUB_ACCEPT_RECORD_FILE: acceptRecord,
    });
    fs.rmSync(acceptRecord);
    // The real CLI refuses an invitation whose terms differ from the kept
    // configuration's.
    env.STUB_ACCEPT_EXIT_CODE = "64";
    env.STUB_ACCEPT_STDERR = "error: the invitation's terms differ\n";
    const other = holdTestInvitation(
      heldInvitations,
      `Hello,\n\nAccept here: https://example.org/accept#${OTHER_ACCEPTED_INVITATION}\n\nThanks`,
    );
    fs.rmSync(argvFile, { force: true });
    const refusal = await refusalOf(manager, other);
    expect(refusal).toBeInstanceOf(AcceptanceRefusedError);
    expect(fs.existsSync(acceptRecord)).toBe(true);
    expect(manager.occupiedSlotId()).toBeNull();

    const reopened = holdTestInvitation(
      heldInvitations,
      `Hello,\n\nAccept here: https://example.org/accept#${TEST_ACCEPTED_INVITATION}\n\nThanks`,
    );
    const retry = await manager.createJob(
      validWebrtcAcceptanceIntent({ invitationReference: reopened }),
    );
    await exited(manager, retry);
    expect(argvFlag(argvFile, "--config-file")).toBe(configPathIn(dataRoot));
    expect(fs.readFileSync(keyPathIn(dataRoot), "utf8")).toBe(ROTATED_KEY);
  });

  test("a reference the console does not hold is refused as not held while the folder holds the pair, never a run", async () => {
    const argvFile = path.join(scratchDir("webrtc-argv"), "argv.json");
    const { manager, heldInvitations } = await afterRotatedRun({
      STUB_ARGV_FILE: argvFile,
    });
    const reopened = holdTestInvitation(
      heldInvitations,
      TEST_ACCEPTED_INVITATION,
    );
    const retry = await manager.createJob(
      validWebrtcAcceptanceIntent({ invitationReference: reopened }),
    );
    await exited(manager, retry);
    await discard(manager, retry);
    fs.rmSync(argvFile, { force: true });

    const neverIssued = "00000000-0000-4000-8000-0000000000ff";
    for (const reference of [neverIssued, TEST_INVITATION_REFERENCE]) {
      const refusal = await refusalOf(manager, reference);
      expect(refusal).toBeInstanceOf(InvitationNotHeldError);
      expect(manager.occupiedSlotId()).toBeNull();
      expect(fs.existsSync(argvFile)).toBe(false);
    }
  });

  test("a fresh invitation is taken into the pair in place by alcove accept, and discarding its run leaves both files as the take wrote them", async () => {
    const acceptRecord = path.join(scratchDir("accept-record"), "accept.json");
    const { manager, dataRoot } = await afterRotatedRun({
      STUB_ACCEPT_RECORD_FILE: acceptRecord,
      STUB_ACCEPT_TAKE_PIN: ADOPTED_FINGERPRINT,
    });
    const config = parseYaml(
      fs.readFileSync(configPathIn(dataRoot), "utf8"),
    ) as Record<string, unknown>;
    fs.rmSync(acceptRecord);
    const fresh = await manager.createJob(
      validWebrtcAcceptanceIntent({
        invitationReference: OTHER_INVITATION_REFERENCE,
      }),
    );
    expect(fs.existsSync(acceptRecord)).toBe(true);
    const taken = parseYaml(
      fs.readFileSync(configPathIn(dataRoot), "utf8"),
    ) as Record<string, unknown>;
    expect(taken).toMatchObject({
      ...config,
      signing: { partner_fingerprint: ADOPTED_FINGERPRINT },
    });
    expect(fs.readFileSync(keyPathIn(dataRoot), "utf8")).toBe(ORIGINAL_KEY);
    await exited(manager, fresh);
    await discard(manager, fresh);
    expect(exchangeFilesIn(dataRoot)).toEqual(BOTH_FILES);
    expect(
      parseYaml(fs.readFileSync(configPathIn(dataRoot), "utf8")),
    ).toMatchObject({ signing: { partner_fingerprint: ADOPTED_FINGERPRINT } });
  });

  test("a fresh invitation alcove accept refuses over the pair leaves both files as they are", async () => {
    const { manager, dataRoot, env } = await afterRotatedRun();
    env.STUB_ACCEPT_EXIT_CODE = "64";
    env.STUB_ACCEPT_STDERR = "error: the invitation's terms differ\n";
    const refusal = await refusalOf(manager, OTHER_INVITATION_REFERENCE);
    expect(refusal).toBeInstanceOf(AcceptanceRefusedError);
    expect(refusal).toMatchObject({
      filesLeft: [],
      filesKept: [JOB_FILE_NAMES.config, JOB_FILE_NAMES.key],
    });
    expect(manager.occupiedSlotId()).toBeNull();
    expect(fs.readFileSync(keyPathIn(dataRoot), "utf8")).toBe(ROTATED_KEY);
  });

  test.each([
    ["both files", true, true],
    ["the key file", false, true],
    ["the configuration", true, false],
  ])(
    "a retry over a pair with %s swapped in is not run over it, and the files keep their bytes",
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

      // The run's start took the invitation, so it is not held to accept
      // again.
      const refusal = await refusalOf(manager);
      expect(refusal).toBeInstanceOf(InvitationNotHeldError);
      expect(manager.occupiedSlotId()).toBeNull();
      expect(fs.readFileSync(configPathIn(dataRoot), "utf8")).toBe(config);
      expect(fs.readFileSync(keyPathIn(dataRoot), "utf8")).toBe(key);
    },
  );

  test("a retry after the console restarts runs alcove accept over the pair, whose refusal leaves it as it is", async () => {
    const { dataRoot } = await afterRotatedRun();
    // The real CLI refuses an invitation the key already took.
    const { manager: restarted } = await managerFor(
      {
        ...rotatingRun,
        STUB_ACCEPT_EXIT_CODE: "64",
        STUB_ACCEPT_STDERR: "error: this invitation was already taken\n",
      },
      dataRoot,
    );
    const refusal = await refusalOf(restarted);
    expect(refusal).toBeInstanceOf(AcceptanceRefusedError);
    expect(refusal).toMatchObject({
      filesLeft: [],
      filesKept: [JOB_FILE_NAMES.config, JOB_FILE_NAMES.key],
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
      heldInvitations: testHeldInvitations(),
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
      heldInvitations: testHeldInvitations(),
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

  test("this party's choices the command takes no flag for are set by alcove config set on the alcove.yaml it wrote", async () => {
    const acceptRecord = path.join(scratchDir("webrtc-accept"), "accept.json");
    const setRecord = path.join(scratchDir("config-set-record"), "set.json");
    const { manager, dataRoot } = await managerFor({
      STUB_FD3_EVENTS: JSON.stringify([]),
      STUB_ACCEPT_RECORD_FILE: acceptRecord,
      STUB_CONFIG_SET_RECORD_FILE: setRecord,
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
    expect(
      (
        JSON.parse(fs.readFileSync(acceptRecord, "utf8")) as {
          argv: Array<string>;
        }
      ).argv,
    ).toContain("--deduplicate");
    const set = JSON.parse(fs.readFileSync(setRecord, "utf8")) as {
      argv: Array<string>;
      terms: string;
      termsMode: number;
    };
    expect(set.argv.slice(0, -1)).toEqual([
      "config",
      "set",
      `--config-file=${configPathIn(dataRoot)}`,
      "--include-matching-key=true",
    ]);
    expect(set.argv.at(-1)).toMatch(/^--terms-file=/);
    expect(JSON.parse(set.terms)).toEqual({ metadata: snakeizeKeys(metadata) });
    expect(set.termsMode).toBe(0o600);
  });

  describe("of an invitation stating the inviter's signing fingerprint", () => {
    const INVITER_FINGERPRINT = "I".repeat(42) + "A";

    async function acceptedSigning(
      signing: NonNullable<
        Parameters<typeof validWebrtcAcceptanceIntent>[0]
      >["signing"],
    ): Promise<{
      signing: unknown;
      dataRoot: string;
      configSet: Array<string> | undefined;
    }> {
      const record = path.join(scratchDir("config-set-record"), "set.json");
      const { manager, dataRoot } = await managerFor({
        ...acceptStubEnv({ inviterSigningFingerprint: INVITER_FINGERPRINT }),
        STUB_FD3_EVENTS: JSON.stringify([]),
        STUB_CONFIG_SET_RECORD_FILE: record,
      });
      const id = await manager.createJob(
        validWebrtcAcceptanceIntent({ signing }),
      );
      await exited(manager, id);
      const document = parseYaml(
        fs.readFileSync(configPathIn(dataRoot), "utf8"),
      ) as { signing?: unknown };
      return {
        signing: document.signing,
        dataRoot,
        configSet: fs.existsSync(record)
          ? (
              JSON.parse(fs.readFileSync(record, "utf8")) as {
                argv: Array<string>;
              }
            ).argv
          : undefined,
      };
    }

    test("a signed acceptance sets the mode and identity file one setting each, so the pin alcove accept wrote is kept", async () => {
      const { configSet, dataRoot } = await acceptedSigning({
        mode: "certificate",
      });
      expect(configSet).toEqual([
        "config",
        "set",
        `--config-file=${configPathIn(dataRoot)}`,
        "signing.mode=certificate",
        `--identity-file=${signingIdentityPath(dataRoot)}`,
      ]);
    });

    test("an unsigned acceptance leaves the block alcove accept wrote, running no alcove config set", async () => {
      const { signing, configSet } = await acceptedSigning({ mode: "none" });
      expect(signing).toEqual({
        mode: "none",
        partner_fingerprint: INVITER_FINGERPRINT,
      });
      expect(configSet).toBeUndefined();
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
      const { signing, configSet } = await acceptedSigning(entered);
      expect(signing).toMatchObject({
        partner_fingerprint: INVITER_FINGERPRINT,
      });
      expect(configSet?.join(" ")).not.toContain("fingerprint");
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

  test("runs a file naming a key_store with no key file beside it, leaving the store to the CLI", async () => {
    const argvFile = path.join(scratchDir("webrtc-argv"), "argv.json");
    const { manager, dataRoot } = await opened(
      {
        STUB_ARGV_FILE: argvFile,
        STUB_FD3_EVENTS: JSON.stringify([DROPPED]),
        STUB_EXIT_CODE: "69",
      },
      {},
      {
        key_store: {
          backend: "vault",
          address: "https://vault.example.org:8200",
          path: "alcove/county",
          auth: { method: "kubernetes", role: "alcove-county" },
        },
      },
    );
    fs.rmSync(keyPathIn(dataRoot));
    const id = await manager.createJob(openedRun);
    await exited(manager, id);
    expect(argvFlag(argvFile, "--config-file")).toBe(configPathIn(dataRoot));
    expect(fs.existsSync(keyPathIn(dataRoot))).toBe(false);
    expect(manager.getJobHandoff(id)).toMatchObject({
      usedKeyFile: false,
      keyFileBesideConfiguration: false,
    });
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

    test("is refused over a file signing with another identity than the console's", async () => {
      const { manager, dataRoot } = await opened(
        {},
        {},
        signedBy("/home/operator/.alcove/identity.json"),
      );
      const before = fs.readFileSync(configPathIn(dataRoot), "utf8");
      await expect(manager.createJob(signedRun)).rejects.toBeInstanceOf(
        MountedSigningIdentityMismatchError,
      );
      expect(fs.readFileSync(configPathIn(dataRoot), "utf8")).toBe(before);
      expect(manager.occupiedSlotId()).toBeNull();
    });

    test("runs a file naming the console's identity file by a relative path", async () => {
      const argvFile = path.join(scratchDir("webrtc-argv"), "argv.json");
      const dataRoot = scratchDir("webrtc-folder");
      const { manager } = await opened(
        {
          STUB_ARGV_FILE: argvFile,
          STUB_FD3_EVENTS: JSON.stringify([DROPPED]),
          STUB_EXIT_CODE: "69",
        },
        {},
        signedBy(SIGNING_IDENTITY_FILE_NAME),
        dataRoot,
      );
      const id = await manager.createJob(signedRun);
      await exited(manager, id);
      expect(argvFlag(argvFile, "--config-file")).toBe(configPathIn(dataRoot));
    });

    test("is refused over a file naming another file by a relative path", async () => {
      const { manager } = await opened(
        {},
        {},
        signedBy(`other-${SIGNING_IDENTITY_FILE_NAME}`),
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

    /** A configuration signing with the hand-off's placeholder file. */
    const signedByPlaceholder = {
      signing: {
        mode: "certificate",
        identity_file: HANDOFF_SIGNING_IDENTITY_PLACEHOLDER,
      },
    };

    test("a signed start over a file naming the hand-off's placeholder gives the console's identity, and saves what the command wrote", async () => {
      const dataRoot = scratchDir("webrtc-folder");
      const record = configSetRecordFile();
      const { manager } = await opened(
        {
          STUB_CONFIG_SET_RECORD_FILE: record,
          STUB_CONFIG_SET_CONTENT: operatorConfiguration(
            {},
            signedBy(signingIdentityPath(dataRoot)),
          ),
          STUB_CONFIG_SET_STDERR:
            "alcove: signing.identity_file now names the console's identity. " +
            "The identity it named before is not there, so the two cannot " +
            "be shown to be the same identity.\n",
        },
        {},
        signedByPlaceholder,
        dataRoot,
      );
      expect(await manager.handBackOpenedConfiguration(signedSave)).toEqual({
        kind: "saved",
      });
      expect(configSetRecord(record).argv).toContain(
        `--identity-file=${signingIdentityPath(dataRoot)}`,
      );
      expect(fs.readFileSync(configPathIn(dataRoot), "utf8")).toContain(
        signingIdentityPath(dataRoot),
      );
    });

    test("a signed start over a file naming the hand-off's placeholder answers the command's refusal where the console has no identity yet", async () => {
      const dataRoot = scratchDir("webrtc-folder");
      const record = configSetRecordFile();
      const { manager } = await opened(
        {
          STUB_CONFIG_SET_RECORD_FILE: record,
          STUB_CONFIG_SET_EXIT_CODE: "64",
          STUB_CONFIG_SET_STDERR:
            "alcove: no signing identity file is at the console's identity, " +
            "the path --identity-file names, so nothing was written.\n",
        },
        {},
        signedByPlaceholder,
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
        heldInvitations: testHeldInvitations(),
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

  test("a save that states no terms writes the own settings and gives alcove config set no terms file", async () => {
    const record = configSetRecordFile();
    const { manager, dataRoot } = await opened({
      STUB_CONFIG_SET_RECORD_FILE: record,
    });
    await manager.handBackOpenedConfiguration({
      csvDelimiter: ";",
      signing: { mode: "none" },
    });
    const { argv, terms } = configSetRecord(record);
    expect(argv).toEqual([
      "config",
      "set",
      `--config-file=${configPathIn(dataRoot)}`,
      "--csv-delimiter=;",
    ]);
    expect(terms).toBeUndefined();
  });

  test("a save that states no terms and changes no setting runs nothing", async () => {
    const record = configSetRecordFile();
    const { manager } = await opened({ STUB_CONFIG_SET_RECORD_FILE: record });
    expect(
      await manager.handBackOpenedConfiguration({ signing: { mode: "none" } }),
    ).toEqual({ kind: "unchanged" });
    expect(fs.existsSync(record)).toBe(false);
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

import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { parse as parseYaml } from "yaml";

import {
  ExchangeBusyError,
  JobSftpCredentialConsoleOwnedError,
} from "@jobs/jobErrors";
import {
  JOB_FILE_NAMES,
  SIGNING_IDENTITY_FILE_NAME,
} from "@alcove/console-job-api/intentSchemas";
import {
  SigningIdentityLocationError,
  consoleSigningIdentityLocation,
  namesSigningIdentity,
  resolveSigningIdentityPath,
  signingIdentityPath,
} from "@jobs/signingIdentity";
import { JobManager } from "@jobs/jobManager";
import { credentialReferencePath } from "@jobs/consoleOwnedFiles";

import {
  computeCertificateFingerprint,
  generateSigningIdentity,
  serializeSigningIdentity,
} from "@alcove/core/records/signingIdentity";
import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import { route as FingerprintRoute } from "../../../src/server/routes/signing/fingerprint";
import { route as InvitationRoute } from "../../../src/server/routes/invitation";
import { route as JobsRoute } from "../../../src/server/routes/index";

import {
  STUB_CLI_PATH,
  TEST_HOST_KEY_FINGERPRINT,
  TEST_INVITE_INPUT_NAME,
  filedropInvitationRequest,
  fingerprintJsonLine,
  inviteInputDir,
  inviteStubEnv,
  openedConfigurationRun,
  sftpInvitationRequest,
  validIntent,
} from "../../utils/jobFixtures";

import type {
  JobCreateIntent,
  JobSigningChoice,
} from "@alcove/console-job-api/intentSchemas";

// The signing identity's LOCATION as a console option: what the operator's
// picked mount locator resolves to, which directory the two refusals compare
// against once it is not the data root, and the one rule that makes a read-only
// secrets mount usable -- the console creates nothing at a picked path on the
// paths these cases drive.
//
// The default location's own behaviour is unchanged and asserted in
// jobManager.unit.test.ts and consoleReceipts.unit.test.ts; what is here is
// what the option adds.

/** The fingerprint the stub CLI prints (43 base64url characters). */
const OWN_FINGERPRINT = "B".repeat(42) + "A";

/** The identity file name an operator keeps in a mount of their own. */
const PICKED_IDENTITY_NAME = "alcove-signing-identity.json";

const { scratchDir, cleanup: removeScratchDirs } = trackScratchDirs();
const managers: Array<JobManager> = [];

beforeEach(() => {
  vi.stubEnv("VITE_DEPLOYMENT_PROFILE", "console");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const manager of managers.splice(0)) manager.shutdown();
  removeScratchDirs();
  (globalThis as { jobManagerInstance?: unknown }).jobManagerInstance =
    undefined;
});

/** Put a signing identity document at a path. Only its presence and its
 * loadability by the stub CLI matter here, so these bytes stand in for the
 * document the real command writes. */
function writeIdentity(filePath: string): void {
  fs.writeFileSync(filePath, "{}\n", "utf8");
}

/** Put a signing key bound to "Agency A" at a path, and return its fingerprint:
 * what a read, which gives the stub CLI no name, answers from. */
async function writeSigningKey(filePath: string): Promise<string> {
  const identity = await generateSigningIdentity("Agency A");
  fs.writeFileSync(filePath, serializeSigningIdentity(identity), {
    mode: 0o600,
  });
  return computeCertificateFingerprint(identity.certificate);
}

/** Make a scratch directory read-only (owner may still read and traverse); the
 * shared cleanup restores the mode before removal. */
function makeReadOnly(dir: string): void {
  fs.chmodSync(dir, 0o500);
}

/** Whether an already-read-only directory refuses this process a write. Root
 * ignores the mode, so a test resting on the refusal states what it found
 * rather than passing vacuously. */
function refusesWrites(dir: string): boolean {
  const probe = path.join(dir, ".write-probe");
  try {
    fs.writeFileSync(probe, "");
  } catch {
    return true;
  }
  fs.rmSync(probe, { force: true });
  return false;
}

/** Every path under a directory, sorted, as the "nothing was written" witness. */
function treeOf(dir: string): Array<string> {
  return fs
    .readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((entry) => String(entry))
    .sort();
}

function makeManager(options: {
  dataRoot: string;
  jobSecretsDir?: string;
  jobRendezvousDir?: string;
  delayMs?: number;
  /** Where a spawned stub child records its argv, so a test can assert that
   * no child ran at all rather than that its writes happened to fail. */
  argvFile?: string;
  /** What a manager that mints takes: the input folder, and the environment
   * of `alcove invite`. */
  jobInputDir?: string;
  inviteEnv?: Record<string, string>;
}): JobManager {
  const manager = new JobManager({
    dataRoot: options.dataRoot,
    binaryPath: STUB_CLI_PATH,
    childEnv: {
      ...options.inviteEnv,
      STUB_FD3_EVENTS: "[]",
      STUB_FINGERPRINT_STDOUT: fingerprintJsonLine(OWN_FINGERPRINT),
      ...(options.delayMs !== undefined
        ? { STUB_DELAY_MS: String(options.delayMs) }
        : {}),
      ...(options.argvFile !== undefined
        ? { STUB_ARGV_FILE: options.argvFile }
        : {}),
    },
    jobRendezvousDir: options.jobRendezvousDir ?? options.dataRoot,
    ...(options.jobSecretsDir !== undefined
      ? { jobSecretsDir: options.jobSecretsDir }
      : {}),
    ...(options.jobInputDir !== undefined
      ? { jobInputDir: options.jobInputDir }
      : {}),
  });
  managers.push(manager);
  return manager;
}

/** What {@link makeManager} takes for a manager that mints. */
async function minting(): Promise<{
  jobInputDir: string;
  inviteEnv: Record<string, string>;
}> {
  return {
    jobInputDir: inviteInputDir(scratchDir),
    inviteEnv: await inviteStubEnv(),
  };
}

/** The `signing` block of the alcove.yaml a mint composed into `dataRoot`. */
function composedSigning(dataRoot: string): Record<string, unknown> {
  const text = fs.readFileSync(
    path.join(dataRoot, JOB_FILE_NAMES.config),
    "utf8",
  );
  const parsed = parseYaml(text) as { signing?: Record<string, unknown> };
  if (parsed.signing === undefined)
    throw new Error("composed alcove.yaml has no signing block");
  return parsed.signing;
}

/** A create of the opened, unsigned configuration in `dataRoot`, over
 * `sharedFolder`. */
function openedIn(
  dataRoot: string,
  sharedFolder = scratchDir("opened-shared"),
): JobCreateIntent {
  return openedConfigurationRun(dataRoot, validIntent(), { sharedFolder });
}

/** Certificate-mode signing with the identity at a picked location, or at the
 * console default when `subPath` is undefined. */
function signedAt(subPath: Array<string> | undefined): {
  signing: JobSigningChoice;
} {
  return {
    signing: {
      mode: "certificate",
      ...(subPath !== undefined
        ? { identityLocation: { mount: "secrets" as const, subPath } }
        : {}),
    },
  };
}

describe("resolveSigningIdentityPath", () => {
  test("an absent location is the console's default in the data root", () => {
    const root = scratchDir("location-default");
    expect(
      resolveSigningIdentityPath({
        dataRoot: root,
        secretsDir: scratchDir("location-default-secrets"),
        location: undefined,
      }),
    ).toBe(path.join(root, SIGNING_IDENTITY_FILE_NAME));
  });

  test("a picked location resolves under the secrets mount", () => {
    const root = scratchDir("location-picked");
    const secrets = scratchDir("location-picked-secrets");
    fs.mkdirSync(path.join(secrets, "signing"));
    expect(
      resolveSigningIdentityPath({
        dataRoot: root,
        secretsDir: secrets,
        location: {
          mount: "secrets",
          subPath: ["signing", PICKED_IDENTITY_NAME],
        },
      }),
    ).toBe(
      path.join(fs.realpathSync(secrets), "signing", PICKED_IDENTITY_NAME),
    );
  });

  test("a picked location resolves even where no file is there yet", () => {
    // The console reads a picked location rather than creating one, so
    // resolution cannot depend on the file existing: absence is an ANSWER, and
    // an answer needs the path resolved first.
    const secrets = scratchDir("location-missing-secrets");
    expect(
      resolveSigningIdentityPath({
        dataRoot: scratchDir("location-missing"),
        secretsDir: secrets,
        location: { mount: "secrets", subPath: [PICKED_IDENTITY_NAME] },
      }),
    ).toBe(path.join(fs.realpathSync(secrets), PICKED_IDENTITY_NAME));
  });

  test.each([
    {
      label: "a traversal segment",
      subPath: ["..", "escaped.json"],
    },
    {
      label: "a separator inside a segment",
      subPath: ["../escaped.json"],
    },
    {
      label: "a directory that is not there",
      subPath: ["missing-dir", PICKED_IDENTITY_NAME],
    },
  ])("$label does not resolve", ({ subPath }) => {
    expect(() =>
      resolveSigningIdentityPath({
        dataRoot: scratchDir("location-escape"),
        secretsDir: scratchDir("location-escape-secrets"),
        location: { mount: "secrets", subPath },
      }),
    ).toThrow(SigningIdentityLocationError);
  });

  test("a symlink out of the mount does not resolve", () => {
    const secrets = scratchDir("location-symlink-secrets");
    const outside = scratchDir("location-symlink-outside");
    writeIdentity(path.join(outside, PICKED_IDENTITY_NAME));
    fs.symlinkSync(outside, path.join(secrets, "away"));
    expect(() =>
      resolveSigningIdentityPath({
        dataRoot: scratchDir("location-symlink"),
        secretsDir: secrets,
        location: { mount: "secrets", subPath: ["away", PICKED_IDENTITY_NAME] },
      }),
    ).toThrow(SigningIdentityLocationError);
  });

  test("a link AT the picked file to a key outside the mount does not resolve", () => {
    // The parent chain is entirely inside the mount here: the escape is the
    // picked name itself, so a check that re-confines only the parent admits it.
    const secrets = scratchDir("location-final-link-secrets");
    const outside = scratchDir("location-final-link-outside");
    const target = path.join(outside, "victim.json");
    writeIdentity(target);
    fs.symlinkSync(target, path.join(secrets, PICKED_IDENTITY_NAME));
    expect(() =>
      resolveSigningIdentityPath({
        dataRoot: scratchDir("location-final-link"),
        secretsDir: secrets,
        location: { mount: "secrets", subPath: [PICKED_IDENTITY_NAME] },
      }),
    ).toThrow(SigningIdentityLocationError);
  });

  test("a link AT the picked file to a key inside the mount resolves to the key", () => {
    const secrets = scratchDir("location-inside-link-secrets");
    fs.mkdirSync(path.join(secrets, "vault"));
    const target = path.join(secrets, "vault", "key.json");
    writeIdentity(target);
    fs.symlinkSync(target, path.join(secrets, PICKED_IDENTITY_NAME));
    expect(
      resolveSigningIdentityPath({
        dataRoot: scratchDir("location-inside-link"),
        secretsDir: secrets,
        location: { mount: "secrets", subPath: [PICKED_IDENTITY_NAME] },
      }),
    ).toBe(path.join(fs.realpathSync(secrets), "vault", "key.json"));
  });

  test("a console with no secrets mount refuses a picked location", () => {
    expect(() =>
      resolveSigningIdentityPath({
        dataRoot: scratchDir("location-unmounted"),
        secretsDir: undefined,
        location: { mount: "secrets", subPath: [PICKED_IDENTITY_NAME] },
      }),
    ).toThrow(SigningIdentityLocationError);
  });
});

describe("a mint and a run resolve the identity through the option", () => {
  test("a picked location is what the composed signing block names", async () => {
    const root = scratchDir("job-picked");
    const secrets = scratchDir("job-picked-secrets");
    writeIdentity(path.join(secrets, PICKED_IDENTITY_NAME));
    const manager = makeManager({
      dataRoot: root,
      jobSecretsDir: secrets,
      jobRendezvousDir: scratchDir("job-picked-rvz"),
      ...(await minting()),
    });
    await manager.mintInvitation(
      filedropInvitationRequest(signedAt([PICKED_IDENTITY_NAME])),
    );
    expect(composedSigning(root)).toMatchObject({
      identity_file: path.join(fs.realpathSync(secrets), PICKED_IDENTITY_NAME),
    });
  });

  test("no location keeps the data root's default in the composed block", async () => {
    const root = scratchDir("job-default");
    writeIdentity(path.join(root, SIGNING_IDENTITY_FILE_NAME));
    const manager = makeManager({
      dataRoot: root,
      jobRendezvousDir: scratchDir("job-default-rvz"),
      ...(await minting()),
    });
    await manager.mintInvitation(
      filedropInvitationRequest(signedAt(undefined)),
    );
    expect(composedSigning(root)).toMatchObject({
      identity_file: path.join(root, SIGNING_IDENTITY_FILE_NAME),
    });
  });

  test("a location naming nothing in the mount is refused before a file is written", async () => {
    const root = scratchDir("job-unresolvable");
    const manager = makeManager({
      dataRoot: root,
      jobSecretsDir: scratchDir("job-unresolvable-secrets"),
      jobRendezvousDir: scratchDir("job-unresolvable-rvz"),
      ...(await minting()),
    });
    await expect(
      manager.mintInvitation(
        filedropInvitationRequest(
          signedAt(["missing-dir", PICKED_IDENTITY_NAME]),
        ),
      ),
    ).rejects.toBeInstanceOf(SigningIdentityLocationError);
    expect(fs.readdirSync(root)).toEqual([]);
  });

  test("an sftp mint whose saved credential is the picked identity is refused before a file is written", async () => {
    const root = scratchDir("job-credential-identity");
    const secrets = scratchDir("job-credential-identity-secrets");
    const identity = path.join(secrets, PICKED_IDENTITY_NAME);
    writeIdentity(identity);
    const manager = makeManager({
      dataRoot: root,
      jobSecretsDir: secrets,
      ...(await minting()),
    });
    manager.authorSftpServer({
      host: "sftp.partner.example",
      hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
      credential: { kind: "ref", ref: `@${identity}`, credType: "password" },
    });
    await expect(
      manager.mintInvitation(
        sftpInvitationRequest(signedAt([PICKED_IDENTITY_NAME])),
      ),
    ).rejects.toBeInstanceOf(JobSftpCredentialConsoleOwnedError);
    expect(fs.readdirSync(root)).toEqual([]);
  });

  test("an unsigned sftp mint whose saved credential file holds a signing identity is refused", async () => {
    const root = scratchDir("job-credential-identity-shape");
    const secrets = scratchDir("job-credential-identity-shape-secrets");
    const credential = path.join(secrets, "my-identity.json");
    fs.writeFileSync(credential, "pw");
    const manager = makeManager({
      dataRoot: root,
      jobSecretsDir: secrets,
      ...(await minting()),
    });
    manager.authorSftpServer({
      host: "sftp.partner.example",
      hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
      credential: { kind: "ref", ref: `@${credential}`, credType: "password" },
    });
    fs.writeFileSync(
      credential,
      JSON.stringify({
        version: "v",
        privateKey: { d: "d" },
        certificate: {},
      }),
    );
    await expect(
      manager.mintInvitation(sftpInvitationRequest()),
    ).rejects.toBeInstanceOf(JobSftpCredentialConsoleOwnedError);
    expect(fs.readdirSync(root)).toEqual([]);
  });

  test("an sftp mint on an ordinary credential file is not refused", async () => {
    const root = scratchDir("job-credential-ordinary");
    const secrets = scratchDir("job-credential-ordinary-secrets");
    writeIdentity(path.join(secrets, PICKED_IDENTITY_NAME));
    const password = path.join(secrets, "sftp-password");
    fs.writeFileSync(password, "pw");
    const manager = makeManager({
      dataRoot: root,
      jobSecretsDir: secrets,
      ...(await minting()),
    });
    manager.authorSftpServer({
      host: "sftp.partner.example",
      hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
      credential: { kind: "ref", ref: `@${password}`, credType: "password" },
    });
    await manager.mintInvitation(
      sftpInvitationRequest(signedAt([PICKED_IDENTITY_NAME])),
    );
    expect(fs.readdirSync(root)).toEqual(
      expect.arrayContaining([JOB_FILE_NAMES.config, JOB_FILE_NAMES.key]),
    );
  });

  test("an occupied console answers the busy rejection, location or not", async () => {
    // The busy rejection holds the running exchange's id, which is the console's
    // way back to a run whose page the operator lost. Deciding the location
    // first would answer the unresolvable one with a 400 and leave that run
    // unreachable from this create.
    const root = scratchDir("job-unresolvable-busy");
    const manager = makeManager({
      dataRoot: root,
      jobSecretsDir: scratchDir("job-unresolvable-busy-secrets"),
      jobRendezvousDir: scratchDir("job-unresolvable-busy-rvz"),
      delayMs: 800,
    });
    const running = await manager.createJob(openedIn(root));
    const error = await manager
      .createJob(validIntent(signedAt(["missing-dir", PICKED_IDENTITY_NAME])))
      .catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(ExchangeBusyError);
    expect((error as ExchangeBusyError).activeJobId).toBe(running);
  });
});

describe("the shared-folder warning follows the configured identity", () => {
  /** The keys the page warns of before a shared-folder run signing with the
   * picked identity. */
  const warnedOf = (manager: JobManager) =>
    manager.signingKeysInSharedFolders({
      sharedFolders: "console",
      identityLocation: { mount: "secrets", subPath: [PICKED_IDENTITY_NAME] },
    });

  test("a rendezvous leg holding the picked identity's folder is warned of", () => {
    // The comparison is against the directory the identity is IN, whichever
    // that is: pointing the option at a folder the partner syncs is the same
    // layout the default location's warning is about.
    const root = scratchDir("refusal-picked");
    const secrets = scratchDir("refusal-picked-secrets");
    writeIdentity(path.join(secrets, PICKED_IDENTITY_NAME));
    const manager = makeManager({
      dataRoot: root,
      jobSecretsDir: secrets,
      jobRendezvousDir: secrets,
    });
    expect(warnedOf(manager)).toEqual([{ place: "picked" }]);
  });

  test("a picked identity outside every leg is not warned of where the default would be", async () => {
    // The remedy the advisory names: the single-mount console still syncs the
    // data root, but the key is not in it.
    const root = scratchDir("refusal-moved");
    const secrets = scratchDir("refusal-moved-secrets");
    writeIdentity(path.join(secrets, PICKED_IDENTITY_NAME));
    const manager = makeManager({
      dataRoot: root,
      jobSecretsDir: secrets,
      ...(await minting()),
    });
    expect(warnedOf(manager)).toEqual([]);
    await expect(
      manager.mintInvitation(
        filedropInvitationRequest(signedAt([PICKED_IDENTITY_NAME])),
      ),
    ).resolves.toMatchObject({ token: expect.any(String) });
  });

  test("a key left at the default path is warned of, whatever this run loads", () => {
    // Moving the option does not move the file: a key the operator left in the
    // synced folder is a key the partner reads.
    const root = scratchDir("refusal-leftover");
    const secrets = scratchDir("refusal-leftover-secrets");
    writeIdentity(path.join(secrets, PICKED_IDENTITY_NAME));
    fs.writeFileSync(path.join(root, SIGNING_IDENTITY_FILE_NAME), "OTHER");
    const manager = makeManager({ dataRoot: root, jobSecretsDir: secrets });
    expect(warnedOf(manager)).toEqual([{ place: "workingFolder" }]);
  });

  test("a link to a key in a synced folder is warned of", () => {
    // The comparison is about where the KEY is, not where the name pointing at
    // it is: a link in the secrets mount to a key the partner syncs publishes
    // that key exactly as picking it directly would.
    const root = scratchDir("refusal-link");
    const secrets = scratchDir("refusal-link-secrets");
    const synced = path.join(secrets, "synced");
    fs.mkdirSync(synced);
    const key = path.join(synced, "signing-key.json");
    writeIdentity(key);
    fs.symlinkSync(key, path.join(secrets, PICKED_IDENTITY_NAME));
    const manager = makeManager({
      dataRoot: root,
      jobSecretsDir: secrets,
      jobRendezvousDir: synced,
    });
    expect(warnedOf(manager)).toEqual([{ place: "picked" }]);
  });

  test("a link to a key in a folder no leg holds is not warned of", () => {
    const root = scratchDir("refusal-link-clear");
    const secrets = scratchDir("refusal-link-clear-secrets");
    fs.mkdirSync(path.join(secrets, "vault"));
    const key = path.join(secrets, "vault", "signing-key.json");
    writeIdentity(key);
    fs.symlinkSync(key, path.join(secrets, PICKED_IDENTITY_NAME));
    const synced = path.join(secrets, "synced");
    fs.mkdirSync(synced);
    const manager = makeManager({
      dataRoot: root,
      jobSecretsDir: secrets,
      jobRendezvousDir: synced,
    });
    expect(warnedOf(manager)).toEqual([]);
  });

  test("a link to a key on a mount of its own does not resolve at all", async () => {
    // The rendezvous with a mount of its own is outside the secrets mount, so
    // the link is refused where every out-of-mount link is: at resolution.
    const root = scratchDir("refusal-link-outside");
    const secrets = scratchDir("refusal-link-outside-secrets");
    const rendezvous = scratchDir("refusal-link-outside-rvz");
    const key = path.join(rendezvous, "signing-key.json");
    writeIdentity(key);
    fs.symlinkSync(key, path.join(secrets, PICKED_IDENTITY_NAME));
    const manager = makeManager({
      dataRoot: root,
      jobSecretsDir: secrets,
      jobRendezvousDir: rendezvous,
      ...(await minting()),
    });
    await expect(
      manager.mintInvitation(
        filedropInvitationRequest(signedAt([PICKED_IDENTITY_NAME])),
      ),
    ).rejects.toBeInstanceOf(SigningIdentityLocationError);
  });

  test("an unsigned run over the same mounts is unaffected by the option", async () => {
    // A run that signs nothing loads no identity, so only the default path is
    // in question -- and with nothing there, nothing is published.
    const root = scratchDir("refusal-unsigned");
    const manager = makeManager({ dataRoot: root });
    await expect(manager.createJob(openedIn(root, root))).resolves.toEqual(
      expect.any(String),
    );
  });
});

describe("a picked location is read, never created", () => {
  test("nothing at the picked path is reported absent, and no child runs", async () => {
    const root = scratchDir("read-absent");
    const secrets = scratchDir("read-absent-secrets");
    const argvFile = path.join(
      scratchDir("read-absent-argv"),
      "child-argv.json",
    );
    const manager = makeManager({
      dataRoot: root,
      jobSecretsDir: secrets,
      argvFile,
    });
    await expect(
      manager.resolveSigningFingerprint({
        identityLabel: "Agency A",
        identityLocation: { mount: "secrets", subPath: [PICKED_IDENTITY_NAME] },
      }),
    ).resolves.toEqual({ kind: "absent" });
    expect(fs.existsSync(argvFile)).toBe(false);
    expect(treeOf(secrets)).toEqual([]);
    expect(treeOf(root)).toEqual([]);
  });

  test("a link with nothing at its end is reported absent, and no child runs", async () => {
    // A link counts as something present to a check that does not follow it, and
    // the child it would spawn is a create-or-reuse: it would write a fresh
    // private key at the picked name. What is asserted is the console's own
    // decision -- no child at all -- not that the child's write happened to fail.
    const root = scratchDir("read-dangling");
    const secrets = scratchDir("read-dangling-secrets");
    const outside = scratchDir("read-dangling-outside");
    fs.symlinkSync(
      path.join(outside, "key.json"),
      path.join(secrets, PICKED_IDENTITY_NAME),
    );
    const argvFile = path.join(root, "child-argv.json");
    const before = treeOf(secrets);
    const manager = makeManager({
      dataRoot: root,
      jobSecretsDir: secrets,
      argvFile,
    });
    await expect(
      manager.resolveSigningFingerprint({
        identityLabel: "Agency A",
        identityLocation: { mount: "secrets", subPath: [PICKED_IDENTITY_NAME] },
      }),
    ).resolves.toEqual({ kind: "absent" });
    expect(fs.existsSync(argvFile)).toBe(false);
    expect(treeOf(secrets)).toEqual(before);
    expect(treeOf(outside)).toEqual([]);
  });

  test.skipIf(process.getuid?.() === 0)(
    "a link to a key in a folder the console may not enter does not resolve, and no child runs",
    async () => {
      const root = scratchDir("read-unreachable");
      const secrets = scratchDir("read-unreachable-secrets");
      const locked = path.join(scratchDir("read-unreachable-out"), "locked");
      fs.mkdirSync(locked);
      const target = path.join(locked, "key.json");
      writeIdentity(target);
      const link = path.join(secrets, PICKED_IDENTITY_NAME);
      fs.symlinkSync(target, link);
      const argvFile = path.join(root, "child-argv.json");
      const manager = makeManager({
        dataRoot: root,
        jobSecretsDir: secrets,
        argvFile,
      });
      fs.chmodSync(locked, 0o000);
      try {
        await expect(
          manager.resolveSigningFingerprint({
            identityLabel: "Agency A",
            identityLocation: {
              mount: "secrets",
              subPath: [PICKED_IDENTITY_NAME],
            },
          }),
        ).rejects.toBeInstanceOf(SigningIdentityLocationError);
        expect(fs.existsSync(argvFile)).toBe(false);
        // The same file named in alcove.yaml is held as the file names it.
        expect(
          consoleSigningIdentityLocation(link, {
            dataRoot: root,
            secretsDir: secrets,
          }),
        ).toEqual({ mount: "configuration", identityFile: link });
      } finally {
        fs.chmodSync(locked, 0o700);
      }
    },
  );

  test("an identity already there is read and its fingerprint returned", async () => {
    const root = scratchDir("read-present");
    const secrets = scratchDir("read-present-secrets");
    const fingerprint = await writeSigningKey(
      path.join(secrets, PICKED_IDENTITY_NAME),
    );
    const manager = makeManager({ dataRoot: root, jobSecretsDir: secrets });
    await expect(
      manager.resolveSigningFingerprint({
        identityLabel: "Agency A",
        identityLocation: { mount: "secrets", subPath: [PICKED_IDENTITY_NAME] },
      }),
    ).resolves.toEqual({
      kind: "ok",
      fingerprint,
      boundIdentity: "Agency A",
      created: false,
    });
  });

  test("a live shared-folder run does not withhold a read of a picked identity", async () => {
    // The sharedFolder answer is about a CREATE landing in a synced folder, and a
    // picked location is never created -- so the gate has nothing to hold.
    const root = scratchDir("read-live-run");
    const secrets = scratchDir("read-live-run-secrets");
    await writeSigningKey(path.join(secrets, PICKED_IDENTITY_NAME));
    const manager = makeManager({
      dataRoot: root,
      jobSecretsDir: secrets,
      delayMs: 800,
    });
    await manager.createJob(openedIn(root, root));
    await expect(
      manager.resolveSigningFingerprint({
        identityLabel: "Agency A",
        identityLocation: { mount: "secrets", subPath: [PICKED_IDENTITY_NAME] },
      }),
    ).resolves.toMatchObject({ kind: "ok", created: false });
  });
});

describe("the console creates nothing at a picked path on the paths these cases drive", () => {
  test("the fingerprint request, the mint, and the run leave a read-only mount untouched", async () => {
    const root = scratchDir("readonly-mount");
    const secrets = scratchDir("readonly-mount-secrets");
    await writeSigningKey(path.join(secrets, PICKED_IDENTITY_NAME));
    const before = treeOf(secrets);
    makeReadOnly(secrets);
    // The mount's mode is the second witness, not the first: the assertions
    // below hold on the tree either way, and this states whether the mode was
    // in force for this run.
    const modeEnforced = refusesWrites(secrets);

    const manager = makeManager({
      dataRoot: root,
      jobSecretsDir: secrets,
      jobRendezvousDir: scratchDir("readonly-mount-rvz"),
      ...(await minting()),
    });
    const location = {
      mount: "secrets" as const,
      subPath: [PICKED_IDENTITY_NAME],
    };

    // A fingerprint read.
    await expect(
      manager.resolveSigningFingerprint({
        identityLabel: "Agency A",
        identityLocation: location,
      }),
    ).resolves.toMatchObject({ kind: "ok", created: false });

    // And a signed exchange loading the same identity.
    const signed = signedAt([PICKED_IDENTITY_NAME]);
    await manager.mintInvitation(filedropInvitationRequest(signed));
    await manager.createJob(
      validIntent({
        ...signed,
        inputFile: { name: TEST_INVITE_INPUT_NAME },
        inputCsv: undefined,
      }),
    );

    expect(treeOf(secrets)).toEqual(before);
    expect(modeEnforced || process.getuid?.() === 0).toBe(true);
  });

  test("the identity file itself is not rewritten by a read", async () => {
    const root = scratchDir("readonly-bytes");
    const secrets = scratchDir("readonly-bytes-secrets");
    const identityPath = path.join(secrets, PICKED_IDENTITY_NAME);
    writeIdentity(identityPath);
    const before = fs.statSync(identityPath).mtimeMs;
    const manager = makeManager({ dataRoot: root, jobSecretsDir: secrets });
    await manager.resolveSigningFingerprint({
      identityLabel: "Agency A",
      identityLocation: { mount: "secrets", subPath: [PICKED_IDENTITY_NAME] },
    });
    expect(fs.statSync(identityPath).mtimeMs).toBe(before);
  });
});

describe("the boundary shows no container path", () => {
  type Handlers = Record<
    string,
    (ctx: { request: Request; params: Record<string, string> }) => unknown
  >;

  function handlersOf(route: { handlers: unknown }): Handlers {
    const handlers = route.handlers;
    if (typeof handlers !== "object" || handlers === null)
      throw new Error("route exposes no plain handlers object");
    return handlers as Handlers;
  }

  function jobRequest(url: string, body: unknown): Request {
    return new Request(url, {
      method: "POST",
      headers: { host: "localhost", "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  /** Seed the global manager the routes read, pointed at the stub CLI. */
  function seed(options: {
    jobRendezvousDir?: string;
    identityIn?: "secrets" | "none";
    mints?: Awaited<ReturnType<typeof minting>>;
  }): { root: string; secrets: string } {
    const root = scratchDir("route-location");
    const secrets = scratchDir("route-location-secrets");
    if (options.identityIn === "secrets")
      writeIdentity(path.join(secrets, PICKED_IDENTITY_NAME));
    vi.stubEnv("JOB_DATA_ROOT", root);
    vi.stubEnv("JOB_CLI_BINARY", STUB_CLI_PATH);
    const manager = makeManager({
      dataRoot: root,
      jobSecretsDir: secrets,
      ...(options.jobRendezvousDir !== undefined
        ? { jobRendezvousDir: options.jobRendezvousDir }
        : {}),
      ...options.mints,
    });
    (globalThis as { jobManagerInstance?: JobManager }).jobManagerInstance =
      manager;
    return { root, secrets };
  }

  test("a resolved read answers with the picked file's name and no path", async () => {
    const { root, secrets } = seed({ identityIn: "none" });
    const fingerprint = await writeSigningKey(
      path.join(secrets, PICKED_IDENTITY_NAME),
    );
    const response = (await handlersOf(FingerprintRoute).POST({
      request: jobRequest("http://localhost/api/jobs/signing/fingerprint", {
        identity: "Agency A",
        identityLocation: { mount: "secrets", subPath: [PICKED_IDENTITY_NAME] },
      }),
      params: {},
    })) as Response;
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({
      status: "ok",
      fingerprint,
      boundIdentity: "Agency A",
      created: false,
      identityFileName: PICKED_IDENTITY_NAME,
    });
    expect(text).not.toContain(secrets);
    expect(text).not.toContain(root);
  });

  test("an unresolvable location is a 400 naming the field and no path", async () => {
    const { root, secrets } = seed({ identityIn: "none" });
    const response = (await handlersOf(FingerprintRoute).POST({
      request: jobRequest("http://localhost/api/jobs/signing/fingerprint", {
        identity: "Agency A",
        identityLocation: {
          mount: "secrets",
          subPath: ["missing-dir", PICKED_IDENTITY_NAME],
        },
      }),
      params: {},
    })) as Response;
    expect(response.status).toBe(400);
    const text = await response.text();
    expect(text).toContain("identityLocation");
    expect(text).not.toContain(secrets);
    expect(text).not.toContain(root);
    expect(text).not.toContain("missing-dir");
  });

  test("nothing at the picked path answers absent, with no other field", async () => {
    seed({ identityIn: "none" });
    const response = (await handlersOf(FingerprintRoute).POST({
      request: jobRequest("http://localhost/api/jobs/signing/fingerprint", {
        identity: "Agency A",
        identityLocation: { mount: "secrets", subPath: [PICKED_IDENTITY_NAME] },
      }),
      params: {},
    })) as Response;
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "absent" });
  });

  test("a job create with an unresolvable location is an empty-bodied 400", async () => {
    const { root } = seed({
      identityIn: "none",
      jobRendezvousDir: scratchDir("route-location-rvz"),
    });
    const response = (await handlersOf(JobsRoute).POST({
      request: jobRequest(
        "http://localhost/api/jobs",
        openedConfigurationRun(
          root,
          validIntent(signedAt(["missing-dir", PICKED_IDENTITY_NAME])),
          { sharedFolder: scratchDir("route-location-shared") },
        ),
      ),
      params: {},
    })) as Response;
    expect(response.status).toBe(400);
    expect(await response.text()).toBe("");
  });

  test("a mint on a saved credential that is the picked identity answers its refusal token", async () => {
    const { root, secrets } = seed({
      identityIn: "secrets",
      mints: await minting(),
    });
    const manager = (globalThis as { jobManagerInstance?: JobManager })
      .jobManagerInstance!;
    manager.authorSftpServer({
      host: "sftp.partner.example",
      hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
      credential: {
        kind: "ref",
        ref: `@${path.join(secrets, PICKED_IDENTITY_NAME)}`,
        credType: "private_key",
      },
    });
    const response = (await handlersOf(InvitationRoute).POST({
      request: jobRequest(
        "http://localhost/api/jobs/invitation",
        sftpInvitationRequest(signedAt([PICKED_IDENTITY_NAME])),
      ),
      params: {},
    })) as Response;
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      reason: "sftp-credential-console-file",
    });
    expect(fs.readdirSync(root)).toEqual([]);
  });

  test("an unmodeled path field beside the location is a 400", async () => {
    seed({ identityIn: "secrets" });
    const response = (await handlersOf(FingerprintRoute).POST({
      request: jobRequest("http://localhost/api/jobs/signing/fingerprint", {
        identity: "Agency A",
        identityFile: "/etc/shadow",
        identityLocation: { mount: "secrets", subPath: [PICKED_IDENTITY_NAME] },
      }),
      params: {},
    })) as Response;
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain("shadow");
  });

  test("an unknown mount id is a 400", async () => {
    seed({ identityIn: "secrets" });
    const response = (await handlersOf(FingerprintRoute).POST({
      request: jobRequest("http://localhost/api/jobs/signing/fingerprint", {
        identity: "Agency A",
        identityLocation: { mount: "data", subPath: [PICKED_IDENTITY_NAME] },
      }),
      params: {},
    })) as Response;
    expect(response.status).toBe(400);
  });
});

describe("the intent schema bounds the location", () => {
  test("an sftp mint resolves the option the same way", async () => {
    const root = scratchDir("sftp-location");
    const secrets = scratchDir("sftp-location-secrets");
    writeIdentity(path.join(secrets, PICKED_IDENTITY_NAME));
    const manager = makeManager({
      dataRoot: root,
      jobSecretsDir: secrets,
      ...(await minting()),
    });
    const credentialDir = scratchDir("sftp-location-cred");
    const credentialPath = path.join(credentialDir, "password");
    fs.writeFileSync(credentialPath, "s3cret\n");
    manager.authorSftpServer({
      host: "sftp.example.org",
      username: "linkage",
      path: "/exchange",
      hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
      credential: {
        kind: "ref",
        ref: `@${credentialPath}`,
        credType: "password",
      },
    });
    await manager.mintInvitation(
      sftpInvitationRequest(signedAt([PICKED_IDENTITY_NAME])),
    );
    expect(composedSigning(root)).toMatchObject({
      identity_file: path.join(fs.realpathSync(secrets), PICKED_IDENTITY_NAME),
    });
  });
});

describe("whether a configuration's identity file names the console's", () => {
  test("a link to the identity names it, through a linked mount too", () => {
    const secrets = scratchDir("secrets");
    const identity = path.join(secrets, PICKED_IDENTITY_NAME);
    writeIdentity(identity);
    const linkedMount = path.join(scratchDir("links"), "secrets");
    fs.symlinkSync(secrets, linkedMount);
    const linkedFile = path.join(scratchDir("links"), "identity.json");
    fs.symlinkSync(identity, linkedFile);
    const resolved = resolveSigningIdentityPath({
      dataRoot: scratchDir("data"),
      secretsDir: secrets,
      location: { mount: "secrets", subPath: [PICKED_IDENTITY_NAME] },
    });
    expect(
      namesSigningIdentity(
        path.join(linkedMount, PICKED_IDENTITY_NAME),
        resolved,
        scratchDir("data"),
      ),
    ).toBe(true);
    expect(namesSigningIdentity(linkedFile, resolved, scratchDir("data"))).toBe(
      true,
    );
  });

  test("a different file does not name it", () => {
    const secrets = scratchDir("secrets");
    const identity = path.join(secrets, PICKED_IDENTITY_NAME);
    const other = path.join(secrets, "other.json");
    writeIdentity(identity);
    writeIdentity(other);
    expect(namesSigningIdentity(other, identity, secrets)).toBe(false);
  });

  test("a relative spelling names it from the configuration's folder only", () => {
    const dataRoot = scratchDir("data");
    const identity = signingIdentityPath(dataRoot);
    writeIdentity(identity);
    expect(
      namesSigningIdentity(SIGNING_IDENTITY_FILE_NAME, identity, dataRoot),
    ).toBe(true);
    expect(
      namesSigningIdentity(
        SIGNING_IDENTITY_FILE_NAME,
        identity,
        scratchDir("elsewhere"),
      ),
    ).toBe(false);
    expect(namesSigningIdentity("other.json", identity, dataRoot)).toBe(false);
  });

  test("a ~ spelling names the file in the home directory, not the console's", () => {
    const dataRoot = scratchDir("data");
    const identity = signingIdentityPath(dataRoot);
    writeIdentity(identity);
    expect(
      namesSigningIdentity(
        `~/${SIGNING_IDENTITY_FILE_NAME}`,
        identity,
        dataRoot,
      ),
    ).toBe(false);
  });

  test("a path not there yet names it by its folder's real path", () => {
    const dataRoot = scratchDir("data");
    const linkedRoot = path.join(scratchDir("links"), "data");
    fs.symlinkSync(dataRoot, linkedRoot);
    expect(
      namesSigningIdentity(
        path.join(linkedRoot, SIGNING_IDENTITY_FILE_NAME),
        signingIdentityPath(dataRoot),
        dataRoot,
      ),
    ).toBe(true);
  });

  test("a relative spelling through a linked folder and a .. names the file the system opens", () => {
    const dataRoot = scratchDir("data");
    const other = scratchDir("other");
    fs.mkdirSync(path.join(other, "sub"));
    fs.symlinkSync(path.join(other, "sub"), path.join(dataRoot, "link"));
    const own = signingIdentityPath(dataRoot);
    const theirs = path.join(other, SIGNING_IDENTITY_FILE_NAME);
    writeIdentity(own);
    writeIdentity(theirs);
    const spelled = `link/../${SIGNING_IDENTITY_FILE_NAME}`;
    expect(namesSigningIdentity(spelled, own, dataRoot)).toBe(false);
    expect(namesSigningIdentity(spelled, theirs, dataRoot)).toBe(true);
  });

  test("a credential reference through a linked folder and a .. names the file the system opens", () => {
    const base = scratchDir("data");
    const other = scratchDir("other");
    fs.mkdirSync(path.join(other, "sub"));
    fs.symlinkSync(path.join(other, "sub"), path.join(base, "link"));
    expect(credentialReferencePath("@link/../token", base)).toBe(
      path.join(fs.realpathSync(other), "token"),
    );
  });

  test("is held as the default, a pick in the secrets mount, or the setting itself", () => {
    const dataRoot = scratchDir("data");
    const secrets = scratchDir("secrets");
    fs.mkdirSync(path.join(secrets, "keys"));
    const picked = path.join(secrets, "keys", PICKED_IDENTITY_NAME);
    writeIdentity(picked);
    const linkedMount = path.join(scratchDir("links"), "secrets");
    fs.symlinkSync(secrets, linkedMount);
    const mounts = { dataRoot, secretsDir: secrets };
    expect(
      consoleSigningIdentityLocation(signingIdentityPath(dataRoot), mounts),
    ).toEqual({ mount: "folder" });
    for (const spelled of [
      picked,
      path.join(linkedMount, "keys", PICKED_IDENTITY_NAME),
    ])
      expect(consoleSigningIdentityLocation(spelled, mounts)).toEqual({
        mount: "secrets",
        subPath: ["keys", PICKED_IDENTITY_NAME],
      });
    for (const identityFile of [
      "/home/operator/identity.json",
      PICKED_IDENTITY_NAME,
    ])
      expect(consoleSigningIdentityLocation(identityFile, mounts)).toEqual({
        mount: "configuration",
        identityFile,
      });
    expect(
      consoleSigningIdentityLocation(SIGNING_IDENTITY_FILE_NAME, mounts),
    ).toEqual({ mount: "folder" });
    expect(
      consoleSigningIdentityLocation(picked, {
        dataRoot,
        secretsDir: undefined,
      }),
    ).toEqual({ mount: "configuration", identityFile: picked });
  });
});

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, describe, expect, test, vi } from "vitest";
import { parse as parseYaml } from "yaml";

import {
  AcceptanceChoicesRefusedError,
  AcceptanceRefusedError,
  JobIntentUncomposableError,
  JobSftpCredentialConsoleOwnedError,
  SftpUnavailableError,
} from "@jobs/jobErrors";
import { JOB_FILE_NAMES } from "@alcove/console-job-api/intentSchemas";
import { JobManager } from "@jobs/jobManager";
import { encodeInvitation } from "@alcove/exchange-file/invitation";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import {
  STUB_ACCEPT_SERVER_PASSWORD,
  STUB_CLI_PATH,
  TEST_ACCEPTED_INVITATION,
  TEST_HOST_KEY_FINGERPRINT,
  TEST_INVITE_INPUT_NAME,
  VALID_SHARED_SECRET,
  acceptStubEnv,
  acceptedConfigDocument,
  holdTestInvitation,
  inviteInputDir,
  testHeldInvitations,
  validFiledropAcceptanceIntent,
  validLinkageTerms,
  validSftpAcceptanceIntent,
} from "../../utils/jobFixtures";

import type { AuthoredCredential } from "@alcove/console-job-api/sftpConnection";
import type { ConnectionEndpoint } from "@alcove/exchange-file/invitation";
import type { HeldInvitations } from "@jobs/heldInvitations";
import type { JobAcceptanceIntent } from "@alcove/console-job-api/intentSchemas";
import type { JobRecord } from "@jobs/jobManager";

// A console SFTP or shared-folder acceptance runs the online form of
// `alcove accept`: the connection the console holds is its URL and flags,
// whatever server or folders the invitation names, and the CLI writes the
// working folder's alcove.yaml and .alcove.key from them. The console sets
// this party's other choices in that alcove.yaml, then runs the exchange over
// the pair.

const AUTHORED_HOST = "authored.sftp.test";
const PARTNER_HOST = "partner.sftp.test";

const RETAIN_MODE = {
  retainFiles: true,
  locklessRendezvous: true,
  timestampInFilename: true,
};

const { scratchDir, cleanup } = trackScratchDirs();
const managers: Array<JobManager> = [];

afterEach(async () => {
  for (const manager of managers.splice(0)) await manager.shutdown();
  cleanup();
});

/** The connection a console holds: an authored SFTP directory or pair, or
 * one mounted shared folder or a pair. */
type HeldKind = "sftp" | "sftp-split" | "filedrop" | "filedrop-split";

interface HeldConsole {
  manager: JobManager;
  dataRoot: string;
  inputs: string;
  /** The pasted SFTP credential's file, on an SFTP console. */
  pastedPath: string | undefined;
  rendezvous: string | undefined;
  outbound: string | undefined;
  /** The invitations its start page holds. */
  heldInvitations: HeldInvitations;
}

/**
 * A console holding `kind`, whose stub `alcove accept` writes the connection
 * `written` gives for the console's own folders, with `childEnv` added.
 */
function consoleHolding(
  kind: HeldKind,
  written: (folders: {
    rendezvous: string | undefined;
    outbound: string | undefined;
  }) => Record<string, unknown>,
  childEnv: Record<string, string> = {},
): HeldConsole {
  const dataRoot = scratchDir("accept-folder");
  const inputs = inviteInputDir(scratchDir);
  const sharedFolder = kind === "filedrop" || kind === "filedrop-split";
  const rendezvous = sharedFolder ? scratchDir("rendezvous-in") : undefined;
  const outbound =
    kind === "filedrop-split" ? scratchDir("rendezvous-out") : undefined;
  const credentialScratchDir = scratchDir("pasted-credentials");
  const heldInvitations = testHeldInvitations();
  const manager = new JobManager({
    dataRoot,
    binaryPath: STUB_CLI_PATH,
    heldInvitations,
    jobInputDir: inputs,
    credentialScratchDir,
    ...(rendezvous !== undefined ? { jobRendezvousDir: rendezvous } : {}),
    ...(outbound !== undefined ? { jobRendezvousOutboundDir: outbound } : {}),
    childEnv: {
      ...acceptStubEnv({ connection: written({ rendezvous, outbound }) }),
      STUB_FD3_EVENTS: JSON.stringify([]),
      ...childEnv,
    },
  });
  managers.push(manager);
  if (!sharedFolder)
    manager.authorSftpServer({
      host: AUTHORED_HOST,
      username: "linkage",
      ...(kind === "sftp-split"
        ? { inboundPath: "/exchange/in", outboundPath: "/exchange/out" }
        : { path: "/exchange" }),
      hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
      credential: { kind: "raw", value: "s3cret", credType: "password" },
    });
  const pasted = fs.readdirSync(credentialScratchDir).at(0);
  return {
    manager,
    dataRoot,
    inputs,
    pastedPath:
      pasted !== undefined
        ? path.join(credentialScratchDir, pasted)
        : undefined,
    rendezvous,
    outbound,
    heldInvitations,
  };
}

/** The connection argv `alcove accept` is given on a console holding
 * `kind`: the same whatever the invitation names. */
function heldConnectionArgv(kind: HeldKind, held: HeldConsole): Array<string> {
  const signIn = [
    "--server-username=linkage",
    `--server-password=@${held.pastedPath}`,
    `--server-host-key-fingerprint=${TEST_HOST_KEY_FINGERPRINT}`,
  ];
  switch (kind) {
    case "sftp":
      return [
        "--keep-url-folder",
        ...signIn,
        `sftp://${AUTHORED_HOST}/exchange`,
      ];
    case "sftp-split":
      return [
        "--retain-files",
        "--outbound-path=/exchange/out",
        ...signIn,
        `sftp://${AUTHORED_HOST}/exchange/in`,
      ];
    case "filedrop":
      return ["--keep-url-folder", pathToFileURL(held.rendezvous!).href];
    case "filedrop-split":
      return [
        "--retain-files",
        `--outbound-path=${held.outbound}`,
        pathToFileURL(held.rendezvous!).href,
      ];
  }
}

/**
 * The connection the CLI's online form writes for a console holding `kind`
 * accepting an invitation naming `endpoint`: the console's own connection,
 * in retain mode where either side splits its folders. One held folder
 * serves both directions even against a pair on the console's own server.
 */
function writtenConnection(
  kind: HeldKind,
  endpoint: ConnectionEndpoint | undefined,
  folders: { rendezvous: string | undefined; outbound: string | undefined },
): Record<string, unknown> {
  const endpointSplit =
    endpoint !== undefined &&
    "inboundPath" in endpoint &&
    !!endpoint.inboundPath;
  const retain =
    endpointSplit || kind === "sftp-split" || kind === "filedrop-split"
      ? { options: RETAIN_MODE }
      : {};
  if (kind === "filedrop" || kind === "filedrop-split")
    return {
      channel: "filedrop",
      ...(folders.outbound !== undefined
        ? { inboundPath: folders.rendezvous, outboundPath: folders.outbound }
        : { path: folders.rendezvous }),
      ...retain,
    };
  const directories =
    kind === "sftp-split"
      ? { inboundPath: "/exchange/in", outboundPath: "/exchange/out" }
      : { path: "/exchange" };
  return {
    channel: "sftp",
    server: {
      host: AUTHORED_HOST,
      username: "linkage",
      ...directories,
      hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
      password: STUB_ACCEPT_SERVER_PASSWORD,
    },
    ...retain,
  };
}

/** An invitation naming `endpoint`, or no connection where it is undefined,
 * stating the retain mode a pair requires. */
async function invitationNaming(
  endpoint: ConnectionEndpoint | undefined,
): Promise<string> {
  return encodeInvitation({
    version: "1",
    linkageTerms: validLinkageTerms(),
    sharedSecret: VALID_SHARED_SECRET,
    expires: new Date(Date.now() + 3_600_000).toISOString(),
    ...(endpoint !== undefined ? { connectionEndpoint: endpoint } : {}),
    ...(endpoint !== undefined && "inboundPath" in endpoint
      ? { inviterRetainsFiles: true }
      : {}),
  });
}

/** The acceptance a console holding `kind` creates, keeping every file on a
 * split connection. */
function acceptanceOn(
  kind: HeldKind,
  invitationReference: string,
): JobAcceptanceIntent {
  const options =
    kind === "sftp-split" || kind === "filedrop-split"
      ? { options: { retainFiles: true } }
      : {};
  return kind === "sftp" || kind === "sftp-split"
    ? validSftpAcceptanceIntent({ invitationReference, ...options })
    : validFiledropAcceptanceIntent({ invitationReference, ...options });
}

/** The argv `alcove accept` recorded, its invitation, and the connection
 * part between the label and the invitation. */
function recordedAccept(record: string): {
  argv: Array<string>;
  invitation: string;
  connectionArgv: Array<string>;
} {
  const { argv, invitation } = JSON.parse(fs.readFileSync(record, "utf8")) as {
    argv: Array<string>;
    invitation: string;
  };
  return {
    argv,
    invitation,
    connectionArgv: argv.slice(
      argv.indexOf('--identity="Accepting Org"') + 1,
      argv.findIndex((token) => token.startsWith("@")),
    ),
  };
}

async function exited(manager: JobManager, id: string): Promise<JobRecord> {
  await vi.waitFor(() => expect(manager.getJob(id)?.terminal).not.toBeNull(), {
    timeout: 20_000,
  });
  return manager.getJob(id)!;
}

/** The messages of the warnings `job`'s stream carries. */
function warningsOf(job: JobRecord): Array<string> {
  return job.events.flatMap(({ event }) =>
    event.type === "warning" ? [String(event.message)] : [],
  );
}

/** The connection options the alcove.yaml in `dataRoot` states. */
function acceptedOptions(dataRoot: string): Record<string, unknown> {
  const { connection } = parseYaml(
    fs.readFileSync(path.join(dataRoot, JOB_FILE_NAMES.config), "utf8"),
  ) as { connection: { options?: Record<string, unknown> } };
  return connection.options ?? {};
}

const HELD_KINDS: Array<[string, HeldKind]> = [
  ["an SFTP directory", "sftp"],
  ["an SFTP directory pair", "sftp-split"],
  ["one shared folder", "filedrop"],
  ["a pair of shared folders", "filedrop-split"],
];

const INVITATION_KINDS: Array<[string, ConnectionEndpoint | undefined]> = [
  [
    "a directory on another SFTP server",
    { channel: "sftp", host: PARTNER_HOST, port: 2222, path: "/drop" },
  ],
  [
    "a directory pair on the console's own SFTP server",
    {
      channel: "sftp",
      host: AUTHORED_HOST,
      inboundPath: "/partner/in",
      outboundPath: "/partner/out",
    },
  ],
  ["one shared folder", { channel: "filedrop", path: "partner-drop" }],
  [
    "a pair of shared folders",
    {
      channel: "filedrop",
      inboundPath: "partner-in",
      outboundPath: "partner-out",
    },
  ],
  ["no connection", undefined],
];

describe("an SFTP or shared-folder acceptance", () => {
  test.each(
    HELD_KINDS.flatMap(([heldLabel, kind]) =>
      INVITATION_KINDS.map(
        ([invitationLabel, endpoint]) =>
          [heldLabel, invitationLabel, kind, endpoint] as const,
      ),
    ),
  )(
    "on a console holding %s, of an invitation naming %s, runs alcove accept with the console's own connection and starts the exchange",
    async (_, __, kind, endpoint) => {
      const record = path.join(scratchDir("accept-record"), "accept.json");
      const held = consoleHolding(
        kind,
        (folders) => writtenConnection(kind, endpoint, folders),
        { STUB_ACCEPT_RECORD_FILE: record },
      );
      const invitation = await invitationNaming(endpoint);
      const job = await exited(
        held.manager,
        await held.manager.createJob(
          acceptanceOn(
            kind,
            holdTestInvitation(held.heldInvitations, invitation),
          ),
        ),
      );
      expect(job.workingFolderPair).not.toBeNull();
      const accepted = recordedAccept(record);
      expect(accepted.invitation).toBe(invitation);
      expect(accepted.connectionArgv).toEqual(heldConnectionArgv(kind, held));
      expect(accepted.argv.join(" ")).not.toMatch(/s3cret|partner/);
    },
  );

  test.each(
    (["sftp", "sftp-split"] as const).flatMap((kind) =>
      INVITATION_KINDS.map(
        ([label, endpoint]) => [kind, label, endpoint] as const,
      ),
    ),
  )(
    "passes the authored host-key pin on a %s console accepting %s",
    async (kind, _label, endpoint) => {
      const record = path.join(scratchDir("accept-record"), "accept.json");
      const held = consoleHolding(
        kind,
        (folders) => writtenConnection(kind, endpoint, folders),
        { STUB_ACCEPT_RECORD_FILE: record },
      );
      await exited(
        held.manager,
        await held.manager.createJob(
          acceptanceOn(
            kind,
            holdTestInvitation(
              held.heldInvitations,
              await invitationNaming(endpoint),
            ),
          ),
        ),
      );
      expect(recordedAccept(record).connectionArgv).toContain(
        `--server-host-key-fingerprint=${TEST_HOST_KEY_FINGERPRINT}`,
      );
    },
  );
});

describe("an SFTP acceptance", () => {
  function sftpConsole(childEnv: Record<string, string> = {}): HeldConsole {
    return consoleHolding(
      "sftp",
      (folders) => writtenConnection("sftp", undefined, folders),
      childEnv,
    );
  }

  test("runs alcove accept with the authored sign-in as its flags, the credential by reference", async () => {
    const record = path.join(scratchDir("accept-record"), "accept.json");
    const { manager, dataRoot, inputs, pastedPath } = sftpConsole({
      STUB_ACCEPT_RECORD_FILE: record,
    });
    await exited(
      manager,
      await manager.createJob(validSftpAcceptanceIntent({ csvDelimiter: ";" })),
    );
    const accepted = JSON.parse(fs.readFileSync(record, "utf8")) as {
      argv: Array<string>;
      invitationPath: string;
      invitation: string;
    };
    expect(accepted.argv).toEqual([
      "accept",
      "--log-level=warn",
      "--consent-to-terms",
      "--no-run",
      `--config-file=${path.join(dataRoot, JOB_FILE_NAMES.config)}`,
      `--key-file=${path.join(dataRoot, JOB_FILE_NAMES.key)}`,
      '--identity="Accepting Org"',
      "--csv-delimiter=;",
      "--keep-url-folder",
      "--server-username=linkage",
      `--server-password=@${pastedPath}`,
      `--server-host-key-fingerprint=${TEST_HOST_KEY_FINGERPRINT}`,
      `sftp://${AUTHORED_HOST}/exchange`,
      `@${accepted.invitationPath}`,
      fs.realpathSync(path.join(inputs, TEST_INVITE_INPUT_NAME)),
    ]);
    expect(accepted.invitation).toBe(TEST_ACCEPTED_INVITATION);
    expect(accepted.argv.join(" ")).not.toContain("s3cret");
  });

  test("writes this party's other choices into the accepted file, and the run keeps its pasted credential", async () => {
    const { manager, dataRoot, pastedPath } = sftpConsole();
    const id = await manager.createJob(
      validSftpAcceptanceIntent({ options: { pollIntervalMs: 5000 } }),
    );
    const job = await exited(manager, id);
    expect(job.exchangeFiles?.configPath).toBe(
      path.join(dataRoot, JOB_FILE_NAMES.config),
    );
    expect(
      fs.readFileSync(path.join(dataRoot, JOB_FILE_NAMES.config), "utf8"),
    ).toContain("poll_interval_ms: 5000");
    expect(manager.getJobHandoff(id)?.credentialPasted).toBe(true);
    manager.clearAuthoredSftpServer();
    expect(fs.existsSync(pastedPath!)).toBe(true);
  });

  test("over an alcove.yaml already there keeps its connection and settings, and the run and its hand-off use the credential it names", async () => {
    const { manager, dataRoot, pastedPath } = sftpConsole();
    const operatorCredential = path.join(scratchDir("operator"), "password");
    fs.writeFileSync(operatorCredential, "operator-password\n");
    const kept = acceptedConfigDocument({
      connection: {
        channel: "sftp",
        server: {
          host: "kept.example.org",
          username: "operator",
          path: "/kept",
          hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
          password: `@${operatorCredential}`,
        },
      },
    });
    fs.writeFileSync(path.join(dataRoot, JOB_FILE_NAMES.config), kept);
    const id = await manager.createJob(
      validSftpAcceptanceIntent({ options: { pollIntervalMs: 5000 } }),
    );
    await exited(manager, id);
    expect(
      fs.readFileSync(path.join(dataRoot, JOB_FILE_NAMES.config), "utf8"),
    ).toBe(kept);
    expect(manager.getJobHandoff(id)?.credentialPasted).toBe(false);
    manager.clearAuthoredSftpServer();
    expect(fs.existsSync(pastedPath!)).toBe(false);
  });

  test("a refused choice leaves the accepted files, and a corrected create runs over them with no second accept", async () => {
    const record = path.join(scratchDir("accept-record"), "accept.json");
    const { manager, dataRoot } = sftpConsole({
      STUB_ACCEPT_RECORD_FILE: record,
    });
    const refusal = await manager
      .createJob(
        validSftpAcceptanceIntent({ options: { peerTimeoutMs: 2500 } }),
      )
      .catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(AcceptanceChoicesRefusedError);
    expect((refusal as AcceptanceChoicesRefusedError).detail).toContain(
      "connection.options.peer_timeout_ms takes a whole number of seconds",
    );
    expect(fs.readdirSync(dataRoot).sort()).toEqual(
      [JOB_FILE_NAMES.config, JOB_FILE_NAMES.key].sort(),
    );
    expect(manager.occupiedSlotId()).toBeNull();

    fs.rmSync(record);
    await exited(
      manager,
      await manager.createJob(
        validSftpAcceptanceIntent({ options: { peerTimeoutMs: 60_000 } }),
      ),
    );
    expect(fs.existsSync(record)).toBe(false);
    expect(acceptedOptions(dataRoot)).toMatchObject({
      peer_timeout_ms: 60_000,
    });
  });

  describe("retried", () => {
    const AUTHORED = {
      host: AUTHORED_HOST,
      username: "linkage",
      path: "/exchange",
      hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
    };
    const OTHER_PIN = `SHA256:${"B".repeat(42)}A`;

    function pasted(value: string): AuthoredCredential {
      return { kind: "raw", value, credType: "password" };
    }

    function configText({ dataRoot }: HeldConsole): string {
      return fs.readFileSync(
        path.join(dataRoot, JOB_FILE_NAMES.config),
        "utf8",
      );
    }

    function serverIn(held: HeldConsole): Record<string, unknown> {
      const { connection } = parseYaml(configText(held)) as {
        connection: { server: Record<string, unknown> };
      };
      return connection.server;
    }

    function pastedFiles({ pastedPath }: HeldConsole): Array<string> {
      const folder = path.dirname(pastedPath!);
      // A record of what names a credential is beside it, its name suffixed.
      return fs
        .readdirSync(folder)
        .filter((name) => !name.includes("."))
        .map((name) => path.join(folder, name));
    }

    async function run({ manager }: HeldConsole): Promise<JobRecord> {
      const job = await exited(
        manager,
        await manager.createJob(validSftpAcceptanceIntent()),
      );
      await manager.deleteJob(job.id);
      return job;
    }

    test("on an untouched or a cleared connection leaves the file as it is", async () => {
      const held = sftpConsole();
      await run(held);
      const written = configText(held);
      await run(held);
      expect(configText(held)).toBe(written);
      held.manager.clearAuthoredSftpServer();
      await run(held);
      expect(configText(held)).toBe(written);
      expect(pastedFiles(held)).toEqual([held.pastedPath]);
    });

    test("on another server writes that server, its own pin and its credential's reference, and deletes the replaced pasted credential", async () => {
      const held = sftpConsole();
      await run(held);
      held.manager.authorSftpServer({
        host: "other.example.org",
        port: 2222,
        username: "analyst",
        path: "/other",
        hostKeyFingerprint: OTHER_PIN,
        credential: pasted("corrected"),
      });
      expect(pastedFiles(held)).toHaveLength(2);
      const job = await run(held);
      expect(warningsOf(job)).toEqual([]);
      const [kept, ...others] = pastedFiles(held);
      expect(others).toEqual([]);
      expect(kept).not.toBe(held.pastedPath);
      expect(serverIn(held)).toEqual({
        host: "other.example.org",
        port: 2222,
        username: "analyst",
        path: "/other",
        host_key_fingerprint: OTHER_PIN,
        password: `@${kept}`,
      });
      expect(configText(held)).not.toContain("corrected");
      held.manager.clearAuthoredSftpServer();
      expect(fs.readFileSync(kept, "utf8")).toContain("corrected");
    });

    test("on a corrected credential alone changes no other setting, the pin included", async () => {
      const held = sftpConsole();
      await run(held);
      const { password: _none, ...before } = serverIn(held);
      const operatorCredential = path.join(scratchDir("operator"), "password");
      fs.writeFileSync(operatorCredential, "corrected\n");
      held.manager.authorSftpServer({
        ...AUTHORED,
        credential: {
          kind: "ref",
          ref: `@${operatorCredential}`,
          credType: "password",
        },
      });
      await run(held);
      expect(serverIn(held)).toEqual({
        ...before,
        password: `@${operatorCredential}`,
      });
      expect(pastedFiles(held)).toEqual([]);

      held.manager.authorSftpServer({
        ...AUTHORED,
        credential: pasted("again"),
      });
      await run(held);
      expect(fs.existsSync(operatorCredential)).toBe(true);
    });

    test("on a private key with a pasted passphrase writes both paths, and a key without one removes it", async () => {
      const held = sftpConsole();
      await run(held);
      const key = { ...pasted("pasted-key"), credType: "private_key" as const };
      held.manager.authorSftpServer({
        ...AUTHORED,
        credential: key,
        privateKeyPassphrase: { kind: "raw", value: "pasted-phrase" },
      });
      await run(held);
      const written = serverIn(held);
      expect(written).not.toHaveProperty("password");
      expect(
        pastedFiles(held)
          .map((file) => `@${file}`)
          .sort(),
      ).toEqual([written.private_key, written.private_key_passphrase].sort());
      expect(configText(held)).not.toMatch(/pasted-(key|phrase)/);

      held.manager.authorSftpServer({ ...AUTHORED, credential: key });
      await run(held);
      expect(serverIn(held)).not.toHaveProperty("private_key_passphrase");
      expect(pastedFiles(held)).toHaveLength(1);
    });

    test("on a directory pair the file's retain mode does not allow is refused, with the file and its credential as they were", async () => {
      const held = sftpConsole();
      await run(held);
      const written = configText(held);
      held.manager.authorSftpServer({
        host: AUTHORED_HOST,
        username: "linkage",
        inboundPath: "/exchange/in",
        outboundPath: "/exchange/out",
        hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
        credential: pasted("corrected"),
      });
      await expect(run(held)).rejects.toBeInstanceOf(
        AcceptanceChoicesRefusedError,
      );
      expect(configText(held)).toBe(written);
      expect(fs.existsSync(held.pastedPath!)).toBe(true);
    });

    test("on a credential file that holds a signing identity is refused", async () => {
      const held = sftpConsole();
      await run(held);
      const written = configText(held);
      const credential = path.join(scratchDir("operator"), "password");
      fs.writeFileSync(credential, "corrected");
      held.manager.authorSftpServer({
        ...AUTHORED,
        credential: {
          kind: "ref",
          ref: `@${credential}`,
          credType: "password",
        },
      });
      fs.writeFileSync(
        credential,
        JSON.stringify({
          version: "v",
          privateKey: { d: "d" },
          certificate: {},
        }),
      );
      await expect(run(held)).rejects.toBeInstanceOf(
        JobSftpCredentialConsoleOwnedError,
      );
      expect(configText(held)).toBe(written);
    });
  });

  test("a retry that turns retain mode off again removes it where the accept did not write it", async () => {
    const { manager, dataRoot } = sftpConsole();
    const first = await exited(
      manager,
      await manager.createJob(
        validSftpAcceptanceIntent({ options: { retainFiles: true } }),
      ),
    );
    const retained = {
      retain_files: true,
      timestamp_in_filename: true,
      lockless_rendezvous: true,
    };
    expect(acceptedOptions(dataRoot)).toMatchObject(retained);
    await manager.deleteJob(first.id);
    const kept = await exited(
      manager,
      await manager.createJob(
        validSftpAcceptanceIntent({ options: { retainFiles: true } }),
      ),
    );
    expect(acceptedOptions(dataRoot)).toMatchObject(retained);
    await manager.deleteJob(kept.id);
    await exited(manager, await manager.createJob(validSftpAcceptanceIntent()));
    for (const name of Object.keys(retained))
      expect(acceptedOptions(dataRoot)).not.toHaveProperty(name);
  });

  test("a retry that leaves retain mode unset keeps it where the invitation required it", async () => {
    const held = consoleHolding("sftp", (folders) =>
      writtenConnection(
        "sftp",
        {
          channel: "sftp",
          host: AUTHORED_HOST,
          inboundPath: "/partner/in",
          outboundPath: "/partner/out",
        },
        folders,
      ),
    );
    const first = await exited(
      held.manager,
      await held.manager.createJob(
        validSftpAcceptanceIntent({ options: { retainFiles: true } }),
      ),
    );
    await held.manager.deleteJob(first.id);
    await exited(
      held.manager,
      await held.manager.createJob(validSftpAcceptanceIntent()),
    );
    expect(acceptedOptions(held.dataRoot)).toMatchObject({
      retain_files: true,
      timestamp_in_filename: true,
      lockless_rendezvous: true,
    });
  });

  test("a non-zero exit keeps nothing and runs nothing, with the command's message", async () => {
    const { manager, dataRoot, pastedPath } = sftpConsole({
      STUB_ACCEPT_EXIT_CODE: "65",
      STUB_ACCEPT_STDERR: "error: the invitation has expired\n",
    });
    const refusal = await manager
      .createJob(validSftpAcceptanceIntent())
      .catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(AcceptanceRefusedError);
    expect((refusal as AcceptanceRefusedError).cliMessage).toContain(
      "the invitation has expired",
    );
    expect((refusal as AcceptanceRefusedError).filesKept).toEqual([]);
    expect(fs.readdirSync(dataRoot)).toEqual([]);
    expect(manager.occupiedSlotId()).toBeNull();
    expect(fs.existsSync(pastedPath!)).toBe(true);
  });

  test("with no connection set up is refused before alcove accept runs", async () => {
    const record = path.join(scratchDir("accept-record"), "accept.json");
    const { manager, dataRoot } = sftpConsole({
      STUB_ACCEPT_RECORD_FILE: record,
    });
    manager.clearAuthoredSftpServer();
    await expect(
      manager.createJob(validSftpAcceptanceIntent()),
    ).rejects.toBeInstanceOf(SftpUnavailableError);
    expect(fs.readdirSync(dataRoot)).toEqual([]);
    expect(fs.existsSync(record)).toBe(false);
  });

  test.each<[string, Record<string, string>]>([
    ["/", { path: "/" }],
    ["a dot segment", { path: "/drop/../etc" }],
    [
      "a dot segment in a pair's inbound directory",
      { inboundPath: "/drop/./in", outboundPath: "/drop/out" },
    ],
  ])(
    "with a remote directory of %s, which no sftp:// URL states, is refused before alcove accept runs, with the next steps",
    async (_, directories) => {
      const record = path.join(scratchDir("accept-record"), "accept.json");
      const { manager, dataRoot } = sftpConsole({
        STUB_ACCEPT_RECORD_FILE: record,
      });
      manager.authorSftpServer({
        host: AUTHORED_HOST,
        username: "linkage",
        ...directories,
        hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
        credential: { kind: "raw", value: "s3cret", credType: "password" },
      });
      const refusal = await manager
        .createJob(validSftpAcceptanceIntent())
        .catch((error: unknown) => error);
      expect(refusal).toBeInstanceOf(JobIntentUncomposableError);
      expect((refusal as JobIntentUncomposableError).detail).toBe(
        "connection.server: the console cannot accept an exchange in an " +
          "SFTP directory of / or one with a . or .. segment, which has no " +
          "sftp:// URL form. Ask your partner for an invitation that names " +
          "another directory, or accept this one with the command line's " +
          "offline form, alcove accept without a URL.",
      );
      expect(fs.existsSync(record)).toBe(false);
      expect(fs.readdirSync(dataRoot)).toEqual([]);
      expect(manager.occupiedSlotId()).toBeNull();
    },
  );
});

describe("a shared-folder acceptance", () => {
  test("on a pair of shared folders writes retain mode into the accepted file", async () => {
    const { manager, dataRoot } = consoleHolding("filedrop-split", (folders) =>
      writtenConnection("filedrop-split", undefined, folders),
    );
    await exited(
      manager,
      await manager.createJob(
        validFiledropAcceptanceIntent({ options: { retainFiles: true } }),
      ),
    );
    expect(
      fs.readFileSync(path.join(dataRoot, JOB_FILE_NAMES.config), "utf8"),
    ).toContain("retain_files: true");
  });
});

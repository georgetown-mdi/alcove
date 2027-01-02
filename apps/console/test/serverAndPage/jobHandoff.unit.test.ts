import fs from "node:fs";
import path from "node:path";

import { fileURLToPath, pathToFileURL } from "node:url";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  HANDOFF_CREDENTIAL_PATH_PLACEHOLDER,
  HANDOFF_PASSPHRASE_PATH_PLACEHOLDER,
  HANDOFF_SIGNING_IDENTITY_PLACEHOLDER,
  buildJobHandoff,
} from "@jobs/handoff";
import {
  dockerCronLine,
  dockerRunCommand,
  dockerTaskSchedulerLine,
  runLines,
} from "@psi/scheduledRunCommand";
import { handoffCaveats, parseHandoff } from "@psi/managed/recurringHandoff";
import { JobManager } from "@jobs/jobManager";
import { NATIVE_LAUNCHER_ENV } from "@jobs/jobEnv";
import { shellJoinCommand } from "@alcove/printed-run-commands/commandLineQuoting";
import { unmountableBindPaths } from "@alcove/printed-run-commands/dockerRunCommand";

import { tempDataRoot, trackScratchDirs } from "@alcove/testkit/scratchDirs";

import { route as CreateRoute } from "../../src/server/routes/index";
import { route as HandoffRoute } from "../../src/server/routes/$jobId/handoff";

import {
  STUB_CLI_PATH,
  TEST_HOST_KEY_FINGERPRINT,
  awaitChildSettled,
  openedConfigurationRun,
  testSftpServerEntry,
  testSplitSftpServerEntry,
  validInputFileIntent,
  validIntent,
  validSftpIntent,
  validWebrtcIntent,
  validZeroSetupIntent,
  validZeroSetupSftpIntent,
} from "../utils/jobFixtures";

import type * as NodeUrlModule from "node:url";
import type { JobHandoff } from "@alcove/console-job-api/jobHandoff";
import type { JobManager as JobManagerType } from "@jobs/jobManager";

type Handlers = Record<
  string,
  (ctx: { request: Request; params: Record<string, string> }) => unknown
>;

/** A route's handlers, typed so a test calls a method without a guard. */
function handlersOf(route: { handlers: unknown }): Handlers {
  const handlers = route.handlers;
  if (typeof handlers !== "object" || handlers === null)
    throw new Error("route exposes no plain handlers object");
  return handlers as Handlers;
}

// A schema-valid shared secret (43 base64url chars, final char aligned to the
// 32-byte length) distinct from the all-`A` host-key fingerprint, so an
// "absent-from-the-template" assertion is not accidentally satisfied (or defeated)
// by the fingerprint's own base64 run.
const DISTINCT_SECRET = "b".repeat(42) + "A";
// The real container-internal credential @path the sample sftp entry holds; the
// hand-off must replace it with the placeholder, never emit it.
const CONTAINER_CREDENTIAL_PATH = "@/etc/alcove/prod-east-password";

/** What the manager knows of a run, unless a test states otherwise. */
function runFacts(
  facts: Partial<Parameters<typeof buildJobHandoff>[2]> = {},
): Parameters<typeof buildJobHandoff>[2] {
  return {
    credentialPasted: false,
    filedropSplit: false,
    credentials: {},
    ...facts,
  };
}

describe("buildJobHandoff composes a portable, secret-free template", () => {
  test("an sftp exchange runs the working folder's own files, naming no secret and no container path", () => {
    const handoff = buildJobHandoff(
      validSftpIntent({ sharedSecret: DISTINCT_SECRET }),
      undefined,
      runFacts({ credentials: testSftpServerEntry() }),
    );
    expect(handoff.mode).toBe("exchange");
    expect(handoff.channel).toBe("sftp");
    expect(handoff.usedKeyFile).toBe(true);
    expect(handoff.credentialPasted).toBe(false);
    expect(handoff.template.kind).toBe("workingFolder");
    const body = JSON.stringify(handoff);
    expect(body).not.toContain(CONTAINER_CREDENTIAL_PATH.slice(1));
    expect(body).not.toContain(DISTINCT_SECRET);
    expect(body.toLowerCase()).not.toContain("secret");
  });

  test("the exchange command ends on the zero-setup command's own positionals", () => {
    const facts = runFacts();
    const exchange = buildJobHandoff(
      validSftpIntent({ sharedSecret: DISTINCT_SECRET }),
      testSftpServerEntry(),
      facts,
    );
    const zeroSetup = buildJobHandoff(
      validZeroSetupSftpIntent(),
      testSftpServerEntry(),
      facts,
    );
    expect(exchange.template.argv).toEqual([
      "alcove",
      "exchange",
      "--log-file=exchange.log",
      "input.csv",
      "./",
    ]);
    expect(zeroSetup.template.argv.slice(-3)).toEqual(
      exchange.template.argv.slice(-3),
    );
    expect(exchange.template.argv.join(" ")).not.toContain(DISTINCT_SECRET);
  });

  test("the command reads the input file the run picked by its name", () => {
    const handoff = buildJobHandoff(
      validInputFileIntent({ name: "clients-2026.csv" }),
      undefined,
      runFacts(),
    );
    expect(handoff.template.argv.slice(-2)).toEqual(["clients-2026.csv", "./"]);
  });

  test("an input name starting with a dash is given as a path, not a flag", () => {
    const handoff = buildJobHandoff(
      validInputFileIntent({ name: "-x.csv" }),
      undefined,
      runFacts(),
    );
    expect(handoff.template.argv.slice(-2)).toEqual(["./-x.csv", "./"]);
  });

  test("the bind paths are the absolute paths the run names outside the folder", () => {
    const sftp = buildJobHandoff(
      validSftpIntent(),
      undefined,
      runFacts({
        credentials: {
          privateKey: "@/etc/alcove/id_ed25519",
          privateKeyPassphrase: "@/etc/alcove/passphrase",
        },
      }),
    );
    expect(sftp.bindPaths).toEqual([
      { path: HANDOFF_CREDENTIAL_PATH_PLACEHOLDER.slice(1), readOnly: true },
      { path: HANDOFF_PASSPHRASE_PATH_PLACEHOLDER.slice(1), readOnly: true },
    ]);
    const filedrop = buildJobHandoff(validIntent(), undefined, runFacts());
    expect(filedrop.bindPaths).toEqual([
      { path: "/rendezvous", readOnly: false },
    ]);
    const zeroSetup = buildJobHandoff(
      validZeroSetupIntent(),
      undefined,
      runFacts({ filedropSplit: true }),
    );
    expect(zeroSetup.bindPaths).toEqual([
      { path: "/rendezvous", readOnly: false },
      { path: "/rendezvous-out", readOnly: false },
    ]);
  });

  test("a root-level bind path has no docker line but keeps the installed one", () => {
    const rootSource = {
      argv: ["alcove", "exchange", "in.csv", "out.csv"],
      bindPaths: [{ path: "/", readOnly: false }],
      image: "ghcr.io/georgetown-mdi/alcove:1.2.3",
    };
    expect(unmountableBindPaths(rootSource.bindPaths)).toEqual([
      { path: "/", reason: "root" },
    ]);
    expect(dockerRunCommand(rootSource)).toBeUndefined();
    expect(dockerCronLine(rootSource)).toBeUndefined();
    expect(dockerTaskSchedulerLine(rootSource)).toBeUndefined();
    const lines = runLines(rootSource);
    if (lines.kind !== "shown") throw new Error(lines.notice);
    expect(lines.runCommand).toBe("alcove exchange in.csv out.csv");
    expect(lines.installedCronLine).toContain(
      '"/path/to/alcove" exchange in.csv',
    );
  });

  test("a split-directory zero-setup run hands off the outbound-path flag", () => {
    const handoff = buildJobHandoff(
      validZeroSetupSftpIntent({
        options: {
          retainFiles: true,
          timestampInFilename: true,
          locklessRendezvous: true,
        },
      }),
      testSplitSftpServerEntry(),
      runFacts(),
    );
    const argv =
      handoff.template.kind === "command" ? handoff.template.argv : [];
    expect(argv).toContain("sftp://sftp.example.org:2222/exchange/in");
    expect(argv).toContain("--outbound-path=/exchange/out");
    expect(argv).toContain("--retain-files");
    expect(argv.join(" ")).not.toContain(CONTAINER_CREDENTIAL_PATH);
  });

  // A run tuned for a slow peer or a session-capping server must graduate to a
  // scheduled run tuned the same way, or the recurring version quietly behaves
  // differently from the one the operator prototyped.
  test("a zero-setup run hands off its connection tuning as the same flags", () => {
    const handoff = buildJobHandoff(
      validZeroSetupSftpIntent({
        options: {
          pollIntervalMs: 600_000,
          peerTimeoutMs: 7_200_000,
          maxReconnectAttempts: 12,
          connectionPerPoll: true,
        },
      }),
      testSftpServerEntry(),
      runFacts(),
    );
    const argv =
      handoff.template.kind === "command" ? handoff.template.argv : [];
    expect(argv).toContain("--polling-frequency=600000ms");
    expect(argv).toContain("--peer-timeout=7200s");
    expect(argv).toContain("--max-reconnect-attempts=12");
    expect(argv).toContain("--connection-per-poll");
  });

  test("a webrtc exchange runs the working folder's own alcove.yaml and .alcove.key as they stand", () => {
    for (const signing of [
      { mode: "certificate" as const },
      { mode: "none" as const },
    ]) {
      const handoff = buildJobHandoff(
        validWebrtcIntent({ signing }),
        undefined,
        runFacts(),
      );
      expect(handoff.template).toEqual({
        kind: "workingFolder",
        argv: [
          "alcove",
          "exchange",
          "--log-file=exchange.log",
          "input.csv",
          "./",
        ],
      });
      const signs = signing.mode === "certificate";
      expect(handoff.usedSigningIdentity).toBe(signs);
      expect(handoff.bindPaths).toEqual(
        signs
          ? [{ path: HANDOFF_SIGNING_IDENTITY_PLACEHOLDER, readOnly: true }]
          : [],
      );
      expect(parseHandoff(JSON.parse(JSON.stringify(handoff)))).toEqual(
        handoff,
      );
    }
  });

  test("an sftp or filedrop run over the working folder's files hands them off, binding what its alcove.yaml names", () => {
    const sftp = buildJobHandoff(
      validSftpIntent({ signing: { mode: "certificate" } }),
      undefined,
      {
        credentialPasted: true,
        filedropSplit: false,
        credentials: {
          privateKey: "@/run/key",
          privateKeyPassphrase: "@/run/passphrase",
        },
      },
    );
    expect(sftp.template.kind).toBe("workingFolder");
    expect(sftp.channel).toBe("sftp");
    expect(sftp.credentialPasted).toBe(true);
    expect(sftp.bindPaths).toEqual([
      { path: HANDOFF_CREDENTIAL_PATH_PLACEHOLDER.slice(1), readOnly: true },
      { path: HANDOFF_PASSPHRASE_PATH_PLACEHOLDER.slice(1), readOnly: true },
      { path: HANDOFF_SIGNING_IDENTITY_PLACEHOLDER, readOnly: true },
    ]);
    expect(parseHandoff(JSON.parse(JSON.stringify(sftp)))).toEqual(sftp);

    const filedrop = buildJobHandoff(
      { ...validSftpIntent(), channel: "filedrop" },
      undefined,
      {
        credentialPasted: true,
        filedropSplit: true,
        credentials: {},
      },
    );
    expect(filedrop.template.kind).toBe("workingFolder");
    expect(filedrop.credentialPasted).toBe(false);
    expect(filedrop.bindPaths).toEqual([
      { path: "/rendezvous", readOnly: false },
      { path: "/rendezvous-out", readOnly: false },
    ]);
  });

  test("a split filedrop zero-setup run names the fixed mount points in the locator and the flag", () => {
    const handoff = buildJobHandoff(
      validZeroSetupIntent({
        options: {
          retainFiles: true,
          timestampInFilename: true,
          locklessRendezvous: true,
        },
      }),
      undefined,
      runFacts({ filedropSplit: true }),
    );
    const argv =
      handoff.template.kind === "command" ? handoff.template.argv : [];
    expect(argv).toContain("file:///rendezvous");
    expect(argv).toContain("--outbound-path=/rendezvous-out");
    expect(argv.slice(-2)).toEqual(["input.csv", "./"]);
  });

  test("the split flag is read on the filedrop channel alone", () => {
    // An sftp run's directories are the partner's server's, identical on any
    // machine, so the console's own provisioning contributes nothing there.
    const handoff = buildJobHandoff(
      validSftpIntent(),
      undefined,
      runFacts({ filedropSplit: true, credentials: testSftpServerEntry() }),
    );
    expect(JSON.stringify(handoff)).not.toContain("/rendezvous");
  });

  test("an sftp zero-setup run composes a command with placeholder credential", () => {
    const handoff = buildJobHandoff(
      validZeroSetupSftpIntent(),
      testSftpServerEntry(),
      runFacts(),
    );
    expect(handoff.mode).toBe("zeroSetup");
    expect(handoff.usedKeyFile).toBe(false);
    expect(handoff.template.kind).toBe("command");
    const argv =
      handoff.template.kind === "command" ? handoff.template.argv : [];
    const line = shellJoinCommand(argv);
    expect(argv[0]).toBe("alcove");
    expect(line).toContain("sftp://sftp.example.org");
    expect(line).toContain(
      `--server-host-key-fingerprint=${TEST_HOST_KEY_FINGERPRINT}`,
    );
    expect(line).toContain(
      `--server-password=${HANDOFF_CREDENTIAL_PATH_PLACEHOLDER}`,
    );
    expect(line).not.toContain(CONTAINER_CREDENTIAL_PATH);
    expect(line).not.toContain(CONTAINER_CREDENTIAL_PATH.slice(1));
    expect(handoff.bindPaths).toEqual([
      { path: HANDOFF_CREDENTIAL_PATH_PLACEHOLDER.slice(1), readOnly: true },
    ]);
    expect(argv.slice(-2)).toEqual(["input.csv", "./"]);
  });

  test("a filedrop zero-setup run composes a file:// locator at the fixed mount point", () => {
    const handoff = buildJobHandoff(
      validZeroSetupIntent(),
      undefined,
      runFacts(),
    );
    expect(handoff.mode).toBe("zeroSetup");
    const argv =
      handoff.template.kind === "command" ? handoff.template.argv : [];
    expect(argv).toContain("file:///rendezvous");
    expect(argv.slice(-2)).toEqual(["input.csv", "./"]);
  });

  test("a filedrop zero-setup run's locator holds no drive letter where the console resolves paths as Windows does", async () => {
    vi.resetModules();
    vi.doMock("node:url", async (importOriginal) => {
      const original = await importOriginal<typeof NodeUrlModule>();
      return {
        ...original,
        pathToFileURL: (file: string) =>
          original.pathToFileURL(path.win32.resolve("C:\\", file), {
            windows: true,
          }),
      };
    });
    try {
      const { zeroSetupFiledropArgv } = await import("@jobs/intentArgv");
      expect(zeroSetupFiledropArgv("/rendezvous")).toEqual([
        "file:///C:/rendezvous",
      ]);
      const windowsConsole = await import("@jobs/handoff");
      const { argv } = windowsConsole.buildJobHandoff(
        validZeroSetupIntent(),
        undefined,
        runFacts({ filedropSplit: true }),
      ).template;
      expect(argv.slice(1, 3)).toEqual([
        "file:///rendezvous",
        "--outbound-path=/rendezvous-out",
      ]);
    } finally {
      vi.doUnmock("node:url");
      vi.resetModules();
    }
  });

  // The hand-off is what the operator graduates to cron with, so a run that kept
  // its files has to graduate to a command that keeps them too: otherwise the
  // scheduled run silently loses the transcript the prototype had, and -- since
  // the trio is bilateral -- stalls against a partner still retaining.
  test("a zero-setup template holds the file-sync toggles as flags", () => {
    const handoff = buildJobHandoff(
      validZeroSetupIntent({
        options: {
          retainFiles: true,
          locklessRendezvous: true,
          timestampInFilename: true,
          peerId: "clinic-a",
        },
      }),
      undefined,
      runFacts(),
    );
    const argv =
      handoff.template.kind === "command" ? handoff.template.argv : [];
    expect(argv).toContain("--retain-files");
    expect(argv).toContain("--lockless-rendezvous");
    expect(argv).toContain("--timestamp-in-filename");
    expect(argv).toContain("--peer-id=clinic-a");
    // The flags sit between the connection locator and the trailing positionals,
    // so the command displays (and parses) as the CLI's own form.
    expect(argv[0]).toBe("alcove");
    expect(argv[1]).toBe("file:///rendezvous");
    expect(argv.slice(-2)).toEqual(["input.csv", "./"]);
  });

  test("credentialPasted is preserved for an sftp run but forced false for filedrop", () => {
    expect(
      buildJobHandoff(
        validSftpIntent(),
        testSftpServerEntry(),
        runFacts({ credentialPasted: true }),
      ).credentialPasted,
    ).toBe(true);
    // A filedrop run has no credential, so a stray pasted flag never shows up.
    expect(
      buildJobHandoff(
        validIntent(),
        undefined,
        runFacts({ credentialPasted: true }),
      ).credentialPasted,
    ).toBe(false);
  });
});

describe("parseHandoff (browser reader)", () => {
  test("a well-formed exchange hand-off round-trips", () => {
    const parsed = parseHandoff({
      mode: "exchange",
      channel: "sftp",
      usedKeyFile: true,
      credentialPasted: false,
      usedSigningIdentity: false,
      bindPaths: [],
      template: {
        kind: "workingFolder",
        argv: ["alcove", "exchange", "input.csv", "results.csv"],
      },
    });
    expect(parsed?.template).toEqual({
      kind: "workingFolder",
      argv: ["alcove", "exchange", "input.csv", "results.csv"],
    });
  });

  test("a malformed hand-off is null (fail-safe)", () => {
    expect(parseHandoff(null)).toBeNull();
    expect(parseHandoff({ mode: "bogus" })).toBeNull();
    expect(
      parseHandoff({
        mode: "exchange",
        channel: "sftp",
        usedKeyFile: true,
        credentialPasted: false,
        usedSigningIdentity: false,
        template: { kind: "command", argv: [1, 2] },
      }),
    ).toBeNull();
    // A body missing the signing flag is a partial hand-off, not one whose
    // hold-the-key caveat silently defaults to absent.
    expect(
      parseHandoff({
        mode: "exchange",
        channel: "sftp",
        usedKeyFile: true,
        credentialPasted: false,
        bindPaths: [],
        template: { kind: "workingFolder", argv: ["alcove", "exchange"] },
      }),
    ).toBeNull();
    // A hand-off with no command leaves the panel nothing to run it by.
    expect(
      parseHandoff({
        mode: "exchange",
        channel: "sftp",
        usedKeyFile: true,
        credentialPasted: false,
        usedSigningIdentity: false,
        bindPaths: [],
        template: { kind: "workingFolder" },
      }),
    ).toBeNull();
  });

  test("the bind paths round-trip, and anything else is a malformed body", () => {
    const body = {
      mode: "zeroSetup",
      channel: "filedrop",
      usedKeyFile: false,
      credentialPasted: false,
      usedSigningIdentity: false,
      template: {
        kind: "command",
        argv: ["alcove", "file:///srv/drop", "input.csv", "results.csv"],
      },
    };
    const bindPaths = [{ path: "/srv/drop", readOnly: false }];
    expect(parseHandoff({ ...body, bindPaths })?.bindPaths).toEqual(bindPaths);
    expect(parseHandoff(body)).toBeNull();
    expect(
      parseHandoff({ ...body, bindPaths: [{ path: "srv", readOnly: false }] }),
    ).toBeNull();
    expect(
      parseHandoff({ ...body, bindPaths: [{ path: "/srv", readOnly: "no" }] }),
    ).toBeNull();
  });
});

// The endpoint tests below drive the real route handler against a seeded manager.
const roots: Array<string> = [];
const { scratchDir, cleanup: removeScratchDirs } = trackScratchDirs();

beforeEach(() => {
  vi.stubEnv("VITE_DEPLOYMENT_PROFILE", "console");
});

afterEach(() => {
  vi.unstubAllEnvs();
  const seeded = (globalThis as { jobManagerInstance?: JobManagerType })
    .jobManagerInstance;
  seeded?.shutdown();
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
  removeScratchDirs();
  (globalThis as { jobManagerInstance?: unknown }).jobManagerInstance =
    undefined;
});

/** Enable the API and seed a manager pointed at the stub CLI (a long delay keeps
 * the child running so the record -- and its hand-off -- exists to query). */
function seedManager(
  options: Partial<ConstructorParameters<typeof JobManager>[0]> = {},
): { manager: JobManager; root: string } {
  const root = tempDataRoot("handoff-data");
  roots.push(root);
  vi.stubEnv("JOB_DATA_ROOT", root);
  const manager = new JobManager({
    dataRoot: root,
    binaryPath: STUB_CLI_PATH,
    jobRendezvousDir: scratchDir("handoff-rvz"),
    childEnv: { STUB_FD3_EVENTS: JSON.stringify([]), STUB_DELAY_MS: "5000" },
    ...options,
  });
  (globalThis as { jobManagerInstance?: JobManager }).jobManagerInstance =
    manager;
  return { manager, root };
}

/** Author a real file-reference sftp connection outside the roots, returning the
 * credential `@path` the composed job config would hold. */
function armSftp(manager: JobManager): string {
  const dir = tempDataRoot("handoff-secret");
  roots.push(dir);
  fs.mkdirSync(dir, { recursive: true });
  const secretPath = path.join(dir, "password");
  fs.writeFileSync(secretPath, "s3cret\n");
  manager.authorSftpServer({
    host: "sftp.example.org",
    port: 2222,
    username: "linkage",
    path: "/exchange",
    hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
    credential: { kind: "ref", ref: `@${secretPath}`, credType: "password" },
  });
  return `@${secretPath}`;
}

async function getHandoff(jobId: string): Promise<Response> {
  return (await handlersOf(HandoffRoute).GET({
    // A synthetic Request sets no Host; the gate's loopback allowlist needs one.
    request: new Request(`http://localhost/api/jobs/${jobId}/handoff`, {
      headers: { host: "localhost" },
    }),
    params: { jobId },
  })) as Response;
}

async function createJob(body: unknown): Promise<string> {
  const created = (await handlersOf(CreateRoute).POST({
    request: new Request("http://localhost/api/jobs", {
      method: "POST",
      headers: { "content-type": "application/json", host: "localhost" },
      body: JSON.stringify(body),
    }),
    params: {},
  })) as Response;
  if (created.status !== 201)
    throw new Error(
      `the create was refused: ${created.status} ${await created.text()}`,
    );
  const { id } = (await created.json()) as { id: string };
  return id;
}

describe("GET /api/jobs/:jobId/handoff", () => {
  test("is 404 when the API is disabled", async () => {
    vi.stubEnv("JOB_DATA_ROOT", "");
    const response = await getHandoff("00000000-0000-4000-8000-000000000000");
    expect(response.status).toBe(404);
  });

  test("a malformed job id is 404 before any lookup", async () => {
    seedManager();
    const response = await getHandoff("../../etc/passwd");
    expect(response.status).toBe(404);
  });

  test("an unknown job id is a clean 404", async () => {
    seedManager();
    const response = await getHandoff("11111111-1111-4111-8111-111111111111");
    expect(response.status).toBe(404);
  });

  test("an sftp exchange job returns the working folder's command and no secret", async () => {
    const { root } = seedManager();
    const id = await createJob(
      openedConfigurationRun(
        root,
        validSftpIntent({ sharedSecret: DISTINCT_SECRET }),
      ),
    );

    const response = await getHandoff(id);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.text();
    // The wire body contains no credential path and no shared secret.
    expect(body).not.toContain(CONTAINER_CREDENTIAL_PATH.slice(1));
    expect(body).not.toContain(DISTINCT_SECRET);
    const parsed = parseHandoff(JSON.parse(body));
    expect(parsed?.mode).toBe("exchange");
    expect(parsed?.channel).toBe("sftp");
    expect(parsed?.usedKeyFile).toBe(true);
    expect(parsed?.template.kind).toBe("workingFolder");
    expect(parsed?.bindPaths).toEqual([
      { path: HANDOFF_CREDENTIAL_PATH_PLACEHOLDER.slice(1), readOnly: true },
    ]);
  });

  test("a filedrop exchange job returns the fixed mount point, never the run's own folder", async () => {
    const { root } = seedManager();
    const sharedFolder = scratchDir("handoff-shared");
    const id = await createJob(
      openedConfigurationRun(root, validIntent(), { sharedFolder }),
    );
    const response = await getHandoff(id);
    const body = await response.text();
    expect(body).not.toContain(sharedFolder);
    const parsed = parseHandoff(JSON.parse(body));
    expect(parsed?.channel).toBe("filedrop");
    expect(parsed?.bindPaths).toEqual([
      { path: "/rendezvous", readOnly: false },
    ]);
  });

  test("a zero-setup sftp job returns a command with a placeholder credential", async () => {
    const { manager } = seedManager();
    const credentialRef = armSftp(manager);
    const id = await createJob(validZeroSetupSftpIntent());
    const response = await getHandoff(id);
    const body = await response.text();
    expect(body).not.toContain(credentialRef);
    expect(body).not.toContain(credentialRef.slice(1));
    const parsed = parseHandoff(JSON.parse(body));
    expect(parsed?.mode).toBe("zeroSetup");
    expect(parsed?.bindPaths).toEqual([
      { path: HANDOFF_CREDENTIAL_PATH_PLACEHOLDER.slice(1), readOnly: true },
    ]);
    const argv =
      parsed?.template.kind === "command" ? parsed.template.argv : [];
    const line = shellJoinCommand(argv);
    expect(line).toContain("sftp://sftp.example.org");
    expect(line).toContain(
      `--server-password=${HANDOFF_CREDENTIAL_PATH_PLACEHOLDER}`,
    );
  });

  test("a zero-setup filedrop job returns a file:// command at the fixed mount point", async () => {
    seedManager();
    const id = await createJob(validZeroSetupIntent());
    const response = await getHandoff(id);
    const parsed = parseHandoff(await response.json());
    const argv =
      parsed?.template.kind === "command" ? parsed.template.argv : [];
    expect(argv).toContain("file:///rendezvous");
  });
});

describe("a native console's quick exchange names this computer's paths", () => {
  /** The hand-off of the run `intent` starts, and the run's own hand-off from
   * a console no native launcher started. */
  async function handoffs(
    manager: JobManager,
    intent: unknown,
    signal: AbortSignal,
  ) {
    const bodyOfARun = async () => {
      const id = await createJob(intent);
      const text = await (await getHandoff(id)).text();
      await manager.deleteJob(id);
      await awaitChildSettled(() => manager.occupiedSlotId() === null, signal);
      return text;
    };
    const container = await bodyOfARun();
    vi.stubEnv(NATIVE_LAUNCHER_ENV, "1");
    const native = await bodyOfARun();
    return { container, native };
  }

  /** Check that `native` is `container` with `localArgv` alone added, and
   * return that command's connection arguments. */
  function localConnection(container: string, native: string) {
    const { template, ...rest } = JSON.parse(native) as JobHandoff;
    if (template.kind !== "command" || template.localArgv === undefined)
      throw new Error("the hand-off holds no command of this computer's own");
    const { localArgv, ...fixed } = template;
    expect(container).not.toContain("localArgv");
    expect({ ...rest, template: fixed }).toEqual(JSON.parse(container));
    expect(parseHandoff(JSON.parse(native))?.template).toEqual(template);
    expect(localArgv[0]).toBe("alcove");
    return localArgv.slice(1, localArgv.indexOf("--log-file=exchange.log"));
  }

  test("a separate folder, as a URL that leads back to it", async ({
    signal,
  }) => {
    const shared = path.join(scratchDir("handoff-native"), "Agency #2 50% x?");
    fs.mkdirSync(shared);
    const { manager } = seedManager({ jobRendezvousDir: shared });
    const { container, native } = await handoffs(
      manager,
      validZeroSetupIntent(),
      signal,
    );
    const [url, ...others] = localConnection(container, native);
    expect(others).toEqual([]);
    expect(url).toMatch(/\/Agency%20%232%2050%25%20x%3F$/);
    expect(fileURLToPath(url)).toBe(shared);
  });

  test("a pair, the outbound folder as a plain path", async ({ signal }) => {
    const [inbound, outbound] = [scratchDir("in"), scratchDir("out")];
    const { manager } = seedManager({
      jobRendezvousDir: inbound,
      jobRendezvousOutboundDir: outbound,
    });
    const { container, native } = await handoffs(
      manager,
      {
        ...validZeroSetupIntent(),
        options: {
          retainFiles: true,
          locklessRendezvous: true,
          timestampInFilename: true,
        },
      },
      signal,
    );
    expect(localConnection(container, native).slice(0, 2)).toEqual([
      pathToFileURL(inbound).href,
      `--outbound-path=${outbound}`,
    ]);
  });

  test("an SFTP credential's own file, never its value", async ({ signal }) => {
    const { manager } = seedManager();
    const reference = armSftp(manager);
    const { container, native } = await handoffs(
      manager,
      validZeroSetupSftpIntent(),
      signal,
    );
    expect(localConnection(container, native)).toContain(
      `--server-password=${reference}`,
    );
    expect(container).not.toContain(reference.slice(1));
    expect(native).not.toContain("s3cret");
  });

  test("a pasted credential's file only while alcove.yaml names it", async ({
    signal,
  }) => {
    const credentialScratchDir = scratchDir("handoff-pasted");
    const { manager, root } = seedManager({ credentialScratchDir });
    manager.authorSftpServer({
      host: "sftp.example.org",
      hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
      credential: { kind: "raw", value: "s3cret", credType: "password" },
    });
    const [name] = fs.readdirSync(credentialScratchDir);
    const file = path.join(credentialScratchDir, name);
    const passwordFlag = async () => {
      vi.stubEnv(NATIVE_LAUNCHER_ENV, "");
      const { container, native } = await handoffs(
        manager,
        validZeroSetupSftpIntent(),
        signal,
      );
      expect(native).not.toContain("s3cret");
      expect(container).not.toContain(name);
      return localConnection(container, native).filter((token) =>
        token.startsWith("--server-password="),
      );
    };
    expect(await passwordFlag()).toEqual([
      `--server-password=${HANDOFF_CREDENTIAL_PATH_PLACEHOLDER}`,
    ]);
    fs.writeFileSync(
      path.join(root, "alcove.yaml"),
      JSON.stringify({
        connection: { channel: "sftp", server: { password: `@${file}` } },
      }),
    );
    expect(await passwordFlag()).toEqual([`--server-password=@${file}`]);
  });

  /** Another path to the files in `dir`, through a link to it. */
  function linkTo(dir: string): string {
    const link = path.join(scratchDir("handoff-link"), "linked");
    fs.symlinkSync(dir, link);
    return link;
  }

  test("a pasted key and passphrase named through a link are placeholders until alcove.yaml names them", async ({
    signal,
  }) => {
    const credentialScratchDir = scratchDir("handoff-linked");
    const { manager, root } = seedManager({ credentialScratchDir });
    const server = {
      host: "sftp.example.org",
      hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
    };
    manager.authorSftpServer({
      ...server,
      credential: { kind: "raw", value: "s3cret-key", credType: "private_key" },
      privateKeyPassphrase: { kind: "raw", value: "s3cret-phrase" },
    });
    const files = fs.readdirSync(credentialScratchDir);
    const nameOf = (value: string) =>
      files.find(
        (name) =>
          fs.readFileSync(path.join(credentialScratchDir, name), "utf8") ===
          value,
      )!;
    const link = linkTo(credentialScratchDir);
    const key = path.join(link, nameOf("s3cret-key"));
    const phrase = path.join(link, nameOf("s3cret-phrase"));
    manager.authorSftpServer({
      ...server,
      credential: { kind: "ref", ref: `@${key}`, credType: "private_key" },
      privateKeyPassphrase: { kind: "ref", ref: `@${phrase}` },
    });
    const credentialFlags = async () => {
      vi.stubEnv(NATIVE_LAUNCHER_ENV, "");
      const { container, native } = await handoffs(
        manager,
        validZeroSetupSftpIntent(),
        signal,
      );
      return localConnection(container, native).filter((token) =>
        token.startsWith("--server-private-key"),
      );
    };
    expect(await credentialFlags()).toEqual([
      `--server-private-key=${HANDOFF_CREDENTIAL_PATH_PLACEHOLDER}`,
      `--server-private-key-passphrase=${HANDOFF_PASSPHRASE_PATH_PLACEHOLDER}`,
    ]);
    fs.writeFileSync(
      path.join(root, "alcove.yaml"),
      JSON.stringify({
        connection: {
          channel: "sftp",
          server: {
            private_key: `@${key}`,
            private_key_passphrase: `@${phrase}`,
          },
        },
      }),
    );
    expect(await credentialFlags()).toEqual([
      `--server-private-key=@${key}`,
      `--server-private-key-passphrase=@${phrase}`,
    ]);
  });

  test.each([
    ["its own path", false],
    ["a link", true],
  ])(
    "a pasted credential named by %s and replaced while the run is created is a placeholder",
    async (_, linked) => {
      vi.stubEnv(NATIVE_LAUNCHER_ENV, "1");
      const credentialScratchDir = scratchDir("handoff-replaced");
      const { manager } = seedManager({ credentialScratchDir });
      const paste = (value: string) =>
        manager.authorSftpServer({
          host: "sftp.example.org",
          hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
          credential: { kind: "raw", value, credType: "password" },
        });
      paste("first");
      const [replaced] = fs.readdirSync(credentialScratchDir);
      const link = linked ? linkTo(credentialScratchDir) : undefined;
      if (link !== undefined)
        manager.authorSftpServer({
          host: "sftp.example.org",
          hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
          credential: {
            kind: "ref",
            ref: `@${path.join(link, replaced)}`,
            credType: "password",
          },
        });
      const creating = manager.createJob(validZeroSetupSftpIntent());
      paste("second");
      const body = await (await getHandoff(await creating)).text();
      expect(body).toContain("localArgv");
      expect(fs.readdirSync(credentialScratchDir)).not.toContain(replaced);
      expect(body).not.toContain(credentialScratchDir);
      expect(body).not.toContain(replaced);
    },
  );
});

describe("handoffCaveats (the panel's before-you-schedule list)", () => {
  /** What a hand-off of a pair of shared folders binds. */
  const PAIR = [
    { path: "/rendezvous", readOnly: false },
    { path: "/rendezvous-out", readOnly: false },
  ];

  /** A hand-off of an exchange on `channel`. */
  function handoffWith(
    channel: "sftp" | "filedrop" | "webrtc",
    credentialPasted = false,
  ): Parameters<typeof handoffCaveats>[0] {
    return {
      mode: "exchange",
      channel,
      usedKeyFile: true,
      credentialPasted,
      usedSigningIdentity: false,
      bindPaths:
        channel === "filedrop"
          ? [{ path: "/rendezvous", readOnly: false }]
          : [],
      template: {
        kind: "workingFolder",
        argv: ["alcove", "exchange", "input.csv", "./"],
      },
    };
  }

  test("a quick exchange's placeholder credential path is one to set", () => {
    const caveats = handoffCaveats({
      ...handoffWith("sftp"),
      template: {
        kind: "command",
        argv: ["alcove", "sftp://sftp.example.org", "input.csv", "./"],
      },
    });
    expect(caveats).toContain(
      "The connection details and host-key fingerprint are filled in, but " +
        "each credential path is a placeholder - set each to its file on " +
        "the machine that runs the schedule.",
    );
  });

  test("a webrtc hand-off reads back and names no path to set", () => {
    const handoff = handoffWith("webrtc");
    expect(parseHandoff(handoff)).toEqual(handoff);
    expect(handoffCaveats(handoff)).toEqual([]);
  });

  /** The caveat every shared-folder hand-off has, for a Windows folder Docker
   * cannot open. */
  function networkFolder(
    workingFolder: boolean,
    split: boolean,
    releasePage = "https://github.com/georgetown-mdi/alcove/releases",
  ): string {
    const script = `Setup-AlcoveFileDrop.ps1 only from the release page at ${releasePage}. `;
    const download = workingFolder
      ? "If you ran the Windows setup script on this computer, use the " +
        "exchange command it printed, which reads input.csv in your input " +
        `folder, and leave alcove.yaml as it is. Otherwise, download ${script}`
      : `Download ${script}`;
    const run =
      "In the folder you saved it in, run powershell -ExecutionPolicy " +
      "Bypass -File .\\Setup-AlcoveFileDrop.ps1 " +
      (split
        ? "once for each folder, pressing Enter when it asks for the folder " +
          "you write into. "
        : "to make a volume for the shared folder. ");
    return (
      "On Windows, Docker cannot open a mapped drive or a network path. " +
      download +
      run +
      "In each Windows command, put type=volume,src=VOLUME in place of " +
      (split
        ? "type=bind,src=C:\\path\\to\\your\\inbound-directory and of " +
          "type=bind,src=C:\\path\\to\\your\\outbound-directory, with the " +
          "name of that folder's volume as VOLUME."
        : "type=bind,src=C:\\path\\to\\your\\shared-directory, with the " +
          "volume's name as VOLUME.")
    );
  }

  test("a release build sends the operator to its own release for the setup script", () => {
    expect(handoffCaveats(handoffWith("filedrop"), "1.2.3")).toContain(
      networkFolder(
        true,
        false,
        "https://github.com/georgetown-mdi/alcove/releases/tag/v1.2.3",
      ),
    );
  });

  test("a working-folder hand-off names the credential path to set and where the shared folder is mounted", () => {
    const sftp = handoffCaveats(handoffWith("sftp"));
    expect(sftp).toContain(
      "The connection details and host-key fingerprint are in alcove.yaml, " +
        "but each credential path in it is this console's - set each to its " +
        "file on the machine that runs the schedule.",
    );
    expect(sftp.join(" ")).not.toContain("placeholder");
    expect(handoffCaveats(handoffWith("filedrop"))).toEqual([
      "The Docker commands mount the shared folder at /rendezvous. If " +
        "alcove.yaml names another path, set connection.path to " +
        "/rendezvous. For an installed Alcove, set it to the shared folder " +
        "on the machine that runs the schedule.",
      networkFolder(true, false),
    ]);
    expect(
      handoffCaveats({ ...handoffWith("filedrop"), bindPaths: PAIR }),
    ).toEqual([
      "The Docker commands mount your two shared folders at /rendezvous and " +
        "/rendezvous-out. If alcove.yaml names other paths, set " +
        "connection.inbound_path to /rendezvous and " +
        "connection.outbound_path to /rendezvous-out. For an installed " +
        "Alcove, set both to the folders on the machine that runs the " +
        "schedule.",
      networkFolder(true, true),
    ]);
  });

  test("a quick exchange command's shared folder placeholder is one to set", () => {
    const command = {
      ...handoffWith("filedrop"),
      template: {
        kind: "command" as const,
        argv: ["alcove", "file:///rendezvous", "input.csv", "./"],
      },
    };
    expect(handoffCaveats(command)).toEqual([
      "The shared folder path is a placeholder. Set it to the shared " +
        "folder on the machine that runs the schedule.",
      networkFolder(false, false),
    ]);
    expect(handoffCaveats({ ...command, bindPaths: PAIR })).toEqual([
      "The two shared folder paths are placeholders. Set them to the " +
        "folders on the machine that runs the schedule.",
      networkFolder(false, true),
    ]);
  });

  test("a pasted credential is saved to a file the credential path points at", () => {
    expect(handoffCaveats(handoffWith("sftp", true))).toContain(
      "A scheduled run cannot read the files where the console stored the " +
        "SFTP credentials you pasted. Save each one to its own file on the " +
        "scheduling machine and point its credential path at that file.",
    );
  });

  test.each([
    [
      "account",
      "An installed Alcove reads those files when your account runs it on " +
        "this computer. For a container or another machine, save each " +
        "credential to its own file there and set its credential path to " +
        "that file.",
    ],
    [
      "mount",
      "A scheduled run reads those files only in a container with the same " +
        "volume at the same path. Otherwise, save each credential to its own " +
        "file and set its credential path to that file.",
    ],
  ] as const)(
    "a pasted credential kept on the %s says which run reads it",
    (credentialKept, readers) => {
      const handoff = { ...handoffWith("sftp", true), credentialKept };
      expect(parseHandoff(handoff)).toEqual(handoff);
      const caveats = handoffCaveats(handoff).join(" ");
      expect(caveats).toContain(readers);
      expect(caveats).not.toContain("A scheduled run cannot read");
    },
  );

  test("a kept credential in no named place is a malformed hand-off", () => {
    expect(
      parseHandoff({ ...handoffWith("sftp", true), credentialKept: true }),
    ).toBeNull();
  });

  test("the list ends on the pin", () => {
    const caveats = handoffCaveats(handoffWith("sftp"));
    expect(caveats.at(-1)).toBe(
      "The host key is already pinned, so scheduled runs connect without a " +
        "prompt.",
    );
  });
});

import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { NATIVE_LAUNCHER_ENV, jobDirectory } from "@jobs/jobEnv";
import { JobManager } from "@jobs/jobManager";
import { PROXY_VARIABLES } from "@alcove/testkit/connectProxy";
import { materializeSftpCredential } from "@jobs/sftpScratch";
import { recordNaming } from "@jobs/keptCredentials";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { waitFor } from "@alcove/testkit/waitFor";

import {
  CONSOLE_ID_PATH,
  consolesFolder,
  lastFolderFile,
  readConsoles,
  readLastFolder,
  writeLastFolder,
} from "../../../src/server/nativeRecord";
import { isFullPath, startConsole } from "../../../src/server/nativeStart";
import { jobRoutes } from "../../../src/server/routeTable";

import {
  STUB_CLI_PATH,
  openedConfigurationRun,
  validIntent,
} from "../../utils/jobFixtures";

import { resetConsoleServerTests, scratchDir, send } from "./serverHarness";

import type * as StartModule from "../../../src/server/start";
import type { AddressInfo } from "node:net";
import type { NativeMachine } from "../../../src/server/nativeStart";
import type { RecordedConsole } from "../../../src/server/nativeRecord";

// A native start on folders and a browser the test names. What Windows does
// with the paths, the port and the browser is
// scripts/packaged-console-smoke.mjs's to show.

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../../..");
const PROCESS_EVENTS = [
  "SIGINT",
  "SIGTERM",
  "unhandledRejection",
  "uncaughtException",
] as const;

const { started, defaults } = vi.hoisted(() => ({
  started: [] as Array<
    Awaited<ReturnType<typeof StartModule.startConsoleServer>>
  >,
  // The console's own default port may be in use where a test runs.
  defaults: { port: 0 },
}));

vi.mock("../../../src/server/start", async (importOriginal) => {
  const actual = await importOriginal<typeof StartModule>();
  return {
    ...actual,
    startConsoleServer: async (
      ...args: Parameters<typeof actual.startConsoleServer>
    ) => {
      const console_ = await actual.startConsoleServer(...args);
      started.push(console_);
      return console_;
    },
  };
});

vi.mock("@alcove/page-serving/serverConfig", () => ({
  loadServerConfig: () => ({
    PORT: Number(process.env.PORT ?? defaults.port),
    LOG_LEVEL: "SILENT",
  }),
}));

const others: Array<net.Server> = [];
let listenersBefore: Map<string, Array<unknown>>;
let printed: Array<string>;
let opened: Array<string>;
let home: string;
let exchange: string;
let machine: NativeMachine;

/** Listen as a program other than the console, and return the port. */
async function occupyPort(server: net.Server = net.createServer()) {
  others.push(server);
  await new Promise<void>((resolve) =>
    server.listen({ port: 0, host: "127.0.0.1" }, resolve),
  );
  return (server.address() as AddressInfo).port;
}

async function closeOthers(): Promise<void> {
  for (const server of others.splice(0))
    await new Promise<void>((resolve) => server.close(() => resolve()));
}

beforeEach(async () => {
  listenersBefore = new Map(
    PROCESS_EVENTS.map((event) => [
      event,
      process.listeners(event) as Array<unknown>,
    ]),
  );
  for (const name of PROXY_VARIABLES) vi.stubEnv(name, undefined);
  printed = [];
  opened = [];
  const base = fs.realpathSync.native(scratchDir("native-start"));
  home = path.join(base, "home");
  exchange = path.join(base, "exchange");
  fs.mkdirSync(home);
  fs.mkdirSync(exchange);
  machine = {
    accountFolder: path.join(base, "account"),
    currentFolder: home,
    homeFolder: home,
    installFolder: path.join(base, "install"),
    windowsFolder: path.join(base, "Windows"),
    openBrowser: (address) => {
      opened.push(address);
      return Promise.resolve();
    },
    chooseFolder: () => Promise.resolve({ status: "cancelled" }),
  };
  vi.stubEnv(NATIVE_LAUNCHER_ENV, "1");
  for (const name of [
    "PORT",
    "HOST",
    "JOB_DATA_ROOT",
    "JOB_RENDEZVOUS_DIR",
    "JOB_RENDEZVOUS_OUTBOUND_DIR",
    "JOB_ALLOWED_HOSTS",
    "VITE_DEPLOYMENT_PROFILE",
  ])
    vi.stubEnv(name, undefined);
  vi.stubEnv("JOB_SFTP_CREDENTIAL_DIR", path.join(base, "credentials"));
  vi.spyOn(console, "log").mockImplementation((line: string) => {
    printed.push(line);
  });
  defaults.port = await occupyPort();
  await closeOthers();
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const { server } of started.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  await closeOthers();
  const emitter: NodeJS.EventEmitter = process;
  for (const event of PROCESS_EVENTS)
    for (const listener of emitter.listeners(event))
      if (!(listenersBefore.get(event) ?? []).includes(listener))
        emitter.removeListener(event, listener as () => void);
  await resetConsoleServerTests();
});

const start = (from = machine.currentFolder): Promise<void> =>
  startConsole({ routes: jobRoutes }, { ...machine, currentFolder: from });

/** The record's readable consoles; one that fails fails the test. */
const recorded = (): Array<RecordedConsole> =>
  readConsoles(machine.accountFolder, (_file, error) => {
    throw error;
  });

/** Make the record this process wrote another running process's, and leave
 * this one the environment a start of its own has. */
function recordAsAnotherProcess(change: Partial<RecordedConsole> = {}): void {
  const folder = consolesFolder(machine.accountFolder);
  const own = path.join(folder, `${process.pid}.json`);
  const entry = JSON.parse(fs.readFileSync(own, "utf8")) as RecordedConsole;
  fs.rmSync(own);
  fs.writeFileSync(
    path.join(folder, `${process.ppid}.json`),
    JSON.stringify({ ...entry, ...change }),
  );
  vi.stubEnv("JOB_DATA_ROOT", undefined);
}

const interfaces = Object.values(os.networkInterfaces()).flatMap(
  (addresses) => addresses ?? [],
);
const hasIpv6Loopback = interfaces.some(({ address }) => address === "::1");
/** An address of this machine other than the loopback ones a console answers to
 * unasked. */
const specificAddress =
  interfaces.find(({ family, internal }) => family === "IPv4" && !internal)
    ?.address ?? "127.0.0.2";

async function findsConsoleOn(host: string): Promise<void> {
  vi.stubEnv("HOST", host);
  vi.stubEnv("JOB_ALLOWED_HOSTS", host);
  await start(exchange);
  recordAsAnotherProcess();
  await start(exchange);
  expect(started).toHaveLength(1);
  const address = `http://${host.includes(":") ? `[${host}]` : host}:${portOf(0)}`;
  expect(opened).toEqual([address, address]);
}

const portOf = (index: number): number =>
  (started[index].server.address() as AddressInfo).port;

const WORKING_FOLDER_PATH = "/api/jobs/working-folder";

/** What console `index` answers of its working folder. */
async function reported(index: number): Promise<unknown> {
  const { body } = await send(portOf(index), { path: WORKING_FOLDER_PATH });
  return JSON.parse(body);
}

/** Have the first console change to `folder`, and return its answer. */
async function changeTo(folder: string): Promise<unknown> {
  const answer = await send(portOf(0), {
    method: "PUT",
    path: WORKING_FOLDER_PATH,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ folder }),
  });
  expect(answer.status).toBe(200);
  return JSON.parse(answer.body);
}

describe("without the native launcher's variable", () => {
  test.each([undefined, "", "0"])(
    "%j starts the server alone: no folder, record, browser or other port",
    async (value) => {
      vi.stubEnv(NATIVE_LAUNCHER_ENV, value);
      await start();
      expect(started).toHaveLength(1);
      expect(process.env.JOB_DATA_ROOT).toBeUndefined();
      expect(process.env.VITE_DEPLOYMENT_PROFILE).toBeUndefined();
      expect(fs.readdirSync(home)).toEqual([]);
      expect(fs.existsSync(machine.accountFolder)).toBe(false);
      expect(opened).toEqual([]);
      expect(printed).toEqual([]);

      await expect(start()).rejects.toThrow(
        `port ${defaults.port} at 127.0.0.1 is already in use`,
      );
      expect(started).toHaveLength(1);
    },
  );

  test("the launcher sets the variable the console reads", () => {
    expect(
      fs.readFileSync(
        path.join(REPO_ROOT, "native/windows/launcher/alcove.c"),
        "utf8",
      ),
    ).toContain(`SetEnvironmentVariableW(L"${NATIVE_LAUNCHER_ENV}", L"1")`);
  });
});

describe("the shared folder", () => {
  const report = async (): Promise<unknown> =>
    JSON.parse((await send(portOf(0), { path: "/api/jobs/rendezvous" })).body);

  test("is the working folder where none is set, and so is the input folder", async () => {
    await start(exchange);
    const inputs = await send(portOf(0), { path: "/api/jobs/inputs" });
    expect(JSON.parse(inputs.body)).toMatchObject({
      configured: true,
      readable: true,
    });
    expect(await report()).toMatchObject({
      configured: true,
      folderName: "exchange",
      sharesDataRoot: true,
    });
  });

  test("is reported unusable only with the reason, as with an outbound folder alone", async () => {
    vi.stubEnv(
      "JOB_RENDEZVOUS_OUTBOUND_DIR",
      path.join(path.dirname(exchange), "to-partner"),
    );
    await start(exchange);
    expect(await report()).toMatchObject({
      configured: false,
      problem: expect.stringContaining("no inbound one") as string,
    });
  });

  test("is the one JOB_RENDEZVOUS_DIR names, or the pair with JOB_RENDEZVOUS_OUTBOUND_DIR", async () => {
    const base = path.dirname(exchange);
    vi.stubEnv("JOB_RENDEZVOUS_DIR", path.join(base, "from-partner"));
    vi.stubEnv("JOB_RENDEZVOUS_OUTBOUND_DIR", path.join(base, "to-partner"));
    await start(exchange);
    expect(await report()).toMatchObject({
      configured: true,
      split: true,
      folderName: "from-partner",
      outboundFolderName: "to-partner",
      sharesDataRoot: false,
    });
  });
});

describe("the working folder", () => {
  test("is the current one", async () => {
    writeLastFolder(machine.accountFolder, home);
    await start(exchange);
    expect(process.env.JOB_DATA_ROOT).toBe(exchange);
    expect(printed[0]).toBe(`Working folder: ${exchange}`);
    expect(readLastFolder(machine.accountFolder)).toBe(exchange);
    expect(fs.readdirSync(home)).toEqual([]);
  });

  test("is made in the home folder at the first start from there", async () => {
    await start();
    const folder = path.join(home, "Alcove");
    expect(process.env.JOB_DATA_ROOT).toBe(folder);
    expect(fs.statSync(folder).isDirectory()).toBe(true);
    expect(printed[0]).toBe(`Working folder: ${folder}`);
    expect(readLastFolder(machine.accountFolder)).toBe(folder);
  });

  test("is the one used last, from the home folder", async () => {
    writeLastFolder(machine.accountFolder, exchange);
    await start();
    expect(process.env.JOB_DATA_ROOT).toBe(exchange);
    expect(fs.readdirSync(home)).toEqual([]);
  });

  test.each(["C:\\", "d:\\", "E:"])(
    "is the one used last, from the drive root %s",
    async (root) => {
      writeLastFolder(machine.accountFolder, exchange);
      await start(root);
      expect(process.env.JOB_DATA_ROOT).toBe(exchange);
    },
  );

  test.each([
    ["the install folder", () => machine.installFolder],
    [
      "a folder in the install folder",
      () => path.join(machine.installFolder, "node"),
    ],
    ["Windows' own folder", () => machine.windowsFolder],
    [
      "a folder in Windows' own",
      () => path.join(machine.windowsFolder, "System32"),
    ],
  ])("is the one used last, from %s", async (_what, folder) => {
    fs.mkdirSync(folder(), { recursive: true });
    writeLastFolder(machine.accountFolder, exchange);
    await start(folder());
    expect(process.env.JOB_DATA_ROOT).toBe(exchange);
  });

  test("is the current one beside the install folder, with its name's start", async () => {
    const beside = `${machine.installFolder} data`;
    fs.mkdirSync(beside);
    writeLastFolder(machine.accountFolder, exchange);
    await start(beside);
    expect(process.env.JOB_DATA_ROOT).toBe(beside);
  });

  test("is the default where the one used last is gone, and the window says so", async () => {
    const gone = path.join(path.dirname(home), "gone");
    writeLastFolder(machine.accountFolder, gone);
    await start();
    const folder = path.join(home, "Alcove");
    expect(process.env.JOB_DATA_ROOT).toBe(folder);
    expect(printed[0]).toBe(
      `The folder you used last, ${gone}, is not there, so this console uses ` +
        `${folder}. The next start looks for it again. To use another folder, ` +
        "choose Change folder on the console's page.",
    );
  });

  test("a start that finds the one used last missing leaves it remembered", async () => {
    const unplugged = path.join(path.dirname(home), "unplugged");
    fs.renameSync(exchange, unplugged);
    writeLastFolder(machine.accountFolder, exchange);
    const folder = path.join(home, "Alcove");

    await start();
    expect(process.env.JOB_DATA_ROOT).toBe(folder);
    expect(readLastFolder(machine.accountFolder)).toBe(exchange);
    expect(await reported(0)).toEqual({ folder, missingFolder: exchange });

    recordAsAnotherProcess();
    await start();
    expect(started).toHaveLength(1);
    expect(readLastFolder(machine.accountFolder)).toBe(exchange);

    vi.stubEnv("JOB_DATA_ROOT", undefined);
    fs.renameSync(unplugged, exchange);
    await start();
    expect(process.env.JOB_DATA_ROOT).toBe(exchange);
    expect(await reported(1)).toEqual({ folder: exchange });
  });

  test.each([
    ["home", () => home],
    ["install", () => machine.installFolder],
  ])("is the operator's JOB_DATA_ROOT, from the %s folder", async (_, from) => {
    writeLastFolder(machine.accountFolder, home);
    vi.stubEnv("JOB_DATA_ROOT", exchange);
    fs.mkdirSync(machine.installFolder);
    await start(from());
    expect(process.env.JOB_DATA_ROOT).toBe(exchange);
    expect(printed[0]).toBe(`Working folder: ${exchange}`);
    expect(fs.readdirSync(home)).toEqual([]);
  });

  test("a default that cannot be made stops the start and says what to do", async () => {
    fs.writeFileSync(path.join(home, "Alcove"), "");
    await expect(start()).rejects.toThrow(
      `the folder ${path.join(home, "Alcove")} could not be made (EEXIST). ` +
        "Make a folder for the exchange, and run alcove serve in it",
    );
  });

  test("control characters in a default that cannot be made are escaped", async () => {
    const oddHome = path.join(home, "a\u001b[2Jb\nc");
    fs.mkdirSync(oddHome);
    fs.writeFileSync(path.join(oddHome, "Alcove"), "");
    machine.homeFolder = oddHome;
    const refusal = await start(oddHome).then(
      () => "",
      (error: unknown) => sanitizeErrorForDisplay(error),
    );
    expect(refusal).toContain("could not be made (EEXIST)");
    expect(refusal).not.toContain("\u001b");
    expect(refusal).not.toContain("\n");
  });

  test.each(["\u00a0", "\u3000"])(
    "whose name ends in white space %j is the one the console works in",
    async (space) => {
      const folder = `${exchange}${space}`;
      fs.mkdirSync(folder);
      await start(folder);
      expect(jobDirectory(process.env, "dataRoot")).toBe(folder);
    },
  );

  test("one holding the credential folder is refused in plain words, and not remembered", async () => {
    vi.stubEnv(
      "JOB_SFTP_CREDENTIAL_DIR",
      path.join(home, "AppData", "Local", "alcove", "sftp-credentials"),
    );
    vi.stubEnv("JOB_DATA_ROOT", home);
    await expect(start()).rejects.toMatchObject({
      name: "JobApiConfigError",
      message:
        "Alcove keeps its own credential folder inside the working folder " +
        "above. Pick or make another folder for the exchange, and run alcove " +
        "serve in it",
    });
    expect(printed).toEqual([`Working folder: ${home}`]);
    expect(readLastFolder(machine.accountFolder)).toBeUndefined();
    expect(opened).toEqual([]);
  });
});

describe("a full path", () => {
  test.each([
    ["C:\\x", true],
    ["\\\\server\\share\\x", true],
    ["\\x", false],
    ["/x", false],
    ["x", false],
    ["C:x", false],
  ])("on Windows, %j is one: %s", (pasted, full) => {
    expect(isFullPath(pasted, path.win32)).toBe(full);
  });

  test("elsewhere starts at the root", () => {
    expect(isFullPath("/x", path.posix)).toBe(true);
  });
});

describe("a change of the working folder", () => {
  let other: string;

  beforeEach(() => {
    other = path.join(home, "other exchange");
    fs.mkdirSync(other);
  });

  /** The entry in the record of the console this process runs. */
  const ownEntry = (): unknown =>
    JSON.parse(
      fs.readFileSync(
        path.join(consolesFolder(machine.accountFolder), `${process.pid}.json`),
        "utf8",
      ),
    );

  /** What the console lists of the folder its job API works in. */
  const listed = async (): Promise<string> =>
    (await send(portOf(0), { path: "/api/jobs/mounts/folder/entries" })).body;

  const configurationNaming = (credential: string): string =>
    `connection:\n  channel: sftp\n  server:\n    password: "@${credential}"\n`;

  test.each([
    ["as it is", (folder: string) => folder],
    [
      "as Copy as path and a line break leave it",
      (folder: string) => ` "${folder}"\r\n`,
    ],
  ])(
    "moves the console, at its address, to a path pasted %s",
    async (_, pasted) => {
      await start(exchange);
      const { body } = await send(portOf(0), { path: CONSOLE_ID_PATH });
      expect(ownEntry()).toMatchObject({ folder: exchange });
      fs.writeFileSync(path.join(other, "input.csv"), "");

      expect(await changeTo(pasted(other))).toEqual({ status: "changed" });

      expect(await reported(0)).toEqual({ folder: other });
      expect(await listed()).toContain("input.csv");
      expect(ownEntry()).toEqual({
        id: (JSON.parse(body) as { id: string }).id,
        folder: other,
        address: `http://127.0.0.1:${portOf(0)}`,
      });
      expect(readLastFolder(machine.accountFolder)).toBe(other);
      expect(printed.at(-1)).toBe(`Working folder: ${other}`);
      expect(started).toHaveLength(1);
    },
  );

  test("is refused, and the console stays, where it cannot work there", async () => {
    await start(exchange);
    const before = ownEntry();
    const file = path.join(home, "a file");
    fs.writeFileSync(file, "");
    const credentials = process.env.JOB_SFTP_CREDENTIAL_DIR as string;
    for (const [folder, reason] of [
      ["", "not-a-full-path"],
      ["other exchange", "not-a-full-path"],
      [path.join(home, "gone"), "not-a-folder"],
      [file, "not-a-folder"],
      [credentials, "holds-credential-folder"],
      [path.dirname(credentials), "holds-credential-folder"],
    ])
      expect(await changeTo(folder), folder).toEqual({
        status: "refused",
        reason,
      });
    expect(process.env.JOB_DATA_ROOT).toBe(exchange);
    expect(ownEntry()).toEqual(before);
    expect(readLastFolder(machine.accountFolder)).toBe(exchange);
  });

  test("goes back to the first folder where the start on the new one fails", async () => {
    fs.writeFileSync(path.join(exchange, "input.csv"), "");
    await start(exchange);
    const { mkdirSync } = fs;
    let refusals = 1;
    vi.spyOn(fs, "mkdirSync").mockImplementation((target, options) => {
      if (target === process.env.JOB_SFTP_CREDENTIAL_DIR && refusals-- > 0)
        throw Object.assign(new Error("denied"), { code: "EACCES" });
      return mkdirSync(target, options);
    });
    expect(await changeTo(other)).toEqual({
      status: "refused",
      reason: "not-usable",
    });
    expect(printed.at(-1)).toContain(
      `Alcove could not change to ${other}, so this console still uses ` +
        `${exchange}: `,
    );
    expect(await reported(0)).toEqual({ folder: exchange });
    expect(await listed()).toContain("input.csv");
    expect(readLastFolder(machine.accountFolder)).toBe(exchange);
  });

  test("to one another console works in answers that console's address", async () => {
    await start(other);
    recordAsAnotherProcess();
    await start(exchange);
    // Both run in this process, which answers the id of the later one.
    const { body } = await send(portOf(0), { path: CONSOLE_ID_PATH });
    const file = path.join(
      consolesFolder(machine.accountFolder),
      `${process.ppid}.json`,
    );
    const entry = JSON.parse(fs.readFileSync(file, "utf8")) as RecordedConsole;
    const { id } = JSON.parse(body) as { id: string };
    fs.writeFileSync(file, JSON.stringify({ ...entry, id }));
    const answer = await send(portOf(1), {
      method: "PUT",
      path: WORKING_FOLDER_PATH,
      body: JSON.stringify({ folder: other }),
    });
    expect(JSON.parse(answer.body)).toEqual({
      status: "console-running",
      address: `http://127.0.0.1:${portOf(0)}`,
    });
    expect(process.env.JOB_DATA_ROOT).toBe(exchange);
  });

  test("to the default a missing folder led to remembers the default", async () => {
    writeLastFolder(machine.accountFolder, path.join(home, "gone"));
    await start();
    const folder = path.join(home, "Alcove");
    expect(await changeTo(folder)).toEqual({ status: "changed" });
    expect(await reported(0)).toEqual({ folder });
    expect(readLastFolder(machine.accountFolder)).toBe(folder);
  });

  test("keeps the pasted credential the first folder's alcove.yaml names", async () => {
    await start(exchange);
    const scratch = process.env.JOB_SFTP_CREDENTIAL_DIR as string;
    const named = materializeSftpCredential(scratch, "pasted-secret");
    recordNaming(named, exchange);
    fs.writeFileSync(
      path.join(exchange, "alcove.yaml"),
      configurationNaming(named),
    );
    const unsaved = materializeSftpCredential(scratch, "pasted-secret");

    expect(await changeTo(other)).toEqual({ status: "changed" });
    expect(fs.readFileSync(named, "utf8")).toBe("pasted-secret");
    expect(fs.existsSync(unsaved)).toBe(false);

    fs.writeFileSync(
      path.join(other, "alcove.yaml"),
      configurationNaming("/secrets/password.txt"),
    );
    expect(await changeTo(exchange)).toEqual({ status: "changed" });
    expect(fs.existsSync(named)).toBe(true);
  });

  test("lets a running exchange clean up and stop before it answers", async () => {
    await start(exchange);
    const signals = scratchDir("change-during-run");
    const readyFile = path.join(signals, "ready");
    const cleanupFile = path.join(signals, "cleaned-up");
    const manager = new JobManager({
      dataRoot: exchange,
      binaryPath: STUB_CLI_PATH,
      childEnv: {
        STUB_FD3_EVENTS: "[]",
        STUB_DELAY_MS: "30000",
        STUB_READY_FILE: readyFile,
        STUB_SIGTERM_CLEANUP_MS: "200",
        STUB_SIGTERM_CLEANUP_FILE: cleanupFile,
      },
    });
    globalThis.jobManagerInstance = manager;
    const run = manager.getJob(
      await manager.createJob(
        openedConfigurationRun(exchange, validIntent(), {
          sharedFolder: scratchDir("change-during-run-share"),
        }),
      ),
    )!;
    await waitFor(() => fs.existsSync(readyFile));

    expect(await changeTo(other)).toEqual({ status: "changed" });

    expect(fs.existsSync(cleanupFile)).toBe(true);
    expect(run.terminal).toEqual({
      outcome: "cancelled",
      exitCode: 143,
      signal: null,
    });
    const slot = await send(portOf(0), { path: "/api/jobs/slot" });
    expect(slot.status).toBe(200);
    expect(slot.body).not.toContain(run.id);
  });

  test("is chosen in the dialog, which opens at the current folder and changes nothing", async () => {
    const openedAt: Array<string> = [];
    machine.chooseFolder = (startFolder) => {
      openedAt.push(startFolder);
      return Promise.resolve({ status: "chosen", folder: other });
    };
    await start(exchange);
    const { body } = await send(portOf(0), {
      method: "POST",
      path: `${WORKING_FOLDER_PATH}/dialog`,
    });
    expect(JSON.parse(body)).toEqual({ status: "chosen", folder: other });
    expect(openedAt).toEqual([exchange]);
    expect(await reported(0)).toEqual({ folder: exchange });
  });
});

describe("the port and the browser", () => {
  test("the browser opens at the default port once the console answers there", async () => {
    const answers: Array<number> = [];
    await startConsole(
      { routes: jobRoutes },
      {
        ...machine,
        openBrowser: async (address) => {
          opened.push(address);
          answers.push((await fetch(`${address}/api/jobs/slot`)).status);
        },
      },
    );
    expect(opened).toEqual([`http://127.0.0.1:${defaults.port}`]);
    expect(answers).toEqual([200]);
    expect(printed).toContain(
      `The console is at http://127.0.0.1:${defaults.port}. If your browser ` +
        "does not open, go to that address.",
    );
  });

  test("a default port in use is replaced by a free one", async () => {
    defaults.port = await occupyPort();
    await start();
    expect(portOf(0)).not.toBe(defaults.port);
    expect(opened).toEqual([`http://127.0.0.1:${portOf(0)}`]);
    expect(printed).toContain(
      `Port ${defaults.port} is in use, so this console uses another.`,
    );
    expect(recorded()).toEqual([]);
  });

  test("a port Windows refuses this account is replaced too", async () => {
    const { listen } = http.Server.prototype;
    vi.spyOn(http.Server.prototype, "listen").mockImplementationOnce(function (
      this: http.Server,
    ) {
      process.nextTick(() =>
        this.emit(
          "error",
          Object.assign(new Error("listen EACCES"), { code: "EACCES" }),
        ),
      );
      return this;
    } as typeof listen);
    await start();
    expect(opened).toEqual([`http://127.0.0.1:${portOf(0)}`]);
  });

  test("a port the operator set is not replaced", async () => {
    const port = await occupyPort();
    vi.stubEnv("PORT", String(port));
    await expect(start()).rejects.toThrow(
      `port ${port} at 127.0.0.1 is already in use; set PORT to a free port`,
    );
    expect(opened).toEqual([]);
    expect(readLastFolder(machine.accountFolder)).toBeUndefined();
  });

  test("a console listening on every address opens at the loopback one", async () => {
    vi.stubEnv("HOST", "0.0.0.0");
    await start();
    expect(opened).toEqual([`http://127.0.0.1:${portOf(0)}`]);
  });

  test("a browser that does not open leaves the console running", async () => {
    machine.openBrowser = () => Promise.reject(new Error("no browser"));
    await start();
    expect((await send(portOf(0), { path: "/api/jobs/slot" })).status).toBe(
      200,
    );
  });
});

describe("the record of consoles", () => {
  test("holds a running console's folder and address, and drops it as it stops", async () => {
    await start(exchange);
    const folder = consolesFolder(machine.accountFolder);
    expect(fs.readdirSync(folder)).toEqual([`${process.pid}.json`]);
    const { body } = await send(portOf(0), { path: CONSOLE_ID_PATH });
    recordAsAnotherProcess();
    expect(recorded()).toEqual([
      {
        id: (JSON.parse(body) as { id: string }).id,
        folder: exchange,
        address: `http://127.0.0.1:${portOf(0)}`,
      },
    ]);
    fs.renameSync(
      path.join(folder, `${process.ppid}.json`),
      path.join(folder, `${process.pid}.json`),
    );
    await started[0].hooks.callClose();
    expect(fs.readdirSync(folder)).toEqual([]);
  });

  test("a start on a folder with a running console opens that one", async () => {
    await start(exchange);
    recordAsAnotherProcess();
    writeLastFolder(machine.accountFolder, home);
    printed.length = 0;
    await start(`${exchange}${path.sep}`);
    expect(started).toHaveLength(1);
    const address = `http://127.0.0.1:${portOf(0)}`;
    expect(opened).toEqual([address, address]);
    expect(printed).toContain("A console is already running in this folder.");
    expect(readLastFolder(machine.accountFolder)).toBe(
      `${exchange}${path.sep}`,
    );
  });

  test.skipIf(!hasIpv6Loopback)(
    "a console on ::1 is found by a second start",
    () => findsConsoleOn("::1"),
  );

  test("a console on a specific address is found by a second start", () =>
    findsConsoleOn(specificAddress));

  test("a recorded address that is not http is not opened", async () => {
    await start(exchange);
    recordAsAnotherProcess({ address: `https://127.0.0.1:${portOf(0)}` });
    await start(exchange);
    expect(started).toHaveLength(2);
    expect(opened[1]).toBe(`http://127.0.0.1:${portOf(1)}`);
    expect(printed).toContainEqual(expect.stringContaining("(it is damaged)"));
  });

  test("a start on another folder starts a second console on a free port", async () => {
    await start(exchange);
    recordAsAnotherProcess();
    const other = path.join(home, "other exchange");
    fs.mkdirSync(other);
    await start(other);
    expect(started).toHaveLength(2);
    expect(portOf(1)).not.toBe(portOf(0));
    expect(opened).toEqual([
      `http://127.0.0.1:${portOf(0)}`,
      `http://127.0.0.1:${portOf(1)}`,
    ]);
  });

  test("a recorded port another console answers on is not opened", async () => {
    await start(exchange);
    recordAsAnotherProcess({ id: "the console that ended" });
    await start(exchange);
    expect(started).toHaveLength(2);
    expect(opened[1]).toBe(`http://127.0.0.1:${portOf(1)}`);
  });

  test.each([
    [
      "answers something else",
      (response: http.ServerResponse) => void response.end("<html></html>"),
    ],
    [
      "redirects",
      (response: http.ServerResponse) =>
        void response
          .writeHead(302, { location: `http://127.0.0.1:${portOf(0)}` })
          .end(),
    ],
    ["never answers", () => undefined],
  ])(
    "a recorded port of a program that %s is not opened",
    async (_what, answer) => {
      await start(exchange);
      const program = http.createServer((_request, response) =>
        answer(response),
      );
      const port = await occupyPort(program);
      recordAsAnotherProcess({ address: `http://127.0.0.1:${port}` });
      await start(exchange);
      program.closeAllConnections();
      expect(started).toHaveLength(2);
      expect(opened).not.toContain(`http://127.0.0.1:${port}`);
    },
  );

  test("what an ended console left is removed and not asked", async () => {
    await start(exchange);
    recordAsAnotherProcess();
    vi.spyOn(process, "kill").mockImplementation(() => {
      throw Object.assign(new Error("no such process"), { code: "ESRCH" });
    });
    const folder = consolesFolder(machine.accountFolder);
    fs.writeFileSync(path.join(folder, `${process.ppid}.json.tmp.12`), "");
    const kept = ["2024-budget.xlsx", "2024.json.bak", "7 notes.json"];
    for (const name of kept) fs.writeFileSync(path.join(folder, name), "");
    await start(exchange);
    expect(started).toHaveLength(2);
    expect(fs.readdirSync(folder).sort()).toEqual(
      [...kept, `${process.pid}.json`].sort(),
    );
  });
});

describe("a record that fails", () => {
  test("damaged, it is named and the console starts on the default", async () => {
    fs.mkdirSync(consolesFolder(machine.accountFolder), { recursive: true });
    fs.writeFileSync(lastFolderFile(machine.accountFolder), "{");
    const damaged = path.join(
      consolesFolder(machine.accountFolder),
      `${process.ppid}.json`,
    );
    fs.writeFileSync(damaged, '{"folder":1}');
    await start();
    expect(printed).toEqual(
      expect.arrayContaining([
        `Alcove could not use ${lastFolderFile(machine.accountFolder)} (it ` +
          "is damaged), so it does not know the folder you used last. If you " +
          "see this at every start, delete it.",
        `Alcove could not use ${damaged} (it is damaged), so it may not ` +
          "find a console running in this folder. If you see this at every " +
          "start, delete it.",
      ]),
    );
    expect(opened).toEqual([`http://127.0.0.1:${defaults.port}`]);
    expect(readLastFolder(machine.accountFolder)).toBe(
      path.join(home, "Alcove"),
    );
  });

  test("a damaged file beside a running console's does not hide that console", async () => {
    await start(exchange);
    recordAsAnotherProcess();
    // Read ahead of the console's own, and of a process that is running.
    vi.spyOn(process, "kill").mockReturnValue(true);
    const damaged = path.join(consolesFolder(machine.accountFolder), "1.json");
    fs.writeFileSync(damaged, "{");
    await start(exchange);
    expect(started).toHaveLength(1);
    expect(printed).toContain(
      `Alcove could not use ${damaged} (it is damaged), so it may not find a ` +
        "console running in this folder. If you see this at every start, " +
        "delete it.",
    );
  });

  test("a file that cannot be removed does not hide the running console", async () => {
    await start(exchange);
    recordAsAnotherProcess();
    const kept = path.join(
      consolesFolder(machine.accountFolder),
      `${process.pid}.json`,
    );
    fs.mkdirSync(kept);
    await start(exchange);
    expect(started).toHaveLength(1);
    expect(printed).toContainEqual(
      expect.stringContaining(`Alcove could not use ${kept} (`),
    );
  });

  test("a consoles folder that cannot be listed is named", async () => {
    fs.mkdirSync(machine.accountFolder);
    fs.writeFileSync(consolesFolder(machine.accountFolder), "");
    await start(exchange);
    expect(printed).toContainEqual(
      expect.stringContaining(
        `Alcove could not use ${consolesFolder(machine.accountFolder)} (ENOTDIR)`,
      ),
    );
    expect(started).toHaveLength(1);
  });

  test("unwritable, the window says so and the console runs", async () => {
    fs.writeFileSync(machine.accountFolder, "a file where the folder goes");
    await start(exchange);
    expect(printed).toContain(
      `Alcove could not write in ${machine.accountFolder} (ENOTDIR), so the ` +
        "next start may not find this console or its folder. Check that your " +
        "account can write there.",
    );
    expect(opened).toEqual([`http://127.0.0.1:${defaults.port}`]);
  });
});

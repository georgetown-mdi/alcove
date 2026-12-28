import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { stringify as stringifyYaml } from "yaml";

import {
  createFetchJobApiClient,
  createServerJobExchangeDriver,
} from "@psi/jobClient/serverJobExchangeDriver";
import {
  keyFileFault,
  mountedConfigurationRead,
  withConfigurationCheck,
} from "@console/mountedConfiguration";
import { JobManager } from "@jobs/jobManager";
import { cliEntry } from "@alcove/testkit/cliParty";
import { failureFor } from "@exchange/runFailure";
import { fetchConfigurationCheck } from "@psi/jobClient/configurationCheckClient";
import { fetchMountedConfiguration } from "@psi/jobClient/mountedConfigClient";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { setLogLevel } from "@alcove/untrusted-text/logger";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";
import { trackScratchDirs } from "@alcove/testkit/scratchDirs";
import { waitFor } from "@alcove/testkit/waitFor";

import { createConsoleHandler } from "../../../src/server/app";
import { jobRoutes } from "../../../src/server/routeTable";

import type { KeyFileFault } from "@console/mountedConfiguration";
import type { RunFailure } from "@exchange/runFailure";

vi.mock("@utils/clientConfig", async (importOriginal) =>
  (
    await import("../../../../web/test/utils/clientConfigMock")
  ).consoleClientConfigMock(importOriginal),
);

/**
 * What the operator is told when a run of the opened configuration meets a key
 * file it cannot use, from the page's own client through the console's routes
 * to the built `alcove`, and that the run starts once the key file is right.
 */

const SECRET = "Q".repeat(42) + "A";
const USABLE_KEY = JSON.stringify({ sharedSecret: SECRET });

const INPUT_CSV =
  "ssn,first_name,last_name,date_of_birth,phone_number,email_address," +
  "street_number,zip_code,state,county\n" +
  "111223334,bob,smith,1990-01-02,2155550101,bob@example.org,12,19104,PA," +
  "Philadelphia\n";

/** How long the built `alcove` may take to reach the shared folder. */
const RUN_STARTED_MS = 60_000;

const { scratchDir, cleanup } = trackScratchDirs();
let manager: JobManager | undefined;
let logged: Array<string>;
let answered: Array<string>;

beforeEach(() => {
  logged = [];
  answered = [];
  for (const level of [
    "trace",
    "debug",
    "info",
    "log",
    "warn",
    "error",
  ] as const)
    vi.spyOn(console, level).mockImplementation((...parts: Array<unknown>) => {
      logged.push(parts.map(String).join(" "));
    });
  for (const stream of [process.stdout, process.stderr])
    vi.spyOn(stream, "write").mockImplementation((chunk) => {
      logged.push(String(chunk));
      return true;
    });
  setLogLevel("trace");
});

afterEach(async () => {
  await manager?.shutdown();
  manager = undefined;
  delete (globalThis as { jobManagerInstance?: JobManager }).jobManagerInstance;
  vi.restoreAllMocks();
  setLogLevel("warn");
  vi.unstubAllEnvs();
  cleanup();
});

/** A console over a working folder that holds a file-drop configuration and
 * its input, with the page's calls to it. */
function openedFolder() {
  const folder = scratchDir("key-fault");
  const shared = scratchDir("key-fault-shared");
  vi.stubEnv("VITE_DEPLOYMENT_PROFILE", "console");
  vi.stubEnv("JOB_DATA_ROOT", folder);
  const jobs = new JobManager({
    dataRoot: folder,
    binaryPath: cliEntry,
    jobInputDir: folder,
  });
  manager = jobs;
  (globalThis as { jobManagerInstance?: JobManager }).jobManagerInstance = jobs;
  const linkageTerms = getDefaultLinkageTerms("County Health");
  fs.writeFileSync(
    path.join(folder, "alcove.yaml"),
    stringifyYaml(
      snakeizeKeys({
        connection: { channel: "filedrop", path: shared },
        linkageTerms,
      }),
    ),
  );
  fs.writeFileSync(path.join(folder, "input.csv"), INPUT_CSV);

  const handler = createConsoleHandler({ routes: jobRoutes });
  const page: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set("host", "localhost");
    const response = await handler(
      new Request(new URL(String(input), "http://localhost"), {
        ...init,
        headers,
      }),
    );
    // An event stream ends with its run, so only the other answers are kept.
    if (
      response.headers.get("content-type")?.startsWith("text/event-stream") !==
      true
    )
      answered.push(await response.clone().text());
    return response;
  };

  const inputSource = { kind: "workFile", name: "input.csv" } as const;
  return {
    jobs,
    shared,
    keyFile: path.join(folder, ".alcove.key"),
    /** The key-file fault the page withholds Start for, once the folder is
     * opened and checked. */
    faultOnOpening: async (): Promise<KeyFileFault | undefined> => {
      const opened = mountedConfigurationRead(
        await fetchMountedConfiguration(page),
      ).state;
      const check = await fetchConfigurationCheck(
        new AbortController().signal,
        page,
      );
      expect([opened.status, check.status]).toEqual(["opened", "checked"]);
      return keyFileFault(withConfigurationCheck(opened, check));
    },
    /** Start a run of the opened configuration; `failures` fills with what the
     * run page shows of one that failed. */
    start: () => {
      const failures: Array<RunFailure> = [];
      const abort = new AbortController();
      const ended = createServerJobExchangeDriver(
        {
          transport: { channel: "filedrop" },
          side: "inviter",
          linkageTerms,
          inputSource,
          mountedConfigurationOpened: true,
        },
        createFetchJobApiClient(page),
      ).run({
        signal: abort.signal,
        onStages: () => {},
        onStage: () => {},
        onResult: () => {},
        onError: ({ category, error }) => {
          failures.push(
            failureFor(category, error, {
              seat: "inviter",
              channel: "filedrop",
              inputSource,
            }),
          );
        },
      });
      return { failures, ended, abort };
    },
  };
}

const ABSENT = {
  fault: "absent",
  title: "Your working folder has no .alcove.key",
  step:
    "Put this exchange's .alcove.key, not an older copy, back beside " +
    "alcove.yaml",
} as const;
const INVALID = {
  fault: "invalid",
  title: "The .alcove.key in your working folder cannot be read",
  step: "Check that it is a regular file with read permission",
} as const;
const NEWER = {
  fault: "newer",
  title:
    "The .alcove.key in your folder was written by a newer version of Alcove",
  step: "Update Alcove, then open the configuration again.",
} as const;

const FAULTS: Array<{
  name: string;
  make: (keyFile: string) => void;
  /** What the run page says of it, and the fault that is. */
  told: { fault: KeyFileFault; title: string; step: string };
  /** What `alcove check` calls it, where that is another fault. */
  onOpening?: KeyFileFault;
  /** The fault is a permission, which root is not held to. */
  notAsRoot?: true;
}> = [
  { name: "no key file", make: () => {}, told: ABSENT },
  {
    name: "a link to a file that is not there",
    make: (keyFile) => fs.symlinkSync(`${keyFile}.gone`, keyFile),
    told: ABSENT,
    onOpening: "invalid",
  },
  {
    name: "a file that is not JSON",
    make: (keyFile) => fs.writeFileSync(keyFile, `${SECRET} not JSON`),
    told: INVALID,
  },
  {
    name: "a secret of the wrong length",
    make: (keyFile) =>
      fs.writeFileSync(keyFile, JSON.stringify({ sharedSecret: `${SECRET}x` })),
    told: INVALID,
  },
  {
    name: "a key file without read permission",
    make: (keyFile) => fs.writeFileSync(keyFile, USABLE_KEY, { mode: 0o000 }),
    told: INVALID,
    notAsRoot: true,
  },
  {
    name: "a folder in the key file's place",
    make: (keyFile) => void fs.mkdirSync(keyFile),
    told: INVALID,
  },
  {
    name: "a named pipe in the key file's place",
    make: (keyFile) => void execFileSync("mkfifo", [keyFile]),
    told: INVALID,
  },
  {
    name: "a key file of a newer version",
    make: (keyFile) =>
      fs.writeFileSync(
        keyFile,
        JSON.stringify({ version: 98765, sharedSecret: SECRET }),
      ),
    told: NEWER,
  },
  {
    name: "a key file with a field this version does not read",
    make: (keyFile) =>
      fs.writeFileSync(
        keyFile,
        JSON.stringify({ later: true, sharedSecret: SECRET }),
      ),
    told: NEWER,
  },
];

for (const { name, make, told, onOpening, notAsRoot } of FAULTS)
  test.skipIf(notAsRoot === true && process.getuid?.() === 0)(
    `a run over ${name} names the fault, and starts once the key is right`,
    { timeout: RUN_STARTED_MS * 2 },
    async () => {
      const { jobs, shared, keyFile, faultOnOpening, start } = openedFolder();
      make(keyFile);

      expect(await faultOnOpening()).toBe(onOpening ?? told.fault);
      const refused = start();
      await refused.ended;
      expect(refused.failures).toEqual([
        {
          category: "config",
          title: told.title,
          message: expect.stringContaining(told.step) as string,
          retry: "withheld",
        },
      ]);
      expect(jobs.occupiedSlotId()).toBeNull();
      expect(fs.readdirSync(shared)).toEqual([]);

      fs.rmSync(keyFile, { recursive: true, force: true });
      fs.writeFileSync(keyFile, USABLE_KEY, { mode: 0o600 });
      expect(await faultOnOpening()).toBeUndefined();
      const run = start();
      await waitFor(
        () => run.failures.length > 0 || fs.readdirSync(shared).length > 0,
        { timeoutMs: RUN_STARTED_MS, message: "the run did not start" },
      );
      expect(run.failures).toEqual([]);
      run.abort.abort();
      await run.ended;

      expect(answered.length).toBeGreaterThan(0);
      expect([...answered, ...logged].join("\n")).not.toContain(SECRET);
    },
  );

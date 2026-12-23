import fs from "node:fs";

import { afterEach, describe, expect, test, vi } from "vitest";

import { JOB_FILE_NAMES } from "@alcove/console-job-api/intentSchemas";
import { JobManager } from "@jobs/jobManager";

import { tempDataRoot } from "@alcove/testkit/scratchDirs";

import { route as CreateRoute } from "../../../server/console/routes/index";

import {
  STUB_CLI_PATH,
  TEST_SIGNALING_ADDRESS,
  acceptStubEnv,
  inviteInputDir,
  testHeldInvitations,
  validWebrtcAcceptanceIntent,
} from "../../utils/jobFixtures";

import type * as WorkdirModule from "@jobs/workdir";
import type * as WorkingFolderExchangeFilesModule from "@jobs/workingFolderExchangeFiles";

// What a failed acceptance answers when the console cannot remove the files
// its `alcove accept` wrote: the removal is made to fail here, as a folder
// that refuses it would, and the workdir's creation where the start fails.
const faults = vi.hoisted(() => ({ removal: false, workdir: false }));

vi.mock("@jobs/workingFolderExchangeFiles", async (importOriginal) => {
  const actual =
    await importOriginal<typeof WorkingFolderExchangeFilesModule>();
  return {
    ...actual,
    removeWorkingFolderExchangeFiles: (dataRoot: string) => {
      if (faults.removal) throw new Error("EACCES: permission denied");
      actual.removeWorkingFolderExchangeFiles(dataRoot);
    },
    removeUnchangedWorkingFolderExchangeFiles: (
      ...args: Parameters<
        typeof actual.removeUnchangedWorkingFolderExchangeFiles
      >
    ) => {
      if (faults.removal) throw new Error("EACCES: permission denied");
      return actual.removeUnchangedWorkingFolderExchangeFiles(...args);
    },
  };
});

vi.mock("@jobs/workdir", async (importOriginal) => {
  const actual = await importOriginal<typeof WorkdirModule>();
  return {
    ...actual,
    createWorkdir: (...args: Parameters<typeof actual.createWorkdir>) => {
      if (faults.workdir) throw new Error("ENOSPC: no space left on device");
      return actual.createWorkdir(...args);
    },
  };
});

const roots: Array<string> = [];

function freshDir(label: string): string {
  const dir = tempDataRoot(label);
  roots.push(dir);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

afterEach(async () => {
  faults.removal = false;
  faults.workdir = false;
  vi.unstubAllEnvs();
  const globals = globalThis as { jobManagerInstance?: JobManager };
  await globals.jobManagerInstance?.shutdown();
  globals.jobManagerInstance = undefined;
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});

async function seedAccepting(
  accepted: Parameters<typeof acceptStubEnv>[0] = {},
): Promise<{ manager: JobManager; root: string }> {
  vi.stubEnv("VITE_DEPLOYMENT_PROFILE", "console");
  const root = freshDir("acceptance-cleanup");
  vi.stubEnv("JOB_DATA_ROOT", root);
  const manager = new JobManager({
    dataRoot: root,
    binaryPath: STUB_CLI_PATH,
    heldInvitations: testHeldInvitations(),
    childEnv: {
      ...acceptStubEnv(accepted),
      STUB_FD3_EVENTS: JSON.stringify([]),
      STUB_DELAY_MS: "5000",
    },
    jobInputDir: inviteInputDir(freshDir),
  });
  (globalThis as { jobManagerInstance?: JobManager }).jobManagerInstance =
    manager;
  await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
  return { manager, root };
}

async function postAcceptance(): Promise<Response> {
  const handlers = CreateRoute.handlers as Record<
    string,
    (ctx: { request: Request; params: Record<string, string> }) => unknown
  >;
  return (await handlers.POST({
    request: new Request("http://localhost/api/jobs", {
      method: "POST",
      headers: { "content-type": "application/json", host: "localhost" },
      body: JSON.stringify(validWebrtcAcceptanceIntent()),
    }),
    params: {},
  })) as Response;
}

const BOTH_FILES = [JOB_FILE_NAMES.config, JOB_FILE_NAMES.key];

describe("a failed acceptance whose files the console could not remove", () => {
  test("a pair naming another relay than the console holds names both files left and the refusal", async () => {
    const { manager, root } = await seedAccepting({
      relay: { turn: ["turn:other.test"] },
    });
    faults.removal = true;
    const response = await postAcceptance();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      reason: "coordination-server-changed",
      filesLeft: BOTH_FILES,
    });
    expect(fs.readdirSync(root).sort()).toEqual([...BOTH_FILES].sort());
    expect(manager.occupiedSlotId()).toBeNull();
  });

  test("an exchange that fails to start after the acceptance names both files left", async () => {
    const { manager, root } = await seedAccepting();
    faults.removal = true;
    faults.workdir = true;
    const response = await postAcceptance();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ filesLeft: BOTH_FILES });
    expect(fs.readdirSync(root).sort()).toEqual([...BOTH_FILES].sort());
    expect(manager.occupiedSlotId()).toBeNull();
  });

  test("a removal that succeeds answers the failure as it is", async () => {
    const { root } = await seedAccepting({
      relay: { turn: ["turn:other.test"] },
    });
    const response = await postAcceptance();
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      reason: "coordination-server-changed",
    });
    expect(fs.readdirSync(root)).toEqual([]);
  });

  test("an exchange that fails to start after the acceptance, with the pair removed, is the empty 500", async () => {
    const { root } = await seedAccepting();
    faults.workdir = true;
    const response = await postAcceptance();
    expect(response.status).toBe(500);
    expect(await response.text()).toBe("");
    expect(fs.readdirSync(root)).toEqual([]);
  });
});

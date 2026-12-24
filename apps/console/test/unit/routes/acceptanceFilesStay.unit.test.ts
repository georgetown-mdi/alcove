import fs from "node:fs";

import { afterEach, describe, expect, test, vi } from "vitest";

import { JOB_FILE_NAMES } from "@alcove/console-job-api/intentSchemas";
import { JobManager } from "@jobs/jobManager";

import { tempDataRoot } from "@alcove/testkit/scratchDirs";

import { route as CreateRoute } from "../../../src/server/routes/index";

import {
  STUB_CLI_PATH,
  TEST_SIGNALING_ADDRESS,
  acceptStubEnv,
  inviteInputDir,
  testHeldInvitations,
  validWebrtcAcceptanceIntent,
} from "../../utils/jobFixtures";

import type * as WorkdirModule from "@jobs/workdir";

// What an acceptance that fails after its `alcove accept` answers, and that the
// files it wrote stay; the workdir's creation is made to fail where the start
// does.
const faults = vi.hoisted(() => ({ workdir: false }));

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
  const root = freshDir("acceptance-files");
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

const BOTH_FILES = [JOB_FILE_NAMES.config, JOB_FILE_NAMES.key].sort();

describe("an acceptance that fails after alcove accept wrote its files", () => {
  test("a pair naming another relay than the console holds stays, and the answer is the refusal", async () => {
    const { manager, root } = await seedAccepting({
      relay: { turn: ["turn:other.test"] },
    });
    const response = await postAcceptance();
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      reason: "coordination-server-changed",
    });
    expect(fs.readdirSync(root).sort()).toEqual(BOTH_FILES);
    expect(manager.occupiedSlotId()).toBeNull();
  });

  test("an exchange that fails to start is the empty 500, and the same request then starts over the pair", async () => {
    const { manager, root } = await seedAccepting();
    faults.workdir = true;
    const response = await postAcceptance();
    expect(response.status).toBe(500);
    expect(await response.text()).toBe("");
    expect(fs.readdirSync(root).sort()).toEqual(BOTH_FILES);
    expect(manager.occupiedSlotId()).toBeNull();

    faults.workdir = false;
    const retry = await postAcceptance();
    expect(retry.status).toBe(201);
    expect(await retry.json()).toMatchObject({ filesKept: [] });
  });
});

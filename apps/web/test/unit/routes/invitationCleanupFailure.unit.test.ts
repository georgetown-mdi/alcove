import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";

import { JOB_FILE_NAMES } from "@alcove/console-job-api/intentSchemas";
import { JobManager } from "@jobs/jobManager";

import { tempDataRoot } from "@alcove/testkit/scratchDirs";

import { route as InvitationRoute } from "../../../server/console/routes/invitation";

import {
  STUB_CLI_PATH,
  TEST_SIGNALING_ADDRESS,
  inviteInputDir,
  inviteStubEnv,
  validWebrtcInvitationRequest,
} from "../../utils/jobFixtures";

import type * as WorkingFolderExchangeFilesModule from "@jobs/workingFolderExchangeFiles";

// What a failed mint answers when the console cannot remove the files it
// left: the removal is made to fail here, as a folder that refuses it would.
const removal = vi.hoisted(() => ({ fails: false }));

vi.mock("@jobs/workingFolderExchangeFiles", async (importOriginal) => {
  const actual =
    await importOriginal<typeof WorkingFolderExchangeFilesModule>();
  return {
    ...actual,
    removeWorkingFolderExchangeFiles: (dataRoot: string) => {
      if (removal.fails) throw new Error("EACCES: permission denied");
      actual.removeWorkingFolderExchangeFiles(dataRoot);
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
  removal.fails = false;
  vi.unstubAllEnvs();
  const globals = globalThis as { jobManagerInstance?: JobManager };
  await globals.jobManagerInstance?.shutdown();
  globals.jobManagerInstance = undefined;
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});

async function seedMinting(childEnv: Record<string, string>): Promise<string> {
  vi.stubEnv("VITE_DEPLOYMENT_PROFILE", "console");
  const root = freshDir("invitation-cleanup");
  vi.stubEnv("JOB_DATA_ROOT", root);
  const manager = new JobManager({
    dataRoot: root,
    binaryPath: STUB_CLI_PATH,
    childEnv,
    jobInputDir: inviteInputDir(freshDir),
  });
  (globalThis as { jobManagerInstance?: JobManager }).jobManagerInstance =
    manager;
  await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
  return root;
}

async function postInvitation(): Promise<Response> {
  const handlers = InvitationRoute.handlers as Record<
    string,
    (ctx: { request: Request; params: Record<string, string> }) => unknown
  >;
  return (await handlers.POST({
    request: new Request("http://localhost/api/jobs/invitation", {
      method: "POST",
      headers: { "content-type": "application/json", host: "localhost" },
      body: JSON.stringify(validWebrtcInvitationRequest()),
    }),
    params: {},
  })) as Response;
}

describe("a failed invitation mint whose files the console could not remove", () => {
  test("a refusal names both files left", async () => {
    const root = await seedMinting({
      ...(await inviteStubEnv()),
      STUB_EXIT_CODE: "64",
    });
    removal.fails = true;
    const response = await postInvitation();
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      reason: "invitation-refused",
      cliMessage: null,
      filesLeft: [JOB_FILE_NAMES.config, JOB_FILE_NAMES.key],
      filesKept: [],
    });
    expect(fs.readdirSync(root).sort()).toEqual(
      [JOB_FILE_NAMES.config, JOB_FILE_NAMES.key].sort(),
    );
  });

  test("a refusal names only the configuration where the CLI wrote no key", async () => {
    const env = await inviteStubEnv();
    const { STUB_INVITE_KEY: _key, ...withoutKey } = env;
    await seedMinting({ ...withoutKey, STUB_EXIT_CODE: "64" });
    removal.fails = true;
    const response = await postInvitation();
    expect(await response.json()).toMatchObject({
      reason: "invitation-refused",
      filesLeft: [JOB_FILE_NAMES.config],
    });
  });

  test("a failure past the CLI's refusals names the files left", async () => {
    const root = await seedMinting({
      ...(await inviteStubEnv()),
      STUB_INVITE_KEY: JSON.stringify({ sharedSecret: `${"B".repeat(42)}A` }),
    });
    removal.fails = true;
    const response = await postInvitation();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      filesLeft: [JOB_FILE_NAMES.config, JOB_FILE_NAMES.key],
    });
    expect(fs.existsSync(path.join(root, JOB_FILE_NAMES.key))).toBe(true);
  });

  test("a removal that succeeds names nothing left", async () => {
    const root = await seedMinting({
      ...(await inviteStubEnv()),
      STUB_EXIT_CODE: "64",
    });
    const response = await postInvitation();
    expect(await response.json()).toEqual({
      reason: "invitation-refused",
      cliMessage: null,
      filesLeft: [],
      filesKept: [],
    });
    expect(fs.readdirSync(root)).toEqual([]);
  });
});

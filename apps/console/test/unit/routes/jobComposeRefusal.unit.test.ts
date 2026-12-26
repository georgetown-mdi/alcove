import fs from "node:fs";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { NodeCountExceededError } from "@alcove/document-schema/camelizeKeys";
import { UsageError } from "@alcove/errors/errors";

import { tempDataRoot } from "@alcove/testkit/scratchDirs";

import { route as InvitationRoute } from "../../../src/server/routes/invitation";

import {
  STUB_CLI_PATH,
  filedropInvitationRequest,
  inviteInputDir,
} from "../../utils/jobFixtures";

import type * as IntentConfigModule from "@jobs/intentConfig";
import type { JobManager } from "@jobs/jobManager";

const composeFault = vi.hoisted(() => ({
  error: undefined as Error | undefined,
}));

vi.mock("@jobs/intentConfig", async (importOriginal) => {
  const actual = await importOriginal<typeof IntentConfigModule>();
  return {
    ...actual,
    composeConfigDocument: (
      ...args: Parameters<typeof actual.composeConfigDocument>
    ) => {
      if (composeFault.error !== undefined) throw composeFault.error;
      return actual.composeConfigDocument(...args);
    },
  };
});

const roots: Array<string> = [];

function freshRoot(label: string): string {
  const dir = tempDataRoot(label);
  roots.push(dir);
  return dir;
}

beforeEach(() => {
  const sharedFolder = freshRoot("compose-refusal-rvz");
  fs.mkdirSync(sharedFolder, { recursive: true });
  vi.stubEnv("VITE_DEPLOYMENT_PROFILE", "console");
  vi.stubEnv("JOB_DATA_ROOT", freshRoot("compose-refusal"));
  vi.stubEnv("JOB_RENDEZVOUS_DIR", sharedFolder);
  vi.stubEnv(
    "JOB_INPUT_DIR",
    inviteInputDir((label) => {
      const dir = freshRoot(label);
      fs.mkdirSync(dir, { recursive: true });
      return dir;
    }),
  );
  vi.stubEnv("JOB_CLI_BINARY", STUB_CLI_PATH);
  vi.stubEnv("STUB_FD3_EVENTS", JSON.stringify([]));
  vi.stubEnv("STUB_EXIT_CODE", "0");
});

afterEach(async () => {
  composeFault.error = undefined;
  vi.unstubAllEnvs();
  const globals = globalThis as {
    jobManagerInstance?: JobManager;
    jobInputDirConfig?: unknown;
    jobRendezvousProvisioning?: unknown;
  };
  await globals.jobManagerInstance?.shutdown();
  globals.jobManagerInstance = undefined;
  globals.jobInputDirConfig = undefined;
  globals.jobRendezvousProvisioning = undefined;
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});

async function postMint(): Promise<Response> {
  const handlers = InvitationRoute.handlers as Record<
    string,
    (ctx: { request: Request; params: Record<string, string> }) => unknown
  >;
  return (await handlers.POST({
    request: new Request("http://localhost/api/jobs/invitation", {
      method: "POST",
      headers: { "content-type": "application/json", host: "localhost" },
      body: JSON.stringify(filedropInvitationRequest()),
    }),
    params: {},
  })) as Response;
}

describe("a refusal thrown while the mint composes", () => {
  test("a size-bound refusal is a 400 stating the schema's fixed message", async () => {
    composeFault.error = new NodeCountExceededError();
    const response = await postMint();
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: new NodeCountExceededError().message,
    });
  });

  test("a plain UsageError is an empty 500, its message kept off the body", async () => {
    composeFault.error = new UsageError("partner-supplied text");
    const response = await postMint();
    expect(response.status).toBe(500);
    expect(await response.text()).toBe("");
  });
});

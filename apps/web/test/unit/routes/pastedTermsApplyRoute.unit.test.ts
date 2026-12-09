import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { stringify as stringifyYaml } from "yaml";

import { partnerOriginText, snakeizeKeys } from "@alcove/core";

import { ConsoleShuttingDownError, JobManager } from "@jobs/jobManager";
import { MAX_TERMS_APPLY_BODY_BYTES } from "@jobs/routeSupport";

import { route as ApplyTermsRoute } from "../../../server/console/routes/config/apply-terms";

import {
  STUB_CLI_PATH,
  VALID_SHARED_SECRET,
  tempDataRoot,
  validLinkageTerms,
} from "../../utils/jobFixtures";

import type { PastedTermsApplyResult } from "@jobs/jobManager";

type Handler = (ctx: {
  request: Request;
  params: Record<string, string>;
}) => unknown;

const PASTED = "\n  eyJraW5kIjoidGVybXMtdXBkYXRlIn0.bWFjLXRhZw\n";

const roots: Array<string> = [];

beforeEach(() => {
  vi.stubEnv("VITE_DEPLOYMENT_PROFILE", "console");
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  const seeded = (globalThis as { jobManagerInstance?: JobManager })
    .jobManagerInstance;
  await seeded?.shutdown();
  (globalThis as { jobManagerInstance?: unknown }).jobManagerInstance =
    undefined;
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});

function seedManager(childEnv: Record<string, string> = {}): JobManager {
  const root = tempDataRoot("routes-pasted-apply");
  roots.push(root);
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(
    path.join(root, "alcove.yaml"),
    stringifyYaml(
      snakeizeKeys({
        connection: { channel: "filedrop", path: "/srv/exchange" },
        linkageTerms: validLinkageTerms(),
      }),
    ),
  );
  fs.writeFileSync(
    path.join(root, ".alcove.key"),
    JSON.stringify({ sharedSecret: VALID_SHARED_SECRET }),
    { mode: 0o600 },
  );
  vi.stubEnv("JOB_DATA_ROOT", root);
  const manager = new JobManager({
    dataRoot: root,
    binaryPath: STUB_CLI_PATH,
    childEnv,
  });
  (globalThis as { jobManagerInstance?: JobManager }).jobManagerInstance =
    manager;
  return manager;
}

async function post(body: string): Promise<Response> {
  const handler = (ApplyTermsRoute.handlers as Record<string, Handler>).POST;
  return (await handler({
    request: new Request("http://localhost/api/jobs/config/apply-terms", {
      method: "POST",
      headers: { host: "localhost", "content-type": "application/json" },
      body,
    }),
    params: {},
  })) as Response;
}

describe("POST /api/jobs/config/apply-terms", () => {
  test("passes the pasted text to the manager as it was pasted", async () => {
    const manager = seedManager();
    const apply = vi
      .spyOn(manager, "applyPastedTermsUpdate")
      .mockResolvedValue({ kind: "applied" });
    const response = await post(JSON.stringify({ update: PASTED }));
    expect(response.status).toBe(200);
    expect(await response.json()).toStrictEqual({ status: "applied" });
    expect(apply).toHaveBeenCalledWith(PASTED);
  });

  test("answers a refusal with the command's labelled reason", async () => {
    seedManager({
      STUB_APPLY_EXIT_CODE: "64",
      STUB_APPLY_STDERR:
        "[ERROR] [apply] the terms update was refused by the MAC check: it " +
        "names this partnership, but its content was changed after your " +
        "partner made it. Nothing was changed. Ask your partner to send it " +
        "again.\n",
    }).openMountedConfiguration();
    const response = await post(JSON.stringify({ update: PASTED }));
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.status).toBe("refused");
    expect(body.cliMessage).toMatch(/refused by the MAC check/);
    expect(body.cliMessage).toMatch(/Ask your partner to send it again/);
  });

  test.each([
    ["not JSON", "update"],
    ["no update", JSON.stringify({})],
    ["an update that is not a string", JSON.stringify({ update: 1 })],
    ["another field", JSON.stringify({ update: PASTED, force: true })],
    ["an array", JSON.stringify([PASTED])],
  ])("refuses a body that is %s, running nothing", async (_name, body) => {
    const apply = vi.spyOn(seedManager(), "applyPastedTermsUpdate");
    expect((await post(body)).status).toBe(400);
    expect(apply).not.toHaveBeenCalled();
  });

  test("refuses a body over its cap, running nothing", async () => {
    const apply = vi.spyOn(seedManager(), "applyPastedTermsUpdate");
    const update = "A".repeat(MAX_TERMS_APPLY_BODY_BYTES);
    expect((await post(JSON.stringify({ update }))).status).toBe(413);
    expect(apply).not.toHaveBeenCalled();
  });

  test.each<[PastedTermsApplyResult, number, unknown]>([
    [{ kind: "busy" }, 409, null],
    [{ kind: "exchange-running" }, 409, { reason: "exchange-running" }],
    [
      { kind: "configuration-changed" },
      200,
      { status: "configuration-changed" },
    ],
    [{ kind: "timeout" }, 200, { status: "timeout" }],
    [{ kind: "failed" }, 200, { status: "error" }],
    [
      { kind: "refused", stderrTail: partnerOriginText("refused here") },
      200,
      {
        status: "refused",
        cliMessage: expect.stringContaining("refused here"),
      },
    ],
    [
      { kind: "refused", stderrTail: null },
      200,
      { status: "refused", cliMessage: null },
    ],
  ])("maps %o to %i", async (result, status, body) => {
    vi.spyOn(seedManager(), "applyPastedTermsUpdate").mockResolvedValue(result);
    const response = await post(JSON.stringify({ update: PASTED }));
    expect(response.status).toBe(status);
    const text = await response.text();
    expect(text === "" ? null : (JSON.parse(text) as unknown)).toEqual(body);
  });

  test("answers 503 once the console is shutting down", async () => {
    vi.spyOn(seedManager(), "applyPastedTermsUpdate").mockRejectedValue(
      new ConsoleShuttingDownError(),
    );
    expect((await post(JSON.stringify({ update: PASTED }))).status).toBe(503);
  });
});

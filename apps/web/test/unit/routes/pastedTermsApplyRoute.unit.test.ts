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
      .spyOn(manager, "applyTermsUpdate")
      .mockResolvedValue({ kind: "applied" });
    const response = await post(JSON.stringify({ update: PASTED }));
    expect(response.status).toBe(200);
    expect(await response.json()).toStrictEqual({ status: "applied" });
    expect(apply).toHaveBeenCalledWith({ kind: "pasted", update: PASTED });
  });

  test("passes a chosen file's name to the manager, which resolves it in the working folder", async () => {
    const manager = seedManager();
    const apply = vi
      .spyOn(manager, "applyTermsUpdate")
      .mockResolvedValue({ kind: "applied" });
    const response = await post(JSON.stringify({ updateFile: "update.txt" }));
    expect(response.status).toBe(200);
    expect(apply).toHaveBeenCalledWith({ kind: "file", name: "update.txt" });
  });

  test("applies a file chosen in the working folder through its @path there", async () => {
    const record = path.join(tempDataRoot("apply-route-record"), "apply.json");
    roots.push(path.dirname(record));
    fs.mkdirSync(path.dirname(record), { recursive: true });
    const manager = seedManager({ STUB_APPLY_RECORD_FILE: record });
    manager.openMountedConfiguration();
    const root = process.env.JOB_DATA_ROOT as string;
    fs.writeFileSync(path.join(root, "from-partner.txt"), PASTED);
    const response = await post(
      JSON.stringify({ updateFile: "from-partner.txt" }),
    );
    expect(await response.json()).toStrictEqual({ status: "applied" });
    const { argv } = JSON.parse(fs.readFileSync(record, "utf8")) as {
      argv: Array<string>;
    };
    expect(argv).toContain("--consent-to-terms");
    expect(argv.at(-1)).toBe(
      `@${path.join(fs.realpathSync(root), "from-partner.txt")}`,
    );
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
    ["a dot-prefixed file", JSON.stringify({ updateFile: ".alcove.key" })],
    ["a file up a level", JSON.stringify({ updateFile: "../update.txt" })],
  ])("refuses a body that is %s, running nothing", async (_name, body) => {
    const apply = vi.spyOn(seedManager(), "applyTermsUpdate");
    expect((await post(body)).status).toBe(400);
    expect(apply).not.toHaveBeenCalled();
  });

  test("refuses a body over its cap, running nothing", async () => {
    const apply = vi.spyOn(seedManager(), "applyTermsUpdate");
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
    [{ kind: "file-unavailable" }, 200, { status: "file-unavailable" }],
    [{ kind: "file-too-large" }, 200, { status: "file-too-large" }],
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
    vi.spyOn(seedManager(), "applyTermsUpdate").mockResolvedValue(result);
    const response = await post(JSON.stringify({ update: PASTED }));
    expect(response.status).toBe(status);
    const text = await response.text();
    expect(text === "" ? null : (JSON.parse(text) as unknown)).toEqual(body);
  });

  test("answers 503 once the console is shutting down", async () => {
    vi.spyOn(seedManager(), "applyTermsUpdate").mockRejectedValue(
      new ConsoleShuttingDownError(),
    );
    expect((await post(JSON.stringify({ update: PASTED }))).status).toBe(503);
  });
});

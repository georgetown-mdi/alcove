import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { stringify as stringifyYaml } from "yaml";

import { partnerOriginText } from "@alcove/untrusted-text/partnerOriginText";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";

import { ConsoleShuttingDownError } from "@jobs/jobErrors";
import { JobManager } from "@jobs/jobManager";
import { MAX_TERMS_APPLY_BODY_BYTES } from "@jobs/routeSupport";
import { termsPreviewDigest } from "@jobs/pastedTermsApply";

import { tempDataRoot } from "@alcove/testkit/scratchDirs";

import { route as ApplyTermsRoute } from "../../../src/server/routes/config/apply-terms";

import {
  STUB_CLI_PATH,
  VALID_SHARED_SECRET,
  validLinkageTerms,
} from "../../utils/jobFixtures";

import type { PastedTermsApplyResult } from "@jobs/jobManager";

type Handler = (ctx: {
  request: Request;
  params: Record<string, string>;
}) => unknown;

const PASTED = "\n  eyJraW5kIjoidGVybXMtdXBkYXRlIn0.bWFjLXRhZw\n";

/** The digest of the change list the stub's dry run prints by default. */
const NO_CHANGE_DIGEST = termsPreviewDigest(
  `${JSON.stringify({ version: 1, otherTerms: [], stated: ["linkage terms: no change"] })}\n`,
);

/** An apply body for the pasted text and the stub's default list. */
const APPLY_BODY = JSON.stringify({
  update: PASTED,
  previewDigest: NO_CHANGE_DIGEST,
});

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
  test("passes the pasted text and the preview's digest to the manager as sent", async () => {
    const manager = seedManager();
    const apply = vi
      .spyOn(manager, "applyTermsUpdate")
      .mockResolvedValue({ kind: "applied", stderrTail: null });
    const response = await post(APPLY_BODY);
    expect(response.status).toBe(200);
    expect(await response.json()).toStrictEqual({ status: "applied" });
    expect(apply).toHaveBeenCalledWith({
      update: PASTED,
      previewDigest: NO_CHANGE_DIGEST,
    });
  });

  test("applies where the check before the apply lists the preview's changes", async () => {
    const log = path.join(tempDataRoot("apply-route-log"), "apply.log");
    roots.push(path.dirname(log));
    fs.mkdirSync(path.dirname(log), { recursive: true });
    seedManager({ STUB_APPLY_LOG_FILE: log }).openMountedConfiguration();
    const response = await post(APPLY_BODY);
    expect(await response.json()).toStrictEqual({ status: "applied" });
    const children = fs.readFileSync(log, "utf8").trim().split("\n");
    expect(children).toHaveLength(2);
    expect(children[0]).toContain("--dry-run");
    expect(children[1]).toContain("--consent-to-terms");
  });

  test("answers preview-changed with the check's list where it differs, and runs no apply child", async () => {
    const log = path.join(tempDataRoot("apply-route-log"), "apply.log");
    roots.push(path.dirname(log));
    fs.mkdirSync(path.dirname(log), { recursive: true });
    seedManager({
      STUB_APPLY_LOG_FILE: log,
      STUB_APPLY_DRY_RUN_STATES_CONFIG: "1",
    }).openMountedConfiguration();
    const response = await post(APPLY_BODY);
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.status).toBe("preview-changed");
    expect(body.update).toBe(PASTED);
    expect(body.previewDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(body.previewDigest).not.toBe(NO_CHANGE_DIGEST);
    expect((body.changes as { stated: Array<string> }).stated).toEqual([
      expect.stringMatching(/^configuration [0-9a-f]{64}$/),
    ]);
    const children = fs.readFileSync(log, "utf8").trim().split("\n");
    expect(children).toHaveLength(1);
    expect(children[0]).toContain("--dry-run");
  });

  test("refuses a chosen file's name, even one in the working folder: Apply sends the text its preview checked", async () => {
    const record = path.join(tempDataRoot("apply-route-record"), "apply.json");
    roots.push(path.dirname(record));
    fs.mkdirSync(path.dirname(record), { recursive: true });
    const manager = seedManager({ STUB_APPLY_RECORD_FILE: record });
    manager.openMountedConfiguration();
    const root = process.env.JOB_DATA_ROOT as string;
    fs.writeFileSync(path.join(root, "from-partner.txt"), PASTED);
    const apply = vi.spyOn(manager, "applyTermsUpdate");
    const response = await post(
      JSON.stringify({ updateFile: "from-partner.txt" }),
    );
    expect(response.status).toBe(400);
    expect(apply).not.toHaveBeenCalled();
    expect(fs.existsSync(record)).toBe(false);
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
    const response = await post(APPLY_BODY);
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.status).toBe("refused");
    expect(body.cliMessage).toMatch(/refused by the MAC check/);
    expect(body.cliMessage).toMatch(/Ask your partner to send it again/);
  });

  test.each([
    ["not JSON", "update"],
    ["no update", JSON.stringify({ previewDigest: NO_CHANGE_DIGEST })],
    ["the text without a digest", JSON.stringify({ update: PASTED })],
    [
      "a digest that is not one",
      JSON.stringify({ update: PASTED, previewDigest: "A".repeat(64) }),
    ],
    [
      "an update that is not a string",
      JSON.stringify({ update: 1, previewDigest: NO_CHANGE_DIGEST }),
    ],
    [
      "another field",
      JSON.stringify({
        update: PASTED,
        previewDigest: NO_CHANGE_DIGEST,
        force: true,
      }),
    ],
    ["an array", JSON.stringify([PASTED, NO_CHANGE_DIGEST])],
    ["a file name", JSON.stringify({ updateFile: "update.txt" })],
    [
      "a file name beside the digest",
      JSON.stringify({
        updateFile: "update.txt",
        previewDigest: NO_CHANGE_DIGEST,
      }),
    ],
  ])("refuses a body that is %s, running nothing", async (_name, body) => {
    const apply = vi.spyOn(seedManager(), "applyTermsUpdate");
    expect((await post(body)).status).toBe(400);
    expect(apply).not.toHaveBeenCalled();
  });

  test("refuses a body over its cap, running nothing", async () => {
    const apply = vi.spyOn(seedManager(), "applyTermsUpdate");
    const update = "A".repeat(MAX_TERMS_APPLY_BODY_BYTES);
    expect(
      (await post(JSON.stringify({ update, previewDigest: NO_CHANGE_DIGEST })))
        .status,
    ).toBe(413);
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
    [{ kind: "applied", stderrTail: null }, 200, { status: "applied" }],
    [
      { kind: "applied", stderrTail: partnerOriginText("warned here") },
      200,
      {
        status: "applied",
        cliWarning: expect.stringContaining("warned here"),
      },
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
    [
      {
        kind: "preview-changed",
        preview: {
          delta: {
            received: { added: ["county"], removed: [] },
            sent: undefined,
            partnerDeduplicate: undefined,
            otherTerms: [],
          },
          stated: [],
        },
        previewDigest: "b".repeat(64),
        stderrTail: null,
        update: PASTED,
      },
      200,
      {
        status: "preview-changed",
        changes: {
          received: { added: ["county"], removed: [] },
          otherTerms: [],
          stated: [],
        },
        update: PASTED,
        previewDigest: "b".repeat(64),
      },
    ],
  ])("maps %o to %i", async (result, status, body) => {
    vi.spyOn(seedManager(), "applyTermsUpdate").mockResolvedValue(result);
    const response = await post(APPLY_BODY);
    expect(response.status).toBe(status);
    const text = await response.text();
    expect(text === "" ? null : (JSON.parse(text) as unknown)).toEqual(body);
  });

  test("answers 503 once the console is shutting down", async () => {
    vi.spyOn(seedManager(), "applyTermsUpdate").mockRejectedValue(
      new ConsoleShuttingDownError(),
    );
    expect((await post(APPLY_BODY)).status).toBe(503);
  });
});

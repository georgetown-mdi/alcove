import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { stringify as stringifyYaml } from "yaml";

import { partnerOriginText } from "@alcove/untrusted-text/partnerOriginText";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";
import { waitFor } from "@alcove/testkit/waitFor";

import { ConsoleShuttingDownError } from "@jobs/jobErrors";
import { JobManager } from "@jobs/jobManager";
import { MAX_TERMS_APPLY_BODY_BYTES } from "@jobs/routeSupport";
import { MAX_TERMS_UPDATE_TEXT_LENGTH } from "@alcove/console-job-api/termsUpdate";
import { termsPreviewDigest } from "@jobs/pastedTermsApply";

import { tempDataRoot } from "@alcove/testkit/scratchDirs";

import { route as ApplyTermsRoute } from "../../../src/server/routes/config/apply-terms";
import { route as PreviewTermsRoute } from "../../../src/server/routes/config/preview-terms";

import {
  STUB_CLI_PATH,
  VALID_SHARED_SECRET,
  validLinkageTerms,
} from "../../utils/jobFixtures";

import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";
import type { PastedTermsPreviewResult } from "@jobs/jobManager";

type Handler = (ctx: {
  request: Request;
  params: Record<string, string>;
}) => unknown;

const PASTED = "\n  eyJraW5kIjoidGVybXMtdXBkYXRlIn0.bWFjLXRhZw\n";

/** The digest of the change list the stub's dry run prints by default. */
const NO_CHANGE_DIGEST = termsPreviewDigest(
  `${JSON.stringify({ version: 1, otherTerms: [], stated: ["linkage terms: no change"] })}\n`,
);

/** The command line's sentences on a change, one holding its own escape. */
const SUMMARY = {
  added: [],
  removed: [],
  changed: [],
  sent: [],
  received: ['You also receive "caf\\xe9".' as Displayable],
  results: [],
  other: [],
};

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
  const root = tempDataRoot("routes-pasted-preview");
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

async function post(
  body: string,
  headers: Record<string, string> = {},
  route = PreviewTermsRoute,
): Promise<Response> {
  const handler = (route.handlers as Record<string, Handler>).POST;
  return (await handler({
    request: new Request("http://localhost/api/jobs/config/preview-terms", {
      method: "POST",
      headers: {
        host: "localhost",
        "content-type": "application/json",
        ...headers,
      },
      body,
    }),
    params: {},
  })) as Response;
}

/** Every file in the working folder and its bytes. */
function workingFolderFiles(): Array<{ name: string; bytes: Buffer }> {
  const root = process.env.JOB_DATA_ROOT as string;
  return fs.readdirSync(root).map((name) => ({
    name,
    bytes: fs.readFileSync(path.join(root, name)),
  }));
}

describe("POST /api/jobs/config/preview-terms", () => {
  test("passes the pasted text to the manager as it was pasted, with the request's signal", async () => {
    const manager = seedManager();
    const preview = vi.spyOn(manager, "previewTermsUpdate").mockResolvedValue({
      kind: "preview",
      preview: {
        delta: {
          received: { added: ["county"], removed: [] },
          sent: undefined,
          partnerDeduplicate: undefined,
          otherTerms: [],
        },
        stated: ["your partner's deduplicate: recorded as false"],
        summary: SUMMARY,
      },
      previewDigest: "a".repeat(64),
      stderrTail: null,
      update: PASTED,
    });
    const response = await post(JSON.stringify({ update: PASTED }));
    expect(response.status).toBe(200);
    expect(await response.json()).toStrictEqual({
      status: "preview",
      changes: {
        received: { added: ["county"], removed: [] },
        otherTerms: [],
        stated: ["your partner's deduplicate: recorded as false"],
        summary: SUMMARY,
      },
      update: PASTED,
      previewDigest: "a".repeat(64),
    });
    expect(preview).toHaveBeenCalledWith(
      { kind: "pasted", update: PASTED },
      expect.any(AbortSignal),
    );
  });

  test("answers what alcove terms apply --dry-run printed, writing nothing in the working folder", async () => {
    const manager = seedManager();
    manager.openMountedConfiguration();
    const before = workingFolderFiles();
    const response = await post(JSON.stringify({ update: PASTED }));
    expect(response.status).toBe(200);
    expect(await response.json()).toStrictEqual({
      status: "preview",
      changes: { otherTerms: [], stated: ["linkage terms: no change"] },
      update: PASTED,
      previewDigest: NO_CHANGE_DIGEST,
    });
    expect(workingFolderFiles()).toEqual(before);
  });

  test("answers 409 while an apply runs, starting no child", async () => {
    const log = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), "preview-route-log-")),
      "apply.log",
    );
    roots.push(path.dirname(log));
    const manager = seedManager({
      STUB_APPLY_DELAY_MS: "300",
      STUB_APPLY_LOG_FILE: log,
    });
    manager.openMountedConfiguration();
    const preview = vi.spyOn(manager, "previewTermsUpdate");
    const applying = post(
      JSON.stringify({ update: PASTED, previewDigest: NO_CHANGE_DIGEST }),
      {},
      ApplyTermsRoute,
    );
    await waitFor(() => fs.existsSync(log), {
      timeoutMs: 5000,
      message: "the apply's check did not start",
    });
    const response = await post(JSON.stringify({ update: PASTED }));
    expect(response.status).toBe(409);
    expect(await response.text()).toBe("");
    expect(preview).toHaveBeenCalledTimes(1);
    expect(await preview.mock.results[0]?.value).toEqual({ kind: "busy" });
    expect((await (await applying).json()) as unknown).toEqual({
      status: "applied",
    });
    const children = fs.readFileSync(log, "utf8").trim().split("\n");
    expect(children).toHaveLength(2);
    expect(children[1]).toContain("--consent-to-terms");
  });

  test.each([
    ["not JSON", "update"],
    ["no update", JSON.stringify({})],
    ["an update that is not a string", JSON.stringify({ update: 1 })],
    ["another field", JSON.stringify({ update: PASTED, force: true })],
    ["an array", JSON.stringify([PASTED])],
    [
      "both an update and a file",
      JSON.stringify({ update: PASTED, updateFile: "update.txt" }),
    ],
    ["a file name that is not a string", JSON.stringify({ updateFile: 1 })],
    ["a dot-prefixed file", JSON.stringify({ updateFile: ".alcove.key" })],
    ["a file up a level", JSON.stringify({ updateFile: "../update.txt" })],
    ["a file in a subfolder", JSON.stringify({ updateFile: "a/update.txt" })],
    ["an absolute path", JSON.stringify({ updateFile: "/etc/passwd" })],
  ])("refuses a body that is %s, running nothing", async (_name, body) => {
    const preview = vi.spyOn(seedManager(), "previewTermsUpdate");
    const before = workingFolderFiles();
    expect((await post(body)).status).toBe(400);
    expect(preview).not.toHaveBeenCalled();
    expect(workingFolderFiles()).toEqual(before);
  });

  test("refuses a body over the apply route's cap, running nothing", async () => {
    const preview = vi.spyOn(seedManager(), "previewTermsUpdate");
    const before = workingFolderFiles();
    const update = "A".repeat(MAX_TERMS_APPLY_BODY_BYTES);
    expect((await post(JSON.stringify({ update }))).status).toBe(413);
    expect(preview).not.toHaveBeenCalled();
    expect(workingFolderFiles()).toEqual(before);
  });

  test.each<[string, () => void, Record<string, string>, number]>([
    [
      "the job API off",
      () => vi.stubEnv("VITE_DEPLOYMENT_PROFILE", "hosted"),
      {},
      404,
    ],
    ["a host other than loopback", () => undefined, { host: "evil.test" }, 403],
    [
      "a cross-site browser request",
      () => undefined,
      { "sec-fetch-site": "cross-site" },
      403,
    ],
    [
      "an origin other than its host",
      () => undefined,
      { origin: "http://evil.test" },
      403,
    ],
  ])("refuses %s, running nothing", async (_name, arrange, headers, status) => {
    const preview = vi.spyOn(seedManager(), "previewTermsUpdate");
    arrange();
    const before = workingFolderFiles();
    expect(
      (await post(JSON.stringify({ update: PASTED }), headers)).status,
    ).toBe(status);
    expect(preview).not.toHaveBeenCalled();
    expect(workingFolderFiles()).toEqual(before);
  });

  test.each<[PastedTermsPreviewResult, number, unknown]>([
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
      { kind: "refused", stderrTail: partnerOriginText("refused \u001b here") },
      200,
      {
        status: "refused",
        cliMessage: expect.toSatisfy(
          (message: string) =>
            /refused .*here/.test(message) && !message.includes("\u001b"),
        ),
      },
    ],
    [
      { kind: "refused", stderrTail: null },
      200,
      { status: "refused", cliMessage: null },
    ],
  ])("maps %o to %i", async (result, status, body) => {
    vi.spyOn(seedManager(), "previewTermsUpdate").mockResolvedValue(result);
    const response = await post(JSON.stringify({ update: PASTED }));
    expect(response.status).toBe(status);
    const text = await response.text();
    expect(text === "" ? null : (JSON.parse(text) as unknown)).toEqual(body);
  });

  test("previews a chosen file's text as read, and an apply of the answered text applies it after the file is rewritten", async () => {
    const record = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), "preview-route-record-")),
      "apply.json",
    );
    roots.push(path.dirname(record));
    const manager = seedManager({ STUB_APPLY_RECORD_FILE: record });
    manager.openMountedConfiguration();
    const root = process.env.JOB_DATA_ROOT as string;
    const chosen = path.join(root, "from-partner.txt");
    fs.writeFileSync(chosen, PASTED);
    const response = await post(
      JSON.stringify({ updateFile: "from-partner.txt" }),
    );
    expect(response.status).toBe(200);
    const answer = (await response.json()) as {
      status: string;
      update: string;
      previewDigest: string;
    };
    expect(answer.status).toBe("preview");
    expect(answer.update).toBe(PASTED);
    const previewed = JSON.parse(fs.readFileSync(record, "utf8")) as {
      argv: Array<string>;
      update: string;
    };
    expect(previewed.argv.at(-1)).not.toBe(`@${fs.realpathSync(chosen)}`);
    expect(previewed.update).toBe(PASTED);

    fs.writeFileSync(chosen, "eyJvdGhlciI6InRlcm1zIn0.b3RoZXItbWFj");
    const applied = await post(
      JSON.stringify({
        update: answer.update,
        previewDigest: answer.previewDigest,
      }),
      {},
      ApplyTermsRoute,
    );
    expect(await applied.json()).toStrictEqual({ status: "applied" });
    const recorded = JSON.parse(fs.readFileSync(record, "utf8")) as {
      argv: Array<string>;
      update: string;
    };
    expect(recorded.argv).toContain("--consent-to-terms");
    expect(recorded.update).toBe(PASTED);
  });

  test("answers file-too-large for a file one byte over a paste's bound, running nothing", async () => {
    const record = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), "preview-route-record-")),
      "apply.json",
    );
    roots.push(path.dirname(record));
    const manager = seedManager({ STUB_APPLY_RECORD_FILE: record });
    manager.openMountedConfiguration();
    const root = process.env.JOB_DATA_ROOT as string;
    fs.writeFileSync(
      path.join(root, "records.csv"),
      "A".repeat(MAX_TERMS_UPDATE_TEXT_LENGTH + 1),
    );
    const response = await post(JSON.stringify({ updateFile: "records.csv" }));
    expect(await response.json()).toStrictEqual({ status: "file-too-large" });
    expect(fs.existsSync(record)).toBe(false);
  });

  test("answers file-unavailable for a link out of the working folder, running nothing", async () => {
    const record = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), "preview-route-record-")),
      "apply.json",
    );
    roots.push(path.dirname(record));
    const manager = seedManager({ STUB_APPLY_RECORD_FILE: record });
    manager.openMountedConfiguration();
    const root = process.env.JOB_DATA_ROOT as string;
    fs.symlinkSync(path.dirname(record), path.join(root, "elsewhere"));
    fs.writeFileSync(path.join(path.dirname(record), "update.txt"), PASTED);
    fs.symlinkSync(
      path.join(path.dirname(record), "update.txt"),
      path.join(root, "linked.txt"),
    );
    for (const updateFile of ["linked.txt", "elsewhere"]) {
      const response = await post(JSON.stringify({ updateFile }));
      expect(response.status).toBe(200);
      expect(await response.json()).toStrictEqual({
        status: "file-unavailable",
      });
    }
    expect(fs.existsSync(record)).toBe(false);
  });

  test("answers 503 once the console is shutting down", async () => {
    vi.spyOn(seedManager(), "previewTermsUpdate").mockRejectedValue(
      new ConsoleShuttingDownError(),
    );
    expect((await post(JSON.stringify({ update: PASTED }))).status).toBe(503);
  });
});

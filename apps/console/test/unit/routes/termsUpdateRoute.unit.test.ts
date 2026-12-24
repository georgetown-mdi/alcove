import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { stringify as stringifyYaml } from "yaml";

import { partnerOriginText } from "@alcove/untrusted-text/partnerOriginText";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";

import { ConsoleShuttingDownError } from "@jobs/jobErrors";
import { JobManager } from "@jobs/jobManager";

import { tempDataRoot } from "@alcove/testkit/scratchDirs";

import { route as TermsUpdateRoute } from "../../../src/server/routes/config/terms-update";

import {
  STUB_CLI_PATH,
  STUB_TERMS_UPDATE_FILE,
  VALID_SHARED_SECRET,
  termsUpdateJsonLine,
  validLinkageTerms,
} from "../../utils/jobFixtures";

import type { TermsUpdateMakeResult } from "@jobs/jobManager";

type Handler = (ctx: {
  request: Request;
  params: Record<string, string>;
}) => unknown;

const UPDATE = "eyJraW5kIjoidGVybXMtdXBkYXRlIn0.bWFjLXRhZw";

/** A made update the command saved to no file. */
const UNWRITTEN = { written: false } as const;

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

/** Seed the global manager over a working folder holding a filedrop pair. */
function seedManager(childEnv: Record<string, string> = {}): JobManager {
  const root = tempDataRoot("routes-terms-update");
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

async function post(): Promise<Response> {
  const handler = (TermsUpdateRoute.handlers as Record<string, Handler>).POST;
  return (await handler({
    request: new Request("http://localhost/api/jobs/config/terms-update", {
      method: "POST",
      headers: { host: "localhost" },
    }),
    params: {},
  })) as Response;
}

describe("POST /api/jobs/config/terms-update", () => {
  test("answers the update alcove terms update printed and the file it saved it to", async () => {
    seedManager({
      STUB_UPDATE_STDOUT: termsUpdateJsonLine(UPDATE, STUB_TERMS_UPDATE_FILE),
    }).openMountedConfiguration();
    const response = await post();
    expect(response.status).toBe(200);
    expect(await response.json()).toStrictEqual({
      status: "made",
      update: UPDATE,
      file: { name: STUB_TERMS_UPDATE_FILE, written: true },
    });
  });

  test("answers that the command saved no file, beside its warning saying why", async () => {
    seedManager({
      STUB_UPDATE_STDOUT: termsUpdateJsonLine(UPDATE),
      STUB_UPDATE_STDERR:
        "[WARN] [update] The terms update was not saved to a file: " +
        "refusing to overwrite terms-update-20261210T090503Z.txt: it " +
        "already exists.\n",
    }).openMountedConfiguration();
    const body = (await (await post()).json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      status: "made",
      update: UPDATE,
      file: { written: false },
    });
    expect(body.cliWarning).toMatch(/not saved to a file/);
  });

  test.each([
    [
      "replaced",
      "linkage_terms.payload.send in alcove.yaml named other columns than " +
        "its metadata sends.",
      /named other columns/,
    ],
    [
      "filled",
      "linkage_terms.payload.send in alcove.yaml was not set, so it was " +
        "written with the columns your metadata discloses.",
      /was not set, so it was written/,
    ],
  ])(
    "answers the warning alcove terms update wrote where it %s payload.send",
    async (_label, warning, shown) => {
      seedManager({
        STUB_UPDATE_STDOUT: termsUpdateJsonLine(UPDATE, STUB_TERMS_UPDATE_FILE),
        STUB_UPDATE_STDERR: `[WARN] [update] ${warning}\n`,
      }).openMountedConfiguration();
      const response = await post();
      expect(response.status).toBe(200);
      const body = (await response.json()) as Record<string, unknown>;
      expect(body.status).toBe("made");
      expect(body.update).toBe(UPDATE);
      expect(body.cliWarning).toMatch(shown);
    },
  );

  test("answers a refusal with the command's labelled message", async () => {
    seedManager({
      STUB_UPDATE_EXIT_CODE: "64",
      STUB_UPDATE_STDERR: "the shared secret in .alcove.key has expired\n",
    }).openMountedConfiguration();
    const response = await post();
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.status).toBe("refused");
    expect(body.cliMessage).toMatch(/has expired/);
  });

  test("answers configuration-changed where nothing is opened", async () => {
    seedManager();
    const response = await post();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      status: "configuration-changed",
    });
  });

  test.each<[TermsUpdateMakeResult, number, unknown]>([
    [{ kind: "busy" }, 409, null],
    [{ kind: "exchange-running" }, 409, { reason: "exchange-running" }],
    [{ kind: "timeout" }, 200, { status: "timeout" }],
    [{ kind: "failed" }, 200, { status: "error" }],
    [
      { kind: "made", update: UPDATE, stderrTail: null, file: UNWRITTEN },
      200,
      { status: "made", update: UPDATE, file: UNWRITTEN },
    ],
    [
      {
        kind: "made",
        update: UPDATE,
        stderrTail: partnerOriginText("rewritten to match"),
        file: UNWRITTEN,
      },
      200,
      {
        status: "made",
        update: UPDATE,
        file: UNWRITTEN,
        cliWarning: expect.stringContaining("rewritten to match"),
      },
    ],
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
    vi.spyOn(seedManager(), "makeTermsUpdate").mockResolvedValue(result);
    const response = await post();
    expect(response.status).toBe(status);
    const text = await response.text();
    expect(text === "" ? null : (JSON.parse(text) as unknown)).toEqual(body);
  });

  test("answers 503 once the console is shutting down", async () => {
    vi.spyOn(seedManager(), "makeTermsUpdate").mockRejectedValue(
      new ConsoleShuttingDownError(),
    );
    expect((await post()).status).toBe(503);
  });
});

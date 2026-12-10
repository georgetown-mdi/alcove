import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { stringify as stringifyYaml } from "yaml";

import { partnerOriginText, snakeizeKeys } from "@alcove/core";

import { ConsoleShuttingDownError, JobManager } from "@jobs/jobManager";

import { route as TermsUpdateRoute } from "../../../server/console/routes/config/terms-update";

import {
  STUB_CLI_PATH,
  VALID_SHARED_SECRET,
  tempDataRoot,
  validLinkageTerms,
} from "../../utils/jobFixtures";

import type { TermsUpdateMakeResult } from "@jobs/jobManager";

type Handler = (ctx: {
  request: Request;
  params: Record<string, string>;
}) => unknown;

const UPDATE = "eyJraW5kIjoidGVybXMtdXBkYXRlIn0.bWFjLXRhZw";

/** A made update's file the manager could not write. */
const UNWRITTEN = {
  name: "terms-update-20261209T183307Z.txt",
  written: false,
  reason: "no-space",
} as const;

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
  test("answers the update alcove update printed and the file it was written to", async () => {
    seedManager({
      STUB_UPDATE_STDOUT: `${UPDATE}\n`,
    }).openMountedConfiguration();
    const response = await post();
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      file: { name: string };
    };
    expect(body).toStrictEqual({
      status: "made",
      update: UPDATE,
      file: {
        name: expect.stringMatching(/^terms-update-\d{8}T\d{6}Z\.txt$/),
        written: true,
      },
    });
    expect(
      fs.readFileSync(
        path.join(process.env.JOB_DATA_ROOT as string, body.file.name),
        "utf8",
      ),
    ).toBe(UPDATE);
  });

  test("answers why the file was not written beside the update", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-09T18:33:07Z"));
    try {
      seedManager({
        STUB_UPDATE_STDOUT: `${UPDATE}\n`,
      }).openMountedConfiguration();
      fs.mkdirSync(
        path.join(
          process.env.JOB_DATA_ROOT as string,
          "terms-update-20261209T183307Z.txt",
        ),
      );
      expect(await (await post()).json()).toStrictEqual({
        status: "made",
        update: UPDATE,
        file: {
          name: "terms-update-20261209T183307Z.txt",
          written: false,
          reason: "exists",
        },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  test("answers the warning alcove update wrote beside the update it printed", async () => {
    seedManager({
      STUB_UPDATE_STDOUT: `${UPDATE}\n`,
      STUB_UPDATE_STDERR:
        "[WARN] [update] linkage_terms.payload.send in alcove.yaml named " +
        "other columns than its metadata sends.\n",
    }).openMountedConfiguration();
    const response = await post();
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.status).toBe("made");
    expect(body.update).toBe(UPDATE);
    expect(body.cliWarning).toMatch(/named other columns/);
  });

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

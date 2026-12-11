import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  MAX_INVITATION_FILE_BYTES,
  MAX_INVITATION_FILE_RESPONSE_BYTES,
} from "@jobContract/invitationFile";
import { JobManager } from "@jobs/jobManager";
import { MAX_INVITATION_FILE_BODY_BYTES } from "@jobs/routeSupport";

import { route as InvitationFileRoute } from "../../../server/console/routes/invitation/file";

import { STUB_CLI_PATH, trackScratchDirs } from "../../utils/jobFixtures";

// POST /api/jobs/invitation/file answers the text of a file the operator
// chose at the top of the working folder, unchecked, for the start page to
// take as a paste; it reads nothing outside the folder or the console's own.

type Handler = (ctx: {
  request: Request;
  params: Record<string, string>;
}) => unknown;

const { scratchDir, cleanup } = trackScratchDirs();

/** A hard-wrapped invitation, as a mail client leaves one. */
const WRAPPED = "eyJ2ZXJzaW9uIjoiMSJ9\r\n  YWJjZGVm\r\nQUJD\n";

beforeEach(() => {
  vi.stubEnv("VITE_DEPLOYMENT_PROFILE", "console");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  const seeded = (globalThis as { jobManagerInstance?: JobManager })
    .jobManagerInstance;
  await seeded?.shutdown();
  (globalThis as { jobManagerInstance?: unknown }).jobManagerInstance =
    undefined;
  cleanup();
});

/** Seed the global manager over a fresh working folder and return it. */
function seedFolder(): string {
  const root = scratchDir("routes-invitation-file");
  vi.stubEnv("JOB_DATA_ROOT", root);
  (globalThis as { jobManagerInstance?: JobManager }).jobManagerInstance =
    new JobManager({ dataRoot: root, binaryPath: STUB_CLI_PATH });
  return root;
}

async function post(body: string): Promise<Response> {
  const handler = (InvitationFileRoute.handlers as Record<string, Handler>)
    .POST;
  return (await handler({
    request: new Request("http://localhost/api/jobs/invitation/file", {
      method: "POST",
      headers: { host: "localhost", "content-type": "application/json" },
      body,
    }),
    params: {},
  })) as Response;
}

async function read(file: string): Promise<unknown> {
  const response = await post(JSON.stringify({ file }));
  expect(response.status).toBe(200);
  return response.json();
}

describe("POST /api/jobs/invitation/file", () => {
  test("is 404 when the API is disabled", async () => {
    vi.stubEnv("JOB_DATA_ROOT", "");
    expect((await post(JSON.stringify({ file: "a.txt" }))).status).toBe(404);
  });

  test("answers a hard-wrapped file's text as written", async () => {
    const root = seedFolder();
    fs.writeFileSync(path.join(root, "invitation.txt"), WRAPPED);
    expect(await read("invitation.txt")).toEqual({
      status: "read",
      contents: WRAPPED,
    });
  });

  test("a file the console may not read is unreadable", async () => {
    const root = seedFolder();
    const file = path.join(root, "invitation.txt");
    fs.writeFileSync(file, WRAPPED);
    fs.chmodSync(file, 0o000);
    let readable = true;
    try {
      fs.accessSync(file, fs.constants.R_OK);
    } catch {
      readable = false;
    }
    expect(await read("invitation.txt")).toEqual(
      readable
        ? { status: "read", contents: WRAPPED }
        : { status: "file-unreadable" },
    );
    fs.chmodSync(file, 0o600);
  });

  test("a name holding no file the console offers is unavailable", async () => {
    const root = seedFolder();
    fs.writeFileSync(path.join(root, "alcove.yaml"), "x");
    fs.mkdirSync(path.join(root, "inbox"));
    fs.writeFileSync(path.join(root, "inbox", "invitation.txt"), WRAPPED);
    const outside = path.join(scratchDir("outside"), "invitation.txt");
    fs.writeFileSync(outside, WRAPPED);
    fs.symlinkSync(outside, path.join(root, "linked-out.txt"));
    for (const name of [
      "missing.txt",
      "alcove.yaml",
      "inbox",
      "linked-out.txt",
    ])
      expect(await read(name), name).toEqual({ status: "file-unavailable" });
  });

  test("the read bound is a paste's: one byte over it is too large", async () => {
    const root = seedFolder();
    fs.writeFileSync(
      path.join(root, "at-bound.txt"),
      "A".repeat(MAX_INVITATION_FILE_BYTES),
    );
    fs.writeFileSync(
      path.join(root, "over-bound.txt"),
      "A".repeat(MAX_INVITATION_FILE_BYTES + 1),
    );
    expect(await read("at-bound.txt")).toEqual({
      status: "read",
      contents: "A".repeat(MAX_INVITATION_FILE_BYTES),
    });
    expect(await read("over-bound.txt")).toEqual({ status: "file-too-large" });
  });

  test("a file of control bytes at the bound fits the client's answer cap", async () => {
    const root = seedFolder();
    fs.writeFileSync(
      path.join(root, "control.txt"),
      "\u0001".repeat(MAX_INVITATION_FILE_BYTES),
    );
    const response = await post(JSON.stringify({ file: "control.txt" }));
    expect((await response.arrayBuffer()).byteLength).toBeLessThanOrEqual(
      MAX_INVITATION_FILE_RESPONSE_BYTES,
    );
  });

  test("refuses any body but one admissible file name", async () => {
    seedFolder();
    for (const body of [
      "not json",
      JSON.stringify({}),
      JSON.stringify({ file: 3 }),
      JSON.stringify({ file: ".alcove.key" }),
      JSON.stringify({ file: "../invitation.txt" }),
      JSON.stringify({ file: "inbox/invitation.txt" }),
      JSON.stringify({ file: "a.txt", extra: true }),
    ])
      expect((await post(body)).status, body).toBe(400);
    expect(
      (
        await post(
          JSON.stringify({ file: "a".repeat(MAX_INVITATION_FILE_BODY_BYTES) }),
        )
      ).status,
    ).toBe(413);
  });
});

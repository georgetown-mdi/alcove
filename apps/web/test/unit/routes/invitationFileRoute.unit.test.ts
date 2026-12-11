import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";

import {
  encodeInvitation,
  generateSharedSecret,
  getDefaultLinkageTerms,
} from "@alcove/core";

import {
  DEMO_SITE_LINK_REFUSAL,
  invitationFileReview,
} from "@exchange/invitationFile";
import { DEMO_SITE_ORIGIN, deepLinkFor } from "@psi/invitation";
import {
  MAX_INVITATION_FILE_BYTES,
  MAX_INVITATION_FILE_RESPONSE_BYTES,
} from "@jobContract/invitationFile";
import { JobManager } from "@jobs/jobManager";
import { MAX_INVITATION_FILE_BODY_BYTES } from "@jobs/routeSupport";

import { route as InvitationFileRoute } from "../../../server/console/routes/invitation/file";

import { STUB_CLI_PATH, trackScratchDirs } from "../../utils/jobFixtures";

// POST /api/jobs/invitation/file answers only the invitation link or token in
// a file the operator chose at the top of the working folder, for the start
// page to take as a paste; every other text of a file stays on the server, and
// it reads nothing outside the folder or the console's own.

type Handler = (ctx: {
  request: Request;
  params: Record<string, string>;
}) => unknown;

const { scratchDir, cleanup } = trackScratchDirs();

const NOT_INVITATION = { status: "not-invitation" };

/** An invitation as `alcove invite` encodes it. */
let token: string;

/** `token` hard-wrapped, as a mail client leaves one. */
let wrapped: string;

beforeAll(async () => {
  token = await encodeInvitation({
    version: "1",
    linkageTerms: getDefaultLinkageTerms("County Health Department"),
    sharedSecret: generateSharedSecret(),
    expires: new Date(Date.now() + 3_600_000).toISOString(),
    connectionEndpoint: {
      channel: "webrtc",
      host: "127.0.0.1",
      port: 3000,
      path: "/api/",
    },
  });
  const lines: Array<string> = [];
  for (let start = 0; start < token.length; start += 76)
    lines.push(token.slice(start, start + 76));
  wrapped = `${lines.join("\r\n  ")}\r\n`;
});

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

/** `bytes` encoded as an invitation is, base64url with its 4-byte SHA-256
 * checksum, whatever they hold. */
function checksummed(bytes: Buffer): string {
  const checksum = crypto
    .createHash("sha256")
    .update(bytes)
    .digest()
    .subarray(0, 4);
  return bytes.toString("base64url") + checksum.toString("base64url");
}

describe("POST /api/jobs/invitation/file", () => {
  test("is 404 when the API is disabled", async () => {
    vi.stubEnv("JOB_DATA_ROOT", "");
    expect((await post(JSON.stringify({ file: "a.txt" }))).status).toBe(404);
  });

  test("answers the invitation of a bare-token or link file", async () => {
    const root = seedFolder();
    const link = `https://example.org/accept#${token}`;
    fs.writeFileSync(path.join(root, "invitation.txt"), `${token}\n`);
    fs.writeFileSync(path.join(root, "link.txt"), `${link}\n`);
    expect(await read("invitation.txt")).toEqual({
      status: "read",
      contents: token,
    });
    expect(await read("link.txt")).toEqual({ status: "read", contents: link });
  });

  test("answers a hard-wrapped invitation joined", async () => {
    const root = seedFolder();
    fs.writeFileSync(path.join(root, "invitation.txt"), wrapped);
    fs.writeFileSync(
      path.join(root, "link.txt"),
      `https://example.org/accept#\r\n  ${wrapped}`,
    );
    expect(await read("invitation.txt")).toEqual({
      status: "read",
      contents: token,
    });
    expect(await read("link.txt")).toEqual({
      status: "read",
      contents: `https://example.org/accept#${token}`,
    });
  });

  test("answers only the link of a file holding other text around it", async () => {
    const root = seedFolder();
    const link = `https://example.org/accept#${token}`;
    fs.writeFileSync(
      path.join(root, "password-above.txt"),
      `sftp password: hunter2\ninvitation: ${link}\n`,
    );
    fs.writeFileSync(
      path.join(root, "email.txt"),
      "Subject: Our exchange\r\n\r\nHi Sam, here is the invitation " +
        `(sftp password: hunter2):\r\n\r\nhttps://example.org/accept#${wrapped}` +
        "Thanks,\r\nRobin\r\n",
    );
    expect(await read("password-above.txt")).toEqual({
      status: "read",
      contents: link,
    });
    expect(await read("email.txt")).toEqual({ status: "read", contents: link });
  });

  test("a bare token after other text answers no text", async () => {
    const root = seedFolder();
    fs.writeFileSync(
      path.join(root, "invitation.txt"),
      `sftp password: hunter2\n${token}\n`,
    );
    expect(await read("invitation.txt")).toEqual(NOT_INVITATION);
  });

  test("a demo-site link among other text still meets the start page's demo-site refusal", async () => {
    const root = seedFolder();
    fs.writeFileSync(
      path.join(root, "invitation.txt"),
      `Hi,\n\nPlease accept: ${deepLinkFor(DEMO_SITE_ORIGIN, token)}\n\nThanks\n`,
    );
    const answer = await read("invitation.txt");
    expect(answer).toEqual({
      status: "read",
      contents: deepLinkFor(DEMO_SITE_ORIGIN, token),
    });
    expect(
      invitationFileReview(
        { kind: "text", contents: (answer as { contents: string }).contents },
        true,
      ),
    ).toEqual({ kind: "refused", message: DEMO_SITE_LINK_REFUSAL });
  });

  test("an invitation the schema refuses past its checksum is still read, for the review to explain", async () => {
    const root = seedFolder();
    const newer = checksummed(Buffer.from(JSON.stringify({ version: "999" })));
    fs.writeFileSync(path.join(root, "newer.txt"), newer);
    expect(await read("newer.txt")).toEqual({
      status: "read",
      contents: newer,
    });
  });

  test("a file that is not an invitation answers no text", async () => {
    const root = seedFolder();
    const fakeKeyBody = "RkFLRS1LRVktTk9ULUEtUkVBTC1LRVktRkFLRS1LRVkt".repeat(
      8,
    );
    const files: Record<string, string> = {
      id_ed25519:
        "-----BEGIN OPENSSH PRIVATE KEY-----\n" +
        `${fakeKeyBody.slice(0, 70)}\n${fakeKeyBody.slice(70)}\n` +
        "-----END OPENSSH PRIVATE KEY-----\n",
      "empty.txt": "",
      "blank.txt": " \r\n\t\n",
      "token.txt": "abcdefghijklmnopqrstuvwxyz0123456789-_ABCDEFGH\n",
      "corrupt.txt": `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}\n`,
      "not-json.txt": checksummed(Buffer.from("not json")),
    };
    for (const [name, contents] of Object.entries(files))
      fs.writeFileSync(path.join(root, name), contents);
    for (const name of Object.keys(files))
      expect(await read(name), name).toEqual(NOT_INVITATION);
  });

  test("a file the console may not read is unreadable", async () => {
    const root = seedFolder();
    const file = path.join(root, "invitation.txt");
    fs.writeFileSync(file, wrapped);
    fs.chmodSync(file, 0o000);
    let readable = true;
    try {
      fs.accessSync(file, fs.constants.R_OK);
    } catch {
      readable = false;
    }
    expect(await read("invitation.txt")).toEqual(
      readable
        ? { status: "read", contents: token }
        : { status: "file-unreadable" },
    );
    fs.chmodSync(file, 0o600);
  });

  test("a name holding no file the console offers is unavailable", async () => {
    const root = seedFolder();
    fs.writeFileSync(path.join(root, "alcove.yaml"), "x");
    fs.mkdirSync(path.join(root, "inbox"));
    fs.writeFileSync(path.join(root, "inbox", "invitation.txt"), wrapped);
    const outside = path.join(scratchDir("outside"), "invitation.txt");
    fs.writeFileSync(outside, wrapped);
    fs.symlinkSync(outside, path.join(root, "linked-out.txt"));
    for (const name of [
      "missing.txt",
      "alcove.yaml",
      "inbox",
      "linked-out.txt",
    ])
      expect(await read(name), name).toEqual({ status: "file-unavailable" });
  });

  test("the read bound is a paste's: a file at it is read, one byte over is too large", async () => {
    const root = seedFolder();
    const atBound =
      token + " ".repeat(MAX_INVITATION_FILE_BYTES - token.length);
    fs.writeFileSync(path.join(root, "at-bound.txt"), atBound);
    fs.writeFileSync(path.join(root, "over-bound.txt"), `${atBound} `);
    fs.writeFileSync(
      path.join(root, "letters.txt"),
      "A".repeat(MAX_INVITATION_FILE_BYTES),
    );
    expect(await read("at-bound.txt")).toEqual({
      status: "read",
      contents: token,
    });
    expect(await read("over-bound.txt")).toEqual({ status: "file-too-large" });
    expect(await read("letters.txt")).toEqual(NOT_INVITATION);
  });

  test("a file of many short token-shaped words at the bound is read in one pass", async () => {
    const root = seedFolder();
    fs.writeFileSync(
      path.join(root, "words.txt"),
      "AAA\n".repeat(MAX_INVITATION_FILE_BYTES / 4),
    );
    const started = performance.now();
    expect(await read("words.txt")).toEqual(NOT_INVITATION);
    expect(performance.now() - started).toBeLessThan(5000);
  });

  test("an invitation spread with control whitespace to the bound fits the client's answer cap", async () => {
    const root = seedFolder();
    const spread = [...token].join("\u000b");
    const contents =
      spread + "\u000b".repeat(MAX_INVITATION_FILE_BYTES - spread.length);
    fs.writeFileSync(path.join(root, "control.txt"), contents);
    const response = await post(JSON.stringify({ file: "control.txt" }));
    const body = await response.arrayBuffer();
    expect(body.byteLength).toBeLessThanOrEqual(
      MAX_INVITATION_FILE_RESPONSE_BYTES,
    );
    expect(JSON.parse(Buffer.from(body).toString("utf8"))).toEqual({
      status: "read",
      contents: token,
    });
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

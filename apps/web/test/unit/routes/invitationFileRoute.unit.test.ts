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
  INVITATION_FILE_EMPTY,
  invitationFileReview,
  invitationReview,
} from "@exchange/invitationFile";
import {
  MAX_INVITATION_FILE_BYTES,
  MAX_INVITATION_FILE_RESPONSE_BYTES,
} from "@jobContract/invitationFile";
import { DEMO_SITE_ORIGIN } from "@psi/demoSiteLink";
import { JobManager } from "@jobs/jobManager";
import { MAX_INVITATION_FILE_BODY_BYTES } from "@jobs/routeSupport";
import { deepLinkFor } from "@psi/invitation";

import { route as InvitationFileRoute } from "../../../server/console/routes/invitation/file";

import { STUB_CLI_PATH, trackScratchDirs } from "../../utils/jobFixtures";

import type { InvitationFileRead } from "@psi/jobClient/invitationFileClient";
import type { JobInvitationFileResponse } from "@jobContract/invitationFile";

// POST /api/jobs/invitation/file reads a file the operator chose at the top of
// the working folder as the start page reads a paste of its text, and answers
// only the token and whether the text is a demo-site invitation link; every
// other text of a file stays on the server, and it reads nothing outside the
// folder or the console's own.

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

/** The route's answer for a file it read `answered` from, its text no
 * demo-site link. */
function readToken(answered: string): JobInvitationFileResponse {
  return { status: "read", token: answered, demoSiteLink: false };
}

/** `answer`, a `read`, as the start page's client takes it. */
function fileRead(answer: unknown): InvitationFileRead {
  const answered = answer as { token: string; demoSiteLink: boolean };
  return {
    kind: "token",
    token: answered.token,
    demoSiteLink: answered.demoSiteLink,
  };
}

/** The route's answer for `contents` written to `name` in `root`; a `read`
 * answer is checked to end on the start page as a paste of `contents` does,
 * on a build that refuses demo-site links and on one that does not. */
async function readAsPaste(
  root: string,
  name: string,
  contents: string,
): Promise<unknown> {
  fs.writeFileSync(path.join(root, name), contents);
  const answer = await read(name);
  if ((answer as { status: string }).status === "read")
    for (const refuseDemoSiteLinks of [true, false])
      expect(
        invitationFileReview(fileRead(answer), refuseDemoSiteLinks),
        name,
      ).toEqual(
        invitationReview(contents, refuseDemoSiteLinks, INVITATION_FILE_EMPTY),
      );
  return answer;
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

  test("answers the token of a bare-token or link file", async () => {
    const root = seedFolder();
    expect(await readAsPaste(root, "invitation.txt", `${token}\n`)).toEqual(
      readToken(token),
    );
    expect(
      await readAsPaste(
        root,
        "link.txt",
        `https://example.org/accept#${token}\n`,
      ),
    ).toEqual(readToken(token));
  });

  test("answers a hard-wrapped invitation's token joined", async () => {
    const root = seedFolder();
    expect(await readAsPaste(root, "invitation.txt", wrapped)).toEqual(
      readToken(token),
    );
    expect(
      await readAsPaste(
        root,
        "link.txt",
        `https://example.org/accept#\r\n  ${wrapped}`,
      ),
    ).toEqual(readToken(token));
  });

  test("answers only the token of a file with a password line above the link", async () => {
    const root = seedFolder();
    const answer = await readAsPaste(
      root,
      "password-above.txt",
      `sftp password: hunter2\ninvitation: https://example.org/accept#${token}\n`,
    );
    expect(answer).toEqual(readToken(token));
    expect(JSON.stringify(answer)).not.toMatch(
      /hunter2|example\.org|invitation:/,
    );
  });

  test("a file with an email's text after the link, past a blank line, answers only the token", async () => {
    const root = seedFolder();
    const answer = await readAsPaste(
      root,
      "email.txt",
      "Subject: Our exchange\r\n\r\nHi Sam, here is the invitation " +
        `(sftp password: hunter2):\r\n\r\nhttps://example.org/accept#${wrapped}` +
        "\r\nThanks,\r\nRobin\r\n",
    );
    expect(answer).toEqual(readToken(token));
    expect(JSON.stringify(answer)).not.toMatch(/hunter2|example\.org|Robin/);
  });

  test("a file whose text runs on from the link's last line answers a cut-off link, and no text", async () => {
    const root = seedFolder();
    expect(
      await readAsPaste(
        root,
        "email.txt",
        `Here it is:\r\nhttps://example.org/accept#${wrapped}Thanks,\r\nRobin\r\n`,
      ),
    ).toEqual({ status: "cut-off-link" });
  });

  test("a file with two different links answers that, and no text", async () => {
    const root = seedFolder();
    expect(
      await readAsPaste(
        root,
        "two.txt",
        `https://example.org/accept#${token}\n\n` +
          `https://example.org/accept#${token.slice(1)}\n`,
      ),
    ).toEqual({ status: "different-links" });
  });

  test("a bare token after other text answers no text", async () => {
    const root = seedFolder();
    expect(
      await readAsPaste(
        root,
        "invitation.txt",
        `sftp password: hunter2\n${token}\n`,
      ),
    ).toEqual(NOT_INVITATION);
  });

  test("a demo-site link file meets the start page's demo-site refusal, a line break before its '#' included", async () => {
    const root = seedFolder();
    const files = {
      "demo.txt": `${deepLinkFor(DEMO_SITE_ORIGIN, token)}\n`,
      "demo-broken-path.txt": `${DEMO_SITE_ORIGIN}/acc\nept#${token}\n`,
      "demo-break-before-hash.txt": `${DEMO_SITE_ORIGIN}/accept\n#${token}\n`,
    };
    for (const [name, contents] of Object.entries(files)) {
      const answer = await readAsPaste(root, name, contents);
      expect(answer, name).toEqual({
        status: "read",
        token,
        demoSiteLink: true,
      });
      expect(invitationFileReview(fileRead(answer), true), name).toEqual({
        kind: "refused",
        message: DEMO_SITE_LINK_REFUSAL,
      });
    }
  });

  test("a file of a long unbroken run, a space, then a link at the bound answers as a paste of it", async () => {
    const root = seedFolder();
    const suffix = ` x/accept#${token}`;
    const contents =
      "A".repeat(MAX_INVITATION_FILE_BYTES - suffix.length) + suffix;
    expect(contents).toHaveLength(MAX_INVITATION_FILE_BYTES);
    expect(await readAsPaste(root, "long-run.txt", contents)).toEqual(
      readToken(token),
    );
  });

  test("an invitation the schema refuses past its checksum is still read, for the review to explain", async () => {
    const root = seedFolder();
    const newer = checksummed(Buffer.from(JSON.stringify({ version: "999" })));
    expect(await readAsPaste(root, "newer.txt", newer)).toEqual(
      readToken(newer),
    );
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
      readable ? readToken(token) : { status: "file-unreadable" },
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
    expect(await read("at-bound.txt")).toEqual(readToken(token));
    expect(await read("over-bound.txt")).toEqual({ status: "file-too-large" });
    expect(await read("letters.txt")).toEqual(NOT_INVITATION);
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
    expect(JSON.parse(Buffer.from(body).toString("utf8"))).toEqual(
      readToken(token),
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

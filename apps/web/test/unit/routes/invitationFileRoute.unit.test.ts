import fs from "node:fs";
import os from "node:os";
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
  MAX_RAW_INVITATION_LENGTH,
  encodeInvitation,
  generateSharedSecret,
  getDefaultLinkageTerms,
  partnerOriginText,
} from "@alcove/core";

import {
  DEMO_SITE_LINK_REFUSAL,
  INVITATION_FILE_NOT_READ_TEXT,
  INVITATION_PASTE_NOT_READ_TEXT,
  invitationFileReview,
  invitationPasteReview,
  invitationRefusedByCliText,
} from "@exchange/invitationFile";
import {
  MAX_INVITATION_FILE_BODY_BYTES,
  MAX_INVITATION_PASTE_BODY_BYTES,
} from "@jobs/routeSupport";
import {
  MAX_INVITATION_FILE_BYTES,
  MAX_INVITATION_FILE_RESPONSE_BYTES,
} from "@jobContract/invitationFile";
import { DEMO_SITE_ORIGIN } from "@psi/demoSiteLink";
import { JobManager } from "@jobs/jobManager";
import { deepLinkFor } from "@psi/invitation";

import { route as InvitationFileRoute } from "../../../server/console/routes/invitation/file";
import { route as InvitationPasteRoute } from "../../../server/console/routes/invitation/paste";

import {
  REVIEWED_INVITATION,
  REVIEWED_TERMS,
} from "../../utils/reviewedInvitationFixture";
import { STUB_CLI_PATH, trackScratchDirs } from "../../utils/jobFixtures";

import type * as CapturedCliChild from "@jobs/capturedCliChild";
import type { InvitationFileRead } from "@psi/jobClient/invitationFileClient";
import type { InvitationRefusalReason } from "@alcove/cli-contract";

// The two start-page review routes hand the text -- a file chosen at the top
// of the working folder, or a paste -- to `alcove accept --review-only` as a
// server-written @path file, and answer from the line it prints and its exit
// code. The child is stubbed at the captured-child runner: each test states
// what the CLI printed and records what it was given.

type Handler = (ctx: {
  request: Request;
  params: Record<string, string>;
}) => unknown;

type RunArgs = Parameters<typeof CapturedCliChild.runCapturedCliChild>[0];
type Outcome = Awaited<ReturnType<typeof CapturedCliChild.runCapturedCliChild>>;

/** What one stubbed child was given: its argv, and the text of the @path
 * file it names as it was when the child ran. */
interface ChildCall {
  argv: Array<string>;
  cwd: string | undefined;
  invitationPath: string;
  text: string;
}

const child = vi.hoisted(() => ({
  calls: [] as Array<ChildCall>,
  outcome: undefined as Outcome | undefined,
}));

vi.mock("@jobs/capturedCliChild", async (importOriginal) => {
  const actual = await importOriginal<typeof CapturedCliChild>();
  return {
    ...actual,
    runCapturedCliChild: (args: RunArgs): Promise<Outcome> => {
      const reference = args.argv.at(-1) ?? "";
      const invitationPath = reference.slice(1);
      child.calls.push({
        argv: args.argv,
        cwd: args.cwd,
        invitationPath,
        text: fs.readFileSync(invitationPath, "utf8"),
      });
      if (child.outcome === undefined) {
        throw new Error("the test set no CLI outcome");
      }
      return Promise.resolve(child.outcome);
    },
  };
});

/** The stub prints a review of an invitation the CLI accepts, exit 0. */
function cliReviews(): void {
  child.outcome = {
    kind: "exited",
    code: 0,
    stdout: `${JSON.stringify({
      version: 1,
      status: "review",
      invitation: REVIEWED_INVITATION,
    })}\n`,
    stderrTail: null,
  } satisfies Outcome;
}

/** The stub prints a refusal for `reason`, exit 64, with `stderr`. */
function cliRefuses(
  reason: InvitationRefusalReason,
  stderr = `invalid invitation: refused as ${reason}`,
): void {
  child.outcome = {
    kind: "exited",
    code: 64,
    stdout: `${JSON.stringify({ version: 1, status: "refused", reason })}\n`,
    stderrTail: partnerOriginText(stderr),
  } satisfies Outcome;
}

function calls(): Array<ChildCall> {
  return child.calls;
}

const { scratchDir, cleanup } = trackScratchDirs();

/** An invitation as `alcove invite` encodes it. */
let token: string;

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
});

beforeEach(() => {
  vi.stubEnv("VITE_DEPLOYMENT_PROFILE", "console");
  child.calls.length = 0;
  cliReviews();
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

async function post(
  body: string,
  route = InvitationFileRoute,
  url = "http://localhost/api/jobs/invitation/file",
): Promise<Response> {
  const handler = (route.handlers as Record<string, Handler>).POST;
  return (await handler({
    request: new Request(url, {
      method: "POST",
      headers: { host: "localhost", "content-type": "application/json" },
      body,
    }),
    params: {},
  })) as Response;
}

async function postPaste(body: string): Promise<Response> {
  return post(
    body,
    InvitationPasteRoute,
    "http://localhost/api/jobs/invitation/paste",
  );
}

/** The route's `200` answer for the file `name` in `root` holding
 * `contents`. */
async function readFile(
  root: string,
  name: string,
  contents: string,
): Promise<unknown> {
  fs.writeFileSync(path.join(root, name), contents);
  const response = await post(JSON.stringify({ file: name }));
  expect(response.status).toBe(200);
  return response.json();
}

/** The paste route's `200` answer for `invitation`. */
async function readPaste(invitation: string): Promise<unknown> {
  const response = await postPaste(JSON.stringify({ invitation }));
  expect(response.status).toBe(200);
  return response.json();
}

/** `answer` as the start page's client takes it. */
function clientRead(answer: unknown): InvitationFileRead {
  const answered = answer as Record<string, unknown>;
  if (answered.status === "read")
    return {
      kind: "token",
      token: answered.token as string,
      demoSiteLink: answered.demoSiteLink as boolean,
      review: REVIEWED_TERMS,
    };
  if (answered.status === "refused")
    return {
      kind: "refused",
      reason: answered.reason as InvitationRefusalReason,
      cliMessage: answered.cliMessage as string | null,
    };
  return { kind: answered.status } as InvitationFileRead;
}

describe("POST /api/jobs/invitation/file", () => {
  test("is 404 when the API is disabled", async () => {
    vi.stubEnv("JOB_DATA_ROOT", "");
    expect((await post(JSON.stringify({ file: "a.txt" }))).status).toBe(404);
    expect(calls()).toEqual([]);
  });

  test("passes the file's text to alcove accept --review-only through a server-written file it removes", async () => {
    const root = seedFolder();
    const contents = `Hi,\n\nhttps://example.org/accept#${token}\n\nRobin\n`;
    await readFile(root, "invitation.txt", contents);
    const [call] = calls();
    expect(call.argv).toEqual([
      STUB_CLI_PATH,
      "accept",
      "--log-level=warn",
      "--review-only",
      `@${call.invitationPath}`,
    ]);
    expect(call.text).toBe(contents);
    expect(path.dirname(call.invitationPath)).toBe(call.cwd);
    expect(call.invitationPath.startsWith(os.tmpdir())).toBe(true);
    expect(call.invitationPath.startsWith(root)).toBe(false);
    expect(fs.existsSync(path.dirname(call.invitationPath))).toBe(false);
  });

  test("a valid invitation answers the token the CLI reviewed, and no other text", async () => {
    const root = seedFolder();
    const answer = await readFile(
      root,
      "email.txt",
      "Subject: Our exchange\r\n\r\nHere it is (sftp password: hunter2):" +
        `\r\n\r\nhttps://example.org/accept#${token}\r\n\r\nThanks,\r\nRobin\r\n`,
    );
    expect(answer).toEqual({
      status: "read",
      token,
      demoSiteLink: false,
      review: REVIEWED_INVITATION,
    });
    expect(JSON.stringify(answer)).not.toMatch(/hunter2|example\.org|Robin/);
    expect(invitationFileReview(clientRead(answer), true)).toEqual({
      kind: "review",
      token,
    });
  });

  test("each transcription fault is a cut-off link in a link, and a damaged code in a bare code", async () => {
    const root = seedFolder();
    for (const reason of [
      "tooShort",
      "notBase64Url",
      "checksumMismatch",
    ] as const) {
      cliRefuses(reason);
      expect(
        await readFile(
          root,
          `${reason}-link.txt`,
          `https://example.org/accept#${token}\n`,
        ),
        reason,
      ).toEqual({ status: "cut-off-link" });
      expect(
        await readFile(root, `${reason}-bare.txt`, `${token}\n`),
        reason,
      ).toEqual({ status: "damaged-code" });
    }
  });

  test("a cut-off link answers that", async () => {
    const root = seedFolder();
    cliRefuses("tooShort");
    expect(
      await readFile(root, "cut.txt", "https://example.org/accept#\n"),
    ).toEqual({ status: "cut-off-link" });
  });

  test("two different links answer that", async () => {
    const root = seedFolder();
    cliRefuses("differentLinks");
    expect(
      await readFile(
        root,
        "two.txt",
        `https://example.org/accept#${token}\n\n` +
          `https://example.org/accept#${token.slice(1)}\n`,
      ),
    ).toEqual({ status: "different-links" });
  });

  test("a file holding no invitation answers that, and no text", async () => {
    const root = seedFolder();
    const files: Array<[string, InvitationRefusalReason, string, string]> = [
      [
        "notes.txt",
        "noLink",
        "Dear partner,\nSee you Tuesday.\n",
        "not-invitation",
      ],
      ["empty.txt", "empty", "\n", "not-invitation"],
      ["blank.txt", "unreadable", " \r\n\t\n", "not-invitation"],
      ["not-json.txt", "notJson", "abcdefgh\n", "unreadable-code"],
      [
        "long.txt",
        "tooLong",
        "a".repeat(MAX_INVITATION_FILE_BYTES),
        "too-long",
      ],
    ];
    for (const [name, reason, contents, status] of files) {
      cliRefuses(reason);
      expect(await readFile(root, name, contents), name).toEqual({ status });
    }
  });

  test("an invitation the CLI read and refused answers its reason and the CLI's message", async () => {
    const root = seedFolder();
    for (const reason of [
      "schema",
      "expired",
      "terms",
      "brokerLocation",
    ] as const) {
      cliRefuses(reason, `the CLI's reason for ${reason}`);
      const answer = (await readFile(root, `${reason}.txt`, `${token}\n`)) as {
        status: string;
        reason: string;
        cliMessage: string;
      };
      expect(answer.status, reason).toBe("refused");
      expect(answer.reason).toBe(reason);
      expect(answer.cliMessage).toContain(`the CLI's reason for ${reason}`);
      expect(JSON.stringify(answer)).not.toContain(token);
      expect(invitationFileReview(clientRead(answer), false)).toEqual({
        kind: "refused",
        message: invitationRefusedByCliText(answer.cliMessage),
      });
    }
  });

  test("a demo-site link answers the flag the start page refuses it by", async () => {
    const root = seedFolder();
    const answer = await readFile(
      root,
      "demo.txt",
      `${deepLinkFor(DEMO_SITE_ORIGIN, token)}\n`,
    );
    expect(answer).toEqual({
      status: "read",
      token,
      demoSiteLink: true,
      review: REVIEWED_INVITATION,
    });
    expect(invitationFileReview(clientRead(answer), true)).toEqual({
      kind: "refused",
      message: DEMO_SITE_LINK_REFUSAL,
    });
    expect(invitationFileReview(clientRead(answer), false)).toEqual({
      kind: "review",
      token,
    });
  });

  test("a child that fails, times out, or prints a line its exit code contradicts is a 500", async () => {
    const root = seedFolder();
    fs.writeFileSync(path.join(root, "invitation.txt"), `${token}\n`);
    const review = `${JSON.stringify({ version: 1, status: "review", invitation: {} })}\n`;
    const refusal = `${JSON.stringify({ version: 1, status: "refused", reason: "schema" })}\n`;
    const outcomes: Array<Outcome> = [
      { kind: "spawnFailed" },
      { kind: "timedOut" },
      { kind: "exited", code: 64, stdout: review, stderrTail: null },
      { kind: "exited", code: 0, stdout: refusal, stderrTail: null },
      { kind: "exited", code: 64, stdout: "", stderrTail: null },
      { kind: "exited", code: 0, stdout: undefined, stderrTail: null },
      { kind: "exited", code: null, stdout: review, stderrTail: null },
      {
        kind: "exited",
        code: 0,
        stdout: `${JSON.stringify({ version: 2, status: "review", invitation: {} })}\n`,
        stderrTail: null,
      },
      {
        kind: "exited",
        code: 64,
        stdout: `${JSON.stringify({ version: 1, status: "refused", reason: "other" })}\n`,
        stderrTail: null,
      },
      {
        kind: "exited",
        code: 0,
        stdout: `${review}${review}`,
        stderrTail: null,
      },
    ];
    for (const outcome of outcomes) {
      child.outcome = outcome;
      const response = await post(JSON.stringify({ file: "invitation.txt" }));
      expect(response.status, JSON.stringify(outcome)).toBe(500);
    }
  });

  test("an invitation padded with whitespace past the bound is read as the CLI reads it", async () => {
    const root = seedFolder();
    const padding = MAX_INVITATION_FILE_BYTES - token.length;
    expect(
      await readFile(root, "trailing.txt", `${token}${" ".repeat(padding)}`),
    ).toEqual({
      status: "read",
      token,
      demoSiteLink: false,
      review: REVIEWED_INVITATION,
    });
    expect(
      await readFile(root, "leading.txt", `${"\n".repeat(padding)}${token}`),
    ).toEqual({
      status: "read",
      token,
      demoSiteLink: false,
      review: REVIEWED_INVITATION,
    });
  });

  test("a PEM private key file answers a damaged code", async () => {
    const root = seedFolder();
    cliRefuses("notBase64Url");
    const answer = await readFile(
      root,
      "id_ed25519.txt",
      "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n" +
        "-----END OPENSSH PRIVATE KEY-----\n",
    );
    expect(answer).toEqual({ status: "damaged-code" });
    expect(invitationFileReview(clientRead(answer), false)).toEqual({
      kind: "refused",
      message: INVITATION_FILE_NOT_READ_TEXT["damaged-code"],
    });
  });

  test("a review the reader finds no invitation in is a 500", async () => {
    const root = seedFolder();
    fs.writeFileSync(path.join(root, "notes.txt"), "Dear partner, hello.\n");
    expect((await post(JSON.stringify({ file: "notes.txt" }))).status).toBe(
      500,
    );
  });

  test("a file the console does not read runs no child", async () => {
    const root = seedFolder();
    fs.writeFileSync(path.join(root, "alcove.yaml"), "x");
    fs.writeFileSync(
      path.join(root, "over-bound.txt"),
      "a".repeat(MAX_INVITATION_FILE_BYTES + 1),
    );
    const outside = path.join(scratchDir("outside"), "invitation.txt");
    fs.writeFileSync(outside, token);
    fs.symlinkSync(outside, path.join(root, "linked-out.txt"));
    for (const [name, status] of [
      ["missing.txt", "file-unavailable"],
      ["alcove.yaml", "file-unavailable"],
      ["linked-out.txt", "file-unavailable"],
      ["over-bound.txt", "file-too-large"],
    ] as const) {
      const response = await post(JSON.stringify({ file: name }));
      expect(await response.json(), name).toEqual({ status });
      expect(invitationFileReview({ kind: status }, false)).toEqual({
        kind: "refused",
        message: INVITATION_FILE_NOT_READ_TEXT[status],
      });
    }
    expect(calls()).toEqual([]);
  });

  test("a file the console may not read is unreadable", async () => {
    const root = seedFolder();
    const file = path.join(root, "invitation.txt");
    fs.writeFileSync(file, token);
    fs.chmodSync(file, 0o000);
    let readable = true;
    try {
      fs.accessSync(file, fs.constants.R_OK);
    } catch {
      readable = false;
    }
    const response = await post(JSON.stringify({ file: "invitation.txt" }));
    expect(await response.json()).toEqual(
      readable
        ? {
            status: "read",
            token,
            demoSiteLink: false,
            review: REVIEWED_INVITATION,
          }
        : { status: "file-unreadable" },
    );
    fs.chmodSync(file, 0o600);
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
      token,
      demoSiteLink: false,
      review: REVIEWED_INVITATION,
    });
  });

  test("is 503 once the console is shutting down", async () => {
    const root = seedFolder();
    fs.writeFileSync(path.join(root, "invitation.txt"), token);
    await (
      globalThis as { jobManagerInstance?: JobManager }
    ).jobManagerInstance?.shutdown();
    expect(
      (await post(JSON.stringify({ file: "invitation.txt" }))).status,
    ).toBe(503);
    expect(calls()).toEqual([]);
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
      JSON.stringify({ invitation: "abc" }),
    ])
      expect((await post(body)).status, body).toBe(400);
    expect(
      (
        await post(
          JSON.stringify({ file: "a".repeat(MAX_INVITATION_FILE_BODY_BYTES) }),
        )
      ).status,
    ).toBe(413);
    expect(calls()).toEqual([]);
  });
});

describe("POST /api/jobs/invitation/paste", () => {
  test("passes the paste, as pasted, to alcove accept --review-only and answers the token", async () => {
    seedFolder();
    const pasted = `\n  https://example.org/accept#${token}  \n`;
    const answer = await readPaste(pasted);
    expect(answer).toEqual({
      status: "read",
      token,
      demoSiteLink: false,
      review: REVIEWED_INVITATION,
    });
    const [call] = calls();
    expect(call.argv).toEqual([
      STUB_CLI_PATH,
      "accept",
      "--log-level=warn",
      "--review-only",
      `@${call.invitationPath}`,
    ]);
    expect(call.text).toBe(pasted);
    expect(fs.existsSync(path.dirname(call.invitationPath))).toBe(false);
    expect(invitationPasteReview(clientRead(answer), false)).toEqual({
      kind: "review",
      token,
    });
  });

  test("a paste padded with whitespace past the bound is read as the CLI reads it", async () => {
    seedFolder();
    const padding = " ".repeat(MAX_RAW_INVITATION_LENGTH);
    expect(await readPaste(`${token}${padding}`)).toEqual({
      status: "read",
      token,
      demoSiteLink: false,
      review: REVIEWED_INVITATION,
    });
    expect(await readPaste(`${padding.replaceAll(" ", "\n")}${token}`)).toEqual(
      {
        status: "read",
        token,
        demoSiteLink: false,
        review: REVIEWED_INVITATION,
      },
    );
  });

  test("a refused paste answers as a file's text does", async () => {
    seedFolder();
    cliRefuses("checksumMismatch");
    const cut = await readPaste(`https://example.org/accept#${token}`);
    expect(cut).toEqual({ status: "cut-off-link" });
    expect(invitationPasteReview(clientRead(cut), false)).toEqual({
      kind: "refused",
      message: INVITATION_PASTE_NOT_READ_TEXT["cut-off-link"],
    });

    cliRefuses("tooShort");
    const damaged = await readPaste(token);
    expect(damaged).toEqual({ status: "damaged-code" });
    expect(invitationPasteReview(clientRead(damaged), false)).toEqual({
      kind: "refused",
      message: INVITATION_PASTE_NOT_READ_TEXT["damaged-code"],
    });

    cliRefuses("notJson");
    const unreadable = await readPaste("abcdefgh");
    expect(unreadable).toEqual({ status: "unreadable-code" });
    expect(invitationPasteReview(clientRead(unreadable), false)).toEqual({
      kind: "refused",
      message: INVITATION_PASTE_NOT_READ_TEXT["unreadable-code"],
    });

    cliRefuses("tooLong");
    const long = await readPaste("a".repeat(MAX_RAW_INVITATION_LENGTH + 1));
    expect(long).toEqual({ status: "too-long" });
    expect(invitationPasteReview(clientRead(long), false)).toEqual({
      kind: "refused",
      message: INVITATION_PASTE_NOT_READ_TEXT["too-long"],
    });

    cliRefuses("schema", "invalid invitation: made by a newer Alcove");
    const newer = (await readPaste(token)) as { cliMessage: string };
    expect(newer).toMatchObject({ status: "refused", reason: "schema" });
    expect(newer.cliMessage).toContain("made by a newer Alcove");
    expect(invitationPasteReview(clientRead(newer), false)).toEqual({
      kind: "refused",
      message: invitationRefusedByCliText(newer.cliMessage),
    });
  });

  test("refuses any body but one string invitation", async () => {
    seedFolder();
    for (const body of [
      "not json",
      JSON.stringify({}),
      JSON.stringify({ invitation: 3 }),
      JSON.stringify({ file: "invitation.txt" }),
      JSON.stringify({ invitation: token, extra: true }),
    ])
      expect((await postPaste(body)).status, body).toBe(400);
    expect(
      (
        await postPaste(
          JSON.stringify({
            invitation: "a".repeat(MAX_INVITATION_PASTE_BODY_BYTES),
          }),
        )
      ).status,
    ).toBe(413);
    expect(calls()).toEqual([]);
  });
});

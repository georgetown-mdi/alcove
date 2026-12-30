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
} from "@alcove/exchange-file/invitation";
import { DEMO_SITE_ORIGIN } from "@alcove/exchange-file/demoSiteLink";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { partnerOriginText } from "@alcove/untrusted-text/partnerOriginText";

import {
  DEMO_SITE_LINK_REFUSAL,
  INVITATION_FILE_NOT_READ_TEXT,
  INVITATION_PASTE_NOT_READ_TEXT,
  heldInvitationFragment,
  invitationFileReview,
  invitationPasteReview,
  invitationRefusedByCliText,
} from "@exchange/invitationFile";
import {
  INVITATION_REFERENCE_PATTERN,
  MAX_INVITATION_FILE_BYTES,
  MAX_INVITATION_FILE_RESPONSE_BYTES,
} from "@alcove/console-job-api/invitationFile";
import {
  MAX_INVITATION_FILE_BODY_BYTES,
  MAX_INVITATION_PASTE_BODY_BYTES,
} from "@jobs/routeSupport";
import {
  readHeldConsoleInvitation,
  reviewConsoleInvitationPaste,
} from "@psi/jobClient/invitationFileClient";
import { HeldInvitations } from "@jobs/heldInvitations";
import { INVITATION_REVIEW_OUTPUT_VERSION } from "@alcove/cli-contract";
import { JobManager } from "@jobs/jobManager";
import { consoleAcceptReview } from "@console/consoleAcceptReview";
import { deepLinkFor } from "@psi/invitation";
import { workingFolderExchangeFilePaths } from "@jobs/workingFolderExchangeFiles";

import {
  REVIEWED_INVITATION,
  REVIEWED_TERMS,
} from "@alcove/testkit/reviewedInvitation";
import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import { route as InvitationFileRoute } from "../../src/server/routes/invitation/file";
import { route as InvitationHeldRoute } from "../../src/server/routes/invitation/held";
import { route as InvitationPasteRoute } from "../../src/server/routes/invitation/paste";

import { STUB_CLI_PATH } from "../utils/jobFixtures";

import type * as CapturedCliChild from "@jobs/capturedCliChild";
import type {
  InvitationRefusalReason,
  ReviewedInvitation,
  ReviewedKeptConfiguration,
  ReviewedRefusedRuns,
} from "@alcove/cli-contract";
import type { InvitationFileRead } from "@psi/jobClient/invitationFileClient";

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
  /** Run while the child does, once it is recorded. */
  during: undefined as (() => void) | undefined,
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
      child.during?.();
      if (child.outcome === undefined) {
        throw new Error("the test set no CLI outcome");
      }
      return Promise.resolve(child.outcome);
    },
  };
});

/** `value` as the CLI writes its review line: JSON with every code unit
 * outside printable ASCII written as a `\u` escape. */
function cliLine(value: unknown): string {
  const json = JSON.stringify(value).replace(
    /[^\x20-\x7e]/g,
    (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
  return `${json}\n`;
}

/** The stub prints a review of `invitation`, read from a demo-site link
 * where `demoSiteLink` is set, of what accepting would change in a kept
 * configuration where `keptConfiguration` is given, and of why every run
 * would be refused where `refusedRuns` is, exit 0. */
function cliReviews(
  demoSiteLink = false,
  invitation: ReviewedInvitation = REVIEWED_INVITATION,
  keptConfiguration?: unknown,
  refusedRuns?: unknown,
): void {
  child.outcome = {
    kind: "exited",
    code: 0,
    stdout: cliLine({
      version: INVITATION_REVIEW_OUTPUT_VERSION,
      status: "review",
      invitation,
      demoSiteLink,
      ...(keptConfiguration !== undefined ? { keptConfiguration } : {}),
      ...(refusedRuns !== undefined ? { refusedRuns } : {}),
    }),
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
    stdout: cliLine({
      version: INVITATION_REVIEW_OUTPUT_VERSION,
      status: "refused",
      reason,
    }),
    stderrTail: partnerOriginText(stderr),
  } satisfies Outcome;
}

/** A route's answer for a text the CLI reviewed, which the console holds
 * under a new reference. */
function readAnswer(demoSiteLink = false): unknown {
  return {
    status: "read",
    invitationReference: expect.stringMatching(INVITATION_REFERENCE_PATTERN),
    demoSiteLink,
    review: REVIEWED_INVITATION,
  };
}

/** The reference a `read` answer names. */
function referenceOf(answer: unknown): string {
  return (answer as { invitationReference: string }).invitationReference;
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
  child.during = undefined;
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
function seedFolder(heldInvitations = new HeldInvitations()): string {
  const root = scratchDir("routes-invitation-file");
  vi.stubEnv("JOB_DATA_ROOT", root);
  (globalThis as { jobManagerInstance?: JobManager }).jobManagerInstance =
    new JobManager({
      dataRoot: root,
      binaryPath: STUB_CLI_PATH,
      heldInvitations,
    });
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
      kind: "held",
      invitationReference: answered.invitationReference as string,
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

  test("a valid invitation answers the reference the console holds the text under, and no text", async () => {
    const root = seedFolder();
    const answer = await readFile(
      root,
      "email.txt",
      "Subject: Our exchange\r\n\r\nHere it is (sftp password: hunter2):" +
        `\r\n\r\nhttps://example.org/accept#${token}\r\n\r\nThanks,\r\nRobin\r\n`,
    );
    expect(answer).toEqual(readAnswer());
    expect(JSON.stringify(answer)).not.toMatch(
      new RegExp(`hunter2|example\\.org|Robin|${token}`),
    );
    expect(invitationFileReview(clientRead(answer), true)).toEqual({
      kind: "review",
      fragment: heldInvitationFragment(referenceOf(answer)),
    });
    const again = await readFile(root, "email.txt", `${token}\n`);
    expect(referenceOf(again)).not.toBe(referenceOf(answer));
  });

  test("the CLI's reason alone tells a cut-off link from a damaged code", async () => {
    const root = seedFolder();
    const texts = [`https://example.org/accept#${token}\n`, `${token}\n`];
    for (const [index, text] of texts.entries()) {
      for (const reason of [
        "tooShort",
        "notBase64Url",
        "checksumMismatch",
      ] as const) {
        cliRefuses(reason);
        expect(
          await readFile(root, `${reason}-${index}.txt`, text),
          reason,
        ).toEqual({ status: "damaged-code" });
      }
      cliRefuses("cutOffLink");
      expect(await readFile(root, `cut-${index}.txt`, text)).toEqual({
        status: "cut-off-link",
      });
    }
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
      ["blank.txt", "empty", " \r\n\t\n", "not-invitation"],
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
      "unusableSetting",
      "terms",
    ] as const) {
      cliRefuses(reason, `the CLI's reason for ${reason}`);
      const answer = (await readFile(root, `${reason}.txt`, `${token}\n`)) as {
        status: string;
        reason: typeof reason;
        cliMessage: string;
      };
      expect(answer.status, reason).toBe("refused");
      expect(answer.reason).toBe(reason);
      expect(answer.cliMessage).toContain(`the CLI's reason for ${reason}`);
      expect(JSON.stringify(answer)).not.toContain(token);
      expect(invitationFileReview(clientRead(answer), false)).toEqual({
        kind: "refused",
        message: invitationRefusedByCliText(answer),
      });
    }
  });

  test("an invitation whose folder holds a zero-width character shows the CLI's refusal alone and writes nothing", async () => {
    const root = seedFolder();
    const folder = "/dr\u200bop";
    const refused = await encodeInvitation({
      version: "1",
      linkageTerms: getDefaultLinkageTerms("County Health Department"),
      sharedSecret: generateSharedSecret(),
      connectionEndpoint: {
        channel: "sftp",
        host: "sftp.example.org",
        path: folder,
      },
    });
    const message =
      "This invitation cannot be used: the shared folder holds a control, " +
      "text-direction, or zero-width character. Ask your partner for a new " +
      "invitation.";
    cliRefuses("unusableSetting", message);
    const answer = await readPaste(refused);
    expect(answer).toEqual({
      status: "refused",
      reason: "unusableSetting",
      cliMessage: expect.stringContaining(message),
    });
    expect(JSON.stringify(answer)).not.toContain(folder);
    expect(invitationPasteReview(clientRead(answer), false)).toEqual({
      kind: "refused",
      message: `The CLI refused this invitation. The CLI wrote on stderr: ${message}`,
    });
    expect(fs.readdirSync(root)).toEqual([]);
  });

  test("a demo-site link answers the flag the CLI's review states, which the start page refuses it by", async () => {
    const root = seedFolder();
    cliReviews(true);
    const answer = await readFile(
      root,
      "demo.txt",
      `${deepLinkFor(DEMO_SITE_ORIGIN, token)}\n`,
    );
    expect(answer).toEqual(readAnswer(true));
    expect(invitationFileReview(clientRead(answer), true)).toEqual({
      kind: "refused",
      message: DEMO_SITE_LINK_REFUSAL,
    });
    expect(invitationFileReview(clientRead(answer), false)).toEqual({
      kind: "review",
      fragment: heldInvitationFragment(referenceOf(answer)),
    });
  });

  test("a child that fails, times out, or prints a line its exit code contradicts is a 500", async () => {
    const root = seedFolder();
    fs.writeFileSync(path.join(root, "invitation.txt"), `${token}\n`);
    const v = INVITATION_REVIEW_OUTPUT_VERSION;
    const review = `${JSON.stringify({ version: v, status: "review", invitation: {}, demoSiteLink: false })}\n`;
    const refusal = `${JSON.stringify({ version: v, status: "refused", reason: "schema" })}\n`;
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
        stdout: `${JSON.stringify({ version: v - 1, status: "review", invitation: {}, demoSiteLink: false })}\n`,
        stderrTail: null,
      },
      {
        kind: "exited",
        code: 0,
        stdout: `${JSON.stringify({ version: v, status: "review", invitation: {} })}\n`,
        stderrTail: null,
      },
      {
        kind: "exited",
        code: 64,
        stdout: `${JSON.stringify({ version: v, status: "refused", reason: "other" })}\n`,
        stderrTail: null,
      },
      {
        kind: "exited",
        code: 64,
        stdout: `${JSON.stringify({ version: v, status: "refused", reason: "unreadable" })}\n`,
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
    ).toEqual(readAnswer());
    expect(
      await readFile(root, "leading.txt", `${"\n".repeat(padding)}${token}`),
    ).toEqual(readAnswer());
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
      readable ? readAnswer() : { status: "file-unreadable" },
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
    expect(JSON.parse(Buffer.from(body).toString("utf8"))).toEqual(
      readAnswer(),
    );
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
  test("passes the paste, as pasted, to alcove accept --review-only and answers the reference it holds the paste under", async () => {
    seedFolder();
    const pasted = `\n  https://example.org/accept#${token}  \n`;
    const answer = await readPaste(pasted);
    expect(answer).toEqual(readAnswer());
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
      fragment: heldInvitationFragment(referenceOf(answer)),
    });
  });

  test("a paste padded with whitespace past the bound is read as the CLI reads it", async () => {
    seedFolder();
    const padding = " ".repeat(MAX_RAW_INVITATION_LENGTH);
    expect(await readPaste(`${token}${padding}`)).toEqual(readAnswer());
    expect(await readPaste(`${padding.replaceAll(" ", "\n")}${token}`)).toEqual(
      readAnswer(),
    );
  });

  test("a refused paste answers as a file's text does", async () => {
    seedFolder();
    cliRefuses("cutOffLink");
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
    const newer = (await readPaste(token)) as {
      reason: "schema";
      cliMessage: string;
    };
    expect(newer).toMatchObject({ status: "refused", reason: "schema" });
    expect(newer.cliMessage).toContain("made by a newer Alcove");
    expect(invitationPasteReview(clientRead(newer), false)).toEqual({
      kind: "refused",
      message: invitationRefusedByCliText(newer),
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

/** A fetch answering each console invitation route from its handler. */
const routeFetch = (async (url: string, init?: RequestInit) => {
  const routes: Record<string, typeof InvitationFileRoute> = {
    "/api/jobs/invitation/file": InvitationFileRoute,
    "/api/jobs/invitation/paste": InvitationPasteRoute,
    "/api/jobs/invitation/held": InvitationHeldRoute,
  };
  return post(init?.body as string, routes[url], `http://localhost${url}`);
}) as typeof fetch;

async function postHeld(body: string): Promise<Response> {
  return post(
    body,
    InvitationHeldRoute,
    "http://localhost/api/jobs/invitation/held",
  );
}

describe("POST /api/jobs/invitation/held", () => {
  test("answers an invitation reviewed over no alcove.yaml as the review answered it, and runs no second review", async () => {
    const root = seedFolder();
    cliReviews(true);
    const reviewed = await readPaste(token);
    fs.writeFileSync(workingFolderExchangeFilePaths(root).configPath, "x\n");
    const response = await postHeld(
      JSON.stringify({ invitationReference: referenceOf(reviewed) }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(reviewed);
    expect(calls()).toHaveLength(1);
  });

  test("answers not-held for a reference the console holds nothing under", async () => {
    seedFolder();
    const response = await postHeld(
      JSON.stringify({
        invitationReference: "00000000-0000-4000-8000-000000000001",
      }),
    );
    expect(await response.json()).toEqual({ status: "not-held" });
    expect(
      await readHeldConsoleInvitation(
        "00000000-0000-4000-8000-000000000001",
        routeFetch,
      ),
    ).toEqual({ kind: "not-held" });
  });

  test("refuses any body but one reference of a review's form", async () => {
    seedFolder();
    for (const body of [
      "not json",
      JSON.stringify({}),
      JSON.stringify({ invitationReference: 3 }),
      JSON.stringify({ invitationReference: token.slice(0, 64) }),
      JSON.stringify({ invitation: token.slice(0, 64) }),
      JSON.stringify({
        invitationReference: "00000000-0000-4000-8000-000000000001",
        extra: true,
      }),
    ])
      expect((await postHeld(body)).status, body).toBe(400);
    expect(
      (
        await postHeld(
          JSON.stringify({
            invitationReference: "a".repeat(MAX_INVITATION_FILE_BODY_BYTES),
          }),
        )
      ).status,
    ).toBe(413);
  });
});

/** What the CLI states accepting would change in a kept configuration. */
const KEPT_CONFIGURATION: ReviewedKeptConfiguration = {
  secret: "replaced",
  secretExpires: "2099-01-01T00:00:00.000Z",
  partnerPinReplaced: { pinned: "A".repeat(43), invitation: "B".repeat(43) },
  invitationRelay: "set",
  keptSettings: [
    {
      setting: "coordinationServer",
      invitation: "peers.partner.test:443/peerjs",
      kept: "peers.own.test:443/peerjs",
    },
  ],
  allowedRelays: ["relay.own.test:3478"],
  relayAllowances: [
    { kind: "turn", url: "turn:relay.partner.test:3478", allowed: false },
  ],
  runRelays: [
    { kind: "turnProvider", namedBy: "configuration", provider: "cloudflare" },
    { kind: "websocket", namedBy: "both", url: "wss://relay.own.test/relay" },
  ],
  columnsSent: ["email"],
  signing: { mode: "certificate", identityFile: "/run/signing/id.json" },
};

/** The same over a file that does not sign, with no signing key found. */
const UNSIGNED: ReviewedKeptConfiguration = {
  secret: "stored",
  keptSettings: [],
  signing: { mode: "none" },
};

describe("a review over an alcove.yaml kept in the working folder", () => {
  test("gives the CLI the working folder's two exchange files and carries what it states to the accept page", async () => {
    const root = seedFolder();
    const { configPath, keyPath } = workingFolderExchangeFilePaths(root);
    fs.writeFileSync(configPath, "kept: true\n");
    cliReviews(false, REVIEWED_INVITATION, KEPT_CONFIGURATION);
    const reviewed = consoleAcceptReview(
      await reviewConsoleInvitationPaste(token, routeFetch),
    );
    const [call] = calls();
    expect(call.argv).toEqual([
      STUB_CLI_PATH,
      "accept",
      "--log-level=warn",
      "--review-only",
      `--config-file=${configPath}`,
      `--key-file=${keyPath}`,
      `@${call.invitationPath}`,
    ]);
    if (reviewed.kind !== "ready" || reviewed.invitation.source !== "reviewed")
      throw new Error("not opened");
    expect(reviewed.invitation.keptConfiguration).toEqual(KEPT_CONFIGURATION);
    const held = consoleAcceptReview(
      await readHeldConsoleInvitation(
        reviewed.invitation.invitationReference,
        routeFetch,
      ),
    );
    if (held.kind !== "ready" || held.invitation.source !== "reviewed")
      throw new Error("not held");
    expect(held.invitation.keptConfiguration).toEqual(KEPT_CONFIGURATION);
    expect(fs.readFileSync(configPath, "utf8")).toBe("kept: true\n");
  });

  /** A held invitation reviewed over a kept `alcove.yaml` that does not
   * sign: its reference, and the request asking for it again. */
  async function heldOverKeptFile(heldInvitations?: HeldInvitations) {
    const root = seedFolder(heldInvitations);
    fs.writeFileSync(workingFolderExchangeFilePaths(root).configPath, "x\n");
    cliReviews(false, REVIEWED_INVITATION, UNSIGNED);
    const invitationReference = referenceOf(await readPaste(`  ${token}  \n`));
    return {
      root,
      invitationReference,
      askAgain: () => postHeld(JSON.stringify({ invitationReference })),
    };
  }

  test("is made again each time the held invitation is asked for, on the held text, under the same reference", async () => {
    const { invitationReference, askAgain } = await heldOverKeptFile();
    for (const keptConfiguration of [
      UNSIGNED,
      {
        ...UNSIGNED,
        setsCertificateSigning: { identityFile: "/k.json", fingerprint: "F" },
      },
      { ...UNSIGNED, signing: { mode: "certificate" } },
    ]) {
      cliReviews(false, REVIEWED_INVITATION, keptConfiguration);
      expect(await (await askAgain()).json()).toEqual({
        status: "read",
        invitationReference,
        demoSiteLink: false,
        review: REVIEWED_INVITATION,
        keptConfiguration,
      });
    }
    const [first, ...again] = calls();
    expect(again).toHaveLength(3);
    for (const call of again) {
      expect(call.text).toBe(first.text);
      expect(call.argv.slice(0, -1)).toEqual(first.argv.slice(0, -1));
    }
  });

  test("where the alcove.yaml is gone since, answers a fresh folder's review", async () => {
    const { root, askAgain } = await heldOverKeptFile();
    fs.rmSync(workingFolderExchangeFilePaths(root).configPath);
    cliReviews();
    expect(await (await askAgain()).json()).toEqual(readAnswer());
    expect(calls()[1].argv).not.toContainEqual(
      expect.stringMatching(/^--(config|key)-file=/),
    );
  });

  test("an invitation refused since is answered as a first review refuses it, and stays held", async () => {
    const { invitationReference, askAgain } = await heldOverKeptFile();
    for (const reason of ["expired", "keptConfiguration"] as const) {
      cliRefuses(reason, `the CLI's reason for ${reason}`);
      const again = (await (await askAgain()).json()) as object;
      expect(again).toEqual(await readPaste(token));
      expect(again).toMatchObject({ status: "refused", reason });
    }
    cliReviews(false, REVIEWED_INVITATION, UNSIGNED);
    expect(await (await askAgain()).json()).toMatchObject({
      status: "read",
      invitationReference,
    });
  });

  test("a second review that does not complete is a 500, which the page can ask again after", async () => {
    const { invitationReference, askAgain } = await heldOverKeptFile();
    child.outcome = { kind: "timedOut" };
    expect((await askAgain()).status).toBe(500);
    expect(
      await readHeldConsoleInvitation(invitationReference, routeFetch),
    ).toEqual({ kind: "error" });
    cliReviews(false, REVIEWED_INVITATION, UNSIGNED);
    expect((await askAgain()).status).toBe(200);
  });

  test("answers not-held where an exchange started from it during the review", async () => {
    const heldInvitations = new HeldInvitations();
    const { invitationReference, askAgain } =
      await heldOverKeptFile(heldInvitations);
    child.during = () => heldInvitations.drop(invitationReference);
    expect(await (await askAgain()).json()).toEqual({ status: "not-held" });
  });

  test("a key file alone is no kept configuration, so the review is a fresh folder's", async () => {
    const root = seedFolder();
    fs.writeFileSync(workingFolderExchangeFilePaths(root).keyPath, "{}\n");
    const reviewed = consoleAcceptReview(
      await reviewConsoleInvitationPaste(token, routeFetch),
    );
    expect(calls()[0].argv).not.toContainEqual(
      expect.stringMatching(/^--(config|key)-file=/),
    );
    if (reviewed.kind !== "ready" || reviewed.invitation.source !== "reviewed")
      throw new Error("not opened");
    expect(reviewed.invitation.keptConfiguration).toBeUndefined();
  });

  test("a kept configuration that does not take the invitation is refused with the CLI's message", async () => {
    const root = seedFolder();
    fs.writeFileSync(workingFolderExchangeFilePaths(root).configPath, "x\n");
    cliRefuses(
      "keptConfiguration",
      "the invitation's terms differ from alcove.yaml's",
    );
    const answer = (await readPaste(token)) as { cliMessage: string };
    expect(answer).toMatchObject({
      status: "refused",
      reason: "keptConfiguration",
    });
    expect(answer.cliMessage).toContain("terms differ");
  });

  test("an account the client cannot read whole opens nothing", async () => {
    const root = seedFolder();
    fs.writeFileSync(workingFolderExchangeFilePaths(root).configPath, "x\n");
    for (const keptConfiguration of [
      { ...KEPT_CONFIGURATION, secret: "kept" },
      { ...KEPT_CONFIGURATION, relayAllowances: [{ url: "turn:x" }] },
      {
        ...KEPT_CONFIGURATION,
        runRelays: [{ kind: "turn", namedBy: "nobody", url: "turn:x" }],
      },
      { ...KEPT_CONFIGURATION, signing: undefined },
    ]) {
      cliReviews(false, REVIEWED_INVITATION, keptConfiguration);
      expect(await reviewConsoleInvitationPaste(token, routeFetch)).toEqual({
        kind: "error",
      });
    }
  });
});

describe("a review stating every run would be refused", () => {
  const REFUSED_RUNS: ReviewedRefusedRuns = {
    reasons: ["legal agreement expired on 2000-01-01"],
    settings: [
      {
        setting: "linkage_terms.output.expects_output",
        kept: "true",
        required: "false",
      },
    ],
  };

  test.each([
    { over: "a fresh folder", kept: undefined },
    { over: "a kept alcove.yaml", kept: KEPT_CONFIGURATION },
  ])("over $over reaches the accept page, held too", async ({ kept }) => {
    seedFolder();
    cliReviews(false, REVIEWED_INVITATION, kept, REFUSED_RUNS);
    const reviewed = consoleAcceptReview(
      await reviewConsoleInvitationPaste(token, routeFetch),
    );
    if (reviewed.kind !== "ready" || reviewed.invitation.source !== "reviewed")
      throw new Error("not opened");
    expect(reviewed.invitation.refusedRuns).toEqual(REFUSED_RUNS);
    const held = consoleAcceptReview(
      await readHeldConsoleInvitation(
        reviewed.invitation.invitationReference,
        routeFetch,
      ),
    );
    if (held.kind !== "ready" || held.invitation.source !== "reviewed")
      throw new Error("not held");
    expect(held.invitation.refusedRuns).toEqual(REFUSED_RUNS);
  });

  test("opens nothing where the client cannot read the account whole", async () => {
    seedFolder();
    for (const refusedRuns of [
      "expired",
      {},
      { reasons: [], settings: [] },
      { ...REFUSED_RUNS, reasons: [1] },
      { ...REFUSED_RUNS, settings: [{ setting: "x", kept: "true" }] },
    ]) {
      cliReviews(false, REVIEWED_INVITATION, undefined, refusedRuns);
      expect(await reviewConsoleInvitationPaste(token, routeFetch)).toEqual({
        kind: "error",
      });
    }
  });
});

describe("the CLI's review line, carried to the accept page", () => {
  test("keeps a field name outside ASCII and a pattern past the display cap exactly", async () => {
    seedFolder();
    const name = "Prénom \\ 名";
    const pattern = `${"Ā".repeat(990)}\\d+`;
    const terms = REVIEWED_INVITATION.linkageTerms;
    const invitation: ReviewedInvitation = {
      ...REVIEWED_INVITATION,
      linkageTerms: {
        ...terms,
        linkageFields: [{ name, type: "first_name" }],
        linkageKeys: [
          {
            name: "first name",
            elements: [
              {
                field: name,
                transform: [{ function: "filter_regex", params: { pattern } }],
              },
            ],
          },
        ],
      },
    };
    cliReviews(false, invitation);
    expect(child.outcome).toMatchObject({
      stdout: expect.stringMatching(/^[\x20-\x7e]+\n$/),
    });

    const reviewed = consoleAcceptReview(
      await reviewConsoleInvitationPaste(token, routeFetch),
    );
    if (reviewed.kind !== "ready") throw new Error("not opened");
    const reference =
      reviewed.invitation.source === "reviewed"
        ? reviewed.invitation.invitationReference
        : "";
    const held = consoleAcceptReview(
      await readHeldConsoleInvitation(reference, routeFetch),
    );
    for (const outcome of [reviewed, held]) {
      if (outcome.kind !== "ready") throw new Error("not opened");
      const { linkageFields, linkageKeys } = outcome.invitation.terms
        .linkageTerms as typeof invitation.linkageTerms;
      expect(linkageFields[0].name).toBe(name);
      expect(linkageKeys[0].elements[0].field).toBe(name);
      expect(linkageKeys[0].elements[0].transform?.[0].params).toEqual({
        pattern,
      });
    }
    expect(calls()).toHaveLength(1);
  });
});

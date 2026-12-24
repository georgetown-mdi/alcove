import { Readable } from "node:stream";

import { describe, expect, test, vi } from "vitest";

import {
  DISPLAY_TRUNCATION_MARKER,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import {
  decodeInvitation,
  encodeInvitation,
} from "@alcove/core/config/invitation";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { inferMetadata } from "@alcove/linkage-terms/metadata";

import {
  ConsoleInvitationMintError,
  acceptanceFilesLeftOf,
  mintConsoleInvitation,
} from "@psi/jobClient/consoleInvitationClient";
import {
  INVITATION_CREATION_FAILED_ALERT,
  consoleAcceptanceFilesLeftAlert,
  consoleAcceptanceRefusedAlert,
  consoleInvitationMintAlert,
  keptFilesAcceptanceNotice,
  keptFilesMintNotice,
} from "@console/consoleInvitationModel";
import {
  InvitationFileError,
  deepLinkFor,
  generateInvitation,
} from "@psi/invitation";
import { SIGNALING_SERVER_CHANGED_ALERT } from "@console/signalingServerModel";
import { consoleInvitationRequest } from "@exchange/inviterServerJob";
import { jobInvitationRequestSchema } from "@alcove/console-job-api/intentSchemas";

import type {
  ConsoleInvitationMintRequest,
  InvitationLocation,
} from "@psi/invitation";
import type { ConsoleInvitationRefusal } from "@psi/jobClient/consoleInvitationClient";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

/** A shared secret of the length a real one has. */
const VALID_SHARED_SECRET = "A".repeat(43);

const SIGNALING_SERVER = { host: "signal.example.org", path: "/api/" };

const location: InvitationLocation = {
  origin: "http://127.0.0.1:3000",
  signaling: { ...SIGNALING_SERVER, secure: true },
};

const CSV = "ssn,first_name,last_name,dob\n123456789,Alice,Smith,1990-01-02\n";

/** The token the console's alcove invite would print for `linkageTerms`,
 * expiring at `expires`, or with no expiry where it is null. */
async function cliToken(
  linkageTerms: LinkageTerms,
  expires: string | null = new Date(Date.now() + 3_600_000).toISOString(),
): Promise<string> {
  return encodeInvitation({
    version: "1",
    linkageTerms,
    sharedSecret: VALID_SHARED_SECRET,
    ...(expires !== null ? { expires } : {}),
    connectionEndpoint: { channel: "webrtc", ...SIGNALING_SERVER },
  });
}

function prepared(): ConsoleInvitationMintRequest {
  return {
    linkageTerms: getDefaultLinkageTerms(
      "County Health",
      inferMetadata(["ssn", "first_name", "last_name", "dob"], []),
    ),
    lifetimeSeconds: 7200,
  };
}

/** A fetch answering `status` with `body`, recording what it was sent. */
function answering(status: number, body?: unknown) {
  return vi.fn(
    (_input: RequestInfo | URL, _init?: RequestInit): Promise<Response> =>
      Promise.resolve(
        body === undefined
          ? new Response(null, { status })
          : new Response(JSON.stringify(body), {
              status,
              headers: { "Content-Type": "application/json" },
            }),
      ),
  );
}

async function refusalFor(
  fetchImpl: typeof fetch,
): Promise<ConsoleInvitationRefusal> {
  const error = await mintConsoleInvitation(
    consoleInvitationRequest({
      prepared: prepared(),
      inputSource: { kind: "workFile", name: "clients.csv" },
      transport: { channel: "webrtc", signalingServer: SIGNALING_SERVER },
    }),
    fetchImpl,
  ).catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(ConsoleInvitationMintError);
  return (error as ConsoleInvitationMintError).refusal;
}

describe("consoleInvitationRequest", () => {
  test("states the run's settings, the mounted input and the lifetime, and no secret", () => {
    const request = consoleInvitationRequest({
      prepared: prepared(),
      inputSource: { kind: "workFile", name: "clients.csv" },
      transport: { channel: "webrtc", signalingServer: SIGNALING_SERVER },
      options: { peerTimeoutMs: 120_000 },
    });
    expect(request).toMatchObject({
      channel: "webrtc",
      side: "inviter",
      linkageTerms: prepared().linkageTerms,
      inputFile: { name: "clients.csv" },
      signalingServer: SIGNALING_SERVER,
      options: { peerTimeoutMs: 120_000 },
      lifetimeSeconds: 7200,
    });
    expect(request).not.toHaveProperty("sharedSecret");
    expect(request).not.toHaveProperty("mode");
    expect(request).not.toHaveProperty("inputCsv");
    expect(
      jobInvitationRequestSchema.safeParse(request).error?.issues,
    ).toBeUndefined();
  });

  test("refuses inline input, which alcove invite cannot read", () => {
    expect(() =>
      consoleInvitationRequest({
        prepared: prepared(),
        inputSource: { kind: "inline", csv: CSV },
        transport: { channel: "webrtc" },
      }),
    ).toThrow(/mounted input file/);
  });

  test.each(["sftp", "filedrop"] as const)(
    "states a %s run's settings for the console to compose",
    (channel) => {
      const request = consoleInvitationRequest({
        prepared: prepared(),
        inputSource: { kind: "workFile", name: "clients.csv" },
        transport: { channel },
        options: {
          retainFiles: true,
          timestampInFilename: true,
          locklessRendezvous: true,
        },
        csvDelimiter: ";",
      });
      expect(request).toMatchObject({
        channel,
        side: "inviter",
        inputFile: { name: "clients.csv" },
        options: {
          retainFiles: true,
          timestampInFilename: true,
          locklessRendezvous: true,
        },
        csvDelimiter: ";",
        lifetimeSeconds: 7200,
      });
      expect(request).not.toHaveProperty("sharedSecret");
      expect(
        jobInvitationRequestSchema.safeParse(request).error?.issues,
      ).toBeUndefined();
    },
  );

  test("refuses an sftp body naming a server of its own: the invitation names the console's connection", () => {
    const base = consoleInvitationRequest({
      prepared: prepared(),
      inputSource: { kind: "workFile", name: "clients.csv" },
      transport: { channel: "sftp" },
    });
    expect(
      jobInvitationRequestSchema.safeParse({
        ...base,
        commandLineServer: { host: "sftp.example.org" },
      }).success,
    ).toBe(false);
  });
});

describe("mintConsoleInvitation", () => {
  test("posts the request and answers the token", async () => {
    const fetchImpl = answering(201, { token: "abc" });
    const request = consoleInvitationRequest({
      prepared: prepared(),
      inputSource: { kind: "workFile", name: "clients.csv" },
      transport: { channel: "webrtc", signalingServer: SIGNALING_SERVER },
    });
    expect(await mintConsoleInvitation(request, fetchImpl)).toEqual({
      token: "abc",
      filesKept: [],
    });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("/api/jobs/invitation");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual(request);
  });

  test("answers the files alcove invite ran over that were already in the working folder, dropping a name it does not know", async () => {
    const fetchImpl = answering(201, {
      token: "abc",
      filesKept: ["alcove.yaml", "secrets.txt"],
    });
    const request = consoleInvitationRequest({
      prepared: prepared(),
      inputSource: { kind: "workFile", name: "clients.csv" },
      transport: { channel: "webrtc", signalingServer: SIGNALING_SERVER },
    });
    expect(await mintConsoleInvitation(request, fetchImpl)).toEqual({
      token: "abc",
      filesKept: ["alcove.yaml"],
    });
  });

  test.each<[string, unknown, boolean | undefined]>([
    ["on", true, true],
    ["off", false, false],
    ["absent", undefined, undefined],
    ["not a boolean", "yes", undefined],
  ])(
    "answers the kept alcove.yaml's lockless rendezvous where the body states it: %s",
    async (_case, locklessRendezvous, expected) => {
      const fetchImpl = answering(201, {
        token: "abc",
        filesKept: ["alcove.yaml"],
        ...(locklessRendezvous !== undefined ? { locklessRendezvous } : {}),
      });
      const request = consoleInvitationRequest({
        prepared: prepared(),
        inputSource: { kind: "workFile", name: "clients.csv" },
        transport: { channel: "webrtc", signalingServer: SIGNALING_SERVER },
      });
      expect(await mintConsoleInvitation(request, fetchImpl)).toEqual({
        token: "abc",
        filesKept: ["alcove.yaml"],
        ...(expected !== undefined ? { locklessRendezvous: expected } : {}),
      });
    },
  );

  test.each<[string, number, unknown, ConsoleInvitationRefusal]>([
    [
      "the CLI's refusal, with the files it names that it knows",
      400,
      {
        reason: "invitation-refused",
        cliMessage: "the CLI last wrote on stderr: no",
        filesLeft: [".alcove.key", "secrets.txt", "alcove.yaml"],
      },
      {
        kind: "cli-refused",
        cliMessage: "the CLI last wrote on stderr: no",
        filesLeft: ["alcove.yaml", ".alcove.key"],
        filesKept: [],
      },
    ],
    [
      "the CLI's refusal with no message and no files list",
      400,
      { reason: "invitation-refused", cliMessage: null },
      { kind: "cli-refused", cliMessage: null, filesLeft: [], filesKept: [] },
    ],
    [
      "the CLI's refusal over files already in the working folder",
      400,
      {
        reason: "invitation-refused",
        cliMessage: null,
        filesLeft: [],
        filesKept: [".alcove.key", "secrets.txt"],
      },
      {
        kind: "cli-refused",
        cliMessage: null,
        filesLeft: [],
        filesKept: [".alcove.key"],
      },
    ],
    [
      "a refusal about the console's state",
      400,
      { reason: "coordination-server-changed" },
      { kind: "console-state", reason: "coordination-server-changed" },
    ],
    [
      "the unwritable folder's 500",
      500,
      { reason: "working-folder-unwritable" },
      { kind: "console-state", reason: "working-folder-unwritable" },
    ],
    ["a busy console", 409, undefined, { kind: "busy" }],
    [
      "a failure that left files",
      500,
      { filesLeft: ["alcove.yaml"] },
      { kind: "failed", filesLeft: ["alcove.yaml"] },
    ],
    ["an empty 500", 500, undefined, { kind: "failed", filesLeft: [] }],
    [
      "an unknown refusal token",
      400,
      { reason: "something-new" },
      { kind: "failed", filesLeft: [] },
    ],
    [
      "a mint answer without a token",
      201,
      { invitation: "x" },
      { kind: "failed", filesLeft: [] },
    ],
  ])("maps %s", async (_, status, body, refusal) => {
    expect(await refusalFor(answering(status, body))).toEqual(refusal);
  });

  test("maps a fetch that throws to a failure", async () => {
    expect(
      await refusalFor(() => Promise.reject(new TypeError("offline"))),
    ).toEqual({ kind: "failed", filesLeft: [] });
  });
});

describe("consoleInvitationMintAlert", () => {
  test("states the CLI's refusal, its message once as a sentence, and what to check", () => {
    expect(
      consoleInvitationMintAlert({
        kind: "cli-refused",
        cliMessage:
          "the CLI last wrote on stderr: error: the terms need an ssn column",
        filesLeft: [],
        filesKept: [],
      }),
    ).toEqual({
      title: "The invitation was not created",
      message:
        "The CLI refused to create the invitation, and nothing was left in " +
        "your working folder. The CLI last wrote on stderr: error: the terms " +
        "need an ssn column. Check the terms, the columns, and your input " +
        "file, then choose Run it again.",
    });
  });

  test("says the CLI gave no reason where it wrote nothing", () => {
    expect(
      consoleInvitationMintAlert({
        kind: "cli-refused",
        cliMessage: null,
        filesLeft: [],
        filesKept: [],
      }).message,
    ).toBe(
      "The CLI refused to create the invitation, and nothing was left in " +
        "your working folder. It gave no reason. Check the terms, the " +
        "columns, and your input file, then choose Run it again.",
    );
  });

  test("escapes the CLI's message once", () => {
    const cliMessage = "the CLI last wrote on stderr: bad \u0007 input.";
    const { message } = consoleInvitationMintAlert({
      kind: "cli-refused",
      cliMessage,
      filesLeft: [],
      filesKept: [],
    });
    expect(message).not.toContain("\u0007");
    expect(message).toContain(sanitizeForDisplay("bad \u0007 input."));
  });

  test("keeps the end of a message longer than the bound and drops its beginning", () => {
    const reason = "error: the terms need an ssn column";
    const { message } = consoleInvitationMintAlert({
      kind: "cli-refused",
      cliMessage: `the CLI last wrote on stderr: ${"info: reading input ".repeat(100)}${reason}`,
      filesLeft: [],
      filesKept: [],
    });
    expect(message).toContain(`${DISPLAY_TRUNCATION_MARKER}`);
    expect(message).toContain(`${reason}. Check the terms`);
    expect(message.split(DISPLAY_TRUNCATION_MARKER)).toHaveLength(2);
  });

  test("names the files the console could not remove after a refusal", () => {
    expect(
      consoleInvitationMintAlert({
        kind: "cli-refused",
        cliMessage: null,
        filesLeft: ["alcove.yaml", ".alcove.key"],
        filesKept: [],
      }).message,
    ).toBe(
      "The CLI refused to create the invitation. It gave no reason. The " +
        "console could not remove alcove.yaml and .alcove.key from your " +
        "working folder. Remove them, check the terms, the columns, and your " +
        "input file, then choose Run it again.",
    );
  });

  test("a refusal over a kept key file shows the CLI's message and what to do with the file", () => {
    expect(
      consoleInvitationMintAlert({
        kind: "cli-refused",
        cliMessage:
          "the CLI last wrote on stderr: refusing to overwrite existing file: /data/.alcove.key",
        filesLeft: [],
        filesKept: [".alcove.key"],
      }),
    ).toEqual({
      title: "The invitation was not created",
      message:
        "The CLI refused to create the invitation. The CLI last wrote on " +
        "stderr: refusing to overwrite existing file: /data/.alcove.key. " +
        "Your working folder already has .alcove.key, and the console left " +
        "it as it is. To start a new exchange instead, move .alcove.key out " +
        "of your working folder, then try again. Keep the .alcove.key you " +
        "move: the exchange it belongs to cannot run without it.",
    });
  });

  test("a refusal over a kept alcove.yaml alone says to follow the CLI's message and run again", () => {
    expect(
      consoleInvitationMintAlert({
        kind: "cli-refused",
        cliMessage: "this CSV has no column member_id",
        filesLeft: [],
        filesKept: ["alcove.yaml"],
      }).message,
    ).toBe(
      "The CLI refused to create the invitation. This CSV has no column " +
        "member_id. The CLI used the alcove.yaml in your working folder, " +
        "and the console left that file as it is. Follow the CLI's " +
        "message, then choose Run it again.",
    );
  });

  test("a refusal from a kept file's key store is followed by the same step", () => {
    const held =
      "secret/alcove already holds a key, so nothing was written. To start " +
      "this exchange over with a new invitation, delete the secret's " +
      "current version in Vault, then run the command again.";
    expect(
      consoleInvitationMintAlert({
        kind: "cli-refused",
        cliMessage: `the Vault secret ${held}`,
        filesLeft: [],
        filesKept: ["alcove.yaml"],
      }).message,
    ).toBe(
      `The CLI refused to create the invitation. The Vault secret ${held} ` +
        "The CLI used the alcove.yaml in your working folder, and the " +
        "console left that file as it is. Follow the CLI's message, then " +
        "choose Run it again.",
    );
  });

  test("a refusal over a kept alcove.yaml with no CLI message says what to check", () => {
    expect(
      consoleInvitationMintAlert({
        kind: "cli-refused",
        cliMessage: null,
        filesLeft: [],
        filesKept: ["alcove.yaml"],
      }).message,
    ).toBe(
      "The CLI refused to create the invitation. It gave no reason. The CLI " +
        "used the alcove.yaml in your working folder, and the console left " +
        "that file as it is. Check that file and your input file, then " +
        "choose Run it again.",
    );
  });

  test("a refusal over both kept files points to opening the configuration, and names what it wrote and could not remove", () => {
    const { message } = consoleInvitationMintAlert({
      kind: "cli-refused",
      cliMessage: null,
      filesLeft: [],
      filesKept: ["alcove.yaml", ".alcove.key"],
    });
    expect(message).toBe(
      "The CLI refused to create the invitation. It gave no reason. Your " +
        "working folder already has alcove.yaml and .alcove.key, and the " +
        "console left them as they are. To run the exchange set up there, " +
        "choose Open the configuration in my folder on the first step of a " +
        "new exchange. To start a new exchange instead, move alcove.yaml " +
        "and .alcove.key out of your working folder, then try again. Keep the " +
        ".alcove.key you move: the exchange it belongs to cannot run " +
        "without it.",
    );
    expect(message).not.toContain("nothing was left");
    expect(
      consoleInvitationMintAlert({
        kind: "cli-refused",
        cliMessage: null,
        filesLeft: ["alcove.yaml"],
        filesKept: [".alcove.key"],
      }).message,
    ).toContain(
      "The console could not remove alcove.yaml, which it wrote, from your " +
        "working folder. Remove it first. Your working folder already has " +
        ".alcove.key",
    );
  });

  test("names the one file the console could not remove after a failure", () => {
    expect(
      consoleInvitationMintAlert({
        kind: "failed",
        filesLeft: ["alcove.yaml"],
      }),
    ).toEqual({
      title: "Could not create the invitation",
      message:
        "Something went wrong while creating the invitation, and the " +
        "console could not remove alcove.yaml from your working folder. " +
        "Remove it, then choose Run it again.",
    });
  });

  test("keeps the fixed failure where nothing was left", () => {
    expect(consoleInvitationMintAlert({ kind: "failed", filesLeft: [] })).toBe(
      INVITATION_CREATION_FAILED_ALERT,
    );
  });

  test("answers a changed coordination server with its own alert", () => {
    expect(
      consoleInvitationMintAlert({
        kind: "console-state",
        reason: "coordination-server-changed",
      }),
    ).toBe(SIGNALING_SERVER_CHANGED_ALERT);
  });

  test("answers a console-owned SFTP credential with the guidance the run gives", () => {
    expect(
      consoleInvitationMintAlert({
        kind: "console-state",
        reason: "sftp-credential-console-file",
      }),
    ).toEqual({
      title: "The saved SFTP connection uses one of the console's own files",
      message:
        "No invitation was created. The saved SFTP connection names a " +
        "credential file that is one of the console's own - your signing " +
        "identity, the exchange's key file, or its configuration - and none " +
        "of them is a server credential. Choose Edit connection " +
        "on the SFTP connection, and choose the file that holds your SFTP " +
        "password or private key.",
    });
  });

  test("answers separate folders without retain mode with the run's own message", () => {
    expect(
      consoleInvitationMintAlert({
        kind: "console-state",
        reason: "rendezvous-retain-required",
      }),
    ).toEqual({
      title: "This connection needs retain mode",
      message:
        "No invitation was created. This console uses separate inbound and outbound folders, which " +
        "need retain mode: nothing is deleted after it is read, so each " +
        "folder keeps what is written into it. Choose to keep every exchange " +
        'file under "How files are handled" to run a shared-folder exchange ' +
        "here.",
    });
  });
});

describe("the console acceptance's alerts", () => {
  test("a refusal states the CLI's message and nothing after it", () => {
    expect(
      consoleAcceptanceRefusedAlert(
        "the CLI last wrote on stderr: invitation expired at 2020-01-01T00:00:00.000Z; ask your partner for a new invitation",
        [],
      ),
    ).toEqual({
      title: "The invitation was not accepted",
      message:
        "The CLI refused to accept the invitation, and nothing was left in " +
        "your working folder. The CLI last wrote on stderr: invitation " +
        "expired at 2020-01-01T00:00:00.000Z; ask your partner for a new " +
        "invitation.",
    });
  });

  test("a refusal names the CLI's message, then the files the console could not remove", () => {
    expect(
      consoleAcceptanceRefusedAlert(
        "the CLI last wrote on stderr: this CSV has no column of type ssn",
        ["alcove.yaml", ".alcove.key"],
      ).message,
    ).toBe(
      "The CLI refused to accept the invitation. The CLI last wrote on " +
        "stderr: this CSV has no column of type ssn. The console could not " +
        "remove alcove.yaml and .alcove.key from your working folder. " +
        "Remove them before you continue.",
    );
  });

  test("a refusal over a kept key file with no configuration says what to do with it", () => {
    expect(
      consoleAcceptanceRefusedAlert(
        "the CLI last wrote on stderr: refusing to overwrite existing file: /data/.alcove.key",
        [],
        [".alcove.key"],
      ),
    ).toEqual({
      title: "The invitation was not accepted",
      message:
        "The CLI refused to accept the invitation. The CLI last wrote on " +
        "stderr: refusing to overwrite existing file: /data/.alcove.key. " +
        "Your working folder already has .alcove.key, and the console left " +
        "it as it is. To start a new exchange instead, move .alcove.key out " +
        "of your working folder, then try again. Keep the .alcove.key you " +
        "move: the exchange it belongs to cannot run without it.",
    });
  });

  test("a refusal over a kept configuration points to opening it", () => {
    const { message } = consoleAcceptanceRefusedAlert(
      null,
      [],
      ["alcove.yaml"],
    );
    expect(message).toContain(
      "Your working folder already has alcove.yaml, and the console left it " +
        "as it is. To run the exchange set up there, choose Open the " +
        "configuration in my folder",
    );
    expect(message).not.toContain("nothing was left");
    expect(message).not.toContain("Keep the .alcove.key");
  });

  test("a refusal with no message says the CLI gave no reason", () => {
    expect(consoleAcceptanceRefusedAlert(null, []).message).toBe(
      "The CLI refused to accept the invitation, and nothing was left in " +
        "your working folder. It gave no reason.",
    );
  });

  test.each<[string, ReadonlyArray<"alcove.yaml" | ".alcove.key">]>([
    ["nothing was left", []],
    ["files were left", [".alcove.key"]],
  ])("a refusal escapes the CLI's message once where %s", (_, filesLeft) => {
    const { message } = consoleAcceptanceRefusedAlert(
      "the CLI last wrote on stderr: bad \u0007 input.",
      filesLeft,
    );
    expect(message).not.toContain("\u0007");
    expect(message).toContain(sanitizeForDisplay("bad \u0007 input."));
    expect(message).not.toContain("If the reason is");
  });

  test("any other failure names the files the console could not remove", () => {
    expect(consoleAcceptanceFilesLeftAlert([".alcove.key"])).toEqual({
      title: "The exchange did not start",
      message:
        "The console could not remove .alcove.key from your working folder. " +
        "Remove it, then choose Back to your columns and start the exchange " +
        "again.",
    });
  });

  test("a failure with an alert of its own keeps its title and follows the files with its message", () => {
    expect(
      consoleAcceptanceFilesLeftAlert(["alcove.yaml", ".alcove.key"], {
        title: "The coordination server changed",
        message: "The console did not start this exchange. Set it up again.",
      }),
    ).toEqual({
      title: "The coordination server changed",
      message:
        "The console could not remove alcove.yaml and .alcove.key from your " +
        "working folder. Remove them first. The console did not start this " +
        "exchange. Set it up again.",
    });
  });

  test.each<[string, unknown, ReturnType<typeof acceptanceFilesLeftOf>]>([
    [
      "the files a failure names that it knows",
      { filesLeft: [".alcove.key", "secrets.txt", "alcove.yaml"] },
      { filesLeft: ["alcove.yaml", ".alcove.key"] },
    ],
    [
      "a refusal token beside a files list",
      { reason: "coordination-server-changed", filesLeft: ["alcove.yaml"] },
      { filesLeft: ["alcove.yaml"], reason: "coordination-server-changed" },
    ],
    [
      "a refusal token with no files list",
      { reason: "working-folder-unwritable" },
      { filesLeft: [], reason: "working-folder-unwritable" },
    ],
    [
      "an unknown token, dropped",
      {
        reason: "coordination-server-changed\u0007",
        filesLeft: [".alcove.key"],
      },
      { filesLeft: [".alcove.key"] },
    ],
    ["an empty body", null, { filesLeft: [] }],
  ])("reads %s off a create's 500", (_, body, read) => {
    expect(acceptanceFilesLeftOf(body)).toEqual(read);
  });
});

describe("the line a success over files already in the working folder shows", () => {
  test("a mint over an alcove.yaml says the invitation took that file's terms", () => {
    const line =
      "This invitation was created from the alcove.yaml already in your " +
      "working folder, so it uses that file's terms and settings, not the " +
      "ones on these steps.";
    expect(keptFilesMintNotice(["alcove.yaml"])).toBe(line);
    expect(keptFilesMintNotice(["alcove.yaml", ".alcove.key"])).toBe(line);
  });

  test("an acceptance into kept files names them, and the connection only where alcove.yaml was there", () => {
    expect(keptFilesAcceptanceNotice(["alcove.yaml", ".alcove.key"])).toBe(
      "Your partner's invitation was accepted into the alcove.yaml and " +
        ".alcove.key already in your working folder, so this exchange uses " +
        "that alcove.yaml's connection and settings, not the ones on these " +
        "steps.",
    );
    expect(keptFilesAcceptanceNotice(["alcove.yaml"])).toBe(
      "Your partner's invitation was accepted into the alcove.yaml already " +
        "in your working folder, so this exchange uses that alcove.yaml's " +
        "connection and settings, not the ones on these steps.",
    );
  });

  test("a success with nothing kept shows no line", () => {
    expect(keptFilesMintNotice([])).toBeUndefined();
    expect(keptFilesAcceptanceNotice([])).toBeUndefined();
  });
});

describe("generateInvitation with the console's mint", () => {
  test("returns the token the console minted, with its secret and endpoint, after its own checks", async () => {
    let token = "";
    const mint = vi.fn(async (request: ConsoleInvitationMintRequest) => {
      token = await cliToken(request.linkageTerms);
      return { token };
    });
    const minted = await generateInvitation({
      allowedRelays: ["turns:relay.example.org:443?transport=tcp"],
      inviterName: "County Health",
      file: Readable.from(CSV),
      location,
      lifetimeSeconds: 7200,
      mint,
    });
    expect(mint).toHaveBeenCalledTimes(1);
    expect(mint.mock.calls[0][0]).toMatchObject({ lifetimeSeconds: 7200 });
    expect(minted.encoded).toBe(token);
    expect(minted.deepLink).toBe(deepLinkFor(location.origin, token));
    expect(minted.sharedSecret).toBe(VALID_SHARED_SECRET);
    expect(minted.linkageTerms).toEqual(
      (await decodeInvitation(token)).linkageTerms,
    );
    expect(minted.connectionEndpoint).toEqual({
      channel: "webrtc",
      ...SIGNALING_SERVER,
    });
    expect(minted.allowedRelays).toEqual([
      "turns:relay.example.org:443?transport=tcp",
    ]);
  });

  test("refuses a minted token with no expiry", async () => {
    await expect(
      generateInvitation({
        allowedRelays: undefined,
        inviterName: "County Health",
        file: Readable.from(CSV),
        location,
        mint: async (request) => ({
          token: await cliToken(request.linkageTerms, null),
        }),
      }),
    ).rejects.toThrow(/no expiry/);
  });

  test("does not mint over a file its own checks refuse", async () => {
    const mint = vi.fn();
    await expect(
      generateInvitation({
        allowedRelays: undefined,
        inviterName: "County Health",
        file: Readable.from(
          "first_name,last_name,dob\nAlice,Smith,1990-01-02\n",
        ),
        location,
        linkageTerms: getDefaultLinkageTerms(
          "County Health",
          inferMetadata(["ssn", "ssn4", "first_name", "last_name", "dob"], []),
        ),
        mint,
      }),
    ).rejects.toBeInstanceOf(InvitationFileError);
    expect(mint).not.toHaveBeenCalled();
  });
});

import { Readable } from "node:stream";

import { describe, expect, test, vi } from "vitest";

import {
  decodeInvitation,
  encodeInvitation,
} from "@alcove/exchange-file/invitation";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import { joinRawErrorCauseChain } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  ConsoleInvitationMintError,
  acceptanceChoicesRefusalOf,
  acceptanceRefusalOf,
  mintConsoleInvitation,
} from "@psi/jobClient/consoleInvitationClient";
import {
  INVITATION_CREATION_FAILED_ALERT,
  consoleAcceptanceChoicesRefusedAlert,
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
import { consoleInvitationRequest } from "@console/inviterServerJob";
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
        cliMessage: "the CLI wrote on stderr: no",
        filesLeft: [".alcove.key", "secrets.txt", "alcove.yaml"],
      },
      {
        kind: "cli-refused",
        cliMessage: "the CLI wrote on stderr: no",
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
      "a refusal of the alcove.yaml already in the working folder",
      400,
      { reason: "kept-configuration-refused", detail: "bad key" },
      { kind: "kept-file-refused", detail: "bad key" },
    ],
    [
      "the library's refusal of the settings",
      400,
      { error: "connection.path: too long" },
      { kind: "settings-refused", detail: "connection.path: too long" },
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
  test("the library's refusal of the settings is shown escaped, with what to do", () => {
    expect(
      consoleInvitationMintAlert({
        kind: "settings-refused",
        detail: "connection.path: too\u202e long",
      }),
    ).toEqual({
      title: "The invitation was not created",
      message:
        "Your settings could not be written into alcove.yaml: " +
        "connection.path: too\\u202e long. Change them, then choose " +
        "Create invitation again.",
    });
  });

  test("an alcove.yaml that names another signing key is to be opened again", () => {
    expect(
      consoleInvitationMintAlert({
        kind: "console-state",
        reason: "mounted-signing-identity-mismatch",
      }),
    ).toEqual({
      title: "The invitation was not created",
      message:
        "The alcove.yaml in your working folder no longer names the signing " +
        "key file this page read from it. Open alcove.yaml again on the " +
        "first step, then choose Create invitation again.",
    });
  });

  test("states the CLI's refusal, its message once as a sentence, and what to check", () => {
    expect(
      consoleInvitationMintAlert({
        kind: "cli-refused",
        cliMessage:
          "the CLI wrote on stderr: error: the terms need an ssn column",
        filesLeft: [],
        filesKept: [],
      }),
    ).toEqual({
      title: "The invitation was not created",
      message:
        "The CLI refused to create the invitation, and nothing was left in " +
        "your working folder. The CLI wrote on stderr: error: the terms " +
        "need an ssn column. Check the terms, the columns, and your input " +
        "file, then choose Create invitation again.",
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
        "columns, and your input file, then choose Create invitation again.",
    );
  });

  test("escapes the CLI's message once", () => {
    const cliMessage = "the CLI wrote on stderr: bad \u0007 input.";
    const { message } = consoleInvitationMintAlert({
      kind: "cli-refused",
      cliMessage,
      filesLeft: [],
      filesKept: [],
    });
    expect(message).not.toContain("\u0007");
    expect(message).toContain(sanitizeForDisplay("bad \u0007 input."));
  });

  test("shows a long message whole, its line breaks kept and nothing else raw", () => {
    const cliMessage = `the CLI wrote on stderr: ${"the reason ".repeat(100)}\ncaused by: a \u001b bad date`;
    const { message } = consoleInvitationMintAlert({
      kind: "cli-refused",
      cliMessage,
      filesLeft: [],
      filesKept: [],
    });
    expect(message).toContain(
      `${cliMessage.slice(1).replace("\u001b", "\\x1b")}. Check the terms`,
    );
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
        "input file, then choose Create invitation again.",
    );
  });

  test("a refusal over a kept key file shows the CLI's message and what to do with the file", () => {
    expect(
      consoleInvitationMintAlert({
        kind: "cli-refused",
        cliMessage:
          "the CLI wrote on stderr: refusing to overwrite existing file: /data/.alcove.key",
        filesLeft: [],
        filesKept: [".alcove.key"],
      }),
    ).toEqual({
      title: "The invitation was not created",
      message:
        "The CLI refused to create the invitation. The CLI wrote on " +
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
        "message, then choose Create invitation again.",
    );
  });

  test("a refusal from a kept file's key store is followed by the same step", () => {
    const held =
      "secret/alcove already holds a key, so nothing was written. To start " +
      "this exchange over with a new invitation, set key_store.path in " +
      "/data/alcove.yaml to a secret that holds no key and that your Vault " +
      "policy covers, or have this secret's current version deleted in " +
      "Vault, then run the command again.";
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
        "choose Create invitation again.",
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
        "choose Create invitation again.",
    );
  });

  test("a kept file the console cannot read gives the reason, escaped, and what to do", () => {
    expect(
      consoleInvitationMintAlert({
        kind: "kept-file-refused",
        detail: "config file alcove.yaml is not valid: bad \u202e key",
      }),
    ).toEqual({
      title: "The invitation was not created",
      message:
        "The console could not read the alcove.yaml in your working folder. " +
        "Config file alcove.yaml is not valid: bad \\u202e key. Fix " +
        "alcove.yaml, then choose Create invitation again.",
    });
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
        "choose Open configuration in my folder on the first step of a " +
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
        "Remove it, then choose Create invitation again.",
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

  test("says what to check where alcove.yaml could not be written", () => {
    expect(
      consoleInvitationMintAlert({
        kind: "console-state",
        reason: "working-folder-unwritable",
      }),
    ).toEqual({
      title: "The console could not write to your working folder",
      message:
        "The console could not write alcove.yaml into the working folder. " +
        "Check that the folder is there, that the console has permission to " +
        "write to it and to set permissions on the files in it, and that it " +
        "is not on a drive formatted as FAT or exFAT, then choose Create " +
        "invitation again.",
    });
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
        "key, the exchange's key file, or its configuration - and none " +
        "of them is a server credential. Choose Edit connection " +
        "on the SFTP connection, and choose the file that holds your SFTP " +
        "password or private key.",
    });
  });

  test("names an alcove.yaml that is gone as the cause", () => {
    const { title, message } = consoleInvitationMintAlert({
      kind: "console-state",
      reason: "opened-configuration-not-runnable",
    });
    expect(title).toBe("alcove.yaml is no longer in your working folder");
    expect(message).toContain("Put alcove.yaml back");
  });

  test("answers separate folders without retain mode with the run's own message", () => {
    expect(
      consoleInvitationMintAlert({
        kind: "console-state",
        reason: "rendezvous-retain-required",
      }),
    ).toEqual({
      title: "This connection needs its files kept",
      message:
        "No invitation was created. This console uses separate inbound and " +
        "outbound folders. Separate folders need " +
        '"Keep every exchange file" turned on, under "How files are handled".',
    });
  });
});

describe("the console acceptance's alerts", () => {
  test("a refusal states the CLI's message and nothing after it", () => {
    expect(
      consoleAcceptanceRefusedAlert(
        "the CLI wrote on stderr: invitation expired at 2020-01-01T00:00:00.000Z; ask your partner for a new invitation",
      ),
    ).toEqual({
      title: "The invitation was not accepted",
      message:
        "Alcove refused to accept the invitation. The CLI wrote on " +
        "stderr: invitation expired at 2020-01-01T00:00:00.000Z; ask your " +
        "partner for a new invitation.",
    });
  });

  test("a refusal over a kept key file with no configuration says what to do with it", () => {
    expect(
      consoleAcceptanceRefusedAlert(
        "the CLI wrote on stderr: refusing to overwrite existing file: /data/.alcove.key",
        [".alcove.key"],
      ),
    ).toEqual({
      title: "The invitation was not accepted",
      message:
        "Alcove refused to accept the invitation. The CLI wrote on " +
        "stderr: refusing to overwrite existing file: /data/.alcove.key. " +
        "Your working folder already has .alcove.key, and the console left " +
        "it as it is. To start a new exchange instead, move .alcove.key out " +
        "of your working folder, then try again. Keep the .alcove.key you " +
        "move: the exchange it belongs to cannot run without it.",
    });
  });

  test("a refusal over a kept configuration points to opening it", () => {
    const { message } = consoleAcceptanceRefusedAlert(null, ["alcove.yaml"]);
    expect(message).toContain(
      "Your working folder already has alcove.yaml, and the console left it " +
        "as it is. To run the exchange set up there, choose Open " +
        "configuration in my folder",
    );
    expect(message).not.toContain("Keep the .alcove.key");
  });

  test("a refusal with no message says the CLI gave no reason", () => {
    expect(consoleAcceptanceRefusedAlert(null).message).toBe(
      "Alcove refused to accept the invitation. It gave no reason.",
    );
  });

  test("a refusal escapes the CLI's message once", () => {
    const { message } = consoleAcceptanceRefusedAlert(
      "the CLI wrote on stderr: bad \u0007 input.",
    );
    expect(message).not.toContain("\u0007");
    expect(message).toContain(sanitizeForDisplay("bad \u0007 input."));
  });

  test("choices alcove.yaml did not take say the files stay, why, and what to do", () => {
    expect(
      consoleAcceptanceChoicesRefusedAlert(
        "connection.options.peer_timeout_ms takes a whole number of seconds",
      ),
    ).toEqual({
      title: "Your choices were not saved",
      message:
        "The invitation was accepted, and its files are in your working " +
        "folder. Your choices could not be saved into alcove.yaml: " +
        "connection.options.peer_timeout_ms takes a whole number of " +
        "seconds. Change your choices, then start the exchange again.",
    });
  });

  test("refused choices escape the reason once", () => {
    const { message } =
      consoleAcceptanceChoicesRefusedAlert("bad \u0007 name.");
    expect(message).not.toContain("\u0007");
    expect(message).toContain(sanitizeForDisplay("bad \u0007 name."));
  });

  test("refused choices escape a line break in the file's text and keep the one before a cause", () => {
    expect(
      consoleAcceptanceChoicesRefusedAlert(
        joinRawErrorCauseChain(['no setting "a\nb"', "no permission"]),
      ).message,
    ).toContain(
      'alcove.yaml: no setting "a\\x0ab"\ncaused by: no permission. ',
    );
  });

  test.each<[string, unknown, ReturnType<typeof acceptanceRefusalOf>]>([
    [
      "the message and the kept files it knows",
      {
        reason: "acceptance-refused",
        cliMessage: "expired",
        filesKept: [".alcove.key", "secrets.txt", "alcove.yaml"],
      },
      { cliMessage: "expired", filesKept: ["alcove.yaml", ".alcove.key"] },
    ],
    [
      "a refusal the CLI gave no message for",
      { reason: "acceptance-refused", cliMessage: null },
      { cliMessage: null, filesKept: [] },
    ],
    [
      "no refusal where the message is no text",
      { reason: "acceptance-refused", cliMessage: 7 },
      undefined,
    ],
    ["no refusal under another reason", { reason: "other" }, undefined],
    ["no refusal off an empty body", null, undefined],
  ])("reads %s off a create's 400", (_, body, read) => {
    expect(acceptanceRefusalOf(body)).toEqual(read);
  });

  test.each<[string, unknown, string | undefined]>([
    [
      "why the choices were not saved",
      { reason: "acceptance-choices-refused", detail: "bad value" },
      "bad value",
    ],
    [
      "nothing where the reason is no text",
      { reason: "acceptance-choices-refused", detail: 7 },
      undefined,
    ],
    [
      "nothing under another reason",
      { reason: "acceptance-refused", detail: "bad value" },
      undefined,
    ],
    ["nothing off an empty body", null, undefined],
  ])("reads %s off a create's 400", (_, body, read) => {
    expect(acceptanceChoicesRefusalOf(body)).toBe(read);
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

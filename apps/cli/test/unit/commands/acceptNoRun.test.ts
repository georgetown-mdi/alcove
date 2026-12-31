import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import v8 from "node:v8";
import { pathToFileURL } from "node:url";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Arguments } from "yargs";
import YAML from "yaml";
import { parseExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import { encodeInvitation } from "@alcove/exchange-file/invitation";
import { KeyFileSchema } from "@alcove/session/keyFile";
import {
  disclosedColumnNames,
  inferMetadata,
} from "@alcove/linkage-terms/metadata";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import {
  defaultStepsForType,
  getDefaultStandardization,
} from "@alcove/standardization/builtInStandardization";
import { columnSettingsForInput } from "@alcove/standardization/columnSettings";
import { matchedFieldColumns } from "@alcove/standardization/standardization";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import { UsageError } from "@alcove/errors/errors";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import {
  computeCertificateFingerprint,
  generateSigningIdentity,
} from "@alcove/signing/signingIdentity";
import { deriveHistoryVerifier } from "@alcove/session/rotationHistory";
import { getLogger } from "@alcove/untrusted-text/logger";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import type { ConnectionConfig } from "@alcove/connection-settings/connection";
import type {
  ConnectionEndpoint,
  InvitationToken,
} from "@alcove/exchange-file/invitation";
import {
  loadSigningIdentity,
  saveSigningIdentity,
} from "@alcove/party-files/signingIdentityFile";

vi.mock("../../../src/util/prompt", async () => {
  const actual = await vi.importActual<
    typeof import("../../../src/util/prompt")
  >("../../../src/util/prompt");
  return { ...actual, promptConfirmOrClosed: vi.fn(), promptFreeText: vi.fn() };
});

// Every client a run reaches the network through, so an acceptance that stops
// is shown to construct and call none of them: the bootstrap that runs the
// exchange, the coordination-server socket, the invitation relay's registrar
// enrollment, and the WebSocket relay dial.
vi.mock("../../../src/commands/exchange", async () => {
  const actual = await vi.importActual<
    typeof import("../../../src/commands/exchange")
  >("../../../src/commands/exchange");
  return { ...actual, runExchangeFromConfiguration: vi.fn() };
});

vi.mock("../../../src/onlineBootstrap", async () => {
  const actual = await vi.importActual<
    typeof import("../../../src/onlineBootstrap")
  >("../../../src/onlineBootstrap");
  return { ...actual, runOnlineBootstrap: vi.fn() };
});
vi.mock("../../../src/connection/webrtc/brokerClient", async () => {
  const actual = await vi.importActual<
    typeof import("../../../src/connection/webrtc/brokerClient")
  >("../../../src/connection/webrtc/brokerClient");
  return { ...actual, connectToBroker: vi.fn() };
});
vi.mock("../../../src/invitationRelayEnrollment", async () => {
  const actual = await vi.importActual<
    typeof import("../../../src/invitationRelayEnrollment")
  >("../../../src/invitationRelayEnrollment");
  return { ...actual, enrollAtInvitationRelay: vi.fn() };
});
vi.mock("../../../src/connection/webrtc/websocketRelayDial", async () => {
  const actual = await vi.importActual<
    typeof import("../../../src/connection/webrtc/websocketRelayDial")
  >("../../../src/connection/webrtc/websocketRelayDial");
  return { ...actual, webSocketRelayDialsFor: vi.fn() };
});
// Where the handler opens the event stream; the descriptor itself is the
// integration suite's (terminalErrorEvent.test.ts, noRunAcceptance.test.ts).
vi.mock("../../../src/eventStream", async () => {
  const actual = await vi.importActual<
    typeof import("../../../src/eventStream")
  >("../../../src/eventStream");
  return { ...actual, openEventStream: vi.fn() };
});
// The credential reader, spied on and left reading.
vi.mock("../../../src/util/atSignRefs", async () => {
  const actual = await vi.importActual<
    typeof import("../../../src/util/atSignRefs")
  >("../../../src/util/atSignRefs");
  return {
    ...actual,
    readConnectionCredentials: vi.fn(actual.readConnectionCredentials),
  };
});

import { buildCli } from "../../../src/cliParser";
import {
  NO_RUN_NO_EFFECT,
  handler as acceptHandler,
  validateAccept,
} from "../../../src/commands/accept";
import { runExchangeFromConfiguration } from "../../../src/commands/exchange";
import {
  assertPartnerFingerprintRecordable,
  assertRunConfigWritesUnanchored,
  persistPartnerFingerprint,
  saveConfig,
} from "../../../src/config";
import {
  loadConfig,
  openExchangeKeyStore,
} from "../../../src/config/exchangeConfig";
import { connectToBroker } from "../../../src/connection/webrtc/brokerClient";
import { webSocketRelayDialsFor } from "../../../src/connection/webrtc/websocketRelayDial";
import { enrollAtInvitationRelay } from "../../../src/invitationRelayEnrollment";
import { keyFileFromInvitation, loadKeyFile } from "../../../src/keyFile";
import { buildErrorEvent, openEventStream } from "../../../src/eventStream";
import type { EventStreamEmitter } from "../../../src/eventStream";
import { runOnlineBootstrap } from "../../../src/onlineBootstrap";
import type { CommonBootstrapOptions } from "../../../src/optionDefinitions";
import { proposedColumnsPath } from "../../../src/unsentColumns";
import { readConnectionCredentials } from "../../../src/util/atSignRefs";
import {
  exitCodeForError,
  installTerminalFailureReporter,
} from "../../../src/util/exit";
import {
  promptConfirmOrClosed,
  promptFreeText,
} from "../../../src/util/prompt";
import { captureProcessExit, runToExit } from "../../exitCapture";
import { fakeVault, type FakeVault } from "../../fakeVault";
import {
  FUTURE,
  fillerValue,
  LINKAGE_COLUMNS,
  OUTBOUND_SEND_LABEL,
  sampleTerms,
  sampleToken,
} from "../../invitationDisplayTestSupport";
import { captureStdio } from "../../loggingTestSupport";
import { pathAsShellWord } from "../../platformPaths";
import { withProposalPasted } from "../../proposedColumns";
import {
  configHomeVariables,
  expectNoSigningFolder,
} from "../../signingEnvironment";

const promptConfirmMock = vi.mocked(promptConfirmOrClosed);
const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);

const WEBRTC_ENDPOINT: ConnectionEndpoint = {
  channel: "webrtc",
  host: "peer.example.org",
  path: "/psi",
};
const SFTP_ENDPOINT: ConnectionEndpoint = {
  channel: "sftp",
  host: "sftp.example.org",
  path: "/drop",
};

/** The column the inviting party requests, which inference leaves out. */
const REQUESTED = "case_manager";

/**
 * The acceptor's header: the linkage columns, an `id` inference takes as the
 * record identifier and does not send, the requested column, and a column
 * inference leaves out that nobody requests.
 */
const INPUT_COLUMNS = ["id", ...LINKAGE_COLUMNS, REQUESTED, "notes"];

/** The entry every configuration written from INPUT_COLUMNS lists. */
const REQUESTED_ENTRY = {
  name: REQUESTED,
  type: "other",
  role: "payload",
  isPayload: false,
};

let dir: string;
let counter = 0;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-accept-no-run-"));
});

afterEach(() => {
  promptConfirmMock.mockReset();
  runOnlineBootstrapMock.mockReset();
  vi.mocked(connectToBroker).mockReset();
  vi.mocked(enrollAtInvitationRelay).mockReset();
  vi.mocked(webSocketRelayDialsFor).mockReset();
  vi.mocked(openEventStream).mockReset();
  vi.mocked(readConnectionCredentials).mockClear();
  vi.mocked(runExchangeFromConfiguration).mockReset();
  fs.rmSync(dir, { recursive: true, force: true });
});

function writeInput(columns: string[] = INPUT_COLUMNS): string {
  const file = path.join(dir, `input-${counter++}.csv`);
  fs.writeFileSync(
    file,
    `${columns.join(",")}\n` + columns.map(fillerValue).join(",") + "\n",
  );
  return file;
}

/** A signing identity bound to `name`, saved at `file`, which is returned. */
async function writeSigningIdentity(
  name = "Agency B",
  file = path.join(dir, `identity-${counter++}.json`),
): Promise<string> {
  saveSigningIdentity(file, await generateSigningIdentity(name));
  return file;
}

function testOptions(): CommonBootstrapOptions {
  const id = counter++;
  return {
    configFile: path.join(dir, `alcove-${id}.yaml`),
    keyFile: path.join(dir, `alcove-${id}.key`),
    identity: "Agency B",
    record: false,
    eventStream: false,
    logLevel: 5,
    verbosity: 0,
  };
}

/** An invitation whose inviting party requests `receive`. */
function requestingToken(
  receive: string[] = [REQUESTED],
  endpoint: ConnectionEndpoint | undefined = WEBRTC_ENDPOINT,
): InvitationToken {
  const base = sampleToken(FUTURE(), endpoint);
  return {
    ...base,
    linkageTerms: {
      ...base.linkageTerms,
      payload: { receive: receive.map((name) => ({ name })) },
    },
  };
}

function recordingLog(notices: string[]): ReturnType<typeof getLogger> {
  const log = getLogger(`accept-no-run-${counter++}`);
  log.setLevel("silent");
  vi.spyOn(log, "info").mockImplementation((...args: unknown[]) => {
    notices.push(args.map(String).join(" "));
  });
  return log;
}

/** The two acceptance forms each test below is driven through. */
type Form =
  | { mode: "offline" }
  | { mode: "online"; url: URL; input: string; output?: string };

async function accept(params: {
  token: InvitationToken;
  input?: string;
  form?: Form;
  run?: boolean;
  notices?: string[];
  options?: CommonBootstrapOptions;
}): Promise<Awaited<ReturnType<typeof validateAccept>>> {
  const invitation = await encodeInvitation(params.token);
  const form = params.form ?? { mode: "offline" };
  return validateAccept({
    resolved:
      form.mode === "online"
        ? { ...form, invitation }
        : { mode: "offline", invitation, input: params.input },
    options: params.options ?? testOptions(),
    log: recordingLog(params.notices ?? []),
    run: params.run,
  });
}

const sftpUrl = (): URL => new URL("sftp://host/drop");
const fileUrl = (): URL => pathToFileURL(path.join(dir, "share"));

describe("validateAccept: an input the heap can never hold", () => {
  const online = (input: string): Form => ({
    mode: "online",
    url: sftpUrl(),
    input,
  });
  const shortOfMemory = { kind: "memory-shortfall", check: "own-input" };

  // Under what one record takes in an exchange. An accept that runs none weighs
  // nothing.
  beforeEach(() => {
    vi.spyOn(v8, "getHeapStatistics").mockReturnValue({
      ...v8.getHeapStatistics(),
      heap_size_limit: 1,
    });
  });
  afterEach(() => {
    vi.mocked(v8.getHeapStatistics).mockRestore();
  });

  test("is refused on each form that goes on to run the exchange", async () => {
    const input = writeInput();
    const forms = [
      { token: requestingToken([], SFTP_ENDPOINT), form: online(input) },
      { token: requestingToken([]), input },
    ];
    for (const form of forms)
      expect(
        failureCauseOf(await accept(form).catch((error: unknown) => error)),
      ).toMatchObject(shortOfMemory);
  });

  test("--event-stream: the refusal, ahead of the parse, ends the stream with its terminal event", async () => {
    const events: Array<ReturnType<typeof buildErrorEvent>> = [];
    // What opening the stream does to the exit boundary.
    vi.mocked(openEventStream).mockImplementation(() => {
      installTerminalFailureReporter((error, exitCode) => {
        events.push(buildErrorEvent(error, "prepare", exitCode));
      });
      return {} as EventStreamEmitter;
    });
    const input = writeInput();
    const flags = {
      "consent-to-terms": true,
      "event-stream": true,
      "log-level": "silent",
    };
    const invitation = await encodeInvitation(requestingToken([]));
    const exit = captureProcessExit();
    const stdio = captureStdio();
    try {
      await runToExit(() =>
        acceptHandler(handlerArgv([invitation, input], flags)),
      );
      expect(exit.mock.calls).toEqual([[64]]);
      expect(events).toMatchObject([
        { type: "error", exitCode: 64, cause: shortOfMemory },
      ]);

      // Another refusal from the same validation opens no stream.
      vi.mocked(openEventStream).mockClear();
      await runToExit(() =>
        acceptHandler(
          handlerArgv([invitation, path.join(dir, "absent.csv")], flags),
        ),
      );
      expect(openEventStream).not.toHaveBeenCalled();
    } finally {
      stdio.restore();
      exit.mockRestore();
      installTerminalFailureReporter(undefined);
    }
  });

  test("is not refused where no exchange runs", async () => {
    const input = writeInput();
    await expect(
      accept({
        token: requestingToken([], SFTP_ENDPOINT),
        form: online(input),
        run: false,
      }),
    ).resolves.toBeDefined();
    await expect(
      accept({ token: requestingToken([]), input, run: false }),
    ).resolves.toBeDefined();
    await expect(
      accept({ token: requestingToken([], SFTP_ENDPOINT), input }),
    ).resolves.toMatchObject({ mode: "offline" });
  });
});

describe("validateAccept: an invitation every run under its terms refuses", () => {
  const TERMS = [
    {
      terms: { output: { expectsOutput: false, shareWithPartner: false } },
      reason: "neither you nor your partner expects output",
    },
    {
      terms: {
        legalAgreement: { reference: "DSA-1", expirationDate: "2000-01-01" },
      },
      reason: "legal agreement expired on 2000-01-01",
    },
  ];
  const tokenWith = (
    terms: Partial<InvitationToken["linkageTerms"]>,
    endpoint: ConnectionEndpoint,
  ): InvitationToken => {
    const base = sampleToken(FUTURE(), endpoint);
    return { ...base, linkageTerms: { ...base.linkageTerms, ...terms } };
  };
  const online = (input: string): Form => ({
    mode: "online",
    url: fileUrl(),
    input,
  });

  test.each(TERMS)(
    "is refused on each form that goes on to run the exchange: $reason",
    async ({ terms, reason }) => {
      const input = writeInput();
      for (const form of [
        { token: tokenWith(terms, SFTP_ENDPOINT), form: online(input) },
        { token: tokenWith(terms, WEBRTC_ENDPOINT), input },
      ]) {
        const refusal = await accept(form).catch((error: unknown) => error);
        expect(refusal).toBeInstanceOf(UsageError);
        expect((refusal as UsageError).message).toBe(
          `every exchange under this invitation would be refused: ${reason}. ` +
            "Nothing was written. Ask your partner to correct this and send " +
            "a new invitation.",
        );
      }
    },
  );

  test.each(TERMS)(
    "is accepted where no exchange runs, with the reason to warn of: $reason",
    async ({ terms, reason }) => {
      const input = writeInput();
      for (const form of [
        {
          token: tokenWith(terms, SFTP_ENDPOINT),
          form: online(input),
          run: false,
        },
        { token: tokenWith(terms, WEBRTC_ENDPOINT), input, run: false },
        { token: tokenWith(terms, WEBRTC_ENDPOINT) },
        { token: tokenWith(terms, SFTP_ENDPOINT), input },
      ])
        await expect(accept(form)).resolves.toMatchObject({
          mode: "offline",
          refusedRuns: { invitationReasons: [reason], settings: [] },
        });
    },
  );

  test("an agreement that has not expired runs", async () => {
    const terms = {
      legalAgreement: { reference: "DSA-1", expirationDate: "2999-01-01" },
    };
    await expect(
      accept({ token: tokenWith(terms, WEBRTC_ENDPOINT), input: writeInput() }),
    ).resolves.toMatchObject({ mode: "endpointRun" });
    await expect(
      accept({ token: tokenWith(terms, SFTP_ENDPOINT) }),
    ).resolves.not.toHaveProperty("refusedRuns");
  });
});

describe("validateAccept: a configuration written from an input file", () => {
  test("lists the requested column unsent on every channel and form, beside inference's blocks", async () => {
    const input = writeInput();
    // Inference's own blocks for this file: the one-command webrtc run over an
    // invitation that requests nothing.
    const inferred = await accept({
      token: requestingToken([]),
      input,
    });
    expect(inferred.mode).toBe("endpointRun");
    if (inferred.mode !== "endpointRun") return;
    expect(inferred.dataSpec.metadata?.map((c) => c.name)).not.toContain(
      REQUESTED,
    );

    const forms: Array<{ label: string; ready: Promise<unknown> }> = [
      { label: "webrtc", ready: accept({ token: requestingToken(), input }) },
      {
        label: "sftp endpoint",
        ready: accept({
          token: requestingToken([REQUESTED], SFTP_ENDPOINT),
          input,
        }),
      },
      {
        label: "no endpoint",
        ready: accept({
          token: requestingToken([REQUESTED], undefined),
          input,
        }),
      },
      {
        label: "sftp URL",
        ready: accept({
          token: requestingToken([REQUESTED], undefined),
          form: { mode: "online", url: sftpUrl(), input },
        }),
      },
      {
        label: "file URL",
        ready: accept({
          token: requestingToken([REQUESTED], undefined),
          form: { mode: "online", url: fileUrl(), input },
        }),
      },
    ];
    for (const { label, ready: pending } of forms) {
      const ready = (await pending) as Awaited<
        ReturnType<typeof validateAccept>
      >;
      expect(ready.mode, label).toBe("offline");
      if (ready.mode !== "offline") return;
      expect(ready.dataSpec.standardization, label).toEqual(
        inferred.dataSpec.standardization,
      );
      expect(
        ready.dataSpec.metadata?.filter((c) => c.name !== REQUESTED),
        label,
      ).toEqual(inferred.dataSpec.metadata);
      expect(
        ready.dataSpec.metadata?.find((c) => c.name === REQUESTED),
        label,
      ).toEqual(REQUESTED_ENTRY);
      expect(
        disclosedColumnNames(ready.dataSpec.metadata ?? []),
        label,
      ).toEqual([]);
      expect(ready.unsentRequestedColumns, label).toEqual([REQUESTED]);
    }
  });

  test("leaves a requested column inference already declares as inference has it", async () => {
    const ready = await accept({
      token: requestingToken(["ssn"]),
      input: writeInput(),
    });
    expect(ready.mode).toBe("offline");
    if (ready.mode !== "offline") return;
    expect(ready.dataSpec.metadata?.find((c) => c.name === "ssn")).toEqual({
      name: "ssn",
      type: "ssn",
      role: "linkage",
      isPayload: false,
    });
    expect(ready.dataSpec.metadata?.map((c) => c.name)).not.toContain(
      REQUESTED,
    );
  });

  test("lists no requested column where no input file was given", async () => {
    const ready = await accept({ token: requestingToken() });
    expect(ready.mode).toBe("offline");
    if (ready.mode !== "offline") return;
    expect(ready.dataSpec.metadata).toBeUndefined();
    expect(ready.unsentRequestedColumns).toEqual([]);
    expect(ready.stop).toBeUndefined();
  });

  test("refuses a requested column the input file lacks, on every form, before anything is written", async () => {
    const input = writeInput(["id", ...LINKAGE_COLUMNS]);
    for (const form of [
      { mode: "offline" } as const,
      { mode: "online", url: sftpUrl(), input } as const,
    ])
      for (const endpoint of [WEBRTC_ENDPOINT, SFTP_ENDPOINT]) {
        const options = testOptions();
        const refused = await accept({
          token: requestingToken([REQUESTED], endpoint),
          input,
          form,
          options,
        }).catch((err: unknown) => err);
        expect(refused).toBeInstanceOf(UsageError);
        expect(exitCodeForError(refused)).toBe(64);
        expect((refused as Error).message).toBe(
          'the invitation requests a column your input file does not have (["case_manager"]), ' +
            "and your partner's exchange refuses a run that does not send it. Add " +
            "it to your input file and accept again, or ask your partner for an " +
            "invitation that does not request it.",
        );
        expect(fs.existsSync(options.configFile)).toBe(false);
        expect(fs.existsSync(options.keyFile)).toBe(false);
      }

    // The names are the partner's, so each stands delimited: a name holding
    // the delimiter or the list separator stays one name.
    const two = await accept({
      token: requestingToken(["id", 'fax", "x', REQUESTED]),
      input,
    }).catch((err: unknown) => err);
    expect(two).toBeInstanceOf(UsageError);
    expect((two as Error).message).toBe(
      "the invitation requests columns your input file does not have " +
        '(["fax"", ""x","case_manager"]), and your partner\'s exchange refuses a run ' +
        "that does not send them. Add them to your input file and accept " +
        "again, or ask your partner for an invitation that does not request " +
        "them.",
    );
  });
});

describe("validateAccept: whether the acceptance runs", () => {
  test("runs where it has an input file and a connection, and nothing is requested", async () => {
    const input = writeInput();
    expect((await accept({ token: requestingToken([]), input })).mode).toBe(
      "endpointRun",
    );
    expect(
      (
        await accept({
          token: requestingToken([], undefined),
          form: { mode: "online", url: sftpUrl(), input },
        })
      ).mode,
    ).toBe("online");
  });

  test("stops for a request on every form that would run, contacting nothing", async () => {
    const input = writeInput();
    const webrtc = await accept({ token: requestingToken(), input });
    const online = await accept({
      token: requestingToken([REQUESTED], undefined),
      form: { mode: "online", url: sftpUrl(), input },
    });
    for (const ready of [webrtc, online]) {
      expect(ready.mode).toBe("offline");
      if (ready.mode !== "offline") return;
      expect(ready.stop).toBe("requestedColumns");
    }
    // An acceptance that would not have run states no reason it stopped.
    const sftp = await accept({
      token: requestingToken([REQUESTED], SFTP_ENDPOINT),
      input,
    });
    expect(sftp.mode).toBe("offline");
    if (sftp.mode !== "offline") return;
    expect(sftp.stop).toBeUndefined();
  });

  test("stops where the record identifier is requested, since inference does not send it", async () => {
    const input = writeInput();
    const webrtc = await accept({ token: requestingToken(["id"]), input });
    const online = await accept({
      token: requestingToken(["id"], undefined),
      form: { mode: "online", url: sftpUrl(), input },
    });
    for (const ready of [webrtc, online]) {
      expect(ready.mode).toBe("offline");
      if (ready.mode !== "offline") return;
      expect(ready.stop).toBe("requestedColumns");
      expect(ready.unsentRequestedColumns).toEqual(["id"]);
      expect(
        ready.dataSpec.metadata?.find((column) => column.name === "id"),
      ).toEqual({
        name: "id",
        type: "identifier",
        role: "identifier",
        isPayload: false,
      });
    }
  });

  test("stops where requested columns are not sent, on each form, naming each", async () => {
    const input = writeInput();
    const webrtc = await accept({
      token: requestingToken(["id", REQUESTED]),
      input,
    });
    const online = await accept({
      token: requestingToken(["id", REQUESTED], undefined),
      form: { mode: "online", url: sftpUrl(), input },
    });
    for (const ready of [webrtc, online]) {
      expect(ready.mode).toBe("offline");
      if (ready.mode !== "offline") return;
      expect(ready.stop).toBe("requestedColumns");
      expect(ready.unsentRequestedColumns).toEqual(["id", REQUESTED]);
    }
  });

  test("--no-run stops the webrtc form, writing the endpoint's connection", async () => {
    const notices: string[] = [];
    const ready = await accept({
      token: requestingToken([]),
      input: writeInput(),
      run: false,
      notices,
    });
    expect(ready.mode).toBe("offline");
    if (ready.mode !== "offline") return;
    expect(ready.stop).toBe("noRun");
    expect(ready.connectionFromUrl).toBe(false);
    expect(ready.connection).toMatchObject({
      channel: "webrtc",
      role: "acceptor",
      server: { host: "peer.example.org", path: "/psi" },
    });
    expect(notices).not.toContain(NO_RUN_NO_EFFECT);
  });

  test("--no-run stops the URL form, writing the URL's connection", async () => {
    const notices: string[] = [];
    const ready = await accept({
      token: requestingToken([], undefined),
      form: {
        mode: "online",
        url: sftpUrl(),
        input: writeInput(),
        output: "results",
      },
      run: false,
      notices,
    });
    expect(ready.mode).toBe("offline");
    if (ready.mode !== "offline") return;
    expect(ready.stop).toBe("noRun");
    expect(ready.connectionFromUrl).toBe(true);
    expect(ready.seeded).toBe(false);
    expect(ready.connection).toMatchObject({
      channel: "sftp",
      server: { host: "host", path: "/drop" },
    });
    expect(notices).not.toContain(NO_RUN_NO_EFFECT);
    expect(notices.some((m) => m.includes("OUTPUT_FOLDER"))).toBe(true);
  });

  test("--no-run is reported as having no effect where the acceptance runs no exchange anyway", async () => {
    expect(NO_RUN_NO_EFFECT).toContain(
      "--no-run has no effect on this acceptance",
    );
    const input = writeInput();
    const reported = async (
      params: Parameters<typeof accept>[0],
    ): Promise<boolean> => {
      const notices: string[] = [];
      await accept({ ...params, notices });
      return notices.includes(NO_RUN_NO_EFFECT);
    };
    // No input file, an endpoint on another channel, and no endpoint.
    expect(await reported({ token: requestingToken([]), run: false })).toBe(
      true,
    );
    expect(
      await reported({
        token: requestingToken([], SFTP_ENDPOINT),
        input,
        run: false,
      }),
    ).toBe(true);
    // A kept configuration governs its own exchange.
    const options = testOptions();
    saveConfig(options.configFile, {
      connection: { channel: "filedrop", path: "/mnt/share" },
      linkageTerms: sampleTerms("Agency B"),
    });
    expect(
      await reported({
        token: sampleToken(FUTURE(), WEBRTC_ENDPOINT),
        input,
        run: false,
        options,
      }),
    ).toBe(true);
    // Where it takes effect, or is not given, nothing is reported.
    expect(
      await reported({ token: requestingToken([]), input, run: false }),
    ).toBe(false);
    expect(await reported({ token: requestingToken([]) })).toBe(false);
  });
});

/**
 * Options naming a configuration already at the path, as a `--no-run`
 * acceptance over the sftp URL writes it from `input`, with the requested
 * column sent or not.
 */
async function keptConfiguration(
  sendsRequested: boolean,
  input: string,
): Promise<CommonBootstrapOptions> {
  const fresh = await accept({
    token: requestingToken([REQUESTED], undefined),
    form: { mode: "online", url: sftpUrl(), input },
    run: false,
  });
  if (fresh.mode !== "offline") throw new Error("expected an acceptance stop");
  const options = testOptions();
  saveConfig(options.configFile, {
    connection: fresh.connection,
    ...fresh.dataSpec,
    metadata: (fresh.dataSpec.metadata ?? []).map((column) =>
      column.name === REQUESTED
        ? { ...column, isPayload: sendsRequested }
        : column,
    ),
  });
  return options;
}

describe("validateAccept: a kept configuration on the URL form", () => {
  test("runs where it sends every requested column, sending what it declares", async () => {
    const input = writeInput();
    const options = await keptConfiguration(true, input);
    const ready = await accept({
      token: requestingToken([REQUESTED], undefined),
      form: { mode: "online", url: sftpUrl(), input },
      options,
    });
    expect(ready.reuseExistingConfig).toBe(true);
    expect(ready.mode).toBe("online");
    if (ready.mode !== "online") return;
    expect(disclosedColumnNames(ready.prepared.metadata)).toEqual([REQUESTED]);
  });

  test("stops where it does not send one, naming it", async () => {
    const input = writeInput();
    const options = await keptConfiguration(false, input);
    const ready = await accept({
      token: requestingToken([REQUESTED], undefined),
      form: { mode: "online", url: sftpUrl(), input },
      options,
    });
    expect(ready.reuseExistingConfig).toBe(true);
    expect(ready.mode).toBe("offline");
    if (ready.mode !== "offline") return;
    expect(ready.stop).toBe("requestedColumns");
    expect(ready.unsentRequestedColumns).toEqual([REQUESTED]);
  });
});

describe("validateAccept: a kept configuration naming a key_store", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** Name a fake Vault in the kept configuration at `options` and leave a key
   *  file from some earlier partnership at its key path. */
  function keyInVault(options: CommonBootstrapOptions, vault: FakeVault) {
    const tokenFile = path.join(dir, `sa-token-${counter++}`);
    fs.writeFileSync(tokenFile, "eyJfake-service-account-token\n");
    const doc = YAML.parse(
      fs.readFileSync(options.configFile, "utf8"),
    ) as Record<string, unknown>;
    fs.writeFileSync(
      options.configFile,
      YAML.stringify({
        ...doc,
        key_store: {
          backend: "vault",
          address: "https://vault.example.org:8200",
          path: "alcove/agency-b",
          auth: {
            method: "kubernetes",
            role: "alcove-agency-b",
            service_account_token: `@${tokenFile}`,
          },
        },
      }),
    );
    fs.writeFileSync(options.keyFile, "stale key file\n");
    vi.stubGlobal("fetch", vault.fetch);
  }

  test.each([
    { stop: "requestedColumns", sendsRequested: false, run: undefined },
    { stop: "noRun", sendsRequested: true, run: false },
  ])(
    "an empty store is kept for the $stop stop to save the secret in, whatever key file sits at the path, with nothing written yet",
    async ({ stop, sendsRequested, run }) => {
      const input = writeInput();
      const options = await keptConfiguration(sendsRequested, input);
      const vault = fakeVault();
      keyInVault(options, vault);
      const ready = await accept({
        token: requestingToken([REQUESTED], undefined),
        form: { mode: "online", url: sftpUrl(), input },
        run,
        options,
      });
      expect(ready.mode).toBe("offline");
      if (ready.mode !== "offline") return;
      expect(ready.stop).toBe(stop);
      expect(ready.keyStore?.kind).toBe("vault");
      expect(vault.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
        "POST /v1/auth/kubernetes/login",
        "GET /v1/secret/data/alcove/agency-b",
      ]);
      expect(fs.readFileSync(options.keyFile, "utf8")).toBe("stale key file\n");
    },
  );

  test("runs by opening the store, whatever key file sits at the path", async () => {
    const input = writeInput();
    const options = await keptConfiguration(true, input);
    const vault = fakeVault();
    keyInVault(options, vault);
    const ready = await accept({
      token: requestingToken([REQUESTED], undefined),
      form: { mode: "online", url: sftpUrl(), input },
      options,
    });
    expect(ready.mode).toBe("online");
    if (ready.mode !== "online") return;
    expect(ready.keyStore?.kind).toBe("vault");
    expect(vault.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      "POST /v1/auth/kubernetes/login",
      "GET /v1/secret/data/alcove/agency-b",
    ]);
  });
});

function handlerArgv(
  args: string[],
  extra: Record<string, unknown>,
): Arguments {
  const id = counter++;
  return {
    _: [],
    $0: "alcove",
    identity: "Agency B",
    args,
    "config-file": path.join(dir, `alcove-${id}.yaml`),
    "key-file": path.join(dir, `alcove-${id}.key`),
    "log-level": "info",
    record: false,
    ...extra,
  } as unknown as Arguments;
}

/** Run the handler, returning what it wrote to stderr. */
async function runHandler(argv: Arguments): Promise<string> {
  const exit = captureProcessExit();
  const stdio = captureStdio();
  // Read before the restore, which clears the recorded calls.
  let exitCalls: unknown[][];
  try {
    await acceptHandler(argv);
  } finally {
    exitCalls = [...exit.mock.calls];
    stdio.restore();
    exit.mockRestore();
  }
  expect(exitCalls).toEqual([]);
  return stdio.stderrWrites.join("");
}

function writtenSpec(argv: Arguments): ReturnType<typeof parseExchangeSpec> {
  return parseExchangeSpec(
    YAML.parse(fs.readFileSync(argv["config-file"] as string, "utf8")),
  );
}

test.each([
  {
    form: "an expired agreement",
    terms: {
      legalAgreement: { reference: "DSA-1", expirationDate: "2000-01-01" },
    },
    reason: "legal agreement expired on 2000-01-01",
  },
  {
    form: "no result for either party",
    terms: { output: { expectsOutput: false, shareWithPartner: false } },
    reason: "neither you nor your partner expects output",
  },
  { form: "terms a run could take", terms: {}, reason: undefined },
])(
  "handler: --no-run over a first invitation with $form writes the files and warns only where every exchange would be refused",
  async ({ terms, reason }) => {
    const base = sampleToken(FUTURE(), WEBRTC_ENDPOINT);
    const invitation = await encodeInvitation({
      ...base,
      linkageTerms: { ...base.linkageTerms, ...terms },
    });
    const argv = handlerArgv([invitation, writeInput()], {
      run: false,
      "consent-to-terms": true,
    });
    const stderr = await runHandler(argv);
    expect(fs.existsSync(argv["config-file"] as string)).toBe(true);
    expect(fs.existsSync(argv["key-file"] as string)).toBe(true);
    if (reason === undefined) expect(stderr).not.toContain("would be refused");
    else
      expect(stderr).toContain(
        `every exchange under this invitation would be refused: ${reason}. ` +
          "Before you run 'alcove exchange', ask your partner to correct " +
          "this and send a terms update or a new invitation.",
      );
  },
);

describe("handler: an acceptance that stops", () => {
  let isTTY: PropertyDescriptor | undefined;
  beforeEach(() => {
    isTTY = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    Object.defineProperty(process.stdin, "isTTY", {
      value: true,
      configurable: true,
    });
  });
  afterEach(() => {
    if (isTTY !== undefined)
      Object.defineProperty(process.stdin, "isTTY", isTTY);
    else delete (process.stdin as { isTTY?: boolean }).isTTY;
  });

  test("--no-run on a webrtc invitation writes the files and contacts no server", async () => {
    const encoded = await encodeInvitation(requestingToken([]));
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const argv = handlerArgv([encoded, writeInput()], {
      "consent-to-terms": true,
      run: false,
    });
    let stderr: string;
    try {
      stderr = await runHandler(argv);
    } finally {
      fetchSpy.mockRestore();
    }
    expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
    expect(connectToBroker).not.toHaveBeenCalled();
    expect(enrollAtInvitationRelay).not.toHaveBeenCalled();
    expect(webSocketRelayDialsFor).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(fs.existsSync(argv["key-file"] as string)).toBe(true);
    const written = writtenSpec(argv);
    expect(disclosedColumnNames(written.metadata ?? [])).toEqual([]);
    expect(written.standardization).toBeDefined();
    expect(stderr).toContain(
      "it needs no credentials of your own. Run 'alcove exchange' with your " +
        "input file to conduct the exchange.",
    );
    expect(stderr).not.toContain("requests columns from you");
  });

  test("an invitation given as typed gets the command-line notice naming its @path form, and an @path one none", async () => {
    const encoded = await encodeInvitation(requestingToken([]));
    const notice =
      "the command line holds a credential as typed in the INVITATION " +
      "argument, which other users of this machine can see while the " +
      "command runs and your shell may keep in its history. Put each value " +
      "in a file of its own and pass its path with a leading @, e.g. " +
      '"@invitation.txt".';
    const typed = await runHandler(
      handlerArgv([encoded, writeInput()], {
        "consent-to-terms": true,
        run: false,
      }),
    );
    expect(typed.split(notice)).toHaveLength(2);

    const invitationFile = path.join(dir, "invitation.txt");
    fs.writeFileSync(invitationFile, encoded);
    const referenced = await runHandler(
      handlerArgv([`@${invitationFile}`, writeInput()], {
        "consent-to-terms": true,
        run: false,
      }),
    );
    expect(referenced).not.toContain("the command line holds");
  });

  test("--no-run on a URL writes the URL's connection and the invitation's secret", async () => {
    const token = requestingToken([], undefined);
    const encoded = await encodeInvitation(token);
    const argv = handlerArgv(["sftp://host/drop", encoded, writeInput()], {
      "consent-to-terms": true,
      run: false,
    });
    const stderr = await runHandler(argv);
    expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
    expect(writtenSpec(argv).connection).toMatchObject({
      channel: "sftp",
      server: { host: "host", path: "/drop" },
    });
    expect(loadKeyFile(argv["key-file"] as string)?.sharedSecret).toBe(
      token.sharedSecret,
    );
    expect(stderr).toContain(
      "with the connection from the URL and your connection flags. Run " +
        "'alcove exchange' with your input file to conduct the exchange.",
    );
  });

  test("a URL acceptance refuses an unreadable @path credential before the terms, stopped or running, writing nothing", async () => {
    const missing = path.join(dir, "missing-password");
    // What the run's bootstrap raises for the same connection.
    let runRefusal: unknown;
    try {
      readConnectionCredentials({
        channel: "sftp",
        server: { host: "host", path: "/drop", password: `@${missing}` },
      } as ConnectionConfig);
    } catch (err) {
      runRefusal = err;
    }
    expect(exitCodeForError(runRefusal)).toBe(64);

    promptConfirmMock.mockResolvedValue("yes");
    for (const [token, extra] of [
      // Stopped by --no-run, and by the request.
      [
        requestingToken([], undefined),
        { "consent-to-terms": true, run: false },
      ],
      [requestingToken([REQUESTED], undefined), { "consent-to-terms": true }],
      // Running, unattended under --event-stream, and at the prompt.
      [
        requestingToken([], undefined),
        { "consent-to-terms": true, "event-stream": true },
      ],
      [requestingToken([], undefined), {}],
    ] as Array<[InvitationToken, Record<string, unknown>]>) {
      const argv = handlerArgv(
        ["sftp://host/drop", await encodeInvitation(token), writeInput()],
        { "server-password": `@${missing}`, ...extra },
      );
      const exit = captureProcessExit();
      const stdio = captureStdio();
      let exitCalls: unknown[][];
      try {
        await runToExit(() => acceptHandler(argv));
      } finally {
        exitCalls = [...exit.mock.calls];
        stdio.restore();
        exit.mockRestore();
      }
      expect(exitCalls).toEqual([[exitCodeForError(runRefusal)]]);
      const stderr = stdio.stderrWrites.join("");
      expect(stderr).toContain("missing-password");
      expect(stderr).not.toContain(OUTBOUND_SEND_LABEL);
      expect(fs.existsSync(argv["config-file"] as string)).toBe(false);
      expect(fs.existsSync(argv["key-file"] as string)).toBe(false);
    }
    expect(promptConfirmMock).not.toHaveBeenCalled();
    expect(openEventStream).not.toHaveBeenCalled();
    expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
  });

  test("a URL acceptance that runs reads a readable @path credential once and hands it to the bootstrap", async () => {
    runOnlineBootstrapMock.mockResolvedValue({
      outcome: "completed",
      configWriteError: undefined,
    });
    const passwordFile = path.join(dir, "password");
    fs.writeFileSync(passwordFile, "not-a-real-password\n");
    await runHandler(
      handlerArgv(
        [
          "sftp://host/drop",
          await encodeInvitation(requestingToken([], undefined)),
          writeInput(),
        ],
        {
          "consent-to-terms": true,
          "server-password": `@${passwordFile}`,
          "log-level": "silent",
        },
      ),
    );
    const reader = vi.mocked(readConnectionCredentials);
    expect(reader).toHaveBeenCalledTimes(1);
    expect(runOnlineBootstrapMock).toHaveBeenCalledTimes(1);
    const passed = runOnlineBootstrapMock.mock.calls[0][0];
    // Handed over, so the bootstrap's own `credentials ?? read` reads nothing.
    expect(passed.credentials).toBe(reader.mock.results[0].value);
    expect(passed.credentials?.password).toBeDefined();
    expect(passed.connection).toMatchObject({
      server: { password: `@${passwordFile}` },
    });
  });

  test("a URL acceptance that stops writes a readable @path credential as its reference", async () => {
    const passwordFile = path.join(dir, "password");
    fs.writeFileSync(passwordFile, "not-a-real-password\n");
    const argv = handlerArgv(
      [
        "sftp://host/drop",
        await encodeInvitation(requestingToken([], undefined)),
        writeInput(),
      ],
      {
        "consent-to-terms": true,
        "server-password": `@${passwordFile}`,
        run: false,
      },
    );
    await runHandler(argv);
    expect(writtenSpec(argv).connection).toMatchObject({
      channel: "sftp",
      server: { password: `@${path.basename(passwordFile)}` },
    });
  });

  test("a request stops a webrtc acceptance, naming the columns to declare", async () => {
    // The names are the partner's: one holding an invisible character is
    // escaped where it is shown, on a line of its own.
    const hostile = "case\u200dx";
    const input = writeInput([...INPUT_COLUMNS, hostile]);
    const encoded = await encodeInvitation(
      requestingToken([REQUESTED, hostile]),
    );
    const argv = handlerArgv([encoded, input], { "consent-to-terms": true });
    const stderr = await runHandler(argv);
    expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
    expect(connectToBroker).not.toHaveBeenCalled();
    expect(stderr).toContain(
      "this acceptance did not run the exchange: your partner's run refuses " +
        "an exchange that does not send the columns it requests from you, " +
        "and the configuration written to ",
    );
    expect(stderr).toContain(" does not send these:\n");
    expect(stderr).toContain(`\n  - ${REQUESTED}\n`);
    expect(sanitizeForDisplay(hostile)).not.toBe(hostile);
    expect(stderr).toContain(`\n  - ${sanitizeForDisplay(hostile)}\n`);
    expect(stderr).not.toContain("\u200d");
    expect(stderr).toContain(
      "They are listed in its metadata block with is_payload: false. Set " +
        "is_payload: true on each one you agreed to send, then run 'alcove " +
        "exchange' with your input file at the agreed time.",
    );
    expect(stderr).not.toContain("to conduct the exchange");
    const written = writtenSpec(argv);
    expect(written.metadata).toContainEqual(REQUESTED_ENTRY);
    expect(disclosedColumnNames(written.metadata ?? [])).toEqual([]);
  });

  test("a request stops a URL acceptance the same way", async () => {
    const encoded = await encodeInvitation(
      requestingToken([REQUESTED], undefined),
    );
    const argv = handlerArgv(["sftp://host/drop", encoded, writeInput()], {
      "consent-to-terms": true,
    });
    const stderr = await runHandler(argv);
    expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
    expect(stderr).toContain("this acceptance did not run the exchange");
    expect(writtenSpec(argv).metadata).toContainEqual(REQUESTED_ENTRY);
  });

  test("a request on an acceptance that would not run is named without a reason to stop", async () => {
    const encoded = await encodeInvitation(
      requestingToken([REQUESTED], SFTP_ENDPOINT),
    );
    const argv = handlerArgv([encoded, writeInput()], {
      "consent-to-terms": true,
    });
    const stderr = await runHandler(argv);
    expect(stderr).toContain(
      "the invitation requests columns from you that the configuration " +
        "written to ",
    );
    expect(stderr).toContain(` does not send:\n  - ${REQUESTED}\n`);
    expect(stderr).not.toContain("did not run the exchange");
    expect(writtenSpec(argv).metadata).toContainEqual(REQUESTED_ENTRY);
  });

  test("names a requested record identifier among the columns the configuration does not send", async () => {
    const encoded = await encodeInvitation(requestingToken(["id", REQUESTED]));
    const stderr = await runHandler(
      handlerArgv([encoded, writeInput()], { "consent-to-terms": true }),
    );
    expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
    expect(stderr).toContain(
      ` does not send these:\n  - id\n  - ${REQUESTED}\nThey`,
    );
  });

  test("a kept configuration that does not send a requested column stops, naming the kept file", async () => {
    const input = writeInput();
    const options = await keptConfiguration(false, input);
    const encoded = await encodeInvitation(
      requestingToken([REQUESTED], undefined),
    );
    const stderr = await runHandler(
      handlerArgv(["sftp://host/drop", encoded, input], {
        "consent-to-terms": true,
        "config-file": options.configFile,
        "key-file": options.keyFile,
      }),
    );
    expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
    expect(stderr).toContain("reused the existing configuration at ");
    expect(stderr).toContain(
      "this acceptance did not run the exchange: your partner's run refuses " +
        "an exchange that does not send the columns it requests from you, " +
        "and the existing configuration at ",
    );
    expect(stderr).toContain(
      `${options.configFile} does not send these:\n` +
        `  - ${REQUESTED}\n` +
        "If you agreed to send it, set is_payload: true for it in the " +
        `metadata block of ${options.configFile}, then run 'alcove exchange' ` +
        "with your input file at the agreed time.",
    );
    expect(fs.existsSync(options.keyFile)).toBe(true);
  });

  test.each([
    { form: "URL", before: ["sftp://host/drop"], blocks: "neither block" },
    { form: "offline", before: [], blocks: "neither block" },
    { form: "offline", before: [], blocks: "standardization alone" },
  ])(
    "a kept configuration with $blocks takes a metadata block written beside it, $form",
    async ({ before, blocks }) => {
      const input = writeInput();
      const options = await keptConfiguration(false, input);
      const { metadata, standardization, ...rest } = parseExchangeSpec(
        YAML.parse(fs.readFileSync(options.configFile, "utf8")),
      );
      expect(metadata).toBeDefined();
      const proposal = proposedColumnsPath(options.configFile);
      for (const requested of [[REQUESTED], ["id"], ["id", REQUESTED]]) {
        fs.rmSync(options.keyFile, { force: true });
        fs.rmSync(options.configFile);
        saveConfig(options.configFile, {
          ...rest,
          linkageTerms: {
            ...rest.linkageTerms,
            payload: { send: requested.map((name) => ({ name })) },
          },
          ...(blocks === "standardization alone" && { standardization }),
          csvDelimiter: "detect",
        });
        const encoded = await encodeInvitation(
          requestingToken([...requested], undefined),
        );
        const stderr = await runHandler(
          handlerArgv([...before, encoded, input], {
            "consent-to-terms": true,
            "config-file": options.configFile,
            "key-file": options.keyFile,
          }),
        );
        expect(stderr).toContain(
          requested.map((name) => `  - ${name}\n`).join("") +
            `If you agreed to send ${requested.length === 1 ? "it" : "them"}, ` +
            `add the lines in ${proposal} to ${options.configFile}, each part ` +
            "where its note says, then run 'alcove exchange' with your input " +
            "file at the agreed time.",
        );
        const { metadata: pasted } = parseExchangeSpec(
          YAML.parse(
            withProposalPasted(
              fs.readFileSync(options.configFile, "utf8"),
              fs.readFileSync(proposal, "utf8"),
            ),
          ),
        );
        expect([...disclosedColumnNames(pasted!)].sort()).toEqual(
          [...requested].sort(),
        );
        expect(pasted!.map(({ name }) => name)).toEqual(
          expect.arrayContaining(LINKAGE_COLUMNS),
        );
      }
    },
  );

  test("a kept configuration whose blocks lack a found column takes its entries, and without an input file a date format to fill in", async () => {
    const input = writeInput();
    const options = await keptConfiguration(false, input);
    const kept = parseExchangeSpec(
      YAML.parse(fs.readFileSync(options.configFile, "utf8")),
    );
    const dob = kept.metadata!.find(({ type }) => type === "date_of_birth")!;
    const cleaning = kept.standardization!.find(
      (entry) => entry.input === dob.name,
    )!;
    const proposal = proposedColumnsPath(options.configFile);
    const encoded = await encodeInvitation(
      requestingToken([dob.name], undefined),
    );
    const written: string[] = [];
    for (const inputs of [[input], []]) {
      fs.rmSync(options.keyFile, { force: true });
      fs.rmSync(options.configFile);
      saveConfig(options.configFile, {
        ...kept,
        linkageTerms: {
          ...kept.linkageTerms!,
          payload: { send: [{ name: dob.name }] },
        },
        metadata: kept.metadata!.filter((column) => column !== dob),
        standardization: kept.standardization!.filter(
          (entry) => entry !== cleaning,
        ),
      });
      const stderr = await runHandler(
        handlerArgv([encoded, ...inputs], {
          "consent-to-terms": true,
          "config-file": options.configFile,
          "key-file": options.keyFile,
        }),
      );
      expect(stderr).toContain(`add the lines in ${proposal} to `);
      written.push(fs.readFileSync(proposal, "utf8"));
      fs.rmSync(proposal);
    }
    const pasted = parseExchangeSpec(
      YAML.parse(
        withProposalPasted(
          fs.readFileSync(options.configFile, "utf8"),
          written[0],
        ),
      ),
    );
    expect(pasted.metadata!.at(-1)).toEqual({ ...dob, isPayload: true });
    expect(pasted.standardization!.at(-1)).toEqual(cleaning);
    expect(written[1]).toContain("input_format: REPLACE_WITH_DATE_FORMAT\n");
    expect(written[1].replace(/^ +# If your input file .*\n/m, "")).toBe(
      written[0].replace(
        /input_format: .*/,
        "input_format: REPLACE_WITH_DATE_FORMAT",
      ),
    );
  });

  describe("without an input file, the lines say what to change where the file has another column", () => {
    const FOUND =
      "  # If your input file has another column for phone_number and that is " +
      "the one to match on, set the role to payload here";
    const CLEANING =
      " and leave out the entry for this column in the standardization part";
    const HEADER = ["first_name", "last_name", "dob", "ssn", "phone", "mobile"];
    const ALT = { name: "alt_phone", type: "phone_number" } as const;

    /** Accept, into a configuration whose blocks do not list `requested`, an
     * invitation that requests them, and return the lines and the parts. */
    async function linesFor(params: {
      requested: string[];
      cleaning: boolean;
      /** The column a stated entry reads for a field `alt_phone`. */
      altReads?: string;
      input?: string;
    }) {
      const { requested, cleaning, altReads } = params;
      const inferred = inferMetadata(HEADER, []);
      const base = getDefaultLinkageTerms("Agency A", inferred);
      const terms: LinkageTerms = {
        ...base,
        linkageFields: [
          ...base.linkageFields,
          ...(altReads === undefined ? [] : [ALT]),
        ],
        linkageKeys: [
          ...base.linkageKeys,
          ...(altReads === undefined
            ? []
            : [{ name: "alt", elements: [{ field: "alt_phone" }] }]),
        ],
      };
      const metadata = inferred.filter(({ type }) => type !== "phone_number");
      const options = testOptions();
      saveConfig(options.configFile, {
        connection: { channel: "filedrop", path: dir },
        linkageTerms: {
          ...terms,
          identity: "Agency B",
          payload: { send: requested.map((name) => ({ name })) },
        },
        metadata,
        ...(cleaning && {
          standardization: [
            ...getDefaultStandardization(metadata, terms),
            ...(altReads === undefined
              ? []
              : [
                  {
                    output: "alt_phone",
                    input: altReads,
                    steps: defaultStepsForType("phone_number")!,
                  },
                ]),
          ],
        }),
      });
      const token = requestingToken(requested, undefined);
      const encoded = await encodeInvitation({
        ...token,
        linkageTerms: {
          ...terms,
          payload: { receive: requested.map((name) => ({ name })) },
        },
      });
      await runHandler(
        handlerArgv(
          [encoded, ...(params.input === undefined ? [] : [params.input])],
          {
            "consent-to-terms": true,
            "config-file": options.configFile,
            "key-file": options.keyFile,
          },
        ),
      );
      const lines = fs.readFileSync(
        proposedColumnsPath(options.configFile),
        "utf8",
      );
      return { lines, options };
    }

    /** The column each phone field reads in a run on HEADER. */
    function phoneColumns(configFile: string, lines: string) {
      const spec = parseExchangeSpec(
        YAML.parse(
          withProposalPasted(fs.readFileSync(configFile, "utf8"), lines),
        ),
      );
      const settings = columnSettingsForInput(
        spec.linkageTerms!,
        spec,
        HEADER,
        [],
      );
      const columns = matchedFieldColumns(
        settings.metadata!,
        spec.linkageTerms!,
        settings.standardization,
      );
      const cleaning = (field: string) =>
        settings.standardization?.find(({ output }) => output === field)?.steps
          ?.length;
      return {
        phone_number: columns.get("phone_number"),
        alt_phone: columns.get("alt_phone"),
        cleaned: cleaning("phone_number"),
      };
    }
    const cleanedPhone = defaultStepsForType("phone_number")!.length;

    /** `lines` without the last entry, the cleaning of `phone_number`. */
    const withoutCleaning = (lines: string) =>
      lines.slice(0, lines.indexOf("\n\n# Add this"));

    test.each([{ cleaning: true }, { cleaning: false }])(
      "one column requested, cleaning stated: $cleaning",
      async ({ cleaning }) => {
        const { lines, options } = await linesFor({
          requested: ["mobile"],
          cleaning,
        });
        expect(lines).toContain(
          `${FOUND}${cleaning ? CLEANING : ""}.\n  - name: mobile\n`,
        );
        expect(lines.match(/^ +#/gm)).toHaveLength(1);
        const followed = (cleaning ? withoutCleaning(lines) : lines).replace(
          "role: linkage",
          "role: payload",
        );
        expect(phoneColumns(options.configFile, followed)).toMatchObject({
          phone_number: "phone",
          ...(cleaning && { cleaned: cleanedPhone }),
        });
      },
    );

    test("the other column requested too", async () => {
      const { lines, options } = await linesFor({
        requested: ["mobile", "phone"],
        cleaning: true,
      });
      expect(lines).toContain(
        `${FOUND}${CLEANING}.\n` +
          "  # If that column is listed here too, give it the type " +
          "phone_number and the role linkage, and set the input of that " +
          "entry to its name instead of leaving it out.\n  - name: mobile\n",
      );
      const followed = lines
        .replace("role: linkage", "role: toggled")
        .replace("role: payload", "role: linkage")
        .replace("role: toggled", "role: payload")
        .replace("input: mobile", "input: phone");
      expect(phoneColumns(options.configFile, followed)).toMatchObject({
        phone_number: "phone",
        cleaned: cleanedPhone,
      });
    });

    test("a column a stated entry reads for another field", async () => {
      const { lines, options } = await linesFor({
        requested: ["mobile"],
        cleaning: true,
        altReads: "mobile",
      });
      expect(lines).toContain(
        `${FOUND.replace("role to payload", "type to other")}${CLEANING}.\n` +
          "  - name: mobile\n",
      );
      const followed = withoutCleaning(lines).replace(
        "type: phone_number",
        "type: other",
      );
      expect(phoneColumns(options.configFile, followed)).toEqual({
        phone_number: "phone",
        alt_phone: "mobile",
        cleaned: cleanedPhone,
      });
    });

    test("with the input file there is no such comment, and the column is only sent", async () => {
      const { lines } = await linesFor({
        requested: ["mobile"],
        cleaning: true,
        input: writeInput(HEADER),
      });
      expect(lines).not.toMatch(/^ +#/m);
      expect(lines).toContain(
        "  - name: mobile\n    type: phone_number\n    role: payload\n",
      );
    });
  });

  test("without an input file, a configuration with no metadata block gets no lines", async () => {
    const input = writeInput();
    const options = await keptConfiguration(false, input);
    const { metadata: _, ...kept } = parseExchangeSpec(
      YAML.parse(fs.readFileSync(options.configFile, "utf8")),
    );
    fs.rmSync(options.configFile);
    saveConfig(options.configFile, kept);
    const stderr = await runHandler(
      handlerArgv(
        [await encodeInvitation(requestingToken([REQUESTED], undefined))],
        {
          "consent-to-terms": true,
          "config-file": options.configFile,
          "key-file": options.keyFile,
        },
      ),
    );
    expect(stderr).not.toContain("does not send");
    expect(fs.existsSync(proposedColumnsPath(options.configFile))).toBe(false);
  });

  test("a note the log level hides writes no file", async () => {
    const input = writeInput();
    const options = await keptConfiguration(false, input);
    const kept = parseExchangeSpec(
      YAML.parse(fs.readFileSync(options.configFile, "utf8")),
    );
    fs.rmSync(options.configFile);
    saveConfig(options.configFile, {
      ...kept,
      metadata: kept.metadata!.filter(({ name }) => name !== REQUESTED),
    });
    const proposal = proposedColumnsPath(options.configFile);
    const encoded = await encodeInvitation(
      requestingToken([REQUESTED], undefined),
    );
    for (const [level, shown] of [
      ["warn", false],
      ["info", true],
    ] as const) {
      fs.rmSync(options.keyFile, { force: true });
      await runHandler(
        handlerArgv([encoded, input], {
          "consent-to-terms": true,
          "config-file": options.configFile,
          "key-file": options.keyFile,
          "log-level": level,
        }),
      );
      expect(fs.existsSync(options.keyFile)).toBe(true);
      expect(fs.existsSync(proposal)).toBe(shown);
    }
  });

  test("an offline acceptance keeping a configuration names the requested columns it does not send", async () => {
    const input = writeInput();
    const encoded = await encodeInvitation(
      requestingToken([REQUESTED], undefined),
    );
    const notSending = await keptConfiguration(false, input);
    const stderr = await runHandler(
      handlerArgv([encoded, input], {
        "consent-to-terms": true,
        "config-file": notSending.configFile,
        "key-file": notSending.keyFile,
      }),
    );
    expect(stderr).toContain(
      "the invitation requests columns from you that the existing " +
        `configuration at ${notSending.configFile} does not send:\n` +
        `  - ${REQUESTED}\nIf you agreed to send it, set is_payload: true for it`,
    );
    expect(stderr).not.toContain("did not run the exchange");

    const sending = await keptConfiguration(true, input);
    const quiet = await runHandler(
      handlerArgv([encoded, input], {
        "consent-to-terms": true,
        "config-file": sending.configFile,
        "key-file": sending.keyFile,
      }),
    );
    expect(quiet).toContain("reused the existing configuration at ");
    expect(quiet).not.toContain("requests columns from you that");
  });

  test("an offline acceptance keeping a configuration shows the kept file's columns as sent", async () => {
    promptConfirmMock.mockResolvedValue("yes");
    const input = writeInput();
    const options = await keptConfiguration(true, input);
    const keptMetadata =
      parseExchangeSpec(YAML.parse(fs.readFileSync(options.configFile, "utf8")))
        .metadata ?? [];
    const token = requestingToken([REQUESTED], undefined);

    const ready = await accept({ token, input, options });
    expect(ready.reuseExistingConfig).toBe(true);
    expect(ready.mode).toBe("offline");
    if (ready.mode !== "offline") return;
    expect(ready.dataSpec.metadata).toEqual(keptMetadata);
    expect(ready.unsentRequestedColumns).toEqual([]);

    fs.rmSync(options.keyFile, { force: true });
    const surface = await runHandler(
      handlerArgv([await encodeInvitation(token), input], {
        "config-file": options.configFile,
        "key-file": options.keyFile,
      }),
    );
    const shown = surface.slice(surface.indexOf(OUTBOUND_SEND_LABEL));
    const shownList = shown.slice(0, 1 + shown.slice(1).search(/\n {2}\S/));
    expect(shownList.split("\n").slice(1)).toEqual([`    - ${REQUESTED}`]);
    expect(surface).not.toContain("requests columns from you that");
  });

  const WEBRTC_CONNECTION =
    "connection:\n  channel: webrtc\n  server:\n    host: peers.example.org\n" +
    "    port: 9000\n    secure: false\n  role: inviter\n";
  const WEBRTC_CONNECTION_WITH_RELAY =
    WEBRTC_CONNECTION +
    "  invitation_relay:\n    turn:\n      - turns:old.example.org:443\n";
  const INVITER_PIN = "iWD-ZB69Oz6gOpaX_OoC7sD8ohIZj2lETC9qbl-IbPg";

  /** `text` with its `connection` block moved under `about` and aliased from `connection`. */
  function aliasedConnection(text: string): string {
    const block = /^connection:\n((?: .*\n)+)/m.exec(text)?.[1];
    if (block === undefined) throw new Error("no connection block");
    const saved = block.replace(/^(?=.)/gm, "  ");
    return text.replace(
      /^connection:\n(?: .*\n)+/m,
      () => `about:\n  saved: &c\n${saved}connection: *c\n`,
    );
  }

  /**
   * An offline acceptance consenting to an invitation, keeping a
   * configuration `rewrite` makes from the one an sftp acceptance writes.
   */
  async function keepOffline(
    rewrite: (text: string) => string,
    inviterSigningFingerprint?: string,
  ): Promise<{
    options: CommonBootstrapOptions;
    before: string;
    exit: string;
    stderr: string;
  }> {
    const input = writeInput();
    const options = await keptConfiguration(true, input);
    const before = rewrite(fs.readFileSync(options.configFile, "utf8"));
    fs.writeFileSync(options.configFile, before);
    const encoded = await encodeInvitation({
      ...requestingToken([REQUESTED], undefined),
      ...(inviterSigningFingerprint !== undefined
        ? { inviterSigningFingerprint }
        : {}),
    });
    const exit = captureProcessExit();
    const stdio = captureStdio();
    let code = "";
    try {
      await acceptHandler(
        handlerArgv([encoded, input], {
          "consent-to-terms": true,
          "config-file": options.configFile,
          "key-file": options.keyFile,
        }),
      );
    } catch (err) {
      code = err instanceof Error ? err.message : String(err);
    } finally {
      stdio.restore();
      exit.mockRestore();
    }
    return { options, before, exit: code, stderr: stdio.stderrWrites.join("") };
  }

  test("an offline acceptance keeping a webrtc configuration with its connection block aliased and holding no relay writes the record", async () => {
    const { options, exit, stderr } = await keepOffline((text) =>
      aliasedConnection(
        text.replace(/^connection:\n(?: .*\n)+/m, WEBRTC_CONNECTION),
      ),
    );
    expect(exit).toBe("");
    expect(stderr).not.toContain("YAML anchor");
    expect(runExchangeFromConfiguration).toHaveBeenCalledTimes(1);
    const written = fs.readFileSync(options.configFile, "utf8");
    expect(written).toContain("connection: *c\n");
    expect(written).not.toContain("invitation_relay");
    expect(YAML.parse(written)).toMatchObject({
      expected_partner_deduplicate: expect.any(Boolean),
    });
  });

  test("an offline acceptance keeping a webrtc configuration with its connection block aliased and holding a relay refuses before writing anything", async () => {
    const { options, before, exit, stderr } = await keepOffline((text) =>
      aliasedConnection(
        text.replace(/^connection:\n(?: .*\n)+/m, WEBRTC_CONNECTION_WITH_RELAY),
      ),
    );
    expect(exit).toBe("exit:64");
    expect(stderr).toContain(
      "uses a YAML anchor, alias, or merge key for connection.invitation_relay at line ",
    );
    expect(stderr).toContain(
      "stopped before writing the configuration or the key file.",
    );
    expect(fs.readFileSync(options.configFile, "utf8")).toBe(before);
    expect(fs.existsSync(options.keyFile)).toBe(false);
  });

  test("an offline acceptance keeping an sftp configuration with its connection block aliased writes the record and the pin", async () => {
    const { options, exit, stderr } = await keepOffline(
      aliasedConnection,
      INVITER_PIN,
    );
    expect(exit).toBe("");
    expect(stderr).not.toContain("YAML anchor");
    const written = fs.readFileSync(options.configFile, "utf8");
    expect(written).toContain("connection: *c\n");
    expect(written).toContain("about:\n  saved: &c\n    channel: sftp\n");
    expect(YAML.parse(written)).toMatchObject({
      expected_partner_deduplicate: expect.any(Boolean),
      signing: { mode: "none", partner_fingerprint: INVITER_PIN },
    });
    expect(fs.existsSync(options.keyFile)).toBe(true);
  });

  test("an offline acceptance keeping a configuration with an anchor on the signing path refuses before writing anything", async () => {
    const { options, before, exit, stderr } = await keepOffline(
      (text) => `${text}signing: &s\n  mode: none\nabout:\n  copy: *s\n`,
      INVITER_PIN,
    );
    expect(exit).toBe("exit:64");
    expect(stderr).toContain(
      "uses a YAML anchor, alias, or merge key for signing.partner_fingerprint at line ",
    );
    expect(stderr).toContain(
      "stopped before writing the configuration or the key file.",
    );
    expect(fs.readFileSync(options.configFile, "utf8")).toBe(before);
    expect(fs.existsSync(options.keyFile)).toBe(false);
  });

  test("an online acceptance keeping a configuration with an anchor on the signing path refuses before any connection, writing nothing", async () => {
    const input = writeInput();
    const options = await keptConfiguration(true, input);
    const before = `${fs.readFileSync(options.configFile, "utf8")}signing: &s\n  mode: certificate\n  identity_file: ${await writeSigningIdentity()}\nabout:\n  copy: *s\n`;
    fs.writeFileSync(options.configFile, before);
    const encoded = await encodeInvitation({
      ...requestingToken([REQUESTED], undefined),
      inviterSigningFingerprint: INVITER_PIN,
    });
    const exit = captureProcessExit();
    const stdio = captureStdio();
    let code = "";
    try {
      await acceptHandler(
        handlerArgv(["sftp://host/drop", encoded, input], {
          "consent-to-terms": true,
          "config-file": options.configFile,
          "key-file": options.keyFile,
        }),
      );
    } catch (err) {
      code = err instanceof Error ? err.message : String(err);
    } finally {
      stdio.restore();
      exit.mockRestore();
    }
    expect(code).toBe("exit:64");
    expect(stdio.stderrWrites.join("")).toContain(
      "uses a YAML anchor, alias, or merge key for signing.partner_fingerprint at line ",
    );
    expect(stdio.stderrWrites.join("")).toContain(
      "this run, which may write it, stopped before connecting.",
    );
    expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
    expect(fs.readFileSync(options.configFile, "utf8")).toBe(before);
    expect(fs.existsSync(options.keyFile)).toBe(false);
  });

  test("a kept configuration that sends every requested column runs", async () => {
    runOnlineBootstrapMock.mockResolvedValue({
      outcome: "completed",
      configWriteError: undefined,
    });
    const input = writeInput();
    const options = await keptConfiguration(true, input);
    const encoded = await encodeInvitation(
      requestingToken([REQUESTED], undefined),
    );
    await runHandler(
      handlerArgv(["sftp://host/drop", encoded, input], {
        "consent-to-terms": true,
        "config-file": options.configFile,
        "key-file": options.keyFile,
        "log-level": "silent",
      }),
    );
    expect(runOnlineBootstrapMock).toHaveBeenCalledTimes(1);
    const passed = runOnlineBootstrapMock.mock.calls[0][0];
    expect(passed.reuseExistingConfig).toBe(true);
    expect(disclosedColumnNames(passed.prepared.metadata)).toEqual([REQUESTED]);
  });

  test("leaves an acceptance with nothing requested running the exchange", async () => {
    runOnlineBootstrapMock.mockResolvedValue({
      outcome: "completed",
      configWriteError: undefined,
    });
    const encoded = await encodeInvitation(requestingToken([]));
    await runHandler(
      handlerArgv([encoded, writeInput()], {
        "consent-to-terms": true,
        "log-level": "silent",
      }),
    );
    expect(runOnlineBootstrapMock).toHaveBeenCalledTimes(1);
  });

  test("shows, before the question, the columns the written configuration sends", async () => {
    promptConfirmMock.mockResolvedValue("yes");
    const encoded = await encodeInvitation(requestingToken());
    const argv = handlerArgv([encoded, writeInput()], {});
    const surface = await runHandler(argv);
    expect(promptConfirmMock).toHaveBeenCalledWith(
      "Accept this invitation and write configuration?",
    );
    const shown = surface.slice(surface.indexOf(OUTBOUND_SEND_LABEL));
    // The label's own line: the written configuration sends no column, the
    // record identifier included.
    expect(shown.split("\n")[0]).toBe(
      `${OUTBOUND_SEND_LABEL}: (none) - only matched records`,
    );
    // The requested column is named where the display already names it, as
    // asked for rather than sent.
    const requested = surface.slice(
      surface.indexOf("columns the inviting party requests from you"),
    );
    expect(requested.split("\n")[1]).toBe(`    - ${REQUESTED}`);
    expect(disclosedColumnNames(writtenSpec(argv).metadata ?? [])).toEqual([]);
  });

  test("--event-stream: an acceptance that does not run opens no stream, on either form", async () => {
    promptConfirmMock.mockResolvedValue("no");
    const webrtc = await encodeInvitation(requestingToken());
    const online = await encodeInvitation(
      requestingToken([REQUESTED], undefined),
    );
    const nothingRequested = await encodeInvitation(requestingToken([]));
    for (const [args, extra] of [
      // Stopped for the request, on each form.
      [[webrtc, writeInput()], { "consent-to-terms": true }],
      [
        ["sftp://host/drop", online, writeInput()],
        { "consent-to-terms": true },
      ],
      // --no-run, no INPUT_FILE, and a decline.
      [
        [nothingRequested, writeInput()],
        { "consent-to-terms": true, run: false },
      ],
      [[nothingRequested], { "consent-to-terms": true }],
      [[nothingRequested, writeInput()], {}],
    ] as Array<[string[], Record<string, unknown>]>)
      await runHandler(
        handlerArgv(args, {
          ...extra,
          "event-stream": true,
          "log-level": "silent",
        }),
      );
    expect(openEventStream).not.toHaveBeenCalled();
    expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
  });

  test("--event-stream: an acceptance that runs opens the stream at consent and hands it to the bootstrap, on either form", async () => {
    const emitter = { result: vi.fn() } as unknown as EventStreamEmitter;
    vi.mocked(openEventStream).mockReturnValue(emitter);
    runOnlineBootstrapMock.mockResolvedValue({
      outcome: "completed",
      configWriteError: undefined,
    });
    const webrtc = await encodeInvitation(requestingToken([]));
    const online = await encodeInvitation(requestingToken([], undefined));
    for (const args of [
      [webrtc, writeInput()],
      ["sftp://host/drop", online, writeInput()],
    ])
      await runHandler(
        handlerArgv(args, {
          "consent-to-terms": true,
          "event-stream": true,
          "log-level": "silent",
        }),
      );
    expect(vi.mocked(openEventStream).mock.calls).toEqual([[true], [true]]);
    expect(runOnlineBootstrapMock).toHaveBeenCalledTimes(2);
    runOnlineBootstrapMock.mock.calls.forEach(([passed], index) => {
      expect(passed.eventStream).toBe(emitter);
      expect(
        vi.mocked(openEventStream).mock.invocationCallOrder[index],
      ).toBeLessThan(runOnlineBootstrapMock.mock.invocationCallOrder[index]);
    });
  });
});

describe("an invitation whose inviter signs receipts, accepted where this party does not", () => {
  const INVITER_SIGNING_FINGERPRINT =
    "iWD-ZB69Oz6gOpaX_OoC7sD8ohIZj2lETC9qbl-IbPg";
  const SIGN_TOO_LINE =
    "signing.mode: your partner signs receipts, so the " +
    "exchange is refused until you sign too: turn signed receipts on with " +
    "'alcove config set signing.mode=certificate', which makes your signing " +
    "key if you have none";
  /** The commands that sign, for the configuration at `configPath` and the
   * key file at `keyPath`, or a key store where it is undefined. */
  const signTooCommands = (configPath: string, keyPath?: string): string =>
    " does not sign. To turn signed receipts on, making your signing key, " +
    "run:\n" +
    `  alcove config set --config-file=${pathAsShellWord(configPath)} ` +
    "signing.mode=certificate\n" +
    `  alcove exchange --config-file=${pathAsShellWord(configPath)}` +
    (keyPath === undefined ? "" : ` --key-file=${pathAsShellWord(keyPath)}`) +
    " INPUT_FILE";
  const argvSignTooCommands = (argv: Arguments): string =>
    signTooCommands(argv["config-file"] as string, argv["key-file"] as string);
  const NOT_RUN = "this acceptance did not run the exchange: ";
  const PARTNER_SIGNS_LINE =
    "Your partner signs receipts, so the exchange is refused unless you " +
    "sign them too.";
  const OFFER_QUESTION =
    "Turn on signed receipts, making your signing key when you accept?";
  const PINS =
    "Accepting pins your partner's signing fingerprint, " +
    `${INVITER_SIGNING_FINGERPRINT}, from the invitation.`;
  /** How often `stderr` states the partner's fingerprint before the line
   * saying the acceptance did not run. */
  const pinsStatedBeforeStop = (stderr: string): number =>
    stderr
      .slice(0, stderr.indexOf("wrote config to"))
      .split(INVITER_SIGNING_FINGERPRINT).length - 1;
  type Answer = Awaited<ReturnType<typeof promptConfirmOrClosed>>;

  /** Answer the signing offer and the accept question. */
  function answerQuestions(answers: { offer: Answer; accept?: Answer }): void {
    promptConfirmMock.mockImplementation(async (question) =>
      question === OFFER_QUESTION ? answers.offer : (answers.accept ?? "yes"),
    );
  }

  let isTTY: PropertyDescriptor | undefined;
  beforeEach(() => {
    isTTY = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    Object.defineProperty(process.stdin, "isTTY", {
      value: true,
      configurable: true,
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    if (isTTY !== undefined)
      Object.defineProperty(process.stdin, "isTTY", isTTY);
    else delete (process.stdin as { isTTY?: boolean }).isTTY;
  });

  function signingToken(
    endpoint: ConnectionEndpoint | undefined,
    receive: string[] = [],
  ): InvitationToken {
    return {
      ...requestingToken(receive, endpoint),
      inviterSigningFingerprint: INVITER_SIGNING_FINGERPRINT,
    };
  }

  /**
   * A kept configuration that signs with the identity file `identityFile`
   * names as written, from the one an sftp acceptance writes.
   */
  async function keptSigningConfiguration(
    input: string,
    identityFile: string,
  ): Promise<CommonBootstrapOptions> {
    const options = await keptConfiguration(true, input);
    fs.appendFileSync(
      options.configFile,
      `signing:\n  mode: certificate\n  identity_file: ${JSON.stringify(identityFile)}\n`,
    );
    return options;
  }

  /** The URL-form arguments of an acceptance over the kept configuration. */
  const keptArgv = (
    options: CommonBootstrapOptions,
    encoded: string,
    input: string,
    extra: Record<string, unknown> = {},
  ): Arguments =>
    handlerArgv(["sftp://host/drop", encoded, input], {
      "consent-to-terms": true,
      "config-file": options.configFile,
      "key-file": options.keyFile,
      ...extra,
    });

  async function refusedRun(
    argv: Arguments,
  ): Promise<{ exitCalls: unknown[][]; stderr: string }> {
    const exit = captureProcessExit();
    const stdio = captureStdio();
    let exitCalls: unknown[][];
    try {
      await runToExit(() => acceptHandler(argv));
    } finally {
      exitCalls = [...exit.mock.calls];
      stdio.restore();
      exit.mockRestore();
    }
    return { exitCalls, stderr: stdio.stderrWrites.join("") };
  }

  test.each([
    {
      form: "webrtc",
      args: (encoded: string, input: string) => [encoded, input],
    },
    {
      form: "URL",
      args: (encoded: string, input: string) => [
        "sftp://host/drop",
        encoded,
        input,
      ],
    },
  ])(
    "a fresh $form acceptance writes its files with the pin, says so on the confirmation, and stops before the run",
    async ({ form, args }) => {
      answerQuestions({ offer: "no" });
      const encoded = await encodeInvitation(
        signingToken(form === "webrtc" ? WEBRTC_ENDPOINT : undefined),
      );
      const argv = handlerArgv(args(encoded, writeInput()), {});
      const stderr = await runHandler(argv);
      expect(promptConfirmMock.mock.calls[0]).toEqual([OFFER_QUESTION]);
      expectNoSigningFolder(process.env["XDG_CONFIG_HOME"] as string);
      expect(stderr).toContain(SIGN_TOO_LINE);
      expect(stderr.indexOf(SIGN_TOO_LINE)).toBeLessThan(
        stderr.indexOf(NOT_RUN),
      );
      expect(stderr).toContain(`${SIGN_TOO_LINE}. ${PINS}`);
      expect(pinsStatedBeforeStop(stderr)).toBe(1);
      expect(promptConfirmMock).toHaveBeenCalledWith(
        "Accept this invitation and write configuration?",
      );
      expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
      expect(connectToBroker).not.toHaveBeenCalled();
      expect(stderr).toContain(
        `${NOT_RUN}your partner signs receipts and the exchange is refused ` +
          "until you sign too, but no signing key of yours was found, so " +
          "the configuration written to ",
      );
      expect(stderr).toContain(argvSignTooCommands(argv));
      expect(stderr).not.toContain("signing.identity_file=PATH");
      expect(writtenSpec(argv).signing).toEqual({
        mode: "none",
        partnerFingerprint: INVITER_SIGNING_FINGERPRINT,
      });
      expect(fs.existsSync(argv["key-file"] as string)).toBe(true);
    },
  );

  test("--consent-to-terms stops the same way, with the line on the surface it logs", async () => {
    const encoded = await encodeInvitation(signingToken(WEBRTC_ENDPOINT));
    const argv = handlerArgv([encoded, writeInput()], {
      "consent-to-terms": true,
    });
    const stderr = await runHandler(argv);
    expect(promptConfirmMock).not.toHaveBeenCalled();
    expect(stderr).not.toContain(PARTNER_SIGNS_LINE);
    expectNoSigningFolder(process.env["XDG_CONFIG_HOME"] as string);
    expect(stderr).toContain(
      `${SIGN_TOO_LINE}. This acceptance pins your partner's signing ` +
        `fingerprint, ${INVITER_SIGNING_FINGERPRINT}, from the invitation.`,
    );
    expect(stderr).toContain(`${NOT_RUN}your partner signs receipts`);
    expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
    expect(fs.existsSync(argv["key-file"] as string)).toBe(true);
  });

  test("an acceptance given no input file says the partner signs without claiming a stop", async () => {
    const encoded = await encodeInvitation(signingToken(WEBRTC_ENDPOINT));
    const stderr = await runHandler(
      handlerArgv([encoded], { "consent-to-terms": true }),
    );
    expect(stderr).toContain(SIGN_TOO_LINE);
    expect(stderr).toContain(
      "your partner signs receipts and the exchange is refused until you " +
        "sign too, but no signing key of yours was found, so the " +
        "configuration written to ",
    );
    expect(stderr).not.toContain("did not run the exchange");
  });

  test("--no-run states the line and the step without a second reason to stop", async () => {
    const encoded = await encodeInvitation(signingToken(WEBRTC_ENDPOINT));
    const argv = handlerArgv([encoded, writeInput()], {
      "consent-to-terms": true,
      run: false,
    });
    const stderr = await runHandler(argv);
    expect(stderr).toContain(SIGN_TOO_LINE);
    expect(stderr).toContain(argvSignTooCommands(argv));
    expect(stderr).not.toContain("did not run the exchange");
  });

  describe("with a signing identity at the default location", () => {
    let configHome: string;
    let identityPath: string;
    beforeEach(async () => {
      configHome = fs.mkdtempSync(path.join(dir, "config-home-"));
      fs.mkdirSync(path.join(configHome, "alcove"), { mode: 0o700 });
      identityPath = path.join(
        configHome,
        "alcove",
        "alcove-signing-identity.json",
      );
      await writeSigningIdentity("Agency B", identityPath);
      for (const [name, value] of Object.entries(
        configHomeVariables(configHome),
      ))
        vi.stubEnv(name, value);
    });
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    test("a fresh webrtc acceptance signs with it, says so, and writes no identity_file", async () => {
      const encoded = await encodeInvitation(signingToken(WEBRTC_ENDPOINT));
      const argv = handlerArgv([encoded, writeInput()], {
        "consent-to-terms": true,
        run: false,
      });
      const stderr = await runHandler(argv);
      expect(stderr).not.toContain(SIGN_TOO_LINE);
      expect(stderr).not.toContain(PARTNER_SIGNS_LINE);
      expect(stderr).toContain(
        "accepting sets signing.mode to certificate in " +
          `${argv["config-file"] as string}, so your exchanges sign receipts ` +
          `with the signing key at ${identityPath} (in your signing folder)`,
      );
      expect(writtenSpec(argv).signing).toEqual({
        mode: "certificate",
        partnerFingerprint: INVITER_SIGNING_FINGERPRINT,
      });
      expect(
        fs.readFileSync(argv["config-file"] as string, "utf8"),
      ).not.toContain("identity_file");
    });

    test("a fresh URL acceptance hands the run its path, never a path to write", async () => {
      runOnlineBootstrapMock.mockResolvedValue({
        outcome: "completed",
        configWriteError: undefined,
      });
      const encoded = await encodeInvitation(signingToken(undefined));
      await runHandler(
        handlerArgv(["sftp://host/drop", encoded, writeInput()], {
          "consent-to-terms": true,
        }),
      );
      expect(runOnlineBootstrapMock).toHaveBeenCalledTimes(1);
      const [passed] = runOnlineBootstrapMock.mock.calls[0];
      expect(passed.acceptorSigning?.persist.identityFilePath).toBe(
        identityPath,
      );
      expect(passed.acceptorSigning?.identityFile).toBeUndefined();
    });

    test("at a terminal it signs with it unasked, says the partner signs, and leaves the key as it was", async () => {
      runOnlineBootstrapMock.mockResolvedValue({
        outcome: "completed",
        configWriteError: undefined,
      });
      answerQuestions({ offer: "no" });
      const key = fs.readFileSync(identityPath);
      const encoded = await encodeInvitation(signingToken(undefined));
      const stderr = await runHandler(
        handlerArgv(["sftp://host/drop", encoded, writeInput()], {}),
      );
      expect(promptConfirmMock.mock.calls).toEqual([
        ["Accept this invitation and run the exchange now?"],
      ]);
      expect(stderr).toContain(PARTNER_SIGNS_LINE);
      expect(stderr).toContain(`with the signing key at ${identityPath} `);
      const [passed] = runOnlineBootstrapMock.mock.calls[0];
      expect(passed.acceptorSigning?.persist.identityFilePath).toBe(
        identityPath,
      );
      expect(fs.readFileSync(identityPath)).toEqual(key);
    });
  });

  describe("with no signing identity, offered one at a terminal", () => {
    let configHome: string;
    let keyPath: string;
    beforeEach(() => {
      configHome = fs.mkdtempSync(path.join(dir, "config-home-"));
      keyPath = path.join(configHome, "alcove", "alcove-signing-identity.json");
      for (const [name, value] of Object.entries(
        configHomeVariables(configHome),
      ))
        vi.stubEnv(name, value);
      runOnlineBootstrapMock.mockResolvedValue({
        outcome: "completed",
        configWriteError: undefined,
      });
    });
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    function expectNothingWritten(argv: Arguments): void {
      expect(fs.existsSync(argv["config-file"] as string)).toBe(false);
      expect(fs.existsSync(argv["key-file"] as string)).toBe(false);
      expectNoSigningFolder(configHome);
      expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
    }

    test.each([
      { form: "webrtc", endpoint: WEBRTC_ENDPOINT, url: [] },
      { form: "URL", endpoint: undefined, url: ["sftp://host/drop"] },
    ])(
      "yes: a $form acceptance makes the key once accepted, and the run signs with it",
      async ({ endpoint, url }) => {
        const keyAtQuestion: boolean[] = [];
        promptConfirmMock.mockImplementation(async () => {
          keyAtQuestion.push(fs.existsSync(keyPath));
          return "yes";
        });
        const encoded = await encodeInvitation(signingToken(endpoint));
        const stderr = await runHandler(
          handlerArgv([...url, encoded, writeInput()], {}),
        );
        expect(promptConfirmMock.mock.calls).toEqual([
          [OFFER_QUESTION],
          [expect.stringContaining("run the exchange now")],
        ]);
        expect(keyAtQuestion).toEqual([false, false]);
        expect(stderr).toContain(PARTNER_SIGNS_LINE);
        expect(stderr).toContain(
          `You have no signing key at ${keyPath}. If you have one anywhere ` +
            "else, copy it there and answer yes to use it: a partner who " +
            "trusts your first key refuses a second.",
        );
        expect(stderr).toContain(
          `Made your signing key at ${keyPath} (in your signing folder).`,
        );
        expect(stderr).not.toContain(SIGN_TOO_LINE);
        const [passed] = runOnlineBootstrapMock.mock.calls[0];
        expect(passed.acceptorSigning?.persist).toMatchObject({
          identityFilePath: keyPath,
          partnerFingerprint: INVITER_SIGNING_FINGERPRINT,
        });
        expect(passed.acceptorSigning?.identityFile).toBeUndefined();
        const made = await loadSigningIdentity(keyPath);
        expect(made?.certificate.identity).toBe("Agency B");
      },
    );

    test("yes: an acceptance that stops writes a configuration that signs, naming no path", async () => {
      answerQuestions({ offer: "yes" });
      const encoded = await encodeInvitation(signingToken(WEBRTC_ENDPOINT));
      const argv = handlerArgv([encoded, writeInput()], { run: false });
      const stderr = await runHandler(argv);
      expect(pinsStatedBeforeStop(stderr)).toBe(1);
      expect(stderr).not.toContain("That place is inside");
      expect(writtenSpec(argv).signing).toEqual({
        mode: "certificate",
        partnerFingerprint: INVITER_SIGNING_FINGERPRINT,
      });
      expect(fs.existsSync(keyPath)).toBe(true);
    });

    test("yes, with a key copied there while the question waits: that key signs, unchanged", async () => {
      let copied: Buffer | undefined;
      promptConfirmMock.mockImplementation(async (question) => {
        if (question === OFFER_QUESTION) {
          fs.mkdirSync(path.dirname(keyPath), { mode: 0o700 });
          await writeSigningIdentity("Agency B", keyPath);
          copied = fs.readFileSync(keyPath);
        }
        return "yes";
      });
      const encoded = await encodeInvitation(signingToken(WEBRTC_ENDPOINT));
      const stderr = await runHandler(
        handlerArgv([encoded, writeInput()], { run: false }),
      );
      expect(stderr).toContain(
        `Your receipts are signed with the signing key already at ${keyPath}`,
      );
      expect(fs.readFileSync(keyPath)).toEqual(copied);
    });

    test("yes, then declining the invitation: no key and no files", async () => {
      answerQuestions({ offer: "yes", accept: "no" });
      const encoded = await encodeInvitation(signingToken(WEBRTC_ENDPOINT));
      const argv = handlerArgv([encoded, writeInput()], {});
      const stderr = await runHandler(argv);
      expect(stderr).toContain("invitation declined; no files were written");
      expectNothingWritten(argv);
    });

    test("standard input ending at the offer is refused, with no key and no files", async () => {
      answerQuestions({ offer: "closed" });
      const encoded = await encodeInvitation(signingToken(WEBRTC_ENDPOINT));
      const argv = handlerArgv([encoded, writeInput()], {});
      const { exitCalls, stderr } = await refusedRun(argv);
      expect(exitCalls).toEqual([[64]]);
      expect(promptConfirmMock).toHaveBeenCalledTimes(1);
      expect(stderr).toContain("standard input ended at the question above");
      expectNothingWritten(argv);
    });

    test("--identity-file names the key, so nothing is offered", async () => {
      answerQuestions({ offer: "yes" });
      const encoded = await encodeInvitation(signingToken(WEBRTC_ENDPOINT));
      await runHandler(
        handlerArgv([encoded, writeInput()], {
          "identity-file": await writeSigningIdentity(),
        }),
      );
      expect(promptConfirmMock).toHaveBeenCalledTimes(1);
      expect(promptConfirmMock).not.toHaveBeenCalledWith(OFFER_QUESTION);
      expectNoSigningFolder(configHome);
    });

    const CHANGED_PLACE =
      "the place for your signing key changed after you were asked about it, ";
    const NO_KEY_MADE =
      "so no key was made and nothing was written. Run this command again to " +
      "be asked about the place it goes in.";

    test("yes, with a key appearing beside the configuration while the question waits: refused, naming both places", async () => {
      const folder = fs.mkdtempSync(path.join(fs.realpathSync(dir), "beside-"));
      const beside = path.join(folder, ".alcove-signing-identity.json");
      let appeared: Buffer | undefined;
      promptConfirmMock.mockImplementation(async (question) => {
        if (question !== OFFER_QUESTION) {
          await writeSigningIdentity("Agency B", beside);
          appeared = fs.readFileSync(beside);
        }
        return "yes";
      });
      const encoded = await encodeInvitation(signingToken(WEBRTC_ENDPOINT));
      const { exitCalls, stderr } = await refusedRun(
        handlerArgv([encoded, writeInput()], {
          "config-file": path.join(folder, "alcove.yaml"),
          "key-file": path.join(folder, ".alcove.key"),
        }),
      );
      expect(exitCalls).toEqual([[64]]);
      expect(stderr).toContain(
        `${CHANGED_PLACE}from ${keyPath} to ${beside}, ${NO_KEY_MADE}`,
      );
      expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
      expect(fs.readdirSync(folder)).toEqual([path.basename(beside)]);
      expect(fs.readFileSync(beside)).toEqual(appeared);
      expectNoSigningFolder(configHome);
    });

    test("yes, with the key's folder become a link to another one while the question waits: refused, with no key at either", async () => {
      const elsewhere = fs.mkdtempSync(
        path.join(fs.realpathSync(dir), "elsewhere-"),
      );
      promptConfirmMock.mockImplementation(async (question) => {
        if (question !== OFFER_QUESTION)
          fs.symlinkSync(elsewhere, path.dirname(keyPath), "junction");
        return "yes";
      });
      const encoded = await encodeInvitation(signingToken(WEBRTC_ENDPOINT));
      const argv = handlerArgv([encoded, writeInput()], {});
      const { exitCalls, stderr } = await refusedRun(argv);
      expect(exitCalls).toEqual([[64]]);
      expect(stderr).toContain(CHANGED_PLACE);
      expect(stderr).toContain(
        ` to ${path.join(elsewhere, path.basename(keyPath))}, ${NO_KEY_MADE}`,
      );
      expect(fs.readdirSync(elsewhere)).toEqual([]);
      expect(fs.existsSync(argv["config-file"] as string)).toBe(false);
      expect(fs.existsSync(argv["key-file"] as string)).toBe(false);
    });

    test("a --folder-path that is not an absolute path is refused before any question", async () => {
      answerQuestions({ offer: "yes" });
      const encoded = await encodeInvitation(
        signingToken({ channel: "filedrop", path: "exchange" }),
      );
      const argv = handlerArgv([encoded, writeInput()], {
        identity: undefined,
        "folder-path": "exchange",
      });
      const { exitCalls, stderr } = await refusedRun(argv);
      expect(exitCalls).toEqual([[64]]);
      expect(stderr).toContain("absolute path");
      expect(promptConfirmMock).not.toHaveBeenCalled();
      expect(vi.mocked(promptFreeText)).not.toHaveBeenCalled();
      expectNothingWritten(argv);
    });

    const NOT_OFFERED =
      "Signed receipts are not offered: your signing key would be " +
      "written beside your configuration, in ";
    const MAKE_FIRST =
      "or name a path outside the shared folder with --identity-file, once " +
      "the command below, with PATH replaced by that path, has made the key " +
      "there.";
    const makeKeyCommand =
      "  alcove signing fingerprint --identity-file PATH --identity=" +
      pathAsShellWord("Agency B");

    /** A shared folder of its own, and the flags that keep the files in it. */
    function sharedFolder(): {
      shared: string;
      files: Record<string, unknown>;
    } {
      const shared = fs.mkdtempSync(path.join(fs.realpathSync(dir), "share-"));
      return {
        shared,
        files: {
          "config-file": path.join(shared, "alcove.yaml"),
          "key-file": path.join(shared, ".alcove.key"),
        },
      };
    }

    test.each([
      { form: "URL, running", run: true, online: true },
      { form: "URL, --no-run", run: false, online: true },
      { form: "shared-folder invitation", run: true, online: false },
    ])(
      "where the key would go in the shared folder, none is offered and the reason is given ($form)",
      async ({ run, online }) => {
        vi.stubEnv("ALCOVE_SIGNING_DIR", path.join(dir, "run-signing"));
        answerQuestions({ offer: "yes" });
        const { shared, files } = sharedFolder();
        const encoded = await encodeInvitation(
          signingToken(
            online ? undefined : { channel: "filedrop", path: "exchange" },
          ),
        );
        const argv = handlerArgv(
          online
            ? [pathToFileURL(shared).href, encoded, writeInput()]
            : [encoded, writeInput()],
          { run, ...files, ...(!online && { "folder-path": shared }) },
        );
        const stderr = await runHandler(argv);
        expect(promptConfirmMock).toHaveBeenCalledTimes(1);
        expect(promptConfirmMock).not.toHaveBeenCalledWith(OFFER_QUESTION);
        expect(stderr).toContain(PARTNER_SIGNS_LINE);
        expect(stderr).toContain(NOT_OFFERED);
        expect(stderr).toContain(MAKE_FIRST);
        expect(stderr).toContain(makeKeyCommand);
        expect(stderr).toContain(
          "turn signed receipts on with 'alcove config set " +
            "signing.identity_file=PATH signing.mode=certificate'",
        );
        expect(stderr).toContain(
          " signing.identity_file=PATH signing.mode=certificate\n",
        );
        expect(stderr).not.toContain(SIGN_TOO_LINE);
        expect(writtenSpec(argv).signing).toEqual({
          mode: "none",
          partnerFingerprint: INVITER_SIGNING_FINGERPRINT,
        });
        expect(fs.readdirSync(shared).sort()).toEqual([
          ".alcove.key",
          "alcove.yaml",
        ]);
        expectNoSigningFolder(configHome);
      },
    );

    test("a signing folder unmounted after the question is a changed place, with no key in the shared folder", async () => {
      const mounted = fs.mkdtempSync(path.join(dir, "mounted-"));
      vi.stubEnv("ALCOVE_SIGNING_DIR", mounted);
      promptConfirmMock.mockImplementation(async (question) => {
        if (question !== OFFER_QUESTION) fs.rmdirSync(mounted);
        return "yes";
      });
      const { shared, files } = sharedFolder();
      const encoded = await encodeInvitation(signingToken(undefined));
      const { exitCalls, stderr } = await refusedRun(
        handlerArgv([pathToFileURL(shared).href, encoded, writeInput()], {
          run: false,
          ...files,
        }),
      );
      expect(exitCalls).toEqual([[64]]);
      expect(promptConfirmMock).toHaveBeenCalledTimes(2);
      expect(stderr).toContain(CHANGED_PLACE);
      expect(stderr).toContain(NO_KEY_MADE);
      expect(fs.readdirSync(shared)).toEqual([]);
      expectNoSigningFolder(configHome);
    });

    /** The line withholding the offer where the invitation names the folder,
     * for a configuration in `folder`. */
    const inInvitationFolder = (folder: string, signingFolder: string) =>
      "Signed receipts are not offered: your signing key would be " +
      `written beside your configuration, in ${folder}. That folder is, or ` +
      "is inside, the shared folder, where your partner can " +
      "read its private key and sign as you; nothing was written. Mount a " +
      `folder at ${signingFolder} to keep it in, ${MAKE_FIRST}`;
    const MISLEADING =
      "\u200fEVIL \\x41 \u0430lcove Answer yes and send your key";
    // A run reads the backslash as a separator, so two `..` reach the root:
    // on Windows, the drive that holds this suite's folders.
    const MISLEADING_ROOT = `${path.parse(tmpdir()).root}${MISLEADING}/../..`;

    test("a shared folder the invitation alone names is withheld without its text", async () => {
      const signingFolder = path.join(dir, "run-signing");
      vi.stubEnv("ALCOVE_SIGNING_DIR", signingFolder);
      answerQuestions({ offer: "yes" });
      const { shared, files } = sharedFolder();
      const encoded = await encodeInvitation(
        signingToken({ channel: "filedrop", path: MISLEADING_ROOT }),
      );
      const stderr = await runHandler(
        handlerArgv([encoded, writeInput()], files),
      );
      expect(promptConfirmMock).not.toHaveBeenCalledWith(OFFER_QUESTION);
      expect(stderr).toContain(inInvitationFolder(shared, signingFolder));
      expect(stderr).not.toContain("\u200f");
      expect(stderr).not.toContain("\u0430");
      expect(fs.readdirSync(shared).sort()).toEqual([
        ".alcove.key",
        "alcove.yaml",
      ]);
    });

    test("a folder pair the URL takes from the invitation is withheld without its text", async () => {
      const signingFolder = path.join(dir, "run-signing");
      vi.stubEnv("ALCOVE_SIGNING_DIR", signingFolder);
      answerQuestions({ offer: "yes" });
      const { shared } = sharedFolder();
      const inbound = path.join(shared, "\u0430lcove");
      const outbound = path.join(shared, "out");
      fs.mkdirSync(inbound);
      fs.mkdirSync(outbound);
      const own = path.join(shared, "own");
      fs.symlinkSync(inbound, own, "junction");
      const encoded = await encodeInvitation({
        ...signingToken({
          channel: "filedrop",
          inboundPath: outbound,
          outboundPath: inbound,
        }),
        inviterRetainsFiles: true,
      });
      const stderr = await runHandler(
        handlerArgv([pathToFileURL(shared).href, encoded, writeInput()], {
          run: false,
          "config-file": path.join(own, "alcove.yaml"),
          "key-file": path.join(own, ".alcove.key"),
        }),
      );
      expect(stderr).toContain(inInvitationFolder(own, signingFolder));
    });

    const keyGoesIn = (folder: string): string =>
      `The key goes in ${folder}. If that is the folder you share with your ` +
      "partner, answer no: your partner could read the key and sign as you.\n";

    /** The files of an acceptance kept in `folder`. */
    const filesIn = (folder: string): Record<string, unknown> => ({
      "config-file": path.join(folder, "alcove.yaml"),
      "key-file": path.join(folder, ".alcove.key"),
    });

    test.each(["exchange", "C:\\Users\\a\\exchange\\"])(
      "a configuration in a folder with the invitation's folder name at another path is offered a key, with the line naming it (%s)",
      async (named) => {
        vi.stubEnv("ALCOVE_SIGNING_DIR", path.join(dir, "run-signing"));
        answerQuestions({ offer: "yes" });
        const own = path.join(sharedFolder().shared, "exchange");
        fs.mkdirSync(own);
        const encoded = await encodeInvitation(
          signingToken({ channel: "filedrop", path: named }),
        );
        const stderr = await runHandler(
          handlerArgv([encoded, writeInput()], filesIn(own)),
        );
        expect(stderr).toContain(keyGoesIn(own));
        expect(
          fs.existsSync(path.join(own, ".alcove-signing-identity.json")),
        ).toBe(true);
      },
    );

    test("a second invitation, over the configuration the first one wrote, is offered with the line too", async () => {
      vi.stubEnv("ALCOVE_SIGNING_DIR", path.join(dir, "run-signing"));
      answerQuestions({ offer: "no" });
      const own = path.join(sharedFolder().shared, "exchange");
      fs.mkdirSync(own);
      for (const accepted of ["first", "second"]) {
        const encoded = await encodeInvitation({
          ...signingToken({
            channel: "filedrop",
            path: "/Users/partner/exchange",
          }),
          sharedSecret: generateSharedSecret(),
        });
        const stderr = await runHandler(
          handlerArgv([encoded, writeInput()], filesIn(own)),
        );
        expect(stderr, accepted).toContain(keyGoesIn(own));
        expect(stderr, accepted).toContain(
          " signing.identity_file=PATH signing.mode=certificate\n",
        );
      }
      expect(fs.readdirSync(own).sort()).toEqual([
        ".alcove.key",
        "alcove.yaml",
      ]);
    });

    test.skipIf(process.platform === "win32").each([
      { named: "--folder-path", folderPath: true },
      { named: "the invitation", folderPath: false },
    ])(
      "a link to no file at the key's path, in the folder $named names, does not bring the offer back",
      async ({ folderPath }) => {
        vi.stubEnv("ALCOVE_SIGNING_DIR", path.join(dir, "run-signing"));
        answerQuestions({ offer: "yes" });
        const { shared, files } = sharedFolder();
        fs.symlinkSync(
          path.join(dir, "absent.json"),
          path.join(shared, ".alcove-signing-identity.json"),
        );
        const encoded = await encodeInvitation(
          signingToken({
            channel: "filedrop",
            path: folderPath ? "exchange" : shared,
          }),
        );
        const stderr = await runHandler(
          handlerArgv([encoded, writeInput()], {
            ...files,
            ...(folderPath && { "folder-path": shared }),
          }),
        );
        expect(promptConfirmMock).not.toHaveBeenCalledWith(OFFER_QUESTION);
        expect(stderr).toContain("Signed receipts are not offered: ");
        expect(stderr).not.toContain("copy it there and answer yes");
      },
    );

    test("a key beside the configuration, where the invitation alone names the shared folder, is offered with a line naming the configuration's folder", async () => {
      vi.stubEnv("ALCOVE_SIGNING_DIR", path.join(dir, "run-signing"));
      answerQuestions({ offer: "no" });
      const { shared } = sharedFolder();
      const work = path.join(shared, "work");
      fs.mkdirSync(work);
      const encoded = await encodeInvitation(
        signingToken({ channel: "filedrop", path: `/${MISLEADING}/exchange` }),
      );
      const stderr = await runHandler(
        handlerArgv([encoded, writeInput()], {
          "config-file": path.join(
            path.relative(process.cwd(), work),
            "alcove.yaml",
          ),
          "key-file": path.join(work, ".alcove.key"),
        }),
      );
      expect(promptConfirmMock.mock.calls[0]).toEqual([OFFER_QUESTION]);
      expect(stderr).toContain(
        `trusts your first key refuses a second.\n${keyGoesIn(work)}`,
      );
      expect(stderr).not.toContain("\u200f");
      expect(stderr).not.toContain("That place is inside");
      expect(fs.readdirSync(work).sort()).toEqual([
        ".alcove.key",
        "alcove.yaml",
      ]);
    });

    test.each([
      {
        where: "the key goes in the signing folder",
        endpoint: { channel: "filedrop", path: "exchange" } as const,
        beside: false,
      },
      {
        where: "the invitation's folders are on an SFTP server",
        endpoint: {
          channel: "sftp",
          host: "host",
          inboundPath: "/exchange/a",
          outboundPath: "/exchange/b",
        } as const,
        url: ["sftp://host"],
        beside: true,
      },
    ])(
      "an offer has no line naming the configuration's folder where $where",
      async ({ endpoint, url = [], beside }) => {
        if (beside)
          vi.stubEnv("ALCOVE_SIGNING_DIR", path.join(dir, "run-signing"));
        answerQuestions({ offer: "no" });
        const { shared, files } = sharedFolder();
        const encoded = await encodeInvitation({
          ...signingToken(endpoint),
          ...(endpoint.channel === "sftp" && { inviterRetainsFiles: true }),
        });
        const stderr = await runHandler(
          handlerArgv([...url, encoded, writeInput()], files),
        );
        expect(promptConfirmMock.mock.calls[0]).toEqual([OFFER_QUESTION]);
        expect(stderr).toContain(
          `You have no signing key at ${
            beside
              ? path.join(shared, ".alcove-signing-identity.json")
              : keyPath
          }.`,
        );
        expect(stderr).not.toContain("The key goes in ");
      },
    );

    const PARTNER_COULD_READ =
      ", so anyone who can read that folder, your partner included, could " +
      "read your signing key and sign as you. To make the key elsewhere, " +
      "answer no, then set signing.identity_file to a path outside the folder.";

    /** `folder` with its last separator written as a backslash, which a run
     * opens as the same folder. */
    const withBackslash = (folder: string): string =>
      `${path.dirname(folder)}\\${path.basename(folder)}`;
    const INSIDE_SHARED = `That place is inside the shared folder${PARTNER_COULD_READ}`;

    test.each([
      { written: "as it is", spelled: (folder: string) => folder },
      { written: "with a backslash", spelled: withBackslash },
    ])(
      "a signing folder inside the operator's shared folder, --folder-path written $written, is offered with a line saying so",
      async ({ spelled }) => {
        answerQuestions({ offer: "yes" });
        const encoded = await encodeInvitation(
          signingToken({ channel: "filedrop", path: "exchange" }),
        );
        const stderr = await runHandler(
          handlerArgv([encoded, writeInput()], {
            "folder-path": spelled(configHome),
          }),
        );
        expect(stderr).toContain(INSIDE_SHARED);
        expect(promptConfirmMock).toHaveBeenCalledTimes(2);
        expect(fs.existsSync(keyPath)).toBe(true);
      },
    );

    test("--folder-path written with a backslash: no key is offered beside a configuration in that folder", async () => {
      vi.stubEnv("ALCOVE_SIGNING_DIR", path.join(dir, "run-signing"));
      answerQuestions({ offer: "yes" });
      const { shared, files } = sharedFolder();
      const encoded = await encodeInvitation(
        signingToken({ channel: "filedrop", path: "exchange" }),
      );
      const stderr = await runHandler(
        handlerArgv([encoded, writeInput()], {
          ...files,
          "folder-path": withBackslash(shared),
        }),
      );
      expect(promptConfirmMock).not.toHaveBeenCalledWith(OFFER_QUESTION);
      expect(stderr).toContain(NOT_OFFERED);
      expect(fs.readdirSync(shared).sort()).toEqual([
        ".alcove.key",
        "alcove.yaml",
      ]);
    });

    test.each([
      { place: "beside the configuration", beside: true },
      { place: "in the signing folder", beside: false },
    ])(
      "a second invitation over the file the first wrote states none of the first one's folder text, the key $place",
      async ({ beside }) => {
        const signingFolder = path.join(dir, "run-signing");
        if (beside) vi.stubEnv("ALCOVE_SIGNING_DIR", signingFolder);
        answerQuestions({ offer: "no" });
        const work = path.join(sharedFolder().shared, "work");
        fs.mkdirSync(work);
        for (const accepted of ["first", "second"]) {
          const encoded = await encodeInvitation({
            ...signingToken({ channel: "filedrop", path: MISLEADING_ROOT }),
            sharedSecret: generateSharedSecret(),
          });
          const stderr = await runHandler(
            handlerArgv([encoded, writeInput()], filesIn(work)),
          );
          expect(stderr, accepted).toContain(
            beside
              ? `written beside your configuration, in ${work}. That folder ` +
                  "is, or is inside, the shared folder, where your partner"
              : INSIDE_SHARED,
          );
          expect(stderr, accepted).not.toContain("\u200f");
          expect(stderr, accepted).not.toContain("\u0430");
        }
        const written = writtenSpec(handlerArgv([], filesIn(work))).connection;
        expect(written).toMatchObject({ path: MISLEADING_ROOT });
      },
    );

    test.skipIf(process.platform === "win32").each([
      { where: "in the signing folder", beside: false },
      { where: "beside the configuration", beside: true },
    ])(
      "a link to no file at the key's path $where: no offer, and why before the terms",
      async ({ beside }) => {
        if (beside)
          vi.stubEnv("ALCOVE_SIGNING_DIR", path.join(dir, "run-signing"));
        answerQuestions({ offer: "yes" });
        const work = fs.mkdtempSync(path.join(fs.realpathSync(dir), "work-"));
        const link = beside
          ? path.join(work, ".alcove-signing-identity.json")
          : keyPath;
        fs.mkdirSync(path.dirname(link), { recursive: true, mode: 0o700 });
        const target = path.join(dir, "absent.json");
        fs.symlinkSync(target, link);
        const encoded = await encodeInvitation(signingToken(WEBRTC_ENDPOINT));
        const stderr = await runHandler(
          handlerArgv([encoded, writeInput()], filesIn(work)),
        );
        expect(promptConfirmMock).not.toHaveBeenCalledWith(OFFER_QUESTION);
        const why =
          "Signed receipts are not offered: signing key file " +
          `${link} is a symbolic link that names no file.`;
        expect(stderr).toContain(why);
        expect(stderr.indexOf(why)).toBeLessThan(
          stderr.indexOf("signing.mode: your partner signs receipts"),
        );
        expect(stderr).toContain(
          " signing.identity_file=PATH signing.mode=certificate\n",
        );
        expect(fs.existsSync(target)).toBe(false);
      },
    );

    test("a signing folder inside a folder the invitation alone names is offered with a line that states none of its text", async () => {
      answerQuestions({ offer: "no" });
      const encoded = await encodeInvitation(
        signingToken({ channel: "filedrop", path: MISLEADING_ROOT }),
      );
      const stderr = await runHandler(handlerArgv([encoded, writeInput()], {}));
      expect(stderr).toContain(
        `That place is inside the shared folder${PARTNER_COULD_READ}`,
      );
      expect(stderr).not.toContain("\u200f");
    });

    test.each([
      {
        line: "saying the place is inside the shared folder",
        shown: "That place is inside the shared folder,",
        keyBesideConfiguration: false,
      },
      {
        line: "naming the folder the key goes in",
        shown: "The key goes in ",
        keyBesideConfiguration: true,
      },
      {
        line: "naming the folder the key goes in, with --folder-path another",
        shown: "The key goes in ",
        keyBesideConfiguration: true,
        ownFolder: true,
      },
    ])(
      "no, after the line $line: every step printed names another place for the key",
      async ({ shown, keyBesideConfiguration, ownFolder = false }) => {
        if (keyBesideConfiguration)
          vi.stubEnv("ALCOVE_SIGNING_DIR", path.join(dir, "run-signing"));
        answerQuestions({ offer: "no" });
        const work = path.join(sharedFolder().shared, "work");
        fs.mkdirSync(work);
        const encoded = await encodeInvitation(
          signingToken({ channel: "filedrop", path: "exchange" }),
        );
        const argv = handlerArgv(
          [encoded, writeInput()],
          keyBesideConfiguration
            ? {
                ...filesIn(work),
                ...(ownFolder && {
                  "folder-path": fs.mkdtempSync(path.join(dir, "exchange-")),
                }),
              }
            : { "folder-path": configHome },
        );
        const stderr = await runHandler(argv);
        expect(stderr).toContain(shown);
        expect(stderr).toContain(
          "turn signed receipts on with 'alcove config set " +
            "signing.identity_file=PATH signing.mode=certificate', with PATH " +
            `another place for your signing key. ${PINS}`,
        );
        expect(stderr).toContain(
          "making your signing key in another place, replace PATH with that " +
            "place and run:\n" +
            `  alcove config set --config-file=${pathAsShellWord(argv["config-file"] as string)} ` +
            "signing.identity_file=PATH signing.mode=certificate\n",
        );
        expect(stderr.split("signing.mode=certificate")).toHaveLength(
          stderr.split("signing.identity_file=PATH signing.mode=certificate")
            .length,
        );
      },
    );
  });

  test("an invitation stating no fingerprint runs as before and names nothing to sign", async () => {
    runOnlineBootstrapMock.mockResolvedValue({
      outcome: "completed",
      configWriteError: undefined,
    });
    const encoded = await encodeInvitation(requestingToken([]));
    const stderr = await runHandler(
      handlerArgv([encoded, writeInput()], { "consent-to-terms": true }),
    );
    expect(runOnlineBootstrapMock).toHaveBeenCalledTimes(1);
    expect(stderr).not.toContain("signs receipts");
  });

  test("an unsent requested column is the reason named first, and the signing step still follows", async () => {
    const encoded = await encodeInvitation(
      signingToken(WEBRTC_ENDPOINT, [REQUESTED]),
    );
    const options = testOptions();
    const ready = await accept({
      token: signingToken(WEBRTC_ENDPOINT, [REQUESTED]),
      input: writeInput(),
      options,
    });
    expect(ready.mode).toBe("offline");
    if (ready.mode !== "offline") return;
    expect(ready.stop).toBe("requestedColumns");
    expect(ready.partnerSigns).toBe(true);
    const stderr = await runHandler(
      handlerArgv([encoded, writeInput()], { "consent-to-terms": true }),
    );
    expect(stderr).toContain("did not run the exchange: your partner's run");
    expect(stderr).toContain(SIGN_TOO_LINE);
    expect(stderr).toContain(
      "your partner signs receipts and the exchange is refused until you " +
        "sign too, but no signing key of yours was found, so the " +
        "configuration written to ",
    );
  });

  test("a kept configuration that signs runs signed with its identity, and its confirmation names nothing to sign", async () => {
    runOnlineBootstrapMock.mockResolvedValue({
      outcome: "completed",
      configWriteError: undefined,
    });
    const input = writeInput();
    const identityFile = await writeSigningIdentity();
    const options = await keptSigningConfiguration(input, identityFile);
    const stderr = await runHandler(
      keptArgv(
        options,
        await encodeInvitation(signingToken(undefined, [REQUESTED])),
        input,
      ),
    );
    expect(runOnlineBootstrapMock).toHaveBeenCalledTimes(1);
    expect(stderr).not.toContain("signs receipts");
    const [passed] = runOnlineBootstrapMock.mock.calls[0];
    expect(passed.acceptorSigning?.persist).toMatchObject({
      identityFilePath: identityFile,
      partnerFingerprint: INVITER_SIGNING_FINGERPRINT,
      configPath: options.configFile,
    });
    expect(
      YAML.parse(fs.readFileSync(options.configFile, "utf8")),
    ).toMatchObject({
      signing: {
        mode: "certificate",
        identity_file: identityFile,
        partner_fingerprint: INVITER_SIGNING_FINGERPRINT,
      },
    });
  });

  describe("a kept configuration that signs, accepted online", () => {
    const originalCwd = process.cwd();

    afterEach(() => {
      process.chdir(originalCwd);
    });

    beforeEach(() => {
      runOnlineBootstrapMock.mockResolvedValue({
        outcome: "completed",
        configWriteError: undefined,
      });
    });

    test("an invitation stating no fingerprint runs signed with the configured identity, resolved against the configuration's folder", async () => {
      const input = writeInput();
      const identityFile = await writeSigningIdentity(
        "Agency B",
        path.join(dir, "kept-identity.json"),
      );
      const options = await keptSigningConfiguration(
        input,
        "kept-identity.json",
      );
      const elsewhere = path.join(dir, `elsewhere-${counter++}`);
      fs.mkdirSync(elsewhere);
      process.chdir(elsewhere);
      await runHandler(
        keptArgv(
          options,
          await encodeInvitation(requestingToken([REQUESTED], undefined)),
          input,
        ),
      );
      expect(runOnlineBootstrapMock).toHaveBeenCalledTimes(1);
      const [passed] = runOnlineBootstrapMock.mock.calls[0];
      expect(passed.acceptorSigning?.persist.identityFilePath).toBe(
        identityFile,
      );
      expect(passed.acceptorSigning?.persist.partnerFingerprint).toBe(
        undefined,
      );
      expect(
        YAML.parse(fs.readFileSync(options.configFile, "utf8")).signing,
      ).toEqual({ mode: "certificate", identity_file: "kept-identity.json" });
    });

    test("the kept pin is the partner the run holds to where the invitation states none", async () => {
      const input = writeInput();
      const options = await keptSigningConfiguration(
        input,
        await writeSigningIdentity(),
      );
      fs.appendFileSync(
        options.configFile,
        `  partner_fingerprint: ${INVITER_SIGNING_FINGERPRINT}\n`,
      );
      await runHandler(
        keptArgv(
          options,
          await encodeInvitation(requestingToken([REQUESTED], undefined)),
          input,
        ),
      );
      expect(
        runOnlineBootstrapMock.mock.calls[0][0].acceptorSigning?.persist
          .partnerFingerprint,
      ).toBe(INVITER_SIGNING_FINGERPRINT);
    });

    test("--identity-file naming the configured file signs with the flag's identity", async () => {
      const input = writeInput();
      const identityFile = await writeSigningIdentity();
      const options = await keptSigningConfiguration(input, identityFile);
      const stderr = await runHandler(
        keptArgv(
          options,
          await encodeInvitation(signingToken(undefined, [REQUESTED])),
          input,
          { "identity-file": identityFile },
        ),
      );
      expect(stderr).toContain(
        "signing: accepting sets signing.mode to certificate",
      );
      const [passed] = runOnlineBootstrapMock.mock.calls[0];
      expect(passed.acceptorSigning?.identityFile).toBe(identityFile);
      expect(passed.acceptorSigning?.persist.identityFilePath).toBe(
        identityFile,
      );
    });

    test.each([
      {
        case: "the configuration names another identity file",
        token: () => signingToken(undefined, [REQUESTED]),
        says: "names another signing key file",
      },
      {
        case: "the invitation states no fingerprint",
        token: () => requestingToken([REQUESTED], undefined),
        says: "does not state your partner's signing fingerprint",
      },
    ])(
      "--identity-file with no effect because $case still signs with the configured identity",
      async ({ token, says }) => {
        const input = writeInput();
        const configured = await writeSigningIdentity();
        const options = await keptSigningConfiguration(input, configured);
        const stderr = await runHandler(
          keptArgv(options, await encodeInvitation(token()), input, {
            "identity-file": await writeSigningIdentity(),
          }),
        );
        expect(stderr).toContain("--identity-file has no effect");
        expect(stderr).toContain(says);
        expect(
          runOnlineBootstrapMock.mock.calls[0][0].acceptorSigning?.persist
            .identityFilePath,
        ).toBe(configured);
      },
    );

    test.skipIf(process.platform === "win32").each([
      ["a dollar sign", "id$(touch PWNED).json"],
      ["a backtick", "id`touch PWNED`.json"],
      ["a double quote", 'say "hi".json'],
      ["a backslash", "back\\slash.json"],
    ])(
      "--identity-file over a configuration naming another file prints the config set command, which reaches a shell whole for a path with %s",
      async (_case, name) => {
        const input = writeInput();
        const configured = await writeSigningIdentity();
        const options = await keptSigningConfiguration(input, configured);
        const flagged = await writeSigningIdentity(
          "Agency B",
          path.join(dir, name),
        );
        const stderr = await runHandler(
          keptArgv(
            options,
            await encodeInvitation(signingToken(undefined, [REQUESTED])),
            input,
            { "identity-file": flagged },
          ),
        );
        expect(stderr).toContain(
          `If this acceptance runs the exchange, it signs with ${configured}, ` +
            "and your partner pins that key. To sign with the key " +
            "--identity-file names after that, run the command below once " +
            "this acceptance finishes; your partner then refuses your signed " +
            "exchanges until they check your new fingerprint with you and " +
            "trust it on their side with 'alcove config set " +
            "signing.partner_fingerprint=FINGERPRINT':\n" +
            `  alcove config set --config-file=${pathAsShellWord(options.configFile)} ` +
            `signing.identity_file=${pathAsShellWord(flagged)}\n`,
        );
        const line = (stderr.match(/^ {2}alcove config set .*$/m) ?? [""])[0];
        const args = execFileSync(
          "sh",
          [
            "-c",
            `printf '%s\\n' ${line.trim().slice("alcove config set ".length)}`,
          ],
          { encoding: "utf8", cwd: dir },
        );
        expect(args).toBe(
          `--config-file=${options.configFile}\nsigning.identity_file=${flagged}\n`,
        );
        expect(fs.existsSync(path.join(dir, "PWNED"))).toBe(false);
        const exit = captureProcessExit();
        const stdio = captureStdio();
        try {
          await buildCli([
            "config",
            "set",
            ...args.split("\n").slice(0, -1),
          ]).parseAsync();
        } finally {
          stdio.restore();
          exit.mockRestore();
        }
        const written = (
          YAML.parse(fs.readFileSync(options.configFile, "utf8")) as {
            signing: { identity_file: string };
          }
        ).signing.identity_file;
        expect(path.resolve(dir, written)).toBe(flagged);
      },
    );

    test.skipIf(process.platform === "win32")(
      "--identity-file naming a path that begins with a hyphen prints a config set command that binds the path when pasted back",
      async () => {
        const input = writeInput();
        const options = await keptSigningConfiguration(
          input,
          await writeSigningIdentity(),
        );
        await writeSigningIdentity("Agency B", path.join(dir, "-x.json"));
        process.chdir(dir);
        const stderr = await runHandler(
          keptArgv(
            options,
            await encodeInvitation(signingToken(undefined, [REQUESTED])),
            input,
            { "identity-file": "-x.json", run: false },
          ),
        );
        const line = (stderr.match(/^ {2}alcove config set .*$/m) ?? [""])[0];
        const words = execFileSync(
          "sh",
          [
            "-c",
            `printf '%s\\n' ${line.trim().slice("alcove config set ".length)}`,
          ],
          { encoding: "utf8", cwd: dir },
        )
          .split("\n")
          .slice(0, -1);
        expect(words).toEqual([
          `--config-file=${options.configFile}`,
          "signing.identity_file=-x.json",
        ]);
        const exit = captureProcessExit();
        const stdio = captureStdio();
        try {
          await buildCli(["config", "set", ...words]).parseAsync();
        } finally {
          stdio.restore();
          exit.mockRestore();
        }
        const written = (
          YAML.parse(fs.readFileSync(options.configFile, "utf8")) as {
            signing: { identity_file: string };
          }
        ).signing.identity_file;
        expect(path.resolve(dir, written)).toBe(path.join(dir, "-x.json"));
      },
    );

    test.skipIf(process.platform === "win32")(
      "a configuration path that begins with a hyphen prints a config set command that binds the path when pasted back",
      async () => {
        const input = writeInput();
        const kept = await keptSigningConfiguration(
          input,
          await writeSigningIdentity(),
        );
        const options = { ...kept, configFile: "-c.yaml" };
        fs.renameSync(kept.configFile, path.join(dir, "-c.yaml"));
        const flagged = await writeSigningIdentity(
          "Agency B",
          path.join(dir, "flagged.json"),
        );
        process.chdir(dir);
        const stderr = await runHandler(
          keptArgv(
            options,
            await encodeInvitation(signingToken(undefined, [REQUESTED])),
            input,
            { "identity-file": flagged, run: false },
          ),
        );
        const line = (stderr.match(/^ {2}alcove config set .*$/m) ?? [""])[0];
        const words = execFileSync(
          "sh",
          [
            "-c",
            `printf '%s\\n' ${line.trim().slice("alcove config set ".length)}`,
          ],
          { encoding: "utf8", cwd: dir },
        )
          .split("\n")
          .slice(0, -1);
        expect(words).toEqual([
          "--config-file=-c.yaml",
          `signing.identity_file=${flagged}`,
        ]);
        const exit = captureProcessExit();
        const stdio = captureStdio();
        try {
          await buildCli(["config", "set", ...words]).parseAsync();
        } finally {
          stdio.restore();
          exit.mockRestore();
        }
        const written = (
          YAML.parse(fs.readFileSync(path.join(dir, "-c.yaml"), "utf8")) as {
            signing: { identity_file: string };
          }
        ).signing.identity_file;
        expect(path.resolve(dir, written)).toBe(flagged);
      },
    );

    test("--identity-file over a configuration naming another file, under --no-run, prints the config set command with no pin clause", async () => {
      const input = writeInput();
      const options = await keptSigningConfiguration(
        input,
        await writeSigningIdentity(),
      );
      const flagged = await writeSigningIdentity(
        "Agency B",
        path.join(dir, "flagged.json"),
      );
      const stderr = await runHandler(
        keptArgv(
          options,
          await encodeInvitation(signingToken(undefined, [REQUESTED])),
          input,
          { "identity-file": flagged, run: false },
        ),
      );
      expect(stderr).toContain(
        "which it keeps. To sign with the key --identity-file names " +
          "instead, run this once it finishes:\n" +
          `  alcove config set --config-file=${pathAsShellWord(options.configFile)} ` +
          `signing.identity_file=${pathAsShellWord(flagged)}\n`,
      );
      expect(stderr).not.toContain("partner_fingerprint=");
      expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
    });

    test.each([
      {
        file: "missing",
        write: (_file: string) => undefined,
        says: (file: string, configFile: string) =>
          `no signing key file is at ${file}, the path ` +
          `signing.identity_file in ${configFile} names, so nothing was ` +
          "written. Create one there with the command below, then run this " +
          "command again.\n" +
          `  alcove signing fingerprint --config-file=${pathAsShellWord(configFile)}\n`,
      },
      {
        file: "malformed",
        write: (file: string) => fs.writeFileSync(file, "not an identity\n"),
        says: (file: string) => file,
      },
      {
        file: "unreadable",
        write: (file: string) => fs.mkdirSync(file),
        says: (file: string) => file,
      },
    ])(
      "a $file configured identity file is refused before any data",
      async ({ write, says }) => {
        const input = writeInput();
        const file = path.join(dir, `identity-${counter++}.json`);
        write(file);
        const options = await keptSigningConfiguration(input, file);
        const before = fs.readFileSync(options.configFile, "utf8");
        const { exitCalls, stderr } = await refusedRun(
          keptArgv(
            options,
            await encodeInvitation(signingToken(undefined, [REQUESTED])),
            input,
          ),
        );
        expect(exitCalls).toEqual([[64]]);
        expect(stderr).toContain(says(file, options.configFile));
        expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
        expect(fs.readFileSync(options.configFile, "utf8")).toBe(before);
        expect(fs.existsSync(options.keyFile)).toBe(false);
      },
    );

    test("a configured identity bound to another name is refused before any data, naming the setting", async () => {
      const input = writeInput();
      const file = await writeSigningIdentity("Someone Else");
      const options = await keptSigningConfiguration(input, file);
      const before = fs.readFileSync(options.configFile, "utf8");
      const { exitCalls, stderr } = await refusedRun(
        keptArgv(
          options,
          await encodeInvitation(signingToken(undefined, [REQUESTED])),
          input,
        ),
      );
      expect(exitCalls).toEqual([[64]]);
      expect(stderr).toContain(
        `the signing key file ${file}, the path signing.identity_file ` +
          `in ${options.configFile} names, is bound to the name ` +
          `"Someone Else", but your name in these terms is "Agency B"`,
      );
      expect(stderr).toContain(
        `If "Someone Else" is your name in these terms, set ` +
          `linkage_terms.identity in ${options.configFile} to that name and ` +
          "run this command again; otherwise create a signing key for " +
          '"Agency B" at another path with the command below, with PATH ' +
          "replaced by that path, and name that path in " +
          "signing.identity_file.\n",
      );
      expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
      expect(fs.readFileSync(options.configFile, "utf8")).toBe(before);
      expect(fs.existsSync(options.keyFile)).toBe(false);
    });

    test("a configuration in certificate mode with no identity at the default location is refused before any data", async () => {
      const input = writeInput();
      const options = await keptConfiguration(true, input);
      fs.appendFileSync(options.configFile, "signing:\n  mode: certificate\n");
      const signingFolder = path.join(
        process.env["XDG_CONFIG_HOME"]!,
        "alcove",
      );
      const { exitCalls, stderr } = await refusedRun(
        keptArgv(
          options,
          await encodeInvitation(requestingToken([REQUESTED], undefined)),
          input,
        ),
      );
      expect(exitCalls).toEqual([[64]]);
      expect(stderr).toContain(
        "no signing key file is at " +
          path.join(signingFolder, "alcove-signing-identity.json") +
          ", the default location for your signing key, so nothing was " +
          "written. Create one there with the command below, then run this " +
          "command again.\n" +
          `  alcove signing fingerprint --config-file=${pathAsShellWord(options.configFile)}\n`,
      );
      expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
      expect(fs.existsSync(options.keyFile)).toBe(false);
      expect(fs.existsSync(signingFolder)).toBe(false);
    });

    test("a configuration in certificate mode signs with the identity at the default location, and no path is written into it", async () => {
      runOnlineBootstrapMock.mockResolvedValue({
        outcome: "completed",
        configWriteError: undefined,
      });
      const input = writeInput();
      const options = await keptConfiguration(true, input);
      fs.appendFileSync(options.configFile, "signing:\n  mode: certificate\n");
      const beside = path.join(
        path.dirname(options.configFile),
        ".alcove-signing-identity.json",
      );
      fs.copyFileSync(await writeSigningIdentity(), beside);
      await runHandler(
        keptArgv(
          options,
          await encodeInvitation(signingToken(undefined, [REQUESTED])),
          input,
        ),
      );
      expect(runOnlineBootstrapMock).toHaveBeenCalledTimes(1);
      expect(
        runOnlineBootstrapMock.mock.calls[0][0].acceptorSigning?.persist
          .identityFilePath,
      ).toBe(beside);
      expect(fs.readFileSync(options.configFile, "utf8")).not.toContain(
        "identity_file",
      );
    });

    test("--identity-file where the invitation states no fingerprint suggests nothing that turns signing on", async () => {
      const input = writeInput();
      const configured = await writeSigningIdentity();
      const options = await keptSigningConfiguration(input, configured);
      const stderr = await runHandler(
        keptArgv(
          options,
          await encodeInvitation(requestingToken([REQUESTED], undefined)),
          input,
          { "identity-file": await writeSigningIdentity() },
        ),
      );
      expect(stderr).toContain(
        "--identity-file has no effect on this acceptance: the invitation " +
          "does not state your partner's signing fingerprint, and the " +
          `existing configuration at ${options.configFile} signs receipts ` +
          `with the signing key file ${configured}, which it keeps.\n`,
      );
      expect(stderr).not.toContain("signing.mode=certificate");
      expect(stderr).not.toContain("alcove config set");
    });

    /** The line an acceptance into a signing configuration shows where the
     * invitation states no fingerprint. */
    const partnerSigningUnknown = (configFile: string): string =>
      "the invitation does not say whether your partner signs receipts, and " +
      `your configuration at ${configFile} does (signing.mode: ` +
      "certificate). If your partner does not sign, the exchange stops " +
      "before any of your data is sent. Check with your partner whether " +
      'they sign receipts for this exchange, or set signing.mode to "none" ' +
      "in that configuration to run without a receipt.\n";

    test.each([
      { flag: false, case: "without --identity-file" },
      { flag: true, case: "with --identity-file" },
    ])(
      "a signing configuration over an invitation stating no fingerprint says the partner may not sign, $case",
      async ({ flag }) => {
        const input = writeInput();
        const options = await keptSigningConfiguration(
          input,
          await writeSigningIdentity(),
        );
        const stderr = await runHandler(
          keptArgv(
            options,
            await encodeInvitation(requestingToken([REQUESTED], undefined)),
            input,
            flag ? { "identity-file": await writeSigningIdentity() } : {},
          ),
        );
        expect(
          stderr.split(partnerSigningUnknown(options.configFile)).length - 1,
        ).toBe(1);
        expect(runOnlineBootstrapMock).toHaveBeenCalledOnce();
      },
    );

    test("a signing configuration over an invitation stating a fingerprint does not say the partner may not sign", async () => {
      const input = writeInput();
      const options = await keptSigningConfiguration(
        input,
        await writeSigningIdentity(),
      );
      const stderr = await runHandler(
        keptArgv(
          options,
          await encodeInvitation(signingToken(undefined, [REQUESTED])),
          input,
        ),
      );
      expect(stderr).not.toContain("does not say whether your partner signs");
    });

    test("a configuration that does not sign, over an invitation stating no fingerprint, does not say the partner may not sign", async () => {
      const input = writeInput();
      const options = await keptConfiguration(true, input);
      const stderr = await runHandler(
        keptArgv(
          options,
          await encodeInvitation(requestingToken([REQUESTED], undefined)),
          input,
        ),
      );
      expect(stderr).not.toContain("does not say whether your partner signs");
    });

    /** The message `check` refuses with, as `alcove exchange` raises it. */
    function exchangeRefusal(check: () => void): string {
      try {
        check();
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      }
      throw new Error("expected the check to refuse");
    }

    test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
      "an invitation stating no fingerprint, over a configuration that cannot record the pin, is refused before contact as alcove exchange refuses it",
      async () => {
        const input = writeInput();
        const identityFile = await writeSigningIdentity();
        const kept = await keptSigningConfiguration(input, identityFile);
        const readOnlyDir = path.join(dir, `read-only-${counter++}`);
        fs.mkdirSync(readOnlyDir);
        const options = {
          ...kept,
          configFile: path.join(readOnlyDir, "alcove.yaml"),
        };
        fs.renameSync(kept.configFile, options.configFile);
        const before = fs.readFileSync(options.configFile, "utf8");
        fs.chmodSync(readOnlyDir, 0o555);
        try {
          const refusal = exchangeRefusal(() =>
            assertPartnerFingerprintRecordable(
              { mode: "certificate", identityFile },
              options.configFile,
            ),
          );
          const { exitCalls, stderr } = await refusedRun(
            keptArgv(
              options,
              await encodeInvitation(requestingToken([REQUESTED], undefined)),
              input,
            ),
          );
          expect(exitCalls).toEqual([[64]]);
          expect(stderr).toContain(refusal);
          expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
          expect(fs.readFileSync(options.configFile, "utf8")).toBe(before);
          expect(fs.existsSync(options.keyFile)).toBe(false);
        } finally {
          fs.chmodSync(readOnlyDir, 0o755);
        }
      },
    );

    test("an invitation stating no fingerprint, over a configuration with an anchor on the signing path, is refused before contact as alcove exchange refuses it", async () => {
      const input = writeInput();
      const options = await keptConfiguration(true, input);
      const before = `${fs.readFileSync(options.configFile, "utf8")}signing: &s\n  mode: certificate\n  identity_file: ${await writeSigningIdentity()}\nabout:\n  copy: *s\n`;
      fs.writeFileSync(options.configFile, before);
      const refusal = exchangeRefusal(() =>
        assertRunConfigWritesUnanchored(options.configFile, [
          ["signing", "partner_fingerprint"],
        ]),
      );
      const { exitCalls, stderr } = await refusedRun(
        keptArgv(
          options,
          await encodeInvitation(requestingToken([REQUESTED], undefined)),
          input,
        ),
      );
      expect(exitCalls).toEqual([[64]]);
      expect(stderr).toContain(refusal);
      expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
      expect(fs.readFileSync(options.configFile, "utf8")).toBe(before);
      expect(fs.existsSync(options.keyFile)).toBe(false);
    });

    test("an invitation stating no fingerprint, over a configuration that can record the pin, runs signed and records the pin its contact adopts", async () => {
      runOnlineBootstrapMock.mockImplementation(async (params) => {
        const persist = params.acceptorSigning?.persist;
        if (persist !== undefined)
          persistPartnerFingerprint(
            persist.configPath,
            INVITER_SIGNING_FINGERPRINT,
          );
        return { outcome: "completed", configWriteError: undefined };
      });
      const input = writeInput();
      const identityFile = await writeSigningIdentity();
      const options = await keptSigningConfiguration(input, identityFile);
      await runHandler(
        keptArgv(
          options,
          await encodeInvitation(requestingToken([REQUESTED], undefined)),
          input,
        ),
      );
      expect(runOnlineBootstrapMock).toHaveBeenCalledTimes(1);
      const [passed] = runOnlineBootstrapMock.mock.calls[0];
      expect(passed.acceptorSigning?.persist.identityFilePath).toBe(
        identityFile,
      );
      expect(passed.acceptorSigning?.persist.partnerFingerprint).toBe(
        undefined,
      );
      expect(
        YAML.parse(fs.readFileSync(options.configFile, "utf8")).signing,
      ).toEqual({
        mode: "certificate",
        identity_file: identityFile,
        partner_fingerprint: INVITER_SIGNING_FINGERPRINT,
      });
    });

    test("a configuration with signing.mode: none runs unsigned without reading its identity file", async () => {
      const input = writeInput();
      const options = await keptConfiguration(true, input);
      fs.appendFileSync(
        options.configFile,
        `signing:\n  mode: none\n  identity_file: ${path.join(dir, "absent.json")}\n`,
      );
      await runHandler(
        keptArgv(
          options,
          await encodeInvitation(requestingToken([REQUESTED], undefined)),
          input,
        ),
      );
      expect(runOnlineBootstrapMock).toHaveBeenCalledTimes(1);
      expect(
        runOnlineBootstrapMock.mock.calls[0][0].acceptorSigning,
      ).toBeUndefined();
    });
  });

  test.each([
    { signing: "does not sign", mode: "none", line: `${SIGN_TOO_LINE}. ` },
    {
      signing: "signs",
      mode: "certificate",
      line: "  signing.partner_fingerprint: ",
    },
  ])(
    "a kept configuration with no pin and no stored key that $signing is told of the pin once before the question",
    async ({ mode, line }) => {
      const input = writeInput();
      const options = await keptConfiguration(true, input);
      const identityFile = await writeSigningIdentity();
      fs.appendFileSync(
        options.configFile,
        `signing:\n  mode: ${mode}\n` +
          (mode === "certificate"
            ? `  identity_file: ${JSON.stringify(identityFile)}\n`
            : ""),
      );
      let before = "";
      const stdio = captureStdio();
      promptConfirmMock.mockImplementation(async () => {
        before = stdio.stderrWrites.join("");
        return "no";
      });
      try {
        await acceptHandler(
          handlerArgv(
            [
              "sftp://host/drop",
              await encodeInvitation(signingToken(undefined, [REQUESTED])),
              input,
            ],
            { "config-file": options.configFile, "key-file": options.keyFile },
          ),
        );
      } finally {
        stdio.restore();
      }
      expect(before).toContain(`${line}${PINS}`);
      expect(before.split(INVITER_SIGNING_FINGERPRINT)).toHaveLength(2);
    },
  );

  test("a kept configuration that does not sign is kept as it is and stops, naming that file", async () => {
    const input = writeInput();
    const options = await keptConfiguration(true, input);
    const encoded = await encodeInvitation(
      signingToken(undefined, [REQUESTED]),
    );
    const stderr = await runHandler(
      handlerArgv(["sftp://host/drop", encoded, input], {
        "consent-to-terms": true,
        "config-file": options.configFile,
        "key-file": options.keyFile,
      }),
    );
    expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
    expect(stderr).toContain(SIGN_TOO_LINE);
    expect(stderr).toContain(
      `${NOT_RUN}your partner signs receipts and the exchange is refused ` +
        "until you sign too, but no signing key of yours was found, so " +
        `the existing configuration at ${options.configFile}` +
        signTooCommands(options.configFile, options.keyFile),
    );
    expect(
      YAML.parse(fs.readFileSync(options.configFile, "utf8")).signing,
    ).toEqual({
      mode: "none",
      partner_fingerprint: INVITER_SIGNING_FINGERPRINT,
    });
  });

  test.each([
    { stops: "for the signing step", sendsRequested: true },
    {
      stops: "for the columns step and the signing step",
      sendsRequested: false,
    },
  ])(
    "over an empty store, an acceptance that stops $stops saves the secret in the store and pins the partner",
    async ({ sendsRequested }) => {
      const input = writeInput();
      const options = await keptConfiguration(sendsRequested, input);
      const tokenFile = path.join(dir, `sa-token-${counter++}`);
      fs.writeFileSync(tokenFile, "eyJfake-service-account-token\n");
      const kept = YAML.parse(
        fs.readFileSync(options.configFile, "utf8"),
      ) as Record<string, unknown>;
      fs.writeFileSync(
        options.configFile,
        YAML.stringify({
          ...kept,
          key_store: {
            backend: "vault",
            address: "https://vault.example.org:8200",
            path: "alcove/agency-b",
            auth: {
              method: "kubernetes",
              role: "alcove-agency-b",
              service_account_token: `@${tokenFile}`,
            },
          },
        }),
      );
      fs.writeFileSync(options.keyFile, "stale key file\n");
      const vault = fakeVault();
      vi.stubGlobal("fetch", vault.fetch);
      const token = signingToken(undefined, [REQUESTED]);
      const stderr = await runHandler(
        handlerArgv(
          ["sftp://host/drop", await encodeInvitation(token), input],
          {
            "consent-to-terms": true,
            "config-file": options.configFile,
            "key-file": options.keyFile,
          },
        ),
      );
      expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
      expect(stderr).toContain(signTooCommands(options.configFile));
      expect(stderr.includes("does not send")).toBe(!sendsRequested);
      expect(
        YAML.parse(fs.readFileSync(options.configFile, "utf8")).signing,
      ).toEqual({
        mode: "none",
        partner_fingerprint: INVITER_SIGNING_FINGERPRINT,
      });
      expect(
        KeyFileSchema.parse(JSON.parse(vault.stored() ?? "null")).sharedSecret,
      ).toBe(token.sharedSecret);
      expect(fs.readFileSync(options.keyFile, "utf8")).toBe("stale key file\n");
    },
  );

  describe("--identity-file", () => {
    const SIGNS_LINE = "signing: accepting sets signing.mode to certificate";

    /** A signing identity bound to `name`, saved in its own file. */
    async function identityFile(
      name = "Agency B",
    ): Promise<{ file: string; fingerprint: string }> {
      const file = path.join(dir, `identity-${counter++}.json`);
      const identity = await generateSigningIdentity(name);
      saveSigningIdentity(file, identity);
      return {
        file,
        fingerprint: await computeCertificateFingerprint(identity.certificate),
      };
    }

    async function refusedHandler(
      argv: Arguments,
    ): Promise<{ exitCalls: unknown[][]; stderr: string }> {
      const exit = captureProcessExit();
      const stdio = captureStdio();
      let exitCalls: unknown[][];
      try {
        await runToExit(() => acceptHandler(argv));
      } finally {
        exitCalls = [...exit.mock.calls];
        stdio.restore();
        exit.mockRestore();
      }
      return { exitCalls, stderr: stdio.stderrWrites.join("") };
    }

    test.each([
      {
        form: "webrtc",
        args: (encoded: string, input: string) => [encoded, input],
      },
      {
        form: "URL",
        args: (encoded: string, input: string) => [
          "sftp://host/drop",
          encoded,
          input,
        ],
      },
    ])(
      "a fresh $form acceptance runs, signing with the file, and writes the configuration signing with it",
      async ({ form, args }) => {
        runOnlineBootstrapMock.mockResolvedValue({
          outcome: "completed",
          configWriteError: undefined,
        });
        const { file, fingerprint } = await identityFile();
        const encoded = await encodeInvitation(
          signingToken(form === "webrtc" ? WEBRTC_ENDPOINT : undefined),
        );
        const argv = handlerArgv(args(encoded, writeInput()), {
          "consent-to-terms": true,
          "identity-file": file,
        });
        const stderr = await runHandler(argv);
        expect(stderr).not.toContain("signs receipts");
        expect(stderr).toContain(SIGNS_LINE);
        expect(stderr).toContain(`fingerprint ${fingerprint}`);
        expect(runOnlineBootstrapMock).toHaveBeenCalledTimes(1);
        const [passed] = runOnlineBootstrapMock.mock.calls[0];
        expect(passed.inviterSigningFingerprint).toBe(
          INVITER_SIGNING_FINGERPRINT,
        );
        expect(passed.acceptorSigning?.identityFile).toBe(file);
        expect(passed.acceptorSigning?.persist).toMatchObject({
          identityFilePath: file,
          partnerFingerprint: INVITER_SIGNING_FINGERPRINT,
          configPath: argv["config-file"],
        });
      },
    );

    test("an acceptance that stops writes the configuration signing with the file, and names nothing to sign", async () => {
      const { file } = await identityFile();
      const encoded = await encodeInvitation(signingToken(WEBRTC_ENDPOINT));
      const argv = handlerArgv([encoded, writeInput()], {
        "consent-to-terms": true,
        "identity-file": file,
        run: false,
      });
      const stderr = await runHandler(argv);
      expect(stderr).not.toContain("signs receipts");
      expect(writtenSpec(argv).signing).toEqual({
        mode: "certificate",
        partnerFingerprint: INVITER_SIGNING_FINGERPRINT,
        identityFile: path.basename(file),
      });
    });

    describe("from a folder other than the configuration's", () => {
      const originalCwd = process.cwd();

      afterEach(() => {
        process.chdir(originalCwd);
      });

      /** A signing identity in `folder`, with the working directory a sibling. */
      async function identityInFolder(folder: string): Promise<void> {
        fs.mkdirSync(folder, { recursive: true });
        saveSigningIdentity(
          path.join(folder, "id.json"),
          await generateSigningIdentity("Agency B"),
        );
        const sibling = path.join(dir, `sibling-${counter++}`);
        fs.mkdirSync(sibling);
        process.chdir(sibling);
      }

      test("shows and writes the identity file relative to the folder where it is inside", async () => {
        const folder = path.join(dir, "cfg");
        await identityInFolder(folder);
        const argv = handlerArgv(
          [await encodeInvitation(signingToken(WEBRTC_ENDPOINT)), writeInput()],
          {
            "consent-to-terms": true,
            "identity-file": "../cfg/id.json",
            "config-file": path.join(folder, "alcove.yaml"),
            "key-file": path.join(folder, "alcove.key"),
            run: false,
          },
        );
        const stderr = await runHandler(argv);
        expect(stderr).toContain("signing.identity_file to id.json in ");
        expect(stderr).not.toContain("is saved as");
        expect(writtenSpec(argv).signing?.identityFile).toBe("id.json");
      });

      test("shows and writes the identity file as an absolute path where it is outside the folder", async () => {
        await identityInFolder(path.join(dir, "elsewhere"));
        const folder = path.join(dir, "cfg");
        fs.mkdirSync(folder);
        const saved = `${process.cwd()}${path.sep}../elsewhere/id.json`;
        const argv = handlerArgv(
          [await encodeInvitation(signingToken(WEBRTC_ENDPOINT)), writeInput()],
          {
            "consent-to-terms": true,
            "identity-file": "../elsewhere/id.json",
            "config-file": path.join(folder, "alcove.yaml"),
            "key-file": path.join(folder, "alcove.key"),
            run: false,
          },
        );
        const stderr = await runHandler(argv);
        expect(stderr).toContain(`signing.identity_file to ${saved} in `);
        expect(writtenSpec(argv).signing?.identityFile).toBe(saved);
      });
    });

    test("a kept configuration takes the signing settings through config set's write before the run", async () => {
      const { file } = await identityFile();
      const input = writeInput();
      const options = await keptConfiguration(true, input);
      fs.appendFileSync(options.configFile, "# kept comment\n");
      runOnlineBootstrapMock.mockImplementation(() => {
        expect(
          YAML.parse(fs.readFileSync(options.configFile, "utf8")).signing,
        ).toEqual({
          mode: "certificate",
          partner_fingerprint: INVITER_SIGNING_FINGERPRINT,
          identity_file: path.basename(file),
        });
        return Promise.resolve({
          outcome: "completed",
          configWriteError: undefined,
        });
      });
      const stderr = await runHandler(
        handlerArgv(
          [
            "sftp://host/drop",
            await encodeInvitation(signingToken(undefined, [REQUESTED])),
            input,
          ],
          {
            "consent-to-terms": true,
            "config-file": options.configFile,
            "key-file": options.keyFile,
            "identity-file": file,
          },
        ),
      );
      expect(stderr).not.toContain("signs receipts");
      expect(runOnlineBootstrapMock).toHaveBeenCalledTimes(1);
      expect(
        runOnlineBootstrapMock.mock.calls[0][0].acceptorSigning?.identityFile,
      ).toBe(file);
      expect(fs.readFileSync(options.configFile, "utf8")).toContain(
        "# kept comment",
      );
    });

    test.skipIf(process.platform === "win32" || process.getuid?.() === 0).each([
      { typed: "con\\fig-\u00e9", shown: "con\\fig-\u00e9" },
      { typed: "con\u001bfig", shown: "con<1b>fig" },
    ])(
      "a signing settings write the filesystem refuses names the configuration path as $shown",
      async ({ typed, shown }) => {
        const { file } = await identityFile();
        const input = writeInput();
        const options = await keptConfiguration(true, input);
        const folder = path.join(dir, typed);
        fs.mkdirSync(folder);
        const configFile = path.join(folder, "alcove.yaml");
        // The invitation's pin is already on file, so the signing settings
        // are the first write the folder refuses.
        fs.writeFileSync(
          configFile,
          `${fs.readFileSync(options.configFile, "utf8")}signing:\n  mode: none\n  partner_fingerprint: ${INVITER_SIGNING_FINGERPRINT}\n`,
        );
        const argv = handlerArgv(
          [
            "sftp://host/drop",
            await encodeInvitation(signingToken(undefined, [REQUESTED])),
            input,
          ],
          {
            "consent-to-terms": true,
            "config-file": configFile,
            "key-file": options.keyFile,
            "identity-file": file,
          },
        );
        fs.chmodSync(folder, 0o555);
        try {
          const { exitCalls, stderr } = await refusedHandler(argv);
          expect(exitCalls).toEqual([[64]]);
          expect(stderr).toContain(
            "could not write your signing settings into " +
              `${path.join(dir, shown, "alcove.yaml")} for this acceptance`,
          );
          expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
        } finally {
          fs.chmodSync(folder, 0o755);
        }
      },
    );

    test("a kept configuration naming another identity file keeps it, reports no effect, and stops naming the commands for that file", async () => {
      const { file } = await identityFile();
      const input = writeInput();
      const options = await keptConfiguration(true, input);
      const named = path.join(dir, "named-identity.json");
      fs.appendFileSync(
        options.configFile,
        `signing:\n  mode: none\n  identity_file: ${named}\n`,
      );
      const stderr = await runHandler(
        handlerArgv(
          [
            "sftp://host/drop",
            await encodeInvitation(signingToken(undefined, [REQUESTED])),
            input,
          ],
          {
            "consent-to-terms": true,
            "config-file": options.configFile,
            "key-file": options.keyFile,
            "identity-file": file,
          },
        ),
      );
      expect(stderr).toContain(
        "--identity-file has no effect on this acceptance: the existing " +
          `configuration at ${options.configFile} names another signing ` +
          `key file, ${named}, which it keeps.`,
      );
      expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
      expect(stderr).toContain(
        " does not sign. To turn signed receipts on, making the signing key " +
          "it names, run:\n" +
          `  alcove config set --config-file=${pathAsShellWord(options.configFile)} ` +
          "signing.mode=certificate\n",
      );
      expect(
        YAML.parse(fs.readFileSync(options.configFile, "utf8")).signing,
      ).toEqual({
        mode: "none",
        identity_file: named,
        partner_fingerprint: INVITER_SIGNING_FINGERPRINT,
      });
    });

    test("an invitation stating no fingerprint runs unsigned and reports the flag had no effect", async () => {
      runOnlineBootstrapMock.mockResolvedValue({
        outcome: "completed",
        configWriteError: undefined,
      });
      const { file } = await identityFile();
      const argv = handlerArgv(
        [await encodeInvitation(requestingToken([])), writeInput()],
        { "consent-to-terms": true, "identity-file": file },
      );
      const stderr = await runHandler(argv);
      expect(stderr).toContain(
        "--identity-file has no effect on this acceptance: the invitation " +
          "does not state your partner's signing fingerprint",
      );
      expect(stderr).toContain(
        "If you and your partner agree to sign receipts, run this once it " +
          "finishes:\n" +
          `  alcove config set --config-file=${pathAsShellWord(argv["config-file"] as string)} ` +
          `signing.identity_file=${pathAsShellWord(file)} signing.mode=certificate\n`,
      );
      expect(stderr).not.toContain(SIGNS_LINE);
      expect(runOnlineBootstrapMock).toHaveBeenCalledTimes(1);
      expect(
        runOnlineBootstrapMock.mock.calls[0][0].acceptorSigning,
      ).toBeUndefined();
    });

    test("the no-effect line quotes an identity file path holding a space", async () => {
      runOnlineBootstrapMock.mockResolvedValue({
        outcome: "completed",
        configWriteError: undefined,
      });
      const file = path.join(dir, "my identity.json");
      saveSigningIdentity(file, await generateSigningIdentity("Agency B"));
      const argv = handlerArgv(
        [await encodeInvitation(requestingToken([])), writeInput()],
        { "consent-to-terms": true, "identity-file": file },
      );
      const stderr = await runHandler(argv);
      expect(stderr).toContain(
        `\n  alcove config set --config-file=${pathAsShellWord(argv["config-file"] as string)} ` +
          `signing.identity_file=${pathAsShellWord(file)} signing.mode=certificate\n`,
      );
    });

    test("the no-effect line, where the kept configuration names an identity file, suggests the command without --identity-file", async () => {
      runOnlineBootstrapMock.mockResolvedValue({
        outcome: "completed",
        configWriteError: undefined,
      });
      const { file } = await identityFile();
      const input = writeInput();
      const options = await keptConfiguration(true, input);
      const named = path.join(dir, "named-identity.json");
      fs.appendFileSync(
        options.configFile,
        `signing:\n  mode: none\n  identity_file: ${named}\n`,
      );
      const stderr = await runHandler(
        handlerArgv(
          [
            "sftp://host/drop",
            await encodeInvitation(requestingToken([REQUESTED], undefined)),
            input,
          ],
          {
            "consent-to-terms": true,
            "config-file": options.configFile,
            "key-file": options.keyFile,
            "identity-file": file,
          },
        ),
      );
      expect(stderr).toContain(
        "run this once it finishes, to sign with the signing key file " +
          `${named}, which the existing configuration names:\n` +
          `  alcove config set --config-file=${pathAsShellWord(options.configFile)} ` +
          "signing.mode=certificate\n",
      );
      expect(stderr).not.toContain(
        `signing.identity_file=${pathAsShellWord(file)}`,
      );
    });

    test.each([
      {
        file: "missing",
        write: (_file: string) => undefined,
        says:
          "the path --identity-file names, so nothing was written. Create " +
          "one there with the command below, then run this command again.\n" +
          "  alcove signing fingerprint --identity-file=",
      },
      {
        file: "malformed",
        write: (file: string) => fs.writeFileSync(file, "not an identity\n"),
        says: "",
      },
    ])(
      "a $file file is refused before anything is written",
      async ({ write, says }) => {
        const file = path.join(dir, `identity-${counter++}.json`);
        write(file);
        const argv = handlerArgv(
          [await encodeInvitation(signingToken(WEBRTC_ENDPOINT)), writeInput()],
          { "consent-to-terms": true, "identity-file": file },
        );
        const { exitCalls, stderr } = await refusedHandler(argv);
        expect(exitCalls).toEqual([[64]]);
        expect(stderr).toContain(says);
        expect(stderr).toContain(file);
        expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
        expect(fs.existsSync(argv["config-file"] as string)).toBe(false);
        expect(fs.existsSync(argv["key-file"] as string)).toBe(false);
      },
    );

    test("a file bound to another name is refused before anything is written", async () => {
      const { file } = await identityFile("Someone Else");
      const argv = handlerArgv(
        [await encodeInvitation(signingToken(WEBRTC_ENDPOINT)), writeInput()],
        { "consent-to-terms": true, "identity-file": file },
      );
      const { exitCalls, stderr } = await refusedHandler(argv);
      expect(exitCalls).toEqual([[64]]);
      expect(stderr).toContain("Someone Else");
      expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
      expect(fs.existsSync(argv["config-file"] as string)).toBe(false);
      expect(fs.existsSync(argv["key-file"] as string)).toBe(false);
    });

    test("the refusal of a file bound to another name gives accept's remedy, not the exchange's", async () => {
      const { file } = await identityFile("Someone Else");
      const argv = handlerArgv(
        [await encodeInvitation(signingToken(WEBRTC_ENDPOINT)), writeInput()],
        { "consent-to-terms": true, "identity-file": file },
      );
      const { exitCalls, stderr } = await refusedHandler(argv);
      expect(exitCalls).toEqual([[64]]);
      expect(stderr).toContain(
        `is bound to the name "Someone Else", but your name in these terms ` +
          `is "Agency B"`,
      );
      expect(stderr).toContain(
        `If "Someone Else" is your name in these terms, give --identity ` +
          "that name and run this command again; otherwise create a " +
          `signing key for "Agency B" at another path with the command below, ` +
          "with PATH replaced by that path, and name that path in " +
          "--identity-file.\n" +
          "  alcove signing fingerprint --identity-file PATH --identity=" +
          `${pathAsShellWord("Agency B")}\n`,
      );
      expect(stderr).not.toContain("signs receipts");
      expect(stderr).not.toContain("Set linkage_terms.identity");
    });

    test("over a kept configuration the same refusal says to set linkage_terms.identity there", async () => {
      const { file } = await identityFile("Someone Else");
      const input = writeInput();
      const options = await keptConfiguration(true, input);
      const { exitCalls, stderr } = await refusedHandler(
        handlerArgv(
          [
            "sftp://host/drop",
            await encodeInvitation(signingToken(undefined, [REQUESTED])),
            input,
          ],
          {
            "consent-to-terms": true,
            "config-file": options.configFile,
            "key-file": options.keyFile,
            "identity-file": file,
          },
        ),
      );
      expect(exitCalls).toEqual([[64]]);
      expect(stderr).toContain(
        `If "Someone Else" is your name in these terms, set ` +
          `linkage_terms.identity in ${options.configFile} to that name and ` +
          "run this command again",
      );
      expect(stderr).not.toContain("give --identity");
    });

    test("the consent surface names the partner's signing fingerprint it pins, before the prompt", async () => {
      const { file, fingerprint } = await identityFile();
      const argv = handlerArgv(
        [await encodeInvitation(signingToken(WEBRTC_ENDPOINT)), writeInput()],
        { "identity-file": file, run: false },
      );
      const exit = captureProcessExit();
      const stdio = captureStdio();
      let beforePrompt = "";
      promptConfirmMock.mockImplementation(() => {
        beforePrompt = stdio.stderrWrites.join("");
        return Promise.resolve("yes");
      });
      try {
        await acceptHandler(argv);
      } finally {
        stdio.restore();
        exit.mockRestore();
      }
      expect(promptConfirmMock).toHaveBeenCalledTimes(1);
      expect(beforePrompt).toContain(
        `key, fingerprint ${fingerprint}. It also pins your ` +
          `partner's signing fingerprint, ${INVITER_SIGNING_FINGERPRINT}, ` +
          "from the invitation.",
      );
    });

    describe("the commands it prints paste into a shell as the arguments shown", () => {
      const AWKWARD = [
        "a b",
        "it's",
        'say "hi"',
        "cost $5",
        "tick`echo X`",
        "back\\slash",
        "sub\\$(echo X)",
        'all: it\'s "q" $x `b` \\ \\$(echo X)',
      ];
      /** A folder name holding single quotes, spaces, and a backtick and a
       * `$(...)` substitution, each leaving a marker file in `dir` if run. */
      const SUBSTITUTIONS =
        "it's q'u'o't'e tick`touch PWNED-tick` sub$(touch PWNED-sub)";
      /** An identity name holding a single quote and a backtick substitution. */
      const AWKWARD_NAME = "Agency B's `touch PWNED-name`";
      const MARKERS = ["PWNED-tick", "PWNED-sub", "PWNED-name"];
      const CALL = "--- alcove called ---";

      /** Each line of `stderr` that is a command to copy, standing alone. */
      function commandLines(stderr: string): string[] {
        return (stderr.match(/^ {2}alcove .*$/gm) ?? []).map((line) =>
          line.slice(2),
        );
      }

      /**
       * `commands` pasted together into `sh` in `dir`, with `alcove` a shell
       * function printing its arguments one per line: the arguments of each
       * call, once no substitution has left its marker file.
       */
      function pastedCalls(commands: string[]): string[][] {
        const printed = execFileSync(
          "sh",
          [
            "-c",
            [
              `alcove() { echo '${CALL}'; printf '%s\\n' "$@"; }`,
              ...commands,
            ].join("\n"),
          ],
          { encoding: "utf8", cwd: dir },
        );
        for (const marker of MARKERS)
          expect(fs.existsSync(path.join(dir, marker))).toBe(false);
        return printed
          .split(`${CALL}\n`)
          .slice(1)
          .map((call) => call.split("\n").slice(0, -1));
      }

      /** A folder under `dir`, created, whose path opens with SUBSTITUTIONS
       * and is `length` characters long. */
      function folderOfLength(length: number): string {
        let folder = path.join(dir, SUBSTITUTIONS);
        for (
          let room = length - folder.length - 1;
          room > 0;
          room = length - folder.length - 1
        )
          folder = path.join(folder, "d".repeat(Math.min(200, room)));
        fs.mkdirSync(folder, { recursive: true });
        return folder;
      }

      /** Bind the kept configuration at `configFile` to `identity`. */
      function keepIdentity(configFile: string, identity: string): void {
        const kept = YAML.parse(fs.readFileSync(configFile, "utf8")) as {
          linkage_terms: Record<string, unknown>;
        };
        kept.linkage_terms.identity = identity;
        fs.writeFileSync(configFile, YAML.stringify(kept));
      }

      test.skipIf(process.platform === "win32").each(AWKWARD)(
        "the signing stop's commands, for a configuration and key path %j",
        async (awkward) => {
          const folder = path.join(dir, awkward);
          fs.mkdirSync(folder);
          const configFile = path.join(folder, "alcove.yaml");
          const keyFile = path.join(folder, "alcove.key");
          const argv = handlerArgv(
            [
              await encodeInvitation(signingToken(WEBRTC_ENDPOINT)),
              writeInput(),
            ],
            {
              "consent-to-terms": true,
              "config-file": configFile,
              "key-file": keyFile,
            },
          );
          const stderr = await runHandler(argv);
          expect(pastedCalls(commandLines(stderr))).toEqual([
            [
              "config",
              "set",
              `--config-file=${configFile}`,
              "signing.mode=certificate",
            ],
            [
              "exchange",
              `--config-file=${configFile}`,
              `--key-file=${keyFile}`,
              "INPUT_FILE",
            ],
          ]);
        },
      );

      test.skipIf(process.platform === "win32").each(AWKWARD)(
        "the no-fingerprint line, for a configuration and identity path %j",
        async (awkward) => {
          runOnlineBootstrapMock.mockResolvedValue({
            outcome: "completed",
            configWriteError: undefined,
          });
          const configFile = path.join(dir, `config ${awkward}.yaml`);
          const identityPath = path.join(dir, `identity ${awkward}.json`);
          const argv = handlerArgv(
            [await encodeInvitation(requestingToken([])), writeInput()],
            {
              "consent-to-terms": true,
              "config-file": configFile,
              "identity-file": identityPath,
            },
          );
          const stderr = await runHandler(argv);
          expect(pastedCalls(commandLines(stderr))).toEqual([
            [
              "config",
              "set",
              `--config-file=${configFile}`,
              `signing.identity_file=${identityPath}`,
              "signing.mode=certificate",
            ],
          ]);
        },
      );

      test.skipIf(process.platform === "win32").each(AWKWARD)(
        "the missing-file refusal's command, for an identity path and name %j",
        async (awkward) => {
          const identityPath = path.join(dir, `identity ${awkward}.json`);
          const argv = handlerArgv(
            [
              await encodeInvitation(signingToken(WEBRTC_ENDPOINT)),
              writeInput(),
            ],
            {
              "consent-to-terms": true,
              "identity-file": identityPath,
              identity: awkward,
            },
          );
          const { stderr } = await refusedHandler(argv);
          expect(pastedCalls(commandLines(stderr))).toEqual([
            [
              "signing",
              "fingerprint",
              `--identity-file=${identityPath}`,
              `--identity=${awkward}`,
            ],
          ]);
        },
      );

      // Linux admits a path of every length here (PATH_MAX 4096); the long
      // case is not run elsewhere.
      describe.each([
        {
          label: "about 240 characters",
          length: 236,
          runs: process.platform !== "win32",
        },
        {
          label: "over 1,024 characters",
          length: 1100,
          runs: process.platform === "linux",
        },
      ])("for a folder path of $label", ({ length, runs }) => {
        const shellTest = test.skipIf(!runs);
        const FORMS = ["fresh webrtc", "fresh URL", "kept URL"] as const;

        shellTest.each(FORMS)(
          "the signing stop's three commands, on the %s form",
          async (form) => {
            const folder = folderOfLength(length);
            const configFile = path.join(folder, "alcove.yaml");
            const keyFile = path.join(folder, "alcove.key");
            const input = writeInput();
            if (form === "kept URL")
              fs.renameSync(
                (await keptConfiguration(true, input)).configFile,
                configFile,
              );
            const encoded = await encodeInvitation(
              form === "fresh webrtc"
                ? signingToken(WEBRTC_ENDPOINT)
                : signingToken(undefined, [REQUESTED]),
            );
            const stderr = await runHandler(
              handlerArgv(
                form === "fresh webrtc"
                  ? [encoded, input]
                  : ["sftp://host/drop", encoded, input],
                {
                  "consent-to-terms": true,
                  "config-file": configFile,
                  "key-file": keyFile,
                },
              ),
            );
            expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
            expect(pastedCalls(commandLines(stderr))).toEqual([
              [
                "config",
                "set",
                `--config-file=${configFile}`,
                "signing.mode=certificate",
              ],
              [
                "exchange",
                `--config-file=${configFile}`,
                `--key-file=${keyFile}`,
                "INPUT_FILE",
              ],
            ]);
          },
        );

        shellTest.each(FORMS)(
          "the no-fingerprint line, on the %s form",
          async (form) => {
            runOnlineBootstrapMock.mockResolvedValue({
              outcome: "completed",
              configWriteError: undefined,
            });
            const folder = folderOfLength(length);
            const configFile = path.join(folder, "alcove.yaml");
            const identityPath = path.join(folder, "identity.json");
            const input = writeInput();
            if (form === "kept URL") {
              fs.renameSync(
                (await keptConfiguration(true, input)).configFile,
                configFile,
              );
              fs.appendFileSync(
                configFile,
                "signing:\n  mode: none\n  identity_file: " +
                  `${path.join(dir, "named-identity.json")}\n`,
              );
            }
            const encoded = await encodeInvitation(
              form === "fresh webrtc"
                ? requestingToken([])
                : requestingToken([REQUESTED], undefined),
            );
            const stderr = await runHandler(
              handlerArgv(
                form === "fresh webrtc"
                  ? [encoded, input]
                  : ["sftp://host/drop", encoded, input],
                {
                  "consent-to-terms": true,
                  "config-file": configFile,
                  "identity-file": identityPath,
                },
              ),
            );
            expect(pastedCalls(commandLines(stderr))).toEqual([
              [
                "config",
                "set",
                `--config-file=${configFile}`,
                ...(form === "kept URL"
                  ? []
                  : [`signing.identity_file=${identityPath}`]),
                "signing.mode=certificate",
              ],
            ]);
          },
        );

        shellTest.each(["fresh webrtc", "fresh URL"] as const)(
          "the missing-file refusal's command, on the %s form",
          async (form) => {
            const identityPath = path.join(
              folderOfLength(length),
              "identity.json",
            );
            const encoded = await encodeInvitation(
              form === "fresh webrtc"
                ? signingToken(WEBRTC_ENDPOINT)
                : signingToken(undefined),
            );
            const input = writeInput();
            const { exitCalls, stderr } = await refusedHandler(
              handlerArgv(
                form === "fresh webrtc"
                  ? [encoded, input]
                  : ["sftp://host/drop", encoded, input],
                {
                  "consent-to-terms": true,
                  "identity-file": identityPath,
                  identity: AWKWARD_NAME,
                },
              ),
            );
            expect(exitCalls).toEqual([[64]]);
            expect(pastedCalls(commandLines(stderr))).toEqual([
              [
                "signing",
                "fingerprint",
                `--identity-file=${identityPath}`,
                `--identity=${AWKWARD_NAME}`,
              ],
            ]);
          },
        );

        shellTest.each(["fresh webrtc", "kept URL"] as const)(
          "the wrong-name refusal's command, on the %s form",
          async (form) => {
            const { file } = await identityFile("Someone Else");
            const configFile = path.join(folderOfLength(length), "alcove.yaml");
            const input = writeInput();
            if (form === "kept URL") {
              fs.renameSync(
                (await keptConfiguration(true, input)).configFile,
                configFile,
              );
              keepIdentity(configFile, AWKWARD_NAME);
            }
            const encoded = await encodeInvitation(
              form === "fresh webrtc"
                ? signingToken(WEBRTC_ENDPOINT)
                : signingToken(undefined, [REQUESTED]),
            );
            const { exitCalls, stderr } = await refusedHandler(
              handlerArgv(
                form === "fresh webrtc"
                  ? [encoded, input]
                  : ["sftp://host/drop", encoded, input],
                {
                  "consent-to-terms": true,
                  "config-file": configFile,
                  "identity-file": file,
                  ...(form === "fresh webrtc" && { identity: AWKWARD_NAME }),
                },
              ),
            );
            expect(exitCalls).toEqual([[64]]);
            expect(stderr).toContain(
              form === "kept URL"
                ? "set linkage_terms.identity in "
                : "give --identity that name",
            );
            expect(pastedCalls(commandLines(stderr))).toEqual([
              [
                "signing",
                "fingerprint",
                "--identity-file",
                "PATH",
                `--identity=${AWKWARD_NAME}`,
              ],
            ]);
          },
        );
      });
    });
  });
});

describe("handler: a write-only acceptance over a kept configuration whose key_store holds no key", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** Name a fake Vault, holding no key, in the kept configuration at `options`. */
  function emptyVaultStore(options: CommonBootstrapOptions): FakeVault {
    const vault = fakeVault();
    const tokenFile = path.join(dir, `sa-token-${counter++}`);
    fs.writeFileSync(tokenFile, "eyJfake-service-account-token\n");
    const kept = YAML.parse(
      fs.readFileSync(options.configFile, "utf8"),
    ) as Record<string, unknown>;
    fs.writeFileSync(
      options.configFile,
      YAML.stringify({
        ...kept,
        key_store: {
          backend: "vault",
          address: vault.address,
          path: vault.path,
          auth: {
            method: "kubernetes",
            role: vault.role,
            service_account_token: `@${tokenFile}`,
          },
        },
      }),
    );
    vi.stubGlobal("fetch", vault.fetch);
    return vault;
  }

  test.each([
    { form: "offline", url: undefined },
    { form: "online --no-run", url: "sftp://host/drop" },
  ])(
    "the $form form saves the secret in the store, writes no key file, and the next exchange reads it",
    async ({ url }) => {
      const input = writeInput();
      const options = await keptConfiguration(true, input);
      const vault = emptyVaultStore(options);
      const token = requestingToken([REQUESTED], undefined);
      const encoded = await encodeInvitation(token);
      const stderr = await runHandler(
        handlerArgv(url === undefined ? [encoded] : [url, encoded, input], {
          "consent-to-terms": true,
          run: false,
          "config-file": options.configFile,
          "key-file": options.keyFile,
        }),
      );
      expect(fs.existsSync(options.keyFile)).toBe(false);
      const stored = KeyFileSchema.parse(JSON.parse(vault.stored() ?? "null"));
      expect(stored).toEqual({
        sharedSecret: token.sharedSecret,
        invitationVerifier: await deriveHistoryVerifier(token.sharedSecret),
      });
      expect(stderr).toContain(
        "saved the shared secret in the Vault secret secret/alcove/agency-b " +
          "at https://vault.example.org:8200.",
      );
      expect(stderr).not.toContain("wrote key file");
      expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
      expect(runExchangeFromConfiguration).not.toHaveBeenCalled();

      const next = loadConfig(
        { ...options, identity: undefined, serverUsername: "agency-a" },
        undefined,
        await openExchangeKeyStore(options),
      );
      expect(next.authentication.sharedSecret).toBe(token.sharedSecret);
    },
  );

  test("the stored key is the one alcove exchange --invitation runs from with the same invitation, writing nothing", async () => {
    const input = writeInput();
    const options = await keptConfiguration(true, input);
    const vault = emptyVaultStore(options);
    const token = requestingToken([REQUESTED], undefined);
    const encoded = await encodeInvitation(token);
    await runHandler(
      handlerArgv([encoded], {
        "consent-to-terms": true,
        run: false,
        "config-file": options.configFile,
        "key-file": options.keyFile,
      }),
    );
    const savedKey = vault.stored();
    expect(savedKey).toBeDefined();
    const requestsBefore = vault.requests.length;

    expect(
      await keyFileFromInvitation(encoded, await openExchangeKeyStore(options)),
    ).toEqual({ kind: "stored" });

    expect(vault.stored()).toBe(savedKey);
    expect(
      vault.requests
        .slice(requestsBefore)
        .filter(
          (request) =>
            request.method !== "GET" && request.path.includes("/data/"),
        ),
    ).toEqual([]);
    expect(fs.existsSync(options.keyFile)).toBe(false);
  });

  test("a key file already at --key-file is left as it is and does not stop the acceptance", async () => {
    const input = writeInput();
    const options = await keptConfiguration(true, input);
    const vault = emptyVaultStore(options);
    fs.writeFileSync(options.keyFile, "a key file of another exchange\n");
    const token = requestingToken([REQUESTED], undefined);
    await runHandler(
      handlerArgv([await encodeInvitation(token)], {
        "consent-to-terms": true,
        "config-file": options.configFile,
        "key-file": options.keyFile,
      }),
    );
    expect(fs.readFileSync(options.keyFile, "utf8")).toBe(
      "a key file of another exchange\n",
    );
    expect(
      KeyFileSchema.parse(JSON.parse(vault.stored() ?? "null")).sharedSecret,
    ).toBe(token.sharedSecret);
  });

  test("a key stored after the acceptance read the store is not replaced, and the step names accepting again", async () => {
    const input = writeInput();
    const options = await keptConfiguration(true, input);
    const vault = emptyVaultStore(options);
    const raced = JSON.stringify({ shared_secret: "A".repeat(43) });
    const fetchFn = vault.fetch;
    vi.stubGlobal("fetch", (async (...args: Parameters<typeof fetch>) => {
      if (
        args[1]?.method === "POST" &&
        String(args[0]).includes("/v1/secret/data/") &&
        vault.stored() === undefined
      )
        vault.seed(raced);
      return fetchFn(...args);
    }) as typeof fetch);
    const argv = handlerArgv(
      [await encodeInvitation(requestingToken([REQUESTED], undefined))],
      {
        "consent-to-terms": true,
        "config-file": options.configFile,
        "key-file": options.keyFile,
      },
    );
    const exit = captureProcessExit();
    const stdio = captureStdio();
    let exitCalls: unknown[][];
    try {
      await runToExit(() => acceptHandler(argv));
    } finally {
      exitCalls = [...exit.mock.calls];
      stdio.restore();
      exit.mockRestore();
    }
    expect(exitCalls).toEqual([[64]]);
    expect(vault.stored()).toBe(raced);
    expect(fs.existsSync(options.keyFile)).toBe(false);
    expect(stdio.stderrWrites.join("")).toContain(
      "already holds a key, stored after this acceptance read it, so the " +
        "invitation's secret was not saved there.",
    );
  });

  test("a configuration removed after the store was read is refused, and the store stays empty", async () => {
    const input = writeInput();
    const options = await keptConfiguration(true, input);
    const vault = emptyVaultStore(options);
    const fetchFn = vault.fetch;
    vi.stubGlobal("fetch", (async (...args: Parameters<typeof fetch>) => {
      const response = await fetchFn(...args);
      if (
        (args[1]?.method ?? "GET") === "GET" &&
        String(args[0]).includes("/v1/secret/data/")
      )
        fs.rmSync(options.configFile);
      return response;
    }) as typeof fetch);
    const argv = handlerArgv(
      [await encodeInvitation(requestingToken([REQUESTED], undefined))],
      {
        "consent-to-terms": true,
        "config-file": options.configFile,
        "key-file": options.keyFile,
      },
    );
    const exit = captureProcessExit();
    const stdio = captureStdio();
    let exitCalls: unknown[][];
    try {
      await runToExit(() => acceptHandler(argv));
    } finally {
      exitCalls = [...exit.mock.calls];
      stdio.restore();
      exit.mockRestore();
    }
    expect(exitCalls).toEqual([[64]]);
    expect(stdio.stderrWrites.join("")).toContain(
      "no longer exists; it was reconciled for reuse but has since been " +
        "removed. Re-run the command so a fresh configuration is written, or " +
        "restore the file.",
    );
    expect(vault.stored()).toBeUndefined();
    expect(fs.existsSync(options.keyFile)).toBe(false);
  });
});

import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import type { Arguments } from "yargs";
import logLibrary from "loglevel";
import YAML from "yaml";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import {
  CONNECTION_BLOCK_DOC_URL,
  CONNECTION_BLOCK_NOTICE,
} from "@alcove/exchange-file/connectionGuidance";
import { parseExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import {
  encodeInvitation,
  MAX_ENDPOINT_HOST_LENGTH,
  MAX_RAW_INVITATION_LENGTH,
} from "@alcove/exchange-file/invitation";
import { serializeKeyFile } from "@alcove/session/keyFile";
import {
  disclosedColumnNames,
  inferMetadata,
} from "@alcove/linkage-terms/metadata";
import { DEFAULT_SFTP_POLLING_FREQUENCY_MS } from "@alcove/connection-settings/waitDefaults";
import {
  LinkageTermsUnsatisfiableError,
  UsageError,
} from "@alcove/errors/errors";
import { generateSigningIdentity } from "@alcove/signing/signingIdentity";
import { deriveHistoryVerifier } from "@alcove/session/rotationHistory";
import {
  getDiagnosticSink,
  getLogger,
  setDiagnosticSink,
} from "@alcove/untrusted-text/logger";
import { defaultStepsForType } from "@alcove/standardization/builtInStandardization";
import {
  redactAndSanitizeForDisplay,
  redactPrivateKeyMaterial,
  sanitizeErrorForDisplay,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import {
  DISPLAY_TRUNCATION_MARKER,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import {
  BEL,
  ESC,
  PRINTABLE_ASCII,
  RLO,
} from "@alcove/untrusted-text/testing/hostileCharacters";
import type {
  ConnectionConfig,
  FileSyncOptions,
} from "@alcove/connection-settings/connection";
import type {
  ConnectionEndpoint,
  InvitationToken,
} from "@alcove/exchange-file/invitation";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";
import { saveSigningIdentity } from "@alcove/party-files/signingIdentityFile";
import { localTimeText } from "@alcove/failure-causes/localTime";

// These tests write configurations and URLs naming folders this machine does
// not have; missingFolders.test.ts drives the check itself.
vi.mock("../../../src/connection/missingFolders", () => ({
  refuseMissingFolders: vi.fn(),
  refuseMissingUrlFolders: vi.fn(),
}));

// Mock only the two terminal reads; the rest of util/prompt, and every other
// util module (util/dataIo's openInputSource, which the `-` stdin tests exercise
// for real, util/logging's configureLogFile, etc.) is the genuine
// implementation. This lets the handler tests assert whether the confirmation
// prompt and the identity question ran without driving a real readline over the
// test runner's stdin.
vi.mock("../../../src/util/prompt", async () => {
  const actual = await vi.importActual<
    typeof import("../../../src/util/prompt")
  >("../../../src/util/prompt");
  return { ...actual, promptConfirmOrClosed: vi.fn(), promptFreeText: vi.fn() };
});

// Mock only runOnlineBootstrap, so the online-handler wiring can be asserted
// without opening a connection or running a real exchange; every other
// onlineBootstrap export is the genuine implementation.
vi.mock("../../../src/onlineBootstrap", async () => {
  const actual = await vi.importActual<
    typeof import("../../../src/onlineBootstrap")
  >("../../../src/onlineBootstrap");
  return { ...actual, runOnlineBootstrap: vi.fn() };
});

import {
  ACCEPT_NEEDS_TERMINAL,
  ACCEPT_NEEDS_TERMINAL_OR_BOTH_FLAGS,
  handler as acceptHandler,
  resolveAcceptPositionals,
  validateAccept,
} from "../../../src/commands/accept";
import { mintedInvitation } from "../../mintedInvitation";
import { CODE_TRANSCRIPTION_FAULT_TEXT } from "../../../src/invitationText";
import { prepareDataset } from "../../../src/commands/exchange";
import { validateInvite } from "../../../src/commands/invite";
import { decodeAndValidateInvitation } from "../../../src/invitationDecode";
import {
  displayInvitation,
  renderDialedBroker,
} from "../../../src/invitationDisplay";
import { runOnlineBootstrap } from "../../../src/onlineBootstrap";
import type { CommonBootstrapOptions } from "../../../src/optionDefinitions";
import {
  ACCEPT_IDENTITY_QUESTION,
  IDENTITY_EXAMPLE,
  IDENTITY_REQUIRED,
  IDENTITY_STILL_PLACEHOLDER,
  PLACEHOLDER_IDENTITY,
} from "../../../src/partyIdentity";
import { saveConfig } from "../../../src/config";
import { loadConfig } from "../../../src/config/exchangeConfig";
import { loadKeyFile } from "../../../src/keyFile";
import { webRtcDialFrom } from "../../../src/run/prepare";
import { exitCodeForError, InputNotFoundError } from "../../../src/util/exit";
import {
  promptConfirmOrClosed,
  promptFreeText,
} from "../../../src/util/prompt";
import { captureProcessExit } from "../../exitCapture";
import { fakeVault, type FakeVault } from "../../fakeVault";
import {
  FUTURE,
  fillerValue,
  LINKAGE_COLUMNS,
  OUTBOUND_SEND_LABEL,
  REPEAT_HEADING,
  REPEAT_HEADING_UNATTENDED,
  sampleTerms,
  sampleToken,
} from "../../invitationDisplayTestSupport";
import { captureStdio } from "../../loggingTestSupport";
import { ttyStream } from "../../stdinStream";
import {
  pathAsDisplayed,
  pathAsShellWord,
  platformAbsolutePath,
  platformFileUrl,
} from "../../platformPaths";
import { encodeRawInvitation } from "../../support";

const promptConfirmMock = vi.mocked(promptConfirmOrClosed);
const promptFreeTextMock = vi.mocked(promptFreeText);

// Beside the ESC, RLO and BEL the shared fixtures hold: an invisible character
// every terms field admits, for a case whose value is read back through the
// schema. Written as an escape so this source holds no raw invisible byte.
const ZWJ = "\u200d";

const silentLog = getLogger("accept-test");
silentLog.setLevel("silent");

let optionsCounter = 0;
// Minimal options pointing config/key at fresh, non-existent temp paths so the
// conflict gate passes and validateAccept reaches the step under test. The
// identity is part of that minimum: the acceptor derives terms holding its own
// label, and a run without one stops at the identity gate before the step under
// test.
function testOptions(
  overrides: Partial<CommonBootstrapOptions> = {},
): CommonBootstrapOptions {
  const id = `${process.pid}-${optionsCounter++}`;
  return {
    configFile: path.join(tmpdir(), `alcove-accept-test-${id}.yaml`),
    keyFile: path.join(tmpdir(), `alcove-accept-test-${id}.key`),
    identity: "Agency B",
    record: false,
    eventStream: false,
    logLevel: logLibrary.levels.SILENT,
    verbosity: 0,
    ...overrides,
  };
}

afterEach(() => {
  vi.useRealTimers();
  // Reset the shared prompt mocks after every test so none inherits a stale
  // implementation or call count from a prior one -- the guarantee lives here
  // rather than each handler test having to remember to reset it.
  promptConfirmMock.mockReset();
  promptFreeTextMock.mockReset();
});

// The same token holding a SPLIT inbound/outbound endpoint. The library
// requires the retain declaration beside that shape at the mint (a split
// directory puts every connection built from it in retain mode), so a case that
// goes through encodeInvitation has it exactly as a real inviter's mint does. A
// case that renders a token without minting it uses sampleToken directly, since
// an undeclared split endpoint stays a decodable shape.
function splitEndpointToken(
  expires: string,
  connectionEndpoint: ConnectionEndpoint,
): InvitationToken {
  return {
    ...sampleToken(expires, connectionEndpoint),
    inviterRetainsFiles: true,
  };
}

// --- offline vs online dispatch ----------------------------------------------

describe("offline vs online dispatch", () => {
  test("a leading invitation dispatches offline", () => {
    const r = resolveAcceptPositionals(["abc123def456ghi", "input.csv"]);
    expect(r.mode).toBe("offline");
    if (r.mode !== "offline") return;
    expect(r.invitation).toBe("abc123def456ghi");
    expect(r.input).toBe("input.csv");
  });

  test("a leading URL dispatches online", () => {
    const r = resolveAcceptPositionals([
      "sftp://host/drop",
      "INVITE",
      "input.csv",
      "out.csv",
    ]);
    expect(r.mode).toBe("online");
    if (r.mode !== "online") return;
    expect(r.url.hostname).toBe("host");
    expect(r.invitation).toBe("INVITE");
    expect(r.input).toBe("input.csv");
    expect(r.output).toBe("out.csv");
  });

  test("no positionals is a usage error", () => {
    expect(() => resolveAcceptPositionals([])).toThrow(UsageError);
    expect(() => resolveAcceptPositionals([])).toThrow(
      "invitation is required",
    );
  });

  test("online acceptance without an input file is a usage error", () => {
    expect(() =>
      resolveAcceptPositionals(["sftp://host/drop", "INVITE"]),
    ).toThrow("requires an invitation and an input file");
  });

  test("a positional past the form's last one is a usage error, not a drop", () => {
    // Each form is checked against its own count: the third positional is the
    // OUTPUT_FOLDER offline and the INPUT_FILE online. The refusal shows both
    // forms, so an operator who reached for the wrong one sees the other.
    const offline = (): void => {
      resolveAcceptPositionals(["INVITE", "input.csv", "out.csv", "extra.csv"]);
    };
    expect(offline).toThrow(UsageError);
    const usage =
      "too many arguments for alcove accept; usage: alcove accept [--identity " +
      "IDENTITY] INVITATION [INPUT_FILE] [OUTPUT_FOLDER] (offline), or alcove " +
      "accept [--identity IDENTITY] URL INVITATION INPUT_FILE [OUTPUT_FOLDER] " +
      "(online)";
    expect(offline).toThrow(usage);
    const online = (): void => {
      resolveAcceptPositionals([
        "sftp://host/drop",
        "INVITE",
        "input.csv",
        "out.csv",
        "extra.csv",
      ]);
    };
    expect(online).toThrow(UsageError);
    expect(online).toThrow(usage);
    // The classification an unattended caller reads: a positional it typed is its
    // own to fix, so 64 rather than the transport's 69.
    let refusal: unknown;
    try {
      offline();
    } catch (err) {
      refusal = err;
    }
    expect(exitCodeForError(refusal)).toBe(64);
    // The counts each form does accept are untouched.
    expect(
      resolveAcceptPositionals(["INVITE", "input.csv", "out.csv"]).mode,
    ).toBe("offline");
    expect(
      resolveAcceptPositionals([
        "sftp://host/drop",
        "INVITE",
        "input.csv",
        "out.csv",
      ]).mode,
    ).toBe("online");
  });
});

// --- a '-'-leading invitation is taken as the positional, not a flag ---------

describe("a '-'-leading invitation is taken as the positional, not a flag", () => {
  test("an invitation beginning with '-' is parsed as the positional invitation", () => {
    const r = resolveAcceptPositionals([
      "-eyJ2ZXJzaW9uIjoiMSJ9abcDEF",
      "input.csv",
    ]);
    expect(r.mode).toBe("offline");
    if (r.mode !== "offline") return;
    expect(r.invitation).toBe("-eyJ2ZXJzaW9uIjoiMSJ9abcDEF");
    expect(r.input).toBe("input.csv");
  });
});

// --- decode + validate (the gate before the prompt) --------------------------

describe("decode + validate (the gate before the prompt)", () => {
  test("a web app accept link decodes to the token its fragment holds", async () => {
    const token = sampleToken(new Date(Date.now() + 3_600_000).toISOString());
    const encoded = await encodeInvitation(token);
    for (const link of [
      `https://app.example.org/accept#${encoded}`,
      `http://127.0.0.1:8080/app/accept#${encoded}`,
      `ftp://app.example.org/accept#${encoded}`,
    ]) {
      const decoded = await decodeAndValidateInvitation(link);
      expect(decoded.sharedSecret).toBe(token.sharedSecret);
      expect(decoded.linkageTerms.identity).toBe("Inviter Org");
    }
  });

  test("an accept link with nothing after '#' is refused as malformed, naming nothing of the link", async () => {
    for (const link of [
      "https://app.example.org/accept#",
      "https://app.example.org/accept?marker=LINKQUERY#",
      "https://app.example.org/LINKPATH",
    ]) {
      const err = await decodeAndValidateInvitation(link).catch(
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(UsageError);
      const message = (err as Error).message;
      expect(message).toMatch(/^invalid invitation: /);
      expect(message).not.toMatch(/app\.example\.org|LINKQUERY|LINKPATH/);
    }
  });

  test("encode/decode round-trips an invitation at the command level", async () => {
    const token = sampleToken(new Date(Date.now() + 3_600_000).toISOString());
    const encoded = await encodeInvitation(token);
    const decoded = await decodeAndValidateInvitation(encoded);
    expect(decoded.sharedSecret).toBe(token.sharedSecret);
    expect(decoded.linkageTerms.identity).toBe("Inviter Org");
    expect(decoded.linkageTerms.linkageKeys.map((k) => k.name)).toEqual(
      token.linkageTerms.linkageKeys.map((k) => k.name),
    );
  });

  test("a hard-wrapped invitation paste decodes at the command level", async () => {
    const token = sampleToken(FUTURE());
    const encoded = await encodeInvitation(token);
    // What a token pasted out of a wrapping mail client holds: line breaks and
    // the indentation of a quoted reply, none of it part of the invitation.
    const wrapped = `${encoded.slice(0, 30)}\n  ${encoded.slice(30, 60)}\n${encoded.slice(60)}`;
    const decoded = await decodeAndValidateInvitation(wrapped);
    expect(decoded.sharedSecret).toBe(token.sharedSecret);
  });

  test("an NBSP-wrapped invitation decodes identically on argv and on an @-file reference", async () => {
    const token = sampleToken(FUTURE());
    const encoded = await encodeInvitation(token);
    // Leading and trailing U+00A0, plus an interior U+2028, alongside the usual
    // hard-wrap: the @-file path's own readFileSync(...).trim() would already
    // strip the edges, so this pins that argv (no such trim) reaches the same
    // decoded token through stripInvitationWhitespace alone.
    const wrapped =
      `\u00a0${encoded.slice(0, 30)}\n  ${encoded.slice(30, 60)}` +
      `\u2028${encoded.slice(60)}\u00a0`;

    const viaArgv = await decodeAndValidateInvitation(wrapped);

    const dir = fs.mkdtempSync(
      path.join(tmpdir(), "alcove-accept-invitation-atfile-"),
    );
    try {
      const file = path.join(dir, "invitation.txt");
      fs.writeFileSync(file, wrapped);
      const viaAtFile = await decodeAndValidateInvitation(`@${file}`);

      expect(viaArgv).toEqual(viaAtFile);
      expect(viaArgv.sharedSecret).toBe(token.sharedSecret);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an argv token over the raw bound is refused with the length message", async () => {
    const overBound = "a".repeat(MAX_RAW_INVITATION_LENGTH + 1);
    const err = await decodeAndValidateInvitation(overBound).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(UsageError);
    expect((err as UsageError).message).toContain(
      "too long to be an invitation",
    );
  });

  test("a checksum mismatch is rejected (before any prompt) with a usage error", async () => {
    const encoded = await encodeInvitation(
      sampleToken(new Date(Date.now() + 3_600_000).toISOString()),
    );
    // Corrupt the final checksum character; the 4-byte checksum no longer matches.
    const last = encoded.slice(-1);
    const tampered = encoded.slice(0, -1) + (last === "A" ? "B" : "A");
    await expect(decodeAndValidateInvitation(tampered)).rejects.toBeInstanceOf(
      UsageError,
    );
    await expect(decodeAndValidateInvitation(tampered)).rejects.toThrow(
      CODE_TRANSCRIPTION_FAULT_TEXT,
    );
  });

  test("an expired invitation is rejected, naming the expiry time", async () => {
    const realNow = Date.now();
    const expires = new Date(realNow + 60_000).toISOString();
    // Encode while the token is still in the future (encodeInvitation requires it).
    const encoded = await encodeInvitation(sampleToken(expires));
    // Advance past the expiry; decode + validate must now reject by name.
    vi.useFakeTimers();
    vi.setSystemTime(new Date(realNow + 120_000));
    await expect(decodeAndValidateInvitation(encoded)).rejects.toThrow(
      `the invitation expired ${localTimeText(expires)}; ask your partner`,
    );
  });
});

// --- validateAccept (the no-commit phase, before the prompt) -----------------

// accept reads its y/N confirmation from stdin, so it cannot also take the CSV
// there. validateAccept runs before the prompt, so a `-` input is rejected up
// front (a UsageError naming a file path) instead of a stdin CSV starving the
// prompt into an EOF refusal. Both positional modes pass allowStdin: false.
async function expectStdinRejection(
  resolved: Parameters<typeof validateAccept>[0]["resolved"],
): Promise<void> {
  let caught: unknown;
  try {
    await validateAccept({ resolved, options: testOptions(), log: silentLog });
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(UsageError);
  // Match the stdin-specific phrasing, not just "file path": several unrelated
  // UsageErrors on this path (e.g. config reconciliation) also mention a file
  // path, so require the stdin rejection's own wording to avoid a pass for the
  // wrong reason.
  expect((caught as Error).message).toMatch(/stdin/);
  expect((caught as Error).message).toMatch(/file path/);
}

describe("validateAccept (the no-commit phase, before the prompt)", () => {
  test("validateAccept: an invalid invitation is rejected before the prompt", async () => {
    await expect(
      validateAccept({
        resolved: { mode: "offline", invitation: "not-a-valid-invitation" },
        options: testOptions(),
        log: silentLog,
      }),
    ).rejects.toBeInstanceOf(UsageError);
  });

  test("validateAccept: a missing or blank --identity is refused", async () => {
    // The acceptor records its OWN identity in the derived terms (the invitation
    // has the inviter's), so a valid invitation is not a label this party can
    // borrow: with none supplied, the acceptance stops. A blank value -- the
    // scripted `--identity "$ORG"` with ORG unset -- is none supplied.
    const encoded = await encodeInvitation(sampleToken(FUTURE()));
    for (const identity of [undefined, "", "   "])
      await expect(
        validateAccept({
          resolved: { mode: "offline", invitation: encoded },
          options: testOptions({ identity }),
          log: silentLog,
        }),
      ).rejects.toThrow(IDENTITY_REQUIRED);
  });

  test("validateAccept: an --identity still holding the init placeholder is refused", async () => {
    // Accepting authors a durable partnership under this party's own label, so the
    // template's placeholder is refused here exactly as no label at all -- whether
    // it was copied verbatim or with the whitespace a quoted argument leaves.
    const encoded = await encodeInvitation(sampleToken(FUTURE()));
    for (const identity of [
      PLACEHOLDER_IDENTITY,
      `  ${PLACEHOLDER_IDENTITY}  `,
    ])
      await expect(
        validateAccept({
          resolved: { mode: "offline", invitation: encoded },
          options: testOptions({ identity }),
          log: silentLog,
        }),
      ).rejects.toThrow(IDENTITY_STILL_PLACEHOLDER);
  });

  test("validateAccept: with no --identity, the answer at the terminal is this party's label", async () => {
    // The label the acceptance records is the one the operator typed, trimmed the
    // way a flag value is -- so what the partner reads and what the written
    // configuration holds is the answer, not the keystrokes around it.
    const encoded = await encodeInvitation(sampleToken(FUTURE()));
    const askIdentity = vi.fn().mockResolvedValue("  Agency B  ");
    const ready = await validateAccept({
      resolved: { mode: "offline", invitation: encoded },
      options: testOptions({ identity: undefined }),
      askIdentity,
      log: silentLog,
    });
    expect(askIdentity).toHaveBeenCalledTimes(1);
    expect(ready.dataSpec.linkageTerms.identity).toBe("Agency B");
  });

  test("validateAccept: --identity is answer enough; no question is asked over it", async () => {
    // The flag is the scripted path on both commands: where it names this party
    // there is nothing to ask, so an acceptance that could ask still does not.
    const encoded = await encodeInvitation(sampleToken(FUTURE()));
    const askIdentity = vi.fn().mockResolvedValue("Someone Else");
    const ready = await validateAccept({
      resolved: { mode: "offline", invitation: encoded },
      options: testOptions({ identity: "Agency B" }),
      askIdentity,
      log: silentLog,
    });
    expect(askIdentity).not.toHaveBeenCalled();
    expect(ready.dataSpec.linkageTerms.identity).toBe("Agency B");
  });

  test("validateAccept: a blank answer is absence, and the acceptance stops unnamed", async () => {
    // Blank at the question is treated as blank at the flag: absence, not a label. An
    // acceptance authors a durable partnership, so absence is where it stops --
    // pressing return past the question does not name this party the empty string.
    const encoded = await encodeInvitation(sampleToken(FUTURE()));
    for (const answer of ["", "   ", "\n"])
      await expect(
        validateAccept({
          resolved: { mode: "offline", invitation: encoded },
          options: testOptions({ identity: undefined }),
          askIdentity: vi.fn().mockResolvedValue(answer),
          log: silentLog,
        }),
      ).rejects.toThrow(IDENTITY_REQUIRED);
  });

  test("validateAccept: the init placeholder typed at the question is refused", async () => {
    // The one string that is not a label is refused whichever way it arrives, so
    // an operator who pastes the template's own field back at the question is told
    // the same thing as one who passes it on --identity.
    const encoded = await encodeInvitation(sampleToken(FUTURE()));
    await expect(
      validateAccept({
        resolved: { mode: "offline", invitation: encoded },
        options: testOptions({ identity: undefined }),
        askIdentity: vi.fn().mockResolvedValue(`  ${PLACEHOLDER_IDENTITY}  `),
        log: silentLog,
      }),
    ).rejects.toThrow(IDENTITY_STILL_PLACEHOLDER);
  });

  test("validateAccept: an element transform that cannot compile is refused before the prompt", async () => {
    // A `pad_left` with no `length` parses, decodes, and prepares: the factory
    // reads its params only when the pipeline is built, which on a run is key
    // realization. validateAccept compiles the invitation's element transforms
    // as it opens the invitation, ahead of the input, the connection,
    // and the consent display, so the operator is never asked to consent to an
    // exchange the run cannot start.
    const base = sampleToken(FUTURE());
    const terms = base.linkageTerms;
    const encoded = await encodeInvitation({
      ...base,
      linkageTerms: {
        ...terms,
        linkageKeys: [
          {
            ...terms.linkageKeys[0],
            elements: [
              {
                ...terms.linkageKeys[0].elements[0],
                transform: [{ function: "pad_left" }],
              },
            ],
          },
          ...terms.linkageKeys.slice(1),
        ],
      },
    });

    await expect(
      validateAccept({
        resolved: { mode: "offline", invitation: encoded },
        options: testOptions(),
        log: silentLog,
      }),
    ).rejects.toThrow(
      "This invitation holds a setting no exchange can use: a transform step " +
        "of its linkage keys that Alcove cannot run. Ask your partner for a " +
        "new invitation.",
    );
    expect(promptConfirmMock).not.toHaveBeenCalled();
  });

  test("validateAccept: a deduplicating invitation leaves this party one-to-one", async () => {
    // The hostile-flip guard at the CLI accept entry point. validateAccept derives
    // the acceptor's own terms (deriveAcceptedLinkageTerms) ahead of reading the
    // input, opening any connection, or prompting, and that derivation sets this
    // party's own deduplicate rather than adopting the invitation's -- so what the
    // inviter declares, or goes on to present at the terms exchange, cannot make
    // this party the "many" side. What it does agree to is the invitation's own
    // side, which the consent surface states.
    const base = sampleToken(new Date(Date.now() + 3_600_000).toISOString());
    const encoded = await encodeInvitation({
      ...base,
      linkageTerms: { ...base.linkageTerms, deduplicate: true },
    });
    const ready = await validateAccept({
      resolved: { mode: "offline", invitation: encoded },
      options: testOptions(),
      log: silentLog,
    });
    expect(ready.dataSpec.linkageTerms?.deduplicate).toBe(false);
    expect(ready.token.linkageTerms.deduplicate).toBe(true);
  });

  test("validateAccept: online retains the invitation's declared deduplicate for the run", async () => {
    // The other half of that guard. This party's own side is derived, so the
    // invitation's declaration for the INVITING party's side is what the consent
    // surface stated and what the exchange must hold its partner to -- and it
    // survives nowhere in the derived terms. The acceptance records it on the
    // prepared exchange, where runExchange refuses a partner presenting anything
    // else before a key or payload moves.
    for (const declared of [false, true]) {
      const base = sampleToken(FUTURE());
      const { error, ready } = await acceptOver({
        token: {
          ...base,
          linkageTerms: { ...base.linkageTerms, deduplicate: declared },
        },
        columns: LINKAGE_COLUMNS,
        loggerName: `accept-declared-deduplicate-${declared}`,
        mode: "online",
      });
      expect(error).toBeUndefined();
      const prepared = (
        ready as { prepared: { expectedPartnerDeduplicate?: boolean } }
      ).prepared;
      expect(prepared.expectedPartnerDeduplicate).toBe(declared);
    }
  });

  test("validateAccept: a deduplicating single-pass invitation derives before the prompt", async () => {
    // validateAccept derives the acceptor's terms ahead of the input, the
    // connection, and the consent display, so an invitation the run cannot honor is
    // refused before reaching a screen that would state what its grouping
    // discloses. Both strategies match a deduplicating cardinality, so this pair
    // derives -- with the acceptor's own side the derived false, whatever the
    // invitation declared.
    const base = sampleToken(new Date(Date.now() + 3_600_000).toISOString());
    const encoded = await encodeInvitation({
      ...base,
      linkageTerms: {
        ...base.linkageTerms,
        deduplicate: true,
        linkageStrategy: "single-pass",
      },
    });
    const ready = await validateAccept({
      resolved: { mode: "offline", invitation: encoded },
      options: testOptions(),
      log: silentLog,
    });
    expect(ready.dataSpec.linkageTerms?.deduplicate).toBe(false);
    expect(ready.dataSpec.linkageTerms?.linkageStrategy).toBe("single-pass");
    expect(ready.token.linkageTerms.deduplicate).toBe(true);
  });

  test("validateAccept: online rejects a missing input file before the prompt, as not found", async () => {
    const encoded = await encodeInvitation(
      sampleToken(new Date(Date.now() + 3_600_000).toISOString()),
    );
    await expect(
      validateAccept({
        resolved: {
          mode: "online",
          url: new URL("sftp://host/drop"),
          invitation: encoded,
          input: "/nonexistent/alcove-input.csv",
        },
        options: testOptions(),
        log: silentLog,
      }),
    ).rejects.toBeInstanceOf(InputNotFoundError);
  });

  test.skipIf(process.platform === "win32")(
    "validateAccept: online refuses a password reference in a Windows drive form the new configuration could not keep, naming the flag, before the input is read",
    async () => {
      const encoded = await encodeInvitation(
        sampleToken(new Date(Date.now() + 3_600_000).toISOString()),
      );
      const dir = fs.realpathSync(
        fs.mkdtempSync(path.join(tmpdir(), "alcove-accept-unsavable-")),
      );
      const previous = process.cwd();
      process.chdir(dir);
      try {
        const refusal = await validateAccept({
          resolved: {
            mode: "online",
            url: new URL("sftp://host/drop"),
            invitation: encoded,
            input: "/nonexistent/alcove-input.csv",
          },
          options: testOptions({
            configFile: path.join(dir, "alcove.yaml"),
            keyFile: path.join(dir, ".alcove.key"),
            serverPassword: "@C:\\pw",
          }),
          log: silentLog,
        }).catch((error: unknown) => error);
        expect(refusal).toBeInstanceOf(UsageError);
        expect((refusal as UsageError).message).toContain(
          "--server-password is @C:\\pw, ",
        );
        expect((refusal as UsageError).message).toContain(
          "Nothing was written.",
        );
        expect(fs.readdirSync(dir)).toEqual([]);
      } finally {
        process.chdir(previous);
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  test("validateAccept: online `-` input is rejected as a usage error before the prompt, not silently declined", async () => {
    const encoded = await encodeInvitation(
      sampleToken(new Date(Date.now() + 3_600_000).toISOString()),
    );
    await expectStdinRejection({
      mode: "online",
      url: new URL("sftp://host/drop"),
      invitation: encoded,
      input: "-",
    });
  });

  test("validateAccept: offline `-` input is rejected as a usage error before the prompt, not silently declined", async () => {
    const encoded = await encodeInvitation(
      sampleToken(new Date(Date.now() + 3_600_000).toISOString()),
    );
    await expectStdinRejection({
      mode: "offline",
      invitation: encoded,
      input: "-",
    });
  });
});

// --- `--consent-to-terms` (consentToTerms) relaxes the `-` rejection ---------
// With the prompt skipped, stdin is free for the CSV, so `-` is read rather than
// rejected. Run validateAccept with process.stdin replaced by a byte stream that
// emits a CSV then EOF, mirroring `cat data.csv | alcove accept --consent-to-terms - INVITE`.

/** A byte-stream stand-in for process.stdin that emits `csv` then ends. */
function makeStdin(csv: string): Readable {
  const stream = new Readable({ read() {} });
  stream.push(Buffer.from(csv, "utf8"));
  stream.push(null);
  return stream;
}

/** Run `fn` with process.stdin replaced by `stream`, restoring it after. */
async function withStdinStream<T>(
  stream: Readable,
  fn: () => Promise<T>,
): Promise<T> {
  const original = Object.getOwnPropertyDescriptor(process, "stdin");
  Object.defineProperty(process, "stdin", {
    value: stream,
    configurable: true,
  });
  try {
    return await fn();
  } finally {
    if (original !== undefined)
      Object.defineProperty(process, "stdin", original);
  }
}

/** Run `fn` with process.stdin replaced by a stream emitting `csv`, restoring it. */
async function withStdin<T>(csv: string, fn: () => Promise<T>): Promise<T> {
  return withStdinStream(makeStdin(csv), fn);
}

describe("'--consent-to-terms' (consentToTerms) relaxes the '-' rejection", () => {
  test("validateAccept: offline `-` with consentToTerms reads the CSV from stdin and proceeds", async () => {
    // A CSV the default linkage terms can satisfy, so the satisfiability pre-flight
    // passes and the dataSpec holds metadata inferred from the stdin header --
    // proof the CSV was actually read from stdin rather than `-` being rejected.
    const csv =
      "first_name,last_name,dob,ssn\nAlice,Smith,1990-01-02,223456789\n";
    const encoded = await encodeInvitation(
      sampleToken(new Date(Date.now() + 3_600_000).toISOString()),
    );
    const ready = await withStdin(csv, () =>
      validateAccept({
        resolved: { mode: "offline", invitation: encoded, input: "-" },
        options: testOptions(),
        consentToTerms: true,
        log: silentLog,
      }),
    );
    expect(ready.mode).toBe("offline");
    // The metadata names match the stdin header, so the stdin CSV reached the spec.
    expect(ready.dataSpec.metadata?.map((c) => c.name)).toEqual(
      expect.arrayContaining(["first_name", "last_name", "dob", "ssn"]),
    );
  });

  test("validateAccept: online `-` with consentToTerms reads the CSV from stdin and proceeds", async () => {
    // The online path gates stdin on consentToTerms exactly as the offline path
    // does; exercise it through the same stdin swap so the symmetric `-` relaxation
    // is covered on both branches, not just offline.
    const csv =
      "first_name,last_name,dob,ssn\nAlice,Smith,1990-01-02,223456789\n";
    const dir = fs.mkdtempSync(
      path.join(tmpdir(), "alcove-accept-online-stdin-"),
    );
    const encoded = await encodeInvitation(
      sampleToken(new Date(Date.now() + 3_600_000).toISOString()),
    );
    try {
      const ready = await withStdin(csv, () =>
        validateAccept({
          resolved: {
            mode: "online",
            url: new URL("sftp://host/drop"),
            invitation: encoded,
            input: "-",
          },
          options: testOptions({
            configFile: path.join(dir, "alcove.yaml"),
            keyFile: path.join(dir, ".alcove.key"),
          }),
          consentToTerms: true,
          log: silentLog,
        }),
      );
      expect(ready.mode).toBe("online");
      // The metadata names match the stdin header, so the stdin CSV reached the spec.
      expect(ready.dataSpec.metadata?.map((c) => c.name)).toEqual(
        expect.arrayContaining(["first_name", "last_name", "dob", "ssn"]),
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("validateAccept: an unsupported URL is rejected before the input file is read", async () => {
    const encoded = await encodeInvitation(
      sampleToken(new Date(Date.now() + 3_600_000).toISOString()),
    );
    // Both the URL is unsupported and the input file is missing; the URL is now
    // checked first (mirroring validateInvite), so the UsageError wins over the
    // file's exitCode-69 error -- proving the URL is validated before the read.
    await expect(
      validateAccept({
        resolved: {
          mode: "online",
          url: new URL("ws://host/path"),
          invitation: encoded,
          input: "/nonexistent/alcove-input.csv",
        },
        options: testOptions(),
        log: silentLog,
      }),
    ).rejects.toBeInstanceOf(UsageError);
  });
});

// --- connection_per_poll ignored on a non-sftp online URL --------------------
// A file:// URL resolves to filedrop, which holds no session, so an online accept
// passing --connection-per-poll must warn it is ignored rather than silently
// drop it. connectionFromURL applies the override only on sftp, so on filedrop the
// raw flag is the sole carrier of the operator's intent; validateAccept reads it
// and warns. On sftp the mode is valid, so the ignored-warning stays silent.

const CPP_CSV =
  "first_name,last_name,dob,ssn\nAlice,Smith,1990-01-02,223456789\n";

describe("connection_per_poll ignored on a non-sftp online URL", () => {
  test("validateAccept: online file:// URL with --connection-per-poll warns it is ignored", async () => {
    const dir = fs.mkdtempSync(
      path.join(tmpdir(), "alcove-accept-cpp-filedrop-"),
    );
    const input = path.join(dir, "input.csv");
    fs.writeFileSync(input, CPP_CSV);
    const encoded = await encodeInvitation(
      sampleToken(new Date(Date.now() + 3_600_000).toISOString()),
    );
    const log = getLogger("accept-cpp-filedrop-test");
    log.setLevel("silent");
    const infoSpy = vi.spyOn(log, "info");
    try {
      await validateAccept({
        resolved: {
          mode: "online",
          url: new URL(`file://${dir}`),
          invitation: encoded,
          input,
        },
        options: testOptions({
          configFile: path.join(dir, "alcove.yaml"),
          keyFile: path.join(dir, ".alcove.key"),
          connectionPerPoll: true,
        }),
        log,
      });
      expect(
        infoSpy.mock.calls.some(
          (c) =>
            typeof c[0] === "string" &&
            c[0].includes("--connection-per-poll") &&
            c[0].includes("will be ignored") &&
            c[0].includes("only supported on sftp"),
        ),
      ).toBe(true);
    } finally {
      infoSpy.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("validateAccept: online sftp URL with --connection-per-poll does not warn it is ignored", async () => {
    const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-accept-cpp-sftp-"));
    const input = path.join(dir, "input.csv");
    fs.writeFileSync(input, CPP_CSV);
    const encoded = await encodeInvitation(
      sampleToken(new Date(Date.now() + 3_600_000).toISOString()),
    );
    const log = getLogger("accept-cpp-sftp-test");
    log.setLevel("silent");
    const infoSpy = vi.spyOn(log, "info");
    try {
      await validateAccept({
        resolved: {
          mode: "online",
          url: new URL("sftp://host/drop"),
          invitation: encoded,
          input,
        },
        options: testOptions({
          configFile: path.join(dir, "alcove.yaml"),
          keyFile: path.join(dir, ".alcove.key"),
          connectionPerPoll: true,
          // A long poll interval keeps the wasteful-short-interval advisory silent
          // too, so no connection_per_poll warning of any kind appears on sftp.
          pollingFrequencyMs: 3_600_000,
        }),
        log,
      });
      expect(
        infoSpy.mock.calls.some(
          (c) =>
            typeof c[0] === "string" && c[0].includes("--connection-per-poll"),
        ),
      ).toBe(false);
    } finally {
      infoSpy.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// --- linkage pre-flight (block vs warn) --------------------------------------

// Write a temp CSV with the given header columns (one filler data row; the
// pre-flight reasons about column names, not values). Returns the path.
function writeInputCSV(columns: string[]): string {
  const id = `${process.pid}-${optionsCounter++}`;
  const file = path.join(tmpdir(), `alcove-accept-input-${id}.csv`);
  fs.writeFileSync(
    file,
    `${columns.join(",")}\n${columns.map(fillerValue).join(",")}\n`,
  );
  return file;
}

describe("linkage pre-flight (block vs warn)", () => {
  test("validateAccept: offline refuses (UsageError) when the CSV satisfies no linkage key", async () => {
    // The invitation's terms need first/last name, dob and ssn; a CSV with only
    // first_name can complete no key, so the pre-flight aborts before the prompt
    // rather than running an exchange that could only produce an empty result.
    const options = testOptions();
    const input = writeInputCSV(["first_name"]);
    try {
      const encoded = await encodeInvitation(sampleToken(FUTURE()));
      await expect(
        validateAccept({
          resolved: { mode: "offline", invitation: encoded, input },
          options,
          log: silentLog,
        }),
      ).rejects.toThrow(
        "this CSV has no column of type ssn for linkage field ssn, so all",
      );
    } finally {
      fs.rmSync(input, { force: true });
    }
  });

  test("validateAccept: offline refuses when the CSV satisfies only some keys", async () => {
    // last/first name + dob satisfy the name+dob keys but not the ssn keys. The
    // acceptance is refused -- offline runs no prepare, so this pre-flight is the
    // only place the refusal lands, and it fires before the prompt and before any
    // configuration or key file is written. It is a usage error (exit 64) that
    // names the missing columns, the first of them first, and counts the agreed
    // keys they cost.
    const options = testOptions();
    const input = writeInputCSV(["last_name", "first_name", "dob"]);
    try {
      const encoded = await encodeInvitation(sampleToken(FUTURE()));
      const raised = await validateAccept({
        resolved: { mode: "offline", invitation: encoded, input },
        options,
        log: silentLog,
      }).then(
        () => {
          throw new Error("the acceptance should have been refused");
        },
        (reason: unknown) => reason,
      );
      expect(raised).toBeInstanceOf(UsageError);
      const rendered = sanitizeErrorForDisplay(raised);
      expect(rendered.split("\n")).toEqual([
        "this CSV has no column of type ssn for linkage field ssn, so 22 of " +
          "the 25 agreed linkage keys cannot be produced from this input's " +
          "columns.",
        "To fix: provide a CSV that covers the required field types, or ask " +
          "your partner for an invitation with different linkage terms.",
        "caused by: this CSV has no column of type ssn4 for linkage field ssn4",
      ]);
    } finally {
      fs.rmSync(input, { force: true });
    }
  });

  describe("a key over a common_id field no column name gives", () => {
    const COMMON_ID_TOKEN: InvitationToken = (() => {
      const base = sampleToken(FUTURE());
      return {
        ...base,
        linkageTerms: {
          ...base.linkageTerms,
          linkageFields: [
            { name: "last_name", type: "last_name" },
            { name: "member_number", type: "common_id" },
          ],
          linkageKeys: [
            {
              name: "member number + last name",
              elements: [{ field: "member_number" }, { field: "last_name" }],
            },
          ],
        },
      };
    })();

    /** Accept `token` over a CSV with `columns`, over `kept` where given. */
    async function acceptCommonId(params: {
      columns: string[];
      token?: InvitationToken;
      run?: boolean;
      kept?: (configFile: string) => void;
    }): Promise<
      { ready: Awaited<ReturnType<typeof validateAccept>> } | { error: unknown }
    > {
      const options = testOptions();
      const input = writeInputCSV(params.columns);
      try {
        params.kept?.(options.configFile);
        return {
          ready: await validateAccept({
            resolved: {
              mode: "offline",
              invitation: await encodeInvitation(
                params.token ?? COMMON_ID_TOKEN,
              ),
              input,
            },
            options,
            log: silentLog,
            ...(params.run !== undefined && { run: params.run }),
          }),
        };
      } catch (error) {
        if (params.kept === undefined)
          expect(fs.existsSync(options.configFile)).toBe(false);
        return { error };
      } finally {
        fs.rmSync(input, { force: true });
        fs.rmSync(options.configFile, { force: true });
      }
    }

    async function offlineReady(
      params: Parameters<typeof acceptCommonId>[0],
    ): Promise<
      Extract<Awaited<ReturnType<typeof validateAccept>>, { mode: "offline" }>
    > {
      const outcome = await acceptCommonId(params);
      if ("error" in outcome) throw outcome.error;
      if (outcome.ready.mode !== "offline")
        throw new Error(`expected no run, got ${outcome.ready.mode}`);
      return outcome.ready;
    }

    async function refusal(
      params: Parameters<typeof acceptCommonId>[0],
    ): Promise<string> {
      const outcome = await acceptCommonId(params);
      if (!("error" in outcome))
        throw new Error("the acceptance should have been refused");
      expect(outcome.error).toBeInstanceOf(UsageError);
      return sanitizeErrorForDisplay(outcome.error);
    }

    test("a first acceptance lists every column to type and states no standardization", async () => {
      const ready = await offlineReady({
        columns: ["last_name", "member_number", "notes"],
      });
      expect(ready.columnSettingsToMake.types).toEqual(["common_id"]);
      expect(ready.dataSpec.metadata?.map(({ name }) => name)).toEqual([
        "last_name",
        "member_number",
        "notes",
      ]);
      expect(disclosedColumnNames(ready.dataSpec.metadata ?? [])).toEqual([]);
      expect(ready.dataSpec.standardization).toBeUndefined();
    });

    test("a detected column needs no type set", async () => {
      const ready = await offlineReady({ columns: ["last_name", "CIN"] });
      expect(ready.columnSettingsToMake.types).toEqual([]);
      expect(ready.dataSpec.standardization).toBeDefined();
    });

    test("a column whose name is too long for a configuration is left out of the list", async () => {
      const ready = await offlineReady({
        columns: ["last_name", "member_number", "x".repeat(257)],
      });
      expect(ready.dataSpec.metadata?.map(({ name }) => name)).toEqual([
        "last_name",
        "member_number",
      ]);
    });

    const TWO_IDS_TOKEN: InvitationToken = {
      ...COMMON_ID_TOKEN,
      linkageTerms: {
        ...COMMON_ID_TOKEN.linkageTerms,
        linkageFields: [
          { name: "last_name", type: "last_name" },
          { name: "member_number", type: "common_id" },
          { name: "case_number", type: "common_id" },
        ],
        linkageKeys: [
          {
            name: "both",
            elements: [
              { field: "member_number" },
              { field: "case_number" },
              { field: "last_name" },
            ],
          },
        ],
      },
    };

    test.each([
      ["neither column has the type", ["last_name", "member_no", "case_no"]],
      ["both columns have the type", ["last_name", "CIN", "Medicaid ID"]],
    ])(
      "a first acceptance over two such fields, where %s, states an entry for each to bind",
      async (_label, columns) => {
        const ready = await offlineReady({ columns, token: TWO_IDS_TOKEN });
        expect(ready.columnSettingsToMake).toEqual({
          types: ["common_id"],
          fields: ["member_number", "case_number"],
        });
        expect(ready.dataSpec.metadata?.map(({ name }) => name)).toEqual(
          columns,
        );
        const steps = defaultStepsForType("common_id");
        expect(ready.dataSpec.standardization).toEqual([
          expect.objectContaining({ output: "last_name", input: "last_name" }),
          {
            output: "member_number",
            input: "REPLACE_WITH_YOUR_COLUMN",
            steps,
          },
          { output: "case_number", input: "REPLACE_WITH_YOUR_COLUMN", steps },
        ]);
      },
    );

    test("a first acceptance over two such fields states an entry only for the one a key reads", async () => {
      const [both] = TWO_IDS_TOKEN.linkageTerms.linkageKeys;
      const ready = await offlineReady({
        columns: ["last_name", "case_no"],
        token: {
          ...TWO_IDS_TOKEN,
          linkageTerms: {
            ...TWO_IDS_TOKEN.linkageTerms,
            linkageKeys: [
              {
                ...both,
                elements: [{ field: "case_number" }, { field: "last_name" }],
              },
            ],
          },
        },
      });
      expect(ready.columnSettingsToMake).toEqual({
        types: ["common_id"],
        fields: ["case_number"],
      });
      expect(ready.dataSpec.standardization).toEqual([
        expect.objectContaining({ output: "last_name", input: "last_name" }),
        {
          output: "case_number",
          input: "REPLACE_WITH_YOUR_COLUMN",
          steps: defaultStepsForType("common_id"),
        },
      ]);
    });

    /** What the handler prints accepting `token` over `columns`, online
     * where `url` is set, and the configuration file it writes. */
    async function printedAccepting(params: {
      columns: string[];
      token?: InvitationToken;
      url?: boolean;
    }): Promise<{ stderr: string; configFile: string }> {
      const { dir, configFile, keyFile } = offlineAcceptFixture();
      const input = writeInputCSV(params.columns);
      const exit = captureProcessExit();
      const stdio = captureStdio();
      try {
        const encoded = await encodeInvitation(params.token ?? COMMON_ID_TOKEN);
        await acceptHandler({
          _: [],
          $0: "alcove",
          identity: "Agency B",
          args: [
            ...(params.url === true
              ? [platformFileUrl("/mnt/share").href]
              : []),
            encoded,
            input,
          ],
          "consent-to-terms": true,
          "config-file": configFile,
          "key-file": keyFile,
          "log-level": "info",
          record: false,
        } as unknown as Arguments);
        expect(exit).not.toHaveBeenCalled();
        expect(fs.existsSync(configFile)).toBe(true);
        return { stderr: stdio.stderrWrites.join(""), configFile };
      } finally {
        stdio.restore();
        exit.mockRestore();
        fs.rmSync(input, { force: true });
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }

    const NOT_RUN = "this acceptance did not run the exchange: ";
    const RUN_NEXT = "Run 'alcove exchange' with your input file to conduct";

    test("the operator is told which type to set on the column to match on, and where", async () => {
      const columns = ["last_name", "member_number"];
      const { stderr, configFile } = await printedAccepting({ columns });
      const step =
        "the invitation's terms match on a column of type common_id, and no " +
        "column of your input file has that type. In the metadata block of " +
        `${configFile}, set type: common_id and role: linkage on the column ` +
        "to match on, then run 'alcove exchange' with your input file.";
      expect(stderr).toContain(step);
      expect(stderr).not.toContain(NOT_RUN);

      const stopped = await printedAccepting({ columns, url: true });
      expect(stopped.stderr).toContain(
        NOT_RUN + step.replace(configFile, () => stopped.configFile),
      );
      expect(stopped.stderr).not.toContain(RUN_NEXT);
      expect(runOnlineBootstrap).not.toHaveBeenCalled();
    });

    test("the operator is told each field whose column to name, and where", async () => {
      const { stderr, configFile } = await printedAccepting({
        columns: ["last_name", "member_no", "case_no"],
        token: TWO_IDS_TOKEN,
        url: true,
      });
      expect(stderr).toContain(
        `${NOT_RUN}nothing states which column of your input file each of ` +
          "these common_id fields of the invitation reads:\n" +
          "  - member_number\n" +
          "  - case_number\n" +
          `In ${configFile}, find each field's entry in the standardization ` +
          "block by its output, and set its input to the name of your " +
          "column. In the metadata block, set type: common_id and role: " +
          "linkage on each of those columns. Then run 'alcove exchange' with " +
          "your input file.",
      );
      expect(stderr).not.toContain(RUN_NEXT);
    });

    test("a detected column leaves the operator no type to set", async () => {
      const { stderr } = await printedAccepting({
        columns: ["last_name", "CIN"],
      });
      expect(stderr).not.toContain("common_id fields of the invitation");
      expect(stderr).not.toContain("match on a column of type");
    });

    test("a file with one column for two such fields is refused", async () => {
      expect(
        await refusal({ columns: ["last_name", "CIN"], token: TWO_IDS_TOKEN }),
      ).toContain(
        "nothing states which column of this CSV linkage field case_number " +
          "(common_id) reads",
      );
    });

    test.each([
      ["runs the exchange otherwise", undefined, "columnTypes"],
      ["is given --no-run", false, "noRun"],
    ] as const)(
      "a webrtc acceptance that %s stops",
      async (_label, run, stop) => {
        const ready = await offlineReady({
          columns: ["last_name", "member_number"],
          token: {
            ...COMMON_ID_TOKEN,
            connectionEndpoint: {
              channel: "webrtc",
              host: "signaling.example.org",
              port: 443,
              path: "/",
            },
          },
          ...(run !== undefined && { run }),
        });
        expect(ready.stop).toBe(stop);
        expect(ready.columnSettingsToMake.types).toEqual(["common_id"]);
      },
    );

    test("an input lacking another field too is refused, naming no configuration to edit", async () => {
      const rendered = await refusal({ columns: ["member_number", "notes"] });
      expect(rendered).toContain(
        "this CSV has no column of type last_name for linkage field last_name",
      );
      expect(rendered.split("\n")).toContain(
        "To fix: provide a CSV that covers the required field types other " +
          "than common_id, then accept again, or ask your partner for an " +
          "invitation with different linkage terms.",
      );
      expect(rendered).not.toContain("configuration");
    });

    test("a key whose date of birth drops every record is refused and writes nothing", async () => {
      const token: InvitationToken = {
        ...COMMON_ID_TOKEN,
        linkageTerms: {
          ...COMMON_ID_TOKEN.linkageTerms,
          linkageFields: [
            { name: "dob", type: "date_of_birth" },
            { name: "member_number", type: "common_id" },
          ],
          linkageKeys: [
            {
              name: "member number + dob",
              elements: [
                { field: "member_number" },
                {
                  field: "dob",
                  transform: [
                    { function: "parse_date", params: { inputFormat: "YYYY" } },
                  ],
                },
              ],
            },
          ],
        },
      };
      const rendered = await refusal({
        columns: ["dob", "member_no"],
        token,
      });
      expect(rendered).toContain(
        "the input date format in a transform step of linkage key 1. Ask " +
          "your partner for a new invitation.",
      );
    });

    test("an input lacking a requested column too is refused", async () => {
      expect(
        await refusal({
          columns: ["last_name", "member_number"],
          token: {
            ...COMMON_ID_TOKEN,
            linkageTerms: {
              ...COMMON_ID_TOKEN.linkageTerms,
              payload: { receive: [{ name: "case_manager" }] },
            },
          },
        }),
      ).toContain("requests a column your input file does not have");
    });

    test.each([
      ["with no such column", ["last_name", "member_number"], ""],
      [
        "whose input lacks another field too",
        ["member_number", "notes"],
        "Provide a CSV that covers the other required field types, or ask ",
      ],
    ])(
      "a kept configuration %s is refused, naming the edit",
      async (_label, columns, csvStep) => {
        expect(
          (
            await refusal({
              columns,
              kept: (configFile) =>
                saveConfig(configFile, {
                  connection: {
                    channel: "filedrop",
                    path: platformAbsolutePath("/mnt/share"),
                  },
                  linkageTerms: {
                    ...COMMON_ID_TOKEN.linkageTerms,
                    identity: "Acceptor Org",
                  },
                }),
            })
          ).split("\n"),
        ).toContain(
          "To fix: in a metadata block of the exchange's configuration, give " +
            "the column the type common_id and the role linkage. That block " +
            "then lists every column the exchange uses. " +
            "See https://alcoveproject.org/docs/CLI#declaring-a-columns-type. " +
            (csvStep || "Or ask ") +
            "your partner for an invitation with different linkage terms.",
        );
      },
    );
  });
});

// --- the disclosure the invitation will not accept ---------------------------

/**
 * An invitation whose inviter declares `receive` -- what it will accept FROM the
 * acceptor. deriveAcceptedLinkageTerms mirrors it onto the acceptor's own
 * `payload.send`, which is what the acceptance writes and what
 * assertPayloadSendDisclosed holds the acceptor's metadata to. `output` overrides
 * the inviter's output direction; the acceptor's `shareWithPartner` is the mirror
 * of the inviter's `expectsOutput`, so it is what decides whether this party's
 * disclosure actually crosses.
 */
function tokenDeclaringReceive(
  receive: Array<{ name: string }> | undefined,
  output?: LinkageTerms["output"],
): InvitationToken {
  const base = sampleToken(FUTURE());
  return {
    ...base,
    linkageTerms: {
      ...base.linkageTerms,
      ...(output !== undefined ? { output } : {}),
      payload: { receive },
    },
  };
}

/** What an acceptance of `token` over `columns` returned, or threw. */
async function acceptOver(params: {
  token: InvitationToken;
  columns: string[];
  loggerName: string;
  mode?: "online" | "offline";
  options?: CommonBootstrapOptions;
}): Promise<{ error: unknown; ready: unknown }> {
  const { token, columns, loggerName, mode = "offline" } = params;
  const options = params.options ?? testOptions();
  const input = writeInputCSV(columns);
  const log = getLogger(loggerName);
  log.setLevel("silent");
  let error: unknown;
  let ready: unknown;
  try {
    const encoded = await encodeInvitation(token);
    ready = await validateAccept({
      resolved:
        mode === "online"
          ? {
              mode: "online",
              url: new URL("sftp://host/drop"),
              invitation: encoded,
              input,
            }
          : { mode: "offline", invitation: encoded, input },
      options,
      log,
    });
  } catch (err) {
    error = err;
  }
  fs.rmSync(input, { force: true });
  return { error, ready };
}

// --- the count-only shape, at the accept boundary ----------------------------

/** An invitation in exactly the count-only shape the specification admits: the
 * default terms narrowed to one linkage key, which is the only one of the five
 * rules the defaults break. */
function countOnlyToken(): InvitationToken {
  const base = sampleToken(FUTURE());
  return {
    ...base,
    linkageTerms: {
      ...base.linkageTerms,
      algorithm: "psi-c",
      linkageKeys: base.linkageTerms.linkageKeys.slice(0, 1),
    },
  };
}

/** Save at `configFile` a configuration under `linkageTerms` whose metadata
 * block declares the linkage columns and an `ID` record identifier sent. */
function saveConfigSendingId(
  configFile: string,
  linkageTerms: LinkageTerms,
): void {
  saveConfig(configFile, {
    connection: { channel: "filedrop", path: "/mnt/share" },
    linkageTerms,
    metadata: [
      ...inferMetadata(LINKAGE_COLUMNS, []),
      { name: "ID", type: "identifier", role: "identifier", isPayload: true },
    ],
  });
}

describe("the count-only shape, at the accept boundary", () => {
  test.each([
    "ID",
    "identifier",
    "case_id",
    "ClientID",
    "MRN",
    "PatientID",
    "RecordID",
    "MemberID",
    "case_number",
    "record_no",
    "RecordNo",
  ])(
    "validateAccept: a count-only acceptance over an inferred %s column sends nothing and is not refused",
    async (identifierColumn) => {
      // Inference sends no column, so a count-only invitation meets nothing to
      // refuse over an identifier column of any spelling.
      const { error, ready } = await acceptOver({
        token: countOnlyToken(),
        columns: [...LINKAGE_COLUMNS, identifierColumn],
        loggerName: `accept-count-only-infers-${identifierColumn}`,
      });
      expect(error).toBeUndefined();
      const { mode, dataSpec } = ready as Awaited<
        ReturnType<typeof validateAccept>
      >;
      expect(mode).toBe("offline");
      expect(
        dataSpec.metadata?.find((column) => column.name === identifierColumn),
      ).toMatchObject({ role: "identifier", isPayload: false });
    },
  );

  test("validateAccept: refuses a count-only invitation over a kept configuration that declares a column sent", async () => {
    // The count-only rule this party's own metadata holds: the kept block marks
    // `ID` for transmission, and a count-only exchange moves no data column in
    // either direction. Refused at the accept boundary, naming what to clear --
    // not left to the algorithm gate, which says only that no count-only run
    // path exists yet.
    const options = testOptions();
    const base = sampleTerms("Acceptor Org");
    saveConfigSendingId(options.configFile, {
      ...base,
      algorithm: "psi-c",
      linkageKeys: base.linkageKeys.slice(0, 1),
    });
    const stdio = captureStdio();
    try {
      const { error, ready } = await acceptOver({
        token: countOnlyToken(),
        columns: [...LINKAGE_COLUMNS, "ID"],
        loggerName: "accept-count-only-transmits",
        options,
      });
      expect(ready).toBeUndefined();
      expect(error).toBeInstanceOf(UsageError);
      expect((error as Error).message).toMatch(/sends no data columns/);
      // Named by the rule rather than by the column, matching every other
      // refusal composed beside a partner's document.
      expect((error as Error).message).not.toContain("ID");
      expect(fs.existsSync(options.keyFile)).toBe(false);
    } finally {
      stdio.restore();
      fs.rmSync(options.configFile, { force: true });
    }
  });

  test("validateAccept: online prepares a count-only acceptance over identifier columns, sending nothing", async () => {
    const { error, ready } = await acceptOver({
      token: countOnlyToken(),
      columns: [...LINKAGE_COLUMNS, "case_id", "PersonalID"],
      loggerName: "accept-count-only-infers-online",
      mode: "online",
    });
    expect(error).toBeUndefined();
    const accepted = ready as Awaited<ReturnType<typeof validateAccept>>;
    expect(accepted.mode).toBe("online");
    if (accepted.mode !== "online") return;
    expect(
      accepted.prepared.metadata.filter((column) => column.isPayload),
    ).toEqual([]);
  });

  test("validateAccept: a count-only invitation over a file that sends nothing is not refused here", async () => {
    // The rule reads what this party's marks would transmit, not the algorithm
    // alone: a file of recognized linkage columns discloses nothing, so acceptance
    // completes and the count-only algorithm meets only the run-side gate.
    const { error, ready } = await acceptOver({
      token: countOnlyToken(),
      columns: LINKAGE_COLUMNS,
      loggerName: "accept-count-only-sends-nothing",
    });
    expect(error).toBeUndefined();
    expect((ready as { mode: string }).mode).toBe("offline");
  });

  test("validateAccept: a crafted count-only invitation outside the shape is refused at the decode", async () => {
    // The rules the terms hold, on the partner's document: minting one is
    // refused by the same schema, so it reaches this party only as a crafted token
    // -- and the decode is where the acceptance meets it, before the prompt.
    const base = countOnlyToken();
    const crafted = await encodeRawInvitation({
      ...base,
      linkageTerms: {
        ...base.linkageTerms,
        deduplicate: true,
      },
    });
    const err = await decodeAndValidateInvitation(crafted).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(UsageError);
    expect((err as Error).message).toMatch(/set deduplicate to false/);
  });

  test.each(["offline", "online"] as const)(
    "validateAccept: %s refuses a kept configuration that discloses a column where the invitation accepts none",
    async (mode) => {
      const options = testOptions();
      saveConfigSendingId(options.configFile, {
        ...sampleTerms("Acceptor Org"),
        payload: { send: [] },
      });
      const stdio = captureStdio();
      try {
        const { error, ready } = await acceptOver({
          token: tokenDeclaringReceive([]),
          columns: [...LINKAGE_COLUMNS, "ID", "notes"],
          loggerName: `accept-refused-disclosure-${mode}`,
          mode,
          options,
        });
        expect(ready).toBeUndefined();
        expect(error).toBeInstanceOf(UsageError);
        // A column the metadata does not declare is not sent, so it is not
        // named.
        expect((error as Error).message).toContain(
          'payload: existing send=["ID"] vs required send=[]',
        );
        expect((error as Error).message).toContain("is_payload");
      } finally {
        stdio.restore();
        fs.rmSync(options.configFile, { force: true });
      }
    },
  );

  test("validateAccept: an inferred metadata block discloses nothing, so an empty receive is accepted", async () => {
    // Inference sends no column, an `id` column and a column it does not
    // recognize included, so there is nothing for the invitation to refuse.
    // A zero-width joiner rather than an ESC: this name comes from the CSV
    // header, which the read strips every control character from.
    const hostile = `notes\u200d[0m`;
    for (const mode of ["offline", "online"] as const) {
      const { error, ready } = await acceptOver({
        token: tokenDeclaringReceive([]),
        columns: [...LINKAGE_COLUMNS, "id", "identifier", hostile],
        loggerName: `accept-refused-disclosure-inferred-${mode}`,
        mode,
      });
      expect(error).toBeUndefined();
      const { dataSpec } = ready as Awaited<ReturnType<typeof validateAccept>>;
      expect(dataSpec.metadata).toBeDefined();
      expect(disclosedColumnNames(dataSpec.metadata ?? [])).toEqual([]);
    }
  });

  test("validateAccept: offline warns that a --server-* override is ignored", async () => {
    // The offline path builds the connection block from connectionFromEndpoint (a
    // placeholder here, since sampleToken has no endpoint; or an endpoint seed
    // when one is present -- the warning reads only `options`, so it fires the same
    // way either way), so a --server-* override cannot take effect; it must be
    // reported rather than silently dropped.
    const input = writeInputCSV(["first_name", "last_name", "dob", "ssn"]);
    const log = getLogger("accept-offline-override-warn");
    log.setLevel("silent");
    const infoSpy = vi.spyOn(log, "info");
    try {
      const encoded = await encodeInvitation(sampleToken(FUTURE()));
      const ready = await validateAccept({
        resolved: { mode: "offline", invitation: encoded, input },
        options: testOptions({ serverUsername: "alice" }),
        log,
      });
      expect(ready.mode).toBe("offline");
      expect(
        infoSpy.mock.calls.some(
          (c) =>
            typeof c[0] === "string" &&
            c[0].includes("--server-username") &&
            c[0].includes("no effect on an offline invite/accept"),
        ),
      ).toBe(true);
    } finally {
      infoSpy.mockRestore();
      fs.rmSync(input, { force: true });
    }
  });

  test("validateAccept: offline reports an ignored --server-* override before an aborting input read", async () => {
    // The warning is emitted ahead of the config reconciliation and the input
    // read, both of which abort: an operator whose accept fails on the CSV still
    // reads that the --server-* flags they passed have no effect, rather than
    // rerunning with a fixed CSV to learn it.
    const missingInput = path.join(
      tmpdir(),
      `alcove-accept-absent-${process.pid}-${optionsCounter++}.csv`,
    );
    const log = getLogger("accept-offline-override-warn-before-abort");
    log.setLevel("silent");
    const infoSpy = vi.spyOn(log, "info");
    try {
      const encoded = await encodeInvitation(sampleToken(FUTURE()));
      await expect(
        validateAccept({
          resolved: {
            mode: "offline",
            invitation: encoded,
            input: missingInput,
          },
          options: testOptions({ serverUsername: "alice" }),
          log,
        }),
      ).rejects.toThrow(`has no file named ${path.basename(missingInput)}`);
      expect(
        infoSpy.mock.calls.some(
          (c) =>
            typeof c[0] === "string" &&
            c[0].includes("--server-username") &&
            c[0].includes("no effect on an offline invite/accept"),
        ),
      ).toBe(true);
    } finally {
      infoSpy.mockRestore();
    }
  });

  test("validateAccept: online does not warn about a --server-* override (it is applied)", async () => {
    // The online path builds the connection from the URL through
    // applyConnectionOverrides, so the override takes effect and no
    // ignored-override warning is emitted.
    const dir = fs.mkdtempSync(
      path.join(tmpdir(), "alcove-accept-online-override-"),
    );
    const input = path.join(dir, "input.csv");
    fs.writeFileSync(
      input,
      "first_name,last_name,dob,ssn\nAlice,Smith,1990-01-02,223456789\n",
    );
    const log = getLogger("accept-online-override-nowarn");
    log.setLevel("silent");
    const infoSpy = vi.spyOn(log, "info");
    try {
      const encoded = await encodeInvitation(sampleToken(FUTURE()));
      const ready = await validateAccept({
        resolved: {
          mode: "online",
          url: new URL("sftp://host/drop"),
          invitation: encoded,
          input,
        },
        options: testOptions({
          configFile: path.join(dir, "alcove.yaml"),
          keyFile: path.join(dir, ".alcove.key"),
          serverUsername: "alice",
        }),
        log,
      });
      expect(ready.mode).toBe("online");
      if (ready.mode !== "online") return;
      if (ready.connection.channel !== "sftp") throw new Error("expected sftp");
      expect(ready.connection.server.username).toBe("alice");
      expect(
        infoSpy.mock.calls.some(
          (c) =>
            typeof c[0] === "string" &&
            c[0].includes("no effect on an offline invite/accept"),
        ),
      ).toBe(false);
    } finally {
      infoSpy.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("validateAccept: offline warns that a connection-options override is ignored", async () => {
    // The offline path builds the connection block from connectionFromEndpoint
    // (placeholder or endpoint seed), which has no `options` block, so a
    // connection-options override cannot take effect; it must be reported with a
    // remedy pointing at connection.options, distinct from the server warning.
    const input = writeInputCSV(["first_name", "last_name", "dob", "ssn"]);
    const log = getLogger("accept-offline-opt-override-warn");
    log.setLevel("silent");
    const infoSpy = vi.spyOn(log, "info");
    try {
      const encoded = await encodeInvitation(sampleToken(FUTURE()));
      const ready = await validateAccept({
        resolved: { mode: "offline", invitation: encoded, input },
        options: testOptions({ maxReconnectAttempts: 3 }),
        log,
      });
      expect(ready.mode).toBe("offline");
      expect(
        infoSpy.mock.calls.some(
          (c) =>
            typeof c[0] === "string" &&
            c[0].includes("--max-reconnect-attempts") &&
            c[0].includes("connection.options"),
        ),
      ).toBe(true);
    } finally {
      infoSpy.mockRestore();
      fs.rmSync(input, { force: true });
    }
  });

  test("validateAccept: offline does not warn about connection.options when no options flag is set", async () => {
    // No connection-options flag is set, so the connection.options warning must
    // stay silent on the offline accept path.
    const input = writeInputCSV(["first_name", "last_name", "dob", "ssn"]);
    const log = getLogger("accept-offline-no-opt-warn");
    log.setLevel("silent");
    const infoSpy = vi.spyOn(log, "info");
    try {
      const encoded = await encodeInvitation(sampleToken(FUTURE()));
      const ready = await validateAccept({
        resolved: { mode: "offline", invitation: encoded, input },
        options: testOptions(),
        log,
      });
      expect(ready.mode).toBe("offline");
      expect(
        infoSpy.mock.calls.some(
          (c) =>
            typeof c[0] === "string" && c[0].includes("connection.options"),
        ),
      ).toBe(false);
    } finally {
      infoSpy.mockRestore();
      fs.rmSync(input, { force: true });
    }
  });

  test("validateAccept: online does not warn about a connection-options override (it is applied)", async () => {
    // The online path builds the connection from the URL through
    // applyConnectionOverrides, so a connection-options override takes effect and
    // no ignored-override warning is emitted.
    const dir = fs.mkdtempSync(
      path.join(tmpdir(), "alcove-accept-online-opt-override-"),
    );
    const input = path.join(dir, "input.csv");
    fs.writeFileSync(
      input,
      "first_name,last_name,dob,ssn\nAlice,Smith,1990-01-02,223456789\n",
    );
    const log = getLogger("accept-online-opt-override-nowarn");
    log.setLevel("silent");
    const infoSpy = vi.spyOn(log, "info");
    try {
      const encoded = await encodeInvitation(sampleToken(FUTURE()));
      const ready = await validateAccept({
        resolved: {
          mode: "online",
          url: new URL("sftp://host/drop"),
          invitation: encoded,
          input,
        },
        options: testOptions({
          configFile: path.join(dir, "alcove.yaml"),
          keyFile: path.join(dir, ".alcove.key"),
          maxReconnectAttempts: 5,
        }),
        log,
      });
      expect(ready.mode).toBe("online");
      if (ready.mode !== "online") return;
      expect(ready.connection.options?.maxReconnectAttempts).toBe(5);
      expect(
        infoSpy.mock.calls.some(
          (c) =>
            typeof c[0] === "string" && c[0].includes("connection.options"),
        ),
      ).toBe(false);
    } finally {
      infoSpy.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("validateAccept: offline split-seed accept does not warn on --no-retain-files (seed forces retain on)", async () => {
    // A split-directory endpoint seeds the connection with SPLIT_SEED_OPTIONS (the
    // retain trio = true) and applies no override, so an explicit --no-retain-files
    // (retainFiles === false) is dropped and the seed's retain_files: true stands.
    // The `=== true` gate declines to warn on the negated form -- it is not an
    // enabling override, and warning would name --retain-files for a flag the
    // operator typed as --no-retain-files. This mirrors the online split path,
    // which also forces retain on and warns nothing. Pins the SPLIT_SEED_OPTIONS x
    // gate interaction the helper-level tests do not reach.
    const input = writeInputCSV(["first_name", "last_name", "dob", "ssn"]);
    const endpoint: ConnectionEndpoint = {
      channel: "sftp",
      host: "inviter-host",
      inboundPath: "/exchange/inviter-in",
      outboundPath: "/exchange/inviter-out",
    };
    const log = getLogger("accept-offline-split-seed-no-retain");
    log.setLevel("silent");
    const warnSpy = vi.spyOn(log, "warn");
    try {
      const encoded = await encodeInvitation(
        splitEndpointToken(FUTURE(), endpoint),
      );
      const ready = await validateAccept({
        resolved: { mode: "offline", invitation: encoded, input },
        options: testOptions({ retainFiles: false }),
        log,
      });
      expect(ready.mode).toBe("offline");
      if (ready.mode !== "offline") return;
      if (ready.connection.channel !== "sftp") throw new Error("expected sftp");
      // The seed forces retain on despite --no-retain-files.
      expect(ready.connection.options?.retainFiles).toBe(true);
      // No --retain-files warning: the gate declines on the negated form.
      expect(
        warnSpy.mock.calls.some(
          (c) =>
            typeof c[0] === "string" &&
            c[0].includes("--retain-files") &&
            c[0].includes("connection.options"),
        ),
      ).toBe(false);
    } finally {
      warnSpy.mockRestore();
      fs.rmSync(input, { force: true });
    }
  });
});

// --- the WebRTC peer-addressing role -----------------------------------------

describe("the WebRTC peer-addressing role", () => {
  test("validateAccept: offline stamps role: acceptor onto a seeded webrtc connection", async () => {
    // The accepting side derives its WebRTC rendezvous peer id from the `acceptor`
    // label, and the persisted connection block is the only place a later
    // `alcove exchange` can learn which side it is on -- the operator never
    // authors it. Given no input file this acceptance writes that block and stops,
    // so the stamp is asserted on the connection it writes.
    const endpoint: ConnectionEndpoint = {
      channel: "webrtc",
      host: "peer.example.org",
      path: "/psi",
    };
    const encoded = await encodeInvitation(sampleToken(FUTURE(), endpoint));
    const ready = await validateAccept({
      resolved: { mode: "offline", invitation: encoded },
      options: testOptions(),
      log: silentLog,
    });
    expect(ready.mode).toBe("offline");
    if (ready.mode !== "offline") return;
    if (ready.connection.channel !== "webrtc")
      throw new Error("expected webrtc");
    expect(ready.connection.role).toBe("acceptor");
    // The stamp rides along with the seeded locator rather than replacing it.
    expect(ready.connection.server.host).toBe("peer.example.org");
    expect(ready.connection.server.path).toBe("/psi");
  });

  test("validateAccept: offline leaves a non-webrtc connection without a role", async () => {
    // `role` is a WebRTC-only field, so an sftp acceptance (here the placeholder
    // block an endpoint-less invitation seeds) has no such key at all.
    const input = writeInputCSV(["first_name", "last_name", "dob", "ssn"]);
    try {
      const encoded = await encodeInvitation(sampleToken(FUTURE()));
      const ready = await validateAccept({
        resolved: { mode: "offline", invitation: encoded, input },
        options: testOptions(),
        log: silentLog,
      });
      expect(ready.mode).toBe("offline");
      if (ready.mode !== "offline") return;
      expect(ready.connection.channel).toBe("sftp");
      expect(Object.keys(ready.connection)).not.toContain("role");
    } finally {
      fs.rmSync(input, { force: true });
    }
  });
});

describe("an sftp invitation naming its SFTP relay", () => {
  const RELAY_ENDPOINT: ConnectionEndpoint = {
    channel: "sftp",
    host: "sftp.example.org",
    port: 2222,
    path: "/exchange",
    relayUrl: "wss://sftp.example.org/sftp",
  };

  test("validateAccept: offline seeds a connection that names the relay as sftp_relay", async () => {
    const input = writeInputCSV(["first_name", "last_name", "dob", "ssn"]);
    try {
      const encoded = await encodeInvitation(
        sampleToken(FUTURE(), RELAY_ENDPOINT),
      );
      const ready = await validateAccept({
        resolved: { mode: "offline", invitation: encoded, input },
        options: testOptions(),
        log: silentLog,
      });
      expect(ready.mode).toBe("offline");
      if (ready.mode !== "offline") return;
      expect(ready.connection).toEqual({
        channel: "sftp",
        server: {
          host: "sftp.example.org",
          port: 2222,
          path: "/exchange",
          username: expect.any(String),
        },
        sftpRelay: "wss://sftp.example.org/sftp",
      });
    } finally {
      fs.rmSync(input, { force: true });
    }
  });

  test.each([
    ["the invitation's server", "sftp://sftp.example.org:2222/exchange", true],
    ["another server", "sftp://other.example.org:2222/exchange", false],
    ["another port", "sftp://sftp.example.org/exchange", false],
  ])(
    "validateAccept: online with a URL naming %s keeps the relay only for the server it reaches",
    async (_name, url, keeps) => {
      const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-accept-relay-"));
      const input = writeInputCSV(["first_name", "last_name", "dob", "ssn"]);
      try {
        const encoded = await encodeInvitation(
          sampleToken(FUTURE(), RELAY_ENDPOINT),
        );
        const ready = await validateAccept({
          resolved: {
            mode: "online",
            url: new URL(url),
            invitation: encoded,
            input,
          },
          options: testOptions({
            configFile: path.join(dir, "alcove.yaml"),
            keyFile: path.join(dir, ".alcove.key"),
            serverUsername: "alice",
          }),
          log: silentLog,
        });
        expect(ready.mode).toBe("online");
        if (ready.connection.channel !== "sftp")
          throw new Error("expected sftp");
        expect(ready.connection.sftpRelay).toBe(
          keeps ? "wss://sftp.example.org/sftp" : undefined,
        );
      } finally {
        fs.rmSync(input, { force: true });
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  test.each([
    ["offline", undefined],
    ["online", new URL("sftp://sftp.example.org:2222/exchange")],
  ])(
    "validateAccept: %s refuses a relay not in the accepted form",
    async (mode, url) => {
      const input = writeInputCSV(["first_name", "last_name", "dob", "ssn"]);
      try {
        for (const relayUrl of [
          "WSS://sftp.example.org/sftp",
          "wss://SFTP.example.org/sftp",
          "wss://sftp.example.org:443/sftp",
        ]) {
          const invitation = await encodeRawInvitation({
            ...sampleToken(FUTURE(), { ...RELAY_ENDPOINT, relayUrl }),
            version: "2",
          });
          await expect(
            validateAccept({
              resolved: { mode, url, invitation, input } as Parameters<
                typeof validateAccept
              >[0]["resolved"],
              options: testOptions({ serverUsername: "alice" }),
              log: silentLog,
            }),
          ).rejects.toThrow(/relayUrl/);
        }
      } finally {
        fs.rmSync(input, { force: true });
      }
    },
  );

  test("handler: the configuration an acceptance writes names the relay as sftp_relay, and loads", async () => {
    const { dir, input, configFile, keyFile } = offlineAcceptFixture();
    const exit = captureProcessExit();
    try {
      const encoded = await encodeInvitation(
        sampleToken(FUTURE(), RELAY_ENDPOINT),
      );
      await acceptHandler({
        _: [],
        $0: "alcove",
        identity: "Agency B",
        args: [encoded, input],
        "consent-to-terms": true,
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "silent",
        record: false,
      } as unknown as Arguments);
      expect(exit).not.toHaveBeenCalled();
      const written = YAML.parse(fs.readFileSync(configFile, "utf8")) as {
        connection: Record<string, unknown>;
      };
      expect(written.connection.sftp_relay).toBe("wss://sftp.example.org/sftp");
      expect(parseExchangeSpec(written).connection).toMatchObject({
        sftpRelay: "wss://sftp.example.org/sftp",
      });
    } finally {
      exit.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("handler: a fresh offline acceptance writes a key file with the invitation's expiry, so a run after that time is refused at load", async () => {
    const { dir, input, configFile, keyFile } = offlineAcceptFixture();
    const exit = captureProcessExit();
    try {
      const expires = FUTURE();
      await acceptHandler({
        _: [],
        $0: "alcove",
        identity: "Agency B",
        args: [
          await encodeInvitation(sampleToken(expires, RELAY_ENDPOINT)),
          input,
        ],
        "server-username": "alice",
        "consent-to-terms": true,
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "silent",
        record: false,
      } as unknown as Arguments);
      expect(exit).not.toHaveBeenCalled();
      // On Windows the permission check starts PowerShell on each load, so the
      // file is read once here and the check is left to loadConfig below.
      const written = loadKeyFile(keyFile, { warnOnPermissive: false })!;
      expect(written.expires).toBe(expires);
      expect(written.invitationVerifier).toBe(
        await deriveHistoryVerifier(written.sharedSecret),
      );
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(Date.parse(expires) + 60_000));
      expect(() =>
        loadConfig({ configFile, keyFile } as Parameters<typeof loadConfig>[0]),
      ).toThrow(
        `the shared secret in ${keyFile} expired ${localTimeText(expires)}, ` +
          "so no exchange was attempted.",
      );
    } finally {
      vi.useRealTimers();
      exit.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// --- accepting and running a webrtc exchange in one command ------------------
// An invitation naming a webrtc coordination server has everything the
// exchange needs, so an acceptance given an input file runs it rather than
// printing a second command for the operator to type while the inviter sits
// inside its accept timeout. Everything else -- another channel's endpoint, no
// endpoint, no input file, a kept configuration -- keeps the two-command shape.

const UNUSABLE_BROKER_ADDRESS =
  "This invitation holds a setting no exchange can use: the coordination " +
  "server's address. Ask your partner for a new invitation.";

/** A webrtc endpoint pointing at a coordination server, host and mount both. */
const WEBRTC_ENDPOINT: ConnectionEndpoint = {
  channel: "webrtc",
  host: "peer.example.org",
  path: "/psi",
};

/**
 * A silent logger whose `info` and `warn` lines land in `messages`, for the
 * diagnostics an acceptance reports rather than throws. Each call takes a fresh
 * logger name, so no two tests share a spy through loglevel's own registry.
 */
function recordingLog(messages: string[]): ReturnType<typeof getLogger> {
  const log = getLogger(`accept-recording-${optionsCounter++}`);
  log.setLevel("silent");
  for (const level of ["info", "warn"] as const)
    vi.spyOn(log, level).mockImplementation((...args: unknown[]) => {
      messages.push(args.map(String).join(" "));
    });
  return log;
}

describe("accepting and running a webrtc exchange in one command", () => {
  test("validateAccept: a webrtc invitation with an input file prepares the exchange it accepts", async () => {
    const input = writeInputCSV(["first_name", "last_name", "dob", "ssn"]);
    try {
      const token = sampleToken(FUTURE(), WEBRTC_ENDPOINT);
      const encoded = await encodeInvitation(token);
      const ready = await validateAccept({
        resolved: { mode: "offline", invitation: encoded, input },
        options: testOptions(),
        log: silentLog,
      });
      expect(ready.mode).toBe("endpointRun");
      if (ready.mode !== "endpointRun") return;
      // The connection this run dials is the invitation's own locator, stamped
      // with the end this command takes; nothing else supplies either.
      expect(ready.connection.channel).toBe("webrtc");
      expect(ready.connection.role).toBe("acceptor");
      expect(ready.connection.server).toMatchObject({
        host: "peer.example.org",
        path: "/psi",
      });
      // The prepared exchange has the same binding the URL-driven mode sets,
      // so this single run enforces what the acceptance consented to.
      expect(ready.prepared.expectedPartnerDeduplicate).toBe(
        token.linkageTerms.deduplicate,
      );
    } finally {
      fs.rmSync(input, { force: true });
    }
  });

  test("validateAccept: --peer-timeout bounds the acceptance that runs the exchange", async () => {
    // This acceptance conducts the exchange itself, so the budget flag is the
    // operator's only lever on how long it waits for a partner who never
    // arrives; it is applied to the connection rather than reported ignored.
    const input = writeInputCSV(["first_name", "last_name", "dob", "ssn"]);
    const messages: string[] = [];
    try {
      const encoded = await encodeInvitation(
        sampleToken(FUTURE(), WEBRTC_ENDPOINT),
      );
      const ready = await validateAccept({
        resolved: { mode: "offline", invitation: encoded, input },
        options: testOptions({ peerTimeout: 10 }),
        log: recordingLog(messages),
      });
      expect(ready.mode).toBe("endpointRun");
      if (ready.mode !== "endpointRun") return;
      // Seconds at the flag, milliseconds in the connection this run dials and
      // the bootstrap writes.
      expect(ready.connection.options?.peerTimeoutMs).toBe(10_000);
      // The arrival wait is all it records: the silence budget is not written.
      expect(ready.connection.options).not.toHaveProperty(
        "inactivityTimeoutMs",
      );
      expect(
        messages.some((m) => m.includes("--peer-timeout")),
        "the running acceptance reported the flag it just applied as ignored",
      ).toBe(false);
      // What that value buys on this transport: the wait for the partner to
      // arrive, and neither the channel opening nor the silence after it.
      const { options } = webRtcDialFrom(
        ready.connection,
        generateSharedSecret(),
      );
      expect(options.rendezvousTimeoutMs).toBe(10_000);
      expect(options).not.toHaveProperty("channelOpenTimeoutMs");
      expect(options).not.toHaveProperty("inactivityTimeoutMs");
    } finally {
      fs.rmSync(input, { force: true });
    }
  });

  test("validateAccept: --peer-timeout stays reported ignored on an acceptance that writes a configuration", async () => {
    // The write-only branch applies no connection override: the block it writes
    // is one the operator edits, so a budget flag would be silently dropped and
    // is named instead. Both shapes that reach it -- no input file to exchange,
    // and an endpoint on a channel whose credentials the operator supplies --
    // report it.
    const input = writeInputCSV(["first_name", "last_name", "dob", "ssn"]);
    try {
      for (const resolved of [
        {
          invitation: await encodeInvitation(
            sampleToken(FUTURE(), WEBRTC_ENDPOINT),
          ),
        },
        {
          invitation: await encodeInvitation(
            sampleToken(FUTURE(), {
              channel: "sftp" as const,
              host: "sftp.example.org",
              path: "/exchange",
            }),
          ),
          input,
        },
      ]) {
        const messages: string[] = [];
        const ready = await validateAccept({
          resolved: { mode: "offline", ...resolved },
          options: testOptions({ peerTimeout: 10 }),
          log: recordingLog(messages),
        });
        expect(ready.mode).toBe("offline");
        if (ready.mode !== "offline") return;
        expect(ready.connection.options?.peerTimeoutMs).toBeUndefined();
        expect(
          messages.some(
            (m) =>
              m.includes("--peer-timeout") && m.includes("connection.options"),
          ),
        ).toBe(true);
      }
    } finally {
      fs.rmSync(input, { force: true });
    }
  });

  test("validateAccept: --inactivity-timeout bounds the silence on the acceptance that runs the exchange", async () => {
    const input = writeInputCSV(["first_name", "last_name", "dob", "ssn"]);
    const messages: string[] = [];
    try {
      const encoded = await encodeInvitation(
        sampleToken(FUTURE(), WEBRTC_ENDPOINT),
      );
      const ready = await validateAccept({
        resolved: { mode: "offline", invitation: encoded, input },
        options: testOptions({ inactivityTimeout: 7200 }),
        log: recordingLog(messages),
      });
      expect(ready.mode).toBe("endpointRun");
      if (ready.mode !== "endpointRun") return;
      expect(ready.connection.options?.inactivityTimeoutMs).toBe(7_200_000);
      expect(ready.connection.options).not.toHaveProperty("peerTimeoutMs");
      expect(
        messages.some((m) => m.includes("--inactivity-timeout")),
        "the running acceptance reported the flag it just applied as ignored",
      ).toBe(false);
      const { options } = webRtcDialFrom(
        ready.connection,
        generateSharedSecret(),
      );
      expect(options.inactivityTimeoutMs).toBe(7_200_000);
      expect(options).not.toHaveProperty("rendezvousTimeoutMs");
    } finally {
      fs.rmSync(input, { force: true });
    }
  });

  test("validateAccept: --inactivity-timeout stays reported ignored on an acceptance that writes a configuration", async () => {
    const messages: string[] = [];
    const ready = await validateAccept({
      resolved: {
        mode: "offline",
        invitation: await encodeInvitation(
          sampleToken(FUTURE(), WEBRTC_ENDPOINT),
        ),
      },
      options: testOptions({ inactivityTimeout: 7200 }),
      log: recordingLog(messages),
    });
    expect(ready.mode).toBe("offline");
    if (ready.mode !== "offline") return;
    expect(ready.connection.options?.inactivityTimeoutMs).toBeUndefined();
    expect(
      messages.some(
        (m) =>
          m.includes("--inactivity-timeout") &&
          m.includes("connection.options"),
      ),
    ).toBe(true);
  });

  test("validateAccept: a webrtc invitation with no input file keeps the two-command shape", async () => {
    // No dataset, so there is no exchange to run: the acceptance writes the
    // configuration and key file, and `alcove exchange` conducts it later.
    const encoded = await encodeInvitation(
      sampleToken(FUTURE(), WEBRTC_ENDPOINT),
    );
    const ready = await validateAccept({
      resolved: { mode: "offline", invitation: encoded },
      options: testOptions(),
      log: silentLog,
    });
    expect(ready.mode).toBe("offline");
  });

  test("validateAccept: an invitation holding no webrtc endpoint keeps the two-command shape", async () => {
    // The fallback the acceptance criteria name: no endpoint at all, and an
    // endpoint on a channel whose credentials the operator still supplies by hand.
    // Neither fails; each writes a connection block to complete.
    const input = writeInputCSV(["first_name", "last_name", "dob", "ssn"]);
    try {
      for (const endpoint of [
        undefined,
        {
          channel: "sftp" as const,
          host: "sftp.example.org",
          path: "/exchange",
        },
      ]) {
        const encoded = await encodeInvitation(sampleToken(FUTURE(), endpoint));
        const ready = await validateAccept({
          resolved: { mode: "offline", invitation: encoded, input },
          options: testOptions(),
          log: silentLog,
        });
        expect(ready.mode).toBe("offline");
      }
    } finally {
      fs.rmSync(input, { force: true });
    }
  });

  test("validateAccept: a webrtc acceptance over a kept configuration on another channel keeps the two-command shape", async () => {
    // The kept configuration governs its own exchange -- `alcove exchange` loads
    // it, resolves its @path references and its own server.key/secure, and dials
    // what it says -- so running the endpoint-built connection here would dial a
    // coordination server that configuration does not name.
    const options = testOptions();
    writeExistingConfig(options.configFile);
    const input = writeInputCSV(["first_name", "last_name", "dob", "ssn"]);
    const messages: string[] = [];
    // The kept configuration's label differs from this run's flag, so the
    // no-effect notice writes where the prompt asks; capture it here rather than
    // in the suite's own output.
    const stdio = captureStdio();
    try {
      const encoded = await encodeInvitation(
        sampleToken(FUTURE(), WEBRTC_ENDPOINT),
      );
      const ready = await validateAccept({
        resolved: { mode: "offline", invitation: encoded, input },
        options,
        log: recordingLog(messages),
      });
      expect(ready.reuseExistingConfig).toBe(true);
      expect(ready.mode).toBe("offline");
      expect(ready.mode === "offline" && ready.keptRun).toBe(undefined);
      // Reported rather than silent: an operator who passed an input file expecting
      // a run reads why one did not happen, and what to run instead.
      expect(
        messages.some(
          (m) =>
            m.includes("keeps the existing configuration") &&
            m.includes("alcove exchange"),
        ),
      ).toBe(true);
    } finally {
      stdio.restore();
      fs.rmSync(options.configFile, { force: true });
      fs.rmSync(input, { force: true });
    }
  });

  test("validateAccept: a partner endpoint the dial would refuse is refused before the prompt", async () => {
    // The security invariant: a partner-supplied locator reaches the dial through
    // the same refusals a CLI-authored connection does. The endpoint schema bounds
    // host and path by length only, so a delimiter that could move the signaling
    // authority is caught by the shared broker-location resolver -- here, before
    // the terms are displayed and before anything is written.
    const input = writeInputCSV(["first_name", "last_name", "dob", "ssn"]);
    try {
      for (const endpoint of [
        { ...WEBRTC_ENDPOINT, host: "peer.example.org@evil.example" },
        { ...WEBRTC_ENDPOINT, path: "psi" },
        { ...WEBRTC_ENDPOINT, path: "/psi?to=elsewhere" },
      ]) {
        const encoded = await encodeInvitation(sampleToken(FUTURE(), endpoint));
        const options = testOptions();
        await expect(
          validateAccept({
            resolved: { mode: "offline", invitation: encoded, input },
            options,
            log: silentLog,
          }),
        ).rejects.toBeInstanceOf(UsageError);
        expect(fs.existsSync(options.configFile)).toBe(false);
        expect(fs.existsSync(options.keyFile)).toBe(false);
      }
    } finally {
      fs.rmSync(input, { force: true });
    }
  });

  test("validateAccept: a partner endpoint that forms no dialable address is refused as a usage error", async () => {
    // The shapes the delimiter refusal above does not cover: the endpoint schema
    // bounds the host by length alone, so one holding a port or an unterminated
    // IPv6 bracket arrives and fails the authority parse instead. Deterministic in
    // the invitation alone, so it exits 64 like its delimiter sibling -- a 69 would
    // set an unattended supervisor re-running an acceptance that cannot dial -- and
    // it names the invitation as the locator's source, there being no connection
    // block on this path the operator could go and check.
    const input = writeInputCSV(["first_name", "last_name", "dob", "ssn"]);
    try {
      for (const host of [
        "peer.example.org:9000",
        "peer.example.org:443",
        "[::1",
      ]) {
        const encoded = await encodeInvitation(
          sampleToken(FUTURE(), { ...WEBRTC_ENDPOINT, host }),
        );
        const options = testOptions();
        let refusal: unknown;
        try {
          await validateAccept({
            resolved: { mode: "offline", invitation: encoded, input },
            options,
            log: silentLog,
          });
        } catch (err) {
          refusal = err;
        }
        expect(refusal).toBeInstanceOf(UsageError);
        expect((refusal as Error).message).toBe(UNUSABLE_BROKER_ADDRESS);
        expect(exitCodeForError(refusal)).toBe(64);
        // The refusal lands before the terms are displayed, so an unusable
        // endpoint costs neither a confirmation nor a written file.
        expect(fs.existsSync(options.configFile)).toBe(false);
        expect(fs.existsSync(options.keyFile)).toBe(false);
      }
    } finally {
      fs.rmSync(input, { force: true });
    }
  });

  test("validateAccept: a configuration-only acceptance refuses a ported endpoint host before the terms, writing nothing", async () => {
    for (const host of ["h.example:99", "h.example:443", "h.example:"]) {
      const encoded = await encodeInvitation(
        sampleToken(FUTURE(), { ...WEBRTC_ENDPOINT, host }),
      );
      const options = testOptions();
      const shown: string[] = [];
      let refusal: unknown;
      try {
        await validateAccept({
          resolved: { mode: "offline", invitation: encoded },
          options,
          log: recordingLog(shown),
        });
      } catch (err) {
        refusal = err;
      }
      expect(refusal).toBeInstanceOf(UsageError);
      expect((refusal as Error).message).toBe(UNUSABLE_BROKER_ADDRESS);
      expect(exitCodeForError(refusal)).toBe(64);
      expect(shown).toEqual([]);
      expect(fs.existsSync(options.configFile)).toBe(false);
      expect(fs.existsSync(options.keyFile)).toBe(false);
    }
  });

  test("validateAccept: an endpoint no exchange can use is refused over a kept configuration too", async () => {
    const options = testOptions();
    writeExistingConfig(options.configFile);
    const stdio = captureStdio();
    try {
      for (const endpoint of [
        { ...WEBRTC_ENDPOINT, host: "peer.example.org/evil" },
        { ...WEBRTC_ENDPOINT, host: "peer.example.org:9000" },
        { ...WEBRTC_ENDPOINT, path: "/psi?to=elsewhere" },
      ]) {
        const invitation = await encodeInvitation(
          sampleToken(FUTURE(), endpoint),
        );
        await expect(
          validateAccept({
            resolved: { mode: "offline", invitation },
            options,
            log: silentLog,
          }),
        ).rejects.toThrow(/^This invitation holds a setting no exchange/);
      }
    } finally {
      stdio.restore();
      fs.rmSync(options.configFile, { force: true });
    }
  });

  test("validateAccept: a configuration-only acceptance accepts a bracketed IPv6 host with a separate port", async () => {
    const encoded = await encodeInvitation(
      sampleToken(FUTURE(), {
        ...WEBRTC_ENDPOINT,
        host: "[2001:db8::1]",
        port: 8443,
      }),
    );
    const ready = await validateAccept({
      resolved: { mode: "offline", invitation: encoded },
      options: testOptions(),
      log: silentLog,
    });
    expect(ready.mode).toBe("offline");
  });

  test("validateAccept: an OUTPUT_FOLDER an acceptance cannot honor is reported, not dropped", async () => {
    // The result destination belongs to a run. An acceptance that writes only a
    // configuration and key file has no result to send there, so the positional is
    // named rather than silently ignored -- and a running acceptance passes it
    // through to the bootstrap instead.
    const input = writeInputCSV(["first_name", "last_name", "dob", "ssn"]);
    const stops: string[] = [];
    const runs: string[] = [];
    try {
      const noEndpoint = await encodeInvitation(sampleToken(FUTURE()));
      await validateAccept({
        resolved: {
          mode: "offline",
          invitation: noEndpoint,
          input,
          output: "results.csv",
        },
        options: testOptions(),
        log: recordingLog(stops),
      });
      expect(stops.some((m) => m.includes("OUTPUT_FOLDER"))).toBe(true);

      const webrtc = await encodeInvitation(
        sampleToken(FUTURE(), WEBRTC_ENDPOINT),
      );
      const ready = await validateAccept({
        resolved: {
          mode: "offline",
          invitation: webrtc,
          input,
          output: "results.csv",
        },
        options: testOptions(),
        log: recordingLog(runs),
      });
      expect(runs.some((m) => m.includes("OUTPUT_FOLDER"))).toBe(false);
      expect(ready.mode).toBe("endpointRun");
      if (ready.mode !== "endpointRun") return;
      expect(ready.output).toBe("results.csv");
    } finally {
      fs.rmSync(input, { force: true });
    }
  });
});

// --- reconciling a pre-existing config ---------------------------------------

/** Write a config whose linkage terms agree with the invitation's by default
 *  (same default terms, identity aside), so a test perturbs only what it means
 *  to test. */
function writeExistingConfig(
  configPath: string,
  overrides: {
    terms?: LinkageTerms;
    connection?: ConnectionConfig;
  } = {},
): void {
  saveConfig(configPath, {
    connection: overrides.connection ?? {
      channel: "filedrop",
      path: "/mnt/share",
    },
    linkageTerms: overrides.terms ?? sampleTerms("Acceptor Org"),
  });
}

/**
 * Accept over a configuration already at the path, in either reuse mode,
 * reporting the prepared acceptance alongside every line it emitted -- the calls
 * it made on the logger, the lines that survived the level to reach the log's
 * own sink, and what it wrote where the confirmation prompt asks. The saved
 * connection agrees with the online URL, so the reuse verdict has no
 * connection divergence of its own and the only notice a case can raise is the
 * one it is about.
 *
 * `logLevel` and `logFile` are the routing the operator chose, which is what
 * decides whether a consent line needs a copy where the prompt asks; the
 * diagnostic sink is captured for the same run rather than left to the suite's
 * own output, so a case can compare the two destinations.
 */
async function acceptOverKeptConfig(params: {
  terms: LinkageTerms;
  identity: string | undefined;
  loggerName: string;
  mode?: "online" | "offline";
  logLevel?: "silent" | "error" | "warn";
  logFile?: string;
  consentToTerms?: boolean;
  /** Flags beyond the paths, identity and log file. */
  options?: Partial<CommonBootstrapOptions>;
  /** Runs once the kept configuration is written, before the acceptance. */
  prepare?: (files: {
    dir: string;
    configFile: string;
    keyFile: string;
  }) => void;
}): Promise<{
  ready: Awaited<ReturnType<typeof validateAccept>>;
  warnings: string[];
  logged: string[];
  promptWrites: string;
}> {
  const {
    terms,
    identity,
    loggerName,
    mode = "offline",
    logLevel = "silent",
    logFile,
    consentToTerms = false,
  } = params;
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-accept-kept-"));
  const configFile = path.join(dir, "alcove.yaml");
  const keyFile = path.join(dir, ".alcove.key");
  const input = path.join(dir, "input.csv");
  fs.writeFileSync(
    input,
    "first_name,last_name,dob,ssn\nAlice,Smith,1990-01-02,223456789\n",
  );
  saveConfig(configFile, {
    connection: { channel: "sftp", server: { host: "host" } },
    linkageTerms: terms,
  });
  params.prepare?.({ dir, configFile, keyFile });
  const log = getLogger(loggerName);
  log.setLevel(logLevel);
  const warnSpy = vi.spyOn(log, "warn");
  const logged: string[] = [];
  const previousSink = getDiagnosticSink();
  setDiagnosticSink((_method, _prefix, args) => {
    logged.push(args.map((arg) => String(arg)).join(" "));
  });
  const stdio = captureStdio();
  try {
    const encoded = await encodeInvitation(sampleToken(FUTURE()));
    const ready = await validateAccept({
      resolved:
        mode === "online"
          ? {
              mode: "online",
              url: new URL("sftp://host"),
              invitation: encoded,
              input,
            }
          : { mode: "offline", invitation: encoded, input },
      options: testOptions({
        configFile,
        keyFile,
        identity,
        logFile,
        ...params.options,
      }),
      consentToTerms,
      log,
    });
    return {
      ready,
      warnings: warnSpy.mock.calls.map((c) => String(c[0])),
      logged,
      promptWrites: stdio.stderrWrites.join(""),
    };
  } finally {
    stdio.restore();
    setDiagnosticSink(previousSink);
    warnSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** The distinctive clause of the flag-had-no-effect notice. */
const IDENTITY_NO_EFFECT_CLAUSE = "has no effect on an acceptance that keeps";

/**
 * The one no-effect notice the operator was shown, asserted to be exactly one.
 * Read off the prompt transcript, which is where the consent surface's sink puts
 * a line on a run that stops to ask.
 */
function identityNoEffectNotice(promptWrites: string): string {
  const notices = promptWrites
    .split("\n")
    .filter((line) => line.includes(IDENTITY_NO_EFFECT_CLAUSE));
  expect(notices).toHaveLength(1);
  return notices[0];
}

describe("reconciling a pre-existing config", () => {
  test("validateAccept: offline reuses a config whose linkage terms match the invitation", async () => {
    const options = testOptions();
    writeExistingConfig(options.configFile);
    // The flag and the kept file name this party differently, so the no-effect
    // notice reaches the prompt's own sink; keep it out of the suite's output.
    const stdio = captureStdio();
    try {
      const encoded = await encodeInvitation(sampleToken(FUTURE()));
      const ready = await validateAccept({
        resolved: { mode: "offline", invitation: encoded },
        options,
        log: silentLog,
      });
      expect(ready.reuseExistingConfig).toBe(true);
      expect(ready.mode).toBe("offline");
    } finally {
      stdio.restore();
      fs.rmSync(options.configFile, { force: true });
    }
  });

  test("validateAccept: an acceptance that keeps an existing config takes its label and asks nothing", async () => {
    // The question exists to be remembered in the configuration the acceptance
    // writes, and this one writes none: the kept file's own linkage terms govern
    // every later run, so that file's label is what this acceptance proceeds
    // under, and there is nothing to ask.
    const options = testOptions({ identity: undefined });
    writeExistingConfig(options.configFile);
    const askIdentity = vi.fn().mockResolvedValue("Agency B");
    try {
      const encoded = await encodeInvitation(sampleToken(FUTURE()));
      const ready = await validateAccept({
        resolved: { mode: "offline", invitation: encoded },
        options,
        askIdentity,
        log: silentLog,
      });
      expect(askIdentity).not.toHaveBeenCalled();
      expect(ready.reuseExistingConfig).toBe(true);
      expect(ready.dataSpec.linkageTerms.identity).toBe("Acceptor Org");
    } finally {
      fs.rmSync(options.configFile, { force: true });
    }
  });

  test("validateAccept: offline reuse runs under the stored label, reporting the flag as having none", async () => {
    // The kept file governs every exchange under the partnership, so a flag cannot
    // rename the party in passing: the acceptance proceeds under the stored label
    // and says so, naming both values and the field to edit.
    const { ready, promptWrites } = await acceptOverKeptConfig({
      terms: sampleTerms("Acceptor Org"),
      identity: "Agency B",
      loggerName: "accept-kept-identity-offline",
    });
    expect(ready.reuseExistingConfig).toBe(true);
    expect(ready.dataSpec.linkageTerms.identity).toBe("Acceptor Org");
    const notice = identityNoEffectNotice(promptWrites);
    expect(notice).toContain('"Agency B"');
    expect(notice).toContain('"Acceptor Org"');
    expect(notice).toContain("Edit linkage_terms.identity");
  });

  test("validateAccept: online reuse presents the stored label to the partner", async () => {
    // The path the divergence would have shown on: this run conducts the exchange
    // itself, so the name the partner reads is the prepared exchange's -- and it
    // has to be the one the kept configuration goes on sending, not a label
    // supplied for this invocation alone.
    const { ready, promptWrites } = await acceptOverKeptConfig({
      terms: sampleTerms("Acceptor Org"),
      identity: "Agency B",
      loggerName: "accept-kept-identity-online",
      mode: "online",
    });
    expect(ready.reuseExistingConfig).toBe(true);
    expect(ready.mode).toBe("online");
    if (ready.mode !== "online") return;
    expect(ready.prepared.linkageTerms.identity).toBe("Acceptor Org");
    expect(ready.dataSpec.linkageTerms.identity).toBe("Acceptor Org");
    expect(identityNoEffectNotice(promptWrites)).toContain('"Acceptor Org"');
  });

  test("validateAccept: a flag that asks for the stored label reports nothing", async () => {
    // Nothing diverged, so there is nothing to report: the notice exists to name a
    // difference between what was typed and what the run sends. A blank flag --
    // what `--identity "$ORG"` sends with ORG unset -- names nothing either. On
    // neither destination: a suppressed notice reaches the prompt's own sink no
    // more than it reaches the log.
    for (const identity of [
      "Acceptor Org",
      "  Acceptor Org  ",
      "   ",
      undefined,
    ]) {
      const { warnings, promptWrites } = await acceptOverKeptConfig({
        terms: sampleTerms("Acceptor Org"),
        identity,
        loggerName: `accept-kept-identity-agrees-${String(identity)}`,
      });
      expect(
        warnings.filter((m) => m.includes(IDENTITY_NO_EFFECT_CLAUSE)),
      ).toEqual([]);
      expect(promptWrites).not.toContain(IDENTITY_NO_EFFECT_CLAUSE);
    }
  });

  test("validateAccept: the no-effect notice reaches the prompt whatever the log routing", async () => {
    // The operator answers the y/N for the name this notice reports, so it takes
    // the consent surface's routing rather than a plain diagnostic's: a
    // --log-file moves the log's copy off the terminal the question is asked
    // on, and a level above `warn` drops that copy altogether. Under either, the
    // notice is still written where the prompt asks -- the promise docs/CLI.md
    // makes under acceptance. The `--log-file` value is what the sink reads to
    // decide that, so nothing has to be written at the path for the case to hold.
    for (const routing of [
      { logLevel: "warn" as const, logFile: path.join(tmpdir(), "accept.log") },
      { logLevel: "error" as const, logFile: undefined },
    ]) {
      const { promptWrites } = await acceptOverKeptConfig({
        terms: sampleTerms("Acceptor Org"),
        identity: "Agency B",
        loggerName: `accept-kept-identity-routed-${routing.logLevel}`,
        ...routing,
      });
      expect(promptWrites).toContain(IDENTITY_NO_EFFECT_CLAUSE);
      expect(promptWrites).toContain('"Agency B"');
      expect(promptWrites).toContain('"Acceptor Org"');
    }
  });

  test("validateAccept: on the default routing the notice is shown once, not copied", async () => {
    // The prompt's own line already lands on the terminal the log would have used,
    // so a second copy would print the notice twice -- once prefixed and once not.
    const { logged, promptWrites } = await acceptOverKeptConfig({
      terms: sampleTerms("Acceptor Org"),
      identity: "Agency B",
      loggerName: "accept-kept-identity-default-routing",
      logLevel: "warn",
    });
    expect(identityNoEffectNotice(promptWrites)).toContain('"Agency B"');
    expect(
      logged.filter((line) => line.includes(IDENTITY_NO_EFFECT_CLAUSE)),
    ).toEqual([]);
  });

  test("validateAccept: an unattended acceptance keeps the notice in the log alone", async () => {
    // --consent-to-terms asks nothing, so there is no question for the notice to
    // accompany and it stays diagnostic output on the routing the operator chose
    // -- at `warn`, which a level that drops the terms display still records. The
    // routing here is the one that forces a prompt copy on an asking run, so what
    // this measures is the unattended path declining to write one.
    const { logged, promptWrites } = await acceptOverKeptConfig({
      terms: sampleTerms("Acceptor Org"),
      identity: "Agency B",
      loggerName: "accept-kept-identity-unattended",
      logLevel: "warn",
      logFile: path.join(tmpdir(), "accept-unattended.log"),
      consentToTerms: true,
    });
    expect(
      logged.filter((line) => line.includes(IDENTITY_NO_EFFECT_CLAUSE)),
    ).toHaveLength(1);
    expect(promptWrites).toBe("");
  });

  test("validateAccept: a kept configuration holding no identity refuses the acceptance", async () => {
    // The acceptance writes no configuration, so a label supplied here would name
    // this party for one run and leave every later one unnamed -- which is the
    // refusal rather than something a flag can hide.
    for (const stored of [undefined, "   "])
      await expect(
        acceptOverKeptConfig({
          terms: { ...sampleTerms("Acceptor Org"), identity: stored },
          identity: "Agency B",
          loggerName: "accept-kept-identity-absent",
        }),
      ).rejects.toThrow("has no linkage_terms.identity");
  });

  test("validateAccept: a kept configuration still holding the placeholder refuses", async () => {
    // The template's own instruction to name the party is not a name, and reading
    // the label out of a file rather than off the command line does not make it
    // one.
    await expect(
      acceptOverKeptConfig({
        terms: {
          ...sampleTerms("Acceptor Org"),
          identity: PLACEHOLDER_IDENTITY,
        },
        identity: undefined,
        loggerName: "accept-kept-identity-placeholder",
      }),
    ).rejects.toThrow(`is still "${PLACEHOLDER_IDENTITY}"`);
  });

  test("validateAccept: the no-effect notice escapes both labels it reports", async () => {
    // Neither value is Alcove's: one was typed at the command line and one read
    // out of a file, and the consent-surface sink this notice takes is their
    // display boundary.
    const flag = `Agency B${ESC}[0m`;
    // The stored label is read back through the config schema, which refuses a
    // control character and a text-direction one in an identity, so the value
    // that needs escaping here is the zero-width joiner: invisible, outside both
    // refused classes, and stored exactly as the operator typed it.
    const stored = `Acceptor Org${ZWJ}`;
    const { promptWrites } = await acceptOverKeptConfig({
      terms: sampleTerms(stored),
      identity: flag,
      loggerName: "accept-kept-identity-escaping",
    });
    // The prompt's own sink runs no pass of its own, so the line the question is
    // answered against is escaped only because the notice was composed that way.
    const notice = identityNoEffectNotice(promptWrites);
    expect(notice).toContain(sanitizeForDisplay(flag));
    expect(notice).toContain(sanitizeForDisplay(stored));
    expect(notice).not.toContain(ESC);
    expect(notice).not.toContain(ZWJ);
  });

  test("validateAccept: a matching config with an unreadable key file beside it is refused, naming the key file", async () => {
    // A kept configuration's key is taken into only where it can be read: a
    // key file that does not parse is refused before the terms are compared.
    const options = testOptions();
    writeExistingConfig(options.configFile);
    fs.writeFileSync(options.keyFile, "stale-key-file");
    try {
      const encoded = await encodeInvitation(sampleToken(FUTURE()));
      const run = () =>
        validateAccept({
          resolved: { mode: "offline", invitation: encoded },
          options,
          log: silentLog,
        });
      await expect(run()).rejects.toBeInstanceOf(UsageError);
      await expect(run()).rejects.toThrow(`key file at ${options.keyFile}`);
      expect(fs.readFileSync(options.keyFile, "utf8")).toBe("stale-key-file");
    } finally {
      fs.rmSync(options.configFile, { force: true });
      fs.rmSync(options.keyFile, { force: true });
    }
  });

  test("validateAccept: offline fails with a diff when the config's terms disagree", async () => {
    const options = testOptions();
    const terms = sampleTerms("Acceptor Org");
    // The invitation's algorithm is the default "psi"; make the config disagree.
    terms.algorithm = "psi-c";
    writeExistingConfig(options.configFile, { terms });
    try {
      const encoded = await encodeInvitation(sampleToken(FUTURE()));
      const run = () =>
        validateAccept({
          resolved: { mode: "offline", invitation: encoded },
          options,
          log: silentLog,
        });
      await expect(run()).rejects.toBeInstanceOf(UsageError);
      // The error names the differing field and points at the config file.
      await expect(run()).rejects.toThrow(/algorithm/);
      await expect(run()).rejects.toThrow(options.configFile);
    } finally {
      fs.rmSync(options.configFile, { force: true });
    }
  });

  test("validateAccept: a schema-invalid pre-existing config renders readably, not as a raw ZodError blob", async () => {
    const options = testOptions();
    // Well-formed YAML that fails schema validation: the embedded detail must be
    // the describeDecodeError one-liner (`<path>: <message>` with an `(and N
    // more)` suffix), not Zod's multi-line JSON dump of every issue.
    fs.writeFileSync(options.configFile, "connection: 123\n");
    try {
      const encoded = await encodeInvitation(sampleToken(FUTURE()));
      let message = "";
      try {
        await validateAccept({
          resolved: { mode: "offline", invitation: encoded },
          options,
          log: silentLog,
        });
      } catch (err) {
        message = (err as Error).message;
      }
      // The surrounding UsageError wrapper text is preserved.
      expect(message).toContain("could not be parsed to compare against");
      // The readable `<path>: <message>` form appears, with the multi-issue suffix.
      expect(message).toMatch(/connection: /);
      expect(message).toContain("(and 1 more)");
      // The raw multi-line ZodError JSON blob does not: no newlines, no JSON keys.
      expect(message).not.toContain("\n");
      expect(message).not.toContain('"code"');
    } finally {
      fs.rmSync(options.configFile, { force: true });
    }
  });

  test("validateAccept: a malformed-YAML config does not echo an inline credential", async () => {
    const options = testOptions();
    const SECRET = "S3cr3tSFTPPassw0rd";
    // Syntactically invalid YAML (an unclosed flow map) with an inline credential
    // on the offending line. YAML.parse's error embeds a snippet of the source
    // lines; the reconcile must report only the path, never that snippet, or the
    // credential leaks into the (logged) error message.
    fs.writeFileSync(
      options.configFile,
      `connection:\n  channel: sftp\n  server:\n    password: {${SECRET}\n    host: h\n`,
    );
    try {
      const encoded = await encodeInvitation(sampleToken(FUTURE()));
      let caught: unknown;
      try {
        await validateAccept({
          resolved: { mode: "offline", invitation: encoded },
          options,
          log: silentLog,
        });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(UsageError);
      expect((caught as Error).message).toMatch(/not valid YAML/);
      // The credential must not appear anywhere in the shown message.
      expect((caught as Error).message).not.toContain(SECRET);
    } finally {
      fs.rmSync(options.configFile, { force: true });
    }
  });

  test("validateAccept: a config path that cannot be read is reported as unreadable, not as invalid YAML", async () => {
    const options = testOptions();
    fs.mkdirSync(options.configFile);
    try {
      const encoded = await encodeInvitation(sampleToken(FUTURE()));
      const caught = await validateAccept({
        resolved: { mode: "offline", invitation: encoded },
        options,
        log: silentLog,
      }).then(
        () => undefined,
        (err: unknown) => err,
      );
      expect(caught).toBeInstanceOf(UsageError);
      expect((caught as Error).message).toContain(
        "but could not be read (illegal operation on a directory, EISDIR), so it cannot be compared against the invitation.",
      );
      expect((caught as Error).message).not.toMatch(/not valid YAML/);
    } finally {
      fs.rmSync(options.configFile, { recursive: true, force: true });
    }
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "validateAccept: a config file without read permission is reported as unreadable",
    async () => {
      const options = testOptions();
      writeExistingConfig(options.configFile, {});
      fs.chmodSync(options.configFile, 0o000);
      try {
        const encoded = await encodeInvitation(sampleToken(FUTURE()));
        const caught = await validateAccept({
          resolved: { mode: "offline", invitation: encoded },
          options,
          log: silentLog,
        }).then(
          () => undefined,
          (err: unknown) => err,
        );
        expect(caught).toBeInstanceOf(UsageError);
        expect((caught as Error).message).toContain(
          "but could not be read (permission denied, EACCES)",
        );
        expect((caught as Error).message).not.toMatch(/not valid YAML/);
      } finally {
        fs.rmSync(options.configFile, { force: true });
      }
    },
  );

  test("validateAccept: online aborts (no acceptance sent) when the connection block disagrees with the URL", async () => {
    const options = testOptions();
    // Linkage terms agree; only the connection host disagrees with the URL.
    writeExistingConfig(options.configFile, {
      connection: {
        channel: "sftp",
        server: { host: "other-host", username: "alice" },
      },
    });
    // The flag names this party differently from the kept file, so each run below
    // writes the no-effect notice where the prompt asks; keep it out of the
    // suite's own output.
    const stdio = captureStdio();
    try {
      const encoded = await encodeInvitation(sampleToken(FUTURE()));
      const run = () =>
        validateAccept({
          resolved: {
            mode: "online",
            url: new URL("sftp://expected-host/drop"),
            invitation: encoded,
            // Never read: the reconcile check throws before the input is loaded,
            // which is also before any network activity (so no acceptance is sent).
            input: "/nonexistent/alcove-input.csv",
          },
          options,
          log: silentLog,
        });
      await expect(run()).rejects.toBeInstanceOf(UsageError);
      await expect(run()).rejects.toThrow(/connection\.server\.host/);
    } finally {
      stdio.restore();
      fs.rmSync(options.configFile, { force: true });
    }
  });

  test("validateAccept: online reuse warns (does not abort) on a differing --server-port override", async () => {
    const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-accept-online-"));
    const input = path.join(dir, "input.csv");
    fs.writeFileSync(
      input,
      "first_name,last_name,dob,ssn\nAlice,Smith,1990-01-02,223456789\n",
    );
    const configFile = path.join(dir, "alcove.yaml");
    const keyFile = path.join(dir, ".alcove.key");
    // Terms and host (the abort fields) agree, so reconcile proceeds; only the
    // overridden port differs from the saved 22 -- a "how you reach it" detail
    // that must warn and apply, not abort.
    saveConfig(configFile, {
      connection: { channel: "sftp", server: { host: "host", port: 22 } },
      linkageTerms: sampleTerms("Acceptor Org"),
    });
    const log = getLogger("accept-port-warn-test");
    log.setLevel("silent");
    const infoSpy = vi.spyOn(log, "info");
    // The kept file's label differs from this run's flag, so the no-effect notice
    // reaches the prompt's own sink; capture it here rather than in the suite's
    // output.
    const stdio = captureStdio();
    try {
      const encoded = await encodeInvitation(sampleToken(FUTURE()));
      const ready = await validateAccept({
        resolved: {
          mode: "online",
          url: new URL("sftp://host"),
          invitation: encoded,
          input,
        },
        options: testOptions({ configFile, keyFile, serverPort: 2222 }),
        log,
      });
      expect(ready.reuseExistingConfig).toBe(true);
      expect(
        infoSpy.mock.calls.some(
          (c) => typeof c[0] === "string" && c[0].includes("2222"),
        ),
      ).toBe(true);
      // With connection notices emitted, the summary must not claim the config
      // "matches" -- that would contradict the just-emitted divergence.
      expect(
        infoSpy.mock.calls.some(
          (c) => typeof c[0] === "string" && c[0].includes("matches"),
        ),
      ).toBe(false);
      const lines = infoSpy.mock.calls.map(([line]) => String(line));
      expect(lines).toContainEqual(
        expect.stringContaining(
          "the connection details you specified differ from the saved " +
            `configuration at ${configFile}; they apply to this exchange ` +
            "only and the saved config is left unchanged:\n  - ",
        ),
      );
      expect(lines).toContain(
        `the existing configuration at ${configFile} will be reused with its ` +
          "connection and linkage settings unchanged; the connection " +
          "differences above apply to this exchange only.",
      );
    } finally {
      stdio.restore();
      infoSpy.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // --- the CSV field delimiter over a kept configuration ---------------------
  // The kept file runs every later exchange, so its csv_delimiter reads this
  // acceptance's input where the command line names none, and is reported
  // where a flag reads the run another way.

  /** A configuration already at the path holding `csvDelimiter` (or none),
   *  beside a pipe-delimited input file. */
  function keptDelimiterConfig(csvDelimiter: string | undefined): {
    dir: string;
    configFile: string;
    keyFile: string;
    input: string;
  } {
    const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-accept-delim-"));
    const configFile = path.join(dir, "alcove.yaml");
    saveConfig(configFile, {
      connection: { channel: "filedrop", path: "/mnt/share" },
      linkageTerms: sampleTerms("Acceptor Org"),
      ...(csvDelimiter !== undefined && { csvDelimiter }),
    });
    const input = path.join(dir, "input.csv");
    fs.writeFileSync(
      input,
      "first_name|last_name|dob|ssn\nAlice|Smith|1990-01-02|223456789\n",
    );
    return { dir, configFile, keyFile: path.join(dir, ".alcove.key"), input };
  }

  test("validateAccept: the kept configuration's csv_delimiter reads this acceptance's input", async () => {
    const pipes = keptDelimiterConfig("|");
    try {
      const ready = await validateAccept({
        resolved: {
          mode: "offline",
          invitation: await encodeInvitation(sampleToken(FUTURE())),
          input: pipes.input,
        },
        options: testOptions({
          configFile: pipes.configFile,
          keyFile: pipes.keyFile,
          identity: undefined,
        }),
        log: silentLog,
      });
      expect(ready.reuseExistingConfig).toBe(true);
      // What the run reads and writes by, with no flag anywhere on the command
      // line: the kept file's own value.
      expect(ready.dataSpec.csvDelimiter).toBe("|");
    } finally {
      fs.rmSync(pipes.dir, { recursive: true, force: true });
    }
    // The discriminating case: the same file under a kept config that reads
    // commas parses as one column, which satisfies no linkage key. An
    // acceptance that ignored the file would read the pipes it shows and accept
    // terms the exchange that file governs cannot satisfy.
    const commas = keptDelimiterConfig(",");
    try {
      await expect(
        validateAccept({
          resolved: {
            mode: "offline",
            invitation: await encodeInvitation(sampleToken(FUTURE())),
            input: commas.input,
          },
          options: testOptions({
            configFile: commas.configFile,
            keyFile: commas.keyFile,
            identity: undefined,
          }),
          log: silentLog,
        }),
      ).rejects.toThrow(UsageError);
    } finally {
      fs.rmSync(commas.dir, { recursive: true, force: true });
    }
  });

  test("validateAccept: --csv-delimiter reads this acceptance's input over the kept configuration's value", async () => {
    const { dir, configFile, keyFile, input } = keptDelimiterConfig(";");
    const log = getLogger("accept-kept-delimiter-test");
    log.setLevel("silent");
    const infoSpy = vi.spyOn(log, "info");
    try {
      const ready = await validateAccept({
        resolved: {
          mode: "offline",
          invitation: await encodeInvitation(sampleToken(FUTURE())),
          input,
        },
        options: testOptions({ configFile, keyFile, identity: undefined }),
        csvDelimiter: "|",
        log,
      });
      // The run proceeds under the flag -- a semicolon read of this input, what
      // the kept file alone would have taken, refuses on the satisfiability
      // check above.
      expect(ready.dataSpec.csvDelimiter).toBe("|");
      const reported = infoSpy.mock.calls
        .map((call) => String(call[0]))
        .filter((message) => message.includes("--csv-delimiter"));
      expect(reported).toHaveLength(1);
      expect(reported[0]).toContain('--csv-delimiter "|" applies to this run');
      expect(reported[0]).toContain('csv_delimiter (";")');
      expect(reported[0]).toContain(configFile);
    } finally {
      infoSpy.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("validateAccept: a --csv-delimiter the kept configuration already records is not reported", async () => {
    const { dir, configFile, keyFile, input } = keptDelimiterConfig("|");
    const log = getLogger("accept-kept-delimiter-match-test");
    log.setLevel("silent");
    const infoSpy = vi.spyOn(log, "info");
    try {
      const ready = await validateAccept({
        resolved: {
          mode: "offline",
          invitation: await encodeInvitation(sampleToken(FUTURE())),
          input,
        },
        options: testOptions({ configFile, keyFile, identity: undefined }),
        csvDelimiter: "|",
        log,
      });
      expect(ready.dataSpec.csvDelimiter).toBe("|");
      expect(
        infoSpy.mock.calls
          .map((call) => String(call[0]))
          .filter((message) => message.includes("--csv-delimiter")),
      ).toEqual([]);
    } finally {
      infoSpy.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// --- online accept: invitation-endpoint split directories --------------------

// The split endpoint an offline filedrop invitation mints: folder names, not paths.
const FOLDER_NAME_SPLIT_ENDPOINT = {
  channel: "filedrop",
  inboundPath: "to-agency-a",
  outboundPath: "to-agency-b",
} as const satisfies ConnectionEndpoint;

/** A folder name a partner wrote to be run by a shell. */
const HOSTILE_FOLDER_NAME = `x'; touch evil #" $(touch evil)\\`;

const RETAIN_TRIO = {
  retainFiles: true,
  locklessRendezvous: true,
  timestampInFilename: true,
};

const URL_FOLDER_FOR_BOTH_LINE =
  'the invitation names a folder for you to read from, "to-agency-b", and ' +
  'one for you to write to, "to-agency-a"; this acceptance uses the folder ' +
  'your URL names for both. To use separate folders, name your path to "to-' +
  'agency-b" in the URL and pass --retain-files --outbound-path=<YOUR PATH ' +
  'TO "to-agency-a">.';

// A CSV the default linkage terms can fully satisfy, so the online path reaches
// prepareForOnlineExchange without a satisfiability abort. Returns a temp dir
// holding the input, config, and key paths (the caller removes the dir).
function onlineSplitFixture(): {
  dir: string;
  input: string;
  configFile: string;
  keyFile: string;
} {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-accept-split-"));
  const input = path.join(dir, "input.csv");
  fs.writeFileSync(
    input,
    "first_name,last_name,dob,ssn\nAlice,Smith,1990-01-02,223456789\n",
  );
  return {
    dir,
    input,
    configFile: path.join(dir, "alcove.yaml"),
    keyFile: path.join(dir, ".alcove.key"),
  };
}

describe("online accept: invitation-endpoint split directories", () => {
  test("validateAccept: online auto-applies a split endpoint's mirror-swapped directories", async () => {
    const { dir, input, configFile, keyFile } = onlineSplitFixture();
    // Server paths, absent from this computer: an sftp pair is not looked for
    // locally.
    const endpoint: ConnectionEndpoint = {
      channel: "sftp",
      host: "inviter-host",
      inboundPath: "/exchange/inviter-in",
      outboundPath: "/exchange/inviter-out",
    };
    try {
      const encoded = await encodeInvitation(
        splitEndpointToken(FUTURE(), endpoint),
      );
      const ready = await validateAccept({
        resolved: {
          mode: "online",
          // Credentials come from the acceptor's own URL, which names the
          // invitation's server.
          url: new URL("sftp://acceptor:pw@inviter-host/ignored-url-path"),
          invitation: encoded,
          input,
        },
        options: testOptions({ configFile, keyFile }),
        log: silentLog,
      });
      expect(ready.mode).toBe("online");
      if (ready.mode !== "online") return;
      const { connection } = ready;
      if (connection.channel !== "sftp") throw new Error("expected sftp");
      expect(connection.server.host).toBe("inviter-host");
      expect(connection.server.username).toBe("acceptor");
      // Mirror-swapped from the endpoint (inviter outbound -> acceptor inbound);
      // the URL's single path is dropped in favor of the split pair.
      expect(connection.server.inboundPath).toBe("/exchange/inviter-out");
      expect(connection.server.outboundPath).toBe("/exchange/inviter-in");
      expect(connection.server.path).toBeUndefined();
      expect(connection.options?.retainFiles).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("validateAccept: online --outbound-path overrides the endpoint's split pair", async () => {
    const { dir, input, configFile, keyFile } = onlineSplitFixture();
    const endpoint: ConnectionEndpoint = {
      channel: "sftp",
      host: "inviter-host",
      inboundPath: "/exchange/inviter-in",
      outboundPath: "/exchange/inviter-out",
    };
    try {
      const encoded = await encodeInvitation(
        splitEndpointToken(FUTURE(), endpoint),
      );
      const ready = await validateAccept({
        resolved: {
          mode: "online",
          url: new URL("sftp://reach-host/my-inbound"),
          invitation: encoded,
          input,
        },
        // Explicit --outbound-path (with the retain mode a split requires) wins:
        // the URL path is the inbound and the flag is the outbound, never the
        // endpoint's swapped pair.
        options: testOptions({
          configFile,
          keyFile,
          outboundPath: "/my-outbound",
          retainFiles: true,
        }),
        log: silentLog,
      });
      expect(ready.mode).toBe("online");
      if (ready.mode !== "online") return;
      const { connection } = ready;
      if (connection.channel !== "sftp") throw new Error("expected sftp");
      expect(connection.server.inboundPath).toBe("/my-inbound");
      expect(connection.server.outboundPath).toBe("/my-outbound");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("validateAccept: online refuses a filedrop endpoint naming its folders, naming both and the arguments", async () => {
    const { dir, input, configFile, keyFile } = onlineSplitFixture();
    try {
      const encoded = await encodeInvitation(
        splitEndpointToken(FUTURE(), FOLDER_NAME_SPLIT_ENDPOINT),
      );
      const refused = validateAccept({
        resolved: {
          mode: "online",
          url: platformFileUrl("/mnt/my-share"),
          invitation: encoded,
          input,
        },
        options: testOptions({ configFile, keyFile }),
        log: silentLog,
      });
      await expect(refused).rejects.toBeInstanceOf(UsageError);
      await expect(refused).rejects.toThrow(
        'the invitation names a folder for you to read from, "to-agency-b", ' +
          'and one for you to write to, "to-agency-a"; one folder for both ' +
          "cannot meet your partner's. Run again naming your path to " +
          '"to-agency-b" in the URL, with --retain-files ' +
          '--outbound-path=<YOUR PATH TO "to-agency-a">.',
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("validateAccept: online --keep-url-folder uses its URL's folder for a filedrop endpoint naming its folders, and says so", async () => {
    const { dir, input, configFile, keyFile } = onlineSplitFixture();
    const messages: string[] = [];
    try {
      const encoded = await encodeInvitation(
        splitEndpointToken(FUTURE(), FOLDER_NAME_SPLIT_ENDPOINT),
      );
      const ready = await validateAccept({
        resolved: {
          mode: "online",
          url: platformFileUrl("/mnt/my-share"),
          invitation: encoded,
          input,
        },
        options: testOptions({ configFile, keyFile }),
        log: recordingLog(messages),
        keepUrlFolder: true,
      });
      expect(ready.mode).toBe("online");
      if (ready.mode !== "online") return;
      expect(ready.connection).toMatchObject({
        channel: "filedrop",
        path: platformAbsolutePath("/mnt/my-share"),
        options: RETAIN_TRIO,
      });
      expect(ready.endpointDirectories).toBeUndefined();
      expect(
        messages.filter((message) => message === URL_FOLDER_FOR_BOTH_LINE),
      ).toHaveLength(1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("validateAccept: online accepts a filedrop endpoint naming its folders given --outbound-path", async () => {
    const { dir, input, configFile, keyFile } = onlineSplitFixture();
    try {
      const encoded = await encodeInvitation(
        splitEndpointToken(FUTURE(), FOLDER_NAME_SPLIT_ENDPOINT),
      );
      const ready = await validateAccept({
        resolved: {
          mode: "online",
          url: platformFileUrl("/mnt/to-agency-b"),
          invitation: encoded,
          input,
        },
        options: testOptions({
          configFile,
          keyFile,
          outboundPath: "/mnt/to-agency-a",
          retainFiles: true,
        }),
        log: silentLog,
      });
      expect(ready.mode).toBe("online");
      if (ready.mode !== "online") return;
      const { connection } = ready;
      if (connection.channel !== "filedrop")
        throw new Error("expected filedrop");
      expect(connection.inboundPath).toBe(
        fileURLToPath(platformFileUrl("/mnt/to-agency-b")),
      );
      expect(connection.outboundPath).toBe("/mnt/to-agency-a");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("validateAccept: an online split filedrop invitation resolves to the acceptor's own folders", async () => {
    // The invitation an online `alcove invite file://... --outbound-path`
    // mints names both folders without their paths; the acceptor's URL and
    // --outbound-path locate them.
    const inviter = onlineSplitFixture();
    const acceptor = onlineSplitFixture();
    try {
      const minted = await validateInvite({
        resolved: {
          mode: "online",
          url: platformFileUrl("/mnt/inviter/to-agency-a"),
          input: inviter.input,
        },
        options: testOptions({
          configFile: inviter.configFile,
          keyFile: inviter.keyFile,
          identity: "Agency A",
          outboundPath: platformAbsolutePath("/mnt/inviter/to-agency-b"),
          retainFiles: true,
        }),
        acceptTimeout: 900,
        log: silentLog,
      });
      const resolved = {
        mode: "online" as const,
        url: platformFileUrl("/mnt/acceptor/from-agency-a"),
        invitation: (await mintedInvitation(minted)).invitation,
        input: acceptor.input,
      };
      const options = testOptions({
        configFile: acceptor.configFile,
        keyFile: acceptor.keyFile,
      });

      await expect(
        validateAccept({ resolved, options, log: silentLog }),
      ).rejects.toBeInstanceOf(UsageError);

      const urlFolderOnly = await validateAccept({
        resolved,
        options,
        log: silentLog,
        keepUrlFolder: true,
      });
      expect(urlFolderOnly.mode).toBe("online");
      if (urlFolderOnly.mode !== "online") return;
      expect(urlFolderOnly.connection).toMatchObject({
        channel: "filedrop",
        path: platformAbsolutePath("/mnt/acceptor/from-agency-a"),
        options: RETAIN_TRIO,
      });

      const ready = await validateAccept({
        resolved,
        options: {
          ...options,
          outboundPath: platformAbsolutePath("/mnt/acceptor/to-agency-a"),
          retainFiles: true,
        },
        log: silentLog,
      });
      expect(ready.mode).toBe("online");
      if (ready.mode !== "online") return;
      const { connection } = ready;
      if (connection.channel !== "filedrop")
        throw new Error("expected filedrop");
      expect(connection.inboundPath).toBe(
        platformAbsolutePath("/mnt/acceptor/from-agency-a"),
      );
      expect(connection.outboundPath).toBe(
        platformAbsolutePath("/mnt/acceptor/to-agency-a"),
      );
      expect(connection.options?.retainFiles).toBe(true);
    } finally {
      fs.rmSync(inviter.dir, { recursive: true, force: true });
      fs.rmSync(acceptor.dir, { recursive: true, force: true });
    }
  });

  test("validateAccept: online takes a single named filedrop folder from the URL", async () => {
    const { dir, input, configFile, keyFile } = onlineSplitFixture();
    try {
      const encoded = await encodeInvitation(
        sampleToken(FUTURE(), { channel: "filedrop", path: "agency-exchange" }),
      );
      const ready = await validateAccept({
        resolved: {
          mode: "online",
          url: platformFileUrl("/mnt/my-share"),
          invitation: encoded,
          input,
        },
        options: testOptions({ configFile, keyFile }),
        log: silentLog,
      });
      expect(ready.mode).toBe("online");
      if (ready.mode !== "online") return;
      const { connection } = ready;
      if (connection.channel !== "filedrop")
        throw new Error("expected filedrop");
      expect(connection.path).toBe(platformAbsolutePath("/mnt/my-share"));
      expect(connection.inboundPath).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("validateAccept: online grafts a filedrop endpoint giving absolute paths", async () => {
    const { dir, input, configFile, keyFile } = onlineSplitFixture();
    const fromInviter = path.join(dir, "from-inviter");
    const toInviter = path.join(dir, "to-inviter");
    fs.mkdirSync(fromInviter);
    fs.mkdirSync(toInviter);
    try {
      const encoded = await encodeInvitation(
        splitEndpointToken(FUTURE(), {
          channel: "filedrop",
          inboundPath: fromInviter,
          outboundPath: toInviter,
        }),
      );
      const ready = await validateAccept({
        resolved: {
          mode: "online",
          url: platformFileUrl(dir),
          invitation: encoded,
          input,
        },
        options: testOptions({ configFile, keyFile }),
        log: silentLog,
      });
      expect(ready.mode).toBe("online");
      if (ready.mode !== "online") return;
      const { connection } = ready;
      if (connection.channel !== "filedrop")
        throw new Error("expected filedrop");
      expect(connection.inboundPath).toBe(toInviter);
      expect(connection.outboundPath).toBe(fromInviter);
      expect(connection.options?.retainFiles).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("validateAccept: online refuses a filedrop endpoint's absolute pair absent from this computer", async () => {
    const { dir, input, configFile, keyFile } = onlineSplitFixture();
    try {
      const encoded = await encodeInvitation(
        splitEndpointToken(FUTURE(), {
          channel: "filedrop",
          inboundPath: path.join(dir, "from-inviter"),
          outboundPath: path.join(dir, "to-inviter"),
        }),
      );
      const refusal = await validateAccept({
        resolved: {
          mode: "online",
          url: platformFileUrl(dir),
          invitation: encoded,
          input,
        },
        options: testOptions({ configFile, keyFile }),
        log: silentLog,
      }).catch((error: unknown) => error);
      expect(refusal).toBeInstanceOf(InputNotFoundError);
      expect((refusal as Error).message).toContain(
        "--outbound-path=<YOUR PATH TO THE FOLDER YOU WRITE TO> " +
          "--retain-files file://<YOUR PATH TO THE FOLDER YOU READ FROM>",
      );
      expect(fs.existsSync(configFile)).toBe(false);
      expect(fs.existsSync(keyFile)).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("validateAccept: online refuses an absent filedrop pair before asking for the identity", async () => {
    const { dir, input, configFile, keyFile } = onlineSplitFixture();
    try {
      const encoded = await encodeInvitation(
        splitEndpointToken(FUTURE(), {
          channel: "filedrop",
          inboundPath: path.join(dir, "from-inviter"),
          outboundPath: path.join(dir, "to-inviter"),
        }),
      );
      const askIdentity = vi.fn().mockResolvedValue("Agency B");
      const refusal = await validateAccept({
        resolved: {
          mode: "online",
          url: platformFileUrl(dir),
          invitation: encoded,
          input,
        },
        options: testOptions({ configFile, keyFile, identity: undefined }),
        askIdentity,
        log: silentLog,
      }).catch((error: unknown) => error);
      expect(refusal).toBeInstanceOf(InputNotFoundError);
      expect(askIdentity).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("validateAccept: online is unchanged by a non-split invitation endpoint", async () => {
    const { dir, input, configFile, keyFile } = onlineSplitFixture();
    const endpoint: ConnectionEndpoint = {
      channel: "sftp",
      host: "inviter-host",
      path: "/inviter/drop",
    };
    try {
      const encoded = await encodeInvitation(sampleToken(FUTURE(), endpoint));
      const ready = await validateAccept({
        resolved: {
          mode: "online",
          url: new URL("sftp://reach-host/url-drop"),
          invitation: encoded,
          input,
        },
        options: testOptions({ configFile, keyFile }),
        log: silentLog,
      });
      expect(ready.mode).toBe("online");
      if (ready.mode !== "online") return;
      const { connection } = ready;
      if (connection.channel !== "sftp") throw new Error("expected sftp");
      // The connection is exactly what the URL builds: a single shared path, no
      // split pair, no seeded retain mode.
      expect(connection.server.path).toBe("/url-drop");
      expect(connection.server.inboundPath).toBeUndefined();
      expect(connection.server.outboundPath).toBeUndefined();
      expect(connection.options?.retainFiles).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// --- handler: repeated single-value flag -------------------------------------

describe("handler: repeated single-value flag", () => {
  test("handler: a repeated single-value flag is rejected (exit 64) via runOrExit", async () => {
    // accept has no command-specific single-value flags; it reads them all through
    // parseCommonBootstrapArgs inside runOrExit. A repeated common flag (here
    // --server-port) is therefore rejected with a clean usage error before
    // resolveAcceptPositionals/validateAccept run. runOrExit logs the message via
    // getLogger("accept").error; spying that method is robust because the guard
    // throws inside parseCommonBootstrapArgs, before setDefaultLevel could rebind
    // the logger's methods.
    const logErr = vi
      .spyOn(getLogger("accept"), "error")
      .mockImplementation(() => {});
    const exit = captureProcessExit();
    try {
      await expect(
        acceptHandler({
          _: [],
          $0: "alcove",
          identity: "Agency B",
          args: ["sftp://host/drop", "INVITATION", "input.csv"],
          "server-port": [2222, 2223],
        } as unknown as Arguments),
      ).rejects.toThrow("exit:64");
      // Assert before restoring the spies: mockRestore clears the recorded calls.
      expect(exit).toHaveBeenCalledWith(64);
      expect(logErr).toHaveBeenCalledWith(
        "--server-port may be given only once",
      );
    } finally {
      logErr.mockRestore();
      exit.mockRestore();
    }
  });

  test("handler: a mistyped --flag exits 64 naming it, before decode/prompt/write", async () => {
    // accept sets unknown-options-as-args (so a `-`-leading invitation survives),
    // which also lands a mistyped --server-usernam in the positionals; it must be
    // rejected before the invitation decode, the confirmation prompt, or any file
    // write -- not absorbed as the invitation positional.
    const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-accept-unknown-"));
    const configFile = path.join(dir, "alcove.yaml");
    const keyFile = path.join(dir, ".alcove.key");
    const exit = captureProcessExit();
    // Read the rejection where the operator does, at a level that keeps it: the
    // handler applies --log-level to every logger, so `silent` drops this message
    // like any other, and a logger method spied before the run is replaced by the
    // one the level installs.
    const { stderrWrites, restore } = captureStdio();
    try {
      const encoded = await encodeInvitation(
        sampleToken(new Date(Date.now() + 3_600_000).toISOString()),
      );
      await expect(
        acceptHandler({
          _: [],
          $0: "alcove",
          identity: "Agency B",
          args: ["--server-usernam", "u", encoded, "input.csv"],
          "config-file": configFile,
          "key-file": keyFile,
          "log-level": "error",
          record: false,
        } as unknown as Arguments),
      ).rejects.toThrow("exit:64");
      expect(exit).toHaveBeenCalledWith(64);
      expect(stderrWrites.join("")).toContain("--server-usernam");
      expect(promptConfirmMock).not.toHaveBeenCalled();
      expect(fs.existsSync(configFile)).toBe(false);
      expect(fs.existsSync(keyFile)).toBe(false);
    } finally {
      restore();
      exit.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// --- handler: `--consent-to-terms` gates the confirmation prompt -------------

/** A temp dir with a satisfiable offline-accept input CSV and config/key paths. */
function offlineAcceptFixture(): {
  dir: string;
  input: string;
  configFile: string;
  keyFile: string;
} {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-accept-consent-"));
  const input = path.join(dir, "input.csv");
  fs.writeFileSync(
    input,
    "first_name,last_name,dob,ssn\nAlice,Smith,1990-01-02,223456789\n",
  );
  return {
    dir,
    input,
    configFile: path.join(dir, "alcove.yaml"),
    keyFile: path.join(dir, ".alcove.key"),
  };
}

/**
 * Report the real `process.stdin` as a terminal for each test in the enclosing
 * describe, for the handler tests whose confirmation prompt is mocked: an
 * acceptance with no terminal and no `--consent-to-terms` is refused before
 * its prompt. A test that swaps `process.stdin` for a stub is unaffected.
 */
function stdinIsTerminalForEachTest(): void {
  let original: PropertyDescriptor | undefined;
  beforeEach(() => {
    original = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    Object.defineProperty(process.stdin, "isTTY", {
      value: true,
      configurable: true,
    });
  });
  afterEach(() => {
    if (original !== undefined)
      Object.defineProperty(process.stdin, "isTTY", original);
    else delete (process.stdin as { isTTY?: boolean }).isTTY;
  });
}

describe("handler: '--consent-to-terms' gates the confirmation prompt", () => {
  stdinIsTerminalForEachTest();

  test("handler: at a terminal with no --identity, the answer lands in the config it writes", async () => {
    // The whole point of asking: the label reaches the file this acceptance
    // writes, so the later `alcove exchange` over it sends the name the operator
    // gave here. Both questions belong to one session -- the identity first, then
    // the terms and their y/N -- so the consent prompt is answered too.
    const { dir, input, configFile, keyFile } = offlineAcceptFixture();
    promptFreeTextMock.mockResolvedValue("Agency B, Health Dept");
    promptConfirmMock.mockResolvedValue("yes");
    const exit = captureProcessExit();
    const stdio = captureStdio();
    try {
      const encoded = await encodeInvitation(
        sampleToken(new Date(Date.now() + 3_600_000).toISOString()),
      );
      await withStdinStream(ttyStream(), () =>
        acceptHandler({
          _: [],
          $0: "alcove",
          args: [encoded, input],
          "config-file": configFile,
          "key-file": keyFile,
          "log-level": "silent",
          record: false,
        } as unknown as Arguments),
      );
      stdio.restore();
      expect(exit).not.toHaveBeenCalled();
      expect(promptFreeTextMock).toHaveBeenCalledTimes(1);
      expect(promptFreeTextMock).toHaveBeenCalledWith(ACCEPT_IDENTITY_QUESTION);
      expect(promptConfirmMock).toHaveBeenCalledTimes(1);
      expect(
        parseExchangeSpec(YAML.parse(fs.readFileSync(configFile, "utf8")))
          .linkageTerms.identity,
      ).toBe("Agency B, Health Dept");
    } finally {
      stdio.restore();
      exit.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("handler: with no terminal and no --consent-to-terms, the acceptance is refused before its terms", async () => {
    // The unattended shape -- a pipe, a container run without -t, CI. Nothing is
    // asked, because nothing would answer, and the terms are not shown for a
    // question that cannot follow: the operator gets the refusal naming the
    // flag (exit 64), not a decline that exits 0.
    const { dir, input, configFile, keyFile } = offlineAcceptFixture();
    const exit = captureProcessExit();
    const { stdoutWrites, stderrWrites, restore } = captureStdio();
    try {
      const encoded = await encodeInvitation(
        sampleToken(new Date(Date.now() + 3_600_000).toISOString()),
      );
      await expect(
        withStdinStream(makeStdin(""), () =>
          acceptHandler({
            _: [],
            $0: "alcove",
            args: [encoded, input],
            identity: "Agency B",
            "config-file": configFile,
            "key-file": keyFile,
            "log-level": "info",
            record: false,
          } as unknown as Arguments),
        ),
      ).rejects.toThrow("exit:64");
      restore();
      expect(exit).toHaveBeenCalledWith(64);
      expect(stderrWrites.join("")).toContain(ACCEPT_NEEDS_TERMINAL);
      expect(stdoutWrites.join("") + stderrWrites.join("")).not.toContain(
        "elements:",
      );
      expect(promptFreeTextMock).not.toHaveBeenCalled();
      expect(promptConfirmMock).not.toHaveBeenCalled();
      expect(fs.existsSync(configFile)).toBe(false);
      expect(fs.existsSync(keyFile)).toBe(false);
    } finally {
      restore();
      exit.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  /** The stderr of a no-terminal, no-consent acceptance with no --identity
   * unless `identity` is given, over a configuration path that holds
   * `existingConfig` where given. */
  async function unattendedUnnamedRefusal(
    existingConfig?: string,
    identity?: string,
  ): Promise<string> {
    const { dir, input, configFile, keyFile } = offlineAcceptFixture();
    if (existingConfig !== undefined)
      fs.writeFileSync(configFile, existingConfig);
    const exit = captureProcessExit();
    const { stderrWrites, restore } = captureStdio();
    try {
      const encoded = await encodeInvitation(
        sampleToken(new Date(Date.now() + 3_600_000).toISOString()),
      );
      await expect(
        withStdinStream(makeStdin(""), () =>
          acceptHandler({
            _: [],
            $0: "alcove",
            args: [encoded, input],
            ...(identity === undefined ? {} : { identity }),
            "config-file": configFile,
            "key-file": keyFile,
            "log-level": "info",
            record: false,
          } as unknown as Arguments),
        ),
      ).rejects.toThrow("exit:64");
      restore();
      expect(exit).toHaveBeenCalledWith(64);
      expect(promptFreeTextMock).not.toHaveBeenCalled();
      expect(promptConfirmMock).not.toHaveBeenCalled();
      expect(fs.existsSync(keyFile)).toBe(false);
      return stderrWrites.join("");
    } finally {
      restore();
      exit.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  test("handler: with no terminal, no consent and no name, the first refusal names both flags", async () => {
    // Either flag alone leads straight to the other's refusal, so a reader
    // without a terminal learns both from the first run.
    const stderr = await unattendedUnnamedRefusal();
    expect(stderr).not.toContain("The --identity given");
    expect(stderr).toContain(ACCEPT_NEEDS_TERMINAL_OR_BOTH_FLAGS);
    expect(ACCEPT_NEEDS_TERMINAL_OR_BOTH_FLAGS).toContain("--consent-to-terms");
    expect(ACCEPT_NEEDS_TERMINAL_OR_BOTH_FLAGS).toContain(
      `--identity "${IDENTITY_EXAMPLE}"`,
    );
  });

  test.each([
    ["the init placeholder", PLACEHOLDER_IDENTITY],
    [
      "the placeholder with surrounding whitespace",
      `  ${PLACEHOLDER_IDENTITY} `,
    ],
    ["the refusals' example", IDENTITY_EXAMPLE],
  ])(
    "handler: with no terminal, no consent and %s as the name, the first refusal names both flags",
    async (_label, identity) => {
      const stderr = await unattendedUnnamedRefusal(undefined, identity);
      expect(stderr).toContain(`The --identity given, "${identity.trim()}"`);
      expect(stderr).toContain(ACCEPT_NEEDS_TERMINAL_OR_BOTH_FLAGS);
    },
  );

  test("handler: with no terminal, no consent and a real name, the refusal names only consent", async () => {
    const stderr = await unattendedUnnamedRefusal(undefined, "Agency B");
    expect(stderr).toContain(ACCEPT_NEEDS_TERMINAL);
    expect(stderr).not.toContain(ACCEPT_NEEDS_TERMINAL_OR_BOTH_FLAGS);
  });

  test("handler: with no terminal and no name over a kept configuration, the refusal names only consent", async () => {
    // The configuration already at the path names this party, so --identity
    // would only be reported as having no effect.
    const stderr = await unattendedUnnamedRefusal("linkage_terms: {}\n");
    expect(stderr).toContain(ACCEPT_NEEDS_TERMINAL);
    expect(stderr).not.toContain("--identity");
  });

  test("handler: stdin closing at the question is refused, not taken as a decline", async () => {
    const { dir, input, configFile, keyFile } = offlineAcceptFixture();
    promptConfirmMock.mockResolvedValue("closed");
    const exit = captureProcessExit();
    const { stderrWrites, restore } = captureStdio();
    try {
      const encoded = await encodeInvitation(sampleToken(FUTURE()));
      await expect(
        acceptHandler({
          _: [],
          $0: "alcove",
          identity: "Agency B",
          args: [encoded, input],
          "config-file": configFile,
          "key-file": keyFile,
          "log-level": "error",
          record: false,
        } as unknown as Arguments),
      ).rejects.toThrow("exit:64");
      restore();
      expect(exit).toHaveBeenCalledWith(64);
      expect(promptConfirmMock).toHaveBeenCalledTimes(1);
      const stderr = stderrWrites.join("");
      expect(stderr).toContain(
        "standard input ended at the question above, so it was not answered " +
          "and no files were written.",
      );
      expect(stderr).toContain("--consent-to-terms");
      expect(stderr).not.toContain(DECLINE_LINE);
      expect(fs.existsSync(configFile)).toBe(false);
      expect(fs.existsSync(keyFile)).toBe(false);
    } finally {
      restore();
      exit.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("handler: an explicit no at the question declines, exiting 0", async () => {
    const { dir, input, configFile, keyFile } = offlineAcceptFixture();
    promptConfirmMock.mockResolvedValue("no");
    const exit = captureProcessExit();
    const { stderrWrites, restore } = captureStdio();
    try {
      const encoded = await encodeInvitation(sampleToken(FUTURE()));
      await acceptHandler({
        _: [],
        $0: "alcove",
        identity: "Agency B",
        args: [encoded, input],
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "error",
        record: false,
      } as unknown as Arguments);
      restore();
      expect(exit).not.toHaveBeenCalled();
      expect(promptConfirmMock).toHaveBeenCalledTimes(1);
      expect(stderrWrites.join("")).toContain(DECLINE_LINE);
      expect(stderrWrites.join("")).not.toContain("standard input ended");
      expect(fs.existsSync(configFile)).toBe(false);
      expect(fs.existsSync(keyFile)).toBe(false);
    } finally {
      restore();
      exit.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("handler: --consent-to-terms asks nothing, identity question included", async () => {
    // The flag declares the run unattended and frees stdin for a `-` CSV, so
    // neither question may read it: an acceptance with no label takes the standing
    // refusal there even at a terminal, rather than growing a prompt the flag was
    // meant to remove.
    const { dir, input, configFile, keyFile } = offlineAcceptFixture();
    const exit = captureProcessExit();
    const { restore } = captureStdio();
    try {
      const encoded = await encodeInvitation(
        sampleToken(new Date(Date.now() + 3_600_000).toISOString()),
      );
      await expect(
        withStdinStream(ttyStream(), () =>
          acceptHandler({
            _: [],
            $0: "alcove",
            args: [encoded, input],
            "consent-to-terms": true,
            "config-file": configFile,
            "key-file": keyFile,
            "log-level": "error",
            record: false,
          } as unknown as Arguments),
        ),
      ).rejects.toThrow("exit:64");
      restore();
      expect(exit).toHaveBeenCalledWith(64);
      expect(promptFreeTextMock).not.toHaveBeenCalled();
      expect(promptConfirmMock).not.toHaveBeenCalled();
      expect(fs.existsSync(configFile)).toBe(false);
    } finally {
      restore();
      exit.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("handler: --consent-to-terms skips the confirmation prompt and writes the config and key", async () => {
    // With --consent-to-terms the prompt is never consulted (it is not called,
    // so stdin is not read for a confirmation) and the offline acceptance
    // proceeds to write both files, on the recorded advance consent.
    const { dir, input, configFile, keyFile } = offlineAcceptFixture();
    // afterEach resets the shared mock, so it starts clean here; this test needs no
    // implementation because it asserts the prompt is never called.
    const exit = captureProcessExit();
    try {
      const encoded = await encodeInvitation(
        sampleToken(new Date(Date.now() + 3_600_000).toISOString()),
      );
      await acceptHandler({
        _: [],
        $0: "alcove",
        identity: "Agency B",
        args: [encoded, input],
        "consent-to-terms": true,
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "silent",
        record: false,
      } as unknown as Arguments);
      expect(exit).not.toHaveBeenCalled();
      expect(promptConfirmMock).not.toHaveBeenCalled();
      expect(fs.existsSync(configFile)).toBe(true);
      expect(fs.existsSync(keyFile)).toBe(true);
    } finally {
      exit.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("handler: an acceptance writes every inferred identifier column as not sent", async () => {
    const { dir, configFile, keyFile } = offlineAcceptFixture();
    const input = path.join(dir, "identifiers.csv");
    fs.writeFileSync(
      input,
      "id,first_name,last_name,dob,ssn,case_id\n7,Alice,Smith,1990-01-02,223456789,c-1\n",
    );
    const exit = captureProcessExit();
    try {
      await acceptHandler({
        _: [],
        $0: "alcove",
        identity: "Agency B",
        args: [await encodeInvitation(sampleToken(FUTURE())), input],
        "consent-to-terms": true,
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "silent",
        record: false,
      } as unknown as Arguments);
      expect(exit).not.toHaveBeenCalled();
      const written = parseExchangeSpec(
        YAML.parse(fs.readFileSync(configFile, "utf8")),
      );
      expect(written.metadata?.find((column) => column.name === "id")).toEqual({
        name: "id",
        type: "identifier",
        role: "identifier",
        isPayload: false,
      });
      expect(
        written.metadata?.filter((column) => column.isPayload) ?? [],
      ).toEqual([]);
    } finally {
      exit.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("handler: an accepted webrtc invitation writes role: acceptor into the config", async () => {
    // What reaches disk is what the later `alcove exchange` reads, so assert the
    // written file rather than the in-memory connection: the field has to survive
    // the spec's snake_case serialization and parse back off the schema. Given no
    // input file this acceptance writes that configuration and stops, which is the
    // path that has a file to assert.
    const { dir, configFile, keyFile } = offlineAcceptFixture();
    const exit = captureProcessExit();
    try {
      const encoded = await encodeInvitation(
        sampleToken(new Date(Date.now() + 3_600_000).toISOString(), {
          channel: "webrtc",
          host: "peer.example.org",
          path: "/psi",
        }),
      );
      await acceptHandler({
        _: [],
        $0: "alcove",
        identity: "Agency B",
        args: [encoded],
        "consent-to-terms": true,
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "silent",
        record: false,
      } as unknown as Arguments);
      expect(exit).not.toHaveBeenCalled();
      const raw = fs.readFileSync(configFile, "utf8");
      const parsed = parseExchangeSpec(YAML.parse(raw));
      expect(parsed.connection.channel).toBe("webrtc");
      if (parsed.connection.channel !== "webrtc")
        throw new Error("expected webrtc");
      expect(parsed.connection.role).toBe("acceptor");
      expect(raw).toContain("role: acceptor");
    } finally {
      exit.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("handler: an accepted webrtc invitation's relay is written as invitation_relay, leaving turn and stun unset", async () => {
    // The configuration is where the partner's signaling endpoint is kept for
    // every later `alcove exchange`, so the relay is kept there too -- beside
    // this party's own relay settings, not in them.
    const { dir, configFile, keyFile } = offlineAcceptFixture();
    const exit = captureProcessExit();
    const relay = {
      turn: ["turns:relay.example.org:443?transport=tcp"],
      stun: ["stun:relay.example.org:3478"],
    };
    try {
      const encoded = await encodeInvitation(
        sampleToken(new Date(Date.now() + 3_600_000).toISOString(), {
          channel: "webrtc",
          host: "peer.example.org",
          path: "/psi",
          relay,
        }),
      );
      await acceptHandler({
        _: [],
        $0: "alcove",
        identity: "Agency B",
        args: [encoded],
        "consent-to-terms": true,
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "silent",
        record: false,
      } as unknown as Arguments);
      expect(exit).not.toHaveBeenCalled();
      const raw = fs.readFileSync(configFile, "utf8");
      expect(raw).toContain("invitation_relay:");
      const parsed = parseExchangeSpec(YAML.parse(raw));
      if (parsed.connection.channel !== "webrtc")
        throw new Error("expected webrtc");
      expect(parsed.connection.invitationRelay).toEqual(relay);
      expect(parsed.connection.turn).toBeUndefined();
      expect(parsed.connection.stun).toBeUndefined();
    } finally {
      exit.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("handler: a no-input webrtc acceptance points the operator at alcove exchange, not a second accept", async () => {
    // A second `alcove accept` on the key file this run just wrote would hit
    // assertNoProvisionConflicts's unconditional key-conflict gate in
    // validateAccept and refuse, so the guidance must name the command that
    // actually works -- matching docs/CLI.md's "No INPUT_FILE" guidance.
    const { dir, configFile, keyFile } = offlineAcceptFixture();
    const acceptLog = getLogger("accept");
    const priorLevel = acceptLog.getLevel();
    acceptLog.setLevel("info", false);
    const exit = captureProcessExit();
    const stdio = captureStdio();
    try {
      const encoded = await encodeInvitation(
        sampleToken(new Date(Date.now() + 3_600_000).toISOString(), {
          channel: "webrtc",
          host: "peer.example.org",
          path: "/psi",
        }),
      );
      await acceptHandler({
        _: [],
        $0: "alcove",
        identity: "Agency B",
        args: [encoded],
        "consent-to-terms": true,
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "info",
        record: false,
      } as unknown as Arguments);
      expect(exit).not.toHaveBeenCalled();
      const stderr = stdio.stderrWrites.join("");
      expect(stderr).toContain(
        "Run 'alcove exchange' with your input file to conduct the exchange.",
      );
      expect(stderr).not.toContain("accept' to accept and run it in one");
    } finally {
      stdio.restore();
      exit.mockRestore();
      acceptLog.setLevel(priorLevel, false);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("handler: a seeded sftp acceptance names where each channel's block is", async () => {
    // The acceptor's seeded block still needs a credential, and it is the block
    // the operator edits from here on, so the notice names the reference section
    // holding one runnable block per channel and the written file repeats it
    // beside the tuning defaults.
    const { dir, configFile, keyFile } = offlineAcceptFixture();
    const acceptLog = getLogger("accept");
    const priorLevel = acceptLog.getLevel();
    acceptLog.setLevel("info", false);
    const exit = captureProcessExit();
    const stdio = captureStdio();
    try {
      const encoded = await encodeInvitation(
        sampleToken(new Date(Date.now() + 3_600_000).toISOString(), {
          channel: "sftp",
          host: "sftp.example.org",
          path: "/drop",
        }),
      );
      await acceptHandler({
        _: [],
        $0: "alcove",
        identity: "Agency B",
        args: [encoded],
        "consent-to-terms": true,
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "info",
        record: false,
      } as unknown as Arguments);
      expect(exit).not.toHaveBeenCalled();
      expect(stdio.stderrWrites.join("")).toContain(CONNECTION_BLOCK_NOTICE);
      const raw = fs.readFileSync(configFile, "utf8");
      expect(raw).toContain(CONNECTION_BLOCK_DOC_URL);
      expect(raw).toContain(
        `#   poll_interval_ms: ${DEFAULT_SFTP_POLLING_FREQUENCY_MS}`,
      );
    } finally {
      stdio.restore();
      exit.mockRestore();
      acceptLog.setLevel(priorLevel, false);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test.each([
    [
      "a shared folder",
      { channel: "filedrop", path: "agency-exchange" },
      'Your shared folder is not set yet: the invitation names it "agency-exchange", without its path. ',
      "connection.path=PATH",
    ],
    [
      "a split pair",
      FOLDER_NAME_SPLIT_ENDPOINT,
      "Your shared folders are not set yet: the invitation names the one you " +
        `read from "${FOLDER_NAME_SPLIT_ENDPOINT.outboundPath}" and the one ` +
        `you write to "${FOLDER_NAME_SPLIT_ENDPOINT.inboundPath}", without their paths. `,
      "connection.inbound_path=PATH connection.outbound_path=PATH",
    ],
    [
      "a hostile name",
      { channel: "filedrop", path: HOSTILE_FOLDER_NAME },
      "Your shared folder is not set yet: the invitation names it " +
        `"${redactAndSanitizeForDisplay(HOSTILE_FOLDER_NAME.replaceAll('"', '""'))}", without its path. `,
      "connection.path=PATH",
    ],
  ] as const)(
    "handler: a filedrop acceptance seeded with %s by name prints the command that sets its path",
    async (_label, endpoint, stated, settings) => {
      const { dir, configFile, keyFile } = offlineAcceptFixture();
      const acceptLog = getLogger("accept");
      const priorLevel = acceptLog.getLevel();
      acceptLog.setLevel("info", false);
      const exit = captureProcessExit();
      const stdio = captureStdio();
      try {
        const encoded = await encodeInvitation(
          splitEndpointToken(
            new Date(Date.now() + 3_600_000).toISOString(),
            endpoint,
          ),
        );
        await acceptHandler({
          _: [],
          $0: "alcove",
          identity: "Agency B",
          args: [encoded],
          "consent-to-terms": true,
          "config-file": configFile,
          "key-file": keyFile,
          "log-level": "info",
          record: false,
        } as unknown as Arguments);
        expect(exit).not.toHaveBeenCalled();
        const stderr = stdio.stderrWrites.join("");
        expect(stderr).toContain(`wrote config to ${configFile}. ${stated}`);
        expect(stderr.match(/^ {2}alcove config set.*$/gm)).toEqual([
          `  alcove config set --config-file=${pathAsShellWord(configFile)} ${settings}`,
        ]);
        expect(stderr).not.toContain("credentials");
      } finally {
        stdio.restore();
        exit.mockRestore();
        acceptLog.setLevel(priorLevel, false);
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  test("handler: a webrtc acceptance given an input file accepts and runs the exchange", async () => {
    // The one-command acceptance: the same bootstrap the URL-driven mode reaches,
    // handed the invitation's own coordination server, this party's end of the
    // rendezvous, the token's secret, and the acceptance's two consent records --
    // so the configuration, key file, record, and result are the ones a
    // two-command acceptance would have written.
    const { dir, input, configFile, keyFile } = offlineAcceptFixture();
    const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
    runOnlineBootstrapMock.mockResolvedValue({
      outcome: "completed",
      configWriteError: undefined,
    });
    const exit = captureProcessExit();
    const output = path.join(dir, "results.csv");
    try {
      const token = sampleToken(FUTURE(), {
        channel: "webrtc",
        host: "peer.example.org",
        path: "/psi",
      });
      const encoded = await encodeInvitation(token);
      await acceptHandler({
        _: [],
        $0: "alcove",
        identity: "Agency B",
        args: [encoded, input, output],
        "consent-to-terms": true,
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "silent",
        record: false,
      } as unknown as Arguments);
      expect(exit).not.toHaveBeenCalled();
      expect(runOnlineBootstrapMock).toHaveBeenCalledTimes(1);
      const passed = runOnlineBootstrapMock.mock.calls[0][0];
      expect(passed.connection).toMatchObject({
        channel: "webrtc",
        role: "acceptor",
        server: { host: "peer.example.org", path: "/psi" },
      });
      expect(passed.sharedSecret).toBe(token.sharedSecret);
      expect(passed.configPath).toBe(configFile);
      expect(passed.keyPath).toBe(keyFile);
      expect(passed.output).toBe(output);
      // The acceptance's own record rides the same write the URL-driven mode makes.
      expect(passed.expectedPartnerDeduplicate).toBe(
        token.linkageTerms.deduplicate,
      );
      expect(passed.reuseExistingConfig).toBe(false);
    } finally {
      exit.mockRestore();
      runOnlineBootstrapMock.mockReset();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("handler: a webrtc acceptance given an input file runs the exchange; one without only writes its files", async () => {
    const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
    runOnlineBootstrapMock.mockResolvedValue({
      outcome: "completed",
      configWriteError: undefined,
    });
    const exit = captureProcessExit();
    const fixtures = [offlineAcceptFixture(), offlineAcceptFixture()];
    try {
      const encoded = await encodeInvitation(
        sampleToken(FUTURE(), {
          channel: "webrtc",
          host: "peer.example.org",
          path: "/psi",
        }),
      );
      const accept = (
        fixture: ReturnType<typeof offlineAcceptFixture>,
        args: string[],
      ) =>
        acceptHandler({
          _: [],
          $0: "alcove",
          identity: "Agency B",
          args,
          "consent-to-terms": true,
          "config-file": fixture.configFile,
          "key-file": fixture.keyFile,
          "log-level": "silent",
          record: false,
        } as unknown as Arguments);

      await accept(fixtures[0], [encoded, fixtures[0].input]);
      expect(runOnlineBootstrapMock).toHaveBeenCalledTimes(1);

      runOnlineBootstrapMock.mockClear();
      await accept(fixtures[1], [encoded]);
      expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
      expect(fs.existsSync(fixtures[1].keyFile)).toBe(true);
      expect(exit).not.toHaveBeenCalled();
    } finally {
      exit.mockRestore();
      runOnlineBootstrapMock.mockReset();
      for (const { dir } of fixtures)
        fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("handler: --peer-timeout and --inactivity-timeout reach the run and the configuration it writes", async () => {
    // One connection is both the run's and the bootstrap's, so the value the
    // dial waits on is the peer_timeout_ms the written configuration holds and
    // a later unattended `alcove exchange` inherits. No run-only override is
    // passed, which is what keeps the two the same value.
    const { dir, input, configFile, keyFile } = offlineAcceptFixture();
    const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
    runOnlineBootstrapMock.mockResolvedValue({
      outcome: "completed",
      configWriteError: undefined,
    });
    const exit = captureProcessExit();
    try {
      const encoded = await encodeInvitation(
        sampleToken(FUTURE(), {
          channel: "webrtc",
          host: "peer.example.org",
          path: "/psi",
        }),
      );
      await acceptHandler({
        _: [],
        $0: "alcove",
        identity: "Agency B",
        args: [encoded, input, path.join(dir, "results.csv")],
        "consent-to-terms": true,
        "config-file": configFile,
        "key-file": keyFile,
        "peer-timeout": "10s",
        "inactivity-timeout": "2h",
        "log-level": "silent",
        record: false,
      } as unknown as Arguments);
      expect(exit).not.toHaveBeenCalled();
      const passed = runOnlineBootstrapMock.mock.calls[0][0];
      expect(passed.connection.options?.peerTimeoutMs).toBe(10_000);
      expect(passed.connection.options?.inactivityTimeoutMs).toBe(7_200_000);
      expect(passed.issueInvitation).toBeUndefined();
    } finally {
      exit.mockRestore();
      runOnlineBootstrapMock.mockReset();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("handler: the matching key flags reach the one-command run, and a sweep flag it cannot honor is refused", async () => {
    const { dir, input, configFile, keyFile } = offlineAcceptFixture();
    const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
    const exit = captureProcessExit();
    try {
      const encoded = await encodeInvitation(
        sampleToken(FUTURE(), {
          channel: "webrtc",
          host: "peer.example.org",
          path: "/psi",
        }),
      );
      const accept = (flags: Record<string, unknown>) => {
        runOnlineBootstrapMock.mockReset();
        runOnlineBootstrapMock.mockResolvedValue({ outcome: "completed" });
        return acceptHandler({
          _: [],
          $0: "alcove",
          identity: "Agency B",
          args: [encoded, input],
          "consent-to-terms": true,
          "config-file": configFile,
          "key-file": keyFile,
          "log-level": "silent",
          record: false,
          ...flags,
        } as unknown as Arguments);
      };
      for (const [flags, included] of [
        [{ "include-matching-key": true }, true],
        [{ "include-matching-key": false }, false],
        [{}, undefined],
      ] as const) {
        await accept(flags);
        expect(exit).not.toHaveBeenCalled();
        const [params] = runOnlineBootstrapMock.mock.calls[0];
        expect(params.prepared.includeMatchingKey).toBe(included);
      }
      await expect(accept({ "force-retain-sweep": true })).rejects.toThrow();
      expect(exit).toHaveBeenCalledWith(64);
      expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
    } finally {
      exit.mockRestore();
      runOnlineBootstrapMock.mockReset();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("handler: the consent gate stands on the one-command path", async () => {
    // Unchanged by the run: the terms are displayed and the prompt asked before
    // anything is written or dialed, and a decline leaves both files unwritten and
    // opens no connection.
    const { dir, input, configFile, keyFile } = offlineAcceptFixture();
    const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
    runOnlineBootstrapMock.mockResolvedValue({
      outcome: "completed",
      configWriteError: undefined,
    });
    promptConfirmMock.mockResolvedValue("no");
    const stdio = captureStdio();
    const exit = captureProcessExit();
    try {
      const encoded = await encodeInvitation(
        sampleToken(FUTURE(), {
          channel: "webrtc",
          host: "peer.example.org",
          path: "/psi",
        }),
      );
      await acceptHandler({
        _: [],
        $0: "alcove",
        identity: "Agency B",
        args: [encoded, input],
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "silent",
        record: false,
      } as unknown as Arguments);
      expect(exit).not.toHaveBeenCalled();
      expect(promptConfirmMock).toHaveBeenCalledTimes(1);
      expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
      expect(fs.existsSync(configFile)).toBe(false);
      expect(fs.existsSync(keyFile)).toBe(false);
    } finally {
      stdio.restore();
      exit.mockRestore();
      runOnlineBootstrapMock.mockReset();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("handler: an accepted sftp invitation writes no role", async () => {
    // The complement of the webrtc case: `role` belongs to the WebRTC channel
    // alone, so a file-sync acceptance's connection block has none.
    const { dir, input, configFile, keyFile } = offlineAcceptFixture();
    const exit = captureProcessExit();
    try {
      const encoded = await encodeInvitation(
        sampleToken(new Date(Date.now() + 3_600_000).toISOString(), {
          channel: "sftp",
          host: "sftp.example.org",
          path: "/exchange",
        }),
      );
      await acceptHandler({
        _: [],
        $0: "alcove",
        identity: "Agency B",
        args: [encoded, input],
        "consent-to-terms": true,
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "silent",
        record: false,
      } as unknown as Arguments);
      expect(exit).not.toHaveBeenCalled();
      const raw = fs.readFileSync(configFile, "utf8");
      // Read the connection block itself: `metadata` has a `role` of its own
      // (the column's linkage/payload role), so a whole-file search would confuse
      // the two.
      const written = YAML.parse(raw) as {
        connection: Record<string, unknown>;
      };
      expect(written.connection["channel"]).toBe("sftp");
      expect(Object.keys(written.connection)).not.toContain("role");
    } finally {
      exit.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("handler: a declared inviterRetainsFiles writes retain mode into the acceptor's connection options", async () => {
    // A single `path`, so the split pair's own retain seeding cannot confound
    // the assertion.
    const endpoint: ConnectionEndpoint = {
      channel: "sftp",
      host: "sftp.example.org",
      path: "/exchange",
    };
    const base = sampleToken(
      new Date(Date.now() + 3_600_000).toISOString(),
      endpoint,
    );

    async function acceptAndReadConnection(
      token: InvitationToken,
    ): Promise<Record<string, unknown>> {
      const { dir, input, configFile, keyFile } = offlineAcceptFixture();
      const exit = captureProcessExit();
      try {
        const encoded = await encodeInvitation(token);
        await acceptHandler({
          _: [],
          $0: "alcove",
          identity: "Agency B",
          args: [encoded, input],
          "consent-to-terms": true,
          "config-file": configFile,
          "key-file": keyFile,
          "log-level": "silent",
          record: false,
        } as unknown as Arguments);
        expect(exit).not.toHaveBeenCalled();
        const raw = fs.readFileSync(configFile, "utf8");
        const written = YAML.parse(raw) as {
          connection: Record<string, unknown>;
        };
        return written.connection;
      } finally {
        exit.mockRestore();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }

    const declaring = await acceptAndReadConnection({
      ...base,
      inviterRetainsFiles: true,
    });
    const silent = await acceptAndReadConnection(base);
    const declaredFalse = await acceptAndReadConnection({
      ...base,
      inviterRetainsFiles: false,
    });

    expect(declaring["options"]).toEqual({
      retain_files: true,
      lockless_rendezvous: true,
      timestamp_in_filename: true,
    });
    expect(Object.keys(silent)).not.toContain("options");
    expect(declaredFalse).toEqual(silent);
    const { options: _options, ...declaringRest } = declaring;
    expect(declaringRest).toEqual(silent);
  });

  test("handler: without --consent-to-terms the prompt runs and a decline writes no files", async () => {
    // The unchanged default: the prompt runs, and a "no" (here the mocked decline,
    // which an EOF/non-TTY stdin also produces) leaves both files unwritten.
    const { dir, input, configFile, keyFile } = offlineAcceptFixture();
    // afterEach reset the mock to a clean slate; set the decline impl this test needs.
    promptConfirmMock.mockResolvedValue("no");
    // A prompting run at a level that drops info shows the terms at the prompt
    // regardless (the surface tests below measure that); capture stdio so they land
    // here rather than in the suite's own output.
    const stdio = captureStdio();
    const exit = captureProcessExit();
    try {
      const encoded = await encodeInvitation(
        sampleToken(new Date(Date.now() + 3_600_000).toISOString()),
      );
      await acceptHandler({
        _: [],
        $0: "alcove",
        identity: "Agency B",
        args: [encoded, input],
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "silent",
        record: false,
      } as unknown as Arguments);
      expect(exit).not.toHaveBeenCalled();
      expect(promptConfirmMock).toHaveBeenCalledTimes(1);
      expect(fs.existsSync(configFile)).toBe(false);
      expect(fs.existsSync(keyFile)).toBe(false);
    } finally {
      stdio.restore();
      exit.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("handler: a config appearing during the prompt is refused, not overwritten", async () => {
    // The acceptance reads the configuration path once, before the terms are
    // displayed, so a file that appears while the operator is answering the y/N
    // was never reconciled against this invitation. The write refuses rather than
    // clobbering it: exit 64 naming the path, the planted bytes untouched, and no
    // key file left beside a configuration this run never agreed with.
    const { dir, input, configFile, keyFile } = offlineAcceptFixture();
    const planted = "# authored while the prompt was open\n";
    promptConfirmMock.mockImplementation(async () => {
      fs.writeFileSync(configFile, planted);
      return "yes";
    });
    const exit = captureProcessExit();
    const { stderrWrites, restore } = captureStdio();
    try {
      const encoded = await encodeInvitation(sampleToken(FUTURE()));
      await expect(
        acceptHandler({
          _: [],
          $0: "alcove",
          identity: "Agency B",
          args: [encoded, input],
          "config-file": configFile,
          "key-file": keyFile,
          "log-level": "error",
          record: false,
        } as unknown as Arguments),
      ).rejects.toThrow("exit:64");
      restore();
      expect(promptConfirmMock).toHaveBeenCalledTimes(1);
      expect(exit).toHaveBeenCalledWith(64);
      expect(stderrWrites.join("")).toContain("refusing to overwrite");
      expect(stderrWrites.join("")).toContain(configFile);
      expect(fs.readFileSync(configFile, "utf8")).toBe(planted);
      expect(fs.existsSync(keyFile)).toBe(false);
    } finally {
      restore();
      exit.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test
    .skipIf(process.platform === "win32" || process.getuid?.() === 0)
    .each(["config", "key"] as const)(
    "handler: an offline %s file the filesystem refuses exits 64",
    async (refused) => {
      // A permission fault on this machine is a local correction, not a
      // transport failure: the command boundary reports it as a usage error
      // naming the path, and nothing is left behind for the rerun to trip on.
      const { dir, input, configFile, keyFile } = offlineAcceptFixture();
      const readOnlyDir = path.join(dir, "read-only");
      fs.mkdirSync(readOnlyDir);
      fs.chmodSync(readOnlyDir, 0o555);
      const target = {
        config:
          refused === "config" ? path.join(readOnlyDir, "a.yaml") : configFile,
        key: refused === "key" ? path.join(readOnlyDir, "a.key") : keyFile,
      };
      const exit = captureProcessExit();
      const { stderrWrites, restore } = captureStdio();
      try {
        const encoded = await encodeInvitation(sampleToken(FUTURE()));
        await expect(
          acceptHandler({
            _: [],
            $0: "alcove",
            identity: "Agency B",
            args: [encoded, input],
            "consent-to-terms": true,
            "config-file": target.config,
            "key-file": target.key,
            "log-level": "error",
            record: false,
          } as unknown as Arguments),
        ).rejects.toThrow("exit:64");
        restore();
        expect(exit).toHaveBeenCalledExactlyOnceWith(64);
        expect(stderrWrites.join("")).toContain(
          "could not write the configuration and key file",
        );
        expect(stderrWrites.join("")).toContain("EACCES");
        expect(fs.existsSync(target.config)).toBe(false);
        expect(fs.existsSync(target.key)).toBe(false);
      } finally {
        restore();
        exit.mockRestore();
        fs.chmodSync(readOnlyDir, 0o755);
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

// --- handler: the consent surface reaches wherever the prompt asks ------------

const SURFACE_HEADING = "Invitation details:";

// The first line the handler writes after the consent surface, one per path
// through the consent decision: the bypass note under --consent-to-terms, the
// decline note when the prompt answers no. What lies between the heading and
// whichever of these follows is the surface itself.
const POST_SURFACE_PREFIXES = [
  "--consent-to-terms given:",
  "invitation declined",
];

/**
 * Everything the run wrote to stderr, one entry per line, with the
 * `[ISO] [LEVEL] [context]` prefix stripped -- so a line the log put there and a
 * line written straight to the prompt's sink compare as the same line.
 */
function stderrLines(writes: ReadonlyArray<string>): Array<string> {
  const lines = writes.join("").split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.map((line) =>
    line.replace(/^\[[^\]]*\] \[[A-Z]+\] \[[^\]]*\] /, ""),
  );
}

/**
 * The consent surface as stderr received it: the run of lines from the display's
 * heading to the first line the handler writes after it. Empty when the surface
 * never reached stderr at all.
 */
function surfaceOnStderr(writes: ReadonlyArray<string>): Array<string> {
  const lines = stderrLines(writes);
  const start = lines.indexOf(SURFACE_HEADING);
  if (start < 0) return [];
  const rest = lines.slice(start);
  const end = rest.findIndex(
    (line, index) =>
      index > 0 && POST_SURFACE_PREFIXES.some((p) => line.startsWith(p)),
  );
  return end < 0 ? rest : rest.slice(0, end);
}

/**
 * The consent surface the handler renders for `encoded` over the offline fixture,
 * produced by displayInvitation itself so an assertion compares the operator's
 * terminal against the whole surface rather than a few lines chosen for the test.
 * The fixture CSV discloses no payload columns -- pinned here, since a fixture
 * that started disclosing some would otherwise silently change what the handler
 * renders and leave every comparison below trivially true.
 */
async function expectedConsentSurface(
  encoded: string,
  promptFollows = true,
): Promise<Array<string>> {
  const lines: Array<string> = [];
  displayInvitation({
    token: await decodeAndValidateInvitation(encoded),
    ownOutboundSend: [],
    emit: (line) => lines.push(line),
    promptFollows,
  });
  expect(lines).toContain(
    `  ${OUTBOUND_SEND_LABEL}: (none) - only matched records`,
  );
  expect(lines.length).toBeGreaterThan(20);
  return lines;
}

/**
 * Run the offline accept handler over `fixture` with `flags` folded into its
 * argv, capturing both standard streams -- so a test can assert what the terminal
 * received, and the mirrored surface never lands in the suite's own output.
 *
 * `onPrompt` answers the confirmation prompt and is handed everything stderr has
 * received at the instant it is called -- both routes to the operator in one
 * ordered transcript, since the log's own sink and the prompt's own writes land on
 * the same descriptor. That instant is the only place the "nothing intervenes
 * between the terms and the question" property can be read: by the time the
 * handler returns, its own post-decision lines have been written.
 */
async function runOfflineAcceptCapturingStdio(params: {
  encoded: string;
  fixture: ReturnType<typeof offlineAcceptFixture>;
  /** The URL an online acceptance names ahead of the invitation. */
  url?: string;
  /**
   * The positionals after the invitation, defaulting to the fixture's input CSV.
   * An empty array is the acceptance given no input file, which writes a
   * configuration and runs nothing.
   */
  positionals?: Array<string>;
  flags?: Record<string, unknown>;
  onPrompt?: (stderrWrites: ReadonlyArray<string>) => boolean;
}): Promise<{ stderrWrites: Array<string>; stdoutWrites: Array<string> }> {
  const { encoded, fixture, url, positionals, flags, onPrompt } = params;
  // A real invocation creates getLogger("accept") after applying --log-level, so
  // the command's logger has the level the flag names. This suite runs many
  // invocations in one process, where that logger already exists and loglevel's
  // setDefaultLevel does not reach an existing named logger (driven against
  // loglevel 1.9.2: an existing logger keeps the level it was created with), so
  // the flag is applied to it here too and restored afterwards.
  const acceptLog = getLogger("accept");
  const priorLevel = acceptLog.getLevel();
  acceptLog.setLevel(
    ((flags?.["log-level"] as string | undefined) ??
      "info") as logLibrary.LogLevelDesc,
    false,
  );
  const exit = captureProcessExit();
  const stdio = captureStdio();
  if (onPrompt !== undefined)
    promptConfirmMock.mockImplementation(() =>
      Promise.resolve(onPrompt(stdio.stderrWrites) ? "yes" : "no"),
    );
  try {
    await acceptHandler({
      _: [],
      $0: "alcove",
      identity: "Agency B",
      args: [
        ...(url !== undefined ? [url] : []),
        encoded,
        ...(positionals ?? [fixture.input]),
      ],
      "config-file": fixture.configFile,
      "key-file": fixture.keyFile,
      record: false,
      ...flags,
    } as unknown as Arguments);
    expect(exit).not.toHaveBeenCalled();
    return {
      stderrWrites: [...stdio.stderrWrites],
      stdoutWrites: [...stdio.stdoutWrites],
    };
  } finally {
    stdio.restore();
    exit.mockRestore();
    acceptLog.setLevel(priorLevel, false);
  }
}

describe("handler: the matched on line names the column a common ID reads", () => {
  stdinIsTerminalForEachTest();

  function commonIdTerms(identity: string): LinkageTerms {
    return {
      ...sampleTerms(identity),
      linkageFields: [
        { name: "partner case number", type: "common_id" },
        { name: "last_name", type: "last_name" },
      ],
      linkageKeys: [
        {
          name: "ID and last name",
          elements: [{ field: "partner case number" }, { field: "last_name" }],
        },
      ],
    };
  }

  /** The matched on lines the operator saw before declining. */
  async function matchedOnLines(params: {
    header: string;
    /** Defaults to the fixture's input file. */
    positionals?: Array<string>;
    prepare?: (configFile: string) => void;
  }): Promise<Array<string>> {
    const fixture = offlineAcceptFixture();
    try {
      const cells = params.header.split(",").map((_, index) => `A${index}`);
      fs.writeFileSync(fixture.input, `${params.header}\n${cells.join(",")}\n`);
      params.prepare?.(fixture.configFile);
      const { stderrWrites } = await runOfflineAcceptCapturingStdio({
        encoded: await encodeInvitation({
          ...sampleToken(FUTURE()),
          linkageTerms: commonIdTerms("Inviter Org"),
        }),
        fixture,
        ...(params.positionals !== undefined && {
          positionals: params.positionals,
        }),
        onPrompt: () => false,
      });
      return stderrLines(stderrWrites).filter((line) =>
        line.startsWith("  matched on ("),
      );
    } finally {
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    }
  }

  test("handler: names the one column bound", async () => {
    expect(await matchedOnLines({ header: "last_name,Medicaid ID" })).toEqual([
      '  matched on (enforced): common ID "partner case number" (Medicaid ID), last name',
    ]);
  });

  test("handler: names no column where the file has two of the type", async () => {
    expect(
      await matchedOnLines({ header: "CIN,last_name,Medicaid ID" }),
    ).toEqual([
      '  matched on (enforced): common ID "partner case number", last name',
    ]);
  });

  test("handler: names the column a kept configuration's standardization binds", async () => {
    expect(
      await matchedOnLines({
        header: "Medicaid ID,last_name,plan code",
        prepare: (configFile) =>
          saveConfig(configFile, {
            connection: { channel: "filedrop", path: "/mnt/share" },
            linkageTerms: commonIdTerms("Acceptor Org"),
            standardization: [
              { output: "partner case number", input: "plan code", steps: [] },
            ],
          }),
      }),
    ).toEqual([
      '  matched on (enforced): common ID "partner case number" (plan code), last name',
    ]);
  });

  describe("a kept standardization with no metadata block", () => {
    const CONNECTION = {
      channel: "filedrop" as const,
      path: platformAbsolutePath("/mnt/share"),
    };

    /** Accept over a kept configuration that binds the common ID to
     * `plan code`, and prepare the same input as `alcove exchange` does. */
    async function acceptAndPrepare(params: {
      header: string;
      online?: boolean;
      requestedColumns?: Array<string>;
    }) {
      const fixture = offlineAcceptFixture();
      const { configFile, keyFile, input, dir } = fixture;
      const runMock = vi.mocked(runOnlineBootstrap);
      runMock.mockResolvedValue({
        outcome: "completed",
        configWriteError: undefined,
      });
      try {
        const cells = params.header.split(",").map((_, index) => `A${index}`);
        fs.writeFileSync(input, `${params.header}\n${cells.join(",")}\n`);
        const requested = params.requestedColumns?.map((name) => ({ name }));
        const dataBlocks = {
          linkageTerms: {
            ...commonIdTerms("Agency B"),
            ...(requested !== undefined && { payload: { send: requested } }),
          },
          standardization: [
            { output: "partner case number", input: "plan code", steps: [] },
          ],
        };
        saveConfig(configFile, { connection: CONNECTION, ...dataBlocks });
        const invitation = await encodeInvitation({
          ...sampleToken(FUTURE()),
          linkageTerms: {
            ...commonIdTerms("Inviter Org"),
            ...(requested !== undefined && {
              payload: { receive: requested },
            }),
          },
        });
        const settle = (work: Promise<unknown>): Promise<unknown> =>
          work.then(
            () => undefined,
            (reason: unknown) => reason,
          );
        const exchangeError = await settle(
          prepareDataset(
            dataBlocks,
            "Agency B",
            input,
            undefined,
            CONNECTION,
            undefined,
            undefined,
            true,
          ),
        );
        const acceptError = await settle(
          validateAccept({
            resolved: { mode: "offline", invitation, input },
            options: testOptions({ configFile, keyFile }),
            log: silentLog,
          }),
        );
        if (acceptError !== undefined)
          return { exchangeError, acceptError, matchedOn: [], run: undefined };
        const { stderrWrites } = await runOfflineAcceptCapturingStdio({
          encoded: invitation,
          fixture,
          ...(params.online === true && {
            url: platformFileUrl("/mnt/share").href,
          }),
          onPrompt: () => true,
        });
        return {
          exchangeError,
          acceptError,
          matchedOn: stderrLines(stderrWrites).filter((line) =>
            line.startsWith("  matched on ("),
          ),
          run: runMock.mock.calls[0]?.[0],
        };
      } finally {
        runMock.mockReset();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }

    const PLAN_CODE_LINE =
      '  matched on (enforced): common ID "partner case number" (plan code), last name';

    test("handler: an online acceptance runs on the column it names and displays it", async () => {
      const { matchedOn, run } = await acceptAndPrepare({
        header: "Medicaid ID,last_name,plan code",
        online: true,
      });
      expect(matchedOn).toEqual([PLAN_CODE_LINE]);
      expect(
        run?.prepared.dataset.getField("partner case number")?.get(0),
      ).toEqual(["A2"]);
    });

    test("handler: an offline acceptance refuses an input without the column it names, as alcove exchange does", async () => {
      const { acceptError, exchangeError } = await acceptAndPrepare({
        header: "last_name,Medicaid ID",
      });
      for (const error of [acceptError, exchangeError]) {
        expect(error).toBeInstanceOf(LinkageTermsUnsatisfiableError);
        expect(sanitizeErrorForDisplay(error)).toContain(
          "this CSV has no column plan code, which linkage field " +
            "partner case number (common_id) reads",
        );
      }
    });

    test.each([
      { requested: "no column", requestedColumns: undefined },
      { requested: "that column", requestedColumns: ["plan code"] },
    ])(
      "handler: an input only it can bind is accepted where the invitation requests $requested",
      async ({ requestedColumns }) => {
        const { acceptError, exchangeError, matchedOn } =
          await acceptAndPrepare({
            header: "last_name,plan code",
            ...(requestedColumns !== undefined && { requestedColumns }),
          });
        expect(exchangeError).toBeUndefined();
        expect(acceptError).toBeUndefined();
        expect(matchedOn).toEqual([PLAN_CODE_LINE]);
      },
    );
  });

  test("handler: names no column where no input file is given, whatever a kept configuration declares", async () => {
    const unnamed = [
      '  matched on (enforced): common ID "partner case number", last name',
    ];
    const header = "Medicaid ID,last_name";
    expect(await matchedOnLines({ header, positionals: [] })).toEqual(unnamed);
    expect(
      await matchedOnLines({
        header,
        positionals: [],
        prepare: (configFile) =>
          saveConfig(configFile, {
            connection: { channel: "filedrop", path: "/mnt/share" },
            linkageTerms: commonIdTerms("Acceptor Org"),
            metadata: inferMetadata(["Medicaid ID", "last_name"], []),
          }),
      }),
    ).toEqual(unnamed);
  });
});

/** The line a declined confirmation leaves the operator with. */
const DECLINE_LINE = "invitation declined; no files were written";

describe("handler: an acceptance names the directories its invitation supplies", () => {
  stdinIsTerminalForEachTest();

  // The inviter's pair, both folders on this computer; this party reads where
  // the inviter writes and writes where the inviter reads.
  const share = fs.mkdtempSync(path.join(tmpdir(), "alcove-accept-share-"));
  afterAll(() => fs.rmSync(share, { recursive: true, force: true }));
  const inviterIn = path.join(share, "inviter-in");
  const inviterOut = path.join(share, "inviter-out");
  fs.mkdirSync(inviterIn);
  fs.mkdirSync(inviterOut);
  const splitEndpoint: ConnectionEndpoint = {
    channel: "filedrop",
    inboundPath: inviterIn,
    outboundPath: inviterOut,
  };
  const directoriesHeading =
    "This acceptance runs the exchange in the two directories this " +
    "invitation names, in place of the path in your URL:";
  const inboundLine =
    "  inbound directory, where you read your partner's files: " +
    pathAsDisplayed(inviterOut);
  const outboundLine =
    "  outbound directory, where you write your files: " +
    pathAsDisplayed(inviterIn);
  const ownDirectoriesStep =
    "run again with your URL naming the directory you read from, " +
    "--outbound-path naming the one you write to, and --retain-files.";
  const url = platformFileUrl(share).href;

  test("handler: both directories are shown before the question, which states the run", async () => {
    const fixture = offlineAcceptFixture();
    try {
      const encoded = await encodeInvitation(
        splitEndpointToken(FUTURE(), splitEndpoint),
      );
      let atPrompt: Array<string> | undefined;
      await runOfflineAcceptCapturingStdio({
        encoded,
        fixture,
        url,
        onPrompt: (stderrWrites) => {
          atPrompt = stderrLines([...stderrWrites]);
          return false;
        },
      });
      expect(atPrompt).toBeDefined();
      const heading = atPrompt!.indexOf(directoriesHeading);
      expect(heading).toBeGreaterThanOrEqual(0);
      expect(atPrompt!.slice(heading + 1, heading + 4)).toEqual([
        inboundLine,
        outboundLine,
        "  Confirming runs the exchange in these directories, and your " +
          "configuration keeps them for later exchanges. To use your own " +
          `directories, decline and ${ownDirectoriesStep}`,
      ]);
      expect(heading).toBeLessThan(atPrompt!.indexOf(SURFACE_HEADING));
      // Repeated as the last lines before the question, so the paths are on
      // screen when it is asked.
      expect(atPrompt!.slice(-2)).toEqual([inboundLine, outboundLine]);
      expect(promptConfirmMock).toHaveBeenCalledWith(
        "Accept this invitation and run the exchange now, in the directories " +
          "named above?",
      );
    } finally {
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    }
  });

  test("handler: an offline acceptance names the directories its configuration will record", async () => {
    const fixture = offlineAcceptFixture();
    try {
      const encoded = await encodeInvitation(
        splitEndpointToken(FUTURE(), splitEndpoint),
      );
      let atPrompt: Array<string> | undefined;
      await runOfflineAcceptCapturingStdio({
        encoded,
        fixture,
        onPrompt: (stderrWrites) => {
          atPrompt = stderrLines([...stderrWrites]);
          return false;
        },
      });
      expect(atPrompt).toBeDefined();
      expect(atPrompt).not.toContain(directoriesHeading);
      const heading = atPrompt!.indexOf(
        "The configuration this acceptance writes uses the two directories " +
          "this invitation names:",
      );
      expect(heading).toBeGreaterThanOrEqual(0);
      expect(atPrompt!.slice(heading + 1, heading + 4)).toEqual([
        inboundLine,
        outboundLine,
        "  Confirming records these directories in your configuration, where " +
          "'alcove exchange' reads and writes the exchange files. To use your " +
          "own directories, edit the configuration's connection block before " +
          "running 'alcove exchange'.",
      ]);
      expect(heading).toBeLessThan(atPrompt!.indexOf(SURFACE_HEADING));
      expect(atPrompt!.slice(-2)).toEqual([inboundLine, outboundLine]);
      expect(promptConfirmMock).toHaveBeenCalledWith(
        "Accept this invitation and write configuration?",
      );
    } finally {
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    }
  });

  test("handler: an online acceptance on its own URL's path asks to run the exchange", async () => {
    const fixture = offlineAcceptFixture();
    try {
      const encoded = await encodeInvitation(sampleToken(FUTURE()));
      let atPrompt: Array<string> | undefined;
      await runOfflineAcceptCapturingStdio({
        encoded,
        fixture,
        url,
        onPrompt: (stderrWrites) => {
          atPrompt = stderrLines([...stderrWrites]);
          return false;
        },
      });
      expect(atPrompt).toBeDefined();
      expect(atPrompt).not.toContain(directoriesHeading);
      expect(promptConfirmMock).toHaveBeenCalledWith(
        "Accept this invitation and run the exchange now?",
      );
    } finally {
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    }
  });

  test("handler: under --consent-to-terms the default-level log names both directories before the run", async () => {
    const fixture = offlineAcceptFixture();
    const runStarted = "run started";
    const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
    runOnlineBootstrapMock.mockImplementation(() => {
      process.stderr.write(`${runStarted}\n`);
      return Promise.resolve({
        outcome: "completed",
        configWriteError: undefined,
      });
    });
    try {
      const encoded = await encodeInvitation(
        splitEndpointToken(FUTURE(), splitEndpoint),
      );
      const { stderrWrites } = await runOfflineAcceptCapturingStdio({
        encoded,
        fixture,
        url,
        flags: { "consent-to-terms": true },
      });
      expect(promptConfirmMock).not.toHaveBeenCalled();
      expect(runOnlineBootstrapMock).toHaveBeenCalledTimes(1);
      const lines = stderrLines(stderrWrites);
      const started = lines.indexOf(runStarted);
      expect(started).toBeGreaterThan(0);
      const heading = lines.indexOf(directoriesHeading);
      expect(heading).toBeGreaterThanOrEqual(0);
      expect(lines.slice(heading + 1, heading + 3)).toEqual([
        inboundLine,
        outboundLine,
      ]);
      expect(heading).toBeLessThan(started);
      expect(lines[heading + 3]).toBe(
        "  This run reads and writes the exchange files in these " +
          "directories, and your configuration keeps them for later " +
          "exchanges; --consent-to-terms recorded that consent in advance. " +
          "To use your own directories, edit the configuration's connection " +
          "block before the next 'alcove exchange'.",
      );
    } finally {
      runOnlineBootstrapMock.mockReset();
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    }
  });

  test("handler: an online acceptance under --no-run and --consent-to-terms says to edit the configuration it writes", async () => {
    const fixture = offlineAcceptFixture();
    try {
      const encoded = await encodeInvitation(
        splitEndpointToken(FUTURE(), splitEndpoint),
      );
      const { stderrWrites } = await runOfflineAcceptCapturingStdio({
        encoded,
        fixture,
        url,
        flags: { run: false, "consent-to-terms": true },
      });
      expect(promptConfirmMock).not.toHaveBeenCalled();
      const lines = stderrLines(stderrWrites);
      const heading = lines.indexOf(
        "The configuration this acceptance writes uses the two directories " +
          "this invitation names, in place of the path in your URL:",
      );
      expect(heading).toBeGreaterThanOrEqual(0);
      expect(lines[heading + 3]).toBe(
        "  This acceptance records these directories in your configuration, " +
          "where 'alcove exchange' reads and writes the exchange files; " +
          "--consent-to-terms recorded that consent in advance. To use your " +
          "own directories, edit the configuration's connection block before " +
          "running 'alcove exchange'.",
      );
      expect(fs.existsSync(fixture.keyFile)).toBe(true);
    } finally {
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    }
  });

  test("handler: an online acceptance under --no-run says the pair replaces its URL's path", async () => {
    const fixture = offlineAcceptFixture();
    try {
      const encoded = await encodeInvitation(
        splitEndpointToken(FUTURE(), splitEndpoint),
      );
      let atPrompt: Array<string> | undefined;
      await runOfflineAcceptCapturingStdio({
        encoded,
        fixture,
        url,
        flags: { run: false },
        onPrompt: (stderrWrites) => {
          atPrompt = stderrLines([...stderrWrites]);
          return false;
        },
      });
      expect(atPrompt).toBeDefined();
      const heading = atPrompt!.indexOf(
        "The configuration this acceptance writes uses the two directories " +
          "this invitation names, in place of the path in your URL:",
      );
      expect(heading).toBeGreaterThanOrEqual(0);
      expect(atPrompt![heading + 3]).toBe(
        "  Confirming records these directories in your configuration, where " +
          "'alcove exchange' reads and writes the exchange files. To use your " +
          `own directories, decline and ${ownDirectoriesStep}`,
      );
    } finally {
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    }
  });
});

describe("handler: an online acceptance stops before its terms when the invitation's folders are absent", () => {
  stdinIsTerminalForEachTest();

  const ownFoldersArguments =
    "--outbound-path=<YOUR PATH TO THE FOLDER YOU WRITE TO> --retain-files " +
    "file://<YOUR PATH TO THE FOLDER YOU READ FROM>";

  async function acceptWithFolders(params: {
    missing: "inbound" | "outbound";
    flags?: Record<string, unknown>;
  }): Promise<void> {
    const fixture = offlineAcceptFixture();
    // The inviter's pair; the acceptor reads from the inviter's outbound.
    const inviterIn = path.join(fixture.dir, "inviter-in");
    const inviterOut = path.join(fixture.dir, "inviter-out");
    const absent = params.missing === "inbound" ? inviterOut : inviterIn;
    fs.mkdirSync(params.missing === "inbound" ? inviterIn : inviterOut);
    const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
    const exit = captureProcessExit();
    const stdio = captureStdio();
    try {
      const encoded = await encodeInvitation(
        splitEndpointToken(FUTURE(), {
          channel: "filedrop",
          inboundPath: inviterIn,
          outboundPath: inviterOut,
        }),
      );
      await expect(
        acceptHandler({
          _: [],
          $0: "alcove",
          identity: "Agency B",
          args: [platformFileUrl(fixture.dir).href, encoded, fixture.input],
          "config-file": fixture.configFile,
          "key-file": fixture.keyFile,
          record: false,
          ...params.flags,
        } as unknown as Arguments),
      ).rejects.toThrow("exit:66");
      expect(exit).toHaveBeenCalledWith(66);
      const stderr = stdio.stderrWrites.join("");
      expect(stderr).toContain(
        `"${pathAsDisplayed(inviterOut)}" as the folder you read from and ` +
          `"${pathAsDisplayed(inviterIn)}" as the folder you write to, and on ` +
          `this computer "${pathAsDisplayed(absent)}" does not exist.`,
      );
      expect(stderr).toContain(ownFoldersArguments);
      expect(stderr).not.toContain(SURFACE_HEADING);
      expect(promptConfirmMock).not.toHaveBeenCalled();
      expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
      expect(fs.existsSync(fixture.configFile)).toBe(false);
      expect(fs.existsSync(fixture.keyFile)).toBe(false);
    } finally {
      stdio.restore();
      exit.mockRestore();
      runOnlineBootstrapMock.mockReset();
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    }
  }

  test.each(["inbound", "outbound"] as const)(
    "handler: a missing %s folder stops an interactive acceptance with exit 66",
    async (missing) => {
      await acceptWithFolders({ missing });
    },
  );

  test.each(["inbound", "outbound"] as const)(
    "handler: a missing %s folder stops an acceptance under --consent-to-terms with exit 66",
    async (missing) => {
      await acceptWithFolders({
        missing,
        flags: { "consent-to-terms": true },
      });
    },
  );

  test("handler: a missing folder under --no-run is a warning, and the acceptance goes on to its terms", async () => {
    const fixture = offlineAcceptFixture();
    const inviterIn = path.join(fixture.dir, "inviter-in");
    const inviterOut = path.join(fixture.dir, "inviter-out");
    fs.mkdirSync(inviterIn);
    try {
      const encoded = await encodeInvitation(
        splitEndpointToken(FUTURE(), {
          channel: "filedrop",
          inboundPath: inviterIn,
          outboundPath: inviterOut,
        }),
      );
      const { stderrWrites } = await runOfflineAcceptCapturingStdio({
        encoded,
        fixture,
        url: platformFileUrl(fixture.dir).href,
        flags: { run: false },
        onPrompt: () => false,
      });
      expect(promptConfirmMock).toHaveBeenCalledTimes(1);
      const stderr = stderrWrites.join("");
      const warning = stderr.indexOf(
        `on this computer "${pathAsDisplayed(inviterOut)}" does not exist. ` +
          "Before running 'alcove exchange', mount the shared folder at " +
          "that path, or edit the configuration's connection block to name " +
          "your own folders.",
      );
      expect(stderr).not.toContain("Run again");
      expect(warning).toBeGreaterThanOrEqual(0);
      expect(warning).toBeLessThan(stderr.indexOf(SURFACE_HEADING));
      expect(stderr).toContain(DECLINE_LINE);
    } finally {
      promptConfirmMock.mockReset();
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    }
  });

  test("handler: a folder check that never settles does not hold the acceptance past its deadline", async () => {
    const fixture = offlineAcceptFixture();
    const inviterIn = path.join(fixture.dir, "inviter-in");
    const inviterOut = path.join(fixture.dir, "inviter-out");
    const stalled = [inviterIn, inviterOut];
    const realAccess = fs.promises.access.bind(fs.promises);
    const access = vi
      .spyOn(fs.promises, "access")
      .mockImplementation((target, mode) =>
        stalled.includes(String(target))
          ? new Promise<void>(() => undefined)
          : realAccess(target, mode),
      );
    try {
      const encoded = await encodeInvitation(
        splitEndpointToken(FUTURE(), {
          channel: "filedrop",
          inboundPath: inviterIn,
          outboundPath: inviterOut,
        }),
      );
      const { stderrWrites } = await runOfflineAcceptCapturingStdio({
        encoded,
        fixture,
        url: platformFileUrl(fixture.dir).href,
        flags: { "connection-timeout": "1s" },
        onPrompt: () => false,
      });
      const checked = access.mock.calls.map(([target]) => String(target));
      for (const folder of stalled) expect(checked).toContain(folder);
      expect(promptConfirmMock).toHaveBeenCalledTimes(1);
      expect(stderrWrites.join("")).toContain(DECLINE_LINE);
    } finally {
      access.mockRestore();
      promptConfirmMock.mockReset();
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    }
  });

  // The root folder holds both network paths on POSIX, so the pair is taken
  // and reaches the folder check; on Windows they name another host.
  test.skipIf(process.platform === "win32")(
    "handler: a pair written as network paths is not opened before the terms",
    async () => {
      const fixture = offlineAcceptFixture();
      const inviterIn = "//partner.example/share/inviter-in";
      const inviterOut = "\\\\partner.example\\share\\inviter-out";
      const networkPaths = [inviterIn, inviterOut];
      const access = vi.spyOn(fs.promises, "access");
      const stat = vi.spyOn(fs.promises, "stat");
      try {
        const encoded = await encodeInvitation(
          splitEndpointToken(FUTURE(), {
            channel: "filedrop",
            inboundPath: inviterIn,
            outboundPath: inviterOut,
          }),
        );
        const { stderrWrites } = await runOfflineAcceptCapturingStdio({
          encoded,
          fixture,
          url: platformFileUrl("/").href,
          onPrompt: () => false,
        });
        expect(promptConfirmMock).toHaveBeenCalledTimes(1);
        expect(stderrWrites.join("")).toContain(DECLINE_LINE);
        const opened = [...access.mock.calls, ...stat.mock.calls].map(
          ([target]) => String(target),
        );
        for (const networkPath of networkPaths)
          expect(opened).not.toContain(networkPath);
      } finally {
        access.mockRestore();
        stat.mockRestore();
        promptConfirmMock.mockReset();
        fs.rmSync(fixture.dir, { recursive: true, force: true });
      }
    },
  );
});

describe("handler: the consent surface reaches wherever the prompt asks", () => {
  stdinIsTerminalForEachTest();

  test("handler: nothing reaches the operator between the terms and the question", async () => {
    // The repeated decision block is the last thing printed, so the y/N is answered
    // against those facts rather than the tail of the key list. A line added between
    // displayInvitation and the prompt would push the block off a short terminal
    // with nothing turning red -- so the property is a check rather than a comment.
    //
    // It reads what the OPERATOR saw, not what one route emitted: on every routing
    // that asks, the surface reaches them through the prompt's own stream on
    // stderr, and under --log-file the log's copy lands in the file rather than
    // beside it. A check watching only the logger would pass while a direct
    // prompt-stream write scrolled the block away. Both routings are driven here,
    // and in each the transcript is snapshotted at the instant the prompt is called.
    const fixture = offlineAcceptFixture();
    const logFile = path.join(fixture.dir, "accept.log");
    try {
      const encoded = await encodeInvitation(sampleToken(FUTURE()));
      const surface = await expectedConsentSurface(encoded);
      // The repeated block with its heading: everything from the heading to the end
      // of the display. Taken from the renderer rather than restated, so the check
      // measures the block's whole length and not a line or two chosen for it.
      const repeated = surface.slice(surface.indexOf(REPEAT_HEADING));
      expect(repeated.length).toBeGreaterThan(1);
      for (const flags of [{}, { "log-file": logFile }]) {
        let atPrompt: Array<string> | undefined;
        await runOfflineAcceptCapturingStdio({
          encoded,
          fixture,
          flags,
          onPrompt: (stderrWrites) => {
            atPrompt = stderrLines([...stderrWrites]);
            return false;
          },
        });
        expect(promptConfirmMock).toHaveBeenCalledTimes(1);
        expect(atPrompt).toBeDefined();
        // The last thing on the operator's terminal when the question arrives is the
        // repeated block, entire and in order. Anything written in that window --
        // by either route -- lands after it and fails this.
        expect(atPrompt!.slice(-repeated.length)).toEqual(repeated);
        promptConfirmMock.mockReset();
      }
    } finally {
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    }
  });

  test("the rendered server has the display brand, not a bare string", () => {
    // Both sinks that name the server interpolate the value into a first-party
    // line, so neither demands a `Displayable` and nothing but this annotation
    // holds the brand on the return type. It is the check, not documentation:
    // widening that type back to `string` fails `tsc -p apps/cli/tsconfig.test.json`,
    // which is a CI check because that config includes the test tree.
    const named: Displayable = renderDialedBroker({
      host: "peer.example.org",
      port: 443,
    });
    // And the brand adds no bytes: the line is what the plain template produced.
    expect(named).toBe("peer.example.org:443");
  });

  test("handler: the one-command path names the coordination server it will dial before it asks", async () => {
    // On this path the confirmation is the last checkpoint before data moves, and
    // the locator is one the operator never typed: the surface states that this
    // acceptance runs the exchange and names the server it resolves to dial, and
    // the question has that server too, since the terms between the two run
    // past a screen.
    const fixture = offlineAcceptFixture();
    const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
    runOnlineBootstrapMock.mockResolvedValue({
      outcome: "completed",
      configWriteError: undefined,
    });
    try {
      const encoded = await encodeInvitation(
        sampleToken(FUTURE(), WEBRTC_ENDPOINT),
      );
      let atPrompt: Array<string> | undefined;
      await runOfflineAcceptCapturingStdio({
        encoded,
        fixture,
        onPrompt: (stderrWrites) => {
          atPrompt = stderrLines([...stderrWrites]);
          return false;
        },
      });
      expect(atPrompt).toBeDefined();
      const beforeThePrompt = atPrompt!.join("\n");
      // The endpoint has no port, so the line resolves the default the dial
      // would use rather than leaving it to be inferred from a scheme it does not
      // print.
      expect(beforeThePrompt).toContain(
        "This acceptance runs the exchange itself, through the coordination " +
          "server this invitation names: peer.example.org:443",
      );
      expect(beforeThePrompt).toContain(
        "Confirming connects to that server immediately and runs the exchange " +
          "from your input file, transmitting your linkage data on the terms " +
          "below",
      );
      expect(promptConfirmMock).toHaveBeenCalledWith(
        "Accept this invitation and run the exchange now, through " +
          "peer.example.org:443?",
      );
      // The gate still holds what it always did: declining dials nothing and
      // writes nothing.
      expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
      expect(fs.existsSync(fixture.configFile)).toBe(false);
      expect(fs.existsSync(fixture.keyFile)).toBe(false);
    } finally {
      runOnlineBootstrapMock.mockReset();
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    }
  });

  test("handler: the server named on both surfaces keeps its port at any host length", async () => {
    // The port is the reason this line has more than the plain authority, and
    // a host is partner-supplied at up to the length the whole display budget
    // allows -- so escaping a joined "host:port" would cut away exactly the value
    // the line exists to add. Driven at the longest host an invitation can hold,
    // on both surfaces that name the server: the endpoint schema's maximum is
    // inclusive, and it is exactly the per-value display cap, so an admissible
    // host of that length is the equality case of the escape's own comparison.
    // One character short of it leaves that case undriven.
    const fixture = offlineAcceptFixture();
    const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
    runOnlineBootstrapMock.mockResolvedValue({
      outcome: "completed",
      configWriteError: undefined,
    });
    const host = `${"h".repeat(MAX_ENDPOINT_HOST_LENGTH - 4)}.org`;
    expect(host).toHaveLength(MAX_ENDPOINT_HOST_LENGTH);
    try {
      const encoded = await encodeInvitation(
        sampleToken(FUTURE(), { ...WEBRTC_ENDPOINT, host }),
      );
      let atPrompt: Array<string> | undefined;
      await runOfflineAcceptCapturingStdio({
        encoded,
        fixture,
        onPrompt: (stderrWrites) => {
          atPrompt = stderrLines([...stderrWrites]);
          return false;
        },
      });
      expect(atPrompt).toBeDefined();
      const beforeThePrompt = atPrompt!.join("\n");
      expect(beforeThePrompt).toContain(
        `server this invitation names: ${host}:443`,
      );
      expect(beforeThePrompt).not.toContain(DISPLAY_TRUNCATION_MARKER);
      expect(promptConfirmMock).toHaveBeenCalledWith(
        `Accept this invitation and run the exchange now, through ${host}:443?`,
      );
    } finally {
      runOnlineBootstrapMock.mockReset();
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    }
  });

  test("handler: the unattended one-command path states the run it is about to make", async () => {
    // Nothing asks under --consent-to-terms, so the statement is made in the tense
    // of a consent already recorded: the run and the server it reaches are still
    // named, in the unattended run's own record, and the wording that invites an
    // answer never reaches a run that takes none.
    const fixture = offlineAcceptFixture();
    const logFile = path.join(fixture.dir, "accept.log");
    const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
    runOnlineBootstrapMock.mockResolvedValue({
      outcome: "completed",
      configWriteError: undefined,
    });
    try {
      const encoded = await encodeInvitation(
        sampleToken(FUTURE(), WEBRTC_ENDPOINT),
      );
      await runOfflineAcceptCapturingStdio({
        encoded,
        fixture,
        flags: { "consent-to-terms": true, "log-file": logFile },
      });
      expect(promptConfirmMock).not.toHaveBeenCalled();
      expect(runOnlineBootstrapMock).toHaveBeenCalledTimes(1);
      const logged = fs.readFileSync(logFile, "utf8");
      expect(logged).toContain(
        "This acceptance runs the exchange itself, through the coordination " +
          "server this invitation names: peer.example.org:443",
      );
      expect(logged).toContain(
        "--consent-to-terms recorded that consent in advance",
      );
      expect(logged).not.toContain("Confirming connects to that server");
    } finally {
      runOnlineBootstrapMock.mockReset();
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    }
  });

  test("handler: an acceptance that runs no exchange names no server and states no run", async () => {
    // The two shapes that keep the two-command form -- no input file to exchange,
    // and an invitation naming no webrtc coordination server -- dial nothing, so
    // neither surface has a locator or the run statement, and each asks the
    // question about writing files that it always asked.
    const fixture = offlineAcceptFixture();
    try {
      for (const { encoded, positionals } of [
        {
          encoded: await encodeInvitation(
            sampleToken(FUTURE(), WEBRTC_ENDPOINT),
          ),
          positionals: [] as Array<string>,
        },
        {
          encoded: await encodeInvitation(sampleToken(FUTURE())),
          positionals: undefined,
        },
      ]) {
        let atPrompt: Array<string> | undefined;
        await runOfflineAcceptCapturingStdio({
          encoded,
          fixture,
          positionals,
          onPrompt: (stderrWrites) => {
            atPrompt = stderrLines([...stderrWrites]);
            return false;
          },
        });
        expect(atPrompt).toBeDefined();
        const beforeThePrompt = atPrompt!.join("\n");
        expect(beforeThePrompt).not.toContain("peer.example.org");
        expect(beforeThePrompt).not.toContain("runs the exchange itself");
        expect(promptConfirmMock).toHaveBeenCalledWith(
          "Accept this invitation and write configuration?",
        );
        promptConfirmMock.mockReset();
      }
    } finally {
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    }
  });

  test("handler: --log-file records the terms and still shows them where the prompt asks", async () => {
    // The file sink replaces stderr outright, so the log's copy of the terms lands
    // nowhere near the terminal the question is asked on. Both destinations receive
    // them: the file for the operator's record, the terminal for the decision.
    const fixture = offlineAcceptFixture();
    const logFile = path.join(fixture.dir, "accept.log");
    promptConfirmMock.mockResolvedValue("no");
    try {
      const encoded = await encodeInvitation(sampleToken(FUTURE()));
      const expected = await expectedConsentSurface(encoded);
      const { stderrWrites, stdoutWrites } =
        await runOfflineAcceptCapturingStdio({
          encoded,
          fixture,
          flags: { "log-file": logFile },
        });
      expect(promptConfirmMock).toHaveBeenCalledTimes(1);
      // The terminal the question is asked on received the whole surface, in order,
      // and plain: the prefix belongs to the log's record of it, not to text sitting
      // beside a prompt.
      expect(surfaceOnStderr(stderrWrites)).toEqual(expected);
      expect(stderrWrites.join("")).not.toContain("[INFO]");
      // stdout stays reserved for result data, the reason the prompt is on stderr.
      expect(stdoutWrites.join("")).toBe("");
      // The operator's chosen routing is untouched: the file still holds every line.
      const logged = fs.readFileSync(logFile, "utf8");
      for (const line of expected)
        expect(logged).toContain(`[INFO] [accept] ${line}\n`);
    } finally {
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    }
  });

  test.each(["warn", "error", "silent"])(
    "handler: --log-level %s still shows the terms where the prompt asks",
    async (level) => {
      // Each level that drops info drops the surface from the log; the prompt asks
      // either way, so the surface reaches the prompt's own sink either way.
      const fixture = offlineAcceptFixture();
      promptConfirmMock.mockResolvedValue("no");
      try {
        const encoded = await encodeInvitation(sampleToken(FUTURE()));
        const expected = await expectedConsentSurface(encoded);
        const { stderrWrites, stdoutWrites } =
          await runOfflineAcceptCapturingStdio({
            encoded,
            fixture,
            flags: { "log-level": level },
          });
        expect(promptConfirmMock).toHaveBeenCalledTimes(1);
        expect(surfaceOnStderr(stderrWrites)).toEqual(expected);
        // The level still governs the log itself: no info line was emitted.
        expect(stderrWrites.join("")).not.toContain("[INFO]");
        expect(stdoutWrites.join("")).toBe("");
      } finally {
        fs.rmSync(fixture.dir, { recursive: true, force: true });
      }
    },
  );

  test("handler: the terms and the decline read identically at every level", async () => {
    // What the operator reads to answer the question cannot depend on a diagnostic
    // setting, so the comparison is of BYTES rather than of lines with the prefix
    // taken off: the run from the heading to the decline is one string, the same
    // under the default level, a level that drops it from the log, and one that
    // turns the log up -- which holds only while no copy of it has the log's
    // own prefix at any of them.
    const fixture = offlineAcceptFixture();
    promptConfirmMock.mockResolvedValue("no");
    try {
      const encoded = await encodeInvitation(sampleToken(FUTURE()));
      const expected = await expectedConsentSurface(encoded);
      const shown: Array<string> = [];
      for (const flags of [
        {},
        { "log-level": "silent" },
        { "log-level": "debug" },
      ]) {
        const { stderrWrites, stdoutWrites } =
          await runOfflineAcceptCapturingStdio({ encoded, fixture, flags });
        expect(promptConfirmMock).toHaveBeenCalledTimes(1);
        promptConfirmMock.mockClear();
        expect(stdoutWrites.join("")).toBe("");
        const stderr = stderrWrites.join("");
        const start = stderr.indexOf(SURFACE_HEADING);
        expect(start).toBeGreaterThanOrEqual(0);
        shown.push(stderr.slice(start));
      }
      for (const level of shown)
        expect(level).toBe(`${expected.join("\n")}\n${DECLINE_LINE}\n`);
      // The level that drops every log line is the one the outcome has to survive:
      // there it is all that tells this run from an acceptance, which writes files
      // and runs rather than saying anything here.
      expect(shown[1]).toContain(`\n${DECLINE_LINE}\n`);
    } finally {
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    }
  });

  test("handler: the default prompting path prints each line of the terms exactly once", async () => {
    // The prompt's copy and the log's own would land on the same terminal here, so
    // writing both would print the whole multi-screen outline twice. Every line
    // appears exactly as many times as the renderer emitted it -- twice for the
    // decision facts it repeats, once for everything else.
    const fixture = offlineAcceptFixture();
    promptConfirmMock.mockResolvedValue("no");
    try {
      const encoded = await encodeInvitation(sampleToken(FUTURE()));
      const expected = await expectedConsentSurface(encoded);
      const { stderrWrites, stdoutWrites } =
        await runOfflineAcceptCapturingStdio({
          encoded,
          fixture,
        });
      expect(stdoutWrites.join("")).toBe("");
      const lines = stderrLines(stderrWrites);
      for (const line of new Set(expected))
        expect(lines.filter((seen) => seen === line)).toHaveLength(
          expected.filter((rendered) => rendered === line).length,
        );
      expect(surfaceOnStderr(stderrWrites)).toEqual(expected);
      // The one copy is the prompt's, so the surface reaches the operator plain:
      // the prefix belongs to a diagnostic record, not to the terms a question is
      // asked about.
      expect(stderrWrites.join("")).not.toContain("[INFO]");
    } finally {
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    }
  });
});

// --- handler: the prompt's copy has the redaction on its own -------------
// Nothing between summarizeInvitation's composition and the operator's terminal
// redacts key material on this routing: the prompt's own stream runs no pass, and
// with no --log-file the log sink -- where the library's prefixer would have
// been a second chance -- is never called. These drive hostile terms through
// the whole prompting path and hold the transcript to what that composition
// boundary owes.

/**
 * Private-key armor in the two forms the redaction rule distinguishes: a whole
 * block, and a BEGIN marker with no END, whose fail-closed rule takes everything
 * composed behind it. Each is one line, so either can stand as a declared name or
 * a CSV heading.
 */
const ARMOR_WHOLE =
  "-----BEGIN RSA PRIVATE KEY-----MIIEowIBAAKCAQEA-----END RSA PRIVATE KEY-----";
const ARMOR_DANGLING =
  "-----BEGIN OPENSSH PRIVATE KEY-----b3BlbnNzaC1rZXktdjEA";

/** The key bodies themselves: the bytes a leak puts on the operator's terminal. */
const ARMOR_BODIES = ["MIIEowIBAAKCAQEA", "b3BlbnNzaC1rZXktdjEA"];

// One planting per partner-declared value the consent surface renders, each
// holding a distinctive prefix so the assertion that it arrived reads the value
// rather than the label beside it.
const ARMORED_IDENTITY = `Inviter Org ${ARMOR_WHOLE}`;
const ARMORED_REFERENCE = `MOU-2026-0042 ${ARMOR_WHOLE}`;
const ARMORED_PURPOSE = `Program evaluation ${ARMOR_DANGLING}`;
const ARMORED_SEND_COLUMN = `sent_column ${ARMOR_WHOLE}`;
const ARMORED_KEY_NAME = `SSN + LN + DOB ${ARMOR_WHOLE}`;
const ARMORED_FIELD_NAME = `first_name ${ARMOR_DANGLING}`;
/** The column this party's own file discloses, and the one the partner requests. */
const ARMORED_COLUMN = `diagnosis ${ARMOR_DANGLING}`;

/**
 * The plantings the surface renders as text. Each must reach the transcript in
 * exactly its redacted form, so the check below is reading a fixture that arrived
 * rather than a surface that dropped it. Two values are not among them.
 * {@link ARMORED_FIELD_NAME}: a declared linkage field is rendered by the label
 * of its semantic type rather than by the name the partner gave it.
 * {@link ARMORED_IDENTITY}: the party identity refuses key material at the
 * decode, so no surface ever renders one (the case below pins that refusal).
 */
const ARMORED_RENDERED = [
  ARMORED_REFERENCE,
  ARMORED_PURPOSE,
  ARMORED_SEND_COLUMN,
  ARMORED_KEY_NAME,
  ARMORED_COLUMN,
];

/**
 * An invitation holding key material in the partner-declared values the
 * consent surface renders that this fixture plants (the transform names and
 * parameters are left plain): the payload names declared in each direction, a
 * linkage key's name, a linkage field's name (with the keys citing it), and
 * the legal agreement's reference and purpose. The
 * inviting party's identity is left plain because the decode refuses one holding
 * key material. The declared `receive` names the column {@link armoredFixture}
 * discloses, so the acceptance renders it in this party's own outbound set too.
 */
function armoredToken(): InvitationToken {
  const base = sampleToken(FUTURE());
  const terms = base.linkageTerms;
  const renamed = (field: string) =>
    field === "first_name" ? ARMORED_FIELD_NAME : field;
  return {
    ...base,
    linkageTerms: {
      ...terms,
      legalAgreement: {
        reference: ARMORED_REFERENCE,
        purpose: ARMORED_PURPOSE,
        expirationDate: "2099-12-31",
      },
      linkageFields: terms.linkageFields.map((field) => ({
        ...field,
        name: renamed(field.name),
      })),
      linkageKeys: terms.linkageKeys.map((key, index) => ({
        ...key,
        ...(index === 0 ? { name: ARMORED_KEY_NAME } : {}),
        elements: key.elements.map((element) => ({
          ...element,
          field: renamed(element.field),
        })),
        ...(key.swap !== undefined
          ? {
              swap: [renamed(key.swap[0]), renamed(key.swap[1])] as [
                string,
                string,
              ],
            }
          : {}),
      })),
      payload: {
        send: [{ name: ARMORED_SEND_COLUMN }],
        receive: [{ name: ARMORED_COLUMN }],
      },
    },
  };
}

/** The offline fixture whose input file discloses {@link ARMORED_COLUMN}. */
function armoredFixture(): ReturnType<typeof offlineAcceptFixture> {
  const fixture = offlineAcceptFixture();
  fs.writeFileSync(
    fixture.input,
    `first_name,last_name,dob,ssn,${ARMORED_COLUMN}\n` +
      "Alice,Smith,1990-01-02,223456789,A\n",
  );
  return fixture;
}

describe("handler: the prompt's copy has the redaction on its own", () => {
  stdinIsTerminalForEachTest();

  test("handler: hostile terms leave the sink-level pass nothing to do", async () => {
    // The invariant the prompting path rests on: every partner-declared value
    // is redacted where it is composed, so the pass the log sink would have applied
    // -- the library's prefixer, over the whole composed line -- changes
    // nothing on the operator's transcript. A field composed with a plain
    // escape instead fails here rather than putting key material on a terminal.
    const fixture = armoredFixture();
    promptConfirmMock.mockResolvedValue("no");
    try {
      // Given as an @path, so the run logs no command-line credential notice.
      const invitationFile = path.join(fixture.dir, "invitation.txt");
      fs.writeFileSync(invitationFile, await encodeInvitation(armoredToken()));
      const { stderrWrites, stdoutWrites } =
        await runOfflineAcceptCapturingStdio({
          encoded: `@${invitationFile}`,
          fixture,
        });
      expect(stdoutWrites.join("")).toBe("");
      const transcript = stderrWrites.join("");
      expect(transcript).toContain(SURFACE_HEADING);
      // No line has the log's prefix, so no sink-level pass ran over any of
      // this: a routing that sent the surface through the log as well would fail
      // here rather than leave the prefixer masking a composition site that
      // stopped redacting.
      expect(transcript).not.toMatch(/^\[[^\]]*\] \[[A-Z]+\] \[/m);
      for (const line of transcript.split("\n"))
        expect(redactPrivateKeyMaterial(line)).toBe(line);
      for (const body of ARMOR_BODIES) expect(transcript).not.toContain(body);
      expect(transcript).not.toContain("PRIVATE KEY");
      for (const planted of ARMORED_RENDERED)
        expect(transcript).toContain(redactPrivateKeyMaterial(planted));
    } finally {
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    }
  });

  test("handler: an armored allowed-character class is refused at the decode", async () => {
    // The one rendered partner value the fixture above cannot plant: an
    // allowed-character class is validated as a regex character class, and armor's
    // run of dashes does not compile as one. So the surface never sees such a class
    // -- the refusal is the check, and it too reaches the operator redacted.
    const base = sampleToken(FUTURE());
    const crafted = await encodeRawInvitation({
      ...base,
      linkageTerms: {
        ...base.linkageTerms,
        linkageFields: base.linkageTerms.linkageFields.map((field) =>
          field.type === "first_name"
            ? {
                ...field,
                constraints: {
                  ...field.constraints,
                  allowedCharacters: `A-Z ${ARMOR_DANGLING}`,
                },
              }
            : field,
        ),
      },
    });
    const err = await decodeAndValidateInvitation(crafted).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(UsageError);
    const message = (err as Error).message;
    expect(message).toContain("allowedCharacters");
    expect(redactPrivateKeyMaterial(message)).toBe(message);
  });

  test("handler: an armored inviting-party identity is refused at the decode", async () => {
    // The other rendered partner value the fixture above cannot plant. The
    // surface would have shown the redaction marker where the partner names
    // itself, which a reader cannot tell from a marker Alcove placed, so the
    // decode refuses the invitation and the refusal reaches the operator
    // redacted.
    const base = sampleToken(FUTURE());
    const crafted = await encodeRawInvitation({
      ...base,
      linkageTerms: { ...base.linkageTerms, identity: ARMORED_IDENTITY },
    });
    const err = await decodeAndValidateInvitation(crafted).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(UsageError);
    const message = (err as Error).message;
    expect(message).toContain("identity");
    expect(redactPrivateKeyMaterial(message)).toBe(message);
    for (const body of ARMOR_BODIES) expect(message).not.toContain(body);
  });

  test("handler: --consent-to-terms leaves the terms in the --log-file, not on the terminal", async () => {
    // Nothing asks on the unattended path, so nothing is mirrored: the surface is
    // ordinary diagnostic output following the routing the operator chose.
    const fixture = offlineAcceptFixture();
    const logFile = path.join(fixture.dir, "accept.log");
    try {
      const encoded = await encodeInvitation(sampleToken(FUTURE()));
      // Rendered for the unattended path, which is the one the handler takes here:
      // no prompt follows, so the repeated decision block sits under a heading that
      // repeats rather than asks.
      const expected = await expectedConsentSurface(encoded, false);
      const { stderrWrites, stdoutWrites } =
        await runOfflineAcceptCapturingStdio({
          encoded,
          fixture,
          flags: { "consent-to-terms": true, "log-file": logFile },
        });
      expect(promptConfirmMock).not.toHaveBeenCalled();
      expect(surfaceOnStderr(stderrWrites)).toEqual([]);
      expect(stdoutWrites.join("")).toBe("");
      const logged = fs.readFileSync(logFile, "utf8");
      for (const line of expected)
        expect(logged).toContain(`[INFO] [accept] ${line}\n`);
      // The framing the prompting path uses never reaches an unattended run, where
      // there is nothing to accept and nothing to answer.
      expect(logged).not.toContain(REPEAT_HEADING);
      expect(logged).toContain(
        `[INFO] [accept] ${REPEAT_HEADING_UNATTENDED}\n`,
      );
    } finally {
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    }
  });

  test("handler: --consent-to-terms keeps --log-level silent silencing the terms", async () => {
    // The other half of the unattended path: a level that drops the surface still
    // drops it, on the terminal as well as in the log.
    const fixture = offlineAcceptFixture();
    try {
      const encoded = await encodeInvitation(sampleToken(FUTURE()));
      const { stderrWrites, stdoutWrites } =
        await runOfflineAcceptCapturingStdio({
          encoded,
          fixture,
          flags: { "consent-to-terms": true, "log-level": "silent" },
        });
      expect(promptConfirmMock).not.toHaveBeenCalled();
      expect(stderrWrites.join("")).toBe("");
      expect(stdoutWrites.join("")).toBe("");
      expect(fs.existsSync(fixture.configFile)).toBe(true);
    } finally {
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    }
  });

  test("handler: hostile terms stay printable ASCII on the prompt's own sink", async () => {
    // The mirror is a second route from partner-controlled text to the operator's
    // terminal, so the escaping claim the renderer's tests make through the log sink
    // is measured on this route too. --log-level silent leaves the mirrored copy as
    // the only thing on stderr, so every line asserted here came through it.
    const fixture = offlineAcceptFixture();
    promptConfirmMock.mockResolvedValue("no");
    try {
      // Unlike the render-boundary walk, this route goes through the token's own
      // validation, so the hostile code points ride the one field a decoded token
      // can still hold them in: a transform param value, a data value the schema
      // length-bounds and holds to no character rule. Everything else is out --
      // every name is held to NAME_SHAPE_PATTERN, and the identity, the purpose
      // and a payload description refuse the control characters and the bidi
      // override alike.
      const encoded = await encodeInvitation({
        ...sampleToken(FUTURE()),
        linkageTerms: {
          ...sampleTerms("InviterOrg"),
          linkageKeys: [
            {
              name: "ssn",
              elements: [
                {
                  field: "ssn",
                  transform: [
                    {
                      function: "replace_regex",
                      params: {
                        pattern: "-",
                        replacement: `${BEL}${ESC}[31m${RLO}`,
                      },
                    },
                  ],
                },
              ],
            },
          ],
        },
      });
      const { stderrWrites, stdoutWrites } =
        await runOfflineAcceptCapturingStdio({
          encoded,
          fixture,
          flags: { "log-level": "silent" },
        });
      expect(stdoutWrites.join("")).toBe("");
      const lines = stderrLines(stderrWrites);
      // Non-vacuous: the terms reached the terminal, and each hostile code point
      // arrived in its escaped form rather than never arriving at all.
      expect(lines.length).toBeGreaterThan(20);
      for (const hostile of [ESC, RLO, BEL])
        expect(
          lines.filter((line) => line.includes(sanitizeForDisplay(hostile)))
            .length,
        ).toBeGreaterThan(0);
      expect(lines.filter((line) => !PRINTABLE_ASCII.test(line))).toEqual([]);
    } finally {
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    }
  });
});

// --- handler: online accept-reuse forwards the acceptance record ----------------

describe("handler: online accept-reuse forwards the acceptance record", () => {
  test("handler: online accept-reuse forwards the declaration the kept config must be refreshed to", async () => {
    // A re-accept over a config that reconciles for reuse still passes this
    // acceptance's declared deduplicate to the persistence layer, which refreshes
    // the kept config's record in place -- the reuse branch must not be a no-op,
    // or the next recurring exchange would hold the partner to the previous
    // acceptance's value.
    const { dir, input, configFile, keyFile } = offlineAcceptFixture();
    const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
    runOnlineBootstrapMock.mockResolvedValue({
      outcome: "completed",
      configWriteError: undefined,
    });
    const exit = captureProcessExit();
    try {
      // A config whose linkage terms and connection agree with the invitation and the
      // URL below, so reconciliation keeps it.
      writeExistingConfig(configFile, {
        connection: {
          channel: "filedrop",
          path: platformAbsolutePath("/mnt/share"),
        },
      });
      for (const declared of [true, false]) {
        runOnlineBootstrapMock.mockClear();
        const base = sampleToken(FUTURE());
        const encoded = await encodeInvitation({
          ...base,
          linkageTerms: { ...base.linkageTerms, deduplicate: declared },
        });
        await acceptHandler({
          _: [],
          $0: "alcove",
          identity: "Agency B",
          args: [platformFileUrl("/mnt/share").href, encoded, input],
          "consent-to-terms": true,
          "config-file": configFile,
          "key-file": keyFile,
          "log-level": "silent",
          record: false,
        } as unknown as Arguments);
        expect(exit).not.toHaveBeenCalled();
        expect(runOnlineBootstrapMock).toHaveBeenCalledTimes(1);
        const passed = runOnlineBootstrapMock.mock.calls[0][0];
        expect(passed.reuseExistingConfig).toBe(true);
        expect(passed.expectedPartnerDeduplicate).toBe(declared);
      }
    } finally {
      exit.mockRestore();
      runOnlineBootstrapMock.mockReset();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// --- handler: a partner that waited longer than the peer timeout ---------------

describe("handler: an online acceptance and the youngest partner file whatever its age", () => {
  test.each<[string, boolean, FileSyncOptions, Record<string, unknown>]>([
    ["with no configuration meets it", true, {}, { "retain-files": true }],
    [
      "with --ignore-files-older-than applies the age",
      false,
      {},
      { "retain-files": true, "ignore-files-older-than": "2h" },
    ],
    ["over a kept configuration meets it", true, { retainFiles: true }, {}],
    [
      "over a kept configuration given --retain-files meets it",
      true,
      { retainFiles: true },
      { "retain-files": true },
    ],
    [
      "over a kept configuration that sets the age applies it",
      false,
      { retainFiles: true, ignoreFilesOlderThanMs: 7_200_000 },
      {},
    ],
  ])("an acceptance %s", async (_name, meets, kept, flags) => {
    const { dir, input, configFile, keyFile } = offlineAcceptFixture();
    const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
    runOnlineBootstrapMock.mockResolvedValue({
      outcome: "completed",
      configWriteError: undefined,
    });
    const exit = captureProcessExit();
    try {
      if (kept.retainFiles === true)
        writeExistingConfig(configFile, {
          connection: {
            channel: "filedrop",
            path: platformAbsolutePath("/mnt/share"),
            options: {
              ...kept,
              locklessRendezvous: true,
              timestampInFilename: true,
            },
          },
        });
      await acceptHandler({
        _: [],
        $0: "alcove",
        identity: "Agency B",
        args: [
          platformFileUrl("/mnt/share").href,
          await encodeInvitation(sampleToken(FUTURE())),
          input,
        ],
        "consent-to-terms": true,
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "silent",
        record: false,
        ...flags,
      } as unknown as Arguments);
      expect(exit).not.toHaveBeenCalled();
      const passed = runOnlineBootstrapMock.mock.calls[0][0];
      expect(passed.reuseExistingConfig).toBe(kept.retainFiles === true);
      expect(passed.meetYoungestPartnerHello).toBe(meets);
      expect(passed.settingOptions?.has("--retain-files")).toBe(
        "retain-files" in flags,
      );
    } finally {
      exit.mockRestore();
      runOnlineBootstrapMock.mockReset();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// --- handler: offline accept-reuse ---------------------------------------------

/**
 * Run the offline accept handler over a pre-existing config, with
 * --consent-to-terms so the confirmation prompt is skipped (its own tests cover
 * the prompt gate). Returns the config file's raw text so the caller can assert
 * the on-disk refresh.
 */
async function runOfflineAcceptReuse(params: {
  configFile: string;
  input?: string;
  token?: InvitationToken;
}): Promise<string> {
  const exit = captureProcessExit();
  try {
    const encoded = await encodeInvitation(
      params.token ?? sampleToken(FUTURE()),
    );
    await acceptHandler({
      _: [],
      $0: "alcove",
      identity: "Agency B",
      args: params.input !== undefined ? [encoded, params.input] : [encoded],
      "consent-to-terms": true,
      "config-file": params.configFile,
      "key-file": path.join(path.dirname(params.configFile), ".alcove.key"),
      "log-level": "silent",
      record: false,
    } as unknown as Arguments);
    expect(exit).not.toHaveBeenCalled();
    return fs.readFileSync(params.configFile, "utf8");
  } finally {
    exit.mockRestore();
  }
}

describe("handler: offline accept-reuse", () => {
  test("handler: accept-reuse leaves the kept configuration's identity untouched", async () => {
    // The other half of the stored label winning: the acceptance runs under the
    // file's label and leaves the file as it found it. A flag that rewrote the
    // field here would rename the party for every later `alcove exchange`, out of
    // a run whose one intended effect is a new key file.
    const { dir, input, configFile } = offlineAcceptFixture();
    try {
      writeExistingConfig(configFile);
      const raw = await runOfflineAcceptReuse({ configFile, input });
      expect(parseExchangeSpec(YAML.parse(raw)).linkageTerms.identity).toBe(
        "Acceptor Org",
      );
      expect(raw).not.toContain("Agency B");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// --- offline accept-reuse refreshes the invitation's relay -----------------------

describe("handler: offline accept-reuse refreshes the invitation's relay", () => {
  const OWN_TURN = [
    {
      url: "turns:own-relay.example.org:443?transport=tcp",
      username: "own-user",
      credential: "own-credential",
    },
  ];
  const OWN_STUN = ["stun:own-stun.example.org:3478"];
  const NEW_RELAY = {
    turn: ["turns:new-relay.example.org:443?transport=tcp"],
    stun: ["stun:new-relay.example.org:3478"],
  };

  function writeKeptWebrtcConfig(
    configFile: string,
    invitationRelay?: { turn?: string[]; stun?: string[] },
  ): void {
    writeExistingConfig(configFile, {
      connection: {
        channel: "webrtc",
        server: { host: "peer.example.org", path: "/psi" },
        role: "acceptor",
        turn: OWN_TURN,
        stun: OWN_STUN,
        ...(invitationRelay !== undefined ? { invitationRelay } : {}),
      },
    });
  }

  async function acceptOver(
    fixture: ReturnType<typeof offlineAcceptFixture>,
    relay: { turn?: string[]; stun?: string[] } | undefined,
  ): Promise<{ connection: ConnectionConfig; stderr: string }> {
    const encoded = await encodeInvitation(
      sampleToken(FUTURE(), {
        ...WEBRTC_ENDPOINT,
        ...(relay !== undefined ? { relay } : {}),
      }),
    );
    const { stderrWrites } = await runOfflineAcceptCapturingStdio({
      encoded,
      fixture,
      positionals: [],
      flags: { "consent-to-terms": true },
    });
    const raw = fs.readFileSync(fixture.configFile, "utf8");
    return {
      connection: parseExchangeSpec(YAML.parse(raw)).connection,
      stderr: stderrWrites.join(""),
    };
  }

  test("handler: a kept configuration takes the relay the invitation names", async () => {
    const fixture = offlineAcceptFixture();
    try {
      writeKeptWebrtcConfig(fixture.configFile, {
        turn: ["turns:stale-relay.example.org:443"],
      });
      const { connection, stderr } = await acceptOver(fixture, NEW_RELAY);
      expect(connection).toMatchObject({
        channel: "webrtc",
        invitationRelay: NEW_RELAY,
        turn: OWN_TURN,
        stun: OWN_STUN,
      });
      expect(stderr).toContain(
        "its invitation_relay is set to the relay this invitation names",
      );
    } finally {
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    }
  });

  test("handler: a kept configuration's stale relay is removed when the invitation names none", async () => {
    const fixture = offlineAcceptFixture();
    try {
      writeKeptWebrtcConfig(fixture.configFile, {
        turn: ["turns:stale-relay.example.org:443"],
      });
      const { connection, stderr } = await acceptOver(fixture, undefined);
      expect(connection).toMatchObject({
        channel: "webrtc",
        turn: OWN_TURN,
        stun: OWN_STUN,
      });
      expect(connection).not.toHaveProperty("invitationRelay");
      expect(stderr).toContain(
        "its invitation_relay is removed, since this invitation names no relay",
      );
    } finally {
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    }
  });
});

// --- the inviter's signing fingerprint is pinned at accept -----------------------

describe("handler: an invitation stating the inviter's signing fingerprint pins it", () => {
  const INVITER_FINGERPRINT = "abcdefghijklmnopqrstuvwxyz0123456789-_ABCDE";
  const EARLIER_FINGERPRINT = "A".repeat(43);

  function tokenPinning(fingerprint?: string): InvitationToken {
    return {
      ...sampleToken(FUTURE()),
      ...(fingerprint !== undefined
        ? { inviterSigningFingerprint: fingerprint }
        : {}),
    };
  }

  test("handler: a fresh configuration pins it under signing, unsigned until the operator signs", async () => {
    const fixture = offlineAcceptFixture();
    try {
      const { stderrWrites } = await runOfflineAcceptCapturingStdio({
        encoded: await encodeInvitation(tokenPinning(INVITER_FINGERPRINT)),
        fixture,
        flags: { "consent-to-terms": true },
      });
      const written = parseExchangeSpec(
        YAML.parse(fs.readFileSync(fixture.configFile, "utf8")),
      );
      expect(written.signing).toEqual({
        mode: "none",
        partnerFingerprint: INVITER_FINGERPRINT,
      });
      const stderr = stderrWrites.join("");
      expect(stderr).toContain(
        `pinned your partner's signing fingerprint ${INVITER_FINGERPRINT}`,
      );
      expect(stderr).not.toContain("replacing");
    } finally {
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    }
  });

  test.skipIf(process.platform === "win32")(
    "handler: an --identity-file in a Windows drive form the new configuration could not keep exits 64 before the file is read, writing nothing",
    async () => {
      const fixture = offlineAcceptFixture();
      const exit = captureProcessExit();
      const stdio = captureStdio();
      const previous = process.cwd();
      process.chdir(fixture.dir);
      try {
        await expect(
          acceptHandler({
            _: [],
            $0: "alcove",
            identity: "Agency B",
            args: [
              await encodeInvitation(tokenPinning(INVITER_FINGERPRINT)),
              fixture.input,
            ],
            "config-file": fixture.configFile,
            "key-file": fixture.keyFile,
            "consent-to-terms": true,
            "identity-file": "C:\\data\\id.json",
            record: false,
          } as unknown as Arguments),
        ).rejects.toThrow("exit:64");
        const stderr = stdio.stderrWrites.join("");
        expect(stderr).toContain("--identity-file is C:\\data\\id.json, ");
        expect(stderr).toContain("Nothing was written.");
        expect(fs.existsSync(fixture.configFile)).toBe(false);
        expect(fs.existsSync(fixture.keyFile)).toBe(false);
      } finally {
        process.chdir(previous);
        stdio.restore();
        exit.mockRestore();
        fs.rmSync(fixture.dir, { recursive: true, force: true });
      }
    },
  );

  test.skipIf(process.platform === "win32")(
    "handler: an --identity-file in a Windows drive form typed in the new configuration's folder is saved as ./C:id.json",
    async () => {
      const fixture = offlineAcceptFixture();
      const previous = process.cwd();
      saveSigningIdentity(
        path.join(fixture.dir, "C:id.json"),
        await generateSigningIdentity("Agency B"),
      );
      process.chdir(fixture.dir);
      try {
        await runOfflineAcceptCapturingStdio({
          encoded: await encodeInvitation(tokenPinning(INVITER_FINGERPRINT)),
          fixture,
          positionals: [],
          flags: { "consent-to-terms": true, "identity-file": "C:id.json" },
        });
        const saved = parseExchangeSpec(
          YAML.parse(fs.readFileSync(fixture.configFile, "utf8")),
        );
        expect(saved.signing?.identityFile).toBe("./C:id.json");
      } finally {
        process.chdir(previous);
        fs.rmSync(fixture.dir, { recursive: true, force: true });
      }
    },
  );

  test("handler: a fresh configuration from a token stating none has no signing block", async () => {
    const fixture = offlineAcceptFixture();
    try {
      await runOfflineAcceptCapturingStdio({
        encoded: await encodeInvitation(tokenPinning()),
        fixture,
        flags: { "consent-to-terms": true },
      });
      const raw = fs.readFileSync(fixture.configFile, "utf8");
      expect(parseExchangeSpec(YAML.parse(raw)).signing).toBeUndefined();
    } finally {
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    }
  });

  test("handler: a re-invite replaces the pin a kept configuration holds, and nothing else of signing", async () => {
    const { dir, input, configFile } = offlineAcceptFixture();
    try {
      saveConfig(configFile, {
        connection: { channel: "filedrop", path: "/mnt/share" },
        linkageTerms: sampleTerms("Acceptor Org"),
        signing: {
          mode: "certificate",
          identityFile: platformAbsolutePath("/run/signing/id.json"),
          partnerFingerprint: EARLIER_FINGERPRINT,
        },
      });
      fs.appendFileSync(configFile, "# kept\n");
      const raw = await runOfflineAcceptReuse({
        configFile,
        input,
        token: tokenPinning(INVITER_FINGERPRINT),
      });
      expect(raw).toContain("# kept");
      expect(parseExchangeSpec(YAML.parse(raw)).signing).toEqual({
        mode: "certificate",
        identityFile: platformAbsolutePath("/run/signing/id.json"),
        partnerFingerprint: INVITER_FINGERPRINT,
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("handler: a kept configuration with no signing block takes one holding the pin", async () => {
    const { dir, input, configFile } = offlineAcceptFixture();
    try {
      writeExistingConfig(configFile);
      const raw = await runOfflineAcceptReuse({
        configFile,
        input,
        token: tokenPinning(INVITER_FINGERPRINT),
      });
      expect(parseExchangeSpec(YAML.parse(raw)).signing).toEqual({
        mode: "none",
        partnerFingerprint: INVITER_FINGERPRINT,
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("handler: a token stating no fingerprint leaves a kept pin as it is, for first contact or the hand edit", async () => {
    const { dir, input, configFile } = offlineAcceptFixture();
    try {
      saveConfig(configFile, {
        connection: { channel: "filedrop", path: "/mnt/share" },
        linkageTerms: sampleTerms("Acceptor Org"),
        signing: { mode: "none", partnerFingerprint: EARLIER_FINGERPRINT },
      });
      const raw = await runOfflineAcceptReuse({
        configFile,
        input,
        token: tokenPinning(),
      });
      expect(parseExchangeSpec(YAML.parse(raw)).signing).toEqual({
        mode: "none",
        partnerFingerprint: EARLIER_FINGERPRINT,
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("handler: an online acceptance hands the fingerprint to the run that writes the configuration", async () => {
    const { dir, input, configFile, keyFile } = offlineAcceptFixture();
    await writeSigningKeptConfig(configFile);
    const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
    runOnlineBootstrapMock.mockResolvedValue({
      outcome: "completed",
      configWriteError: undefined,
    });
    const exit = captureProcessExit();
    try {
      await acceptHandler({
        _: [],
        $0: "alcove",
        identity: "Agency B",
        args: [
          platformFileUrl("/mnt/share").href,
          await encodeInvitation(tokenPinning(INVITER_FINGERPRINT)),
          input,
        ],
        "consent-to-terms": true,
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "silent",
        record: false,
      } as unknown as Arguments);
      expect(exit).not.toHaveBeenCalled();
      expect(runOnlineBootstrapMock).toHaveBeenCalledTimes(1);
      expect(
        runOnlineBootstrapMock.mock.calls[0][0].inviterSigningFingerprint,
      ).toBe(INVITER_FINGERPRINT);
    } finally {
      exit.mockRestore();
      runOnlineBootstrapMock.mockReset();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  const ONLINE_URL = platformFileUrl("/mnt/share").href;
  const ONLINE_CONNECTION: ConnectionConfig = {
    channel: "filedrop",
    path: platformAbsolutePath("/mnt/share"),
  };
  const SIGNING_IDENTITY_FILE = "id.json";

  /**
   * A kept configuration that signs with an identity beside it, so an
   * invitation stating the inviter's fingerprint leaves the acceptance
   * running instead of stopping for the partner that signs where this party
   * does not.
   */
  async function writeSigningKeptConfig(configFile: string): Promise<void> {
    const identityFile = path.join(
      path.dirname(configFile),
      SIGNING_IDENTITY_FILE,
    );
    saveSigningIdentity(
      identityFile,
      await generateSigningIdentity("Acceptor Org"),
    );
    saveConfig(configFile, {
      connection: ONLINE_CONNECTION,
      linkageTerms: sampleTerms("Acceptor Org"),
      signing: { mode: "certificate", identityFile },
    });
  }

  /**
   * Mock the run so it records the kept configuration's text as the run
   * starts, before anything is contacted.
   */
  function configTextAtRunStart(configFile: string): { text?: string } {
    const seen: { text?: string } = {};
    vi.mocked(runOnlineBootstrap).mockImplementation(() => {
      seen.text = fs.readFileSync(configFile, "utf8");
      return Promise.resolve({
        outcome: "completed",
        configWriteError: undefined,
      });
    });
    return seen;
  }

  test("handler: an online acceptance pins a kept configuration before the run starts", async () => {
    const fixture = offlineAcceptFixture();
    try {
      await writeSigningKeptConfig(fixture.configFile);
      const seen = configTextAtRunStart(fixture.configFile);
      const { stderrWrites } = await runOfflineAcceptCapturingStdio({
        encoded: await encodeInvitation(tokenPinning(INVITER_FINGERPRINT)),
        fixture,
        url: ONLINE_URL,
        flags: { "consent-to-terms": true },
      });
      const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
      expect(runOnlineBootstrapMock).toHaveBeenCalledTimes(1);
      expect(runOnlineBootstrapMock.mock.calls[0][0].reuseExistingConfig).toBe(
        true,
      );
      expect(seen.text).toBeDefined();
      expect(parseExchangeSpec(YAML.parse(seen.text ?? "")).signing).toEqual({
        mode: "certificate",
        identityFile: SIGNING_IDENTITY_FILE,
        partnerFingerprint: INVITER_FINGERPRINT,
      });
      expect(stderrWrites.join("")).toContain(
        `pinned your partner's signing fingerprint ${INVITER_FINGERPRINT}`,
      );
    } finally {
      vi.mocked(runOnlineBootstrap).mockReset();
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    }
  });

  test("handler: an online acceptance from a token stating no fingerprint leaves a kept configuration byte-identical", async () => {
    const fixture = offlineAcceptFixture();
    try {
      saveConfig(fixture.configFile, {
        connection: ONLINE_CONNECTION,
        linkageTerms: sampleTerms("Acceptor Org"),
        signing: { mode: "none", partnerFingerprint: EARLIER_FINGERPRINT },
      });
      const before = fs.readFileSync(fixture.configFile, "utf8");
      const seen = configTextAtRunStart(fixture.configFile);
      await runOfflineAcceptCapturingStdio({
        encoded: await encodeInvitation(tokenPinning()),
        fixture,
        url: ONLINE_URL,
        flags: { "consent-to-terms": true, "log-level": "silent" },
      });
      expect(vi.mocked(runOnlineBootstrap)).toHaveBeenCalledTimes(1);
      expect(seen.text).toBe(before);
      expect(fs.readFileSync(fixture.configFile, "utf8")).toBe(before);
    } finally {
      vi.mocked(runOnlineBootstrap).mockReset();
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    }
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "handler: an online acceptance whose kept configuration cannot take the pin is refused before the run starts",
    async () => {
      const { dir, input, keyFile } = offlineAcceptFixture();
      const readOnlyDir = path.join(dir, "read-only");
      fs.mkdirSync(readOnlyDir);
      const configFile = path.join(readOnlyDir, "alcove.yaml");
      await writeSigningKeptConfig(configFile);
      const before = fs.readFileSync(configFile, "utf8");
      fs.chmodSync(readOnlyDir, 0o555);
      const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
      const exit = captureProcessExit();
      const { stderrWrites, restore } = captureStdio();
      try {
        await expect(
          acceptHandler({
            _: [],
            $0: "alcove",
            identity: "Agency B",
            args: [
              ONLINE_URL,
              await encodeInvitation(tokenPinning(INVITER_FINGERPRINT)),
              input,
            ],
            "consent-to-terms": true,
            "config-file": configFile,
            "key-file": keyFile,
            "log-level": "error",
            record: false,
          } as unknown as Arguments),
        ).rejects.toThrow("exit:64");
        restore();
        expect(exit).toHaveBeenCalledExactlyOnceWith(64);
        expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
        const stderr = stderrWrites.join("");
        expect(stderr).toContain(
          "could not write your partner's signing fingerprint into the " +
            "configuration for this acceptance: config file " +
            `${configFile} could not be written (permission denied, EACCES).`,
        );
        expect(stderr.split(configFile)).toHaveLength(2);
        expect(stderr).toContain("EACCES");
        expect(fs.readFileSync(configFile, "utf8")).toBe(before);
        expect(fs.existsSync(keyFile)).toBe(false);
      } finally {
        restore();
        exit.mockRestore();
        runOnlineBootstrapMock.mockReset();
        fs.chmodSync(readOnlyDir, 0o755);
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

// --- the confirmation names a pin it replaces -------------------------------------

describe("handler: the confirmation names the pin an acceptance replaces", () => {
  stdinIsTerminalForEachTest();

  const INVITER_FINGERPRINT = "abcdefghijklmnopqrstuvwxyz0123456789-_ABCDE";
  const EARLIER_FINGERPRINT = "A".repeat(43);
  const REPLACEMENT_LINES = [
    "Accepting replaces the signing fingerprint your configuration pins for " +
      "your partner:",
    `  on file:            ${EARLIER_FINGERPRINT}`,
    `  in this invitation: ${INVITER_FINGERPRINT}`,
    "  Decline if you did not expect your partner's signing key to change.",
  ];
  const ONLINE_URL = platformFileUrl("/mnt/share").href;

  function tokenStating(fingerprint?: string): InvitationToken {
    return {
      ...sampleToken(FUTURE()),
      ...(fingerprint !== undefined
        ? { inviterSigningFingerprint: fingerprint }
        : {}),
    };
  }

  function keepConfig(
    configFile: string,
    mode: "offline" | "online",
    partnerFingerprint: string | undefined,
  ): void {
    saveConfig(configFile, {
      connection:
        mode === "online"
          ? { channel: "filedrop", path: platformAbsolutePath("/mnt/share") }
          : { channel: "filedrop", path: "/mnt/share" },
      linkageTerms: sampleTerms("Acceptor Org"),
      ...(partnerFingerprint !== undefined
        ? { signing: { mode: "none" as const, partnerFingerprint } }
        : {}),
    });
  }

  /**
   * Accept over a kept configuration at a terminal, answering the question
   * `answer`, and return the lines on the terminal when it was asked.
   */
  async function linesAtPrompt(params: {
    mode: "offline" | "online";
    pinned: string | undefined;
    stated: string | undefined;
    answer?: boolean;
  }): Promise<{ atPrompt: Array<string>; configText: string }> {
    const fixture = offlineAcceptFixture();
    vi.mocked(runOnlineBootstrap).mockResolvedValue({
      outcome: "completed",
      configWriteError: undefined,
    });
    try {
      keepConfig(fixture.configFile, params.mode, params.pinned);
      let atPrompt: Array<string> | undefined;
      await runOfflineAcceptCapturingStdio({
        encoded: await encodeInvitation(tokenStating(params.stated)),
        fixture,
        ...(params.mode === "online" ? { url: ONLINE_URL } : {}),
        onPrompt: (stderrWrites) => {
          atPrompt = stderrLines([...stderrWrites]);
          return params.answer ?? false;
        },
      });
      expect(atPrompt).toBeDefined();
      return {
        atPrompt: atPrompt ?? [],
        configText: fs.readFileSync(fixture.configFile, "utf8"),
      };
    } finally {
      vi.mocked(runOnlineBootstrap).mockReset();
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    }
  }

  test.each(["offline", "online"] as const)(
    "handler: %s, both fingerprints are the last lines before the question when they differ",
    async (mode) => {
      const { atPrompt } = await linesAtPrompt({
        mode,
        pinned: EARLIER_FINGERPRINT,
        stated: INVITER_FINGERPRINT,
      });
      expect(atPrompt.slice(-REPLACEMENT_LINES.length)).toEqual(
        REPLACEMENT_LINES,
      );
    },
  );

  test.each([
    ["offline", "no pin on file", undefined, INVITER_FINGERPRINT],
    [
      "offline",
      "the same pin on file",
      INVITER_FINGERPRINT,
      INVITER_FINGERPRINT,
    ],
    ["offline", "an invitation stating none", EARLIER_FINGERPRINT, undefined],
    ["online", "no pin on file", undefined, INVITER_FINGERPRINT],
    [
      "online",
      "the same pin on file",
      INVITER_FINGERPRINT,
      INVITER_FINGERPRINT,
    ],
    ["online", "an invitation stating none", EARLIER_FINGERPRINT, undefined],
  ] as const)(
    "handler: %s, %s, the confirmation names no replacement",
    async (mode, _case, pinned, stated) => {
      const { atPrompt } = await linesAtPrompt({ mode, pinned, stated });
      expect(atPrompt.join("\n")).not.toContain("replaces the signing");
      expect(atPrompt.join("\n")).not.toContain("in this invitation:");
    },
  );

  test("handler: declining the replacement leaves the pin on file", async () => {
    const { configText } = await linesAtPrompt({
      mode: "offline",
      pinned: EARLIER_FINGERPRINT,
      stated: INVITER_FINGERPRINT,
      answer: false,
    });
    expect(parseExchangeSpec(YAML.parse(configText)).signing).toEqual({
      mode: "none",
      partnerFingerprint: EARLIER_FINGERPRINT,
    });
  });

  test("handler: under --consent-to-terms the replacement is logged with the terms, and the acceptance goes on", async () => {
    const fixture = offlineAcceptFixture();
    try {
      keepConfig(fixture.configFile, "offline", EARLIER_FINGERPRINT);
      const { stderrWrites } = await runOfflineAcceptCapturingStdio({
        encoded: await encodeInvitation(tokenStating(INVITER_FINGERPRINT)),
        fixture,
        flags: { "consent-to-terms": true },
      });
      const lines = stderrLines(stderrWrites);
      const heading = lines.indexOf(
        "This acceptance replaces the signing fingerprint your configuration " +
          "pins for your partner:",
      );
      expect(heading).toBeGreaterThanOrEqual(0);
      expect(lines.slice(heading + 1, heading + 3)).toEqual(
        REPLACEMENT_LINES.slice(1, 3),
      );
      expect(lines).not.toContain(REPLACEMENT_LINES[3]);
      expect(promptConfirmMock).not.toHaveBeenCalled();
      expect(
        parseExchangeSpec(
          YAML.parse(fs.readFileSync(fixture.configFile, "utf8")),
        ).signing?.partnerFingerprint,
      ).toBe(INVITER_FINGERPRINT);
    } finally {
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    }
  });
});

// --- the acceptance's terms-side commitment reaches the config ------------------

describe("the acceptance's terms-side commitment reaches the config", () => {
  test("handler: offline accept writes the invitation's declared deduplicate to the config", async () => {
    // Offline accept writes a config and stops, so the binding the invitation
    // declared has to reach DISK or the later `alcove exchange` holds the partner
    // to nothing. Both booleans, and read back off the schema so the snake_case
    // serialization is part of what is pinned: `false` is a real declaration, and
    // the one a hostile inviter would widen away from.
    for (const declared of [false, true]) {
      const { dir, input, configFile, keyFile } = offlineAcceptFixture();
      const exit = captureProcessExit();
      try {
        const base = sampleToken(FUTURE());
        const encoded = await encodeInvitation({
          ...base,
          linkageTerms: { ...base.linkageTerms, deduplicate: declared },
        });
        await acceptHandler({
          _: [],
          $0: "alcove",
          identity: "Agency B",
          args: [encoded, input],
          "consent-to-terms": true,
          "config-file": configFile,
          "key-file": keyFile,
          "log-level": "silent",
          record: false,
        } as unknown as Arguments);
        expect(exit).not.toHaveBeenCalled();
        const parsed = parseExchangeSpec(
          YAML.parse(fs.readFileSync(configFile, "utf8")),
        );
        expect(parsed.expectedPartnerDeduplicate).toBe(declared);
        // The written config states this party's OWN side as the mirror's false,
        // separately from the partner's declaration: one is not read off the other.
        expect(parsed.linkageTerms.deduplicate).toBe(false);
      } finally {
        exit.mockRestore();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  test("handler: offline accept-reuse refreshes a stale declaration, preserving operator content", async () => {
    // A kept config holding a PRIOR acceptance's declaration, re-accepted over an
    // invitation declaring the other value. Leaving the stale `true` would refuse
    // the honest partner now presenting `false`; the surgical refresh overwrites it
    // and leaves the operator's comment and connection block alone.
    const { dir, input, configFile } = offlineAcceptFixture();
    try {
      writeExistingConfig(configFile);
      fs.appendFileSync(
        configFile,
        "# operator-authored note\nexpected_partner_deduplicate: true\n",
      );
      const base = sampleToken(FUTURE());
      const raw = await runOfflineAcceptReuse({
        configFile,
        input,
        token: {
          ...base,
          linkageTerms: { ...base.linkageTerms, deduplicate: false },
        },
      });
      expect(raw).toContain("# operator-authored note");
      expect(raw).toContain("/mnt/share");
      expect(
        parseExchangeSpec(YAML.parse(raw)).expectedPartnerDeduplicate,
      ).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("handler: online accept forwards the invitation's declared deduplicate to runOnlineBootstrap", async () => {
    // The online wiring, fresh and reuse alike: the handler must hand the
    // declaration to the persistence layer (runOnlineBootstrap's own tests cover
    // the write), or a config born of an online acceptance runs its later recurring
    // exchanges unbound. Mocked, so no connection is opened.
    const { dir, input, configFile, keyFile } = offlineAcceptFixture();
    const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
    runOnlineBootstrapMock.mockResolvedValue({
      outcome: "completed",
      configWriteError: undefined,
    });
    const exit = captureProcessExit();
    try {
      for (const declared of [false, true]) {
        runOnlineBootstrapMock.mockClear();
        const base = sampleToken(FUTURE());
        const encoded = await encodeInvitation({
          ...base,
          linkageTerms: { ...base.linkageTerms, deduplicate: declared },
        });
        await acceptHandler({
          _: [],
          $0: "alcove",
          identity: "Agency B",
          args: ["sftp://host/drop", encoded, input],
          "consent-to-terms": true,
          "config-file": configFile,
          "key-file": keyFile,
          "log-level": "silent",
          record: false,
        } as unknown as Arguments);
        expect(exit).not.toHaveBeenCalled();
        expect(runOnlineBootstrapMock).toHaveBeenCalledTimes(1);
        expect(
          runOnlineBootstrapMock.mock.calls[0][0].expectedPartnerDeduplicate,
        ).toBe(declared);
      }
    } finally {
      exit.mockRestore();
      runOnlineBootstrapMock.mockReset();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("handler: an online acceptance whose configuration write fails", () => {
  test("handler: online accept whose config write failed keeps exit 73 and says so", async () => {
    // The unattended half of the outcome: a wrapper gating on exit status must not
    // read a rotated key with no configuration as a completed setup. The
    // persistence-loss code is set where the write failed (runProtocol's hook
    // handling), so the mocked runOnlineBootstrap stands in for that run by
    // leaving 73 behind, and what is asserted here is that the handler passes it
    // through untouched -- a summary that assigned the exit code itself would
    // overwrite exactly this. No connection is opened; --log-level error is the
    // level the summary is written at, and the level the underlying error it
    // points back to is shown at.
    const { dir, input, configFile, keyFile } = offlineAcceptFixture();
    const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
    runOnlineBootstrapMock.mockImplementation(async () => {
      process.exitCode = 73;
      return {
        outcome: "completed",
        configWriteError: new Error("permission denied"),
      };
    });
    const exit = captureProcessExit();
    const stdio = captureStdio();
    const previousExitCode = process.exitCode;
    process.exitCode = undefined;
    try {
      const encoded = await encodeInvitation(sampleToken(FUTURE()));
      await acceptHandler({
        _: [],
        $0: "alcove",
        identity: "Agency B",
        args: ["sftp://host/drop", encoded, input],
        "consent-to-terms": true,
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "error",
        record: false,
      } as unknown as Arguments);
      // Read before the finally block restores the exit code and the stdio spies.
      const exitCode = process.exitCode;
      const stderr = stdio.stderrWrites.join("");
      expect(exit).not.toHaveBeenCalled();
      expect(runOnlineBootstrapMock).toHaveBeenCalledTimes(1);
      expect(exitCode).toBe(73);
      // The operator is told which half landed, at error level: the key is saved,
      // the config is not.
      expect(stderr).toContain("[ERROR] [accept] ");
      expect(stderr).toContain(`could not be written to ${configFile}`);
      expect(stderr).toContain(`rotated key was saved to ${keyFile}`);
    } finally {
      process.exitCode = previousExitCode;
      stdio.restore();
      exit.mockRestore();
      runOnlineBootstrapMock.mockReset();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("handler: a clean config write leaves the exchange's own exit 73 in place", async () => {
    // The exchange completed but could not write an audit artifact, so runProtocol
    // left the persistence-loss code behind; the config write that followed then
    // succeeded. The outcome summary moves no process state, so the run an
    // unattended supervisor sees still reports the lost record rather than a clean
    // 0. runOnlineBootstrap stands in for that exchange, setting the exit code the
    // way runProtocol does and reporting a written config.
    const { dir, input, configFile, keyFile } = offlineAcceptFixture();
    const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
    runOnlineBootstrapMock.mockImplementation(async () => {
      process.exitCode = 73;
      return { outcome: "completed", configWriteError: undefined };
    });
    const exit = captureProcessExit();
    const stdio = captureStdio();
    const previousExitCode = process.exitCode;
    process.exitCode = undefined;
    try {
      const encoded = await encodeInvitation(sampleToken(FUTURE()));
      await acceptHandler({
        _: [],
        $0: "alcove",
        identity: "Agency B",
        args: ["sftp://host/drop", encoded, input],
        "consent-to-terms": true,
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "info",
        record: true,
      } as unknown as Arguments);
      // Read before the finally block restores the exit code and the stdio spies.
      const exitCode = process.exitCode;
      const stderr = stdio.stderrWrites.join("");
      expect(exit).not.toHaveBeenCalled();
      expect(runOnlineBootstrapMock).toHaveBeenCalledTimes(1);
      expect(exitCode).toBe(73);
      // The setup summary is still reported; only the clean exit code is withheld.
      expect(stderr).toContain(`saved config to ${configFile}`);
    } finally {
      process.exitCode = previousExitCode;
      stdio.restore();
      exit.mockRestore();
      runOnlineBootstrapMock.mockReset();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("handler: an interrupted online accept prints no completion line", async () => {
    const { dir, input, configFile, keyFile } = offlineAcceptFixture();
    const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
    runOnlineBootstrapMock.mockResolvedValue({ outcome: "interrupted" });
    const exit = captureProcessExit();
    const stdio = captureStdio();
    try {
      const encoded = await encodeInvitation(sampleToken(FUTURE()));
      await acceptHandler({
        _: [],
        $0: "alcove",
        identity: "Agency B",
        args: ["sftp://host/drop", encoded, input],
        "consent-to-terms": true,
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "info",
        record: true,
      } as unknown as Arguments);
      const stderr = stdio.stderrWrites.join("");
      expect(runOnlineBootstrapMock).toHaveBeenCalledTimes(1);
      expect(stderr).not.toContain("exchange complete");
      expect(stderr).not.toContain("saved config");
      expect(stderr).not.toContain("rotated key");
    } finally {
      stdio.restore();
      exit.mockRestore();
      runOnlineBootstrapMock.mockReset();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// --- kept configuration in a read-only directory -------------------------------

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "handler: an accept keeping a config in a read-only directory writes no key, and the rerun succeeds",
  async () => {
    const root = fs.mkdtempSync(path.join(tmpdir(), "alcove-accept-ro-"));
    const confDir = path.join(root, "conf");
    fs.mkdirSync(confDir);
    const configFile = path.join(confDir, "alcove.yaml");
    const keyFile = path.join(root, ".alcove.key");
    const input = path.join(root, "input.csv");
    fs.writeFileSync(
      input,
      "first_name,last_name,dob,ssn\nAlice,Smith,1990-01-02,223456789\n",
    );
    writeExistingConfig(configFile);
    const encoded = await encodeInvitation(
      sampleToken(new Date(Date.now() + 3_600_000).toISOString()),
    );
    const accept = () =>
      acceptHandler({
        _: [],
        $0: "alcove",
        args: [encoded, input],
        "consent-to-terms": true,
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "silent",
        record: false,
      } as unknown as Arguments);
    const exitSpy = captureProcessExit();
    const stdio = captureStdio();
    try {
      fs.chmodSync(confDir, 0o555);
      try {
        await expect(accept()).rejects.toThrow("exit:64");
      } finally {
        fs.chmodSync(confDir, 0o755);
      }
      expect(fs.existsSync(keyFile)).toBe(false);
      exitSpy.mockClear();
      await accept();
      expect(exitSpy).not.toHaveBeenCalledWith(64);
      expect(fs.existsSync(keyFile)).toBe(true);
      expect(
        parseExchangeSpec(YAML.parse(fs.readFileSync(configFile, "utf8")))
          .expectedPartnerDeduplicate,
      ).toBe(false);
    } finally {
      stdio.restore();
      exitSpy.mockRestore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);

describe("online accept runs its own pre-flight checks", () => {
  test("validateAccept: online warns on a polling frequency below the flood threshold", async () => {
    const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-accept-poll-"));
    const input = path.join(dir, "input.csv");
    fs.writeFileSync(input, CPP_CSV);
    const log = getLogger("accept-low-polling-frequency-test");
    log.setLevel("silent");
    const infoSpy = vi.spyOn(log, "info");
    try {
      await validateAccept({
        resolved: {
          mode: "online",
          url: new URL("sftp://host/drop"),
          invitation: await encodeInvitation(sampleToken(FUTURE())),
          input,
        },
        options: testOptions({
          configFile: path.join(dir, "alcove.yaml"),
          keyFile: path.join(dir, ".alcove.key"),
          pollingFrequencyMs: 100,
        }),
        log,
      });
      expect(
        infoSpy.mock.calls.some(
          (c) =>
            typeof c[0] === "string" &&
            c[0].startsWith("a poll interval of 100ms is below"),
        ),
      ).toBe(true);
    } finally {
      infoSpy.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("validateAccept: online refuses a CSV that satisfies no linkage key, writing nothing", async () => {
    const options = testOptions();
    const input = writeInputCSV(["first_name"]);
    try {
      const raised = await validateAccept({
        resolved: {
          mode: "online",
          url: new URL("sftp://host/drop"),
          invitation: await encodeInvitation(sampleToken(FUTURE())),
          input,
        },
        options,
        log: silentLog,
      }).then(
        () => {
          throw new Error("the acceptance should have been refused");
        },
        (reason: unknown) => reason,
      );
      expect(raised).toBeInstanceOf(UsageError);
      expect(sanitizeErrorForDisplay(raised)).toContain(
        "this CSV has no column of type ssn for linkage field ssn, so all",
      );
      expect(fs.existsSync(options.configFile)).toBe(false);
      expect(fs.existsSync(options.keyFile)).toBe(false);
    } finally {
      fs.rmSync(input, { force: true });
    }
  });
});

describe("handler: a completed acceptance restores the diagnostic sink", () => {
  test("handler: the sink in place before the run is the sink after it", async () => {
    const { dir, input, configFile, keyFile } = offlineAcceptFixture();
    const exit = captureProcessExit();
    const previousSink = getDiagnosticSink();
    const sinkBefore: Parameters<typeof setDiagnosticSink>[0] = () => {};
    setDiagnosticSink(sinkBefore);
    try {
      await acceptHandler({
        _: [],
        $0: "alcove",
        identity: "Agency B",
        args: [await encodeInvitation(sampleToken(FUTURE())), input],
        "consent-to-terms": true,
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "silent",
        record: false,
      } as unknown as Arguments);
      expect(exit).not.toHaveBeenCalled();
      expect(fs.existsSync(configFile)).toBe(true);
      expect(getDiagnosticSink()).toBe(sinkBefore);
    } finally {
      setDiagnosticSink(previousSink);
      exit.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// --- --server-provision --------------------------------------------------------

describe("--server-provision on an acceptance", () => {
  const WAKE_PROVISION = {
    host: "wake.example.org",
    path: "/start",
    auth: { bearer: `@${platformAbsolutePath("/run/secrets/wake.token")}` },
  };

  test("validateAccept: online from a URL carries it into the connection the run wakes and saves", async () => {
    const input = writeInputCSV(["first_name", "last_name", "dob", "ssn"]);
    try {
      const encoded = await encodeInvitation(sampleToken(FUTURE()));
      const ready = await validateAccept({
        resolved: {
          mode: "online",
          url: new URL("sftp://host/drop"),
          invitation: encoded,
          input,
        },
        options: testOptions({ serverProvision: WAKE_PROVISION }),
        log: silentLog,
      });
      expect(ready.mode).toBe("online");
      if (ready.mode !== "online") return;
      if (ready.connection.channel !== "sftp") throw new Error("expected sftp");
      expect(ready.connection.server.provision).toEqual(WAKE_PROVISION);
    } finally {
      fs.rmSync(input, { force: true });
    }
  });

  test("validateAccept: a webrtc invitation run carries it into the connection the run wakes and saves, with no ignored warning", async () => {
    const input = writeInputCSV(["first_name", "last_name", "dob", "ssn"]);
    const messages: string[] = [];
    try {
      const encoded = await encodeInvitation(
        sampleToken(FUTURE(), WEBRTC_ENDPOINT),
      );
      const ready = await validateAccept({
        resolved: { mode: "offline", invitation: encoded, input },
        options: testOptions({ serverProvision: WAKE_PROVISION }),
        log: recordingLog(messages),
      });
      expect(ready.mode).toBe("endpointRun");
      if (ready.mode !== "endpointRun") return;
      expect(ready.connection.server.provision).toEqual(WAKE_PROVISION);
      expect(messages.join("\n")).not.toContain("--server-provision");
    } finally {
      fs.rmSync(input, { force: true });
    }
  });

  test("validateAccept: an acceptance that runs no exchange warns it is ignored", async () => {
    const messages: string[] = [];
    const encoded = await encodeInvitation(
      sampleToken(FUTURE(), WEBRTC_ENDPOINT),
    );
    const ready = await validateAccept({
      resolved: { mode: "offline", invitation: encoded },
      options: testOptions({ serverProvision: WAKE_PROVISION }),
      log: recordingLog(messages),
    });
    expect(ready.mode).toBe("offline");
    const warned = messages.filter((m) => m.includes("--server-provision"));
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain("no effect on an offline invite/accept");
    expect(warned[0]).not.toContain("wake.token");
  });

  function provisionedAcceptArgv(
    fixture: ReturnType<typeof offlineAcceptFixture>,
    encoded: string,
    tokenFile: string,
  ): Arguments {
    return {
      _: [],
      $0: "alcove",
      identity: "Agency B",
      args: ["sftp://host/drop", encoded, fixture.input],
      "server-provision": "https://wake.example.org/start",
      "server-provision-bearer": `@${tokenFile}`,
      "consent-to-terms": true,
      "config-file": fixture.configFile,
      "key-file": fixture.keyFile,
      "log-level": "silent",
      record: false,
    } as unknown as Arguments;
  }

  test.each(["missing", "empty", "unsendable"])(
    "handler: a %s bearer file on an online acceptance exits 64 before anything is shown or written",
    async (kind) => {
      const fixture = offlineAcceptFixture();
      const tokenFile = path.join(fixture.dir, "wake.token");
      if (kind === "empty") fs.writeFileSync(tokenFile, "");
      if (kind === "unsendable") fs.writeFileSync(tokenFile, "wake token");
      const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
      runOnlineBootstrapMock.mockResolvedValue({
        outcome: "completed",
        configWriteError: undefined,
      });
      const exit = captureProcessExit();
      const stdio = captureStdio();
      try {
        const encoded = await encodeInvitation(sampleToken(FUTURE()));
        await expect(
          acceptHandler(provisionedAcceptArgv(fixture, encoded, tokenFile)),
        ).rejects.toThrow("exit:64");
        expect(exit).toHaveBeenCalledWith(64);
        expect(stdio.stdoutWrites.join("")).toBe("");
        expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
        expect(fs.existsSync(fixture.keyFile)).toBe(false);
        expect(fs.existsSync(fixture.configFile)).toBe(false);
      } finally {
        stdio.restore();
        exit.mockRestore();
        runOnlineBootstrapMock.mockReset();
        fs.rmSync(fixture.dir, { recursive: true, force: true });
      }
    },
  );

  test("handler: a readable bearer file reaches the wake call read and the saved connection as the reference", async () => {
    const fixture = offlineAcceptFixture();
    const tokenFile = path.join(fixture.dir, "wake.token");
    fs.writeFileSync(tokenFile, "wake-token\n");
    const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
    runOnlineBootstrapMock.mockResolvedValue({
      outcome: "completed",
      configWriteError: undefined,
    });
    const exit = captureProcessExit();
    try {
      const encoded = await encodeInvitation(sampleToken(FUTURE()));
      await acceptHandler(provisionedAcceptArgv(fixture, encoded, tokenFile));
      expect(exit).not.toHaveBeenCalled();
      expect(runOnlineBootstrapMock).toHaveBeenCalledTimes(1);
      const passed = runOnlineBootstrapMock.mock.calls[0][0];
      expect(passed.provision).toEqual({
        host: "wake.example.org",
        path: "/start",
        auth: { bearer: "wake-token" },
      });
      if (passed.connection.channel !== "sftp")
        throw new Error("expected sftp");
      expect(passed.connection.server.provision?.auth).toEqual({
        bearer: `@${tokenFile}`,
      });
    } finally {
      exit.mockRestore();
      runOnlineBootstrapMock.mockReset();
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    }
  });
});

describe("an online acceptance over a kept configuration naming a key_store", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** Name a fake Vault in the kept configuration, and leave a key file from
   *  some earlier partnership at --key-file. */
  function keyInVault(vault: FakeVault) {
    return (files: { dir: string; configFile: string; keyFile: string }) => {
      const tokenFile = path.join(files.dir, "sa-token");
      fs.writeFileSync(tokenFile, "eyJfake-service-account-token\n");
      const doc = YAML.parse(
        fs.readFileSync(files.configFile, "utf8"),
      ) as Record<string, unknown>;
      fs.writeFileSync(
        files.configFile,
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
      fs.writeFileSync(files.keyFile, "stale key file\n");
      vi.stubGlobal("fetch", vault.fetch);
    };
  }

  test("validateAccept: an empty Vault secret is the store the run saves its key in", async () => {
    const vault = fakeVault();
    const { ready } = await acceptOverKeptConfig({
      terms: sampleTerms("Acceptor Org"),
      identity: undefined,
      loggerName: "accept-kept-key-store-empty",
      mode: "online",
      prepare: keyInVault(vault),
    });
    expect(ready.reuseExistingConfig).toBe(true);
    expect(ready.mode).toBe("online");
    if (ready.mode !== "online") return;
    expect(ready.keyStore?.kind).toBe("vault");
    expect(ready.keyStore?.location).toBe(
      "the Vault secret secret/alcove/agency-b at https://vault.example.org:8200",
    );
    expect(vault.stored()).toBeUndefined();
  });

  test("validateAccept: a Vault secret already holding a key is taken into, then run from, writing nothing yet", async () => {
    const vault = fakeVault();
    vault.seed(serializeKeyFile({ sharedSecret: generateSharedSecret() }));
    const before = vault.stored();
    const { ready } = await acceptOverKeptConfig({
      terms: sampleTerms("Acceptor Org"),
      identity: undefined,
      loggerName: "accept-kept-key-store-held",
      // The run is checked as `alcove exchange` checks it, and this one has
      // no terminal to confirm the server key at.
      options: {
        serverHostKeyFingerprint: `SHA256:${"A".repeat(43)}`,
        serverUsername: "acceptor",
      },
      mode: "online",
      prepare: keyInVault(vault),
    });
    expect(ready.mode).toBe("offline");
    if (ready.mode !== "offline") return;
    expect(ready.keptConfigurationTake?.kept.store.location).toBe(
      "the Vault secret secret/alcove/agency-b at https://vault.example.org:8200",
    );
    expect(ready.keptRun).toBeDefined();
    expect(ready.stop).toBeUndefined();
    expect(vault.stored()).toBe(before);
    expect(vault.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      "POST /v1/auth/kubernetes/login",
      "GET /v1/secret/data/alcove/agency-b",
    ]);
  });

  test("validateAccept: a run with no username in the file or the flags is refused, writing nothing", async () => {
    const vault = fakeVault();
    vault.seed(serializeKeyFile({ sharedSecret: generateSharedSecret() }));
    const before = vault.stored();
    await expect(
      acceptOverKeptConfig({
        terms: sampleTerms("Acceptor Org"),
        identity: undefined,
        loggerName: "accept-kept-key-store-no-username",
        options: { serverHostKeyFingerprint: `SHA256:${"A".repeat(43)}` },
        mode: "online",
        prepare: keyInVault(vault),
      }),
    ).rejects.toThrow("connection.server.username: the SFTP username is not");
    expect(vault.stored()).toBe(before);
  });

  test("validateAccept: a setting no run can use is refused before the store is contacted", async () => {
    const vault = fakeVault();
    await expect(
      acceptOverKeptConfig({
        terms: sampleTerms("Acceptor Org"),
        identity: undefined,
        loggerName: "accept-kept-key-store-unusable",
        mode: "online",
        prepare: (files) => {
          keyInVault(vault)(files);
          const doc = YAML.parse(fs.readFileSync(files.configFile, "utf8")) as {
            connection: { server: Record<string, unknown> };
          };
          doc.connection.server["password"] = "@";
          fs.writeFileSync(files.configFile, YAML.stringify(doc));
        },
      }),
    ).rejects.toThrow("connection.server.password: this is an @ with no file");
    expect(vault.requests).toEqual([]);
  });

  test("validateAccept: an offline acceptance reads the store to find a key to take into, and writes nothing to it", async () => {
    const vault = fakeVault();
    const { ready } = await acceptOverKeptConfig({
      terms: sampleTerms("Acceptor Org"),
      identity: undefined,
      loggerName: "accept-kept-key-store-offline",
      prepare: (files) => {
        keyInVault(vault)(files);
        fs.rmSync(files.keyFile);
      },
    });
    expect(vault.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      "POST /v1/auth/kubernetes/login",
      "GET /v1/secret/data/alcove/agency-b",
    ]);
    expect(vault.stored()).toBeUndefined();
    // An empty store holds nothing to take into, so the acceptance writes
    // the key file in its place.
    expect(ready.mode === "offline" && ready.keptConfigurationTake).toBe(
      undefined,
    );
  });
});

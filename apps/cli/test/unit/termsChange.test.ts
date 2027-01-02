import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Arguments } from "yargs";
import YAML from "yaml";
import PSI from "@openmined/psi.js";
import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { parseExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import {
  inferMetadata,
  termsStatingDeclaredPayloadSend,
} from "@alcove/linkage-terms/metadata";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { OperatorConfigError } from "@alcove/errors/errors";
import { prepareForExchange, runExchange } from "@alcove/exchange/exchange";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import {
  TermsChangeRefusedError,
  exchangeTerms,
} from "@alcove/exchange/protocolSetup";
import { getLogger } from "@alcove/untrusted-text/logger";
import { createMessagePipe } from "@alcove/connection/messageConnection";
import {
  termsAdoptingPartnerTerms,
  termsReceivingPartnerSend,
  validateCompatibility,
} from "@alcove/exchange/linkageTermsNegotiation";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { TermsChange } from "@alcove/exchange/protocolSetup";

vi.mock("../../src/util/prompt", async () => {
  const actual = await vi.importActual<typeof import("../../src/util/prompt")>(
    "../../src/util/prompt",
  );
  return {
    ...actual,
    promptConfirm: vi.fn(),
    promptConfirmOrClosed: vi.fn(),
  };
});

import { handler as applyHandler } from "../../src/commands/apply";
import { saveConfig } from "../../src/config";
import { buildErrorEvent, classifyTerminalError } from "../../src/eventStream";
import { saveKeyFile } from "../../src/keyFile";
import { fileKeyStore } from "../../src/keyStore";
import { CONFIGURED_TERMS_PLAN } from "../../src/termsRefusalRemedy";
import { markTermsStanding } from "../../src/termsStanding";
import type { TermsStanding } from "../../src/termsStanding";
import { termsChangeHandler, termsProposalPath } from "../../src/termsChange";
import {
  exitCodeForError,
  renderFailureForOperator,
} from "../../src/util/exit";
import { buildCli } from "../../src/cliParser";
import { promptConfirm, promptConfirmOrClosed } from "../../src/util/prompt";
import { captureProcessExit } from "../exitCapture";
import { captureStdio } from "../loggingTestSupport";
import {
  PASTING_SHELLS,
  PASTING_TIMEOUT_MS,
  recordingAlcove,
} from "../pastedCommand";
import { pathAsShellWord } from "../platformPaths";

const promptConfirmMock = vi.mocked(promptConfirm);

const LINKAGE_COLUMNS = ["first_name", "last_name", "dob", "ssn"];

function metadataWith(...sent: string[]): Metadata {
  return [
    ...inferMetadata(LINKAGE_COLUMNS, []),
    ...sent.map((name) => ({
      name,
      type: "other" as const,
      role: "payload" as const,
      isPayload: true,
    })),
  ];
}

interface Setup {
  dir: string;
  config: string;
  key: string;
  secret: string;
  // Agency A's terms as its run states them after its metadata added `county`.
  partnerTerms: LinkageTerms;
  partnerMetadata: Metadata;
}

let setup: Setup;

/**
 * Agency B's side of an established partnership that receives `notes` from
 * Agency A, whose metadata has since added `county`.
 */
function establish(): Setup {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-terms-change-"));
  const config = path.join(dir, "b.yaml");
  const key = path.join(dir, "b.key");
  const aTerms: LinkageTerms = {
    ...getDefaultLinkageTerms("Agency A", inferMetadata(LINKAGE_COLUMNS, [])),
    payload: { send: [{ name: "notes" }] },
  };
  const bTerms = deriveAcceptedLinkageTerms(aTerms, "Agency B");
  saveConfig(config, {
    connection: { channel: "filedrop", path: "/mnt/b" },
    linkageTerms: bTerms,
    metadata: metadataWith(),
    expectedPartnerDeduplicate: false,
  });
  const secret = generateSharedSecret();
  saveKeyFile(key, { sharedSecret: secret });
  const partnerMetadata = metadataWith("notes", "county");
  return {
    dir,
    config,
    key,
    secret,
    partnerTerms: termsStatingDeclaredPayloadSend(aTerms, partnerMetadata),
    partnerMetadata,
  };
}

function readSpec(configPath: string): ExchangeSpec {
  return parseExchangeSpec(YAML.parse(fs.readFileSync(configPath, "utf8")));
}

/** The change the library hands Agency B's run for Agency A's stated terms. */
function changeFor(
  partnerTerms: LinkageTerms,
  continuable = true,
): TermsChange {
  const local = readSpec(setup.config).linkageTerms;
  return {
    delta: validateCompatibility(local, partnerTerms).delta,
    partnerTerms,
    adoptedTerms: deriveAcceptedLinkageTerms(partnerTerms, "Agency B"),
    continuable,
  };
}

async function settle(
  change: TermsChange,
  interactive: boolean,
  standing: TermsStanding = "established",
): Promise<{ error: unknown; stderr: string }> {
  const handler = termsChangeHandler({
    configPath: setup.config,
    configured: readSpec(setup.config),
    fileIdentity: readSpec(setup.config).linkageTerms.identity,
    keyStore: fileKeyStore(setup.key),
    interactive,
    standing,
    log: getLogger("exchange"),
  });
  const stdio = captureStdio();
  try {
    await handler(change);
    return { error: undefined, stderr: stdio.stderrWrites.join("") };
  } catch (error) {
    return { error, stderr: stdio.stderrWrites.join("") };
  } finally {
    stdio.restore();
  }
}

beforeEach(() => {
  setup = establish();
  promptConfirmMock.mockReset();
});

afterEach(() => {
  fs.rmSync(setup.dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const receivedColumns = (spec: ExchangeSpec) =>
  spec.linkageTerms.payload?.receive?.map(({ name }) => name);

describe("an attended run", () => {
  test("shows the delta, and confirming writes the partner's terms into the configuration", async () => {
    promptConfirmMock.mockResolvedValue(true);
    const { error, stderr } = await settle(changeFor(setup.partnerTerms), true);
    expect(error).toBeUndefined();
    expect(stderr).toContain(
      `Your partner's linkage terms differ from those in ${setup.config}:\n` +
        "  What is matched on: No change\n" +
        "  What you send: No change\n" +
        "  What you receive:\n" +
        "    With these terms, you also receive these columns from your " +
        'partner: "county".\n' +
        "  Who gets the results: No change\n",
    );
    const after = readSpec(setup.config);
    expect(receivedColumns(after)).toEqual(["notes", "county"]);
    expect(after.expectedPartnerDeduplicate).toBe(false);
    expect(fs.existsSync(termsProposalPath(setup.config))).toBe(false);
  });

  test("confirming never rewrites the deduplicate the configuration holds the partner to", async () => {
    promptConfirmMock.mockResolvedValue(true);
    const { error } = await settle(
      changeFor({ ...setup.partnerTerms, deduplicate: true }),
      true,
    );
    expect(error).toBeUndefined();
    const after = readSpec(setup.config);
    expect(receivedColumns(after)).toEqual(["notes", "county"]);
    expect(after.expectedPartnerDeduplicate).toBe(false);
  });

  test("the question says what the partner's deduplicate is where the configuration records no value", async () => {
    const { expectedPartnerDeduplicate: _recorded, ...spec } = readSpec(
      setup.config,
    );
    saveConfig(setup.config, spec);
    promptConfirmMock.mockResolvedValue(true);
    const line = (matches: string) =>
      `    Your partner's duplicate setting is new here: ${matches} of yours.\n`;
    const on = await settle(
      changeFor({ ...setup.partnerTerms, deduplicate: true }),
      true,
    );
    expect(on.error).toBeUndefined();
    expect(on.stderr).toContain(
      line("several of your partner's records can match one"),
    );

    saveConfig(setup.config, spec);
    const off = await settle(changeFor(setup.partnerTerms), true);
    expect(off.stderr).toContain(
      line("no more than one of your partner's records matches one"),
    );
  });

  test("declining ends the run and leaves the configuration as it was", async () => {
    promptConfirmMock.mockResolvedValue(false);
    const before = fs.readFileSync(setup.config, "utf8");
    const { error } = await settle(changeFor(setup.partnerTerms), true);
    expect(error).toBeInstanceOf(OperatorConfigError);
    expect((error as Error).message).toMatch(/did not accept/);
    expect(exitCodeForError(error)).toBe(64);
    expect(classifyTerminalError(error, "prepare")).toBe("config");
    expect(fs.readFileSync(setup.config, "utf8")).toBe(before);
    expect(fs.existsSync(termsProposalPath(setup.config))).toBe(false);
  });

  describe("shows what a yes writes", () => {
    const described = (name: string) => ({ name, description: "reworded" });
    const partnerWith = (
      payload: LinkageTerms["payload"],
    ): { partnerTerms: LinkageTerms; local: LinkageTerms } => {
      const spec = readSpec(setup.config);
      saveConfig(setup.config, {
        ...spec,
        metadata: metadataWith("program"),
        linkageTerms: {
          ...spec.linkageTerms,
          payload: {
            send: [{ name: "program", description: "first" }],
            receive: [{ name: "notes" }],
          },
        },
      });
      return {
        partnerTerms: { ...setup.partnerTerms, date: "2001-02-03", payload },
        local: readSpec(setup.config).linkageTerms,
      };
    };
    const rowsIn = (stderr: string) =>
      stderr.split("\n").filter((line) => line.startsWith("  "));

    test("as initiator: the columns it receives, and the partner's request", async () => {
      promptConfirmMock.mockResolvedValue(true);
      const { partnerTerms, local } = partnerWith({
        send: [described("notes"), described("county")],
        receive: [described("visits"), described("program")],
      });
      const change = {
        ...changeFor(partnerTerms),
        adoptedTerms: termsReceivingPartnerSend(local, partnerTerms)!,
      };
      const { error, stderr } = await settle(change, true);
      expect(error).toBeUndefined();
      expect(rowsIn(stderr)).toEqual([
        "  What is matched on: No change",
        "  What you send:",
        '    The new terms ask you for these columns: "visits". You do not ' +
          "send them, and these terms do not change that.",
        "  What you receive:",
        "    With these terms, you also receive these columns from your " +
          'partner: "county".',
        "  Who gets the results: No change",
      ]);
      const written = readSpec(setup.config).linkageTerms;
      expect(written).toEqual({
        ...local,
        payload: {
          ...local.payload,
          receive: [{ name: "notes" }, { name: "county" }],
        },
      });
    });

    test("as responder: every term, and no column where the partner states none", async () => {
      promptConfirmMock.mockResolvedValue(true);
      const { partnerTerms, local } = partnerWith({
        receive: [described("program")],
      });
      const change = {
        ...changeFor(partnerTerms),
        adoptedTerms: termsAdoptingPartnerTerms(local, partnerTerms)!,
      };
      const { error, stderr } = await settle(change, true);
      expect(error).toBeUndefined();
      expect(rowsIn(stderr)).toEqual([
        "  What is matched on: No change",
        "  What you send:",
        '    The description of the column "program" changes. Before: ' +
          '"first". After: "reworded".',
        "  What you receive:",
        "    With these terms, you will not receive these columns from your " +
          'partner: "notes".',
        "  Who gets the results: No change",
        "  Other terms:",
        `    The date of the terms changes. Before: "${local.date}". After: ` +
          '"2001-02-03".',
      ]);
      expect(readSpec(setup.config).linkageTerms).toEqual(change.adoptedTerms);
    });

    test("an unattended run as initiator states what the apply it names writes", async () => {
      const { partnerTerms, local } = partnerWith({
        send: [described("notes")],
        receive: [described("program")],
      });
      const { error } = await settle(
        {
          ...changeFor(partnerTerms),
          adoptedTerms: termsReceivingPartnerSend(local, partnerTerms)!,
        },
        false,
      );
      expect(
        buildErrorEvent(error, "prepare").termsChange?.summary,
      ).toMatchObject({
        sent: [
          'The description of the column "program" changes. Before: "first". ' +
            'After: "reworded".',
        ],
        other: [
          `The date of the terms changes. Before: "${local.date}". After: ` +
            '"2001-02-03".',
        ],
      });
    });
  });

  test("terms the configuration could not load under are refused without asking", async () => {
    saveConfig(setup.config, {
      ...readSpec(setup.config),
      includeOwnColumns: "disclosed",
    });
    const before = fs.readFileSync(setup.config, "utf8");
    const change = changeFor(setup.partnerTerms);
    const { payload: _payload, ...adopted } = change.adoptedTerms;
    const { error } = await settle(
      {
        ...change,
        adoptedTerms: {
          ...adopted,
          algorithm: "psi-c",
          linkageKeys: adopted.linkageKeys.slice(0, 1),
        },
      },
      true,
    );
    expect(promptConfirmMock).not.toHaveBeenCalled();
    expect(error).toBeInstanceOf(OperatorConfigError);
    expect((error as Error).message).toContain("include_own_columns");
    expect(exitCodeForError(error)).toBe(64);
    expect(classifyTerminalError(error, "prepare")).toBe("config");
    expect(fs.readFileSync(setup.config, "utf8")).toBe(before);
  });

  test("a change this run cannot continue under is written as a proposal without asking", async () => {
    const { error } = await settle(changeFor(setup.partnerTerms, false), true);
    expect(promptConfirmMock).not.toHaveBeenCalled();
    expect(error).toBeInstanceOf(OperatorConfigError);
    expect(fs.existsSync(termsProposalPath(setup.config))).toBe(true);
  });
});

describe("an unattended run", () => {
  test("refuses, writes the partner's terms beside the configuration, and names the command that applies them", async () => {
    const before = fs.readFileSync(setup.config, "utf8");
    const { error } = await settle(changeFor(setup.partnerTerms), false);
    expect(promptConfirmMock).not.toHaveBeenCalled();
    expect(error).toBeInstanceOf(OperatorConfigError);
    expect(exitCodeForError(error)).toBe(64);
    expect(classifyTerminalError(error, "prepare")).toBe("config");
    const proposal = termsProposalPath(setup.config);
    expect(proposal).toBe(path.join(setup.dir, "b.proposed-terms"));
    expect(failureCauseOf(error)).toEqual({
      kind: "terms-change-not-taken",
      reason: "unattended",
    });
    expect(
      renderFailureForOperator(error).split("alcove terms apply"),
    ).toHaveLength(2);
    expect(renderFailureForOperator(error).split("\n")).toEqual([
      "This run is not attended (no terminal on stdin), so it did not take " +
        "on your partner's linkage terms, wrote them beside the " +
        "configuration, and stopped before any linkage key or payload was sent.",
      `${CONFIGURED_TERMS_PLAN} To apply theirs, review and apply them:`,
      `  alcove terms apply --config-file=${pathAsShellWord(setup.config)} --key-file=${pathAsShellWord(setup.key)} ${pathAsShellWord(`@${proposal}`)}`,
    ]);
    expect(fs.readFileSync(setup.config, "utf8")).toBe(before);

    // The command the refusal names applies the proposal, answered at a
    // terminal.
    vi.mocked(promptConfirmOrClosed).mockResolvedValue("yes");
    const stdinIsTTY = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    Object.defineProperty(process.stdin, "isTTY", {
      value: true,
      configurable: true,
    });
    const exitSpy = captureProcessExit();
    const stdio = captureStdio();
    try {
      await applyHandler({
        _: ["terms", "apply"],
        $0: "alcove",
        "config-file": setup.config,
        "key-file": setup.key,
        "log-level": "info",
        args: [`@${proposal}`],
      } as unknown as Arguments);
    } finally {
      stdio.restore();
      exitSpy.mockRestore();
      if (stdinIsTTY !== undefined)
        Object.defineProperty(process.stdin, "isTTY", stdinIsTTY);
      else delete (process.stdin as { isTTY?: boolean }).isTTY;
    }
    const applied = readSpec(setup.config);
    expect(receivedColumns(applied)).toEqual(["notes", "county"]);

    // A re-run agrees on terms with the partner with nothing left to take on.
    const [connA, connB] = createMessagePipe();
    const ownTerms = termsStatingDeclaredPayloadSend(
      applied.linkageTerms,
      applied.metadata!,
    );
    const [partnerSide, ownSide] = await Promise.allSettled([
      exchangeTerms(connA, "initiator", setup.partnerTerms, 3),
      exchangeTerms(
        connB,
        "responder",
        ownTerms,
        3,
        undefined,
        undefined,
        true,
      ),
    ]);
    expect(partnerSide.status).toBe("fulfilled");
    expect(ownSide.status).toBe("fulfilled");
  });
});

describe("a first run whose partner does not send a column asked for", () => {
  const withoutNotes = (): TermsChange =>
    changeFor({ ...setup.partnerTerms, payload: { send: [] } });
  const NOT_RECEIVED =
    "    With these terms, you will not receive these columns from your " +
    'partner: "notes".\n';
  const applyLine = (): string =>
    `  alcove terms apply --config-file=${pathAsShellWord(setup.config)} --key-file=${pathAsShellWord(setup.key)} ${pathAsShellWord(`@${termsProposalPath(setup.config)}`)}`;

  test("an unattended run says how to receive it and how to go on without it", async () => {
    const { error, stderr } = await settle(withoutNotes(), false, "first-run");
    expect(stderr).toContain(NOT_RECEIVED);
    expect(stderr).not.toContain("no longer");
    expect(renderFailureForOperator(error).split("\n").slice(1)).toEqual([
      "Your partner does not send a column your terms ask for. To receive it, " +
        "ask your partner to send it, then both run the exchange again. To " +
        "go on without it, review and apply your partner's terms, then run " +
        "the exchange again:",
      applyLine(),
    ]);
    expect(renderFailureForOperator(error)).not.toContain("notes");
  });

  test("the question names going on without it, and a no says how to receive it", async () => {
    promptConfirmMock.mockResolvedValue(false);
    const { error, stderr } = await settle(withoutNotes(), true, "first-run");
    expect(stderr).toContain(
      "To receive that column, answer no and ask your partner to send it.",
    );
    expect(promptConfirmMock.mock.calls[0]?.[0]).toMatch(
      /^Accept your partner's terms without that column, write them to /,
    );
    expect(renderFailureForOperator(error)).toMatch(
      /\nYour partner does not send a column your terms ask for\. To receive it, ask your partner to send it, then both run the exchange again\. To go on without it, run the exchange again and answer yes\.$/,
    );
  });

  describe("and whose terms differ elsewhere too", () => {
    const legalAgreement = {
      reference: "DUA-2",
      purpose: "research",
      expirationDate: "2099-01-01",
    };
    const alsoAgreement = (): TermsChange =>
      changeFor({
        ...setup.partnerTerms,
        payload: { send: [] },
        legalAgreement,
      });
    const BOTH =
      "\nYour partner does not send a column your terms ask for, and other " +
      "terms differ too. To receive it, ask your partner to send it, then " +
      "both run the exchange again to review what still differs. To take on " +
      "your partner's terms without it, ";

    test("an unattended run states both", async () => {
      const { error } = await settle(alsoAgreement(), false, "first-run");
      expect(renderFailureForOperator(error)).toContain(
        `${BOTH}review and apply them, then run the exchange again:\n` +
          applyLine(),
      );
    });

    test("a no states both", async () => {
      promptConfirmMock.mockResolvedValue(false);
      const { error } = await settle(alsoAgreement(), true, "first-run");
      expect(renderFailureForOperator(error)).toContain(
        `${BOTH}run the exchange again and answer yes.`,
      );
    });

    test("a column sent beyond the terms counts as another difference", async () => {
      const { error } = await settle(
        changeFor({
          ...setup.partnerTerms,
          payload: { send: [{ name: "county" }] },
        }),
        false,
        "first-run",
      );
      expect(renderFailureForOperator(error)).toContain(BOTH);
    });

    test("a change the run cannot continue under takes the general step alone", async () => {
      const { error } = await settle(
        changeFor(
          {
            ...setup.partnerTerms,
            payload: { send: [] },
            linkageStrategy: "single-pass",
          },
          false,
        ),
        false,
        "first-run",
      );
      const rendered = renderFailureForOperator(error);
      expect(rendered).toContain(
        `\n${CONFIGURED_TERMS_PLAN} To apply theirs, review and apply them:\n`,
      );
      expect(rendered).not.toContain("does not send");
    });

    test("terms that would not load take the general step alone", async () => {
      saveConfig(setup.config, {
        ...readSpec(setup.config),
        includeOwnColumns: "disclosed",
      });
      const change = alsoAgreement();
      const { payload: _payload, ...adopted } = change.adoptedTerms;
      const { error } = await settle(
        {
          ...change,
          adoptedTerms: {
            ...adopted,
            algorithm: "psi-c",
            linkageKeys: adopted.linkageKeys.slice(0, 1),
          },
        },
        true,
        "first-run",
      );
      const rendered = renderFailureForOperator(error);
      expect(rendered).toContain(`\n${CONFIGURED_TERMS_PLAN}`);
      expect(rendered).not.toContain("does not send");
    });
  });

  test("a yes goes on without it", async () => {
    promptConfirmMock.mockResolvedValue(true);
    const { error } = await settle(withoutNotes(), true, "first-run");
    expect(error).toBeUndefined();
    expect(receivedColumns(readSpec(setup.config))).toEqual([]);
  });

  test("a later run shows the same difference and takes the general step", async () => {
    const { error, stderr } = await settle(withoutNotes(), false);
    expect(stderr).toContain(NOT_RECEIVED);
    expect(renderFailureForOperator(error)).toContain(
      `\n${CONFIGURED_TERMS_PLAN} To apply theirs, review and apply them:\n`,
    );
  });

  test("a first run whose partner sends every column takes the general step", async () => {
    const { error } = await settle(
      changeFor(setup.partnerTerms),
      false,
      "first-run",
    );
    expect(renderFailureForOperator(error)).toContain(
      `\n${CONFIGURED_TERMS_PLAN} To apply theirs, review and apply them:\n`,
    );
  });
});

describe.each(PASTING_SHELLS)(
  "the command a refusal prints, pasted into %s",
  (shell) => {
    test.each([
      ["in a folder whose name holds a space", "my exchange", "b"],
      ["with names that start with a dash", "dashed", "-b"],
    ])(
      "applies the proposal for files %s",
      async (_case, folder, name) => {
        const dir = path.join(setup.dir, folder);
        fs.mkdirSync(dir);
        fs.renameSync(setup.config, path.join(dir, `${name}.yaml`));
        fs.renameSync(setup.key, path.join(dir, `${name}.key`));
        const at = (file: string) =>
          name.startsWith("-") ? file : path.join(dir, file);
        const cwd = process.cwd();
        const alcove = recordingAlcove();
        const exitSpy = captureProcessExit();
        try {
          process.chdir(dir);
          setup = {
            ...setup,
            config: at(`${name}.yaml`),
            key: at(`${name}.key`),
          };
          const { error } = await settle(changeFor(setup.partnerTerms), false);
          const line = renderFailureForOperator(error).split("\n").at(-1)!;
          const args = alcove.paste(shell, line.trim(), { cwd: dir });
          const stdio = captureStdio();
          try {
            await buildCli([...args, "--consent-to-terms"]).parseAsync();
          } finally {
            stdio.restore();
          }
          expect(receivedColumns(readSpec(setup.config))).toEqual([
            "notes",
            "county",
          ]);
        } finally {
          process.chdir(cwd);
          exitSpy.mockRestore();
          alcove.remove();
        }
      },
      PASTING_TIMEOUT_MS,
    );
  },
);

// Windows refuses a path over 260 characters unless it is configured not to.
describe.skipIf(process.platform === "win32")(
  "a refusal that writes a proposal prints its command whole",
  () => {
    // macOS refuses a path over 1024 bytes, the temporary folder's included.
    test.each([
      ["over 300 characters long", "d".repeat(100), 3, true],
      ["over 700 characters long", "d".repeat(100), 7, false],
      [
        "over 300 characters long with a space and a quote",
        `it's ${"d".repeat(100)}`,
        3,
        true,
      ],
    ])(
      "for a configuration in a folder %s",
      async (_case, name, depth, continuable) => {
        const dir = path.join(setup.dir, ...Array<string>(depth).fill(name));
        fs.mkdirSync(dir, { recursive: true });
        const config = path.join(dir, "b.yaml");
        const key = path.join(dir, "b.key");
        fs.renameSync(setup.config, config);
        fs.renameSync(setup.key, key);
        setup = { ...setup, config, key };
        const word = (argument: string) =>
          name.includes("'")
            ? `'${argument.replaceAll("'", "'\\''")}'`
            : argument;
        const step =
          `${CONFIGURED_TERMS_PLAN} To apply theirs, review and apply them:\n` +
          `  alcove terms apply --config-file=${word(config)} --key-file=${word(key)} ${word(`@${termsProposalPath(config)}`)}`;

        const { error } = await settle(
          changeFor(setup.partnerTerms, continuable),
          false,
        );
        expect(renderFailureForOperator(error).endsWith(`\n${step}`)).toBe(
          true,
        );
        const event = buildErrorEvent(error, "run");
        expect(event.nextStep).toBe(step);
        expect(event.message.endsWith(`\n${step}`)).toBe(true);
      },
    );
  },
);

// --- A partner's deduplicate met at the terms exchange ----------------------

const psiLibrary = await PSI();

// The SSNs and dates of birth are ones the cleaning keeps, and the two parties'
// SSNs differ.
function rowsFor(metadata: Metadata, prefix: "a" | "b") {
  return ["Carol", "Elizabeth", `${prefix}-only`].map((first, i) => {
    const cells: Record<string, string> = {
      first_name: first,
      ssn: `${prefix === "a" ? "2" : "3"}2345678${i}`,
      dob: `1980-01-0${i + 1}`,
    };
    return Object.fromEntries(
      metadata.map(({ name }) => [
        name,
        cells[name] ?? `${prefix}-${name}-${i}`,
      ]),
    );
  });
}

// Agency B's run from its configuration, with the real handler, against
// Agency A's run under `partnerTerms`; B's frames are captured.
async function exchangeWithPartner(
  partnerTerms: LinkageTerms,
  interactive: boolean,
  flagIdentity?: string,
) {
  const [connA, connB] = createMessagePipe();
  const bSent: unknown[] = [];
  const capturingB: MessageConnection = {
    send: (m: unknown) => {
      bSent.push(m);
      return connB.send(m);
    },
    receive: (timeoutMs?: number) => connB.receive(timeoutMs),
    close: () => connB.close(),
    setInboundFrameCap: connB.setInboundFrameCap?.bind(connB),
  };
  const inFile = readSpec(setup.config);
  const spec =
    flagIdentity === undefined
      ? inFile
      : {
          ...inFile,
          linkageTerms: { ...inFile.linkageTerms, identity: flagIdentity },
        };
  const bMetadata = spec.metadata!;
  const bPrepared = prepareForExchange(
    spec,
    spec.linkageTerms.identity,
    rowsFor(bMetadata, "b"),
    bMetadata.map(({ name }) => name),
  );
  bPrepared.expectedPartnerDeduplicate = spec.expectedPartnerDeduplicate;
  const aPrepared = prepareForExchange(
    { metadata: setup.partnerMetadata, linkageTerms: partnerTerms },
    "Agency A",
    rowsFor(setup.partnerMetadata, "a"),
    setup.partnerMetadata.map(({ name }) => name),
  );
  const stdio = captureStdio();
  try {
    const [, bOutcome] = await Promise.allSettled([
      runExchange(connA, "initiator", aPrepared, { psiLibrary }),
      runExchange(capturingB, "responder", bPrepared, {
        psiLibrary,
        onTermsChange: termsChangeHandler({
          configPath: setup.config,
          configured: spec,
          fileIdentity: inFile.linkageTerms.identity,
          keyStore: fileKeyStore(setup.key),
          interactive,
          standing: "established",
          log: getLogger("exchange"),
        }),
      }),
    ]);
    return { bOutcome, bSent, stderr: stdio.stderrWrites.join("") };
  } finally {
    stdio.restore();
  }
}

describe("a yes in a run given a name for itself alone", () => {
  test.each([
    {
      name: "keeps the name the file states",
      stated: "Agency B",
      flag: "Flag Name",
    },
    {
      name: "adds no name to a file that states none",
      stated: undefined,
      flag: "Flag Name",
    },
    {
      name: "keeps the file's name where no name is given",
      stated: "Agency B",
      flag: undefined,
    },
  ])("$name", async ({ stated, flag }) => {
    const spec = readSpec(setup.config);
    const { identity: _identity, ...unnamed } = spec.linkageTerms;
    saveConfig(setup.config, {
      ...spec,
      linkageTerms:
        stated === undefined ? unnamed : { ...unnamed, identity: stated },
    });
    promptConfirmMock.mockResolvedValue(true);
    const { bOutcome, bSent } = await exchangeWithPartner(
      setup.partnerTerms,
      true,
      flag,
    );
    expect(promptConfirmMock).toHaveBeenCalledOnce();
    expect(bOutcome.status).toBe("fulfilled");
    const written = readSpec(setup.config).linkageTerms;
    expect(written.identity).toBe(stated);
    expect("identity" in written).toBe(stated !== undefined);
    expect(written.payload?.receive?.map(({ name }) => name)).toEqual([
      "notes",
      "county",
    ]);
    const sentNames = bSent.flatMap((m) =>
      typeof m === "object" && m !== null && "linkageTerms" in m
        ? [(m.linkageTerms as LinkageTerms).identity]
        : [],
    );
    expect(sentNames).toEqual([flag ?? stated]);
  });
});

describe("a partner that changes its deduplicate", () => {
  for (const interactive of [true, false])
    for (const changesColumns of [false, true])
      test(`is refused and written as a proposal (${interactive ? "attended" : "unattended"}, ${changesColumns ? "with" : "without"} a column change)`, async () => {
        promptConfirmMock.mockResolvedValue(true);
        const before = fs.readFileSync(setup.config, "utf8");
        const partnerTerms: LinkageTerms = {
          ...(changesColumns
            ? setup.partnerTerms
            : {
                ...setup.partnerTerms,
                payload: { send: [{ name: "notes" }] },
              }),
          deduplicate: true,
        };
        if (!changesColumns)
          setup.partnerMetadata = setup.partnerMetadata.map((column) =>
            column.name === "county"
              ? { ...column, isPayload: false, role: "ignored" as const }
              : column,
          );
        const { bOutcome, bSent, stderr } = await exchangeWithPartner(
          partnerTerms,
          interactive,
        );
        expect(bOutcome.status).toBe("rejected");
        const error = (bOutcome as PromiseRejectedResult).reason as Error;
        expect(error).toBeInstanceOf(OperatorConfigError);
        expect(exitCodeForError(error)).toBe(64);
        expect(error.message).toBe(
          "Your partner's linkage terms differ from yours, so this run saved " +
            "theirs beside the configuration and stopped before any of your " +
            "records were sent.",
        );
        expect(failureCauseOf(error)).toEqual({
          kind: "terms-change-not-taken",
          reason: "not-continuable",
        });
        expect(renderFailureForOperator(error)).toContain(
          "\n  alcove terms apply ",
        );
        expect(promptConfirmMock).not.toHaveBeenCalled();
        expect(stderr).toContain(
          "    Your partner's duplicate setting changes. Before: no more " +
            "than one of your partner's records matches one of yours. After: " +
            "several of your partner's records can match one of yours.\n",
        );
        expect(fs.existsSync(termsProposalPath(setup.config))).toBe(true);
        expect(fs.readFileSync(setup.config, "utf8")).toBe(before);
        expect(readSpec(setup.config).expectedPartnerDeduplicate).toBe(false);
        expect(
          bSent.every(
            (m) =>
              typeof m === "object" &&
              m !== null &&
              ("linkageTerms" in m || "decision" in m),
          ),
        ).toBe(true);
      });
});

describe("a configuration whose linkage_terms another key aliases", () => {
  // The terms change is written inside the terms exchange, so a write the
  // anchor refuses stops the run before any linkage key or payload moves.
  function anchorTerms(): string {
    const text = fs
      .readFileSync(setup.config, "utf8")
      .replace(/^linkage_terms:$/m, "linkage_terms: &t")
      .concat("about:\n  copy: *t\n");
    expect(text).toContain("linkage_terms: &t\n");
    fs.writeFileSync(setup.config, text);
    return text;
  }

  const onlyTermsFrames = (sent: unknown[]) =>
    sent.every(
      (m) =>
        typeof m === "object" &&
        m !== null &&
        ("linkageTerms" in m || "decision" in m),
    );

  test("refuses a changed term the operator would accept, before any payload frame", async () => {
    promptConfirmMock.mockResolvedValue(true);
    const text = anchorTerms();
    const { bOutcome, bSent } = await exchangeWithPartner(
      setup.partnerTerms,
      true,
    );
    expect(bOutcome.status).toBe("rejected");
    const error = (bOutcome as PromiseRejectedResult).reason as Error;
    expect(exitCodeForError(error)).toBe(64);
    expect(error.message).toContain(
      "uses a YAML anchor, alias, or merge key for linkage_terms at line " +
        `${text.split("\n").indexOf("linkage_terms: &t") + 1}, so alcove ` +
        "does not change it.",
    );
    expect(promptConfirmMock).not.toHaveBeenCalled();
    expect(onlyTermsFrames(bSent)).toBe(true);
    expect(fs.readFileSync(setup.config, "utf8")).toBe(text);
  });

  test("runs where the partner changes nothing", async () => {
    setup.partnerMetadata = setup.partnerMetadata.map((column) =>
      column.name === "county"
        ? { ...column, isPayload: false, role: "ignored" as const }
        : column,
    );
    const text = anchorTerms();
    const { bOutcome, bSent } = await exchangeWithPartner(
      { ...setup.partnerTerms, payload: { send: [{ name: "notes" }] } },
      true,
    );
    expect(bOutcome.status).toBe("fulfilled");
    expect(promptConfirmMock).not.toHaveBeenCalled();
    expect(onlyTermsFrames(bSent)).toBe(false);
    expect(fs.readFileSync(setup.config, "utf8")).toBe(text);
  });
});

describe("the event stream's error event", () => {
  const COUNTY =
    'With these terms, you also receive these columns from your partner: "county".';
  const summaryOf = (parts: Record<string, string[]>) => ({
    added: [],
    removed: [],
    changed: [],
    sent: [],
    received: [],
    results: [],
    other: [],
    ...parts,
  });

  test("states the change a refused run wrote as a proposal", async () => {
    const { error } = await settle(changeFor(setup.partnerTerms), false);
    expect(buildErrorEvent(error, "prepare").termsChange).toEqual({
      proposalWritten: true,
      received: { added: ["county"], removed: [] },
      otherTerms: [],
      summary: summaryOf({ received: [COUNTY] }),
    });
  });

  test("states a change declined at the prompt, with no proposal written", async () => {
    promptConfirmMock.mockResolvedValue(false);
    const { error } = await settle(changeFor(setup.partnerTerms), true);
    expect(buildErrorEvent(error, "prepare").termsChange).toMatchObject({
      proposalWritten: false,
      received: { added: ["county"], removed: [] },
      summary: summaryOf({ received: [COUNTY] }),
    });
  });

  test("states a change the library refused before anything was written, escaped", () => {
    const refusal = new TermsChangeRefusedError("linkage terms differ", {
      received: { added: ["a\u202eb"], removed: [] },
      sent: undefined,
      partnerDeduplicate: { expected: false, presented: true },
      otherTerms: ["algorithm mismatch"],
    });
    expect(buildErrorEvent(refusal, "prepare").termsChange).toEqual({
      proposalWritten: false,
      received: { added: ["a\\u202eb"], removed: [] },
      partnerDeduplicate: { expected: false, presented: true },
      otherTerms: ["algorithm mismatch"],
    });
  });

  test("states that the partner's deduplicate is on where this party holds it to no value", async () => {
    const { error } = await settle(
      changeFor({ ...setup.partnerTerms, deduplicate: true }),
      false,
    );
    expect(buildErrorEvent(error, "prepare").termsChange).toEqual({
      proposalWritten: true,
      received: { added: ["county"], removed: [] },
      partnerDeduplicateOn: true,
      otherTerms: [],
      summary: summaryOf({
        received: [COUNTY],
        other: [
          "Your partner's duplicate setting changes. Before: no more than one " +
            "of your partner's records matches one of yours. After: several " +
            "of your partner's records can match one of yours.",
        ],
      }),
    });
  });

  test.each([
    { standing: "first-run", stated: { firstRun: true } },
    { standing: "established", stated: { firstRun: false } },
    { standing: undefined, stated: {} },
  ] as const)(
    "states whether the run is a first one where the run knew: $standing",
    async ({ standing, stated }) => {
      const { error } = await settle(changeFor(setup.partnerTerms), false);
      if (standing !== undefined) markTermsStanding(error as object, standing);
      expect(buildErrorEvent(error, "prepare").termsChange).toEqual({
        proposalWritten: true,
        ...stated,
        received: { added: ["county"], removed: [] },
        otherTerms: [],
        summary: summaryOf({ received: [COUNTY] }),
      });
    },
  );

  test("has no terms change on any other failure", () => {
    expect(
      "termsChange" in buildErrorEvent(new OperatorConfigError("x"), "prepare"),
    ).toBe(false);
  });
});

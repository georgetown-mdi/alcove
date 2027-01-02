import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Arguments } from "yargs";
import {
  TERMS_SUMMARY_PART_MAX_LENGTH,
  TERMS_SUMMARY_PARTS,
  termsSummaryFromUntrusted,
  termsSummarySentenceLength,
} from "@alcove/cli-contract";
import type { TermsSummaryOutput } from "@alcove/cli-contract";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { PART_NOT_SHOWN } from "@alcove/consent/termsChangeSummary";
import { termsChangeRows } from "@alcove/consent/termsChangeRows";
import {
  TERMS_CHANGE_CASES,
  inCommandLineWords,
} from "@alcove/consent/testing/termsChangeCases";
import type { TermsChangeCase } from "@alcove/consent/testing/termsChangeCases";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import { encodeTermsUpdate } from "@alcove/exchange-file/termsUpdate";
import { validateCompatibility } from "@alcove/exchange/linkageTermsNegotiation";
import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import { getLogger } from "@alcove/untrusted-text/logger";
import {
  DISPLAY_TRUNCATION_MARKER,
  WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";

vi.mock("../../src/util/prompt", async () => {
  const actual = await vi.importActual<typeof import("../../src/util/prompt")>(
    "../../src/util/prompt",
  );
  return { ...actual, promptConfirmOrClosed: vi.fn() };
});

import { handler as applyHandler } from "../../src/commands/apply";
import { saveConfig } from "../../src/config";
import { buildErrorEvent } from "../../src/eventStream";
import { saveKeyFile } from "../../src/keyFile";
import { fileKeyStore } from "../../src/keyStore";
import { termsChangeHandler } from "../../src/termsChange";
import { termsSummaryOutput } from "../../src/termsSummary";
import { promptConfirmOrClosed } from "../../src/util/prompt";
import { captureProcessExit } from "../exitCapture";
import { captureStdio } from "../loggingTestSupport";

let dir: string;
let config: string;
let key: string;
let secret: string;
let stdinIsTTY: PropertyDescriptor | undefined;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-terms-summary-"));
  config = path.join(dir, "alcove.yaml");
  key = path.join(dir, ".alcove.key");
  secret = generateSharedSecret();
  saveKeyFile(key, { sharedSecret: secret });
  vi.mocked(promptConfirmOrClosed).mockReset().mockResolvedValue("no");
  stdinIsTTY = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  Object.defineProperty(process.stdin, "isTTY", {
    value: true,
    configurable: true,
  });
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  if (stdinIsTTY !== undefined)
    Object.defineProperty(process.stdin, "isTTY", stdinIsTTY);
  else delete (process.stdin as { isTTY?: boolean }).isTTY;
});

const inEveryPart = (sentences: TermsChangeCase["sentences"]) =>
  Object.fromEntries(
    TERMS_SUMMARY_PARTS.map((part) => [
      part,
      (sentences[part] ?? []).map(inCommandLineWords),
    ]),
  ) as TermsSummaryOutput;

/** The lines a terminal shows `sentences` on, below the heading. */
const terminalLines = (sentences: TermsChangeCase["sentences"]): string[] =>
  termsChangeRows(inEveryPart(sentences)).flatMap(({ label, values, muted }) =>
    values === undefined
      ? [`  ${label}: ${muted}`]
      : [`  ${label}:`, ...values.map((line) => `    ${line}`)],
  );

/** The indented lines after the one holding `heading`, each without what the log
 * puts before a line. */
function linesUnder(stderr: string, heading: string): string[] {
  const lines = stderr.split("\n");
  const at = lines.findIndex((line) => line.includes(heading));
  expect(at).not.toBe(-1);
  const logged = lines[at]!.indexOf(heading);
  const after = lines.slice(at + 1).map((line) => line.slice(logged));
  return after.slice(
    0,
    after.findIndex((line) => !line.startsWith("  ")),
  );
}

async function apply(
  partnerTerms: TermsChangeCase["partnerTerms"],
  extra: Record<string, unknown> = {},
): Promise<{ stdout: string; stderr: string; exit: string | undefined }> {
  const update = await encodeTermsUpdate(
    { linkageTerms: partnerTerms },
    secret,
  );
  const exitSpy = captureProcessExit();
  const stdio = captureStdio();
  let exit: string | undefined;
  try {
    await applyHandler({
      _: ["terms", "apply"],
      $0: "alcove",
      args: [update],
      "config-file": config,
      "key-file": key,
      "log-level": "info",
      ...extra,
    } as unknown as Arguments);
  } catch (error) {
    exit = error instanceof Error ? error.message : String(error);
  } finally {
    stdio.restore();
    exitSpy.mockRestore();
  }
  return {
    stdout: stdio.stdoutWrites.join(""),
    stderr: stdio.stderrWrites.join(""),
    exit,
  };
}

/** What a run under `configured` that meets `partnerTerms` shows and is
 * refused with. */
async function stoppedRun(
  configured: TermsChangeCase["configured"] &
    Pick<ExchangeSpec, "standardization">,
  partnerTerms: TermsChangeCase["partnerTerms"],
): Promise<{ stderr: string; refusal: unknown }> {
  const handler = termsChangeHandler({
    configPath: config,
    configured,
    fileIdentity: configured.linkageTerms.identity,
    keyStore: fileKeyStore(key),
    interactive: false,
    standing: "established",
    log: getLogger("exchange"),
  });
  const stdio = captureStdio();
  const refusal: unknown = await handler({
    delta: validateCompatibility(configured.linkageTerms, partnerTerms).delta,
    partnerTerms,
    adoptedTerms: deriveAcceptedLinkageTerms(partnerTerms, "Agency B"),
    continuable: false,
  })
    .catch((error: unknown) => error)
    .finally(() => stdio.restore());
  return { stderr: stdio.stderrWrites.join(""), refusal };
}

describe.each(TERMS_CHANGE_CASES)(
  "$change",
  ({ configured, partnerTerms, sentences }) => {
    beforeEach(() => {
      saveConfig(config, {
        connection: { channel: "filedrop", path: "/mnt/b" },
        ...configured,
      });
    });

    test("alcove terms apply shows the shared sentences", async () => {
      const { stderr } = await apply(partnerTerms);
      expect(linesUnder(stderr, "Changes this update makes to ")).toEqual(
        terminalLines(sentences),
      );
    });

    test("--dry-run prints them as JSON, which its readers take whole", async () => {
      const { stdout, exit } = await apply(partnerTerms, { "dry-run": true });
      expect(exit).toBeUndefined();
      const { summary } = JSON.parse(stdout) as { summary: unknown };
      expect(summary).toEqual(inEveryPart(sentences));
      expect(termsSummaryFromUntrusted(summary)).toEqual(summary);
    });

    test("a run stopped by the change shows only what differs, and its error event states them whole", async () => {
      const { stderr, refusal } = await stoppedRun(configured, partnerTerms);
      const lines = linesUnder(stderr, STOPPED_HEADING);
      expect(lines).not.toHaveLength(0);
      const listed = lines.join("\n");
      expect(listed).not.toContain("No change");
      expect(listed).not.toMatch(/You already send them|You send these/);
      for (const part of ["added", "removed", "changed"] as const)
        for (const sentence of sentences[part] ?? [])
          expect(lines).toContain(`    ${sentence}`);
      expect(buildErrorEvent(refusal, "prepare").termsChange?.summary).toEqual(
        inEveryPart(sentences),
      );
    });
  },
);

const STOPPED_HEADING = "Your partner's linkage terms differ from those in ";

describe("what a run stopped by a change, which asks nothing, lists", () => {
  const { configured } = TERMS_CHANGE_CASES[0]!;
  const own = configured.linkageTerms;
  const partner = {
    ...own,
    identity: "Agency A",
    payload: { send: own.payload?.receive, receive: own.payload?.send },
  };

  test.each([
    {
      term: "the strategy",
      partnerTerms: { ...partner, linkageStrategy: "single-pass" as const },
      lines: [
        "  Other terms:",
        "    You chose one key at a time (cascade), and your partner chose all keys at once (single-pass).",
      ],
    },
    {
      term: "who receives the results",
      partnerTerms: {
        ...partner,
        output: { expectsOutput: true, shareWithPartner: false },
        payload: { receive: own.payload?.send },
      },
      lines: [
        "  What you receive:",
        '    You expect the column "notes", and your partner does not send it.',
        "  Who gets the results:",
        "    You expect the results, and your partner does not give them to you.",
      ],
    },
    {
      term: "the columns sent",
      partnerTerms: {
        ...partner,
        payload: { ...partner.payload, receive: [{ name: "county" }] },
      },
      lines: [
        "  What you send:",
        '    You do not send the column "county", and your partner expects it; you send the column "program", and your partner does not expect it.',
      ],
    },
    {
      term: "the legal agreement",
      partnerTerms: { ...partner, legalAgreement: { reference: "MOU-7" } },
      lines: [
        "  Other terms:",
        "    Your partner has a legal agreement but you do not.",
      ],
    },
  ])(
    "$term, in the words the partner's run says it in",
    async ({ partnerTerms, lines }) => {
      const { stderr } = await stoppedRun(configured, partnerTerms);
      expect(linesUnder(stderr, STOPPED_HEADING)).toEqual(lines);
    },
  );

  test("the partner's text, escaped and cut", async () => {
    const receive = Array.from({ length: 200 }, (_, at) => ({
      name: `\u00e9"${at}_${"x".repeat(50)}`,
    }));
    const { stderr } = await stoppedRun(configured, {
      ...partner,
      payload: { ...partner.payload, receive },
    });
    const [, line] = linesUnder(stderr, STOPPED_HEADING);
    expect(line).toMatch(
      /^ {4}You do not send the columns "\\xe9""0_x{50}", "\\xe9""100_/,
    );
    expect(line!.length).toBeLessThan(WARNING_MESSAGE_MAX_DISPLAY_LENGTH + 50);
    expect(line!.endsWith(DISPLAY_TRUNCATION_MARKER)).toBe(true);
  });
});

test("a run stopped by the change says what applying does to the configuration's cleaning, as the apply does", async () => {
  const { configured, partnerTerms } = TERMS_CHANGE_CASES[0]!;
  const [field, ...rest] = configured.linkageTerms.linkageFields;
  const cleaned = {
    ...configured,
    standardization: [{ output: field!.name, input: "x", steps: [] }],
  };
  const dropping = {
    ...partnerTerms,
    linkageFields: [{ name: "zip", type: "zip_code" as const }, ...rest],
    linkageKeys: [{ name: "ZIP", elements: [{ field: "zip" }] }],
  };
  const removed =
    `The new terms do not have linkage field "${field!.name}", so its entry ` +
    "in your standardization block is removed.";
  saveConfig(config, {
    connection: { channel: "filedrop", path: "/mnt/b" },
    ...cleaned,
  });

  const { stderr, refusal } = await stoppedRun(cleaned, dropping);
  expect(stderr).toContain(removed);
  const stopped = buildErrorEvent(refusal, "prepare").termsChange?.summary;
  expect(stopped?.changed[0]).toBe(removed);

  const { stdout } = await apply(dropping, { "dry-run": true });
  const { summary } = JSON.parse(stdout) as { summary: TermsSummaryOutput };
  expect(stopped).toEqual(summary);
});

// Accented letters, each shown as an escape: an update is too short to hold
// as many columns in plain ones.
describe("more columns than the JSON has room for", () => {
  const columns = Array.from({ length: 200 }, (_, at) => ({
    name: `column_${at}`,
    description: "\u00e9".repeat(80),
  }));
  const names = columns.map(({ name }) => `"${name}"`).join(", ");
  const { configured, partnerTerms } = TERMS_CHANGE_CASES[0]!;

  const partnerSending = (send: typeof columns) => ({
    ...partnerTerms,
    payload: { ...partnerTerms.payload, send },
  });

  test("described at length: all are named in the JSON, and described on the terminal alone", async () => {
    saveConfig(config, {
      connection: { channel: "filedrop", path: "/mnt/b" },
      ...configured,
    });
    const { stderr } = await apply(partnerSending(columns));
    expect(stderr).toContain(
      `"column_199" (described as "${"\\xe9".repeat(80)}").`,
    );
    const { stdout } = await apply(partnerSending(columns), {
      "dry-run": true,
    });
    const { summary } = JSON.parse(stdout) as { summary: TermsSummaryOutput };
    expect(summary.received[0]).toBe(
      "With these terms, you also receive these columns from your partner: " +
        `${names}. ${PART_NOT_SHOWN}`,
    );
    expect(termsSummaryFromUntrusted(summary)).toEqual(summary);
  });

  test("with long names: as many are named as fit, and the rest counted", async () => {
    saveConfig(config, {
      connection: { channel: "filedrop", path: "/mnt/b" },
      ...configured,
    });
    const long = Array.from({ length: 300 }, (_, at) => ({
      name: `${at}_${"\u00e9".repeat(50)}`,
      description: "x",
    }));
    const { stderr } = await apply(partnerSending(long));
    expect(stderr).toContain('"299_');
    const { stdout } = await apply(partnerSending(long), { "dry-run": true });
    const { summary } = JSON.parse(stdout) as { summary: TermsSummaryOutput };
    const [line] = summary.received;
    const more = Number(/, and (\d+) more\. /.exec(line!)![1]);
    expect(line!.match(/"\d+_[^"]+"/g)).toHaveLength(300 - more);
    expect(more).toBeLessThan(100);
    expect(line!.endsWith(` ${PART_NOT_SHOWN}`)).toBe(true);
    expect(termsSummaryFromUntrusted(summary)).toEqual(summary);
  });
});

describe("the summary in the command line's JSON", () => {
  const withAdded = (added: string[]) => ({
    ...inEveryPart({}),
    added: added as Displayable[],
    differs: true,
  });
  const lengthOf = (sentences: readonly string[]) =>
    sentences.reduce((sum, one) => sum + termsSummarySentenceLength(one), 0);

  test("holds every sentence of a part at the bound", () => {
    const half = TERMS_SUMMARY_PART_MAX_LENGTH / 2;
    const added = ["a".repeat(half - 3), "b".repeat(half - 3)];
    expect(lengthOf(added)).toBe(TERMS_SUMMARY_PART_MAX_LENGTH);
    expect(termsSummaryOutput(withAdded(added)).added).toEqual(added);
  });

  test("says so where a part is over the bound, and stays one a reader takes", () => {
    const added = ["short", "x".repeat(TERMS_SUMMARY_PART_MAX_LENGTH), "last"];
    const output = termsSummaryOutput(withAdded(added));
    expect(output.added).toEqual(["short", "last", PART_NOT_SHOWN]);
    expect(termsSummaryFromUntrusted(output)).toEqual(output);

    const many = termsSummaryOutput(
      withAdded(Array.from({ length: 20_000 }, (_, at) => `column ${at}`)),
    );
    expect(many.added.at(-1)).toBe(PART_NOT_SHOWN);
    expect(lengthOf(many.added)).toBeLessThanOrEqual(
      TERMS_SUMMARY_PART_MAX_LENGTH,
    );
    expect(termsSummaryFromUntrusted(many)).toEqual(many);
  });
});

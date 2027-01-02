import fs from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";

import logLibrary from "loglevel";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  inferMetadata,
  inferredRecordIdentifierStatement,
} from "@alcove/linkage-terms/metadata";
import {
  CONSENT_FACTS,
  COUNT_ONLY_DECLARED_STRATEGY_STATEMENT,
  COUNT_ONLY_DISCLOSURE_STATEMENT,
  DEDUPLICATE_PARTNER_DECLARED_DISCLOSURE_STATEMENT,
  DEDUPLICATE_PARTNER_DECLARED_SIDE_NOTE,
  LESS_CERTAIN_KEY_COPY,
  missingFieldConditionStatement,
  ONE_FIELD_KEY_COPY,
  SELF_AUTHORED_EXCHANGE_FACTS,
} from "@alcove/consent/consentFacts";
import { linkageStrategyWithValue } from "@alcove/consent/termsSettingLabels";
import { resolveExchangeInputs } from "@alcove/exchange/exchange";
import { summarizeInvitation } from "@alcove/consent/invitationSummary";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { getLogger, setDiagnosticSink } from "@alcove/untrusted-text/logger";
import {
  COUNT_ONLY_PROBE_TERMS,
  consentRepresentationProbes,
} from "@alcove/consent/testing/linkageTermConsentCoverage";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";
import type {
  ExchangeDataSpec,
  PreparedExchange,
} from "@alcove/exchange/exchange";
import type { ConsentFact } from "@alcove/consent/consentFacts";

import { prepareDataset } from "../../src/commands/exchange";
import {
  disclosureDestination,
  disclosureDigest,
  displayExchangeDisclosure,
  displayZeroSetupDisclosure,
  lastRecordedDisclosureDigest,
  renderExchangeDisclosure,
} from "../../src/exchangeDisclosure";
import {
  LESS_CERTAIN_REMEDY,
  logDecisionFacts,
  ONE_FIELD_NOTE_LABEL,
} from "../../src/invitationDisplay";
import type { ProtocolConnectionConfig } from "../../src/protocol";
import { configureLogFile } from "../../src/util/logging";
import {
  captureStdio,
  snapshotDiagnosticSinkAndLevel,
} from "../loggingTestSupport";
import { streamOf, ttyStream, withStdin } from "../stdinStream";

snapshotDiagnosticSinkAndLevel();

const TEST_CONNECTION: ProtocolConnectionConfig = {
  channel: "filedrop",
  path: "/tmp/alcove-test-exchange",
};

const DISCLOSURE_HEADING = "What this exchange sends and matches on:";

/** Terms of the shape two parties author from their own files: no invitation
 * between them, so nothing here was adopted from a partner's proposal. */
const localTerms: LinkageTerms = {
  version: "1.0.0",
  identity: "County Health",
  date: "2026-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: true },
  deduplicate: false,
  linkageFields: [
    { name: "first_name", type: "first_name" },
    { name: "last_name", type: "last_name" },
  ],
  linkageKeys: [
    {
      name: "FN_LN",
      elements: [{ field: "first_name" }, { field: "last_name" }],
    },
  ],
};

function metadataDisclosing(columns: string[]): Metadata {
  return [
    {
      name: "first_name",
      type: "first_name",
      role: "linkage",
      isPayload: false,
    },
    { name: "last_name", type: "last_name", role: "linkage", isPayload: false },
    ...columns.map((name) => ({
      name,
      type: "other" as const,
      role: "payload" as const,
      isPayload: true,
    })),
  ];
}

/** Every line {@link renderExchangeDisclosure} emits for `terms`, on `run`. */
function rendered(
  terms: LinkageTerms,
  columns: string[] = [],
  run: "quickExchange" | "configuredExchange" = "configuredExchange",
): string[] {
  const lines: string[] = [];
  renderExchangeDisclosure(
    (line) => lines.push(line),
    terms,
    metadataDisclosing(columns),
    ["first_name", "last_name", ...columns],
    undefined,
    run,
  );
  return lines;
}

let dir: string;
let input: string;
let logged: string[];
let promptWrites: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-exchange-disclosure-"));
  input = path.join(dir, "in.csv");
  fs.writeFileSync(input, "first_name,last_name,diagnosis\nAda,Lovelace,A\n");
  logged = [];
  promptWrites = "";
  setDiagnosticSink((_method, _prefix, args) => {
    logged.push(args.map((arg) => String(arg)).join(" "));
  });
  logLibrary.getLogger("exchange").setLevel("info");
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/**
 * Prepare a dataset from `spec` over the CSV above, collecting both channels a
 * consent surface can land on. `interactive` decides only whether a terminal is
 * attached, which is what the display must not read. Standard error is captured
 * rather than left to reach the runner's own output: the display writes there,
 * where the confirmation beside it asks.
 *
 * `logFile` is the resolved `--log-file` a surface reads to decide whether the
 * run's record is somewhere else and owed a copy; installing the sink that
 * writes the file is the caller's.
 */
async function prepare(
  spec: ExchangeDataSpec,
  interactive: boolean,
  logFile?: string,
): Promise<unknown> {
  const stdio = captureStdio();
  try {
    return await withStdin(interactive ? ttyStream() : streamOf(""), () =>
      prepareDataset(
        spec,
        "County Health",
        input,
        logFile,
        TEST_CONNECTION,
      ).then(
        () => undefined,
        (e: unknown) => e,
      ),
    );
  } finally {
    promptWrites = stdio.stderrWrites.join("");
    stdio.restore();
  }
}

/** Everything the last {@link prepare} put in front of the operator, on either
 * channel: the prompt stream a consent surface prints on, and the diagnostic
 * log a run with no `--log-file` routes the rest of its output to. */
function shownToOperator(): string {
  return [...logged, promptWrites].join("\n");
}

// --- A locally authored configuration ----------------------------------------

test("a two-config run shows what it sends and what it matches on", async () => {
  // No invitation was accepted here, so nothing has ever shown this operator
  // the terms their own file commits them to, nor the columns their metadata
  // declares as sent.
  expect(
    await prepare(
      { linkageTerms: localTerms, metadata: metadataDisclosing(["diagnosis"]) },
      true,
    ),
  ).toBe(undefined);
  const output = shownToOperator();
  expect(output).toContain(DISCLOSURE_HEADING);
  expect(output).toContain("columns you will send (enforced):");
  expect(output).toContain("\n    - diagnosis");
  expect(output).toContain("you will receive the result (enforced): yes");
  expect(output).toContain(
    "your partner will receive the result (enforced): yes",
  );
  expect(output).toContain("PSI algorithm (enforced): psi");
  expect(output).toContain(
    "How keys are tried (enforced): One key at a time (cascade)",
  );
  expect(output).toContain(
    "duplicate matches (enforced): no more than one of your records matches a single one of your partner's",
  );
  expect(output).toContain("matched on (enforced): first name, last name");
  expect(output).toContain("linkage keys (enforced):");
  expect(output).toContain("    - FN_LN: first name - last name");
});

test("a run with no terminal to ask on shows the same lines, and asks nothing", async () => {
  // The scheduled run is the one the display exists for: it discloses exactly
  // as much as an attended one, and there is nothing to answer either way.
  expect(await prepare({ linkageTerms: localTerms }, true)).toBe(undefined);
  const attended = promptWrites;
  expect(await prepare({ linkageTerms: localTerms }, false)).toBe(undefined);
  expect(promptWrites).toBe(attended);
  expect(promptWrites).toContain(DISCLOSURE_HEADING);
});

test("a log level that drops diagnostics still shows the display", async () => {
  // The only account this party gets of what its run discloses. An operator who
  // quieted the run's diagnostics quieted its progress reporting, not the one
  // surface stating what leaves their machine.
  logLibrary.getLogger("exchange").setLevel("warn");
  expect(
    await prepare(
      { linkageTerms: localTerms, metadata: metadataDisclosing(["diagnosis"]) },
      false,
    ),
  ).toBe(undefined);
  expect(logged).toEqual([]);
  expect(promptWrites).toContain(DISCLOSURE_HEADING);
  expect(promptWrites).toContain("columns you will send (enforced):");
  expect(promptWrites).toContain("\n    - diagnosis");
});

test("a log file keeps the display at a level that drops diagnostics", async () => {
  // The same quieted run, with the record kept somewhere the operator is not
  // watching: the copy docs/CLI.md promises is the whole value of --log-file on
  // an unattended run, so a level that leaves the print intact may not leave the
  // file empty.
  logLibrary.getLogger("exchange").setLevel("warn");
  const logFile = path.join(dir, "run.log");
  const sink = configureLogFile(logFile);
  try {
    expect(
      await prepare(
        {
          linkageTerms: localTerms,
          metadata: metadataDisclosing(["diagnosis"]),
        },
        false,
        logFile,
      ),
    ).toBe(undefined);
  } finally {
    sink.close();
  }
  const kept = fs.readFileSync(logFile, "utf8");
  expect(kept).toContain(DISCLOSURE_HEADING);
  expect(kept).toContain("columns you will send (enforced):");
  expect(kept).toContain("    - diagnosis");
});

// --- A scheduled run whose display has not changed ----------------------------

/**
 * Prepare `spec` with `--log-file` at `logFile`, the sink installed around the
 * run as a command handler installs it.
 */
async function prepareLogged(
  spec: ExchangeDataSpec,
  interactive: boolean,
  logFile: string,
): Promise<void> {
  const sink = configureLogFile(logFile);
  try {
    expect(await prepare(spec, interactive, logFile)).toBe(undefined);
  } finally {
    sink.close();
  }
}

function occurrences(text: string, fragment: string): number {
  return text.split(fragment).length - 1;
}

test("an unattended run whose display matches the log's last one writes it to the log alone", async () => {
  // Cron mails whatever reaches stderr: the same display every night teaches
  // its owner to skip the mail, so only a change reaches it.
  const logFile = path.join(dir, "run.log");
  const spec = {
    linkageTerms: localTerms,
    metadata: metadataDisclosing(["diagnosis"]),
  };
  await prepareLogged(spec, false, logFile);
  expect(promptWrites).toContain(DISCLOSURE_HEADING);

  await prepareLogged(spec, false, logFile);
  expect(promptWrites).toBe("");
  const kept = fs.readFileSync(logFile, "utf8");
  expect(occurrences(kept, DISCLOSURE_HEADING)).toBe(2);
  expect(occurrences(kept, "Disclosure digest: sha256:")).toBe(2);
});

test("an unattended run whose display changed prints it again", async () => {
  const logFile = path.join(dir, "run.log");
  await prepareLogged(
    { linkageTerms: localTerms, metadata: metadataDisclosing(["diagnosis"]) },
    false,
    logFile,
  );
  await prepareLogged({ linkageTerms: localTerms }, false, logFile);
  expect(promptWrites).toContain(DISCLOSURE_HEADING);
  expect(promptWrites).toContain("columns you will send (enforced):");
});

test("an attended run prints the display even when the log already holds it", async () => {
  const logFile = path.join(dir, "run.log");
  await prepareLogged({ linkageTerms: localTerms }, false, logFile);
  await prepareLogged({ linkageTerms: localTerms }, true, logFile);
  expect(promptWrites).toContain(DISCLOSURE_HEADING);
});

test("a run whose log level keeps no copy prints the display every time", async () => {
  // At error the log records none of the display, so writing it to the log
  // alone would show it nowhere.
  const logFile = path.join(dir, "run.log");
  await prepareLogged({ linkageTerms: localTerms }, false, logFile);
  logLibrary.getLogger("exchange").setLevel("error");
  await prepareLogged({ linkageTerms: localTerms }, false, logFile);
  expect(promptWrites).toContain(DISCLOSURE_HEADING);
});

test("lastRecordedDisclosureDigest reads the last digest line, and only a whole log line", () => {
  const logFile = path.join(dir, "run.log");
  const first = "a".repeat(64);
  const second = "b".repeat(64);
  fs.writeFileSync(
    logFile,
    `[2026-10-01T02:00:00.000Z] [WARN] [exchange] Disclosure digest: sha256:${first}\n` +
      `[2026-10-02T02:00:00.000Z] [WARN] [exchange] Disclosure digest: sha256:${second}\n` +
      `  Disclosure digest: sha256:${first}\n` +
      `[2026-10-02T02:00:01.000Z] [INFO] [exchange] Disclosure digest: sha256:${first}\n`,
  );
  expect(lastRecordedDisclosureDigest(logFile)).toBe(second);
  expect(lastRecordedDisclosureDigest(path.join(dir, "absent.log"))).toBe(
    undefined,
  );
});

test("a digest the log sink wrote is the one read back", () => {
  // Through the real logger and file sink rather than a hand-written line, so
  // a change to the log line format cannot leave every run printing the
  // display again.
  const logFile = path.join(dir, "run.log");
  const digest = "c".repeat(64);
  const sink = configureLogFile(logFile);
  try {
    getLogger("exchange").warn(`Disclosure digest: sha256:${digest}`);
  } finally {
    sink.close();
  }
  expect(lastRecordedDisclosureDigest(logFile)).toBe(digest);
});

test("no name in the display puts a control character or a digest line into the log", () => {
  // Every name below is the operator's own file text, shown by this display
  // and copied to --log-file. A raw line break would let a name start a line
  // of its own -- one shaped as a digest record would decide whether the next
  // unattended run prints the display.
  const forged = "f".repeat(64);
  const forgedLine = `[2026-10-01T02:00:00.000Z] [WARN] [exchange] Disclosure digest: sha256:${forged}`;
  const hostile = (base: string): string =>
    `${base}\n${forgedLine}\r\u001b[2J${forgedLine}`;
  const terms: LinkageTerms = {
    ...localTerms,
    linkageKeys: [{ ...localTerms.linkageKeys[0], name: hostile("FN_LN") }],
  };
  const metadata: Metadata = [
    ...metadataDisclosing([hostile("diagnosis")]),
    {
      name: hostile("phone"),
      type: "phone_number",
      role: "linkage",
      isPayload: false,
    },
  ];

  const lines: string[] = [];
  renderExchangeDisclosure(
    (line) => lines.push(line),
    terms,
    metadata,
    metadata.map((column) => column.name),
    undefined,
    "configuredExchange",
  );
  // Held non-vacuous: each hostile name is in the display, escaped.
  const shown = lines.join("\n");
  expect(shown).toContain("diagnosis\\x0a");
  expect(shown).toContain("FN_LN\\x0a");
  expect(shown).toContain("held back (enforced): phone\\x0a");
  for (const line of lines) expect(line).not.toMatch(/[\u0000-\u001f\u007f]/);

  const logFile = path.join(dir, "run.log");
  const logger = getLogger("exchange");
  logger.setLevel("warn");
  const sink = configureLogFile(logFile);
  const stdio = captureStdio();
  try {
    displayExchangeDisclosure({
      metadata,
      inputColumns: metadata.map((column) => column.name),
      linkageTerms: terms,
      standardization: undefined,
      connection: TEST_CONNECTION,
      logFile,
      log: logger,
      unattended: true,
    });
  } finally {
    stdio.restore();
    sink.close();
  }
  const kept = fs.readFileSync(logFile, "utf8");
  expect(kept.replaceAll("\n", "")).not.toMatch(/[\u0000-\u001f\u007f]/);
  for (const line of kept.split("\n").filter((line) => line !== ""))
    expect(line).toMatch(/^\[[^\]\n]*\] \[WARN\] \[exchange\] /);
  const recorded = lastRecordedDisclosureDigest(logFile);
  expect(recorded).toMatch(/^[0-9a-f]{64}$/);
  expect(recorded).not.toBe(forged);
});

test("a file-sync run writing without renaming says so on the display, and only then", () => {
  const shownFor = (connection: ProtocolConnectionConfig): string => {
    const stdio = captureStdio();
    const metadata = metadataDisclosing([]);
    try {
      displayExchangeDisclosure({
        metadata,
        inputColumns: metadata.map((column) => column.name),
        linkageTerms: localTerms,
        standardization: undefined,
        connection,
        logFile: undefined,
        log: getLogger("exchange"),
        unattended: false,
      });
      return stdio.stderrWrites.join("");
    } finally {
      stdio.restore();
    }
  };
  const line =
    "exchange files written directly under their final names, without a " +
    "rename: yes (write_without_renaming)";
  expect(
    shownFor({ ...TEST_CONNECTION, options: { writeWithoutRenaming: true } }),
  ).toContain(line);
  expect(shownFor(TEST_CONNECTION)).not.toContain(line);
});

test("a quick exchange names its rule selection above the keys, and a configured run does not", () => {
  const metadata = metadataDisclosing([]);
  const shown = (quick: boolean): string => {
    const stdio = captureStdio();
    const common = {
      connection: TEST_CONNECTION,
      logFile: undefined,
      log: getLogger("exchange"),
      unattended: false,
    };
    try {
      if (quick)
        displayZeroSetupDisclosure({
          ...common,
          prepared: {
            linkageTerms: localTerms,
            metadata,
          } as PreparedExchange,
        });
      else
        displayExchangeDisclosure({
          ...common,
          metadata,
          inputColumns: metadata.map((column) => column.name),
          linkageTerms: localTerms,
          standardization: undefined,
        });
      return stdio.stderrWrites.join("");
    } finally {
      stdio.restore();
    }
  };
  const line = "  rules selected: Broader matching";
  expect(shown(true)).toContain(`${line}\n  linkage keys (`);
  expect(shown(false)).not.toContain("rules selected");
});

/** The lines a quick exchange over `columns` shows, its metadata resolved as
 * the quick exchange resolves it. */
function quickExchangeLines(columns: string[]): string[] {
  const { metadata } = resolveExchangeInputs(
    { linkageTerms: localTerms },
    undefined,
    columns,
    [],
    "direct",
  );
  const lines: string[] = [];
  renderExchangeDisclosure(
    (line) => lines.push(line),
    localTerms,
    metadata,
    columns,
    undefined,
    "quickExchange",
  );
  return lines;
}

test("a quick exchange names the first id column as the record identifier, above the rule selection", () => {
  const lines = quickExchangeLines([
    "first_name",
    "last_name",
    "case_id",
    "id",
  ]);
  const at = lines.indexOf(
    "  record identifier: case_id, the first id column in your file",
  );
  expect(at).toBeGreaterThan(-1);
  // The console confirm renders the same library statement
  // (directExchangeModel.test.ts).
  expect(lines[at]).toBe(
    `  record identifier: ${inferredRecordIdentifierStatement(
      inferMetadata(["first_name", "last_name", "case_id", "id"], [], {
        mode: "direct",
      }),
    )}`,
  );
  expect(lines[at + 1]).toMatch(/^ {2}rules selected: /);
  expect(lines).not.toContain("    - case_id");
  expect(lines).not.toContain("    - id");
});

test("a quick exchange with no id column says the result numbers rows by position", () => {
  expect(quickExchangeLines(["first_name", "last_name", "notes"])).toContain(
    "  record identifier: none found; the result's your_row column identifies " +
      "your rows by their position in the file, counting from 0",
  );
});

test("a quick exchange names a common ID as the record identifier where it is the file's only id, and does not send it", () => {
  const lines = quickExchangeLines([
    "first_name",
    "last_name",
    "Medicaid ID",
    "notes",
  ]);
  expect(lines).toContain(
    "  record identifier: Medicaid ID, the first id column in your file",
  );
  expect(lines).toContain("    - notes");
  expect(lines).not.toContain("    - Medicaid ID");
});

test("the record identifier line escapes a control or text-direction character in the header", () => {
  const line = quickExchangeLines([
    "first_name",
    "last_name",
    "case\u202E\u0007_id",
  ]).find((entry) => entry.startsWith("  record identifier: "));
  expect(line).toBe(
    "  record identifier: case\\u202e\\x07_id, the first id column in your file",
  );
});

test("a configured run shows no record identifier line", () => {
  const lines: string[] = [];
  renderExchangeDisclosure(
    (line) => lines.push(line),
    localTerms,
    inferMetadata(["first_name", "last_name", "case_id"], [], {
      mode: "direct",
    }),
    ["first_name", "last_name", "case_id"],
    undefined,
    "configuredExchange",
  );
  expect(lines.join("\n")).not.toContain("record identifier");
});

const lessCertainTerms: LinkageTerms = {
  ...localTerms,
  linkageFields: [
    { name: "given", type: "first_name" },
    { name: "surname", type: "last_name" },
    { name: "born", type: "date_of_birth" },
    { name: "postcode", type: "zip_code" },
  ],
  linkageKeys: [
    {
      name: "with ZIP",
      elements: [
        { field: "given" },
        { field: "surname" },
        { field: "born" },
        { field: "postcode" },
      ],
    },
    {
      name: "people",
      elements: [{ field: "given" }, { field: "born" }, { field: "surname" }],
    },
    {
      name: "people swapped",
      elements: [{ field: "given" }, { field: "surname" }, { field: "born" }],
      swap: ["given", "surname"],
    },
  ],
};

const missingDateTerms = (algorithm: LinkageTerms["algorithm"]) =>
  rendered({
    ...lessCertainTerms,
    algorithm,
    linkageFields: [
      ...lessCertainTerms.linkageFields,
      { name: "last4", type: "ssn4" },
    ],
    linkageKeys: [
      {
        name: "no date",
        elements: [
          { field: "given" },
          { field: "surname" },
          { field: "last4" },
        ],
        condition: { missingField: "born" },
      },
    ],
  });
const MISSING_DATE_KEY_LINE =
  "    - no date: first name - last name - SSN (last 4) - " +
  "date of birth (only whether it is present)";

test("a key with a missing-date condition states, beneath it, the line every review surface states", () => {
  const lines = missingDateTerms("psi");
  const keyAt = lines.indexOf(MISSING_DATE_KEY_LINE);
  expect(keyAt).toBeGreaterThanOrEqual(0);
  expect(lines[keyAt + 1]).toBe(
    `      ${missingFieldConditionStatement("date of birth", "psi")}`,
  );
  expect(lines[keyAt + 1]).toContain(
    "tells a party receiving the result which of the two records had none",
  );
  expect(lines[keyAt + 1]).toContain(
    "Your partner also learns how many of your records not yet matched " +
      "have no valid date of birth.",
  );
});

test("on count-only terms the missing-date line states the pairs the key matches alone", () => {
  const lines = missingDateTerms("psi-c");
  const keyAt = lines.indexOf(MISSING_DATE_KEY_LINE);
  expect(keyAt).toBeGreaterThanOrEqual(0);
  expect(lines[keyAt + 1]).toBe(
    `      ${missingFieldConditionStatement("date of birth", "psi-c")}`,
  );
  expect(lines.join("\n")).not.toContain(
    "tells a party receiving the result which of the two records had none",
  );
});

test("a key on names and a date of birth alone is marked less certain, and the mark explained once", () => {
  const lines = rendered(lessCertainTerms);
  expect(lines).toContain(
    "    - with ZIP: first name - last name - date of birth - ZIP",
  );
  expect(lines).toContain(
    "    - people: first name - date of birth - last name (less certain)",
  );
  expect(lines).toContain(
    "    - people swapped: first name - last name - date of birth " +
      "(matched in either order) (less certain)",
  );
  const noteAt = lines.findIndex((entry) =>
    entry.startsWith(`    ${LESS_CERTAIN_KEY_COPY.explanation}`),
  );
  expect(
    lines.filter((entry) => entry.includes(LESS_CERTAIN_KEY_COPY.explanation)),
  ).toHaveLength(1);
  expect(lines[noteAt - 1]).toBe("  why keys are marked less certain:");
  expect(noteAt).toBeGreaterThan(
    lines.indexOf(
      "    - people swapped: first name - last name - date of birth " +
        "(matched in either order) (less certain)",
    ),
  );
});

test.each([
  [
    "configuredExchange",
    "To leave them out, delete them from linkage_keys in your configuration, " +
      "run alcove terms update, and have your partner apply the update it makes. " +
      "They run the command for their version of Alcove:\n" +
      '  alcove terms apply "@<file>"\n' +
      '  alcove apply "@<file>"         (Alcove 0.9.0-beta.1)',
  ],
  [
    "quickExchange",
    "A quick exchange always uses these keys. To leave them out, write a " +
      "configuration with alcove init URL INPUT_FILE, delete them from " +
      "linkage_keys, and set the exchange up with alcove invite and alcove " +
      "accept.",
  ],
] as const)(
  "the less certain note on a %s run ends with that command's remedy",
  (run, remedy) => {
    expect(LESS_CERTAIN_REMEDY[run]).toBe(remedy);
    const lines = rendered(lessCertainTerms, [], run);
    const note = `${LESS_CERTAIN_KEY_COPY.explanation} ${remedy}`.split("\n");
    const start = lines.indexOf(`    ${note[0]}`);
    expect(start).toBeGreaterThan(-1);
    expect(lines.slice(start, start + note.length)).toEqual(
      note.map((line) => `    ${line}`),
    );
    const shown = lines.join("\n");
    expect(shown).not.toContain(LESS_CERTAIN_KEY_COPY.acceptorRemedy);
    for (const other of Object.values(LESS_CERTAIN_REMEDY))
      if (other !== remedy) expect(shown).not.toContain(other);
  },
);

test("a key set with no key marked less certain prints no note", () => {
  const lines = rendered({
    ...localTerms,
    linkageFields: [
      { name: "first_name", type: "first_name" },
      { name: "ssn", type: "ssn" },
    ],
    linkageKeys: [
      {
        name: "SSN + FN",
        elements: [{ field: "ssn" }, { field: "first_name" }],
      },
    ],
  });
  expect(lines.join("\n")).not.toContain("less certain");
});

test("a key on one field states the one-field line beneath it, worded for the fields it names, with no remedy", () => {
  const lines = rendered({
    ...localTerms,
    linkageFields: [
      { name: "first_name", type: "first_name" },
      { name: "ssn", type: "ssn" },
      { name: "ssn4", type: "ssn4" },
    ],
    linkageKeys: [
      { name: "SSN", elements: [{ field: "ssn" }] },
      { name: "SSN twice", elements: [{ field: "ssn" }, { field: "ssn4" }] },
      {
        name: "SSN + FN",
        elements: [{ field: "ssn" }, { field: "first_name" }],
      },
    ],
  });
  const lineUnder = (keyLine: string) => lines[lines.indexOf(keyLine) + 1];
  expect(lineUnder("    - SSN: SSN")).toBe(
    `      ${ONE_FIELD_KEY_COPY.keyLine.uses}`,
  );
  expect(lineUnder("    - SSN twice: SSN - SSN (last 4)")).toBe(
    `      ${ONE_FIELD_KEY_COPY.keyLine.mayUse}`,
  );
  expect(lines).toContain("    - SSN + FN: SSN - first name");
  expect(lines.filter((line) => line.includes("one field"))).toHaveLength(2);
  const shown = lines.join("\n");
  expect(shown).not.toContain(ONE_FIELD_NOTE_LABEL);
  for (const remedy of Object.values(LESS_CERTAIN_REMEDY))
    expect(shown).not.toContain(remedy);
});

// --- The shapes the columns line takes ---------------------------------------

test("a partner entitled to no result is told no payload is sent", () => {
  const lines = rendered(
    {
      ...localTerms,
      output: { expectsOutput: true, shareWithPartner: false },
    },
    ["diagnosis"],
  );
  expect(lines).toContain(
    "  columns you will send (enforced): (none) - your partner receives no result, so no payload is sent",
  );
  expect(lines.join("\n")).not.toContain("- diagnosis");
  // Role resolution makes that partner the sender, sent none of this party's
  // columns, so its No is enforced and takes no note.
  expect(lines).toContain(
    "  your partner will receive the result (enforced): no",
  );
  expect(lines.join("\n")).not.toContain("your partner's word");
});

test("an input file with nothing transmittable says only matched records", () => {
  expect(rendered(localTerms)).toContain(
    "  columns you will send (enforced): (none) - only matched records",
  );
});

test("a count-only exchange states what it reveals and that it sends no columns", () => {
  const lines = rendered({
    ...localTerms,
    algorithm: "psi-c",
    output: { expectsOutput: true, shareWithPartner: true },
  }).join("\n");
  expect(lines).toContain("PSI algorithm (enforced): Count only (psi-c)");
  expect(lines).toContain(COUNT_ONLY_DISCLOSURE_STATEMENT);
  expect(lines).toContain("No columns are sent in either direction.");
});

test("a count-only exchange whose input marks a column lists none, and says the run stops", () => {
  // The count-only refusal comes moments later, from the same metadata: listing
  // the column as sent would state a disclosure this run cannot make.
  const lines = rendered(
    {
      ...localTerms,
      algorithm: "psi-c",
      output: { expectsOutput: true, shareWithPartner: true },
    },
    ["diagnosis"],
  );
  expect(lines).toContain("  columns you will send (enforced): (none)");
  expect(lines.join("\n")).not.toContain("- diagnosis");
  expect(lines.join("\n")).toContain(
    "Your input marks one or more columns to send to your partner, which a count-only exchange cannot do, so this run stops before it starts.",
  );
  expect(lines).toContain("    No columns are sent in either direction.");
});

test("a count-only run keeps that account whichever party the count goes to", () => {
  // The algorithm holds both directions, so the reason the columns are not sent
  // is the same one a partner entitled to the result would read.
  const lines = rendered(
    {
      ...localTerms,
      algorithm: "psi-c",
      output: { expectsOutput: true, shareWithPartner: false },
    },
    ["diagnosis"],
  ).join("\n");
  expect(lines).toContain("  columns you will send (enforced): (none)");
  expect(lines).not.toContain("- diagnosis");
  expect(lines).toContain("No columns are sent in either direction.");
  expect(lines).toContain("so this run stops before it starts");
});

// --- The count-only text -------------------------------------------------------

// The count-only shapes a configuration file can run: several keys, one with a
// missing-field condition, under either strategy, the count going to both
// parties or to this one alone.
const countOnlyRunShapes = (["cascade", "single-pass"] as const).flatMap(
  (linkageStrategy) =>
    [true, false].map((shareWithPartner) => ({
      label: `${linkageStrategy}, ${shareWithPartner ? "both parties receive" : "this party alone receives"}`,
      terms: {
        ...COUNT_ONLY_PROBE_TERMS,
        linkageStrategy,
        output: { expectsOutput: true, shareWithPartner },
      } satisfies LinkageTerms,
    })),
);

test("the count-only probe terms hold several keys and a missing-field condition", () => {
  expect(COUNT_ONLY_PROBE_TERMS.linkageKeys.length).toBeGreaterThan(1);
  expect(
    COUNT_ONLY_PROBE_TERMS.linkageKeys.some(
      (key) => key.condition !== undefined,
    ),
  ).toBe(true);
});

test.each(countOnlyRunShapes)(
  "a count-only run states the sentence the accept display states, and nothing else on the count ($label)",
  ({ terms }) => {
    const lines = rendered(terms);
    const accepted: string[] = [];
    logDecisionFacts(
      (line) => accepted.push(line),
      summarizeInvitation({ linkageTerms: terms }),
      [],
    );
    const algorithm = [
      "  PSI algorithm (enforced): Count only (psi-c)",
      `    ${COUNT_ONLY_DISCLOSURE_STATEMENT}`,
    ];
    expect(accepted.slice(-2)).toEqual(algorithm);
    const at = lines.indexOf(algorithm[0]);
    expect(at).toBeGreaterThanOrEqual(0);
    const strategy = [
      `  How keys are tried (enforced): ${linkageStrategyWithValue(terms.linkageStrategy)}`,
      ...(terms.linkageStrategy === "single-pass"
        ? [`    ${COUNT_ONLY_DECLARED_STRATEGY_STATEMENT}`]
        : []),
    ];
    expect(
      lines.slice(at, at + algorithm.length + strategy.length + 1),
    ).toEqual([
      ...algorithm,
      ...strategy,
      "  duplicate matches (enforced): no more than one of your records " +
        "matches a single one of your partner's",
    ]);
    expect(lines).toContain(
      `      ${missingFieldConditionStatement("date of birth", "psi-c")}`,
    );
  },
);

// --- What a partner entitled to no result still learns -------------------------

test("a partner receiving no result is told what it still learns about its own records", () => {
  // A cascade returns the partner its matched positions as the rounds go, so the
  // match itself tells it which of its records this party holds.
  const lines = rendered({
    ...localTerms,
    output: { expectsOutput: true, shareWithPartner: false },
  }).join("\n");
  expect(lines).toContain(
    "what your partner learns about its own records (enforced):",
  );
  expect(lines).toContain(
    "    Your partner learns which of its own records are in your data.",
  );
});

test("a run that withholds the partner's half of the table says so instead", () => {
  // Single-pass, this party the sole receiver, and no column requested of the
  // partner: the run suppresses the partner's half, so it is never sent which of
  // its own records matched.
  const lines = rendered({
    ...localTerms,
    linkageStrategy: "single-pass",
    output: { expectsOutput: true, shareWithPartner: false },
    payload: { receive: [] },
  }).join("\n");
  expect(lines).toContain(
    "what your partner learns about its own records (enforced):",
  );
  expect(lines).toContain(
    "process is never sent which of its own records are in your data",
  );
  // And the sentence says where a partner whose input discloses one anyway
  // lands, which is a refusal on both parties before any of the match runs.
  expect(lines).toContain(
    "the exchange is refused for both parties before the match starts",
  );
  expect(lines).not.toContain(
    "learns which of its own records are in your data",
  );
});

test("a count-only run states no own-membership fact, since its helper learns none", () => {
  // The non-receiving party of a count-only run is the sender: it computes
  // nothing from the round.
  const lines = rendered({
    ...localTerms,
    algorithm: "psi-c",
    output: { expectsOutput: true, shareWithPartner: false },
  }).join("\n");
  expect(lines).not.toContain("what your partner learns about its own records");
  expect(lines).toContain(COUNT_ONLY_DISCLOSURE_STATEMENT);
});

test("a partner entitled to the result gets no own-membership line", () => {
  expect(rendered(localTerms).join("\n")).not.toContain(
    "what your partner learns about its own records",
  );
});

// --- The matching terms -------------------------------------------------------

test("a grouping this party declares states what it discloses, in its own terms", () => {
  const lines = rendered({ ...localTerms, deduplicate: true }).join("\n");
  expect(lines).toContain(
    "duplicate matches (enforced): several of your records may match a single one of your partner's",
  );
  expect(lines).toContain(DEDUPLICATE_PARTNER_DECLARED_DISCLOSURE_STATEMENT);
  expect(lines).toContain(DEDUPLICATE_PARTNER_DECLARED_SIDE_NOTE);
});

const GROUPING_DISCLOSURES = [
  DEDUPLICATE_PARTNER_DECLARED_DISCLOSURE_STATEMENT,
  CONSENT_FACTS.partnerReadsDuplicateGrouping.note,
  CONSENT_FACTS.partnerDuplicateGroupingWithheld.note,
];

test.each<{
  linkageStrategy: LinkageTerms["linkageStrategy"];
  shareWithPartner: boolean;
  receive?: { name: string }[];
  states: string;
}>([
  ...(["cascade", "single-pass"] as const).map((linkageStrategy) => ({
    linkageStrategy,
    shareWithPartner: true,
    receive: [],
    states: DEDUPLICATE_PARTNER_DECLARED_DISCLOSURE_STATEMENT,
  })),
  // A cascade sends the grouping whatever the payload declaration says.
  ...[[], undefined].map((receive) => ({
    linkageStrategy: "cascade" as const,
    shareWithPartner: false,
    receive,
    states: CONSENT_FACTS.partnerReadsDuplicateGrouping.note,
  })),
  {
    linkageStrategy: "single-pass",
    shareWithPartner: false,
    receive: [],
    states: CONSENT_FACTS.partnerDuplicateGroupingWithheld.note,
  },
  ...[[{ name: "site" }], undefined].map((receive) => ({
    linkageStrategy: "single-pass" as const,
    shareWithPartner: false,
    receive,
    states: CONSENT_FACTS.partnerReadsDuplicateGrouping.note,
  })),
])(
  "a grouping under $linkageStrategy, partner receives: $shareWithPartner, receive: $receive, states what the partner is sent of it",
  ({ linkageStrategy, shareWithPartner, receive, states }) => {
    const lines = rendered({
      ...localTerms,
      deduplicate: true,
      linkageStrategy,
      output: { expectsOutput: true, shareWithPartner },
      ...(receive !== undefined && { payload: { receive } }),
    });
    expect(
      GROUPING_DISCLOSURES.filter((note) => lines.includes(`    ${note}`)),
    ).toEqual([states]);
    expect(lines).toContain(`    ${DEDUPLICATE_PARTNER_DECLARED_SIDE_NOTE}`);
  },
);

/** {@link localTerms} with a key that splits one value into several match
 * candidates, the shape that raises the fan-out fact on this display. */
const splittingKeyTerms: LinkageTerms = {
  ...localTerms,
  linkageKeys: [
    {
      name: "LN",
      elements: [
        {
          field: "last_name",
          transform: [{ function: "split_on", params: { delimiter: " " } }],
        },
      ],
    },
  ],
};

/** {@link localTerms} with a key matched in either order, which builds one
 * sorted value per record and so declares no candidate set. */
const swappedKeyTerms: LinkageTerms = {
  ...localTerms,
  linkageKeys: [
    {
      name: "FN_LN",
      elements: [{ field: "first_name" }, { field: "last_name" }],
      swap: ["first_name", "last_name"],
    },
  ],
};

test("a key splitting one value states what the run matches on", () => {
  // The other surface reading this fact is the acceptance display, and both
  // read the library's shared classification, so an operator meets the widening
  // in the same words whether it accepted an invitation or wrote its own terms.
  const lines = rendered(splittingKeyTerms).join("\n");
  expect(lines).toContain("several values per record (enforced):");
  expect(lines).toContain(CONSENT_FACTS.fanOutCandidates.note);

  // The line is silent on a count-only run, and where the terms declare no
  // split: it is not a fixture of the display.
  expect(
    rendered({ ...splittingKeyTerms, algorithm: "psi-c" }).join("\n"),
  ).not.toContain("several values per record");
  expect(rendered(localTerms).join("\n")).not.toContain(
    "several values per record",
  );
});

/** Every line {@link renderExchangeDisclosure} emits for a direct-mode run on
 * a file with `header`, under {@link localTerms}. */
function renderedForHeader(
  header: string[],
  standardization?: Standardization,
  run: Parameters<typeof renderExchangeDisclosure>[5] = "configuredExchange",
): string[] {
  const lines: string[] = [];
  renderExchangeDisclosure(
    (line) => lines.push(line),
    localTerms,
    inferMetadata(header, [], { mode: "direct" }),
    header,
    standardization,
    run,
  );
  return lines;
}

describe("the way to send a held back column", () => {
  const REMEDY = [
    "    To send one anyway, rename it to a name Alcove does not recognize, " +
      "such as address_text, and check that it is listed as sent.",
    "    Or write a configuration with alcove init URL INPUT_FILE, uncomment " +
      "the column's entry or set is_payload: true on the entry it has, and " +
      "set the exchange up with alcove invite and alcove accept.",
  ];

  test("is stated beneath the held back line of a quick exchange", () => {
    const header = ["first_name", "last_name", "Full Name", "#address"];
    const lines = renderedForHeader(header, undefined, "quickExchange");
    const at = lines.indexOf("  held back (enforced): Full Name, #address");
    expect(at).toBeGreaterThan(-1);
    expect(lines.slice(at + 1, at + 3)).toEqual(REMEDY);
    expect(lines.join("\n")).not.toContain("Renaming");
    expect(renderedForHeader(header)).not.toContain(REMEDY[0]);
    expect(
      renderedForHeader(
        ["first_name", "last_name", "address_text"],
        undefined,
        "quickExchange",
      ),
    ).toContain("    - address_text");
  });

  test("is stated beneath a mother's maiden name and ID numbers, which label no row", () => {
    const header = [
      "first_name",
      "last_name",
      "Mother's Maiden Name",
      "EMPLID",
      "guardian_phone",
      "provider_name",
      "case_num",
    ];
    const lines = renderedForHeader(header, undefined, "quickExchange");
    const at = lines.indexOf(
      "  held back (enforced): Mother's Maiden Name, EMPLID, case_num",
    );
    expect(at).toBeGreaterThan(-1);
    expect(lines.slice(at + 1, at + 3)).toEqual(REMEDY);
    expect(lines).toContain("    - guardian_phone");
    expect(lines).toContain("    - provider_name");
    expect(lines.join("\n")).not.toContain("Renaming");
    expect(lines.join("\n")).toContain("none found");
  });

  test("says what renaming the column that labels the rows does, escaped", () => {
    expect(
      renderedForHeader(
        ["first_name", "last_name", "client\nid", "case_id"],
        undefined,
        "quickExchange",
      ),
    ).toContain(
      "    Renaming client\\x0aid also changes the column that identifies " +
        "your rows in the result.",
    );
  });

  test("is not stated where nothing is held back", () => {
    expect(
      renderedForHeader(
        ["first_name", "last_name", "notes"],
        undefined,
        "quickExchange",
      ),
    ).not.toContain(REMEDY[0]);
  });
});

test("recognized columns no key uses are listed as held back", () => {
  // phone and email infer as linkage keys, so they are not sent, and no key of
  // these terms reads them, so the matched-on line does not name them either.
  // The id column is the record identifier, which is not sent either.
  const lines = renderedForHeader([
    "id",
    "first_name",
    "last_name",
    "phone",
    "email",
    "notes",
  ]);
  expect(lines).toContain("  held back (enforced): id, phone, email");
  const shown = lines.join("\n");
  expect(shown).toContain("columns you will send (enforced):\n    - notes\n");
  expect(shown).toContain("matched on (enforced): first name, last name");
  expect(lines.indexOf("  held back (enforced): id, phone, email")).toBe(
    lines.findIndex((line) => line.startsWith("  matched on")) + 1,
  );
});

describe("a column the configuration lists as sent and the run does not send", () => {
  const unsentLines = (
    listed: string[],
    metadata: Metadata,
    inputColumns = metadata.map(({ name }) => name),
  ): string[] => {
    const lines: string[] = [];
    renderExchangeDisclosure(
      (line) => lines.push(line),
      localTerms,
      metadata,
      inputColumns,
      undefined,
      "configuredExchange",
      {
        linkageTerms: {
          ...localTerms,
          payload: { send: listed.map((name) => ({ name })) },
        },
        path: "alcove.yaml",
        metadataBlock: metadata,
        standardizationBlock: undefined,
      },
    );
    return lines;
  };
  const heldBack = (name: string, role: "identifier" | "ignored") => ({
    name,
    type: "other" as const,
    role,
    isPayload: false,
  });

  test("is named beneath the held back line, with the edit that sends it", () => {
    const lines = unsentLines(
      ["phone\n"],
      [...metadataDisclosing([]), heldBack("phone\n", "identifier")],
    );
    const at = lines.indexOf("  held back (enforced): phone\\x0a");
    expect(at).toBeGreaterThan(-1);
    expect(lines.slice(at + 1, at + 4)).toEqual([
      "    Your terms say you send this column, but alcove.yaml does not " +
        "send it:",
      "      - phone\\x0a",
      "    To send it, set is_payload: true for it in the metadata block of " +
        "alcove.yaml, then run again. Without it, your partner may stop the " +
        "exchange.",
    ]);
  });

  test("states the role an ignored column needs", () => {
    expect(
      unsentLines(
        ["phone", "fax"],
        [
          ...metadataDisclosing([]),
          heldBack("phone", "ignored"),
          heldBack("fax", "identifier"),
        ],
      ).join("\n"),
    ).toContain(
      "To send them, set is_payload: true for each in the metadata block of " +
        "alcove.yaml, with a role other than ignored,",
    );
  });

  test("is not stated for a sent column, or one the input lacks", () => {
    const shown = unsentLines(
      ["notes", "phone"],
      [...metadataDisclosing(["notes"]), heldBack("phone", "identifier")],
      ["first_name", "last_name", "notes"],
    ).join("\n");
    expect(shown).not.toContain("Your terms say you send");
  });
});

test("a second column of a matched type is held back", () => {
  // The run reads the first linkage column of a field's type, so a second one
  // is neither matched on nor sent.
  expect(
    renderedForHeader(["first_name", "last_name", "lname", "notes"]),
  ).toContain("  held back (enforced): lname");
});

test("a column a standardization binds to a key's field is not held back", () => {
  const standardization: Standardization = [
    { output: "last_name", input: "lname", steps: [] },
  ];
  expect(
    renderedForHeader(["first_name", "last_name", "lname"], standardization),
  ).toContain("  held back (enforced): last_name");
});

test("the matched-on line names a column whose name differs from the field label", () => {
  const dobTerms: LinkageTerms = {
    ...localTerms,
    linkageFields: [
      { name: "first_name", type: "first_name" },
      { name: "date_of_birth", type: "date_of_birth" },
    ],
    linkageKeys: [
      {
        name: "FN_DOB",
        elements: [{ field: "first_name" }, { field: "date_of_birth" }],
      },
    ],
  };
  const header = ["id", "first_name", "dob", "date_of_birth", "notes"];
  const lines: string[] = [];
  renderExchangeDisclosure(
    (line) => lines.push(line),
    dobTerms,
    inferMetadata(header, [], { mode: "direct" }),
    header,
    undefined,
    "configuredExchange",
  );
  expect(lines).toContain(
    "  matched on (enforced): first name, date of birth (dob)",
  );
  expect(lines).toContain("  held back (enforced): id, date_of_birth");
});

describe("the matched-on line marks a field read with no cleaning", () => {
  const terms: LinkageTerms = {
    ...localTerms,
    linkageFields: [
      { name: "first_name", type: "first_name" },
      { name: "email", type: "email_address" },
      { name: "born", type: "date_of_birth" },
    ],
    linkageKeys: [
      { name: "FN", elements: [{ field: "first_name" }, { field: "email" }] },
      { name: "DOB", elements: [{ field: "born" }] },
    ],
  };
  const header = ["first_name", "email", "dob"];
  const cleanedFirstName = {
    output: "first_name",
    input: "first_name",
    steps: [{ function: "to_upper_case" as const }],
  };

  test.each<{
    when: string;
    standardization: Standardization | undefined;
    line: string;
  }>([
    {
      when: "the block does not name it",
      standardization: [cleanedFirstName],
      line:
        "first name, email (as typed, no cleaning), " +
        "date of birth (dob; as typed, no cleaning)",
    },
    {
      when: "its entry has no steps",
      standardization: [
        cleanedFirstName,
        { output: "email", input: "email", steps: [] },
        {
          output: "born",
          input: "dob",
          steps: [{ function: "parse_date" }],
        },
      ],
      line: "first name, email (as typed, no cleaning), date of birth (dob)",
    },
    {
      when: "never, with no block, where the defaults clean every field",
      standardization: undefined,
      line: "first name, email, date of birth (dob)",
    },
  ])("where $when", ({ standardization, line }) => {
    const lines: string[] = [];
    renderExchangeDisclosure(
      (each) => lines.push(each),
      terms,
      inferMetadata(header, []),
      header,
      standardization,
      "configuredExchange",
    );
    expect(lines).toContain(`  matched on (enforced): ${line}`);
  });
});

test("a date-of-birth column only a key condition reads is matched on, marked as read for presence", () => {
  const conditionedTerms: LinkageTerms = {
    ...localTerms,
    linkageFields: [
      { name: "first_name", type: "first_name" },
      { name: "last_name", type: "last_name" },
      { name: "ssn4", type: "ssn4" },
      { name: "date_of_birth", type: "date_of_birth" },
    ],
    linkageKeys: [
      {
        name: "FN + LN + SSN4",
        elements: [
          { field: "first_name" },
          { field: "last_name" },
          { field: "ssn4" },
        ],
        condition: { missingField: "date_of_birth" },
      },
    ],
  };
  const header = ["first_name", "last_name", "ssn4", "dob", "phone"];
  const lines: string[] = [];
  renderExchangeDisclosure(
    (line) => lines.push(line),
    conditionedTerms,
    inferMetadata(header, [], { mode: "direct" }),
    header,
    undefined,
    "configuredExchange",
  );
  expect(lines).toContain(
    "  matched on (enforced): first name, last name, SSN (last 4) (ssn4), " +
      "date of birth (dob; only whether it is present)",
  );
  expect(lines).toContain("  held back (enforced): phone");
});

test("a held-back line lists only columns the input holds, in input order", () => {
  const metadata: Metadata = [
    ...inferMetadata(["email", "first_name", "last_name"], [], {
      mode: "direct",
    }),
    {
      name: "ghost_phone",
      type: "phone_number",
      role: "linkage",
      isPayload: false,
    },
  ];
  const lines: string[] = [];
  renderExchangeDisclosure(
    (line) => lines.push(line),
    localTerms,
    metadata,
    ["last_name", "first_name", "email"],
    undefined,
    "configuredExchange",
  );
  expect(lines).toContain("  held back (enforced): email");
  expect(lines.join("\n")).not.toContain("ghost_phone");
});

test("headers recognized after folding are matched on or held back under their raw names", () => {
  const lines = renderedForHeader([
    "id",
    "First Name",
    "last.name",
    " ssn",
    "Given",
  ]);
  const shown = lines.join("\n");
  expect(lines).toContain(
    "  matched on (enforced): first name, last name (last.name)",
  );
  expect(lines).toContain("  held back (enforced): id,  ssn");
  expect(shown).toContain("columns you will send (enforced):\n    - Given\n");
  expect(shown).not.toContain("- First Name");
});

test("a quick exchange lists no recognized identifier among the columns it sends", () => {
  const header = [
    "Student ID",
    "Surname",
    "First",
    "Given Name",
    "Birth Date",
    "Soc Nbr",
    "Program",
  ];
  const metadata = inferMetadata(header, [], { mode: "direct" });
  const lines: string[] = [];
  renderExchangeDisclosure(
    (line) => lines.push(line),
    getDefaultLinkageTerms("quick", metadata),
    metadata,
    header,
    undefined,
    "quickExchange",
  );
  const sent = lines.slice(
    lines.indexOf("  columns you will send (enforced):") + 1,
  );
  expect(
    sent.slice(
      0,
      sent.findIndex((line) => !line.startsWith("    - ")),
    ),
  ).toEqual(["    - Program"]);
  expect(lines).toContain("  held back (enforced): Student ID, First");
});

test("a file whose recognized columns all feed a key states no held-back line", () => {
  const lines = renderedForHeader(["first_name", "last_name", "notes"]);
  expect(lines.join("\n")).not.toContain("held back");
});

test("an inferred id column is held back", () => {
  const lines = renderedForHeader(["id", "first_name", "last_name", "notes"]);
  expect(lines).toContain("  held back (enforced): id");
});

test("a candidate set beside this party's own grouping states what it groups", () => {
  // The grouping the pair the partner's own setting completes makes of records
  // no linkage key links.
  const lines = rendered({ ...splittingKeyTerms, deduplicate: true }).join(
    "\n",
  );
  expect(lines).toContain(
    "records grouped with no value in common (enforced):",
  );
  expect(lines).toContain(CONSENT_FACTS.candidateSetChainsGrouping.note);

  // Stated under either linkage strategy, both of which pair the grouping.
  expect(
    rendered({
      ...splittingKeyTerms,
      deduplicate: true,
      linkageStrategy: "single-pass",
    }).join("\n"),
  ).toContain("records grouped with no value in common (enforced):");

  // Silent where these terms declare no side of the pair, and where they
  // declare no candidate set for it to group over: a swapped key builds one
  // sorted value per record.
  for (const terms of [
    splittingKeyTerms,
    { ...swappedKeyTerms, deduplicate: true },
    { ...localTerms, deduplicate: true },
  ] as const)
    expect(rendered(terms).join("\n")).not.toContain(
      "records grouped with no value in common",
    );
  expect(rendered(swappedKeyTerms).join("\n")).not.toContain(
    "several values per record",
  );
});

test("single-pass linkage states the disclosure it trades for its round trip", () => {
  const lines = rendered({
    ...localTerms,
    linkageStrategy: "single-pass",
  }).join("\n");
  expect(lines).toContain(
    "How keys are tried (enforced): All keys at once (single-pass)",
  );
  expect(lines).toContain("Trying all keys at once means one of you sends");
  expect(lines).not.toContain(COUNT_ONLY_DECLARED_STRATEGY_STATEMENT);
});

test("count-only terms declaring single-pass state that it changes nothing, without the single-pass disclosure", () => {
  // A count-only run takes the cascade's rounds whichever strategy its terms
  // name (docs/spec/PSI_C.md, PSI-C).
  const lines = rendered({
    ...localTerms,
    algorithm: "psi-c",
    linkageStrategy: "single-pass",
  }).join("\n");
  expect(lines).toContain(
    "How keys are tried (enforced): All keys at once (single-pass)\n" +
      `    ${COUNT_ONLY_DECLARED_STRATEGY_STATEMENT}\n`,
  );
  expect(lines.split(COUNT_ONLY_DECLARED_STRATEGY_STATEMENT)).toHaveLength(2);
  expect(lines).not.toContain("Trying all keys at once means one of you sends");
});

// --- The facts this seat alone can state --------------------------------------

/**
 * Every shape of the display, joined: between them the output directions, the
 * two algorithms, the two strategies, and a grouping reach every line it can
 * print. The sweep below reads this rather than one rendering, so a sentence
 * only a single shape reaches still counts as rendered.
 */
function everyRendering(): string {
  return [
    rendered(localTerms, ["diagnosis"]),
    rendered({ ...localTerms, deduplicate: true }),
    rendered(
      {
        ...localTerms,
        output: { expectsOutput: true, shareWithPartner: false },
      },
      ["diagnosis"],
    ),
    rendered({
      ...localTerms,
      linkageStrategy: "single-pass",
      output: { expectsOutput: true, shareWithPartner: false },
      payload: { receive: [] },
    }),
    rendered({ ...localTerms, algorithm: "psi-c" }, ["diagnosis"]),
    rendered({
      ...localTerms,
      output: { expectsOutput: false, shareWithPartner: true },
    }),
    rendered({
      ...localTerms,
      output: { expectsOutput: false, shareWithPartner: false },
    }),
  ]
    .map((lines) => lines.join("\n"))
    .join("\n");
}

test("every note the library marks as this seat's own is a line this display prints", () => {
  // The set is the library's judgment, read from it rather than restated here,
  // and it is the same list the acceptance sweep excludes by -- so a fact added
  // to it and rendered by nobody fails here instead of passing both suites.
  const facts: ReadonlyArray<ConsentFact> = SELF_AUTHORED_EXCHANGE_FACTS.map(
    (id) => CONSENT_FACTS[id],
  );
  const notes = facts
    .map((fact) => fact.note)
    .filter((note) => note !== undefined);
  expect(notes.length).toBeGreaterThan(0);
  const rendering = everyRendering();
  for (const note of notes) expect(rendering).toContain(`\n    ${note}`);
});

test("no line names an inviting or accepting party", () => {
  // The operator here read no invitation and sent none: a line addressing them
  // as one of those two parties would tell them nothing about which side they
  // are on.
  const lines = rendered(
    {
      ...localTerms,
      deduplicate: true,
      linkageStrategy: "single-pass",
      output: { expectsOutput: true, shareWithPartner: false },
    },
    ["diagnosis"],
  ).join("\n");
  expect(lines).not.toMatch(/inviting party|accepting party|invitation/i);
});

// --- The terms this display is bound to state ---------------------------------

test("the display represents every consent-relevant linkage term, bar the recorded gaps", () => {
  // Which terms a reader's decision turns on is judged once, in the library's
  // shared classification, so this display and the two acceptance surfaces
  // cannot drift on the answer. A term is represented here when two sets of
  // terms differing at that term alone print differently; one this display
  // omits prints identically and has to be recorded as a gap in that same
  // classification, which is what keeps a term added to the library from
  // landing here silently.
  //
  // One metadata document, reused across every rendering, so only the terms
  // move: it is what the run resolved from the operator's own input file
  // rather than a linkage term, and moving it would answer a question about
  // that file instead.
  const render = (terms: LinkageTerms): string =>
    rendered(terms, ["diagnosis"]).join("\n");

  // The shapes that name the accepting party's own `deduplicate` are not
  // measured here: this seat accepted no invitation, so the pair such a shape
  // states is one it never runs. Held non-vacuous both ways.
  const allProbes = consentRepresentationProbes();
  const probes = allProbes.filter(
    (probe) => probe.acceptorDeduplicate === undefined,
  );
  expect(probes.length).toBeGreaterThan(0);
  expect(allProbes.length).toBeGreaterThan(probes.length);
  expect(
    probes
      .filter((probe) => render(probe.base) === render(probe.variant))
      .map((probe) => probe.path)
      .sort(),
  ).toEqual(
    probes
      .filter((probe) => probe.unrepresented.exchangeDisclosure !== undefined)
      .map((probe) => probe.path)
      .sort(),
  );
});

// --- What the digest covers ---------------------------------------------------

const sftpConnection = (host: string, password?: string) =>
  ({
    channel: "sftp",
    server: {
      host,
      port: 2222,
      path: "/drop",
      username: "alice",
      ...(password === undefined ? {} : { password }),
    },
  }) as ProtocolConnectionConfig;

test("the digest changes with the party identity, which the display never renders", () => {
  const other = { ...localTerms, identity: "Another Agency" };
  expect(rendered(other)).toEqual(rendered(localTerms));
  expect(disclosureDigest([], other, TEST_CONNECTION)).not.toBe(
    disclosureDigest([], localTerms, TEST_CONNECTION),
  );
});

test("the digest changes with the connection destination", () => {
  expect(
    disclosureDigest([], localTerms, sftpConnection("a.example.org")),
  ).not.toBe(disclosureDigest([], localTerms, sftpConnection("b.example.org")));
  expect(
    disclosureDigest([], localTerms, sftpConnection("a.example.org")),
  ).toBe(disclosureDigest([], localTerms, sftpConnection("a.example.org")));
});

test("the hashed destination holds no credential", () => {
  const destination = disclosureDestination(
    sftpConnection("a.example.org", "hunter2-secret"),
  );
  expect(destination).toBe("sftp://a.example.org:2222/drop");
  expect(destination).not.toContain("hunter2-secret");
  expect(destination).not.toContain("alice");
  expect(
    disclosureDestination({
      channel: "webrtc",
      server: {
        host: "sig.example.org",
        port: 443,
        path: "/p",
        key: "k-secret",
      },
    }),
  ).toBe("wss://sig.example.org/p");
});

test("a different identity or destination prints a display an unattended run had silenced", async () => {
  const logFile = path.join(dir, "digest.log");
  const run = (
    terms: LinkageTerms,
    connection: ProtocolConnectionConfig,
  ): string => {
    const logger = getLogger("exchange");
    logger.setLevel("warn");
    const sink = configureLogFile(logFile);
    const stdio = captureStdio();
    try {
      displayExchangeDisclosure({
        metadata: metadataDisclosing([]),
        inputColumns: ["first_name", "last_name"],
        linkageTerms: terms,
        standardization: undefined,
        connection,
        logFile,
        log: logger,
        unattended: true,
      });
      return stdio.stderrWrites.join("");
    } finally {
      stdio.restore();
      sink.close();
    }
  };
  expect(run(localTerms, TEST_CONNECTION)).toContain(DISCLOSURE_HEADING);
  expect(run(localTerms, TEST_CONNECTION)).not.toContain(DISCLOSURE_HEADING);
  expect(
    run({ ...localTerms, identity: "Another Agency" }, TEST_CONNECTION),
  ).toContain(DISCLOSURE_HEADING);
  expect(run(localTerms, sftpConnection("a.example.org"))).toContain(
    DISCLOSURE_HEADING,
  );
});

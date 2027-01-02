import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import YAML from "yaml";
import { LinkageTermsUnsatisfiableError } from "@alcove/errors/errors";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import { getDefaultStandardization } from "@alcove/standardization/builtInStandardization";
import { columnSettingsToSave } from "@alcove/standardization/columnSettingsToSave";
import { parseExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import { prepareForExchange } from "@alcove/exchange/exchange";
import * as fileUtils from "@alcove/party-files/fileUtils";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { StatedColumnSettings } from "@alcove/standardization/columnSettings";

import { persistFilledPayloadReceive } from "../../src/config";
import { persistColumnSettings } from "../../src/config/columnSettings";
import {
  configBlockText,
  INFERRED_SECTIONS_HINT,
  renderConfigTemplate,
} from "../../src/configTemplate";
import { prepareForOnlineExchange } from "../../src/dataSpec";
import {
  FOUND_COLUMN_DOC_URL,
  SAVED_COLUMNS_DOC_URL,
} from "../../src/docLinks";
import type { ResultDelivery } from "../../src/exchangeOutcome";
import {
  quickExchangeColumnsToSave,
  saveRunColumns,
} from "../../src/runColumns";
import { withProposalPasted } from "../proposedColumns";

const TERMS: LinkageTerms = {
  version: "1.0.0",
  identity: "Agency A",
  date: "2026-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: true },
  deduplicate: false,
  linkageFields: [
    { name: "ssn", type: "ssn" },
    { name: "born", type: "date_of_birth" },
  ],
  linkageKeys: [
    { name: "SSN", elements: [{ field: "ssn" }] },
    { name: "BORN", elements: [{ field: "born" }, { field: "ssn" }] },
  ],
};

const ADDED: StatedColumnSettings = {
  metadata: inferMetadata(["client_id", "ssn"], []),
  standardization: [{ output: "ssn", input: "ssn" }],
};

const TEMPLATE = renderConfigTemplate({ linkageTerms: TERMS });

/** The template stating `blocks` as well. */
const stating = (blocks: StatedColumnSettings): string =>
  Object.keys(blocks).length === 0
    ? TEMPLATE
    : `${TEMPLATE}\n${configBlockText(blocks)}\n`;

/** The `linkage_terms` the configuration `text` states. */
const termsIn = (text: string) =>
  parseExchangeSpec(YAML.parse(text)).linkageTerms;

const addBlocks = (add: StatedColumnSettings) =>
  persistColumnSettings(
    configPath,
    { add, entries: {} },
    {},
    termsIn(TEMPLATE),
  );

let dir: string;
let configPath: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-run-columns-"));
  configPath = path.join(dir, "alcove.yaml");
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

const read = () => fs.readFileSync(configPath, "utf8");

describe("adding the blocks to a configuration", () => {
  const lines = (text: string) => text.trimEnd().split("\n");

  /** Every line of `source` is in the file, in order, but the hint's. */
  function expectOnlyTheHintGone(source: string): void {
    const written = read();
    expect(written).not.toContain("are inferred from an input CSV");
    // The fill indents the comments after the block it adds to.
    const kept = lines(
      source
        .replace(INFERRED_SECTIONS_HINT, "")
        .replace(INFERRED_SECTIONS_HINT.replace(/^#/gm, "  #"), ""),
    );
    const after = lines(written);
    const added = after.findIndex((line) => line.startsWith("metadata:"));
    const withoutBlanks = (all: string[]) => all.filter((line) => line !== "");
    expect(withoutBlanks(after.slice(0, added))).toEqual(withoutBlanks(kept));
    const spec = parseExchangeSpec(YAML.parse(written));
    expect(spec.metadata).toEqual(ADDED.metadata);
    expect(spec.standardization).toHaveLength(1);
  }

  test("removes the commented example of the template and changes no other line", () => {
    expect(TEMPLATE).toContain(INFERRED_SECTIONS_HINT);
    fs.writeFileSync(configPath, TEMPLATE);
    addBlocks(ADDED);
    expectOnlyTheHintGone(TEMPLATE);
  });

  test("removes it after a run has filled in the payload columns", () => {
    fs.writeFileSync(configPath, TEMPLATE);
    persistFilledPayloadReceive(configPath, ["notes"]);
    const filled = read();
    addBlocks(ADDED);
    expectOnlyTheHintGone(filled);
  });

  test("keeps a comment the operator wrote around it", () => {
    const source = TEMPLATE.replace(
      INFERRED_SECTIONS_HINT,
      `# ask Dana first\n${INFERRED_SECTIONS_HINT}# and then Lee\n`,
    );
    fs.writeFileSync(configPath, source);
    addBlocks(ADDED);
    expectOnlyTheHintGone(source);
    expect(read()).toMatch(/# ask Dana first\n+ *# and then Lee\n/);
  });

  test("leaves an example the operator edited", () => {
    const source = TEMPLATE.replace("Social Security number", "SSN as issued");
    fs.writeFileSync(configPath, source);
    addBlocks(ADDED);
    expect(read()).toContain("are inferred from an input CSV");
    expect(read()).toContain("SSN as issued");
  });

  test("refuses a block the file has gained since the run read it", () => {
    fs.writeFileSync(configPath, TEMPLATE);
    addBlocks({ metadata: ADDED.metadata });
    const once = read();
    expect(() => addBlocks(ADDED)).toThrow(
      /has other terms, columns, or cleaning than when this run read it/,
    );
    expect(read()).toBe(once);
  });

  test("refuses blocks the file would not load with", () => {
    fs.writeFileSync(configPath, TEMPLATE);
    expect(() =>
      addBlocks({
        metadata: inferMetadata(["ssn"], []).map((column) => ({
          ...column,
          name: "x".repeat(300),
        })),
      }),
    ).toThrow(/would not load/);
    expect(read()).toBe(TEMPLATE);
  });
});

describe("what a completed run saves and prints", () => {
  const MATCHED: ResultDelivery = {
    kind: "file",
    matchedRows: 1,
    path: "/x/result.csv",
  };

  function save({
    stated = {},
    dob = "12/25/1980",
    dobColumn = "dob",
    result = MATCHED,
    source = stating(stated),
    send,
    terms = TERMS,
    columns = ["client_id", "ssn", dobColumn],
    rows = [dob].flat().map((value, at) => ({
      client_id: `a${at}`,
      ssn: "531247869",
      [dobColumn]: value,
    })),
  }: {
    stated?: StatedColumnSettings;
    dob?: string | string[];
    dobColumn?: string;
    result?: ResultDelivery;
    source?: string;
    /** The columns the terms list under `payload.send`. */
    send?: string[];
    terms?: LinkageTerms;
    columns?: string[];
    rows?: Record<string, string>[];
  } = {}) {
    if (!fs.existsSync(configPath)) fs.writeFileSync(configPath, source);
    const printed: string[] = [];
    const warnings: string[] = [];
    const events: string[] = [];
    const prepared = prepareForOnlineExchange(
      {
        linkageTerms:
          send === undefined
            ? terms
            : { ...terms, payload: { send: send.map((name) => ({ name })) } },
        ...stated,
      },
      "Agency A",
      {
        rawRows: rows,
        columns,
      },
      "configuration",
    );
    const exitCode = process.exitCode;
    saveRunColumns({
      configPath,
      statedTerms: termsIn(read()),
      prepared,
      result,
      writeLine: (line) => printed.push(line),
      eventStream: {
        warning: (source, message) => events.push(`${source}: ${message}`),
      },
      log: { warn: (message) => warnings.push(message) },
    });
    expect(process.exitCode).toBe(exitCode);
    // What says that the cleaning is not saved is on the stream as well.
    expect(events).toEqual(
      printed
        .filter((line) =>
          /^the cleaning is not saved|^this run found/.test(line),
        )
        .map((line) => `cleaningNotSaved: ${line}`),
    );
    const { metadata, standardization } = YAML.parse(read());
    return {
      printed,
      warnings,
      blocks: { metadata: metadata?.length, cleaning: standardization?.length },
    };
  }

  const DATES_LINE =
    "the cleaning is not saved: this run took the dates in dob to be " +
    "MM/DD/YYYY, and they do not show that this is right. If it is, do " +
    "nothing. If it is not, matches may be missing: set input_format, see " +
    SAVED_COLUMNS_DOC_URL;

  test("both blocks, and the column of each field", () => {
    expect(save()).toEqual({
      printed: [
        `saved in ${configPath}: the columns this run matched on and how it ` +
          "cleaned them. Later runs use the same ones. If a column below is " +
          "wrong, change it in that file, under metadata and standardization.",
        "  SSN: ssn",
        "  date of birth: dob",
      ],
      warnings: [],
      blocks: { metadata: 3, cleaning: 2 },
    });
  });

  test("the columns alone where the dates do not show their layout, and after a run that matched nothing only the line on them", () => {
    const dob = "02/03/1980";
    expect(save({ dob, result: { kind: "stdout", matchedRows: 0 } })).toEqual({
      printed: [DATES_LINE],
      warnings: [],
      blocks: { metadata: undefined, cleaning: undefined },
    });
    expect(save({ dob })).toEqual({
      printed: [
        `saved in ${configPath}: the columns this run matched on. Later runs ` +
          "use the same ones. If a column below is wrong, change it in that " +
          "file, under metadata.",
        "  SSN: ssn",
        "  date of birth: dob",
        DATES_LINE,
      ],
      warnings: [],
      blocks: { metadata: 3, cleaning: undefined },
    });
  });

  const termsOn = (field: LinkageTerms["linkageFields"][number]) => ({
    ...TERMS,
    linkageFields: [field],
    linkageKeys: [{ name: "KEY", elements: [{ field: field.name }] }],
  });
  const ON_SSN = termsOn({ name: "ssn", type: "ssn" });
  test.each<{ what: string; terms: LinkageTerms; columnLines: string[] }>([
    {
      what: "a column the run did not match on",
      terms: ON_SSN,
      columnLines: ["  SSN: ssn"],
    },
    {
      what: "that and a column read for its last four digits",
      terms: termsOn({ name: "last4", type: "ssn4" }),
      columnLines: ["  SSN (last 4): ssn"],
    },
    {
      what: "a column read for its last four digits alone",
      terms: {
        ...TERMS,
        linkageFields: [
          { name: "last4", type: "ssn4" },
          { name: "born", type: "date_of_birth" },
        ],
        linkageKeys: [
          { name: "K", elements: [{ field: "last4" }, { field: "born" }] },
        ],
      },
      columnLines: ["  SSN (last 4): ssn", "  date of birth: dob"],
    },
  ])(
    "the columns alone, with no line or event on the cleaning, for $what",
    ({ terms, columnLines }) => {
      // `save` holds the events to the printed lines that report one.
      const { printed, blocks } = save({ terms });
      expect(blocks).toEqual({ metadata: 3, cleaning: undefined });
      expect(printed).toEqual([
        `saved in ${configPath}: the columns this run matched on. Later runs ` +
          "use the same ones. If a column below is wrong, change it in that " +
          "file, under metadata.",
        ...columnLines,
      ]);
    },
  );

  test("nothing where the columns are stated and a column keeps the cleaning out", () => {
    expect(
      save({
        terms: ON_SSN,
        stated: { metadata: inferMetadata(["client_id", "ssn", "dob"], []) },
      }).printed,
    ).toEqual([]);
  });

  test("the cleaning alone where the columns are stated", () => {
    const { printed, blocks } = save({
      stated: { metadata: inferMetadata(["client_id", "ssn", "dob"], []) },
    });
    expect(printed[0]).toBe(
      `saved in ${configPath}: how this run cleaned the columns it matched ` +
        "on. Later runs clean them the same way. If a column below is wrong, " +
        "change it in that file, under standardization.",
    );
    expect(blocks).toEqual({ metadata: 3, cleaning: 2 });
  });

  test.each<{
    why: string;
    stated: StatedColumnSettings;
    listed: string;
  }>([
    { why: "no metadata block", stated: {}, listed: "client_id" },
    {
      why: "a metadata block leaving out the column, found by its name",
      stated: { metadata: inferMetadata(["client_id", "ssn"], []) },
      listed: "dob",
    },
  ])(
    "saves and prints nothing where the run does not send a listed column: $why",
    ({ stated, listed }) => {
      // A date that would otherwise get the line on its layout.
      expect(save({ stated, send: [listed], dob: "02/03/1980" })).toMatchObject(
        { printed: [], warnings: [] },
      );
      expect(read()).toBe(stating(stated));
    },
  );

  test.each<{ result: ResultDelivery; saves: boolean }>([
    { result: { kind: "stdout", matchedRows: 0 }, saves: false },
    {
      result: { kind: "count", intersectionCount: 0, reportedByPartner: true },
      saves: false,
    },
    {
      result: { kind: "count", intersectionCount: 2, reportedByPartner: false },
      saves: true,
    },
    { result: { kind: "withheld" }, saves: true },
  ])("saves: $saves for the result $result", ({ result, saves }) => {
    const { printed, blocks } = save({ result });
    expect(printed.length > 0).toBe(saves);
    expect(blocks.metadata !== undefined).toBe(saves);
    if (!saves) expect(read()).toBe(TEMPLATE);
  });

  test("shows a column name escaped", () => {
    const { printed } = save({
      stated: {
        metadata: [
          ...inferMetadata(["client_id", "ssn"], []),
          {
            name: "n\u00e9",
            type: "date_of_birth",
            role: "linkage",
            isPayload: false,
          },
        ],
      },
      dobColumn: "n\u00e9",
    });
    expect(printed.join("\n")).not.toContain("\u001b");
    expect(printed.join("\n")).toContain("date of birth: n\\xe9");
  });

  test.each([
    {
      why: "a merge key on the document",
      // YAML 1.1 reads an unquoted date as a timestamp, which does not load.
      source:
        "%YAML 1.1\n---\n<<: {}\n" +
        TEMPLATE.replace(/^( +date): (\S+)$/m, '$1: "$2"'),
      reason: /uses a YAML anchor, alias, or merge key for metadata at line 3/,
    },
    {
      why: "a folder that is gone",
      source: undefined,
      reason: /could not be read/,
    },
  ])("warns, naming the file, over $why", ({ source, reason }) => {
    if (source === undefined) configPath = path.join(dir, "gone", "a.yaml");
    const run = () => {
      const printed: string[] = [];
      const warnings: string[] = [];
      saveRunColumns({
        configPath,
        statedTerms: TERMS,
        prepared: prepareForOnlineExchange(
          { linkageTerms: TERMS },
          "Agency A",
          {
            rawRows: [{ ssn: "531247869", dob: "12/25/1980" }],
            columns: ["ssn", "dob"],
          },
          "configuration",
        ),
        result: MATCHED,
        writeLine: (line) => printed.push(line),
        eventStream: undefined,
        log: { warn: (message) => warnings.push(message) },
      });
      return { printed, warnings };
    };
    if (source !== undefined) fs.writeFileSync(configPath, source);
    const exitCode = process.exitCode;
    const { printed, warnings } = run();
    expect(process.exitCode).toBe(exitCode);
    expect(printed).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(
      "This exchange is complete, but the columns and the cleaning it used " +
        "could not be saved, so a later run may choose other columns: config " +
        "file ",
    );
    expect(warnings[0]).toContain(configPath);
    expect(warnings[0]).toMatch(reason);
    expect(warnings[0]).not.toContain("run the command again");
    if (source !== undefined) expect(read()).toBe(source);
  });

  describe.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "over a file it cannot write (skipped as root)",
    () => {
      const ways = (blocks: string) =>
        "To stop this warning, make the file and its folder writable, or, if " +
        `you keep it read-only, add the ${blocks} to it: see ` +
        SAVED_COLUMNS_DOC_URL;

      test("warns once, with both ways to stop the warning", () => {
        fs.writeFileSync(configPath, TEMPLATE, { mode: 0o444 });
        expect(save()).toMatchObject({
          printed: [],
          warnings: [
            "This exchange is complete, but the columns and the cleaning it " +
              `used could not be saved in ${configPath} (permission denied, EACCES), so a later ` +
              "run may choose other columns. " +
              ways("metadata and standardization blocks"),
          ],
        });
      });

      test("names the file a link names, and only the blocks it lacks", () => {
        const target = path.join(dir, "target.yaml");
        const metadata = inferMetadata(["client_id", "ssn", "dob"], []);
        fs.writeFileSync(target, stating({ metadata }), { mode: 0o444 });
        fs.symlinkSync(target, configPath);
        expect(save({ stated: { metadata } }).warnings).toEqual([
          "This exchange is complete, but how it cleaned its columns could " +
            `not be saved in ${configPath}, a link to ` +
            `${fs.realpathSync(target)} (permission denied, EACCES), so a later run may clean ` +
            `them another way. ${ways("standardization block")}`,
        ]);
      });

      test("still prints the line on the dates", () => {
        fs.writeFileSync(configPath, TEMPLATE, { mode: 0o444 });
        const { printed, warnings } = save({ dob: "02/03/1980" });
        expect(printed).toEqual([DATES_LINE]);
        expect(warnings).toEqual([
          expect.stringContaining(ways("metadata block")),
        ]);
      });
    },
  );
});

describe("a column found by its name, in the configuration a run leaves", () => {
  const MATCHED: ResultDelivery = { kind: "stdout", matchedRows: 1 };
  const STATED = inferMetadata(["client_id", "ssn"], []);
  const CLEANING = getDefaultStandardization(STATED, {
    ...TERMS,
    linkageFields: [TERMS.linkageFields[0]],
  });
  const ROWS = [{ client_id: "a1", ssn: "531247869", dob: "12/25/1980" }];
  const PROPOSED = () => path.join(dir, "alcove.proposed-columns.yaml");

  /** A run from the configuration on file, over `rows`. */
  const runOver = (rows: Record<string, string>[]) => {
    const spec = parseExchangeSpec(YAML.parse(read()));
    return prepareForOnlineExchange(
      spec,
      "Agency A",
      { rawRows: rows, columns: Object.keys(rows[0]) },
      "configuration",
    );
  };

  function save(
    rows: Record<string, string>[] = ROWS,
    result: ResultDelivery = MATCHED,
  ) {
    const before = read();
    const prepared = runOver(rows);
    const printed: string[] = [];
    const warnings: string[] = [];
    const events: string[] = [];
    return {
      prepared,
      before,
      finish: () => {
        saveRunColumns({
          configPath,
          statedTerms: termsIn(before),
          prepared,
          result,
          writeLine: (line) => printed.push(line),
          eventStream: {
            warning: (source, message) =>
              events.push(
                `${source}: ${typeof message === "string" ? message : message.text}`,
              ),
          },
          log: { warn: (message) => warnings.push(message) },
        });
        return { printed, warnings, events };
      },
    };
  }

  const bornOf = ({ dataset }: ReturnType<typeof runOver>, row = 0) =>
    dataset.keyValues("born", row);

  /** Over a file with a second date of birth ahead of the first, a run from
   * the configuration on file reads the first. */
  function expectSettled(rows = ROWS): void {
    const first = runOver(rows);
    const later = runOver(
      rows.map((row) => ({ birth_date: "09/09/1999", ...row })),
    );
    expect(later).not.toHaveProperty("foundColumns");
    for (let row = 0; row < rows.length; row++)
      expect(bornOf(later, row)).toEqual(bornOf(first, row));
  }

  const CONFIG = [
    renderConfigTemplate({ linkageTerms: TERMS }).trimEnd(),
    "metadata: # agreed with Dana",
    "  # the label of each row",
    "  - name: client_id",
    "    type: identifier",
    "    role: identifier",
    "    is_payload: false",
    "",
    "  - {name: ssn, type: ssn, role: linkage, is_payload: false} # as issued",
  ].join("\n");
  const PLAIN = stating({ metadata: STATED, standardization: CLEANING });
  const withCleaning = `${CONFIG}\n\n${configBlockText({ standardization: CLEANING }).trimEnd()}\n\n# the end\n`;

  test("is added to both blocks, and every line of the file stays, in order", () => {
    fs.writeFileSync(configPath, withCleaning);
    const birthDateFirst = [{ ...ROWS[0] }].map((row) => ({
      birth_date: "09/09/1999",
      ...row,
    }));
    expect(bornOf(runOver(birthDateFirst))).toEqual(["19990909"]);

    const { printed, warnings, events } = save().finish();
    expect([warnings, events]).toEqual([[], []]);
    expect(printed).toEqual([
      `saved in ${configPath}: the column this run found by its name, and how ` +
        "it cleaned what it read there. Later runs use what is saved. If a " +
        "column below is wrong, change it in that file, under metadata and " +
        "standardization.",
      "  date of birth: dob",
    ]);
    const after = read().split("\n");
    let at = 0;
    for (const line of withCleaning.split("\n")) {
      at = after.indexOf(line, at);
      expect(at, line).not.toBe(-1);
      at++;
    }
    const spec = parseExchangeSpec(YAML.parse(read()));
    expect(spec.metadata).toEqual([...STATED, ...inferMetadata(["dob"], [])]);
    expect(spec.standardization?.slice(0, -1)).toEqual(CLEANING);
    expect(spec.standardization?.at(-1)).toMatchObject({
      output: "born",
      input: "dob",
    });
    expectSettled();

    const settled = read();
    expect(save().finish().printed).toEqual([]);
    expect(read()).toBe(settled);
  });

  test("is added to stated columns, beside the cleaning of every field", () => {
    fs.writeFileSync(configPath, `${CONFIG}\n`);
    const { printed } = save().finish();
    expect(printed).toEqual([
      `saved in ${configPath}: the column this run found by its name, and how ` +
        "it cleaned the columns it matched on. Later runs use what is saved. " +
        "If a column below is wrong, change it in that file, under metadata " +
        "and standardization.",
      "  SSN: ssn",
      "  date of birth: dob",
    ]);
    expectSettled();
  });

  test("is added to a stated cleaning, beside the columns", () => {
    fs.writeFileSync(configPath, stating({ standardization: CLEANING }));
    // Columns inferred from the file serve a date of birth uncleaned, so the
    // found one here is the last four digits of an SSN.
    const terms: LinkageTerms = {
      ...TERMS,
      linkageFields: [
        { name: "ssn", type: "ssn" },
        { name: "born", type: "ssn4" },
      ],
    };
    const spec = YAML.parseDocument(read());
    spec.setIn(
      ["linkage_terms", "linkage_fields"],
      spec.createNode(terms.linkageFields),
    );
    fs.writeFileSync(configPath, String(spec));
    const { printed } = save().finish();
    expect(printed[0]).toBe(
      `saved in ${configPath}: the columns this run matched on, and how it ` +
        "cleaned the column it found by its name. Later runs use what is " +
        "saved. If a column below is wrong, change it in that file, under " +
        "metadata and standardization.",
    );
    expect(bornOf(runOver(ROWS))).toEqual(["7869"]);
  });

  test("is added to lists written as [], an entry a line", () => {
    fs.writeFileSync(
      configPath,
      `${TEMPLATE}\nmetadata: []\nstandardization: []\n`,
    );
    save().finish();
    expect(read()).toMatch(/^metadata:\n +- name: /m);
    expectSettled();
  });

  test("is not added after a run that matched nobody", () => {
    fs.writeFileSync(configPath, withCleaning);
    expect(save(ROWS, { kind: "stdout", matchedRows: 0 }).finish()).toEqual({
      printed: [],
      warnings: [],
      events: [],
    });
    expect(read()).toBe(withCleaning);
    expect(fs.readdirSync(dir)).toEqual(["alcove.yaml"]);
  });

  describe("that is not added", () => {
    const UNSETTLED = [{ ...ROWS[0], dob: "02/03/1980" }];

    test("for dates that settle no layout leaves the file, names the column, and writes the lines that add it", () => {
      fs.writeFileSync(configPath, PLAIN);
      const { printed, warnings, events } = save(UNSETTLED).finish();
      expect(read()).toBe(PLAIN);
      expect(warnings).toEqual([]);
      const notice =
        "this run found a column by its name and did not save it: date of " +
        "birth (dob). It took the dates in dob to be MM/DD/YYYY, and they do " +
        "not show that this is right. Each run looks for it again until you " +
        `list it. To list it, add the lines in ${PROPOSED()} to ` +
        `${configPath}, each part where its note says. If a layout above is ` +
        "wrong, correct it in input_format there.";
      expect(printed).toEqual([notice]);
      expect(events).toEqual([`cleaningNotSaved: ${notice}`]);

      fs.writeFileSync(
        configPath,
        withProposalPasted(read(), fs.readFileSync(PROPOSED(), "utf8")),
      );
      expectSettled(UNSETTLED);
    });

    test("for another reason still names a date layout the lines state and the dates do not show", () => {
      const terms: LinkageTerms = {
        ...TERMS,
        linkageFields: [
          ...TERMS.linkageFields,
          { name: "mail", type: "email_address" },
        ],
        linkageKeys: [
          ...TERMS.linkageKeys,
          { name: "MAIL", elements: [{ field: "mail" }] },
        ],
      };
      const metadata = inferMetadata(["email"], []);
      fs.writeFileSync(
        configPath,
        `${renderConfigTemplate({ linkageTerms: terms })}\n` +
          `${configBlockText({ metadata })}\n`,
      );
      const { printed, warnings, events } = save(
        ["Ann", "Bob"].map((first_name) => ({
          email: `${first_name}@example.org`,
          first_name,
          ssn: "531247869",
          dob: "02/03/1980",
        })),
      ).finish();
      expect(warnings).toEqual([]);
      const notice =
        "this run found columns by their names and did not save them: SSN " +
        "(ssn), date of birth (dob). With them listed, the next run would " +
        "read this file another way, which can change what matches. This run " +
        "took the dates in dob to be MM/DD/YYYY, and they do not show that " +
        "this is right. Each run looks for them again until you list them. " +
        `To list them, add the lines in ${PROPOSED()} to ${configPath}, each ` +
        "part where its note says. If a layout above is wrong, correct it in " +
        "input_format there.";
      expect(printed).toEqual([
        expect.stringContaining("how this run cleaned the columns"),
        "  email: email",
        notice,
      ]);
      expect(events).toEqual([`cleaningNotSaved: ${notice}`]);
      expect(fs.readFileSync(PROPOSED(), "utf8")).toContain("MM/DD/YYYY");
    });

    // The run drops an SSN two people share, and a run that lists the SSN
    // and not the first names cannot tell that two people share it.
    describe("for a file the next run would read another way", () => {
      const terms: LinkageTerms = {
        ...TERMS,
        linkageFields: [
          { name: "ssn", type: "ssn" },
          { name: "born", type: "email_address" },
        ],
      };
      const metadata = inferMetadata(["email"], []);
      const standardization = [{ output: "born", input: "email" }];
      const SHARED = [
        { email: "a@example.org", first_name: "Ann", ssn: "531247869" },
        { email: "b@example.org", first_name: "Bob", ssn: "531247869" },
      ];
      const configOn = (blocks: StatedColumnSettings) =>
        `${renderConfigTemplate({ linkageTerms: terms })}\n` +
        `${configBlockText(blocks)}\n`;
      const NOTICE =
        "this run found a column by its name and did not save it: SSN (ssn). " +
        "With it listed, the next run would read this file another way, " +
        "which can change what matches. Each run looks for it again until ";
      const pasted = () => {
        const text = withProposalPasted(
          read(),
          fs.readFileSync(PROPOSED(), "utf8"),
        );
        const spec = parseExchangeSpec(YAML.parse(text));
        return [
          spec.metadata?.map(({ name }) => name),
          spec.standardization?.map(({ input }) => input),
        ];
      };

      test("says so", () => {
        fs.writeFileSync(configPath, configOn({ metadata, standardization }));
        const before = read();
        const { printed, warnings } = save(SHARED).finish();
        expect(read()).toBe(before);
        expect(warnings).toEqual([]);
        expect(printed).toEqual([
          NOTICE +
            `you list it. To list it, add the lines in ${PROPOSED()} to ` +
            `${configPath}, each part where its note says.`,
        ]);
        expect(pasted()).toEqual([
          ["email", "ssn"],
          ["email", "ssn"],
        ]);
      });

      test("still saves the block the configuration lacks, and the lines go in it", () => {
        fs.writeFileSync(configPath, configOn({ metadata }));
        const { printed, warnings } = save(SHARED).finish();
        expect(warnings).toEqual([]);
        expect(printed).toEqual([
          expect.stringContaining("how this run cleaned the columns"),
          "  email: email",
          expect.stringContaining(NOTICE),
        ]);
        expect(
          YAML.parse(read()).standardization.map(
            ({ input }: { input: string }) => input,
          ),
        ).toEqual(["email"]);
        expect(pasted()).toEqual([
          ["email", "ssn"],
          ["email", "ssn"],
        ]);
      });

      test("gives no lines where the block it lacked was written during the run", () => {
        fs.writeFileSync(configPath, configOn({ metadata }));
        const { finish } = save(SHARED);
        const edited = configOn({ metadata, standardization });
        fs.writeFileSync(configPath, edited);
        const { printed, warnings, events } = finish();
        expect(read()).toBe(edited);
        expect(warnings).toEqual([
          "This exchange is complete, but how it cleaned its columns could " +
            "not be saved, so a later run may clean them another way: config " +
            `file ${configPath} has other terms, columns, or cleaning than ` +
            "when this run read it; it was left unchanged. The next run " +
            "tries again.",
        ]);
        expect(printed).toEqual([`${NOTICE}you list it.`]);
        expect(events).toEqual([`cleaningNotSaved: ${NOTICE}you list it.`]);
        expect(fs.existsSync(PROPOSED())).toBe(false);
      });

      test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
        "gives the block it could not write with the lines (skipped as root)",
        () => {
          fs.writeFileSync(configPath, configOn({ metadata }), { mode: 0o444 });
          const { printed, warnings } = save(SHARED).finish();
          expect(warnings).toEqual([
            expect.stringContaining("how it cleaned its columns could not be"),
          ]);
          expect(printed).toEqual([expect.stringContaining(NOTICE)]);
          expect(pasted()).toEqual([
            ["email", "ssn"],
            ["email", "ssn"],
          ]);
        },
      );
    });

    test("prints the lines where they cannot be written to a file, and the stream names the guide", () => {
      fs.writeFileSync(configPath, PLAIN);
      fs.mkdirSync(PROPOSED());
      const { printed, events } = save(UNSETTLED).finish();
      expect(printed[0]).toContain(`add the lines below to ${configPath}, `);
      fs.writeFileSync(
        configPath,
        withProposalPasted(read(), printed.slice(1).join("\n")),
      );
      expectSettled(UNSETTLED);
      expect(events).toHaveLength(1);
      expect(events[0]).toContain(
        `To list it, add it to ${configPath} as ${FOUND_COLUMN_DOC_URL} says.`,
      );
    });
  });

  test("is not added over an anchored block, and the warning says where the lines are", () => {
    fs.writeFileSync(
      configPath,
      PLAIN.replace(/^metadata:$/m, "metadata: &columns"),
    );
    const atFinish = read();
    const exitCode = process.exitCode;
    const { printed, warnings } = save().finish();
    expect(process.exitCode).toBe(exitCode);
    expect(read()).toBe(atFinish);
    expect(printed).toEqual([]);
    expect(warnings).toEqual([
      expect.stringContaining(
        "uses a YAML anchor, alias, or merge key for metadata at line",
      ),
    ]);
    expect(warnings[0]).toContain(
      "If what it would have saved is not there yet, add the lines in " +
        `${PROPOSED()} to ${configPath}, each part where its note says.`,
    );
    expect(fs.existsSync(PROPOSED())).toBe(true);
  });

  const CHANGED =
    "has other terms, columns, or cleaning than when this run read it; it " +
    "was left unchanged.";

  test.each([
    {
      why: "a block that changed while the exchange ran",
      source: PLAIN,
      edited: PLAIN.replace(/^( +role): linkage$/m, "$1: ignored"),
      unsaved: "the column it found by its name, date of birth (dob), ",
    },
    {
      why: "a block that lost its list while the exchange ran",
      source: PLAIN,
      edited: TEMPLATE,
      unsaved: "the column it found by its name, date of birth (dob), ",
    },
    {
      why: "the found column, added while the exchange ran",
      source: PLAIN,
      edited: stating({
        metadata: [...STATED, ...inferMetadata(["dob"], [])],
        standardization: CLEANING,
      }),
      unsaved: "the column it found by its name, date of birth (dob), ",
    },
    {
      why: "a block written while the exchange ran",
      source: TEMPLATE,
      edited: stating({ metadata: STATED }),
      unsaved: "the columns and the cleaning it used ",
    },
  ])(
    "is not added over $why, and the warning gives no lines",
    ({ source, edited, unsaved }) => {
      fs.writeFileSync(configPath, source);
      const { finish } = save();
      expect(edited).not.toBe(source);
      fs.writeFileSync(configPath, edited);
      const exitCode = process.exitCode;
      const { printed, warnings } = finish();
      expect(process.exitCode).toBe(exitCode);
      expect(read()).toBe(edited);
      expect(printed).toEqual([]);
      expect(warnings).toEqual([
        `This exchange is complete, but ${unsaved}could not be saved, so a ` +
          "later run may choose other columns: config file " +
          `${configPath} ${CHANGED} The next run tries again.`,
      ]);
      expect(fs.existsSync(PROPOSED())).toBe(false);
    },
  );

  test.each([
    {
      what: "no longer YAML",
      during: () => fs.writeFileSync(configPath, `${PLAIN}broken: [\n`),
      reason:
        /no longer loads \(.+ at line \d+, column \d+\); it was left unchanged\. Correct it before the next run\.$/,
    },
    {
      what: "no longer a configuration",
      during: () =>
        fs.writeFileSync(
          configPath,
          PLAIN.replace(/^( +algorithm): psi$/m, "$1: other"),
        ),
      reason:
        /no longer loads \(.*algorithm.*\); it was left unchanged\. Correct it before the next run\.$/,
    },
    {
      what: "gone",
      during: () => fs.rmSync(configPath),
      reason:
        /could not be read \(no such file or directory, ENOENT\)\. Make sure it is there and can be read before the next run\.$/,
    },
  ])(
    "is not added to a file that is $what, and the warning gives no lines",
    ({ during, reason }) => {
      fs.writeFileSync(configPath, PLAIN);
      const { finish } = save();
      during();
      const left = () => (fs.existsSync(configPath) ? read() : undefined);
      const edited = left();
      expect(edited).not.toBe(PLAIN);
      const { printed, warnings } = finish();
      expect(left()).toBe(edited);
      expect(printed).toEqual([]);
      expect(warnings).toEqual([expect.stringMatching(reason)]);
      expect(fs.existsSync(PROPOSED())).toBe(false);
    },
  );

  /** `text` with the date of birth field, and the key on it, gone from its
   * terms. */
  const withoutBorn = (text: string) => {
    const doc = YAML.parseDocument(text);
    doc.deleteIn(["linkage_terms", "linkage_fields", 1]);
    doc.deleteIn(["linkage_terms", "linkage_keys", 1]);
    return String(doc);
  };

  test.each([
    {
      what: "added as an entry",
      source: PLAIN,
      unsaved: "the column it found by its name, date of birth (dob), ",
    },
    {
      what: "saved as a block",
      source: TEMPLATE,
      unsaved: "the columns and the cleaning it used ",
    },
  ])(
    "is not $what where a field left the file's terms during the run",
    ({ source, unsaved }) => {
      fs.writeFileSync(configPath, source);
      const { finish } = save();
      const edited = withoutBorn(source);
      expect(termsIn(edited).linkageFields).toHaveLength(1);
      fs.writeFileSync(configPath, edited);
      const { printed, warnings } = finish();
      expect(read()).toBe(edited);
      expect(printed).toEqual([]);
      expect(warnings).toEqual([
        `This exchange is complete, but ${unsaved}could not be saved, so a ` +
          "later run may choose other columns: config file " +
          `${configPath} ${CHANGED} The next run tries again.`,
      ]);
      expect(fs.existsSync(PROPOSED())).toBe(false);
    },
  );

  test.each<{ what: string; during: () => void }>([
    {
      what: "filled in payload.receive",
      during: () => persistFilledPayloadReceive(configPath, ["notes"]),
    },
    {
      what: "wrote the fields in another order",
      during: () => {
        const doc = YAML.parseDocument(read());
        const { linkageFields } = termsIn(read());
        doc.setIn(
          ["linkage_terms", "linkage_fields"],
          doc.createNode([...linkageFields].reverse()),
        );
        fs.writeFileSync(configPath, String(doc));
      },
    },
  ])("is added where the run $what in between", ({ during }) => {
    fs.writeFileSync(configPath, PLAIN);
    const { finish } = save();
    during();
    expect(read()).not.toBe(PLAIN);
    const { warnings } = finish();
    expect(warnings).toEqual([]);
    expect(YAML.parse(read()).metadata.at(-1)).toMatchObject({ name: "dob" });
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "is not added to a file it cannot write, and the lines are given (skipped as root)",
    () => {
      fs.writeFileSync(configPath, PLAIN, { mode: 0o444 });
      const { printed, warnings } = save().finish();
      expect(printed).toEqual([]);
      expect(warnings).toEqual([
        "This exchange is complete, but the column it found by its name, date " +
          `of birth (dob), could not be saved in ${configPath} (permission denied, EACCES), so ` +
          "a later run may choose other columns. To stop this warning, make the file and its folder " +
          "writable, or, if you keep it read-only, add the lines in " +
          `${PROPOSED()} to it, each part where its note says.`,
      ]);
      expect(read()).toBe(PLAIN);
      fs.chmodSync(configPath, 0o644);
      fs.writeFileSync(
        configPath,
        withProposalPasted(read(), fs.readFileSync(PROPOSED(), "utf8")),
      );
      expectSettled();
    },
  );

  test.each([
    {
      settings: "a column it found by name",
      source: PLAIN,
      unsaved: "the column it found by its name, date of birth (dob),",
      then: "\nIf what it would have saved is not there yet, add the lines in ",
    },
    {
      settings: "every column",
      source: TEMPLATE,
      unsaved: "the columns and the cleaning it used",
      then: "",
    },
  ])(
    "states why a write without a system error code failed, for $settings",
    ({ source, unsaved, then }) => {
      fs.writeFileSync(configPath, source);
      vi.spyOn(fileUtils, "writeFileInPlace").mockImplementationOnce(() => {
        throw new Error("no user name");
      });
      const { warnings } = save().finish();
      expect(warnings).toEqual([
        expect.stringContaining(
          `This exchange is complete, but ${unsaved} could not be saved, so ` +
            "a later run may choose other columns: config file " +
            `${configPath} could not be written: no user name${then}`,
        ),
      ]);
      expect(read()).toBe(source);
    },
  );

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "is given with the blocks that could not be written (skipped as root)",
    () => {
      const source = stating({ metadata: STATED });
      fs.writeFileSync(configPath, source, { mode: 0o444 });
      const { warnings } = save().finish();
      expect(warnings).toHaveLength(1);
      fs.chmodSync(configPath, 0o644);
      fs.writeFileSync(
        configPath,
        withProposalPasted(read(), fs.readFileSync(PROPOSED(), "utf8")),
      );
      expectSettled();
    },
  );
});

describe("what a quick exchange saves of its columns", () => {
  const MATCHED: ResultDelivery = { kind: "stdout", matchedRows: 1 };
  const MATCHED_NOTHING: ResultDelivery = { kind: "stdout", matchedRows: 0 };
  const COLUMNS = ["ssn", "last_name", "first_name", "dob", "birth_date"];

  const prepare = (dob: string, ids: string[] = []) => {
    const values = ["531247869", "SMITH", "JOHN", dob, "01/01/2000"];
    const columns = [...COLUMNS, ...ids];
    return prepareForExchange(
      {},
      undefined,
      [
        Object.fromEntries(
          columns.map((name, at) => [name, values[at] ?? "a1"]),
        ),
      ],
      columns,
      [],
      "direct",
    );
  };

  function toSave(dob: string, result: ResultDelivery, ids?: string[]) {
    const prepared = prepare(dob, ids);
    const warnings: string[] = [];
    const saves = quickExchangeColumnsToSave(prepared, result, {
      warn: (message) => warnings.push(message),
    });
    expect(warnings).toEqual([]);
    return saves;
  }

  test("every column and the cleaning, where the dates show their layout", () => {
    const { columns, notices } = toSave("25/12/1980", MATCHED);
    expect(notices).toEqual([]);
    expect(columns.metadata?.map(({ name }) => name)).toEqual(COLUMNS);
    expect(JSON.stringify(columns.standardization)).toContain("DD/MM/YYYY");
  });

  test.each([{ result: MATCHED }, { result: MATCHED_NOTHING }])(
    "no cleaning and a line on it, where they do not, after $result",
    ({ result }) => {
      const { columns, notices } = toSave("02/03/1980", result);
      expect(columns.metadata).toHaveLength(COLUMNS.length);
      expect(columns.standardization).toBeUndefined();
      expect(notices).toEqual([
        expect.stringContaining(
          "the cleaning is not saved: this run took the dates in dob to be " +
            "MM/DD/YYYY",
        ),
      ]);
    },
  );

  test.each([{ ids: [] }, { ids: ["common_id"] }, { ids: ["CIN", "id"] }])(
    "the same columns without the cleaning after a run that matched nothing, with the IDs $ids",
    ({ ids }) => {
      const { columns, notices } = toSave("25/12/1980", MATCHED_NOTHING, ids);
      expect(notices).toEqual([
        "the cleaning is not saved: no records matched, and a column read " +
          "the wrong way can be the cause. The next alcove exchange that " +
          "matches records saves it.",
      ]);
      const { metadata, standardization } = toSave(
        "25/12/1980",
        MATCHED,
        ids,
      ).columns;
      expect(columns).toEqual({ metadata });

      // The next run that matches reads the same columns and adds the cleaning.
      const { linkageTerms, rawRows, columnSettingsUsed } = prepare(
        "25/12/1980",
        ids,
      );
      const next = prepareForOnlineExchange(
        { linkageTerms, metadata },
        "Party",
        { rawRows, columns: [...columnSettingsUsed!.columnNames] },
        "configuration",
      );
      expect(
        columnSettingsToSave(
          linkageTerms,
          next.columnSettingsUsed!,
          rawRows,
          false,
        ).add,
      ).toEqual({ standardization });
    },
  );

  test("a common ID that labelled the rows as the identifier, beside the cleaning, and terms that match on it later stop the run", () => {
    const { columns } = toSave("25/12/1980", MATCHED, ["common_id"]);
    expect(columns.standardization).toBeDefined();
    expect(columns.metadata).toContainEqual({
      name: "common_id",
      type: "common_id",
      role: "identifier",
      isPayload: false,
    });

    const { linkageTerms, rawRows, columnSettingsUsed } = prepare(
      "25/12/1980",
      ["common_id"],
    );
    expect(() =>
      prepareForOnlineExchange(
        {
          ...columns,
          linkageTerms: {
            ...linkageTerms,
            linkageFields: [
              ...linkageTerms.linkageFields,
              { name: "member", type: "common_id" },
            ],
            linkageKeys: [
              ...linkageTerms.linkageKeys,
              { name: "MEMBER", elements: [{ field: "member" }] },
            ],
          },
        },
        "Party",
        { rawRows, columns: [...columnSettingsUsed!.columnNames] },
        "configuration",
      ),
    ).toThrow(LinkageTermsUnsatisfiableError);
  });

  test.each([{ result: MATCHED }, { result: MATCHED_NOTHING }])(
    "no cleaning and no line, where only a column the run did not match on keeps it out, after $result",
    ({ result }) => {
      const onSsn: LinkageTerms = {
        ...TERMS,
        linkageFields: [{ name: "ssn", type: "ssn" }],
        linkageKeys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
      };
      const prepared = prepareForOnlineExchange(
        { linkageTerms: onSsn },
        "Party",
        {
          rawRows: [{ ssn: "531247869", dob: "12/25/1980" }],
          columns: ["ssn", "dob"],
        },
        "configuration",
      );
      const { columns, notices } = quickExchangeColumnsToSave(
        prepared,
        result,
        { warn: () => {} },
      );
      expect(columns.metadata).toHaveLength(2);
      expect(columns.standardization).toBeUndefined();
      expect(notices).toEqual([]);
    },
  );

  test("both blocks where this party receives no result to count", () => {
    const { columns } = toSave("25/12/1980", { kind: "withheld" });
    expect(Object.keys(columns)).toEqual(["metadata", "standardization"]);
  });

  test("a failure warns and leaves the save to go on", () => {
    const warnings: string[] = [];
    const broken = {
      linkageTerms: TERMS,
      metadata: [],
      rawRows: [],
      get columnSettingsUsed(): never {
        throw new Error("unread");
      },
    };
    expect(() =>
      quickExchangeColumnsToSave(broken, MATCHED, {
        warn: (message) => warnings.push(message),
      }),
    ).not.toThrow();
    expect(warnings).toEqual([
      expect.stringContaining("how it cleaned its columns could not be saved"),
    ]);
  });
});

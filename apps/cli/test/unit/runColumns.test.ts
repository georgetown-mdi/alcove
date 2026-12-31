import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import YAML from "yaml";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import { parseExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { StatedColumnSettings } from "@alcove/standardization/columnSettings";

import { persistFilledPayloadReceive } from "../../src/config";
import { persistColumnSettings } from "../../src/config/columnSettings";
import {
  INFERRED_SECTIONS_HINT,
  renderConfigTemplate,
} from "../../src/configTemplate";
import { prepareForOnlineExchange } from "../../src/dataSpec";
import { SAVED_COLUMNS_DOC_URL } from "../../src/docLinks";
import type { ResultDelivery } from "../../src/exchangeOutcome";
import { saveRunColumns } from "../../src/runColumns";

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

let dir: string;
let configPath: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-run-columns-"));
  configPath = path.join(dir, "alcove.yaml");
});

afterEach(() => {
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
    persistColumnSettings(configPath, ADDED);
    expectOnlyTheHintGone(TEMPLATE);
  });

  test("removes it after a run has filled in the payload columns", () => {
    fs.writeFileSync(configPath, TEMPLATE);
    persistFilledPayloadReceive(configPath, ["notes"]);
    const filled = read();
    persistColumnSettings(configPath, ADDED);
    expectOnlyTheHintGone(filled);
  });

  test("keeps a comment the operator wrote around it", () => {
    const source = TEMPLATE.replace(
      INFERRED_SECTIONS_HINT,
      `# ask Dana first\n${INFERRED_SECTIONS_HINT}# and then Lee\n`,
    );
    fs.writeFileSync(configPath, source);
    persistColumnSettings(configPath, ADDED);
    expectOnlyTheHintGone(source);
    expect(read()).toMatch(/# ask Dana first\n+ *# and then Lee\n/);
  });

  test("leaves an example the operator edited", () => {
    const source = TEMPLATE.replace("Social Security number", "SSN as issued");
    fs.writeFileSync(configPath, source);
    persistColumnSettings(configPath, ADDED);
    expect(read()).toContain("are inferred from an input CSV");
    expect(read()).toContain("SSN as issued");
  });

  test("refuses a block the file has gained since the run read it", () => {
    fs.writeFileSync(configPath, TEMPLATE);
    persistColumnSettings(configPath, { metadata: ADDED.metadata });
    const once = read();
    expect(() => persistColumnSettings(configPath, ADDED)).toThrow(
      /already states metadata/,
    );
    expect(read()).toBe(once);
  });

  test("refuses blocks the file would not load with", () => {
    fs.writeFileSync(configPath, TEMPLATE);
    expect(() =>
      persistColumnSettings(configPath, {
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
    source = TEMPLATE,
    allowedBlankColumns,
  }: {
    stated?: StatedColumnSettings;
    dob?: string | string[];
    dobColumn?: string;
    result?: ResultDelivery;
    source?: string;
    allowedBlankColumns?: string[];
  } = {}) {
    if (!fs.existsSync(configPath)) fs.writeFileSync(configPath, source);
    const printed: string[] = [];
    const warnings: string[] = [];
    const columns = ["client_id", "ssn", dobColumn];
    const prepared = prepareForOnlineExchange(
      { linkageTerms: TERMS, ...stated, allowedBlankColumns },
      "Agency A",
      {
        rawRows: [dob].flat().map((value, at) => ({
          client_id: `a${at}`,
          ssn: "531247869",
          [dobColumn]: value,
        })),
        columns,
      },
      "configuration",
    );
    const exitCode = process.exitCode;
    saveRunColumns({
      configPath,
      prepared,
      result,
      writeLine: (line) => printed.push(line),
      log: { warn: (message) => warnings.push(message) },
    });
    expect(process.exitCode).toBe(exitCode);
    const { metadata, standardization } = YAML.parse(read());
    return {
      printed,
      warnings,
      blocks: { metadata: metadata?.length, cleaning: standardization?.length },
    };
  }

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

  const COLUMNS_LINE = () =>
    `saved in ${configPath}: the columns this run matched on. Later runs use ` +
    "the same ones. If a column below is wrong, change it in that file, " +
    "under metadata.";

  test("the columns alone where the dates do not settle their layout", () => {
    expect(save({ dob: "02/03/1980" })).toEqual({
      printed: [
        COLUMNS_LINE(),
        "  SSN: ssn",
        "  date of birth: dob",
        "the cleaning is not saved: the dates in dob were read as " +
          "MM/DD/YYYY, but could also be DD/MM/YYYY. If MM/DD/YYYY is right, " +
          "do nothing: a run whose dates include a day above 12 saves it. If " +
          `it is wrong, set input_format: see ${SAVED_COLUMNS_DOC_URL}`,
      ],
      warnings: [],
      blocks: { metadata: 3, cleaning: undefined },
    });
  });

  const DAY_FIRST = ["01/02/80", "25/12/80"];

  test("a warning where the dates fit another layout better", () => {
    const { printed, warnings, blocks } = save({ dob: DAY_FIRST });
    expect(printed).toEqual([
      COLUMNS_LINE(),
      "  SSN: ssn",
      "  date of birth: dob",
    ]);
    expect(warnings).toEqual([
      "the dates in dob were read as MM/DD/YY, but more of them fit " +
        "DD/MM/YY, so matches may be missing. The cleaning is not saved. Set " +
        `input_format to DD/MM/YY: see ${SAVED_COLUMNS_DOC_URL}`,
    ]);
    expect(blocks).toEqual({ metadata: 3, cleaning: undefined });
  });

  test("a warning where the dates are in two layouts", () => {
    expect(save({ dob: ["12/25/1980", "1975-02-14"] }).warnings).toEqual([
      "the dates in dob are in more than one layout, and only those that fit " +
        "MM/DD/YYYY were read, so matches may be missing. The cleaning is " +
        "not saved. Write every date in that column in one layout.",
    ]);
  });

  test.each([
    { dates: "another layout", dob: DAY_FIRST, warned: ["more of them fit"] },
    {
      dates: "two layouts",
      dob: ["12/25/1980", "1975-02-14"],
      warned: ["are in more than one layout"],
    },
    { dates: "either of two layouts", dob: "02/03/1980", warned: [] },
  ])(
    "after a run that matched nothing, only a warning: dates in $dates",
    ({ dob, warned }) => {
      const result: ResultDelivery = { kind: "stdout", matchedRows: 0 };
      const { printed, warnings } = save({ dob, result });
      expect(printed).toEqual([]);
      expect(warnings).toEqual(
        warned.map((text) => expect.stringContaining(text)),
      );
      expect(read()).toBe(TEMPLATE);
    },
  );

  test("a line that promises no save where no value reads as a date", () => {
    const { printed, warnings } = save({
      dob: "25.12.1980",
      allowedBlankColumns: ["dob"],
    });
    expect(printed.at(-1)).toBe(
      "the cleaning is not saved: dob holds no value that reads as a date. " +
        "If its dates are in another layout, set input_format: see " +
        SAVED_COLUMNS_DOC_URL,
    );
    expect(warnings).toEqual([]);
    expect([...printed, ...warnings].join()).not.toContain("25.12.1980");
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
    expect(blocks).toEqual({ metadata: undefined, cleaning: 2 });
  });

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

  test("shows a column name with its control characters escaped", () => {
    const { printed } = save({
      stated: {
        metadata: [
          ...inferMetadata(["client_id", "ssn"], []),
          {
            name: "DOB\u001b",
            type: "date_of_birth",
            role: "linkage",
            isPayload: false,
          },
        ],
      },
      dobColumn: "DOB\u001b",
    });
    expect(printed.join("\n")).not.toContain("\u001b");
    expect(printed.join("\n")).toContain("date of birth: DOB");
  });

  test.each([
    {
      why: "a merge key on the document",
      source: `%YAML 1.1\n---\nbase: &base {about: {}}\n<<: *base\n${TEMPLATE}`,
      reason: /uses a YAML anchor, alias, or merge key for metadata at line 4/,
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
              `used could not be saved in ${configPath} (EACCES), so a later ` +
              "run may choose other columns. " +
              ways("metadata and standardization blocks"),
          ],
        });
      });

      test("names the file a link names, and only the blocks it lacks", () => {
        const target = path.join(dir, "target.yaml");
        fs.writeFileSync(target, TEMPLATE, { mode: 0o444 });
        fs.symlinkSync(target, configPath);
        const metadata = inferMetadata(["client_id", "ssn", "dob"], []);
        expect(save({ stated: { metadata } }).warnings).toEqual([
          "This exchange is complete, but how it cleaned its columns could " +
            `not be saved in ${configPath}, a link to ` +
            `${fs.realpathSync(target)} (EACCES), so a later run may clean ` +
            `them another way. ${ways("standardization block")}`,
        ]);
      });

      test("keeps the warning on the dates, and drops the line that promises a save", () => {
        fs.writeFileSync(configPath, TEMPLATE, { mode: 0o444 });
        const unclear = save({ dob: "02/03/1980" });
        expect(unclear.printed).toEqual([]);
        expect(unclear.warnings).toHaveLength(1);
        expect(save({ dob: DAY_FIRST }).warnings).toEqual([
          expect.stringContaining(ways("metadata block")),
          expect.stringContaining("more of them fit DD/MM/YY"),
        ]);
      });
    },
  );
});

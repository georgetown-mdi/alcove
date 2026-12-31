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
  }: {
    stated?: StatedColumnSettings;
    dob?: string;
    dobColumn?: string;
    result?: ResultDelivery;
    source?: string;
  } = {}) {
    if (!fs.existsSync(configPath)) fs.writeFileSync(configPath, source);
    const printed: string[] = [];
    const warnings: string[] = [];
    const columns = ["client_id", "ssn", dobColumn];
    const prepared = prepareForOnlineExchange(
      { linkageTerms: TERMS, ...stated },
      "Agency A",
      {
        rawRows: [{ client_id: "a1", ssn: "531247869", [dobColumn]: dob }],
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
          "cleaned them. Later runs do the same.",
        "  SSN: ssn",
        "  date of birth: dob",
      ],
      warnings: [],
      blocks: { metadata: 3, cleaning: 2 },
    });
  });

  test("the columns alone where the dates do not settle their layout", () => {
    expect(save({ dob: "02/03/1980" })).toEqual({
      printed: [
        `saved in ${configPath}: the columns this run matched on. Later ` +
          "runs use the same columns.",
        "  SSN: ssn",
        "  date of birth: dob",
        "the cleaning is not saved yet: a later run saves it once the dates " +
          "in dob show which layout they use.",
      ],
      warnings: [],
      blocks: { metadata: 3, cleaning: undefined },
    });
  });

  test("the cleaning alone where the columns are stated", () => {
    const { printed, blocks } = save({
      stated: { metadata: inferMetadata(["client_id", "ssn", "dob"], []) },
    });
    expect(printed[0]).toBe(
      `saved in ${configPath}: how this run cleaned the columns it matched ` +
        "on. Later runs clean them the same way.",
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
      "the columns and the cleaning this run used were not saved",
    );
    expect(warnings[0]).toContain(configPath);
    expect(warnings[0]).toMatch(reason);
    expect(warnings[0]).not.toContain("run the command again");
    if (source !== undefined) expect(read()).toBe(source);
  });
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import YAML from "yaml";
import { LinkageTermsUnsatisfiableError } from "@alcove/errors/errors";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import { columnSettingsToSave } from "@alcove/standardization/columnSettingsToSave";
import { parseExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import { prepareForExchange } from "@alcove/exchange/exchange";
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
import {
  quickExchangeColumnsToSave,
  saveRunColumns,
} from "../../src/runColumns";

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
    send,
    terms = TERMS,
  }: {
    stated?: StatedColumnSettings;
    dob?: string | string[];
    dobColumn?: string;
    result?: ResultDelivery;
    source?: string;
    /** The columns the terms list under `payload.send`. */
    send?: string[];
    terms?: LinkageTerms;
  } = {}) {
    if (!fs.existsSync(configPath)) fs.writeFileSync(configPath, source);
    const printed: string[] = [];
    const warnings: string[] = [];
    const events: string[] = [];
    const columns = ["client_id", "ssn", dobColumn];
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
      eventStream: {
        warning: (source, message) => events.push(`${source}: ${message}`),
      },
      log: { warn: (message) => warnings.push(message) },
    });
    expect(process.exitCode).toBe(exitCode);
    // What says that the cleaning is not saved is on the stream as well.
    expect(events).toEqual(
      printed
        .filter((line) => line.startsWith("the cleaning is not saved"))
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
  const LATER = "Later runs clean by the defaults, so there is nothing to do.";

  test.each<{ terms: LinkageTerms; line: string }>([
    {
      terms: ON_SSN,
      line:
        "the cleaning is not saved: this run did not match on dob, and a " +
        "saved cleaning would leave out that column if you match on it " +
        `later. ${LATER}`,
    },
    {
      terms: termsOn({ name: "last4", type: "ssn4" }),
      line:
        "the cleaning is not saved: this run did not match on dob and used " +
        "only the last four digits of ssn, and a saved cleaning would leave " +
        `out those columns if you match on them later. ${LATER}`,
    },
  ])(
    "the columns alone, with the reason, under $terms.linkageFields",
    (run) => {
      const { printed, blocks } = save({ terms: run.terms });
      expect(blocks).toEqual({ metadata: 3, cleaning: undefined });
      expect(printed.at(-1)).toBe(run.line);
    },
  );

  test("the last four digits alone, where the other columns are matched on", () => {
    const { printed } = save({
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
    });
    expect(printed.at(-1)).toBe(
      "the cleaning is not saved: this run used only the last four digits of " +
        "ssn, and a saved cleaning would leave out the whole number if you " +
        `match on it later. ${LATER}`,
    );
  });

  test("no such line where the columns are not saved either", () => {
    expect(
      save({ terms: ON_SSN, result: { kind: "stdout", matchedRows: 0 } })
        .printed,
    ).toEqual([]);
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
    expect(blocks).toEqual({ metadata: undefined, cleaning: 2 });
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
      expect(save({ stated, send: [listed], dob: "02/03/1980" })).toEqual({
        printed: [],
        warnings: [],
        blocks: { metadata: undefined, cleaning: undefined },
      });
      expect(read()).toBe(TEMPLATE);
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

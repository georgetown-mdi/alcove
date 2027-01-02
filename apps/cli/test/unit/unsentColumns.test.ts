import fs from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import YAML from "yaml";

import { MAX_NAME_LENGTH } from "@alcove/linkage-terms/linkageTermsSchema";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import {
  defaultStepsForType,
  getDefaultStandardization,
} from "@alcove/standardization/builtInStandardization";
import {
  disclosedColumnNames,
  inferMetadata,
} from "@alcove/linkage-terms/metadata";
import { shellWord } from "@alcove/party-files/commandLine";
import { writeFileOwnerOnly } from "@alcove/party-files/fileUtils";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";
import { parseExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import { buildOutputTable } from "@alcove/exchange/payloadExchange";
import {
  resolveExchangeInputs,
  undeclaredColumnsForOwnResult,
} from "@alcove/exchange/exchange";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { ExchangeDataSpec } from "@alcove/exchange/exchange";
import type {
  LinkageField,
  LinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { PreparedExchange } from "@alcove/exchange/exchange";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

import { buildTemplateData } from "../../src/commands/init";
import { renderConfigTemplate } from "../../src/configTemplate";
import { prepareDataset } from "../../src/commands/exchange";
import {
  newMetadataBlockEditOnOneLine,
  proposedColumnsPath,
  sendColumnsEdit,
} from "../../src/unsentColumns";
import { captureStdio } from "../loggingTestSupport";
import { withProposalPasted } from "../proposedColumns";
import { streamOf, withStdin } from "../stdinStream";

const COLUMNS = ["first_name", "last_name", "dob", "ssn", "phone", "notes"];
const INFERRED = inferMetadata(COLUMNS, []);
const TERMS = {
  ...getDefaultLinkageTerms("Agency B", INFERRED),
  payload: { send: [{ name: "phone" }, { name: "notes" }] },
};

let dir: string;
let input: string;
let config: string;
let proposal: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-unsent-columns-"));
  input = path.join(dir, "in.csv");
  config = path.join(dir, "alcove.yaml");
  proposal = path.join(dir, "alcove.proposed-columns.yaml");
  writeInput(COLUMNS);
});

afterEach(() => {
  fs.chmodSync(dir, 0o700);
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Eight people. The first six share an SSN, a phone and an email address,
 * more than a screen lets by, and the last has a placeholder's name. */
const VALUES: Record<string, (row: number) => string> = {
  first_name: (row) =>
    ["Ada", "Ben", "Cyd", "Dee", "Eve", "Flo", "Gus", "John"][row],
  last_name: (row) =>
    ["Lane", "Moss", "Nash", "Orr", "Penn", "Quill", "Rey", "Doe"][row],
  dob: (row) => `12/1${row}/1965`,
  ssn: (row) => `223-45-678${Math.max(row, 5)}`,
  phone: (row) => `212-555-010${Math.max(row, 5)}`,
  mobile: (row) => `212-555-020${Math.max(row, 5)}`,
  contact: (row) => `(212) 555-030${Math.max(row, 5)}`,
  email: (row) => `P${Math.max(row, 5)}@Example.org`,
  city: () => "Boston",
  ssn4: (row) => `678${Math.max(row, 5)}`,
  id: (row) => `r${row}`,
  cin: (row) => `c${row}`,
  case_id: (row) => `212555040${row}`,
  program: (row) => `p${row}`,
  city_notes: (row) => `b${row}`,
  notes: (row) => `n${row}`,
};
const ROWS = [0, 1, 2, 3, 4, 5, 6, 7];

function writeInput(header: string[]): void {
  const lines = ROWS.map((row) =>
    header.map((name) => VALUES[name](row)).join(","),
  );
  fs.writeFileSync(input, `${[header.join(","), ...lines].join("\n")}\n`);
}

type Blocks = Pick<
  ExchangeDataSpec,
  "linkageTerms" | "metadata" | "standardization"
>;

/** Write `blocks` to the configuration file. */
function writeConfig(blocks: Blocks): void {
  fs.writeFileSync(
    config,
    YAML.stringify(
      snakeizeKeys({
        connection: { channel: "filedrop", path: dir },
        ...blocks,
      }),
    ),
  );
}

/** What a run on the configuration file shows before it connects, and what it
 * prepares to match on. */
async function run(): Promise<{ shown: string; prepared: PreparedExchange }> {
  const spec = parseExchangeSpec(YAML.parse(fs.readFileSync(config, "utf8")));
  const stdio = captureStdio();
  try {
    const prepared = await withStdin(streamOf(""), () =>
      prepareDataset(
        spec,
        "Agency B",
        input,
        undefined,
        { channel: "filedrop", path: dir },
        undefined,
        undefined,
        false,
        config,
      ),
    );
    return { shown: stdio.stderrWrites.join(""), prepared };
  } finally {
    stdio.restore();
  }
}

/** What a run matches on: the columns its display names, and each field's
 * cleaned values in each row. */
function matchedOn({ shown, prepared }: Awaited<ReturnType<typeof run>>) {
  return {
    columns: /^ {2}matched on .*$/m.exec(shown)![0],
    values: prepared.linkageTerms.linkageFields.map(({ name }) => [
      name,
      ROWS.map((row) => prepared.dataset.keyValues(name, row)),
    ]),
  };
}

const addStep = (pronoun: string, lines = `in ${proposal}`): string =>
  `\n    To send ${pronoun}, add the lines ${lines} to ${config}, each part ` +
  `where its note says, then run again. Without ${pronoun}, your partner may ` +
  "stop the exchange.\n";

const atEndOf = (block: string): string =>
  `# Add this at the end of the ${block} block of ${config}, in line with the ` +
  "entries there:\n";

test("a run whose metadata block lists the columns names the edit alone and writes no file", async () => {
  writeConfig({
    linkageTerms: TERMS,
    metadata: [
      ...INFERRED,
      { name: "notes", type: "other", role: "payload", isPayload: false },
    ],
  });
  const { shown } = await run();
  expect(shown).toContain(
    `\n    Your terms say you send these columns, but ${config} does not send ` +
      "them:\n      - phone\n      - notes\n" +
      "    To send them, set is_payload: true for each in the metadata block " +
      `of ${config}, then run again. Without them,`,
  );
  expect(fs.existsSync(proposal)).toBe(false);
});

/** `linkageTerms` with each field named in `renamed` under its other name. */
function withFieldsRenamed(
  linkageTerms: LinkageTerms,
  renamed: Record<string, string>,
): LinkageTerms {
  const nameOf = (field: string) => renamed[field] ?? field;
  return {
    ...linkageTerms,
    linkageFields: linkageTerms.linkageFields.map((field) => ({
      ...field,
      name: nameOf(field.name),
    })),
    linkageKeys: linkageTerms.linkageKeys.map((key) => ({
      ...key,
      elements: key.elements.map((element) => ({
        ...element,
        field: nameOf(element.field),
      })),
    })),
  };
}

interface StepCase {
  title: string;
  /** Columns of the input beside the recognized six. */
  extra?: string[];
  listed: string[];
  /** Columns the metadata block lists with role: ignored. */
  ignored?: string[];
  /** The name the configuration gives the built-in field, by that name. */
  renamed?: Record<string, string>;
  /** The column a stated entry has the phone field read. */
  phoneReads?: string;
  blocks?: "both" | "metadata" | "standardization" | "neither";
  /** The entries to add, by name, each with its type and role. */
  entries: [name: string, type: string, role: string][];
  /** The fields whose cleaning is to add. */
  cleaning?: string[];
}

const EVERY_COLUMN: StepCase["entries"] = [
  ["first_name", "first_name", "linkage"],
  ["last_name", "last_name", "linkage"],
  ["dob", "date_of_birth", "linkage"],
  ["ssn", "ssn", "linkage"],
  ["phone", "phone_number", "linkage"],
];

describe("adding the lines sends the columns and changes nothing of what is matched on", () => {
  test.each<StepCase>([
    {
      title: "a column that serves two fields",
      listed: ["ssn"],
      entries: [["ssn", "ssn", "linkage"]],
      cleaning: ["ssn", "ssn4"],
    },
    {
      title: "two columns at once",
      extra: ["email"],
      listed: ["phone", "email"],
      entries: [
        ["phone", "phone_number", "linkage"],
        ["email", "email_address", "linkage"],
      ],
      cleaning: ["phone_number", "email_address"],
    },
    {
      title: "a first name, screened by the last name beside it",
      listed: ["first_name"],
      entries: [["first_name", "first_name", "linkage"]],
      cleaning: ["first_name"],
    },
    {
      title: "a column found beside one the block ignores",
      listed: ["phone", "notes"],
      ignored: ["notes"],
      entries: [["phone", "phone_number", "linkage"]],
      cleaning: ["phone_number"],
    },
    {
      title: "a column a standardization entry reads",
      extra: ["contact"],
      listed: ["contact"],
      phoneReads: "contact",
      entries: [["contact", "other", "linkage"]],
    },
    {
      title: "a column that is not matched on",
      listed: ["notes"],
      entries: [["notes", "other", "payload"]],
    },
    {
      title: "a column of a type no field has",
      extra: ["city"],
      listed: ["city"],
      entries: [["city", "city", "payload"]],
    },
    {
      title: "no standardization block",
      listed: ["ssn"],
      blocks: "metadata",
      entries: [["ssn", "ssn", "linkage"]],
    },
    {
      title: "no metadata block",
      listed: ["phone", "notes"],
      blocks: "neither",
      entries: [...EVERY_COLUMN, ["notes", "other", "payload"]],
    },
    {
      title: "a standardization block alone",
      listed: ["ssn"],
      blocks: "standardization",
      entries: [...EVERY_COLUMN, ["notes", "other", "ignored"]],
      cleaning: ["ssn4"],
    },
    {
      title: "a field with another name than the built-in one",
      listed: ["phone"],
      renamed: { phone_number: "contact_phone" },
      entries: [["phone", "phone_number", "linkage"]],
      cleaning: ["contact_phone"],
    },
    {
      title: "a second column of a type whose first the block ignores",
      extra: ["mobile"],
      listed: ["mobile"],
      ignored: ["phone"],
      entries: [["mobile", "phone_number", "linkage"]],
      cleaning: ["phone_number"],
    },
  ])("$title", async (params) => {
    const { listed, ignored = [], blocks = "both", cleaning = [] } = params;
    const header = [...COLUMNS, ...(params.extra ?? [])];
    writeInput(header);
    const inferred = inferMetadata(header, []);
    const linkageTerms = {
      ...withFieldsRenamed(
        getDefaultLinkageTerms("Agency B", inferred),
        params.renamed ?? {},
      ),
      payload: { send: listed.map((name) => ({ name })) },
    };
    const metadata: Metadata = [
      ...inferred.filter(
        ({ name }) => !listed.includes(name) && !ignored.includes(name),
      ),
      ...ignored.map((name) => ({
        name,
        type: "other" as const,
        role: "ignored" as const,
        isPayload: false,
      })),
    ];
    const standardization: Standardization = [
      ...getDefaultStandardization(
        params.phoneReads === undefined
          ? metadata
          : metadata.filter(({ type }) => type !== "phone_number"),
        linkageTerms,
        { dateInputFormat: "MM/DD/YYYY" },
      ),
      ...(params.phoneReads === undefined
        ? []
        : [
            {
              output: "phone_number",
              input: params.phoneReads,
              steps: defaultStepsForType("phone_number")!,
              maxPeoplePerValue: 3,
            },
          ]),
    ];
    writeConfig({
      linkageTerms,
      ...((blocks === "both" || blocks === "metadata") && { metadata }),
      ...((blocks === "both" || blocks === "standardization") && {
        standardization,
      }),
    });

    const before = await run();
    expect(before.shown).toContain(
      ignored.some((name) => listed.includes(name))
        ? "\n    To send them, set is_payload: true for each one listed in the " +
            `metadata block of ${config}, with a role other than ignored, and ` +
            `add the lines in ${proposal} to that file, each part where its ` +
            "note says, then run again. Without them,"
        : addStep(listed.length === 1 ? "it" : "them"),
    );
    const written = fs.readFileSync(proposal, "utf8");
    const entries = params.entries.map(
      ([name, type, role]) =>
        `  - name: ${name}\n    type: ${type}\n    role: ${role}\n` +
        `    is_payload: ${listed.includes(name)}\n`,
    );
    const metadataPart =
      blocks === "both" || blocks === "metadata"
        ? atEndOf("metadata")
        : `# Add this at the end of ${config}, as its metadata block:\nmetadata:\n`;
    expect(written).toMatch(/\n$/);
    expect(written.split(`\n${atEndOf("standardization")}`)).toEqual([
      metadataPart + entries.join(""),
      ...(cleaning.length === 0 ? [] : [expect.any(String)]),
    ]);
    expect(
      [...written.matchAll(/^ {2}- output: (.*)$/gm)].map(([, name]) => name),
    ).toEqual(cleaning);

    const ignoredLine = (name: string) =>
      new RegExp(
        `(- name: ${name}\n +type: other\n +role: )ignored(\n +is_payload: )false`,
      );
    let edited = fs.readFileSync(config, "utf8");
    for (const name of ignored.filter((one) => listed.includes(one)))
      edited = edited.replace(ignoredLine(name), "$1payload$2true");
    fs.writeFileSync(config, withProposalPasted(edited, written));

    const after = await run();
    expect(matchedOn(after)).toEqual(matchedOn(before));
    expect([...disclosedColumnNames(after.prepared.metadata)].sort()).toEqual(
      [...listed].sort(),
    );
    expect(after.shown).not.toContain("Your terms say you send");
  });

  test("the values compared hold ones each screen drops", async () => {
    writeConfig({ linkageTerms: TERMS });
    const { dataset } = (await run()).prepared;
    const kept = (field: string) =>
      ROWS.filter((row) => dataset.keyValues(field, row).length > 0);
    expect(kept("ssn")).toEqual([6, 7]);
    expect(kept("phone_number")).toEqual([6, 7]);
    expect(kept("first_name")).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });
});

/** Cells each cleaning treats in its own way. */
const CELLS = [
  " o'neil jr. ",
  "12/13/1965",
  "13/12/1965",
  "223-45-6785",
  "6785",
  "(212) 555-0101",
  "P5@Example.org ",
];

/** The column each field reads, and what its steps make of {@link CELLS}. */
const boundFields = ({ prepared }: Awaited<ReturnType<typeof run>>) =>
  prepared.linkageTerms.linkageFields.map(({ name }) => {
    const field = prepared.dataset.getField(name);
    return {
      field: name,
      column: field?.inputColumn,
      cleaned: CELLS.map((cell) => field?.evaluateCell(cell)),
    };
  });

/** The result file of a run whose every row matches, under `selection`. */
const ownResult = (
  { prepared }: Awaited<ReturnType<typeof run>>,
  selection: "all" | "disclosed",
) =>
  buildOutputTable(
    [ROWS, ROWS],
    prepared.rawRows,
    prepared.metadata,
    { columns: [], rowIndices: [], rows: [] },
    selection,
    undeclaredColumnsForOwnResult(prepared),
  );

interface BindingCase {
  title: string;
  header: string[];
  sent: string[];
  /** Columns the metadata block does not list, beside the ones sent. */
  unlisted?: string[];
  /** Fields the terms have beside the built-in ones, each with its type and,
   * where a stated cleaning entry reads one for it, its column. */
  fields?: [name: string, type: LinkageField["type"], reads?: string][];
  /** Whether the case needs a metadata block, without which a stated entry
   * cannot read the column inference labels the rows by. */
  metadataBlock?: true;
  /** The columns some fields read, where the case is about which. */
  reads: Record<string, string>;
}

const NAMES = ["first_name", "last_name", "dob"];

const BINDING_CASES: BindingCase[] = [
  {
    title: "a column found for its field",
    header: [...NAMES, "ssn", "phone"],
    sent: ["phone"],
    reads: { phone_number: "phone" },
  },
  {
    title: "a column behind the found one of its type",
    header: [...NAMES, "ssn", "phone", "mobile"],
    sent: ["mobile"],
    unlisted: ["phone"],
    reads: { phone_number: "phone" },
  },
  {
    title: "a column ahead of another of its type",
    header: [...NAMES, "ssn", "mobile", "phone"],
    sent: ["mobile"],
    unlisted: ["phone"],
    reads: { phone_number: "mobile" },
  },
  {
    title: "two columns of one type",
    header: [...NAMES, "ssn", "mobile", "phone"],
    sent: ["phone", "mobile"],
    reads: { phone_number: "mobile" },
  },
  {
    title: "a column two fields of one type read",
    header: [...NAMES, "ssn", "phone", "mobile"],
    sent: ["phone"],
    unlisted: ["mobile"],
    fields: [["alt_phone", "phone_number"]],
    reads: { phone_number: "phone", alt_phone: "phone" },
  },
  {
    title: "a column a stated entry reads, behind the found one of its type",
    header: [...NAMES, "ssn", "phone", "mobile"],
    sent: ["mobile"],
    unlisted: ["phone"],
    fields: [["alt_phone", "phone_number", "mobile"]],
    reads: { phone_number: "phone", alt_phone: "mobile" },
  },
  {
    title: "a column a stated entry reads, found for another field too",
    header: [...NAMES, "ssn", "mobile", "phone"],
    sent: ["mobile"],
    unlisted: ["phone"],
    fields: [["alt_phone", "phone_number", "mobile"]],
    reads: { phone_number: "mobile", alt_phone: "mobile" },
  },
  {
    title: "an unrecognized column a stated entry reads",
    header: [...NAMES, "ssn", "phone", "contact", "notes"],
    sent: ["notes"],
    fields: [["alt_phone", "phone_number", "contact"]],
    reads: { phone_number: "phone", alt_phone: "contact" },
  },
  {
    title: "an SSN beside a column of its last four digits",
    header: [...NAMES, "ssn", "ssn4"],
    sent: ["ssn"],
    unlisted: ["ssn4"],
    reads: { ssn: "ssn", ssn4: "ssn4" },
  },
  {
    title: "an ID a stated entry reads, beside a common ID no key reads",
    header: [...NAMES, "ssn", "phone", "cin", "case_id"],
    sent: ["case_id"],
    fields: [["alt_phone", "phone_number", "case_id"]],
    metadataBlock: true,
    reads: { alt_phone: "case_id" },
  },
  {
    title: "columns Alcove does not recognize, and two IDs",
    header: ["program", "id", ...NAMES, "ssn", "city_notes", "case_id"],
    sent: ["program"],
    reads: { ssn: "ssn" },
  },
];

describe.each([
  { metadata: false, standardization: false },
  { metadata: false, standardization: true },
  { metadata: true, standardization: false },
  { metadata: true, standardization: true },
])(
  "adding the lines leaves each field its column and cleaning (blocks: metadata $metadata, standardization $standardization)",
  (blocks) => {
    test.each(
      BINDING_CASES.filter(
        ({ fields = [], metadataBlock }) =>
          (blocks.metadata || metadataBlock === undefined) &&
          // Only a standardization block states an entry.
          (blocks.standardization ||
            fields.every(([, , column]) => column === undefined)),
      ),
    )("$title", async ({ header, sent, unlisted = [], fields = [], reads }) => {
      const stated = fields.filter(([, , column]) => column !== undefined);
      writeInput(header);
      const inferred = inferMetadata(header, []);
      const defaults = getDefaultLinkageTerms("Agency B", inferred);
      const linkageTerms: LinkageTerms = {
        ...defaults,
        linkageFields: [
          ...defaults.linkageFields,
          ...fields.map(([name, type]) => ({ name, type }) as LinkageField),
        ],
        linkageKeys: [
          ...defaults.linkageKeys,
          ...fields.map(([name]) => ({
            name,
            elements: [{ field: name }, { field: "last_name" }],
          })),
        ],
        payload: { send: sent.map((name) => ({ name })) },
      };
      const metadata = inferred.filter(
        ({ name }) => !sent.includes(name) && !unlisted.includes(name),
      );
      const standardization: Standardization = [
        ...getDefaultStandardization(
          blocks.metadata ? metadata : inferred,
          linkageTerms,
          { dateInputFormat: "MM/DD/YYYY" },
        ).filter(({ output }) => !stated.some(([name]) => name === output)),
        ...stated.map(([output, type, column]) => ({
          output,
          input: column!,
          steps: defaultStepsForType(type)!,
        })),
      ];
      writeConfig({
        linkageTerms,
        ...(blocks.metadata && { metadata }),
        ...(blocks.standardization && { standardization }),
      });

      const before = await run();
      expect(
        Object.fromEntries(
          boundFields(before).map(({ field, column }) => [field, column]),
        ),
      ).toMatchObject(reads);
      const written = fs.readFileSync(proposal, "utf8");
      fs.writeFileSync(
        config,
        withProposalPasted(fs.readFileSync(config, "utf8"), written),
      );
      expect(written).not.toContain("If your input file");

      const after = await run();
      expect(boundFields(after)).toEqual(boundFields(before));
      expect(matchedOn(after).values).toEqual(matchedOn(before).values);
      expect([...disclosedColumnNames(after.prepared.metadata)].sort()).toEqual(
        [...sent].sort(),
      );
      const rowLabel = ({ prepared }: typeof before) =>
        prepared.metadata.find(({ role }) => role === "identifier")?.name;
      expect(rowLabel(after)).toBe(rowLabel(before));
      if (blocks.metadata) return;
      expect(ownResult(after, "all")).toEqual(ownResult(before, "all"));
      expect(ownResult(before, "disclosed").headers).toHaveLength(2);
      expect(ownResult(after, "disclosed").headers.slice(2).sort()).toEqual(
        [...sent].sort(),
      );
    });
  },
);

test.each([{ standardization: false }, { standardization: true }])(
  "a date of birth the run found counts toward the values it drops once listed (standardization block: $standardization)",
  async ({ standardization }) => {
    const sameFirstName = VALUES.first_name;
    VALUES.first_name = () => "Ada";
    try {
      const metadata = INFERRED.filter(({ name }) => name !== "dob");
      writeConfig({
        linkageTerms: { ...TERMS, payload: { send: [{ name: "dob" }] } },
        metadata,
        ...(standardization && {
          standardization: getDefaultStandardization(metadata, TERMS),
        }),
      });
      writeInput(COLUMNS);
      const before = await run();
      fs.writeFileSync(
        config,
        withProposalPasted(
          fs.readFileSync(config, "utf8"),
          fs.readFileSync(proposal, "utf8"),
        ),
      );
      const after = await run();
      expect(boundFields(after)).toEqual(boundFields(before));
      expect(before.prepared.dataset.keyValues("ssn", 0)).toHaveLength(1);
      expect(after.prepared.dataset.keyValues("ssn", 0)).toEqual([]);
    } finally {
      VALUES.first_name = sameFirstName;
    }
  },
);

test.each([{ standardization: false }, { standardization: true }])(
  "a last name the run found is read by the first name rule once listed (standardization block: $standardization)",
  async ({ standardization }) => {
    const metadata = INFERRED.filter(({ name }) => name !== "last_name");
    writeConfig({
      linkageTerms: { ...TERMS, payload: { send: [{ name: "last_name" }] } },
      metadata,
      ...(standardization && {
        standardization: getDefaultStandardization(metadata, TERMS),
      }),
    });
    writeInput(COLUMNS);
    const before = await run();
    fs.writeFileSync(
      config,
      withProposalPasted(
        fs.readFileSync(config, "utf8"),
        fs.readFileSync(proposal, "utf8"),
      ),
    );
    const after = await run();
    expect(boundFields(after)).toEqual(boundFields(before));
    expect(before.prepared.dataset.keyValues("first_name", 7)).toEqual([
      "JOHN",
    ]);
    expect(after.prepared.dataset.keyValues("first_name", 7)).toEqual([]);
  },
);

test("a column with an empty name beside a metadata block does not stop the lines", async () => {
  writeConfig(listing(["notes"]));
  const [header, ...rows] = fs.readFileSync(input, "utf8").trim().split("\n");
  fs.writeFileSync(
    input,
    [`${header},`, ...rows.map((row) => `${row},x`)].join("\n"),
  );
  await run();
  expect(fs.readFileSync(proposal, "utf8")).toContain("- name: notes\n");
});

test.each([
  { kind: "unrecognized", long: "x".repeat(MAX_NAME_LENGTH + 1) },
  { kind: "recognized", long: `${"x".repeat(MAX_NAME_LENGTH)}_id` },
])(
  "a whole block leaves out a $kind column whose name no configuration loads",
  async ({ long }) => {
    writeConfig({ linkageTerms: TERMS });
    const [header, ...rows] = fs.readFileSync(input, "utf8").trim().split("\n");
    fs.writeFileSync(
      input,
      [`${header},${long}`, ...rows.map((row) => `${row},x`)].join("\n"),
    );
    await run();
    const written = fs.readFileSync(proposal, "utf8");
    expect(written).toContain("- name: notes\n");
    expect(written).not.toContain(long.slice(0, 20));
  },
);

const listing = (names: string[]) => ({
  linkageTerms: {
    ...TERMS,
    payload: { send: names.map((name) => ({ name })) },
  },
  metadata: INFERRED.filter(({ name }) => !names.includes(name)),
});

test("an earlier file is replaced, a link in its place too, and only its owner can read the new one", async () => {
  const elsewhere = path.join(dir, "elsewhere");
  fs.writeFileSync(elsewhere, "kept");
  fs.symlinkSync(elsewhere, proposal);
  writeConfig(listing(["notes"]));
  await run();
  expect(fs.readFileSync(elsewhere, "utf8")).toBe("kept");
  expect(fs.lstatSync(proposal).isFile()).toBe(true);
  if (process.platform !== "win32")
    expect(fs.statSync(proposal).mode & 0o777).toBe(0o600);
  expect(fs.readFileSync(proposal, "utf8")).toContain("- name: notes\n");

  writeConfig(listing(["ssn"]));
  await run();
  const replaced = fs.readFileSync(proposal, "utf8");
  expect(replaced).toContain("- name: ssn\n");
  expect(replaced).not.toContain("notes");
});

test("the file holds no value of the input, no other setting and no other column", async () => {
  writeConfig(listing(["phone"]));
  await run();
  expect(fs.readFileSync(proposal, "utf8")).toBe(
    `${atEndOf("metadata")}  - name: phone\n    type: phone_number\n` +
      "    role: linkage\n    is_payload: true\n",
  );
});

test.each([
  {
    where: "a folder that cannot be written",
    skip: process.platform === "win32" || process.getuid?.() === 0,
    block: () => fs.chmodSync(dir, 0o500),
  },
  {
    where: "a folder in the file's place",
    skip: false,
    block: () => fs.mkdirSync(proposal),
  },
])("the message holds the lines instead: $where", async ({ skip, block }) => {
  if (skip) return;
  writeConfig({
    ...listing(["ssn"]),
    standardization: getDefaultStandardization(
      listing(["ssn"]).metadata,
      TERMS,
      { dateInputFormat: "MM/DD/YYYY" },
    ),
  });
  block();
  const files = fs.readdirSync(dir);
  const before = await run();
  expect(fs.readdirSync(dir)).toEqual(files);
  const [, lines] = before.shown.split(addStep("it", "below"));
  const printed = lines.slice(0, lines.indexOf("\n  linkage keys"));
  expect(printed).toContain("\\d");

  fs.chmodSync(dir, 0o700);
  fs.writeFileSync(
    config,
    withProposalPasted(fs.readFileSync(config, "utf8"), printed),
  );
  const after = await run();
  expect(matchedOn(after)).toEqual(matchedOn(before));
  expect(disclosedColumnNames(after.prepared.metadata)).toEqual(["ssn"]);
});

describe("a name a partner chose", () => {
  const HOSTILE = [
    "a\n  - name: b",
    "a\r\n# Add this at the end of",
    'say "it"',
    "it's",
    "a: b",
    "a # b",
    "# a",
    "- a",
    "\u001b[31ma",
    "\u202ea",
    "\u0085",
    "a\\nb",
    "pr\u00e9nom",
    "\u{1f600}",
    "null",
    `${"long ".repeat(60)}\n${"name ".repeat(60)}`,
  ];

  const edit = (names: string[], configPath: string) =>
    sendColumnsEdit(
      names,
      {
        metadata: INFERRED,
        standardization: names.map((name) => ({
          output: name,
          input: name,
          steps: [],
        })),
        undeclaredColumns: [],
      },
      { path: configPath, metadataBlock: INFERRED, standardizationBlock: [] },
      writeFileOwnerOnly,
    );

  test.each([{ writable: true }, { writable: false }])(
    "adds no line, key or entry and pastes as itself (written to the file: $writable)",
    ({ writable }) => {
      if (!writable) fs.mkdirSync(proposal);
      const { lines } = edit(HOSTILE, config);
      expect(lines === undefined).toBe(writable);
      const text = lines?.text ?? fs.readFileSync(proposal, "utf8");
      expect(text).toMatch(/^[\n\x20-\x7e]*$/);
      expect(text.split("\n").filter((line) => line.startsWith("#"))).toEqual([
        atEndOf("metadata").trimEnd(),
        atEndOf("standardization").trimEnd(),
      ]);
      const pasted = YAML.parse(
        withProposalPasted(
          "metadata:\n  - name: ssn\nstandardization:\n  - output: ssn\n",
          text,
        ),
      ) as Record<string, unknown>;
      expect(pasted).toEqual({
        metadata: [
          { name: "ssn" },
          ...HOSTILE.map((name) => ({
            name,
            type: "other",
            role: "payload",
            is_payload: true,
          })),
        ],
        standardization: [
          { output: "ssn" },
          ...HOSTILE.map((name) => ({ output: name, input: name, steps: [] })),
        ],
      });
    },
  );

  test("that looks like a private key is left for the operator to type", () => {
    const name = "-----BEGIN PRIVATE KEY-----MIIE";
    edit([name, "after"], config);
    const text = fs.readFileSync(proposal, "utf8");
    expect(text).toContain(
      "# In place of REPLACE_WITH_NAME, type the name, which Alcove does not " +
        "show because it looks like a private key.\n",
    );
    expect(text).toContain("  - name: REPLACE_WITH_NAME\n");
    expect(text).toContain("  - name: after\n");
    expect(text).not.toContain("BEGIN");
  });

  test("that is the text of that placeholder gets no such note", () => {
    edit(["REPLACE_WITH_NAME"], config);
    const text = fs.readFileSync(proposal, "utf8");
    expect(text).toContain("  - name: REPLACE_WITH_NAME\n");
    expect(text).not.toContain("private key");
  });

  test.skipIf(process.platform === "win32")(
    "a configuration's own path adds no line to a comment",
    () => {
      const odd = path.join(dir, "a\nmetadata: b.yaml");
      edit(["notes2"], odd);
      const text = fs.readFileSync(proposedColumnsPath(odd), "utf8");
      expect(text).not.toMatch(/^metadata/m);
      expect(text.split("\n").filter((l) => l.startsWith("#"))).toHaveLength(2);
    },
  );
});

test.each([
  { csvDelimiter: undefined, argument: "" },
  { csvDelimiter: "\t", argument: "--csv-delimiter=tab " },
  { csvDelimiter: "detect", argument: "--csv-delimiter=detect " },
  { csvDelimiter: "|", argument: `--csv-delimiter=${shellWord("|")} ` },
])(
  "the step on one line prints $csvDelimiter as alcove init takes it",
  ({ csvDelimiter, argument }) => {
    expect(
      newMetadataBlockEditOnOneLine("phone", INFERRED, {
        path: "alcove.yaml",
        csvDelimiter,
      }),
    ).toBe(
      `run alcove init --config-file=columns.yaml ${argument}INPUT_FILE, copy ` +
        "the metadata block of columns.yaml into alcove.yaml and set " +
        "is_payload: true for it there",
    );
  },
);

test("the block alcove init writes sends the columns and keeps the linkage columns", async () => {
  const template = renderConfigTemplate(
    await buildTemplateData(input, "Agency B"),
  );
  const edited = template
    .replace(/(- name: phone\n(?: +.*\n){2} +is_payload: )false/, "$1true")
    .replace(/^( *)# (- name: notes)$/m, "$1$2")
    .replace(
      /^( *)# ( +(?:type: other|role: payload|is_payload: true))$/gm,
      "$1$2",
    );
  const { metadata } = parseExchangeSpec(YAML.parse(edited));
  const resolved = resolveExchangeInputs(
    { linkageTerms: TERMS, metadata },
    "Agency B",
    COLUMNS,
    [],
  );
  expect(
    resolved.metadata.filter((c) => c.isPayload).map((c) => c.name),
  ).toEqual(["phone", "notes"]);
  writeConfig({ linkageTerms: TERMS, metadata });
  expect((await run()).shown).not.toContain("Your terms say you send");
});

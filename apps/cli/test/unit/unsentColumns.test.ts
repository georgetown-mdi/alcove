import fs from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";

import { afterEach, beforeEach, expect, test } from "vitest";
import YAML from "yaml";

import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { getDefaultStandardization } from "@alcove/standardization/builtInStandardization";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";
import { shellWord } from "@alcove/party-files/commandLine";
import { parseExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import { resolveExchangeInputs } from "@alcove/exchange/exchange";
import type { ExchangeDataSpec } from "@alcove/exchange/exchange";

import { buildTemplateData } from "../../src/commands/init";
import { renderConfigTemplate } from "../../src/configTemplate";
import { columnSettingsFor } from "../../src/dataSpec";
import { prepareDataset } from "../../src/commands/exchange";
import { sendColumnsEdit } from "../../src/unsentColumns";
import { captureStdio } from "../loggingTestSupport";
import { streamOf, withStdin } from "../stdinStream";

const COLUMNS = ["first_name", "last_name", "dob", "ssn", "phone", "notes"];
const INFERRED = inferMetadata(COLUMNS, []);
const TERMS = {
  ...getDefaultLinkageTerms("Agency B", INFERRED),
  payload: { send: [{ name: "phone" }, { name: "notes" }] },
};

let dir: string;
let input: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-unsent-columns-"));
  input = path.join(dir, "in.csv");
  fs.writeFileSync(
    input,
    `${COLUMNS.join(",")}\nAda,Lovelace,1965-12-10,223-45-6789,212-555-0101,n\n`,
  );
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** What a run on `spec` shows before it connects. */
async function shownBeforeRun(
  spec: ExchangeDataSpec,
  csvDelimiter?: string,
): Promise<string> {
  const stdio = captureStdio();
  try {
    await withStdin(streamOf(""), () =>
      prepareDataset(
        spec,
        "Agency B",
        input,
        undefined,
        { channel: "filedrop", path: dir },
        csvDelimiter,
        undefined,
        false,
        "alcove.yaml",
      ),
    );
    return stdio.stderrWrites.join("");
  } finally {
    stdio.restore();
  }
}

test("a run whose configuration has no metadata block names the command that writes one", async () => {
  const shown = await shownBeforeRun({ linkageTerms: TERMS });
  expect(shown).toContain(
    "\n    To send them, run:\n" +
      "      alcove init --config-file=columns.yaml INPUT_FILE\n" +
      "    Then copy the metadata block of columns.yaml into alcove.yaml " +
      "and set is_payload: true for each there, " +
      "uncommenting an entry that is commented out. Without them,",
  );
  expect(shown).not.toContain("in the metadata block of alcove.yaml");
});

test("a run whose configuration has the block names the edit alone", async () => {
  const shown = await shownBeforeRun({
    linkageTerms: TERMS,
    metadata: INFERRED,
  });
  expect(shown).toContain(
    "set is_payload: true for each in the metadata block of alcove.yaml",
  );
  expect(shown).not.toContain("alcove init");
});

test.each([
  {
    listed: ["phone"],
    step:
      "set is_payload: true for it in the metadata block of alcove.yaml, " +
      "adding its entry with type: phone_number and role: linkage, so that " +
      "it goes on being matched on. Without it,",
  },
  {
    listed: ["phone", "notes"],
    step:
      "set is_payload: true for each in the metadata block of alcove.yaml, " +
      "adding an entry with type: phone_number and role: linkage for phone, " +
      "so that it goes on being matched on. Give every other column a role " +
      "other than ignored, and add an entry with role: payload for one the " +
      "block does not list. Without them,",
  },
])(
  "a column found by name and matched on takes its entry with role: linkage ($listed)",
  async ({ listed, step }) => {
    const linkageTerms = {
      ...TERMS,
      payload: { send: listed.map((name) => ({ name })) },
    };
    const metadata = INFERRED.filter(
      ({ name }) => name !== "phone" && name !== "notes",
    );
    const shown = await shownBeforeRun({ linkageTerms, metadata });
    expect(shown).toContain(step);
    expect(shown).not.toContain("standardization block");

    const followed = [
      ...metadata,
      ...listed.map((name) => ({
        name,
        type: name === "phone" ? ("phone_number" as const) : ("other" as const),
        role: name === "phone" ? ("linkage" as const) : ("payload" as const),
        isPayload: true,
      })),
    ];
    const after = await shownBeforeRun({ linkageTerms, metadata: followed });
    expect(after).not.toContain("linkage_terms lists");
    expect(after).toMatch(/matched on.*: .*[Pp]hone/);
  },
);

test.each([
  {
    listed: ["phone"],
    step:
      "so that it goes on being matched on, and add an entry for the field, " +
      "with its steps, to the standardization block. Without it,",
  },
  {
    listed: ["phone", "notes"],
    step:
      "for one the block does not list. For phone, add an entry for the " +
      "field, with its steps, to the standardization block. Without them,",
  },
])(
  "beside a standardization block, following the step keeps the found column's cleaning ($listed)",
  async ({ listed, step }) => {
    const linkageTerms = {
      ...TERMS,
      payload: { send: listed.map((name) => ({ name })) },
    };
    const metadata = INFERRED.filter(
      ({ name }) => name !== "phone" && name !== "notes",
    );
    const standardization = getDefaultStandardization(metadata, linkageTerms, {
      dateInputFormat: "YYYY-MM-DD",
    });
    const spec = { linkageTerms, metadata, standardization };
    const rows = { rawRows: [], columns: COLUMNS };
    const cleaningOfPhone = (entries: Standardization | undefined) =>
      entries?.filter(({ input }) => input === "phone");
    const before = columnSettingsFor(spec, rows)!;
    expect(cleaningOfPhone(before.standardization)![0].steps).not.toHaveLength(
      0,
    );

    const shown = await shownBeforeRun(spec);
    expect(shown).toContain(step);

    const followed = {
      linkageTerms,
      metadata: [
        ...metadata,
        ...listed.map((name) => ({
          name,
          type:
            name === "phone" ? ("phone_number" as const) : ("other" as const),
          role: name === "phone" ? ("linkage" as const) : ("payload" as const),
          isPayload: true,
        })),
      ],
      standardization: shown.includes("to the standardization block")
        ? [...standardization, ...before.found.standardization]
        : standardization,
    };
    expect(
      cleaningOfPhone(columnSettingsFor(followed, rows)!.standardization),
    ).toEqual(cleaningOfPhone(before.standardization));
    expect(await shownBeforeRun(followed)).not.toContain("linkage_terms lists");
  },
);

test("an entry init writes active is not said to be commented out", () => {
  expect(
    sendColumnsEdit(["phone"], INFERRED, {
      path: "alcove.yaml",
      csvDelimiter: undefined,
      metadataBlock: undefined,
    }),
  ).toBe(
    "run:\n  alcove init --config-file=columns.yaml INPUT_FILE\nThen copy " +
      "the metadata block of columns.yaml into alcove.yaml and set " +
      "is_payload: true for it there",
  );
});

test("the command names the delimiter the run read its input by", async () => {
  fs.writeFileSync(input, fs.readFileSync(input, "utf8").replaceAll(",", ";"));
  expect(await shownBeforeRun({ linkageTerms: TERMS }, ";")).toContain(
    `\n      alcove init --config-file=columns.yaml --csv-delimiter=${shellWord(";")} ` +
      "INPUT_FILE\n",
  );
});

test.each([
  { csvDelimiter: "\t", argument: "--csv-delimiter=tab " },
  { csvDelimiter: "detect", argument: "--csv-delimiter=detect " },
  { csvDelimiter: "|", argument: `--csv-delimiter=${shellWord("|")} ` },
])("$csvDelimiter is printed as alcove init takes it", (params) => {
  expect(
    sendColumnsEdit(["phone"], INFERRED, {
      path: "alcove.yaml",
      csvDelimiter: params.csvDelimiter,
      metadataBlock: undefined,
    }),
  ).toContain(` ${params.argument}INPUT_FILE`);
});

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
  expect(await shownBeforeRun({ linkageTerms: TERMS, metadata })).not.toContain(
    "linkage_terms lists",
  );
});

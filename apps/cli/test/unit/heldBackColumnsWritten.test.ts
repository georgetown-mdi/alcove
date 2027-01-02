import fs from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";

import { afterEach, beforeEach, expect, test } from "vitest";
import YAML from "yaml";

import {
  ALIAS_TYPE_META_MAP,
  HELD_BACK_NAME_PARTS,
  HELD_BACK_NAME_ROWS,
  inferMetadataForEveryColumn,
  RELATIVE_SENT_ORDERS,
} from "@alcove/linkage-terms/metadata";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { SEMANTIC_TYPES } from "@alcove/linkage-terms/semanticType";
import { parseExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import { resolveExchangeInputs } from "@alcove/exchange/exchange";
import { minimalPreparedExchange } from "@alcove/exchange/testing/minimalExchange";

import { buildDataSpec } from "../../src/dataSpec";
import { buildSaveSpec } from "../../src/commands/zeroSetup";
import { buildTemplateData } from "../../src/commands/init";
import { renderConfigTemplate } from "../../src/configTemplate";
import { saveConfig } from "../../src/config";

// An older version refuses a configuration naming a type it does not know, so
// no command writes a held back type. The headers are the whole table, with one
// name of each held back form and of each form sent of a relative, so a type
// added to it is covered.
const WORDS: typeof HELD_BACK_NAME_PARTS = {
  ...HELD_BACK_NAME_PARTS,
  ordinal: ["12"],
  held: ["former_last_name"],
  relative_held: ["former_last_name"],
  relative_sent: ["work_city"],
};
function nameOf(order: string): string {
  return order
    .split(" ")
    .map((token) => WORDS[token.replace("?", "")].at(-1))
    .join("_");
}

const HELD_BACK_NAMES = HELD_BACK_NAME_ROWS.flatMap(({ orders }) =>
  orders.map(nameOf),
);
const RELATIVE_SENT_NAMES = RELATIVE_SENT_ORDERS.map(nameOf);
const UNDECLARED_NAMES = [...HELD_BACK_NAMES, ...RELATIVE_SENT_NAMES];
const HEADER = [
  "first_name",
  "last_name",
  "dob",
  ...[...new Set([...Object.keys(ALIAS_TYPE_META_MAP), ...UNDECLARED_NAMES])]
    .filter((name) => !["first_name", "last_name", "dob"].includes(name))
    .flatMap((name) => [name, `#${name}`]),
];

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-held-back-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Every type `yaml` names, in a commented example or not. */
function typesNamedIn(yaml: string): string[] {
  return [
    ...new Set(
      [...yaml.matchAll(/^[\s#-]*type: *"?(\w+)/gm)].map((match) => match[1]),
    ),
  ];
}

function expectOnlyKnownTypes(yaml: string): void {
  const types = typesNamedIn(yaml);
  expect(types).toContain("ssn");
  expect(
    types.filter(
      (type) => !(SEMANTIC_TYPES as readonly string[]).includes(type),
    ),
  ).toEqual([]);
}

test("alcove init writes no held back type, and lists such a column as not declared", async () => {
  const input = path.join(dir, "in.csv");
  fs.writeFileSync(input, `${HEADER.join(",")}\n`);

  const data = await buildTemplateData(input, "Agency A");
  const template = renderConfigTemplate(data);

  expectOnlyKnownTypes(template);
  expect(parseExchangeSpec(YAML.parse(template)).metadata).toEqual(
    data.metadata,
  );
  expect(data.undeclaredColumns).toEqual(
    expect.arrayContaining(UNDECLARED_NAMES),
  );
});

test.each([
  ["an invitation", undefined],
  ["an acceptance", getDefaultLinkageTerms("Agency B")],
])("%s writes no held back type", (_command, terms) => {
  const dataSpec = buildDataSpec({
    identity: "Agency A",
    ...(terms !== undefined ? { terms } : {}),
    rows: { rawRows: [], columns: HEADER, sanitizedColumnPositions: [] },
    listColumns: HEADER,
  });
  expectOnlyKnownTypes(YAML.stringify(dataSpec));
  const declared = new Map(
    dataSpec.metadata.map(({ name, ...entry }) => [name, entry]),
  );
  for (const name of UNDECLARED_NAMES)
    expect(declared.get(name), name).toEqual({
      type: "other",
      role: "payload",
      isPayload: false,
    });
});

test("a saved quick exchange writes a held back column so that is_payload alone sends it, and a relative's detail as sent", () => {
  const configFile = path.join(dir, "alcove.yaml");
  const terms = getDefaultLinkageTerms(
    "Agency A",
    inferMetadataForEveryColumn(HEADER, [], { mode: "direct" }),
  );
  const { metadata } = resolveExchangeInputs(
    { linkageTerms: terms },
    undefined,
    HEADER,
    [],
    "direct",
  );
  saveConfig(
    configFile,
    buildSaveSpec(
      { channel: "filedrop", path: "/mnt/share" },
      minimalPreparedExchange({ linkageTerms: terms, metadata }),
    ),
  );

  const yaml = fs.readFileSync(configFile, "utf8");
  expectOnlyKnownTypes(yaml);
  const saved = new Map(
    parseExchangeSpec(YAML.parse(yaml)).metadata?.map(({ name, ...entry }) => [
      name,
      entry,
    ]),
  );
  for (const name of UNDECLARED_NAMES)
    expect(saved.get(name), name).toEqual({
      type: "other",
      role: "payload",
      isPayload: RELATIVE_SENT_NAMES.includes(name),
    });
});

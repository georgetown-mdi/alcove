import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, beforeEach, expect, test } from "vitest";
import type { MockInstance } from "vitest";
import YAML from "yaml";
import { encodeInvitation } from "@alcove/exchange-file/invitation";
import { getDefaultStandardization } from "@alcove/standardization/builtInStandardization";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

import { buildCli } from "../../../src/cliParser";
import { saveConfig } from "../../../src/config";
import { saveKeyFile } from "../../../src/keyFile";
import { captureProcessExit } from "../../exitCapture";
import { captureStdio } from "../../loggingTestSupport";

// A completed run saves the columns and cleaning its configuration lacks, and
// the next run over a file with more columns matches the same rows under the
// same labels, on both sides. `alcove exchange` and `alcove accept` on two
// parties through the real builder and handlers, over filedrop, since nothing
// here depends on the channel.

const SECRET = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

const COLUMNS = ["client_id", "last_name", "dob", "notes"];

type Rows = string[][];
const OURS: Rows = [
  ["a1", "SMITH", "01/25/1980", "x"],
  ["a2", "O'Brien", "02/03/1975", "y"],
  ["a3", "BROWN", "11/30/1990", "z"],
];
const THEIRS: Rows = [
  ["b1", "Smith", "01/25/1980", "x"],
  ["b2", "O BRIEN", "02/03/1975", "y"],
  ["b3", "WHITE", "05/06/1988", "z"],
];
const MATCHED = { ours: ["a1", "a2"], theirs: ["b1", "b2"] };

/** `rows` with an ID column ahead of the first and a second date of birth and
 * last name ahead of the ones matched on, none of which match. */
const withColumnsAdded = (rows: Rows): Rows =>
  rows.map((row, at) => [
    `case-${at}`,
    row[0],
    `Other${at}`,
    "09/09/1999",
    ...row.slice(1),
  ]);
const COLUMNS_ADDED = [
  "case_id",
  "client_id",
  "surname",
  "birth_date",
  ...COLUMNS.slice(1),
];

let work: string;
let exitSpy: MockInstance<typeof process.exit>;

beforeEach(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-saved-columns-"));
  exitSpy = captureProcessExit();
});

afterEach(() => {
  exitSpy.mockRestore();
  fs.rmSync(work, { recursive: true, force: true });
});

const at = (name: string) => path.join(work, name);

type Party = "ours" | "theirs";
const PARTIES: readonly Party[] = ["ours", "theirs"];

const termsNaming = (identity: string): LinkageTerms => ({
  version: "1.0.0",
  identity,
  date: "2026-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: true },
  deduplicate: false,
  linkageFields: [
    { name: "last", type: "last_name" },
    { name: "born", type: "date_of_birth" },
  ],
  linkageKeys: [
    { name: "NAME DOB", elements: [{ field: "last" }, { field: "born" }] },
  ],
});

function writeInput(party: Party, columns: string[], rows: Rows): void {
  fs.writeFileSync(
    at(`${party}.csv`),
    [columns, ...rows].map((row) => row.join(",")).join("\n") + "\n",
  );
}

function provision(party: Party, spec: Partial<ExchangeSpec> = {}): void {
  fs.mkdirSync(at("drop"), { recursive: true });
  saveConfig(at(`${party}.yaml`), {
    connection: {
      channel: "filedrop",
      path: at("drop"),
      options: { pollIntervalMs: 1 },
    },
    linkageTerms: termsNaming(party),
    ...spec,
  });
  saveKeyFile(at(`${party}.key`), { sharedSecret: SECRET });
}

const configText = (party: Party) =>
  fs.readFileSync(at(`${party}.yaml`), "utf8");

function blocks(party: Party): Pick<ExchangeSpec, "metadata"> & {
  metadata?: Array<{ name: string }>;
  standardization?: Array<{ output: string; input: string }>;
} {
  const { metadata, standardization } = YAML.parse(configText(party));
  return { metadata, standardization };
}

const runArgs = (party: Party) => [
  at(`${party}.csv`),
  at(`${party}-out`),
  "--config-file",
  at(`${party}.yaml`),
  "--key-file",
  at(`${party}.key`),
  "--peer-timeout",
  "30s",
  "--no-record",
  "--log-level",
  "error",
];

/** Run a command for each party and give what each printed of what it saved. */
async function runBoth(
  commands: Record<Party, string[]> = {
    ours: ["exchange", ...runArgs("ours")],
    theirs: ["exchange", ...runArgs("theirs")],
  },
): Promise<Record<Party, string[]>> {
  for (const party of PARTIES)
    fs.rmSync(at(`${party}-out`), { recursive: true, force: true });
  const stdio = captureStdio();
  try {
    const settled = await Promise.allSettled(
      PARTIES.map((party) =>
        buildCli(commands[party]).exitProcess(false).fail(false).parseAsync(),
      ),
    );
    const failed = settled.find(({ status }) => status === "rejected");
    if (failed !== undefined)
      throw new Error(stdio.stderrWrites.join(""), { cause: failed });
  } finally {
    stdio.restore();
  }
  expect(exitSpy.mock.calls.filter(([code]) => code !== 0)).toEqual([]);
  const lines = stdio.stderrWrites.join("").split("\n");
  return Object.fromEntries(
    PARTIES.map((party) => [
      party,
      lines.filter((line) => line.startsWith(`saved in ${at(party)}.yaml: `)),
    ]),
  ) as Record<Party, string[]>;
}

/** The result of `party`'s last run: its header, and its row labels sorted. */
function resultOf(party: Party): { header: string[]; labels: string[] } {
  const [name, ...others] = fs
    .readdirSync(at(`${party}-out`))
    .filter((file) => file.startsWith("alcove-results-"));
  expect(others).toEqual([]);
  const [header, ...rows] = fs
    .readFileSync(path.join(at(`${party}-out`), name), "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => line.split(","));
  return { header, labels: rows.map(([label]) => label).sort() };
}

function expectMatched(): void {
  for (const party of PARTIES)
    expect(resultOf(party).labels, party).toEqual(MATCHED[party]);
}

const INFERRED = inferMetadata(COLUMNS, []);
const DEFAULT_CLEANING = getDefaultStandardization(
  INFERRED,
  termsNaming("ours"),
  { dateInputFormat: "MM/DD/YYYY" },
);

test.each<{
  stated: string;
  spec: Partial<ExchangeSpec>;
  gains: Array<"metadata" | "standardization">;
}>([
  { stated: "neither block", spec: {}, gains: ["metadata", "standardization"] },
  {
    stated: "the columns",
    spec: { metadata: INFERRED },
    gains: ["standardization"],
  },
  {
    stated: "the cleaning",
    spec: { standardization: DEFAULT_CLEANING },
    gains: ["metadata"],
  },
  {
    stated: "both blocks",
    spec: { metadata: INFERRED, standardization: DEFAULT_CLEANING },
    gains: [],
  },
])(
  "over a configuration stating $stated, a later file with more columns matches the same rows under the same labels",
  async ({ spec, gains }) => {
    provision("ours", spec);
    provision("theirs");
    writeInput("ours", COLUMNS, OURS);
    writeInput("theirs", COLUMNS, THEIRS);
    const before = blocks("ours");

    const printed = await runBoth();
    expectMatched();
    expect(printed.ours).toHaveLength(gains.length > 0 ? 1 : 0);
    expect(printed.theirs).toHaveLength(1);
    const saved = blocks("ours");
    expect(saved.metadata?.map(({ name }) => name)).toEqual([
      "client_id",
      "last_name",
      "dob",
    ]);
    expect(saved.standardization?.map(({ input }) => input)).toEqual([
      "last_name",
      "dob",
    ]);
    for (const block of ["metadata", "standardization"] as const)
      if (gains.includes(block)) expect(before[block]).toBeUndefined();
      else expect(saved[block]).toEqual(before[block]);

    const afterFirst = [configText("ours"), configText("theirs")];
    writeInput("ours", COLUMNS_ADDED, withColumnsAdded(OURS));
    writeInput("theirs", COLUMNS_ADDED, withColumnsAdded(THEIRS));
    expect(await runBoth()).toEqual({ ours: [], theirs: [] });
    expectMatched();
    expect([configText("ours"), configText("theirs")]).toEqual(afterFirst);
  },
  90_000,
);

const LISTED = inferMetadata(["client_id", "last_name"], []);
const LISTED_CLEANING = getDefaultStandardization(LISTED, {
  ...termsNaming("ours"),
  linkageFields: [{ name: "last", type: "last_name" }],
});

test.each<{ stated: string; spec: Partial<ExchangeSpec> }>([
  {
    stated: "both blocks",
    spec: { metadata: LISTED, standardization: LISTED_CLEANING },
  },
  { stated: "the columns", spec: { metadata: LISTED } },
])(
  "a date of birth column found by its name, beside $stated, is the one a later run reads where the file has gained another ahead of it",
  async ({ spec }) => {
    provision("ours", spec);
    provision("theirs");
    const unsaved = configText("ours");
    writeInput("ours", COLUMNS, OURS);
    writeInput("theirs", COLUMNS, THEIRS);

    expect((await runBoth()).ours).toEqual([
      expect.stringContaining("the column this run found by its name"),
    ]);
    expectMatched();
    expect(blocks("ours").metadata?.map(({ name }) => name)).toEqual([
      "client_id",
      "last_name",
      "dob",
    ]);
    expect(blocks("ours").standardization?.map(({ input }) => input)).toEqual([
      "last_name",
      "dob",
    ]);

    const saved = configText("ours");
    writeInput("ours", COLUMNS_ADDED, withColumnsAdded(OURS));
    expect((await runBoth()).ours).toEqual([]);
    expectMatched();
    expect(configText("ours")).toBe(saved);

    // Without the entries the same file reads the column ahead, and matches
    // nobody, which saves nothing.
    fs.writeFileSync(at("ours.yaml"), unsaved);
    expect((await runBoth()).ours).toEqual([]);
    expect(resultOf("ours").labels).toEqual([]);
    expect(blocks("ours").metadata).toHaveLength(LISTED.length);
  },
  90_000,
);

test("a file whose dates do not settle their layout saves the columns, and a later one the cleaning", async () => {
  const early = (rows: Rows): Rows => rows.filter((_, row) => row === 1);
  provision("ours");
  provision("theirs");
  writeInput("ours", COLUMNS, early(OURS));
  writeInput("theirs", COLUMNS, early(THEIRS));
  await runBoth();
  expect(blocks("ours").metadata).toHaveLength(3);
  expect(blocks("ours").standardization).toBeUndefined();

  writeInput("ours", COLUMNS_ADDED, withColumnsAdded(OURS));
  writeInput("theirs", COLUMNS_ADDED, withColumnsAdded(THEIRS));
  await runBoth();
  expectMatched();
  expect(blocks("ours").standardization?.map(({ input }) => input)).toEqual([
    "last_name",
    "dob",
  ]);
}, 90_000);

test("a run that does not send a listed column saves nothing, so the lines that send it fit", async () => {
  provision("ours", {
    linkageTerms: {
      ...termsNaming("ours"),
      // A stated `receive` list, so that no run writes one.
      payload: { send: [{ name: "last_name" }], receive: [] },
    },
    metadata: inferMetadata(["client_id", "dob"], []),
  });
  provision("theirs");
  writeInput("ours", COLUMNS, OURS);
  writeInput("theirs", COLUMNS, THEIRS);
  const before = configText("ours");
  const theirsBefore = configText("theirs");

  expect((await runBoth()).ours).toEqual([]);
  expectMatched();
  expect(configText("ours")).toBe(before);

  const config = YAML.parseDocument(before);
  for (const entry of YAML.parse(
    fs.readFileSync(at("ours.proposed-columns.yaml"), "utf8"),
  ))
    config.addIn(["metadata"], config.createNode(entry));
  fs.writeFileSync(at("ours.yaml"), String(config));
  // The partner's first run recorded that this side sends no column.
  expect(configText("theirs")).toContain("receive: []");
  fs.writeFileSync(at("theirs.yaml"), theirsBefore);
  await runBoth();
  // The last names differ in case and punctuation, so these match cleaned only.
  expectMatched();
  expect(resultOf("theirs").header).toContain("last_name");
  expect(blocks("ours").standardization?.map(({ input }) => input)).toEqual([
    "last_name",
    "dob",
  ]);
}, 90_000);

test("a run that matches nobody saves nothing", async () => {
  provision("ours");
  provision("theirs");
  writeInput("ours", COLUMNS, [OURS[2]]);
  writeInput("theirs", COLUMNS, [THEIRS[2]]);
  expect(await runBoth()).toEqual({ ours: [], theirs: [] });
  for (const party of PARTIES)
    expect(blocks(party)).toEqual({
      metadata: undefined,
      standardization: undefined,
    });
}, 90_000);

test("a run that fails saves nothing", async () => {
  provision("ours");
  provision("theirs");
  saveKeyFile(at("theirs.key"), { sharedSecret: `${"B".repeat(42)}A` });
  writeInput("ours", COLUMNS, OURS);
  writeInput("theirs", COLUMNS, THEIRS);
  const before = PARTIES.map(configText);
  await expect(runBoth()).rejects.toThrow();
  expect(PARTIES.map(configText)).toEqual(before);
}, 90_000);

test("a party given no result saves, and its partner that matched does", async () => {
  provision("ours", {
    linkageTerms: {
      ...termsNaming("ours"),
      output: { expectsOutput: false, shareWithPartner: true },
    },
  });
  provision("theirs", {
    linkageTerms: {
      ...termsNaming("theirs"),
      output: { expectsOutput: true, shareWithPartner: false },
    },
  });
  writeInput("ours", COLUMNS, OURS);
  writeInput("theirs", COLUMNS, THEIRS);
  await runBoth();
  for (const party of PARTIES)
    expect(blocks(party).metadata, party).toHaveLength(3);
}, 90_000);

test("include_own_columns: all returns every column of the input before and after the save", async () => {
  provision("ours", { includeOwnColumns: "all" });
  provision("theirs");
  writeInput("ours", COLUMNS, OURS);
  writeInput("theirs", COLUMNS, THEIRS);
  await runBoth();
  const { header } = resultOf("ours");
  expect(header).toEqual(expect.arrayContaining(COLUMNS));
  expect(resultOf("theirs").header).not.toContain("notes");
  expect(blocks("ours").metadata?.map(({ name }) => name)).toEqual(COLUMNS);

  await runBoth();
  expect(resultOf("ours").header).toEqual(header);
  expect(resultOf("theirs").header).not.toContain("notes");
}, 90_000);

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "a configuration that cannot be written leaves the run complete (skipped as root)",
  async () => {
    provision("ours", {
      linkageTerms: { ...termsNaming("ours"), payload: { receive: [] } },
    });
    provision("theirs");
    writeInput("ours", COLUMNS, OURS);
    writeInput("theirs", COLUMNS, THEIRS);
    fs.chmodSync(at("ours.yaml"), 0o444);
    const before = configText("ours");
    const exitCode = process.exitCode;
    expect((await runBoth()).ours).toEqual([]);
    expect(process.exitCode).toBe(exitCode);
    expectMatched();
    expect(configText("ours")).toBe(before);
  },
  90_000,
);

test.each([
  { key: "a stored key", storesKey: true },
  { key: "no stored key", storesKey: false },
])(
  "an acceptance that keeps a configuration and runs, over $key, saves its columns and cleaning",
  async ({ storesKey }) => {
    provision("ours");
    provision("theirs");
    const invited = `${"B".repeat(42)}A`;
    fs.rmSync(at("theirs.key"));
    saveKeyFile(at("theirs.key"), { sharedSecret: invited });
    if (!storesKey) fs.rmSync(at("ours.key"));
    const invitation = await encodeInvitation({
      version: "1",
      linkageTerms: termsNaming("theirs"),
      sharedSecret: invited,
      expires: new Date(Date.now() + 3_600_000).toISOString(),
    });
    writeInput("ours", COLUMNS, OURS);
    writeInput("theirs", COLUMNS, THEIRS);
    const printed = await runBoth({
      ours: [
        "accept",
        pathToFileURL(at("drop")).href,
        invitation,
        "--consent-to-terms",
        ...runArgs("ours"),
      ],
      theirs: ["exchange", ...runArgs("theirs")],
    });
    expectMatched();
    expect(printed.ours).toHaveLength(1);
    expect(blocks("ours").metadata).toHaveLength(3);
    expect(blocks("ours").standardization).toHaveLength(2);
  },
  90_000,
);

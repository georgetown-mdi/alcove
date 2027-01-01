import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, beforeEach, expect, test } from "vitest";
import type { MockInstance } from "vitest";
import YAML from "yaml";
import type { ColumnMetadata } from "@alcove/linkage-terms/metadata";

import { buildCli } from "../../../src/cliParser";
import { captureProcessExit } from "../../exitCapture";
import { captureStdio } from "../../loggingTestSupport";

// A quick exchange with `--save` writes the columns and cleaning its run used,
// and `alcove exchange` over the saved file matches as the quick exchange did
// and sends what it sent. Two parties through the real builder and handlers,
// over filedrop, since nothing here depends on the channel.

type Rows = string[][];

// Our dates have the day first, which a file with no day above 12 does not
// show; the partner's have the year first.
const COLUMNS = ["client_id", "last_name", "first_name", "dob"];
const OURS_COLUMNS = [...COLUMNS, "birth_date", "program", "Guardian Phone"];
const OURS: Rows = [
  ["a1", "SMITH", "JOHN", "25/01/1980", "09/09/1999", "p1", "555-0101"],
  ["a2", "JONES", "MARY", "02/03/1975", "09/09/1999", "p2", "555-0102"],
  ["a3", "BROWN", "ROBERT", "30/11/1990", "09/09/1999", "p3", "555-0103"],
];
const THEIRS: Rows = [
  ["b1", "Smith", "John", "1980-01-25"],
  ["b2", "Jones", "Mary", "1975-03-02"],
  ["b3", "White", "James", "1988-06-05"],
];
/** The record of each file whose day is not above 12, a match. */
const early = (rows: Rows): Rows => [rows[1]];

type Party = "ours" | "theirs";
const PARTIES: readonly Party[] = ["ours", "theirs"];

let work: string;
let exitSpy: MockInstance<typeof process.exit>;

beforeEach(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-quick-saved-"));
  fs.mkdirSync(path.join(work, "drop"));
  exitSpy = captureProcessExit();
});

afterEach(() => {
  exitSpy.mockRestore();
  fs.rmSync(work, { recursive: true, force: true });
});

const at = (name: string) => path.join(work, name);

function writeInputs(
  ours: Rows,
  theirs: Rows,
  oursColumns = OURS_COLUMNS,
): void {
  const write = (party: Party, columns: string[], rows: Rows) =>
    fs.writeFileSync(
      at(`${party}.csv`),
      [columns, ...rows].map((row) => row.join(",")).join("\n") + "\n",
    );
  write("ours", oursColumns, ours);
  write("theirs", COLUMNS, theirs);
}

const commonArgs = (party: Party) => [
  at(`${party}.csv`),
  at(`${party}-out`),
  `--config-file=${at(`${party}.yaml`)}`,
  `--key-file=${at(`${party}.key`)}`,
  "--polling-frequency=50ms",
  "--peer-timeout=30s",
  "--no-record",
  "--log-level=error",
];
const quick = (party: Party, ...flags: string[]) => [
  pathToFileURL(at("drop")).href,
  ...commonArgs(party),
  `--identity=${party}`,
  ...flags,
];
const exchange = (party: Party) => ["exchange", ...commonArgs(party)];

/** Run a command for each party, and give what both wrote on stderr. */
async function runBoth(commands: Record<Party, string[]>): Promise<string> {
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
  return stdio.stderrWrites.join("");
}

const runBothSaving = () =>
  runBoth({ ours: quick("ours", "--save"), theirs: quick("theirs", "--save") });
const runBothAgain = () =>
  runBoth({ ours: exchange("ours"), theirs: exchange("theirs") });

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

const configText = (party: Party) =>
  fs.readFileSync(at(`${party}.yaml`), "utf8");

interface Saved {
  metadata: Array<
    Pick<ColumnMetadata, "name" | "type" | "role"> & { is_payload: boolean }
  >;
  standardization?: Array<{
    input: string;
    steps: Array<{ params?: { input_format?: string } }>;
  }>;
  linkage_terms: { payload?: { receive?: Array<{ name: string }> } };
}
const saved = (party: Party) => YAML.parse(configText(party)) as Saved;
const inputFormats = (party: Party) =>
  saved(party).standardization?.flatMap(({ steps }) =>
    steps.flatMap(({ params }) => params?.input_format ?? []),
  );

/** Change the configuration of `party` as its owner would in an editor. */
function edit(party: Party, change: (config: Saved) => void): void {
  const config = saved(party);
  change(config);
  fs.writeFileSync(at(`${party}.yaml`), YAML.stringify(config));
}

const UNSETTLED =
  "the cleaning is not saved: this run took the dates in dob to be MM/DD/YYYY";

test("the saved file has the cleaning, so a later file whose dates do not show their layout matches, and sends the same columns", async () => {
  writeInputs(OURS, THEIRS);
  expect(await runBothSaving()).not.toContain("the cleaning is not saved");
  expect(resultOf("ours").labels).toEqual(["a1", "a2"]);
  const sent = resultOf("theirs").header;
  expect(sent).toContain("program");
  expect(inputFormats("ours")).toEqual(["DD/MM/YYYY"]);
  expect(inputFormats("theirs")).toEqual(["YYYY-MM-DD"]);
  expect(saved("ours").metadata.map(({ name }) => name)).toEqual(OURS_COLUMNS);
  // A second date of birth is not matched on, and no later run takes it up.
  expect(saved("ours").metadata).toContainEqual({
    name: "birth_date",
    type: "date_of_birth",
    role: "payload",
    is_payload: false,
  });

  const before = PARTIES.map(configText);
  // A column the later file gains is not sent.
  writeInputs(
    early(OURS).map((row) => [...row, "n2"]),
    early(THEIRS),
    [...OURS_COLUMNS, "notes"],
  );
  await runBothAgain();
  expect(resultOf("ours").labels).toEqual(["a2"]);
  expect(resultOf("theirs").labels).toEqual(["b2"]);
  expect(resultOf("theirs").header).toEqual(sent);
  expect(PARTIES.map(configText)).toEqual(before);
}, 90_000);

test("without the cleaning, the same later file matches nothing", async () => {
  writeInputs(OURS, THEIRS);
  await runBothSaving();
  edit("ours", (config) => delete config.standardization);
  writeInputs(early(OURS), early(THEIRS));
  await runBothAgain();
  expect(resultOf("ours").labels).toEqual([]);
}, 90_000);

test("dates that do not show their layout save the columns alone and say so, and a later exchange adds the cleaning", async () => {
  // Month first on our side, so that the guess is right and the run matches.
  const monthFirst = [["a2", "JONES", "MARY", "03/02/1975", "", "p2", "5"]];
  writeInputs(monthFirst, early(THEIRS));
  const printed = await runBothSaving();
  expect(printed.split(UNSETTLED)).toHaveLength(2);
  expect(saved("ours").metadata).toHaveLength(OURS_COLUMNS.length);
  expect(saved("ours").standardization).toBeUndefined();
  expect(inputFormats("theirs")).toEqual(["YYYY-MM-DD"]);

  writeInputs(OURS, THEIRS);
  await runBothAgain();
  expect(resultOf("ours").labels).toEqual(["a1", "a2"]);
  expect(inputFormats("ours")).toEqual(["DD/MM/YYYY"]);
}, 90_000);

test("a run that matched nobody saves the columns without the cleaning", async () => {
  writeInputs([OURS[2]], [THEIRS[2]]);
  await runBothSaving();
  for (const party of PARTIES) {
    expect(saved(party).metadata.length, party).toBeGreaterThan(0);
    expect(saved(party).standardization, party).toBeUndefined();
  }
}, 90_000);

test("a common ID that labels the rows is saved as the label, with the cleaning, so a later file matches under the same labels", async () => {
  const columns = ["common_id", ...COLUMNS.slice(1)];
  const ours = OURS.map((row) => row.slice(0, columns.length));
  writeInputs(ours, THEIRS, columns);
  await runBothSaving();
  const { header, labels } = resultOf("ours");
  expect(header[0]).toBe("common_id");
  expect(labels).toEqual(["a1", "a2"]);
  expect(saved("ours").metadata[0]).toMatchObject({
    name: "common_id",
    role: "identifier",
    is_payload: false,
  });
  expect(inputFormats("ours")).toEqual(["DD/MM/YYYY"]);

  // The label stays where the later file gains an ID column.
  writeInputs(
    early(ours).map((row) => [...row, "c2"]),
    early(THEIRS),
    [...columns, "client_id"],
  );
  await runBothAgain();
  expect(resultOf("ours").header[0]).toBe("common_id");
  expect(resultOf("ours").labels).toEqual(["a2"]);
}, 90_000);

test("after a quick exchange that matched nothing, a later exchange adds the cleaning beside columns no field is read from", async () => {
  const columns = [...OURS_COLUMNS, "common_id"];
  const ours = OURS.map((row, at) => [...row, `m${at}`]);
  writeInputs([ours[2]], [THEIRS[2]], columns);
  await runBothSaving();
  expect(resultOf("ours").labels).toEqual([]);
  expect(saved("ours").standardization).toBeUndefined();

  writeInputs(ours, THEIRS, columns);
  await runBothAgain();
  expect(resultOf("ours").labels).toEqual(["a1", "a2"]);
  expect(inputFormats("ours")).toEqual(["DD/MM/YYYY"]);

  writeInputs(early(ours), early(THEIRS), columns);
  await runBothAgain();
  expect(resultOf("ours").labels).toEqual(["a2"]);
}, 120_000);

test.each([
  { dates: "that show their layout", rows: OURS, formats: ["DD/MM/YYYY"] },
  { dates: "that do not", rows: early(OURS), formats: undefined },
])(
  "where the partner did not choose to save, the configuration alone is saved by the same rules, over dates $dates",
  async ({ rows, formats }) => {
    // Any date of ours matches: the partner's file has it read either way.
    writeInputs(rows, [...THEIRS, ["b4", "Jones", "Mary", "1975-02-03"]]);
    const printed = await runBoth({
      ours: quick("ours", "--save"),
      theirs: quick("theirs"),
    });
    expect(resultOf("ours").labels).toContain("a2");
    expect(inputFormats("ours")).toEqual(formats);
    expect(printed.includes(UNSETTLED)).toBe(formats === undefined);
    for (const absent of ["ours.key", "theirs.yaml", "theirs.key"])
      expect(fs.existsSync(at(absent)), absent).toBe(false);
  },
  90_000,
);

test("is_payload: true alone sends a column the quick exchange held back", async () => {
  writeInputs(OURS, THEIRS);
  await runBothSaving();
  const column = "Guardian Phone";
  expect(resultOf("theirs").header).not.toContain(column);

  edit("ours", ({ metadata }) => {
    metadata.find(({ name }) => name === column)!.is_payload = true;
  });
  // The partner's file holds ours to the columns the quick exchange sent.
  edit("theirs", (config) => delete config.linkage_terms.payload?.receive);
  await runBothAgain();
  expect(resultOf("theirs").header).toContain(column);
  expect(resultOf("theirs").labels).toEqual(["b1", "b2"]);
}, 90_000);

test("include_own_columns: all returns every column of the input after the save", async () => {
  writeInputs(OURS, THEIRS);
  await runBothSaving();
  edit("ours", (config) =>
    Object.assign(config, { include_own_columns: "all" }),
  );
  await runBothAgain();
  expect(resultOf("ours").header).toEqual(expect.arrayContaining(OURS_COLUMNS));
}, 90_000);

test("a configuration already there is left as it is, with --save and without", async () => {
  const handWritten = "# mine\nmetadata: []\n";
  fs.writeFileSync(at("ours.yaml"), handWritten);
  writeInputs(OURS, THEIRS);
  await runBoth({ ours: quick("ours"), theirs: quick("theirs") });
  expect(resultOf("ours").labels).toEqual(["a1", "a2"]);
  expect(configText("ours")).toBe(handWritten);

  const stdio = captureStdio();
  try {
    await expect(
      buildCli(quick("ours", "--save"))
        .exitProcess(false)
        .fail(false)
        .parseAsync(),
    ).rejects.toThrow("exit:64");
  } finally {
    stdio.restore();
  }
  expect(configText("ours")).toBe(handWritten);
}, 90_000);

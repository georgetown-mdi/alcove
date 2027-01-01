import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, beforeEach, expect, test } from "vitest";
import type { MockInstance } from "vitest";
import YAML from "yaml";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

import { buildCli } from "../../../src/cliParser";
import { saveConfig } from "../../../src/config";
import { saveKeyFile } from "../../../src/keyFile";
import { captureFd3 } from "../../eventStreamTestSupport";
import { captureProcessExit } from "../../exitCapture";
import { captureStdio } from "../../loggingTestSupport";

// What `alcove exchange` says of how it read and cleaned each field, on
// standard error and on the event stream the console reads. Two parties
// through the real builder and handlers, over filedrop, since nothing here
// depends on the channel.

const SECRET = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

type Party = "ours" | "theirs";
const PARTIES: readonly Party[] = ["ours", "theirs"];
type Field = LinkageTerms["linkageFields"][number];

const SSN: Field = { name: "ssn", type: "ssn" };
const LAST: Field = { name: "last", type: "last_name" };
const BORN: Field = { name: "born", type: "date_of_birth" };
const MAIL: Field = { name: "mail", type: "email_address" };

/** The sources of the facts these runs state. */
const SOURCES = [
  "fieldsReadAsTyped",
  "datesNotRead",
  "foundColumnsWithNoMatch",
  "cleaningNotSaved",
];

let work: string;
let exitSpy: MockInstance<typeof process.exit>;

beforeEach(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-cleaning-lines-"));
  fs.mkdirSync(path.join(work, "drop"));
  exitSpy = captureProcessExit();
});

afterEach(() => {
  exitSpy.mockRestore();
  fs.rmSync(work, { recursive: true, force: true });
});

const at = (name: string) => path.join(work, name);

/** Configurations whose one linkage key reads `fields`, ours with `blocks`. */
function provision(
  fields: Field[],
  blocks: Pick<ExchangeSpec, "metadata" | "standardization"> = {},
): void {
  for (const party of PARTIES) {
    saveConfig(at(`${party}.yaml`), {
      connection: {
        channel: "filedrop",
        path: at("drop"),
        options: { pollIntervalMs: 1 },
      },
      linkageTerms: {
        version: "1.0.0",
        identity: party,
        date: "2026-01-01",
        algorithm: "psi",
        linkageStrategy: "cascade",
        output: { expectsOutput: true, shareWithPartner: true },
        deduplicate: false,
        linkageFields: fields,
        linkageKeys: [
          {
            name: "KEY",
            elements: fields.map(({ name }) => ({ field: name })),
          },
        ],
        payload: { receive: [] },
      },
      ...(party === "ours" && blocks),
    });
    saveKeyFile(at(`${party}.key`), { sharedSecret: SECRET });
  }
}

const writeInput = (party: Party, ...lines: string[]) =>
  fs.writeFileSync(at(`${party}.csv`), `${lines.join("\n")}\n`);

const savedBlocks = () =>
  YAML.parse(fs.readFileSync(at("ours.yaml"), "utf8")) as {
    metadata?: unknown[];
    standardization?: unknown[];
  };

const exchange = (party: Party) => [
  "exchange",
  at(`${party}.csv`),
  at(`${party}-out`),
  `--config-file=${at(`${party}.yaml`)}`,
  `--key-file=${at(`${party}.key`)}`,
  "--peer-timeout=30s",
  "--no-record",
];

const quickExchange = (party: Party) => [
  pathToFileURL(at("drop")).href,
  at(`${party}.csv`),
  at(`${party}-out`),
  `--config-file=${at(`${party}.yaml`)}`,
  `--key-file=${at(`${party}.key`)}`,
  "--polling-frequency=50ms",
  "--peer-timeout=30s",
  "--no-record",
];

/** Run both parties: the lines on standard error, our warnings of
 * {@link SOURCES}, and the type of each event we sent, in order. */
async function run(command = exchange): Promise<{
  lines: string[];
  warnings: Record<string, string>;
  types: unknown[];
}> {
  for (const party of PARTIES)
    fs.rmSync(at(`${party}-out`), { recursive: true, force: true });
  const stdio = captureStdio();
  try {
    const { value: settled, lines: events } = await captureFd3(() =>
      Promise.allSettled(
        PARTIES.map((party) =>
          buildCli([
            ...command(party),
            ...(party === "ours" ? ["--event-stream"] : []),
          ])
            .exitProcess(false)
            .fail(false)
            .parseAsync(),
        ),
      ),
    );
    const failed = settled.find(({ status }) => status === "rejected");
    if (failed !== undefined)
      throw new Error(stdio.stderrWrites.join(""), { cause: failed });
    expect(exitSpy.mock.calls.filter(([code]) => code !== 0)).toEqual([]);
    return {
      lines: stdio.stderrWrites.join("").split("\n"),
      warnings: Object.fromEntries(
        events
          .filter(({ source }) => SOURCES.includes(String(source)))
          .map(({ source, message }) => [source, message]),
      ) as Record<string, string>,
      types: events.map(({ type, source }) => source ?? type),
    };
  } finally {
    stdio.restore();
  }
}

const matchedRows = (lines: string[]) =>
  lines.filter((line) => line.includes("1 record matched")).length;

test("a saved layout: the first run states none of the facts, and a later one the dates it cannot read", async () => {
  provision([LAST, BORN]);
  writeInput("ours", "client_id,last_name,dob", "a1,Smith,01/25/1980");
  writeInput("theirs", "client_id,last_name,birthday", "b1,SMITH,01/25/1980");
  const first = await run();
  expect(matchedRows(first.lines)).toBe(2);
  expect(first.warnings).toEqual({});
  const shown = first.lines.join("\n");
  for (const words of ["as typed", "not saved", "not dates", "found by name"])
    expect(shown).not.toContain(words);
  expect(savedBlocks().standardization).toHaveLength(2);

  writeInput(
    "ours",
    "client_id,last_name,dob",
    "a1,Smith,01/25/1980",
    "a2,Jones,1975-02-03",
    "a3,Brown,unknown",
    "a4,White,",
  );
  const later = await run();
  expect(matchedRows(later.lines)).toBe(2);
  const notice =
    "In the column dob, read for date of birth, 2 of 3 values are not dates " +
    "in the layout MM/DD/YYYY";
  expect(later.lines.filter((line) => line.includes(notice))).toHaveLength(1);
  expect(Object.keys(later.warnings)).toEqual(["datesNotRead"]);
  expect(later.warnings.datesNotRead).toBe(
    `${notice}, so this run does not match on them. Correct them in your ` +
      "file, or, if its dates are in another layout, set input_format: see " +
      "https://alcoveproject.org/docs/CLI#setting-the-date-layout-yourself",
  );
  expect(later.lines.join("\n")).not.toContain("1975-02-03");
}, 90_000);

test("a quick exchange, which reads no configuration, names no setting for the dates it cannot read", async () => {
  const columns = "client_id,ssn,last_name,first_name,dob";
  writeInput(
    "ours",
    columns,
    "a1,531-24-7869,Smith,Ann,01/25/1980",
    "a2,212-09-9999,Jones,Bob,unknown",
  );
  writeInput("theirs", columns, "b1,531247869,SMITH,ANN,01/25/1980");
  const { lines, warnings } = await run(quickExchange);
  expect(matchedRows(lines)).toBe(2);
  const notice =
    "In the column dob, read for date of birth, 1 of 2 values is not a date " +
    "in the layout MM/DD/YYYY, so this run does not match on it. Correct it " +
    "in your file.";
  expect(warnings.datesNotRead).toBe(notice);
  expect(lines.filter((line) => line.endsWith(notice))).toHaveLength(1);
}, 90_000);

test("a run on SSN alone saves the columns and says why not the cleaning", async () => {
  provision([SSN]);
  const columns = "client_id,ssn,last_name";
  writeInput("ours", columns, "a1,531-24-7869,Smith");
  writeInput("theirs", columns, "b1,531247869,Jones");
  const { lines, warnings, types } = await run();
  expect(matchedRows(lines)).toBe(2);
  expect(savedBlocks().metadata).toHaveLength(3);
  expect(savedBlocks().standardization).toBeUndefined();
  const line =
    "the cleaning is not saved: this run did not match on last_name, and a " +
    "saved cleaning would leave out that column if you match on it later. " +
    "Later runs clean by the defaults, so there is nothing to do.";
  // Both parties' runs, each once.
  expect(lines.filter((each) => each === line)).toHaveLength(2);
  expect(warnings).toEqual({ cleaningNotSaved: line });
  expect(types.indexOf("cleaningNotSaved")).toBeLessThan(
    types.indexOf("result"),
  );
}, 90_000);

test("a field read as typed is marked, and a column found by its name is named where nobody matched", async () => {
  provision([SSN, MAIL, BORN], {
    metadata: inferMetadata(["client_id", "ssn", "email"], []),
    standardization: [
      {
        output: "ssn",
        input: "ssn",
        steps: [{ function: "remove_punctuation" }],
      },
    ],
  });
  // The emails match only once cleaned, which our block leaves out.
  writeInput(
    "ours",
    "client_id,ssn,email,birth_date",
    "a1,531-24-7869,J.Smith@Example.org,01/25/1980",
  );
  writeInput(
    "theirs",
    "client_id,ssn,email,dob",
    "b1,531247869,j.smith@example.org,01/25/1980",
  );
  const { lines, warnings, types } = await run();
  expect(lines).toContain(
    "  matched on (enforced): SSN, email (as typed, no cleaning), " +
      "date of birth (birth_date)",
  );
  expect(Object.keys(warnings)).toEqual([
    "fieldsReadAsTyped",
    "foundColumnsWithNoMatch",
  ]);
  expect(warnings.fieldsReadAsTyped).toContain(
    "on this field as typed, no cleaning: email (email). ",
  );
  expect(warnings.foundColumnsWithNoMatch).toContain(
    "date of birth (birth_date)",
  );
  expect(types.indexOf("foundColumnsWithNoMatch")).toBeLessThan(
    types.indexOf("result"),
  );
  // Ours is the one run to find a column, among its last lines.
  const found = lines.flatMap((line, index) =>
    line.includes("This run matched nobody, and read this field")
      ? [index]
      : [],
  );
  expect(found).toHaveLength(1);
  expect(lines[found[0]]).toContain("date of birth (birth_date)");
  const before = lines.findIndex((line) => line.includes("no records matched"));
  expect(before).toBeGreaterThan(-1);
  expect(before).toBeLessThan(found[0]);
  expect(lines[found[0] + 1]).toContain("exchange complete: ");
}, 90_000);

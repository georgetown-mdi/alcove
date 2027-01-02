import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { MockInstance } from "vitest";
import { parse, parseDocument } from "yaml";
import { getDefaultStandardization } from "@alcove/standardization/builtInStandardization";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

import { buildCli } from "../../../src/cliParser";
import { saveConfig } from "../../../src/config";
import { saveKeyFile } from "../../../src/keyFile";
import { captureProcessExit } from "../../exitCapture";
import { captureStdio } from "../../loggingTestSupport";

// A partner adds a field to the terms of an exchange whose configuration states
// its columns: `alcove terms update`, `alcove terms apply` and `alcove
// exchange` on both parties, through the real builder and handlers over
// filedrop, since nothing here depends on the channel.

const SECRET = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

const STORED_COLUMNS = ["client_id", "ssn", "last_name", "first_name"];

// SMITH matches on the SSN key. JONES has no SSN in common, and an email that
// matches only once it is cleaned.
const OURS =
  "client_id,ssn,last_name,first_name,email\n" +
  "a1,531247869,SMITH,JOHN,js@example.org\n" +
  "a2,234567891,JONES,MARY, Mary.Jones@Example.org \n" +
  "a3,345678901,BROWN,ROBERT,rb@example.org\n";
const THEIRS =
  "client_id,ssn,last_name,first_name,email\n" +
  "b1,531247869,SMITH,JOHN,other@example.org\n" +
  "b2,,JONES,MARY,mary.jones@example.org\n" +
  "b3,456789012,WHITE,JAMES,jw@example.org\n";

let work: string;
let exitSpy: MockInstance<typeof process.exit>;

beforeEach(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-later-field-"));
  exitSpy = captureProcessExit();
});

afterEach(() => {
  exitSpy.mockRestore();
  fs.rmSync(work, { recursive: true, force: true });
});

const at = (name: string) => path.join(work, name);

const runCli = (argv: string[]): Promise<unknown> =>
  buildCli(argv).exitProcess(false).fail(false).parseAsync();

const termsNaming = (identity: string): LinkageTerms => ({
  version: "1.0.0",
  identity,
  date: "2026-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: true },
  deduplicate: false,
  linkageFields: [{ name: "ssn", type: "ssn" }],
  linkageKeys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
});

const withEmail = (terms: LinkageTerms): LinkageTerms => ({
  ...terms,
  linkageFields: [
    ...terms.linkageFields,
    { name: "email", type: "email_address" },
  ],
  linkageKeys: [
    ...terms.linkageKeys,
    { name: "EMAIL", elements: [{ field: "email" }] },
  ],
});

const connectionOverDrop = (): ExchangeSpec["connection"] => ({
  channel: "filedrop",
  path: at("drop"),
  options: { pollIntervalMs: 1 },
});

/** Our configuration under the terms without an email, and the partner's under
 * the terms with one, each with its key. */
function provision(blocks: { metadata: boolean; standardization: boolean }) {
  fs.mkdirSync(at("drop"));
  fs.writeFileSync(at("ours.csv"), OURS);
  fs.writeFileSync(at("theirs.csv"), THEIRS);
  const connection = connectionOverDrop();
  const ours = termsNaming("Ours");
  const metadata = inferMetadata(STORED_COLUMNS, []);
  saveConfig(at("ours.yaml"), {
    connection,
    linkageTerms: ours,
    ...(blocks.metadata && { metadata }),
    ...(blocks.standardization && {
      standardization: getDefaultStandardization(metadata, ours),
    }),
  });
  saveConfig(at("theirs.yaml"), {
    connection,
    linkageTerms: withEmail(termsNaming("Theirs")),
  });
  saveKeyFile(at("ours.key"), { sharedSecret: SECRET });
  saveKeyFile(at("theirs.key"), { sharedSecret: SECRET });
}

const files = (party: string) => [
  "--config-file",
  at(`${party}.yaml`),
  "--key-file",
  at(`${party}.key`),
];

/** The column and cleaning blocks our configuration file states. */
function columnBlocks(): {
  metadata?: Array<{ name: string }>;
  standardization?: Array<{ output: string }>;
} {
  const { metadata, standardization } = parse(
    fs.readFileSync(at("ours.yaml"), "utf8"),
  );
  return { metadata, standardization };
}

/** The partner makes its terms update and we take it. */
async function takePartnersTerms(): Promise<void> {
  const stdio = captureStdio();
  // `terms update` prints the update it made on standard output.
  const printed = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    await runCli(["terms", "update", ...files("theirs")]);
    const update = fs
      .readdirSync(work)
      .find((name) => name.startsWith("terms-update-"));
    expect(update).toBeDefined();
    await runCli([
      "terms",
      "apply",
      ...files("ours"),
      "--consent-to-terms",
      `@${at(update!)}`,
    ]);
  } finally {
    printed.mockRestore();
    stdio.restore();
  }
}

const exchangeArgs = (party: string) => [
  "exchange",
  at(`${party}.csv`),
  at(`${party}-out`),
  ...files(party),
  "--peer-timeout",
  "30s",
  "--no-record",
  "--log-level",
  "error",
];

/** Both parties' runs, and what they wrote on standard error. */
async function runBoth(): Promise<string> {
  const stdio = captureStdio();
  try {
    const results = await Promise.allSettled([
      runCli(exchangeArgs("ours")),
      runCli(exchangeArgs("theirs")),
    ]);
    for (const result of results)
      if (result.status === "rejected")
        throw new Error(stdio.stderrWrites.join(""), { cause: result.reason });
    return stdio.stderrWrites.join("");
  } finally {
    stdio.restore();
  }
}

function resultOf(party: string): string[][] {
  const [name, ...others] = fs
    .readdirSync(at(`${party}-out`))
    .filter((file) => file.startsWith("alcove-results-"));
  expect(others).toEqual([]);
  return fs
    .readFileSync(path.join(at(`${party}-out`), name), "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => line.split(","));
}

test.each([
  {
    stated: "columns and cleaning",
    blocks: { metadata: true, standardization: true },
    after: {
      columns: [...STORED_COLUMNS, "email"],
      cleaned: ["ssn", "email"],
    },
  },
  {
    stated: "columns only",
    blocks: { metadata: true, standardization: false },
    // It lists names that no key reads, so no cleaning is saved beside it.
    after: { columns: [...STORED_COLUMNS, "email"], cleaned: undefined },
  },
  {
    stated: "neither",
    blocks: { metadata: false, standardization: false },
    after: { columns: [...STORED_COLUMNS, "email"], cleaned: undefined },
  },
])(
  "a field the partner added is found, cleaned, and matched on, and the first run adds it to the configuration: $stated stated",
  async ({ blocks, after }) => {
    provision(blocks);
    await takePartnersTerms();
    const stated = columnBlocks();
    const configuration = () => fs.readFileSync(at("ours.yaml"), "utf8");
    let afterFirstRun: string | undefined;

    for (const run of ["first", "second"]) {
      for (const party of ["ours", "theirs"])
        fs.rmSync(at(`${party}-out`), { recursive: true, force: true });
      const shown = await runBoth();
      if (run === "first") expect(shown).toMatch(/matched on.*: .*email/);

      const [header, ...rows] = resultOf("ours");
      expect(rows.map(([own]) => own).sort(), run).toEqual(["a1", "a2"]);
      expect(header.join()).not.toContain("email");
      const [theirHeader, ...theirRows] = resultOf("theirs");
      expect(theirRows).toHaveLength(2);
      expect(theirHeader.join()).not.toContain("email");

      const { metadata, standardization } = columnBlocks();
      expect(metadata?.map(({ name }) => name)).toEqual(after.columns);
      expect(standardization?.map(({ output }) => output)).toEqual(
        after.cleaned,
      );
      if (blocks.metadata)
        expect(metadata?.slice(0, -1)).toEqual(stated.metadata);
      if (blocks.standardization) {
        expect(standardization?.slice(0, -1)).toEqual(stated.standardization);
        expect(standardization?.at(-1)).toMatchObject({ input: "email" });
      }
      afterFirstRun ??= configuration();
      expect(configuration(), run).toBe(afterFirstRun);
    }
  },
  90_000,
);

const PEOPLE = {
  // The third pair's emails match only once cleaned. The second pair are two
  // people, whose shared placeholder the cleaning drops.
  ours: [
    ["a1", "531247869", "SMITH", "JOHN", "js@example.org"],
    ["a2", "234567891", "JONES", "MARY", "none"],
    ["a3", "345678901", "BROWN", "ANN", "Mary@Example.org"],
  ],
  theirs: [
    ["b1", "531247869", "SMITH", "JOHN", "other@example.org"],
    ["b2", "456789012", "OTHER", "JAMES", "none"],
    ["b3", "567890123", "BROWN", "ANN", "mary@example.org"],
  ],
};

test.each([
  { file: "names no key reads", names: true, stated: false },
  { file: "no names", names: false, stated: false },
  { file: "names no key reads", names: true, stated: true },
  { file: "no names", names: false, stated: true },
])(
  "a field agreed after a run saved its columns is cleaned: a file with $file, columns stated: $stated",
  async ({ names, stated }) => {
    const parties = ["ours", "theirs"] as const;
    const kept = (row: string[]) =>
      row.filter((_, column) => names || (column !== 2 && column !== 3));
    const columns = kept([...STORED_COLUMNS, "email"]);
    fs.mkdirSync(at("drop"));
    for (const party of parties) {
      fs.writeFileSync(
        at(`${party}.csv`),
        [columns, ...PEOPLE[party].map(kept)]
          .map((row) => `${row.join(",")}\n`)
          .join(""),
      );
      saveConfig(at(`${party}.yaml`), {
        connection: connectionOverDrop(),
        linkageTerms: termsNaming(party),
        ...(stated && { metadata: inferMetadata(columns, []) }),
      });
      saveKeyFile(at(`${party}.key`), { sharedSecret: SECRET });
    }
    const matched = () =>
      resultOf("ours")
        .slice(1)
        .map(([own]) => own);

    await runBoth();
    expect(matched()).toEqual(["a1"]);
    expect(columnBlocks().metadata).toBeDefined();

    const theirs = parseDocument(fs.readFileSync(at("theirs.yaml"), "utf8"));
    for (const [list, entry] of [
      ["linkage_fields", { name: "email", type: "email_address" }],
      ["linkage_keys", { name: "EMAIL", elements: [{ field: "email" }] }],
    ] as const)
      theirs.addIn(["linkage_terms", list], theirs.createNode(entry));
    fs.writeFileSync(at("theirs.yaml"), String(theirs));
    await takePartnersTerms();
    for (const party of parties)
      fs.rmSync(at(`${party}-out`), { recursive: true });
    await runBoth();
    expect(matched().sort()).toEqual(["a1", "a3"]);
  },
  90_000,
);

test("with only cleaning stated, a field it leaves out is matched on uncleaned", async () => {
  provision({ metadata: false, standardization: true });
  await takePartnersTerms();
  await runBoth();
  const [, ...rows] = resultOf("ours");
  expect(rows.map(([own]) => own)).toEqual(["a1"]);
}, 90_000);

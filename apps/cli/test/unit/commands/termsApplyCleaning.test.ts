import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Arguments } from "yargs";
import YAML from "yaml";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";
import { prepareForExchange } from "@alcove/exchange/exchange";
import { parseExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import { encodeTermsUpdate } from "@alcove/exchange-file/termsUpdate";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";
import { getDefaultStandardization } from "@alcove/standardization/builtInStandardization";
import { columnSettingsForInput } from "@alcove/standardization/columnSettings";
import { StandardizedKeyIterable } from "@alcove/standardization/standardization";

vi.mock("../../../src/util/prompt", async () => {
  const actual = await vi.importActual<
    typeof import("../../../src/util/prompt")
  >("../../../src/util/prompt");
  return { ...actual, promptConfirmOrClosed: vi.fn() };
});

import { handler as applyHandler } from "../../../src/commands/apply";
import { handler as updateHandler } from "../../../src/commands/update";
import { saveConfig } from "../../../src/config";
import { saveKeyFile } from "../../../src/keyFile";
import { promptConfirmOrClosed } from "../../../src/util/prompt";
import { captureProcessExit } from "../../exitCapture";
import { captureStdio } from "../../loggingTestSupport";

type Field = LinkageTerms["linkageFields"][number];

const ROW = {
  ssn: "536-22-8174",
  first_name: "Ann",
  last_name: "Smith",
  dob: "1970-02-03",
};
const COLUMNS = Object.keys(ROW);

const SSN: Field = { name: "ssn", type: "ssn" };
const FIRST: Field = { name: "first_name", type: "first_name" };
const DOB: Field = { name: "dob", type: "date_of_birth" };

/** Terms with one linkage key on `fields`. */
const termsOver = (...fields: Field[]): LinkageTerms => ({
  version: "1.0.0",
  identity: "Agency A",
  date: "2026-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: true },
  deduplicate: false,
  linkageFields: fields,
  linkageKeys: [
    { name: "KEY", elements: fields.map(({ name }) => ({ field: name })) },
  ],
});

const BEFORE = termsOver(SSN, FIRST, DOB);
const METADATA = inferMetadata(COLUMNS, []);
const CLEANING = getDefaultStandardization(METADATA, BEFORE, {
  dateInputFormat: "YYYY-MM-DD",
});

let dir: string;
let config: string;
let key: string;
let secret: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-terms-cleaning-"));
  config = path.join(dir, "alcove.yaml");
  key = path.join(dir, ".alcove.key");
  secret = generateSharedSecret();
  saveKeyFile(key, { sharedSecret: secret });
  vi.mocked(promptConfirmOrClosed).mockReset();
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function configure(
  own: { metadata?: Metadata; standardization?: Standardization } = {
    metadata: METADATA,
    standardization: CLEANING,
  },
  linkageTerms = BEFORE,
): void {
  saveConfig(config, {
    connection: { channel: "filedrop", path: "/mnt/b" },
    linkageTerms: { ...linkageTerms, identity: "Agency B" },
    expectedPartnerDeduplicate: false,
    ...own,
  });
}

const written = (): ExchangeSpec =>
  parseExchangeSpec(YAML.parse(fs.readFileSync(config, "utf8")));

const entryOf = (field: string) =>
  written().standardization?.find(({ output }) => output === field);

/** The key the next run builds from {@link ROW} by the written file. */
function nextKey(row: Record<string, string> = ROW): unknown {
  const spec = written();
  const columns = Object.keys(row);
  const prepared = prepareForExchange(
    spec,
    "Agency B",
    [row],
    columns,
    [],
    "declaredOnly",
    undefined,
    columnSettingsForInput(spec.linkageTerms, spec, columns, [row]),
  );
  return new StandardizedKeyIterable(
    spec.linkageTerms.linkageKeys[0]!,
    prepared.dataset,
    1,
  ).at(0);
}

interface Ran {
  stdout: string;
  stderr: string;
  exit: string | undefined;
}

async function run(
  handler: (argv: Arguments) => Promise<void>,
  extra: Record<string, unknown>,
): Promise<Ran> {
  const exitSpy = captureProcessExit();
  const stdio = captureStdio();
  const printed = vi.spyOn(console, "log").mockImplementation(() => undefined);
  let exit: string | undefined;
  try {
    await handler({
      _: ["terms"],
      $0: "alcove",
      "config-file": config,
      "key-file": key,
      "log-level": "info",
      ...extra,
    } as unknown as Arguments);
  } catch (error) {
    exit = error instanceof Error ? error.message : String(error);
  } finally {
    stdio.restore();
    exitSpy.mockRestore();
    printed.mockRestore();
  }
  return {
    stdout: stdio.stdoutWrites.join(""),
    stderr: stdio.stderrWrites.join(""),
    exit,
  };
}

const apply = async (
  terms: LinkageTerms,
  extra: Record<string, unknown> = { "consent-to-terms": true },
): Promise<Ran> =>
  run(applyHandler, {
    args: [await encodeTermsUpdate({ linkageTerms: terms }, secret)],
    ...extra,
  });

/** Apply `terms` at a terminal, `answer` run when the question is asked. */
async function atTerminal(
  answer: () => "yes" | "no",
  terms: LinkageTerms,
): Promise<Ran> {
  const isTTY = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  Object.defineProperty(process.stdin, "isTTY", {
    value: true,
    configurable: true,
  });
  vi.mocked(promptConfirmOrClosed).mockImplementation(async () => answer());
  try {
    return await apply(terms, {});
  } finally {
    if (isTTY === undefined)
      delete (process.stdin as { isTTY?: boolean }).isTTY;
    else Object.defineProperty(process.stdin, "isTTY", isTTY);
  }
}

/** What the log shows, without what starts each of its lines. */
const unprefixed = (stderr: string): string =>
  stderr.replace(/^\[[^\]]+\] \[INFO\] \[terms-apply\] /gm, "");

const REMOVED =
  'The new terms do not have linkage field "ssn", so its entry in your ' +
  "standardization block is removed.";
const replacedBy = (cleaning: string, column: string) =>
  'Linkage field "ssn" has another type in the new terms, so its entry in ' +
  "your standardization block is replaced by the built-in cleaning for " +
  `${cleaning}, from your column "${column}".`;
const RETYPED_REMOVED =
  'Linkage field "ssn" has another type in the new terms, so its entry in ' +
  "your standardization block is removed.";
const BLOCK_REMOVED =
  "Your standardization block then has no entry left and is removed, so your " +
  "next exchange cleans each field with the built-in cleaning for its type.";

describe("the cleaning alcove terms apply writes", () => {
  test("the key before the update, which the cases below change", () => {
    configure();
    expect(nextKey()).toBe("536228174ANN19700203");
  });

  test("a field retyped to the last four gets that cleaning, and the key has the last four", async () => {
    configure();
    const { exit, stderr } = await apply(
      termsOver({ name: "ssn", type: "ssn4" }, FIRST, DOB),
    );
    expect(exit).toBeUndefined();
    expect(stderr).toContain(`    ${replacedBy("SSN (last 4)", "ssn")}\n`);
    expect(nextKey()).toBe("8174ANN19700203");
  });

  test("a field retyped to last name gets that cleaning, and the key has the last name", async () => {
    configure();
    const { exit, stderr } = await apply(
      termsOver({ name: "ssn", type: "last_name" }, FIRST, DOB),
    );
    expect(exit).toBeUndefined();
    expect(stderr).toContain(`    ${replacedBy("last name", "last_name")}\n`);
    expect(stderr).not.toContain("as typed");
    expect(entryOf("ssn")?.input).toBe("last_name");
    expect(nextKey()).toBe("SMITHANN19700203");
  });

  test("a dropped field's entry goes, and the update is applied", async () => {
    configure();
    const { exit, stderr } = await apply(termsOver(FIRST, DOB));
    expect(exit).toBeUndefined();
    expect(stderr).toContain(`    ${REMOVED}\n`);
    expect(written().standardization).toEqual(CLEANING.slice(1));
    expect(nextKey()).toBe("ANN19700203");
  });

  test.each([
    ["ssn4", "8174ANN19700203"],
    ["last_name", "SmithANN19700203"],
  ] as const)(
    "with no metadata block, the entry of a field retyped to %s is only removed",
    async (type, expected) => {
      configure({ standardization: CLEANING });
      const { exit, stderr } = await apply(
        termsOver({ name: "ssn", type }, FIRST, DOB),
      );
      expect(exit).toBeUndefined();
      expect(stderr).toContain(`    ${RETYPED_REMOVED}\n`);
      expect(stderr).toContain('reads linkage field "ssn" as typed');
      expect(entryOf("ssn")).toBeUndefined();
      expect(nextKey()).toBe(expected);
    },
  );

  test.each([
    { own: "columns listed", metadata: METADATA },
    { own: "no columns listed", metadata: undefined },
  ])(
    "every cleaned field dropped, $own: the empty block goes, and the fields left are cleaned",
    async ({ metadata }) => {
      configure({ metadata, standardization: [CLEANING[0]!] });
      const { exit, stderr } = await apply(termsOver(FIRST, DOB));
      expect(exit).toBeUndefined();
      expect(unprefixed(stderr)).toContain(
        `    ${REMOVED}\n    ${BLOCK_REMOVED}\n`,
      );
      expect(stderr).not.toContain("as typed");
      expect(YAML.parse(fs.readFileSync(config, "utf8"))).not.toHaveProperty(
        "standardization",
      );
      expect(nextKey()).toBe("ANN19700203");
    },
  );

  test("every cleaned field retyped with no column listed: the block goes, and the fields are cleaned", async () => {
    configure({ standardization: [CLEANING[0]!] });
    const { exit, stderr } = await apply(
      termsOver({ name: "ssn", type: "last_name" }, FIRST, DOB),
    );
    expect(exit).toBeUndefined();
    expect(unprefixed(stderr)).toContain(
      `    ${RETYPED_REMOVED}\n    ${BLOCK_REMOVED}\n`,
    );
    expect(nextKey()).toBe("SMITHANN19700203");
  });

  test("a field renamed is a new field: its entry goes, and it is read as typed with the warning", async () => {
    configure();
    const { exit, stderr } = await apply(
      termsOver({ name: "social", type: "ssn" }, FIRST, DOB),
    );
    expect(exit).toBeUndefined();
    expect(stderr).toContain(REMOVED);
    expect(stderr).toContain(
      'reads linkage field "social" from your column "ssn" as typed, no cleaning',
    );
    expect(nextKey()).toBe("536-22-8174ANN19700203");
  });

  test("an entry for a field the current terms do not have is replaced too", async () => {
    configure(undefined, termsOver(FIRST, DOB));
    const { exit, stderr } = await apply(
      termsOver({ name: "ssn", type: "last_name" }, FIRST, DOB),
    );
    expect(exit).toBeUndefined();
    expect(stderr).toContain(
      'Your current terms do not have linkage field "ssn", so its entry in ' +
        "your standardization block is replaced by the built-in cleaning for " +
        'last name, from your column "last_name".',
    );
    expect(nextKey()).toBe("SMITHANN19700203");
  });

  test("a date of birth is read in the layout the cleaning stated for its column, which is named", async () => {
    const renamed = { ...CLEANING[2]!, output: "born" };
    configure(
      { metadata: METADATA, standardization: [CLEANING[1]!, renamed] },
      termsOver(FIRST, { name: "born", type: "common_id" }),
    );
    const { exit, stderr } = await apply(
      termsOver(FIRST, { name: "born", type: "date_of_birth" }),
    );
    expect(exit).toBeUndefined();
    expect(stderr).toContain(
      'from your column "dob". Its dates are read as "YYYY-MM-DD". If yours ' +
        "are in another layout, set input_format in that entry.",
    );
    expect(nextKey()).toBe("ANN19700203");
  });

  test("a change to the keys alone leaves the cleaning and its bytes", async () => {
    configure();
    const block = () =>
      fs.readFileSync(config, "utf8").split("standardization:")[1];
    const before = block();
    const { exit, stderr } = await apply({
      ...BEFORE,
      linkageKeys: [{ name: "KEY 2", elements: [{ field: "ssn" }] }],
    });
    expect(exit).toBeUndefined();
    expect(stderr).not.toContain("standardization block");
    expect(block()).toBe(before);
  });
});

describe("the file it is written to", () => {
  /** A configuration written by hand: `standardization`, then `after`. */
  function handWritten(standardization: string, after = ""): string {
    configure({ metadata: METADATA });
    return (
      fs.readFileSync(config, "utf8") +
      `# Our cleaning.\nstandardization:\n${standardization}${after}`
    );
  }
  const FIRST_ENTRY =
    "  # Names come in mixed case.\n" +
    "  - output: first_name # as the file has it\n" +
    "    input: first_name\n" +
    "    steps: [ {function: to_upper_case} ]\n";
  const DOB_ENTRY =
    "  # Born.\n" +
    "  - output: dob\n" +
    "    input: dob\n" +
    "    steps:\n" +
    "      - function: remove_dashes # 1970-02-03\n";
  const SSN_ENTRY =
    "  # The number on the intake form.\n" +
    "  - output: ssn\n" +
    "    input: ssn\n" +
    "    steps:\n" +
    "      - function: remove_dashes\n";

  test.each([
    { at: "first", before: "", after: FIRST_ENTRY + DOB_ENTRY },
    { at: "between two", before: FIRST_ENTRY, after: DOB_ENTRY },
    { at: "last", before: FIRST_ENTRY + DOB_ENTRY, after: "" },
  ])(
    "a removed entry, $at, takes its lines with it and no other",
    async ({ before, after }) => {
      const tail = "# Kept by hand.\nallowed_blank_columns:\n  - dob\n";
      fs.writeFileSync(config, handWritten(before + SSN_ENTRY + after, tail));
      const { exit } = await apply(termsOver(FIRST, DOB));
      expect(exit).toBeUndefined();
      expect(fs.readFileSync(config, "utf8")).toContain(
        "# Our cleaning.\nstandardization:\n" + before + after + tail,
      );
      expect(nextKey()).toBe("ANN19700203");
    },
  );

  const ABOUT_BLOCK = "  # About this block.\n\n";

  test.each([
    {
      layout: "a comment and a blank line above it",
      above: ABOUT_BLOCK,
      below: "",
    },
    { layout: "a blank line below it", above: "", below: "\n" },
    { layout: "both", above: ABOUT_BLOCK, below: "\n" },
  ])(
    "a removed first entry with $layout takes only its own comment",
    async ({ above, below }) => {
      fs.writeFileSync(
        config,
        handWritten(above + SSN_ENTRY + below + FIRST_ENTRY + DOB_ENTRY),
      );
      const { exit } = await apply(termsOver(FIRST, DOB));
      expect(exit).toBeUndefined();
      expect(fs.readFileSync(config, "utf8")).toContain(
        "standardization:\n" + above + FIRST_ENTRY + DOB_ENTRY,
      );
    },
  );

  test.each([
    { layout: "no block comment", above: "" },
    { layout: "a block comment", above: ABOUT_BLOCK },
  ])(
    "the first two entries removed, with $layout, take both their comments",
    async ({ above }) => {
      fs.writeFileSync(
        config,
        handWritten(above + SSN_ENTRY + "\n" + FIRST_ENTRY + DOB_ENTRY),
      );
      const { exit } = await apply(termsOver(DOB));
      expect(exit).toBeUndefined();
      expect(fs.readFileSync(config, "utf8")).toContain(
        "standardization:\n" + above + DOB_ENTRY,
      );
      expect(nextKey()).toBe("19700203");
    },
  );

  test("a removed first entry leaves the comment on the block's own line", async () => {
    fs.writeFileSync(
      config,
      handWritten(SSN_ENTRY + DOB_ENTRY).replace(
        "standardization:\n",
        "standardization: # Reviewed.\n",
      ),
    );
    const { exit } = await apply(termsOver(DOB));
    expect(exit).toBeUndefined();
    expect(fs.readFileSync(config, "utf8")).toContain(
      "standardization: # Reviewed.\n" + DOB_ENTRY,
    );
  });

  test.each([
    { at: "first", before: "", after: FIRST_ENTRY + DOB_ENTRY },
    { at: "between two", before: FIRST_ENTRY, after: DOB_ENTRY },
  ])(
    "a replaced entry, $at, keeps its place and the comment above it",
    async ({ before, after }) => {
      fs.writeFileSync(config, handWritten(before + SSN_ENTRY + after));
      const { exit } = await apply(
        termsOver({ name: "ssn", type: "last_name" }, FIRST, DOB),
      );
      expect(exit).toBeUndefined();
      const text = fs.readFileSync(config, "utf8");
      expect(text).toContain(
        "standardization:\n" +
          before +
          "  # The number on the intake form.\n" +
          "  - output: ssn\n    input: last_name\n",
      );
      expect(text).toContain(after);
    },
  );

  test("an entry that is an alias's anchor is refused, naming the line, with nothing written", async () => {
    const text = handWritten(
      SSN_ENTRY.replace("steps:", "steps: &dashes") +
        "  - output: dob\n    input: dob\n    steps: *dashes\n",
    );
    fs.writeFileSync(config, text);
    const { exit, stderr } = await apply(termsOver(FIRST, DOB));
    expect(exit).toBe("exit:64");
    const line = text.slice(0, text.indexOf("&dashes")).split("\n").length;
    expect(stderr.replace(/\s+/g, " ")).toContain(
      `anchor, alias, or merge key for standardization at line ${line}`,
    );
    expect(fs.readFileSync(config, "utf8")).toBe(text);
  });

  test("an anchor used only inside the block goes with the whole block", async () => {
    fs.writeFileSync(
      config,
      handWritten(
        SSN_ENTRY.replace("steps:", "steps: &dashes") +
          "  - output: dob\n    input: dob\n    steps: *dashes\n",
      ),
    );
    const { exit } = await apply(termsOver(FIRST));
    expect(exit).toBeUndefined();
    expect(YAML.parse(fs.readFileSync(config, "utf8"))).not.toHaveProperty(
      "standardization",
    );
  });

  test("a whole block with an anchor another key uses is refused, naming the line, with nothing written", async () => {
    const text = handWritten(
      SSN_ENTRY.replace("input: ssn", "input: &column ssn"),
      "allowed_blank_columns:\n  - *column\n",
    );
    fs.writeFileSync(config, text);
    const { exit, stderr } = await apply(termsOver(FIRST, DOB));
    expect(exit).toBe("exit:64");
    const line = text.slice(0, text.indexOf("&column")).split("\n").length;
    expect(stderr.replace(/\s+/g, " ")).toContain(
      `anchor, alias, or merge key for standardization at line ${line}`,
    );
    expect(fs.readFileSync(config, "utf8")).toBe(text);
  });

  test.each([
    {
      block: "anchored",
      marked: () =>
        handWritten(SSN_ENTRY).replace(
          "standardization:\n",
          "standardization: &clean\n",
        ),
      anchor: "&clean",
    },
    {
      block: "an alias",
      marked: () =>
        handWritten(SSN_ENTRY).replace(
          "standardization:\n",
          "shared_cleaning: &clean\n",
        ) + "standardization: *clean\n",
      anchor: "*clean",
    },
  ])(
    "a whole block that is $block is refused, naming the line, with nothing written",
    async ({ marked, anchor }) => {
      const text = marked();
      // An alias as the block does not load, so it is written while the
      // question is open.
      configure({ metadata: METADATA, standardization: [CLEANING[0]!] });
      const { exit, stderr } = await atTerminal(
        () => {
          fs.writeFileSync(config, text);
          return "yes";
        },
        termsOver(FIRST, DOB),
      );
      expect(exit).toBe("exit:64");
      const line = text.slice(0, text.indexOf(anchor)).split("\n").length;
      expect(stderr.replace(/\s+/g, " ")).toContain(
        `anchor, alias, or merge key for standardization at line ${line}`,
      );
      expect(fs.readFileSync(config, "utf8")).toBe(text);
    },
  );

  test("an entry added while the question is open stays, and the block with it", async () => {
    configure({ metadata: METADATA, standardization: [CLEANING[0]!] });
    const { exit } = await atTerminal(
      () => {
        configure({
          metadata: METADATA,
          standardization: [CLEANING[0]!, CLEANING[1]!],
        });
        return "yes";
      },
      termsOver(FIRST, DOB),
    );
    expect(exit).toBeUndefined();
    expect(written().standardization).toEqual([CLEANING[1]]);
    expect(written().linkageTerms.linkageFields).toEqual([FIRST, DOB]);
  });
});

describe("what is shown before it is written", () => {
  const RETYPED = termsOver({ name: "ssn", type: "last_name" }, DOB);
  const SENTENCES = [
    replacedBy("last name", "last_name"),
    'The new terms do not have linkage field "first_name", so its entry in ' +
      "your standardization block is removed.",
  ];

  test("--dry-run names each entry in its summary, and writes nothing", async () => {
    configure();
    const before = fs.readFileSync(config, "utf8");
    const { exit, stdout } = await apply(RETYPED, { "dry-run": true });
    expect(exit).toBeUndefined();
    const { summary, fieldWarnings } = JSON.parse(stdout) as {
      summary: { changed: string[] };
      fieldWarnings: string[];
    };
    expect(summary.changed.slice(0, 2)).toEqual(SENTENCES);
    expect(fieldWarnings).toEqual([]);
    expect(fs.readFileSync(config, "utf8")).toBe(before);
  });

  test("the question follows the same sentences, and a no writes nothing", async () => {
    configure();
    const before = fs.readFileSync(config, "utf8");
    const { exit, stderr } = await atTerminal(() => "no", RETYPED);
    expect(exit).toBeUndefined();
    expect(promptConfirmOrClosed).toHaveBeenCalledTimes(1);
    expect(stderr).toContain(
      `  Changed:\n${SENTENCES.map((one) => `    ${one}\n`).join("")}`,
    );
    expect(fs.readFileSync(config, "utf8")).toBe(before);
  });

  test("the field's and the column's names are escaped", async () => {
    const name = 'a" \u00e9';
    configure(
      {
        metadata: [
          { name, type: "last_name", role: "linkage", isPayload: false },
        ],
        standardization: [{ output: name, input: name, steps: [] }],
      },
      termsOver({ name, type: "city" }),
    );
    const { stdout } = await apply(termsOver({ name, type: "last_name" }), {
      "dry-run": true,
    });
    expect(stdout).toMatch(/^[\x20-\x7e]*\n$/);
    const [sentence] = (
      JSON.parse(stdout) as { summary: { changed: string[] } }
    ).summary.changed;
    expect(sentence).toContain('Linkage field "a\\" \\xe9" has another type');
    expect(sentence).toContain('from your column "a\\" \\xe9".');
  });
});

describe("alcove terms update", () => {
  const WARNED =
    `cleans linkage field "ssn", whose type is SSN (last 4), with the ` +
    "built-in cleaning for SSN.";

  test("warns of an entry that is the built-in cleaning of another type, and makes the update", async () => {
    configure(undefined, termsOver({ name: "ssn", type: "ssn4" }, FIRST, DOB));
    const { exit, stderr } = await run(updateHandler, {});
    expect(exit).toBeUndefined();
    expect(stderr).toContain(WARNED);
    expect(stderr).toContain("[WARN]");
    expect(stderr.split("with the built-in cleaning for")).toHaveLength(2);
    expect(stderr).toContain("The update was saved to");
  });

  test("warns of none where each entry suits its field or is the party's own", async () => {
    configure();
    expect((await run(updateHandler, {})).stderr).not.toContain("built-in");
    fs.rmSync(dir, { recursive: true });
    fs.mkdirSync(dir);
    saveKeyFile(key, { sharedSecret: secret });
    configure(
      {
        metadata: METADATA,
        standardization: [
          {
            output: "ssn",
            input: "ssn",
            steps: [{ function: "remove_dashes" }],
          },
        ],
      },
      termsOver({ name: "ssn", type: "ssn4" }),
    );
    const { exit, stderr } = await run(updateHandler, {});
    expect(exit).toBeUndefined();
    expect(stderr).not.toContain("built-in");
  });

  test("still refuses cleaning that names a field the terms do not have", async () => {
    configure(undefined, termsOver(FIRST, DOB));
    const { exit, stderr } = await run(updateHandler, {});
    expect(exit).toBe("exit:64");
    expect(stderr).toContain(
      'standardization output "ssn" does not match any linkage field name',
    );
  });
});

test("the written entry is the one a configuration file states", async () => {
  configure();
  await apply(termsOver({ name: "ssn", type: "phone_number" }, FIRST, DOB));
  // No phone column is listed, so the entry goes and nothing takes its place.
  expect(entryOf("ssn")).toBeUndefined();

  configure();
  await apply(termsOver({ name: "ssn", type: "ssn4" }, FIRST, DOB));
  const [entry] = getDefaultStandardization(
    METADATA,
    termsOver({ name: "ssn", type: "ssn4" }),
  );
  const raw = YAML.parse(fs.readFileSync(config, "utf8")) as {
    standardization: unknown[];
  };
  expect(raw.standardization[0]).toEqual(snakeizeKeys(entry));
});

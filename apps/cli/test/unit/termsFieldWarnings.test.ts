import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Arguments } from "yargs";
import {
  TERMS_SUMMARY_PART_MAX_LENGTH,
  termsSummarySentenceLength,
} from "@alcove/cli-contract";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { encodeTermsUpdate } from "@alcove/exchange-file/termsUpdate";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";
import { columnSettingsForInput } from "@alcove/standardization/columnSettings";
import { getDefaultStandardization } from "@alcove/standardization/builtInStandardization";
import { matchedFieldColumns } from "@alcove/standardization/standardization";

vi.mock("../../src/util/prompt", async () => {
  const actual = await vi.importActual<typeof import("../../src/util/prompt")>(
    "../../src/util/prompt",
  );
  return { ...actual, promptConfirmOrClosed: vi.fn() };
});

import { handler as applyHandler } from "../../src/commands/apply";
import { saveConfig } from "../../src/config";
import { saveKeyFile } from "../../src/keyFile";
import { termsFieldWarnings } from "../../src/termsFieldWarnings";
import { promptConfirmOrClosed } from "../../src/util/prompt";
import { captureProcessExit } from "../exitCapture";
import { captureStdio } from "../loggingTestSupport";

type Field = LinkageTerms["linkageFields"][number];

const SSN: Field = { name: "ssn", type: "ssn" };
const EMAIL: Field = { name: "email", type: "email_address" };

/** Terms with a linkage key for each of `read`, which declare `unread` too. */
const termsOver = (
  read: ReadonlyArray<Field>,
  unread: ReadonlyArray<Field> = [],
): LinkageTerms => ({
  version: "1.0.0",
  identity: "Agency A",
  date: "2026-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: true },
  deduplicate: false,
  linkageFields: [...read, ...unread],
  linkageKeys: read.map(({ name }) => ({
    name: `KEY ${name}`,
    elements: [{ field: name }],
  })),
});

const linkageColumn = (
  name: string,
  type: Metadata[number]["type"],
): Metadata[number] => ({ name, type, role: "linkage", isPayload: false });

const SSN_CLEANING: Standardization = [
  { output: "ssn", input: "ssn", steps: [{ function: "remove_punctuation" }] },
];
const SSN_COLUMN = linkageColumn("ssn", "ssn");

const warningsOn = (
  configured: Pick<ExchangeSpec, "metadata" | "standardization">,
  before: LinkageTerms,
  after: LinkageTerms,
) => termsFieldWarnings(configured, before, after).shown;

const LISTED_SENTENCE =
  'With these terms, your next exchange reads linkage field "email" from ' +
  'your column "contact" as typed, no cleaning, because the standardization ' +
  "block of your configuration does not name it.";
const WHAT_TO_DO =
  "A value written differently, such as with other capitals, punctuation or " +
  "date layout, may then not match. To clean a field, give it an entry in " +
  "that block: its name as output, its column as input, and its steps. " +
  "Add the entry after you apply these terms. See https://alcoveproject.org/docs/" +
  "EXCHANGE_REFERENCE#data-standardizing-transformations";

describe("the fields a terms change is warned of", () => {
  const listed = {
    metadata: [SSN_COLUMN, linkageColumn("contact", "email_address")],
    standardization: SSN_CLEANING,
  };

  test("a new field whose column is listed beside cleaning that leaves it out", () => {
    expect(
      warningsOn(listed, termsOver([SSN]), termsOver([SSN, EMAIL])),
    ).toEqual([LISTED_SENTENCE, WHAT_TO_DO]);
  });

  test("with no columns listed, the type a column of the file would have", () => {
    expect(
      warningsOn(
        { standardization: SSN_CLEANING },
        termsOver([SSN]),
        termsOver([SSN, EMAIL]),
      ),
    ).toEqual([
      'With these terms, your next exchange reads linkage field "email" as ' +
        "typed, no cleaning, where your file has a column of type " +
        "email_address, because the standardization block of your " +
        "configuration does not name it.",
      WHAT_TO_DO,
    ]);
  });

  test.each([{ steps: [] }, { steps: undefined }])(
    "a field a key only now reads, which the cleaning names with no steps: $steps",
    ({ steps }) => {
      const standardization = [
        ...SSN_CLEANING,
        { output: "email", input: "contact", ...(steps && { steps }) },
      ];
      const expected = [
        LISTED_SENTENCE.replace("does not name it", "gives it no steps"),
        WHAT_TO_DO,
      ];
      for (const configured of [
        { ...listed, standardization },
        // The entry names the column where no metadata block does.
        { standardization },
      ])
        expect(
          warningsOn(
            configured,
            termsOver([SSN], [EMAIL]),
            termsOver([SSN, EMAIL]),
          ),
        ).toEqual(expected);
    },
  );

  test.each([
    {
      none: "no cleaning is stated, which the defaults then give",
      configured: { metadata: listed.metadata },
    },
    {
      none: "the cleaning names the field",
      configured: {
        ...listed,
        standardization: [
          ...SSN_CLEANING,
          {
            output: "email",
            input: "contact",
            steps: [{ function: "to_lower_case" }],
          },
        ],
      },
    },
    {
      none: "no column is listed for it, so a run looks for one and cleans it",
      configured: { ...listed, metadata: [SSN_COLUMN] },
    },
  ])("none where $none", ({ configured }) => {
    expect(
      warningsOn(configured, termsOver([SSN]), termsOver([SSN, EMAIL])),
    ).toEqual([]);
  });

  test("none for a field no key reads, and one a key only now reads", () => {
    const unread = termsOver([SSN], [EMAIL]);
    expect(warningsOn(listed, termsOver([SSN]), unread)).toEqual([]);
    expect(warningsOn(listed, unread, termsOver([SSN, EMAIL]))).toEqual([
      LISTED_SENTENCE,
      WHAT_TO_DO,
    ]);
  });

  test("a date of birth only a key's condition reads", () => {
    const dob: Field = { name: "dob", type: "date_of_birth" };
    const after = termsOver([SSN], [dob]);
    after.linkageKeys[0]!.condition = { missingField: "dob" };
    const [sentence] = warningsOn(
      {
        metadata: [SSN_COLUMN, linkageColumn("born", "date_of_birth")],
        standardization: SSN_CLEANING,
      },
      termsOver([SSN]),
      after,
    );
    expect(sentence).toContain('linkage field "dob" from your column "born"');
  });

  test("none for a field the runs already read this way, unless its column or type changes", () => {
    const before = termsOver([SSN, EMAIL]);
    const phone: Field = { name: "phone", type: "phone_number" };
    const metadata = [
      ...listed.metadata,
      linkageColumn("cell", "phone_number"),
    ];
    const configured = { ...listed, metadata };
    expect(warningsOn(configured, before, before)).toEqual([]);
    const withPhone = warningsOn(
      configured,
      before,
      termsOver([SSN, EMAIL, phone]),
    );
    expect(withPhone).toHaveLength(2);
    expect(withPhone[0]).toContain('"phone" from your column "cell"');
    const retyped = warningsOn(
      configured,
      before,
      termsOver([SSN, { name: "email", type: "phone_number" }]),
    );
    expect(retyped[0]).toContain('"email" from your column "cell"');
  });
});

// What the next run does, by the functions it reads its input with, over a
// file holding a column of each kind: the warning names the same fields.
describe("the fields warned of are the ones a run reads with no cleaning", () => {
  const header = [
    "ssn",
    "ssn4",
    "first_name",
    "last_name",
    "dob",
    "email",
    "phone",
    "client_id",
  ];
  const fields: Field[] = [
    { name: "b", type: "ssn4" },
    { name: "c", type: "first_name" },
    { name: "d", type: "last_name" },
    { name: "e", type: "date_of_birth" },
    { name: "f", type: "email_address" },
    { name: "g", type: "phone_number" },
  ];
  const everyColumn = inferMetadata(header, []);
  const terms = termsOver([{ name: "a", type: "ssn" }, ...fields]);
  const unread = termsOver([], terms.linkageFields);
  const cleaning = getDefaultStandardization(everyColumn, terms);

  const configurations = [undefined, everyColumn, everyColumn.slice(0, 4)]
    .flatMap((metadata) =>
      [
        ...[0, 1, 4, cleaning.length].map((named) => cleaning.slice(0, named)),
        cleaning.map((entry, at) => (at < 3 ? { ...entry, steps: [] } : entry)),
      ].map((standardization) => ({ metadata, standardization })),
    )
    .map((configured) => ({
      configured,
      columns: configured.metadata?.length ?? "no",
      entries: configured.standardization.length,
      without: configured.standardization.filter(({ steps }) => !steps?.length)
        .length,
    }));

  test.each(configurations)(
    "$columns columns listed, $entries cleaning entries, $without with no steps",
    ({ configured }) => {
      const run = columnSettingsForInput(terms, configured, header, []);
      const cleaned = new Set(
        run.standardization
          ?.filter(({ steps }) => steps !== undefined && steps.length > 0)
          .map(({ output }) => output) ?? [],
      );
      const asTyped = [
        ...matchedFieldColumns(
          run.metadata ?? everyColumn,
          terms,
          run.standardization,
        ).keys(),
      ].filter((name) => !cleaned.has(name));

      const warned = warningsOn(configured, unread, terms).flatMap(
        (sentence) => /linkage field "([^"]+)"/.exec(sentence)?.[1] ?? [],
      );
      expect(warned.sort()).toEqual(asTyped.sort());
    },
  );

  test("they are some, and not all, of the cases", () => {
    const counts = configurations.map(
      ({ configured }) => warningsOn(configured, unread, terms).length > 0,
    );
    expect(new Set(counts)).toEqual(new Set([true, false]));
  });
});

test("more fields than the JSON has room for are left out of it, and said to be", () => {
  const many = Array.from({ length: 256 }, (_, at): Field => ({
    name: `${at}_${"\u00e9".repeat(60)}`,
    type: "email_address",
  }));
  const { shown, output } = termsFieldWarnings(
    {
      metadata: [linkageColumn("\u00e9".repeat(60), "email_address")],
      standardization: [],
    },
    termsOver([]),
    termsOver(many),
  );
  expect(shown).toHaveLength(257);
  expect(output.length).toBeLessThan(200);
  expect(output.slice(-2)).toEqual([
    "Part of this is not shown here.",
    WHAT_TO_DO,
  ]);
  expect(
    output.reduce((sum, one) => sum + termsSummarySentenceLength(one), 0),
  ).toBeLessThanOrEqual(TERMS_SUMMARY_PART_MAX_LENGTH);
});

describe("alcove terms apply", () => {
  let dir: string;
  let config: string;
  let key: string;
  let secret: string;
  let stdinIsTTY: PropertyDescriptor | undefined;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-field-warnings-"));
    config = path.join(dir, "alcove.yaml");
    key = path.join(dir, ".alcove.key");
    secret = generateSharedSecret();
    saveKeyFile(key, { sharedSecret: secret });
    vi.mocked(promptConfirmOrClosed).mockReset().mockResolvedValue("yes");
    stdinIsTTY = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    Object.defineProperty(process.stdin, "isTTY", {
      value: true,
      configurable: true,
    });
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    if (stdinIsTTY !== undefined)
      Object.defineProperty(process.stdin, "isTTY", stdinIsTTY);
    else delete (process.stdin as { isTTY?: boolean }).isTTY;
  });

  const configure = (metadata: Metadata) =>
    saveConfig(config, {
      connection: { channel: "filedrop", path: "/mnt/b" },
      linkageTerms: { ...termsOver([SSN]), identity: "Agency B" },
      expectedPartnerDeduplicate: false,
      metadata,
      standardization: SSN_CLEANING,
    });

  async function apply(
    field: Field,
    extra: Record<string, unknown> = {},
  ): Promise<{ stdout: string; stderr: string; exit: string | undefined }> {
    const update = await encodeTermsUpdate(
      { linkageTerms: termsOver([SSN, field]) },
      secret,
    );
    const exitSpy = captureProcessExit();
    const stdio = captureStdio();
    let exit: string | undefined;
    try {
      await applyHandler({
        _: ["terms", "apply"],
        $0: "alcove",
        args: [update],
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
    }
    return {
      stdout: stdio.stdoutWrites.join(""),
      stderr: stdio.stderrWrites.join(""),
      exit,
    };
  }

  const LISTED = [SSN_COLUMN, linkageColumn("contact", "email_address")];
  const fieldWarningsOf = (stdout: string): string[] =>
    (JSON.parse(stdout) as { fieldWarnings: string[] }).fieldWarnings;
  const applied = () => fs.readFileSync(config, "utf8").includes("KEY email");

  test("warns once in every form, and applies the terms all the same", async () => {
    configure(LISTED);
    const warning = `${LISTED_SENTENCE}\n${WHAT_TO_DO}\n`;
    const warnings = (stderr: string) => stderr.split(warning).length - 1;

    const dry = await apply(EMAIL, { "dry-run": true });
    expect(dry.exit).toBeUndefined();
    expect(warnings(dry.stderr)).toBe(1);
    expect(fieldWarningsOf(dry.stdout)).toEqual([LISTED_SENTENCE, WHAT_TO_DO]);
    expect(applied()).toBe(false);

    // At a level that drops the log's warnings, the question still follows it.
    vi.mocked(promptConfirmOrClosed).mockImplementationOnce(async () => {
      expect(applied()).toBe(false);
      return "no";
    });
    const asked = await apply(EMAIL, { "log-level": "error" });
    expect(warnings(asked.stderr)).toBe(1);
    expect(asked.stderr.indexOf(warning)).toBeGreaterThan(
      asked.stderr.indexOf("Terms update details"),
    );
    expect(applied()).toBe(false);

    const consented = await apply(EMAIL, { "consent-to-terms": true });
    expect(consented.exit).toBeUndefined();
    expect(warnings(consented.stderr)).toBe(1);
    expect(applied()).toBe(true);
  });

  test("says nothing of a field whose column a run looks for", async () => {
    configure([SSN_COLUMN]);
    const dry = await apply(EMAIL, { "dry-run": true });
    expect(dry.exit).toBeUndefined();
    expect(dry.stderr).toBe("");
    expect(fieldWarningsOf(dry.stdout)).toEqual([]);
    const consented = await apply(EMAIL, { "consent-to-terms": true });
    expect(consented.exit).toBeUndefined();
    expect(consented.stderr).not.toContain("as typed");
    expect(applied()).toBe(true);
  });

  test("escapes the partner's field name and this party's column name", async () => {
    configure([SSN_COLUMN, linkageColumn("caf\u00e9", "email_address")]);
    const { stdout, stderr } = await apply(
      { name: 'x" \\ \u00e9', type: "email_address" },
      { "dry-run": true },
    );
    expect(stdout).toMatch(/^[\x20-\x7e]*\n$/);
    const [sentence] = fieldWarningsOf(stdout);
    expect(sentence).toContain(
      'linkage field "x\\" \\\\ \\xe9" from your column "caf\\xe9" as typed',
    );
    expect(stderr).toContain(sentence);
  });
});

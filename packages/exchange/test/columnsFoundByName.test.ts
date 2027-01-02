// A run whose configuration states columns that do not serve every agreed field
// finds the rest by name (`columnSettingsForInput`). Over generated files and
// configurations: every field the stated blocks serve is read exactly as a run
// without the finding reads it, a found field as a run with no stated blocks
// reads it, and what the partner is sent does not change. A run whose missing
// blocks have been saved (`columnSettingsToSave`) reads every field as the run
// before it did, and a field agreed after that is never read uncleaned because
// of the save.

import { describe, expect, test } from "vitest";
import {
  disclosedColumnNames,
  inferMetadata,
  ownResultColumnNames,
  termsStatingDeclaredPayloadSend,
} from "@alcove/linkage-terms/metadata";
import { LinkageTermsUnsatisfiableError } from "@alcove/errors/errors";
import { columnSettingsForInput } from "@alcove/standardization/columnSettings";
import {
  columnSettingsToSave,
  missingBlocks,
  withAdded,
} from "@alcove/standardization/columnSettingsToSave";
import { getDefaultStandardization } from "@alcove/standardization/builtInStandardization";
import { columnValues, inferDateFormat } from "@alcove/standardization/date";
import {
  matchedFieldColumns,
  resolveFieldColumns,
} from "@alcove/standardization/standardization";
import { mulberry32 } from "@alcove/testkit/mulberry32";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type {
  LinkageField,
  LinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

import {
  prepareForExchange,
  undeclaredColumnsForOwnResult,
} from "../src/exchange.ts";
import type { ExchangeDataSpec, PreparedExchange } from "../src/exchange.ts";

const ROWS = 24;

// Few enough values that one is shared by several people, so the shared-value
// screens drop some, and first names that are last names, so that rule does.
const SOURCES: ReadonlyArray<{
  field: LinkageField;
  columns: readonly string[];
  values: readonly string[];
}> = [
  {
    field: { name: "social", type: "ssn" },
    columns: ["ssn", "social_security_number"],
    values: ["531-24-7869", "234567891", "345678901", "000000000", ""],
  },
  {
    field: { name: "last4", type: "ssn4" },
    columns: ["ssn4", "last4ssn"],
    values: ["7869", "7891", "8901", "0000", ""],
  },
  {
    field: { name: "given", type: "first_name" },
    columns: ["first_name", "given_name"],
    values: ["John", "MARY ", "Joao", "Baby", "Dr. Ann", "Smith", ""],
  },
  {
    field: { name: "family", type: "last_name" },
    columns: ["last_name", "surname"],
    values: ["Smith", "O'Brien", "jones ", "Unknown", ""],
  },
  {
    field: { name: "born", type: "date_of_birth" },
    columns: ["dob", "date_of_birth"],
    values: ["12/25/1980", "01/31/1975", "07/04/1990", "01/01/1900", ""],
  },
  {
    field: { name: "mail", type: "email_address" },
    columns: ["email", "email_address"],
    values: [
      "A.B@Example.org ",
      "ab@example.org",
      "cd@example.net",
      "none",
      "",
    ],
  },
  {
    field: { name: "phone", type: "phone_number" },
    columns: ["phone", "phone_number"],
    values: ["(207) 555-0101", "2075550102", "+1 207 555 0103", ""],
  },
  {
    field: { name: "zip", type: "zip_code" },
    columns: ["zip", "zip_code"],
    values: ["04101", "04102-1234", "4103", ""],
  },
];

interface Case {
  columns: string[];
  rows: Record<string, string>[];
  terms: LinkageTerms;
  spec: ExchangeDataSpec;
  /** Whether the stated blocks are as inference writes them. */
  asInferred: boolean;
}

function generate(seed: number): Case {
  const random = mulberry32(seed);
  const chance = (p: number) => random() < p;
  const pick = <T>(from: readonly T[]): T =>
    from[Math.floor(random() * from.length)];

  const columns = SOURCES.flatMap(({ columns: names }) =>
    names.filter((_, at) => chance(at === 0 ? 0.75 : 0.25)),
  );
  columns.push("client_id", "notes");
  for (let at = columns.length - 1; at > 0; at--) {
    const other = Math.floor(random() * (at + 1));
    [columns[at], columns[other]] = [columns[other], columns[at]];
  }
  const valuesOf = new Map(
    SOURCES.flatMap(({ columns: names, values }) =>
      names.map((name) => [name, values] as const),
    ),
  );
  const rows = Array.from({ length: ROWS }, (_, row) =>
    Object.fromEntries(
      columns.map((name) => [name, pick(valuesOf.get(name) ?? [`${row}`])]),
    ),
  );

  const fields = SOURCES.map(({ field }) => field).filter(() => chance(0.6));
  if (fields.length === 0) fields.push(SOURCES[0].field);
  const terms: LinkageTerms = {
    version: "1.0.0",
    identity: "Party",
    date: "2026-01-01",
    algorithm: "psi",
    linkageStrategy: "cascade",
    output: { expectsOutput: true, shareWithPartner: true },
    deduplicate: chance(0.5),
    linkageFields: fields,
    linkageKeys: fields.map(({ name }) => ({
      name: name.toUpperCase(),
      elements: [{ field: name }],
    })),
  };

  const asInferred = chance(0.4);
  const inferred = inferMetadata(
    columns.filter(() => chance(0.6)),
    [],
  );
  const metadata: Metadata = asInferred
    ? inferred
    : inferred.map((column) =>
        chance(0.25)
          ? {
              ...column,
              role: pick(["ignored", "payload", "linkage"] as const),
              isPayload: chance(0.5),
            }
          : column,
      );
  const cleaned = getDefaultStandardization(metadata, terms, {
    dateInputFormat: "MM/DD/YYYY",
  });
  const standardization: Standardization = asInferred
    ? cleaned
    : cleaned
        .filter(() => chance(0.8))
        .map((entry) =>
          chance(0.25)
            ? { ...entry, steps: [{ function: "to_upper_case" }] }
            : entry,
        );
  const states = pick(["both", "both", "columns", "cleaning"] as const);
  return {
    columns,
    rows,
    terms,
    spec: {
      linkageTerms: terms,
      ...(states !== "cleaning" && { metadata }),
      ...(states !== "columns" && { standardization }),
      allowedBlankColumns: columns,
    },
    asInferred,
  };
}

const prepare = (
  { rows, columns }: Case,
  spec: ExchangeDataSpec,
  finds: boolean,
): PreparedExchange =>
  prepareForExchange(
    spec,
    "Party",
    rows,
    columns,
    [],
    undefined,
    undefined,
    finds && spec.linkageTerms !== undefined
      ? columnSettingsForInput(spec.linkageTerms, spec, columns, rows)
      : undefined,
  );

const valuesOf = (prepared: PreparedExchange, field: string): string[][] =>
  Array.from({ length: ROWS }, (_, row) =>
    prepared.dataset.keyValues(field, row),
  );

const outputsOf = (entries: Standardization | undefined): string[] =>
  (entries ?? []).map(({ output }) => output);

/** `terms` with only the fields `keeps` accepts and their keys. */
const only = (
  terms: LinkageTerms,
  keeps: (field: string) => boolean,
): LinkageTerms => ({
  ...terms,
  linkageFields: terms.linkageFields.filter(({ name }) => keeps(name)),
  linkageKeys: terms.linkageKeys.filter(({ elements }) =>
    elements.every(({ field }) => keeps(field)),
  ),
});

describe("a run that finds the columns its configuration does not state", () => {
  test("reads stated fields as before, found fields as a run with nothing stated, and sends the same", () => {
    const seen = { stopped: 0, found: 0, foundAsInferred: 0, unchanged: 0 };
    let servedDropped = 0;
    for (let seed = 1; seed <= 1500; seed++) {
      const generated = generate(seed);
      const { spec, terms, columns } = generated;
      const label = `seed ${seed}`;
      const written = structuredClone(spec);
      const stated = resolveFieldColumns(
        terms,
        spec.standardization,
        spec.metadata ?? inferMetadata(columns, []),
      );
      const served = new Set(
        [...stated].flatMap(([field, { column }]) =>
          column === undefined ? [] : [field],
        ),
      );

      let run: PreparedExchange;
      try {
        run = prepare(generated, spec, true);
      } catch (error) {
        expect(error, label).toBeInstanceOf(LinkageTermsUnsatisfiableError);
        expect(served.size, label).toBeLessThan(terms.linkageFields.length);
        seen.stopped++;
        continue;
      }
      expect(spec, label).toEqual(written);
      const foundFields =
        run.foundColumns?.standardization.map(({ output }) => output) ?? [];
      expect([...served, ...foundFields].sort(), label).toEqual(
        terms.linkageFields.map(({ name }) => name).sort(),
      );

      const servedTerms = only(terms, (field) => served.has(field));
      if (served.size > 0) {
        const before = prepare(
          generated,
          { ...spec, linkageTerms: servedTerms },
          false,
        );
        const columnOf = (prepared: PreparedExchange, of: LinkageTerms) =>
          matchedFieldColumns(prepared.metadata, of, spec.standardization);
        const readBefore = columnOf(before, servedTerms);
        const readNow = columnOf(run, terms);
        for (const field of served) {
          expect(readNow.get(field), label).toBe(readBefore.get(field));
          expect(valuesOf(run, field), `${label} ${field}`).toEqual(
            valuesOf(before, field),
          );
          if (valuesOf(run, field).some((values) => values.length === 0))
            servedDropped++;
        }
        expect(disclosedColumnNames(run.metadata), label).toEqual(
          disclosedColumnNames(before.metadata),
        );
      }
      expect(run.linkageTerms, label).toEqual(terms);
      expect(
        termsStatingDeclaredPayloadSend(terms, run.metadata).payload,
        label,
      ).toEqual(
        termsStatingDeclaredPayloadSend(terms, spec.metadata ?? []).payload,
      );

      if (foundFields.length === 0) {
        expect(run, label).not.toHaveProperty("foundColumns");
        seen.unchanged++;
        continue;
      }
      seen.found++;
      const named = new Set(spec.metadata?.map(({ name }) => name));
      for (const { name, isPayload } of run.foundColumns!.metadata) {
        expect(named.has(name), label).toBe(false);
        expect(isPayload, label).toBe(false);
      }
      // The two runs clean alike where the stated blocks leave no field they
      // serve uncleaned, and where both read the same column of each type: a
      // stated one is read before another, whichever the file has first.
      const cleaned = new Set(
        spec.standardization?.map(({ output }) => output),
      );
      const servedUncleaned =
        spec.standardization !== undefined &&
        [...served].some((field) => !cleaned.has(field));
      const firstOfEachType = (metadata: Metadata) =>
        SOURCES.map(
          ({ field }) =>
            metadata.find(({ type }) => type === field.type)?.name ?? null,
        );
      const everyColumn = columnSettingsForInput(
        terms,
        spec,
        columns,
        generated.rows,
      ).everyColumn;
      if (
        !generated.asInferred ||
        servedUncleaned ||
        firstOfEachType(everyColumn).join() !==
          firstOfEachType(inferMetadata(columns, [])).join()
      )
        continue;
      seen.foundAsInferred++;
      const nothingStated = prepare(
        generated,
        { linkageTerms: terms, allowedBlankColumns: columns },
        false,
      );
      for (const field of foundFields)
        expect(valuesOf(run, field), `${label} ${field}`).toEqual(
          valuesOf(nothingStated, field),
        );
    }
    // The generator reaches every outcome often enough to mean something.
    expect(seen.stopped).toBeGreaterThan(100);
    expect(seen.found).toBeGreaterThan(100);
    expect(seen.foundAsInferred).toBeGreaterThan(30);
    expect(seen.unchanged).toBeGreaterThan(100);
    expect(servedDropped).toBeGreaterThan(100);
  });
});

describe("a run after the one that saved its columns and cleaning", () => {
  /** `generated` with a second column of some types ahead of the first, and an
   * ID column ahead of them all. */
  const withColumnsAdded = (generated: Case, seed: number): Case => {
    const random = mulberry32(seed + 10_000);
    const added = SOURCES.flatMap(({ columns: names, values }) =>
      names
        .filter((name) => !generated.columns.includes(name))
        .filter(() => random() < 0.5)
        .map((name) => [name, values] as const),
    );
    return {
      ...generated,
      columns: [
        "case_id",
        ...added.map(([name]) => name),
        ...generated.columns,
      ],
      rows: generated.rows.map((row, at) => ({
        case_id: `c${at}`,
        ...Object.fromEntries(
          added.map(([name, values]) => [
            name,
            values[Math.floor(random() * values.length)],
          ]),
        ),
        ...row,
      })),
    };
  };

  const rowLabel = ({ metadata }: PreparedExchange) =>
    metadata.find(({ role }) => role === "identifier")?.name;

  test("reads the same columns, cleaned alike, under the same row labels", () => {
    const seen = { neither: 0, columns: 0, cleaning: 0, both: 0 };
    const withFound = { added: 0, notAdded: 0 };
    let added = 0;
    for (let seed = 1; seed <= 1500; seed++) {
      const generated = generate(seed);
      const { terms, columns, rows } = generated;
      const spec: ExchangeDataSpec =
        seed % 3 === 0
          ? { linkageTerms: terms, allowedBlankColumns: columns }
          : generated.spec;
      const states =
        spec.metadata === undefined
          ? spec.standardization === undefined
            ? "neither"
            : "cleaning"
          : spec.standardization === undefined
            ? "columns"
            : "both";
      let first: PreparedExchange;
      try {
        first = prepare(generated, spec, true);
      } catch (error) {
        expect(error).toBeInstanceOf(LinkageTermsUnsatisfiableError);
        continue;
      }
      const label = `seed ${seed}`;
      const found =
        first.foundColumns?.standardization.map(({ output }) => output) ?? [];
      const all = seed % 2 === 0;
      const saves = columnSettingsToSave(
        terms,
        first.columnSettingsUsed!,
        rows,
        all,
      );
      const { add, entries, unsettledDates, columnByField } = saves;

      // One that takes the missing blocks alone finds the others again.
      const blocksAlone = prepare(
        found.length === 0 ? withColumnsAdded(generated, seed) : generated,
        {
          ...spec,
          ...missingBlocks(terms, first.columnSettingsUsed!, rows, all).add,
        },
        true,
      );
      for (const { name } of terms.linkageFields)
        expect(valuesOf(blocksAlone, name), `${label} ${name}`).toEqual(
          valuesOf(first, name),
        );
      expect(rowLabel(blocksAlone), label).toBe(rowLabel(first));
      for (const block of ["metadata", "standardization"] as const)
        if (spec[block] !== undefined)
          expect(add, label).not.toHaveProperty(block);
      const isAdded = found.length > 0 && saves.foundNotAdded === undefined;
      if (found.length === 0) {
        expect(entries, label).toEqual({});
        expect(saves, label).not.toHaveProperty("foundNotAdded");
      } else withFound[isAdded ? "added" : "notAdded"]++;
      for (const block of ["metadata", "standardization"] as const)
        expect(entries[block] !== undefined, `${label} ${block}`).toBe(
          isAdded && spec[block] !== undefined,
        );
      const typeOf = new Map(
        terms.linkageFields.map(({ name, type }) => [name, type]),
      );
      const next = withAdded(spec, saves);
      const everyListedCleaned = (next.metadata ?? []).every(
        ({ name, type, role }) =>
          role !== "linkage" ||
          first.columnSettingsUsed!.standardization.some(
            ({ input, output }) =>
              input === name && typeOf.get(output) === type,
          ),
      );
      expect(add.standardization !== undefined, label).toBe(
        spec.standardization === undefined &&
          everyListedCleaned &&
          unsettledDates.length === 0 &&
          first.columnSettingsUsed!.standardization.length >
            (isAdded ? 0 : found.length),
      );
      expect(add.metadata, label).not.toEqual([]);
      for (const field of found) {
        expect(columnByField.has(field), label).toBe(isAdded);
        if (!isAdded)
          expect(outputsOf(add.standardization), label).not.toContain(field);
      }
      for (const { isPayload } of [
        ...(add.metadata ?? []),
        ...(entries.metadata ?? []),
      ])
        expect(isPayload, label).toBe(false);
      if (spec.metadata === undefined && add.metadata === undefined) {
        expect(found.length, label).toBeGreaterThan(0);
        expect(isAdded, label).toBe(false);
        continue;
      }
      seen[states]++;

      // One not added is looked for again among the columns there are.
      const settled = found.length === 0 || isAdded;
      const later = settled ? withColumnsAdded(generated, seed) : generated;
      if (settled) added++;
      const second = prepare(later, { ...spec, ...next }, true);
      for (const { name } of terms.linkageFields)
        expect(valuesOf(second, name), `${label} ${name}`).toEqual(
          valuesOf(first, name),
        );
      expect(rowLabel(second), label).toBe(rowLabel(first));
      expect(disclosedColumnNames(second.metadata), label).toEqual(
        disclosedColumnNames(first.metadata),
      );
      if (all)
        expect(ownResult(second), label).toEqual(
          expect.arrayContaining(ownResult(first)),
        );
    }
    expect(seen.neither).toBeGreaterThan(100);
    expect(seen.columns).toBeGreaterThan(50);
    expect(seen.cleaning).toBeGreaterThan(50);
    expect(seen.both).toBeGreaterThan(50);
    expect(withFound.added).toBeGreaterThan(100);
    expect(withFound.notAdded).toBeGreaterThan(20);
    expect(added).toBeGreaterThan(100);
  });

  test("cleans a field agreed later by the default of its type, or stops", () => {
    const MEMBER: LinkageField = { name: "member", type: "common_id" };
    const seen = { cleaned: 0, cleanedBesideSaved: 0, stopped: 0, asBefore: 0 };
    for (let seed = 1; seed <= 1500; seed++) {
      const generated = generate(seed);
      if (seed % 4 < 2) {
        generated.columns.push("medicaid_id");
        generated.rows.forEach((row, at) => (row.medicaid_id = `m-${at}`));
      }
      const { terms, columns, rows } = generated;
      const spec: ExchangeDataSpec =
        seed % 3 === 0
          ? { linkageTerms: terms, allowedBlankColumns: columns }
          : generated.spec;
      const unlessStopped = (from: ExchangeDataSpec) => {
        try {
          return prepare(generated, from, true);
        } catch (error) {
          expect(error, `seed ${seed}`).toBeInstanceOf(
            LinkageTermsUnsatisfiableError,
          );
          return undefined;
        }
      };
      const first = unlessStopped(spec);
      if (first === undefined) continue;
      const all = seed % 2 === 0;
      const saves = columnSettingsToSave(
        terms,
        first.columnSettingsUsed!,
        rows,
        all,
      );
      const next = withAdded(spec, saves);
      const savedColumns = [
        ...(saves.add.metadata ?? []),
        ...(saves.entries.metadata ?? []),
      ];

      for (const field of [...SOURCES.map((source) => source.field), MEMBER]) {
        if (terms.linkageFields.some(({ type }) => type === field.type))
          continue;
        const label = `seed ${seed} ${field.name}`;
        const linkageTerms: LinkageTerms = {
          ...terms,
          linkageFields: [...terms.linkageFields, field],
          linkageKeys: [
            ...terms.linkageKeys,
            { name: "LATER", elements: [{ field: field.name }] },
          ],
        };
        const later = unlessStopped({ ...spec, ...next, linkageTerms });
        if (later === undefined) {
          const stopsUnsaved =
            unlessStopped({ ...spec, linkageTerms }) === undefined;
          const lastFourBesideSsn =
            field.type === "ssn4" &&
            savedColumns.some(({ type }) => type === "ssn");
          const listedAsPayload =
            all &&
            savedColumns.some(
              ({ type, role }) => type === field.type && role === "payload",
            );
          expect(
            stopsUnsaved || lastFourBesideSsn || listedAsPayload,
            label,
          ).toBe(true);
          seen.stopped++;
          continue;
        }
        const cleaning = later.columnSettingsUsed!.standardization.find(
          ({ output }) => output === field.name,
        );
        if (cleaning === undefined) {
          // A stated cleaning that leaves the field out does so unsaved too.
          expect(spec.standardization, label).toBeDefined();
          const unsaved = prepare(generated, { ...spec, linkageTerms }, true);
          expect(valuesOf(later, field.name), label).toEqual(
            valuesOf(unsaved, field.name),
          );
          seen.asBefore++;
          continue;
        }
        expect([cleaning], label).toEqual(
          getDefaultStandardization(
            inferMetadata([cleaning.input], []),
            { ...linkageTerms, linkageFields: [field] },
            {
              dateInputFormat: inferDateFormat(
                columnValues(rows, cleaning.input),
              ),
            },
          ),
        );
        seen.cleaned++;
        if (saves.add.standardization !== undefined) seen.cleanedBesideSaved++;
      }
    }
    expect(seen.cleaned).toBeGreaterThan(100);
    expect(seen.cleanedBesideSaved).toBeGreaterThan(30);
    expect(seen.stopped).toBeGreaterThan(100);
    expect(seen.asBefore).toBeGreaterThan(10);
  });

  test.each([{ all: true }, { all: false }])(
    "reads the dates of birth for the condition of a key agreed later, with every column returned: $all",
    ({ all }) => {
      const generated: Case = {
        ...generate(1),
        columns: ["client_id", "zip", "email", "dob"],
        rows: Array.from({ length: ROWS }, (_, at) => ({
          client_id: `c${at}`,
          zip: "04101",
          email: `p${at}@example.org`,
          dob: at % 2 === 0 ? "12/25/1980" : "",
        })),
      };
      const fieldNamed = (named: string) =>
        SOURCES.find(({ field }) => field.name === named)!.field;
      const terms: LinkageTerms = {
        ...generated.terms,
        linkageFields: [fieldNamed("zip")],
        linkageKeys: [{ name: "ZIP", elements: [{ field: "zip" }] }],
      };
      const first = prepare(generated, { linkageTerms: terms }, true);
      const { add } = columnSettingsToSave(
        terms,
        first.columnSettingsUsed!,
        generated.rows,
        all,
      );
      expect(add.metadata).toBeDefined();

      const later: LinkageTerms = {
        ...terms,
        linkageFields: [...terms.linkageFields, fieldNamed("born")],
        linkageKeys: [
          {
            name: "ZIP",
            elements: [{ field: "zip" }],
            condition: { missingField: "born" },
          },
        ],
      };
      const datesUnder = (blocks: Partial<ExchangeDataSpec>) =>
        valuesOf(
          prepare(generated, { ...blocks, linkageTerms: later }, true),
          "born",
        );
      expect(datesUnder({}).slice(0, 2)).toEqual([["19801225"], []]);
      expect(datesUnder(add)).toEqual(datesUnder({}));
    },
  );

  const ownResult = (prepared: PreparedExchange): string[] =>
    ownResultColumnNames(
      prepared.metadata,
      "all",
      undeclaredColumnsForOwnResult(prepared),
    );
});

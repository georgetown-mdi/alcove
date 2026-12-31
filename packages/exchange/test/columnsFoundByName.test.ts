// A run whose configuration states columns that do not serve every agreed field
// finds the rest by name (`columnSettingsForInput`). Over generated files and
// configurations: every field the stated blocks serve is read exactly as a run
// without the finding reads it, a found field as a run with no stated blocks
// reads it, and what the partner is sent does not change.

import { describe, expect, test } from "vitest";
import {
  disclosedColumnNames,
  inferMetadata,
  termsStatingDeclaredPayloadSend,
} from "@alcove/linkage-terms/metadata";
import { LinkageTermsUnsatisfiableError } from "@alcove/errors/errors";
import { columnSettingsForInput } from "@alcove/standardization/columnSettings";
import { getDefaultStandardization } from "@alcove/standardization/builtInStandardization";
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

import { prepareForExchange } from "../src/exchange.ts";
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

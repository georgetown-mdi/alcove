import { expect, test } from "vitest";

import {
  disclosedColumnNames,
  inferMetadata,
} from "@alcove/linkage-terms/metadata";
import {
  fieldSourceColumnTypes,
  matchedFieldColumns,
} from "@alcove/standardization/standardization";
import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { getDefaultStandardization } from "@alcove/standardization/builtInStandardization";

import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedRecordBuild";
import {
  fieldsRead,
  managedCleaningUnder,
  managedDateFormatsOf,
  managedInputHeaderOf,
  managedMetadataOver,
} from "@psi/managed/managedTermsColumns";
import {
  managedDateReads,
  managedFieldLines,
} from "@psi/managed/managedTermsFieldChoices";
import { decideManagedTermsChange } from "@psi/managed/managedTermsDecision";

import type {
  LinkageField,
  LinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { ManagedFieldChoice } from "@psi/managed/managedTermsFieldChoices";
import type { ManagedInputHeader } from "@psi/managed/managedTermsColumns";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { SemanticType } from "@alcove/linkage-terms/semanticType";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

const NAMED = ["first_name", "last_name", "dob", "ssn"];
const FILE = [
  ...NAMED,
  "id",
  "maiden",
  "cell",
  "member",
  "notes",
  "client_dob",
];
const SEEDS = 300;
const DATES: Record<string, Array<string>> = {
  dob: ["12/31/1965", "01/02/1970"],
  client_dob: ["03/04/1965", "01/02/1970"],
};

/** A repeatable stream of numbers from 0 up to, not including, 1. */
const numbersFrom = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
  return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
};

interface Change {
  record: ManagedExchangeRecord;
  partnerTerms: LinkageTerms;
  columns: Array<string>;
  pick: <T>(from: ReadonlyArray<T>) => T;
}

const column = (
  name: string,
  type: SemanticType,
  role: "linkage" | "payload" | "ignored" | "identifier",
  sent = role === "payload",
): Metadata[number] => ({ name, type, role, isPayload: sent });

/** A stored exchange, a partner's changed terms for it, and a file's columns,
 * or `undefined` where the exchange could not hold them. */
function changeFrom(seed: number): Change | undefined {
  const next = numbersFrom(seed);
  const chance = (odds: number) => next() < odds;
  const pick = <T>(from: ReadonlyArray<T>): T =>
    from[Math.floor(next() * from.length)];

  const before = getDefaultLinkageTerms("Agency A", inferMetadata(NAMED, []));
  const extra: Array<LinkageField> = [
    { name: "other_last", type: "last_name" },
    { name: "phone", type: "phone_number" },
    { name: "member_id", type: "common_id" },
    { name: "second_id", type: "common_id" },
    { name: "other_birth", type: "date_of_birth" },
  ];
  const varied = (terms: LinkageTerms): LinkageTerms => {
    const added = extra.filter(({ type }) =>
      chance(type === "date_of_birth" ? 0.6 : 0.3),
    );
    const undated = chance(0.6);
    const kept = terms.linkageKeys.filter(
      ({ elements }) =>
        chance(0.7) &&
        !(undated && elements.some(({ field }) => field === "date_of_birth")),
    );
    return {
      ...terms,
      linkageFields: [...terms.linkageFields, ...added],
      linkageKeys: [
        ...(kept.length > 0 ? kept : terms.linkageKeys.slice(-1)),
        ...added.map(({ name, type }) => ({
          name: `by ${name}`,
          ...(type === "date_of_birth" && chance(0.6)
            ? {
                elements: [{ field: "ssn" }],
                condition: { missingField: name },
              }
            : { elements: [{ field: name }] }),
        })),
      ],
    };
  };

  const metadata: Metadata | undefined = chance(0.7)
    ? [
        ...inferMetadata(NAMED, []).map((own) =>
          own.name === "dob" && chance(0.4)
            ? column(own.name, own.type, "ignored")
            : { ...own, isPayload: chance(0.2) },
        ),
        ...(chance(0.4) ? [column("id", "identifier", "identifier")] : []),
        ...(chance(0.5) ? [column("maiden", "last_name", "linkage")] : []),
        ...(chance(0.4) ? [column("member", "common_id", "linkage")] : []),
        ...(chance(0.3)
          ? [column("client_dob", "date_of_birth", "linkage")]
          : [column("client_dob", "other", "ignored")]),
        column("notes", "other", "payload"),
      ]
    : undefined;
  const own = varied(before);
  const declared = managedMetadataOver(metadata, FILE);
  const matched = declared.filter(({ role }) => role === "linkage");
  const builtIn = getDefaultStandardization([...declared], own);
  const standardization: Standardization | undefined = chance(0.3)
    ? undefined
    : own.linkageFields.flatMap((field): Standardization => {
        if (chance(0.15)) return [];
        const usual = builtIn.find(({ output }) => output === field.name);
        const readable = matched.filter(({ type }) =>
          fieldSourceColumnTypes(field.type).includes(type),
        );
        return [
          {
            output: field.name,
            input: chance(0.15)
              ? pick(FILE)
              : pick(readable.length > 0 ? readable : matched).name,
            steps:
              usual?.steps !== undefined && chance(0.6)
                ? usual.steps
                : [{ function: "to_upper_case" }],
          },
        ];
      });
  try {
    return {
      record: buildManagedExchangeRecord({
        label: "Riverbend quarterly",
        exchangeFile: composeManagedExchangeFile({
          connection: { channel: "webrtc", host: "signaling.example.org" },
          linkageTerms: deriveAcceptedLinkageTerms(own, "Agency B"),
          ...(metadata !== undefined && { metadata }),
          ...(standardization !== undefined && { standardization }),
        }),
        side: "acceptor",
        sharedSecret: generateSharedSecret(),
      }),
      partnerTerms: varied(before),
      columns: FILE.filter(() => chance(0.9)),
      pick,
    };
  } catch {
    return undefined;
  }
}

function headerOver(
  { record: { exchangeFile }, columns }: Change,
  terms: LinkageTerms,
  choices: ReadonlyArray<ManagedFieldChoice> = [],
): ManagedInputHeader {
  const valuesOf = (name: string) => DATES[name] ?? [];
  const header = managedInputHeaderOf(exchangeFile, columns, valuesOf);
  return {
    ...header,
    dates: managedDateReads(exchangeFile, terms, header, choices).map((read) =>
      managedDateFormatsOf(exchangeFile, read, valuesOf(read.column)),
    ),
  };
}

const deciding = (
  change: Change,
  header: ManagedInputHeader,
  choices: ReadonlyArray<ManagedFieldChoice>,
) =>
  decideManagedTermsChange(
    change.record,
    { scope: "apply", partnerTerms: change.partnerTerms, choices },
    header,
  );

const readUnder = (
  { linkageTerms, metadata, standardization }: ExchangeSpec,
  columns: ReadonlyArray<string>,
) =>
  matchedFieldColumns(
    managedMetadataOver(metadata, columns),
    linkageTerms,
    standardization,
  );

const sentUnder = ({ metadata }: ExchangeSpec) =>
  disclosedColumnNames(metadata ?? []);

/** Every generated change the exchange can take, with the document it stores
 * where nobody chooses anything. */
function* takenChanges() {
  for (let seed = 0; seed < SEEDS; seed++) {
    const change = changeFrom(seed);
    if (change === undefined) continue;
    const { exchangeFile: before } = change.record;
    let decision;
    try {
      const { linkageTerms } = deciding(
        change,
        { columns: change.columns },
        [],
      ).exchangeFile;
      decision = deciding(change, headerOver(change, linkageTerms), []);
    } catch {
      continue;
    }
    yield { change, before, decision };
  }
}

test("opened and accepted with nothing chosen, only the terms and the entries of changed fields are stored", () => {
  let checked = 0;
  for (const { change, before, decision } of takenChanges()) {
    const { exchangeFile, write } = decision;
    const { linkageTerms } = exchangeFile;
    const cleaning = managedCleaningUnder(before, linkageTerms, write.header);
    const expected = JSON.stringify({
      ...before,
      linkageTerms,
      expectedPartnerDeduplicate: change.partnerTerms.deduplicate,
      ...(cleaning !== undefined && { standardization: cleaning }),
    });
    expect(JSON.stringify(exchangeFile)).toBe(expected);
    const asShown = managedFieldLines(before, linkageTerms, write.header!)
      .filter(({ inFile }) => inFile)
      .map(({ field, column: read, dates }) => ({
        field: field.name,
        column: read,
        ...(dates?.choosable === true && { dateInputFormat: dates.format }),
      }));
    expect(
      JSON.stringify(deciding(change, write.header!, asShown).exchangeFile),
    ).toBe(expected);
    checked += 1;
  }
  expect(checked).toBeGreaterThan(100);
}, 60_000);

test("each choice offered is stored as made, and changes nothing else", () => {
  let chosen = 0;
  let without = 0;
  for (const { change, before, decision } of takenChanges()) {
    const { linkageTerms } = decision.exchangeFile;
    const header = decision.write.header!;
    const lines = managedFieldLines(before, linkageTerms, header);
    const line =
      lines.find(
        ({ notInFile }) => notInFile !== undefined && "offered" in notInFile,
      ) ?? change.pick(lines);
    const offered: Array<string | null> = [
      ...line.columnChoices,
      ...(line.notInFile !== undefined && "offered" in line.notInFile
        ? [null]
        : []),
    ];
    if (offered.length === 0) continue;
    const { name } = line.field;
    const to = change.pick(offered);
    const choices = [{ field: name, column: to }];
    const made = deciding(
      change,
      headerOver(change, linkageTerms, choices),
      choices,
    );
    const baseline = decision.exchangeFile;
    const after = made.exchangeFile;

    const readBefore = readUnder(baseline, change.columns);
    const readAfter = readUnder(after, change.columns);
    for (const field of fieldsRead(linkageTerms))
      expect(readAfter.get(field)).toBe(
        field === name ? (to ?? undefined) : readBefore.get(field),
      );
    expect(made.datesUnread).toBe(false);
    expect(sentUnder(after)).toEqual(sentUnder(baseline));

    const others = ({ standardization }: ExchangeSpec) =>
      standardization?.filter(({ output }) => output !== name);
    expect(JSON.stringify(others(after))).toBe(
      JSON.stringify(others(baseline)),
    );
    const touched = new Set([to, readBefore.get(name)]);
    const untouched = ({ metadata }: ExchangeSpec) =>
      metadata?.filter((own) => !touched.has(own.name));
    expect(JSON.stringify(untouched(after))).toBe(
      JSON.stringify(untouched(baseline)),
    );
    expect(after.metadata === undefined).toBe(baseline.metadata === undefined);
    if (to === null) without += 1;
    else chosen += 1;
  }
  expect(chosen).toBeGreaterThan(100);
  expect(without).toBeGreaterThan(10);
}, 60_000);

import { describe, expect, test } from "vitest";

import {
  ALIAS_TYPE_META_MAP,
  disclosedColumnNames,
  inferMetadata,
  inferMetadataForEveryColumn,
  safeParseMetadata,
} from "../src/metadata.ts";
import { safeParseLinkageTerms } from "../src/linkageTermsSchema.ts";
import { HELD_BACK_TYPES, SEMANTIC_TYPES } from "../src/semanticType.ts";

import type { MetadataInferenceMode } from "../src/metadata.ts";
import type { HeldBackType, SemanticType } from "../src/semanticType.ts";

const MODES: MetadataInferenceMode[] = ["declaredOnly", "direct"];

// The types a configuration can name in every release that reads the current
// format version, written out so that a type added to the code is not in it.
const TYPES_EVERY_VERSION_READS = [
  "ssn",
  "ssn4",
  "first_name",
  "last_name",
  "date_of_birth",
  "phone_number",
  "email_address",
  "street_number",
  "street_name",
  "unit",
  "city",
  "zip_code",
  "state",
  "county",
  "common_id",
  "identifier",
  "other",
];

const TABLE_NAMES = Object.keys(ALIAS_TYPE_META_MAP);
const isHeldBack = (name: string) =>
  (HELD_BACK_TYPES as readonly string[]).includes(
    ALIAS_TYPE_META_MAP[name].type,
  );
const HELD_BACK_NAMES = TABLE_NAMES.filter(isHeldBack);

const heldBackEntry = (name: string) => ({
  name,
  type: "other",
  role: "ignored",
  isPayload: false,
});
const directEntry = (name: string) =>
  inferMetadataForEveryColumn([name], [], { mode: "direct" })[0];

describe("every name in the table, plain and behind a #", () => {
  test.each(MODES)("infers a type every version reads under %s", (mode) => {
    const inferred = TABLE_NAMES.flatMap((name) => [name, `#${name}`]).flatMap(
      (name) => [
        ...inferMetadata([name], [], { mode }),
        ...inferMetadataForEveryColumn([name], [], { mode }),
      ],
    );
    expect(
      inferred.filter(({ type }) => !TYPES_EVERY_VERSION_READS.includes(type)),
    ).toEqual([]);
  });
});

describe("a held back type", () => {
  test.each(HELD_BACK_TYPES)("%s has its own name in the table", (type) => {
    expect(ALIAS_TYPE_META_MAP[type]?.type).toBe(type);
  });

  test("is no type a linkage field or a metadata block can name", () => {
    const termsMatchingOn = (type: string) => ({
      version: "1.0.0",
      identity: "held back",
      date: "2025-01-01",
      algorithm: "psi",
      linkageStrategy: "cascade",
      output: { expectsOutput: true, shareWithPartner: false },
      deduplicate: false,
      linkageFields: [{ name: "field", type }],
      linkageKeys: [{ name: "key", elements: [{ field: "field" }] }],
    });
    const metadataNaming = (type: string) => [
      { name: "column", type, role: "ignored", isPayload: false },
    ];
    expect(safeParseLinkageTerms(termsMatchingOn("last_name")).success).toBe(
      true,
    );
    expect(safeParseMetadata(metadataNaming("last_name")).success).toBe(true);
    for (const type of HELD_BACK_TYPES) {
      expect(SEMANTIC_TYPES).not.toContain(type);
      expect(safeParseLinkageTerms(termsMatchingOn(type)).success, type).toBe(
        false,
      );
      expect(safeParseMetadata(metadataNaming(type)).success, type).toBe(false);
    }
  });

  test("is neither sent nor matched on in direct mode, with or without a #", () => {
    expect(HELD_BACK_NAMES.length).toBeGreaterThan(0);
    for (const name of HELD_BACK_NAMES.flatMap((name) => [
      name,
      name.toUpperCase(),
      `#${name}`,
      `# ${name}`,
      `(#${name})`,
    ]))
      expect(directEntry(name), name).toEqual(heldBackEntry(name));
  });

  test("is undeclared outside direct mode, as an unrecognized name is", () => {
    for (const name of HELD_BACK_NAMES.flatMap((name) => [name, `#${name}`])) {
      expect(inferMetadata([name], []), name).toEqual([]);
      expect(inferMetadataForEveryColumn([name], []), name).toEqual([
        heldBackEntry(name),
      ]);
    }
  });
});

const HELD_BACK_HEADERS: Record<HeldBackType, string[]> = {
  full_name: ["Name", "Full Name", "FullName", "Patient Name", "ClientName"],
  middle_name: ["Middle Name", "MiddleName", "Middle Initial", "Middle"],
  former_name: [
    "Maiden Name",
    "Former Name",
    "Former Last Name",
    "Previous Last Name",
    "Prior Surname",
    "Birth Last Name",
    "Last Name at Birth",
  ],
  address_line: [
    "Address",
    "Street",
    "Street Address",
    "StreetAddress",
    "Home Address",
    "Mailing Address",
    "Address1",
    "Address 2",
    "Address Line 1",
    "Address_Line_2",
    "Patient Address",
  ],
  mailing_city: ["Mailing City"],
  mailing_zip: ["Mailing Zip", "Mailing Zip Code"],
  birth_city: ["Birth City", "City of Birth"],
};

test.each(
  Object.entries(HELD_BACK_HEADERS).flatMap(([type, headers]) =>
    headers.map((header): [string, string] => [header, type]),
  ),
)("%j, a %s, is held back", (header) => {
  expect(directEntry(header)).toEqual(heldBackEntry(header));
  expect(directEntry(`#${header}`)).toEqual(heldBackEntry(`#${header}`));
});

// Names near the held back ones, and the type each infers. `other` is sent.
test.each<[string, SemanticType]>([
  ["ip_address", "other"],
  ["mac_address", "other"],
  ["web_address", "other"],
  ["address_verified", "other"],
  ["address_type", "other"],
  ["address_date", "other"],
  ["addresses", "other"],
  ["work_address", "other"],
  ["provider_address", "other"],
  ["file_name", "other"],
  ["school_name", "other"],
  ["provider_name", "other"],
  ["program_name", "other"],
  ["parent_name", "other"],
  ["emergency_contact_name", "other"],
  ["mothers_maiden_name", "other"],
  ["preferred_name", "other"],
  ["name_suffix", "other"],
  ["name_type", "other"],
  ["names", "other"],
  ["hostname", "other"],
  ["username", "other"],
  ["mi", "other"],
  ["mailing_state", "other"],
  ["work_zip", "other"],
  ["birth_state", "other"],
  ["email_address", "email_address"],
  ["address_number", "street_number"],
  ["street_name", "street_name"],
  ["address_city", "city"],
  ["city_name", "city"],
  ["address_id", "identifier"],
])("%j infers %s and is sent only where that is other", (name, type) => {
  const metadata = inferMetadata([name], [], { mode: "direct" });
  expect(metadata[0].type).toBe(type);
  expect(disclosedColumnNames(metadata)).toEqual(
    type === "other" ? [name] : [],
  );
});

describe("an ssn column behind a # beside a plain one", () => {
  const HEADERS = [
    ["#ssn", "ssn"],
    ["ssn", "#ssn"],
    ["# SSN No", "Social Security Number"],
  ];

  test.each(HEADERS)(
    "%j beside %j: the plain one is matched on",
    (...header) => {
      const plain = header.find((name) => !name.startsWith("#"))!;
      expect(
        inferMetadata(header, [], { mode: "direct" }).map(
          ({ name, type, role, isPayload }) => [name, type, role, isPayload],
        ),
      ).toEqual(
        header.map((name) => [
          name,
          "ssn",
          name === plain ? "linkage" : "ignored",
          false,
        ]),
      );
      expect(inferMetadata(header, []).map(({ name }) => name)).toEqual([
        plain,
      ]);
    },
  );

  test("alone, or beside another of its kind, is matched on", () => {
    expect(
      inferMetadata(["#ssn", "# SSN No"], []).map(({ name, role }) => [
        name,
        role,
      ]),
    ).toEqual([
      ["#ssn", "linkage"],
      ["# SSN No", "linkage"],
    ]);
  });
});

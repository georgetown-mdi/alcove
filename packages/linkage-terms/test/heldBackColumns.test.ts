import { describe, expect, test } from "vitest";

import {
  ALIAS_TYPE_META_MAP,
  columnNameLookupKey,
  disclosedColumnNames,
  HELD_BACK_NAME_PARTS,
  HELD_BACK_NAME_ROWS,
  heldBackType,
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

/** Every name of a form, its words joined by `_`. */
const namesOf = (order: string): string[] =>
  order.split(" ").reduce<string[]>(
    (names, token) => {
      const words = HELD_BACK_NAME_PARTS[token.replace("?", "")];
      return names.flatMap((name) => [
        ...(token.endsWith("?") ? [name] : []),
        ...words.map((word) => (name === "" ? word : `${name}_${word}`)),
      ]);
    },
    [""],
  );

// One name of each form with every part, and one with the fewest, and the types'
// own names. The last word of each part, since the tables match on the first
// words for the person.
const HELD_BACK_NAMES = [
  ...HELD_BACK_TYPES.filter((type) => type !== "person_detail"),
  ...HELD_BACK_NAME_ROWS.flatMap(({ orders }) =>
    orders.flatMap((order) => {
      const tokens = order.split(" ");
      const joined = (chosen: string[]) =>
        chosen
          .map((token) => HELD_BACK_NAME_PARTS[token.replace("?", "")].at(-1))
          .join("_");
      return [
        joined(tokens),
        joined(tokens.filter((token) => !token.endsWith("?"))),
      ];
    }),
  ),
];
const TABLE_NAMES = [...Object.keys(ALIAS_TYPE_META_MAP), ...HELD_BACK_NAMES];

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
  test.each(HELD_BACK_TYPES)("%s has one row, and its own name", (type) => {
    expect(HELD_BACK_NAME_ROWS.filter((row) => row.type === type)).toHaveLength(
      1,
    );
    // `person_detail` is no name a column has.
    if (type !== "person_detail") expect(heldBackType(type)).toBe(type);
  });

  test("has every combination of its parts the table does not match on as a name, joined or apart", () => {
    for (const { orders } of HELD_BACK_NAME_ROWS)
      for (const order of orders) {
        const names = namesOf(order);
        expect(names.length, order).toBeGreaterThan(0);
        expect(
          names
            .flatMap((name) => [name, name.replaceAll("_", "")])
            .filter(
              (name) =>
                heldBackType(name) === undefined &&
                !(
                  /matched|physical/.test(order) &&
                  Object.hasOwn(ALIAS_TYPE_META_MAP, name)
                ),
            ),
          order,
        ).toEqual([]);
      }
  }, 60_000);

  test("keeps every matched name after a word for the person from being sent", () => {
    const names = namesOf("person matched").flatMap((name) => [
      name,
      name.replaceAll("_", ""),
    ]);
    const direct = names.map(directEntry);
    expect(
      direct.filter(({ role, isPayload }) => role === "payload" || isPayload),
    ).toEqual([]);
    // Only the tables' own names and the identifier names infer a type.
    expect(
      direct
        .filter(({ name, type }) =>
          Object.hasOwn(ALIAS_TYPE_META_MAP, name)
            ? type !== ALIAS_TYPE_META_MAP[name].type
            : type !== "other" && type !== "identifier",
        )
        .map(({ name }) => name),
    ).toEqual([]);
  }, 60_000);

  test("takes no name from the rest of the table", () => {
    const names = new Set(
      HELD_BACK_NAME_ROWS.flatMap(({ orders }) =>
        orders.filter((order) => order !== "person matched").flatMap(namesOf),
      ),
    );
    // A name in the table keeps its type there.
    expect(
      Object.keys(ALIAS_TYPE_META_MAP).filter((name) => names.has(name)),
    ).toEqual([
      "residence_city",
      "residential_city",
      "residence_zip",
      "residence_zip_code",
      "residential_zip",
      "residential_zip_code",
    ]);
    expect(
      Object.keys(ALIAS_TYPE_META_MAP).filter(
        (name) => heldBackType(name) !== undefined,
      ),
    ).toEqual([]);
  }, 60_000);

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
  full_name: [
    "Name",
    "Full Name",
    "FullName",
    "Patient Name",
    "ClientName",
    "PAT_NAME",
    "Employee Name",
    "Resident Name",
    "LastFirst",
    "Last, First",
    "Last First MI",
    "Name (Last, First)",
    "First and Last Name",
  ],
  middle_name: [
    "Middle Name",
    "MiddleName",
    "Middle Initial",
    "Middle",
    "PAT_MIDDLE_NAME",
    "Client MI",
  ],
  former_name: [
    "Maiden Name",
    "Former Name",
    "Former Last Name",
    "Previous Last Name",
    "Prior Surname",
    "Birth Last Name",
    "Last Name at Birth",
    "Married Name",
    "Last Name (Maiden)",
    "prev_last_name",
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
    "Address #1",
    "Street #1",
    "Patient Address 1",
    "Client Address Line 1",
    "Residential Address 1",
    "RESIDENTIAL_ADDRESS1",
    "Physical Address 1",
    "Mailing Street 1",
    "Home Street 1",
    "Home Street 2",
    "prev_address",
    "Home Address Line",
    "Mailing Address Line",
    "res_street_address",
    "mail_addr1",
    "ADD_LINE_1",
    "Address (Mailing)",
    "Address - Home",
    "City State Zip",
    "City, State, Zip",
  ],
  mailing_city: ["Mailing City", "mail_city", "Mailing Address City"],
  mailing_zip: ["Mailing Zip", "Mailing Zip Code"],
  physical_city: ["Physical City", "res_city", "PAT_RES_CITY"],
  physical_zip: ["Physical Zip", "RES_ZIP", "Res Zip Code"],
  birth_city: ["Birth City", "City of Birth", "Place of Birth"],
  person_detail: [
    "PAT_FIRST_NAME",
    "PAT_SSN",
    "EMPLOYEE_LAST_NAME",
    "RESIDENT_DOB",
    "employee ssn",
    "EmployeeSSN",
    "Pat Apt/Unit",
    "Client Mobile",
  ],
};

test.each(
  Object.entries(HELD_BACK_HEADERS).flatMap(([type, headers]) =>
    headers.map((header): [string, string] => [header, type]),
  ),
)("%j, a %s, is held back", (header, type) => {
  expect(heldBackType(columnNameLookupKey(header))).toBe(type);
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
  ["address_text", "other"],
  ["address_5", "other"],
  ["add", "other"],
  ["add_line", "other"],
  ["work_address", "other"],
  ["work_address_1", "other"],
  ["billing_address", "other"],
  ["parent_address", "other"],
  ["provider_address", "other"],
  ["file_name", "other"],
  ["school_name", "other"],
  ["provider_name", "other"],
  ["program_name", "other"],
  ["parent_name", "other"],
  ["emergency_contact_name", "other"],
  ["mothers_maiden_name", "other"],
  ["mother_name", "other"],
  ["preferred_name", "other"],
  ["alias", "other"],
  ["current_state", "other"],
  ["res_state", "other"],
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
  ["pat_phone_number", "identifier"],
  ["employee_id", "identifier"],
  ["residential_zip", "zip_code"],
  ["residence_city", "city"],
  ["patient_ssn", "ssn"],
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

import { describe, expect, test } from "vitest";

import {
  ALIAS_TYPE_META_MAP,
  columnNameLookupKey,
  disclosedColumnNames,
  HELD_BACK_NAME_ENDINGS,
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

const ORDINALS = Array.from({ length: 20 }, (_, index) => `${index + 1}`);

const ordersOf = (isRelative: boolean) =>
  HELD_BACK_NAME_ROWS.filter(
    ({ type }) => (type === "relative_detail") === isRelative,
  ).flatMap(({ orders }) => orders);

/** Two names of a form: one with each part's last word, which the tables do
 * not match on, and one with the fewest parts. */
const longestAndShortest = (tokens: string[]) =>
  [tokens, tokens.filter((token) => !token.endsWith("?"))].map((chosen) =>
    chosen.map((token) => wordsOf(token).at(-1)).join("_"),
  );

/** Names of each form about the person, without the word for the person. */
const HELD = ordersOf(false)
  .map((order) =>
    order
      .replace("matched", "identifying")
      .split(" ")
      .filter((token) => !token.startsWith("person")),
  )
  .filter((tokens) => !tokens.includes("held"))
  .flatMap(longestAndShortest);

/** What is held back of a relative and sent of the person. */
const RELATIVE_WORK = ["work", "business", "office"].flatMap((word) =>
  ["city", "zip", "address_city", "address_zip_code"].map(
    (place) => `${word}_${place}`,
  ),
);

function wordsOf(token: string): ReadonlyArray<string> {
  const part = token.replace("?", "");
  if (part === "ordinal") return ORDINALS;
  if (part === "held") return HELD;
  return part === "relative_held"
    ? [...HELD, ...RELATIVE_WORK]
    : HELD_BACK_NAME_PARTS[part];
}

/** Every name of a form, its words joined by `_`, with the first and last word
 * of each part `sampled` accepts. */
const combinationsOf = (
  tokens: string[],
  sampled: (token: string) => boolean,
): string[] =>
  tokens.reduce<string[]>(
    (names, token) => {
      const words = wordsOf(token);
      const used = sampled(token)
        ? [...new Set([words[0], words.at(-1)!])]
        : words;
      return names.flatMap((name) => [
        ...(token.endsWith("?") ? [name] : []),
        ...used.map((word) => (name === "" ? word : `${name}_${word}`)),
      ]);
    },
    [""],
  );

// An arbitrary working value, over the count of every form sampled only in the
// words for the person.
const MAX_COMBINATIONS = 100_000;

/** Every name of a form, with the first and last word for the person: a test
 * of its own has every one of those. A form with more names than
 * {@link MAX_COMBINATIONS} has every word of each part in turn, beside the
 * first and last word of each part it cannot leave out. */
const namesOf = (order: string): string[] => {
  const tokens = order.split(" ");
  const isPerson = (token: string) => token.startsWith("person");
  const count = tokens.reduce(
    (product, token) =>
      product *
      ((isPerson(token) ? 2 : wordsOf(token).length) +
        (token.endsWith("?") ? 1 : 0)),
    1,
  );
  if (count <= MAX_COMBINATIONS) return combinationsOf(tokens, isPerson);
  return tokens.flatMap((token) =>
    combinationsOf(
      tokens.filter((other) => other === token || !other.endsWith("?")),
      (other) => other !== token,
    ),
  );
};

const inTable = (name: string) => Object.hasOwn(ALIAS_TYPE_META_MAP, name);

// The types whose own name is no name a column has.
const TYPES_NOT_NAMES = [
  "other_name",
  "person_detail",
  "relative_detail",
  "id_number",
];

// Two names of each form, and the types' own names.
const HELD_BACK_NAMES = [
  ...HELD_BACK_TYPES.filter((type) => !TYPES_NOT_NAMES.includes(type)),
  ...HELD_BACK_NAME_ROWS.flatMap(({ orders }) =>
    orders.flatMap((order) => longestAndShortest(order.split(" "))),
  ),
].filter((name) => !inTable(name));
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
    if (!TYPES_NOT_NAMES.includes(type)) expect(heldBackType(type)).toBe(type);
  });

  test("has every combination of its parts the table does not list as a name, joined or apart", () => {
    for (const { orders } of HELD_BACK_NAME_ROWS)
      for (const order of orders) {
        const names = namesOf(order);
        expect(names.length, order).toBeGreaterThan(0);
        expect(
          names
            .flatMap((name) => [name, name.replaceAll("_", "")])
            .filter(
              (name) => heldBackType(name) === undefined && !inTable(name),
            ),
          order,
        ).toEqual([]);
      }
  }, 60_000);

  test("has every form after every word for the person, plural and possessive too", () => {
    const names = HELD_BACK_NAME_ROWS.flatMap(({ orders }) =>
      orders
        .filter((order) => order.startsWith("person"))
        .flatMap((order) => {
          const [person, ...rest] = order.split(" ");
          const after = rest
            .filter((token) => !token.endsWith("?"))
            .map((token) => wordsOf(token).at(-1))
            .join(" ");
          return wordsOf(person).flatMap((word) =>
            ["", "s", "'s", "\u2019s", "s'"].map(
              (ending) => `${word}${ending} ${after}`,
            ),
          );
        }),
    );
    expect(names.map(directEntry).filter(({ isPayload }) => isPayload)).toEqual(
      [],
    );
  });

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
          inTable(name)
            ? type !== ALIAS_TYPE_META_MAP[name].type
            : type !== "other" && type !== "identifier",
        )
        .map(({ name }) => name),
    ).toEqual([]);
  }, 60_000);

  test("is given to a name ending in an SSN or date of birth name, whatever is before it", () => {
    expect(HELD_BACK_NAME_ENDINGS).toEqual(
      expect.arrayContaining(["ssn", "ssn4", "last_4_ssn", "dob", "birthday"]),
    );
    expect(
      HELD_BACK_NAME_ENDINGS.map((ending) =>
        directEntry(`agency_${ending}`),
      ).filter(({ isPayload }) => isPayload),
    ).toEqual([]);
    for (const name of ["motherssn", "spousedob", "guarantorbirthdate"])
      expect(directEntry(name)).toEqual(heldBackEntry(name));
    expect(
      HELD_BACK_NAME_ENDINGS.filter(
        (ending) => ending.replaceAll("_", "").length >= 7,
      )
        .map((ending) => directEntry(`mother${ending}`))
        .filter(({ isPayload }) => isPayload),
    ).toEqual([]);
  });

  test("is given to no name in the table", () => {
    expect(
      Object.keys(ALIAS_TYPE_META_MAP).filter(
        (name) => heldBackType(name) !== undefined,
      ),
    ).toEqual([]);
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
    "Child 1 Name",
    "Child1_Name",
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
  other_name: [
    "Alias",
    "AKA",
    "Nickname",
    "Preferred Name",
    "Preferred First Name",
    "Client Alias",
    "Alias Name",
    "Alias Last Name",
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
    "Child 1 Address",
  ],
  mailing_city: ["Mailing City", "mail_city", "Mailing Address City"],
  mailing_zip: ["Mailing Zip", "Mailing Zip Code"],
  physical_city: [
    "Physical Address City",
    "Home Address City",
    "RES_ADDR_CITY",
    "Physical City",
    "res_city",
    "PAT_RES_CITY",
  ],
  physical_zip: [
    "Residential Address Zip",
    "home_address_zip",
    "Physical Zip",
    "RES_ZIP",
    "Res Zip Code",
  ],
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
    "Patient\u2019s SSN",
    "Child First Name",
    "Subscriber DOB",
    "Name (First)",
    "Child 2 First Name",
    "Child2 First Name",
    "Child Name 12",
    "Child 1 Phone",
    "Child Record ID 1",
    "visits #ssn",
    "DOB (mm/dd/yyyy)",
    "State (Mother)",
  ],
  relative_detail: [
    "Mother's Maiden Name",
    "Mother\u2019s Maiden Name",
    "Mothers Maiden Name",
    "mother_maiden_name",
    "MothersMaidenName",
    "MOTHER_MAIDEN_NM",
    "Mother Maiden",
    "Mother's Maiden Last Name",
    "Mom's Maiden Name",
    "Maternal Maiden Name",
    "Maiden Name of Mother",
    "Patient Mother's Maiden Name",
    "Mother's Last Name at Birth",
    "Mother's Name Prior to First Marriage",
    "MMN",
    "Mother's Birth Last Name",
    "Mother Birth Surname",
    "Mother Previous Last Name",
    "Mother Married Name",
    "Spouse Former Last Name",
    "Father Full Legal Name",
    "Parent Name Last, First",
    "Father AKA",
    "Spouse Preferred First Name",
    "Mother",
    "Next of Kin",
    "Guardian",
    "Legal Guardian",
    "Parent/Guardian",
    "Parent(s)",
    "Dependent",
    "Spouse",
    "EMERG_CONTACT_1",
    "Patient Next of Kin",
    "Parent Name",
    "MOTHERS_NAME",
    "Father's Name",
    "Mother_First",
    "Guardian_FN",
    "Mother MI",
    "Spouse Last, First",
    "Name of Mother",
    "Foster Parent Name",
    "Sibling Name",
    "Dependent 2 Name",
    "Emergency Contact Name",
    "Emergency Contact (Name)",
    "Student Mother Name",
    "Guardian Address",
    "Guardian Address Home",
    "Guardian Address Mailing",
    "Guardian Work Address",
    "Mother Address (Work)",
    "Mother Work City",
    "Mother Work Zip",
    "Guardian Work Address City",
    "Father Business City",
    "Spouse Office Zip Code",
    "Guardian 2 Work Zip",
    "Work City (Mother)",
    "Guardian 1 Home Address",
    "Parent Mailing Address 2",
    "Address of Guardian",
    "Parent Zip",
    "Guardian Mailing City",
    "Next of Kin City State Zip",
    "Guardian Phone",
    "dayphone_mother",
    "NOK Phone",
    "Spouse DOB",
    "Phone (Mother)",
    "Phone (Mother) Home",
    "guardian_phone_num",
    "Parent/Guardian 2 Phone",
    "Emerg_Phone_1",
    "Emergency Contact 2 Cell",
    "GuardianEmail",
    "Parent1_Email",
    "Guardian SSID",
    "MotherID",
    "MOM_MRN",
    "Mother Case ID 2",
    "Account ID Guardian",
    "Father's Driver's License",
    "Primary Legal Guardian",
    "Primary Legal Guardian Phone",
    "Secondary Legal Guardian Email",
    "Former Foster Parent Name",
    "Primary Custodial Parent Address",
    "Phone (Primary Legal Guardian)",
    "Driver's License Number Father",
    "Driver's License Number of Father",
    "Passport Number Mother",
    "SSID Number Mother",
    "email_num_mother",
    "Mother Email Num 2",
  ],
  id_number: [
    "Clients Unique Identifier",
    "Client Uid",
    "StudentUniqueId",
    "student.stateID",
    "CHILDID",
    "Student Identifier",
    "SSID",
    "SASID",
    "UIC",
    "GTID",
    "SID",
    "ncid",
    "OLN",
    "EMPLID",
    "EDIPI",
    "ITIN",
    "TIN",
    "AFCARSID",
    "StFCID",
    "LALVOTERID",
    "Lunch PIN",
    "Driver's License",
    "DRIVER_LICENSE",
    "DriversLicense",
    "License Plate",
    "PASSPORT",
    "PASSPORTNO",
    "voter_reg_num",
    "BENE_HIC_NUM",
    "MSIS_IDENTIFICATION_NUM",
    "ALIEN_NUM",
    "case_num",
    "CASENUM",
    "case_nbr",
    "CaseNum",
    "member_nbr",
    "Member ID Num",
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
  ["provider_address", "other"],
  ["employer_address", "other"],
  ["file_name", "other"],
  ["school_name", "other"],
  ["provider_name", "other"],
  ["program_name", "other"],
  ["caseworker_name", "other"],
  ["Case Manager Name", "other"],
  ["physician_phone", "other"],
  ["Supervisor Email", "other"],
  ["Teacher", "other"],
  ["Guardian ad Litem Name", "other"],
  ["Partner Agency Name", "other"],
  ["Partner Name", "other"],
  ["Dep Name", "other"],
  ["Parent Organization Name", "other"],
  ["Parent Company", "other"],
  ["Emergency Unit", "other"],
  ["Emergency", "other"],
  ["guardian_relationship", "other"],
  ["Next of Kin Relationship", "other"],
  ["mother_age", "other"],
  ["guardian_county", "other"],
  ["Mother Birth Country", "other"],
  ["Parent Education Level", "other"],
  ["Lives With Mother", "other"],
  ["Dependents", "other"],
  ["Siblings", "other"],
  ["num_dependents", "other"],
  ["Mohter Name", "other"],
  ["PID.5.1", "other"],
  ["UserID", "other"],
  ["ProjectID", "other"],
  ["VisitID", "other"],
  ["Provider NPI", "other"],
  ["Provider TIN", "other"],
  ["Child Care Provider ID 1", "other"],
  ["child_care_center_id_2", "other"],
  ["Child School ID 1", "other"],
  ["Provider ID Mother", "other"],
  ["Case Manager ID Guardian", "other"],
  ["Mother Provider ID 1", "other"],
  ["Provider ID Number Mother", "other"],
  ["Provider Phone Num Mother", "other"],
  ["Mother County Number", "other"],
  ["#mother_county_number", "other"],
  ["MotherStateNumber", "other"],
  ["County Number Mother", "other"],
  ["Primary Legal Guardian County", "other"],
  ["Sister School ID 2", "other"],
  ["Child 1 Work City", "other"],
  ["Has Passport", "other"],
  ["passport_expiration_date", "other"],
  ["license_type", "other"],
  ["DL_STATE", "other"],
  ["voter_status", "other"],
  ["num", "other"],
  ["phone_num", "phone_number"],
  ["apt_nbr", "unit"],
  ["provider_phone_num", "other"],
  ["Physician Phone Num", "other"],
  ["Employer Phone Nbr", "other"],
  ["dose_num", "other"],
  ["children_num", "other"],
  ["visit_num", "other"],
  ["dependents_num", "other"],
  ["county_num", "other"],
  ["client_state_num", "other"],
  ["client_county_num", "other"],
  ["mbr_state_num", "other"],
  ["mbr_county_num", "other"],
  ["bene_state_num", "other"],
  ["bene_county_num", "other"],
  ["Number of Parents", "other"],
  ["Mother Alive Yes/No", "other"],
  ["In Home No Father", "other"],
  ["current_state", "other"],
  ["res_state", "other"],
  ["name_suffix", "other"],
  ["name_type", "other"],
  ["names", "other"],
  ["hostname", "other"],
  ["username", "other"],
  ["mi", "other"],
  ["lst", "other"],
  ["jobdate", "other"],
  ["classnum", "other"],
  ["psychosocial", "other"],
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

test("a held back name gets an unrecognized name's entry outside direct mode", () => {
  const headers = Object.values(HELD_BACK_HEADERS).flat();
  const unrecognized = inferMetadataForEveryColumn(["notes"], [])[0];
  expect(inferMetadataForEveryColumn(headers, [])).toEqual(
    headers.map((name) => ({ ...unrecognized, name })),
  );
});

describe("a relative's detail or an ID number", () => {
  const HEADERS = [
    ...HELD_BACK_HEADERS.relative_detail,
    ...HELD_BACK_HEADERS.id_number,
  ];

  test("labels no row, and leaves the label to a file's id column", () => {
    const metadata = inferMetadata([...HEADERS, "client_id"], [], {
      mode: "direct",
    });
    expect(
      metadata.filter(({ role }) => role !== "ignored").map(({ name }) => name),
    ).toEqual(["client_id"]);
  });

  test("is undeclared outside direct mode, so it is matched on in no exchange", () => {
    expect(inferMetadata(HEADERS, [])).toEqual([]);
    expect(
      inferMetadataForEveryColumn(HEADERS, []).filter(
        ({ type, role, isPayload }) =>
          type !== "other" || role !== "ignored" || isPayload,
      ),
    ).toEqual([]);
  });
});

const isSent = (name: string) => directEntry(name).isPayload;

describe("a column about a relative", () => {
  const RELATIVES = wordsOf("relative");

  test("is held back wherever the same column about the person is", () => {
    const names = [...HELD, "case_id", "visit_number"];
    const everyName = [
      ...names,
      ...wordsOf("identifying"),
      ...wordsOf("short_name"),
    ];
    expect(everyName.filter((name) => isSent(`client_${name}`))).toEqual([]);
    for (const relative of RELATIVES)
      expect(
        (relative === RELATIVES[0] ? everyName : names)
          .flatMap((name) => [
            `${relative}_${name}`,
            `${relative}'s ${name}`,
            `second ${relative} 7 ${name}`,
          ])
          .concat(HELD.map((name) => `${relative}_${name}_12`))
          .filter(isSent),
        relative,
      ).toEqual([]);
  }, 60_000);

  test("is held back with the word for the relative at the end, and with nothing else", () => {
    for (const relative of RELATIVES)
      expect(
        [
          relative,
          ...HELD.flatMap((name) => [
            `${name}_${relative}`,
            `${name} of ${relative} 7`,
            `${name} (${relative})`,
          ]),
        ].filter(isSent),
        relative,
      ).toEqual([]);
  }, 60_000);

  test("is held back after any two words for the kind of relative", () => {
    const kinds = wordsOf("kind");
    const names = kinds
      .flatMap((kind) => kinds.map((other) => `${kind}_${other}_guardian`))
      .flatMap((relative) => [
        relative,
        `${relative}_phone`,
        `${relative}_id`,
        `phone_${relative}`,
      ]);
    expect(
      names.filter((name) => directEntry(name).role !== "ignored"),
    ).toEqual([]);
  });

  test("is held back with a number ending wherever the relative stands", () => {
    const names = wordsOf("number_ending").flatMap((ending) =>
      HELD.flatMap((name) => [
        `mother_${name}_${ending}_2`,
        `${name}_${ending}_mother`,
        `${name}_${ending}_2_of_mother_2`,
      ]),
    );
    expect(names.filter(isSent)).toEqual([]);
  });

  test("is sent where it is a state, a county or another fact", () => {
    const facts = [
      "state",
      "county",
      "state_num",
      "county_num_2",
      "state_number",
      "county_number",
      "age",
      "relationship",
      "education",
    ];
    const names = RELATIVES.flatMap((relative) =>
      facts.map((fact) => `${relative}_${fact}`),
    );
    expect(names.filter((name) => !isSent(name))).toEqual([]);
  });

  test("is held back under any number from 1 to 20", () => {
    for (const ordinal of ORDINALS)
      expect(
        [
          `Dependent ${ordinal}`,
          `Dependent ${ordinal} Name`,
          `Dependent${ordinal}_Name`,
          `Dependent Name ${ordinal}`,
          `Dependent #${ordinal} Phone`,
          `Phone Dependent ${ordinal}`,
          `Child ${ordinal} Name`,
          `Child${ordinal}_Name`,
          `Child Name ${ordinal}`,
          `Kid ${ordinal} Phone`,
        ].filter(isSent),
      ).toEqual([]);
  });

  test.each([
    "mother_id",
    "#mother_id",
    "Guardian #2 ID",
    "guardian_phone_number",
    "Emergency Contact Number",
    "Emergency Phone Number",
    "Dependent Number",
    "Mother Visit Number",
    "MotherVisitNo",
    "MotherCaseNumber",
    "Parent Medicaid ID",
    "Mother Provider ID",
    "Primary Legal Guardian ID",
  ])("%j labels no row in direct mode", (header) => {
    expect(directEntry(header)).toEqual(heldBackEntry(header));
  });

  test.each(["mother_id", "Primary Legal Guardian ID", "Mother County Number"])(
    "labels the rows outside direct mode, where %j is an identifier name",
    (name) => {
      expect(inferMetadata(["notes", name], [])).toEqual([
        { name, type: "identifier", role: "identifier", isPayload: false },
      ]);
    },
  );

  test.each(["MOTHERVISITNUMBER", "motherprovider_id", "enrolled_mother_id"])(
    "is not read from %j, which labels the rows",
    (name) => {
      expect(directEntry(name).role).toBe("identifier");
    },
  );

  test("is not one whose first letters only spell a relative", () => {
    for (const header of ["sonoma_case_number", "MomentumID_No", "dadeno_id"])
      expect(directEntry(header).role, header).toBe("identifier");
  });
});

// Headers as agencies' systems export them. The first list identifies the
// person, and the second is what an agency means to send.
const EXPORTED_IDENTIFYING_HEADERS =
  "FirstName | SSN | Clients Last Name | Client Middle Name | Client Alias | " +
  "Clients SSN - Last 4 | Clients Cell Phone | Name (First) | " +
  "Date of Birth(893) | PAT_NAME | PAT_FIRST_NAME | PAT_MRN_ID | ADD_LINE_1 | " +
  "PREFERRED_NAME | Patient's Date of Birth | PatientAddress1 | MBR_LAST_NM | " +
  "MBR_BRTH_DT | BENE_BIRTH_DT | BENE_ZIP_CD | BENE_SRNM_NAME | " +
  "BENE_1ST_NAME | Beneficiary Name | CASE_NAME | INDV_FST_NAM | " +
  "INDV_LST_NAM | INDV_DOB_DT | Applicant's Address | HOH Name | " +
  "RES_ADDR_LN1 | RES_ADDR_CITY | MAIL_ADDR_LN1 | householdPhone | " +
  "STU_LNAME | STU_DOB | Nickname | CHILD_NAME | Child's Last Name | " +
  "Child_SSN | Youth DOB | CHLD_LST_NM | CHLD_BRTH_DT | AKA | Alias Name | " +
  "Arrestee DOB | DEF_LNAME | Def DOB | Party Name | Deft Name | " +
  "Juvenile Name | Probationer Name | DECEDENT_SSN | Given Name(s) | " +
  "Contact Name | Tenant SSN | Guest Name | Survivor Name | Emp Last Name | " +
  "EE SSN | Payroll Name | Claimant Name | DOB (mm/dd/yyyy)";
const EXPORTED_PROGRAM_HEADERS =
  "ProjectName | EntryDate | HouseholdType | RelationshipToHoH | " +
  "VeteranStatus | NameDataQuality | DOBDataQuality | SSNDataQuality | " +
  "OrganizationName | ADMIT_DATE | DEPARTMENT_NAME | Facility Name | " +
  "Payer Name | Drug Name | Test Name | birth_weight | PLAN_NAME | " +
  "HOUSEHOLD_SIZE | Case Status | Program Name | Address Verified | " +
  "Client Type | Phone Contact Made | SchoolName | School City | " +
  "Course Name | Student Status | CASE_GOAL | Date of First Contact | " +
  "cell_block | Housing Unit | Court Name | Offense City | current_state | " +
  "county_desc | name_verified | address_type | city_program | " +
  "contact_date | Contact Type | Service Name | first_contact | " +
  "Location Name | Group Name | File Name";

test.each(EXPORTED_IDENTIFYING_HEADERS.split(" | "))(
  "%j, as a system exports it, is not sent",
  (header) => {
    expect(directEntry(header).isPayload).toBe(false);
  },
);

test.each(EXPORTED_PROGRAM_HEADERS.split(" | "))(
  "%j, as a system exports it, is sent",
  (header) => {
    expect(directEntry(header).isPayload).toBe(true);
  },
);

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

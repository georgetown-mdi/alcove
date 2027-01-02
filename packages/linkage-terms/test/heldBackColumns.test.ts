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
  inferredRecordIdentifierStatement,
  RELATIVE_SENT_ORDERS,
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

/** Two names of a form: one with each part's last word, which the tables do
 * not match on, and one with the fewest parts. */
const longestAndShortest = (tokens: string[]) =>
  [tokens, tokens.filter((token) => !token.endsWith("?"))].map((chosen) =>
    chosen.map((token) => wordsOf(token).at(-1)).join("_"),
  );

/** Names of each form about the person of the types `includes` accepts, without
 * the word for the person. */
const namesAboutPerson = (includes: (type: HeldBackType) => boolean) =>
  HELD_BACK_NAME_ROWS.filter(
    ({ type }) => type !== "relative_detail" && includes(type),
  )
    .flatMap(({ orders }) => orders)
    .map((order) =>
      order
        .replace("matched", "identifying")
        .split(" ")
        .filter((token) => !token.startsWith("person")),
    )
    .filter((tokens) => !tokens.includes("held"))
    .flatMap(longestAndShortest);

const HELD = namesAboutPerson(() => true);

const isBirthDate = (name: string) => /brth/.test(name);

/** What is held back of a relative too. */
const RELATIVE_HELD = [
  ...namesAboutPerson((type) => ["former_name", "id_number"].includes(type)),
  ...namesAboutPerson((type) => type === "person_detail").filter(isBirthDate),
  "medicaid_id",
  "ssn",
  "last_4_ssn",
  "dob",
  "date_of_birth",
];

/** What is sent of a relative, by family. */
const RELATIVE_SENT: Record<string, string[]> = {
  name: [
    ...namesAboutPerson((type) =>
      ["full_name", "middle_name", "other_name"].includes(type),
    ),
    ...["first_name", "lname", "surname", "fn", "initials", "contact_name"],
  ],
  phone: [
    ...["phone", "cell", "home_phone", "work_phone", "mobile_phone_number"],
    ...["phone_number", "phone_no", "phone_num", "telephone_nbr"],
  ],
  address: [
    ...namesAboutPerson((type) =>
      /^(?:address_line|(?:mailing|physical)_(?:city|zip))$/.test(type),
    ),
    ...["street_number", "street_name", "apt_no", "city", "zip", "state"],
    ...["work_address", "work_city", "business_zip", "county"],
  ],
  email: ["email", "email_address", "work_email", "email_num"],
  "place of birth": namesAboutPerson((type) => type === "birth_city"),
};
const EVERY_RELATIVE_SENT = Object.values(RELATIVE_SENT).flat();

function wordsOf(token: string): ReadonlyArray<string> {
  const part = token.replace("?", "");
  if (part === "ordinal") return ORDINALS;
  if (part === "held") return HELD;
  if (part === "relative_held") return RELATIVE_HELD;
  // A state or a county has forms of its own.
  if (part === "relative_sent")
    return EVERY_RELATIVE_SENT.filter((name) => !/^(state|county)$/.test(name));
  return HELD_BACK_NAME_PARTS[part];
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
    "Name (Provider)",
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
    "Phone (Mother/Father)",
    "Patient State (Mother)",
    "Client County (Mother)",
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
    "Maiden Name (Mother)",
    "Mother's Name (Maiden)",
    "Mother Maiden Name (First)",
    "Patient Mother's Maiden Name",
    "Mother's Last Name at Birth",
    "Mother's Name Prior to First Marriage",
    "MMN",
    "Mother's Birth Last Name",
    "Mother Birth Surname",
    "Mother Previous Last Name",
    "Mother Married Name",
    "Spouse Former Last Name",
    "Guardian SSID",
    "MotherID",
    "MOM_MRN",
    "Mother (ID)",
    "Mother Case ID 2",
    "Mother CIN",
    "Account ID Guardian",
    "Father's Driver's License",
    "Driver's License Number Father",
    "Driver's License Number of Father",
    "Passport Number Mother",
    "SSID Number Mother",
    "Spouse DOB",
    "SSN (Mother)",
    "Mother Brth Dte",
    "Guardian Client Name",
    "Guardian/Patient Name",
    "Patient/Guardian",
    "Patient/Guardian Name",
    "Patient/Mother Phone 2",
    "Student & Parent Address",
    "Patient/Emergency Phone",
    "Emergency Patient Phone",
    "Patient Phone (Mother)",
    "Maternal Last Name",
    "Paternal Surname",
    "Last Name (Maternal)",
    "Name Former Spouse",
    "Last Name Birth Mother",
    "Full Name Former Spouse",
    "Mother's Full Name at Birth",
    "Mother's Full Maiden Name",
    "Mother Legal Maiden Name",
    "MotherLegalMaidenName",
    "Mother MMN",
    "Mother's Name (Maiden Name)",
    "Mother Last Name (Birth Name)",
    "Mother's Name (MMN)",
    "Spouse Name (Maiden Name)",
    "Mother Full Name (Former)",
    "Mother's Name (n\u00e9e)",
    "Mother Name (SSID)",
    "Mother Name (MRN)",
    "Mother Name (ID)",
    "Guardian Name (ID)",
    "Mother Name (Passport)",
    "Mother Name (SSN)",
    "Mother Name (DOB)",
    "Mother Name (Last 4)",
    "Guardian Name (Patient Name)",
    "Guardian Phone (Patient Phone)",
    "Guardian Phone (Patient)",
    "Guardian Phone (if known)",
    "Last Name 1 (Paternal)",
    "Last Name 2 (Maternal)",
    "Surname 2 (Maternal)",
    "Lastname_Maternal_1",
    "First Surname (Paternal)",
    "1st Last Name (Paternal)",
    "Last Name (Primary, Maternal)",
    "Maternal Name (Last Name)",
    "Legal Maternal Last Name",
    "Maternal/Paternal Last Name",
    "Patient|Guardian Name",
    "Patient;Guardian Name",
    "Student + Parent Phone",
    "Patient\\Guardian Name",
    "Patient/Guardian Name (Primary)",
    "Mother Last 4",
    "Mother Last4",
    "Guardian Last 4",
    "Spouse Last4",
    "Dependent Last 4",
    "Last 4 (Spouse)",
    "Guardian Name Last 4",
    "Mother Legal First Name (Last 4)",
    "Mother Last Four",
    "Mother Last 4 (Home)",
    "Emergency Phone (Last 4)",
    "Maternal Last Name (Home)",
    "Last 4 Digits of Mother",
    "Maternal Last Name (1st)",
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
  ["Guarantor Name", "other"],
  ["guarantor_address", "other"],
  ["guarantor_phone", "other"],
  ["guarantor_phone_number", "other"],
  ["#guarantor_phone_number", "other"],
  ["Guarantor 2 Cell Phone No", "other"],
  ["Caregiver's Phone Number", "other"],
  ["CaregiverPhoneNo", "other"],
  ["guarantor_id", "identifier"],
  ["guarantor_account_number", "identifier"],
  ["caregiver_id_number", "identifier"],
  ["Patient/Caregiver Phone Number", "identifier"],
  ["subscriber_name", "other"],
  ["subscriber_phone", "other"],
  ["subscriber_phone_number", "identifier"],
  ["provider_phone_number", "identifier"],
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

describe("what is held back of a relative, and an ID number", () => {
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

const sentEntry = (name: string) => ({
  name,
  type: "other",
  role: "payload",
  isPayload: true,
});

/** The names of `detail` of a relative, the word for the relative first and
 * last, alone and with a number. */
const namesOfRelative = (relative: string, detail: string) => [
  `${relative}_${detail}`,
  `${relative}'s ${detail}`,
  `${relative}${detail.replaceAll("_", "")}`,
  `second ${relative} 7 ${detail}`,
  `${relative}_${detail}_12`,
  `#${relative} ${detail}`,
  `${detail}_${relative}`,
  `${detail} of ${relative} 7`,
  `${detail} (${relative})`,
];

// The names of each family written as agencies write them.
const SENT_HEADERS: Record<string, string[]> = {
  "the relative alone": [
    "Mother",
    "Next of Kin",
    "Guardian",
    "Legal Guardian",
    "Primary Legal Guardian",
    "Parent/Guardian",
    "Parent(s)",
    "Dependent",
    "Spouse",
    "EMERG_CONTACT_1",
    "Guardian #2",
    "Patient Next of Kin",
  ],
  name: [
    "Parent Name",
    "MOTHERS_NAME",
    "Father's Name",
    "Father Full Legal Name",
    "Mother_First",
    "Father_Last",
    "Guardian_FN",
    "Mother MI",
    "Father AKA",
    "Spouse Preferred First Name",
    "Spouse Last, First",
    "Name of Mother",
    "Name (Parent)",
    "Foster Parent Name",
    "Birth Mother Last Name",
    "Former Spouse Name",
    "Maternal Grandmother Last Name",
    "Dependent 2 Name",
    "Parent Contact Name",
    "emergency_contact_name",
    "Emergency Contact (Name)",
    "Student Mother Name",
    "Patient: Guardian Name",
    "Guardian Name (Primary)",
    "Mother Name (Last Name)",
    "Parent(s) Name",
    "Mother Last Name 4",
  ],
  phone: [
    "guardian_phone",
    "guardian_phone_number",
    "#guardian_phone_number",
    "Guardian #2 Phone #",
    "GuardianPhoneNo",
    "MOTHERPHONENUMBER",
    "guardian_phone_num",
    "Phone (Mother)",
    "Phone (Mother) Home",
    "Phone (Primary Legal Guardian)",
    "dayphone_mother",
    "NOK Phone",
    "Parent/Guardian 2 Phone",
    "Emerg_Phone_1",
    "Emergency Phone Number",
    "Emergency Contact 2 Cell",
    "Patient - Guardian Phone",
    "Patient Guardian Phone",
    "Patient_Guardian_Phone",
    "Mother Phone (Home)",
    "Mother Phone (Work)",
    "Mother Phone (Primary)",
    "Mother Phone (Day)",
    "Guardian Phone (2)",
    "Guardian Phone (Patient's Mother)",
    "Emergency Phone (Home Phone Number)",
  ],
  address: [
    "Guardian Address",
    "Guardian Address Mailing",
    "Guardian Work Address City",
    "Mother Address (Work)",
    "Work City (Mother)",
    "Address of Guardian",
    "Parent Mailing Address 2",
    "Mother Street Number",
    "MotherAddressNumber",
    "motheraddressnumber",
    "Parent Apt No",
    "Parent Zip",
    "State (Mother)",
    "Next of Kin City State Zip",
  ],
  email: [
    "GuardianEmail",
    "Parent1_Email",
    "Secondary Legal Guardian Email",
    "Mother Email Number",
    "Mother Email Num 2",
    "email_num_mother",
  ],
  "place of birth": [
    "Mother's Place of Birth",
    "Father's Birthplace",
    "mother_birth_city",
    "City of Birth (Mother)",
  ],
};

const RELATIVES = HELD_BACK_NAME_PARTS.relative;

describe.each(Object.keys(SENT_HEADERS))("%s, of a relative", (family) => {
  const everyName = () => [
    ...SENT_HEADERS[family],
    ...RELATIVES.flatMap((relative) =>
      family === "the relative alone"
        ? [relative, `${relative} 2`, `second ${relative}`]
        : RELATIVE_SENT[family].flatMap((detail) =>
            namesOfRelative(relative, detail),
          ),
    ),
  ];
  // A maternal or paternal last name can be the person's own.
  const isEitherOnes = (name: string) =>
    /[mp]aternal/.test(name) && /lname|surname|srnm|lst|last/.test(name);

  test("is sent", () => {
    for (const name of SENT_HEADERS[family])
      expect(directEntry(name), name).toEqual(sentEntry(name));
    expect(
      everyName().filter((name) => !isSent(name) && !isEitherOnes(name)),
    ).toEqual([]);
  }, 60_000);

  test("labels no row, alone or before a file's own id column", () => {
    expect(
      everyName().filter((name) => directEntry(name).role === "identifier"),
    ).toEqual([]);
    const header = SENT_HEADERS[family];
    const alone = inferMetadata(header, [], { mode: "direct" });
    expect(inferredRecordIdentifierStatement(alone)).toContain("none found");
    const beside = inferMetadata([...header, "case_number"], [], {
      mode: "direct",
    });
    expect(
      beside
        .filter(({ role }) => role === "identifier")
        .map(({ name }) => name),
    ).toEqual(["case_number"]);
  }, 60_000);
});

describe("a column about a relative", () => {
  test("is sent under every phone, email, name and address word the tables match on", () => {
    const names = HELD_BACK_NAME_PARTS.relative_matched.flatMap((detail) =>
      ["mother", "next_of_kin", "emergency_contact"].flatMap((relative) => [
        `${relative}_${detail}`,
        `${detail}_${relative}`,
      ]),
    );
    expect(names.length).toBeGreaterThan(0);
    expect(names.map(directEntry)).toEqual(names.map(sentEntry));
  });

  test("is sent in every form sent of a relative, or can be read as held back", () => {
    for (const order of RELATIVE_SENT_ORDERS) {
      const names = combinationsOf(order.split(" "), () => true);
      expect(names.length, order).toBeGreaterThan(0);
      const sent = names.filter((name) => heldBackType(name) === undefined);
      expect(
        sent.filter((name) => directEntry(name).role !== "payload"),
        order,
      ).toEqual([]);
      // The first and last words for the kind are `primary` and `ex`, which are
      // in no name held back.
      const isEitherOnes = (name: string) =>
        /[mp]aternal_(?:last|lname|surname)|(?:last_name|lname|surname)_[mp]aternal/.test(
          name,
        );
      expect(
        names.filter(
          (name) => heldBackType(name) !== undefined && !isEitherOnes(name),
        ),
        order,
      ).toEqual([]);
    }
  }, 60_000);

  test("is held back where it is an ID number, a former name, an SSN or a birth date", () => {
    const names = [...RELATIVE_HELD, "case_id", "mrn", "visit_number"];
    for (const relative of RELATIVES)
      expect(
        [
          ...names.flatMap((name) => [
            `${relative}_${name}`,
            `${relative}'s ${name}`,
            `second ${relative} 7 ${name}`,
          ]),
          ...RELATIVE_HELD.flatMap((name) => namesOfRelative(relative, name)),
        ].filter((name) => directEntry(name).role !== "ignored"),
        relative,
      ).toEqual([]);
  }, 60_000);

  test("is held back where it is an SSN, birth date or common ID the tables match on", () => {
    const sent = new Set(HELD_BACK_NAME_PARTS.relative_matched);
    const names = HELD_BACK_NAME_PARTS.identifying
      .filter((name) => !sent.has(name))
      .flatMap((name) => [`mother_${name}`, `${name}_mother`]);
    expect(names).toContain("mother_ssn");
    expect(names).toContain("mother_medicaid_id");
    expect(names.filter(isSent)).toEqual([]);
  });

  test("is held back with a word for the person beside it", () => {
    const people = HELD_BACK_NAME_PARTS.person.filter(
      (word) => word !== "contact",
    );
    const names = people.flatMap((person) =>
      ["name", "phone", "home_address", "email"].flatMap((detail) => [
        `mother_${person}_${detail}`,
        `${person}_${detail}_mother`,
        `${person}/mother ${detail}`,
        `${person}'s/mother's ${detail} 2`,
        `${person} & legal guardian ${detail}`,
      ]),
    );
    expect(names.filter(isSent)).toEqual([]);
  });

  test("is held back or sent by what a part in brackets at the end says", () => {
    const details = ["name", "full name", "phone", "address", "email"];
    const inBrackets = (words: ReadonlyArray<string>) =>
      details.flatMap((detail) => [
        ...words.map((word) => `guardian ${detail} (${word})`),
        ...words.map((word) => `${detail} (guardian) (${word})`),
      ]);
    const people = HELD_BACK_NAME_PARTS.person.filter(
      (word) => word !== "contact",
    );
    const held = [
      ...[...RELATIVE_HELD, "maiden", "mmn", "case_id", "mrn", "visit_number"],
      ...people.flatMap((person) => [person, `${person} name`]),
    ];
    expect(
      inBrackets(held).filter((name) => directEntry(name).role !== "ignored"),
    ).toEqual([]);
    const sent = [
      ...HELD_BACK_NAME_PARTS.which,
      ...["home/cell", "primary contact", "2", "#2", "s", "mother", "phone no"],
    ];
    expect(inBrackets(sent).filter((name) => !isSent(name))).toEqual([]);
  });

  test("is held back where a mark that joins two people is before it, and sent after any other", () => {
    const namesJoinedBy = (mark: string) =>
      ["patient", "student's", "child 1"].flatMap((person) =>
        ["guardian name", "legal guardian phone", "emergency phone"].flatMap(
          (detail) => [
            `${person}${mark}${detail}`,
            `${person} ${mark} ${detail} (home)`,
          ],
        ),
      );
    for (const mark of ["/", "&", ",", "|", ";", "+", "\\"])
      expect(namesJoinedBy(mark).filter(isSent), mark).toEqual([]);
    for (const mark of [":", " - ", " ", "_"])
      expect(
        namesJoinedBy(mark).filter((name) => !isSent(name)),
        mark,
      ).toEqual([]);
  });

  test("is held back or sent alike after any two words for the kind of relative", () => {
    const kinds = wordsOf("kind");
    const names = kinds
      .flatMap((kind) => kinds.map((other) => `${kind}_${other}_guardian`))
      .flatMap((relative) => [`${relative}_id`, `passport_${relative}`]);
    expect(
      names.filter((name) => directEntry(name).role !== "ignored"),
    ).toEqual([]);
    const sent = kinds.flatMap((kind) =>
      kinds.flatMap((other) => [
        `${kind}_${other}_guardian`,
        `${kind}_${other}_guardian_phone_number`,
        `phone_${kind}_${other}_guardian`,
      ]),
    );
    expect(sent.filter((name) => !isSent(name))).toEqual([]);
  });

  test("is held back with a number ending wherever the relative stands", () => {
    const names = wordsOf("number_ending").flatMap((ending) =>
      RELATIVE_HELD.flatMap((name) => [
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

  test("is sent, and a child's held back, under any number from 1 to 20", () => {
    for (const ordinal of ORDINALS) {
      const dependents = [
        `Dependent ${ordinal}`,
        `Dependent ${ordinal} Name`,
        `Dependent${ordinal}_Name`,
        `Dependent Name ${ordinal}`,
        `Dependent #${ordinal} Phone`,
        `Phone Dependent ${ordinal}`,
      ];
      expect(dependents.map(directEntry)).toEqual(dependents.map(sentEntry));
      expect(
        [
          `Dependent ${ordinal} Passport`,
          `Child ${ordinal} Name`,
          `Child${ordinal}_Name`,
          `Child Name ${ordinal}`,
          `Kid ${ordinal} Phone`,
        ].filter(isSent),
      ).toEqual([]);
    }
  });

  test.each([
    "mother_id",
    "#mother_id",
    "Guardian #2 ID",
    "Emergency Contact Number",
    "Guardian Fax Number",
    "Parent Contact Number",
    "Dependent Number",
    "Dependent Num",
    "Mother Visit Number",
    "MotherVisitNo",
    "MotherCaseNumber",
    "Parent Medicaid ID",
    "Mother Provider ID",
    "Primary Legal Guardian ID",
  ])("%j is held back and labels no row in direct mode", (header) => {
    expect(directEntry(header)).toEqual(heldBackEntry(header));
  });

  test.each([
    "mother_id",
    "Primary Legal Guardian ID",
    "Mother County Number",
    "guardian_phone_number",
  ])(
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

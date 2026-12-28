import { describe, expect, test } from "vitest";

import {
  disclosedColumnNames,
  inferMetadata,
  inferMetadataForEveryColumn,
  linkageDateOfBirthColumn,
  PERSON_WORDS,
} from "../src/metadata.ts";

import type { SemanticType } from "../src/semanticType.ts";

// Headers as exports write them, and the type each infers; `other` is a header
// left unrecognized on purpose.
const HEADERS: Record<SemanticType, string[]> = {
  ssn: [
    "Soc Nbr",
    "SOC_NO",
    "Soc. Sec. No.",
    "S.S.N.",
    "S.S. #",
    "Full SSN",
    "SSN9",
    "SSAN",
    "Patient SSN",
    "Student Social Security Number",
  ],
  ssn4: [
    "SSN4",
    "ssn_last4",
    "SSN Last 4",
    "Last 4 SSN",
    "Last4SSN",
    "Last Four of SSN",
    "SSN_4",
  ],
  first_name: [
    "First",
    "First Nm",
    "FIRST_NM",
    "FNM",
    "F Name",
    "Given Name",
    "GivenName",
    "Forename",
    "Name First",
    "Name - First",
    "Legal First Name",
    "1st Name",
    "Patient First Name",
    "PatientFirstName",
    "Student First",
    "Pt_FName",
  ],
  last_name: [
    "Last",
    "Last Nm",
    "LAST_NM",
    "LNM",
    "L Name",
    "Surname",
    "SURNAME",
    "Family Name",
    "Name Last",
    "Legal Last Name",
    "Client Last Name",
    "DefendantLastName",
    "Student Surname",
    "Inmate Last",
  ],
  date_of_birth: [
    "Birth Date",
    "Birthdate",
    "BirthDate",
    "BIRTH_DT",
    "Brth Dt",
    "Birthday",
    "Bday",
    "D.O.B.",
    "DOB Date",
    "Dt of Birth",
    "Date Birth",
    "DOB_YYYYMMDD",
    "Member DOB",
    "Student Birth Date",
    "Patient Date of Birth",
  ],
  phone_number: [
    "Ph No",
    "Ph. #",
    "Phone 1",
    "Phone2",
    "Night Phone",
    "Preferred Phone",
    "Patient Phone",
    "Client Phone Number",
  ],
  email_address: [
    "E-mail",
    "E-Mail Address",
    "Email Addr",
    "Email 1",
    "Home Email",
    "Work Email",
    "PrimaryEmail",
    "Student Email",
  ],
  street_number: [
    "Street Address Number",
    "HSE_NO",
    "HseNbr",
    "Addr Number",
    "House #",
  ],
  street_name: ["Street Nm", "STREET_NM", "Strt Name"],
  unit: ["Suite", "Suite #", "Ste", "Apt/Unit", "Apt Unit", "Apt/Suite"],
  city: ["City Nm", "Home City", "City of Residence", "Patient City"],
  zip_code: [
    "Postal Code",
    "PostCode",
    "ZIP_CD",
    "Zip/Postal Code",
    "Home Zip Code",
    "ZIP9",
    "Student Zip",
  ],
  state: [
    "State Cd",
    "State Abbr",
    "State/Province",
    "Home State",
    "Patient State",
  ],
  county: [
    "Cnty",
    "CNTY_NM",
    "County of Residence",
    "Home County",
    "Client County",
  ],
  common_id: ["CIN", "Medicaid ID"],
  identifier: [
    "ID",
    "Student ID",
    "Medicaid Number",
    "Contact Number",
    "Patient Number",
  ],
  other: [
    // Another name of the person's, or another person's name.
    "Maiden Name",
    "Former Last Name",
    "Previous Last Name",
    "Prior Surname",
    "Birth Last Name",
    "Last Name at Birth",
    "Other Last Name",
    "Alias",
    "Alias Last Name",
    "AKA",
    "Preferred Name",
    "Preferred First Name",
    "Nickname",
    "Parent Last Name",
    "Mother's Maiden Name",
    "Mother First Name",
    "Father Surname",
    "Guardian Last Name",
    "Guardian Phone",
    "Child First Name",
    "Spouse DOB",
    "Provider Last Name",
    "Subscriber DOB",
    "Emergency Contact Phone",
    // A whole name or address, and a middle name.
    "Name",
    "Full Name",
    "Patient Name",
    "Student Name",
    "Middle Name",
    "Middle Initial",
    "Address",
    "Street",
    // Part of a value.
    "Birth Day",
    "Birth Month",
    "Birth Year",
    "YOB",
    "Birth Datetime",
    "Last 4",
    "Zip4",
    // Words and abbreviations with other common meanings.
    "Number",
    "Date",
    "Birth",
    "Given",
    "Family",
    "FN",
    "LN",
    "SOC",
    "SS",
    "ST",
    "ST_NAME",
    "Ph",
    "Mail",
    "Medicaid",
    "County Code",
    "Last Visit",
    "First Visit",
    "Last Updated",
    // Where the person may not live.
    "Mailing City",
    "Mailing Zip",
    "Work Zip",
    "Birth State",
    "Birth City",
  ],
};

const HEADER_TYPES = Object.entries(HEADERS).flatMap(([type, headers]) =>
  headers.map((header): [string, SemanticType] => [
    header,
    type as SemanticType,
  ]),
);

test.each(HEADER_TYPES)("%j infers %s", (header, type) => {
  const typeIn = (mode: "declaredOnly" | "direct") =>
    inferMetadataForEveryColumn([header], [], { mode })[0].type;
  expect(typeIn("declaredOnly")).toBe(type);
  expect(typeIn("direct")).toBe(type);
  expect(
    disclosedColumnNames(inferMetadata([header], [], { mode: "direct" })),
  ).toEqual(type === "other" ? [header] : []);
});

test("every word for the person comes before a first name, a last name, and a date of birth", () => {
  for (const word of PERSON_WORDS)
    expect(
      inferMetadata(
        [`${word} first name`, `${word}LastName`, `${word}_dob`],
        [],
      ).map(({ type }) => type),
      word,
    ).toEqual(["first_name", "last_name", "date_of_birth"]);
});

describe("a short name column", () => {
  const PAIRS: Array<[short: string, fuller: string, type: SemanticType]> = [
    ["First", "First Name", "first_name"],
    ["First Nm", "Given Name", "first_name"],
    ["Patient First", "fname", "first_name"],
    ["Last", "Surname", "last_name"],
    ["LAST_NM", "last_name", "last_name"],
    ["Last", "Patient Last Name", "last_name"],
    ["Birthday", "Date of Birth", "date_of_birth"],
    ["BDay", "birth_date", "date_of_birth"],
    ["B Day", "Patient DOB", "date_of_birth"],
  ];

  test.each(PAIRS)(
    "%j gives way to %j on either side of it",
    (short, fuller, type) => {
      for (const header of [
        [short, fuller],
        [fuller, short],
      ]) {
        const direct = inferMetadata(header, [], { mode: "direct" });
        expect(direct.map(({ name }) => name)).toEqual(header);
        expect(direct).toContainEqual({
          name: fuller,
          type,
          role: "linkage",
          isPayload: false,
        });
        expect(direct).toContainEqual({
          name: short,
          type,
          role: "ignored",
          isPayload: false,
        });
        expect(inferMetadata(header, []).map(({ name }) => name)).toEqual([
          fuller,
        ]);
      }
    },
  );

  test.each([
    [["BirthMonth", "BirthDay", "BirthYear", "DOB"]],
    [["DOB", "BirthMonth", "BirthDay", "BirthYear"]],
  ])("holds BirthDay back beside DOB in %j", (header) => {
    const direct = inferMetadata(header, [], { mode: "direct" });
    expect(linkageDateOfBirthColumn(direct)?.name).toBe("DOB");
    expect(direct).toContainEqual({
      name: "BirthDay",
      type: "date_of_birth",
      role: "ignored",
      isPayload: false,
    });
    expect(inferMetadata(header, []).map(({ name }) => name)).toEqual(["DOB"]);
  });

  test.each(["Birthday", "BDay", "b_day"])(
    "%j alone is the date of birth",
    (name) => {
      expect(linkageDateOfBirthColumn(inferMetadata([name], []))?.name).toBe(
        name,
      );
    },
  );

  test("is matched on beside a fuller name of another type only", () => {
    expect(
      inferMetadata(["First", "Last Name"], []).map(({ name, role }) => [
        name,
        role,
      ]),
    ).toEqual([
      ["First", "linkage"],
      ["Last Name", "linkage"],
    ]);
  });

  test("keeps header order between two short names", () => {
    expect(
      inferMetadata(["First Nm", "First"], []).map(({ name, role }) => [
        name,
        role,
      ]),
    ).toEqual([
      ["First Nm", "linkage"],
      ["First", "linkage"],
    ]);
  });
});

import { describe, expect, test } from "vitest";

import {
  SAMPLE_INVITER_CSV,
  SAMPLE_PARTNER_CSV,
  SAMPLE_SHARED_RECORD_IDS,
} from "../src/sampleData.ts";

const INVITER_COLUMNS = [
  "record_id",
  "first_name",
  "last_name",
  "dob",
  "ssn",
  "sex",
  "zip",
  "income_flag",
];

const PARTNER_COLUMNS = [
  "record_id",
  "first_name",
  "last_name",
  "dob",
  "ssn",
  "sex",
  "phone",
  "email",
  "street_address_number",
  "street_name",
  "zip",
  "renewal_date",
];

// Neither file quotes a cell, so a comma always ends one.
function parsed(csvText: string) {
  const [header, ...rows] = csvText
    .trim()
    .split("\n")
    .map((line) => line.split(","));
  return { columns: header, rows };
}

const inviter = parsed(SAMPLE_INVITER_CSV);
const partner = parsed(SAMPLE_PARTNER_CSV);

describe("sample data", () => {
  test("each file holds its agency's columns and row count", () => {
    expect(inviter.columns).toEqual(INVITER_COLUMNS);
    expect(partner.columns).toEqual(PARTNER_COLUMNS);
    expect(inviter.rows).toHaveLength(100);
    expect(partner.rows).toHaveLength(200);
    for (const { columns, rows } of [inviter, partner])
      for (const row of rows) expect(row).toHaveLength(columns.length);
  });

  test("exactly 50 people are in both files, each once per file", () => {
    const inviterIds = SAMPLE_SHARED_RECORD_IDS.map(([id]) => id);
    const partnerIds = SAMPLE_SHARED_RECORD_IDS.map(([, id]) => id);

    expect(SAMPLE_SHARED_RECORD_IDS).toHaveLength(50);
    expect(new Set(inviterIds).size).toBe(50);
    expect(new Set(partnerIds).size).toBe(50);
    const idsIn = (rows: Array<Array<string>>) =>
      rows.map(([recordId]) => recordId);
    expect(idsIn(inviter.rows)).toEqual(expect.arrayContaining(inviterIds));
    expect(idsIn(partner.rows)).toEqual(expect.arrayContaining(partnerIds));
  });

  test("every partner cell is filled apart from the SSN", () => {
    const ssn = partner.columns.indexOf("ssn");
    for (const row of partner.rows)
      row.forEach((cell, index) => {
        if (index !== ssn) expect(cell).not.toBe("");
      });
  });
});

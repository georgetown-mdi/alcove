export const SEMANTIC_TYPES = [
  "ssn",
  "ssn4",
  "common_id",
  "first_name",
  "last_name",
  "date_of_birth",
  "identifier",
  "phone_number",
  "email_address",
  "street_number",
  "street_name",
  "unit",
  "city",
  "zip_code",
  "state",
  "county",
  "other",
] as const;

export type SemanticType = (typeof SEMANTIC_TYPES)[number];

/**
 * The types of column a quick exchange recognizes only to hold back: names,
 * places, ID numbers and a relative's details, which identify a person and
 * which Alcove does not match on. None is a
 * {@link SemanticType}, so no linkage field or `metadata` block can name one,
 * and inference gives such a column `type: other`. A type added here needs a
 * row in the table of column names (`metadata.ts`).
 */
export const HELD_BACK_TYPES = [
  "full_name",
  "middle_name",
  "former_name",
  "other_name",
  "address_line",
  "mailing_city",
  "mailing_zip",
  "physical_city",
  "physical_zip",
  "birth_city",
  "person_detail",
  "mothers_maiden_name",
  "relative_detail",
  "id_number",
] as const;

export type HeldBackType = (typeof HELD_BACK_TYPES)[number];

export const SEMANTIC_TYPES = [
  "ssn",
  "ssn4",
  "first_name",
  "last_name",
  "date_of_birth",
  "identifier",
  "other_id",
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

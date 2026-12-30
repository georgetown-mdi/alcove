import { expect, test } from "vitest";

import { parseLinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

import { computeTermsHash } from "../src/exchangeRecord.ts";

function dateTerms(identity: string, params: Record<string, unknown>) {
  return {
    version: "1.0.0",
    identity,
    date: "2025-01-01",
    algorithm: "psi",
    output: { expects_output: true, share_with_partner: false },
    deduplicate: false,
    linkage_fields: [{ name: "dob", type: "date_of_birth" }],
    linkage_keys: [
      {
        name: "DOB",
        elements: [
          { field: "dob", transform: [{ function: "parse_date", params }] },
        ],
      },
    ],
  };
}

const dateParams = { input_format: "MM/DD/YYYY", output_format: "YYYYMMDD" };

// --- Hashes of collision-free documents --------------------------------------
// Pinned agreed-terms hashes of documents holding no collision: refusing
// collisions changes no hash of a document the fold lets through.

test("a collision-free document hashes as before", async () => {
  const hash = await computeTermsHash(
    parseLinkageTerms(dateTerms("Party A", dateParams)),
    parseLinkageTerms(dateTerms("Party B", dateParams)),
  );
  expect(hash).toBe("NcHzO93wdTZIkPG0wGfI8cW1LK5Aliwu0sr4t8iV8zc");
});

test("a collision-free document with an unfolded provider_options subtree hashes as before", async () => {
  const params = { ...dateParams, provider_options: { input_format: "x" } };
  const terms = parseLinkageTerms(dateTerms("Party A", params));
  expect(terms.linkageKeys[0].elements[0].transform?.[0].params).toEqual({
    inputFormat: "MM/DD/YYYY",
    outputFormat: "YYYYMMDD",
    providerOptions: { input_format: "x" },
  });
  const hash = await computeTermsHash(
    terms,
    parseLinkageTerms(dateTerms("Party B", params)),
  );
  expect(hash).toBe("oCQbItmGibKyCN4e5gP0lagJC9qAGeudhamaDaRWBAQ");
});

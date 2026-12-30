// Minimal linkage terms.

import type { Output } from "../linkageTermsSchema.ts";

/** Both parties expect the output and share it. */
export const bothOutput: Output = {
  expectsOutput: true,
  shareWithPartner: true,
};

/** Cascade PSI terms linking on one first-name key, with no identity or output. */
export const firstNameTerms = {
  version: "1.0.0",
  date: "2026-01-01",
  algorithm: "psi" as const,
  linkageStrategy: "cascade" as const,
  deduplicate: false,
  linkageFields: [{ name: "firstName", type: "first_name" as const }],
  linkageKeys: [{ name: "firstName", elements: [{ field: "firstName" }] }],
};

/**
 * PSI terms linking on one SSN key, stating no linkage strategy; a test that
 * needs one spreads it in.
 */
export const minimalSsnTerms = {
  version: "1.0.0",
  identity: "Test Party",
  date: "2025-01-01",
  algorithm: "psi" as const,
  output: { expectsOutput: true, shareWithPartner: false },
  deduplicate: false,
  linkageFields: [{ name: "ssn", type: "ssn" as const }],
  linkageKeys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
};

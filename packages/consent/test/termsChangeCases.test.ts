import { expect, test } from "vitest";

import {
  disclosedColumnNames,
  payloadSendStatedFromMetadata,
} from "@alcove/linkage-terms/metadata";
import { LinkageTermsSchema } from "@alcove/linkage-terms/linkageTermsSchema";
import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";

import { TERMS_CHANGE_CASES } from "../src/testing/termsChangeCases.ts";
import {
  columnSending,
  termsChangeSummary,
} from "../src/termsChangeSummary.ts";

import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

test.each(TERMS_CHANGE_CASES)(
  "the shared summary says the case's sentences: $change",
  ({ configured, partnerTerms, sentences }) => {
    const before = LinkageTermsSchema.parse(configured.linkageTerms);
    const after = deriveAcceptedLinkageTerms(
      LinkageTermsSchema.parse(partnerTerms),
      "Agency B",
    );
    const sent = (terms: LinkageTerms) =>
      payloadSendStatedFromMetadata(terms)
        ? disclosedColumnNames(configured.metadata ?? [])
        : [];
    const { differs: _differs, ...parts } = termsChangeSummary({
      before,
      after,
      partnerDeduplicate: {
        before: configured.expectedPartnerDeduplicate,
        after: partnerTerms.deduplicate,
      },
      sending: columnSending(sent(before), sent(after)),
      partnerChoice: "names",
    });
    expect(
      Object.fromEntries(
        Object.entries(parts).filter(([, lines]) => lines.length > 0),
      ),
    ).toEqual(sentences);
  },
);

test("the cases reach every part of the summary", () => {
  expect(
    new Set(
      TERMS_CHANGE_CASES.flatMap(({ sentences }) => Object.keys(sentences)),
    ),
  ).toEqual(
    new Set([
      "added",
      "removed",
      "changed",
      "sent",
      "received",
      "results",
      "other",
    ]),
  );
});

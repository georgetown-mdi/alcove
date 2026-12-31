import { describe, expect, test } from "vitest";

import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { inferMetadata } from "@alcove/linkage-terms/metadata";

import {
  managedTermsChangeSummary,
  termsChangeRows,
} from "@recurring/managedTermsSummaryRows";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";

import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";

const BASE: LinkageTerms = getDefaultLinkageTerms(
  "Agency B",
  inferMetadata(["first_name", "last_name", "dob", "ssn"], []),
);

const documentWith = (
  linkageTerms: LinkageTerms,
  metadata?: Metadata,
  expectedPartnerDeduplicate?: boolean,
) => ({
  ...composeManagedExchangeFile({
    connection: { channel: "webrtc", host: "signaling.example.org" },
    linkageTerms,
  }),
  ...(metadata !== undefined && { metadata }),
  ...(expectedPartnerDeduplicate !== undefined && {
    expectedPartnerDeduplicate,
  }),
});

const write = { scope: "apply", partnerTerms: BASE } as const;

test("the parts that stay the same say so", () => {
  const summary = managedTermsChangeSummary({
    before: documentWith(BASE),
    exchangeFile: documentWith({
      ...BASE,
      linkageFields: [
        ...BASE.linkageFields,
        { name: "phone", type: "phone_number" },
      ],
      linkageKeys: [
        ...BASE.linkageKeys,
        { name: "phone alone", elements: [{ field: "phone" }] },
      ],
    }),
    write,
  });
  expect(summary.added).toHaveLength(2);
  expect(termsChangeRows(summary)).toEqual([
    { label: "Added", values: summary.added },
    { label: "What you send", muted: "No change" },
    { label: "What you receive", muted: "No change" },
    { label: "Who gets the results", muted: "No change" },
  ]);
});

describe("what the two documents state besides their terms", () => {
  const metadata: Metadata = [
    { name: "visits", type: "other", role: "payload", isPayload: true },
    { name: "county", type: "other", role: "ignored", isPayload: false },
  ];
  const asking = (shareWithPartner: boolean, ...send: Array<string>) => ({
    ...BASE,
    output: { expectsOutput: true, shareWithPartner },
    payload: { send: send.map((name) => ({ name })) },
  });

  test("the columns a run starts, stops, and goes on sending are read from them", () => {
    const sent = (
      before: LinkageTerms,
      after: LinkageTerms,
      columns?: Metadata,
    ) =>
      managedTermsChangeSummary({
        before: documentWith(before, columns),
        exchangeFile: documentWith(after, columns),
        write,
      }).sent;
    const [withheld, given] = [asking(false, "visits"), asking(true, "visits")];
    expect(sent(withheld, given, metadata)).toEqual([
      "With these terms, your partner also receives these columns from you: " +
        '"visits".',
    ]);
    expect(sent(given, withheld, metadata)).toEqual([
      "With these terms, your partner no longer receives these columns from " +
        'you, which the new terms ask for: "visits".',
    ]);
    expect(
      sent(asking(true), asking(true, "visits", "county"), metadata),
    ).toEqual([
      'The new terms ask you for these columns: "visits". You already send ' +
        "them.",
      'The new terms ask you for these columns: "county". Accepting does not ' +
        "start sending them.",
    ]);
    expect(sent(withheld, given)).toEqual([]);
  });

  test("the partner's duplicate setting is taken from each side's own", () => {
    const { differs, other } = managedTermsChangeSummary({
      before: documentWith(BASE, undefined, false),
      exchangeFile: documentWith(BASE, undefined, true),
      write,
    });
    expect(differs).toBe(true);
    expect(other).toEqual([
      "Your partner's duplicate setting changes. Before: no more than one of " +
        "your partner's records matches one of yours. After: several of your " +
        "partner's records can match one of yours.",
    ]);
  });
});

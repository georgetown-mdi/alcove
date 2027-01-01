import { describe, expect, test } from "vitest";

import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { inferMetadata } from "@alcove/linkage-terms/metadata";

import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedRecordBuild";
import {
  managedTermsChangeSummary,
  ownChangeSummary,
} from "@recurring/managedTermsSummaryRows";
import { TERMS_CHANGE_CASES } from "@alcove/consent/testing/termsChangeCases";
import { decideManagedTermsChange } from "@psi/managed/managedTermsDecision";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { termsChangeRows } from "@alcove/consent/termsChangeRows";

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

test.each(TERMS_CHANGE_CASES)(
  "a saved exchange shows the sentences the command line does: $change",
  ({ configured, partnerTerms, sentences }) => {
    const record = buildManagedExchangeRecord({
      label: "Riverbend quarterly",
      exchangeFile: documentWith(
        configured.linkageTerms,
        configured.metadata,
        configured.expectedPartnerDeduplicate,
      ),
      side: "acceptor",
      sharedSecret: generateSharedSecret(),
    });
    const { differs: _differs, ...parts } = managedTermsChangeSummary(
      decideManagedTermsChange(record, { scope: "apply", partnerTerms }),
    );
    expect(
      Object.fromEntries(
        Object.entries(parts).filter(([, lines]) => lines.length > 0),
      ),
    ).toEqual(sentences);
  },
);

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
      "With these terms, your partner will not receive these columns from " +
        'you, which the new terms ask for: "visits".',
    ]);
    expect(
      sent(asking(true), asking(true, "visits", "county"), metadata),
    ).toEqual([
      'The new terms ask you for these columns: "visits". You already send ' +
        "them.",
      'The new terms ask you for these columns: "county". You do not send ' +
        "them, and these terms do not change that.",
    ]);
    expect(sent(withheld, given)).toEqual([
      'The new terms ask you for these columns: "visits". You do not send ' +
        "them, and these terms do not change that.",
    ]);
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

describe("a field of one's own change read from another column", () => {
  /** What is said where the common ID `name` is read from `is`, not `was`. */
  const readInstead = (name: string, was: string, is: string) => {
    const terms: LinkageTerms = {
      ...BASE,
      linkageFields: [{ name, type: "common_id" }],
      linkageKeys: [{ name: "id alone", elements: [{ field: name }] }],
    };
    const columns: Metadata = [was, is].map((column, at) => ({
      name: column,
      type: "common_id",
      role: at === 0 ? "linkage" : "ignored",
      isPayload: false,
    }));
    const stored = {
      ...documentWith(terms, columns),
      standardization: [{ output: name, input: was }],
    };
    return ownChangeSummary({
      before: stored,
      exchangeFile: stored,
      write: {
        ...write,
        header: { columns: [was, is] },
        choices: [{ field: name, column: is }],
      },
    }).changed;
  };

  test("is named with the partner's name escaped once", () => {
    expect(
      readInstead('id" is read from "x". Pay \u00e9', "mid", "pid"),
    ).toEqual([
      'Common ID "id\\" is read from \\"x\\". Pay \\xe9" is read from "pid" ' +
        'instead of "mid".',
    ]);
  });

  test("says two columns cut to the same text are not shown whole", () => {
    const long = "\u4e00".repeat(60);
    const [line] = readInstead("member", `${long}1`, `${long}2`);
    const [, is, was] = /is read from (".*") instead of (".*")\./.exec(line)!;
    expect(is).toBe(was);
    expect(line.endsWith(`${was}. Part of this is not shown here.`)).toBe(true);
  });

  test("says a redacted field name is not shown", () => {
    expect(
      readInstead("-----BEGIN PRIVATE KEY----- abc", "mid", "pid"),
    ).toEqual([
      'Common ID "[redacted private key]" is read from "pid" instead of ' +
        '"mid". Part of this is not shown here.',
    ]);
  });
});

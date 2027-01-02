import { describe, expect, test } from "vitest";

import { UNNAMED_PARTY_LABEL } from "@alcove/consent/partyIdentityDisplay";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import {
  ACCEPTOR_CLEANING_OPTIONAL,
  ACCEPTOR_NAME_CONTROL_CHAR_PROBLEM,
  ACCEPTOR_NAME_PRIVATE_KEY_PROBLEM,
  ACCEPTOR_NAME_TEXT_DIRECTION_PROBLEM,
  ACCEPTOR_SEND_FORWARD_REFERENCE,
  ACCEPT_FOLDERS_MISMATCH_TITLE,
  acceptFoldersMismatch,
  acceptUnsupported,
  acceptorConsentName,
  acceptorConsentReady,
  acceptorDoneLedgerRows,
  acceptorDoneLedgerTag,
  acceptorHowItRunsLabel,
  acceptorLedgerRows,
  acceptorLedgerTag,
  acceptorLegalAgreementDisplay,
  acceptorNameProblem,
  acceptorPartnerResult,
  acceptorRailFacts,
  acceptorRunsAsServerJob,
  acceptorSpine,
  acceptorTransportNote,
  invitingPartyName,
} from "@exchange/acceptorModel";
import { PARTNER_INVITATION_EXPIRES_INFO } from "@exchange/ledgerHeadingInfo";
import { isolatedColumnName } from "@components/ColumnName";
import { transportLedgerLabel } from "@psi/transportChooser";

import { quotedKeyNames } from "../../utils/quotedKeyNames";

import type {
  FileDropEndpoint,
  InvitationToken,
  SFTPEndpoint,
  WebRTCEndpoint,
} from "@alcove/exchange-file/invitation";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";

/** The "How it runs" label the ledger tests pass through; the acceptor screen
 * computes it from the endpoint and consults the ledger with it. */
const HOW_IT_RUNS = "Browser";

// A self-contained set of linkage terms with two keys, a payload, and a legal
// agreement, so a single ledger render exercises every row. The identity has
// injection characters JSX escaping does not neutralize, built from escapes
// so the source has no raw control bytes: an ESC that drives ANSI and a
// right-to-left override.
const ESC = "\u001b";
const RLO = "\u202e";
const EVIL_IDENTITY = `Dana${ESC}[31m${RLO}Okafor`;

const baseTerms: LinkageTerms = {
  version: "1.0.0",
  identity: EVIL_IDENTITY,
  date: "2026-01-15",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: true },
  deduplicate: false,
  linkageFields: [
    { name: "ssn", type: "ssn" },
    { name: "last_name", type: "last_name" },
    { name: "dob", type: "date_of_birth" },
    { name: "zip", type: "zip_code" },
  ],
  linkageKeys: [
    {
      name: "SSN + DOB + last name",
      elements: [{ field: "ssn" }, { field: "dob" }, { field: "last_name" }],
    },
    {
      name: "last name + DOB + ZIP",
      elements: [{ field: "last_name" }, { field: "dob" }, { field: "zip" }],
    },
  ],
  payload: {
    send: [{ name: "enrollment_date" }, { name: "program_code" }],
    receive: [],
  },
  legalAgreement: {
    reference: "MOU-2025-0042",
    purpose: "Program evaluation",
    expirationDate: "2026-12-31",
  },
};

function makeToken(
  termsOverrides: Partial<LinkageTerms> = {},
  tokenOverrides: Partial<InvitationToken> = {},
): InvitationToken {
  return {
    version: "1",
    linkageTerms: { ...baseTerms, ...termsOverrides },
    sharedSecret: "s".repeat(43),
    expires: "2026-07-08T19:32:00.000Z",
    connectionEndpoint: {
      channel: "webrtc",
      host: "127.0.0.1",
      port: 3000,
      path: "/api/",
    },
    ...tokenOverrides,
  };
}

// Acceptor-side metadata as the confirm-columns editor holds it. A linkage key
// column (never disclosed) plus one payload column that transmits. The extra
// payload column's name has the same injection characters the identity does,
// so the send row's per-name sanitization is exercised on an operator-file string.
const EVIL_COLUMN = `enroll${ESC}[31m${RLO}_date`;
const DISCLOSING_METADATA: Metadata = [
  { name: "ssn", type: "ssn", role: "linkage", isPayload: false },
  { name: EVIL_COLUMN, type: "other", role: "payload", isPayload: true },
];
const NON_DISCLOSING_METADATA: Metadata = [
  { name: "ssn", type: "ssn", role: "linkage", isPayload: false },
];

function rowValue(
  rows: ReturnType<typeof acceptorLedgerRows>,
  label: string,
): string | ReadonlyArray<string> | undefined {
  return rows.find((row) => row.label === label)?.value;
}

function rowMuted(
  rows: ReturnType<typeof acceptorLedgerRows>,
  label: string,
): string | undefined {
  return rows.find((row) => row.label === label)?.muted;
}

describe("acceptor spine derivation", () => {
  test("review-current: the later two steps are pending and not navigable", () => {
    const spine = acceptorSpine("review");
    expect(spine.map((entry) => entry.label)).toEqual([
      "Review the terms",
      "Consent & your file",
      "Confirm your columns",
    ]);
    expect(spine.map((entry) => entry.state)).toEqual([
      "current",
      "pending",
      "pending",
    ]);
    expect(spine.map((entry) => entry.navigable)).toEqual([
      false,
      false,
      false,
    ]);
  });

  test("consent-current: review is done and navigable back, columns pending", () => {
    const spine = acceptorSpine("consent");
    expect(spine.map((entry) => entry.state)).toEqual([
      "done",
      "current",
      "pending",
    ]);
    expect(spine.map((entry) => entry.navigable)).toEqual([true, false, false]);
  });

  test("columns-current: both earlier steps are done and navigable back", () => {
    const spine = acceptorSpine("columns");
    expect(spine.map((entry) => entry.state)).toEqual([
      "done",
      "done",
      "current",
    ]);
    expect(spine.map((entry) => entry.navigable)).toEqual([true, true, false]);
  });
});

describe("acceptor rail facts", () => {
  test("the single Customize fact is Cleaning, stated as optional while nothing needs review", () => {
    const facts = acceptorRailFacts();
    expect(facts).toHaveLength(1);
    expect(facts[0].label).toBe("Cleaning");
    expect(facts[0].fact).toBe(ACCEPTOR_CLEANING_OPTIONAL);
    expect(facts[0].tone).toBeUndefined();
  });

  test("a reason to review cleaning replaces the optional fact, in the attention tone", () => {
    const [fact] = acceptorRailFacts("2 fields failing");
    expect(fact.fact).toBe("2 fields failing");
    expect(fact.tone).toBe("attention");
  });
});

describe("acceptor ledger rows", () => {
  test("the tag names the proposer with the identity sanitized", () => {
    const token = makeToken();
    const tag = acceptorLedgerTag(invitingPartyName(token));
    // The control and bidi characters are neutralized, not rendered raw.
    expect(tag).not.toContain(ESC);
    expect(tag).not.toContain(RLO);
    expect(tag).toContain("Proposed by ");
    expect(tag).toContain("Okafor");
  });

  test("an inviter that named itself none is tagged as unnamed", () => {
    // `linkage_terms.identity` is optional, so an invitation can name nobody. The
    // ledger tag reads "Proposed by ..." -- left blank it would be treated as a bug,
    // and filled in it would assert a party the invitation never named.
    const { identity: _unnamed, ...withoutIdentity } = baseTerms;
    const token = makeToken();
    token.linkageTerms = withoutIdentity;
    expect(invitingPartyName(token)).toBe(UNNAMED_PARTY_LABEL);
    expect(acceptorLedgerTag(invitingPartyName(token))).toBe(
      `Proposed by ${UNNAMED_PARTY_LABEL}`,
    );
    expect(acceptorDoneLedgerTag(invitingPartyName(token))).toBe(
      `Agreed with ${UNNAMED_PARTY_LABEL}`,
    );
  });

  test("matched-on rows are numbered, and a key that is not built in is followed by its fields", () => {
    const expected = [
      '1. "SSN + DOB + last name" (SSN - date of birth - last name)',
      '2. "last name + DOB + ZIP" (last name - date of birth - ZIP)',
    ];
    expect(
      rowValue(acceptorLedgerRows(makeToken(), HOW_IT_RUNS), "Matched on"),
    ).toEqual(expected);
    expect(
      rowValue(
        acceptorDoneLedgerRows(
          makeToken(),
          { kind: "matched", matchedRecordCount: 3 },
          DISCLOSING_METADATA,
          HOW_IT_RUNS,
        ),
        "Matched on",
      ),
    ).toEqual(expected);
  });

  test("the matched-on rows say how many keys there are", () => {
    const token = makeToken();
    const [only] = token.linkageTerms.linkageKeys;
    const counts = (terms: typeof token) =>
      [
        acceptorLedgerRows(terms, HOW_IT_RUNS),
        acceptorDoneLedgerRows(
          terms,
          { kind: "matched", matchedRecordCount: 3 },
          DISCLOSING_METADATA,
          HOW_IT_RUNS,
        ),
      ].map((rows) => rows.find((row) => row.label === "Matched on")?.count);
    expect(counts(token)).toEqual(["2 matching keys", "2 matching keys"]);
    expect(
      counts({
        ...token,
        linkageTerms: { ...token.linkageTerms, linkageKeys: [only] },
      }),
    ).toEqual(["1 matching key", "1 matching key"]);
  });

  test("the expiry row says a waiting command can end the invitation sooner", () => {
    expect(
      acceptorLedgerRows(makeToken(), HOW_IT_RUNS).find(
        (row) => row.label === "Expires",
      )?.info,
    ).toBe(PARTNER_INVITATION_EXPIRES_INFO);
  });

  test("every built-in key is listed by its name alone, beside a partner's own", () => {
    const { linkageFields, linkageKeys } = getDefaultLinkageTerms(undefined);
    const rows = acceptorLedgerRows(
      makeToken({
        linkageFields,
        linkageKeys: [
          ...linkageKeys,
          {
            name: "New key",
            elements: [{ field: "ssn" }, { field: "last_name" }],
          },
        ],
      }),
      HOW_IT_RUNS,
    );
    expect(rowValue(rows, "Matched on")).toEqual([
      ...linkageKeys.map((key, index) => `${index + 1}. ${key.name}`),
      `${linkageKeys.length + 1}. "New key" (SSN - last name)`,
    ]);
  });

  test("a key that borrows a built-in name shows the fields and what changes them", () => {
    const { linkageFields } = getDefaultLinkageTerms(undefined);
    const rows = acceptorLedgerRows(
      makeToken({
        linkageFields: [
          ...linkageFields,
          { name: "member_id", type: "common_id" },
        ],
        linkageKeys: [
          {
            name: "SSN + DOB",
            elements: [
              { field: "ssn" },
              {
                field: "date_of_birth",
                transform: [
                  { function: "substring", params: { start: 1, length: 4 } },
                ],
              },
            ],
          },
          {
            name: "LN + FN + DOB",
            elements: [{ field: "last_name" }, { field: "first_name" }],
            swap: ["last_name", "first_name"],
          },
          {
            name: "FN + PHONE",
            elements: [{ field: "first_name" }, { field: "member_id" }],
            condition: { missingField: "date_of_birth" },
          },
        ],
      }),
      HOW_IT_RUNS,
    );
    expect(rowValue(rows, "Matched on")).toEqual([
      '1. "SSN + DOB" (SSN - date of birth (partial))',
      '2. "LN + FN + DOB" (last name - first name (matched in either order))',
      '3. "FN + PHONE" (first name - common ID "member_id" - date of birth ' +
        "(only whether it is present))",
    ]);
  });

  test("the matched-on heading says the partner named the keys and where their fields are", () => {
    const info = acceptorLedgerRows(makeToken(), HOW_IT_RUNS).find(
      ({ label }) => label === "Matched on",
    )?.info;
    expect(info).toContain("Your partner named them");
    expect(info).toContain("followed by the fields it matches on");
    expect(info).toContain("Matching strategies");
  });

  test("a matched-on row shows a long key name cut short and a hostile one escaped", () => {
    const element = { field: "ssn" };
    const rows = acceptorLedgerRows(
      makeToken({
        linkageKeys: [
          { name: "K".repeat(5000), elements: [element] },
          {
            name: "SSN\u202e\nResults go to: You only",
            elements: [element, { field: "dob" }],
          },
        ],
      }),
      HOW_IT_RUNS,
    );
    const names = rowValue(rows, "Matched on") ?? [];
    expect(names).toHaveLength(2);
    const [long, hostile] = names;
    expect(long).toMatch(/^1\. "K+\.\.\.\[truncated\]" /);
    expect(long).toMatch(/ \(SSN\)$/);
    expect(long.length).toBeLessThanOrEqual(
      '1. ""'.length + 64 + " (SSN)".length,
    );
    expect(hostile).toMatch(/^2\. "SSN/);
    expect(hostile).toMatch(/ \(SSN - date of birth\)$/);
    expect(hostile).not.toMatch(/[\u202a-\u202e\u2066-\u2069\n\r]/u);
  });

  test.each(quotedKeyNames(50))(
    "a matched-on row quotes a key name %s",
    (_case, name, shown) => {
      const { linkageFields } = getDefaultLinkageTerms(undefined);
      const rows = acceptorLedgerRows(
        makeToken({
          linkageFields,
          linkageKeys: [{ name, elements: [{ field: "last_name" }] }],
        }),
        HOW_IT_RUNS,
      );
      expect(rowValue(rows, "Matched on")).toEqual([
        `1. "${shown}" (last name)`,
      ]);
    },
  );

  test("the expiry row is the absolute decoded moment, not a relative phrase", () => {
    const rows = acceptorLedgerRows(makeToken(), HOW_IT_RUNS);
    const expires = rowValue(rows, "Expires");
    expect(typeof expires).toBe("string");
    expect(expires).toMatch(/2026/);
    expect(expires).not.toMatch(/after you share/);
  });

  test("before a file, the send row forward-references the columns step", () => {
    // No metadata yet (review/consent steps), the inviter receives the matched
    // results, and the invitation declares no request: the exact send set is not
    // known, so the row points ahead rather than naming a set, since the
    // acceptor's own file, not the invitation, decides what transmits.
    const rows = acceptorLedgerRows(
      makeToken({
        payload: {
          send: [{ name: "enrollment_date" }, { name: "program_code" }],
        },
      }),
      HOW_IT_RUNS,
    );
    expect(rowMuted(rows, "You will send")).toBe(
      ACCEPTOR_SEND_FORWARD_REFERENCE,
    );
    expect(rowValue(rows, "You will send")).toBeUndefined();
    // The receive/results/agreement/transport rows read from the invitation.
    expect(rowValue(rows, "You will receive")).toBe(
      "Matched rows + enrollment_date, program_code",
    );
    expect(rowValue(rows, "Results go to")).toBe("You and your partner");
    expect(rowValue(rows, "Agreement")).toBe("MOU-2025-0042");
    expect(rowValue(rows, "How it runs")).toBe("Browser");
  });

  test("before a file, an invitation requesting no column states the matched row numbers only", () => {
    // A declared empty payload.receive refuses any column the acceptor states,
    // so the send is known before a file exists.
    const rows = acceptorLedgerRows(makeToken(), HOW_IT_RUNS);
    expect(rowValue(rows, "You will send")).toBe("Matched row numbers only");
    expect(rowMuted(rows, "You will send")).toBeUndefined();
  });

  test("a count-only invitation's receive row promises no matched rows", () => {
    // A psi-c run produces the overlap size and no result table for anyone, so
    // the row the acceptor consents under cannot promise matched rows and the
    // inviter's columns. The token takes the shape count-only terms admit: one
    // linkage key and no payload either way.
    const rows = acceptorLedgerRows(
      makeToken({
        algorithm: "psi-c",
        linkageKeys: [baseTerms.linkageKeys[0]],
        payload: { send: [], receive: [] },
      }),
      HOW_IT_RUNS,
    );
    expect(rowValue(rows, "You will receive")).toBe(
      "How many records you have in common - no matched rows and no shared " +
        "columns",
    );
  });

  describe.each([
    {
      algorithm: "psi" as const,
      name: "psi, with a payload send list",
      terms: { payload: baseTerms.payload },
      shared: "Matched rows + enrollment_date, program_code",
      onlyPartner: "Nothing - only your partner receives the matched results",
      neither: "Nothing - neither party receives the matched results",
    },
    {
      algorithm: "psi" as const,
      name: "psi, without a payload send list",
      terms: { payload: { send: [], receive: [] } },
      shared: "Matched rows",
      onlyPartner: "Nothing - only your partner receives the matched results",
      neither: "Nothing - neither party receives the matched results",
    },
    {
      algorithm: "psi-c" as const,
      name: "psi-c",
      terms: {
        linkageKeys: [baseTerms.linkageKeys[0]],
        payload: { send: [], receive: [] },
      },
      shared:
        "How many records you have in common - no matched rows and no shared " +
        "columns",
      onlyPartner: "Nothing - only your partner receives the count",
      neither: "Nothing - neither party receives the count",
    },
  ])("the receive row beside the results row ($name)", (kase) => {
    const rowsFor = (
      expectsOutput: boolean,
      shareWithPartner: boolean,
    ): ReturnType<typeof acceptorLedgerRows> =>
      acceptorLedgerRows(
        makeToken({
          ...kase.terms,
          algorithm: kase.algorithm,
          output: { expectsOutput, shareWithPartner },
        }),
        HOW_IT_RUNS,
      );

    test("the acceptor receives", () => {
      const rows = rowsFor(true, true);
      expect(rowValue(rows, "You will receive")).toBe(kase.shared);
      expect(rowMuted(rows, "You will receive")).toBeUndefined();
      expect(rowValue(rows, "Results go to")).toBe("You and your partner");

      const acceptorOnly = rowsFor(false, true);
      expect(rowValue(acceptorOnly, "You will receive")).toBe(kase.shared);
      expect(rowMuted(acceptorOnly, "You will receive")).toBeUndefined();
      expect(rowValue(acceptorOnly, "Results go to")).toBe("Only you");
    });

    test("only the inviter receives", () => {
      const rows = rowsFor(true, false);
      expect(rowValue(rows, "You will receive")).toBeUndefined();
      expect(rowMuted(rows, "You will receive")).toBe(kase.onlyPartner);
      expect(rowValue(rows, "Results go to")).toBe("Only your partner");
    });

    test("neither party receives", () => {
      const rows = rowsFor(false, false);
      expect(rowValue(rows, "You will receive")).toBeUndefined();
      expect(rowMuted(rows, "You will receive")).toBe(kase.neither);
      expect(rowValue(rows, "Results go to")).toBe("Neither party");
    });
  });

  test("from the columns step on, the send row names the disclosed metadata columns, isolated", () => {
    // The acceptor's live metadata discloses a payload column the invitation never
    // requested (the inviter authored no payload.receive). The send row must name it.
    const rows = acceptorLedgerRows(
      makeToken(),
      HOW_IT_RUNS,
      DISCLOSING_METADATA,
    );
    const sent = rowValue(rows, "You will send");
    // The header verbatim inside the isolate, which is how the confirm-columns step
    // beside this ledger shows the same disclosed set: escaping it here would put
    // one header two ways on the one screen where the operator decides what leaves.
    // The inviter receives the matched results, so it also gets this party's row
    // numbers for matched records, which the row names first.
    expect(sent).toBe(
      `Matched row numbers + ${isolatedColumnName(EVIL_COLUMN)}`,
    );
    expect(sent).toContain(RLO);
    expect(rowMuted(rows, "You will send")).toBeUndefined();
  });

  test("a metadata that discloses nothing still sends the matched row numbers", () => {
    const rows = acceptorLedgerRows(
      makeToken(),
      HOW_IT_RUNS,
      NON_DISCLOSING_METADATA,
    );
    expect(rowValue(rows, "You will send")).toBe("Matched row numbers only");
    expect(rowMuted(rows, "You will send")).toBeUndefined();
  });

  describe.each([
    {
      name: "the inviter receives no result",
      terms: { output: { expectsOutput: false, shareWithPartner: true } },
    },
    {
      name: "a count-only run",
      terms: {
        algorithm: "psi-c" as const,
        linkageKeys: [baseTerms.linkageKeys[0]],
        payload: { send: [], receive: [] },
      },
    },
  ])("the send row where $name", (kase) => {
    // Nothing beyond the encrypted match values leaves, whatever the file
    // holds, so the row says so in every tense, as the terms panel does.
    test("states that nothing is sent before a file is chosen", () => {
      const rows = acceptorLedgerRows(makeToken(kase.terms), HOW_IT_RUNS);
      expect(rowMuted(rows, "You will send")).toBe("Nothing - matching only");
      expect(rowValue(rows, "You will send")).toBeUndefined();
    });

    test("states that nothing is sent once a file discloses a column", () => {
      const rows = acceptorLedgerRows(
        makeToken(kase.terms),
        HOW_IT_RUNS,
        DISCLOSING_METADATA,
      );
      expect(rowMuted(rows, "You will send")).toBe("Nothing - matching only");
    });

    test("states that nothing was sent once the exchange settles", () => {
      const rows = acceptorDoneLedgerRows(
        makeToken(kase.terms),
        { kind: "withheld" },
        NON_DISCLOSING_METADATA,
        HOW_IT_RUNS,
      );
      expect(rowMuted(rows, "You sent")).toBe("Nothing - matching only");
    });
  });

  test("results go to only-you when the inviter withholds its own receipt", () => {
    const rows = acceptorLedgerRows(
      makeToken({ output: { expectsOutput: false, shareWithPartner: true } }),
      HOW_IT_RUNS,
    );
    expect(rowValue(rows, "Results go to")).toBe("Only you");
  });

  test("results go to only-your-partner when the acceptor is not shared with", () => {
    const rows = acceptorLedgerRows(
      makeToken({ output: { expectsOutput: true, shareWithPartner: false } }),
      HOW_IT_RUNS,
    );
    expect(rowValue(rows, "Results go to")).toBe("Only your partner");
  });

  test("an invitation naming no legal agreement shows no Agreement row", () => {
    const token = makeToken({ legalAgreement: undefined });
    expect(
      acceptorLedgerRows(token, HOW_IT_RUNS).map((row) => row.label),
    ).not.toContain("Agreement");
    expect(
      acceptorDoneLedgerRows(
        token,
        { kind: "matched", matchedRecordCount: 3 },
        NON_DISCLOSING_METADATA,
        HOW_IT_RUNS,
      ).map((row) => row.label),
    ).not.toContain("Agreement");
  });

  test("the partner's result for the settled footer follows the inviter's entitlement and the algorithm", () => {
    expect(acceptorPartnerResult(makeToken())).toBe("matched");
    expect(
      acceptorPartnerResult(
        makeToken({ output: { expectsOutput: false, shareWithPartner: true } }),
      ),
    ).toBe("none");
    expect(
      acceptorPartnerResult(
        makeToken({
          algorithm: "psi-c",
          linkageKeys: [baseTerms.linkageKeys[0]],
          payload: { send: [], receive: [] },
        }),
      ),
    ).toBe("count-only");
  });

  test("the narrow share bar's marked subset is send, matched on, expires", () => {
    const marked = acceptorLedgerRows(
      makeToken(),
      HOW_IT_RUNS,
      DISCLOSING_METADATA,
    )
      .filter((row) => row.shareBar === true)
      .map((row) => row.label);
    expect(marked).toEqual(["You will send", "Matched on", "Expires"]);
  });
});

describe("acceptor completion ledger", () => {
  test("the settled tag names who it was agreed with, identity sanitized", () => {
    const token = makeToken();
    const tag = acceptorDoneLedgerTag(invitingPartyName(token));
    expect(tag).not.toContain(ESC);
    expect(tag).not.toContain(RLO);
    expect(tag).toContain("Agreed with ");
    expect(tag).toContain("Okafor");
  });

  test("rows relabel past tense, drop the expiry, and report the matched count", () => {
    const rows = acceptorDoneLedgerRows(
      makeToken(),
      { kind: "matched", matchedRecordCount: 1847 },
      DISCLOSING_METADATA,
      HOW_IT_RUNS,
    );
    expect(rows.map((row) => row.label)).toEqual([
      "You sent",
      "You received",
      "Matched on",
      "Results went to",
      "Agreement",
      "How it runs",
    ]);
    // The "You sent" row names the LAUNCHED metadata's disclosed set -- the frozen
    // pair that actually ran -- isolated, not the invitation's request.
    expect(rowValue(rows, "You sent")).toBe(
      `Matched row numbers + ${isolatedColumnName(EVIL_COLUMN)}`,
    );
    expect(rowValue(rows, "You received")).toBe(
      "1,847 matched rows + enrollment_date, program_code",
    );
    expect(rowValue(rows, "Results went to")).toBe("You and your partner");
    expect(rowValue(rows, "Agreement")).toBe("MOU-2025-0042");
    expect(rowValue(rows, "How it runs")).toBe("Browser");
    // The consumed invitation drops the forward-looking expiry row.
    expect(rows.some((row) => row.label === "Expires")).toBe(false);
  });

  test("a launched metadata that discloses nothing sent the matched row numbers only", () => {
    const rows = acceptorDoneLedgerRows(
      makeToken(),
      { kind: "matched", matchedRecordCount: 1847 },
      NON_DISCLOSING_METADATA,
      HOW_IT_RUNS,
    );
    expect(rowValue(rows, "You sent")).toBe("Matched row numbers only");
    expect(rowMuted(rows, "You sent")).toBeUndefined();
  });

  test("a withheld result states the caveat instead of a count", () => {
    const rows = acceptorDoneLedgerRows(
      makeToken(),
      { kind: "withheld" },
      DISCLOSING_METADATA,
      HOW_IT_RUNS,
    );
    expect(rowValue(rows, "You received")).toBe(
      "No result table - withheld by the agreed terms",
    );
  });

  test("a count-only result states the overlap size and denies the table", () => {
    // The third outcome: a count-only run leaves no matched rows and no shared
    // columns for anyone, so the row claims neither -- and it was not withheld
    // either, since the count is what the agreed terms promised this party.
    const rows = acceptorDoneLedgerRows(
      makeToken(),
      {
        kind: "counted",
        intersectionCount: 1847,
        countReportedByPartner: false,
      },
      DISCLOSING_METADATA,
      HOW_IT_RUNS,
    );
    const value = rowValue(rows, "You received");
    expect(value).toBe(
      "1,847 records in common - the size of the overlap only, no matched " +
        "rows and no shared columns",
    );
    // Not the matched row: the invitation's disclosed columns are not appended,
    // because a count-only run transmits no payload in either direction.
    expect(value).not.toContain("enrollment_date");
    expect(value).not.toContain("withheld");
    // A count this seat computed itself claims no partner for it.
    expect(value).not.toContain("partner");
  });

  test("a partner-reported count names its provenance in the row", () => {
    // Both seats read the same ledger copy, so the acceptor's condensed summary
    // separates a number its partner sent from one it computed exactly as the
    // inviter's does.
    const rows = acceptorDoneLedgerRows(
      makeToken(),
      {
        kind: "counted",
        intersectionCount: 1847,
        countReportedByPartner: true,
      },
      DISCLOSING_METADATA,
      HOW_IT_RUNS,
    );
    expect(rowValue(rows, "You received")).toBe(
      "1,847 records in common - the size of the overlap only, no matched " +
        "rows and no shared columns; reported by your partner",
    );
  });

  test("a zero-count count-only result is still the counted row", () => {
    const rows = acceptorDoneLedgerRows(
      makeToken(),
      { kind: "counted", intersectionCount: 0, countReportedByPartner: false },
      DISCLOSING_METADATA,
      HOW_IT_RUNS,
    );
    expect(rowValue(rows, "You received")).toBe(
      "0 records in common - the size of the overlap only, no matched rows " +
        "and no shared columns",
    );
  });

  test("a count of one is stated in the singular", () => {
    const received = (outcome: Parameters<typeof acceptorDoneLedgerRows>[1]) =>
      rowValue(
        acceptorDoneLedgerRows(
          makeToken({ payload: { send: [], receive: [] } }),
          outcome,
          NON_DISCLOSING_METADATA,
          HOW_IT_RUNS,
        ),
        "You received",
      );
    expect(
      received({
        kind: "counted",
        intersectionCount: 1,
        countReportedByPartner: false,
      }),
    ).toBe(
      "1 record in common - the size of the overlap only, no matched rows " +
        "and no shared columns",
    );
    expect(received({ kind: "matched", matchedRecordCount: 1 })).toBe(
      "1 matched row",
    );
  });

  test("a zero-count result displays as zero matched rows", () => {
    const rows = acceptorDoneLedgerRows(
      makeToken({ payload: { send: [], receive: [] } }),
      { kind: "matched", matchedRecordCount: 0 },
      NON_DISCLOSING_METADATA,
      HOW_IT_RUNS,
    );
    // No received columns, so no suffix -- just the count.
    expect(rowValue(rows, "You received")).toBe("0 matched rows");
    // Nor where the invitation sends some: none came without a matched row.
    expect(
      rowValue(
        acceptorDoneLedgerRows(
          makeToken(),
          { kind: "matched", matchedRecordCount: 0 },
          DISCLOSING_METADATA,
          HOW_IT_RUNS,
        ),
        "You received",
      ),
    ).toBe("0 matched rows");
  });

  test("a matched result with no count says so rather than displaying as zero", () => {
    // A server-job accept leaves the result on the console, which counts none of
    // its rows. The row still names the columns that arrived with them, and it
    // states the count is missing rather than displaying the zero above.
    const rows = acceptorDoneLedgerRows(
      makeToken(),
      { kind: "matched" },
      DISCLOSING_METADATA,
      HOW_IT_RUNS,
    );
    expect(rowValue(rows, "You received")).toBe(
      "Matched rows + enrollment_date, program_code - row count not " +
        "available; download the result to count them",
    );
  });

  test("the settled share-bar subset keeps the past-tense disclosure row", () => {
    // The expiry row is consumed with the invitation, so the settled condensed
    // subset is what left, what arrived, and what matched -- "You sent" first.
    const marked = acceptorDoneLedgerRows(
      makeToken(),
      { kind: "matched", matchedRecordCount: 1847 },
      DISCLOSING_METADATA,
      HOW_IT_RUNS,
    )
      .filter((row) => row.shareBar === true)
      .map((row) => row.label);
    expect(marked).toEqual(["You sent", "You received", "Matched on"]);
  });
});

describe("acceptor consent gate", () => {
  // The gate blocks until BOTH the checkbox and a non-empty trimmed name are
  // supplied. Pinned here, and re-asserted through acceptorConsentReady (the
  // submit-disabled predicate) so the disabled state and the handler re-check
  // cannot diverge.
  test("blocks with neither input", () => {
    expect(acceptorConsentName({ consented: false, name: "" })).toBeUndefined();
    expect(acceptorConsentReady({ consented: false, name: "" })).toBe(false);
  });

  test("blocks with consent but no name", () => {
    expect(
      acceptorConsentName({ consented: true, name: "   " }),
    ).toBeUndefined();
    expect(acceptorConsentReady({ consented: true, name: "   " })).toBe(false);
  });

  test("blocks with a name but no consent", () => {
    expect(
      acceptorConsentName({ consented: false, name: "Sam" }),
    ).toBeUndefined();
    expect(acceptorConsentReady({ consented: false, name: "Sam" })).toBe(false);
  });

  test("passes with both, returning the trimmed name", () => {
    expect(
      acceptorConsentName({ consented: true, name: "  Sam Alvarez  " }),
    ).toBe("Sam Alvarez");
    expect(
      acceptorConsentReady({ consented: true, name: "  Sam Alvarez  " }),
    ).toBe(true);
  });
});

describe("acceptor name shape", () => {
  // The name the acceptance commits becomes this party's terms `identity`, which
  // the derivation refuses for a control character
  // (deriveAcceptedLinkageTerms). The field reports that at the field, so a
  // pasted label with one is fixed before the run rather than failing the
  // launch. The characters are built from escapes so this source has no raw
  // control bytes.
  const DEL = "\u007f";
  const C1_NEXT_LINE = "\u0085";

  test.each([
    ["a tab", "\t"],
    ["a line feed", "\n"],
    ["an ESC", ESC],
    ["a DEL", DEL],
    ["a C1 control", C1_NEXT_LINE],
  ])("reports %s in the name", (_label, control) => {
    expect(acceptorNameProblem(`County${control}Health`)).toBe(
      ACCEPTOR_NAME_CONTROL_CHAR_PROBLEM,
    );
  });

  test.each([
    ["a right-to-left override", RLO],
    ["a left-to-right embedding", "\u202a"],
    ["a pop directional isolate", "\u2069"],
  ])("reports %s in the name under its own wording", (_label, character) => {
    // The second rule the library holds this value to. Its own message: an
    // operator told about control characters would not know what to remove.
    expect(acceptorNameProblem(`County${character}Health`)).toBe(
      ACCEPTOR_NAME_TEXT_DIRECTION_PROBLEM,
    );
  });

  test("reports the private-key rule for a name holding a key block, echoing no part of it", () => {
    // The third rule the library holds this value to. An obviously fake key
    // with no END marker, matching the redaction the rule reads from its BEGIN
    // marker to the end of the text.
    const pasted =
      "County Health -----BEGIN OPENSSH PRIVATE KEY-----MIIBunrepeatable-secret";
    expect(acceptorNameProblem(pasted)).toBe(ACCEPTOR_NAME_PRIVATE_KEY_PROBLEM);
    expect(ACCEPTOR_NAME_PRIVATE_KEY_PROBLEM).not.toContain(
      "unrepeatable-secret",
    );
  });

  test("reports nothing for a direction mark, which the library admits", () => {
    // The implicit marks open no scope, so the library keeps them and the field
    // must not stop a name that would be accepted.
    expect(acceptorNameProblem("County\u200eHealth")).toBeUndefined();
  });

  test("reports nothing for a name written in letters outside ASCII", () => {
    // The rule stops below U+00A0, exactly as the terms document's does, so an
    // operator writing its own name in its own script is not stopped at the field.
    expect(
      acceptorNameProblem("Ministère de la Santé, 厚生労働省"),
    ).toBeUndefined();
  });

  test("reports nothing for the surrounding whitespace the gate trims away", () => {
    // The committed value is the trimmed one, so a trailing newline is not a
    // control character the run would ever adopt.
    expect(acceptorNameProblem(" County Health\n")).toBeUndefined();
  });

  test("reports nothing for an empty name, which the consent gate owns", () => {
    expect(acceptorNameProblem("")).toBeUndefined();
    expect(acceptorConsentReady({ consented: true, name: "" })).toBe(false);
  });
});

describe("acceptor legal-agreement display", () => {
  test("derives the invitation's three values, unaltered for a plain-ASCII agreement", () => {
    expect(acceptorLegalAgreementDisplay(makeToken())).toEqual({
      reference: "MOU-2025-0042",
      purpose: "Program evaluation",
      expirationDate: "2026-12-31",
      alteredForDisplay: false,
    });
  });

  test("neutralizes hostile agreement values and flags the alteration", () => {
    // The agreement strings are partner-controlled free text; a reference or
    // purpose with ANSI-escape and bidi-override bytes must reach the
    // consent step neutralized -- the summarizeInvitation boundary, never the
    // raw token values. The escaping changes how the values read, so the
    // display includes alteredForDisplay for the consent step's caveat line.
    const display = acceptorLegalAgreementDisplay(
      makeToken({
        legalAgreement: {
          reference: `MOU${ESC}[31m${RLO}-0042`,
          purpose: `Program${ESC}[0m${RLO} evaluation`,
          expirationDate: "2026-12-31",
        },
      }),
    );
    expect(display).toBeDefined();
    expect(display?.reference).not.toContain(ESC);
    expect(display?.reference).not.toContain(RLO);
    expect(display?.reference).toContain("MOU");
    expect(display?.purpose).not.toContain(ESC);
    expect(display?.purpose).not.toContain(RLO);
    expect(display?.purpose).toContain("evaluation");
    expect(display?.expirationDate).toBe("2026-12-31");
    expect(display?.alteredForDisplay).toBe(true);
  });

  test("a long value truncated by sanitization also flags the alteration", () => {
    // sanitizeForDisplay caps output length as well as escaping; a legitimate
    // very long purpose cannot display exactly as authored, so the caveat flag
    // must cover truncation, not only escaping.
    const display = acceptorLegalAgreementDisplay(
      makeToken({
        legalAgreement: {
          reference: "MOU-2025-0042",
          purpose: "x".repeat(1000),
          expirationDate: "2026-12-31",
        },
      }),
    );
    expect(display?.purpose?.length).toBeLessThan(1000);
    expect(display?.alteredForDisplay).toBe(true);
  });

  test("an agreement naming only its reference leaves purpose and expiry undefined", () => {
    const display = acceptorLegalAgreementDisplay(
      makeToken({ legalAgreement: { reference: "MOU-2025-0042" } }),
    );
    expect(display).toEqual({
      reference: "MOU-2025-0042",
      purpose: undefined,
      expirationDate: undefined,
      alteredForDisplay: false,
    });
  });

  test("an invitation without an agreement yields no display", () => {
    expect(
      acceptorLegalAgreementDisplay(makeToken({ legalAgreement: undefined })),
    ).toBeUndefined();
  });
});

const WEBRTC_ENDPOINT: WebRTCEndpoint = {
  channel: "webrtc",
  host: "127.0.0.1",
  port: 3000,
  path: "/api/",
};
const SINGLE_DIR_FILEDROP: FileDropEndpoint = {
  channel: "filedrop",
  path: "/mnt/rendezvous",
};
const SPLIT_FILEDROP: FileDropEndpoint = {
  channel: "filedrop",
  inboundPath: "/mnt/in",
  outboundPath: "/mnt/out",
};
/** A filedrop endpoint naming no directory in either form. */
const PATHLESS_FILEDROP: FileDropEndpoint = { channel: "filedrop" };
const SINGLE_DIR_SFTP: SFTPEndpoint = {
  channel: "sftp",
  host: "sftp.partner.example",
  port: 2022,
  path: "/drop",
};
const SFTP_NO_PATH: SFTPEndpoint = {
  channel: "sftp",
  host: "sftp.partner.example",
};
const SPLIT_SFTP: SFTPEndpoint = {
  channel: "sftp",
  host: "sftp.partner.example",
  inboundPath: "/in",
  outboundPath: "/out",
};

/** The console's provisioning as the accept gate reads it: no mount, one shared
 * mount, or the split pair. */
const NO_MOUNT = { configured: false };
const SHARED_MOUNT = { configured: true };
const SPLIT_MOUNT = { configured: true, split: true };

/** What only a container's operator can do. */
const CONTAINER_WORDS = /\/rendezvous|\/input|mount|docker/i;

describe("acceptUnsupported (runnability by endpoint shape)", () => {
  test("a WebRTC endpoint runs on the console, whatever its mounts", () => {
    expect(acceptUnsupported(WEBRTC_ENDPOINT, SHARED_MOUNT)).toBeUndefined();
    expect(acceptUnsupported(WEBRTC_ENDPOINT, NO_MOUNT)).toBeUndefined();
  });

  test.each(["/api/?key=x", "/a b/"])(
    "a WebRTC endpoint whose path is %s is refused, asking for an invitation through another server",
    (path) => {
      const unsupported = acceptUnsupported(
        { ...WEBRTC_ENDPOINT, path },
        SHARED_MOUNT,
      );
      expect(unsupported?.message).toBe(
        "This invitation names a coordination server that is not at an " +
          "address this console can connect to. Ask your partner to send a " +
          "new invitation through a different coordination server, such as " +
          "the Alcove web app's.",
      );
    },
  );

  test.each([
    ["split", "split", SPLIT_FILEDROP, SPLIT_MOUNT],
    ["split", "single-mount", SPLIT_FILEDROP, SHARED_MOUNT],
    ["single-directory", "split", SINGLE_DIR_FILEDROP, SPLIT_MOUNT],
    ["directory-less", "split", PATHLESS_FILEDROP, SPLIT_MOUNT],
  ] as const)(
    "a %s filedrop endpoint runs on a %s console",
    (_endpoint, _console, endpoint, mount) => {
      expect(acceptUnsupported(endpoint, mount)).toBeUndefined();
    },
  );

  test("a single-directory filedrop with no rendezvous names the shared folder's mount point", () => {
    const unsupported = acceptUnsupported(SINGLE_DIR_FILEDROP, NO_MOUNT);
    expect(unsupported?.message).toBe(
      "This invitation runs over a shared folder, but this console has no " +
        "shared folder. Start the console again with a folder both parties " +
        "can reach mounted at /rendezvous.",
    );
  });

  test("a split filedrop with no rendezvous names both mount points", () => {
    const unsupported = acceptUnsupported(SPLIT_FILEDROP, NO_MOUNT);
    expect(unsupported?.message).toBe(
      "This invitation runs over separate inbound and outbound folders, but " +
        "this console has no shared folders. Start the console again with " +
        "the folder your partner writes into mounted at /rendezvous and the " +
        "one you write into at /rendezvous-out.",
    );
  });

  test("a filedrop accept relays the console's own reason for an unusable pair", () => {
    // An incoherent pair reports itself unconfigured with a reason; relaying it is
    // what keeps an operator who already mounted two folders from being told to
    // mount a first one.
    const unsupported = acceptUnsupported(SPLIT_FILEDROP, {
      configured: false,
      problem: "the two rendezvous folders resolve to the same name",
    });
    expect(unsupported?.message).toBe(
      "the two rendezvous folders resolve to the same name",
    );
  });

  test("a single-directory filedrop with a rendezvous mount is runnable", () => {
    expect(
      acceptUnsupported(SINGLE_DIR_FILEDROP, SHARED_MOUNT),
    ).toBeUndefined();
  });

  test("a filedrop endpoint naming no directory runs against a single mount", () => {
    expect(acceptUnsupported(PATHLESS_FILEDROP, SHARED_MOUNT)).toBeUndefined();
  });

  test("an SFTP endpoint of any shape runs on the operator's own connection, needing no rendezvous mount", () => {
    // The invitation only pre-fills the connection form, so neither its
    // directories nor a host the form would refuse stop the accept here.
    for (const endpoint of [
      SINGLE_DIR_SFTP,
      SFTP_NO_PATH,
      SPLIT_SFTP,
      { channel: "sftp" as const, host: "sftp.evil.example/drop" },
    ])
      expect(acceptUnsupported(endpoint, NO_MOUNT)).toBeUndefined();
  });

  test("an SFTP endpoint naming its SFTP relay runs on the console, which connects over TCP", () => {
    expect(
      acceptUnsupported(
        { ...SINGLE_DIR_SFTP, relayUrl: "wss://sftp.partner.example/sftp" },
        NO_MOUNT,
      ),
    ).toBeUndefined();
  });
});

describe("acceptFoldersMismatch (a warning, not a refusal)", () => {
  test("a split filedrop endpoint on a single-mount console names the second mount", () => {
    const warning = acceptFoldersMismatch(SPLIT_FILEDROP, SHARED_MOUNT, true);
    expect(warning?.title).toBe(ACCEPT_FOLDERS_MISMATCH_TITLE);
    expect(warning?.message).toBe(
      "Your partner reads from one folder and writes to another, and this " +
        "console has one shared folder. Start the console again with the " +
        "folder you write into mounted at /rendezvous-out, or ask your " +
        "partner for an invitation over one shared folder.",
    );
  });

  test.each([
    ["a single-directory", SINGLE_DIR_FILEDROP],
    ["a directory-less", PATHLESS_FILEDROP],
  ] as const)(
    "%s filedrop endpoint keeping its files, on a split console, asks for a split invitation",
    (_label, endpoint) => {
      expect(acceptFoldersMismatch(endpoint, SPLIT_MOUNT, true)?.message).toBe(
        "Your partner uses one folder for both directions, and this console " +
          "has separate inbound and outbound folders. Ask your partner for an " +
          "invitation over separate folders.",
      );
    },
  );

  test.each([
    ["a single-directory", SINGLE_DIR_FILEDROP],
    ["a directory-less", PATHLESS_FILEDROP],
  ] as const)(
    "%s filedrop endpoint not keeping its files, on a split console, says the accept will be refused",
    (_label, endpoint) => {
      const warning = acceptFoldersMismatch(endpoint, SPLIT_MOUNT, false);
      expect(warning?.title).toBe(ACCEPT_FOLDERS_MISMATCH_TITLE);
      expect(warning?.message).toBe(
        "Your partner uses one folder for both directions and does not keep " +
          "its exchange files, so starting on this console's separate inbound " +
          "and outbound folders will be refused. Start the console again " +
          "without the outbound folder (/rendezvous-out) to use one shared " +
          "folder, or ask your partner for an invitation over separate folders.",
      );
    },
  );

  test.each([
    [
      "a split endpoint on one shared folder",
      SPLIT_FILEDROP,
      SHARED_MOUNT,
      "Your partner reads from one folder and writes to another, and this " +
        "console has one shared folder. Start the console again with " +
        "JOB_RENDEZVOUS_DIR set to the folder your partner writes into and " +
        "JOB_RENDEZVOUS_OUTBOUND_DIR set to the one you write into, or ask " +
        "your partner for an invitation over one shared folder.",
    ],
    [
      "a single-directory endpoint on separate folders",
      SINGLE_DIR_FILEDROP,
      SPLIT_MOUNT,
      "Your partner uses one folder for both directions and does not keep " +
        "its exchange files, so starting on this console's separate inbound " +
        "and outbound folders will be refused. Start the console again " +
        "without JOB_RENDEZVOUS_OUTBOUND_DIR set to use one shared folder, " +
        "or ask your partner for an invitation over separate folders.",
    ],
  ] as const)(
    "on Windows, %s names the settings",
    (_case, endpoint, mount, message) => {
      expect(
        acceptFoldersMismatch(endpoint, { ...mount, onWindows: true }, false)
          ?.message,
      ).toBe(message);
      expect(message).not.toMatch(CONTAINER_WORDS);
    },
  );

  test("a split filedrop endpoint on a single-mount console is warned of the same way whatever the retain declaration", () => {
    expect(
      acceptFoldersMismatch(SPLIT_FILEDROP, SHARED_MOUNT, false)?.message,
    ).toBe(acceptFoldersMismatch(SPLIT_FILEDROP, SHARED_MOUNT, true)?.message);
  });

  test.each([
    ["split endpoint, split console", SPLIT_FILEDROP, SPLIT_MOUNT],
    ["single endpoint, single mount", SINGLE_DIR_FILEDROP, SHARED_MOUNT],
    ["directory-less endpoint, single mount", PATHLESS_FILEDROP, SHARED_MOUNT],
    ["no mount, which the review step refuses", SPLIT_FILEDROP, NO_MOUNT],
    ["an SFTP endpoint", SPLIT_SFTP, SHARED_MOUNT],
    ["a WebRTC endpoint", WEBRTC_ENDPOINT, SPLIT_MOUNT],
  ] as const)("none for %s", (_label, endpoint, mount) => {
    for (const inviterRetainsFiles of [true, false])
      expect(
        acceptFoldersMismatch(endpoint, mount, inviterRetainsFiles),
      ).toBeUndefined();
  });
});

describe("acceptorHowItRunsLabel", () => {
  test("a console single-directory filedrop accept runs against the shared directory", () => {
    expect(acceptorHowItRunsLabel(SINGLE_DIR_FILEDROP, true)).toBe(
      "Shared folder",
    );
  });

  test("a console SFTP accept runs over SFTP", () => {
    expect(acceptorHowItRunsLabel(SINGLE_DIR_SFTP, true)).toBe("SFTP");
  });

  test("a console WebRTC accept runs over WebRTC", () => {
    expect(acceptorHowItRunsLabel(WEBRTC_ENDPOINT, true)).toBe("WebRTC");
  });

  test("any hosted accept runs in the browser", () => {
    expect(acceptorHowItRunsLabel(WEBRTC_ENDPOINT, false)).toBe("Browser");
    expect(acceptorHowItRunsLabel(SINGLE_DIR_FILEDROP, false)).toBe("Browser");
    expect(acceptorHowItRunsLabel(SINGLE_DIR_SFTP, false)).toBe(
      transportLedgerLabel("sftp", "browser"),
    );
    expect(acceptorHowItRunsLabel(SINGLE_DIR_SFTP, false)).toBe(
      "SFTP, in this browser",
    );
  });
});

describe("acceptorTransportNote", () => {
  test("a console SFTP accept notes SFTP; a filedrop accept notes the shared directory", () => {
    expect(acceptorTransportNote(SINGLE_DIR_SFTP, true)).toBe("SFTP");
    expect(acceptorTransportNote(SINGLE_DIR_FILEDROP, true)).toBe(
      "Shared folder",
    );
  });

  test("a console WebRTC accept notes WebRTC", () => {
    expect(acceptorTransportNote(WEBRTC_ENDPOINT, true)).toBe("WebRTC");
  });

  test("any hosted accept notes the browser", () => {
    expect(acceptorTransportNote(WEBRTC_ENDPOINT, false)).toBe("Browser");
    expect(acceptorTransportNote(SINGLE_DIR_SFTP, false)).toBe("Browser");
    expect(acceptorTransportNote(SINGLE_DIR_FILEDROP, false)).toBe("Browser");
  });
});

describe("acceptorRunsAsServerJob", () => {
  test("a console file-drop, SFTP or WebRTC accept runs as a server job on the console", () => {
    expect(acceptorRunsAsServerJob(SINGLE_DIR_FILEDROP, true)).toBe(true);
    expect(acceptorRunsAsServerJob(SINGLE_DIR_SFTP, true)).toBe(true);
    expect(acceptorRunsAsServerJob(WEBRTC_ENDPOINT, true)).toBe(true);
  });

  test("any hosted accept runs in the browser", () => {
    expect(acceptorRunsAsServerJob(WEBRTC_ENDPOINT, false)).toBe(false);
    expect(acceptorRunsAsServerJob(SINGLE_DIR_SFTP, false)).toBe(false);
    expect(acceptorRunsAsServerJob(SINGLE_DIR_FILEDROP, false)).toBe(false);
  });
});

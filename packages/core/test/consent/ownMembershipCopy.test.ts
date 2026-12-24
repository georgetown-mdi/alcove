import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, test } from "vitest";

import {
  CONSENT_FACTS,
  SELF_AUTHORED_EXCHANGE_FACTS,
} from "../../src/consent/consentFacts.ts";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import {
  summarizeInvitation,
  withholdsAcceptorAssociationTable,
  withholdsInviterAssociationTable,
  withholdsPartnerAssociationTable,
} from "../../src/consent/invitationSummary.ts";

import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

// The two sentences a surface picks between for what a non-receiving partner
// learns about its own records, and the verdict the pick reads. The claim is
// intrinsic to an identifier-revealing match only where the run returns that
// party its half of the association table; the single-pass combination that
// withholds the half leaves it nothing to learn, so the same line owes the
// other sentence there.

const LINKAGE_COLUMNS = ["ssn", "first_name", "last_name", "dob"];

const CONSENT_FACTS_SOURCE = readFileSync(
  fileURLToPath(new URL("../../src/consent/consentFacts.ts", import.meta.url)),
  "utf8",
);

/** The text of the JSDoc directly above a CONSENT_FACTS entry, which states
 * why the fact has its basis; no renderer reads it, so the source is read. */
function factBasisComment(id: string): string {
  const entry = CONSENT_FACTS_SOURCE.indexOf(`\n  ${id}: {`);
  expect(entry).toBeGreaterThan(-1);
  const close = CONSENT_FACTS_SOURCE.lastIndexOf("*/", entry);
  const open = CONSENT_FACTS_SOURCE.lastIndexOf("/**", close);
  expect(CONSENT_FACTS_SOURCE.slice(close + 2, entry).trim()).toBe("");
  return CONSENT_FACTS_SOURCE.slice(open + 3, close)
    .split("\n")
    .map((line) => line.replace(/^\s*\*\s?/, "").trim())
    .filter((line) => line !== "")
    .join(" ");
}

/** Terms whose non-receiving party -- the helper the fact speaks about -- is
 * the INVITING party, read at the accept seat. */
function inviterIsTheHelper(overrides: Partial<LinkageTerms>): LinkageTerms {
  return {
    ...getDefaultLinkageTerms("Inviter", inferMetadata(LINKAGE_COLUMNS, [])),
    output: { expectsOutput: false, shareWithPartner: true },
    payload: { send: [{ name: "risk_score" }], receive: [] },
    ...overrides,
  };
}

/** The same shape mirrored: the ACCEPTING party is the helper, which is what
 * the seat where this party proposes its own terms reads. */
function acceptorIsTheHelper(overrides: Partial<LinkageTerms>): LinkageTerms {
  return {
    ...getDefaultLinkageTerms("Inviter", inferMetadata(LINKAGE_COLUMNS, [])),
    output: { expectsOutput: true, shareWithPartner: false },
    payload: { send: [], receive: [{ name: "program_outcome" }] },
    ...overrides,
  };
}

describe("the own-membership consent pair", () => {
  test("holds one basis and two sentences, neither standing in for the other", () => {
    // Both halves are the run's rather than the partner's: one is intrinsic to
    // the match and the other is suppressed at the wire, and neither asks for
    // the partner's cooperation.
    expect(CONSENT_FACTS.partnerLearnsOwnMembership.basis).toBe("enforced");
    expect(CONSENT_FACTS.partnerOwnMembershipWithheld.basis).toBe("enforced");
    const disclosure = CONSENT_FACTS.partnerLearnsOwnMembership.note;
    const withheld = CONSENT_FACTS.partnerOwnMembershipWithheld.note;
    expect(disclosure).toBeTruthy();
    expect(withheld).toBeTruthy();
    expect(withheld).not.toBe(disclosure);
  });

  test("stands beside a partner's No with no caveat of its own", () => {
    // The membership sentence is the one line under a partner's No, whose
    // receipt fact is the run's and has no note.
    expect(CONSENT_FACTS.partnerReceivesNoResult.basis).toBe("enforced");
    expect(CONSENT_FACTS.partnerReceivesNoResult).not.toHaveProperty("note");
  });

  test("states a disclosure in one sentence and its absence in the other", () => {
    // The whole point of the pair: a reader whose partner is left blind must
    // not be told the partner learns its own records' membership, and a reader
    // whose partner does learn it must not be told the exchange withholds it.
    expect(CONSENT_FACTS.partnerLearnsOwnMembership.note).toBe(
      "Your partner learns which of its own records are in your data.",
    );
    expect(CONSENT_FACTS.partnerOwnMembershipWithheld.note).toContain(
      "never sent which of its own records are in your data",
    );
    // And the withheld sentence puts the withholding on the exchange rather
    // than on the software the partner runs, which is what its enforced basis
    // claims.
    expect(CONSENT_FACTS.partnerOwnMembershipWithheld.note).toContain(
      "The exchange enforces this whatever software your partner runs",
    );
  });

  test("is picked by the run's own verdict on the inviting party's half", () => {
    // The false branch: a cascade returns the helper its matched positions as
    // the rounds go, so the disclosure sentence is the accurate one.
    const exchanged = inviterIsTheHelper({ linkageStrategy: "cascade" });
    expect(withholdsInviterAssociationTable(exchanged)).toBe(false);
    expect(
      summarizeInvitation({ linkageTerms: exchanged }).inviterTableWithheld,
    ).toBe(false);

    // The true branch: single-pass, and the inviting party declares no column
    // of its own to send, so it needs nothing back and is sent nothing.
    const suppressed = inviterIsTheHelper({
      linkageStrategy: "single-pass",
      payload: { send: [], receive: [] },
    });
    expect(withholdsInviterAssociationTable(suppressed)).toBe(true);
    expect(
      summarizeInvitation({ linkageTerms: suppressed }).inviterTableWithheld,
    ).toBe(true);
  });

  test("is picked by the mirrored verdict where the accepting party is the helper", () => {
    // The seat proposing its own terms reads the other half's verdict for the
    // same pair of sentences, so both branches are measured there too.
    const exchanged = acceptorIsTheHelper({ linkageStrategy: "cascade" });
    expect(withholdsAcceptorAssociationTable(exchanged)).toBe(false);
    expect(
      summarizeInvitation({ linkageTerms: exchanged }).acceptorTableWithheld,
    ).toBe(false);

    const suppressed = acceptorIsTheHelper({
      linkageStrategy: "single-pass",
      payload: { send: [], receive: [] },
    });
    expect(withholdsAcceptorAssociationTable(suppressed)).toBe(true);
    expect(
      summarizeInvitation({ linkageTerms: suppressed }).acceptorTableWithheld,
    ).toBe(true);
  });

  test("says at the self-authored seat where a partner disclosing anyway lands", () => {
    // That seat's verdict reads the partner's DECLARED payload direction, and a
    // partner config with no payload block passes compatibility while its
    // metadata still discloses a column. The run refuses that pair on both
    // parties before the linkage round, so the sentence promises the stop
    // rather than a later catch, and the fact sits in the enforced register
    // beside its sibling.
    const fact = CONSENT_FACTS.partnerOwnMembershipWithheldSelfAuthored;
    expect(fact.basis).toBe("enforced");
    expect(fact.note).not.toContain(
      "Alcove cannot stop your partner from receiving the result",
    );
    expect(fact.note).toContain(
      "the exchange is refused for both parties before the match starts",
    );
    // And not the reading where that half moves before the run stops.
    expect(fact.note).not.toContain("while the exchange runs");
    const basisComment = factBasisComment(
      "partnerOwnMembershipWithheldSelfAuthored",
    );
    expect(basisComment).toContain(
      "refuses BOTH parties before the linkage round",
    );
    expect(basisComment).not.toContain("after the exchange");
    // A restatement for its own seat, not a copy of the sibling's sentence.
    expect(fact.note).not.toContain(
      CONSENT_FACTS.partnerOwnMembershipWithheld.note,
    );
  });

  test("lists every self-authored restatement in the set that excludes them", () => {
    // A fact added for this seat and left out of the set is one the acceptance
    // coverage checks would then demand of a prompt that cannot state it, so
    // the naming convention the set's documentation states is checked here
    // rather than remembered.
    const named = Object.keys(CONSENT_FACTS).filter((id) =>
      id.endsWith("SelfAuthored"),
    );
    expect(named.length).toBeGreaterThan(0);
    expect([...SELF_AUTHORED_EXCHANGE_FACTS].sort()).toEqual(named.sort());
  });

  test("is picked at the seat reading terms it wrote itself", () => {
    // A party that authored its own configuration reads the same pair off its
    // own document, where the helper is simply its partner.
    const exchanged = acceptorIsTheHelper({ linkageStrategy: "cascade" });
    expect(withholdsPartnerAssociationTable(exchanged)).toBe(false);

    const suppressed = acceptorIsTheHelper({
      linkageStrategy: "single-pass",
      payload: { send: [], receive: [] },
    });
    expect(withholdsPartnerAssociationTable(suppressed)).toBe(true);

    // Requesting a column from the partner is what makes the partner a helper
    // that needs its half back, so the run returns it.
    expect(
      withholdsPartnerAssociationTable(
        acceptorIsTheHelper({ linkageStrategy: "single-pass" }),
      ),
    ).toBe(false);
    // And an absent request binds the partner to nothing, so it is treated as
    // disclosure rather than as an empty declaration.
    expect(
      withholdsPartnerAssociationTable(
        acceptorIsTheHelper({
          linkageStrategy: "single-pass",
          payload: { send: [] },
        }),
      ),
    ).toBe(false);
  });

  test("withholds no table on count-only terms declaring single-pass", () => {
    // A count-only run takes the cascade's rounds and has no association
    // table to withhold, so every seat's verdict is false on the shape that
    // is true under psi.
    const shape = {
      linkageStrategy: "single-pass" as const,
      payload: { send: [], receive: [] },
    };
    const acceptorHelper = {
      ...acceptorIsTheHelper(shape),
      algorithm: "psi-c" as const,
    };
    const inviterHelper = {
      ...inviterIsTheHelper(shape),
      algorithm: "psi-c" as const,
    };
    expect(withholdsAcceptorAssociationTable(acceptorIsTheHelper(shape))).toBe(
      true,
    );
    expect(withholdsAcceptorAssociationTable(acceptorHelper)).toBe(false);
    expect(withholdsPartnerAssociationTable(acceptorHelper)).toBe(false);
    expect(withholdsInviterAssociationTable(inviterHelper)).toBe(false);
    expect(
      summarizeInvitation({ linkageTerms: acceptorHelper })
        .acceptorTableWithheld,
    ).toBe(false);
    expect(
      summarizeInvitation({ linkageTerms: inviterHelper }).inviterTableWithheld,
    ).toBe(false);
  });

  test("reads this party's own send out of the verdict at that seat", () => {
    // A document sharing no result with the partner sends nothing whatever it
    // declares, so its own send cannot decide whether the PARTNER's half is
    // withheld -- the acceptance reading refuses that document instead, which
    // is the case this seat does not share.
    const declaringASend = acceptorIsTheHelper({
      linkageStrategy: "single-pass",
      payload: { send: [{ name: "risk_score" }], receive: [] },
    });
    expect(withholdsPartnerAssociationTable(declaringASend)).toBe(true);
    expect(withholdsAcceptorAssociationTable(declaringASend)).toBe(false);
  });
});

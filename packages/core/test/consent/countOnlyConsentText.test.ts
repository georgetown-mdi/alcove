import { describe, expect, test } from "vitest";

import {
  CONSENT_FACTS,
  COUNT_ONLY_DISCLOSURE_STATEMENT,
  PROPOSED_NOT_APPLIED_NOTES,
} from "../../src/consent/consentFacts.ts";
import { parseLinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import {
  COUNT_ONLY_PROBE_TERMS,
  consentRepresentationProbes,
} from "../../src/testing/consent/linkageTermConsentCoverage.ts";
import { summarizeInvitation } from "../../src/consent/invitationSummary.ts";

describe("the count-only consent text", () => {
  test("is one sentence on the count and one on the columns", () => {
    expect(COUNT_ONLY_DISCLOSURE_STATEMENT).toBe(
      "Alcove shows only how many records you have in common, never which ones.",
    );
    expect(CONSENT_FACTS.countOnlyNoPayload).toEqual({
      basis: "enforced",
      note: "No columns are sent in either direction.",
    });
    expect(
      Object.keys(CONSENT_FACTS).filter((id) => id.startsWith("countOnly")),
    ).toEqual(["countOnlyNoPayload"]);
  });

  test("has no proposed-but-not-applied caveat, since the exchange conducts the run", () => {
    // A caveat keyed to the algorithm would state a refusal the exchange does not
    // perform.
    expect(PROPOSED_NOT_APPLIED_NOTES).not.toHaveProperty("psiC");
    expect(
      summarizeInvitation({ linkageTerms: COUNT_ONLY_PROBE_TERMS }).algorithm,
    ).toBe("psi-c");
  });

  test("is measured by the consent-coverage probe on terms a count-only run accepts", () => {
    // The algorithm probe's psi-c side is the shape psi-c admits -- several
    // keys, one with a missing-field condition, no candidate set, no
    // deduplication, and no payload in either direction -- so what the coverage
    // check measures each surface on is a document the algorithm accepts.
    expect(COUNT_ONLY_PROBE_TERMS.algorithm).toBe("psi-c");
    expect(COUNT_ONLY_PROBE_TERMS.linkageKeys).toHaveLength(2);
    expect(
      COUNT_ONLY_PROBE_TERMS.linkageKeys.some(
        (key) => key.condition !== undefined,
      ),
    ).toBe(true);
    expect(COUNT_ONLY_PROBE_TERMS.linkageStrategy).toBe("cascade");
    expect(COUNT_ONLY_PROBE_TERMS.deduplicate).toBe(false);
    expect(COUNT_ONLY_PROBE_TERMS.payload?.send).toEqual([]);
    expect(COUNT_ONLY_PROBE_TERMS.payload?.receive).toEqual([]);

    const algorithmProbe = consentRepresentationProbes().find(
      (probe) => probe.path === "algorithm",
    );
    expect(algorithmProbe).toBeDefined();
    expect(algorithmProbe?.variant).toEqual(
      parseLinkageTerms(COUNT_ONLY_PROBE_TERMS),
    );
  });
});

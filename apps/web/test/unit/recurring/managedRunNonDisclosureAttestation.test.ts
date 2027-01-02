import { describe, expect, test } from "vitest";

import {
  classifyManagedRunFailure,
  managedRunTierFailure,
} from "@recurring/managedRunLaunchModel";

import { deriveManagedFailureTier } from "@psi/managed/managedFailureTiers";
import { statesNothingSent } from "@psi/managed/managedFailureNotice";

import {
  TIER_EVIDENCE_NOW as NOW,
  MANAGED_FAILURE_TIER_EVIDENCE as TIER_EVIDENCE,
} from "../../utils/managedFailureTierEvidence";

import type { ManagedFailureTier } from "@psi/managed/managedFailureTiers";

// Binds the non-disclosure gate to the copy it gates: a tier whose copy tells the
// operator this run stopped before reading the input file and before connecting
// must give way to the generic tier once the data exchange has started, and a
// tier stating nothing about it must keep its own reading and recovery.
//
// The limit: the scan holds only the phrasings it knows. A tier's `sent` line is
// gated by its type, but a cause or step reworded to attest in words the scan
// does not know passes all three sweeps. The mitigation is adding the new
// phrasing to the scan when the copy changes.

/** Every tier: the evidence is exhaustive over the union by its own type. */
const TIERS = Object.keys(TIER_EVIDENCE) as Array<ManagedFailureTier>;

/** The phrasings today's copy uses to attest what this run disclosed. Matched
 * against a tier's whole rendered copy, so a phrase must be specific enough not
 * to fire on a tier that only mentions the device -- the unexplained tier's
 * "nothing on this device explains why" is not an attestation. */
const NON_DISCLOSURE_PHRASES: ReadonlyArray<RegExp> = [
  /nothing left this device/i,
  /none of your records left this device/i,
  /nothing was exchanged/i,
  /partner was not contacted/i,
  /stopped before (reading|connecting)/i,
  /no linkage key or payload was sent/i,
  /before anything was sent/i,
  /nothing was sent/i,
  /before any of your data was sent/i,
];

function attestsNonDisclosure(copy: string): boolean {
  return NON_DISCLOSURE_PHRASES.some((phrase) => phrase.test(copy));
}

/** What an operator reads for a tier: its alert state's title and message.
 * Resolved from the classified state itself, never from the declaration under
 * test. */
function copyForTier(tier: ManagedFailureTier): string {
  const [stamped, local] = TIER_EVIDENCE[tier];
  const failure = managedRunTierFailure(tier, stamped, local, NOW);
  return `${failure.title} ${failure.message}`;
}

/** Classify one tier's evidence at a phase boundary, with a live error that
 * has no benign reading of its own, so the record's tier is what decides. */
function classifyAt(
  tier: ManagedFailureTier,
  dataExchangeStarted: boolean,
): string {
  const [stamped, local] = TIER_EVIDENCE[tier];
  return classifyManagedRunFailure(
    new Error("data channel dropped"),
    { atLaunch: stamped, afterRun: stamped },
    local,
    NOW,
    dataExchangeStarted,
  ).kind;
}

describe("the non-disclosure gate is bound to the copy it gates", () => {
  test("each tier's copy attests exactly where the tier says it does", () => {
    for (const tier of TIERS)
      expect(tier !== "none" && statesNothingSent(tier), tier).toBe(
        attestsNonDisclosure(copyForTier(tier)),
      );
  });

  test("a tier gives way past the data-exchange boundary exactly when it attests", () => {
    for (const tier of TIERS) {
      const attests = attestsNonDisclosure(copyForTier(tier));
      const before = classifyAt(tier, false);
      const past = classifyAt(tier, true);
      // Gated means the boundary replaced the tier with the generic transport
      // reading; the tiers that render that copy already are unchanged by it.
      expect(past !== before && past === "transport", tier).toBe(attests);
    }
  });

  test("a stale partner terms refusal past the boundary shows the generic copy", () => {
    // A later run that failed mid-data-exchange and lost its own stamp leaves
    // the earlier refusal as the record's tier.
    const [stale] = TIER_EVIDENCE["partner-refused-terms"];
    const failure = classifyManagedRunFailure(
      new Error("data channel dropped"),
      { atLaunch: stale, afterRun: stale },
      undefined,
      NOW,
      true,
    );
    expect(failure.kind).toBe("transport");
    expect(attestsNonDisclosure(`${failure.title} ${failure.message}`)).toBe(
      false,
    );
  });

  test("each tier's evidence derives to that tier", () => {
    // The fixtures above are only as good as the tiers they reach: a fixture that
    // stopped deriving to its tier would drive the two sweeps through some other
    // tier's copy and gate, and both would still pass.
    for (const tier of TIERS) {
      const [stamped, local] = TIER_EVIDENCE[tier];
      expect(deriveManagedFailureTier(stamped, local, NOW), tier).toBe(tier);
    }
  });
});

import { describe, expect, test } from "vitest";

import { betweenVisitNotice } from "@psi/managed/betweenVisitNotice";
import { managedRunTierFailure } from "@recurring/managedRunLaunchModel";

import {
  MANAGED_FAILURE_TIER_EVIDENCE,
  TIER_EVIDENCE_NOW as NOW,
} from "../../utils/managedFailureTierEvidence";

import type { ManagedFailedTier } from "@psi/managed/managedFailureNotice";

// Which group's notice each failure tier shows, and which scheduled window's
// end notifies of it.

const FIX_HERE = ["You need to do something before the next run", "none"];
const ASK_PARTNER = ["You need to settle something with your partner", "none"];
const RUN_AGAIN = ["The run could not be completed", "retry"];
const NEW_INVITATION = [
  "This exchange may need a fresh invitation",
  "reinvite",
];
const CONFIRM = [
  "This run failed and needs you to check with your partner",
  "confirm",
];

const TIERS: Record<
  ManagedFailedTier,
  [group: Array<string>, notified: Array<"failed" | "missed">]
> = {
  input: [FIX_HERE, ["failed"]],
  "terms-shortfall": [FIX_HERE, ["failed"]],
  "too-large": [FIX_HERE, ["failed"]],
  "terms-change": [FIX_HERE, ["failed"]],
  "turn-provider-credential": [FIX_HERE, ["failed"]],
  "custody-unreadable": [FIX_HERE, []],
  "partner-set-too-large": [ASK_PARTNER, ["failed"]],
  "partner-refused-set": [ASK_PARTNER, ["failed"]],
  "partner-refused-terms": [ASK_PARTNER, ["failed"]],
  "partner-refused-certificate": [ASK_PARTNER, ["failed"]],
  "partner-channel-not-reliable": [ASK_PARTNER, ["failed"]],
  "refused-partner-certificate": [ASK_PARTNER, ["failed"]],
  "partner-stopped-signing": [ASK_PARTNER, ["failed"]],
  "partner-protocol-refusal": [ASK_PARTNER, ["failed"]],
  "partner-stop-at-matching-start": [ASK_PARTNER, ["failed"]],
  // The evidence's exchange signs nothing, so running again is the step.
  "signing-identity-missing": [RUN_AGAIN, ["failed"]],
  "partner-stopped-responding": [RUN_AGAIN, []],
  "shard-stalled": [RUN_AGAIN, []],
  transport: [RUN_AGAIN, []],
  missed: [RUN_AGAIN, []],
  expired: [NEW_INVITATION, []],
  storage: [NEW_INVITATION, []],
  "partner-storage": [NEW_INVITATION, ["failed", "missed"]],
  "partial-rotation": [NEW_INVITATION, ["missed"]],
  imported: [NEW_INVITATION, ["missed"]],
  unexplained: [CONFIRM, ["failed"]],
};

describe("a failure's notice", () => {
  test.each(Object.entries(TIERS))(
    "%s shows its group's title and controls, and the notification says the same",
    (name, [[title, recovery], notified]) => {
      const tier = name as ManagedFailedTier;
      const [record, local] = MANAGED_FAILURE_TIER_EVIDENCE[tier];
      const alert = managedRunTierFailure(tier, record, local, NOW);
      expect([alert.title, alert.recovery]).toEqual([title, recovery]);
      for (const disposition of ["failed", "missed"] as const) {
        const notice = betweenVisitNotice({
          record,
          local,
          caughtUpMisses: 0,
          disposition,
          now: NOW,
        });
        expect(notice?.kind === tier, disposition).toBe(
          notified.includes(disposition),
        );
        if (notice?.kind !== tier) continue;
        expect(notice.title).toBe(title);
        expect(notice.tag).toBe(`${record.id}|${tier}`);
        const [label, said] = notice.body.split(/: (.*)/s);
        expect(label).toBe(record.label);
        expect(alert.message.startsWith(said)).toBe(true);
      }
    },
  );
});

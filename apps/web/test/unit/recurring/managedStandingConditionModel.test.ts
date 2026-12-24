import { describe, expect, test } from "vitest";
import { generateSharedSecret } from "@alcove/connection-settings/connection";

import {
  STANDING_CONDITION_CLEAR_LABEL,
  managedStandingConditionView,
} from "@recurring/managedStandingConditionModel";
import {
  composeManagedFailureConfirmation,
  routeConfirmationReply,
} from "@psi/managed/managedFailureConfirmation";

import { STORAGE_FAILURE_TITLE } from "@psi/managed/managedFailureCopy";

import { managedRecordFixture as record } from "../../utils/managedRecordFixture";

import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { ManagedLocalState } from "@psi/managed/managedLocalState";

// The standing condition's own surface, tested in Node: it renders off the
// condition rather than off the last run, so a record whose last run was a no-show
// or a success still states what nobody has answered -- and which clearance
// applies, since the tiers the record already explains get no attack checklist.

const RAISED_AT = "2026-07-10T09:00:00.000Z";
const LATER_AT = "2026-07-12T09:00:00.000Z";
const NOW = Date.parse("2026-07-14T09:00:00.000Z");

describe("managedStandingConditionView", () => {
  test("a record holding no condition renders nothing", () => {
    expect(
      managedStandingConditionView(
        record({ lastRun: { at: LATER_AT, outcome: "missed" } }),
        undefined,
        NOW,
      ),
    ).toBeUndefined();
  });

  test("an unexplained handshake failure routes clearance through the gate", () => {
    const view = managedStandingConditionView(
      record({
        lastRun: { at: LATER_AT, outcome: "missed" },
        standingCondition: { since: RAISED_AT, kind: "auth" },
      }),
      undefined,
      NOW,
    );
    expect(view?.clearance).toBe("confirmation");
    expect(view?.message).toMatch(/could not verify your partner/);
    // It states that the runs after it clear nothing, so the operator does not
    // take a green run as the all-clear.
    expect(view?.message).toMatch(
      /an ordinary problem on their side, or a sign someone is interfering\. Confirm with your partner before you re-invite\. A later run, even a successful one, does not clear this\.$/,
    );
    expect(view?.message).not.toMatch(/still here/);
  });

  test("a persist failure gets the re-invite recovery and no attack checklist", () => {
    const view = managedStandingConditionView(
      record({
        lastRun: { at: LATER_AT, outcome: "missed" },
        standingCondition: { since: RAISED_AT, kind: "storage" },
      }),
      undefined,
      NOW,
    );
    expect(view?.title).toBe(STORAGE_FAILURE_TITLE);
    expect(view?.clearance).toBe("acknowledge");
    expect(view?.message).toMatch(/Re-invite your partner to reconnect\.$/);
    expect(view?.message).not.toMatch(/does not clear this/);
    expect(view?.reinvite).toBeUndefined();
  });

  test("a persist failure a later failed handshake keeps past a success says a later run does not clear it", () => {
    const auth = {
      at: LATER_AT,
      outcome: "failed",
      failureKind: "auth",
    } as const;
    const view = managedStandingConditionView(
      record({
        lastRun: auth,
        recentRuns: [
          auth,
          { at: RAISED_AT, outcome: "failed", failureKind: "storage" },
        ],
        standingCondition: { since: RAISED_AT, kind: "storage" },
      }),
      undefined,
      NOW,
    );
    expect(view?.title).toBe(STORAGE_FAILURE_TITLE);
    expect(view?.message).toMatch(
      /Re-invite your partner to reconnect\. A later run, even a successful one, does not clear this\.$/,
    );
  });

  describe("this device's failed save", () => {
    const failedSave = {
      at: RAISED_AT,
      outcome: "failed",
      failureKind: "storage",
    } as const;
    const storage = (overrides: Partial<ManagedExchangeRecord> = {}) =>
      record({
        lastRun: { ...failedSave, nextRunHeals: true },
        standingCondition: { since: RAISED_AT, kind: "storage" },
        ...overrides,
      });

    test("names the next run where the failed save recorded that it can reach the partner", () => {
      const view = managedStandingConditionView(storage(), undefined, NOW);
      expect(view?.message).toMatch(
        /Your partner saved the new secret and kept the one that run used, so the next run can still reach them\. If runs keep missing your partner or stopping, re-invite your partner\. Once a later run succeeds, you are both on the new secret and this alert clears itself\.$/,
      );
      expect(view?.reinvite).toBe("if-runs-keep-failing");
      expect(view?.clearance).toBe("acknowledge");
    });

    test("says the next run may reach the partner where an inviter's failed save recorded nothing of what the partner kept", () => {
      const view = managedStandingConditionView(
        storage({ side: "inviter", lastRun: failedSave }),
        undefined,
        NOW,
      );
      expect(view?.message).toMatch(
        /Your partner may still have the secret that run used, so the next run may still reach them\. If runs keep missing your partner or stopping, re-invite your partner\. Once a later run succeeds, you are both on the new secret and this alert clears itself\.$/,
      );
      expect(view?.reinvite).toBe("if-runs-keep-failing");
      expect(view?.clearance).toBe("acknowledge");
    });

    test("says the next run can reach the partner once an inviter's second failed save recorded that it kept the secret", () => {
      const second = {
        ...failedSave,
        at: LATER_AT,
        nextRunHeals: true,
      } as const;
      const view = managedStandingConditionView(
        storage({
          side: "inviter",
          lastRun: second,
          recentRuns: [second, failedSave],
        }),
        undefined,
        NOW,
      );
      expect(view?.message).toMatch(/the next run can still reach them/);
      expect(view?.message).not.toMatch(/may still/);
    });

    test("names the re-invite where an inviter's handshake failed closed after an unmarked failed save", () => {
      const auth = {
        at: LATER_AT,
        outcome: "failed",
        failureKind: "auth",
      } as const;
      const view = managedStandingConditionView(
        storage({
          side: "inviter",
          lastRun: auth,
          recentRuns: [auth, failedSave],
        }),
        undefined,
        NOW,
      );
      expect(view?.message).toMatch(/Re-invite your partner to reconnect\./);
      expect(view?.reinvite).toBeUndefined();
    });

    test("names the re-invite on an acceptor whose failed save is unmarked", () => {
      const view = managedStandingConditionView(
        storage({ side: "acceptor", lastRun: failedSave }),
        undefined,
        NOW,
      );
      expect(view?.message).toMatch(/Re-invite your partner to reconnect\./);
      expect(view?.reinvite).toBeUndefined();
    });

    test("names the clear where a second failed save after it keeps it past a success", () => {
      const second = {
        ...failedSave,
        at: LATER_AT,
        nextRunHeals: true,
      } as const;
      const view = managedStandingConditionView(
        storage({
          lastRun: second,
          recentRuns: [second, { ...failedSave, nextRunHeals: true }],
        }),
        undefined,
        NOW,
      );
      expect(view?.message).toMatch(
        /Once a later run succeeds, you are both on the new secret and you can clear this\.$/,
      );
      expect(view?.reinvite).toBe("if-runs-keep-failing");
    });

    test("keeps naming the next run across a later visit's no-show", () => {
      const view = managedStandingConditionView(
        storage({
          lastRun: { at: LATER_AT, outcome: "missed" },
          recentRuns: [
            { at: LATER_AT, outcome: "missed" },
            { ...failedSave, nextRunHeals: true },
          ],
        }),
        undefined,
        NOW,
      );
      expect(view?.message).toMatch(/the next run can still reach them/);
      expect(view?.reinvite).toBe("if-runs-keep-failing");
    });

    test("names the re-invite once a handshake after it failed closed", () => {
      const view = managedStandingConditionView(
        storage({
          lastRun: { at: LATER_AT, outcome: "failed", failureKind: "auth" },
          recentRuns: [
            { at: LATER_AT, outcome: "failed", failureKind: "auth" },
            { ...failedSave, nextRunHeals: true },
          ],
        }),
        undefined,
        NOW,
      );
      expect(view?.message).toMatch(/Re-invite your partner to reconnect\./);
      expect(view?.reinvite).toBeUndefined();
    });

    test("on a record an earlier version left beside a success, says a run since then succeeded", () => {
      const view = managedStandingConditionView(
        storage({
          lastRun: { at: LATER_AT, outcome: "succeeded" },
          recentRuns: [
            { at: LATER_AT, outcome: "succeeded" },
            { ...failedSave, nextRunHeals: true },
          ],
        }),
        undefined,
        NOW,
      );
      expect(view?.message).toMatch(
        /A run since then succeeded, so you and your partner are on the same secret again, and you can clear this\.$/,
      );
      expect(view?.reinvite).toBe("none");
      expect(view?.clearance).toBe("acknowledge");
    });

    test("on a record an earlier version left beside a success, names the re-invite once a handshake after it failed closed", () => {
      const succeeded = { at: LATER_AT, outcome: "succeeded" } as const;
      const auth = {
        at: "2026-07-13T09:00:00.000Z",
        outcome: "failed",
        failureKind: "auth",
      } as const;
      const view = managedStandingConditionView(
        storage({
          lastRun: auth,
          recentRuns: [auth, succeeded, { ...failedSave, nextRunHeals: true }],
        }),
        undefined,
        NOW,
      );
      expect(view?.message).not.toMatch(/same secret again/);
      expect(view?.message).toMatch(
        /Re-invite your partner to reconnect\. A later run, even a successful one, does not clear this\.$/,
      );
      expect(view?.reinvite).toBeUndefined();
    });

    test("names the re-invite where a handshake failed closed before the success", () => {
      const auth = {
        at: "2026-07-11T09:00:00.000Z",
        outcome: "failed",
        failureKind: "auth",
      } as const;
      const succeeded = { at: LATER_AT, outcome: "succeeded" } as const;
      const view = managedStandingConditionView(
        storage({
          lastRun: succeeded,
          recentRuns: [succeeded, auth, { ...failedSave, nextRunHeals: true }],
        }),
        undefined,
        NOW,
      );
      expect(view?.message).not.toMatch(/same secret again/);
      expect(view?.message).toMatch(
        /Re-invite your partner to reconnect\. A later run, even a successful one, does not clear this\.$/,
      );
      expect(view?.reinvite).toBeUndefined();
    });
  });

  test("a restore since the last success explains a standing handshake failure", () => {
    const restored: ManagedLocalState = {
      imported: { importedAt: "2026-07-09T00:00:00.000Z" },
    };
    const view = managedStandingConditionView(
      record({
        lastRun: { at: LATER_AT, outcome: "missed" },
        standingCondition: { since: RAISED_AT, kind: "auth" },
      }),
      restored,
      NOW,
    );
    expect(view?.clearance).toBe("acknowledge");
    expect(view?.title).toBe(
      "This exchange was restored from a backup or key file",
    );
    expect(view?.message).toContain(
      "this restored copy may have an older secret. Re-invite your partner.",
    );
    expect(view?.message).not.toMatch(/rotated past/);
  });

  test("the copy names the condition's instant, not the last run's", () => {
    const view = managedStandingConditionView(
      record({
        lastRun: { at: LATER_AT, outcome: "missed" },
        standingCondition: { since: RAISED_AT, kind: "auth" },
      }),
      undefined,
      NOW,
    );
    const raisedYear = new Date(RAISED_AT).getFullYear().toString();
    expect(view?.message).toContain(raisedYear);
    // The no-show instant falls on a different day, and the copy names one run.
    expect(view?.message.match(/A run on /g)).toHaveLength(1);
  });

  describe("the partner's failed save", () => {
    const previousSecret = generateSharedSecret();
    const partnerStorage = (overrides: Partial<ManagedExchangeRecord> = {}) =>
      record({
        side: "acceptor",
        lastRun: { at: LATER_AT, outcome: "missed" },
        standingCondition: { since: RAISED_AT, kind: "partner-storage" },
        previousSharedSecret: previousSecret,
        ...overrides,
      });

    test("names the next run while the record holds a previous secret it would offer", () => {
      const view = managedStandingConditionView(
        partnerStorage(),
        undefined,
        NOW,
      );
      expect(view?.message).toMatch(
        /This device kept the earlier secret your partner has, so the next run can still reach them\. If runs keep missing your partner or stopping, ask your partner to re-invite you\. Once a later run succeeds, you are both on the new secret and this alert clears itself\.$/,
      );
      expect(view?.message).not.toMatch(/does not clear this/);
      expect(view?.reinvite).toBe("if-runs-keep-failing");
      expect(view?.clearance).toBe("acknowledge");
    });

    test.each([
      ["holds no previous secret", { previousSharedSecret: undefined }],
      [
        "holds one that expired",
        { previousExpires: "2026-07-13T09:00:00.000Z" },
      ],
      ["is the inviter's over WebRTC", { side: "inviter" as const }],
    ])("names the re-invite where the record %s", (_case, overrides) => {
      const view = managedStandingConditionView(
        partnerStorage(overrides),
        undefined,
        NOW,
      );
      expect(view?.message).toMatch(
        /Scheduled runs keep running but cannot reach your partner, and running the exchange again cannot either\. Re-invite your partner to reconnect\.$/,
      );
      expect(view?.reinvite).toBeUndefined();
    });

    test("says a run since then succeeded and offers no re-invite on a record no run's write cleared", () => {
      const view = managedStandingConditionView(
        partnerStorage({
          previousSharedSecret: undefined,
          lastRun: { at: LATER_AT, outcome: "missed" },
          recentRuns: [
            { at: LATER_AT, outcome: "missed" },
            { at: "2026-07-11T09:00:00.000Z", outcome: "succeeded" },
          ],
        }),
        undefined,
        NOW,
      );
      expect(view?.message).toMatch(
        /A run since then succeeded, so you and your partner are on the same secret again, and you can clear this\.$/,
      );
      expect(view?.reinvite).toBe("none");
      expect(view?.clearance).toBe("acknowledge");
    });

    test.each([
      ["a failed save on this device", "storage" as const],
      ["a failed-closed handshake", "auth" as const],
    ])(
      "does not read a success after %s as settling it",
      (_case, failureKind) => {
        const between = {
          at: "2026-07-11T09:00:00.000Z",
          outcome: "failed",
          failureKind,
        } as const;
        const succeeded = { at: LATER_AT, outcome: "succeeded" } as const;
        const runs = { lastRun: succeeded, recentRuns: [succeeded, between] };
        const kept = managedStandingConditionView(
          partnerStorage(runs),
          undefined,
          NOW,
        );
        expect(kept?.message).not.toMatch(/same secret again/);
        expect(kept?.message).not.toMatch(/clears itself/);
        expect(kept?.message).toMatch(
          /This device kept the earlier secret your partner has, so the next run can still reach them\..* A later run, even a successful one, does not clear this\.$/,
        );
        expect(kept?.reinvite).toBe("if-runs-keep-failing");
        const notKept = managedStandingConditionView(
          partnerStorage({ ...runs, previousSharedSecret: undefined }),
          undefined,
          NOW,
        );
        expect(notKept?.message).not.toMatch(/same secret again/);
        expect(notKept?.message).toMatch(
          /Re-invite your partner to reconnect\. A later run, even a successful one, does not clear this\.$/,
        );
        expect(notKept?.reinvite).toBeUndefined();
      },
    );

    test.each([
      ["kept", {}],
      ["not kept", { previousSharedSecret: undefined }],
    ])(
      "does not say it clears itself where the operator answered a possible compromise, secret %s",
      (_case, overrides) => {
        const view = managedStandingConditionView(
          partnerStorage({
            ...overrides,
            standingCondition: {
              since: RAISED_AT,
              kind: "partner-storage",
              response: { kind: "compromise", at: LATER_AT },
            },
          }),
          undefined,
          NOW,
        );
        expect(view?.message).not.toMatch(/clears itself/);
        expect(view?.message).toMatch(
          /A later run, even a successful one, does not clear this\.$/,
        );
      },
    );
  });

  test("the acknowledge control's label is short and states what the click does", () => {
    expect(STANDING_CONDITION_CLEAR_LABEL).toBe("Clear this");
  });
});

describe("the gate the confirmation clearance presents", () => {
  test("a confirmed partner-side failure clears, and anything else does not", () => {
    // The clearance reuses the documented two-outcome gate rather than a second
    // one of its own, so the two surfaces route a reply identically.
    expect(routeConfirmationReply("confirmed-partner-failure")).toBe(
      "reinvite",
    );
    expect(routeConfirmationReply("does-not-add-up")).toBe(
      "compromise-response",
    );
  });

  test("the forwardable message asks about the run that raised the condition", () => {
    const withCondition = record({
      lastRun: { at: LATER_AT, outcome: "missed" },
      standingCondition: { since: RAISED_AT, kind: "auth" },
    });
    const raised = record({
      lastRun: { at: RAISED_AT, outcome: "failed", failureKind: "auth" },
    });
    expect(composeManagedFailureConfirmation(withCondition).message).toBe(
      composeManagedFailureConfirmation(raised).message,
    );
  });

  test("its confirming label states the attestation, not that a reply arrived", () => {
    // The click this label sits on clears the condition and puts a fresh secret on
    // the out-of-band channel, so the label has to name what the operator is
    // attesting to: a real failure on the partner's own side.
    const confirmation = composeManagedFailureConfirmation(record());
    expect(confirmation.confirmedOption).toBe(
      "Partner confirmed their own failure",
    );
    expect(confirmation.doesNotAddUpOption).toBe("Something does not add up");
  });
});

import { describe, expect, test, vi } from "vitest";

import {
  NO_PARTNER_REINVITE_VIEW,
  PARTNER_REINVITE_FAILED,
  partnerReinviteViewAfterCancel,
  partnerReinviteViewAtTakeStart,
  takePartnerReinviteInView,
} from "@recurring/partnerReinviteModel";
import { ManagedExchangeLockUnavailableError } from "@psi/managed/managedExchangeLock";

import type {
  PartnerReinviteView,
  PendingSigningChange,
} from "@recurring/partnerReinviteModel";
import type { PartnerReinviteResult } from "@psi/managed/managedReinviteAcceptDriver";

const CHANGE: PendingSigningChange = {
  encoded: "the-invitation",
  held: "held-fingerprint",
  stated: "stated-fingerprint",
};

const SIGNING_CHANGE: PartnerReinviteResult = {
  kind: "signing-change",
  ...CHANGE,
};

const TAKEN = {
  kind: "taken",
  record: { expires: undefined },
  keptSettings: [],
  partnerPin: "replaced",
} as unknown as PartnerReinviteResult;

const PENDING_VIEW: PartnerReinviteView = {
  pending: CHANGE,
  notice: undefined,
};

describe("a pending signing change", () => {
  test("a signing change is held as pending and spends the pasted text", async () => {
    const take = vi.fn().mockResolvedValue(SIGNING_CHANGE);

    const end = await takePartnerReinviteInView({
      take,
      view: NO_PARTNER_REINVITE_VIEW,
      input: "pasted",
      afterStop: false,
    });

    expect(take).toHaveBeenCalledWith("pasted", {
      lock: { ifAvailable: true },
    });
    expect(end.view.pending).toEqual(CHANGE);
    expect(end.clearInput).toBe(true);
    expect(end.changed).toBe(false);
  });

  test("a stop-and-take with a change pending takes its invitation with the confirmed change", async () => {
    const take = vi.fn().mockResolvedValue(TAKEN);

    const end = await takePartnerReinviteInView({
      take,
      view: PENDING_VIEW,
      input: "",
      afterStop: true,
      confirmed: PENDING_VIEW.pending,
    });

    expect(take).toHaveBeenCalledWith("the-invitation", {
      lock: {},
      confirmedSigningChange: {
        held: "held-fingerprint",
        stated: "stated-fingerprint",
      },
    });
    expect(end.changed).toBe(true);
    expect(end.view.pending).toBeUndefined();
    expect(end.view.notice?.kind).toBe("taken");
  });

  test("a confirm whose take fails keeps the confirmation, and a second confirm can succeed", async () => {
    const take = vi
      .fn()
      .mockRejectedValueOnce(new ManagedExchangeLockUnavailableError("x"))
      .mockResolvedValueOnce(TAKEN);

    const failed = await takePartnerReinviteInView({
      take,
      view: partnerReinviteViewAtTakeStart(PENDING_VIEW),
      input: "",
      afterStop: false,
      confirmed: PENDING_VIEW.pending,
    });

    expect(failed.view.pending).toEqual(CHANGE);
    expect(failed.view.notice?.kind).toBe("failed");
    expect(failed.lockRefused).toBe(true);
    expect(failed.changed).toBe(false);

    const second = await takePartnerReinviteInView({
      take,
      view: partnerReinviteViewAtTakeStart(failed.view),
      input: "",
      afterStop: false,
      confirmed: failed.view.pending,
    });

    expect(take).toHaveBeenLastCalledWith("the-invitation", {
      lock: { ifAvailable: true },
      confirmedSigningChange: {
        held: "held-fingerprint",
        stated: "stated-fingerprint",
      },
    });
    expect(second.view.pending).toBeUndefined();
    expect(second.changed).toBe(true);
  });

  test("a failure of another kind states the generic failure beside the confirmation", async () => {
    const end = await takePartnerReinviteInView({
      take: vi.fn().mockRejectedValue(new Error("boom")),
      view: PENDING_VIEW,
      input: "",
      afterStop: false,
      confirmed: PENDING_VIEW.pending,
    });

    expect(end.view.pending).toEqual(CHANGE);
    expect(end.view.notice).toEqual({
      kind: "failed",
      message: PARTNER_REINVITE_FAILED,
    });
    expect(end.lockRefused).toBe(false);
  });

  test("a take start drops the notice and keeps the pending change", () => {
    expect(
      partnerReinviteViewAtTakeStart({
        pending: CHANGE,
        notice: { kind: "failed", message: "x" },
      }),
    ).toEqual(PENDING_VIEW);
  });

  test("a result for another invitation replaces the pending change", async () => {
    const end = await takePartnerReinviteInView({
      take: vi.fn().mockResolvedValue({ kind: "expired" }),
      view: PENDING_VIEW,
      input: "other",
      afterStop: false,
    });

    expect(end.view).toEqual({
      pending: undefined,
      notice: { kind: "expired" },
    });
  });

  test("cancel clears the pending change", () => {
    expect(partnerReinviteViewAfterCancel()).toEqual(NO_PARTNER_REINVITE_VIEW);
  });
});

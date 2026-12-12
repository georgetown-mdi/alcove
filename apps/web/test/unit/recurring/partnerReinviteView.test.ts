import { describe, expect, test, vi } from "vitest";

import {
  NO_PARTNER_REINVITE_VIEW,
  PARTNER_REINVITE_FAILED,
  PARTNER_REINVITE_KEEPS_PIN_NOTE,
  PARTNER_REINVITE_SIGNING_CHANGE_CONFIRM,
  PARTNER_REINVITE_SIGNING_CHANGE_TEXT,
  PARTNER_REINVITE_SIGNING_CHANGE_UNSIGNED_CONFIRM,
  PARTNER_REINVITE_SIGNING_CHANGE_UNSIGNED_TEXT,
  partnerReinviteKeepsPinNote,
  partnerReinviteSigningChangeConfirmLabel,
  partnerReinviteSigningChangeText,
  partnerReinviteStopLabel,
  partnerReinviteViewAfterCancel,
  partnerReinviteViewAfterEdit,
  partnerReinviteViewAtTakeStart,
  takePartnerReinviteInView,
} from "@recurring/partnerReinviteModel";
import {
  STOP_RUN_AND_REPLACE_FINGERPRINT_LABEL,
  STOP_RUN_AND_TAKE_REINVITE_LABEL,
  STOP_RUN_AND_UPDATE_FINGERPRINT_LABEL,
} from "@recurring/managedRunHolder";
import { ManagedExchangeLockUnavailableError } from "@psi/managed/managedExchangeLock";
import { composeManagedExchangeFile } from "@psi/managed/managedExchangeRecord";
import { holdsPartnerSigningPin } from "@psi/managed/managedReinviteAccept";
import { managedRecordFixture } from "../../utils/managedRecordFixture";

import type {
  PartnerReinviteView,
  PendingSigningChange,
} from "@recurring/partnerReinviteModel";
import type { PartnerReinviteResult } from "@psi/managed/managedReinviteAcceptDriver";

const HELD_PIN = `${"H".repeat(42)}A`;

function recordSigning(signing: {
  mode: "none" | "certificate";
  partnerFingerprint: string;
}) {
  return managedRecordFixture({
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms: managedRecordFixture().exchangeFile.linkageTerms,
      signing,
    }),
  });
}

const CHANGE: PendingSigningChange = {
  encoded: "the-invitation",
  held: "held-fingerprint",
  stated: "stated-fingerprint",
  storesPin: true,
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

  test("an edit of the invitation field clears the pending change and keeps the notice", () => {
    expect(partnerReinviteViewAfterEdit(PENDING_VIEW)).toEqual(
      NO_PARTNER_REINVITE_VIEW,
    );
    const notice = { kind: "failed", message: "x" } as const;
    expect(partnerReinviteViewAfterEdit({ pending: CHANGE, notice })).toEqual({
      pending: undefined,
      notice,
    });
  });

  test("an edit with nothing pending leaves the view as it is", () => {
    const view: PartnerReinviteView = {
      pending: undefined,
      notice: { kind: "expired" },
    };
    expect(partnerReinviteViewAfterEdit(view)).toBe(view);
  });

  test("the stop control names the fingerprint replacement while a change is pending", () => {
    expect(partnerReinviteStopLabel(PENDING_VIEW)).toBe(
      STOP_RUN_AND_REPLACE_FINGERPRINT_LABEL,
    );
    expect(STOP_RUN_AND_REPLACE_FINGERPRINT_LABEL).toBe(
      "Stop the waiting run and replace the fingerprint",
    );
    expect(partnerReinviteStopLabel(NO_PARTNER_REINVITE_VIEW)).toBe(
      STOP_RUN_AND_TAKE_REINVITE_LABEL,
    );
  });

  test("the stop control names the update of the fingerprint on file where the change stores no pin", () => {
    const unsigned: PartnerReinviteView = {
      pending: { ...CHANGE, storesPin: false },
      notice: undefined,
    };
    expect(partnerReinviteStopLabel(unsigned)).toBe(
      STOP_RUN_AND_UPDATE_FINGERPRINT_LABEL,
    );
    expect(STOP_RUN_AND_UPDATE_FINGERPRINT_LABEL).toBe(
      "Stop the waiting run and update the fingerprint on file",
    );
  });

  test("the confirm control is the replacement where the change stores a pin and the update where it stores none", () => {
    expect(PARTNER_REINVITE_SIGNING_CHANGE_CONFIRM).toBe(
      "Replace the fingerprint and use this invitation",
    );
    expect(PARTNER_REINVITE_SIGNING_CHANGE_UNSIGNED_CONFIRM).toBe(
      "Update the fingerprint on file and use this invitation",
    );
    expect(partnerReinviteSigningChangeConfirmLabel(true)).toBe(
      PARTNER_REINVITE_SIGNING_CHANGE_CONFIRM,
    );
    expect(partnerReinviteSigningChangeConfirmLabel(false)).toBe(
      PARTNER_REINVITE_SIGNING_CHANGE_UNSIGNED_CONFIRM,
    );
  });

  test("the confirmation text says only a pin is replaced where the take stores one", () => {
    expect(partnerReinviteSigningChangeText(true)).toBe(
      PARTNER_REINVITE_SIGNING_CHANGE_TEXT,
    );
    expect(partnerReinviteSigningChangeText(false)).toBe(
      PARTNER_REINVITE_SIGNING_CHANGE_UNSIGNED_TEXT,
    );
    expect(PARTNER_REINVITE_SIGNING_CHANGE_TEXT).toContain(
      "later runs accept only the new one",
    );
    expect(PARTNER_REINVITE_SIGNING_CHANGE_UNSIGNED_TEXT).toContain(
      "Signing is off for this exchange, so using it only updates the " +
        "fingerprint on file, which your partner's next invitation is " +
        "checked against.",
    );
    expect(PARTNER_REINVITE_SIGNING_CHANGE_UNSIGNED_TEXT).not.toContain(
      "accept only",
    );
  });

  test("a signing change on an unsigned exchange is held as pending with the flag", async () => {
    const take = vi.fn().mockResolvedValue({
      ...SIGNING_CHANGE,
      storesPin: false,
    });
    const end = await takePartnerReinviteInView({
      take,
      view: NO_PARTNER_REINVITE_VIEW,
      input: "pasted",
      afterStop: false,
    });
    expect(end.view.pending).toEqual({ ...CHANGE, storesPin: false });
  });
});

describe("the note before taking an invitation that names no signing fingerprint", () => {
  test("is shown where the exchange holds a pin, and states the pin is kept", () => {
    expect(partnerReinviteKeepsPinNote(undefined, true)).toBe(
      "This invitation does not name your partner's signing fingerprint. " +
        "This exchange keeps the one it has on file, so a run stops before " +
        "any records are sent if your partner signs with a different " +
        "identity.",
    );
    expect(PARTNER_REINVITE_KEEPS_PIN_NOTE).toBe(
      partnerReinviteKeepsPinNote(undefined, true),
    );
  });

  test("is not shown where the invitation names a fingerprint, or the exchange holds no pin", () => {
    expect(
      partnerReinviteKeepsPinNote("held-fingerprint", true),
    ).toBeUndefined();
    expect(partnerReinviteKeepsPinNote("other", false)).toBeUndefined();
    expect(partnerReinviteKeepsPinNote(undefined, false)).toBeUndefined();
  });

  test("is not shown where the exchange signs in no mode that checks the pin it holds", () => {
    const none = recordSigning({
      mode: "none",
      partnerFingerprint: HELD_PIN,
    });
    const certificate = recordSigning({
      mode: "certificate",
      partnerFingerprint: HELD_PIN,
    });

    expect(
      partnerReinviteKeepsPinNote(undefined, holdsPartnerSigningPin(none)),
    ).toBeUndefined();
    expect(
      partnerReinviteKeepsPinNote(
        undefined,
        holdsPartnerSigningPin(certificate),
      ),
    ).toBe(PARTNER_REINVITE_KEEPS_PIN_NOTE);
  });
});

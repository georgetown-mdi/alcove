import { describe, expect, test, vi } from "vitest";

import {
  ACCEPT_AS_NEW_EXCHANGE_LABEL,
  savedExchangeDescription,
  savedExchangeName,
  savedExchangeOfferChangeCancelled,
  savedExchangeOfferChosen,
  savedExchangeOfferRead,
  savedExchangeOfferTakeEnded,
  savedExchangeOfferTakeStarted,
  savedExchangeOfferText,
  savedExchangeTakenTitle,
} from "@exchange/savedExchangeOfferModel";
import {
  NO_PARTNER_REINVITE_VIEW,
  takePartnerReinviteInView,
} from "@recurring/partnerReinviteModel";
import { ManagedExchangeLockUnavailableError } from "@psi/managed/managedExchangeLock";
import { PARTNER_REINVITE_HELD_BY_RUN_TEXT } from "@recurring/managedRunHolder";
import { dateTimeLabel } from "@psi/formatting";

import type { PartnerReinviteResult } from "@psi/managed/managedReinviteAcceptDriver";
import type { SavedExchangeOfferState } from "@exchange/savedExchangeOfferModel";

/**
 * The accept page's offer to take an opened webrtc invitation into a saved
 * exchange: what it offers for one match and for several, which exchange a
 * take goes to, the one confirmation a signing change takes, and the end of
 * a take.
 */

const FIRST = { id: "first", label: "Riverbend quarterly" };
const SECOND = {
  id: "second",
  label: "",
  lastRunAt: "2026-07-01T09:00:00.000Z",
};
const CHANGE = {
  encoded: "the-invitation",
  held: "held-fingerprint",
  stated: "stated-fingerprint",
  storesPin: true,
};

function offered(): Extract<SavedExchangeOfferState, { kind: "offered" }> {
  const state = savedExchangeOfferRead([FIRST, SECOND]);
  if (state.kind !== "offered") throw new Error(state.kind);
  return state;
}

async function ended(
  state: SavedExchangeOfferState,
  result: PartnerReinviteResult | Error,
  confirmed?: typeof CHANGE,
) {
  if (state.kind !== "offered") throw new Error(state.kind);
  const take = vi.fn(() =>
    result instanceof Error ? Promise.reject(result) : Promise.resolve(result),
  );
  const end = await takePartnerReinviteInView({
    take,
    view: state.view,
    input: "the-invitation",
    afterStop: false,
    confirmed,
  });
  return {
    take,
    next: savedExchangeOfferTakeEnded(
      savedExchangeOfferTakeStarted(state),
      end,
    ),
  };
}

describe("what the offer states", () => {
  test("for one match, names it and leaves accepting a new exchange as the other choice", () => {
    const text = savedExchangeOfferText([FIRST]);
    expect(text).toContain(
      'Its terms match those of "Riverbend quarterly", an exchange saved in this browser.',
    );
    expect(text).toContain(
      "takes the invitation's new secret, coordination server, and relay, " +
        "and keeps its label, schedule, and other settings",
    );
    expect(text).toMatch(/Otherwise, accept it as a new exchange\.$/);
    expect(ACCEPT_AS_NEW_EXCHANGE_LABEL).toBe("Accept it as a new exchange");
  });

  test("for several, counts them and asks for a choice, each named by label and last run", () => {
    expect(savedExchangeOfferText([FIRST, SECOND])).toContain(
      "Its terms match those of 2 exchanges saved in this browser. If your " +
        "partner sent it to set one of them up again, choose that one",
    );
    expect(savedExchangeName(SECOND)).toBe("(unnamed exchange)");
    expect(savedExchangeDescription(FIRST)).toBe("Not run yet");
    expect(savedExchangeDescription(SECOND)).toBe(
      `Last run ${dateTimeLabel(new Date(SECOND.lastRunAt))}`,
    );
    expect(savedExchangeTakenTitle(FIRST)).toBe(
      'Invitation used for "Riverbend quarterly"',
    );
  });
});

describe("the offer's state", () => {
  test("offers nothing where no saved exchange matches, and the first match where several do", () => {
    expect(savedExchangeOfferRead([])).toEqual({ kind: "none" });
    expect(offered()).toMatchObject({
      chosenId: "first",
      view: NO_PARTNER_REINVITE_VIEW,
      busy: false,
    });
  });

  test("a take goes to the chosen exchange, and choosing another drops the pending change", async () => {
    const chosen = savedExchangeOfferChosen(offered(), "second");
    expect(chosen).toMatchObject({ chosenId: "second" });
    expect(savedExchangeOfferChosen(offered(), "unknown")).toEqual(offered());

    const { next } = await ended(chosen, {
      kind: "signing-change",
      ...CHANGE,
    });
    expect(next).toMatchObject({
      kind: "offered",
      chosenId: "second",
      view: { pending: CHANGE },
      busy: false,
    });
    expect(savedExchangeOfferChosen(next, "first")).toMatchObject({
      chosenId: "first",
      view: NO_PARTNER_REINVITE_VIEW,
    });
    expect(savedExchangeOfferChangeCancelled(next)).toMatchObject({
      chosenId: "second",
      view: NO_PARTNER_REINVITE_VIEW,
    });
  });

  test("the confirmed signing change is taken with the change it names, once", async () => {
    const { next: pending } = await ended(offered(), {
      kind: "signing-change",
      ...CHANGE,
    });
    const { take, next } = await ended(
      pending,
      {
        kind: "taken",
        record: { expires: undefined },
        keptSettings: [],
        takenSettings: [],
        partnerPin: "replaced",
      } as unknown as PartnerReinviteResult,
      CHANGE,
    );

    expect(take).toHaveBeenCalledTimes(1);
    expect(take).toHaveBeenCalledWith("the-invitation", {
      lock: { ifAvailable: true },
      confirmedSigningChange: { held: CHANGE.held, stated: CHANGE.stated },
    });
    if (next.kind !== "taken") throw new Error(next.kind);
    expect(next.match).toEqual(FIRST);
    expect(next.message).toContain(
      "This exchange now accepts only your partner's new signing fingerprint.",
    );
  });

  test("a replay, a busy exchange or another failure leaves the offer standing with what happened", async () => {
    for (const kind of ["in-use", "used-before"] as const) {
      const { next } = await ended(offered(), { kind });
      expect(next).toMatchObject({
        kind: "offered",
        view: { notice: { kind } },
        busy: false,
      });
    }

    const { next: locked } = await ended(
      offered(),
      new ManagedExchangeLockUnavailableError("first"),
    );
    expect(locked).toMatchObject({
      kind: "offered",
      view: {
        notice: {
          kind: "failed",
          message: PARTNER_REINVITE_HELD_BY_RUN_TEXT.elsewhere,
        },
      },
    });

    const { next: failed } = await ended(offered(), new Error("x"));
    expect(failed).toMatchObject({
      kind: "offered",
      view: { notice: { kind: "failed" } },
    });
  });

  test("a busy offer does not change the chosen exchange", () => {
    const busy = savedExchangeOfferTakeStarted(offered());
    expect(busy).toMatchObject({ busy: true });
    expect(savedExchangeOfferChosen(busy, "second")).toBe(busy);
  });
});

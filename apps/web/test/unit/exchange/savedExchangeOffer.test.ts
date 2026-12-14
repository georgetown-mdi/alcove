import { describe, expect, test, vi } from "vitest";

import {
  ACCEPT_AS_NEW_EXCHANGE_LABEL,
  SAVED_EXCHANGE_COMPROMISE_LABEL,
  SAVED_EXCHANGE_COMPROMISE_REASON,
  savedExchangeDescription,
  savedExchangeName,
  savedExchangeOfferChangeCancelled,
  savedExchangeOfferChosen,
  savedExchangeOfferKeepsPinNote,
  savedExchangeOfferRead,
  savedExchangeOfferTakeEnded,
  savedExchangeOfferTakeStarted,
  savedExchangeOfferText,
  savedExchangeOfferWithheld,
  savedExchangeTakenTitle,
} from "@exchange/savedExchangeOfferModel";
import {
  NO_PARTNER_REINVITE_VIEW,
  PARTNER_REINVITE_FAILED,
  PARTNER_REINVITE_KEEPS_PIN_NOTE,
  partnerReinviteStopLabel,
  takePartnerReinviteInView,
} from "@recurring/partnerReinviteModel";
import {
  PARTNER_REINVITE_HELD_BY_RUN_TEXT,
  STOP_RUN_AND_REPLACE_FINGERPRINT_LABEL,
  STOP_RUN_AND_TAKE_REINVITE_LABEL,
  managedRunHolderCanBeStopped,
} from "@recurring/managedRunHolder";
import { ManagedExchangeLockUnavailableError } from "@psi/managed/managedExchangeLock";
import { composeManagedExchangeFile } from "@psi/managed/managedExchangeRecord";
import { dateTimeLabel } from "@psi/formatting";
import { holdsPartnerSigningPin } from "@psi/managed/managedReinviteAccept";
import { managedRecordFixture } from "../../utils/managedRecordFixture";

import type { ManagedRunHolder } from "@recurring/managedRunHolder";
import type { PartnerReinviteResult } from "@psi/managed/managedReinviteAcceptDriver";
import type { SavedExchangeOfferState } from "@exchange/savedExchangeOfferModel";

/**
 * The accept page's offer to take an opened webrtc or sftp invitation into a
 * saved exchange: what it offers for one match and for several, which
 * exchange a take goes to, an exchange answering a possible compromise, the
 * one confirmation a signing change takes, and the end of a take.
 */

const FIRST = {
  id: "first",
  label: "Riverbend quarterly",
  holdsPartnerPin: true,
  compromiseResponse: false,
};
const SECOND = {
  id: "second",
  label: "",
  holdsPartnerPin: false,
  compromiseResponse: false,
  lastRunAt: "2026-07-01T09:00:00.000Z",
};
const ANSWERED = {
  id: "answered",
  label: "Lakeside monthly",
  holdsPartnerPin: true,
  compromiseResponse: true,
};
const CHANGE = {
  encoded: "the-invitation",
  held: "held-fingerprint",
  stated: "stated-fingerprint",
};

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
    const text = savedExchangeOfferText([FIRST], "webrtc");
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

  test("for an SFTP invitation, says the exchange keeps its own connection", () => {
    const text = savedExchangeOfferText([FIRST], "sftp");
    expect(text).toContain(
      "takes the invitation's new secret, and keeps its SFTP server, folder, " +
        "relay, sign-in, schedule, and other settings",
    );
    expect(text).not.toContain("coordination server");
    expect(text).toMatch(/Otherwise, accept it as a new exchange\.$/);
  });

  test("labels an exchange answering a possible compromise beside its last run", () => {
    expect(SAVED_EXCHANGE_COMPROMISE_LABEL).toBe(
      "Takes no invitation while your answer that something does not add up stands",
    );
    expect(savedExchangeDescription(ANSWERED)).toBe(
      `Not run yet. ${SAVED_EXCHANGE_COMPROMISE_LABEL}.`,
    );
  });

  test("for one match answering a possible compromise, says it takes no invitation and offers no use", () => {
    expect(savedExchangeOfferText([ANSWERED], "sftp")).toBe(
      'Its terms match those of "Lakeside monthly", an exchange saved in ' +
        "this browser, which takes no invitation while your answer that " +
        "something does not add up stands.",
    );
  });

  test("gives the reason the take is withheld, naming the clear step on the exchange's page", () => {
    expect(SAVED_EXCHANGE_COMPROMISE_REASON).toBe(
      "You answered that something does not add up for this exchange, so it " +
        "takes no invitation. Reach your partner on a different trusted " +
        "channel. Once they confirm, clear that answer on the exchange's " +
        "page and open this invitation again.",
    );
  });

  test("for several, counts them and asks for a choice, each named by label and last run", () => {
    expect(savedExchangeOfferText([FIRST, SECOND], "webrtc")).toContain(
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

describe("the note before the take of an invitation naming no signing fingerprint", () => {
  test("is shown for the chosen exchange where it holds a pin, and follows the choice", () => {
    const noFingerprint = {};
    expect(savedExchangeOfferKeepsPinNote(offered(), noFingerprint)).toBe(
      PARTNER_REINVITE_KEEPS_PIN_NOTE,
    );
    expect(
      savedExchangeOfferKeepsPinNote(
        savedExchangeOfferChosen(offered(), "second"),
        noFingerprint,
      ),
    ).toBeUndefined();
  });

  test("is not shown where the exchange signs in no mode that checks the pin it holds", () => {
    const record = recordSigning({
      mode: "none",
      partnerFingerprint: HELD_PIN,
    });
    const state = savedExchangeOfferRead([
      {
        id: "none-mode",
        label: "",
        holdsPartnerPin: holdsPartnerSigningPin(record),
        compromiseResponse: false,
      },
    ]);
    if (state.kind !== "offered") throw new Error(state.kind);
    expect(savedExchangeOfferKeepsPinNote(state, {})).toBeUndefined();
    expect(
      holdsPartnerSigningPin(
        recordSigning({
          mode: "certificate",
          partnerFingerprint: HELD_PIN,
        }),
      ),
    ).toBe(true);
  });

  test("is not shown where the invitation names a fingerprint", () => {
    expect(
      savedExchangeOfferKeepsPinNote(offered(), {
        inviterSigningFingerprint: "held-fingerprint",
      }),
    ).toBeUndefined();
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

    const { next: failed } = await ended(offered(), new Error("x"));
    expect(failed).toMatchObject({
      kind: "offered",
      view: { notice: { kind: "failed" } },
    });
  });

  test("a take the run lock refuses leaves the offer standing, for the page to name the holder", async () => {
    const { next } = await ended(
      offered(),
      new ManagedExchangeLockUnavailableError("first"),
    );
    expect(next).toMatchObject({
      kind: "offered",
      view: { notice: { kind: "failed", message: PARTNER_REINVITE_FAILED } },
      busy: false,
    });
  });

  test("an exchange answering a possible compromise is listed, chosen last, and withholds the take and the pin note", () => {
    const state = savedExchangeOfferRead([ANSWERED, FIRST]);
    expect(state).toMatchObject({ kind: "offered", chosenId: "first" });
    expect(savedExchangeOfferWithheld(state)).toBe(false);

    const answered = savedExchangeOfferChosen(state, "answered");
    expect(answered).toMatchObject({ chosenId: "answered" });
    expect(savedExchangeOfferWithheld(answered)).toBe(true);
    expect(savedExchangeOfferKeepsPinNote(answered, {})).toBeUndefined();

    const only = savedExchangeOfferRead([ANSWERED]);
    expect(only).toMatchObject({ kind: "offered", chosenId: "answered" });
    expect(savedExchangeOfferWithheld(only)).toBe(true);
  });

  test("a busy offer does not change the chosen exchange", () => {
    const busy = savedExchangeOfferTakeStarted(offered());
    expect(busy).toMatchObject({ busy: true });
    expect(savedExchangeOfferChosen(busy, "second")).toBe(busy);
  });
});

describe("what the offer says of the run that holds the exchange", () => {
  const HOLDERS: ReadonlyArray<[ManagedRunHolder, string, boolean]> = [
    [
      "here-waiting",
      "A run of this exchange in this window is waiting for your partner. " +
        "Stop it to use the invitation now, or use it once the run ends.",
      true,
    ],
    [
      "here-exchanging",
      "A run of this exchange in this window is exchanging data with your " +
        "partner. Use the invitation once it ends.",
      false,
    ],
    [
      "elsewhere",
      "another window or tab of this app, or in the installed app",
      false,
    ],
  ];

  test.each(HOLDERS)(
    "a run %s is named in its own words, and the stop control is offered only for this window's waiting run",
    (holder, text, stoppable) => {
      expect(PARTNER_REINVITE_HELD_BY_RUN_TEXT[holder]).toContain(text);
      expect(managedRunHolderCanBeStopped(holder)).toBe(stoppable);
    },
  );

  test("the stop control names the fingerprint a pending change replaces", () => {
    expect(partnerReinviteStopLabel(NO_PARTNER_REINVITE_VIEW)).toBe(
      STOP_RUN_AND_TAKE_REINVITE_LABEL,
    );
    expect(
      partnerReinviteStopLabel({ pending: CHANGE, notice: undefined }),
    ).toBe(STOP_RUN_AND_REPLACE_FINGERPRINT_LABEL);
  });
});

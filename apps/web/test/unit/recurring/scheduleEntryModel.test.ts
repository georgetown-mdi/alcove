import { describe, expect, test } from "vitest";

import {
  MAX_PARTNER_SCHEDULE_TEXT_LENGTH,
  MAX_SCHEDULE_INTERVAL_DAYS,
  MAX_SCHEDULE_WINDOW_HOURS,
  MIN_SCHEDULE_WINDOW_HOURS,
  PARTNER_SCHEDULE_HAS_SECONDS,
  PARTNER_SCHEDULE_NOT_A_SCHEDULE,
  WORKING_FOLDER_GRANT_NOTE,
  WORKING_FOLDER_SCOPE_NOTE,
  WORKING_FOLDER_UNSUPPORTED_NOTE,
  buildScheduleFromEntry,
  cadenceAgainstTokenBound,
  defaultScheduleEntryFields,
  nextWindowPastExpiry,
  resolvedFirstWindowLabel,
  scheduleEntryErrors,
  scheduleEntryFieldsFrom,
  scheduleEntryFieldsFromPartnerText,
  scheduleEntryUnchanged,
  scheduleEntryUsable,
  scheduleFormEdit,
  workingFolderGrant,
  workingFolderGrantedNote,
} from "@recurring/scheduleEntryModel";
import {
  MAX_SCHEDULE_WINDOW_SECONDS,
  scheduleSchema,
} from "@psi/managed/managedExchangeRecord";
import {
  catchUpManagedSchedule,
  nextManagedScheduleWindowAfter,
} from "@psi/managed/managedSchedule";
import { MANAGED_INPUT_FILE_NAME } from "@psi/managed/managedInputHandle";
import { partnerScheduleText } from "@recurring/scheduleSurfacingModel";
import { withTimeZone } from "../../utils/hostTimeZone";

import type { ManagedExchangeSchedule } from "@psi/managed/managedExchangeRecord";
import type { ScheduleEntryFields } from "@recurring/scheduleEntryModel";

// Schedule entry in Node, with the clock injected: what the operator types, what
// is wrong with it, what it resolves to, and the one problem an opted-in
// max-token-age policy raises against it. Entry is the ONE place the host zone is
// read, so the zone is pinned wherever a resolution is asserted -- a test that
// passed only under the machine's own zone would assert nothing.

const NOW = Date.parse("2026-07-14T12:00:00.000Z");

/** A weekly cadence opening at 09:00 local on 14 July 2026, three hours wide. */
function entry(
  overrides: Partial<ScheduleEntryFields> = {},
): ScheduleEntryFields {
  return {
    firstWindowDate: "2026-07-14",
    firstWindowTime: "09:00",
    intervalDays: 7,
    windowHours: 3,
    ...overrides,
  };
}

describe("what a save of the schedule form writes", () => {
  const seed = buildScheduleFromEntry(entry(), NOW);
  const shown = { ...scheduleEntryFieldsFrom(seed), enabled: true };
  const advanced = {
    ...seed,
    nextWindow: "2026-07-21T14:00:00.000Z",
    consecutiveMisses: 1,
  };

  test("nothing where the form is as it was typed over", () => {
    expect(scheduleFormEdit(shown, seed, advanced, NOW)).toBeUndefined();
    expect(
      scheduleFormEdit({ ...shown, enabled: false }, undefined, undefined, NOW),
    ).toBeUndefined();
  });

  test("nothing where another window turned the schedule on or off", () => {
    expect(
      scheduleFormEdit({ ...shown, enabled: false }, undefined, seed, NOW),
    ).toBeUndefined();
    expect(
      scheduleFormEdit({ ...shown, intervalDays: 14 }, seed, undefined, NOW),
    ).toBeUndefined();
    expect(
      scheduleFormEdit({ ...shown, enabled: false }, seed, undefined, NOW),
    ).toBeUndefined();
  });

  test("null where this form turned it off", () => {
    expect(
      scheduleFormEdit({ ...shown, enabled: false }, seed, advanced, NOW),
    ).toBeNull();
  });

  test("the entered cadence where this form turned it on, over one another window did", () => {
    expect(
      scheduleFormEdit(
        { ...entry({ intervalDays: 14 }), enabled: true },
        undefined,
        seed,
        NOW,
      ),
    ).toEqual(buildScheduleFromEntry(entry({ intervalDays: 14 }), NOW));
  });

  test("each changed field over the stored value of the others, a width finer than hours included", () => {
    const elsewhere = { ...seed, windowSeconds: 5400 };
    expect(
      scheduleFormEdit({ ...shown, intervalDays: 14 }, seed, elsewhere, NOW),
    ).toMatchObject({
      anchor: seed.anchor,
      intervalDays: 14,
      windowSeconds: 5400,
      consecutiveMisses: 0,
    });
  });
});

describe("what an entry has to hold", () => {
  test("a complete cadence has nothing wrong with it", () => {
    expect(scheduleEntryErrors(entry())).toEqual({});
    expect(scheduleEntryUsable(entry())).toBe(true);
  });

  test("a partial date or time blocks the save rather than resolving to something", () => {
    // A date or time input reports a partial value while it is being edited, and
    // resolving one would write a cadence nobody agreed on.
    for (const fields of [
      entry({ firstWindowDate: "" }),
      entry({ firstWindowDate: "2026-07" }),
      entry({ firstWindowTime: "" }),
      entry({ firstWindowTime: "9" }),
      entry({ firstWindowTime: "24:00" }),
    ]) {
      expect(scheduleEntryUsable(fields)).toBe(false);
      expect(() => buildScheduleFromEntry(fields, NOW)).toThrow(RangeError);
    }
  });

  test("a date the calendar does not have fails at the field", () => {
    const fields = entry({ firstWindowDate: "2026-02-29" });
    expect(scheduleEntryErrors(fields).firstWindowDate).toMatch(
      /not a date on the calendar/i,
    );
    expect(() => buildScheduleFromEntry(fields, NOW)).toThrow(RangeError);
  });
});

describe("the bounds entry enforces", () => {
  test("a cadence past the recurrence ceiling fails at its own field", () => {
    const errors = scheduleEntryErrors(
      entry({ intervalDays: MAX_SCHEDULE_INTERVAL_DAYS + 1 }),
    );
    expect(errors.intervalDays).toMatch(
      new RegExp(String(MAX_SCHEDULE_INTERVAL_DAYS)),
    );
    // Only that field: the rest of the cadence is fine and must not be reported
    // as broken beside it.
    expect(errors.windowHours).toBeUndefined();
    expect(errors.firstWindowDate).toBeUndefined();
  });

  test("the ceiling itself is admitted, and so is a daily cadence", () => {
    for (const intervalDays of [1, MAX_SCHEDULE_INTERVAL_DAYS])
      expect(
        scheduleEntryErrors(entry({ intervalDays })).intervalDays,
      ).toBeUndefined();
  });

  test("a window narrower than the floor is refused, naming why width matters", () => {
    // Width is the design's only clock-skew mitigation, so the floor is a UX bound
    // beyond the schema's structural one and the copy says what it buys.
    const errors = scheduleEntryErrors(
      entry({ windowHours: MIN_SCHEDULE_WINDOW_HOURS - 1 }),
    );
    expect(errors.windowHours).toMatch(/clock difference/i);
  });

  test("a window past the ceiling is refused, and the ceiling itself is admitted", () => {
    expect(
      scheduleEntryErrors(entry({ windowHours: MAX_SCHEDULE_WINDOW_HOURS + 1 }))
        .windowHours,
    ).toBeDefined();
    expect(
      scheduleEntryErrors(entry({ windowHours: MAX_SCHEDULE_WINDOW_HOURS }))
        .windowHours,
    ).toBeUndefined();
  });

  test("a cleared or fractional number blocks the save", () => {
    for (const fields of [
      entry({ intervalDays: "" }),
      entry({ intervalDays: 1.5 }),
      entry({ windowHours: "" }),
      entry({ windowHours: 2.5 }),
    ])
      expect(scheduleEntryUsable(fields)).toBe(false);
  });

  test("every cadence entry admits is one the record schema admits", () => {
    // The field errors restate the schema's bounds so an out-of-range value fails
    // where the operator can fix it. That they really are the same bounds is
    // checked rather than trusted: a widened field would deposit a schedule the
    // store write refuses.
    for (const intervalDays of [1, 7, MAX_SCHEDULE_INTERVAL_DAYS])
      for (const windowHours of [
        MIN_SCHEDULE_WINDOW_HOURS,
        3,
        MAX_SCHEDULE_WINDOW_HOURS,
      ]) {
        const fields = entry({ intervalDays, windowHours });
        expect(scheduleEntryUsable(fields)).toBe(true);
        expect(() =>
          scheduleSchema.parse(buildScheduleFromEntry(fields, NOW)),
        ).not.toThrow();
      }
  });
});

describe("resolving a local cadence to its stored anchor", () => {
  test("the wall clock the operator typed becomes the instant it names, once", () => {
    withTimeZone("America/New_York", () => {
      const schedule = buildScheduleFromEntry(entry(), NOW);
      // 09:00 on 14 July 2026 in Eastern daylight time is 13:00Z.
      expect(schedule.anchor).toBe("2026-07-14T13:00:00.000Z");
    });
  });

  test("the same wall clock in another zone resolves to another instant", () => {
    const eastern = withTimeZone("America/New_York", () =>
      buildScheduleFromEntry(entry(), NOW),
    );
    const utc = withTimeZone("UTC", () => buildScheduleFromEntry(entry(), NOW));
    expect(utc.anchor).toBe("2026-07-14T09:00:00.000Z");
    expect(eastern.anchor).not.toBe(utc.anchor);
  });

  test("a stored anchor displays as the wall clock it was entered on", () => {
    withTimeZone("America/New_York", () => {
      const schedule = buildScheduleFromEntry(entry(), NOW);
      expect(scheduleEntryFieldsFrom(schedule)).toEqual(entry());
    });
  });

  test("a re-save that changes nothing resolves to the same anchor", () => {
    // The round trip is what keeps re-opening the form from silently moving the
    // agreed instant, which would drift this party away from their partner's.
    withTimeZone("America/New_York", () => {
      const first = buildScheduleFromEntry(entry(), NOW);
      const second = buildScheduleFromEntry(
        scheduleEntryFieldsFrom(first),
        NOW,
      );
      expect(second.anchor).toBe(first.anchor);
      expect(second.intervalDays).toBe(first.intervalDays);
      expect(second.windowSeconds).toBe(first.windowSeconds);
    });
  });

  test("the resolved instant is shown back on the operator's own clock", () => {
    withTimeZone("America/New_York", () => {
      expect(resolvedFirstWindowLabel(entry())).toMatch(
        /July 14, 2026.*9:00 AM EDT/,
      );
    });
    expect(
      resolvedFirstWindowLabel(entry({ firstWindowTime: "" })),
    ).toBeUndefined();
  });

  test("a cadence entered across a daylight-saving boundary keeps its instant", () => {
    // 2026 US daylight saving starts on 8 March. The anchor resolves once, so the
    // window a week later sits at the same instant rather than at the same wall
    // clock -- which is what keeps two runners overlapping across the shift.
    withTimeZone("America/New_York", () => {
      const schedule = buildScheduleFromEntry(
        entry({ firstWindowDate: "2026-03-03", firstWindowTime: "09:00" }),
        Date.parse("2026-03-01T00:00:00.000Z"),
      );
      expect(schedule.anchor).toBe("2026-03-03T14:00:00.000Z");
      // A local-calendar add would have held 09:00 and moved the instant an hour.
      const weekLater =
        Date.parse(schedule.anchor) + schedule.intervalDays * 86_400_000;
      expect(new Date(weekLater).toISOString()).toBe(
        "2026-03-10T14:00:00.000Z",
      );
    });
  });

  test("the seeded cadence an empty form opens on is itself usable", () => {
    const fields = defaultScheduleEntryFields(NOW);
    expect(scheduleEntryUsable(fields)).toBe(true);
    expect(fields.intervalDays).toBe(7);
    expect(fields.windowHours).toBe(3);
  });
});

describe("the window an entered cadence plans first", () => {
  test("a cadence anchored in the past plans a live window, not the anchor's", () => {
    // Writing the anchor's own window would hand the catch-up walk every window
    // that elapsed before the operator agreed on the cadence, and count each one a
    // miss the partnership never had.
    const schedule = withTimeZone("UTC", () =>
      buildScheduleFromEntry(
        entry({ firstWindowDate: "2026-01-06", firstWindowTime: "14:00" }),
        NOW,
      ),
    );
    expect(schedule.anchor).toBe("2026-01-06T14:00:00.000Z");
    expect(Date.parse(schedule.nextWindow)).toBeGreaterThan(NOW - 3 * 3600_000);
    expect(schedule.consecutiveMisses).toBe(0);

    // Driven through the real catch-up rule: a wake at the entry instant counts
    // nothing.
    const caughtUp = catchUpManagedSchedule(schedule, undefined, NOW);
    expect(caughtUp.missedWindows).toBe(0);
    expect(caughtUp.schedule.consecutiveMisses).toBe(0);
  });

  test("a cadence anchored ahead plans the anchor's own window", () => {
    const schedule = withTimeZone("UTC", () =>
      buildScheduleFromEntry(
        entry({ firstWindowDate: "2026-08-01", firstWindowTime: "09:00" }),
        NOW,
      ),
    );
    expect(schedule.nextWindow).toBe(schedule.anchor);
  });

  test("a cadence entered while a window is open plans that window, not the next", () => {
    // The operator can agree on a cadence mid-window and have this run meet it.
    const schedule = withTimeZone("UTC", () =>
      buildScheduleFromEntry(
        entry({ firstWindowDate: "2026-07-14", firstWindowTime: "11:00" }),
        NOW,
      ),
    );
    expect(schedule.nextWindow).toBe("2026-07-14T11:00:00.000Z");
    expect(
      catchUpManagedSchedule(schedule, undefined, NOW).dueWindow,
    ).toBeDefined();
  });

  test("an edited cadence starts its miss count over", () => {
    // The stored count spoke for windows on the old lattice; nothing about it
    // applies to a cadence with a different anchor or period.
    const schedule = buildScheduleFromEntry(entry({ intervalDays: 14 }), NOW);
    expect(schedule.consecutiveMisses).toBe(0);
  });
});

describe("a save that did not touch the cadence", () => {
  test("is treated as unchanged, so the stored schedule is kept rather than rebuilt", () => {
    // What rests on this: rebuilding would reset the planned window and the miss
    // count, which are the runner's bookkeeping, on a save of the label alone.
    withTimeZone("America/New_York", () => {
      const stored = scheduleSchema.parse({
        ...buildScheduleFromEntry(entry(), NOW),
        nextWindow: "2026-08-04T13:00:00.000Z",
        consecutiveMisses: 3,
      });
      expect(
        scheduleEntryUnchanged(scheduleEntryFieldsFrom(stored), stored),
      ).toBe(true);
    });
  });

  test("any edited field is treated as changed", () => {
    withTimeZone("America/New_York", () => {
      const stored = buildScheduleFromEntry(entry(), NOW);
      const fields = scheduleEntryFieldsFrom(stored);
      for (const edited of [
        { firstWindowDate: "2026-07-15" },
        { firstWindowTime: "10:00" },
        { intervalDays: 14 },
        { windowHours: 4 },
      ])
        expect(scheduleEntryUnchanged({ ...fields, ...edited }, stored)).toBe(
          false,
        );
    });
  });
});

describe("a cadence weighed against the max-token-age bound", () => {
  test("no policy set raises nothing, which is the default", () => {
    expect(cadenceAgainstTokenBound(30, undefined)).toBeUndefined();
  });

  test("a cadence inside the bound raises nothing", () => {
    expect(cadenceAgainstTokenBound(7, 30)).toBeUndefined();
  });

  test("a cadence that outruns the bound is reported, in the bound's own terms", () => {
    const problem = cadenceAgainstTokenBound(30, 7);
    expect(problem).toMatch(/must run within 7 days/i);
    expect(problem).toMatch(/every 30 days/);
    // It names the settings that clear it rather than leaving the operator with
    // a warning they cannot act on.
    expect(problem).toMatch(
      /Shorten the cadence under Run schedule, or raise the days of inactivity under Local settings\./,
    );
  });

  test("a cadence exactly at the bound is reported too", () => {
    // The window opens exactly when the secret lapses, which is not a margin.
    expect(cadenceAgainstTokenBound(30, 30)).toBeDefined();
  });

  test("a one-day bound is phrased in the singular", () => {
    expect(cadenceAgainstTokenBound(1, 1)).toMatch(/within 1 day,/);
  });

  test("an unusable cadence field raises nothing, leaving its own error to stand", () => {
    expect(cadenceAgainstTokenBound("", 7)).toBeUndefined();
  });
});

describe("the next window weighed against the secret's expiry", () => {
  const now = Date.parse("2026-01-01T00:00:00.000Z");
  const expires = "2026-01-31T00:00:00.000Z";
  const window = (at: string) => ({
    opensAt: "then",
    opensAtMs: Date.parse(at),
  });

  test("a window opening at or after the expiry is reported", () => {
    expect(nextWindowPastExpiry(expires, window(expires), now)).toMatch(
      /the next run window opens then\./,
    );
    expect(
      nextWindowPastExpiry(expires, window("2026-03-01T00:00:00.000Z"), now),
    ).toBeDefined();
  });

  test("a window opening before the expiry raises nothing", () => {
    expect(
      nextWindowPastExpiry(expires, window("2026-01-30T23:59:00.000Z"), now),
    ).toBeUndefined();
  });

  test("no expiry, an expired secret or no window ahead raises nothing", () => {
    const far = window("2026-03-01T00:00:00.000Z");
    expect(nextWindowPastExpiry(undefined, far, now)).toBeUndefined();
    expect(
      nextWindowPastExpiry(expires, far, Date.parse(expires)),
    ).toBeUndefined();
    expect(nextWindowPastExpiry(expires, undefined, now)).toBeUndefined();
  });
});

describe("a stored schedule the entry form did not write", () => {
  /** An imported or hand-edited record holding a 90-minute window and an anchor
   * with seconds on it: two values the entry fields hold at a coarser resolution
   * than the record does. */
  function finerThanTheFields() {
    return scheduleSchema.parse({
      anchor: "2026-07-14T09:00:30.500Z",
      intervalDays: 7,
      windowSeconds: 5400,
      nextWindow: "2026-08-04T09:00:30.500Z",
      consecutiveMisses: 2,
    });
  }

  /** An imported or hand-edited record holding a one-minute window: a width the
   * schema admits and entry's own floor does not. */
  function belowTheEntryFloor() {
    return scheduleSchema.parse({
      anchor: "2026-07-14T09:00:00.000Z",
      intervalDays: 7,
      windowSeconds: 60,
      nextWindow: "2026-07-14T09:00:00.000Z",
      consecutiveMisses: 0,
    });
  }

  test("a width below the entry floor displays as itself, not silently rewritten", () => {
    // An imported record can hold a width the schema admits and entry does not.
    // Showing it is what lets the operator see it; rewriting it would change what
    // their partner agreed on without telling them.
    const stored = belowTheEntryFloor();
    const fields = scheduleEntryFieldsFrom(stored);
    expect(fields.windowHours).toBe(60 / 3600);
    expect(buildScheduleFromEntry(fields, NOW, stored).windowSeconds).toBe(60);
  });

  test("a stored width below the floor does not block an edit to another field", () => {
    // The bounds hold what the operator ENTERS. Refusing an inherited width would
    // withhold every other save the form makes -- a label, a max-age policy, a
    // re-planned cadence -- over a value they never typed and this form will not
    // rewrite for them.
    const stored = belowTheEntryFloor();
    const fields = scheduleEntryFieldsFrom(stored);
    expect(scheduleEntryErrors(fields, stored)).toEqual({});
    expect(scheduleEntryUsable(fields, stored)).toBe(true);
    expect(
      buildScheduleFromEntry({ ...fields, intervalDays: 14 }, NOW, stored)
        .windowSeconds,
    ).toBe(60);
  });

  test("a below-floor width the operator types is still refused at its field", () => {
    // The carve-out is the stored value exactly, not the range around it: a width
    // under the floor that the operator entered is theirs to fix, and the error
    // still names what the width buys.
    const stored = belowTheEntryFloor();
    const fields = scheduleEntryFieldsFrom(stored);
    for (const windowHours of [0.5, MIN_SCHEDULE_WINDOW_HOURS - 1]) {
      const errors = scheduleEntryErrors({ ...fields, windowHours }, stored);
      expect(errors.windowHours).toMatch(/clock difference/i);
      expect(scheduleEntryUsable({ ...fields, windowHours }, stored)).toBe(
        false,
      );
    }
  });

  test("a width the hour field cannot express displays exactly, never rounded", () => {
    // The rounded reading is the silent rewrite this guards: shown as 2, a save
    // of any other field writes 7200 seconds over the 5400 the partnership
    // agreed on.
    const stored = finerThanTheFields();
    const fields = scheduleEntryFieldsFrom(stored);
    expect(fields.windowHours).toBe(1.5);
    expect(Number(fields.windowHours) * 3600).toBe(stored.windowSeconds);
    // It stands as it is rather than being flagged: it is inside entry's bounds,
    // and the operator has nothing to correct while the save passes it through.
    expect(scheduleEntryErrors(fields, stored)).toEqual({});
    expect(scheduleEntryUsable(fields, stored)).toBe(true);
  });

  test("editing one field passes every untouched value through verbatim", () => {
    withTimeZone("America/New_York", () => {
      const stored = finerThanTheFields();
      const edited = {
        ...scheduleEntryFieldsFrom(stored),
        intervalDays: 14,
      };
      const rebuilt = buildScheduleFromEntry(edited, NOW, stored);
      // Neither the seconds on the width nor the sub-minute part of the anchor
      // survives a round trip through the display fields, so both are kept
      // rather than re-derived.
      expect(rebuilt.windowSeconds).toBe(5400);
      expect(rebuilt.anchor).toBe(stored.anchor);
      // The edit itself takes effect, and the bookkeeping starts over on the new
      // lattice as it does for any edited cadence.
      expect(rebuilt.intervalDays).toBe(14);
      expect(rebuilt.consecutiveMisses).toBe(0);
      expect(scheduleSchema.safeParse(rebuilt).success).toBe(true);
    });
  });

  test("a width the operator does change takes the whole-hour rule", () => {
    const stored = finerThanTheFields();
    const fields = scheduleEntryFieldsFrom(stored);
    // Another value the field's unit cannot express is a value the operator
    // typed, not one they inherited, so it is refused at the field.
    expect(
      scheduleEntryErrors({ ...fields, windowHours: 2.5 }, stored).windowHours,
    ).toBeDefined();
    const widened = buildScheduleFromEntry(
      { ...fields, windowHours: 2 },
      NOW,
      stored,
    );
    expect(widened.windowSeconds).toBe(7200);
  });

  test("editing the date re-resolves the anchor rather than keeping the stored one", () => {
    // Retention is per field: none may hold an instant the operator moved.
    // Date and time resolve together, so touching either re-resolves.
    withTimeZone("America/New_York", () => {
      const stored = finerThanTheFields();
      const fields = scheduleEntryFieldsFrom(stored);
      const moved = buildScheduleFromEntry(
        { ...fields, firstWindowDate: "2026-07-21" },
        NOW,
        stored,
      );
      expect(moved.anchor).not.toBe(stored.anchor);
      expect(moved.anchor).toBe(
        new Date(2026, 6, 21, 5, 0, 0, 0).toISOString(),
      );
      // The width it did not touch is still kept.
      expect(moved.windowSeconds).toBe(5400);
    });
  });

  test("a width with no stored schedule to hold it is refused, not written fractional", () => {
    // The record stores whole seconds, so a width that resolves to a fraction of
    // one has nowhere to be written; refusing here is what keeps it from
    // showing up as a validation failure at the store write.
    expect(() =>
      buildScheduleFromEntry(entry({ windowHours: 1.5000001 }), NOW),
    ).toThrow(RangeError);
  });

  test("the widest stored window displays as the ceiling entry offers", () => {
    const fields = scheduleEntryFieldsFrom(
      scheduleSchema.parse({
        anchor: "2026-07-14T09:00:00.000Z",
        intervalDays: 7,
        windowSeconds: MAX_SCHEDULE_WINDOW_SECONDS,
        nextWindow: "2026-07-14T09:00:00.000Z",
        consecutiveMisses: 0,
      }),
    );
    expect(fields.windowHours).toBe(MAX_SCHEDULE_WINDOW_HOURS);
    expect(scheduleEntryErrors(fields)).toEqual({});
  });
});

describe("the working-folder grant the surfaces offer", () => {
  const folder = { name: "Riverbend results" } as FileSystemDirectoryHandle;

  test("names the granted folder where one is held and this runtime can follow it", () => {
    expect(workingFolderGrant(folder, true, true)).toEqual({
      kind: "granted",
      name: "Riverbend results",
    });
  });

  test("offers the grant where none is held, on a browser that can take one", () => {
    expect(workingFolderGrant(undefined, false, true)).toEqual({
      kind: "none",
    });
  });

  test("states the absence rather than the choice where no grant can be taken", () => {
    // A held handle this engine cannot follow reads the same way: the surface
    // must not name a folder the run cannot write to.
    expect(workingFolderGrant(undefined, false, false)).toEqual({
      kind: "unsupported",
    });
    expect(workingFolderGrant(folder, false, false)).toEqual({
      kind: "unsupported",
    });
  });

  test("states why the grant is taken while the operator is here rather than when the run happens", () => {
    expect(WORKING_FOLDER_GRANT_NOTE).toContain("nobody present");
    expect(WORKING_FOLDER_GRANT_NOTE).toContain(
      "only while you are on this page",
    );
  });

  test("names the one file each run reads from the folder", () => {
    expect(WORKING_FOLDER_GRANT_NOTE).toContain(
      `Each run reads ${MANAGED_INPUT_FILE_NAME} from this folder`,
    );
    expect(workingFolderGrantedNote("Riverbend results")).toContain(
      `Runs read ${MANAGED_INPUT_FILE_NAME} from Riverbend results`,
    );
  });

  test("states the reach of the folder where the folder is chosen", () => {
    expect(WORKING_FOLDER_SCOPE_NOTE).toContain("read and write every file");
    expect(WORKING_FOLDER_SCOPE_NOTE).toContain("holds nothing else");
    expect(workingFolderGrantedNote("Riverbend results")).toContain(
      "read and write every file",
    );
  });

  test("tells the operator before and after the grant that the folder receives the shared secret", () => {
    expect(WORKING_FOLDER_SCOPE_NOTE).toContain("with the shared secret");
    expect(WORKING_FOLDER_SCOPE_NOTE).toContain("only you can read");
    const granted = workingFolderGrantedNote("Riverbend results");
    expect(granted).toContain("with the shared secret");
    expect(granted).toContain("readable only by you");
  });

  test("names the folder in force, and what ends it", () => {
    expect(workingFolderGrantedNote("Riverbend results")).toContain(
      "Riverbend results",
    );
    expect(workingFolderGrantedNote("Riverbend results")).toContain(
      "Removing this exchange ends this site's access",
    );
  });

  test("says what happens instead where this browser cannot grant a folder", () => {
    expect(WORKING_FOLDER_UNSUPPORTED_NOTE).toContain(
      "you choose the input file",
    );
    expect(WORKING_FOLDER_UNSUPPORTED_NOTE).toContain("nobody present");
  });
});

describe("filling the form from a partner's copy of the schedule", () => {
  /** A weekly schedule whose window opens at 14:00Z, three hours wide. */
  function partnerSchedule(
    overrides: Partial<ManagedExchangeSchedule> = {},
  ): ManagedExchangeSchedule {
    return {
      anchor: "2026-07-07T14:00:00.000Z",
      intervalDays: 7,
      windowSeconds: 3 * 3600,
      nextWindow: "2026-07-07T14:00:00.000Z",
      consecutiveMisses: 0,
      ...overrides,
    };
  }

  /** The fields a pasted text fills, failing the test where it fills none. */
  function filled(text: string): ScheduleEntryFields {
    const fill = scheduleEntryFieldsFromPartnerText(text);
    if (fill.kind !== "filled")
      throw new Error(`expected a fill, got: ${fill.message}`);
    return fill.fields;
  }

  for (const zone of [
    "UTC",
    "America/New_York",
    "Asia/Kolkata",
    "Pacific/Chatham",
  ])
    test(`the copy control's own text fills a schedule that copies back the same, in ${zone}`, () => {
      withTimeZone(zone, () => {
        const theirs = partnerSchedule();
        const text = partnerScheduleText(theirs, NOW);
        const fields = filled(text);
        expect(scheduleEntryErrors(fields)).toEqual({});

        const ours = buildScheduleFromEntry(fields, NOW);
        expect(ours.anchor).toBe("2026-07-14T14:00:00.000Z");
        expect(ours.intervalDays).toBe(7);
        expect(ours.windowSeconds).toBe(3 * 3600);
        expect(partnerScheduleText(ours, NOW)).toBe(text);
      });
    });

  test("a daily schedule at the widest window fills on the reader's own clock", () => {
    withTimeZone("America/New_York", () => {
      const text = partnerScheduleText(
        partnerSchedule({
          intervalDays: 1,
          windowSeconds: MAX_SCHEDULE_WINDOW_SECONDS,
        }),
        NOW,
      );
      expect(text).toContain("Repeats: every day");
      expect(text).toContain("Each window stays open: 12 hours");
      expect(filled(text)).toEqual({
        firstWindowDate: "2026-07-14",
        firstWindowTime: "10:00",
        intervalDays: 1,
        windowHours: 12,
      });
    });
  });

  test("every window length and repeat the writer can emit is read back", () => {
    withTimeZone("UTC", () => {
      for (const intervalDays of [1, 2, 7, 30, MAX_SCHEDULE_INTERVAL_DAYS])
        for (
          let windowHours = 1;
          windowHours <= MAX_SCHEDULE_WINDOW_HOURS;
          windowHours++
        ) {
          const theirs = partnerSchedule({
            intervalDays,
            windowSeconds: windowHours * 3600,
          });
          const next = nextManagedScheduleWindowAfter(theirs, NOW);
          const fields = filled(partnerScheduleText(theirs, NOW));
          expect(fields.windowHours).toBe(windowHours);
          expect(fields.intervalDays).toBe(intervalDays);
          expect(Date.parse(buildScheduleFromEntry(fields, NOW).anchor)).toBe(
            next.opensAtMs,
          );
        }
    });
  });

  test("a schedule pasted out of a longer message, with Windows line endings, still fills", () => {
    withTimeZone("UTC", () => {
      const text = partnerScheduleText(partnerSchedule(), NOW);
      const message = [
        "Hi - here is the schedule from my side.",
        "",
        ...text.split("\n").map((line) => `  ${line}`),
        "",
        "Thanks",
      ].join("\r\n");
      expect(filled(message)).toEqual(filled(text));
    });
  });

  test("a window that opens on the second the copy shows is refused, since the time field holds minutes", () => {
    const text = partnerScheduleText(
      partnerSchedule({ anchor: "2026-07-07T14:00:30.000Z" }),
      NOW,
    );
    expect(text).toContain("14:00:30 UTC");
    expect(scheduleEntryFieldsFromPartnerText(text)).toEqual({
      kind: "refused",
      message: PARTNER_SCHEDULE_HAS_SECONDS,
    });
  });

  test("a width the copy states in minutes fills as the hours it is, and its field says why it cannot save", () => {
    withTimeZone("UTC", () => {
      const text = partnerScheduleText(
        partnerSchedule({ windowSeconds: 5400 }),
        NOW,
      );
      expect(text).toContain("Each window stays open: 90 minutes");
      const fields = filled(text);
      expect(fields.windowHours).toBe(1.5);
      expect(scheduleEntryErrors(fields).windowHours).toBeDefined();
    });
  });

  test("a window in an hour the local clock shows twice fills from the next window instead", () => {
    // 2026 US daylight saving ends on 1 November: 01:30 local happens at 05:30Z
    // and again at 06:30Z, and typing 01:30 names the first. The fill takes the
    // next day's window, which is on the same schedule.
    withTimeZone("America/New_York", () => {
      const daily = partnerSchedule({
        anchor: "2026-10-20T06:30:00.000Z",
        intervalDays: 1,
      });
      const before = Date.parse("2026-11-01T05:45:00.000Z");
      const text = partnerScheduleText(daily, before);
      expect(text).toContain("2026-11-01 06:30 UTC");
      const fields = filled(text);
      expect(fields.firstWindowDate).toBe("2026-11-02");
      expect(fields.firstWindowTime).toBe("01:30");
      expect(buildScheduleFromEntry(fields, before).anchor).toBe(
        "2026-11-02T06:30:00.000Z",
      );
    });
  });

  const notSchedules: Array<[string, string]> = [
    ["an empty paste", ""],
    ["prose", "Let's run this every Tuesday morning."],
    ["an invitation link", "https://alcove.example/accept#abc123"],
    [
      "a schedule missing its window length",
      "Next run window opens: 2026-07-21 14:00 UTC\nRepeats: every 7 days",
    ],
    [
      "a schedule with two next-window lines",
      "Next run window opens: 2026-07-21 14:00 UTC\n" +
        "Next run window opens: 2026-07-22 14:00 UTC\n" +
        "Repeats: every 7 days\nEach window stays open: 3 hours",
    ],
    [
      "a date the calendar does not have",
      "Next run window opens: 2026-02-30 14:00 UTC\n" +
        "Repeats: every 7 days\nEach window stays open: 3 hours",
    ],
    [
      "a time in a zone other than UTC",
      "Next run window opens: 2026-07-21 14:00 EDT\n" +
        "Repeats: every 7 days\nEach window stays open: 3 hours",
    ],
    [
      "a repeat the copy never writes",
      "Next run window opens: 2026-07-21 14:00 UTC\n" +
        "Repeats: every week\nEach window stays open: 3 hours",
    ],
    [
      "a length whose plural does not match its count",
      "Next run window opens: 2026-07-21 14:00 UTC\n" +
        "Repeats: every 7 days\nEach window stays open: 1 hours",
    ],
    [
      "a length in days, which no schedule's window reaches",
      "Next run window opens: 2026-07-21 14:00 UTC\n" +
        "Repeats: every 7 days\nEach window stays open: 1 day",
    ],
  ];

  for (const [name, text] of notSchedules)
    test(`${name} is refused in one line`, () => {
      expect(scheduleEntryFieldsFromPartnerText(text)).toEqual({
        kind: "refused",
        message: PARTNER_SCHEDULE_NOT_A_SCHEDULE,
      });
    });

  test("a paste past the length bound is refused before it is read", () => {
    const text = partnerScheduleText(partnerSchedule(), NOW);
    const padded = text + " ".repeat(MAX_PARTNER_SCHEDULE_TEXT_LENGTH);
    expect(scheduleEntryFieldsFromPartnerText(padded)).toEqual({
      kind: "refused",
      message: PARTNER_SCHEDULE_NOT_A_SCHEDULE,
    });
  });

  test("every refusal is one line", () => {
    for (const message of [
      PARTNER_SCHEDULE_NOT_A_SCHEDULE,
      PARTNER_SCHEDULE_HAS_SECONDS,
    ])
      expect(message).not.toContain("\n");
  });
});

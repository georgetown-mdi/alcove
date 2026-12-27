import { describe, expect, test } from "vitest";

import {
  DISPLAY_TRUNCATION_MARKER,
  WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import { payloadReceiveFilledNotice } from "@alcove/linkage-terms/recurringTerms";

import {
  HELD_ID_RUN_NOTICE,
  PARTNER_FILE_TOO_OLD_RUN_NOTICE,
  SAVED_UNDECLARED_COLUMNS_REMEDY,
  SAVED_WITHOUT_COLUMN_CHOICE_REMEDY,
  appendSanitizedRunWarning,
  runWarningsToShow,
  undeclaredColumnsRunNotice,
  withdrawRunWarning,
} from "@psi/runWarnings";

// What the console's rendezvous preflight puts in front of an operator when the
// mount is not empty: the entry names are the PARTNER's, since the partner syncs
// its own files into that directory. The seat renders whatever this returns, so
// this is the text an operator reads.
const PARTNER_ENTRY_WARNING = (entries: string) =>
  `the rendezvous directory holds ${entries}`;

describe("appendSanitizedRunWarning", () => {
  test("escapes a partner-chosen fragment once, at this one boundary", () => {
    // A partner names a file with a control character, a non-ASCII code point, and
    // a literal backslash. Each reaches the operator as its own escape, never as
    // the raw byte -- the rendered line is what the shared alert prints.
    const raw = PARTNER_ENTRY_WARNING("handoffé\\share.csv");

    const [rendered] = appendSanitizedRunWarning([], raw);

    expect(rendered).toBe(
      "the rendezvous directory holds hand\\x07off\\xe9\\\\share.csv",
    );
    // Neither the raw control character nor the raw non-ASCII code point survives.
    expect(rendered).not.toContain("");
    expect(rendered).not.toContain("é");
  });

  test("escapes the partner's column names in the receive-list fill notice once", () => {
    const [rendered] = appendSanitizedRunWarning(
      [],
      payloadReceiveFilledNotice(["back\\slash", "bell\u0007", "zip\u202e"]),
    );

    expect(rendered).toContain('"back\\\\slash", "bell\\x07", "zip\\u202e"');
    expect(rendered).not.toContain("back\\\\\\slash");
    for (const raw of ["\u0007", "\u202e"]) expect(rendered).not.toContain(raw);
  });

  test("a second pass would double a partner's backslash, so the renderer adds none", () => {
    // The assumption behind escaping at the sink alone: sanitizeForDisplay is not
    // idempotent over a backslash, so a renderer that escaped again would show one
    // backslash in a partner filename as four.
    const raw = PARTNER_ENTRY_WARNING("q1\\cohort.csv");

    const [once] = appendSanitizedRunWarning([], raw);
    const [twice] = appendSanitizedRunWarning([], once);

    expect(once).toContain("q1\\\\cohort.csv");
    expect(twice).toContain("q1\\\\\\\\cohort.csv");
    expect(twice).not.toBe(once);
  });

  test("caps a partner-grown message at the display budget", () => {
    // The partner controls how long the entry listing gets by syncing files in.
    // The cap is the sink's -- the whole-warning budget, since every message
    // this boundary folds is a composition -- so no seat can render past it.
    const raw = PARTNER_ENTRY_WARNING(
      "a".repeat(WARNING_MESSAGE_MAX_DISPLAY_LENGTH + 1),
    );

    const [rendered] = appendSanitizedRunWarning([], raw);

    expect(rendered.length).toBe(
      WARNING_MESSAGE_MAX_DISPLAY_LENGTH + DISPLAY_TRUNCATION_MARKER.length,
    );
    expect(rendered.endsWith(DISPLAY_TRUNCATION_MARKER)).toBe(true);
  });

  test("accumulates in arrival order, so no notice displaces an earlier one", () => {
    // The rendezvous preflight raises the recovery lead and the listing as two
    // messages in order, and the overlap warning can follow both. All three have to
    // stand together.
    const first = appendSanitizedRunWarning(
      [],
      "the rendezvous directory is not empty",
    );
    const second = appendSanitizedRunWarning(
      first,
      "the rendezvous directory holds q1.csv",
    );
    const third = appendSanitizedRunWarning(
      second,
      "the rendezvous directory overlaps the job data root",
    );

    expect(third).toEqual([
      "the rendezvous directory is not empty",
      "the rendezvous directory holds q1.csv",
      "the rendezvous directory overlaps the job data root",
    ]);
    // The input array is never mutated: each seat holds this in React state.
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(2);
  });
});

describe("undeclaredColumnsRunNotice", () => {
  test("names each undeclared column and how to send one", () => {
    expect(
      undeclaredColumnsRunNotice({ undeclaredColumns: ["notes", "amount"] }),
    ).toBe(
      "2 input columns are not sent to your partner because the exchange's " +
        "column settings do not declare them: notes, amount. To send one, " +
        'set it to "Sent to your partner" in the column settings.',
    );
  });

  test("names the saved exchange's own way to send one", () => {
    const LEAD =
      "1 input column is not sent to your partner because the exchange's " +
      "column settings do not declare it: notes. ";
    const prepared = { undeclaredColumns: ["notes"] };
    expect(
      undeclaredColumnsRunNotice(prepared, SAVED_UNDECLARED_COLUMNS_REMEDY),
    ).toBe(
      `${LEAD}To send one, tick it under "Columns you send" on this ` +
        "exchange's page.",
    );
    expect(
      undeclaredColumnsRunNotice(prepared, SAVED_WITHOUT_COLUMN_CHOICE_REMEDY),
    ).toBe(`${LEAD}To send one, set up a new exchange.`);
  });

  test("is absent for a run with none", () => {
    expect(undeclaredColumnsRunNotice({ undeclaredColumns: [] })).toBe(
      undefined,
    );
    expect(undeclaredColumnsRunNotice({})).toBe(undefined);
  });

  test("a control character in a header name reaches the seat escaped", () => {
    const notice = undeclaredColumnsRunNotice({
      undeclaredColumns: ["a\u0007b"],
    });
    expect(notice).toBeDefined();
    const [shown] = appendSanitizedRunWarning([], notice ?? "");
    expect(shown).not.toContain("\u0007");
  });
});

describe("runWarningsToShow", () => {
  const warnings = appendSanitizedRunWarning(
    appendSanitizedRunWarning([], PARTNER_FILE_TOO_OLD_RUN_NOTICE),
    "another notice",
  );

  test("shows every warning while the run waits for the partner", () => {
    expect(runWarningsToShow(warnings, true)).toEqual([
      PARTNER_FILE_TOO_OLD_RUN_NOTICE,
      "another notice",
    ]);
  });

  test("drops only the waiting notice once the run no longer waits", () => {
    expect(runWarningsToShow(warnings, false)).toEqual(["another notice"]);
  });

  test("the notice of a held id shows until the run goes on", () => {
    expect(HELD_ID_RUN_NOTICE).toBe(
      "Your last connection may not have cleared yet. Trying again for up to 2 minutes. If this exchange is open in another window, close that window.",
    );
    const raised = ["another notice", HELD_ID_RUN_NOTICE];
    expect(runWarningsToShow(raised, true)).toEqual(raised);
    expect(runWarningsToShow(raised, false)).toEqual(["another notice"]);
  });
});

describe("withdrawRunWarning", () => {
  test("takes away the named notice and no other", () => {
    const raised = appendSanitizedRunWarning(
      appendSanitizedRunWarning([], HELD_ID_RUN_NOTICE),
      "another notice",
    );
    expect(withdrawRunWarning(raised, HELD_ID_RUN_NOTICE)).toEqual([
      "another notice",
    ]);
  });

  test("finds a notice by the escaped form it was added in", () => {
    const message = "a \\ \u0007";
    const raised = appendSanitizedRunWarning([], message);
    expect(withdrawRunWarning(raised, message)).toEqual([]);
  });
});

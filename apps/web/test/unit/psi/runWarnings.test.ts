import { describe, expect, test } from "vitest";

import {
  DISPLAY_TRUNCATION_MARKER,
  WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import {
  HELD_ID_RUN_NOTICE,
  PARTNER_FILE_TOO_OLD_RUN_NOTICE,
  SAVED_UNDECLARED_COLUMNS_REMEDY,
  SAVED_WITHOUT_COLUMN_CHOICE_REMEDY,
  appendSanitizedRunWarning,
  payloadReceiveTakenRunNotice,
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
      payloadReceiveTakenRunNotice(
        ["back\\slash", "bell\u0007", "zip\u202e"],
        "finished",
      ),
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
  const linkageTerms = getDefaultLinkageTerms("Notice fixture");

  test("names each undeclared column and how to send one", () => {
    expect(
      undeclaredColumnsRunNotice({
        linkageTerms,
        undeclaredColumns: ["notes", "amount"],
      }),
    ).toBe(
      "Not sent to your partner: notes, amount. To send one, set it to " +
        '"Sent to your partner" in the column settings.',
    );
  });

  test("names the saved exchange's own way to send one", () => {
    const LEAD = "Not sent to your partner: notes. ";
    const prepared = { linkageTerms, undeclaredColumns: ["notes"] };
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
    expect(
      undeclaredColumnsRunNotice({ linkageTerms, undeclaredColumns: [] }),
    ).toBe(undefined);
    expect(undeclaredColumnsRunNotice({ linkageTerms })).toBe(undefined);
  });

  test("is absent for a run that only counts matches, which sends no column", () => {
    expect(
      undeclaredColumnsRunNotice({
        linkageTerms: { ...linkageTerms, algorithm: "psi-c" },
        undeclaredColumns: ["notes"],
      }),
    ).toBe(undefined);
  });

  test("a control character in a header name reaches the seat escaped", () => {
    const notice = undeclaredColumnsRunNotice({
      linkageTerms,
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

describe("the notice of the columns a saved exchange's first run took", () => {
  const SAVED =
    " Later runs refuse a partner that sends a different list unless you " +
    "accept the change.";
  const FINISHED_TAIL =
    "This exchange did not say which columns to receive, so the run took " +
    `what your partner sends and saved the names.${SAVED}`;
  const DECLARED_TAIL =
    "This exchange did not say which columns to receive, so this run saved " +
    `these names.${SAVED}`;

  /** The notice as a seat shows it. */
  const shown = (
    columns: ReadonlyArray<string>,
    outcome: "finished" | "declared" = "finished",
  ): string =>
    appendSanitizedRunWarning(
      [],
      payloadReceiveTakenRunNotice(columns, outcome),
    )[0];

  test.each([
    [
      "finished",
      ["program", "county"],
      `Your partner sent: "program", "county". ${FINISHED_TAIL}`,
    ],
    [
      "declared",
      ["program", "county"],
      "Your partner declares these columns for you to receive: " +
        `"program", "county". ${DECLARED_TAIL}`,
    ],
    [
      "finished",
      [],
      "Your partner sent no columns. This exchange did not say which columns " +
        "to receive, so this run saved that there are none. Later runs refuse " +
        "a partner that sends any unless you accept the change.",
    ],
    [
      "declared",
      [],
      "Your partner declares no columns for you to receive. This exchange did " +
        "not say which columns to receive, so this run saved that there are " +
        "none. Later runs refuse a partner that sends any unless you accept " +
        "the change.",
    ],
  ] as const)("on a run that %s, for %j", (outcome, columns, expected) => {
    expect(shown(columns, outcome)).toBe(expected);
  });

  test('a name holding `", "` has its quotes doubled, so it reads as one name', () => {
    expect(shown(['program", "county', "zip"])).toBe(
      `Your partner sent: "program"", ""county", "zip". ${FINISHED_TAIL}`,
    );
  });

  test("a name holding a private-key marker is redacted alone, and the names after it stand", () => {
    expect(
      shown(["-----BEGIN PRIVATE KEY-----MIIEvQ", "program", "county"]),
    ).toBe(
      'Your partner sent: "[redacted private key]", "program", "county". ' +
        FINISHED_TAIL,
    );
  });

  test("40 names of 200 characters end at a whole name, with the number left out", () => {
    const names = Array.from({ length: 40 }, (_, index) =>
      `c${String(index)}_`.padEnd(200, "x"),
    );

    const notice = shown(names);

    expect(notice.length).toBeLessThanOrEqual(
      WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
    );
    expect(notice).not.toContain(DISPLAY_TRUNCATION_MARKER);
    const listed = names.filter((name) => notice.includes(`"${name}"`));
    expect(listed.length).toBeGreaterThan(10);
    expect(notice).toBe(
      `Your partner sent: ${listed.map((name) => `"${name}"`).join(", ")}, ` +
        `and ${String(40 - listed.length)} more. ${FINISHED_TAIL}`,
    );
  });
});

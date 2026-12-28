/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement, useState } from "react";

// Load Mantine's stylesheet so the section renders with its real geometry and
// the isolation below is measured on the styles that ship.
import "@mantine/core/styles.css";

import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  demotionNotice,
  editorFromCsv,
  editorWithColumnDisclosure,
  editorWithColumnType,
  editorWithCommonIdName,
  editorWithImportedTerms,
  metadataLabelingRows,
} from "@psi/inviterEditor";
import { commonIdFields } from "@psi/authoring/advancedInvite";
import { inviterLedgerRows } from "@psi/ledger";

import { Ledger } from "@exchange/Ledger";
import { MatchingSharingSection } from "@exchange/MatchingSharingSection";

// The expectations derive their form from this function, so they pin that the
// section's string sink has the same form its chips do, not what that form
// is; the literal FSI/PDI expectations live in
// apps/web/test/unit/components/columnNameDisplay.test.ts.
import { isolatedColumnName } from "@components/ColumnName";

import { createAppMount } from "./renderApp";
import { visualOrderWithin } from "./visualOrder";

import type { AcquiredCsv } from "@psi/inviterEditor";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { OutputDirection } from "@psi/authoring/advancedInvite";

// The inviter's step 2 states what the partner will receive in two voices at
// once -- the chip list a sighted operator reads and the live region a screen
// reader hears -- over the operator's OWN CSV headers. This pins that both
// voices have the same name, isolated rather than escaped; @components/ColumnName
// states what the isolation contains and what it does not.

// A right-to-left override (U+202E) and a zero-width joiner (U+200D): the two
// classes that make a header read differently from its bytes. The name is
// unrecognized and marked to send, so it is in the disclosed set while the
// linkage columns beside it stay out of it.
const RLO = "\u202E";
const bidiColumn = `notes${RLO}evil\u200D`;

const app = createAppMount();

// The linkage columns hold values their type infers from; anything else is a
// placeholder, and {@link editorSendingUnrecognized} marks it to send.
const SAMPLE_VALUES: Record<string, string> = {
  client_id: "1",
  first_name: "Ann",
  last_name: "Lee",
  dob: "01/02/1990",
};

function csvOf(columns: Array<string>): AcquiredCsv {
  return {
    fileName: "clients.csv",
    sizeBytes: 4096,
    rawRows: [
      Object.fromEntries(
        columns.map((column) => [column, SAMPLE_VALUES[column] ?? "x"]),
      ),
    ],
    columns,
    rowCount: 1,
  };
}

const csv = csvOf(["client_id", "first_name", "last_name", "dob", bidiColumn]);

function mountMetadata(
  metadata: Metadata,
  announcement: string,
  ownColumnsMetadata?: Metadata,
  direction: OutputDirection = "both",
) {
  const noop = () => undefined;
  app.render(
    createElement(MatchingSharingSection, {
      algorithm: "psi",
      onAlgorithm: noop,
      direction,
      onDirection: noop,
      metadata,
      onColumnType: noop,
      onColumnDisclosure: noop,
      commonIds: [],
      onCommonIdName: noop,
      ownColumns: "none" as const,
      ownColumnsMetadata,
      onOwnColumns: noop,
      matchingKey: { chosen: false, withheld: undefined },
      onMatchingKey: noop,
      announcement,
      onContinue: noop,
    }),
  );
}

/** The seed over `acquired` with each column that inference does not recognize
 * (the seed lists it as ignored) marked to send through the step's own edit. */
function editorSendingUnrecognized(acquired: AcquiredCsv) {
  const seeded = editorFromCsv("Dana Okafor", acquired);
  return seeded.draft.metadata
    .filter((column) => column.role === "ignored")
    .reduce(
      (editor, column) =>
        editorWithColumnDisclosure(editor, acquired, column.name, "payload")
          .editor,
      seeded,
    );
}

function mountColumns(columns: Array<string>) {
  mountMetadata(editorSendingUnrecognized(csvOf(columns)).draft.metadata, "");
}

function mountSection() {
  mountColumns(csv.columns);
}

/** What the step's polite regions currently say, in document order. */
function liveRegionTexts(): Array<string | null> {
  return [...app.container.querySelectorAll('[role="status"]')].map(
    (element) => element.textContent,
  );
}

afterEach(() => {
  app.unmount();
});

describe("inviter sharing summary: one column name in both voices", () => {
  test("a header containing a bidi override reads alike in the chips and the announcement", async () => {
    mountSection();
    await expect
      .element(
        page.getByText("you will send your partner these elements", {
          exact: false,
        }),
      )
      .toBeInTheDocument();

    // Every name the step shows is a <bdi> the browser actually isolates --
    // asserted through the computed style, so a <bdi> the engine does not
    // isolate fails here rather than passing on the element name alone. In
    // document order: one grid row header per column, then the disclosed
    // column's chip. Each holds the operator's own header verbatim, so what
    // they select and copy is that header and nothing more.
    const isolates = [...app.container.querySelectorAll("bdi")];
    expect(isolates.map((element) => element.textContent)).toEqual([
      ...csv.columns,
      bidiColumn,
    ]);
    for (const element of isolates) {
      expect(getComputedStyle(element).unicodeBidi).toBe("isolate");
    }

    // The live region is a string sink, so it holds the isolate as characters
    // instead: the spoken summary names the same set the chips do, and neither
    // form can reorder the copy around it. Debounced, so poll for it.
    await expect
      .poll(() => liveRegionTexts(), { timeout: 3_000 })
      .toContain(
        `Columns sent to your partner: ${isolatedColumnName(bidiColumn)}.`,
      );

    // Nothing on the step shows the escaped form -- the whole step, not one
    // surface, since what holds them together is that none of them escapes: a
    // single site put back on sanitizeForDisplay fails here.
    expect(app.container.textContent).not.toContain(
      sanitizeForDisplay(bidiColumn),
    );
    expect(app.container.textContent).toContain(RLO);
  });
});

describe("a column set to be sent where the partner may receive no results", () => {
  const listed = () =>
    page.getByText("you will send your partner these elements", {
      exact: false,
    });
  const metadata = editorSendingUnrecognized(csv).draft.metadata;

  test("is named as sent only where the partner receives them", async () => {
    mountMetadata(metadata, "", undefined, "partner");
    await expect.element(listed()).toBeInTheDocument();
    await expect
      .poll(liveRegionTexts)
      .toContain(
        `Columns sent to your partner: ${isolatedColumnName(bidiColumn)}.`,
      );

    mountMetadata(metadata, "", undefined, "inviter");
    await expect
      .element(
        page.getByText("Only you receive the matched results", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    expect(listed().query()).toBeNull();
    await expect
      .poll(liveRegionTexts)
      .toContain("No columns will be sent to your partner.");
  });
});

describe("a common ID in the column table", () => {
  /** The use the table shows for the column. */
  function shownUse(name: string): string | undefined {
    return page
      .getByLabelText(`How ${isolatedColumnName(name)} is used`)
      .element()
      .querySelector("option:checked")?.textContent;
  }

  test("is the record identifier where it labels the rows, not used to match", async () => {
    const { draft } = editorFromCsv(
      "Dana Okafor",
      csvOf(["Medicaid ID", "first_name", "last_name", "dob"]),
    );
    mountMetadata(draft.metadata, "", metadataLabelingRows(draft));
    await expect
      .element(page.getByRole("heading", { name: "How each column is used" }))
      .toBeInTheDocument();
    expect(shownUse("Medicaid ID")).toBe("Unique record identifier - not sent");
    expect(shownUse("dob")).toBe("Used to match - not sent");
  });

  test("is the record identifier, sent, where a configuration states it", async () => {
    const { draft } = editorFromCsv(
      "Dana Okafor",
      csvOf(["Medicaid ID", "first_name", "last_name", "dob"]),
    );
    mountMetadata(
      draft.metadata.map((column) =>
        column.name === "Medicaid ID"
          ? { ...column, role: "identifier" as const, isPayload: true }
          : column,
      ),
      "",
    );
    await expect
      .element(page.getByRole("heading", { name: "How each column is used" }))
      .toBeInTheDocument();
    expect(shownUse("Medicaid ID")).toBe(
      "Unique record identifier - sent to your partner",
    );
  });
});

describe("a common ID's name in the column table", () => {
  const NAME_LABEL = "Common ID name for Medicaid ID";

  const acquired = csvOf(["Medicaid ID", "case", "last_name", "dob"]);

  /** The step over a live draft, so an edit reads back what the draft holds. */
  function LiveSection() {
    const [editor, setEditor] = useState(() =>
      editorFromCsv("Dana Okafor", acquired),
    );
    const noop = () => undefined;
    return createElement(MatchingSharingSection, {
      algorithm: "psi",
      onAlgorithm: noop,
      direction: "both",
      onDirection: noop,
      metadata: editor.draft.metadata,
      onColumnType: (column, type) =>
        setEditor(
          (current) =>
            editorWithColumnType(current, acquired, column, type).editor,
        ),
      onColumnDisclosure: noop,
      commonIds: commonIdFields(editor.draft),
      onCommonIdName: (name, typed) =>
        setEditor((current) => editorWithCommonIdName(current, name, typed)),
      ownColumns: "none",
      onOwnColumns: noop,
      matchingKey: { chosen: false, withheld: undefined },
      onMatchingKey: noop,
      announcement: "",
      onContinue: noop,
    });
  }

  test("is typed under its column, and no other column has one", async () => {
    app.render(createElement(LiveSection));
    const input = page.getByLabelText(NAME_LABEL);
    await expect.element(input).toHaveValue("common_id");
    expect(app.container.querySelectorAll("input[maxlength]")).toHaveLength(1);
    await userEvent.fill(input, "");
    await userEvent.type(input, "Member number");
    await expect.element(input).toHaveValue("Member number");
    await expect.element(input).toHaveFocus();
  });

  test("each column set to Common ID has its own name", async () => {
    app.render(createElement(LiveSection));
    await userEvent.selectOptions(
      page.getByLabelText(`Type for ${isolatedColumnName("case")}`),
      "common_id",
    );
    const second = page.getByLabelText("Common ID name for case");
    await expect.element(second).toHaveValue("common_id_2");
    await userEvent.fill(second, "Case number");
    await userEvent.fill(page.getByLabelText(NAME_LABEL), "Medicaid number");
    await expect.element(second).toHaveValue("Case number");
    await expect
      .element(page.getByLabelText(NAME_LABEL))
      .toHaveValue("Medicaid number");
  });

  test("a refused name stays as typed, with what to do about it", async () => {
    app.render(createElement(LiveSection));
    const input = page.getByLabelText(NAME_LABEL);
    await userEvent.fill(input, "");
    await expect.element(input).toHaveValue("");
    await userEvent.tab();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("Enter a Common ID name.");
    await userEvent.fill(input, "last_name");
    await expect.element(input).toHaveValue("last_name");
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent(
        "Another field already has this Common ID name. Enter a different one.",
      );
    await userEvent.fill(input, "Plan code");
    await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
  });
});

describe("column-name isolation: what the wrapper does not contain", () => {
  // The isolate class is the isolation's own residual: per UAX #9 BD9/X6a a name
  // holding an unmatched PDI closes the wrapper's isolate early, and the copy
  // after the break is laid out at the paragraph's level rather than the name's.
  // What that costs is measured here rather than argued from the standard, on both
  // forms the module ships -- the characters a string sink holds, and the <bdi>
  // whose computed `unicode-bidi: isolate` is the markup form.
  //
  // Guard versus document: every "does not contain" case here is a measurement
  // and passes with or without the wrapper, since the residual survives it. What
  // guards the isolation is the form assertions -- the toContain of the wrapped
  // name here and in the ledger case below, plus exchange.test.ts's rendered-notice
  // expectation -- each of which fails on a sink composing raw names.
  //
  // Which sinks share the residual no longer decides what an operator's header
  // can do to their screen: every name below is composed here as a prop, while a
  // name read from a CSV loses all nine bidi control characters at core's parse
  // boundary (`sanitizingHeaderTransform`, packages/csv/src/file.ts), so
  // neither the unmatched PDI nor the open override this measures survives to any
  // sink. What remains for the sinks that were left undriven -- the
  // check-your-answers "Columns shared" row, the acceptor ledger's send row, the
  // visually-hidden live regions, and the accessible-name compositions in
  // MatchingSharingSection and MetadataGrid -- is a name entering by some route
  // other than a CSV header. Nothing bounds that today: the terms schema's
  // name-class fields are length-bounded strings, and adding the bound is the
  // next change's work rather than this wrapper's.
  //
  // Written as escapes, never as raw bytes, so the source of a test about
  // invisible characters is itself readable.
  const PDI = "\u2069";

  /** A header the wrapper contains: one unclosed override, which the wrapper's
   * own PDI terminates. */
  const containedName = `pre${RLO}evil`;

  /** A header the wrapper does NOT contain: the unmatched PDI closes the isolate
   * after "pre", leaving the override that follows it open over the copy after
   * the wrapper. The string form of this name is
   * FSI + "pre" + PDI + "mid" + RLO + "evil" + PDI. */
  const residualName = `pre${PDI}mid${RLO}evil`;

  /** The visual order of the three names as a string sink lays them out: one
   * comma-joined sentence, each name isolated as characters because no element
   * can hold it there. */
  async function isolatedStringOrder(name: string): Promise<Array<string>> {
    app.render(
      createElement(
        "p",
        null,
        `Columns sent to your partner: ${["one", name, "post"]
          .map(isolatedColumnName)
          .join(", ")}.`,
      ),
    );
    await expect
      .element(
        page.getByText("Columns sent to your partner:", { exact: false }),
      )
      .toBeInTheDocument();
    const paragraph = app.container.querySelector("p") as Element;
    return visualOrderWithin(paragraph, ["one", "evil", "post"]);
  }

  /** The same measurement on the element form: the name in a <bdi> with inline
   * copy on either side. */
  async function bdiInlineOrder(name: string): Promise<Array<string>> {
    app.render(
      createElement(
        "p",
        null,
        "Columns sent to your partner: one, ",
        createElement("bdi", null, name),
        ", post.",
      ),
    );
    await expect
      .element(
        page.getByText("Columns sent to your partner:", { exact: false }),
      )
      .toBeInTheDocument();
    const paragraph = app.container.querySelector("p") as Element;
    return visualOrderWithin(paragraph, ["one", "evil", "post"]);
  }

  test("the string form contains an override the name leaves open", async () => {
    expect(await isolatedStringOrder(containedName)).toEqual([
      "one",
      "evil",
      "post",
    ]);
  });

  test("the string form does not contain one behind an unmatched PDI", async () => {
    // The residual, driven: the early PDI ends the wrapper, so the override runs
    // on and moves the name's tail past the name listed after it -- the exact
    // reordering the wrapper prevents above.
    expect(await isolatedStringOrder(residualName)).toEqual([
      "one",
      "post",
      "evil",
    ]);
  });

  test("the element form contains an override the name leaves open", async () => {
    expect(await bdiInlineOrder(containedName)).toEqual([
      "one",
      "evil",
      "post",
    ]);
  });

  test("the element form leaks over inline copy behind an unmatched PDI", async () => {
    // Whether the <bdi> shares the string form's hole is a question about the
    // browser's layout, not about UAX #9, so it is measured rather than reasoned:
    // this is that measurement.
    expect(await bdiInlineOrder(residualName)).toEqual(["one", "post", "evil"]);
  });

  test("the demotion notice names every column the rule displaces at once", async () => {
    // Why the notice is a site where the residual can reach something: two
    // identifiers an authored metadata block declares are displaced together when
    // a third column takes the role, so the notice sets separators between the
    // names and its sentence after them. Driven through the editing path the
    // step's selects call, so the shape asserted here is the shape the rule
    // produces.
    const acquired = csvOf(["id", "identifier", "first_name", "post_id"]);
    const seeded = editorFromCsv("Dana Okafor", acquired);
    const loaded = editorWithImportedTerms(
      seeded,
      acquired,
      seeded.seed.terms,
      seeded.seed.metadata.map((column) =>
        column.name === "identifier"
          ? { ...column, role: "identifier" as const, isPayload: true }
          : column,
      ),
    );
    const { editor, demotedIdentifiers } = editorWithColumnDisclosure(
      loaded,
      acquired,
      "post_id",
      "identifier",
    );
    expect(demotedIdentifiers).toEqual(["id", "identifier"]);

    const notice = demotionNotice(demotedIdentifiers);
    expect(notice).toContain(
      `${isolatedColumnName("id")}, ${isolatedColumnName("identifier")} changed`,
    );
    mountMetadata(editor.draft.metadata, notice);
    await expect
      .element(page.getByText("changed to ignored", { exact: false }))
      .toMatchTextContent(notice);
  });

  test("the demotion notice does not contain one behind an unmatched PDI", async () => {
    // The same measurement as the string form above, at the shipped sink: the
    // notice's own trailing copy is what the override runs over. Driven through
    // the editing path the selects call -- retype the residual header to the
    // identifier type, mark it the record identifier (displacing the seeded
    // post_id), then hand the role back to post_id -- so the name in the notice
    // is the one the rule displaced rather than a prop the test chose.
    const acquired = csvOf([
      "first_name",
      "last_name",
      residualName,
      "post_id",
    ]);
    const typed = editorWithColumnType(
      editorFromCsv("Dana Okafor", acquired),
      acquired,
      residualName,
      "identifier",
    );
    const claimed = editorWithColumnDisclosure(
      typed.editor,
      acquired,
      residualName,
      "identifier",
    );
    const { editor, demotedIdentifiers } = editorWithColumnDisclosure(
      claimed.editor,
      acquired,
      "post_id",
      "identifier",
    );
    expect(demotedIdentifiers).toEqual([residualName]);

    mountMetadata(editor.draft.metadata, demotionNotice(demotedIdentifiers));
    await expect
      .element(page.getByText("changed to ignored", { exact: false }))
      .toBeInTheDocument();
    const notice = page
      .getByText("changed to ignored", { exact: false })
      .element();
    expect(visualOrderWithin(notice, ["pre", "evil", "changed to"])).toEqual([
      "pre",
      "changed to",
      "evil",
    ]);
  });

  test("the ledger's send row does not contain one behind an unmatched PDI", async () => {
    // The standing ledger's "You will send" row joins the disclosed names with
    // literal separators into one string value, so it is a sink of the shape the
    // residual reaches. Driven through the shipped composer and the shipped
    // Ledger rather than a hand-built row, so what is measured is what the screen
    // renders beside step 2.
    const acquired = csvOf([
      "client_id",
      "first_name",
      "last_name",
      "dob",
      residualName,
      "post",
    ]);
    app.render(
      createElement(Ledger, {
        rows: inviterLedgerRows(
          editorSendingUnrecognized(acquired),
          "browser",
          "browser",
        ),
      }),
    );
    await expect
      .element(page.getByText("You will send", { exact: false }))
      .toBeInTheDocument();

    const sendRow = [...app.container.querySelectorAll("dl > div")].find(
      (row) => row.querySelector("dt")?.textContent.startsWith("You will send"),
    );
    const value = sendRow?.querySelector("dd") as HTMLElement;

    // The wrapped form, so a row put back on raw names fails here: this half is
    // the isolation's guard, the order below is the residual's measurement.
    expect(value.textContent).toContain(isolatedColumnName(residualName));
    expect(visualOrderWithin(value, ["pre", "evil", "post"])).toEqual([
      "pre",
      "post",
      "evil",
    ]);
  });

  test("both element sites on the step contain it at the block boundary", async () => {
    // Neither ColumnName element site here puts inline copy beside the name: the
    // grid row header and the chip are each the whole of their own block, so the
    // leak the check above measures has nothing to run over. That structure is the
    // containment, so it is asserted rather than described -- a separator or a
    // marker added inside either block makes the leak reachable and fails here.
    mountColumns([
      "client_id",
      "first_name",
      "last_name",
      "dob",
      residualName,
      "post",
    ]);
    await expect
      .element(
        page.getByText("you will send your partner these elements", {
          exact: false,
        }),
      )
      .toBeInTheDocument();

    const holders = [...app.container.querySelectorAll("bdi")]
      .filter((element) => element.textContent === residualName)
      .map((element) => element.parentElement as HTMLElement);
    expect(holders.map((element) => element.tagName)).toEqual(["TH", "LI"]);
    for (const holder of holders) {
      expect(holder.textContent).toBe(residualName);
      expect(getComputedStyle(holder).display).not.toBe("inline");
    }

    // And the block after each one keeps its place: the next grid row's header and
    // the next chip, measured at glyph level as everything above is.
    const [rowHeader, chip] = holders;
    expect(
      visualOrderWithin(rowHeader.closest("tbody") as Element, [
        "pre",
        "evil",
        "post",
      ]),
    ).toEqual(["pre", "evil", "post"]);
    expect(
      visualOrderWithin(chip.closest("ul") as Element, ["pre", "evil", "post"]),
    ).toEqual(["pre", "evil", "post"]);
  });
});

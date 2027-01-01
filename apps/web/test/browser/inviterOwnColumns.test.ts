/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test } from "vitest";

import { page } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import { inferMetadata } from "@alcove/linkage-terms/metadata";

import {
  MATCHING_KEY_LABEL,
  MATCHING_KEY_WITHHELD_COPY,
} from "@psi/matchingKeyModel";
import {
  OWN_COLUMNS_EMPTY_ALL_NOTICE,
  OWN_COLUMNS_EMPTY_DISCLOSED_NOTICE,
  OWN_COLUMNS_LABELS,
  OWN_RESULT_FILE_LOCAL_NOTICE,
} from "@psi/ownColumnsModel";
import { MatchingSharingSection } from "@exchange/MatchingSharingSection";

import { createAppMount } from "./renderApp";
import { readyDisclosures } from "./collapsePanels";

import type { MatchingKeyUnavailableReason } from "@alcove/linkage-terms/matchingKeyAvailability";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { OwnColumnsChoice } from "@psi/ownColumnsModel";

// The "Your own result file" section as the operator meets it on step 2: the
// own-columns control's three states and what each says the result file will
// hold, the matched-key choice beside it, the statement that both are local,
// and what is left of the section where the exchange gives this party no
// result table.

const app = createAppMount();

// client_id/first_name/last_name/dob infer matching roles; program_code is not
// in the alias map, so it is declared as sent -- the one column separating "the
// columns I send" from "every column of my file".
const metadata: Metadata = [
  ...inferMetadata(["client_id", "first_name", "last_name", "dob"], []),
  { name: "program_code", type: "other", role: "payload", isPayload: true },
];

// A file whose only column is the record identifier: the result already begins
// with it, so `all` selects nothing.
const identifierOnlyMetadata = inferMetadata(["client_id"], []);

// A file of matching columns and nothing else: the columns are there, but they
// are role linkage rather than payload, so `disclosed` selects nothing.
const linkageOnlyMetadata = inferMetadata(
  ["client_id", "first_name", "last_name", "dob"],
  [],
);

async function mount(
  ownColumns: OwnColumnsChoice | undefined,
  columns: Metadata = metadata,
  withheld?: MatchingKeyUnavailableReason,
) {
  const chosen: Array<OwnColumnsChoice> = [];
  app.render(
    createElement(MatchingSharingSection, {
      algorithm: "psi",
      onAlgorithm: () => undefined,
      direction: "both",
      onDirection: () => undefined,
      metadata: columns,
      onColumnType: () => undefined,
      onColumnDisclosure: () => undefined,
      commonIds: [],
      onCommonIdName: () => undefined,
      ownColumns,
      onOwnColumns: (choice: OwnColumnsChoice) => chosen.push(choice),
      matchingKey: { chosen: false, withheld },
      onMatchingKey: () => undefined,
      announcement: "",
      onContinue: () => undefined,
    }),
  );
  // Its tests read the container synchronously, so wait for the render to
  // commit rather than for one macrotask, which a loaded page can outrun.
  await readyDisclosures(app.container);
  return chosen;
}

/** The chip list under the control, in visual order. The step's other list is
 * the send summary above it, so the last one on the screen is this one. */
function keptColumns(): Array<string> {
  const lists = [...app.container.querySelectorAll("ul")];
  const kept = lists.at(-1);
  if (kept === undefined) return [];
  return [...kept.querySelectorAll("li")].map((item) => item.textContent);
}

const sectionHeading = () =>
  page.getByRole("heading", { name: "Your own result file" });

const matchingKeyBox = () =>
  page.getByRole("checkbox", { name: MATCHING_KEY_LABEL });

afterEach(() => {
  app.unmount();
});

describe("the own-columns control's states", () => {
  test("the default state offers all three choices and lists nothing kept", async () => {
    await mount("none");
    const select = page.getByLabelText(
      "What your result file holds beside your partner's values",
    );
    await expect.element(select).toBeInTheDocument();

    expect(
      [
        ...app.container.querySelectorAll<HTMLOptionElement>("select option"),
      ].map((option) => option.textContent),
    ).toEqual(expect.arrayContaining(Object.values(OWN_COLUMNS_LABELS)));

    // With nothing chosen the step names no column of this party's own: the
    // only chip list on the screen is the send summary above the control.
    expect(app.container.textContent).not.toContain(
      "your result file will also hold these columns of your own",
    );
  });

  test("the disclosed state names the columns this party sends", async () => {
    await mount("disclosed");
    expect(keptColumns()).toEqual(["program_code"]);
  });

  test("the all state names every declared column but the identifier", async () => {
    await mount("all");
    // client_id heads every result row already, so writing it again would head
    // one input column twice.
    expect(keptColumns()).toEqual([
      "first_name",
      "last_name",
      "dob",
      "program_code",
    ]);
  });

  test("a change reports the chosen state to the host", async () => {
    const chosen = await mount("none");
    await page
      .getByLabelText(
        "What your result file holds beside your partner's values",
      )
      .selectOptions(OWN_COLUMNS_LABELS.all);
    expect(chosen).toEqual(["all"]);
  });

  test("one section holds both choices and says once that they are local", async () => {
    await mount("none");
    await expect.element(sectionHeading()).toBeVisible();
    await expect.element(matchingKeyBox()).toBeEnabled();
    expect(
      app.container.textContent.split(OWN_RESULT_FILE_LOCAL_NOTICE),
    ).toHaveLength(2);
    expect(
      [...app.container.querySelectorAll("h2")].map(
        (heading) => heading.textContent,
      ),
    ).toEqual([
      "What the exchange produces",
      "How each column is used",
      "Your own result file",
    ]);
  });

  test("single-pass matching says why the matched-key choice is off", async () => {
    await mount("none", metadata, "single-pass");
    await expect.element(matchingKeyBox()).toBeDisabled();
    expect(app.container.textContent).toContain(
      MATCHING_KEY_WITHHELD_COPY["single-pass"],
    );
  });

  test("a count-only exchange, which writes no result file, shows no section", async () => {
    await mount(undefined, metadata, "count-only");
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toBeInTheDocument();
    expect(sectionHeading().query()).toBeNull();
    expect(matchingKeyBox().query()).toBeNull();
  });

  test("`all` over an identifier-only file says the file holds nothing else", async () => {
    await mount("all", identifierOnlyMetadata);
    expect(app.container.textContent).not.toContain(
      "your result file will also hold these columns of your own",
    );
    expect(app.container.textContent).toContain("No column left to add");
    expect(app.container.textContent).toContain(OWN_COLUMNS_EMPTY_ALL_NOTICE);
  });

  test("`disclosed` over a linkage-only file says none is marked as sent", async () => {
    // The file has three columns beside the identifier; matching is what they
    // are for, so none of them is sent and the selection names none.
    await mount("disclosed", linkageOnlyMetadata);
    expect(app.container.textContent).not.toContain(
      "your result file will also hold these columns of your own",
    );
    expect(app.container.textContent).toContain("No column left to add");
    expect(app.container.textContent).toContain(
      OWN_COLUMNS_EMPTY_DISCLOSED_NOTICE,
    );
    expect(app.container.textContent).not.toContain(
      OWN_COLUMNS_EMPTY_ALL_NOTICE,
    );
  });

  test("an exchange with no result table for this party offers no control and says why", async () => {
    await mount(undefined, metadata, "no-output");
    expect(
      page
        .getByLabelText(
          "What your result file holds beside your partner's values",
        )
        .query(),
    ).toBeNull();
    await expect.element(matchingKeyBox()).toBeDisabled();
    expect(app.container.textContent).toContain(
      MATCHING_KEY_WITHHELD_COPY["no-output"],
    );
    expect(app.container.textContent).not.toContain(
      OWN_RESULT_FILE_LOCAL_NOTICE,
    );
    // The step's own sharing choices are untouched by the control's absence.
    expect(app.container.textContent).toContain("Matching & sharing");
  });
});

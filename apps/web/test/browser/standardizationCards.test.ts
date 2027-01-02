/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement, useState } from "react";

import {
  authoredLinkageFields,
  getDefaultLinkageTerms,
} from "@alcove/standardization/builtInLinkageTerms";
import { getDefaultStandardization } from "@alcove/standardization/builtInStandardization";

import {
  MAX_PEOPLE_PER_VALUE_REFUSAL,
  transformationWithCleaningSettings,
} from "@psi/standardizationAuthoring";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import { StandardizationCards } from "@components/StandardizationCards";
import { columnSamplesFromRows } from "@psi/columnSamples";

import { createAppMount } from "./renderApp";
import { expandFieldCards } from "./fieldCards";
import { expectNoAccessibilityViolations } from "./accessibilityRules";
import { expectNoAxeViolations } from "./axeScan";

import type { CleaningSettings } from "@psi/standardizationAuthoring";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

const app = createAppMount();

afterEach(app.unmount);

// Two first_name columns (a maiden and a current name) plus a date, so a same-typed
// field has a second column free to bind -- the multi-field scenario the add/remove
// affordances exist for.
const metadata: Metadata = [
  { name: "maiden_col", type: "first_name", role: "linkage", isPayload: false },
  {
    name: "current_col",
    type: "first_name",
    role: "linkage",
    isPayload: false,
  },
  { name: "dob_col", type: "date_of_birth", role: "linkage", isPayload: false },
];
const rawRows = [{ maiden_col: "Smith", current_col: "Jones", dob_col: "X" }];
const columnSamples = columnSamplesFromRows(
  rawRows,
  metadata.map((column) => column.name),
);

type CardsProps = Parameters<typeof StandardizationCards>[0];

function render(
  standardization: Standardization,
  overrides: Partial<CardsProps> = {},
) {
  app.render(
    createElement(StandardizationCards, {
      standardization,
      declaredFields: authoredLinkageFields(metadata, standardization),
      metadata,
      columnSamples,
      onStepsChange: () => {},
      onInputColumnChange: () => {},
      onMissingField: "skip",
      ...overrides,
    }),
  );
}

describe("StandardizationCards: per-field binding and multi-field affordances", () => {
  // One first_name field plus a date: the first_name type has a second column free,
  // so the "add another" affordance is offered when the host supplies onAddField.
  const oneNameField: Standardization = [
    { output: "first_name", input: "maiden_col", steps: [] },
    { output: "date_of_birth", input: "dob_col", steps: [] },
  ];

  test("the input-column binding is a labelled combobox when the type has more than one column", async () => {
    render(oneNameField);
    // Cards start collapsed to their label; expand to reach the binding control.
    await expandFieldCards();
    // The shared StandardizationStepEditor renders the binding as a Mantine Select
    // named by its label; reachable by role + accessible name on both pages.
    await expect
      .element(page.getByRole("combobox", { name: "Column to clean" }))
      .toBeInTheDocument();
  });

  test("the add-another-field affordance fires onAddField with the type when a free column exists", async () => {
    const onAddField = vi.fn<(type: string) => void>();
    render(oneNameField, { onAddField });
    const addButton = page.getByRole("button", {
      name: "Add another first name field",
    });
    await expect.element(addButton).toBeInTheDocument();
    await userEvent.click(addButton);
    // The component gates the affordance (a free column of the type exists) and emits
    // only the type; the host owns the append behavior.
    expect(onAddField).toHaveBeenCalledWith("first_name");
  });

  test("no add affordance when onAddField is omitted (the acceptor case)", async () => {
    render(oneNameField);
    await expandFieldCards();
    // Wait for the cards to commit before asserting the affordance's absence.
    await expect
      .element(page.getByRole("combobox", { name: "Column to clean" }))
      .toBeInTheDocument();
    expect(
      page
        .getByRole("button", { name: "Add another first name field" })
        .elements(),
    ).toHaveLength(0);
  });

  test("a same-typed pair offers one remove control per field and fires onRemoveField", async () => {
    // Two first_name fields bound to distinct columns: each is removable. With both
    // columns bound there is no free one, so no add control is offered.
    const twoNameFields: Standardization = [
      { output: "first_name", input: "maiden_col", steps: [] },
      { output: "first_name_2", input: "current_col", steps: [] },
      { output: "date_of_birth", input: "dob_col", steps: [] },
    ];
    const onRemoveField = vi.fn<(output: string) => void>();
    render(twoNameFields, { onAddField: () => {}, onRemoveField });
    // Cards start collapsed; expand them to reach the per-field remove controls.
    await expandFieldCards();
    // One remove control per same-typed field (two), none for the lone date.
    await expect
      .poll(
        () =>
          page.getByRole("button", { name: "Remove this field" }).elements()
            .length,
      )
      .toBe(2);
    // Both columns are bound, so no free one and no add control.
    expect(
      page
        .getByRole("button", { name: "Add another first name field" })
        .elements(),
    ).toHaveLength(0);
    await userEvent.click(
      page.getByRole("button", { name: "Remove this field" }).first(),
    );
    expect(onRemoveField).toHaveBeenCalledWith("first_name");
  });

  test("no remove control on a lone field, nor when onRemoveField is omitted", async () => {
    const twoNameFields: Standardization = [
      { output: "first_name", input: "maiden_col", steps: [] },
      { output: "first_name_2", input: "current_col", steps: [] },
    ];
    // A same-typed pair, but no onRemoveField supplied: the affordance never renders.
    render(twoNameFields);
    await expandFieldCards();
    // Wait for the cards to commit before asserting the affordance's absence.
    await expect
      .element(page.getByRole("combobox", { name: "Column to clean" }).first())
      .toBeInTheDocument();
    expect(
      page.getByRole("button", { name: "Remove this field" }).elements(),
    ).toHaveLength(0);
  });
});

test("an opened card with a number field passes the rule scan", async () => {
  render([
    {
      output: "first_name",
      input: "maiden_col",
      steps: [{ function: "pad_left", params: { length: 5, char: "0" } }],
    },
  ]);
  await expandFieldCards();
  await userEvent.click(page.getByRole("button", { name: /^Pad left/ }));
  const more = page.getByRole("button", { name: /^Increase / });
  await expect.element(more).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: /^Decrease / }))
    .toBeVisible();
  expectNoAccessibilityViolations(app.container);
  await expectNoAxeViolations(app.container);
});

describe("StandardizationCards: the limit and last-name rule beside the steps", () => {
  const ruled: Standardization = [
    {
      output: "first_name",
      input: "maiden_col",
      steps: [],
      maxPeoplePerValue: 3,
      nullIfLastName: { values: ["JOHN"], lastNames: ["DOE"] },
    },
  ];
  const unruled: Standardization = [
    { output: "first_name", input: "maiden_col", steps: [] },
  ];

  type SettingsSpy = (output: string, settings: CleaningSettings) => void;

  /** The cards over a standardization they edit in place, as a host does. */
  function StatefulCards({
    initial,
    onCleaningSettingsChange,
    columns,
  }: {
    initial: Standardization;
    onCleaningSettingsChange: SettingsSpy;
    columns: Metadata;
  }) {
    const [standardization, setStandardization] = useState(initial);
    return createElement(StandardizationCards, {
      standardization,
      declaredFields: authoredLinkageFields(columns, standardization),
      metadata: columns,
      columnSamples,
      onStepsChange: () => {},
      onInputColumnChange: () => {},
      onMissingField: "skip",
      onCleaningSettingsChange: (output, settings) => {
        onCleaningSettingsChange(output, settings);
        setStandardization((current) =>
          current.map((transformation) =>
            transformation.output === output
              ? transformationWithCleaningSettings(transformation, settings)
              : transformation,
          ),
        );
      },
    });
  }

  function renderStateful(
    initial: Standardization,
    columns: Metadata = metadata,
  ) {
    const onCleaningSettingsChange = vi.fn<SettingsSpy>();
    app.render(
      createElement(StatefulCards, {
        initial,
        onCleaningSettingsChange,
        columns,
      }),
    );
    return onCleaningSettingsChange;
  }

  const limitInput = () =>
    page.getByRole("textbox", { name: "Number of people" });
  const limitToggle = () =>
    page.getByRole("button", { name: /^Most people who may share one value/ });
  const ruleToggle = () =>
    page.getByRole("button", { name: /^Drop a value beside a last name/ });
  const openSettings = async () => {
    await expandFieldCards();
    await userEvent.click(limitToggle());
    await userEvent.click(ruleToggle());
  };
  const valuesInput = () =>
    page.getByPlaceholder("Type a value and press Enter");

  test("a field's card shows the limit and the rule it states", async () => {
    renderStateful(ruled);
    await openSettings();
    await expect.element(limitInput()).toHaveValue("3");
    await expect
      .element(page.getByText("JOHN", { exact: true }))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("DOE", { exact: true }))
      .toBeInTheDocument();
  });

  test("editing the limit emits it with the rule kept, and clearing it removes it", async () => {
    const onChange = renderStateful(ruled);
    await openSettings();
    await userEvent.fill(limitInput(), "2");
    expect(onChange).toHaveBeenLastCalledWith("first_name", {
      maxPeoplePerValue: 2,
      nullIfLastName: { values: ["JOHN"], lastNames: ["DOE"] },
    });
    await userEvent.clear(limitInput());
    expect(onChange).toHaveBeenLastCalledWith("first_name", {
      nullIfLastName: { values: ["JOHN"], lastNames: ["DOE"] },
    });
  });

  test("a limit the configuration schema refuses is marked", async () => {
    renderStateful(unruled);
    await openSettings();
    await userEvent.fill(limitInput(), "0");
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent(MAX_PEOPLE_PER_VALUE_REFUSAL);
  });

  test("a value typed into the rule emits the rule", async () => {
    const onChange = renderStateful(unruled);
    await openSettings();
    await userEvent.click(valuesInput());
    await userEvent.keyboard("JANE{Enter}");
    expect(onChange).toHaveBeenLastCalledWith("first_name", {
      nullIfLastName: { values: ["JANE"], lastNames: [] },
    });
  });

  test("a rule with one list empty says it drops nothing until both are filled", async () => {
    renderStateful(unruled);
    await openSettings();
    await userEvent.click(valuesInput());
    await userEvent.keyboard("JANE{Enter}");
    const lastNameNote = page.getByText(
      "Add at least one last name, or this rule drops nothing.",
    );
    await expect.element(lastNameNote).toBeInTheDocument();
    await userEvent.click(
      page.getByPlaceholder("Type a last name and press Enter"),
    );
    await userEvent.keyboard("DOE{Enter}");
    await expect.element(lastNameNote).not.toBeInTheDocument();
    expect(
      page
        .getByText("Add at least one value, or this rule drops nothing.")
        .elements(),
    ).toHaveLength(0);
  });

  test("a value the field's cleaning changes is flagged with its cleaned form", async () => {
    renderStateful([
      {
        output: "first_name",
        input: "maiden_col",
        steps: [{ function: "to_upper_case" }],
      },
    ]);
    await openSettings();
    await userEvent.click(valuesInput());
    await userEvent.keyboard("john{Enter}JANE{Enter}");
    await expect
      .element(
        page.getByText(
          'This field\'s cleaning turns "john" into "JOHN", so it never matches. Enter "JOHN" instead.',
        ),
      )
      .toBeInTheDocument();
    expect(page.getByText(/turns "JANE"/).elements()).toHaveLength(0);
  });

  test("a last name the party's last-name cleaning changes is flagged with its cleaned form", async () => {
    const withLastName: Metadata = [
      ...metadata,
      {
        name: "surname_col",
        type: "last_name",
        role: "linkage",
        isPayload: false,
      },
    ];
    renderStateful(
      [{ output: "first_name", input: "maiden_col", steps: [] }],
      withLastName,
    );
    await openSettings();
    await userEvent.click(
      page.getByPlaceholder("Type a last name and press Enter"),
    );
    await userEvent.keyboard("Doe{Enter}ROE{Enter}");
    await expect
      .element(
        page.getByText(
          'Your last-name cleaning turns "Doe" into "DOE", so it never matches. Enter "DOE" instead.',
        ),
      )
      .toBeInTheDocument();
    expect(page.getByText(/turns "ROE"/).elements()).toHaveLength(0);
  });

  test("a last name is not flagged where the party has no last name column", async () => {
    renderStateful([{ output: "first_name", input: "maiden_col", steps: [] }]);
    await openSettings();
    await userEvent.click(
      page.getByPlaceholder("Type a last name and press Enter"),
    );
    await userEvent.keyboard("Doe{Enter}");
    await expect
      .element(page.getByText("Doe", { exact: true }))
      .toBeInTheDocument();
    expect(page.getByText(/last-name cleaning/).elements()).toHaveLength(0);
  });

  test("the limit cannot be stepped below one person", async () => {
    renderStateful([
      {
        output: "first_name",
        input: "maiden_col",
        steps: [],
        maxPeoplePerValue: 2,
      },
    ]);
    await openSettings();
    const down = page.getByRole("button", {
      name: "One fewer person of shared-value limit",
    });
    await expect.element(down).toBeEnabled();
    await userEvent.click(down);
    await expect.element(limitInput()).toHaveValue("1");
    await expect.element(down).toBeDisabled();
  });

  const coverageNote = () =>
    page.getByText(
      "Coverage counts on this screen are taken before the limit and the last-name rule apply.",
    );

  test.each<[string, Partial<Standardization[number]>]>([
    ["limit", { maxPeoplePerValue: 5 }],
    ["rule", { nullIfLastName: { values: ["JOHN"], lastNames: ["DOE"] } }],
  ])(
    "a %s alone says coverage counts are taken before it applies",
    async (_name, settings) => {
      renderStateful([{ ...unruled[0], ...settings }]);
      await expandFieldCards();
      await expect.element(coverageNote()).toBeInTheDocument();
    },
  );

  test("the closed limit and rule say what is set, and hide their inputs", async () => {
    renderStateful(ruled);
    await expandFieldCards();
    await expect
      .element(limitToggle())
      .toHaveAttribute("aria-expanded", "false");
    await expect
      .element(limitToggle())
      .toMatchTextContent(/^Most people who may share one value\s*3$/);
    await expect
      .element(ruleToggle())
      .toHaveAttribute("aria-expanded", "false");
    await expect
      .element(ruleToggle())
      .toMatchTextContent(
        /^Drop a value beside a last name\s*JOHN beside DOE$/,
      );
    expect(limitInput().elements()).toHaveLength(0);
    expect(
      page.getByRole("group", { name: /^Drop a value beside/ }).elements(),
    ).toHaveLength(0);
  });

  test("the closed limit and rule say that neither is set, with no note on counts", async () => {
    renderStateful(unruled);
    await expandFieldCards();
    await expect.element(limitToggle()).toMatchTextContent(/No limit$/);
    await expect.element(ruleToggle()).toMatchTextContent(/Not set$/);
    expect(coverageNote().elements()).toHaveLength(0);
  });

  test("the first name's default rule shows its value while closed", async () => {
    const named: Metadata = [
      ...metadata,
      {
        name: "last_col",
        type: "last_name",
        role: "linkage",
        isPayload: false,
      },
    ];
    renderStateful(
      getDefaultStandardization(
        named,
        getDefaultLinkageTerms("Agency A", named),
      ),
      named,
    );
    await expandFieldCards();
    await expect
      .element(ruleToggle().first())
      .toMatchTextContent(/JOHN, JANE beside DOE$/);
  });

  test("closing a rule or a limit hides neither its warning nor its refusal", async () => {
    renderStateful([
      {
        ...unruled[0],
        maxPeoplePerValue: 0,
        nullIfLastName: { values: ["JOHN"], lastNames: [] },
      },
    ]);
    await expandFieldCards();
    // A limit to correct mounts open.
    await expect.element(limitInput()).toHaveValue("0");
    await userEvent.click(limitToggle());
    await expect
      .element(limitToggle())
      .toMatchTextContent(new RegExp(`0\\s*${MAX_PEOPLE_PER_VALUE_REFUSAL}$`));
    await expect
      .element(ruleToggle())
      .toMatchTextContent(/JOHN beside no last names$/);
    await expect
      .element(
        page.getByText(
          "Add at least one last name, or this rule drops nothing.",
        ),
      )
      .toBeVisible();
  });

  test("no settings controls when the host does not edit them", async () => {
    render(ruled);
    await expandFieldCards();
    await expect
      .element(page.getByRole("combobox", { name: "Column to clean" }))
      .toBeInTheDocument();
    expect(limitInput().elements()).toHaveLength(0);
    expect(valuesInput().elements()).toHaveLength(0);
  });
});

describe("StandardizationCards: several common ID fields", () => {
  const ids: Metadata = ["A", "B"].map((name) => ({
    name,
    type: "common_id",
    role: "linkage",
    isPayload: false,
  }));
  const fields = [
    { name: 'x", last name\u202e', type: "common_id" as const },
    { name: "case number", type: "common_id" as const },
  ];

  test("each card shows its field's name, escaped, and offers no removal", async () => {
    render(
      fields.map(({ name: output }, at) => ({
        output,
        input: ids[at].name,
        steps: [],
      })),
      { metadata: ids, declaredFields: fields, onRemoveField: () => {} },
    );
    await expandFieldCards();
    const [hostile, plain] = page
      .getByTestId("field-card-toggle")
      .elements()
      .map(({ textContent }) => textContent);
    expect(hostile).toContain(
      `Common ID "${sanitizeForDisplay(fields[0].name).replaceAll('"', '\\"')}"`,
    );
    expect(hostile).not.toContain("\u202e");
    expect(plain).toContain('Common ID "case number"');
    await expect
      .element(page.getByRole("combobox", { name: "Column to clean" }).first())
      .toBeInTheDocument();
    expect(
      page.getByRole("button", { name: "Remove this field" }).elements(),
    ).toHaveLength(0);
  });

  test("a name the inviter typed is the one its card shows", async () => {
    render([{ output: "common_id", input: "A", steps: [] }], {
      metadata: ids,
      declaredFields: [{ name: "common_id", type: "common_id" }],
      commonIdNames: new Map([["common_id", "Member number"]]),
    });
    await expect
      .element(page.getByTestId("field-card-toggle"))
      .toHaveTextContent('Common ID "Member number"');
  });
});

describe("StandardizationCards: an ssn4 field derived from an ssn column", () => {
  test("offers the ssn columns it may be derived from", async () => {
    const ssnMetadata: Metadata = [
      { name: "ssn_a", type: "ssn", role: "linkage", isPayload: false },
      { name: "ssn_b", type: "ssn", role: "linkage", isPayload: false },
    ];
    const standardization: Standardization = [
      { output: "ssn4", input: "ssn_a", steps: [] },
    ];
    app.render(
      createElement(StandardizationCards, {
        standardization,
        declaredFields: authoredLinkageFields(ssnMetadata, standardization),
        metadata: ssnMetadata,
        columnSamples: columnSamplesFromRows(
          [{ ssn_a: "078-05-1120", ssn_b: "219-09-9999" }],
          ["ssn_a", "ssn_b"],
        ),
        onStepsChange: () => {},
        onInputColumnChange: () => {},
        onMissingField: "throw",
      }),
    );
    await expandFieldCards();
    await expect
      .element(page.getByRole("combobox", { name: "Column to clean" }))
      .toBeInTheDocument();
  });
});

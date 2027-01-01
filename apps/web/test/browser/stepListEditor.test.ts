/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement, useState } from "react";

import { StepListEditor } from "@components/StepListEditor";

import { createAppMount } from "./renderApp";

import type { EditableStep } from "@components/StepListEditor";

const app = createAppMount();

afterEach(app.unmount);

// The cross-party trust boundary: the token-embedded key-element transform editor
// (ExpertKeyEditor) drives StepListEditor with NO `allowRawPatterns`, so a
// partner-authored regex must render read-only and the regex family must not be
// offered to add, its fan-out steps apart (`offerFanOut`, below). This pins that
// OFF state -- the security-relevant default. The per-party ON state (raw
// patterns authorable) is covered by standardizationStepEditor.test.ts.
describe("StepListEditor: a token-embedded regex stays read-only without allowRawPatterns", () => {
  const regexStep: EditableStep = {
    function: "filter_regex",
    params: { pattern: "ZZTOPMARK" },
  };

  test("an existing regex step is read-only (no editable pattern), marked advanced", async () => {
    app.render(
      createElement(StepListEditor, {
        steps: [regexStep],
        onStepsChange: () => {},
        addStepLabel: "Add a transform",
      }),
    );

    // The step renders, marked "advanced", with its pattern shown as a read-only
    // monospace note -- never an editable field.
    await expect.element(page.getByText("advanced")).toBeInTheDocument();
    await expect
      .element(page.getByText(/pattern: ZZTOPMARK/))
      .toBeInTheDocument();
    // No textbox exists on this surface: the partner-authored pattern cannot be
    // changed. (With allowRawPatterns the pattern would be an editable TextInput.)
    expect(page.getByRole("textbox").elements()).toHaveLength(0);
  });

  test("the built-in two-character filter is labelled in plain words, its pattern still read-only", async () => {
    app.render(
      createElement(StepListEditor, {
        steps: [{ function: "filter_regex", params: { pattern: "^.{2,}$" } }],
        onStepsChange: () => {},
        addStepLabel: "Add a transform",
      }),
    );

    await expect
      .element(page.getByText("Keep values of at least two characters"))
      .toBeInTheDocument();
    await expect
      .element(page.getByText(/pattern: \^\.\{2,\}\$/))
      .toBeInTheDocument();
    expect(page.getByRole("textbox").elements()).toHaveLength(0);
  });

  test("the raw-pattern family is not offered in the add menu", async () => {
    app.render(
      createElement(StepListEditor, {
        steps: [],
        onStepsChange: () => {},
        addStepLabel: "Add a transform",
      }),
    );

    await page.getByRole("button", { name: "Add a transform" }).click();
    // The standard menu opened...
    await expect.element(page.getByText("Letter case")).toBeInTheDocument();
    // ...but the raw-pattern (regex) group is absent: regex cannot be added here.
    expect(page.getByText("Raw patterns (advanced)").elements()).toHaveLength(
      0,
    );
  });
});

// The key-element editor's setting: a key element accepts a fan-out step, so
// that step alone of the regex family is offered and editable there.
describe("StepListEditor: offerFanOut admits the fan-out steps alone", () => {
  test("the add menu offers the fan-out steps and no other raw pattern", async () => {
    const emitted: Array<Array<EditableStep>> = [];
    app.render(
      createElement(StepListEditor, {
        steps: [],
        onStepsChange: (steps) => emitted.push(steps),
        addStepLabel: "Add a transform",
        offerFanOut: true,
      }),
    );

    await page.getByRole("button", { name: "Add a transform" }).click();
    const splitOn = page.getByRole("menuitem", { name: "Split on" });
    await expect.element(splitOn).toBeInTheDocument();
    for (const name of ["Filter (regex)", "Extract (regex)", "Replace (regex)"])
      expect(page.getByRole("menuitem", { name }).elements()).toHaveLength(0);

    await splitOn.click();
    expect(emitted).toEqual([
      [{ function: "split_on", params: { includeOriginal: false } }],
    ]);
  });

  test("a fan-out step is editable while another regex step stays read-only", async () => {
    app.render(
      createElement(StepListEditor, {
        steps: [
          { function: "split_on", params: { delimiter: "-" } },
          { function: "filter_regex", params: { pattern: "ZZTOPMARK" } },
        ],
        onStepsChange: () => {},
        addStepLabel: "Add a transform",
        offerFanOut: true,
      }),
    );

    await expect
      .element(page.getByRole("textbox", { name: "Delimiter pattern" }))
      .toHaveValue("-");
    await expect
      .element(
        page.getByRole("switch", { name: "Keep the original value too" }),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByText(/pattern: ZZTOPMARK/))
      .toBeInTheDocument();
    expect(
      page.getByRole("textbox", { name: "Pattern", exact: true }).elements(),
    ).toHaveLength(0);
  });
});

// The library's window validation rejects a dead end with a refusal naming the
// key; getting from that refusal to a marked element, step, and bound is this
// render's job. ParamInput keeps its own copy of the empty/optional rule
// `isStepValid` composes, so the invariant checked in
// advancedInviteValidation.test.ts (every dead window is one the descriptors
// reject) reaches the operator only while this copy still marks the input.
describe("StepListEditor: a bound left unfilled is marked on its own input", () => {
  const START = "Start position";
  const LENGTH = "Length";

  // Every window shape the library grades dead, each paired with the bound (or
  // bounds) whose input has to change. Held as a set rather than one
  // representative because the mark attributes the fault, and which bound it
  // lands on is what the operator acts on.
  const deadWindows: Array<{
    shape: string;
    params: Record<string, number>;
    marked: Array<string>;
  }> = [
    { shape: "no bounds at all", params: {}, marked: [START, LENGTH] },
    { shape: "a cleared start", params: { length: 4 }, marked: [START] },
    { shape: "a cleared length", params: { start: 2 }, marked: [LENGTH] },
    { shape: "a start of 0", params: { start: 0, length: 4 }, marked: [START] },
    {
      shape: "a length of 0",
      params: { start: 2, length: 0 },
      marked: [LENGTH],
    },
  ];

  test.each(deadWindows)(
    "$shape marks $marked and nothing else",
    async ({ params, marked }) => {
      app.render(
        createElement(StepListEditor, {
          steps: [{ function: "substring", params }],
          onStepsChange: () => {},
          addStepLabel: "Add a transform",
        }),
      );

      await expect
        .element(page.getByRole("textbox", { name: START }))
        .toBeInTheDocument();
      // One inline error per marked bound, each with a message rather than an
      // empty node.
      const alerts = page.getByRole("alert").elements();
      expect(alerts).toHaveLength(marked.length);
      for (const alert of alerts)
        expect(alert.textContent.length).toBeGreaterThan(0);

      // Each marked bound points at one of them through aria-describedby, so the
      // operator (and a screen reader) reaches the error from the field that has
      // to change rather than from a message loose in the row -- and a bound that
      // is fine points at none, which is what makes the mark attribute the fault.
      const alertIds = new Set(
        alerts.map((alert) => alert.firstElementChild?.id),
      );
      for (const label of [START, LENGTH]) {
        const describedBy =
          page
            .getByRole("textbox", { name: label })
            .element()
            .getAttribute("aria-describedby") ?? "";
        const described = describedBy
          .split(/\s+/)
          .filter((id) => alertIds.has(id));
        expect(described.length > 0).toBe(marked.includes(label));
      }
    },
  );

  test("a window that reads something has no inline error", async () => {
    // Not vacuous: the mark above is the dead window's, not every substring's.
    app.render(
      createElement(StepListEditor, {
        steps: [{ function: "substring", params: { start: 2, length: 4 } }],
        onStepsChange: () => {},
        addStepLabel: "Add a transform",
      }),
    );

    await expect
      .element(page.getByRole("textbox", { name: START }))
      .toBeInTheDocument();
    expect(page.getByRole("alert").elements()).toHaveLength(0);
  });
});

// A step naming a function this build has no descriptor for reaches the editor
// only through an imported document or a step another build authored -- the add
// menu and the defaults are descriptor-backed. `isStepValid` grades it invalid,
// so the host's gate points at the highlighted step; without a mark of its own
// the row it points at looks like any other read-only step.
describe("StepListEditor: an unrecognized function marks the step", () => {
  const unknownStep: EditableStep = {
    function: "zz_not_a_function",
    params: { window: "ZZTOPMARK" },
  };

  test("the step says the function is unrecognized and must be removed", async () => {
    app.render(
      createElement(StepListEditor, {
        steps: [unknownStep],
        onStepsChange: () => {},
        addStepLabel: "Add a transform",
      }),
    );

    const alerts = page.getByRole("alert");
    await expect.element(alerts).toBeInTheDocument();
    expect(alerts.elements()).toHaveLength(1);
    await expect
      .element(alerts)
      .toMatchTextContent(
        /Alcove does not recognize this step's function.*Remove the step\./,
      );
    // Its params still show, read-only: the operator sees what the step
    // declares, with no editable field for a param nothing here can type.
    await expect
      .element(page.getByText(/window: ZZTOPMARK/))
      .toBeInTheDocument();
    expect(page.getByRole("textbox").elements()).toHaveLength(0);
    // The "advanced" badge is the raw-pattern family's; this step is not one of
    // them, and the alert is what marks it.
    expect(page.getByText("advanced").elements()).toHaveLength(0);
  });

  test("a recognized step beside it is not marked", async () => {
    // Not vacuous: the mark is the unrecognized step's, not every step's.
    app.render(
      createElement(StepListEditor, {
        steps: [{ function: "to_upper_case" }, unknownStep],
        onStepsChange: () => {},
        addStepLabel: "Add a transform",
      }),
    );

    await expect.element(page.getByRole("alert")).toBeInTheDocument();
    expect(page.getByRole("alert").elements()).toHaveLength(1);
  });
});

// A `null_if` declaring both of its params is the one step fault that is a
// property of the PAIR: each input is well-formed on its own, so nothing marks
// either of them, while the library refuses the step where the document is
// decoded. The host's gate points at the highlighted step, which this alert is.
describe("StepListEditor: a null_if declaring both params marks the step", () => {
  test("the step says which pair it declares and what to do", async () => {
    app.render(
      createElement(StepListEditor, {
        steps: [
          {
            function: "null_if",
            params: { value: "UNKNOWN", values: ["UNKNOWN", "N/A"] },
          },
        ],
        onStepsChange: () => {},
        addStepLabel: "Add a transform",
      }),
    );

    const alert = page.getByTestId("null-if-both-values-alert");
    await expect.element(alert).toBeInTheDocument();
    await expect
      .element(alert)
      .toMatchTextContent(
        /both a single value and a list of values.*Remove this step/,
      );
  });

  test("a null_if declaring one of them is not marked", async () => {
    // Not vacuous: the mark is the pair's, not every null_if's.
    app.render(
      createElement(StepListEditor, {
        steps: [{ function: "null_if", params: { value: "UNKNOWN" } }],
        onStepsChange: () => {},
        addStepLabel: "Add a transform",
      }),
    );

    await expect
      .element(page.getByRole("button", { name: "Add a transform" }))
      .toBeInTheDocument();
    expect(
      page.getByTestId("null-if-both-values-alert").elements(),
    ).toHaveLength(0);
  });
});

describe("StepListEditor: an emptied setting", () => {
  /** The steps as last emitted. */
  let steps: Array<EditableStep>;

  function Host({ opened }: { opened: EditableStep }) {
    const [held, setHeld] = useState([opened]);
    steps = held;
    return createElement(StepListEditor, {
      steps: held,
      onStepsChange: setHeld,
      allowRawPatterns: true,
    });
  }

  test.each([
    {
      does: "is no longer stated",
      label: "Input format",
      opened: { function: "parse_date", params: { inputFormat: "YYYY" } },
      emptied: { function: "parse_date" },
      marked: false,
    },
    {
      does: "is stated as empty again where it was",
      label: "Default value",
      opened: { function: "coalesce", params: { default: "" } },
      emptied: { function: "coalesce", params: { default: "" } },
      marked: false,
    },
    {
      does: "is marked where the step needs it",
      label: "Pattern",
      opened: { function: "filter_regex", params: { pattern: "A" } },
      emptied: { function: "filter_regex", params: { pattern: "" } },
      marked: true,
    },
  ])("$does ($label)", async ({ label, opened, emptied, marked }) => {
    app.render(createElement(Host, { opened }));
    const box = page.getByRole("textbox", { name: label, exact: true });
    await userEvent.fill(box, "B");
    await expect.element(box).toHaveValue("B");
    await userEvent.clear(box);
    await expect.element(box).toHaveValue("");
    await expect.element(box).toHaveFocus();
    expect(steps).toEqual([emptied]);
    expect(page.getByRole("alert").elements()).toHaveLength(marked ? 1 : 0);
  });
});

describe("StepListEditor: a setting that is not stated", () => {
  function Host({ opened }: { opened: EditableStep }) {
    const [held, setHeld] = useState([opened]);
    return createElement(StepListEditor, {
      steps: held,
      onStepsChange: setHeld,
      allowRawPatterns: true,
    });
  }

  test("names the default under its box until one is typed", async () => {
    app.render(
      createElement(Host, {
        opened: {
          function: "parse_date",
          params: { inputFormat: "DD/MM/YYYY", outputFormat: "YYYYMMDD" },
        },
      }),
    );
    const box = page.getByRole("textbox", { name: "Input format" });
    const note = page.getByText("Left empty, this step uses MM/DD/YYYY.");
    await expect.element(box).toHaveAccessibleDescription("");

    await userEvent.clear(box);
    await expect
      .element(box)
      .toHaveAccessibleDescription("Left empty, this step uses MM/DD/YYYY.");
    expect(
      box.element().compareDocumentPosition(note.element()) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(page.getByRole("alert").elements()).toHaveLength(0);

    await userEvent.fill(box, "D");
    await expect.element(box).toHaveAccessibleDescription("");
    expect(note.elements()).toHaveLength(0);
  });

  test("puts an empty default in quotes", async () => {
    app.render(
      createElement(Host, {
        opened: { function: "replace_regex", params: { pattern: "A" } },
      }),
    );
    await expect
      .element(page.getByRole("textbox", { name: "Replacement" }))
      .toHaveAccessibleDescription('Left empty, this step uses "".');
  });

  test("says nothing where the setting has no default", async () => {
    app.render(createElement(Host, { opened: { function: "coalesce" } }));
    await expect
      .element(page.getByRole("textbox", { name: "Default value" }))
      .toHaveAccessibleDescription("");
    expect(page.getByText(/Left empty/).elements()).toHaveLength(0);
  });
});

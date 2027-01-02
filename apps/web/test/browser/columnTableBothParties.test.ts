/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement, useReducer, useState } from "react";

import "@mantine/core/styles.css";

import {
  acceptorColumnsEditorState,
  acceptorInitialColumnsState,
  acceptorLaunchPayload,
  acceptorVerdict,
  withMarksEdited,
} from "@exchange/acceptorColumnsModel";
import {
  buildAdvancedInvite,
  commonIdFields,
} from "@psi/authoring/advancedInvite";
import {
  editorFromCsv,
  editorWithColumnDisclosure,
  editorWithColumnType,
  metadataLabelingRows,
  unusedCommonIds,
} from "@psi/inviterEditor";
import { acceptorExchangeDataSpec } from "@psi/acceptInvitation";

import { AcceptorColumnsStep } from "@exchange/AcceptorColumnsStep";
import { MatchingSharingSection } from "@exchange/MatchingSharingSection";

import { acceptorTerms } from "./acceptFixtures";
import { createAppMount } from "./renderApp";

import type { AcceptorColumnsState } from "@exchange/acceptorColumnsModel";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";

const COLUMNS = [
  "client_id",
  "Medicaid ID",
  "first_name",
  "last_name",
  "dob",
  "ssn",
  "program_code",
  "notes",
];

const ROW = {
  client_id: "1",
  "Medicaid ID": "M100",
  first_name: "Ann",
  last_name: "Lee",
  dob: "01/02/1990",
  ssn: "123-45-6789",
  program_code: "A",
  notes: "x",
};

const csv = {
  fileName: "clients.csv",
  sizeBytes: 1024,
  rawRows: [ROW],
  columns: COLUMNS,
  rowCount: 1,
};

const app = createAppMount();

afterEach(app.unmount);

const noop = () => undefined;

/** What the step's edits make: the terms and this party's own columns. */
interface Made {
  terms: LinkageTerms;
  metadata: Metadata;
}

let made: Made | undefined;

function InvitingStep() {
  const [editor, setEditor] = useState(() => editorFromCsv("Dana Okafor", csv));
  const { linkageTerms, metadata } = buildAdvancedInvite(editor.draft);
  made = { terms: linkageTerms, metadata };
  return createElement(MatchingSharingSection, {
    algorithm: editor.draft.algorithm,
    onAlgorithm: noop,
    direction: editor.draft.outputDirection,
    onDirection: noop,
    metadata: editor.draft.metadata,
    onColumnType: (column, type) =>
      setEditor(
        (current) => editorWithColumnType(current, csv, column, type).editor,
      ),
    onColumnDisclosure: (column, choice) =>
      setEditor(
        (current) =>
          editorWithColumnDisclosure(current, csv, column, choice).editor,
      ),
    commonIds: commonIdFields(editor.draft),
    unusedCommonIds: unusedCommonIds(editor.draft),
    onCommonIdName: noop,
    ownColumns: "none",
    ownColumnsMetadata: metadataLabelingRows(editor.draft),
    onOwnColumns: noop,
    matchingKey: { chosen: false, withheld: undefined },
    onMatchingKey: noop,
    announcement: "",
    onContinue: noop,
  });
}

function AcceptingStep() {
  const [state, dispatch] = useReducer(
    (
      { columnsState }: { columnsState: AcceptorColumnsState },
      metadata: Metadata,
    ) => ({ columnsState: withMarksEdited(columnsState, metadata) }),
    { columnsState: acceptorInitialColumnsState(COLUMNS) },
  );
  const { columnsState } = state;
  const editorState = acceptorColumnsEditorState(columnsState, acceptorTerms, [
    ROW,
  ]);
  const spec = acceptorExchangeDataSpec(
    acceptorTerms,
    "Sam Alvarez",
    acceptorLaunchPayload(editorState).edits,
  );
  made = { terms: spec.linkageTerms!, metadata: spec.metadata ?? [] };
  return createElement(AcceptorColumnsStep, {
    linkageTerms: acceptorTerms,
    columns: COLUMNS,
    sanitizedColumnPositions: [],
    columnsState,
    editorState,
    verdict: acceptorVerdict(COLUMNS, acceptorTerms, editorState),
    onMetadataChange: dispatch,
    onRemap: noop,
    onReset: noop,
    onLaunch: noop,
    onBack: noop,
  });
}

/** The type and use menus of `column`. */
function menus(column: string) {
  const row = [...app.container.querySelectorAll("tbody tr")].find(
    (each) => each.querySelector("th")?.textContent === column,
  );
  const [type, use] = row?.querySelectorAll<HTMLSelectElement>("select") ?? [];
  return { type, use };
}

/** One line per column: its type, role, and whether the partner is sent it. */
function asLines(metadata: Metadata): Array<string> {
  return metadata.map(
    ({ name, type, role, isPayload }) =>
      `${name}: ${type}, ${role}, ${isPayload ? "sent" : "not sent"}`,
  );
}

const DEFAULTS = [
  "client_id: identifier, identifier, not sent",
  "Medicaid ID: common_id, linkage, not sent",
  "first_name: first_name, linkage, not sent",
  "last_name: last_name, linkage, not sent",
  "dob: date_of_birth, linkage, not sent",
  "ssn: ssn, linkage, not sent",
  "program_code: other, ignored, not sent",
  "notes: other, ignored, not sent",
];

/** Each choice, made in the table, in order. */
const CHOSEN: Array<[column: string, menu: "type" | "use", label: string]> = [
  ["client_id", "use", "Record identifier - sent to your partner"],
  ["Medicaid ID", "use", "Sent to your partner"],
  ["first_name", "use", "Ignored"],
  ["first_name", "use", "Used to match - not sent"],
  ["last_name", "use", "Used to match - sent to your partner"],
  ["ssn", "use", "Ignored"],
  ["program_code", "use", "Sent to your partner"],
  ["notes", "type", "ZIP code"],
];

const AFTER_CHOICES = [
  "client_id: identifier, identifier, sent",
  "Medicaid ID: common_id, payload, sent",
  "first_name: first_name, linkage, not sent",
  "last_name: last_name, linkage, sent",
  "dob: date_of_birth, linkage, not sent",
  "ssn: ssn, ignored, not sent",
  "program_code: other, payload, sent",
  "notes: zip_code, linkage, not sent",
];

const SENT = ["client_id", "Medicaid ID", "last_name", "program_code"];

const OFFERED = {
  client_id: [
    "Record identifier - not sent",
    "Record identifier - sent to your partner",
    "Sent to your partner",
    "Ignored",
  ],
  dob: [
    "Used to match - not sent",
    "Used to match - sent to your partner",
    "Sent to your partner",
    "Ignored",
  ],
  notes: ["Sent to your partner", "Ignored"],
};

describe.each([
  {
    party: "the inviting party",
    step: InvitingStep,
    sentInTerms: (names?: Array<string>) =>
      names === undefined
        ? undefined
        : { send: names.map((name) => ({ name })) },
    fields: {
      before: ["date_of_birth", "first_name", "last_name", "ssn", "ssn4"],
      after: ["date_of_birth", "first_name", "last_name", "zip_code"],
    },
  },
  {
    party: "the accepting party",
    step: AcceptingStep,
    // The terms it accepts are the invitation's, whatever it chooses here: its
    // columns alone say what it sends.
    sentInTerms: () => undefined,
    fields: {
      before: ["firstName", "lastName"],
      after: ["firstName", "lastName"],
    },
  },
])(
  "what the column table makes for $party",
  ({ step, sentInTerms, fields }) => {
    async function shown(): Promise<Made> {
      app.render(createElement(step));
      await expect.element(page.getByRole("table")).toBeInTheDocument();
      return made!;
    }

    test("each column starts with its default, and nothing is sent", async () => {
      const { terms, metadata } = await shown();
      expect(asLines(metadata)).toEqual(DEFAULTS);
      expect(terms.payload).toEqual(sentInTerms());
      expect(terms.linkageFields.map(({ name }) => name).sort()).toEqual(
        fields.before,
      );
    });

    test("each choice sets what its label says", async () => {
      await shown();
      for (const [column, menu, label] of CHOSEN)
        await userEvent.selectOptions(
          page.elementLocator(menus(column)[menu]),
          label,
        );
      const { terms, metadata } = made!;
      expect(asLines(metadata)).toEqual(AFTER_CHOICES);
      expect(terms.payload).toEqual(sentInTerms(SENT));
      expect(terms.linkageFields.map(({ name }) => name).sort()).toEqual(
        fields.after,
      );
    });

    test("each type of column has its own uses to choose from", async () => {
      await shown();
      for (const [column, offered] of Object.entries(OFFERED))
        expect([...menus(column).use.options].map(({ text }) => text)).toEqual(
          offered,
        );
    });
  },
);

describe("the Common ID rows of the column table", () => {
  const nameField = () => page.getByLabelText("Common ID name for Medicaid ID");
  const note = () =>
    page.getByText("No matching key uses the Common ID", { exact: false });

  test("are shown to the inviting party, who names the field and adds keys", async () => {
    app.render(createElement(InvitingStep));
    await expect.element(nameField()).toHaveValue("common_id");
    await expect.element(note()).toBeInTheDocument();
  });

  test("are not shown to the accepting party, whose terms are its partner's", async () => {
    app.render(createElement(AcceptingStep));
    await expect.element(page.getByRole("table")).toBeInTheDocument();
    expect(nameField().query()).toBeNull();
    expect(note().query()).toBeNull();
  });
});

test.each([
  { step: InvitingStep, says: "No columns are sent to your partner" },
  { step: AcceptingStep, says: "What you will send to your partner" },
])("$says is under the table", async ({ step, says }) => {
  app.render(createElement(step));
  const summary = page.getByText(says, { exact: true });
  await expect.element(summary).toBeInTheDocument();
  expect(
    app.container
      .querySelector("table")!
      .compareDocumentPosition(summary.element()) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).not.toBe(0);
});

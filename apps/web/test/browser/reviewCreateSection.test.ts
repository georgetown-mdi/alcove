/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test } from "vitest";

import { page } from "vitest/browser";

import { createElement } from "react";

import {
  editorFromCsv,
  editorWithAuthoredDraft,
  editorWithKeyMoved,
  editorWithPrecisionFloorSelection,
} from "@psi/inviterEditor";

import {
  buildAdvancedTerms,
  draftFromTerms,
} from "@psi/authoring/advancedInvite";

import {
  DEFAULT_RELAY_ON_LEAD,
  DEFAULT_RELAY_SWITCH_HELP,
  ExchangeConnectionSettings,
  RELAY_INTRO,
  RELAY_OPERATOR_DISCLOSURE,
} from "@web/ExchangeConnectionSettings";
import {
  EDITED_TERMS_TITLE,
  REOPEN_CONFIGURATION_LABEL,
  START_OPENED_EXCHANGE_LABEL,
} from "@console/mountedConfiguration";
import {
  MAKE_TERMS_UPDATE_LABEL,
  SAVE_AND_MAKE_TERMS_UPDATE_LABEL,
} from "@psi/termsUpdateLabels";
import {
  TERMS_SAVE_AND_MAKE_IDLE,
  termsUpdateFileLine,
  termsUpdateNextStep,
} from "@console/termsUpdateModel";
import { CONNECTION_TUNING_DEFAULT } from "@console/connectionTuningModel";
import { ConsoleReviewCreateSection } from "@console/ConsoleReviewCreateSection";
import { EXCHANGE_FILES_DEFAULT } from "@exchange/exchangeFilesModel";
import { RECEIPTS_DEFAULT } from "@psi/receiptsModel";
import { RUN_DIAGNOSTICS_DEFAULT } from "@psi/runDiagnosticsModel";
import { SIGNED_RECEIPT_EFFECT } from "@psi/browserSigning";
import { TermsUpdateOffer } from "@console/TermsUpdateOffer";
import { WebReviewCreateSection } from "@web/WebReviewCreateSection";

import {
  CONNECTION_SETTINGS,
  openConnectionSettings,
} from "./connectionSettings";
import { alertStatus } from "./alertStatus";
import { createAppMount } from "./renderApp";
import { disclosureToggle } from "./collapsePanels";

import type { AcquiredCsv, InviterEditor } from "@psi/inviterEditor";
import type { AdvancedInviteDraft } from "@psi/authoring/advancedInvite";
import type { ConnectionSettingsText } from "@recurring/managedConnectionSettingsModel";
import type { EditedTermsWarning } from "@console/mountedConfiguration";
import type { ReactNode } from "react";
import type { ReceiptsDraft } from "@psi/receiptsModel";
import type { TermsSaveAndMakeAction } from "@console/MountedConfigurationCard";

/** The file a made update was written to. */
const WRITTEN = {
  name: "terms-update-20261209T183307Z.txt",
  written: true,
} as const;

const csv: AcquiredCsv = {
  fileName: "clients.csv",
  sizeBytes: 1024,
  rawRows: [
    {
      client_id: "1",
      first_name: "Ann",
      last_name: "Lee",
      dob: "01/02/1990",
      ssn4: "1234",
    },
  ],
  columns: ["client_id", "first_name", "last_name", "dob", "ssn4"],
  rowCount: 1,
};

const app = createAppMount();

/** The edited-terms warning's action, idle and enabled unless `overrides`
 * says otherwise. */
function saveAndMake(
  overrides: Partial<TermsSaveAndMakeAction> = {},
): TermsSaveAndMakeAction {
  return {
    state: TERMS_SAVE_AND_MAKE_IDLE,
    disabled: false,
    savesOwnSettings: true,
    onSaveAndMake: () => undefined,
    onReopen: () => undefined,
    reopenHeld: false,
    ...overrides,
  };
}

/** What both apps' sections take from the screen. */
function step(editor: InviterEditor) {
  return {
    editor,
    csv,
    problems: [],
    minting: false,
    exchangeFiles: EXCHANGE_FILES_DEFAULT,
    onExchangeFiles: () => undefined,
    onLifetime: () => undefined,
    onTransport: () => undefined,
    onReset: () => undefined,
    onCreate: () => undefined,
    onNavigate: () => undefined,
  };
}

function render(
  editor: InviterEditor,
  opened: Pick<
    Parameters<typeof WebReviewCreateSection>[0],
    "connectionSettings"
  > = {},
) {
  app.render(
    createElement(WebReviewCreateSection, {
      ...opened,
      ...step(editor),
      sftpSaveFilePreferred: false,
      onUseCliForSftp: () => undefined,
      onRunHereForSftp: () => undefined,
    }),
  );
}

/** The console's section, its SFTP connection set up. */
function renderConsole(
  editor: InviterEditor,
  opened: {
    continuesOpenedExchange?: boolean;
    runWithheld?: string;
    editedTermsWarning?: EditedTermsWarning;
    termsSaveAndMake?: TermsSaveAndMakeAction;
    termsUpdateOffer?: ReactNode;
    receipts?: ReceiptsDraft;
  },
) {
  app.render(
    createElement(ConsoleReviewCreateSection, {
      ...step(editor),
      sftpConnection: { host: "sftp.example.org" },
      rendezvous: undefined,
      connectionTuning: CONNECTION_TUNING_DEFAULT,
      onConnectionTuning: () => undefined,
      runDiagnostics: RUN_DIAGNOSTICS_DEFAULT,
      onRunDiagnostics: () => undefined,
      receipts: RECEIPTS_DEFAULT,
      onReceipts: () => undefined,
      onAuthorConnection: () => undefined,
      onClearConnection: () => undefined,
      ...opened,
    }),
  );
}

/** An editor whose keys were loaded from a terms document holding a key the
 * built-in rules do not declare. */
function importedFromDocument(): InviterEditor {
  const editor = editorFromCsv("Dana Okafor", csv);
  const document = buildAdvancedTerms(editor.draft);
  document.linkageKeys[0] = {
    ...document.linkageKeys[0],
    name: `${document.linkageKeys[0].name} (house rules)`,
  };
  return editorWithAuthoredDraft(
    editor,
    draftFromTerms(document, editor.seed, 3600, csv.rawRows),
  );
}

/** An editor whose first field's cleaning declares a coalesce with nothing ahead
 * of it in the pipeline that can empty the value, so the run substitutes it
 * nowhere it sits. */
function withFirstPositionCoalesce(): InviterEditor {
  const editor = editorFromCsv("Dana Okafor", csv);
  const declared: AdvancedInviteDraft = {
    ...editor.draft,
    standardization: editor.draft.standardization.map(
      (transformation, index) =>
        index === 0
          ? {
              ...transformation,
              steps: [{ function: "coalesce", params: { default: "UNKNOWN" } }],
            }
          : transformation,
    ),
  };
  return editorWithAuthoredDraft(editor, declared);
}

afterEach(app.unmount);

describe("ReviewCreateSection: the rules the keys were selected with", () => {
  function rulesSelectedCell() {
    return page
      .getByRole("row")
      .filter({ has: page.getByRole("rowheader", { name: "Rules selected" }) })
      .getByRole("cell")
      .first();
  }

  test("names the default floor", async () => {
    render(editorFromCsv("Dana Okafor", csv));

    await expect
      .element(rulesSelectedCell())
      .toHaveTextContent("broader matching");
    await expect
      .element(rulesSelectedCell())
      .not.toHaveTextContent("metropolitan");
  });

  test("names the 99% floor", async () => {
    render(
      editorWithPrecisionFloorSelection(editorFromCsv("Dana Okafor", csv), {
        floor: 99,
      }),
    );

    await expect
      .element(rulesSelectedCell())
      .toHaveTextContent("highest precision");
  });

  test("names no floor for keys loaded from a document", async () => {
    render(importedFromDocument());

    await expect
      .element(rulesSelectedCell())
      .toHaveTextContent(
        "Keys written in expert authoring or loaded from a document",
      );
  });

  test("states no rule-set citation for keys moved out of the built-in order", async () => {
    render(editorWithKeyMoved(editorFromCsv("Dana Okafor", csv), 0, 1));

    await expect
      .element(page.getByRole("button", { name: "Create invitation" }))
      .toBeEnabled();
    expect(app.container.textContent).not.toMatch(/citation/i);
  });
});

describe("ReviewCreateSection: an unused default value", () => {
  test("is not restated here, and blocks nothing", async () => {
    // The step editor advises on the step where the default is set; terms
    // with this shape are valid and run, so the create action stays available.
    render(withFirstPositionCoalesce());

    await expect
      .element(page.getByRole("heading", { name: "Review & create" }))
      .toBeInTheDocument();
    expect(document.body.textContent).not.toContain(
      "A default value will not be substituted",
    );
    await expect
      .element(page.getByRole("button", { name: "Create invitation" }))
      .toBeEnabled();
  });
});

describe("ReviewCreateSection: the Connection settings", () => {
  const SERVER = "wss://signaling.example.org/api/";
  const values = (
    change: Partial<ConnectionSettingsText> = {},
  ): ConnectionSettingsText => ({
    server: SERVER,
    turn: "",
    stun: "",
    websocket: "",
    defaultRelayOn: false,
    ...change,
  });
  const turnKey = {
    values: { keyId: "", token: "" },
    onChange: () => undefined,
  };
  const createButton = () =>
    page.getByRole("button", { name: "Create invitation" });

  /** The step with its settings holding `change`, the TURN key `keyId`, and
   * `errors`. */
  const renderSettings = (
    change: Partial<ConnectionSettingsText> = {},
    keyId = "",
    errors: { server?: string } = {},
  ) =>
    render(editorFromCsv("Dana Okafor", csv), {
      connectionSettings: {
        values: values(change),
        siteServer: SERVER,
        errors,
        ownRelay: undefined,
        fixed: false,
        onChange: () => undefined,
        turnKey: { ...turnKey, values: { keyId, token: "" } },
      },
    });
  const serverField = () =>
    page.getByRole("textbox", { name: "Coordination server" });
  const toggle = () => disclosureToggle(CONNECTION_SETTINGS);

  test("start closed with the server beside the title, and open on a press", async () => {
    renderSettings();

    await expect.element(toggle()).toHaveAttribute("aria-expanded", "false");
    await expect
      .element(toggle())
      .toMatchTextContent(`Coordination server: ${SERVER}`);
    expect(serverField().query()).toBeNull();
    await expect.element(createButton()).toBeEnabled();

    await openConnectionSettings();
    await expect.element(serverField()).toHaveValue(SERVER);
    await expect.element(toggle()).not.toMatchTextContent(SERVER);
  });

  test.each([
    ["another coordination server", { server: "wss://other.example.org/" }, ""],
    ["this site's relay server", { defaultRelayOn: true }, ""],
    ["a TURN server", { turn: "turn:relay.example.org" }, ""],
    ["a STUN server", { stun: "stun:stun.example.org" }, ""],
    ["a WebSocket relay", { websocket: "wss://relay.example.org/" }, ""],
    ["a Cloudflare TURN key", {}, "0123456789abcdef0123456789abcdef"],
  ])("are open where %s is set", async (_value, change, keyId) => {
    renderSettings(change, keyId);
    await expect.element(toggle()).toHaveAttribute("aria-expanded", "true");
    await expect.element(serverField()).toBeVisible();
  });

  test("open when a value is set, and stay open when it is cleared", async () => {
    renderSettings();
    await expect.element(toggle()).toHaveAttribute("aria-expanded", "false");
    renderSettings({ turn: "turn:relay.example.org" });
    await expect.element(toggle()).toHaveAttribute("aria-expanded", "true");
    renderSettings();
    await expect.element(page.getByText("No relay set.")).toBeVisible();
    await expect.element(toggle()).toHaveAttribute("aria-expanded", "true");
  });

  test("stay open over a refused value, and close once it is corrected", async () => {
    const refusal = "Enter a coordination server address.";
    renderSettings({ server: "" }, "", { server: refusal });
    await expect.element(toggle()).toHaveAttribute("aria-expanded", "true");

    await toggle().click();
    await expect.element(toggle()).toHaveAttribute("aria-expanded", "true");
    await expect.element(serverField()).toBeVisible();
    await expect.element(page.getByText(refusal)).toBeVisible();

    renderSettings();
    await expect.element(serverField()).toHaveValue(SERVER);
    await expect.element(toggle()).toHaveAttribute("aria-expanded", "true");
    await toggle().click();
    await expect.element(toggle()).toHaveAttribute("aria-expanded", "false");
  });

  test("open when a value becomes refused while closed", async () => {
    renderSettings();
    await expect.element(toggle()).toHaveAttribute("aria-expanded", "false");

    renderSettings({}, "", { server: "Refused." });
    await expect.element(toggle()).toHaveAttribute("aria-expanded", "true");
    renderSettings();
    await expect.element(toggle()).toHaveAttribute("aria-expanded", "true");
  });

  test("say when a relay is needed once, on the switch where the site offers one", async () => {
    const settings = (kind: "none" | "opt-in") =>
      createElement(ExchangeConnectionSettings, {
        text: values(),
        errors: {},
        onChange: () => undefined,
        turnKey,
        siteServer: SERVER,
        build: () =>
          kind === "none"
            ? { kind }
            : {
                kind,
                relay: {
                  turnUrl: "turn:relay.example.org",
                  registrarUrl: "https://registrar.example.org",
                },
              },
      });
    app.render(settings("none"));
    await openConnectionSettings();
    await expect.element(page.getByText(RELAY_INTRO)).toBeVisible();
    expect(page.getByRole("switch").query()).toBeNull();
    app.unmount();

    app.render(settings("opt-in"));
    await openConnectionSettings();
    await expect
      .element(page.getByRole("switch"))
      .toHaveAccessibleDescription(DEFAULT_RELAY_SWITCH_HELP);
    expect(page.getByText(RELAY_INTRO).query()).toBeNull();
  });

  test.each([
    [true, 1],
    [false, 0],
  ])(
    "closed by hand with the site's relay on (%s), say what its operator learns",
    async (defaultRelayOn, lines) => {
      app.render(
        createElement(ExchangeConnectionSettings, {
          text: values({ defaultRelayOn }),
          errors: {},
          onChange: () => undefined,
          turnKey,
          siteServer: SERVER,
          startsOpen: true,
          build: () => ({
            kind: "opt-in" as const,
            relay: {
              turnUrl: "turn:relay.example.org",
              registrarUrl: "https://registrar.example.org",
            },
          }),
        }),
      );
      await expect.element(toggle()).toHaveAttribute("aria-expanded", "true");
      const closedLine = page.getByText(
        `${DEFAULT_RELAY_ON_LEAD} ${RELAY_OPERATOR_DISCLOSURE}`,
      );
      expect(closedLine.elements()).toHaveLength(0);

      await toggle().click();
      await expect.element(toggle()).toHaveAttribute("aria-expanded", "false");
      expect(closedLine.elements()).toHaveLength(lines);
    },
  );

  test("name no server where the invitation gives it", async () => {
    app.render(
      createElement(ExchangeConnectionSettings, {
        text: values(),
        errors: {},
        onChange: () => undefined,
        turnKey,
      }),
    );
    await expect.element(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(toggle().element().textContent).toBe("Connection settings");
    await openConnectionSettings();
    await expect.element(page.getByText("No relay set.")).toBeVisible();
    expect(serverField().query()).toBeNull();
  });

  test("show the coordination server and a relay line, and leave the create open", async () => {
    renderSettings();
    await openConnectionSettings();

    await expect
      .element(page.getByRole("textbox", { name: "Coordination server" }))
      .toHaveValue(SERVER);
    await expect.element(page.getByText("No relay set.")).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Set a relay" }))
      .toBeEnabled();
    await expect.element(createButton()).toBeEnabled();
  });

  test("a value a field refuses holds the create", async () => {
    render(editorFromCsv("Dana Okafor", csv), {
      connectionSettings: {
        values: values({ server: "" }),
        siteServer: SERVER,
        errors: { server: "Enter a coordination server address." },
        ownRelay: undefined,
        fixed: false,
        onChange: () => undefined,
        turnKey,
      },
    });

    await expect
      .element(page.getByText("Enter a coordination server address."))
      .toBeVisible();
    await expect.element(createButton()).toBeDisabled();
    expect(app.container.textContent).toContain(
      "Resolve the connection settings above",
    );
  });

  test("are fixed on what a created invitation took", async () => {
    render(editorFromCsv("Dana Okafor", csv), {
      connectionSettings: {
        values: values({ turn: "turn:relay.example.org" }),
        siteServer: SERVER,
        errors: {},
        ownRelay: { turn: ["turn:relay.example.org"], stun: [] },
        fixed: true,
        onChange: () => undefined,
        turnKey,
      },
    });

    await expect
      .element(page.getByRole("textbox", { name: "Coordination server" }))
      .toHaveAttribute("readonly");
    await expect
      .element(page.getByText("Relay: turn:relay.example.org"))
      .toBeVisible();
    expect(
      page.getByRole("button", { name: "Change relay" }).query(),
    ).toBeNull();
    expect(
      page.getByRole("button", { name: "Remove relay" }).query(),
    ).toBeNull();
  });
});

describe("the console's proposal and its signed receipt", () => {
  const row = () => page.getByRole("row", { name: /^Signed receipt/ });

  test("states one the run signs, and its effect", async () => {
    renderConsole(editorFromCsv("Dana Okafor", csv), {
      receipts: { ...RECEIPTS_DEFAULT, mode: "certificate" },
    });
    await expect.element(row()).toMatchTextContent(SIGNED_RECEIPT_EFFECT);
  });

  test("states none where the run signs none", async () => {
    renderConsole(editorFromCsv("Dana Okafor", csv), {});
    await expect
      .element(page.getByRole("rowheader", { name: "Rules selected" }))
      .toBeInTheDocument();
    for (const name of ["Invitation duration", "How it runs", "Signed receipt"])
      expect(page.getByRole("rowheader", { name }).query()).toBeNull();
    expect(app.container.textContent).not.toContain("Set above");
  });
});

describe("ReviewCreateSection: a run of an opened configuration", () => {
  const WARNING = "The terms changed here are not the ones your partner holds.";

  test("a new invitation offers its duration", async () => {
    render(editorFromCsv("Dana Okafor", csv));

    await expect
      .element(page.getByLabelText("Invitation duration"))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByRole("table", {
          name: "Check your answers before creating the invitation",
        }),
      )
      .toBeInTheDocument();
    for (const name of ["Invitation duration", "How it runs", "Signed receipt"])
      expect(page.getByRole("rowheader", { name }).query()).toBeNull();
    expect(app.container.textContent).not.toContain("Set above");
    expect(app.container.textContent).toContain(
      "Check every term before you create the invitation.",
    );
  });

  test("a run that makes no invitation offers no duration", async () => {
    renderConsole(editorFromCsv("Dana Okafor", csv), {
      continuesOpenedExchange: true,
    });

    await expect
      .element(page.getByRole("button", { name: START_OPENED_EXCHANGE_LABEL }))
      .toBeInTheDocument();
    expect(page.getByLabelText("Invitation duration").query()).toBeNull();
    expect(
      page.getByRole("rowheader", { name: "Invitation duration" }).query(),
    ).toBeNull();
    expect(app.container.textContent).not.toContain("Shared now, it expires");
    await expect
      .element(
        page.getByRole("table", {
          name: "Check your answers before starting the exchange",
        }),
      )
      .toBeInTheDocument();
    expect(app.container.textContent).toContain(
      "Check every term before you start the exchange.",
    );
    await expect
      .element(page.getByText("Ready to start the exchange."))
      .toBeInTheDocument();
  });

  test("a configuration saved back rather than run offers no duration", async () => {
    renderConsole(editorFromCsv("Dana Okafor", csv), {
      runWithheld: "The console cannot run this webrtc configuration.",
    });

    await expect
      .element(
        page.getByRole("table", {
          name: "Check your answers before saving your changes",
        }),
      )
      .toBeInTheDocument();
    expect(page.getByLabelText("Invitation duration").query()).toBeNull();
    expect(
      page.getByRole("rowheader", { name: "Invitation duration" }).query(),
    ).toBeNull();
    expect(app.container.textContent).not.toContain("Shared now, it expires");
    await expect
      .element(page.getByRole("button", { name: START_OPENED_EXCHANGE_LABEL }))
      .toBeDisabled();
    expect(
      page.getByRole("button", { name: "Create invitation" }).query(),
    ).toBeNull();
    expect(app.container.textContent).toContain(
      "Check every term before you save your changes.",
    );
    expect(app.container.textContent).not.toContain(
      "before you create the invitation",
    );
  });

  test("changed terms are warned of, and the run can still start", async () => {
    renderConsole(editorFromCsv("Dana Okafor", csv), {
      continuesOpenedExchange: true,
      editedTermsWarning: { message: WARNING, savesAndMakesUpdate: false },
      termsSaveAndMake: saveAndMake(),
    });

    await expect.element(page.getByText(WARNING)).toBeInTheDocument();
    await expect
      .element(page.getByText(EDITED_TERMS_TITLE).first())
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: START_OPENED_EXCHANGE_LABEL }))
      .toBeEnabled();
    expect(
      page
        .getByRole("button", { name: SAVE_AND_MAKE_TERMS_UPDATE_LABEL })
        .query(),
    ).toBeNull();
  });

  test("the warning offers to save the terms and make an update", async () => {
    let chosen = 0;
    renderConsole(editorFromCsv("Dana Okafor", csv), {
      continuesOpenedExchange: true,
      editedTermsWarning: { message: WARNING, savesAndMakesUpdate: true },
      termsSaveAndMake: saveAndMake({
        onSaveAndMake: () => {
          chosen += 1;
        },
      }),
    });

    const action = page.getByRole("button", {
      name: SAVE_AND_MAKE_TERMS_UPDATE_LABEL,
    });
    await expect.element(action).toBeEnabled();
    await action.click();
    expect(chosen).toBe(1);
  });

  test("a save that failed shows its reason in the warning, with the way on", async () => {
    let reopened = 0;
    const message =
      "alcove.yaml changed after you opened it, so nothing was saved.";
    renderConsole(editorFromCsv("Dana Okafor", csv), {
      continuesOpenedExchange: true,
      editedTermsWarning: { message: WARNING, savesAndMakesUpdate: true },
      termsSaveAndMake: saveAndMake({
        state: {
          status: "not-saved",
          save: { status: "failed", message, reopens: true },
        },
        onReopen: () => {
          reopened += 1;
        },
      }),
    });

    await expect
      .element(page.getByRole("status").filter({ hasText: message }))
      .toBeInTheDocument();
    await page
      .getByRole("button", { name: REOPEN_CONFIGURATION_LABEL })
      .click();
    expect(reopened).toBe(1);
    app.unmount();

    renderConsole(editorFromCsv("Dana Okafor", csv), {
      continuesOpenedExchange: true,
      editedTermsWarning: { message: WARNING, savesAndMakesUpdate: true },
      termsSaveAndMake: saveAndMake({
        state: {
          status: "not-saved",
          save: { status: "failed", message, reopens: true },
        },
        reopenHeld: true,
      }),
    });
    await expect
      .element(page.getByRole("button", { name: REOPEN_CONFIGURATION_LABEL }))
      .toBeDisabled();
  });

  test("unchanged terms draw no warning", async () => {
    renderConsole(editorFromCsv("Dana Okafor", csv), {
      continuesOpenedExchange: true,
    });

    await expect
      .element(page.getByRole("button", { name: START_OPENED_EXCHANGE_LABEL }))
      .toBeInTheDocument();
    expect(app.container.textContent).not.toContain(EDITED_TERMS_TITLE);
  });

  test("a made terms update is shown to copy, with the next step", async () => {
    renderConsole(editorFromCsv("Dana Okafor", csv), {
      continuesOpenedExchange: true,
      termsUpdateOffer: createElement(TermsUpdateOffer, {
        state: {
          status: "done",
          outcome: {
            kind: "made",
            update: "eyJraW5kIjoidCJ9.bWFj",
            file: WRITTEN,
          },
        },
        onMake: () => undefined,
        onReopen: () => undefined,
      }),
    });

    await expect
      .element(page.getByRole("button", { name: MAKE_TERMS_UPDATE_LABEL }))
      .toBeInTheDocument();
    await expect
      .element(page.getByText(termsUpdateNextStep(WRITTEN)))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("status").filter({ hasText: WRITTEN.name }))
      .toHaveTextContent(
        termsUpdateFileLine({
          kind: "made",
          update: "eyJraW5kIjoidCJ9.bWFj",
          file: WRITTEN,
        })?.message ?? "",
      );
    await page.getByRole("button", { name: "Show full update" }).click();
    await expect
      .element(page.getByLabelText("Terms update", { exact: true }))
      .toHaveValue("eyJraW5kIjoidCJ9.bWFj");
    expect(app.container.textContent).not.toContain("warned");
  });

  test("a made terms update the command line could not save to a file still shows the text to copy", async () => {
    const file = { written: false } as const;
    renderConsole(editorFromCsv("Dana Okafor", csv), {
      continuesOpenedExchange: true,
      termsUpdateOffer: createElement(TermsUpdateOffer, {
        state: {
          status: "done",
          outcome: { kind: "made", update: "eyJraW5kIjoidCJ9.bWFj", file },
        },
        onMake: () => undefined,
        onReopen: () => undefined,
      }),
    });

    await expect
      .element(
        page.getByText(
          "The update could not be saved to a file. Copy the text below " +
            "instead; the warning under it says why.",
        ),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByText(termsUpdateNextStep(file)))
      .toBeInTheDocument();
    await page.getByRole("button", { name: "Show full update" }).click();
    await expect
      .element(page.getByLabelText("Terms update", { exact: true }))
      .toHaveValue("eyJraW5kIjoidCJ9.bWFj");
  });

  test("a made terms update the command line warned about shows its warning beside the update", async () => {
    renderConsole(editorFromCsv("Dana Okafor", csv), {
      continuesOpenedExchange: true,
      termsUpdateOffer: createElement(TermsUpdateOffer, {
        state: {
          status: "done",
          outcome: {
            kind: "made",
            update: "eyJraW5kIjoidCJ9.bWFj",
            file: WRITTEN,
            cliWarning:
              "the CLI wrote on stderr: linkage_terms.payload.send " +
              "is rewritten to match",
          },
        },
        onMake: () => undefined,
        onReopen: () => undefined,
      }),
    });

    await expect
      .element(page.getByText(termsUpdateNextStep(WRITTEN)))
      .toBeInTheDocument();
    const notice = page.getByText(
      "The command line warned while making the update. The CLI " +
        "wrote on stderr: linkage_terms.payload.send is rewritten to " +
        "match.",
    );
    await expect.element(notice).toBeInTheDocument();
    expect(alertStatus(notice.element())).toBe("warn");
  });

  test("a refused terms update shows the command line's reason and offers no update", async () => {
    renderConsole(editorFromCsv("Dana Okafor", csv), {
      continuesOpenedExchange: true,
      termsUpdateOffer: createElement(TermsUpdateOffer, {
        state: {
          status: "done",
          outcome: {
            kind: "refused",
            cliMessage: "alcove terms update: the shared secret has expired",
          },
        },
        onMake: () => undefined,
        onReopen: () => undefined,
      }),
    });

    await expect
      .element(page.getByText(/the shared secret has expired/))
      .toBeInTheDocument();
    expect(app.container.textContent).not.toContain(
      termsUpdateNextStep(WRITTEN),
    );
  });
});

import { afterEach, describe, expect, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import { OTHER_SETTINGS_HEADING } from "@console/otherSettingsModel";
import { OtherSettingsCard } from "@console/OtherSettingsCard";
import { useOtherSettings } from "@console/useOtherSettings";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { axeViolations } from "./axeScan";
import { openDisclosure } from "./collapsePanels";

import type { ConfigShowSetting } from "@alcove/cli-contract";
import type { OtherSetting } from "@alcove/console-job-api/otherSettings";
import type { OtherSettings } from "@console/useOtherSettings";
import type { ReactElement } from "react";
import type { WorkingFolderSettingsAnswer } from "@psi/jobClient/workingFolderSettingsClient";

// The card over a stubbed list and a held `alcove config show` answer: one
// field for each type of setting, what each says of the file, and the edits a
// save would send.

const LIST: ReadonlyArray<Omit<OtherSetting, "channels" | "help">> = [
  {
    name: "connection.server.host",
    forms: [{ kind: "text" }],
    required: true,
  },
  {
    name: "connection.options.peer_timeout_ms",
    forms: [{ kind: "integer", minimum: 1, maximum: 2147483647 }],
  },
  { name: "connection.server.secure", forms: [{ kind: "boolean" }] },
  {
    name: "connection.role",
    forms: [{ kind: "text", values: ["inviter", "acceptor"] }],
  },
  { name: "connection.allowed_relays", forms: [{ kind: "list" }] },
  {
    name: "connection.server.key",
    forms: [{ kind: "text" }],
    credential: true,
  },
  {
    name: "connection.turn",
    forms: [{ kind: "entries" }],
    readOnly: "Edit it in alcove.yaml, then open the file again.",
    removeOnly: true,
  },
  {
    name: "signing.identity_file",
    forms: [{ kind: "text" }],
    readOnly: "The console signs with the key chosen elsewhere.",
  },
];

const SHOWN: ReadonlyArray<ConfigShowSetting> = [
  { key: "connection.server.host", source: "file", value: "signal.example" },
  { key: "connection.options.peer_timeout_ms", source: "default" },
  { key: "connection.server.secure", source: "file", value: false },
  { key: "connection.allowed_relays", source: "default" },
  { key: "connection.server.key", source: "file", secret: "present" },
  {
    key: "connection.turn[0].url",
    source: "file",
    value: "turn:relay.example",
    problems: ["placeholder"],
  },
  { key: "connection.turn[0].credential", source: "file", secret: "present" },
];

/** A section's toggle, whose name goes on with its summary. */
const toggleOf = (label: string) => new RegExp(`^${label}`);

let held: OtherSettings | undefined;

let answer: WorkingFolderSettingsAnswer;

function CardHarness(): ReactElement {
  held = useOtherSettings(true, "webrtc", answer);
  return createElement(OtherSettingsCard, { otherSettings: held });
}

const app = createAppMount();

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  vi.unstubAllGlobals();
  held = undefined;
});

const GROUPS = [
  "Connection",
  "Server",
  "Timeouts and retries",
  "Relay servers",
  "Signing",
];

async function renderCard(
  status = 200,
  settings: ReadonlyArray<ConfigShowSetting> = SHOWN,
): Promise<void> {
  answer = { kind: "shown", settings: [...settings] };
  vi.stubGlobal("fetch", () =>
    Promise.resolve(
      new Response(
        JSON.stringify({
          settings: LIST.map((setting) => ({
            ...setting,
            channels: ["webrtc"],
            help: `What ${setting.name} is for.`,
          })),
        }),
        { status },
      ),
    ),
  );
  app.render(createElement(CardHarness));
  await openDisclosure(toggleOf(OTHER_SETTINGS_HEADING));
}

async function renderOpenCard(): Promise<void> {
  await renderCard();
  for (const group of GROUPS) await openDisclosure(toggleOf(group));
}

const field = (name: string) => page.getByLabelText(name, { exact: true });

describe("the other settings of an opened configuration", () => {
  test("the card and each group are closed at first, saying how many are set", async () => {
    await renderCard();
    for (const group of GROUPS)
      await expect
        .element(page.getByRole("button", { name: toggleOf(group) }))
        .toHaveAttribute("aria-expanded", "false");
    await expect.element(page.getByText("3 set")).toBeInTheDocument();
  });

  test("each type has its own field, with its help and the file's value", async () => {
    await renderOpenCard();
    await expect
      .element(field("connection.server.host"))
      .toHaveValue("signal.example");
    await expect
      .element(field("connection.server.host"))
      .toHaveAccessibleDescription(
        /What connection\.server\.host is for\..*Set in alcove\.yaml\./,
      );
    await expect
      .element(field("connection.options.peer_timeout_ms"))
      .toHaveValue("");
    await expect
      .element(field("connection.server.secure"))
      .toHaveValue("false");
    await expect.element(field("connection.role")).toHaveValue("");
    await expect
      .element(field("connection.allowed_relays"))
      .toHaveAccessibleDescription(/Enter one to a line/);
    await expect
      .element(page.getByText("connection.turn[0].url: turn:relay.example"))
      .toBeInTheDocument();
    await expect
      .element(page.getByText(/This is still a .* placeholder/))
      .toBeInTheDocument();
    expect(
      page.getByRole("textbox", { name: "signing.identity_file" }).query(),
    ).toBeNull();
    await expect
      .element(
        page.getByText("The console signs with the key chosen elsewhere."),
      )
      .toBeInTheDocument();
  });

  test("a credential is only said to be set, and one typed as itself is not sent", async () => {
    await renderOpenCard();
    await expect.element(field("connection.server.key")).toHaveValue("");
    await expect
      .element(field("connection.server.key"))
      .toHaveAccessibleDescription(/The value is not shown/);
    await expect
      .element(
        page.getByText("connection.turn[0].credential: set, value not shown"),
      )
      .toBeInTheDocument();
    await field("connection.server.key").fill("typed-secret");
    await expect
      .element(page.getByText(/Put the credential in a file of its own/))
      .toBeInTheDocument();
    expect(held?.toSave?.values).toEqual({});
    await field("connection.server.key").fill("@./key.txt");
    await vi.waitFor(() =>
      expect(held?.toSave?.values).toEqual({
        "connection.server.key": "@./key.txt",
      }),
    );
  });

  test("each field's edit is sent as its own type, and the default is a removal", async () => {
    await renderOpenCard();
    await field("connection.options.peer_timeout_ms").fill("60000");
    await field("connection.server.secure").selectOptions("true");
    await field("connection.role").selectOptions("inviter");
    await field("connection.allowed_relays").fill("a.example\nb.example");
    await field("connection.server.host").fill("");
    await page
      .getByRole("button", { name: "Use the default for connection.turn" })
      .click();
    await vi.waitFor(() =>
      expect(held?.toSave?.values).toEqual({
        "connection.options.peer_timeout_ms": 60_000,
        "connection.server.secure": true,
        "connection.role": "inviter",
        "connection.allowed_relays": ["a.example", "b.example"],
        "connection.server.host": null,
        "connection.turn": null,
      }),
    );
    await expect.element(field("connection.server.host")).toHaveValue("");
    await page
      .getByRole("button", {
        name: "Undo the change for connection.server.host",
      })
      .click();
    await expect
      .element(field("connection.server.host"))
      .toHaveValue("signal.example");
  });

  test("a setting with no default is not offered one, and a cleared one says a value is needed", async () => {
    await renderOpenCard();
    await expect
      .element(field("connection.server.host"))
      .toHaveValue("signal.example");
    await expect
      .element(
        page.getByRole("button", {
          name: "Use the default for connection.server.secure",
        }),
      )
      .toBeInTheDocument();
    expect(
      page
        .getByRole("button", {
          name: "Use the default for connection.server.host",
        })
        .query(),
    ).toBeNull();
    await field("connection.server.host").fill("");
    await expect
      .element(field("connection.server.host"))
      .toHaveAccessibleDescription(
        /This setting has no default\. Enter a value/,
      );
  });

  test("the card is worked from the keyboard, and undoing keeps the focus in it", async () => {
    await renderCard();
    (
      page
        .getByRole("button", { name: OTHER_SETTINGS_HEADING })
        .element() as HTMLElement
    ).focus();
    for (let tabs = 0; tabs < 3; tabs += 1) await userEvent.keyboard("{Tab}");
    await expect
      .element(page.getByRole("button", { name: /^Timeouts and retries/ }))
      .toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect
      .element(field("connection.options.peer_timeout_ms"))
      .toBeVisible();
    await userEvent.keyboard("{Tab}");
    await expect
      .element(field("connection.options.peer_timeout_ms"))
      .toHaveFocus();
    await userEvent.keyboard("60000{Tab}");
    await expect
      .element(page.getByRole("button", { name: /^Undo the change/ }))
      .toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect
      .element(field("connection.options.peer_timeout_ms"))
      .toHaveFocus();
    expect(held?.toSave).toBeUndefined();
  });

  test("the open card breaks no WCAG 2.1 A or AA rule, with a problem shown", async () => {
    await renderOpenCard();
    await field("connection.options.peer_timeout_ms").fill("soon");
    await expect
      .element(page.getByText(/Enter a whole number from 1/))
      .toBeInTheDocument();
    expect(await axeViolations(app.container)).toEqual([]);
  });

  test("a value the list does not offer is shown as the file states it", async () => {
    await renderCard(200, [
      { key: "connection.role", source: "file", value: "observer" },
    ]);
    await openDisclosure(toggleOf("Connection"));
    await expect.element(field("connection.role")).toHaveValue("observer");
    expect(held?.toSave).toBeUndefined();
  });

  test("a list the console did not answer says what to do", async () => {
    await renderCard(500);
    await expect
      .element(page.getByText(/could not read the settings of alcove\.yaml/))
      .toBeInTheDocument();
  });
});

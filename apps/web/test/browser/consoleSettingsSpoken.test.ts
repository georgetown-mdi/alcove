/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement, useState } from "react";

import "@mantine/core/styles.css";

import {
  EXCHANGE_FILES_DEFAULT,
  EXCHANGE_FILES_HEADING,
  RETAIN_FILES_LABEL,
  WRITE_WITHOUT_RENAMING_LABEL,
} from "@exchange/exchangeFilesModel";
import {
  RUN_DIAGNOSTICS_DEFAULT,
  RUN_DIAGNOSTICS_HEADING,
  SWEEP_CONFIRMATION_NOTICE,
  SWEEP_CONTROL_LABEL,
} from "@psi/runDiagnosticsModel";
import { ARRIVAL_DELAY_MS } from "@components/useDeferredAnnouncement";
import { ConsoleInviterScreen } from "@console/ConsoleInviterScreen";
import { ConsoleLobby } from "@console/ConsoleLobby";
import { CredentialSourceField } from "@console/CredentialSourceField";
import { DirectExchangeScreen } from "@console/DirectExchangeScreen";
import { ExchangeFilesCard } from "@exchange/ExchangeFilesCard";
import { OPEN_CONFIGURATION_LABEL } from "@console/mountedConfiguration";
import { RECEIPTS_DEFAULT } from "@psi/receiptsModel";
import { ReceiptsCard } from "@console/ReceiptsCard";
import { RunDiagnosticsCard } from "@console/RunDiagnosticsCard";
import { SftpConnectionCard } from "@console/SftpConnectionCard";
import { SignalingServerCard } from "@console/SignalingServerCard";
import { sampleInputsFailure } from "@console/ConsoleSampleData";

import {
  AUTHORED_SFTP,
  OPENED_SFTP_CONFIGURATION,
  stubConsoleJobApi,
} from "./consoleStates";
import { createAppMount, flushPendingUpdates } from "./renderApp";
import { listenForStatus } from "./spokenStatus";
import { openDisclosure } from "./collapsePanels";

import type { ReceiptsDraft } from "@psi/receiptsModel";
import type { SftpCredentialSource } from "@console/sftpConnectionForm";
import type { SignalingServerProjection } from "@alcove/console-job-api/signalingServer";

// What the console's settings, credential and file controls say after a press:
// a text put into a region the page already had, or a refusal the focus is
// moved to.

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@utils/clientConfig", async (importOriginal) =>
  (await import("../utils/clientConfigMock")).consoleClientConfigMock(
    importOriginal,
  ),
);

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

const app = createAppMount();
let listening: ReturnType<typeof listenForStatus> | undefined;

afterEach(async () => {
  listening?.stop();
  listening = undefined;
  await flushPendingUpdates();
  app.unmount();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

const heard = () => listening?.heard().map((text) => text.trim()) ?? [];

/** Waits for a status region already on the page to have said `text`, as many
 * times as `times`. */
async function expectHeard(text: string, times = 1): Promise<void> {
  await expect
    .poll(() => heard().filter((said) => said === text).length, {
      message: `"${text}" among what was heard`,
    })
    .toBe(times);
}

const button = (name: string | RegExp) => page.getByRole("button", { name });

/** Holds the console's answer to a PUT until the returned function is called. */
function holdPuts(): () => void {
  const answering = window.fetch;
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "PUT") await held;
      return answering(input, init);
    },
  );
  return release;
}

/** Mounts `Card` over a draft it replaces whole. */
function renderDraftCard<TDraft>(
  Card: (props: {
    draft: TDraft;
    onChange: (draft: TDraft) => void;
  }) => React.ReactNode,
  initial: TDraft,
): void {
  function Harness() {
    const [draft, setDraft] = useState(initial);
    return Card({ draft, onChange: setDraft });
  }
  app.render(createElement(Harness));
}

test("clearing the exchange's files speaks what is deleted, before it is confirmed", async () => {
  renderDraftCard(
    (props) => createElement(RunDiagnosticsCard, props),
    RUN_DIAGNOSTICS_DEFAULT,
  );
  await openDisclosure(new RegExp(RUN_DIAGNOSTICS_HEADING));
  listening = listenForStatus();
  let atAlert: string | undefined;
  const alertShown = new MutationObserver(() => {
    if (app.container.querySelector('[role="alert"]') !== null)
      atAlert ??= heard().join("\n");
  });
  alertShown.observe(app.container, { childList: true, subtree: true });
  await page.getByRole("checkbox", { name: SWEEP_CONTROL_LABEL }).click();
  await expectHeard(SWEEP_CONFIRMATION_NOTICE);
  alertShown.disconnect();
  // The alert would cut the warning off if it came after it.
  expect(atAlert).not.toContain(SWEEP_CONFIRMATION_NOTICE);
});

test("each file-handling choice that asks something of the user speaks the title of its notice", async () => {
  renderDraftCard(
    (props) => createElement(ExchangeFilesCard, props),
    EXCHANGE_FILES_DEFAULT,
  );
  await openDisclosure(new RegExp(EXCHANGE_FILES_HEADING));
  listening = listenForStatus();
  await page.getByRole("checkbox", { name: RETAIN_FILES_LABEL }).click();
  await expectHeard("Both sides must set this.");
  await page.getByRole("checkbox", { name: RETAIN_FILES_LABEL }).click();
  await page
    .getByRole("checkbox", { name: WRITE_WITHOUT_RENAMING_LABEL })
    .click();
  await expectHeard("Only safe on some shared folders.");
});

describe("the signing key", () => {
  const FINGERPRINT = `${"B".repeat(42)}A`;
  const endpoint = "POST /api/jobs/signing/fingerprint";

  async function openReceipts(): Promise<void> {
    renderDraftCard<ReceiptsDraft>(
      (props) =>
        createElement(ReceiptsCard, {
          ...props,
          identity: "Dana Okafor, Riverside Health",
          runSyncsSharedFolder: false,
          rendezvous: { configured: false },
          onMakingKey: () => undefined,
        }),
      { ...RECEIPTS_DEFAULT, mode: "certificate" },
    );
    await openDisclosure(/Receipts/);
    listening = listenForStatus();
  }

  test("that is refused says why, the second time as well", async () => {
    stubConsoleJobApi({ routes: { [endpoint]: { status: 409 } } });
    await openReceipts();
    const refused = () =>
      heard().filter((text) =>
        text.startsWith("Another fingerprint request is still running."),
      ).length;
    await button("Show my fingerprint").click();
    await expect.poll(refused).toBe(1);
    await button("Show my fingerprint").click();
    await expect.poll(refused).toBe(2);
  });

  test("shown again is spoken again", async () => {
    stubConsoleJobApi({
      routes: {
        [endpoint]: {
          body: {
            status: "ok",
            fingerprint: FINGERPRINT,
            created: false,
            identityFileName: ".alcove-signing-identity.json",
            boundIdentity: "Dana Okafor, Riverside Health",
          },
        },
      },
    });
    await openReceipts();
    const spoken = () =>
      heard().filter((text) =>
        text.startsWith(`Your fingerprint is ${FINGERPRINT}.`),
      ).length;
    await button("Show my fingerprint").click();
    await expect.poll(spoken).toBe(1);
    await button("Show it again").click();
    await expect.poll(spoken).toBe(2);
  });
});

/** Opens the SFTP form and fills what Save needs. */
async function fillConnectionForm(): Promise<void> {
  app.render(
    createElement(SftpConnectionCard, {
      connection: null,
      onWindows: false,
      onAuthored: () => undefined,
      onCleared: () => undefined,
    }),
  );
  await button("Add connection").click();
  await userEvent.fill(
    page.getByLabelText("SFTP server address"),
    "sftp.partner.example",
  );
  await userEvent.fill(page.getByLabelText("Username"), "linkage");
  await userEvent.fill(
    page.getByLabelText("Server fingerprint"),
    `SHA256:${"A".repeat(43)}`,
  );
  await userEvent.fill(
    page.getByLabelText("File reference"),
    "@/run/secrets/key",
  );
}

describe("a connection that could not be saved", () => {
  const refusal = page.getByRole("alert", {
    name: "Could not save the connection",
  });

  test("has the focus moved to the reason, each time", async () => {
    stubConsoleJobApi({ sftpPutStatus: 500 });
    await fillConnectionForm();
    await button("Save connection").click();
    await expect.element(refusal).toHaveFocus();
    await userEvent.click(button("Save connection"));
    await expect.element(refusal).toHaveFocus();
  });

  test("leaves the focus in the field moved to while it was saved", async () => {
    stubConsoleJobApi({ sftpPutStatus: 500 });
    const answer = holdPuts();
    await fillConnectionForm();
    await button("Save connection").click();
    const username = page.getByLabelText("Username");
    await username.click();
    answer();
    await expect.element(refusal).toBeInTheDocument();
    await flushPendingUpdates();
    await expect.element(username).toHaveFocus();
  });
});

test("a partner who may not reach the coordination server is spoken of after the review says it is ready", async () => {
  const server = {
    host: "127.0.0.1",
    port: 8443,
    path: "/api/",
    secure: true,
    warnings: [],
  };
  stubConsoleJobApi({ webrtcSet: { configured: true, ...server } });
  function Review() {
    const [held, setHeld] = useState<SignalingServerProjection | null>(null);
    return createElement(
      "div",
      null,
      createElement(
        "p",
        { role: "status" },
        held === null ? "Set an address." : "Ready to create the invitation.",
      ),
      createElement(SignalingServerCard, {
        server: held,
        onSet: setHeld,
        onCleared: () => undefined,
      }),
    );
  }
  app.render(createElement(Review));
  await userEvent.fill(
    page.getByLabelText("Coordination server or web app address"),
    "wss://127.0.0.1:8443/api/",
  );
  const spoken = listenForStatus();
  await button(/^Set address/).click();
  await expect
    .poll(() => spoken.heard())
    .toEqual([
      "Ready to create the invitation.",
      "The address was set. Your partner may not reach this server.",
    ]);
  spoken.stop();
});

test.each<{ button: string; source: SftpCredentialSource }>([
  {
    button: "Choose a different file",
    source: {
      kind: "mount",
      mount: "secrets",
      subPath: ["partner-password"],
    },
  },
  {
    button: "Edit pasted value",
    source: { kind: "raw", value: "placeholder" },
  },
])(
  "a credential's error that is an alert is still the description of $button",
  async ({ button: name, source }) => {
    const error = "That credential was refused.";
    function Card() {
      const [shown, setShown] = useState<string>();
      return createElement(
        "div",
        null,
        createElement(CredentialSourceField, {
          source,
          error: shown,
          onWindows: false,
          pickerOpen: false,
          onPickerOpen: () => undefined,
          onPickerClose: () => undefined,
          onChange: () => undefined,
        }),
        createElement("button", { onClick: () => setShown(error) }, "Refuse"),
      );
    }
    app.render(createElement(Card));
    if (source.kind === "raw")
      await button("Hide paste-the-value fallback").click();
    await button("Refuse").click();
    await expect.element(page.getByRole("alert")).toHaveTextContent(error);
    await expect.element(button(name)).toHaveAccessibleDescription(error);
    // VoiceOver reads no description from an element with a live role.
    const described = button(name).element().getAttribute("aria-describedby")!;
    expect(document.getElementById(described)!.hasAttribute("role")).toBe(
      false,
    );
  },
);

describe("the coordination server's address, refused", () => {
  const address = page.getByLabelText("Coordination server or web app address");

  test("has the focus, with the reason as its description", async () => {
    const reason = "That address names no coordination server.";
    stubConsoleJobApi({
      routes: {
        "PUT /api/jobs/webrtc": { status: 400, body: { error: reason } },
      },
    });
    app.render(
      createElement(SignalingServerCard, {
        server: null,
        onSet: () => undefined,
        onCleared: () => undefined,
      }),
    );
    await userEvent.fill(address, "https://wrong.example");
    await button(/^Set address/).click();
    await expect.element(address).toHaveFocus();
    await expect
      .element(address)
      .toHaveAccessibleDescription(expect.stringContaining(reason));
    expect(page.getByRole("alert").query()).toBeNull();
  });

  test("leaves the focus in the field moved to while it was checked", async () => {
    const reason = "That address names no coordination server.";
    stubConsoleJobApi({
      routes: {
        "PUT /api/jobs/webrtc": { status: 400, body: { error: reason } },
      },
    });
    const answer = holdPuts();
    app.render(
      createElement(SignalingServerCard, {
        server: null,
        onSet: () => undefined,
        onCleared: () => undefined,
      }),
    );
    await userEvent.fill(address, "https://wrong.example");
    await button("Set a relay").click();
    await button(/^Set address/).click();
    const relayUrl = page.getByLabelText("WebSocket relay url, optional");
    await relayUrl.click();
    answer();
    await expect
      .element(address)
      .toHaveAccessibleDescription(expect.stringContaining(reason));
    await flushPendingUpdates();
    await expect.element(relayUrl).toHaveFocus();
    await expect.element(page.getByRole("alert")).toHaveTextContent(reason);
  });

  test("stays the text it was when Done refuses a relay", async () => {
    const reason = "That address names no coordination server.";
    stubConsoleJobApi({
      routes: {
        "PUT /api/jobs/webrtc": { status: 400, body: { error: reason } },
      },
    });
    app.render(
      createElement(SignalingServerCard, {
        server: null,
        onSet: () => undefined,
        onCleared: () => undefined,
      }),
    );
    await userEvent.fill(address, "https://wrong.example");
    await button(/^Set address/).click();
    await expect.element(address).toHaveFocus();
    const shown = page.getByText(reason).element();
    await button("Set a relay").click();
    await userEvent.fill(
      page.getByLabelText("Relay (TURN) servers, optional"),
      "not a relay",
    );
    await button("Done").click();
    await expect.element(page.getByRole("alert")).toBeInTheDocument();
    await expect.element(page.getByRole("alert")).not.toHaveTextContent(reason);
    expect(page.getByText(reason).element()).toBe(shown);
    expect(shown.closest("[role=alert]")).toBeNull();
  });

  test("leaves the focus on a relay that does not read", async () => {
    stubConsoleJobApi();
    app.render(
      createElement(SignalingServerCard, {
        server: null,
        onSet: () => undefined,
        onCleared: () => undefined,
      }),
    );
    await userEvent.fill(address, "https://signal.example.org");
    await button("Set a relay").click();
    const relay = page.getByLabelText("Relay (TURN) servers, optional");
    await userEvent.fill(relay, "not a relay");
    await button(/^Set address/).click();
    await expect.element(relay).toHaveFocus();
    await expect.element(relay).toBeInvalid();
    expect(page.getByRole("alert").query()).toBeNull();

    await button("Done").click();
    await expect.element(page.getByRole("alert")).toBeInTheDocument();
  });
});

describe("sample files the console cannot write", () => {
  const failure = sampleInputsFailure({ kind: "unwritable" })!;
  const unwritable = {
    routes: { "POST /api/jobs/inputs/samples": { status: 409 } },
  };

  test("are refused aloud each time on the file step, and the link keeps the focus", async () => {
    stubConsoleJobApi(unwritable);
    app.render(createElement(ConsoleInviterScreen));
    const add = button("Add sample files to my folder");
    await expect.element(add).toBeInTheDocument();
    listening = listenForStatus();
    await add.click();
    await expectHeard(failure);
    await expect.element(add).toHaveFocus();
    await add.click();
    await expectHeard(failure, 2);
    await expect.element(add).toHaveFocus();
  });

  test("are refused aloud on the start page, with the two downloads outside what is spoken", async () => {
    stubConsoleJobApi(unwritable);
    app.render(createElement(ConsoleLobby));
    const example = button("See how it works with example data");
    await expect.element(example).toBeInTheDocument();
    listening = listenForStatus();
    await example.click();
    await expectHeard(failure);
    await expect.element(example).toHaveFocus();
    await example.click();
    await expectHeard(failure, 2);
    for (const name of [
      "download the inviter sample CSV",
      "download the partner sample CSV",
    ])
      expect(
        button(name).element().closest("[role=status], [role=alert]"),
      ).toBeNull();
  });
});

test("a chosen file is named once it is taken, not the folder's count", async () => {
  stubConsoleJobApi();
  app.render(createElement(ConsoleInviterScreen));
  await button("Select clients.csv").click();
  listening = listenForStatus();
  await button("Use this file").click();
  await expectHeard("You chose clients.csv.");
  expect(heard()).not.toContain("Loaded 1 file from your folder.");
});

test("an opened configuration that needs something from the user says so", async () => {
  stubConsoleJobApi({
    config: {
      ...OPENED_SFTP_CONFIGURATION,
      document: {
        ...OPENED_SFTP_CONFIGURATION.document,
        server: {
          ...OPENED_SFTP_CONFIGURATION.document.server,
          password: "@/input/password",
        },
      },
      warnings: ["connection.server.password"],
    },
  });
  app.render(createElement(ConsoleInviterScreen));
  const open = button(OPEN_CONFIGURATION_LABEL);
  await expect.element(open).toBeEnabled();
  listening = listenForStatus();
  await open.click();
  await expect
    .poll(() => heard().join("\n"))
    .toContain("What this configuration needs from you");
});

describe("a saved connection a quick exchange refuses", () => {
  const refusal =
    "The saved SFTP connection's folder cannot be used. A quick exchange's folder must be a folder under / with no . or .. parts. Choose Edit connection and enter a folder like /exchange/in.";

  async function openRefusedStep(): Promise<void> {
    stubConsoleJobApi({
      sftp: {
        ...AUTHORED_SFTP,
        path: "in",
        zeroSetupRefusal: "sftp-url-directory",
      },
    });
    app.render(createElement(DirectExchangeScreen));
    await button("Select clients.csv").click();
    listening = listenForStatus();
    await button("Use this file").click();
    await expect.element(button("Edit connection")).toBeInTheDocument();
    await expectHeard(refusal);
  }

  test("is spoken as the step that shows it opens", openRefusedStep);

  test("is left to its alert once the form has been opened and cancelled", async () => {
    await openRefusedStep();
    await button("Edit connection").click();
    await button("Cancel").click();
    await expect
      .element(page.getByRole("alert").filter({ hasText: "cannot be used" }))
      .toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, ARRIVAL_DELAY_MS));
    await expectHeard(refusal);
  });
});

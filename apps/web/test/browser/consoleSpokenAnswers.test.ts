/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import { ConsoleInviterScreen } from "@console/ConsoleInviterScreen";
import { ConsoleLobby } from "@console/ConsoleLobby";
import { DirectExchangeScreen } from "@console/DirectExchangeScreen";
import { OPEN_CONFIGURATION_LABEL } from "@console/mountedConfiguration";
import { RecoveredExchangePanel } from "@console/RecoveredExchangePanel";
import { SharedFolderConfirmation } from "@console/SharedFolderConfirmation";
import { SignalingServerCard } from "@console/SignalingServerCard";
import { WorkingFolderCard } from "@console/WorkingFolderCard";

import { AUTHORED_SFTP, stubConsoleJobApi } from "./consoleStates";
import { createAppMount, flushPendingUpdates } from "./renderApp";
import { listenForStatus } from "./spokenStatus";
import { openDisclosure } from "./collapsePanels";
import { reachReviewCreate } from "./acceptFixtures";

import type { SignalingServerProjection } from "@alcove/console-job-api/signalingServer";

// What the console's screens give a screen reader after a press: the answer
// spoken from a region the page already had, and the focus on a control or a
// heading still there.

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

/** Waits for a status region already on the page to have said `text`. */
async function expectHeard(text: string): Promise<void> {
  await expect
    .poll(() => listening?.heard().map((heard) => heard.trim()))
    .toContain(text);
}

const button = (name: string | RegExp) => page.getByRole("button", { name });

const focusedText = () => document.activeElement?.textContent.trim();

async function reachAgreedServer(): Promise<void> {
  app.render(createElement(DirectExchangeScreen));
  await button("Select clients.csv").click();
  await button("Continue to the agreed server").click();
  await expect
    .element(page.getByRole("heading", { level: 1, name: "The agreed server" }))
    .toBeInTheDocument();
}

test("a refused alcove.yaml says why, and its button stays to open the file again", async () => {
  const reason = "exchange.linkage_terms.date is not a date.";
  stubConsoleJobApi({ config: { error: reason }, configStatus: 400 });
  app.render(createElement(ConsoleInviterScreen));
  const open = button(OPEN_CONFIGURATION_LABEL);
  await expect.element(open).toBeEnabled();
  listening = listenForStatus();
  await open.click();

  await expectHeard(`This configuration cannot be opened. ${reason}`);
  await expect.element(open).toHaveFocus();
  await expect.element(open).not.toHaveAttribute("aria-disabled");
});

describe("the working folder's file picker", () => {
  test("focuses the heading of each stage the person moves to", async () => {
    stubConsoleJobApi();
    app.render(createElement(DirectExchangeScreen));
    await button("Select clients.csv").click();
    await expect.poll(focusedText).toBe("Selected file");
    expect(document.activeElement?.tagName).toBe("H2");
    await button("Choose another file").click();
    await expect.poll(focusedText).toBe("Choose a file from your folder");
  });

  test("Refresh keeps the list, the button and the focus, and speaks the same count again", async () => {
    stubConsoleJobApi();
    const answered = window.fetch.bind(window);
    let answer: (() => void) | undefined;
    let held = false;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
      held && String(input) === "/api/jobs/inputs"
        ? new Promise<void>((resolve) => (answer = resolve)).then(() =>
            answered(input, init),
          )
        : answered(input, init),
    );
    app.render(createElement(DirectExchangeScreen));
    const refresh = button(/^Refresh/);
    await expect.element(refresh).toBeInTheDocument();
    const pressed = refresh.element();
    held = true;
    listening = listenForStatus();
    for (const presses of [1, 2]) {
      await refresh.click();
      await expect
        .element(refresh)
        .toHaveAccessibleName(/^Refresh \(working\)$/);
      expect(document.activeElement).toBe(pressed);
      expect(button("Select clients.csv").query()).not.toBeNull();
      answer?.();
      await expect
        .poll(() => listening?.heard())
        .toEqual(Array(presses).fill("Loaded 1 file from your folder."));
      await expect.element(refresh).toHaveAccessibleName("Refresh");
      expect(document.activeElement).toBe(pressed);
    }
  });

  test("Refresh in Safari, which gives a clicked button no focus, moves the focus to no heading", async () => {
    stubConsoleJobApi();
    app.render(createElement(DirectExchangeScreen));
    const refresh = button(/^Refresh/);
    await expect.element(refresh).toBeInTheDocument();
    listening = listenForStatus();
    (refresh.element() as HTMLElement).click();
    expect(document.activeElement).toBe(document.body);
    await expectHeard("Loaded 1 file from your folder.");
    await flushPendingUpdates();
    expect(document.activeElement).toBe(document.body);
  });

  test("a Refresh that finds something else focuses what the folder says", async () => {
    const inputs = { listing: undefined as unknown };
    stubConsoleJobApi();
    const answered = window.fetch.bind(window);
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
      inputs.listing !== undefined && String(input) === "/api/jobs/inputs"
        ? Promise.resolve(Response.json(inputs.listing))
        : answered(input, init),
    );
    app.render(createElement(DirectExchangeScreen));
    const refresh = button(/^Refresh/);
    await expect.element(refresh).toBeInTheDocument();
    inputs.listing = { files: [], configured: true, readable: true };
    await refresh.click();
    await expect.poll(focusedText).toBe("No usable files in your folder");
  });

  test("leaves the focus alone as the page opens", async () => {
    stubConsoleJobApi();
    app.render(createElement(DirectExchangeScreen));
    await expect.element(button("Select clients.csv")).toBeInTheDocument();
    expect(document.activeElement).toBe(document.body);
  });
});

test("a credential file's picker focuses each folder it opens, then its button again", async () => {
  const secrets = "GET /api/jobs/mounts/secrets/entries";
  stubConsoleJobApi({
    routes: {
      [secrets]: {
        body: {
          configured: true,
          readable: true,
          entries: [{ name: "ssh", kind: "dir" }],
        },
      },
      [`${secrets}?subPath=ssh`]: {
        body: {
          configured: true,
          readable: true,
          entries: [{ name: "id_ed25519", kind: "file" }],
        },
      },
    },
  });
  await reachAgreedServer();
  await button("Add connection").click();
  await button("Choose credential file").click();
  await expect.element(button("Open ssh")).toBeInTheDocument();
  await button("Open ssh").click();
  await expect.poll(focusedText).toBe("Files in ssh");
  await expect
    .element(page.getByRole("heading", { level: 2, name: "Files in ssh" }))
    .toHaveFocus();
  const refresh = button(/^Refresh/);
  await refresh.click();
  await expect.element(refresh).toHaveAccessibleName(/^Refresh \(working\)$/);
  await expect.element(refresh).toHaveAccessibleName("Refresh");
  await expect.element(refresh).toHaveFocus();

  listening = listenForStatus();
  await button("Use id_ed25519").click();
  await expect.element(button("Choose a different file")).toHaveFocus();
  await expectHeard("Selected: secrets / ssh / id_ed25519");
});

describe("the quick exchange", () => {
  test("a file already chosen leads on again after Back", async () => {
    stubConsoleJobApi({ sftp: AUTHORED_SFTP });
    await reachAgreedServer();
    await button("Back").click();
    await button("Continue to the agreed server").click();
    await expect
      .element(
        page.getByRole("heading", { level: 1, name: "The agreed server" }),
      )
      .toBeInTheDocument();
  });

  test("a start that is held says why, by the button", async () => {
    stubConsoleJobApi({ sftp: AUTHORED_SFTP });
    await reachAgreedServer();
    await button("Continue to confirm and start").click();
    await expect.element(button("Start exchange")).toBeDisabled();
    await expect
      .element(button("Start exchange"))
      .toHaveAccessibleDescription(
        "To start, check the box above that says you trust the server and your partner.",
      );
    await page
      .getByRole("checkbox", { name: /^I trust the server my partner/ })
      .click();
    await expect.element(button("Start exchange")).toBeEnabled();
    await expect
      .element(button("Start exchange"))
      .toHaveAccessibleDescription("");
  });

  test("choosing a shared folder that is the working folder is spoken once, by its title", async () => {
    stubConsoleJobApi({
      rendezvous: {
        configured: true,
        locator: "/rendezvous",
        folderName: "exchange-with-county",
        sharesDataRoot: true,
      },
    });
    await reachAgreedServer();
    listening = listenForStatus();
    await page
      .getByRole("radio", { name: "A shared folder on this console" })
      .click();
    await expectHeard("The shared folder holds your own files");
    await expect
      .element(page.getByRole("note", { name: /holds your own files/ }))
      .toBeInTheDocument();
  });
});

test("standing advice about the shared folders is a note, not a status", async () => {
  app.render(
    createElement(SharedFolderConfirmation, {
      rendezvous: { configured: true, folderName: "with-county" },
      foldersMismatch: { title: "The folders differ", message: "Set two." },
    }),
  );
  for (const name of ["Confirm the shared folder", "The folders differ"])
    await expect.element(page.getByRole("note", { name })).toBeVisible();
  expect(page.getByRole("status").query()).toBeNull();
});

test("saving a connection says so and focuses the button that edits it", async () => {
  stubConsoleJobApi();
  await reachAgreedServer();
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
  listening = listenForStatus();
  await button("Save connection").click();
  await expectHeard("The connection was saved.");
  await expect.element(button("Edit")).toHaveFocus();
});

test("setting a coordination server says so and focuses the button that changes it", async () => {
  stubConsoleJobApi({
    webrtcSet: {
      configured: true,
      host: "signal.example.org",
      port: 8443,
      path: "/api/",
      secure: true,
      warnings: [],
    },
  });
  app.render(createElement(ConsoleInviterScreen));
  await reachReviewCreate({ console: true });
  await page.getByRole("radio", { name: /^Over WebRTC, run here/ }).click();
  await userEvent.fill(
    page.getByLabelText("Coordination server or web app address"),
    "https://signal.example.org",
  );
  listening = listenForStatus();
  await button(/^Set address/).click();
  await expect
    .poll(() => listening?.heard().join("\n"))
    .toContain("The address was set.");
  await expect.element(button("Change address or relay")).toHaveFocus();
});

describe("the coordination server's form", () => {
  const address = page.getByLabelText("Coordination server or web app address");
  const card = (server: SignalingServerProjection | null) =>
    createElement(SignalingServerCard, {
      server,
      onSet: () => undefined,
      onCleared: () => undefined,
    });

  test("opened to change the address, has its first field focused, and Cancel focuses the button again", async () => {
    app.render(
      card({
        host: "signal.example.org",
        port: 8443,
        path: "/api/",
        secure: true,
        warnings: [],
      }),
    );
    await button("Change address or relay").click();
    await expect.element(address).toHaveFocus();
    await button("Cancel").click();
    await expect.element(button("Change address or relay")).toHaveFocus();
  });

  test("shown at first with no server set, leaves the focus alone", async () => {
    app.render(card(null));
    await expect.element(address).toBeInTheDocument();
    await flushPendingUpdates();
    expect(document.activeElement).toBe(document.body);
  });
});

test("a missing working folder is spoken by its title alone, once it is known", async () => {
  stubConsoleJobApi({
    routes: {
      "GET /api/jobs/working-folder": {
        body: { folder: "/home/dana/alcove", missingFolder: "/mnt/county" },
      },
    },
  });
  listening = listenForStatus();
  app.render(createElement(WorkingFolderCard, { onChanged: () => undefined }));
  await expectHeard("The folder you used last is not there");
  expect(listening.heard()).toHaveLength(1);
});

describe("an exchange found from an earlier visit", () => {
  function renderFound(): ReturnType<typeof stubConsoleJobApi> {
    const api = stubConsoleJobApi({
      occupant: { id: "job-live", status: "running" },
    });
    listening = listenForStatus();
    app.render(
      createElement(ConsoleLobby, {
        earlierExchange: createElement(RecoveredExchangePanel),
      }),
    );
    return api;
  }

  test("stands in the page's main region, is spoken by its heading, and keeps its progress quiet", async () => {
    const api = renderFound();
    const heading = "An exchange started from this console is still running";
    await expectHeard(heading);
    const found = page.getByRole("heading", { level: 2, name: heading });
    expect(found.element().closest("main")).not.toBeNull();
    expect(
      page
        .getByRole("heading", { level: 1 })
        .element()
        .compareDocumentPosition(found.element()) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);

    await vi.waitFor(() =>
      expect(
        api.captured.some(({ url }) => url === "/api/jobs/job-live/events"),
      ).toBe(true),
    );
    api.emitEvent({ v: 1, type: "stage", id: "confirming protocol" });
    await openDisclosure(/Stages so far/);
    await expect
      .element(
        page.getByRole("list").getByText("Checking settings match").first(),
      )
      .toBeInTheDocument();
    expect(
      listening?.heard().filter((text) => !text.startsWith("No files in")),
    ).toEqual([heading]);
  });

  test("a discard is spoken, and the page's heading takes the focus", async () => {
    renderFound();
    await button("Discard").click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Discard" })
      .click();
    await expectHeard("The exchange was discarded.");
    await expect.element(page.getByRole("heading", { level: 1 })).toHaveFocus();
  });
});

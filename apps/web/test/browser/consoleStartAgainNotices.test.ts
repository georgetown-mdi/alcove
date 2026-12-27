/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, expect, test, vi } from "vitest";

import { page } from "vitest/browser";

import { createElement } from "react";

import { CONNECTION_TUNING_DEFAULT } from "@console/connectionTuningModel";
import { DirectServerSection } from "@exchange/DirectServerSection";
import { EXCHANGE_FILES_DEFAULT } from "@console/exchangeFilesModel";
import { RUN_DIAGNOSTICS_DEFAULT } from "@psi/runDiagnosticsModel";
import { SecretsFilePicker } from "@console/SecretsFilePicker";
import { ServerFilePicker } from "@console/ServerFilePicker";

import { createAppMount, flushPendingUpdates } from "./renderApp";

// The notices for a folder this console was started without, whose step is
// starting it again with the folder mounted.

vi.mock("@utils/clientConfig", async (importOriginal) =>
  (await import("../utils/clientConfigMock")).consoleClientConfigMock(
    importOriginal,
  ),
);

const app = createAppMount();

/** What only a container's operator can do. */
const CONTAINER_WORDS = /\/rendezvous|\/input|mount|docker/i;

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  vi.unstubAllGlobals();
});

test.each([
  {
    where: "in a container",
    rendezvous: { configured: false },
    notice:
      "This console has no shared folder mounted, so a shared-folder " +
      "exchange cannot run here. Choose SFTP, or mount a shared folder " +
      "and start the console again.",
  },
  {
    where: "on Windows",
    rendezvous: { configured: false, onWindows: true as const },
    notice:
      "This console has no shared folder, so a shared-folder exchange cannot " +
      "run here. Choose SFTP, or start the console again with " +
      "JOB_RENDEZVOUS_DIR set to a folder both parties can reach.",
  },
])(
  "a console with no shared folder $where says how to give it one",
  async ({ rendezvous, notice }) => {
    app.render(
      createElement(DirectServerSection, {
        transport: "filedrop",
        onTransport: () => {},
        sftpConnection: null,
        rendezvous,
        exchangeFiles: EXCHANGE_FILES_DEFAULT,
        separateFolders: false,
        onExchangeFiles: () => {},
        connectionTuning: CONNECTION_TUNING_DEFAULT,
        onConnectionTuning: () => {},
        runDiagnostics: RUN_DIAGNOSTICS_DEFAULT,
        onRunDiagnostics: () => {},
        onAuthorConnection: () => {},
        onClearConnection: () => {},
        onContinue: () => {},
        onBack: () => {},
      }),
    );
    await expect
      .element(page.getByText(notice, { exact: true }))
      .toBeInTheDocument();
    if (rendezvous.onWindows === true)
      expect(app.container.textContent).not.toMatch(CONTAINER_WORDS);
  },
);

test.each([
  {
    listing: "no input folder",
    body: { configured: false, readable: true, files: [] },
    onWindows: false,
    notice:
      "This console has no folder to list your input files from. Mount the " +
      "folder holding them at /input, then start the console again.",
  },
  {
    listing: "no input folder on Windows",
    body: { configured: false, readable: true, files: [] },
    onWindows: true,
    notice:
      "This console has no folder to list your input files from. Start the " +
      "console again with JOB_INPUT_DIR set to the folder holding them.",
  },
  {
    listing: "a folder it cannot read",
    body: { configured: true, readable: false, files: [] },
    onWindows: false,
    notice:
      "Check that your folder is mounted and readable on this console, then " +
      "refresh.",
  },
  {
    listing: "a folder it cannot read on Windows",
    body: { configured: true, readable: false, files: [] },
    onWindows: true,
    notice: "Check that your folder opens in File Explorer, then refresh.",
  },
])(
  "the file picker with $listing says what to do",
  async ({ body, onWindows, notice }) => {
    vi.stubGlobal("fetch", () =>
      Promise.resolve(
        new Response(JSON.stringify(body), {
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );
    app.render(
      createElement(ServerFilePicker, {
        committed: undefined,
        onWindows,
        onUse: () => {},
      }),
    );
    await expect
      .element(page.getByText(notice, { exact: true }))
      .toBeInTheDocument();
    if (onWindows)
      expect(app.container.textContent).not.toMatch(CONTAINER_WORDS);
  },
);

test("a console with no secrets folder says to mount one and start the console again", async () => {
  vi.stubGlobal("fetch", () =>
    Promise.resolve(
      new Response(
        JSON.stringify({ configured: false, readable: true, entries: [] }),
        { headers: { "Content-Type": "application/json" } },
      ),
    ),
  );
  app.render(createElement(SecretsFilePicker, { onSelect: () => {} }));
  await expect
    .element(
      page.getByText(
        "For better isolation, mount a separate read-only folder as " +
          "JOB_SECRETS_DIR and reference the file there instead, then start " +
          "the console again.",
      ),
    )
    .toBeInTheDocument();
});

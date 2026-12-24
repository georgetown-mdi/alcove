/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, expect, test, vi } from "vitest";

import { page } from "vitest/browser";

import { createElement } from "react";

import { CONNECTION_TUNING_DEFAULT } from "@console/connectionTuningModel";
import { DirectServerSection } from "@exchange/DirectServerSection";
import { EXCHANGE_FILES_DEFAULT } from "@console/exchangeFilesModel";
import { RUN_DIAGNOSTICS_DEFAULT } from "@psi/runDiagnosticsModel";
import { SecretsFilePicker } from "@console/SecretsFilePicker";

import { createAppMount, flushPendingUpdates } from "./renderApp";

// The notices for a folder this console was started without, whose step is
// starting it again with the folder mounted.

vi.mock("@utils/clientConfig", async (importOriginal) =>
  (await import("../utils/clientConfigMock")).consoleClientConfigMock(
    importOriginal,
  ),
);

const app = createAppMount();

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  vi.unstubAllGlobals();
});

test("a console with no shared folder says to mount one and start the console again", async () => {
  app.render(
    createElement(DirectServerSection, {
      transport: "filedrop",
      onTransport: () => {},
      sftpConnection: null,
      rendezvous: { configured: false },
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
    .element(
      page.getByText(
        "This console has no shared folder mounted, so a shared-folder " +
          "exchange cannot run here. Choose SFTP, or mount a shared folder " +
          "and start the console again.",
        { exact: true },
      ),
    )
    .toBeInTheDocument();
});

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

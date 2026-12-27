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

import type { DirectTransport } from "@exchange/directExchangeModel";
import type { JobRendezvousConfig } from "@psi/jobClient/workInputClient";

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

const serverSection = (
  transport: DirectTransport,
  rendezvous: JobRendezvousConfig,
) =>
  createElement(DirectServerSection, {
    transport,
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
  });

test("a console with no shared folder says to mount one and start the console again", async () => {
  app.render(serverSection("filedrop", { configured: false }));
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

test("shared folders the console cannot use are not called missing, and the reason is under the disabled choice", async () => {
  const problem =
    "This console has an outbound shared folder but no inbound one. Set " +
    "JOB_RENDEZVOUS_DIR to the folder your partner writes into and start the " +
    "console again.";
  app.render(
    serverSection("sftp", { configured: false, onWindows: true, problem }),
  );
  const choice = page.getByRole("radio", {
    name: "A shared folder (this console's shared folders cannot be used)",
  });
  await expect.element(choice).toBeDisabled();
  await expect.element(page.getByText(problem, { exact: true })).toBeVisible();
  expect(app.container.textContent).not.toContain("no shared folder");
});

test("a file picker whose folder cannot be read says what to check", async () => {
  vi.stubGlobal("fetch", () =>
    Promise.resolve(
      new Response(
        JSON.stringify({ configured: true, readable: false, files: [] }),
        { headers: { "Content-Type": "application/json" } },
      ),
    ),
  );
  app.render(
    createElement(ServerFilePicker, {
      committed: undefined,
      onUse: () => {},
    }),
  );
  await expect
    .element(
      page.getByText(
        "Check that your folder is there and that the console has permission " +
          "to read it, then refresh.",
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

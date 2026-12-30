/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import { ConsoleInviterExchangeSection } from "@console/ConsoleInviterExchangeSection";
import { JobApiRequestError } from "@psi/jobClient/serverJobExchangeDriver";
import { REOPEN_CONFIGURATION_LABEL } from "@console/mountedConfiguration";
import { failureFor } from "@exchange/runFailure";
import { initialRun } from "@exchange/exchangeRun";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { failureControlNames } from "./failureArea";

import type { BackToEditing } from "@console/useOpenedConfiguration";
import type { InviterRunBasis } from "@psi/invitation";

// A run of an opened SFTP alcove.yaml refused because the file names another
// server than the one a credential was chosen for: the alert states it and
// offers to open alcove.yaml again, and neither a retry nor a start-over,
// which would run the same file under the same credential.

const app = createAppMount();

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
});

const REFUSAL = new JobApiRequestError(
  400,
  "POST /api/jobs failed with status 400",
  undefined,
  "sftp-server-changed",
  { host: "sftp.elsewhere.example", port: 2222, username: "county" },
);

const NOT_OPENED = "Set metadata[0].type to ssn.";

function renderRefusedRun() {
  const backToEditing = vi
    .fn<BackToEditing>()
    .mockResolvedValueOnce(NOT_OPENED)
    .mockResolvedValue(undefined);
  const onTryAgain = vi.fn();
  const onStartOver = vi.fn();
  app.render(
    createElement(ConsoleInviterExchangeSection, {
      invitation: { continuesOpenedExchange: true } as InviterRunBasis,
      run: initialRun("inviter"),
      outputs: undefined,
      failure: failureFor("config", REFUSAL, {
        inputSource: { kind: "workFile", name: "clients.csv" },
        channel: "sftp",
        seat: "inviter",
      }),
      warnings: [],
      partnerAcceptsByCli: true,
      continuesOpenedExchange: true,
      jobId: undefined,
      reattached: undefined,
      reattaching: false,
      onTryAgain,
      onStartOver,
      backToEditing,
      onPartnerCertificateAnswered: () => {},
      onAbandon: () => {},
    }),
  );
  return { backToEditing, onTryAgain, onStartOver };
}

describe("a run refused over a changed SFTP server", () => {
  test("says what changed and offers alcove.yaml again, and nothing else", async () => {
    const { backToEditing, onTryAgain, onStartOver } = renderRefusedRun();

    await expect
      .element(
        page.getByText(
          'Your credential was not used. Choose "Go back to editing", then ' +
            "choose the credential for sftp.elsewhere.example:2222 as county.",
        ),
      )
      .toBeVisible();
    expect(failureControlNames()).toEqual([REOPEN_CONFIGURATION_LABEL]);

    const back = page.getByRole("button", { name: REOPEN_CONFIGURATION_LABEL });
    await userEvent.click(back);
    await expect.element(page.getByText(NOT_OPENED)).toBeVisible();

    await userEvent.click(back);
    await expect.element(page.getByText(NOT_OPENED)).not.toBeInTheDocument();
    expect(backToEditing.mock.calls).toEqual([
      [REOPEN_CONFIGURATION_LABEL],
      [REOPEN_CONFIGURATION_LABEL],
    ]);
    expect(onTryAgain).not.toHaveBeenCalled();
    expect(onStartOver).not.toHaveBeenCalled();
  });
});

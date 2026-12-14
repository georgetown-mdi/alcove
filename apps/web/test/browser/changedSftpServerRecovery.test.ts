/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import { InviterExchangeSection } from "@exchange/InviterExchangeSection";
import { JobApiRequestError } from "@psi/jobClient/serverJobExchangeDriver";
import { REOPEN_CONFIGURATION_LABEL } from "@console/mountedConfiguration";
import { failureFor } from "@exchange/useInviterExchange";
import { initialRun } from "@exchange/exchangeRun";

import { createAppMount, flushPendingUpdates } from "./renderApp";

import type { InviterRunBasis } from "@psi/invitation";

// A run of an opened SFTP alcove.yaml refused because the file names another
// server than the one a credential was chosen for: the alert states it and
// offers opening alcove.yaml again, and neither a retry nor a start-over,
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

function alertButtons(): Array<string> {
  return Array.from(
    app.container.querySelectorAll('[role="alert"] button'),
    (control) => control.textContent.trim(),
  );
}

function renderRefusedRun() {
  const onReopenConfiguration = vi.fn();
  const onTryAgain = vi.fn();
  const onStartOver = vi.fn();
  app.render(
    createElement(InviterExchangeSection, {
      invitation: { continuesOpenedExchange: true } as InviterRunBasis,
      inviterName: "County Health Department",
      run: initialRun("inviter"),
      outputs: undefined,
      failure: failureFor("config", REFUSAL, {
        inputSource: { kind: "workFile", name: "clients.csv" },
        channel: "sftp",
        seat: "inviter",
      }),
      runRecord: undefined,
      warnings: [],
      partnerAcceptsByCli: true,
      serverJob: true,
      continuesOpenedExchange: true,
      jobId: undefined,
      reattached: undefined,
      reattaching: false,
      onTryAgain,
      onStartOver,
      onReopenConfiguration,
      onPartnerCertificateAnswered: () => {},
      onAbandon: () => {},
    }),
  );
  return { onReopenConfiguration, onTryAgain, onStartOver };
}

describe("a run refused over a changed SFTP server", () => {
  test("says what changed and offers alcove.yaml again, and nothing else", async () => {
    const { onReopenConfiguration, onTryAgain, onStartOver } =
      renderRefusedRun();

    await expect
      .element(
        page.getByText(
          "The SFTP server in alcove.yaml has changed, so your credential " +
            "was not used. Open alcove.yaml again and choose the " +
            "credential for sftp.elsewhere.example:2222 as county.",
        ),
      )
      .toBeVisible();
    expect(alertButtons()).toEqual([REOPEN_CONFIGURATION_LABEL]);

    await userEvent.click(
      page.getByRole("button", { name: REOPEN_CONFIGURATION_LABEL }),
    );
    expect(onReopenConfiguration).toHaveBeenCalledTimes(1);
    expect(onTryAgain).not.toHaveBeenCalled();
    expect(onStartOver).not.toHaveBeenCalled();
  });
});

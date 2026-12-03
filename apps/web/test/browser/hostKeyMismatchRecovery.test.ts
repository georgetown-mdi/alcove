/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { page } from "vitest/browser";

import { createElement } from "react";

import { AuthenticationError, markStatesItsOwnNextStep } from "@alcove/core";

import "@mantine/core/styles.css";

import {
  AcceptorExchangeSection,
  CHANGE_SFTP_CONNECTION_ACCEPTOR_BODY,
} from "@exchange/AcceptorExchangeSection";
import {
  BrowserSshPasswordNotOfferedError,
  BrowserSshPasswordRefusedError,
} from "@psi/transport/browserSsh/browserSshErrors";
import {
  CHANGE_SFTP_CONNECTION_INVITER_BODY,
  InviterExchangeSection,
} from "@exchange/InviterExchangeSection";
import {
  HOST_KEY_MISMATCH_TITLE,
  SFTP_KEY_NOT_TRUSTED_TITLE,
  SFTP_SIGN_IN_REFUSED_TITLE,
  failureFor,
} from "@exchange/useInviterExchange";
import { BROWSER_HOST_KEY_MISMATCH_GUIDANCE } from "@psi/transport/browserSsh/browserHostKeyMismatch";
import { BrowserHostKeyFirstUseRefusedError } from "@psi/transport/browserSsh/browserHostKeyTrust";
import { BrowserSftpPasswordMissingError } from "@psi/transport/browserSsh/browserSftpSignInRefusal";
import { CHANGE_SFTP_CONNECTION_LABEL } from "@exchange/RunSurface";
import { initialRun } from "@exchange/exchangeRun";

import { createAppMount, flushPendingUpdates } from "./renderApp";

import type { AcceptableInvitation } from "@psi/acceptInvitation";
import type { GeneratedInvitation } from "@psi/invitation";
import type { RunFailure } from "@exchange/useInviterExchange";

// A browser SFTP run whose server key matched no pin, or that stopped before
// signing in: each seat's alert offers only the recovery its refusal's step
// allows. A fix in the SFTP connection goes back to where that connection is
// set, and neither seat offers a fresh invitation, which would pin the same
// key and sign in the same way.

const app = createAppMount();

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
});

const EXPIRES = new Date(Date.now() + 60 * 60 * 1000).toISOString();

function mismatch(): AuthenticationError {
  return markStatesItsOwnNextStep(
    new AuthenticationError(
      "The SFTP server's host key SHA256:presented matches no pinned key.",
      { cause: new Error(BROWSER_HOST_KEY_MISMATCH_GUIDANCE) },
    ),
  );
}

/** Every button the alert offers, by its name. */
function alertButtons(): Array<string> {
  return Array.from(
    app.container.querySelectorAll('[role="alert"] button, [role="alert"] a'),
    (control) => control.textContent.trim(),
  );
}

function renderInviter(
  failure: RunFailure,
  runPassword?: { value: string; onChange: (password: string) => void },
) {
  const onStartOver = vi.fn();
  const onTryAgain = vi.fn();
  const invitation: Pick<
    GeneratedInvitation,
    "encoded" | "deepLink" | "expires"
  > = {
    encoded: "TOKEN",
    deepLink: "https://psi.data-bridge.org/accept#TOKEN",
    expires: EXPIRES,
  };
  app.render(
    createElement(InviterExchangeSection, {
      invitation: invitation as GeneratedInvitation,
      inviterName: "County Health Department",
      run: initialRun("inviter"),
      outputs: undefined,
      failure,
      runRecord: undefined,
      warnings: [],
      partnerAcceptsByCli: false,
      serverJob: false,
      jobId: undefined,
      reattached: undefined,
      reattaching: false,
      ...(runPassword !== undefined && { runPassword }),
      onTryAgain,
      onStartOver,
      onReplaceInvitation: onStartOver,
      onReviewAppliedTerms: () => {},
      onAbandon: () => {},
    }),
  );
  return { onStartOver, onTryAgain };
}

function renderAcceptor(failure: RunFailure) {
  const onFixColumns = vi.fn();
  const onAbandon = vi.fn();
  const onTryAgain = vi.fn();
  const invitation = {
    token: { expires: EXPIRES },
    endpoint: { channel: "sftp", host: "sftp.example.org" },
  } as unknown as AcceptableInvitation;
  app.render(
    createElement(AcceptorExchangeSection, {
      invitation,
      run: initialRun("acceptor"),
      outputs: undefined,
      failure,
      runRecord: undefined,
      runWarnings: [],
      serverJob: false,
      peerTimeoutMs: undefined,
      jobId: undefined,
      reattached: undefined,
      reattaching: false,
      onTryAgain,
      onFixColumns,
      onAbandon,
    }),
  );
  return { onFixColumns, onAbandon, onTryAgain };
}

describe("a host-key mismatch's recovery", () => {
  test("in the inviter's alert goes back to Review & create, and offers no start-over", async () => {
    const { onStartOver, onTryAgain } = renderInviter(
      failureFor("security", mismatch(), { seat: "inviter" }),
    );

    await expect.element(page.getByText(HOST_KEY_MISMATCH_TITLE)).toBeVisible();
    await expect
      .element(page.getByText(CHANGE_SFTP_CONNECTION_INVITER_BODY))
      .toBeVisible();
    expect(alertButtons()).toEqual([CHANGE_SFTP_CONNECTION_LABEL]);
    await page
      .getByRole("button", { name: CHANGE_SFTP_CONNECTION_LABEL })
      .click();
    expect(onStartOver).toHaveBeenCalledTimes(1);
    expect(onTryAgain).not.toHaveBeenCalled();
  });

  test("in the acceptor's alert goes back to the columns step, keeps the invitation, and offers no fresh invitation", async () => {
    const { onFixColumns, onAbandon } = renderAcceptor(
      failureFor("security", mismatch(), { seat: "acceptor" }),
    );

    await expect.element(page.getByText(HOST_KEY_MISMATCH_TITLE)).toBeVisible();
    await expect
      .element(page.getByText(CHANGE_SFTP_CONNECTION_ACCEPTOR_BODY))
      .toBeVisible();
    expect(alertButtons()).toEqual([CHANGE_SFTP_CONNECTION_LABEL]);
    await page
      .getByRole("button", { name: CHANGE_SFTP_CONNECTION_LABEL })
      .click();
    expect(onFixColumns).toHaveBeenCalledTimes(1);
    expect(onAbandon).not.toHaveBeenCalled();
  });
});

describe("a sign-in refusal's recovery", () => {
  // The inviter types its password at the run, so its alert takes the
  // password again beside a retry on the same invitation.
  const PASSWORD_INVITER_BUTTONS = ["Try again", CHANGE_SFTP_CONNECTION_LABEL];
  const refusals: ReadonlyArray<{
    name: string;
    error: () => Error;
    title: string;
    buttons: ReadonlyArray<string>;
    inviterButtons?: ReadonlyArray<string>;
  }> = [
    {
      name: "a refused password",
      error: () => new BrowserSshPasswordRefusedError("ana"),
      title: SFTP_SIGN_IN_REFUSED_TITLE,
      buttons: [CHANGE_SFTP_CONNECTION_LABEL],
      inviterButtons: PASSWORD_INVITER_BUTTONS,
    },
    {
      name: "an empty password",
      error: () => new BrowserSftpPasswordMissingError(),
      title: SFTP_SIGN_IN_REFUSED_TITLE,
      buttons: [CHANGE_SFTP_CONNECTION_LABEL],
      inviterButtons: PASSWORD_INVITER_BUTTONS,
    },
    {
      name: "a server that takes no password",
      error: () => new BrowserSshPasswordNotOfferedError("ana"),
      title: SFTP_SIGN_IN_REFUSED_TITLE,
      buttons: [],
    },
    {
      name: "a declined first-use question",
      error: () =>
        new BrowserHostKeyFirstUseRefusedError(
          "The server's host key was not trusted. Check its fingerprint with " +
            "the server's administrator, then run the exchange again.",
        ),
      title: SFTP_KEY_NOT_TRUSTED_TITLE,
      buttons: ["Try again"],
    },
  ];

  for (const refusal of refusals) {
    const inviterButtons = refusal.inviterButtons ?? refusal.buttons;
    test(`for ${refusal.name} in the inviter's alert offers ${inviterButtons.join(", ") || "no action"}`, async () => {
      const error = refusal.error();
      const { onStartOver, onTryAgain } = renderInviter(
        failureFor("exchange", error, { seat: "inviter" }),
      );
      await expect.element(page.getByText(refusal.title)).toBeVisible();
      await expect.element(page.getByText(error.message)).toBeVisible();
      expect(alertButtons()).toEqual(inviterButtons);
      for (const button of inviterButtons)
        await page.getByRole("button", { name: button }).click();
      expect(onStartOver).toHaveBeenCalledTimes(
        inviterButtons.includes(CHANGE_SFTP_CONNECTION_LABEL) ? 1 : 0,
      );
      expect(onTryAgain).toHaveBeenCalledTimes(
        inviterButtons.includes("Try again") ? 1 : 0,
      );
    });

    test(`for ${refusal.name} in the acceptor's alert offers ${refusal.buttons.join(", ") || "no action"}`, async () => {
      const error = refusal.error();
      const { onFixColumns, onAbandon, onTryAgain } = renderAcceptor(
        failureFor("exchange", error, { seat: "acceptor" }),
      );
      await expect.element(page.getByText(refusal.title)).toBeVisible();
      await expect.element(page.getByText(error.message)).toBeVisible();
      expect(alertButtons()).toEqual(refusal.buttons);
      for (const button of refusal.buttons)
        await page.getByRole("button", { name: button }).click();
      expect(onFixColumns).toHaveBeenCalledTimes(
        refusal.buttons.includes(CHANGE_SFTP_CONNECTION_LABEL) ? 1 : 0,
      );
      expect(onTryAgain).toHaveBeenCalledTimes(
        refusal.buttons.includes("Try again") ? 1 : 0,
      );
      expect(onAbandon).not.toHaveBeenCalled();
    });
  }

  test("a refused password is typed again in the inviter's alert and retried on the same invitation", async () => {
    const onChange = vi.fn();
    const { onStartOver, onTryAgain } = renderInviter(
      failureFor("exchange", new BrowserSshPasswordRefusedError("ana"), {
        seat: "inviter",
      }),
      { value: "", onChange },
    );

    const password = page.getByLabelText("Password", { exact: true });
    await expect.element(password).toBeVisible();
    await password.fill("the-new-password");
    expect(onChange).toHaveBeenLastCalledWith("the-new-password");
    await page.getByRole("button", { name: "Try again" }).click();
    expect(onTryAgain).toHaveBeenCalledTimes(1);
    expect(onStartOver).not.toHaveBeenCalled();
  });

  test("a declined first-use question asks for no password", async () => {
    renderInviter(
      failureFor(
        "exchange",
        new BrowserHostKeyFirstUseRefusedError("The key was not trusted."),
        { seat: "inviter" },
      ),
      { value: "", onChange: () => {} },
    );
    await expect
      .element(page.getByText(SFTP_KEY_NOT_TRUSTED_TITLE))
      .toBeVisible();
    expect(
      app.container.querySelector('[role="alert"] input[type="password"]'),
    ).toBeNull();
  });
});

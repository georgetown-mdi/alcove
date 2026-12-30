/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { page } from "vitest/browser";

import { createElement, useState } from "react";

import {
  AuthenticationError,
  markStatesItsOwnNextStep,
} from "@alcove/errors/errors";
import {
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";

import "@mantine/core/styles.css";

import {
  BrowserSshPasswordNotOfferedError,
  BrowserSshPasswordRefusedError,
} from "@psi/transport/browserSsh/browserSshErrors";
import {
  CHANGE_SFTP_CONNECTION_ACCEPTOR_BODY,
  WebAcceptorExchangeSection,
} from "@web/WebAcceptorExchangeSection";
import {
  CHANGE_SFTP_CONNECTION_INVITER_BODY,
  WebInviterExchangeSection,
} from "@web/WebInviterExchangeSection";
import {
  HOST_KEY_MISMATCH_TITLE,
  SFTP_KEY_NOT_TRUSTED_TITLE,
  SFTP_NO_PASSWORD_INVITER_MESSAGE,
  SFTP_SIGN_IN_REFUSED_TITLE,
  failureFor,
} from "@exchange/runFailure";
import {
  RETRY_PASSWORD_LABEL,
  RETRY_SECRET_DESCRIPTION,
} from "@web/useRunSecretRetry";
import { BrowserHostKeyFirstUseRefusedError } from "@psi/transport/browserSsh/browserHostKeyTrust";
import { BrowserSftpPasswordMissingError } from "@psi/transport/browserSsh/browserSftpSignInRefusal";
import { CHANGE_SFTP_CONNECTION_LABEL } from "@exchange/RunSurface";
import { START_UNDER_WAY_HOLD } from "@psi/inviterModel";
import { initialRun } from "@exchange/exchangeRun";
import { runPasswordError } from "@exchange/hostedSftpConnection";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { failureArea, failureControlNames } from "./failureArea";

import type { AcceptableInvitation } from "@psi/acceptInvitation";
import type { GeneratedInvitation } from "@psi/invitation";
import type { RunFailure } from "@exchange/runFailure";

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
    markFailureCause(
      new AuthenticationError(
        "The SFTP server's host key matches no pinned key.",
      ),
      { kind: "sftp-host-key-changed", presented: `SHA256:${"A".repeat(43)}` },
    ),
  );
}

/** Render the inviter's section on `failure`. With `runPassword`, it is a
 * browser SFTP run whose password the page holds in state, starting empty, and
 * each retry records the password it was given. */
function renderInviter(
  failure: RunFailure,
  {
    runPassword = false,
    reopenHeldReason,
    expires = EXPIRES,
  }: {
    runPassword?: boolean;
    reopenHeldReason?: string;
    expires?: string;
  } = {},
) {
  const onStartOver = vi.fn();
  const retriedWith: Array<string | undefined> = [];
  const onTryAgain = vi.fn();
  const invitation: Pick<
    GeneratedInvitation,
    "encoded" | "deepLink" | "expires"
  > = {
    encoded: "TOKEN",
    deepLink: "https://psi.alcoveproject.org/accept#TOKEN",
    expires,
  };
  function Section() {
    const [password, setPassword] = useState("");
    return createElement(WebInviterExchangeSection, {
      invitation: invitation as GeneratedInvitation,
      inviterName: "County Health Department",
      run: initialRun("inviter"),
      outputs: undefined,
      failure,
      runRecord: undefined,
      warnings: [],
      partnerAcceptsByCli: false,
      ...(runPassword && {
        runSecret: {
          kind: "sftp-password",
          value: password,
          onChange: setPassword,
        },
      }),
      onTryAgain: () => {
        retriedWith.push(runPassword ? password : undefined);
        onTryAgain();
      },
      onStartOver,
      onReplaceInvitation: onStartOver,
      reopenHeldReason,
      onAbandon: () => {},
    });
  }
  app.render(createElement(Section));
  return { onStartOver, onTryAgain, retriedWith };
}

function renderAcceptor(failure: RunFailure) {
  const onFixColumns = vi.fn();
  const onAbandon = vi.fn();
  const onTryAgain = vi.fn();
  const endpoint = { channel: "sftp", host: "sftp.example.org" } as const;
  const invitation = {
    source: "reviewed",
    terms: { expires: EXPIRES, connectionEndpoint: endpoint },
    endpoint,
    invitationReference: "00000000-0000-4000-8000-000000000001",
  } as unknown as AcceptableInvitation;
  app.render(
    createElement(WebAcceptorExchangeSection, {
      invitation,
      run: initialRun("acceptor"),
      outputs: undefined,
      failure,
      runRecord: undefined,
      runWarnings: [],
      onTryAgain,
      onTryAgainWithDefaultRelay: () => undefined,
      onFixColumns,
      onChangeConnectionSettings: () => undefined,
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
    expect(failureControlNames()).toEqual([CHANGE_SFTP_CONNECTION_LABEL]);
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
    expect(failureControlNames()).toEqual([CHANGE_SFTP_CONNECTION_LABEL]);
    await page
      .getByRole("button", { name: CHANGE_SFTP_CONNECTION_LABEL })
      .click();
    expect(onFixColumns).toHaveBeenCalledTimes(1);
    expect(onAbandon).not.toHaveBeenCalled();
  });
});

describe("while a start is under way", () => {
  test.each([
    {
      label: CHANGE_SFTP_CONNECTION_LABEL,
      failure: () => failureFor("security", mismatch(), { seat: "inviter" }),
    },
    {
      label: "Start over with a fresh invitation",
      failure: () =>
        failureFor("exchange", new BrowserSshPasswordNotOfferedError("ana"), {
          seat: "inviter",
        }),
    },
  ])("$label waits, and says why", async ({ label, failure }) => {
    const { onStartOver } = renderInviter(failure(), {
      reopenHeldReason: START_UNDER_WAY_HOLD,
    });
    const recovery = page.getByRole("button", { name: label });
    await expect.element(recovery).toBeDisabled();
    await expect
      .element(recovery)
      .toHaveAccessibleDescription(START_UNDER_WAY_HOLD);
    await recovery.click({ force: true });
    expect(onStartOver).not.toHaveBeenCalled();
  });
});

describe("a sign-in refusal's recovery", () => {
  // The inviter types its password at the run, so its alert takes the
  // password again beside a retry on the same invitation, and where the
  // server takes no password it starts over with a fresh invitation.
  const PASSWORD_INVITER_BUTTONS = ["Try again", CHANGE_SFTP_CONNECTION_LABEL];
  const START_OVER_LABEL = "Start over with a fresh invitation";
  const refusals: ReadonlyArray<{
    name: string;
    error: () => Error;
    title: string;
    buttons: ReadonlyArray<string>;
    inviterButtons?: ReadonlyArray<string>;
    inviterMessage?: string;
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
      inviterButtons: [START_OVER_LABEL],
      inviterMessage: SFTP_NO_PASSWORD_INVITER_MESSAGE,
    },
    {
      name: "a declined first-use question",
      error: () => new BrowserHostKeyFirstUseRefusedError(),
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
      await expect
        .element(page.getByText(refusal.inviterMessage ?? error.message))
        .toBeVisible();
      expect(failureControlNames()).toEqual(inviterButtons);
      for (const button of inviterButtons)
        await page.getByRole("button", { name: button }).click();
      expect(onStartOver).toHaveBeenCalledTimes(
        inviterButtons.includes(CHANGE_SFTP_CONNECTION_LABEL) ||
          inviterButtons.includes(START_OVER_LABEL)
          ? 1
          : 0,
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
      expect(failureControlNames()).toEqual(refusal.buttons);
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
});

describe("a browser SFTP run's retry takes the password again", () => {
  // The password is dropped when a run ends, so every retry of the inviter's
  // SFTP run asks for it beside the action, which waits until it is typed.
  const noShowCause = {
    kind: "partner-never-arrived",
    channel: "sftp",
    waitedMs: 60 * 60 * 1000,
  } as const;
  const failures = [
    {
      name: "a refused password",
      error: () => new BrowserSshPasswordRefusedError("ana"),
      action: "Try again",
    },
    {
      name: "a declined first-use question",
      error: () => new BrowserHostKeyFirstUseRefusedError(),
      action: "Try again",
    },
    {
      name: "a partner that never arrived",
      error: () =>
        markFailureCause(
          new Error(failureCauseSentence(noShowCause)),
          noShowCause,
        ),
      action: "Keep waiting",
    },
    {
      name: "a dropped session",
      error: () => new Error("The SFTP session closed."),
      action: "Try again",
    },
  ] as const;

  for (const { name, error } of failures)
    test(`after ${name}, an expired invitation offers starting over alone`, async () => {
      const { onStartOver } = renderInviter(
        failureFor("exchange", error(), { seat: "inviter" }),
        {
          runPassword: true,
          expires: new Date(Date.now() - 1000).toISOString(),
        },
      );
      const alert = await failureArea();
      await expect
        .element(alert)
        .toMatchTextContent(
          "Your invitation has expired, so this exchange cannot be tried again.",
        );
      expect(alert.element().textContent).not.toMatch(
        /try again|keep waiting/i,
      );
      expect(failureControlNames()).toEqual([
        "Start over with a fresh invitation",
      ]);
      await page
        .getByRole("button", { name: "Start over with a fresh invitation" })
        .click();
      expect(onStartOver).toHaveBeenCalledTimes(1);
    });

  for (const { name, error, action } of failures)
    test(`after ${name}, ${action} asks for the password and retries with it`, async () => {
      const { onTryAgain, retriedWith } = renderInviter(
        failureFor("exchange", error(), { seat: "inviter" }),
        { runPassword: true },
      );
      const offers = await failureArea();
      const password = offers.getByLabelText(RETRY_PASSWORD_LABEL, {
        exact: true,
      });
      const retry = page.getByRole("button", { name: action });
      const missing = runPasswordError("") ?? "";
      await expect.element(password).toHaveValue("");
      await expect
        .element(page.getByText(RETRY_SECRET_DESCRIPTION))
        .toBeVisible();
      await expect.element(retry).toBeEnabled();

      await retry.click();
      await expect.element(offers.getByText(missing)).toBeVisible();
      expect(onTryAgain).not.toHaveBeenCalled();
      await password.fill("the-new-password");
      expect(page.getByText(missing).query()).toBeNull();
      await password.fill("");
      await retry.click();
      await expect.element(page.getByText(missing)).toBeVisible();
      expect(onTryAgain).not.toHaveBeenCalled();
      await password.fill("the-new-password");
      await retry.click();
      expect(onTryAgain).toHaveBeenCalledTimes(1);
      expect(retriedWith).toEqual(["the-new-password"]);
    });

  test("after a partner that never arrived, the acceptor's alert names no page of the partner's", async () => {
    const { onTryAgain } = renderAcceptor(
      failureFor(
        "exchange",
        markFailureCause(
          new Error(failureCauseSentence(noShowCause)),
          noShowCause,
        ),
        { seat: "acceptor" },
      ),
    );
    const alert = await failureArea();
    await expect
      .element(alert.getByText("Your partner did not connect", { exact: true }))
      .toBeVisible();
    await expect
      .element(alert.getByText(/^Agree on a time with your partner, then /))
      .toBeVisible();
    expect(alert.element().textContent).not.toMatch(/invitation page/);
    await page.getByRole("button", { name: "Keep waiting" }).click();
    expect(onTryAgain).toHaveBeenCalledTimes(1);
  });

  test("a run with no password, such as a WebRTC one, asks for none", async () => {
    const { onTryAgain } = renderInviter(
      failureFor("exchange", new Error("The connection closed."), {
        seat: "inviter",
      }),
    );
    expect(
      (await failureArea()).element().querySelector('input[type="password"]'),
    ).toBeNull();
    await page.getByRole("button", { name: "Try again" }).click();
    expect(onTryAgain).toHaveBeenCalledTimes(1);
  });
});

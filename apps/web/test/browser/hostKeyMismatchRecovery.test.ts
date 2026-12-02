/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { page } from "vitest/browser";

import { createElement } from "react";

import { AuthenticationError, markStatesItsOwnNextStep } from "@alcove/core";

import "@mantine/core/styles.css";

import {
  HOST_KEY_MISMATCH_INVITER_BODY,
  InviterExchangeSection,
} from "@exchange/InviterExchangeSection";
import {
  HOST_KEY_MISMATCH_TITLE,
  failureFor,
} from "@exchange/useInviterExchange";
import { AcceptorExchangeSection } from "@exchange/AcceptorExchangeSection";
import { BROWSER_HOST_KEY_MISMATCH_GUIDANCE } from "@psi/transport/browserSsh/browserHostKeyMismatch";
import { HOST_KEY_MISMATCH_RECOVERY_LABEL } from "@exchange/RunSurface";
import { initialRun } from "@exchange/exchangeRun";

import { createAppMount, flushPendingUpdates } from "./renderApp";

import type { AcceptableInvitation } from "@psi/acceptInvitation";
import type { GeneratedInvitation } from "@psi/invitation";

// A browser SFTP run whose server key matched no pin: each seat's alert offers
// the one way back to where its SFTP connection is set, and neither offers a
// fresh invitation, which would pin the same key.

const app = createAppMount();

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
});

const EXPIRES = new Date(Date.now() + 60 * 60 * 1000).toISOString();

function mismatchFailure(seat: "inviter" | "acceptor") {
  return failureFor(
    "security",
    markStatesItsOwnNextStep(
      new AuthenticationError(
        "The SFTP server's host key SHA256:presented matches no pinned key.",
        { cause: new Error(BROWSER_HOST_KEY_MISMATCH_GUIDANCE) },
      ),
    ),
    { seat },
  );
}

/** Every button the alert offers, by its name. */
function alertButtons(): Array<string> {
  return Array.from(
    app.container.querySelectorAll('[role="alert"] button, [role="alert"] a'),
    (control) => control.textContent.trim(),
  );
}

describe("a host-key mismatch's recovery", () => {
  test("in the inviter's alert goes back to Review & create, and offers no start-over", async () => {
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
        failure: mismatchFailure("inviter"),
        runRecord: undefined,
        warnings: [],
        partnerAcceptsByCli: false,
        serverJob: false,
        jobId: undefined,
        reattached: undefined,
        reattaching: false,
        onTryAgain,
        onStartOver,
        onReplaceInvitation: onStartOver,
        onReviewAppliedTerms: () => {},
        onAbandon: () => {},
      }),
    );

    await expect.element(page.getByText(HOST_KEY_MISMATCH_TITLE)).toBeVisible();
    await expect
      .element(page.getByText(HOST_KEY_MISMATCH_INVITER_BODY))
      .toBeVisible();
    expect(alertButtons()).toEqual([HOST_KEY_MISMATCH_RECOVERY_LABEL]);
    await page
      .getByRole("button", { name: HOST_KEY_MISMATCH_RECOVERY_LABEL })
      .click();
    expect(onStartOver).toHaveBeenCalledTimes(1);
    expect(onTryAgain).not.toHaveBeenCalled();
  });

  test("in the acceptor's alert goes back to the columns step, and offers no fresh invitation", async () => {
    const onFixColumns = vi.fn();
    const onAbandon = vi.fn();
    const invitation = {
      token: { expires: EXPIRES },
      endpoint: { channel: "sftp", host: "sftp.example.org" },
    } as unknown as AcceptableInvitation;
    app.render(
      createElement(AcceptorExchangeSection, {
        invitation,
        run: initialRun("acceptor"),
        outputs: undefined,
        failure: mismatchFailure("acceptor"),
        runRecord: undefined,
        runWarnings: [],
        serverJob: false,
        peerTimeoutMs: undefined,
        jobId: undefined,
        reattached: undefined,
        reattaching: false,
        onTryAgain: () => {},
        onFixColumns,
        onAbandon,
      }),
    );

    await expect.element(page.getByText(HOST_KEY_MISMATCH_TITLE)).toBeVisible();
    expect(alertButtons()).toEqual([HOST_KEY_MISMATCH_RECOVERY_LABEL]);
    await page
      .getByRole("button", { name: HOST_KEY_MISMATCH_RECOVERY_LABEL })
      .click();
    expect(onFixColumns).toHaveBeenCalledTimes(1);
    expect(onAbandon).not.toHaveBeenCalled();
  });
});

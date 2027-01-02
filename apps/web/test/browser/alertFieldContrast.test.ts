/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test } from "vitest";

import { createElement } from "react";

import { page } from "vitest/browser";

// Load Mantine's stylesheet so the alert and its field paint their real colours.
import "@mantine/core/styles.css";

import { NO_SFTP_SIGN_IN, emptySftpSignIn } from "@exchange/sftpSignIn";
import { AppPage } from "@components/AppPage";
import { FailureAlert } from "@exchange/RunSurface";
import { SFTP_PASSWORD_LABEL } from "@web/SftpSignInFields";
import { TURN_PROVIDER_TOKEN_LABEL } from "@psi/transport/providerTurn";
import { useRunSecretRetry } from "@web/useRunSecretRetry";

import { createAppMount } from "./renderApp";
import { sweepControlBoundaries } from "./contrastSweep";

import type { RunFailure } from "@exchange/runFailure";
import type { RunSecret } from "@web/useRunSecretRetry";

const FAILURE: RunFailure = {
  category: "exchange",
  title: "The exchange failed",
  message: "Try again.",
  retry: "offered",
};

const app = createAppMount();

afterEach(app.unmount);

const onChange = () => undefined;
const username = { value: "ana", onChange };

function RetryAlert({ secret }: { secret: RunSecret }) {
  const { field } = useRunSecretRetry(secret, true, () => undefined);
  return createElement(FailureAlert, { failure: FAILURE }, field);
}

// An alert's tint is closer to the field border's colour than the page is.
describe("a field inside a failure alert has a 3:1 boundary (WCAG 1.4.11)", () => {
  for (const scheme of ["light", "dark"] as const)
    for (const [label, secret] of [
      [
        SFTP_PASSWORD_LABEL,
        { kind: "sftp-sign-in", value: NO_SFTP_SIGN_IN, onChange, username },
      ],
      [
        "Username",
        { kind: "sftp-sign-in", value: NO_SFTP_SIGN_IN, onChange, username },
      ],
      [
        "Private key file",
        {
          kind: "sftp-sign-in",
          value: emptySftpSignIn("key-file"),
          onChange,
          username,
        },
      ],
      [TURN_PROVIDER_TOKEN_LABEL, { kind: "turn-token", value: "", onChange }],
    ] as const)
      test(`${label} (${scheme})`, async () => {
        app.render(
          createElement(AppPage, null, createElement(RetryAlert, { secret })),
          { forceColorScheme: scheme },
        );
        await expect
          .element(page.getByLabelText(label, { exact: true }))
          .toBeVisible();
        expect(sweepControlBoundaries(app.container)).toEqual({
          failures: [],
          unresolved: [],
        });
      });
});

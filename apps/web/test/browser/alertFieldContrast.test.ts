/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test } from "vitest";

import { createElement } from "react";

import { page } from "vitest/browser";

// Load Mantine's stylesheet so the alert and its field paint their real colours.
import "@mantine/core/styles.css";

import {
  RETRY_PASSWORD_LABEL,
  useRunSecretRetry,
} from "@exchange/useRunSecretRetry";
import { AppPage } from "@components/AppPage";
import { FailureAlert } from "@exchange/RunSurface";
import { TURN_PROVIDER_TOKEN_LABEL } from "@psi/transport/providerTurn";

import { createAppMount } from "./renderApp";
import { sweepControlBoundaries } from "./contrastSweep";

import type { RunFailure } from "@exchange/runFailure";
import type { RunSecret } from "@exchange/useRunSecretRetry";

const FAILURE: RunFailure = {
  category: "exchange",
  title: "The exchange failed",
  message: "Try again.",
  retry: "offered",
};

const app = createAppMount();

afterEach(app.unmount);

function RetryAlert({ kind }: { kind: RunSecret["kind"] }) {
  const { field } = useRunSecretRetry(
    { kind, value: "", onChange: () => undefined },
    () => undefined,
  );
  return createElement(FailureAlert, { failure: FAILURE }, field);
}

// An alert's tint is closer to the field border's colour than the page is.
describe("a field inside a failure alert has a 3:1 boundary (WCAG 1.4.11)", () => {
  for (const scheme of ["light", "dark"] as const)
    for (const [kind, label] of [
      ["sftp-password", RETRY_PASSWORD_LABEL],
      ["turn-token", TURN_PROVIDER_TOKEN_LABEL],
    ] as const)
      test(`${label} (${scheme})`, async () => {
        app.render(
          createElement(AppPage, null, createElement(RetryAlert, { kind })),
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

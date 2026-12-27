/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { page } from "vitest/browser";

import { createElement, useState } from "react";

import "@mantine/core/styles.css";

import {
  PARTNER_CERTIFICATE_TRUST_FAILURE,
  TRUSTED_FILE_CHANGED_STEP,
  TRUSTED_PRESENTED_FINGERPRINT_STEP,
  TRUST_PRESENTED_FINGERPRINT_LABEL,
  pinChangedStep,
} from "@console/partnerCertificateRefusal";
import { PartnerCertificateTrust } from "@console/PartnerCertificateTrust";

import { createAppMount } from "./renderApp";

import type { PartnerCertificateTrustEnding } from "@psi/jobClient/partnerCertificateTrustClient";

const JOB_ID = "job-1";

const REFUSED = {
  pinned: `${"A".repeat(42)}A`,
  presented: `${"B".repeat(42)}E`,
};

const app = createAppMount();

afterEach(() => {
  app.unmount();
  vi.unstubAllGlobals();
});

/** The console's trust endpoint answering `status`, with `detail` where
 * given, recording each request.
 * `"unreachable"` rejects the request, as a dropped connection does. */
function stubTrust(
  status: string,
  detail?: string,
): Array<RequestInit | undefined> {
  const requests: Array<RequestInit | undefined> = [];
  vi.stubGlobal(
    "fetch",
    (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      if (String(input) !== `/api/jobs/${JOB_ID}/trust-partner-certificate`)
        return Promise.reject(new Error(`unexpected request ${String(input)}`));
      requests.push(init);
      if (status === "unreachable")
        return Promise.reject(new TypeError("Failed to fetch"));
      return Promise.resolve(
        new Response(JSON.stringify({ status, detail }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    },
  );
  return requests;
}

/** The control as a seat holds it: trusted or found changed once its
 * callback has run. */
function Seat() {
  const [answer, setAnswer] = useState<PartnerCertificateTrustEnding>();
  return createElement(PartnerCertificateTrust, {
    jobId: JOB_ID,
    refused: REFUSED,
    answer,
    openedRun: true,
    onAnswered: setAnswer,
  });
}

describe("PartnerCertificateTrust", () => {
  test("shows both fingerprints and one control, then the trusted step", async () => {
    const requests = stubTrust("trusted");
    app.render(createElement(Seat));

    await expect.element(page.getByText(REFUSED.pinned)).toBeInTheDocument();
    await expect.element(page.getByText(REFUSED.presented)).toBeInTheDocument();
    const control = page.getByRole("button", {
      name: TRUST_PRESENTED_FINGERPRINT_LABEL,
    });
    await control.click();

    await expect
      .element(page.getByRole("status"))
      .toHaveTextContent(TRUSTED_PRESENTED_FINGERPRINT_STEP);
    expect(
      app.container.querySelector("button"),
      "the control is gone once trusted",
    ).toBeNull();
    // The request names no fingerprint: the console writes the one it
    // recorded for the run.
    expect(requests).toEqual([{ method: "POST" }]);
  });

  test("a pin that moved since the run says so, hands the seat the answer, and drops the control", async () => {
    stubTrust("pin-changed");
    app.render(createElement(Seat));

    await page
      .getByRole("button", { name: TRUST_PRESENTED_FINGERPRINT_LABEL })
      .click();

    await expect
      .element(page.getByRole("status"))
      .toHaveTextContent(pinChangedStep(true));
    expect(
      app.container.querySelector("button"),
      "the pin on file is the operator's, so nothing is left to trust",
    ).toBeNull();
  });

  test("a trust over a file changed since the run says how to run again, with no Try again, and drops the control", async () => {
    stubTrust("trusted-file-changed");
    app.render(createElement(Seat));

    await page
      .getByRole("button", { name: TRUST_PRESENTED_FINGERPRINT_LABEL })
      .click();

    await expect
      .element(page.getByRole("status"))
      .toHaveTextContent(TRUSTED_FILE_CHANGED_STEP);
    expect(app.container.textContent).not.toContain("Try again");
    expect(app.container.querySelector("button")).toBeNull();
  });

  test("a refused edit says why, escaped, and keeps the control", async () => {
    stubTrust("refused", "alcove.yaml is \u001b[31mread-only");
    app.render(createElement(Seat));

    await page
      .getByRole("button", { name: TRUST_PRESENTED_FINGERPRINT_LABEL })
      .click();

    await expect
      .element(page.getByRole("status"))
      .toHaveTextContent(
        PARTNER_CERTIFICATE_TRUST_FAILURE.refused +
          " Alcove.yaml is \\x1b[31mread-only.",
      );
    expect(app.container.textContent).not.toContain("\u001b");
    expect(app.container.querySelector("button")).not.toBeNull();
  });

  test("a request that did not complete says it could not confirm the save and keeps the control", async () => {
    stubTrust("unreachable");
    app.render(createElement(Seat));

    await page
      .getByRole("button", { name: TRUST_PRESENTED_FINGERPRINT_LABEL })
      .click();

    await expect
      .element(page.getByRole("status"))
      .toHaveTextContent(PARTNER_CERTIFICATE_TRUST_FAILURE.error);
    await expect
      .element(
        page.getByRole("button", { name: TRUST_PRESENTED_FINGERPRINT_LABEL }),
      )
      .toBeInTheDocument();
  });
});

import { expect, vi } from "vitest";
import { page } from "vitest/browser";

import { PARTNER_CERTIFICATE_REFUSAL_MESSAGES } from "@alcove/core/exchange/signingChecks";

import {
  TRUSTED_FILE_CHANGED_STEP,
  TRUST_PRESENTED_FINGERPRINT_LABEL,
} from "@console/partnerCertificateRefusal";

import { expectConsole } from "./expectedConsole";

/** The terminal of a run whose partner presented a certificate other than the
 * pin. */
export const CERTIFICATE_REFUSED = {
  v: 1,
  type: "error",
  category: "security",
  message: PARTNER_CERTIFICATE_REFUSAL_MESSAGES.divergent,
  recoveryHint: true,
  partnerCertificate: {
    pinned: `${"A".repeat(42)}A`,
    presented: `${"B".repeat(42)}E`,
  },
};

const CHECK_THE_PIN =
  "The pin on file in your working folder changed since this run, so the " +
  "fingerprint was not written. Check that signing.partner_fingerprint in " +
  "the alcove.yaml there is the fingerprint your partner gives you, then ";

/** The end of the text for a run of the opened file, and for any other. */
const ENDING = {
  opened: "choose Try again.",
  held:
    "discard this run on the start page, choose Create an invitation there, " +
    'and choose "Open configuration in my folder".',
};

/** Expect the refusal on the devtools console, and answer its trust, over the
 * screen's own job API stub, with a pin that changed since the run, or with
 * `status`. */
export function stubChangedPartnerPin(
  status: "pin-changed" | "trusted-file-changed" = "pin-changed",
): void {
  expectConsole(
    "error",
    `RelayedSelfExplainingError: ${CERTIFICATE_REFUSED.message}`,
  );
  const answer = window.fetch.bind(window);
  vi.stubGlobal(
    "fetch",
    (input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
      String(input) === "/api/jobs/job-7/trust-partner-certificate"
        ? Promise.resolve(
            new Response(JSON.stringify({ status }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            }),
          )
        : answer(input, init),
  );
}

/** Press the trust control of the run that stopped on
 * {@link CERTIFICATE_REFUSED}, and expect the text for `run` and `actions` as
 * the alert's only buttons and links. */
export async function expectChangedPartnerPin(
  run: keyof typeof ENDING,
  actions: ReadonlyArray<string>,
): Promise<void> {
  await expectTrustAnswered(CHECK_THE_PIN + ENDING[run], actions);
}

/** {@link expectChangedPartnerPin} for a run of an invitation created or
 * accepted here whose trust was answered `trusted-file-changed`. */
export async function expectTrustOverChangedFile(
  actions: ReadonlyArray<string>,
): Promise<void> {
  await expectTrustAnswered(TRUSTED_FILE_CHANGED_STEP, actions);
}

async function expectTrustAnswered(
  step: string,
  actions: ReadonlyArray<string>,
): Promise<void> {
  await page
    .getByRole("button", { name: TRUST_PRESENTED_FINGERPRINT_LABEL })
    .click();
  await expect
    .element(page.getByText(step, { exact: true }))
    .toHaveAttribute("role", "status");
  const alert = page.getByRole("alert").element();
  expect(
    [...alert.querySelectorAll("button, a")].map((el) => el.textContent),
  ).toEqual(actions);
}

/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, expect, test } from "vitest";

import { page } from "vitest/browser";

import { createElement } from "react";

import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import { validateCompatibility } from "@alcove/exchange/linkageTermsNegotiation";

import {
  clearManagedExchanges,
  createManagedExchange,
} from "@psi/managed/managedExchangeStore";
import {
  getManagedLocalState,
  recordManagedExchangeTermsProposal,
} from "@psi/managed/managedLocalState";
import { TermsProposalPanel } from "@recurring/ManagedTermsChange";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { managedTermsProposalFor } from "@psi/managed/managedTermsProposal";

import { createAppMount } from "./renderApp";

const app = createAppMount();

afterEach(async () => {
  app.unmount();
  await clearManagedExchanges();
});

const metadata = inferMetadata(["first_name", "last_name", "dob", "ssn"], []);
const inviterTerms = {
  ...getDefaultLinkageTerms("Agency A", metadata),
  payload: { send: [{ name: "notes" }] },
};

test.each([true, false])(
  "a proposal kept in the store shows whether the partner's deduplicate is on (%s)",
  async (deduplicate) => {
    const linkageTerms = deriveAcceptedLinkageTerms(inviterTerms, "Agency B");
    const partnerTerms = {
      ...inviterTerms,
      deduplicate,
      payload: { send: [{ name: "notes" }, { name: "county" }] },
    };
    const { id } = await createManagedExchange({
      label: "Riverbend quarterly",
      exchangeFile: composeManagedExchangeFile({
        connection: { channel: "webrtc", host: "signaling.example.org" },
        linkageTerms,
        metadata,
      }),
      side: "acceptor",
      sharedSecret: generateSharedSecret(),
    });
    await recordManagedExchangeTermsProposal(
      id,
      managedTermsProposalFor(
        {
          delta: validateCompatibility(linkageTerms, partnerTerms).delta,
          partnerTerms,
        },
        new Date(),
      ),
    );
    const proposal = (await getManagedLocalState(id))?.termsProposal;

    app.render(
      createElement(TermsProposalPanel, {
        proposal: proposal!,
        matchingKeyTurnedOff: undefined,
        busy: false,
        failure: undefined,
        onApply: () => {},
        onDecline: () => {},
      }),
    );

    await expect.element(page.getByText("county")).toBeVisible();
    const line = page.getByText(
      "several of your partner's records can match one of yours",
    );
    if (deduplicate) await expect.element(line).toBeVisible();
    else await expect.element(line).not.toBeInTheDocument();
  },
);

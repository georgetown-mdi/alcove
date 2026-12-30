/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, expect, test } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import { validateCompatibility } from "@alcove/exchange/linkageTermsNegotiation";

import {
  applyManagedTermsProposal,
  managedTermsProposalFor,
} from "@psi/managed/managedTermsProposal";
import {
  clearManagedExchanges,
  createManagedExchange,
  getManagedExchange,
} from "@psi/managed/managedExchangeStore";
import {
  getManagedLocalState,
  recordManagedExchangeTermsProposal,
} from "@psi/managed/managedLocalState";
import { APPLY_TERMS_PROPOSAL_LABEL } from "@recurring/managedTermsChangeModel";
import { CHOOSE_TERMS_INPUT_FILE_LABEL } from "@recurring/managedTermsReviewModel";
import { TermsProposalPanel } from "@recurring/ManagedTermsChange";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";

import { createAppMount } from "./renderApp";

import type { ComponentProps } from "react";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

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

/** Shows the panel for `partnerTerms` kept beside a stored exchange. */
async function renderKept(
  partnerTerms: LinkageTerms,
  onApply: ComponentProps<typeof TermsProposalPanel>["onApply"] = () =>
    Promise.resolve(),
) {
  const linkageTerms = deriveAcceptedLinkageTerms(inviterTerms, "Agency B");
  const record = runnableManagedExchangeOrRefuse(
    await createManagedExchange({
      label: "Riverbend quarterly",
      exchangeFile: composeManagedExchangeFile({
        connection: { channel: "webrtc", host: "signaling.example.org" },
        linkageTerms,
        metadata,
      }),
      side: "acceptor",
      sharedSecret: generateSharedSecret(),
    }),
  );
  await recordManagedExchangeTermsProposal(
    record.id,
    managedTermsProposalFor(
      {
        delta: validateCompatibility(linkageTerms, partnerTerms).delta,
        partnerTerms,
      },
      new Date(),
    ),
  );
  const proposal = (await getManagedLocalState(record.id))!.termsProposal!;
  app.render(
    createElement(TermsProposalPanel, {
      record,
      proposal,
      busy: false,
      failure: undefined,
      onApply,
      onDecline: () => undefined,
    }),
  );
  return { record, proposal };
}

test("kept terms that add a field ask for the file and a column, and apply as shown", async () => {
  const partnerTerms: LinkageTerms = {
    ...inviterTerms,
    linkageFields: [
      ...inviterTerms.linkageFields,
      { name: "phone", type: "phone_number" },
    ],
    linkageKeys: [
      ...inviterTerms.linkageKeys,
      { name: "phone alone", elements: [{ field: "phone" }] },
    ],
  };
  const applying: Array<Promise<unknown>> = [];
  const kept = await renderKept(partnerTerms, async (decision, source) => {
    const applied = applyManagedTermsProposal(
      kept.record.id,
      kept.proposal.proposedAt,
      decision,
      source,
    );
    applying.push(applied);
    await applied;
  });

  const apply = page.getByRole("button", { name: APPLY_TERMS_PROPOSAL_LABEL });
  await expect
    .element(page.getByRole("button", { name: CHOOSE_TERMS_INPUT_FILE_LABEL }))
    .toBeVisible();
  await expect.element(apply).not.toBeInTheDocument();
  await userEvent.upload(
    page.elementLocator(
      document.querySelector('input[type="file"]') as HTMLElement,
    ),
    new File(["first_name,last_name,dob,ssn,daytime\n"], "clients.csv"),
  );
  const column = page.getByRole("combobox", { name: "Phone number" });
  await expect.element(column).toHaveValue("");
  await expect.element(apply).not.toBeInTheDocument();
  await userEvent.selectOptions(column, "daytime");
  await userEvent.click(apply);
  await expect.poll(() => applying.length).toBe(1);
  await applying[0];

  const stored = (await getManagedExchange(kept.record.id))!.exchangeFile;
  expect(stored.metadata).toContainEqual({
    name: "daytime",
    type: "phone_number",
    role: "linkage",
    isPayload: false,
  });
  expect(
    (await getManagedLocalState(kept.record.id))?.termsProposal,
  ).toBeUndefined();
});

test.each([true, false])(
  "a proposal kept in the store shows whether the partner's deduplicate is on (%s)",
  async (deduplicate) => {
    const partnerTerms = {
      ...inviterTerms,
      deduplicate,
      payload: { send: [{ name: "notes" }, { name: "county" }] },
    };
    await renderKept(partnerTerms);

    await expect.element(page.getByText("county").first()).toBeVisible();
    const line = page
      .getByText("several of your partner's records can match one of yours")
      .first();
    if (deduplicate) await expect.element(line).toBeVisible();
    else await expect.element(line).not.toBeInTheDocument();
  },
);

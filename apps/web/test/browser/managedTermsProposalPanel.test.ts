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
  ACCEPT_TERMS_CHANGE_LABEL,
  DECLINE_TERMS_CHANGE_LABEL,
  termsLead,
} from "@recurring/managedTermsChangeModel";
import {
  CHOOSE_OTHER_TERMS_INPUT_FILE_LABEL,
  CHOOSE_TERMS_INPUT_FILE_LABEL,
  TERMS_INPUT_FILE_TEXT,
} from "@recurring/managedTermsReviewModel";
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
import { TermsProposalPanel } from "@recurring/ManagedTermsChange";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";

import { createAppMount } from "./renderApp";
import { pairsFound } from "./pairsFound";

import type { ComponentProps } from "react";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";

const app = createAppMount();

afterEach(async () => {
  app.unmount();
  await clearManagedExchanges();
});

const COLUMNS = ["first_name", "last_name", "dob", "ssn"];
const inviterTerms = {
  ...getDefaultLinkageTerms("Agency A", inferMetadata(COLUMNS, [])),
  payload: { send: [{ name: "notes" }] },
};

/** Shows the panel for `partnerTerms` kept beside a stored exchange that
 * declares `metadata`. */
async function renderKept(
  partnerTerms: LinkageTerms,
  onApply: ComponentProps<typeof TermsProposalPanel>["onApply"] = () =>
    Promise.resolve(),
  metadata: Metadata = inferMetadata(COLUMNS, []),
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

/** The partner's terms with a phone number added, and a key on it alone. */
const ADDING_PHONE: LinkageTerms = {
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

const acceptButton = () =>
  page.getByRole("button", { name: ACCEPT_TERMS_CHANGE_LABEL });

/** Accept, and the lead naming it, are there or not as one, beside Decline. */
async function expectLead(offered: boolean): Promise<void> {
  await expect
    .element(page.getByText(termsLead("kept", offered), { exact: true }))
    .toBeVisible();
  if (offered) await expect.element(acceptButton()).toBeVisible();
  else {
    await expect.element(acceptButton()).not.toBeInTheDocument();
    expect(app.container.textContent).not.toMatch(/\bAccept\b/);
  }
  await expect
    .element(page.getByRole("button", { name: DECLINE_TERMS_CHANGE_LABEL }))
    .toBeVisible();
}

async function chooseFile(...columns: Array<string>): Promise<void> {
  await expect
    .element(page.getByRole("button", { name: CHOOSE_TERMS_INPUT_FILE_LABEL }))
    .toBeVisible();
  await expectLead(false);
  await userEvent.upload(
    page.elementLocator(
      document.querySelector('input[type="file"]') as HTMLElement,
    ),
    new File([`${columns.join(",")}\n`], "clients.csv"),
  );
}

test("kept terms that add a field ask for the file, and apply as shown where it has the column", async () => {
  const applied: Array<Promise<unknown>> = [];
  const kept = await renderKept(
    ADDING_PHONE,
    (decision, source) => {
      const { record, proposal } = kept;
      const apply = applyManagedTermsProposal(
        record.id,
        proposal.proposedAt,
        decision,
        source,
      );
      applied.push(apply);
      return apply.then(() => undefined);
    },
    inferMetadata([...COLUMNS, "phone"], []),
  );
  await chooseFile(...COLUMNS, "phone");
  await expectLead(true);
  await userEvent.click(acceptButton());
  await expect.poll(() => applied.length).toBe(1);
  await applied[0];

  const stored = (await getManagedExchange(kept.record.id))!.exchangeFile;
  expect(stored.metadata).toEqual(kept.record.exchangeFile.metadata);
  expect(stored.linkageTerms.linkageFields).toContainEqual({
    name: "phone",
    type: "phone_number",
  });
  expect(
    (await getManagedLocalState(kept.record.id))?.termsProposal,
  ).toBeUndefined();
});

test("kept terms that add a field the file has no column for name it and are not offered", async () => {
  const { record } = await renderKept(ADDING_PHONE);
  await chooseFile(...COLUMNS);
  await expect
    .element(page.getByText(/choose a column for: Phone number/))
    .toBeVisible();
  await expectLead(false);
  expect((await getManagedExchange(record.id))?.exchangeFile).toEqual(
    record.exchangeFile,
  );
});

test("kept terms take the column chosen for a new field, and a run under them reads it", async () => {
  const applied: Array<Promise<unknown>> = [];
  const kept = await renderKept(ADDING_PHONE, (decision, source) => {
    const { record, proposal } = kept;
    const apply = applyManagedTermsProposal(
      record.id,
      proposal.proposedAt,
      decision,
      source,
    );
    applied.push(apply);
    return apply.then(() => undefined);
  });
  await chooseFile(...COLUMNS, "daytime");
  await expect
    .element(
      page.getByRole("button", { name: CHOOSE_OTHER_TERMS_INPUT_FILE_LABEL }),
    )
    .toBeVisible();
  await expect
    .element(page.getByText(TERMS_INPUT_FILE_TEXT))
    .not.toBeInTheDocument();
  await userEvent.selectOptions(
    page.getByRole("combobox", { name: "Phone number", exact: true }),
    "column:daytime",
  );
  await expectLead(true);
  await userEvent.click(acceptButton());
  await expect.poll(() => applied.length).toBe(1);
  await applied[0];

  const stored = (await getManagedExchange(kept.record.id))!.exchangeFile;
  expect(stored.metadata).toEqual([
    ...kept.record.exchangeFile.metadata!,
    {
      name: "daytime",
      type: "phone_number",
      role: "linkage",
      isPayload: false,
    },
  ]);
  expect(
    await pairsFound(
      stored,
      {
        first_name: "Ada",
        last_name: "Lovelace",
        dob: "12/10/1965",
        ssn: "123456781",
        daytime: "(202) 555-0143",
      },
      ADDING_PHONE,
      {
        first_name: "Grace",
        last_name: "Hopper",
        dob: "12/09/1966",
        ssn: "123456782",
        phone: "202-555-0143",
      },
    ),
  ).toBe(1);
  expect(
    (await getManagedLocalState(kept.record.id))?.termsProposal,
  ).toBeUndefined();
});

test("kept terms that stop giving the partner the result name the columns it no longer receives", async () => {
  await renderKept(
    {
      ...inviterTerms,
      output: { expectsOutput: false, shareWithPartner: true },
    },
    undefined,
    [
      ...inferMetadata(COLUMNS, []),
      { name: "visits", type: "other", role: "payload", isPayload: true },
    ],
  );
  await expect
    .element(
      page.getByText(
        "With these terms, your partner no longer receives these columns " +
          'from you: "visits".',
      ),
    )
    .toBeVisible();
  await expectLead(true);
});

test("kept terms no run accepts name the rule they break and are not offered", async () => {
  const [first, ...rest] = inviterTerms.linkageKeys;
  await renderKept({
    ...inviterTerms,
    linkageKeys: [
      {
        ...first,
        elements: [
          { ...first.elements[0], transform: [{ function: "pad_left" }] },
          ...first.elements.slice(1),
        ],
      },
      ...rest,
    ],
  });
  await expect
    .element(page.getByText(/The rule the terms break/))
    .toBeVisible();
  await expectLead(false);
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

    await expect.element(page.getByText("county")).toBeVisible();
    await expectLead(true);
    const line = page.getByText(
      "several of your partner's records can match one of yours",
    );
    if (deduplicate) await expect.element(line).toBeVisible();
    else await expect.element(line).not.toBeInTheDocument();
  },
);

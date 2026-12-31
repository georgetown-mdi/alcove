/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, expect, onTestFinished, test } from "vitest";

import { createMessagePipe } from "@alcove/connection/messageConnection";
import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import { matchedFieldColumns } from "@alcove/standardization/standardization";
import { runExchange } from "@alcove/exchange/exchange";

import { page, userEvent } from "vitest/browser";

import { createElement, useState } from "react";

// @ts-ignore this is really there
import PSI from "@openmined/psi.js/psi_wasm_web";

import "@mantine/core/styles.css";

import {
  ADD_MATCH_ACTION_LABEL,
  ADD_MATCH_LABEL,
  CHANGE_MATCHING_LABEL,
  CHANGE_MATCHING_TITLE,
  CLOSE_MATCHING_LABEL,
  DISCARD_MATCHING_LABEL,
  MATCHING_KEYS_LABEL,
  MATCHING_NEXT_TEXT,
  MATCHING_SAVED_TEXT,
  MATCHING_UNDOES_LABEL,
  SAVE_MATCHING_LABEL,
  WHAT_YOU_CHANGED_LABEL,
  matchingNotSavedText,
} from "@recurring/managedMatchingModel";
import {
  CHECK_COLUMNS_HEADING,
  OWN_FIELD_LIST_WORDS,
  TERMS_COLUMNS_BY_NAME_TEXT,
} from "@recurring/managedTermsFieldListModel";
import {
  DOWNLOAD_TERMS_UPDATE_FILE_LABEL,
  NO_DECLARED_COLUMNS_TEXT,
  READ_TERMS_UPDATE_LABEL,
  TERMS_UPDATE_APPLIED_TEXT,
  TERMS_UPDATE_INPUT_LABEL,
} from "@recurring/managedTermsUpdateModel";
import {
  ManagedExchangeTermsNotShownError,
  clearManagedExchanges,
  createManagedExchange,
  getManagedExchange,
  persistManagedExchangeTermsChange,
  recordManagedExchangeLastRun,
} from "@psi/managed/managedExchangeStore";
import { ACCEPT_TERMS_CHANGE_LABEL } from "@recurring/managedTermsChangeModel";
import { CHOOSE_TERMS_INPUT_FILE_LABEL } from "@recurring/managedTermsReviewModel";
import { MAKE_TERMS_UPDATE_LABEL } from "@psi/termsUpdateLabels";
import { MANAGED_INPUT_FILE_NAME } from "@psi/managed/managedInputHandle";
import { ManagedTermsDecisionRefusedError } from "@psi/managed/managedTermsDecision";
import { ManagedTermsUpdate } from "@recurring/ManagedTermsUpdate";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { prepareManagedRerunExchange } from "@psi/managed/managedPreparedExchange";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";

import { KEYBOARD_JOURNEY_TIMEOUT_MS, activate, tabTo } from "./keyboardOnly";
import { createAppMount, flushPendingUpdates } from "./renderApp";
import { captureDownloads } from "./captureDownloads";
import { expectConsole } from "./expectedConsole";
import { expectNoAxeViolations } from "./axeScan";

import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { Metadata } from "@alcove/linkage-terms/metadata";

const LINKAGE_COLUMNS = ["first_name", "last_name", "dob", "ssn"];
const METADATA: Metadata = [
  ...inferMetadata(LINKAGE_COLUMNS, []),
  { name: "notes", type: "other", role: "payload", isPayload: true },
];
const TERMS = getDefaultLinkageTerms(
  "Agency A",
  inferMetadata(LINKAGE_COLUMNS, []),
);
const SECRET = "A".repeat(43);

const app = createAppMount();

beforeEach(clearManagedExchanges);
afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  await clearManagedExchanges();
});

const inputWith = (...columns: Array<string>) =>
  `${[...LINKAGE_COLUMNS, "notes", ...columns].join(",")}\n`;

/** The exchange `side` holds, on a schedule and with one run behind it, its
 * input file `input` in a folder, or, without one, with no folder. */
async function storedExchange(
  side: "inviter" | "acceptor",
  input: string | undefined,
  {
    linkageTerms = { ...TERMS, payload: { send: [{ name: "notes" }] } },
    ...own
  }: Partial<Pick<ExchangeSpec, "linkageTerms" | "metadata">> = {
    metadata: METADATA,
  },
) {
  const root = await navigator.storage.getDirectory();
  const name = `matching-change-${side}`;
  await root.removeEntry(name, { recursive: true }).catch(() => undefined);
  const folder = await root.getDirectoryHandle(name, { create: true });
  onTestFinished(() =>
    root.removeEntry(name, { recursive: true }).catch(() => undefined),
  );
  if (input !== undefined) await writeInput(folder, input);
  const { id } = await createManagedExchange({
    label: `Riverbend quarterly, ${side}`,
    exchangeFile: composeManagedExchangeFile({
      connection: {
        channel: "webrtc",
        host: "signaling.example.org",
        port: 3000,
        path: "/api/",
      },
      linkageTerms:
        side === "inviter"
          ? linkageTerms
          : deriveAcceptedLinkageTerms(linkageTerms, "Agency B"),
      ...own,
    }),
    side,
    sharedSecret: SECRET,
    schedule: {
      intervalDays: 7,
      anchor: "2027-01-04T14:00:00.000Z",
      windowSeconds: 3600,
      nextWindow: "2027-01-04T14:00:00.000Z",
      consecutiveMisses: 0,
    },
    ...(input !== undefined && { workingDirectoryHandle: folder }),
  });
  const at = Date.now();
  await recordManagedExchangeLastRun(
    id,
    { at: new Date(at).toISOString(), outcome: "succeeded" },
    at,
  );
  return { id, folder };
}

async function writeInput(
  folder: FileSystemDirectoryHandle,
  input: string,
): Promise<void> {
  const file = await folder.getFileHandle(MANAGED_INPUT_FILE_NAME, {
    create: true,
  });
  const writable = await file.createWritable();
  await writable.write(input);
  await writable.close();
}

const stored = async (id: string): Promise<ManagedExchangeRecord> =>
  (await getManagedExchange(id))!;

/** The terms section of the exchange's page, which reads the stored exchange
 * again when it is told to. */
function TermsPage({ opened }: { opened: ManagedExchangeRecord }) {
  const [record, setRecord] = useState(opened);
  return createElement(
    "main",
    null,
    createElement("h1", null, record.label),
    createElement(ManagedTermsUpdate, {
      record: runnableManagedExchangeOrRefuse(record),
      onChanged: () => void stored(record.id).then(setRecord),
    }),
  );
}

async function openPage(id: string): Promise<void> {
  app.render(createElement(TermsPage, { key: id, opened: await stored(id) }));
}

const button = (name: string) =>
  page.getByRole("button", { name, exact: true });
const line = (name: string) =>
  page.getByRole("combobox", { name, exact: true });
/** The rows under the change's own heading. */
const changed = () => page.getByRole("definition");

async function openChange(id: string): Promise<void> {
  await openPage(id);
  await userEvent.click(button(CHANGE_MATCHING_LABEL));
  await expect.element(page.getByText(OWN_FIELD_LIST_WORDS.lead)).toBeVisible();
}

async function addPhoneNumber(): Promise<void> {
  await userEvent.selectOptions(line(ADD_MATCH_LABEL), "Phone number");
  await userEvent.click(button(ADD_MATCH_ACTION_LABEL));
}

const openKeys = () =>
  userEvent.click(page.getByRole("button", { name: MATCHING_KEYS_LABEL }));

/** The focus is on the section's title. */
async function expectFocusOnTitle(): Promise<void> {
  await expect
    .element(page.getByRole("heading", { name: CHANGE_MATCHING_TITLE }))
    .toHaveFocus();
}

/** How many records a run between the two documents matches, over one record a
 * side: the first name, date of birth, and phone number agree, the last name and
 * Social Security number do not. */
async function matchesBetween(
  changer: ExchangeSpec,
  partner: ExchangeSpec,
): Promise<number> {
  const psiLibrary = await PSI();
  const agreeing = { first_name: "Ada", dob: "1966-12-09", notes: "x" };
  const [changerEnd, partnerEnd] = createMessagePipe();
  const [ofChanger, ofPartner] = await Promise.all([
    runExchange(
      changerEnd,
      "initiator",
      prepareManagedRerunExchange(
        changer,
        [
          {
            ...agreeing,
            last_name: "Lovelace",
            ssn: "123456782",
            phone: "(202) 555-0143",
          },
        ],
        [...LINKAGE_COLUMNS, "notes", "phone"],
      ),
      { psiLibrary },
    ),
    runExchange(
      partnerEnd,
      "responder",
      prepareManagedRerunExchange(
        partner,
        [
          {
            ...agreeing,
            last_name: "Byron",
            ssn: "505448871",
            daytime: "202-555-0143",
          },
        ],
        [...LINKAGE_COLUMNS, "notes", "daytime"],
      ),
      { psiLibrary },
    ),
  ]);
  const matched = ofChanger.associationTable?.[0].length ?? 0;
  expect(ofPartner.associationTable?.[0]).toHaveLength(matched);
  return matched;
}

test("a phone number is added, saved, sent as a terms update, and taken by the partner's page, and the next run matches on it", async () => {
  const changer = await storedExchange("inviter", inputWith("phone"));
  const partner = await storedExchange("acceptor", inputWith("daytime"));
  const before = await stored(changer.id);
  const partnerBefore = (await stored(partner.id)).exchangeFile;

  await openChange(changer.id);
  await expect.element(button(SAVE_MATCHING_LABEL)).toBeDisabled();
  await addPhoneNumber();
  await expect
    .element(
      page
        .getByRole("group", { name: CHECK_COLUMNS_HEADING })
        .getByRole("combobox", { name: "Phone number" }),
    )
    .toHaveDisplayValue(/phone/);
  await expect
    .element(changed().getByText("Matching now uses phone number."))
    .toBeVisible();
  await expect.element(page.getByText(MATCHING_NEXT_TEXT.terms)).toBeVisible();
  await expectNoAxeViolations(app.container);
  expect(await stored(changer.id)).toEqual(before);
  await userEvent.click(button(SAVE_MATCHING_LABEL));
  await expect.element(page.getByText(MATCHING_SAVED_TEXT.terms)).toBeVisible();

  const { exchangeFile: after, ...kept } = await stored(changer.id);
  const { exchangeFile: stated, ...keptBefore } = before;
  expect(kept).toEqual(keptBefore);
  expect(await kept.workingDirectoryHandle?.isSameEntry(changer.folder)).toBe(
    true,
  );
  expect(after.metadata).toEqual([
    ...(stated.metadata ?? []),
    { name: "phone", type: "phone_number", role: "linkage", isPayload: false },
  ]);
  expect(after.linkageTerms.payload).toEqual(stated.linkageTerms.payload);

  await userEvent.click(button(MAKE_TERMS_UPDATE_LABEL));
  const downloads = captureDownloads();
  onTestFinished(downloads.restore);
  await userEvent.click(button(DOWNLOAD_TERMS_UPDATE_FILE_LABEL));
  await expect.poll(() => downloads.captured.length).toBe(1);
  await downloads.settled();

  await openPage(partner.id);
  await userEvent.fill(
    page.getByLabelText(TERMS_UPDATE_INPUT_LABEL),
    downloads.captured[0].text.trim(),
  );
  await userEvent.click(button(READ_TERMS_UPDATE_LABEL));
  await userEvent.selectOptions(line("Phone number"), "\u2068daytime\u2069");
  await userEvent.click(button(ACCEPT_TERMS_CHANGE_LABEL));
  await expect
    .element(page.getByText(TERMS_UPDATE_APPLIED_TEXT))
    .toBeInTheDocument();

  const partnerAfter = (await stored(partner.id)).exchangeFile;
  expect(await matchesBetween(stated, partnerBefore)).toBe(0);
  expect(await matchesBetween(after, partnerAfter)).toBe(1);
});

test("a column alone is changed and saved, and the page says the partner has nothing to accept", async () => {
  const { id } = await storedExchange("inviter", inputWith("maiden"));
  const before = (await stored(id)).exchangeFile;
  await openChange(id);
  await userEvent.selectOptions(line("Last name"), "\u2068maiden\u2069");
  await expect
    .element(
      changed().getByText(
        'Last name is read from "maiden" instead of "last_name".',
      ),
    )
    .toBeVisible();
  await expect
    .element(page.getByText(MATCHING_NEXT_TEXT["own-side"]))
    .toBeVisible();
  await userEvent.click(button(SAVE_MATCHING_LABEL));
  await expect
    .element(page.getByText(MATCHING_SAVED_TEXT["own-side"]))
    .toBeVisible();
  const after = (await stored(id)).exchangeFile;
  expect(after.linkageTerms).toEqual(before.linkageTerms);
  expect(
    matchedFieldColumns(
      after.metadata!,
      after.linkageTerms,
      after.standardization,
    ).get("last_name"),
  ).toBe("maiden");
});

test(
  "from the keyboard alone, a phone number is added and saved, and the focus goes to the title as the section opens and closes",
  async () => {
    const { id } = await storedExchange("inviter", inputWith("phone"));
    await openPage(id);
    // The file's new column joins the boxes above once the file is read.
    await expect
      .element(page.getByRole("checkbox", { name: "phone" }))
      .toBeVisible();
    await activate(button(CHANGE_MATCHING_LABEL).element());
    await expect.element(line(ADD_MATCH_LABEL)).toBeVisible();
    await expectFocusOnTitle();

    await tabTo(line(ADD_MATCH_LABEL).element());
    await userEvent.keyboard("p");
    await expect.element(line(ADD_MATCH_LABEL)).toHaveValue("phone_number");
    await activate(button(ADD_MATCH_ACTION_LABEL).element());
    await expect.element(button(ADD_MATCH_ACTION_LABEL)).toHaveFocus();
    await expect
      .element(page.getByText(/^Added Phone number, with \d+ linkage keys/))
      .toBeInTheDocument();
    await activate(button(SAVE_MATCHING_LABEL).element());
    await expect
      .element(page.getByText(MATCHING_SAVED_TEXT.terms))
      .toBeVisible();
    await expectFocusOnTitle();
    expect(
      (await stored(id)).exchangeFile.linkageTerms.linkageFields.map(
        ({ type }) => type,
      ),
    ).toContain("phone_number");
  },
  KEYBOARD_JOURNEY_TIMEOUT_MS,
);

test("the focus goes to the title when the section closes unedited and when its edits are discarded", async () => {
  const { id } = await storedExchange("inviter", inputWith("phone"));
  const before = await stored(id);
  await openChange(id);
  await expectFocusOnTitle();
  await userEvent.click(button(CLOSE_MATCHING_LABEL));
  await expect.element(button(CHANGE_MATCHING_LABEL)).toBeVisible();
  await expectFocusOnTitle();

  await userEvent.click(button(CHANGE_MATCHING_LABEL));
  await addPhoneNumber();
  await userEvent.click(button(DISCARD_MATCHING_LABEL));
  await expect.element(button(CHANGE_MATCHING_LABEL)).toBeVisible();
  await expectFocusOnTitle();
  expect(await stored(id)).toEqual(before);
});

test("turning off the last key that uses a thing takes its line away, and turning it on gives the line back as it was", async () => {
  const { id } = await storedExchange("inviter", inputWith("phone", "cell"));
  await openChange(id);
  await addPhoneNumber();
  await userEvent.selectOptions(line("Phone number"), "\u2068cell\u2069");
  await openKeys();
  const phoneKeys = page.getByRole("checkbox", { name: /^Key .*PHONE/ });
  await expect.element(phoneKeys.first()).toBeVisible();
  const count = phoneKeys.elements().length;
  for (let at = 0; at < count; at++) await userEvent.click(phoneKeys.nth(at));
  await expect.element(line("Phone number")).not.toBeInTheDocument();
  await expect.element(button(CLOSE_MATCHING_LABEL)).toBeVisible();
  await userEvent.click(phoneKeys.first());
  await expect.element(line("Phone number")).toHaveDisplayValue(/cell/);
});

test("a save over an exchange changed since it was shown writes nothing, keeps the edits, and says what saving would undo", async () => {
  expectConsole("error", /ManagedExchangeTermsNotShownError/);
  const { id } = await storedExchange("inviter", inputWith("phone"));
  await openChange(id);
  await addPhoneNumber();

  const { exchangeFile } = await stored(id);
  const { linkageKeys, linkageFields, linkageStrategy, deduplicate } =
    exchangeFile.linkageTerms;
  const dropped = linkageKeys.at(-1)!;
  await persistManagedExchangeTermsChange(id, {
    scope: "own",
    before: exchangeFile,
    matching: {
      linkageFields,
      linkageKeys: linkageKeys.slice(0, -1),
      linkageStrategy,
      deduplicate,
    },
  });
  const elsewhere = await stored(id);
  await userEvent.click(button(SAVE_MATCHING_LABEL));

  await expect
    .element(
      page.getByText(
        matchingNotSavedText(new ManagedExchangeTermsNotShownError(id)),
      ),
    )
    .toBeVisible();
  expect(await stored(id)).toEqual(elsewhere);
  await expect.element(page.getByText(MATCHING_UNDOES_LABEL)).toBeVisible();
  await expect
    .element(
      page.getByRole("listitem").filter({ hasText: dropped.name }).last(),
    )
    .toBeVisible();
  await expect.element(line("Phone number")).toBeVisible();

  await userEvent.click(button(SAVE_MATCHING_LABEL));
  await expect.element(page.getByText(MATCHING_SAVED_TEXT.terms)).toBeVisible();
});

test("a save over an input file changed since it was read writes nothing and keeps the edits", async () => {
  expectConsole("error", /the terms change was not applied: input-changed/);
  const { id, folder } = await storedExchange("inviter", inputWith("phone"));
  const before = await stored(id);
  await openChange(id);
  await addPhoneNumber();
  await writeInput(folder, inputWith("region", "phone"));
  await userEvent.click(button(SAVE_MATCHING_LABEL));

  await expect
    .element(
      page.getByText(
        matchingNotSavedText(
          new ManagedTermsDecisionRefusedError("input-changed"),
        ),
      ),
    )
    .toBeVisible();
  expect(await stored(id)).toEqual(before);
  await expect.element(line("Phone number")).toHaveDisplayValue(/phone/);
  await expect.element(button(SAVE_MATCHING_LABEL)).toBeEnabled();
});

test("without a folder, the page asks for the file, and one with none of the exchange's columns is told apart", async () => {
  const { id } = await storedExchange("inviter", undefined);
  await openPage(id);
  await userEvent.click(button(CHANGE_MATCHING_LABEL));
  await expect
    .element(button(CHOOSE_TERMS_INPUT_FILE_LABEL))
    .toBeInTheDocument();
  await expect.element(button(SAVE_MATCHING_LABEL)).not.toBeInTheDocument();
  const choose = (name: string, text: string) =>
    userEvent.upload(
      [
        ...document.querySelectorAll<HTMLInputElement>(
          'input[type="file"][accept="text/csv,.csv"]',
        ),
      ].at(-1)!,
      new File([text], name, { type: "text/csv" }),
    );
  await choose("other.csv", "region,county\n");
  await expect.element(page.getByText(NO_DECLARED_COLUMNS_TEXT)).toBeVisible();
  await choose("input.csv", inputWith("phone"));
  await expect.element(line("Last name")).toBeVisible();
});

test("an exchange that stores no columns shows its lines without a choice, and its keys can be changed", async () => {
  const { id } = await storedExchange("inviter", inputWith(), {
    linkageTerms: TERMS,
  });
  await openPage(id);
  await userEvent.click(button(CHANGE_MATCHING_LABEL));
  await expect
    .element(page.getByText(TERMS_COLUMNS_BY_NAME_TEXT))
    .toBeVisible();
  await expect.element(line("Last name")).not.toBeInTheDocument();
  await openKeys();
  await userEvent.click(page.getByRole("checkbox", { name: /^Key 1 / }));
  await userEvent.click(button(SAVE_MATCHING_LABEL));
  await expect.element(page.getByText(MATCHING_SAVED_TEXT.terms)).toBeVisible();
  const { linkageTerms, metadata, standardization } = (await stored(id))
    .exchangeFile;
  expect(linkageTerms.linkageKeys).toEqual(TERMS.linkageKeys.slice(1));
  expect([metadata, standardization]).toEqual([undefined, undefined]);
});

test("a key is written in expert authoring, and one left without a name cannot be saved", async () => {
  const { id } = await storedExchange("inviter", inputWith());
  await openChange(id);
  await openKeys();
  await userEvent.click(page.getByRole("switch", { name: "Expert authoring" }));
  await userEvent.click(button("Add a key"));
  await expect.element(button(SAVE_MATCHING_LABEL)).toBeEnabled();
  const name = page.getByRole("textbox", { name: "Key name" });
  await userEvent.clear(name);
  await expect
    .element(page.getByText(/^A linkage key is not complete\./))
    .toBeVisible();
  await expect.element(button(SAVE_MATCHING_LABEL)).toBeDisabled();
  await userEvent.fill(name, "last name alone");
  await userEvent.click(button(SAVE_MATCHING_LABEL));
  await expect.element(page.getByText(MATCHING_SAVED_TEXT.terms)).toBeVisible();
  expect(
    (await stored(id)).exchangeFile.linkageTerms.linkageKeys.at(-1)?.name,
  ).toBe("last name alone");
});

test("several records to one are offered only where this party receives a result", async () => {
  const several = page.getByRole("checkbox", {
    name: "Allow several of your records to match one partner record",
  });
  const receiving = await storedExchange("inviter", inputWith());
  await openChange(receiving.id);
  await userEvent.click(several);
  await expect
    .element(page.getByText(MATCHING_NEXT_TEXT.duplicates))
    .toBeVisible();
  await expect
    .element(page.getByRole("heading", { name: WHAT_YOU_CHANGED_LABEL }))
    .toBeVisible();
  const not = await storedExchange("inviter", inputWith(), {
    linkageTerms: {
      ...TERMS,
      output: { expectsOutput: false, shareWithPartner: true },
    },
    metadata: METADATA.filter(({ role }) => role === "linkage"),
  });
  await openChange(not.id);
  await expect
    .element(page.getByRole("heading", { name: "Matching settings" }))
    .toBeVisible();
  await expect.element(several).not.toBeInTheDocument();
});

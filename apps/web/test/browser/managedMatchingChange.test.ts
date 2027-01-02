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
  SAVE_MATCHING_LABEL,
  WHAT_YOU_CHANGED_LABEL,
  matchingNewerText,
  matchingNotSavedText,
} from "@recurring/managedMatchingModel";
import {
  CHECK_COLUMNS_HEADING,
  OWN_FIELD_LIST_WORDS,
  STOP_MATCHING_LABEL,
  TERMS_COLUMNS_BY_NAME_TEXT,
} from "@recurring/managedTermsFieldListModel";
import {
  DOWNLOAD_TERMS_UPDATE_FILE_LABEL,
  NO_DECLARED_COLUMNS_IN_FOLDER_TEXT,
  NO_DECLARED_COLUMNS_TEXT,
  READ_TERMS_UPDATE_LABEL,
  SAVE_SENT_COLUMNS_LABEL,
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
import { DATA_FILE_ACCEPT } from "@components/csvIntake";
import { MAKE_TERMS_UPDATE_LABEL } from "@psi/termsUpdateLabels";
import { MANAGED_INPUT_FILE_NAME } from "@psi/managed/managedInputHandle";
import { ManagedTermsDecisionRefusedError } from "@psi/managed/managedTermsDecision";
import { ManagedTermsUpdate } from "@recurring/ManagedTermsUpdate";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { functionDisplay } from "@psi/standardizationAuthoring";
import { prepareManagedRerunExchange } from "@psi/managed/managedPreparedExchange";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";
import { saveManagedSentColumns } from "@psi/managed/managedTermsUpdate";

import { KEYBOARD_JOURNEY_TIMEOUT_MS, activate, tabTo } from "./keyboardOnly";
import { createAppMount, flushPendingUpdates } from "./renderApp";
import { captureDownloads } from "./captureDownloads";
import { expectConsole } from "./expectedConsole";
import { expectNoAxeViolations } from "./axeScan";
import { inOpenSection } from "./savedExchangeSections";

import type {
  LinkageTerms,
  TransformStep,
} from "@alcove/linkage-terms/linkageTermsSchema";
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

/** Has the page read the stored exchange again. */
let readAgain: () => void;

/** The terms section of the exchange's page, which reads the stored exchange
 * again when it is told to. `folder` stands in for the stored one. */
function TermsPage({
  opened,
  folder,
}: {
  opened: ManagedExchangeRecord;
  folder?: FileSystemDirectoryHandle;
}) {
  const [record, setRecord] = useState(opened);
  readAgain = () => void stored(record.id).then(setRecord);
  return createElement(
    "main",
    null,
    createElement("h1", null, record.label),
    inOpenSection(
      "Change terms",
      createElement(ManagedTermsUpdate, {
        record: {
          ...runnableManagedExchangeOrRefuse(record),
          ...(folder !== undefined && { workingDirectoryHandle: folder }),
        },
        onChanged: readAgain,
      }),
    ),
  );
}

async function openPage(
  id: string,
  folder?: FileSystemDirectoryHandle,
): Promise<void> {
  app.render(
    createElement(TermsPage, { key: id, opened: await stored(id), folder }),
  );
}

const button = (name: string) =>
  page.getByRole("button", { name, exact: true });
const line = (name: string) =>
  page.getByRole("combobox", { name, exact: true });
/** The rows under the change's own heading. */
const changed = () => page.getByRole("definition");

/** The button that stops matching on the line `name`. */
const stop = (name: string) => button(`${STOP_MATCHING_LABEL} (${name})`);

async function openChange(
  id: string,
  folder?: FileSystemDirectoryHandle,
): Promise<void> {
  await openPage(id, folder);
  await userEvent.click(button(CHANGE_MATCHING_LABEL));
  await expect.element(page.getByText(OWN_FIELD_LIST_WORDS.lead)).toBeVisible();
}

const PHONE_COLUMN = {
  name: "phone",
  type: "phone_number",
  role: "linkage",
  isPayload: false,
} as const;

/** Terms with keys that match on a phone number, some of them only where a date
 * of birth is missing. */
const WITH_PHONE: LinkageTerms = {
  ...getDefaultLinkageTerms(
    "Agency A",
    inferMetadata(["first_name", "last_name", "dob", "phone"], []),
  ),
  payload: { send: [{ name: "notes" }] },
};

const NO_PHONE_KEY_TEXT =
  "No linkage key uses Phone number, so you no longer match on it.";

const managedKeys = ({ exchangeFile }: ManagedExchangeRecord) =>
  exchangeFile.linkageTerms.linkageKeys;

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
  expect(stop("Phone number").query()).toBeNull();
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
      .toBeVisible();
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
  await expect.element(page.getByText(NO_PHONE_KEY_TEXT)).toBeVisible();
  await expect.element(button(CLOSE_MATCHING_LABEL)).toBeVisible();
  await userEvent.click(phoneKeys.first());
  await expect.element(line("Phone number")).toHaveDisplayValue(/cell/);
  await expect
    .element(page.getByText(NO_PHONE_KEY_TEXT))
    .not.toBeInTheDocument();
});

test("matching on a thing is stopped with one button from the keyboard, which says so, goes to the title, and saves", async () => {
  const { id } = await storedExchange("inviter", inputWith(), {
    linkageTerms: WITH_PHONE,
    metadata: [...METADATA, PHONE_COLUMN],
  });
  await openChange(id);
  const keysBefore = managedKeys(await stored(id));
  await activate(stop("Phone number").element());

  await expect.element(line("Phone number")).not.toBeInTheDocument();
  await expect.element(page.getByText(NO_PHONE_KEY_TEXT)).toBeVisible();
  await expectFocusOnTitle();
  await expect
    .element(changed().getByText("Matching no longer uses phone number."))
    .toBeVisible();
  await expectNoAxeViolations(app.container);
  await activate(button(SAVE_MATCHING_LABEL).element());
  await expect.element(page.getByText(MATCHING_SAVED_TEXT.terms)).toBeVisible();
  const after = await stored(id);
  expect(managedKeys(after)).toEqual(
    keysBefore.filter(({ elements }) =>
      elements.every(({ field }) => field !== "phone_number"),
    ),
  );
  expect(after.exchangeFile.metadata).toContainEqual(PHONE_COLUMN);
  // No key reads the column any more, so it can be sent.
  const sent = page.getByRole("checkbox", { name: "phone" });
  await expect.element(sent).toBeEnabled();
  await expect.element(sent).not.toBeChecked();
});

test("what only a key's condition reads says so and has no stop button, and a last thing stopped asks for a key", async () => {
  const { id } = await storedExchange("inviter", inputWith("phone"), {
    linkageTerms: WITH_PHONE,
    metadata: [...METADATA, PHONE_COLUMN],
  });
  await openChange(id);
  const note = page
    .getByRole("group", { name: OWN_FIELD_LIST_WORDS.others })
    .getByText(OWN_FIELD_LIST_WORDS.conditionOnly!);
  await expect.element(note).not.toBeInTheDocument();
  await userEvent.click(stop("Date of birth"));
  await expect.element(note).toBeVisible();
  await expect.element(line("Date of birth")).toBeVisible();
  await expect.element(stop("Date of birth")).not.toBeInTheDocument();
  await expect
    .element(page.getByText(/^You no longer match on Date of birth\./))
    .toBeVisible();
  await userEvent.click(stop("Phone number"));
  await expect
    .element(page.getByText(/^Turn on at least one linkage key/))
    .toBeVisible();
  await expect.element(button(SAVE_MATCHING_LABEL)).toBeDisabled();
});

test("without a column to match on for the most precise rules, the choice says what to add", async () => {
  const names = METADATA.filter(({ name }) => name !== "ssn");
  const { id } = await storedExchange("inviter", inputWith(), {
    linkageTerms: {
      ...getDefaultLinkageTerms("Agency A", names),
      payload: { send: [{ name: "notes" }] },
    },
    metadata: names,
  });
  await openChange(id);
  await openKeys();
  await expect
    .element(page.getByRole("radio").first())
    .toHaveAccessibleDescription(
      'Add Social Security number under "Add something to match on" first.',
    );
});

test("a save under way takes no change and keeps the focus on its button", async () => {
  const { id, folder } = await storedExchange("inviter", inputWith("phone"));
  let held = Promise.resolve();
  let release = () => {};
  const handle = {
    name: folder.name,
    getFileHandle: async (name: string) => {
      await held;
      return folder.getFileHandle(name);
    },
  } as unknown as FileSystemDirectoryHandle;
  await openChange(id, handle);
  await addPhoneNumber();
  await expect.element(button(SAVE_MATCHING_LABEL)).toBeEnabled();
  const column = line("Phone number").element() as HTMLElement;
  held = new Promise((resolve) => {
    release = resolve;
  });
  await activate(button(SAVE_MATCHING_LABEL).element());
  await expect.poll(() => column.closest("[inert]")).not.toBeNull();
  const saving = document.activeElement;
  expect(saving?.textContent).toContain(SAVE_MATCHING_LABEL);
  column.focus();
  expect(document.activeElement).toBe(saving);
  release();
  await expect.element(page.getByText(MATCHING_SAVED_TEXT.terms)).toBeVisible();
});

/** Change the stored terms as another page would: its last key goes. */
async function dropLastKeyElsewhere(id: string): Promise<void> {
  const { exchangeFile } = await stored(id);
  const { linkageKeys, linkageFields, linkageStrategy, deduplicate } =
    exchangeFile.linkageTerms;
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
}

test("terms changed under the open section open it again, and only edits it had are said to be cleared", async () => {
  const { id } = await storedExchange("inviter", inputWith("phone"));
  await openChange(id);
  await dropLastKeyElsewhere(id);
  readAgain();
  await expect.element(page.getByText(matchingNewerText(false))).toBeVisible();

  await addPhoneNumber();
  await expect
    .element(page.getByText(matchingNewerText(false)))
    .not.toBeInTheDocument();
  await dropLastKeyElsewhere(id);
  readAgain();
  await expect.element(page.getByText(matchingNewerText(true))).toBeVisible();
  await expect.element(line("Phone number")).not.toBeInTheDocument();
  await expect.element(button(CLOSE_MATCHING_LABEL)).toBeVisible();

  const elsewhere = managedKeys(await stored(id));
  await openKeys();
  const on = page.getByRole("checkbox", { name: /^Key /, checked: true });
  await expect.poll(() => on.elements().length).toBe(elsewhere.length);
});

test("a save over terms changed since they were shown writes nothing and opens the section on them", async () => {
  expectConsole("error", /ManagedExchangeTermsNotShownError/);
  const { id } = await storedExchange("inviter", inputWith("phone"));
  await openChange(id);
  await addPhoneNumber();
  await dropLastKeyElsewhere(id);
  const elsewhere = await stored(id);
  await userEvent.click(button(SAVE_MATCHING_LABEL));

  await expect.element(page.getByText(matchingNewerText(true))).toBeVisible();
  await expect.element(line("Phone number")).not.toBeInTheDocument();
  await expect.element(button(SAVE_MATCHING_LABEL)).toBeDisabled();
  expect(await stored(id)).toEqual(elsewhere);
  await expect
    .element(page.getByText(/your changes are still here/))
    .not.toBeInTheDocument();
});

test("a save over an exchange whose terms did not change keeps the edits, which then save", async () => {
  expectConsole("error", /ManagedExchangeTermsNotShownError/);
  const { id } = await storedExchange("inviter", inputWith("phone"));
  await openChange(id);
  await addPhoneNumber();
  await saveManagedSentColumns(id, new Map([["notes", false]]), []);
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
  await expect.element(line("Phone number")).toHaveDisplayValue(/phone/);
  await userEvent.click(button(SAVE_MATCHING_LABEL));
  await expect.element(page.getByText(MATCHING_SAVED_TEXT.terms)).toBeVisible();
  const { linkageTerms } = (await stored(id)).exchangeFile;
  expect(linkageTerms.payload?.send).toEqual([]);
});

test("the columns sent are saved beside an open edit, which stays and says nothing", async () => {
  const { id } = await storedExchange("inviter", inputWith("phone", "cell"));
  await openChange(id);
  await addPhoneNumber();
  await userEvent.selectOptions(line("Phone number"), "\u2068cell\u2069");
  await userEvent.click(page.getByRole("checkbox", { name: "notes" }));
  await userEvent.click(button(SAVE_SENT_COLUMNS_LABEL));
  await expect.element(button(SAVE_SENT_COLUMNS_LABEL)).toBeDisabled();

  await expect.element(line("Phone number")).toHaveDisplayValue(/cell/);
  for (const cleared of [true, false])
    expect(page.getByText(matchingNewerText(cleared)).query()).toBeNull();
  await userEvent.click(button(SAVE_MATCHING_LABEL));
  await expect.element(page.getByText(MATCHING_SAVED_TEXT.terms)).toBeVisible();
});

test("a folder's file with none of the exchange's columns is named, with what to do", async () => {
  const { id } = await storedExchange("inviter", "region,county\n");
  await openPage(id);
  await userEvent.click(button(CHANGE_MATCHING_LABEL));
  await expect
    .element(page.getByText(NO_DECLARED_COLUMNS_IN_FOLDER_TEXT).last())
    .toBeVisible();
  await expect
    .poll(
      () =>
        page.getByText(NO_DECLARED_COLUMNS_IN_FOLDER_TEXT).elements().length,
    )
    .toBe(2);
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
          `input[type="file"][accept="${DATA_FILE_ACCEPT}"]`,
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
  await expect.element(stop("Last name")).toBeVisible();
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

/** Open a closed step's line, which shows its settings' inputs. */
async function openStep(functionName: string): Promise<void> {
  const { label } = functionDisplay(functionName);
  await userEvent.click(
    page.getByRole("button", { name: new RegExp(`^${label}`) }),
  );
}

test("a step's switch turned on and off in expert authoring leaves nothing to save", async () => {
  const { id } = await storedExchange("inviter", inputWith(), {
    linkageTerms: {
      ...TERMS,
      payload: { send: [{ name: "notes" }] },
      linkageKeys: [
        {
          name: "last name parts",
          elements: [
            {
              field: "last_name",
              transform: [{ function: "split_on", params: { delimiter: "-" } }],
            },
            { field: "ssn" },
          ],
        },
        ...TERMS.linkageKeys,
      ],
    },
    metadata: METADATA,
  });
  await openChange(id);
  await openKeys();
  await userEvent.click(page.getByRole("switch", { name: "Expert authoring" }));
  await userEvent.click(button("last name parts"));
  await openStep("split_on");
  const original = page.getByRole("switch", {
    name: "Keep the original value too",
  });
  await userEvent.click(original);
  await expect.element(button(SAVE_MATCHING_LABEL)).toBeEnabled();
  await userEvent.click(original);
  await expect.element(original).not.toBeChecked();
  await expect.element(button(SAVE_MATCHING_LABEL)).toBeDisabled();
  await expect.element(button(CLOSE_MATCHING_LABEL)).toBeVisible();
});

/** Open the one element of a stored key whose transform is `step`, in expert
 * authoring, and the step itself. */
async function openTransform(step: TransformStep): Promise<void> {
  const { id } = await storedExchange("inviter", inputWith(), {
    linkageTerms: {
      ...TERMS,
      payload: { send: [{ name: "notes" }] },
      linkageKeys: [
        {
          name: "last name cleaned",
          elements: [
            { field: "last_name", transform: [step] },
            { field: "ssn" },
          ],
        },
        ...TERMS.linkageKeys,
      ],
    },
    metadata: METADATA,
  });
  await openChange(id);
  await openKeys();
  await userEvent.click(page.getByRole("switch", { name: "Expert authoring" }));
  await userEvent.click(button("last name cleaned"));
  await openStep(step.function);
}

test.each([
  ["Default value", { function: "coalesce" }],
  ["Value to drop", { function: "null_if" }],
  ["Fill character", { function: "pad_left", params: { length: 5 } }],
  ["Input format", { function: "parse_date" }],
  ["Output format", { function: "parse_date" }],
] as Array<[string, TransformStep]>)(
  "a step's %s typed and cleared in expert authoring leaves nothing to save",
  async (label, step) => {
    await openTransform(step);
    const box = page.getByRole("textbox", { name: label, exact: true });
    await userEvent.type(box, "x");
    await expect.element(button(DISCARD_MATCHING_LABEL)).toBeVisible();
    await userEvent.clear(box);
    await expect.element(button(CLOSE_MATCHING_LABEL)).toBeVisible();
    await expect.element(button(SAVE_MATCHING_LABEL)).toBeDisabled();
  },
);

test("the last entry of a step's list removed beside its single value leaves nothing to save", async () => {
  await openTransform({ function: "null_if", params: { value: "NONE" } });
  const list = page.getByRole("combobox", { name: "Values to drop" });
  await userEvent.type(list, "N/A{Enter}");
  await expect
    .element(page.getByTestId("null-if-both-values-alert"))
    .toBeVisible();
  await userEvent.type(list, "{Backspace}");
  await expect
    .element(page.getByTestId("null-if-both-values-alert"))
    .not.toBeInTheDocument();
  await expect.element(button(CLOSE_MATCHING_LABEL)).toBeVisible();
  await expect.element(button(SAVE_MATCHING_LABEL)).toBeDisabled();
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

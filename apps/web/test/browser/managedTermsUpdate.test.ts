/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  decodeTermsUpdate,
  encodeTermsUpdate,
  termsUpdateFor,
} from "@alcove/exchange-file/termsUpdate";
import { SPREADSHEET_OR_ZIP_FILE_MESSAGE } from "@alcove/csv/spreadsheetFile";
import { TERMS_UPDATE_FILE_NAME_PATTERN } from "@alcove/cli-contract";
import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { getDefaultStandardization } from "@alcove/standardization/builtInStandardization";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import { partnerTermsApplyCommands } from "@alcove/failure-causes/partnerCommands";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedRecordBuild";
import {
  clearManagedExchanges,
  createManagedExchange,
  getManagedExchange,
  putManagedExchange,
} from "@psi/managed/managedExchangeStore";
import { ARRIVAL_DELAY_MS } from "@components/useDeferredAnnouncement";
import { ManagedTermsUpdate } from "@recurring/ManagedTermsUpdate";
import { applyManagedExchangeSentColumns } from "@psi/managed/managedRecordTerms";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";

import {
  ACCEPT_TERMS_CHANGE_LABEL,
  DECLINE_TERMS_CHANGE_LABEL,
  termsLead,
} from "@recurring/managedTermsChangeModel";
import {
  APPLY_TERMS_UPDATE_LABEL,
  CHECK_FILE_FOR_NEW_COLUMNS_LABEL,
  DOWNLOAD_TERMS_UPDATE_FILE_LABEL,
  IDENTIFIER_COLUMN_NOTE,
  MATCHING_COLUMN_MARK,
  MATCHING_COLUMN_NOTE,
  NEW_COLUMNS_FILE_UNREADABLE_TEXT,
  NEW_COLUMN_NOTE,
  NO_DECLARED_COLUMNS_IN_FOLDER_TEXT,
  NO_DECLARED_COLUMNS_TEXT,
  NO_NEW_COLUMNS_TEXT,
  OPEN_TERMS_UPDATE_FILE_LABEL,
  READ_TERMS_UPDATE_LABEL,
  SAVE_SENT_COLUMNS_LABEL,
  SEND_TERMS_UPDATE_TEXT,
  SENT_COLUMNS_CHECK_TEXT,
  SENT_COLUMNS_FAILURE_TEXT,
  SENT_COLUMNS_REFUSED_TEXT,
  SENT_COLUMNS_SAVED_TEXT,
  TERMS_UPDATE_APPLIED_TEXT,
  TERMS_UPDATE_FILE_NOTE,
  TERMS_UPDATE_FILE_REFUSAL_TEXT,
  TERMS_UPDATE_INPUT_LABEL,
  TERMS_UPDATE_MADE_TEXT,
  TERMS_UPDATE_NOT_APPLIED_TEXT,
  TERMS_UPDATE_NOT_MADE_TEXT,
  unnamedInputColumnText,
} from "@recurring/managedTermsUpdateModel";
import {
  CHECK_COLUMNS_HEADING,
  DATE_FORMAT_CHOICE_TEXT,
  OTHER_COLUMNS_HEADING,
} from "@recurring/managedTermsFieldListModel";
import {
  CHOOSE_TERMS_INPUT_FILE_LABEL,
  NEW_TERMS_FRAMING,
  NEW_TERMS_LABEL,
  READING_TERMS_INPUT_TEXT,
  TERMS_INPUT_COVERS_TEXT,
} from "@recurring/managedTermsReviewModel";
import { MAKE_TERMS_UPDATE_LABEL } from "@psi/termsUpdateLabels";
import { MANAGED_INPUT_FILE_NAME } from "@psi/managed/managedInputHandle";
import { MAX_TERMS_UPDATE_TEXT_LENGTH } from "@alcove/console-job-api/termsUpdate";

import {
  CLI_TERMS_UPDATE,
  CLI_TERMS_UPDATE_SECRET,
} from "../utils/cliTermsUpdateFixture";
import { createAppMount, flushPendingUpdates } from "./renderApp";
import { captureDownloads } from "./captureDownloads";
import { expectConsole } from "./expectedConsole";
import { expectNoAxeViolations } from "./axeScan";
import { holdRunLockElsewhere } from "./runLockReadings";
import { inOpenSection } from "./savedExchangeSections";
import { listenForStatus } from "./spokenStatus";
import { pairsFound } from "./pairsFound";

import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";
import type { RunnableManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

const LINKAGE_COLUMNS = ["first_name", "last_name", "dob", "ssn"];

/** The linkage columns, plus `notes` sent and `county` held back. */
const METADATA: Metadata = [
  ...inferMetadata(LINKAGE_COLUMNS, []),
  { name: "notes", type: "other", role: "payload", isPayload: true },
  { name: "county", type: "other", role: "ignored", isPayload: false },
];

function savedExchange(): NewManagedExchange {
  return {
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: {
        channel: "webrtc",
        host: "signaling.example.org",
        port: 3000,
        path: "/api/",
      },
      linkageTerms: getDefaultLinkageTerms(
        "County Health Dept",
        inferMetadata(LINKAGE_COLUMNS, []),
      ),
      metadata: METADATA,
    }),
    side: "inviter",
    sharedSecret: "A".repeat(43),
  };
}

function savedRecord(): RunnableManagedExchangeRecord {
  return runnableManagedExchangeOrRefuse(
    buildManagedExchangeRecord(savedExchange()),
  );
}

const app = createAppMount();

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
});

function renderSection(
  record: RunnableManagedExchangeRecord,
  onChanged: () => void = () => undefined,
): void {
  app.render(
    inOpenSection(
      "Change terms",
      createElement(ManagedTermsUpdate, { record, onChanged }),
    ),
  );
}

/** What each status region that holds text says. */
function statusText(): Array<string> {
  return page
    .getByRole("status")
    .elements()
    .map((element) => element.textContent)
    .filter((text) => text !== "");
}

/** The status region that says `text`, once one does. */
async function regionSaying(text: string): Promise<Element> {
  const region = page.getByRole("status").filter({ hasText: text });
  await expect.element(region).toBeInTheDocument();
  return region.element();
}

describe("changing a saved exchange's terms", () => {
  beforeEach(clearManagedExchanges);
  afterEach(clearManagedExchanges);

  test("makes a terms update and saves the column choice while a run holds the lock", async () => {
    const record = runnableManagedExchangeOrRefuse(
      await createManagedExchange(savedExchange()),
    );
    const release = await holdRunLockElsewhere(record.id);
    try {
      const onChanged = vi.fn();
      renderSection(record, onChanged);

      await userEvent.click(
        page.getByRole("button", { name: MAKE_TERMS_UPDATE_LABEL }),
      );
      await expect
        .element(page.getByRole("button", { name: "Show full update" }))
        .toBeInTheDocument();
      await expect
        .element(page.getByRole("textbox", { name: TERMS_UPDATE_INPUT_LABEL }))
        .toBeEnabled();

      await userEvent.click(page.getByRole("checkbox", { name: "county" }));
      await userEvent.click(
        page.getByRole("button", { name: SAVE_SENT_COLUMNS_LABEL }),
      );
      await expect.poll(() => onChanged.mock.calls.length).toBe(1);
      expect(
        (await getManagedExchange(record.id))?.exchangeFile.linkageTerms.payload
          ?.send,
      ).toEqual([{ name: "notes" }, { name: "county" }]);
    } finally {
      release();
    }
  });

  test("gives a made terms update as a file beside its copy text", async () => {
    const record = savedRecord();
    renderSection(record);
    const applyCommands = partnerTermsApplyCommands("@<file>");
    expect(applyCommands).toHaveLength(2);
    const downloads = captureDownloads();
    try {
      await expect
        .element(page.getByText(SEND_TERMS_UPDATE_TEXT))
        .toBeInTheDocument();
      for (const { command } of applyCommands)
        expect(app.container.textContent).not.toContain(command);
      await userEvent.click(
        page.getByRole("button", { name: MAKE_TERMS_UPDATE_LABEL }),
      );
      const download = page.getByRole("button", {
        name: DOWNLOAD_TERMS_UPDATE_FILE_LABEL,
      });
      await expect
        .element(download)
        .toHaveAccessibleDescription(TERMS_UPDATE_FILE_NOTE);
      for (const { command } of applyCommands)
        expect(app.container.textContent).toContain(command);
      await expect
        .element(page.getByRole("button", { name: "Show full update" }))
        .toBeInTheDocument();

      await download.click();
      await vi.waitFor(() => expect(downloads.captured).toHaveLength(1));
      await downloads.settled();
      const [file] = downloads.captured;
      expect(file.fileName).toMatch(TERMS_UPDATE_FILE_NAME_PATTERN);
      expect(file.text.endsWith("\n")).toBe(true);
      const update = await decodeTermsUpdate(
        file.text.trimEnd(),
        record.sharedSecret,
      );
      expect(update.linkageTerms.identity).toBe("County Health Dept");
    } finally {
      downloads.restore();
    }
  });

  test("confirms the save when columns are saved under a run's lock", async () => {
    const record = runnableManagedExchangeOrRefuse(
      await createManagedExchange(savedExchange()),
    );
    const release = await holdRunLockElsewhere(record.id);
    try {
      const onChanged = vi.fn();
      renderSection(record, onChanged);

      await userEvent.click(page.getByRole("checkbox", { name: "county" }));
      await userEvent.click(
        page.getByRole("button", { name: SAVE_SENT_COLUMNS_LABEL }),
      );
      await expect.poll(() => onChanged.mock.calls.length).toBe(1);
      const stored = await getManagedExchange(record.id);
      expect(stored?.exchangeFile.linkageTerms.payload?.send).toEqual([
        { name: "notes" },
        { name: "county" },
      ]);

      renderSection(runnableManagedExchangeOrRefuse(stored!), onChanged);
      await expect
        .element(page.getByText(SENT_COLUMNS_SAVED_TEXT))
        .toBeInTheDocument();
    } finally {
      release();
    }
  });

  test("each save of the columns is said in the same region, and Save keeps the focus", async () => {
    const created = runnableManagedExchangeOrRefuse(
      await createManagedExchange(savedExchange()),
    );
    // The page reads the stored exchange again after each save.
    const onChanged = vi.fn(() => {
      void getManagedExchange(created.id).then((stored) =>
        renderSection(runnableManagedExchangeOrRefuse(stored!), onChanged),
      );
    });
    renderSection(created, onChanged);
    const save = page.getByRole("button", { name: SAVE_SENT_COLUMNS_LABEL });
    await expect.element(save).toBeInTheDocument();
    const button = save.element();
    const regions = page.getByRole("status").elements();
    const status = listenForStatus();
    try {
      for (const saves of [1, 2, 3]) {
        const before = status.heard().length;
        await userEvent.click(page.getByRole("checkbox", { name: "county" }));
        await userEvent.click(save);
        await expect.poll(() => onChanged.mock.calls.length).toBe(saves);
        const region = await regionSaying(SENT_COLUMNS_SAVED_TEXT);
        // The choice starts again over the columns read back.
        await expect.element(save).toHaveAttribute("aria-disabled", "true");
        await flushPendingUpdates();
        expect(regions).toContain(region);
        expect(status.heard().slice(before)).toEqual([SENT_COLUMNS_SAVED_TEXT]);
        expect(document.activeElement).toBe(button);
      }
    } finally {
      status.stop();
    }
  });

  test("making a terms update is said each time, and so is one that cannot be made", async () => {
    const record = savedRecord();
    renderSection(record);
    const make = page.getByRole("button", { name: MAKE_TERMS_UPDATE_LABEL });
    await expect.element(make).toBeInTheDocument();
    const regions = page.getByRole("status").elements();
    const status = listenForStatus();
    try {
      for (let made = 0; made < 2; made++) {
        const before = status.heard().length;
        await userEvent.click(make);
        await expect
          .poll(() => status.heard().slice(before))
          .toEqual([TERMS_UPDATE_MADE_TEXT]);
        expect(regions).toContain(await regionSaying(TERMS_UPDATE_MADE_TEXT));
        await expect.element(make).toHaveFocus();
      }

      expectConsole(
        "error",
        "UsageError: the shared secret is not a base64url-encoded 32-byte value",
      );
      renderSection({ ...record, sharedSecret: "not a secret" });
      const before = status.heard().length;
      await userEvent.click(make);
      await expect
        .poll(() => status.heard().slice(before))
        .toEqual([TERMS_UPDATE_NOT_MADE_TEXT]);
      expect(regions).toContain(await regionSaying(TERMS_UPDATE_NOT_MADE_TEXT));
    } finally {
      status.stop();
    }
  });

  test("keeps a column choice the newly stored columns do not hold, and drops one they do", async () => {
    const record = savedRecord();
    renderSection(record);

    const notes = page.getByRole("checkbox", { name: "notes" });
    const county = page.getByRole("checkbox", { name: "county" });
    await expect.element(notes).toBeChecked();
    await expect.element(county).not.toBeChecked();
    await userEvent.click(notes);
    await expect.element(notes).not.toBeChecked();
    await userEvent.click(county);
    const save = page.getByRole("button", { name: SAVE_SENT_COLUMNS_LABEL });

    renderSection(
      runnableManagedExchangeOrRefuse(
        applyManagedExchangeSentColumns(record, new Map([["county", true]])),
      ),
    );
    await expect.element(notes).not.toBeChecked();
    await expect.element(county).toBeChecked();
    await expect.element(save).toBeEnabled();
    await userEvent.click(notes);
    await expect.element(notes).toBeChecked();
    await expect.element(save).toBeDisabled();
  });
});

/** A folder in browser storage holding `input` as its input file, or no
 * input file. */
async function folder(
  name: string,
  input: string | undefined,
): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  await root.removeEntry(name, { recursive: true }).catch(() => undefined);
  const directory = await root.getDirectoryHandle(name, { create: true });
  if (input !== undefined) await writeInput(directory, input);
  return directory;
}

async function writeInput(
  directory: FileSystemDirectoryHandle,
  input: string,
): Promise<void> {
  const file = await directory.getFileHandle(MANAGED_INPUT_FILE_NAME, {
    create: true,
  });
  const writable = await file.createWritable();
  await writable.write(input);
  await writable.close();
}

describe("sending a column new in the input file", () => {
  beforeEach(clearManagedExchanges);
  afterEach(clearManagedExchanges);

  const HEADER = [...LINKAGE_COLUMNS, "notes", "county"].join(",");

  async function chooseInputFile(file: File): Promise<void> {
    await expect
      .element(
        page.getByRole("button", { name: CHECK_FILE_FOR_NEW_COLUMNS_LABEL }),
      )
      .toBeInTheDocument();
    const input = document.querySelector('input[type="file"][accept*=".csv"]');
    await userEvent.upload(page.elementLocator(input as HTMLElement), file);
  }

  const newColumn = (name: string) => page.getByRole("checkbox", { name });
  const saveButton = () =>
    page.getByRole("button", { name: SAVE_SENT_COLUMNS_LABEL });
  const fileControl = () =>
    page.getByRole("button", { name: CHECK_FILE_FOR_NEW_COLUMNS_LABEL });

  test("lists the folder file's new columns unticked and saves the ticked one alone", async () => {
    const record = runnableManagedExchangeOrRefuse(
      await createManagedExchange({
        ...savedExchange(),
        workingDirectoryHandle: await folder(
          "new-columns",
          `${HEADER},region,phone_number\n`,
        ),
      }),
    );
    const onChanged = vi.fn();
    renderSection(record, onChanged);

    await expect.element(newColumn("region")).not.toBeChecked();
    await expect.element(newColumn("phone_number")).not.toBeChecked();
    await expect
      .element(newColumn("region"))
      .toHaveAccessibleDescription(NEW_COLUMN_NOTE);
    await expect.element(fileControl()).not.toBeInTheDocument();
    await expect.element(saveButton()).toBeDisabled();

    await userEvent.click(newColumn("region"));
    await userEvent.click(saveButton());
    await expect.poll(() => onChanged.mock.calls.length).toBe(1);

    const saved = (await getManagedExchange(record.id))!;
    expect(saved.exchangeFile.metadata).toEqual([
      ...METADATA,
      { name: "region", type: "other", role: "payload", isPayload: true },
    ]);
    expect(saved.exchangeFile.linkageTerms.payload?.send).toEqual([
      { name: "notes" },
      { name: "region" },
    ]);

    renderSection(runnableManagedExchangeOrRefuse(saved), onChanged);
    await expect.element(newColumn("region")).toBeChecked();
    await expect.element(newColumn("phone_number")).not.toBeChecked();
    await expect
      .element(page.getByText(SENT_COLUMNS_SAVED_TEXT))
      .toBeInTheDocument();
  });

  test("lists a column the folder's file gains once the window is focused again", async () => {
    const directory = await folder("new-columns-later", `${HEADER}\n`);
    renderSection({ ...savedRecord(), workingDirectoryHandle: directory });
    await expect.element(newColumn("county")).toBeInTheDocument();

    await writeInput(directory, `${HEADER},region\n`);
    window.dispatchEvent(new Event("focus"));
    await expect.element(newColumn("region")).not.toBeChecked();
  });

  /** A folder handle whose input file is not looked up until `release`. */
  function heldFolder(directory: FileSystemDirectoryHandle): {
    handle: FileSystemDirectoryHandle;
    release: () => void;
  } {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const handle = {
      name: directory.name,
      getFileHandle: async (name: string) => {
        await held;
        return directory.getFileHandle(name);
      },
    } as unknown as FileSystemDirectoryHandle;
    return { handle, release };
  }

  test("keeps the new columns and their ticks while the folder is read again", async () => {
    const directory = await folder("new-columns-reread", `${HEADER},region\n`);
    const record = savedRecord();
    renderSection({ ...record, workingDirectoryHandle: directory });
    await userEvent.click(newColumn("region"));

    const { handle, release } = heldFolder(directory);
    renderSection({ ...record, workingDirectoryHandle: handle });
    await flushPendingUpdates();
    expect(newColumn("region").query()).not.toBeNull();
    await userEvent.click(newColumn("county"));
    release();

    await expect.element(newColumn("region")).toBeChecked();
    await expect.element(newColumn("county")).toBeChecked();
  });

  test("saves no tick on a column the file lost, and keeps it for the column's return", async () => {
    const directory = await folder("new-columns-lost", `${HEADER},region\n`);
    const record = runnableManagedExchangeOrRefuse(
      await createManagedExchange({
        ...savedExchange(),
        workingDirectoryHandle: directory,
      }),
    );
    const onChanged = vi.fn();
    renderSection(record, onChanged);
    await userEvent.click(newColumn("region"));

    await writeInput(directory, `${HEADER}\n`);
    window.dispatchEvent(new Event("focus"));
    await expect.element(newColumn("region")).not.toBeInTheDocument();
    await userEvent.click(newColumn("county"));
    await writeInput(directory, `${HEADER},region\n`);
    window.dispatchEvent(new Event("focus"));
    await expect.element(newColumn("region")).toBeChecked();

    await writeInput(directory, `${HEADER}\n`);
    window.dispatchEvent(new Event("focus"));
    await expect.element(newColumn("region")).not.toBeInTheDocument();
    await userEvent.click(saveButton());
    await expect.poll(() => onChanged.mock.calls.length).toBe(1);
    expect(
      (await getManagedExchange(record.id))?.exchangeFile.linkageTerms.payload
        ?.send,
    ).toEqual([{ name: "notes" }, { name: "county" }]);
  });

  test.each([
    { columns: "region,phone_number", left: "phone_number" },
    { columns: "region", left: undefined },
  ])(
    "after saving a chosen file's $columns, does not say it had no new columns",
    async ({ columns, left }) => {
      const record = runnableManagedExchangeOrRefuse(
        await createManagedExchange(savedExchange()),
      );
      const onChanged = vi.fn();
      renderSection(record, onChanged);
      await chooseInputFile(new File([`${HEADER},${columns}\n`], "april.csv"));
      await userEvent.click(newColumn("region"));
      await userEvent.click(saveButton());
      await expect.poll(() => onChanged.mock.calls.length).toBe(1);

      const saved = (await getManagedExchange(record.id))!;
      renderSection(runnableManagedExchangeOrRefuse(saved), onChanged);
      await flushPendingUpdates();
      await expect.element(saveButton()).toBeDisabled();
      await expect.element(newColumn("region")).toBeChecked();
      await expect
        .element(page.getByText(SENT_COLUMNS_SAVED_TEXT))
        .toBeInTheDocument();
      expect(page.getByText(NO_NEW_COLUMNS_TEXT).query()).toBeNull();
      if (left !== undefined)
        await expect.element(newColumn(left)).not.toBeChecked();
    },
  );

  const OTHER_HEADERS = [
    { file: "another file", header: "invoice,amount", odd: "invoice" },
    {
      file: "a file with another separator",
      header: HEADER.replaceAll(",", ";"),
      odd: HEADER.replaceAll(",", ";"),
    },
  ];

  test.each(OTHER_HEADERS)(
    "offers no column of $file chosen, and says to check it",
    async ({ header, odd }) => {
      renderSection(savedRecord());
      await chooseInputFile(new File([`${header}\n`], "march.csv"));

      await expect
        .element(page.getByText(NO_DECLARED_COLUMNS_TEXT))
        .toBeVisible();
      expect(newColumn(odd).query()).toBeNull();
      expect(page.getByRole("checkbox").elements()).toHaveLength(
        METADATA.length,
      );
    },
  );

  test.each(OTHER_HEADERS)(
    "offers no column of $file in the folder, and says to check it",
    async ({ header }) => {
      renderSection({
        ...savedRecord(),
        workingDirectoryHandle: await folder(
          "new-columns-other",
          `${header}\n`,
        ),
      });

      await expect
        .element(page.getByText(NO_DECLARED_COLUMNS_IN_FOLDER_TEXT))
        .toBeVisible();
      expect(page.getByRole("checkbox").elements()).toHaveLength(
        METADATA.length,
      );
    },
  );

  test("with no folder, lists a chosen file's new columns", async () => {
    const record = savedRecord();
    renderSection(record);
    await chooseInputFile(new File([`${HEADER}\n`], "march.csv"));
    await expect.element(page.getByText(NO_NEW_COLUMNS_TEXT)).toBeVisible();

    await chooseInputFile(new File([`${HEADER},region\n`], "april.csv"));
    await expect.element(newColumn("region")).not.toBeChecked();
    await expect
      .element(page.getByText(NO_NEW_COLUMNS_TEXT))
      .not.toBeInTheDocument();
  });

  test("says a chosen file could not be read, and leaves the declared columns to choose", async () => {
    renderSection(savedRecord());
    await chooseInputFile(new File([], "empty.csv"));
    await expect
      .element(page.getByText(NEW_COLUMNS_FILE_UNREADABLE_TEXT))
      .toBeVisible();
    await expect.element(newColumn("county")).toBeEnabled();
  });

  test("says a chosen file is a spreadsheet or a zip file, and how to make a CSV", async () => {
    renderSection(savedRecord());
    await chooseInputFile(new File(["PK\u0003\u0004\n"], "march.csv"));
    expect(
      await regionSaying(SPREADSHEET_OR_ZIP_FILE_MESSAGE),
    ).toHaveTextContent(SPREADSHEET_OR_ZIP_FILE_MESSAGE);
    expect(page.getByText(NEW_COLUMNS_FILE_UNREADABLE_TEXT).query()).toBeNull();
  });

  test("a folder with no input file shows the declared columns and no error", async () => {
    expectConsole(
      "error",
      "ManagedInputError: managed exchange input could not be read at run start",
    );
    renderSection({
      ...savedRecord(),
      workingDirectoryHandle: await folder("new-columns-none", undefined),
    });

    await expect.element(fileControl()).toBeInTheDocument();
    await expect.element(newColumn("notes")).toBeChecked();
    await expect.element(newColumn("county")).not.toBeChecked();
    expect(statusText()).toEqual([]);
    expect(page.getByRole("checkbox").elements()).toHaveLength(METADATA.length);
  });
});

describe("the record identifier's send choice", () => {
  beforeEach(clearManagedExchanges);
  afterEach(clearManagedExchanges);

  test.each([
    {
      name: "record_id",
      type: "identifier",
      role: "identifier",
      isPayload: true,
    },
    {
      name: "Medicaid ID",
      type: "common_id",
      role: "linkage",
      isPayload: true,
    },
  ] as const)(
    "unticking a sent $type saves its role, not sent",
    async (recordId) => {
      const record = runnableManagedExchangeOrRefuse(
        await createManagedExchange({
          label: "Riverbend quarterly",
          exchangeFile: composeManagedExchangeFile({
            connection: {
              channel: "webrtc",
              host: "signaling.example.org",
              port: 3000,
              path: "/api/",
            },
            linkageTerms: getDefaultLinkageTerms(
              "County Health Dept",
              inferMetadata(LINKAGE_COLUMNS, []),
            ),
            metadata: [...METADATA, recordId],
          }),
          side: "inviter",
          sharedSecret: "A".repeat(43),
        }),
      );
      const onChanged = vi.fn();
      renderSection(record, onChanged);

      const identifier = page.getByRole("checkbox", { name: recordId.name });
      await expect.element(identifier).toBeChecked();
      await expect.element(identifier).toBeEnabled();
      await expect
        .element(page.getByText(IDENTIFIER_COLUMN_NOTE))
        .toBeInTheDocument();
      await expect
        .element(page.getByText(MATCHING_COLUMN_NOTE))
        .toBeInTheDocument();
      const matched = METADATA.filter(({ role }) => role === "linkage");
      for (const { name } of matched)
        await expect
          .element(page.getByRole("checkbox", { name, exact: true }))
          .toHaveAccessibleDescription(MATCHING_COLUMN_MARK);

      await userEvent.click(identifier);
      await userEvent.click(
        page.getByRole("button", { name: SAVE_SENT_COLUMNS_LABEL }),
      );
      await expect.poll(() => onChanged.mock.calls.length).toBe(1);

      const saved = await getManagedExchange(record.id);
      expect(
        saved?.exchangeFile.metadata?.find(
          (column) => column.name === recordId.name,
        ),
      ).toEqual({ ...recordId, isPayload: false });
      expect(saved?.exchangeFile.linkageTerms.payload?.send).toEqual([
        { name: "notes" },
      ]);
    },
  );
});

describe("the send choice of a column matched on", () => {
  beforeEach(clearManagedExchanges);
  afterEach(clearManagedExchanges);

  test("unticking one saves it not sent and still matched on, and ticking it again gives the terms as before", async () => {
    const exchange = savedExchange();
    const sendingDob = METADATA.map((column) =>
      column.name === "dob" ? { ...column, isPayload: true } : column,
    );
    const created = runnableManagedExchangeOrRefuse(
      await createManagedExchange({
        ...exchange,
        exchangeFile: {
          ...exchange.exchangeFile,
          metadata: sendingDob,
          linkageTerms: {
            ...exchange.exchangeFile.linkageTerms,
            payload: { send: [{ name: "dob" }, { name: "notes" }] },
          },
        },
      }),
    );
    const readBack = async () =>
      runnableManagedExchangeOrRefuse((await getManagedExchange(created.id))!);
    const onChanged = vi.fn(() => {
      void readBack().then((stored) => renderSection(stored, onChanged));
    });
    renderSection(created, onChanged);
    const dob = page.getByRole("checkbox", { name: "dob" });
    const save = page.getByRole("button", { name: SAVE_SENT_COLUMNS_LABEL });
    await expect.element(dob).toBeChecked();
    await expect.element(dob).toBeEnabled();

    await userEvent.click(dob);
    await userEvent.click(save);
    await expect.poll(() => onChanged.mock.calls.length).toBe(1);
    await expect.element(save).toHaveAttribute("aria-disabled", "true");
    await expect.element(dob).not.toBeChecked();
    const { exchangeFile } = await readBack();
    expect(exchangeFile.metadata).toEqual(METADATA);
    const { payload, ...terms } = exchangeFile.linkageTerms;
    const { payload: _, ...termsBefore } = created.exchangeFile.linkageTerms;
    expect(payload?.send).toEqual([{ name: "notes" }]);
    expect(terms).toEqual(termsBefore);

    await userEvent.click(dob);
    await userEvent.click(save);
    await expect.poll(() => onChanged.mock.calls.length).toBe(2);
    expect((await readBack()).exchangeFile).toEqual(created.exchangeFile);
  });
});

describe("a save from a page older than the stored terms", () => {
  beforeEach(clearManagedExchanges);
  afterEach(clearManagedExchanges);

  /** The status lines shown, once a save's has rendered. */
  async function statusLines(): Promise<Array<string>> {
    await expect.poll(statusText).not.toEqual([]);
    return statusText();
  }

  async function saveColumns(changed: string): Promise<void> {
    await userEvent.click(page.getByRole("checkbox", { name: changed }));
    await userEvent.click(
      page.getByRole("button", { name: SAVE_SENT_COLUMNS_LABEL }),
    );
  }

  test("a choice for a column no longer stored says it was not saved and shows the stored ones", async () => {
    const shown = runnableManagedExchangeOrRefuse(
      await createManagedExchange(savedExchange()),
    );
    const stored: RunnableManagedExchangeRecord = {
      ...shown,
      exchangeFile: {
        ...shown.exchangeFile,
        metadata: METADATA.filter(({ name }) => name !== "county"),
      },
    };
    const onChanged = vi.fn(() => renderSection(stored, onChanged));
    renderSection(shown, onChanged);
    await putManagedExchange(stored);

    await saveColumns("county");

    await expect
      .element(page.getByRole("checkbox", { name: "county" }))
      .not.toBeInTheDocument();
    expect(await statusLines()).toEqual([
      `${SENT_COLUMNS_REFUSED_TEXT} ${SENT_COLUMNS_CHECK_TEXT}`,
    ]);
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect((await getManagedExchange(shown.id))?.exchangeFile).toEqual(
      stored.exchangeFile,
    );

    await userEvent.click(page.getByRole("checkbox", { name: "notes" }));
    await expect.poll(statusText).toEqual([]);
  });

  test("a save refused by terms that send no columns still says so once the columns are gone", async () => {
    const shown = runnableManagedExchangeOrRefuse(
      await createManagedExchange(savedExchange()),
    );
    const { payload: _payload, ...terms } = shown.exchangeFile.linkageTerms;
    const stored: RunnableManagedExchangeRecord = {
      ...shown,
      exchangeFile: {
        ...shown.exchangeFile,
        linkageTerms: {
          ...terms,
          output: { expectsOutput: true, shareWithPartner: false },
        },
      },
    };
    const onChanged = vi.fn(() => renderSection(stored, onChanged));
    renderSection(shown, onChanged);
    await putManagedExchange(stored);

    await saveColumns("county");

    await expect
      .element(page.getByRole("button", { name: SAVE_SENT_COLUMNS_LABEL }))
      .not.toBeInTheDocument();
    expect(await statusLines()).toEqual([SENT_COLUMNS_REFUSED_TEXT]);
  });

  test("a save that fails for another reason keeps the choice and reads nothing again", async () => {
    const onChanged = vi.fn();
    renderSection(savedRecord(), onChanged);

    await saveColumns("county");

    expect(await statusLines()).toEqual([SENT_COLUMNS_FAILURE_TEXT]);
    const button = page.getByRole("button", { name: SAVE_SENT_COLUMNS_LABEL });
    expect(button.element().nextElementSibling?.textContent).toBe(
      SENT_COLUMNS_FAILURE_TEXT,
    );
    await expect
      .element(page.getByRole("checkbox", { name: "county" }))
      .toBeChecked();
    expect(onChanged).not.toHaveBeenCalled();
  });
});

describe("applying a partner's terms update", () => {
  beforeEach(clearManagedExchanges);
  afterEach(clearManagedExchanges);

  /** Agency B, which accepted Agency A's terms while A sent only `notes`. */
  async function storedAgencyB(
    metadata: Metadata | "inferred" = inferMetadata(LINKAGE_COLUMNS, []),
    workingDirectoryHandle?: FileSystemDirectoryHandle,
    standardization?: Standardization,
  ): Promise<RunnableManagedExchangeRecord> {
    const { linkageTerms } = await decodeTermsUpdate(
      CLI_TERMS_UPDATE,
      CLI_TERMS_UPDATE_SECRET,
    );
    return runnableManagedExchangeOrRefuse(
      await createManagedExchange({
        label: "Riverbend quarterly",
        exchangeFile: composeManagedExchangeFile({
          connection: {
            channel: "webrtc",
            host: "signaling.example.org",
            port: 3000,
            path: "/api/",
          },
          linkageTerms: deriveAcceptedLinkageTerms(
            { ...linkageTerms, payload: { send: [{ name: "notes" }] } },
            "Agency B",
          ),
          ...(metadata !== "inferred" && { metadata }),
          ...(standardization !== undefined && { standardization }),
          expectedPartnerDeduplicate: false,
        }),
        side: "acceptor",
        sharedSecret: CLI_TERMS_UPDATE_SECRET,
        ...(workingDirectoryHandle !== undefined && { workingDirectoryHandle }),
      }),
    );
  }

  /** Agency A's update adding a phone number to what is matched on. */
  async function updateAddingPhone(): Promise<string> {
    const { linkageTerms } = await decodeTermsUpdate(
      CLI_TERMS_UPDATE,
      CLI_TERMS_UPDATE_SECRET,
    );
    return encodeTermsUpdate(
      termsUpdateFor(
        {
          ...linkageTerms,
          linkageFields: [
            ...linkageTerms.linkageFields,
            { name: "phone", type: "phone_number" },
          ],
          linkageKeys: [
            ...linkageTerms.linkageKeys,
            { name: "phone alone", elements: [{ field: "phone" }] },
          ],
        },
        undefined,
      ),
      CLI_TERMS_UPDATE_SECRET,
    );
  }

  async function checkUpdate(update: string): Promise<void> {
    await userEvent.fill(page.getByLabelText(TERMS_UPDATE_INPUT_LABEL), update);
    await userEvent.click(
      page.getByRole("button", { name: READ_TERMS_UPDATE_LABEL }),
    );
  }

  const acceptButton = () =>
    page.getByRole("button", { name: ACCEPT_TERMS_CHANGE_LABEL });
  /** Accept, and the lead naming it, are there or not as one. */
  async function expectLead(offered: boolean): Promise<void> {
    await expect
      .element(page.getByText(termsLead("update", offered), { exact: true }))
      .toBeVisible();
    if (offered) await expect.element(acceptButton()).toBeVisible();
    else await expect.element(acceptButton()).not.toBeInTheDocument();
  }
  const noPhoneColumn = () =>
    page.getByText(/(choose a|rename the) column for:? Phone number/);

  async function chooseTermsInputFile(text: string): Promise<void> {
    await expect
      .element(
        page.getByRole("button", { name: CHOOSE_TERMS_INPUT_FILE_LABEL }),
      )
      .toBeVisible();
    const inputs = document.querySelectorAll(
      'input[type="file"][accept*=".csv"]',
    );
    await userEvent.upload(
      page.elementLocator(inputs[inputs.length - 1]),
      new File([text], "clients.csv"),
    );
  }

  const PERSON = {
    first_name: "Ada",
    last_name: "Lovelace",
    dob: "1965-12-10",
    ssn: "123456781",
  };

  test("with no folder, asks for the input file, saves a new field the file has on Accept, and a run matches on it", async () => {
    const columns = [...LINKAGE_COLUMNS, "phone"];
    const metadata = inferMetadata(columns, []);
    const update = await updateAddingPhone();
    const { linkageTerms } = await decodeTermsUpdate(
      update,
      CLI_TERMS_UPDATE_SECRET,
    );
    // The stated cleaning has no phone number to clean yet.
    const record = await storedAgencyB(
      metadata,
      undefined,
      getDefaultStandardization(metadata, linkageTerms, {
        dateInputFormat: "YYYY-MM-DD",
      }).filter(({ output }) => output !== "phone"),
    );
    renderSection(record);
    await checkUpdate(update);

    await expectLead(false);
    await chooseTermsInputFile(`${columns.join(",")}\n`);
    await expectLead(true);
    await expect.element(page.getByText(TERMS_INPUT_COVERS_TEXT)).toBeVisible();
    await expectNoAxeViolations(app.container);
    expect((await getManagedExchange(record.id))?.exchangeFile).toEqual(
      record.exchangeFile,
    );
    await userEvent.click(acceptButton());
    await expect
      .element(page.getByText(TERMS_UPDATE_APPLIED_TEXT))
      .toBeInTheDocument();
    const saved = (await getManagedExchange(record.id))!.exchangeFile;
    expect(saved.metadata).toEqual(metadata);

    // The two records agree on the phone number alone, written two ways.
    expect(
      await pairsFound(
        saved,
        { ...PERSON, phone: "202-555-0143" },
        linkageTerms,
        {
          first_name: "Grace",
          last_name: "Hopper",
          dob: "1966-12-09",
          ssn: "123456782",
          phone: "(202) 555-0143",
        },
      ),
    ).toBe(1);
  });

  test("a new field the file has no column for is named, Accept is not offered, and the exchange runs on its old terms", async () => {
    const directory = await folder(
      "terms-update-no-column",
      `${[...LINKAGE_COLUMNS, "daytime"].join(",")}\n`,
    );
    const record = await storedAgencyB(undefined, directory);
    renderSection(record);
    await checkUpdate(await updateAddingPhone());

    await expect.element(noPhoneColumn()).toBeVisible();
    await expectLead(false);
    await expectNoAxeViolations(app.container);
    await userEvent.click(
      page.getByRole("button", { name: DECLINE_TERMS_CHANGE_LABEL }),
    );

    const kept = (await getManagedExchange(record.id))!.exchangeFile;
    expect(kept).toEqual(record.exchangeFile);
    const { linkageTerms } = await decodeTermsUpdate(
      CLI_TERMS_UPDATE,
      CLI_TERMS_UPDATE_SECRET,
    );
    expect(
      await pairsFound(
        kept,
        { ...PERSON, daytime: "202-555-0143" },
        { ...linkageTerms, payload: { send: [{ name: "notes" }] } },
        PERSON,
      ),
    ).toBe(1);
  });

  const lineFor = (label: string) =>
    page.getByRole("combobox", { name: label, exact: true });
  const PHONE_LINE = "Phone number";
  const DOB_LINE = "Date of birth";

  test("a new field takes the column chosen for it by keyboard, and a run matches on it", async () => {
    const update = await updateAddingPhone();
    const { linkageTerms } = await decodeTermsUpdate(
      update,
      CLI_TERMS_UPDATE_SECRET,
    );
    const metadata = inferMetadata(LINKAGE_COLUMNS, []);
    const standardization = getDefaultStandardization(metadata, linkageTerms, {
      dateInputFormat: "YYYY-MM-DD",
    });
    const directory = await folder(
      "terms-update-choose-column",
      `${[...LINKAGE_COLUMNS, "daytime"].join(",")}\n` +
        "Ada,Lovelace,1965-12-10,123456781,202-555-0143\n",
    );
    const record = await storedAgencyB(metadata, directory, standardization);
    renderSection(record);
    await checkUpdate(update);

    await expect.element(noPhoneColumn()).toBeVisible();
    const listed = (heading: string, line: string) =>
      page
        .getByRole("group", { name: heading, exact: true })
        .getByRole("combobox", { name: line, exact: true });
    await expect
      .element(listed(CHECK_COLUMNS_HEADING, PHONE_LINE))
      .toBeVisible();
    await expect.element(listed(OTHER_COLUMNS_HEADING, DOB_LINE)).toBeVisible();
    await expect.element(lineFor(DOB_LINE)).toHaveValue("column:dob");
    await expect
      .element(lineFor(DOB_LINE))
      .toHaveAccessibleDescription(
        "Its dates are read as YYYY-MM-DD. Usable in 1 of 1 record.",
      );
    await expect.element(lineFor(PHONE_LINE)).toHaveValue("");
    await expectNoAxeViolations(app.container);

    (
      page
        .getByRole("button", { name: NEW_TERMS_LABEL })
        .element() as HTMLElement
    ).focus();
    await userEvent.tab();
    await expect.element(lineFor(PHONE_LINE)).toHaveFocus();
    await userEvent.keyboard("{End}");
    await expect.element(lineFor(PHONE_LINE)).toHaveValue("column:daytime");
    await expect.element(lineFor(PHONE_LINE)).toHaveFocus();
    await expectLead(true);
    await expectNoAxeViolations(app.container);
    expect((await getManagedExchange(record.id))?.exchangeFile).toEqual(
      record.exchangeFile,
    );
    await userEvent.click(acceptButton());
    await expect
      .element(page.getByText(TERMS_UPDATE_APPLIED_TEXT))
      .toBeInTheDocument();

    const saved = (await getManagedExchange(record.id))!.exchangeFile;
    expect(saved.metadata).toEqual([
      ...metadata,
      {
        name: "daytime",
        type: "phone_number",
        role: "linkage",
        isPayload: false,
      },
    ]);
    expect(saved.standardization?.slice(0, -1)).toEqual(standardization);
    expect(
      await pairsFound(
        saved,
        { ...PERSON, daytime: "202-555-0143" },
        linkageTerms,
        {
          first_name: "Grace",
          last_name: "Hopper",
          dob: "1966-12-09",
          ssn: "123456782",
          phone: "(202) 555-0143",
        },
      ),
    ).toBe(1);
  });

  test("a date of birth takes another column, and the other of the two formats its dates fit", async () => {
    const columns = [...LINKAGE_COLUMNS, "phone"];
    const metadata = inferMetadata(columns, []);
    const update = await updateAddingPhone();
    const { linkageTerms } = await decodeTermsUpdate(
      update,
      CLI_TERMS_UPDATE_SECRET,
    );
    const record = await storedAgencyB(
      metadata,
      undefined,
      getDefaultStandardization(metadata, linkageTerms, {
        dateInputFormat: "YYYY-MM-DD",
      }),
    );
    renderSection(record);
    await checkUpdate(update);
    await chooseTermsInputFile(
      `${[...columns, "client_dob"].join(",")}\n` +
        "Ada,Lovelace,1965-12-10,123456781,202-555-0143,10/12/1965\n",
    );
    await expectLead(true);

    await userEvent.selectOptions(lineFor(DOB_LINE), "column:client_dob");
    const format = lineFor(`${DOB_LINE}: date format`);
    await expect.element(format).toHaveValue("MM/DD/YYYY");
    await expect
      .element(format)
      .toHaveAccessibleDescription(
        `${DATE_FORMAT_CHOICE_TEXT} Usable in 1 of 1 record.`,
      );
    await userEvent.selectOptions(format, "DD/MM/YYYY");
    await expect.element(format).toHaveValue("DD/MM/YYYY");
    await expectNoAxeViolations(app.container);
    await expectLead(true);
    await userEvent.click(acceptButton());
    await expect
      .element(page.getByText(TERMS_UPDATE_APPLIED_TEXT))
      .toBeInTheDocument();

    const saved = (await getManagedExchange(record.id))!.exchangeFile;
    const birth = saved.standardization?.find(
      ({ input }) => input === "client_dob",
    );
    expect(JSON.stringify(birth?.steps)).toContain(
      '"inputFormat":"DD/MM/YYYY"',
    );
    expect(
      await pairsFound(
        saved,
        { ...PERSON, phone: "202-555-0143", client_dob: "10/12/1965" },
        linkageTerms,
        { ...PERSON, ssn: "123456782", phone: "202-555-0199" },
      ),
    ).toBe(1);
  });

  test("accepted with no line changed, a saved exchange keeps its columns and cleaning byte for byte", async () => {
    const columns = [...LINKAGE_COLUMNS, "phone"];
    const metadata = inferMetadata(columns, []);
    const update = await updateAddingPhone();
    const { linkageTerms } = await decodeTermsUpdate(
      update,
      CLI_TERMS_UPDATE_SECRET,
    );
    const standardization = getDefaultStandardization(metadata, linkageTerms);
    const record = await storedAgencyB(metadata, undefined, standardization);
    renderSection(record);
    await checkUpdate(update);
    await chooseTermsInputFile(
      `${columns.join(",")}\nAda,Lovelace,10/12/1965,123456781,202-555-0143\n`,
    );
    await expect
      .element(lineFor(`${DOB_LINE}: date format`))
      .toHaveValue("MM/DD/YYYY");
    // A column chosen and then put back is no change either.
    await userEvent.selectOptions(lineFor(PHONE_LINE), "column:ssn");
    await userEvent.selectOptions(lineFor(PHONE_LINE), "column:phone");
    await userEvent.click(acceptButton());
    await expect
      .element(page.getByText(TERMS_UPDATE_APPLIED_TEXT))
      .toBeInTheDocument();
    const saved = (await getManagedExchange(record.id))!.exchangeFile;
    expect(JSON.stringify(saved.metadata)).toBe(
      JSON.stringify(record.exchangeFile.metadata),
    );
    expect(JSON.stringify(saved.standardization)).toBe(
      JSON.stringify(record.exchangeFile.standardization),
    );
  });

  test("an exchange that stores neither columns nor cleaning offers the columns of the chosen file, and Accept stores them", async () => {
    const record = await storedAgencyB("inferred");
    renderSection(record);
    await checkUpdate(await updateAddingPhone());
    await expect.element(acceptButton()).not.toBeInTheDocument();
    await chooseTermsInputFile(
      `${[...LINKAGE_COLUMNS, "daytime"].join(",")}\n` +
        "Ada,Lovelace,12/25/1965,123456781,202-555-0143\n",
    );
    await expect.element(noPhoneColumn()).toBeVisible();
    await expect.element(lineFor("Last name")).toHaveValue("column:last_name");
    await expect
      .element(lineFor(PHONE_LINE))
      .toHaveDisplayValue("Choose a column");
    await expectNoAxeViolations(app.container);

    await userEvent.selectOptions(lineFor(PHONE_LINE), "column:daytime");
    await expect.element(noPhoneColumn()).not.toBeInTheDocument();
    expect((await getManagedExchange(record.id))!.exchangeFile).toEqual(
      record.exchangeFile,
    );
    await userEvent.click(acceptButton());
    await expect
      .element(page.getByText(TERMS_UPDATE_APPLIED_TEXT))
      .toBeInTheDocument();

    const { metadata } = (await getManagedExchange(record.id))!.exchangeFile;
    expect(metadata?.map(({ name }) => name)).toEqual([
      ...LINKAGE_COLUMNS,
      "daytime",
    ]);
    expect(metadata?.at(-1)).toMatchObject({
      name: "daytime",
      type: "phone_number",
    });
  });

  test.each([
    ["declares its columns", undefined],
    ["takes them from the file", "inferred" as const],
  ])(
    "a file with none of its columns is said to be the wrong one where the exchange %s",
    async (_, metadata) => {
      renderSection(await storedAgencyB(metadata));
      await checkUpdate(await updateAddingPhone());
      await chooseTermsInputFile("alpha,beta\n");
      await expect
        .element(page.getByText(NO_DECLARED_COLUMNS_TEXT))
        .toBeVisible();
      await expect.element(noPhoneColumn()).not.toBeInTheDocument();
      await expect.element(acceptButton()).not.toBeInTheDocument();
    },
  );

  test("a date of birth only a key's condition reads does not block, and is stated", async () => {
    const { linkageTerms } = await decodeTermsUpdate(
      CLI_TERMS_UPDATE,
      CLI_TERMS_UPDATE_SECRET,
    );
    const fieldOfType = (type: string) =>
      linkageTerms.linkageFields.find((field) => field.type === type)!.name;
    const directory = await folder(
      "terms-update-condition",
      "first_name,last_name,ssn\n",
    );
    renderSection(await storedAgencyB("inferred", directory));
    await checkUpdate(
      await encodeTermsUpdate(
        termsUpdateFor(
          {
            ...linkageTerms,
            linkageKeys: [
              {
                name: "last name, no date",
                elements: [{ field: fieldOfType("last_name") }],
                condition: { missingField: fieldOfType("date_of_birth") },
              },
            ],
          },
          undefined,
        ),
        CLI_TERMS_UPDATE_SECRET,
      ),
    );
    await expect
      .element(page.getByText(/No column is in use for date of birth/))
      .toBeVisible();
    await userEvent.click(acceptButton());
    await expect
      .element(page.getByText(TERMS_UPDATE_APPLIED_TEXT))
      .toBeInTheDocument();
  });

  test("says which column of the input file has no name, for the folder's file and a chosen one, and takes a corrected file", async () => {
    const header = [...LINKAGE_COLUMNS, "phone"].join(",");
    const directory = await folder("terms-update-unnamed", `${header},\n`);
    renderSection(await storedAgencyB("inferred", directory));
    await checkUpdate(await updateAddingPhone());

    await expect
      .element(page.getByText(unnamedInputColumnText(6)))
      .toBeVisible();
    await expect
      .element(page.getByText(/ask your partner/i))
      .not.toBeInTheDocument();
    await chooseTermsInputFile(`,${header}\n`);
    await expect
      .element(page.getByText(unnamedInputColumnText(1)))
      .toBeVisible();
    await expect.element(acceptButton()).not.toBeInTheDocument();

    await chooseTermsInputFile(`${header}\n`);
    await expect.element(acceptButton()).toBeVisible();
  });

  test("reads the folder's file, and saves nothing where that file changed before Accept", async () => {
    expectConsole("error", /the terms change was not applied|input-changed/);
    const columns = [...LINKAGE_COLUMNS, "phone"];
    const directory = await folder(
      "terms-update-columns",
      `${columns.join(",")}\n`,
    );
    const record = await storedAgencyB(inferMetadata(columns, []), directory);
    renderSection(record);
    await checkUpdate(await updateAddingPhone());

    await expect.element(acceptButton()).toBeVisible();
    await expect
      .element(
        page.getByRole("button", { name: CHOOSE_TERMS_INPUT_FILE_LABEL }),
      )
      .not.toBeInTheDocument();
    await writeInput(directory, `${LINKAGE_COLUMNS.join(",")}\n`);
    await userEvent.click(acceptButton());

    await expect
      .element(page.getByText(TERMS_UPDATE_NOT_APPLIED_TEXT["input-changed"]))
      .toBeInTheDocument();
    expect((await getManagedExchange(record.id))?.exchangeFile).toEqual(
      record.exchangeFile,
    );
    await expect.element(acceptButton()).not.toBeInTheDocument();
    await expect.element(noPhoneColumn()).toBeVisible();
  });

  test("saves nothing where the column chosen left the file before Accept", async () => {
    expectConsole("error", /the terms change was not applied|input-changed/);
    const directory = await folder(
      "terms-update-chosen-column-gone",
      `${[...LINKAGE_COLUMNS, "daytime"].join(",")}\n`,
    );
    const record = await storedAgencyB(undefined, directory);
    renderSection(record);
    await checkUpdate(await updateAddingPhone());
    await userEvent.selectOptions(lineFor(PHONE_LINE), "column:daytime");
    await expect.element(acceptButton()).toBeVisible();
    await writeInput(directory, `${LINKAGE_COLUMNS.join(",")}\n`);
    await userEvent.click(acceptButton());

    await expect
      .element(page.getByText(TERMS_UPDATE_NOT_APPLIED_TEXT["input-changed"]))
      .toBeInTheDocument();
    expect((await getManagedExchange(record.id))?.exchangeFile).toEqual(
      record.exchangeFile,
    );
    await expect.element(acceptButton()).not.toBeInTheDocument();
    await expect.element(lineFor(PHONE_LINE)).toHaveValue("");
    await expect
      .element(lineFor(PHONE_LINE))
      .toHaveAccessibleDescription(/^Your earlier choice, .*daytime.* cleared/);
  });

  test("a date column chosen and put back before its dates are read leaves Accept as it was", async () => {
    const metadata = inferMetadata([...LINKAGE_COLUMNS, "phone"], []);
    const update = await updateAddingPhone();
    const { linkageTerms } = await decodeTermsUpdate(
      update,
      CLI_TERMS_UPDATE_SECRET,
    );
    const directory = await folder(
      "terms-update-dates-superseded",
      `${[...LINKAGE_COLUMNS, "phone", "client_dob"].join(",")}\n` +
        "Ada,Lovelace,1965-12-10,123456781,202-555-0143,10/12/1965\n",
    );
    renderSection(
      await storedAgencyB(
        metadata,
        directory,
        getDefaultStandardization(metadata, linkageTerms, {
          dateInputFormat: "YYYY-MM-DD",
        }),
      ),
    );
    await checkUpdate(update);
    await expectLead(true);

    let release = (): void => undefined;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { getFile } = FileSystemFileHandle.prototype;
    const reads: Array<Promise<File>> = [];
    const held = vi
      .spyOn(FileSystemFileHandle.prototype, "getFile")
      .mockImplementation(function (this: FileSystemFileHandle) {
        const read = released.then(() => getFile.call(this));
        reads.push(read);
        return read;
      });
    try {
      await userEvent.selectOptions(lineFor(DOB_LINE), "column:client_dob");
      await expectLead(false);
      await expect
        .element(page.getByText(READING_TERMS_INPUT_TEXT))
        .toBeVisible();
      await expect.poll(() => reads.length).toBeGreaterThan(0);
      await expect
        .element(lineFor(DOB_LINE))
        .not.toHaveAccessibleDescription(/usable/i);
      await userEvent.selectOptions(lineFor(DOB_LINE), "column:dob");
      await expectLead(true);
      release();
      await Promise.all(reads);
    } finally {
      release();
      held.mockRestore();
    }
    await expect
      .element(page.getByText(READING_TERMS_INPUT_TEXT))
      .not.toBeInTheDocument();
    await expect
      .element(lineFor(DOB_LINE))
      .toHaveAccessibleDescription(
        "Its dates are read as YYYY-MM-DD. Usable in 1 of 1 record.",
      );
    await expectLead(true);

    await userEvent.selectOptions(lineFor(DOB_LINE), "column:client_dob");
    await expect
      .element(lineFor(`${DOB_LINE}: date format`))
      .toHaveValue("MM/DD/YYYY");
    await expectLead(true);
  });

  test("a stored date format the file's dates are not in is not said to read them, and the one that fits can be chosen", async () => {
    const metadata = inferMetadata([...LINKAGE_COLUMNS, "phone"], []);
    const update = await updateAddingPhone();
    const { linkageTerms } = await decodeTermsUpdate(
      update,
      CLI_TERMS_UPDATE_SECRET,
    );
    const record = await storedAgencyB(
      metadata,
      undefined,
      getDefaultStandardization(metadata, linkageTerms, {
        dateInputFormat: "YYYY-MM-DD",
      }),
    );
    renderSection(record);
    await checkUpdate(update);
    await chooseTermsInputFile(
      `${[...LINKAGE_COLUMNS, "phone"].join(",")}\n` +
        "Ada,Lovelace,12/31/1965,123456781,202-555-0143\n" +
        "Grace,Hopper,12/30/1966,123456782,202-555-0144\n",
    );
    const format = lineFor(`${DOB_LINE}: date format`);
    await expect.element(format).toHaveValue("");
    await expect
      .element(format)
      .toHaveAccessibleDescription(
        "Not all dates in this column are written as YYYY-MM-DD. Choose the " +
          "format they are written in. No record in your file has a usable " +
          "value, so a run with this file will stop. Check the column and " +
          "its date format.",
      );
    // It only informs.
    await expectLead(true);
    await userEvent.selectOptions(format, "MM/DD/YYYY");
    await expect.element(format).toHaveValue("MM/DD/YYYY");
    await expect
      .element(format)
      .toHaveAccessibleDescription(
        "Its dates are read as MM/DD/YYYY. Usable in 2 of 2 records.",
      );
    await userEvent.click(acceptButton());
    await expect
      .element(page.getByText(TERMS_UPDATE_APPLIED_TEXT))
      .toBeInTheDocument();
    const saved = (await getManagedExchange(record.id))!.exchangeFile;
    expect(JSON.stringify(saved.standardization)).toContain(
      '"inputFormat":"MM/DD/YYYY"',
    );
  });

  /** A review of two records, whose counts a column or a date format can
   * change. */
  async function reviewingCounts() {
    const metadata = inferMetadata([...LINKAGE_COLUMNS, "phone"], []);
    const update = await updateAddingPhone();
    const { linkageTerms } = await decodeTermsUpdate(
      update,
      CLI_TERMS_UPDATE_SECRET,
    );
    const record = await storedAgencyB(
      metadata,
      undefined,
      getDefaultStandardization(metadata, linkageTerms, {
        dateInputFormat: "YYYY-MM-DD",
      }),
    );
    renderSection(record);
    await checkUpdate(update);
    const status = listenForStatus();
    const counts = () => status.heard().filter((text) => /usable/i.test(text));
    await chooseTermsInputFile(
      `${[...LINKAGE_COLUMNS, "phone"].join(",")}\n` +
        "Ada,Lovelace,12/31/1965,123456781,202-555-0143\n" +
        "Grace,Hopper,12/30/1966,123456782,\n",
    );
    await expect
      .element(lineFor(PHONE_LINE))
      .toHaveAccessibleDescription("Usable in 1 of 2 records.");
    await flushPendingUpdates();
    return { record, status, counts };
  }

  test("a changed count is said once with its line's name, those there at first are not, and no value of the file is shown", async () => {
    const { record, status, counts } = await reviewingCounts();
    try {
      expect(counts()).toEqual([]);

      const said: Array<string> = [];
      for (const [control, value, count] of [
        [
          PHONE_LINE,
          "column:last_name",
          "No record in your file has a usable value, so a run with this file will stop. Check the column.",
        ],
        [PHONE_LINE, "column:phone", "Usable in 1 of 2 records."],
        [`${DOB_LINE}: date format`, "MM/DD/YYYY", "Usable in 2 of 2 records."],
      ]) {
        await userEvent.selectOptions(lineFor(control), value);
        said.push(`${control.replace(": date format", "")}: ${count}`);
        await expect.poll(counts).toEqual(said);
        await expect
          .element(lineFor(control))
          .toHaveAccessibleDescription(new RegExp(`${count}$`));
        await expectLead(true);
        await expectNoAxeViolations(app.container);
      }
      await flushPendingUpdates();
      expect(counts()).toEqual(said);
      expect(app.container.textContent).not.toMatch(
        /Lovelace|Hopper|1965|1966|12345678|555/,
      );
    } finally {
      status.stop();
    }
    expect((await getManagedExchange(record.id))?.exchangeFile).toEqual(
      record.exchangeFile,
    );
  });

  test("two counts that change one right after the other are both said", async () => {
    const { status, counts } = await reviewingCounts();
    try {
      // No time passes between the two choices, so the second is inside the
      // first announcement's delay.
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      await userEvent.selectOptions(lineFor(PHONE_LINE), "column:last_name");
      await userEvent.selectOptions(
        lineFor(`${DOB_LINE}: date format`),
        "MM/DD/YYYY",
      );
      await expect
        .element(lineFor(`${DOB_LINE}: date format`))
        .toHaveAccessibleDescription(/Usable in 2 of 2 records\.$/);
      expect(counts()).toEqual([]);
      await vi.advanceTimersByTimeAsync(ARRIVAL_DELAY_MS);
      await expect.poll(counts).toHaveLength(1);
      expect(counts()[0]).toContain(
        `${PHONE_LINE}: No record in your file has a usable value, so a run with this file will stop. Check the column.`,
      );
      expect(counts()[0]).toContain(`${DOB_LINE}: Usable in 2 of 2 records.`);
    } finally {
      vi.useRealTimers();
      status.stop();
    }
  });

  test("shows the change an update from the command line makes and saves it on Accept", async () => {
    const record = await storedAgencyB();
    const onChanged = vi.fn();
    renderSection(record, onChanged);

    await userEvent.fill(
      page.getByLabelText(TERMS_UPDATE_INPUT_LABEL),
      CLI_TERMS_UPDATE,
    );
    await userEvent.click(
      page.getByRole("button", { name: READ_TERMS_UPDATE_LABEL }),
    );
    await expect
      .element(
        page.getByText(
          'With these terms, you also receive these columns from your partner: "county".',
        ),
      )
      .toBeInTheDocument();
    await expect.element(page.getByText("county")).toBeInTheDocument();
    await userEvent.click(
      page.getByRole("button", { name: ACCEPT_TERMS_CHANGE_LABEL }),
    );

    await expect
      .element(page.getByText(TERMS_UPDATE_APPLIED_TEXT))
      .toBeInTheDocument();
    expect(onChanged).toHaveBeenCalledOnce();
    expect(
      (
        await getManagedExchange(record.id)
      )?.exchangeFile.linkageTerms.payload?.receive?.map(({ name }) => name),
    ).toEqual(["notes", "county"]);
  });

  test("says each thing an update changes and what stays, with the new terms closed at first", async () => {
    renderSection(await storedAgencyB());
    await checkUpdate(await updateAddingPhone());

    for (const line of [
      "Matching now uses Phone number.",
      'Linkage key "phone alone": phone.',
    ])
      await expect.element(page.getByText(line, { exact: true })).toBeVisible();
    await expect
      .element(page.getByText("Who gets the results", { exact: true }))
      .toBeVisible();
    await expect
      .element(page.getByText("No change", { exact: true }).last())
      .toBeVisible();

    const full = page.getByRole("button", {
      name: NEW_TERMS_LABEL,
      exact: true,
    });
    const heading = page.getByRole("heading", {
      name: NEW_TERMS_FRAMING.heading,
    });
    await expect.element(full).toHaveAttribute("aria-expanded", "false");
    await expect.element(heading).not.toBeInTheDocument();
    (full.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(heading).toBeVisible();
    await expect.element(full).toHaveAttribute("aria-expanded", "true");
    await expectNoAxeViolations(app.container);
  });

  test("an update that stops giving the partner the result names the columns it no longer receives", async () => {
    const { linkageTerms } = await decodeTermsUpdate(
      CLI_TERMS_UPDATE,
      CLI_TERMS_UPDATE_SECRET,
    );
    renderSection(
      await storedAgencyB([
        ...inferMetadata(LINKAGE_COLUMNS, []),
        { name: "visits", type: "other", role: "payload", isPayload: true },
      ]),
    );
    await checkUpdate(
      await encodeTermsUpdate(
        termsUpdateFor(
          {
            ...linkageTerms,
            output: { expectsOutput: false, shareWithPartner: true },
          },
          undefined,
        ),
        CLI_TERMS_UPDATE_SECRET,
      ),
    );
    await expect
      .element(
        page.getByText(
          "With these terms, your partner will not receive these columns " +
            'from you: "visits".',
        ),
      )
      .toBeVisible();
    await expectLead(true);
  });

  test("an update matching the stored terms says so, and still says that the partner's deduplicate is on where none is recorded", async () => {
    const created = savedExchange();
    const { linkageTerms, expectedPartnerDeduplicate } = created.exchangeFile;
    expect(expectedPartnerDeduplicate).toBeUndefined();
    const record = runnableManagedExchangeOrRefuse(
      await createManagedExchange(created),
    );
    const update = await encodeTermsUpdate(
      termsUpdateFor(
        {
          ...deriveAcceptedLinkageTerms(linkageTerms, "Agency B"),
          deduplicate: true,
        },
        undefined,
      ),
      record.sharedSecret,
    );
    renderSection(record);

    await userEvent.fill(page.getByLabelText(TERMS_UPDATE_INPUT_LABEL), update);
    await userEvent.click(
      page.getByRole("button", { name: READ_TERMS_UPDATE_LABEL }),
    );

    await expect
      .element(
        page.getByText(
          "several of your partner's records can match one of yours",
        ),
      )
      .toBeVisible();
    await expect
      .element(page.getByText(termsLead("update-unchanged", true)))
      .toBeVisible();
    await expect
      .element(page.getByText(termsLead("update", true)))
      .not.toBeInTheDocument();
  });

  test("a good update gives the focus to the text above Accept, and Accept and Decline to the section's heading", async () => {
    renderSection(await storedAgencyB());
    const accept = page.getByRole("button", {
      name: ACCEPT_TERMS_CHANGE_LABEL,
    });
    const input = page.getByLabelText(TERMS_UPDATE_INPUT_LABEL);
    const differs = page.getByText(termsLead("update", true));
    const lead = page.getByRole("heading", {
      level: 3,
      name: APPLY_TERMS_UPDATE_LABEL,
    });
    async function check(): Promise<void> {
      await userEvent.fill(input, CLI_TERMS_UPDATE);
      await userEvent.click(
        page.getByRole("button", { name: READ_TERMS_UPDATE_LABEL }),
      );
      await expect.element(differs).toHaveFocus();
    }
    await expect.element(input).toBeInTheDocument();
    const regions = page.getByRole("status").elements();
    const status = listenForStatus();
    try {
      await check();
      expect(
        differs.element().compareDocumentPosition(accept.element()) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      // The focus speaks it, so no region does.
      expect(status.heard()).toEqual([]);
      await userEvent.click(
        page.getByRole("button", { name: DECLINE_TERMS_CHANGE_LABEL }),
      );
      await expect.element(lead).toHaveFocus();

      await check();
      await userEvent.click(accept);
      await expect
        .poll(() => status.heard())
        .toEqual([TERMS_UPDATE_APPLIED_TEXT]);
      expect(regions).toContain(await regionSaying(TERMS_UPDATE_APPLIED_TEXT));
      await expect.element(lead).toHaveFocus();
    } finally {
      status.stop();
    }
  });

  test("an update typed back to the one checked leaves the focus in the box", async () => {
    renderSection(await storedAgencyB());
    const input = page.getByLabelText(TERMS_UPDATE_INPUT_LABEL);
    const accept = page.getByRole("button", {
      name: ACCEPT_TERMS_CHANGE_LABEL,
    });
    await userEvent.fill(input, CLI_TERMS_UPDATE);
    await userEvent.click(
      page.getByRole("button", { name: READ_TERMS_UPDATE_LABEL }),
    );
    await expect.element(accept).toBeInTheDocument();

    await userEvent.fill(input, `${CLI_TERMS_UPDATE}x`);
    await expect.element(accept).not.toBeInTheDocument();
    await expect.element(input).toHaveFocus();
    await userEvent.fill(input, CLI_TERMS_UPDATE);
    await expect.element(accept).toBeInTheDocument();
    await expect.element(input).toHaveFocus();
  });

  test("a wrong text is said at each check, and Check update keeps the focus", async () => {
    expectConsole(
      "error",
      "ManagedTermsUpdateNotAppliedError: the terms update was not applied to this exchange: format",
    );
    renderSection(await storedAgencyB());
    const check = page.getByRole("button", { name: READ_TERMS_UPDATE_LABEL });
    await expect.element(check).toBeInTheDocument();
    const regions = page.getByRole("status").elements();
    await userEvent.fill(
      page.getByLabelText(TERMS_UPDATE_INPUT_LABEL),
      "not a terms update",
    );
    const status = listenForStatus();
    try {
      for (let checked = 0; checked < 2; checked++) {
        const before = status.heard().length;
        await userEvent.click(check);
        await expect
          .poll(() => status.heard().slice(before))
          .toEqual([TERMS_UPDATE_NOT_APPLIED_TEXT.format]);
        expect(regions).toContain(
          await regionSaying(TERMS_UPDATE_NOT_APPLIED_TEXT.format),
        );
        await expect.element(check).toHaveFocus();
      }
    } finally {
      status.stop();
    }
  });

  test("applying an update clears a failed save of the columns", async () => {
    const record = await storedAgencyB(METADATA);
    renderSection(record);
    await clearManagedExchanges();
    await userEvent.click(page.getByRole("checkbox", { name: "county" }));
    await userEvent.click(
      page.getByRole("button", { name: SAVE_SENT_COLUMNS_LABEL }),
    );
    const failure = page.getByText(SENT_COLUMNS_FAILURE_TEXT);
    await expect.element(failure).toBeInTheDocument();

    await putManagedExchange(record);
    await userEvent.fill(
      page.getByLabelText(TERMS_UPDATE_INPUT_LABEL),
      CLI_TERMS_UPDATE,
    );
    await userEvent.click(
      page.getByRole("button", { name: READ_TERMS_UPDATE_LABEL }),
    );
    await userEvent.click(
      page.getByRole("button", { name: ACCEPT_TERMS_CHANGE_LABEL }),
    );
    await expect
      .element(page.getByText(TERMS_UPDATE_APPLIED_TEXT))
      .toBeInTheDocument();
    await expect.element(failure).not.toBeInTheDocument();
  });

  test("reads and applies an update while a run holds the lock", async () => {
    const record = await storedAgencyB();
    const release = await holdRunLockElsewhere(record.id);
    try {
      const onChanged = vi.fn();
      renderSection(record, onChanged);

      await userEvent.fill(
        page.getByLabelText(TERMS_UPDATE_INPUT_LABEL),
        CLI_TERMS_UPDATE,
      );
      await userEvent.click(
        page.getByRole("button", { name: READ_TERMS_UPDATE_LABEL }),
      );
      await userEvent.click(
        page.getByRole("button", { name: ACCEPT_TERMS_CHANGE_LABEL }),
      );

      await expect
        .element(page.getByText(TERMS_UPDATE_APPLIED_TEXT))
        .toBeInTheDocument();
      expect(onChanged).toHaveBeenCalledOnce();
      expect(
        (
          await getManagedExchange(record.id)
        )?.exchangeFile.linkageTerms.payload?.receive?.map(({ name }) => name),
      ).toEqual(["notes", "county"]);
    } finally {
      release();
    }
  });

  test("hides the change and Accept once the pasted text is edited", async () => {
    const record = await storedAgencyB();
    renderSection(record);
    const input = page.getByLabelText(TERMS_UPDATE_INPUT_LABEL);

    await userEvent.fill(input, CLI_TERMS_UPDATE);
    await userEvent.click(
      page.getByRole("button", { name: READ_TERMS_UPDATE_LABEL }),
    );
    await expect
      .element(page.getByRole("button", { name: ACCEPT_TERMS_CHANGE_LABEL }))
      .toBeInTheDocument();

    await userEvent.fill(input, `${CLI_TERMS_UPDATE}x`);
    await expect
      .element(page.getByRole("button", { name: ACCEPT_TERMS_CHANGE_LABEL }))
      .not.toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          'With these terms, you also receive these columns from your partner: "county".',
        ),
      )
      .not.toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: READ_TERMS_UPDATE_LABEL }))
      .toBeInTheDocument();
    expect(await getManagedExchange(record.id)).toEqual(record);
  });

  async function chooseFile(file: File): Promise<void> {
    await expect
      .element(page.getByRole("button", { name: OPEN_TERMS_UPDATE_FILE_LABEL }))
      .toBeInTheDocument();
    const input = document.querySelector('input[type="file"]:not([accept])');
    await userEvent.upload(page.elementLocator(input as HTMLElement), file);
  }

  test("opens a hard-wrapped update file, shows its change, and saves it on Accept", async () => {
    const record = await storedAgencyB();
    const onChanged = vi.fn();
    renderSection(record, onChanged);

    const wrapped = `${(CLI_TERMS_UPDATE.match(/.{1,76}/g) ?? []).join("\n")}\n`;
    await chooseFile(new File([wrapped], "terms-update.txt"));
    await expect
      .element(
        page.getByText(
          'With these terms, you also receive these columns from your partner: "county".',
        ),
      )
      .toBeInTheDocument();
    await expect.element(page.getByText("county")).toBeInTheDocument();
    await userEvent.click(
      page.getByRole("button", { name: ACCEPT_TERMS_CHANGE_LABEL }),
    );

    await expect
      .element(page.getByText(TERMS_UPDATE_APPLIED_TEXT))
      .toBeInTheDocument();
    expect(onChanged).toHaveBeenCalledOnce();
    expect(
      (
        await getManagedExchange(record.id)
      )?.exchangeFile.linkageTerms.payload?.receive?.map(({ name }) => name),
    ).toEqual(["notes", "county"]);
  });

  test("answers a file's text as a paste of it is answered", async () => {
    expectConsole(
      "error",
      "ManagedTermsUpdateNotAppliedError: the terms update was not applied to this exchange: format",
    );
    const record = await storedAgencyB();
    renderSection(record);

    await chooseFile(new File(["not a terms update"], "notes.txt"));
    await expect
      .element(page.getByText(TERMS_UPDATE_NOT_APPLIED_TEXT.format))
      .toBeInTheDocument();
    await expect
      .element(page.getByLabelText(TERMS_UPDATE_INPUT_LABEL))
      .toHaveValue("not a terms update");
    expect(await getManagedExchange(record.id)).toEqual(record);
  });

  test("refuses a file too large to be an update, saying nothing was changed", async () => {
    const record = await storedAgencyB();
    renderSection(record);

    await chooseFile(
      new File(["x".repeat(MAX_TERMS_UPDATE_TEXT_LENGTH + 1)], "big.txt"),
    );
    await expect
      .element(page.getByText(TERMS_UPDATE_FILE_REFUSAL_TEXT["file-too-large"]))
      .toBeInTheDocument();
    await expect
      .element(page.getByLabelText(TERMS_UPDATE_INPUT_LABEL))
      .toHaveValue("");
    expect(await getManagedExchange(record.id)).toEqual(record);
  });

  test("names what is wrong with a malformed update and changes nothing", async () => {
    expectConsole(
      "error",
      "ManagedTermsUpdateNotAppliedError: the terms update was not applied to this exchange: format",
    );
    const record = await storedAgencyB();
    renderSection(record);

    await userEvent.fill(
      page.getByLabelText(TERMS_UPDATE_INPUT_LABEL),
      "not a terms update",
    );
    await userEvent.click(
      page.getByRole("button", { name: READ_TERMS_UPDATE_LABEL }),
    );

    await expect
      .element(page.getByText(TERMS_UPDATE_NOT_APPLIED_TEXT.format))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: ACCEPT_TERMS_CHANGE_LABEL }))
      .not.toBeInTheDocument();
    expect(await getManagedExchange(record.id)).toEqual(record);
  });
});

/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { TERMS_UPDATE_FILE_NAME_PATTERN } from "@alcove/cli-contract";
import { decodeTermsUpdate } from "@alcove/core/config/termsUpdate";
import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { inferMetadata } from "@alcove/linkage-terms/metadata";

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
import { ManagedTermsUpdate } from "@recurring/ManagedTermsUpdate";
import { applyManagedExchangeSentColumns } from "@psi/managed/managedRecordTerms";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";

import {
  CHECK_FILE_FOR_NEW_COLUMNS_LABEL,
  DOWNLOAD_TERMS_UPDATE_FILE_LABEL,
  IDENTIFIER_COLUMN_NOTE,
  MATCHING_COLUMN_NOTE,
  NEW_COLUMNS_FILE_UNREADABLE_TEXT,
  NEW_COLUMN_NOTE,
  NO_DECLARED_COLUMNS_TEXT,
  NO_NEW_COLUMNS_TEXT,
  OPEN_TERMS_UPDATE_FILE_LABEL,
  READ_TERMS_UPDATE_LABEL,
  SAVE_SENT_COLUMNS_LABEL,
  SENT_COLUMNS_CHECK_TEXT,
  SENT_COLUMNS_FAILURE_TEXT,
  SENT_COLUMNS_REFUSED_TEXT,
  SENT_COLUMNS_SAVED_TEXT,
  TERMS_UPDATE_APPLIED_TEXT,
  TERMS_UPDATE_FILE_NOTE,
  TERMS_UPDATE_FILE_REFUSAL_TEXT,
  TERMS_UPDATE_INPUT_LABEL,
  TERMS_UPDATE_NOT_APPLIED_TEXT,
} from "@recurring/managedTermsUpdateModel";
import { ACCEPT_TERMS_CHANGE_LABEL } from "@recurring/managedTermsChangeModel";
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
import { holdRunLockElsewhere } from "./runLockReadings";

import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";
import type { RunnableManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";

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
  app.render(createElement(ManagedTermsUpdate, { record, onChanged }));
}

/** What each status region that holds text says. */
function statusText(): Array<string> {
  return page
    .getByRole("status")
    .elements()
    .map((element) => element.textContent)
    .filter((text) => text !== "");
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
    const downloads = captureDownloads();
    try {
      await userEvent.click(
        page.getByRole("button", { name: MAKE_TERMS_UPDATE_LABEL }),
      );
      const download = page.getByRole("button", {
        name: DOWNLOAD_TERMS_UPDATE_FILE_LABEL,
      });
      await expect
        .element(download)
        .toHaveAccessibleDescription(TERMS_UPDATE_FILE_NOTE);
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

  test("starts the column choice again when the stored columns change", async () => {
    const record = savedRecord();
    renderSection(record);

    const notes = page.getByRole("checkbox", { name: "notes" });
    const county = page.getByRole("checkbox", { name: "county" });
    await expect.element(notes).toBeChecked();
    await expect.element(county).not.toBeChecked();
    await userEvent.click(notes);
    await expect.element(notes).not.toBeChecked();

    renderSection(
      runnableManagedExchangeOrRefuse(
        applyManagedExchangeSentColumns(record, new Map([["county", true]])),
      ),
    );
    await expect.element(notes).toBeChecked();
    await expect.element(county).toBeChecked();
    await expect
      .element(page.getByRole("button", { name: SAVE_SENT_COLUMNS_LABEL }))
      .toBeDisabled();
  });
});

describe("sending a column new in the input file", () => {
  beforeEach(clearManagedExchanges);
  afterEach(clearManagedExchanges);

  const HEADER = [...LINKAGE_COLUMNS, "notes", "county"].join(",");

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
        .element(page.getByText(NO_DECLARED_COLUMNS_TEXT))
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
        .element(page.getByText(MATCHING_COLUMN_NOTE).first())
        .toBeInTheDocument();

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

  test("unticking a common ID the stored terms match on says the choice was not saved and shows the stored ones", async () => {
    const shown = runnableManagedExchangeOrRefuse(
      await createManagedExchange({
        ...savedExchange(),
        exchangeFile: {
          ...savedExchange().exchangeFile,
          metadata: [
            ...METADATA,
            {
              name: "Medicaid ID",
              type: "common_id",
              role: "linkage",
              isPayload: true,
            },
          ],
        },
      }),
    );
    const terms = shown.exchangeFile.linkageTerms;
    const stored: RunnableManagedExchangeRecord = {
      ...shown,
      exchangeFile: {
        ...shown.exchangeFile,
        linkageTerms: {
          ...terms,
          linkageFields: [
            ...terms.linkageFields,
            { name: "member_number", type: "common_id" },
          ],
          linkageKeys: [
            ...terms.linkageKeys,
            { name: "member number", elements: [{ field: "member_number" }] },
          ],
        },
      },
    };
    const onChanged = vi.fn(() => renderSection(stored, onChanged));
    renderSection(shown, onChanged);
    await putManagedExchange(stored);

    await saveColumns("Medicaid ID");

    const memberId = page.getByRole("checkbox", { name: "Medicaid ID" });
    await expect.element(memberId).toBeDisabled();
    await expect.element(memberId).toBeChecked();
    expect(await statusLines()).toEqual([
      `${SENT_COLUMNS_REFUSED_TEXT} ${SENT_COLUMNS_CHECK_TEXT}`,
    ]);
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect((await getManagedExchange(shown.id))?.exchangeFile).toEqual(
      stored.exchangeFile,
    );

    await userEvent.click(page.getByRole("checkbox", { name: "county" }));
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
    metadata: Metadata = inferMetadata(LINKAGE_COLUMNS, []),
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
          metadata,
          expectedPartnerDeduplicate: false,
        }),
        side: "acceptor",
        sharedSecret: CLI_TERMS_UPDATE_SECRET,
      }),
    );
  }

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
          "Columns your partner sends you that your terms do not list",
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
          "Columns your partner sends you that your terms do not list",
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
          "Columns your partner sends you that your terms do not list",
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

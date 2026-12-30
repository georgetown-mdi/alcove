/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  LATER_VERSION_RECORDS_CAUSE,
  LATER_VERSION_RECORD_LABEL,
  LATER_VERSION_RECORD_NOTE,
  STATE_UNREADABLE_NOTE,
  UNREADABLE_RECORDS_CAUSE,
  UNREADABLE_RECORD_LABEL,
} from "@recurring/savedExchangesRecovery";
import {
  MANAGED_EXCHANGE_LOCAL_STORE_NAME,
  MANAGED_EXCHANGE_STORE_NAME,
  clearManagedExchanges,
  createManagedExchange,
  deleteManagedExchange,
  listManagedExchanges,
  listManagedExchangesDiagnostic,
  markManagedBackupIfCurrent,
  openManagedExchangeDatabase,
  recordManagedExchangeLastRun,
} from "@psi/managed/managedExchangeStore";
import {
  MANAGED_EXCHANGE_SCHEMA_VERSION,
  runnableManagedExchangeOrRefuse,
} from "@psi/managed/managedExchangeRecord";
import {
  encodeManagedExchangeArtifact,
  serializeManagedExchangeArtifact,
} from "@psi/managed/managedExchangeArtifact";
import {
  listManagedLocalState,
  markManagedExchangeBackedUp,
} from "@psi/managed/managedLocalState";
import { SavedExchanges } from "@recurring/SavedExchanges";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { dateLabel } from "@psi/formatting";

import { createAppMount } from "./renderApp";

import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";
import type { RunnableManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";

/** A stored record narrowed to the runnable shape these fixtures all have: every
 * record here is created with a shared secret, and the export, hand-off, and run
 * paths take the record type that holds one. */
async function createRunnableExchange(
  fields: Parameters<typeof createManagedExchange>[0],
): Promise<RunnableManagedExchangeRecord> {
  return runnableManagedExchangeOrRefuse(await createManagedExchange(fields));
}

// The read-failed recovery listing, against real Chromium (real IndexedDB).
// Unlike savedExchangesFailed.test.ts, which mocks the strict read, this file
// seeds an unreadable record beside a good one: the strict list read
// rejects wholesale, routing both routes to the read-failed surface, while the
// diagnostic read lists both entries with a delete-by-key. Deleting the bad
// record and reloading recovers the list to the normal run surface.

const navigations = vi.hoisted(() => [] as Array<unknown>);
vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock({
    onNavigate: (options) => navigations.push(options),
  }),
);

const linkageTerms = getDefaultLinkageTerms("County Health Dept");

function newExchange(
  overrides: Partial<NewManagedExchange> = {},
): NewManagedExchange {
  return {
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms,
    }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
    ...overrides,
  };
}

/** Seed an arbitrary raw value under a key, so a test can plant a damaged
 * record the strict read rejects but the diagnostic read still enumerates. */
async function rawPut(value: unknown): Promise<void> {
  const db = await openManagedExchangeDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(
        MANAGED_EXCHANGE_STORE_NAME,
        "readwrite",
      );
      transaction.objectStore(MANAGED_EXCHANGE_STORE_NAME).put(value);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

/** The value at rest under `id`, past every validating read. */
async function rawGet(id: string): Promise<unknown> {
  const db = await openManagedExchangeDatabase();
  try {
    return await new Promise<unknown>((resolve, reject) => {
      const request = db
        .transaction(MANAGED_EXCHANGE_STORE_NAME, "readonly")
        .objectStore(MANAGED_EXCHANGE_STORE_NAME)
        .get(id);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

/** Seed a corrupted sibling local-state value under a key, bypassing the validating
 * write, so a test can prove the diagnostic read treats an unparseable sibling
 * conservatively (backed up on doubt). */
async function rawLocalPut(id: string, value: unknown): Promise<void> {
  const db = await openManagedExchangeDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(
        MANAGED_EXCHANGE_LOCAL_STORE_NAME,
        "readwrite",
      );
      transaction.objectStore(MANAGED_EXCHANGE_LOCAL_STORE_NAME).put(value, id);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

const app = createAppMount();

beforeEach(async () => {
  navigations.length = 0;
  await clearManagedExchanges();
});

afterEach(async () => {
  app.unmount();
  await clearManagedExchanges();
});

describe("read-failed recovery listing", () => {
  test("lists the readable record and the unreadable one, then delete-and-reload recovers", async () => {
    const good = await createRunnableExchange(
      newExchange({ label: "Riverbend quarterly" }),
    );
    // A key that sorts after any hex-first randomUUID, so the unreadable row is
    // deterministically last in the store-key-ordered listing (the delete below
    // targets the last row).
    await rawPut({
      ...good,
      id: "zzz-bad-record",
      schemaVersion: "alcove-managed-exchange/damaged",
    });
    // Precondition: the strict list read rejects wholesale on the bad record.
    await expect(listManagedExchanges()).rejects.toThrow();

    app.render(createElement(SavedExchanges));

    // The read-failed surface stands, and the recovery listing shows both entries.
    await expect
      .element(
        page.getByText(
          "Your recurring exchanges could not be read from this browser",
          { exact: false },
        ),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByText("Riverbend quarterly"))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("Unreadable record"))
      .toBeInTheDocument();

    // Delete the unreadable record. Two Remove buttons in the listing (one per
    // entry); the unreadable row is the second, seeded after the good one.
    const deletes = page.getByRole("button", { name: "Remove" }).all();
    await deletes[deletes.length - 1].click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Remove" })
      .click();

    // With the offending record gone, the reload recovers to the normal run
    // surface: the good record renders as a runnable row.
    await expect
      .element(page.getByRole("button", { name: "Open exchange" }))
      .toBeInTheDocument();
    expect(page.getByText("Unreadable record").query()).toBeNull();
  });

  test("a configuration-only shared-folder record names its channel in the listing", async () => {
    const good = await createRunnableExchange(
      newExchange({ label: "Riverbend quarterly" }),
    );
    const { sharedSecret: _sharedSecret, side: _side, ...rest } = good;
    await rawPut({
      ...rest,
      id: "folder-record",
      label: "Shared folder quarterly",
      exchangeFile: {
        ...rest.exchangeFile,
        connection: { channel: "filedrop", path: "/srv/exchange" },
      },
    });
    await rawPut({
      ...good,
      id: "zzz-bad-record",
      schemaVersion: "alcove-managed-exchange/damaged",
    });

    app.render(createElement(SavedExchanges));

    await expect
      .element(page.getByText("Shared folder quarterly"))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("Shared-folder exchange"))
      .toBeInTheDocument();
  });

  test("the recovery listing never renders the stored secret", async () => {
    const good = await createRunnableExchange(
      newExchange({ label: "Riverbend quarterly" }),
    );
    await rawPut({
      ...good,
      id: "zzz-bad-record",
      schemaVersion: "alcove-managed-exchange/damaged",
    });

    app.render(createElement(SavedExchanges));

    await expect
      .element(page.getByText("Riverbend quarterly"))
      .toBeInTheDocument();
    // The secret must not appear anywhere on the recovery surface.
    expect(document.body.textContent).not.toContain(good.sharedSecret);
  });

  test("a record whose migration fails names why in its row, and no value it holds", async () => {
    const good = await createRunnableExchange(
      newExchange({ label: "Riverbend quarterly" }),
    );
    const earlierSecret = generateSharedSecret();
    await rawPut({
      ...good,
      id: "zzz-earlier-record",
      label: "Lakeside annual",
      sharedSecret: earlierSecret,
      schemaVersion: "alcove-managed-exchange/v3",
    });

    app.render(createElement(SavedExchanges));

    await expect
      .element(
        page.getByText(
          "A saved exchange is format version alcove-managed-exchange/v3, " +
            "and this version of Alcove could not move it to version " +
            `${MANAGED_EXCHANGE_SCHEMA_VERSION}: it has no migration from version ` +
            "alcove-managed-exchange/v3. The saved exchange was not changed. " +
            "Remove it from the list of saved exchanges, then import its " +
            "backup file or set the exchange up again with your partner.",
        ),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByText(UNREADABLE_RECORD_LABEL))
      .toBeInTheDocument();
    for (const value of [
      "Lakeside annual",
      "zzz-earlier-record",
      earlierSecret,
    ])
      expect(document.body.textContent).not.toContain(value);
  });

  test("a record unreadable for another reason states no migration", async () => {
    const good = await createRunnableExchange(
      newExchange({ label: "Riverbend quarterly" }),
    );
    await rawPut({
      ...good,
      id: "zzz-bad-record",
      schemaVersion: "alcove-managed-exchange/damaged",
    });

    app.render(createElement(SavedExchanges));

    await expect
      .element(page.getByText(UNREADABLE_RECORD_LABEL))
      .toBeInTheDocument();
    expect(
      page.getByText("could not move it to version", { exact: false }).query(),
    ).toBeNull();
  });

  test("a record a newer version saved asks for a reload, and offers no remove", async () => {
    const good = await createRunnableExchange(
      newExchange({ label: "Riverbend quarterly" }),
    );
    const later = {
      ...good,
      id: "zzz-later-record",
      label: "Lakeside annual",
      schemaVersion: "alcove-managed-exchange/v14",
    };
    await rawPut(later);

    app.render(createElement(SavedExchanges));

    await expect
      .element(page.getByText(LATER_VERSION_RECORD_LABEL, { exact: true }))
      .toBeInTheDocument();
    await expect
      .element(page.getByText(LATER_VERSION_RECORD_NOTE, { exact: true }))
      .toBeInTheDocument();
    await expect
      .element(page.getByText(LATER_VERSION_RECORDS_CAUSE))
      .toBeInTheDocument();
    expect(page.getByText(UNREADABLE_RECORDS_CAUSE).query()).toBeNull();
    expect(page.getByText(UNREADABLE_RECORD_LABEL).query()).toBeNull();
    // Only the readable record's row offers a remove.
    expect(page.getByRole("button", { name: "Remove" }).all()).toHaveLength(1);
    expect(document.body.textContent).not.toContain("Lakeside annual");
    expect(
      (await listManagedExchangesDiagnostic()).find(
        (entry) => entry.kind === "later-version",
      ),
    ).toEqual({ kind: "later-version", id: later.id, backedUp: false });
    await expect(rawGet(later.id)).resolves.toEqual(later);
  });

  test("a damaged record beside one a newer version saved states both causes", async () => {
    const good = await createRunnableExchange(
      newExchange({ label: "Riverbend quarterly" }),
    );
    await rawPut({
      ...good,
      id: "zzz-later-record",
      schemaVersion: "alcove-managed-exchange/v14",
    });
    await rawPut({
      ...good,
      id: "zzz-z-damaged-record",
      schemaVersion: "alcove-managed-exchange/damaged",
    });

    app.render(createElement(SavedExchanges));

    await expect
      .element(page.getByText(LATER_VERSION_RECORDS_CAUSE))
      .toBeInTheDocument();
    await expect
      .element(page.getByText(UNREADABLE_RECORDS_CAUSE))
      .toBeInTheDocument();
    // The readable record and the damaged one each offer a remove.
    expect(page.getByRole("button", { name: "Remove" }).all()).toHaveLength(2);
  });

  test("beside a record a newer version saved, the readable rows open their exchanges and the damaged row keeps its remove", async () => {
    const first = await createRunnableExchange(
      newExchange({ label: "Riverbend quarterly" }),
    );
    const second = await createRunnableExchange(
      newExchange({ label: "Lakeside annual", side: "acceptor" }),
    );
    await rawPut({
      ...first,
      id: "zzz-later-record",
      label: "Hidden newer exchange",
      schemaVersion: "alcove-managed-exchange/v14",
    });
    await expect(listManagedExchanges()).rejects.toThrow();

    app.render(createElement(SavedExchanges));

    await expect
      .element(page.getByText(LATER_VERSION_RECORD_LABEL, { exact: true }))
      .toBeInTheDocument();
    const rows = page.getByRole("listitem");
    await expect.poll(() => rows.all().length).toBe(3);
    const firstRow = rows.filter({ hasText: "Riverbend quarterly" });
    const secondRow = rows.filter({ hasText: "Lakeside annual" });
    const laterRow = rows.filter({ hasText: LATER_VERSION_RECORD_LABEL });

    // The newer version's row neither opens nor offers a remove.
    expect(laterRow.getByRole("button").all()).toHaveLength(0);
    expect(document.body.textContent).not.toContain("Hidden newer exchange");

    await expect
      .element(firstRow.getByRole("button", { name: "Open" }))
      .toHaveAccessibleName(/^Open: .+/);
    await firstRow.getByRole("button", { name: "Open" }).click();
    await secondRow.getByRole("button", { name: "Open" }).click();
    expect(navigations).toEqual([
      { to: "/saved/$id", params: { id: first.id } },
      { to: "/saved/$id", params: { id: second.id } },
    ]);
    expect(page.getByRole("button", { name: "Open" }).all()).toHaveLength(2);
    expect(page.getByRole("button", { name: "Remove" }).all()).toHaveLength(2);

    // A damaged record beside them keeps its remove and does not open.
    app.unmount();
    await rawPut({
      ...first,
      id: "zzz-z-damaged-record",
      schemaVersion: "alcove-managed-exchange/damaged",
    });
    app.render(createElement(SavedExchanges));
    await expect
      .element(page.getByText(UNREADABLE_RECORD_LABEL))
      .toBeInTheDocument();
    const damagedRow = page
      .getByRole("listitem")
      .filter({ hasText: UNREADABLE_RECORD_LABEL });
    await expect
      .element(damagedRow.getByRole("button", { name: "Remove" }))
      .toBeInTheDocument();
    expect(damagedRow.getByRole("button", { name: "Open" }).query()).toBeNull();
    expect(page.getByRole("button", { name: "Open" }).all()).toHaveLength(2);
    expect(page.getByRole("button", { name: "Remove" }).all()).toHaveLength(3);
  });
});

describe("recovery listing: the delete confirm's custody notes", () => {
  /** Seed a good record (so a readable recovery row exists to delete) beside a bad
   * one (so the surface is the read-failed one), run `seedState` to stamp any sibling
   * state on the good record BEFORE the single mount, then render the always-list
   * route. Returns the good record. Its row is first in store-key order (a hex-first
   * randomUUID sorts before "zzz-bad-record"), so the `.first()` Delete opens it. */
  async function mountReadFailedWith(
    label: string,
    seedState?: (record: RunnableManagedExchangeRecord) => Promise<unknown>,
  ): Promise<RunnableManagedExchangeRecord> {
    const good = await createRunnableExchange(newExchange({ label }));
    await rawPut({
      ...good,
      id: "zzz-bad-record",
      schemaVersion: "alcove-managed-exchange/damaged",
    });
    if (seedState) await seedState(good);
    await expect(listManagedExchanges()).rejects.toThrow();
    app.render(createElement(SavedExchanges));
    await expect
      .element(page.getByText(label === "" ? "(unnamed exchange)" : label))
      .toBeInTheDocument();
    return good;
  }

  test("marker present -> the custody note shows on the recovery confirm", async () => {
    await mountReadFailedWith("Backed up partnership", (record) =>
      markManagedExchangeBackedUp(record.id, "2026-07-10T09:00:00.000Z"),
    );

    await page.getByRole("button", { name: "Remove" }).first().click();
    await expect
      .element(
        page.getByText("a backup file of this exchange can run it as you", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
  });

  test("folder marker -> the recovery confirm names the folder and file a scheduled run wrote", async () => {
    await mountReadFailedWith("Folder backed up", (record) =>
      markManagedBackupIfCurrent(
        record.id,
        record.sharedSecret,
        "2026-07-10T09:00:00.000Z",
        {
          savedAs: {
            kind: "folder",
            folderName: "Riverbend exchange",
            fileName: "folder-backed-up-backup.alcove.json",
          },
        },
      ),
    );

    await page.getByRole("button", { name: "Remove" }).first().click();
    await expect
      .element(
        page
          .getByRole("dialog")
          .getByText(
            'Removing leaves the backup "folder-backed-up-backup.alcove.json" ' +
              'in the folder "Riverbend exchange"',
            { exact: false },
          ),
      )
      .toBeInTheDocument();
  });

  test("marker absent -> the custody note is not shown on the recovery confirm", async () => {
    await mountReadFailedWith("Fresh partnership");

    await page.getByRole("button", { name: "Remove" }).first().click();
    await expect
      .element(page.getByText("your partner is not notified", { exact: false }))
      .toBeInTheDocument();
    expect(
      page
        .getByText("a backup file of this exchange can run it as you", {
          exact: false,
        })
        .query(),
    ).toBeNull();
  });

  test("an unparseable sibling entry -> the row names the exchange and its unreadable state, and the confirm says the accounting goes unread", async () => {
    // No bad record here: a corrupted sibling entry alone fails the strict local-state
    // read, which routes the surface to read-failed on its own. The diagnostic read
    // then lists that record's essentials with its state unreadable, backed up on
    // doubt, so its delete confirm includes the custody note.
    const good = await createRunnableExchange(
      newExchange({ label: "Doubtful partnership" }),
    );
    await recordManagedExchangeLastRun(
      good.id,
      { at: "2026-07-10T09:00:00.000Z", outcome: "succeeded" },
      Date.parse("2026-07-10T09:00:00.000Z"),
    );
    await rawLocalPut(good.id, { backup: { backedUpAt: "not-an-instant" } });
    await expect(listManagedLocalState()).rejects.toThrow();

    app.render(createElement(SavedExchanges));
    await expect
      .element(page.getByText("Doubtful partnership"))
      .toBeInTheDocument();
    await expect
      .element(page.getByText(STATE_UNREADABLE_NOTE, { exact: false }))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("You sent the invitation", { exact: false }))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText(dateLabel(new Date("2026-07-10T09:00:00.000Z")), {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    expect(page.getByText(UNREADABLE_RECORD_LABEL).query()).toBeNull();
    // Its page cannot load, so the row does not open it.
    expect(page.getByRole("button", { name: "Open" }).query()).toBeNull();

    await page.getByRole("button", { name: "Remove" }).first().click();
    const dialog = page.getByRole("dialog");
    await expect
      .element(
        dialog.getByText(
          "Its accounting of disclosures cannot be read, so it cannot be exported first.",
          { exact: false },
        ),
      )
      .toBeInTheDocument();
    expect(
      dialog.getByText("export the accounting first", { exact: false }).query(),
    ).toBeNull();
    await expect
      .element(
        dialog.getByText("a backup file of this exchange can run it as you", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
  });

  test("a readable row's confirm still offers exporting the accounting first", async () => {
    await mountReadFailedWith("Readable partnership");

    await page.getByRole("button", { name: "Remove" }).first().click();
    await expect
      .element(
        page
          .getByRole("dialog")
          .getByText("export the accounting first", { exact: false }),
      )
      .toBeInTheDocument();
  });

  test("an unlabeled readable entry's confirm displays 'Remove this exchange?', not the row's display text", async () => {
    // The row text is the display transform "(unnamed exchange)", but the confirm
    // must name the raw (empty) label, so the button's own empty-label branch fires.
    await mountReadFailedWith("");

    // The good (unlabeled) record's row is first; open its confirm.
    await page.getByRole("button", { name: "Remove" }).first().click();
    await expect
      .element(page.getByText("Remove this exchange?", { exact: false }))
      .toBeInTheDocument();
    expect(
      page.getByText('Remove "(unnamed exchange)"?', { exact: false }).query(),
    ).toBeNull();
  });
});

describe("the import this surface offers works from the read-failed state", () => {
  test("an artifact of a different exchange lands beside the unreadable record", async () => {
    // What the surface's copy offers as the way forward: one record this build cannot
    // parse must not refuse an import for an unrelated exchange. The other side
    // of the terms keeps it from reading as a copy of the good record.
    const other = await createRunnableExchange(
      newExchange({ label: "Other partnership", side: "acceptor" }),
    );
    const bytes = serializeManagedExchangeArtifact(
      encodeManagedExchangeArtifact(other),
    );
    await deleteManagedExchange(other.id);
    const good = await createRunnableExchange(
      newExchange({ label: "Riverbend quarterly" }),
    );
    await rawPut({
      ...good,
      id: "zzz-bad-record",
      schemaVersion: "alcove-managed-exchange/damaged",
    });
    await expect(listManagedExchanges()).rejects.toThrow();

    app.render(createElement(SavedExchanges));
    await expect
      .element(page.getByRole("button", { name: "Import a file" }))
      .toBeInTheDocument();
    await userEvent.upload(
      page.elementLocator(
        document.querySelector('input[type="file"][multiple]') as HTMLElement,
      ),
      new File([bytes], "alcove-backup-2026-07-14.json", {
        type: "application/json",
      }),
    );

    // The imported exchange is stored, beside the good record and the bad one.
    await expect
      .poll(async () => (await listManagedExchangesDiagnostic()).length)
      .toBe(3);
    // No refusal is shown: the file read fine.
    expect(
      page.getByText("That file could not be imported").query(),
    ).toBeNull();
    // The unreadable record is left in place, still listed for the operator.
    const entries = await listManagedExchangesDiagnostic();
    expect(
      entries.flatMap((entry) =>
        entry.kind === "unreadable" ? [entry.id] : [],
      ),
    ).toEqual(["zzz-bad-record"]);
  });
});

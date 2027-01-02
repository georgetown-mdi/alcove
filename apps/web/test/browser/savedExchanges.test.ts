/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  computeCertificateFingerprint,
  generateSigningIdentity,
  serializeSigningIdentity,
} from "@alcove/signing/signingIdentity";
import { assembleExchangeSpec } from "@alcove/exchange-file/exchangeFile";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import { SavedExchanges, SavedExchangesHome } from "@recurring/SavedExchanges";
import { SIGNING_IDENTITY_MISSING_LINE } from "@recurring/savedExchangesModel";

import {
  clearManagedExchanges,
  createManagedExchange,
  getManagedExchange,
  listManagedExchanges,
  markManagedBackupIfCurrent,
  persistManagedExchangeRotation,
  putManagedExchange,
  recordManagedExchangeLastRun,
  updateManagedExchangeLocalFields,
} from "@psi/managed/managedExchangeStore";

import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedRecordBuild";
import {
  createSigningIdentity,
  deleteSigningIdentity,
  listSigningIdentities,
  loadSigningIdentityFile,
} from "@psi/signingIdentityStore";
import {
  encodeManagedExchangeArtifact,
  serializeManagedExchangeArtifact,
} from "@psi/managed/managedExchangeArtifact";
import {
  readManagedSftpCredential,
  rememberManagedSftpCredential,
} from "@psi/managed/managedSftpCredential";
import {
  runnableManagedExchange,
  runnableManagedExchangeOrRefuse,
} from "@psi/managed/managedExchangeRecord";
import { markManagedExchangeBackedUp } from "@psi/managed/managedLocalState";
import { withManagedExchangeLock } from "@psi/managed/managedExchangeLock";

import {
  ALREADY_HELD_IMPORT_TITLE,
  LIVE_COPY_IMPORT_CONFIRM,
  LIVE_COPY_IMPORT_TITLE,
  STORED_COPY_IMPORT_TITLE,
} from "@recurring/managedImportFailure";
import {
  KEY_FILE_ALONE_REASON,
  PAIR_IMPORTED_NOTICE,
} from "@recurring/managedImportFiles";
import { PARTNER_NAME_NOTE, SIDE_LABELS } from "@recurring/managedDetailModel";
import {
  SFTP_RELAY_IMPORT_TITLE,
  SFTP_SIDE_MISSING,
} from "@recurring/ImportSftpRelayQuestion";
import { SFTP_RELAY_BLANK_SAVE } from "@web/SftpRelaySetting";
import { SIGNING_IDENTITY_IMPORT_TITLE } from "@recurring/ImportSigningIdentityQuestion";
import { WebLobby } from "@web/WebLobby";
import { announceScheduledRecordChange } from "@psi/managed/managedRecordChanges";
import { appendDisclosureRecordToStore } from "@psi/disclosureAccountingStore";
import { composeManagedCronExport } from "@psi/managed/managedCronExport";
import { parkRunResults } from "@psi/parkedResultsStore";
import styles from "@styles/app.module.css";
import { writeSftpRelaySetting } from "@psi/transport/sftpRelaySetting";

import { disclosureRecord } from "../utils/disclosureFixtures";
import { repeatedMisses } from "../utils/repeatedMisses";
import { storedSignIn } from "../utils/sftpSignInFixtures";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { alertStatus } from "./alertStatus";
import { expectConsole } from "./expectedConsole";
import { expectLayoutHolds } from "./reflowChecks";
import { listenForStatus } from "./spokenStatus";

import type {
  ManagedExchangeSchedule,
  RunnableManagedExchangeRecord,
} from "@psi/managed/managedExchangeRecord";
import type { MissCause } from "../utils/repeatedMisses";
import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";
import type { ParkedRunResults } from "@psi/parkedResults";

/** A stored record narrowed to the runnable shape these fixtures all have: every
 * record here is created with a shared secret, and the export, hand-off, and run
 * paths take the record type that holds one. */
async function createRunnableExchange(
  fields: Parameters<typeof createManagedExchange>[0],
): Promise<RunnableManagedExchangeRecord> {
  return runnableManagedExchangeOrRefuse(await createManagedExchange(fields));
}

// The component's delete goes through this module. It is mocked so the delete-failure
// test can make a single delete reject while every other case uses the real
// transaction; `deleteOverride`, when set, replaces the real delete for one test.
let deleteOverride: ((id: string) => Promise<void>) | undefined;
// When set, the list's open of the store rejects, as a browser that refuses
// storage does.
let openRefused = false;
let openRefusals = 0;
vi.mock("@psi/managed/managedExchangeStore", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const realDelete = actual.deleteManagedExchange as (
    id: string,
  ) => Promise<void>;
  const realOpen = actual.openManagedExchangeDatabase as () => Promise<unknown>;
  return {
    ...actual,
    openManagedExchangeDatabase: () => {
      if (!openRefused) return realOpen();
      openRefusals += 1;
      return Promise.reject(new Error("no store"));
    },
    deleteManagedExchange: (id: string) =>
      deleteOverride ? deleteOverride(id) : realDelete(id),
  };
});

// The managed-exchange list and its conditional home route, exercised against real
// Chromium (real IndexedDB and the sibling object store). The home route at `/`
// (SavedExchangesHome) is the management interface only once an exchange exists: a
// populated store renders the list, an empty store renders the quick path (the
// first-run landing), never an empty list at `/`. The canonical list route at `/saved`
// (SavedExchanges) always renders the full surface -- rows, the derived backup state's
// two values, the quick-path entry, and the designed first-run empty state's
// create/accept/import affordances. The unavailable degrade is a separate file (it
// mocks the store open); the pure load ordering and its failure classification are
// unit-tested without a database.

// The import controls reach the store through this module. It is mocked so the
// in-flight tests can hold one import pending; `importOverride`, when set,
// replaces both the single-file and the pair import for one test.
let importOverride: (() => Promise<never>) | undefined;
vi.mock("@psi/managed/managedExchangeImport", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const realFile = actual.importManagedExchangeFile as (
    source: string,
    ...rest: Array<unknown>
  ) => Promise<unknown>;
  const realPair = actual.importManagedCommandLinePair as (
    source: string,
    keySource: string,
    ...rest: Array<unknown>
  ) => Promise<unknown>;
  return {
    ...actual,
    importManagedExchangeFile: (source: string, ...rest: Array<unknown>) =>
      importOverride ? importOverride() : realFile(source, ...rest),
    importManagedCommandLinePair: (
      source: string,
      keySource: string,
      ...rest: Array<unknown>
    ) =>
      importOverride ? importOverride() : realPair(source, keySource, ...rest),
  };
});

// Assert on hrefs rather than navigation: the router boundary is stubbed to a plain
// anchor, so a rendered Link is an <a href> and useNavigate is a no-op.
vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

// The list reads what each exchange keeps through this module. It is mocked so
// that a test can hold the read back or fail it.
let parkedReadHeld: Promise<void> | undefined;
let parkedReadFails = false;
vi.mock("@psi/parkedResultsStore", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const realRead = actual.readParkedResults as (id: string) => Promise<unknown>;
  return {
    ...actual,
    readParkedResults: async (id: string) => {
      await parkedReadHeld;
      return parkedReadFails ? { kind: "unavailable" } : realRead(id);
    },
  };
});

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

/** A daily cadence with a three-hour window, anchored `opensInMs` from the real
 * clock the list reads: negative puts the window's open in the past, so a window is
 * open right now; positive leaves it ahead. The list derives due-ness at render
 * against `Date.now()`, so the fixture is anchored to it rather than to a fixed
 * date that would drift into a different state. */
function schedule(
  opensInMs: number,
  overrides: Partial<ManagedExchangeSchedule> = {},
): ManagedExchangeSchedule {
  const anchor = new Date(Date.now() + opensInMs).toISOString();
  return {
    anchor,
    intervalDays: 1,
    windowSeconds: 10_800,
    nextWindow: anchor,
    consecutiveMisses: 0,
    ...overrides,
  };
}

const app = createAppMount();

beforeEach(async () => {
  await clearManagedExchanges();
});

afterEach(async () => {
  app.unmount();
  deleteOverride = undefined;
  parkedReadHeld = undefined;
  parkedReadFails = false;
  await clearManagedExchanges();
});

describe("home route: conditional on a stored exchange existing", () => {
  test("populated -> the list surface renders at the home route", async () => {
    await createRunnableExchange(newExchange({ label: "Riverbend quarterly" }));

    app.render(createElement(SavedExchangesHome));

    await expect
      .element(page.getByText("Riverbend quarterly"))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Open exchange" }))
      .toBeInTheDocument();
  });

  test("empty -> the quick path renders at the home route, not an empty list", async () => {
    app.render(createElement(SavedExchangesHome));

    // The first-run landing is the quick (invite/accept) path: its two primary
    // actions, not the list's designed empty state.
    await expect
      .element(page.getByRole("heading", { name: "Invite a partner" }))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByRole("heading", {
          name: "Have an invitation? Paste it here",
        }),
      )
      .toBeInTheDocument();

    // Neither the empty-list affordances nor any run rows leak into the home route.
    expect(
      page.getByRole("button", { name: "Import a file" }).query(),
    ).toBeNull();
    expect(
      page.getByText("You have none yet.", { exact: false }).query(),
    ).toBeNull();
    expect(
      page.getByRole("button", { name: "Open exchange" }).query(),
    ).toBeNull();
  });
});

describe("lobby: the recurring-exchange pointer is gated on a saved exchange", () => {
  test("no saved exchange -> the restore-from-backup pointer stands, the run-again framing is withheld", async () => {
    app.render(createElement(WebLobby));

    // The restore path must stay discoverable with nothing saved: a wholesale
    // eviction leaves no rows yet is exactly when a backup import matters.
    await expect
      .element(
        page.getByText(
          "Have a backup file or an alcove.yaml from a saved exchange?",
          {
            exact: false,
          },
        ),
      )
      .toBeInTheDocument();
    // Nothing to run again, so that framing is not offered.
    expect(
      page
        .getByText("Saved an exchange to run again?", { exact: false })
        .query(),
    ).toBeNull();
  });

  test("a saved exchange -> the run-again framing appears", async () => {
    await createRunnableExchange(newExchange());

    app.render(createElement(WebLobby));

    await expect
      .element(
        page.getByText("Saved an exchange to run again?", { exact: false }),
      )
      .toBeInTheDocument();
  });
});

describe("saved list route: the always-list surface", () => {
  test("populated: a stored exchange appears as a runnable row", async () => {
    await createRunnableExchange(newExchange({ label: "Riverbend quarterly" }));

    app.render(createElement(SavedExchanges));

    await expect
      .element(
        page.getByRole("heading", { level: 2, name: "Riverbend quarterly" }),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Open exchange" }))
      .toBeInTheDocument();
  });

  test("empty: the designed empty state, not a blank list", async () => {
    app.render(createElement(SavedExchanges));

    // The empty state explains what a managed exchange is and offers create,
    // accept, and the standing import affordance.
    await expect
      .element(page.getByText("You have none yet.", { exact: false }))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("link", { name: "Set up a recurring exchange" }))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("link", { name: "Accept it" }))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Import a file" }))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          "Choose a backup file (.json) or an alcove.yaml. Add its key " +
            "file, .alcove.key or alcove.key, to run the exchange here.",
          { exact: true },
        ),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          "Choose both files at once. Your file chooser may hide a key " +
            "file whose name starts with a dot.",
          { exact: true },
        ),
      )
      .toBeInTheDocument();

    // No stale run rows leak into the empty state.
    expect(
      page.getByRole("button", { name: "Open exchange" }).query(),
    ).toBeNull();
  });

  test("the empty state's create link points at the invite flow, accept at the accept flow", async () => {
    app.render(createElement(SavedExchanges));

    const createLink = page.getByRole("link", {
      name: "Set up a recurring exchange",
    });
    await expect.element(createLink).toBeInTheDocument();
    expect((await createLink.element()).getAttribute("href")).toBe(
      "/exchange?recurring=1",
    );
    const accept = page.getByRole("link", { name: "Accept it" });
    await expect.element(accept).toBeInTheDocument();
    expect((await accept.element()).getAttribute("href")).toBe("/accept");
  });

  test("a backed-up row reads the quiet green state; a fresh one reads backup-needed", async () => {
    const backedUp = await createRunnableExchange(
      newExchange({ label: "Backed up partnership" }),
    );
    await markManagedExchangeBackedUp(backedUp.id, "2026-07-10T09:00:00.000Z");
    await createRunnableExchange(newExchange({ label: "Fresh partnership" }));

    app.render(createElement(SavedExchanges));

    await expect
      .element(page.getByText("Backed up as of", { exact: false }))
      .toBeInTheDocument();
    const backUp = page.getByRole("link", {
      name: "Not backed up - back up now",
    });
    await expect.element(backUp).toBeInTheDocument();
    expect((await backUp.element()).getAttribute("href")).toBe("/saved/$id");
  });

  test("each control of a row starts with its label and names the row's exchange, and a row starts with its heading", async () => {
    const opensAt = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    for (const label of ["Riverbend quarterly", ""]) {
      const stored = await createRunnableExchange(newExchange({ label }));
      await putManagedExchange({
        ...stored,
        ...repeatedMisses(schedule(-60 * 60 * 1000, { nextWindow: opensAt }), [
          "no-partner",
          "no-partner",
        ]),
      });
    }

    app.render(createElement(SavedExchanges));

    for (const name of ["Riverbend quarterly", "(unnamed exchange)"]) {
      for (const button of ["Open exchange", "Remove"])
        await expect
          .element(
            page.getByRole("button", {
              name: `${button}: ${name}`,
              exact: true,
            }),
          )
          .toHaveTextContent(button);
      for (const link of ["Not backed up - back up now", "Compare schedules"])
        await expect
          .element(
            page.getByRole("link", { name: `${link}: ${name}`, exact: true }),
          )
          .toHaveTextContent(link);
      const row = page.getByRole("listitem").filter({ hasText: name });
      expect(row.getByRole("heading", { level: 2 }).element().textContent).toBe(
        name,
      );
    }
  });

  test("only a row with no label links to the field that names it, after a run here too", async () => {
    await createRunnableExchange(newExchange({ label: "Riverbend quarterly" }));
    await createRunnableExchange(newExchange({ label: "" }));
    const ran = await createRunnableExchange(newExchange({ label: "" }));
    await appendDisclosureRecordToStore(
      ran.id,
      await disclosureRecord({ partnerIdentity: "Riverbend" }),
    );

    app.render(createElement(SavedExchanges));

    for (const name of [
      "(unnamed exchange)",
      "(unnamed exchange) with Riverbend, a name not verified",
    ])
      await expect
        .element(
          page.getByRole("link", {
            name: `Name this exchange: ${name}`,
            exact: true,
          }),
        )
        .toHaveTextContent("Name this exchange");
    expect(
      page.getByRole("link", { name: "Name this exchange" }).elements(),
    ).toHaveLength(2);
    await expect
      .element(
        page.getByRole("heading", { level: 2, name: "Riverbend quarterly" }),
      )
      .toBeInTheDocument();
  });

  test("a row with no label is called by its partner's unverified name once it has run here, but its removal is not", async () => {
    const stored = await createRunnableExchange(newExchange({ label: "" }));
    await appendDisclosureRecordToStore(
      stored.id,
      await disclosureRecord({ partnerIdentity: "River\u202ebend" }),
    );

    app.render(createElement(SavedExchanges));

    const shown = "River\\u202ebend";
    const row = page.getByRole("listitem").filter({ hasText: shown });
    await expect
      .element(row.getByRole("heading", { level: 2, name: shown }))
      .toBeInTheDocument();
    await expect.element(row.getByText(PARTNER_NAME_NOTE)).toBeInTheDocument();
    const controlName = `(unnamed exchange) with ${shown}, a name not verified`;
    for (const button of ["Open exchange", "Remove"])
      await expect
        .element(
          row.getByRole("button", {
            name: `${button}: ${controlName}`,
            exact: true,
          }),
        )
        .toBeInTheDocument();
    await row.getByRole("button", { name: `Remove: ${controlName}` }).click();
    await expect
      .element(page.getByText("Remove this exchange?", { exact: false }))
      .toBeInTheDocument();
    expect((await getManagedExchange(stored.id))?.label).toBe("");
  });

  test("the removal's question says a run is under way while one is, and is the same without it", async () => {
    const { id } = await createRunnableExchange(newExchange());
    app.render(createElement(SavedExchanges));
    await page.getByRole("button", { name: /^Remove: / }).click();
    const dialog = page.getByRole("dialog");
    await expect.element(dialog.getByText(/^Remove "/)).toBeInTheDocument();
    const without = dialog.element().textContent;
    const underWay = dialog.getByText("A run of this exchange is under way.", {
      exact: false,
    });

    // Another tab's run, as far as this page can see: it holds the lock.
    let endRun = (): void => undefined;
    const run = withManagedExchangeLock(
      id,
      () => new Promise<void>((resolve) => (endRun = resolve)),
    );
    await expect
      .element(underWay)
      .toHaveTextContent(
        "A run of this exchange is under way. It may still send data to " +
          "your partner after you remove the exchange, and this browser " +
          "will hold no record of that run.",
      );
    endRun();
    await run;

    await expect.element(underWay).not.toBeInTheDocument();
    expect(dialog.element().textContent).toBe(without);
  });

  test("a partner's name equal to another exchange's label gives the two rows different control names", async () => {
    const opensAt = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const ids: Array<string> = [];
    for (const label of ["Riverbend", ""]) {
      const stored = await createRunnableExchange(newExchange({ label }));
      await putManagedExchange({
        ...stored,
        ...repeatedMisses(schedule(-60 * 60 * 1000, { nextWindow: opensAt }), [
          "no-partner",
          "no-partner",
        ]),
      });
      ids.push(stored.id);
    }
    await appendDisclosureRecordToStore(
      ids[1],
      await disclosureRecord({ partnerIdentity: "Riverbend" }),
    );

    app.render(createElement(SavedExchanges));

    for (const name of [
      "Riverbend",
      "(unnamed exchange) with Riverbend, a name not verified",
    ]) {
      for (const button of ["Open exchange", "Remove"])
        await expect
          .element(
            page.getByRole("button", {
              name: `${button}: ${name}`,
              exact: true,
            }),
          )
          .toBeInTheDocument();
      for (const link of ["Not backed up - back up now", "Compare schedules"])
        await expect
          .element(
            page.getByRole("link", { name: `${link}: ${name}`, exact: true }),
          )
          .toBeInTheDocument();
    }
  });

  test("a populated list offers the quick path as a one-off alternative", async () => {
    await createRunnableExchange(newExchange());

    app.render(createElement(SavedExchanges));

    const quick = page.getByRole("link", {
      name: "Start or accept a one-time exchange",
    });
    await expect.element(quick).toBeInTheDocument();
    expect((await quick.element()).getAttribute("href")).toBe("/quick");
  });

  test("the can't-connect pointer names Connection settings", async () => {
    await createRunnableExchange(newExchange());

    app.render(createElement(SavedExchanges));

    await expect
      .element(
        page.getByText(
          "Can't connect to your partner? Ask your IT team for a relay " +
            "server address and enter it under Connection settings on an " +
            "invitation or a saved exchange's page.",
        ),
      )
      .toBeInTheDocument();
  });

  test("a populated list offers a create entry into the invite/configure flow and an accept entry", async () => {
    await createRunnableExchange(newExchange());

    app.render(createElement(SavedExchanges));

    const create = page.getByRole("link", {
      name: "Set up a recurring exchange",
    });
    await expect.element(create).toBeInTheDocument();
    expect((await create.element()).getAttribute("href")).toBe(
      "/exchange?recurring=1",
    );
    const accept = page.getByRole("link", { name: "Accept an invitation" });
    await expect.element(accept).toBeInTheDocument();
    expect((await accept.element()).getAttribute("href")).toBe("/quick");
  });

  test("the side facet is readable at a glance: an inviter and an acceptor row", async () => {
    await createRunnableExchange(
      newExchange({ label: "Invited partnership", side: "inviter" }),
    );
    await createRunnableExchange(
      newExchange({ label: "Accepted partnership", side: "acceptor" }),
    );

    app.render(createElement(SavedExchanges));

    await expect
      .element(page.getByText("You sent the invitation", { exact: false }))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("You accepted", { exact: false }))
      .toBeInTheDocument();
  });
});

describe("saved list route: files a run left here", () => {
  const WAITING = "; results are waiting on the exchange's page";

  /** A stored exchange, with the results of a run of yesterday kept here. */
  async function saveWithResults(
    entry: Partial<ParkedRunResults> = {},
  ): Promise<string> {
    const { id } = await createManagedExchange(newExchange());
    await parkRunResults(id, {
      kind: "results",
      runAt: new Date(Date.now() - 86_400_000).toISOString(),
      fileName: "alcove-results.csv",
      csv: new Blob(["id\n1\n"], { type: "text/csv" }),
      ...entry,
    });
    return id;
  }

  test("adds a clause to that row alone, once the read ends, and draws the list before", async () => {
    await saveWithResults();
    await createManagedExchange(newExchange({ label: "Lakeside monthly" }));
    let release!: () => void;
    parkedReadHeld = new Promise((resolve) => {
      release = resolve;
    });
    app.render(createElement(SavedExchanges));

    await expect
      .element(page.getByRole("heading", { name: "Lakeside monthly" }))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("heading", { name: "Riverbend quarterly" }))
      .toBeInTheDocument();
    expect(app.container.textContent).not.toContain(WAITING);

    release();
    await expect
      .element(page.getByText(WAITING, { exact: false }))
      .toMatchTextContent(/^You sent the invitation - .*; results are waiting/);
    expect(page.getByText(WAITING, { exact: false }).elements()).toHaveLength(
      1,
    );
  });

  test("says nothing of them where the read fails, and logs it", async () => {
    await saveWithResults();
    parkedReadFails = true;
    expectConsole("warn", /its kept files were not read: unavailable/);
    app.render(createElement(SavedExchanges));
    await expect
      .element(page.getByRole("heading", { name: "Riverbend quarterly" }))
      .toBeInTheDocument();
    await flushPendingUpdates();
    expect(app.container.textContent).not.toContain("waiting");
  });
});

describe("saved list route: an agreed schedule shows its due-ness", () => {
  test("a window open right now is named as open on the row", async () => {
    await createRunnableExchange(
      newExchange({
        label: "Scheduled partnership",
        schedule: schedule(-60 * 60 * 1000),
      }),
    );

    app.render(createElement(SavedExchanges));

    await expect
      .element(page.getByText("Run window open now", { exact: false }))
      .toBeInTheDocument();
  });

  test("a window still ahead is named as the next one", async () => {
    await createRunnableExchange(
      newExchange({
        label: "Scheduled partnership",
        schedule: schedule(2 * 60 * 60 * 1000),
      }),
    );

    app.render(createElement(SavedExchanges));

    await expect
      .element(page.getByText("Next run window:", { exact: false }))
      .toBeInTheDocument();
  });

  test("a record with no schedule shows no window line at all", async () => {
    await createRunnableExchange(
      newExchange({ label: "Attended partnership" }),
    );

    app.render(createElement(SavedExchanges));

    await expect
      .element(page.getByText("Attended partnership"))
      .toBeInTheDocument();
    // The exact two phrasings the scheduled rows above are found by, so this
    // absence is those same queries returning nothing rather than a third one.
    expect(
      page.getByText("Run window open now", { exact: false }).query(),
    ).toBeNull();
    expect(
      page.getByText("Next run window:", { exact: false }).query(),
    ).toBeNull();
  });

  test("a list left open shows each new outcome, from this window's runner and on a return to the window", async () => {
    const { id } = await createRunnableExchange(
      newExchange({
        label: "Watched partnership",
        schedule: schedule(-60 * 60 * 1000),
      }),
    );
    app.render(createElement(SavedExchanges));
    await expect
      .element(page.getByText("Run window open now", { exact: false }))
      .toBeInTheDocument();

    await recordManagedExchangeLastRun(
      id,
      { at: new Date(Date.now() - 60_000).toISOString(), outcome: "missed" },
      Date.now(),
    );
    announceScheduledRecordChange();
    await expect
      .element(page.getByText("Your partner did not arrive", { exact: false }))
      .toBeInTheDocument();

    await recordManagedExchangeLastRun(
      id,
      { at: new Date().toISOString(), outcome: "succeeded" },
      Date.now(),
    );
    window.dispatchEvent(new Event("focus"));
    await expect
      .element(page.getByText("Next run window:", { exact: false }))
      .toBeInTheDocument();
    expect(
      page.getByText("Run window open now", { exact: false }).query(),
    ).toBeNull();
  });

  test("a refresh that cannot open the store keeps the rows and the signing identities", async () => {
    const { identity, file } =
      await createSigningIdentity("County Health Dept");
    file.discard();
    await createRunnableExchange(newExchange({ label: "Riverbend" }));
    app.render(createElement(SavedExchanges));
    const identities = page.getByRole("heading", {
      name: "Signing keys",
    });
    await expect.element(identities).toBeInTheDocument();

    openRefused = true;
    try {
      window.dispatchEvent(new Event("focus"));
      await vi.waitFor(() => expect(openRefusals).toBeGreaterThan(0));
      await flushPendingUpdates();
      await expect.element(identities).toBeInTheDocument();
      await expect.element(page.getByText("Riverbend")).toBeInTheDocument();
    } finally {
      openRefused = false;
      await deleteSigningIdentity(identity.fingerprint);
    }
  });

  test("a single miss stays quiet: the row names the window and nothing else", async () => {
    await createRunnableExchange(
      newExchange({
        label: "Drifting partnership",
        schedule: schedule(-60 * 60 * 1000, { consecutiveMisses: 1 }),
      }),
    );

    app.render(createElement(SavedExchanges));

    await expect
      .element(page.getByText("Run window open now", { exact: false }))
      .toBeInTheDocument();
    expect(
      page.getByText("open different windows", { exact: false }).query(),
    ).toBeNull();
  });

  /** Store an exchange whose latest windows were missed for `causes`. */
  async function createMissedExchange(causes: ReadonlyArray<MissCause>) {
    const stored = await createRunnableExchange(
      newExchange({ label: "Drifting partnership" }),
    );
    await putManagedExchange({
      ...stored,
      ...repeatedMisses(schedule(-60 * 60 * 1000), causes),
    });
  }

  test("the second consecutive miss raises the coordination line, linking to the schedule", async () => {
    await createMissedExchange(["no-partner", "no-partner"]);

    app.render(createElement(SavedExchanges));

    await expect
      .element(page.getByText("2 scheduled runs were missed.", { exact: true }))
      .toBeInTheDocument();
    // The likely cause, with the steps to compare left to the exchange's page.
    await expect
      .element(
        page.getByText("Your schedule may not line up with your partner's.", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    const compare = page.getByRole("link", { name: "Compare schedules" });
    await expect.element(compare).toBeInTheDocument();
    expect((await compare.element()).getAttribute("href")).toBe("/saved/$id");
  });

  test("windows this app was not running for link to the steps, not to a comparison", async () => {
    await createMissedExchange(["not-running", "not-running"]);

    app.render(createElement(SavedExchanges));

    await expect
      .element(page.getByRole("link", { name: "See the steps" }))
      .toBeInTheDocument();
    expect(
      app.container.querySelector(`.${styles.savedRowMiss}`)?.textContent,
    ).toBe(
      "2 scheduled runs were missed. This app was not running for any of them. See the steps",
    );
  });

  test("the coordination line is styled as caution, never as a failure", async () => {
    await createMissedExchange(["no-partner", "no-partner"]);

    app.render(createElement(SavedExchanges));

    await expect
      .element(page.getByText("2 scheduled runs were missed.", { exact: true }))
      .toBeInTheDocument();
    // The escalation is a state to look into, not a failure: it takes the same
    // caution treatment the exchange's own surface renders it in, and the failure
    // red would make the miss show up as the standing warning the design keeps it
    // from being (docs/notes/managed-exchange-design.md, "Repeated misses
    // surface, they do not auto-pause").
    expect(
      app.container.querySelector(`.${styles.savedRowMiss}`)?.textContent,
    ).toMatch(/2 scheduled runs were missed/);
    // The danger class reaches no part of the row, not just not this line.
    expect(app.container.innerHTML).not.toContain(styles.statusLineDanger);
  });
});

describe("saved list route: delete is a fully supported, always-available action", () => {
  test("delete confirms, then removes the exchange from the list", async () => {
    await createRunnableExchange(newExchange({ label: "Riverbend quarterly" }));

    app.render(createElement(SavedExchanges));

    await expect
      .element(page.getByText("Riverbend quarterly"))
      .toBeInTheDocument();

    await page.getByRole("button", { name: "Remove" }).click();

    // The confirm names the exchange and says the partner is not notified.
    await expect
      .element(
        page.getByText('Remove "Riverbend quarterly"?', { exact: false }),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByText("your partner is not notified", { exact: false }))
      .toBeInTheDocument();

    // Confirm the delete: the modal's own Remove, scoped to the dialog so the row's
    // Remove (behind the overlay) is never the target.
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Remove" })
      .click();

    // The row is gone and the empty state stands in its place.
    await expect
      .element(page.getByText("You have none yet.", { exact: false }))
      .toBeInTheDocument();
    expect(page.getByText("Riverbend quarterly").query()).toBeNull();
  });

  test("a backed-up exchange's confirm holds the exported-backup custody note", async () => {
    const created = await createRunnableExchange(
      newExchange({ label: "Backed up partnership" }),
    );
    await markManagedExchangeBackedUp(created.id, "2026-07-10T09:00:00.000Z");

    app.render(createElement(SavedExchanges));

    await expect
      .element(page.getByText("Backed up as of", { exact: false }))
      .toBeInTheDocument();
    await page.getByRole("button", { name: "Remove" }).click();

    await expect
      .element(
        page.getByText(
          "Until your partner removes their copy or replaces it with a new " +
            "invitation, anyone who can read a backup file of this exchange " +
            "can run it as you. Delete any you no longer need.",
          { exact: false },
        ),
      )
      .toBeInTheDocument();
    expect(page.getByText("rotates past", { exact: false }).query()).toBeNull();
  });

  test("a scheduled run's folder backup is named by folder and file, as written by this app", async () => {
    const created = await createRunnableExchange(
      newExchange({ label: "Folder backed up" }),
    );
    expect(
      await markManagedBackupIfCurrent(
        created.id,
        created.sharedSecret,
        "2026-07-10T09:00:00.000Z",
        {
          savedAs: {
            kind: "folder",
            folderName: "Riverbend exchange",
            fileName: "folder-backed-up-backup.alcove.json",
          },
        },
      ),
    ).toBe("marked");

    app.render(createElement(SavedExchanges));

    await expect
      .element(page.getByText("Backed up as of", { exact: false }))
      .toBeInTheDocument();
    await page.getByRole("button", { name: "Remove" }).click();

    await expect
      .element(
        page
          .getByRole("dialog")
          .getByText(
            'Removing leaves the backup "folder-backed-up-backup.alcove.json" ' +
              'in the folder "Riverbend exchange".',
            { exact: false },
          ),
      )
      .toBeInTheDocument();
    expect(
      page
        .getByText("a backup file of this exchange can run it as you", {
          exact: false,
        })
        .query(),
    ).toBeNull();
  });

  test("a never-backed-up exchange's confirm holds no custody note", async () => {
    await createRunnableExchange(newExchange({ label: "Fresh partnership" }));

    app.render(createElement(SavedExchanges));

    await page.getByRole("button", { name: "Remove" }).click();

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

  test("a rejected delete shows an error and leaves the row standing", async () => {
    await createRunnableExchange(newExchange({ label: "Riverbend quarterly" }));
    // The delete rejects (a transaction abort, quota, or blocked open): the confirm
    // must not close silently over a row that is still there.
    deleteOverride = () => Promise.reject(new Error("delete failed"));

    app.render(createElement(SavedExchanges));

    await expect
      .element(page.getByText("Riverbend quarterly"))
      .toBeInTheDocument();

    await page.getByRole("button", { name: "Remove" }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Remove" })
      .click();

    // The failure is visible, the modal stays open, and the row is still listed.
    await expect
      .element(
        page
          .getByText("Removing it from this browser failed", {
            exact: false,
          })
          .first(),
      )
      .toBeInTheDocument();
    // The row's own label span still stands (exact, so the modal's "Delete
    // "Riverbend quarterly"?" copy is not what this matches).
    await expect
      .element(page.getByText("Riverbend quarterly", { exact: true }))
      .toBeInTheDocument();
  });

  test("reopening the confirm after a failed delete starts clean, and a retry succeeds", async () => {
    await createRunnableExchange(newExchange({ label: "Riverbend quarterly" }));
    deleteOverride = () => Promise.reject(new Error("delete failed"));

    app.render(createElement(SavedExchanges));

    await page.getByRole("button", { name: "Remove" }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Remove" })
      .click();
    await expect
      .element(
        page
          .getByText("Removing it from this browser failed", {
            exact: false,
          })
          .first(),
      )
      .toBeInTheDocument();

    // Cancel the modal, then reopen it via the row's Remove button: the failure
    // from the last attempt must not appear in the fresh confirm.
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("button", { name: "Remove" }).click();

    expect(
      page
        .getByText("Removing it from this browser failed", { exact: false })
        .query(),
    ).toBeNull();
    await expect
      .element(
        page.getByText('Remove "Riverbend quarterly"?', { exact: false }),
      )
      .toBeInTheDocument();

    // Let a successful delete proceed to prove the retry path actually works.
    deleteOverride = undefined;
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Remove" })
      .click();

    await expect
      .element(page.getByText("You have none yet.", { exact: false }))
      .toBeInTheDocument();
    expect(page.getByText("Riverbend quarterly").query()).toBeNull();
  });
});

describe("signing identities: a new identity's file offer outlives a list reload", () => {
  afterEach(async () => {
    for (const entry of await listSigningIdentities())
      await deleteSigningIdentity(
        entry.kind === "usable"
          ? entry.identity.fingerprint
          : entry.storedUnder,
      );
  });

  /** Make an identity through the section and wait for its file offer. */
  async function makeIdentity(): Promise<void> {
    await userEvent.fill(
      page.getByRole("textbox", { name: "Name or agency" }),
      "County Health Dept",
    );
    await userEvent.click(
      page.getByRole("button", { name: "Make a new signing key" }),
    );
    await expect
      .element(page.getByRole("button", { name: "Save to a file" }))
      .toBeInTheDocument();
  }

  /** Remove the first listed exchange, which reloads the list. */
  async function removeFirstExchange(): Promise<void> {
    await page.getByRole("button", { name: "Remove" }).first().click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Remove" })
      .click();
  }

  test("the list route keeps the offer through a delete's reload", async () => {
    await createRunnableExchange(newExchange({ label: "Riverbend quarterly" }));
    app.render(createElement(SavedExchanges));
    await makeIdentity();

    await removeFirstExchange();
    await expect
      .element(page.getByText("You have none yet.", { exact: false }))
      .toBeInTheDocument();

    await expect
      .element(page.getByText('Made "County Health Dept"'))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Save to a file" }))
      .toBeInTheDocument();
  });

  test("the home route keeps the offer through a delete's reload", async () => {
    await createRunnableExchange(newExchange({ label: "Riverbend quarterly" }));
    await createRunnableExchange(newExchange({ label: "Lakeside monthly" }));
    app.render(createElement(SavedExchangesHome));
    await makeIdentity();

    await removeFirstExchange();
    await expect
      .poll(
        () => page.getByRole("button", { name: "Open exchange" }).all().length,
      )
      .toBe(1);

    await expect
      .element(page.getByText('Made "County Health Dept"'))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Save to a file" }))
      .toBeInTheDocument();
  });
});

describe("saved list route: an exchange whose signing identity is not in this browser", () => {
  afterEach(async () => {
    for (const entry of await listSigningIdentities())
      await deleteSigningIdentity(
        entry.kind === "usable"
          ? entry.identity.fingerprint
          : entry.storedUnder,
      );
  });

  /** A stored exchange that signs with the identity `fingerprint` names. */
  async function signingExchange(fingerprint: string): Promise<void> {
    await createRunnableExchange(
      newExchange({
        exchangeFile: composeManagedExchangeFile({
          connection: { channel: "webrtc", host: "signaling.example.org" },
          linkageTerms,
          signing: { mode: "certificate" },
        }),
        signingIdentity: { kind: "browser", fingerprint },
      }),
    );
  }

  test("its row says so", async () => {
    await signingExchange(`${"S".repeat(42)}A`);

    app.render(createElement(SavedExchanges));

    await expect
      .element(page.getByText(SIGNING_IDENTITY_MISSING_LINE))
      .toBeInTheDocument();
  });

  test("deleting the identity under 'Signing identities' raises the line without a page load", async () => {
    const { identity, file } =
      await createSigningIdentity("County Health Dept");
    file.discard();
    await signingExchange(identity.fingerprint);

    app.render(createElement(SavedExchanges));
    await expect
      .element(page.getByText("Riverbend quarterly"))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Delete" }))
      .toBeInTheDocument();
    expect(page.getByText(SIGNING_IDENTITY_MISSING_LINE).query()).toBeNull();

    await page.getByRole("button", { name: "Delete" }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Delete" })
      .click();

    await expect
      .element(page.getByText(SIGNING_IDENTITY_MISSING_LINE))
      .toBeInTheDocument();
  });
});

describe("saved list route: a populated list imports a command-line configuration", () => {
  /** Choose `bytes` as `name` in the import control's file input, the one
   * taking several files. */
  async function chooseFile(bytes: string, name: string): Promise<void> {
    await userEvent.upload(
      page.elementLocator(
        document.querySelector('input[type="file"][multiple]') as HTMLElement,
      ),
      new File([bytes], name),
    );
  }

  test("offers the one import control every list state offers", async () => {
    await createRunnableExchange(newExchange());

    app.render(createElement(SavedExchanges));

    await expect
      .element(page.getByRole("button", { name: "Import a file" }))
      .toBeInTheDocument();
    expect(
      document.querySelectorAll('input[type="file"][multiple]'),
    ).toHaveLength(1);
  });

  test("an alcove.yaml lands beside the listed exchanges as a configuration only", async () => {
    const listed = await createRunnableExchange(newExchange());
    const configuration = composeManagedCronExport(
      await createRunnableExchange(
        newExchange({ label: "Exported", side: "acceptor" }),
      ),
    ).config.text;
    app.render(createElement(SavedExchanges));
    await expect
      .element(page.getByRole("button", { name: "Import a file" }))
      .toBeInTheDocument();

    await chooseFile(configuration, "alcove.yaml");

    await expect
      .poll(async () => (await listManagedExchanges()).length)
      .toBe(3);
    const imported = (await listManagedExchanges()).filter(
      (record) => record.sharedSecret === undefined,
    );
    expect(imported).toHaveLength(1);
    expect(imported[0].side).toBe("acceptor");
    expect(imported[0].id).not.toBe(listed.id);
  });
});

describe("saved list route: a backup reconciles against the exchange it holds", () => {
  /** Choose `bytes` in the file input whose `accept` is `accept`. */
  async function chooseIn(accept: string, bytes: string): Promise<void> {
    const input = [
      ...document.querySelectorAll<HTMLInputElement>('input[type="file"]'),
    ].find((element) => element.accept === accept);
    if (input === undefined) throw new Error(`no file input for ${accept}`);
    await userEvent.upload(
      page.elementLocator(input),
      new File([bytes], "alcove-backup.json"),
    );
  }

  const LIST_IMPORT = "application/json,.json,application/yaml,.yaml,.yml,.key";

  function backupOf(record: RunnableManagedExchangeRecord): string {
    return serializeManagedExchangeArtifact(
      encodeManagedExchangeArtifact(record),
    );
  }

  test("an exchange held here already is refused, naming it", async () => {
    const listed = await createRunnableExchange(newExchange());
    app.render(createElement(SavedExchanges));
    await expect
      .element(page.getByRole("button", { name: "Import a file" }))
      .toBeInTheDocument();

    await chooseIn(LIST_IMPORT, backupOf(listed));

    await expect
      .element(page.getByText(ALREADY_HELD_IMPORT_TITLE, { exact: true }))
      .toBeInTheDocument();
    // Nothing changed, so the refusal is information.
    expect(
      alertStatus(
        page.getByText(ALREADY_HELD_IMPORT_TITLE, { exact: true }).element(),
      ),
    ).toBe("info");
    await expect
      .element(
        page
          .getByText('"Riverbend quarterly" already runs', { exact: false })
          .last(),
      )
      .toBeInTheDocument();
    expect(await listManagedExchanges()).toEqual([listed]);
  });

  test("a refused file is spoken with its reason, from a region that was there before it", async () => {
    const listed = await createRunnableExchange(newExchange());
    app.render(createElement(SavedExchanges));
    await expect
      .element(page.getByRole("button", { name: "Import a file" }))
      .toBeInTheDocument();
    const status = listenForStatus();
    await chooseIn(LIST_IMPORT, backupOf(listed));
    await expect
      .poll(() => status.heard().join("\n"))
      .toMatch(
        /^That exchange is already here\. "Riverbend quarterly" already runs/m,
      );
    status.stop();
  });

  test("the question a backup raises is spoken, and again when it is raised again", async () => {
    const listed = await createRunnableExchange(newExchange());
    const newer = runnableManagedExchangeOrRefuse({
      ...listed,
      sharedSecret: generateSharedSecret(),
    });
    app.render(createElement(SavedExchanges));
    await expect
      .element(page.getByRole("button", { name: "Import a file" }))
      .toBeInTheDocument();
    const status = listenForStatus();
    const asked = () =>
      status.heard().filter((text) => text === `${LIVE_COPY_IMPORT_TITLE}.`);
    await chooseIn(LIST_IMPORT, backupOf(newer));
    await expect.poll(() => asked()).toHaveLength(1);
    await page.getByRole("button", { name: "Keep saved copy" }).click();
    await chooseIn(LIST_IMPORT, backupOf(newer));
    await expect.poll(() => asked()).toHaveLength(2);
    status.stop();
  });

  test("the folder to choose and the history not restored are two notices, with one button onward", async () => {
    const source = await createRunnableExchange(newExchange());
    const artifact = encodeManagedExchangeArtifact(source, { damaged: true });
    const bytes = serializeManagedExchangeArtifact({
      ...artifact,
      local: { ...artifact.local, heldOutputFolder: true },
    });
    await clearManagedExchanges();
    app.render(createElement(SavedExchanges));
    await expect
      .element(page.getByRole("button", { name: "Import a file" }))
      .toBeInTheDocument();
    const status = listenForStatus();

    await chooseIn(LIST_IMPORT, bytes);

    for (const title of [
      "Choose this exchange's folder again",
      "The accounting of disclosures was not restored",
    ])
      await expect
        .element(page.getByText(title, { exact: true }))
        .toBeInTheDocument();
    expect(
      page.getByRole("button", { name: "Open this exchange" }).elements(),
    ).toHaveLength(1);
    await expect
      .poll(() => status.heard().join("\n"), { timeout: 5000 })
      .toContain(
        "Choose this exchange's folder again. The accounting of disclosures was not restored.",
      );
    status.stop();
  });

  test("a backup whose accounting cannot be read adds the exchange and says the history was not restored", async () => {
    const source = await createRunnableExchange(newExchange());
    const bytes = serializeManagedExchangeArtifact(
      encodeManagedExchangeArtifact(source, { damaged: true }),
    );
    await clearManagedExchanges();
    app.render(createElement(SavedExchanges));
    await expect
      .element(page.getByRole("button", { name: "Import a file" }))
      .toBeInTheDocument();

    await chooseIn(LIST_IMPORT, bytes);

    await expect
      .element(
        page.getByText("The accounting of disclosures was not restored", {
          exact: true,
        }),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByText("Keep the backup file", { exact: false }))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Open this exchange" }))
      .toBeInTheDocument();
    const [restored] = await listManagedExchanges();
    expect(restored.sharedSecret).toBe(source.sharedSecret);
  });

  test("a newer backup replaces the saved copy in place, leaving one entry", async () => {
    const listed = await createRunnableExchange(newExchange());
    const newer = runnableManagedExchangeOrRefuse({
      ...listed,
      sharedSecret: generateSharedSecret(),
    });
    app.render(createElement(SavedExchanges));
    await expect
      .element(page.getByRole("button", { name: "Import a file" }))
      .toBeInTheDocument();

    await chooseIn(LIST_IMPORT, backupOf(newer));
    await expect
      .element(page.getByText(LIVE_COPY_IMPORT_TITLE, { exact: true }))
      .toBeInTheDocument();
    // Nothing is imported until it is answered, so the question is information.
    expect(
      alertStatus(
        page.getByText(LIVE_COPY_IMPORT_TITLE, { exact: true }).element(),
      ),
    ).toBe("info");
    expect(page.getByText(/open it from the list/i).query()).toBeNull();
    await page.getByRole("button", { name: "Replace saved copy" }).click();

    await expect
      .poll(async () => (await getManagedExchange(listed.id))?.sharedSecret)
      .toBe(newer.sharedSecret);
    expect((await listManagedExchanges()).map(({ id }) => id)).toEqual([
      listed.id,
    ]);
    expect(
      page.getByText(LIVE_COPY_IMPORT_TITLE, { exact: true }).query(),
    ).toBeNull();
  });

  test("a yes after another tab edited the copy's SFTP server replaces nothing, and the file chosen again asks afresh", async () => {
    const listed = await createRunnableExchange(
      newExchange({
        exchangeFile: composeManagedExchangeFile({
          connection: {
            channel: "sftp",
            server: { host: "sftp.example.org", username: "riverbend" },
          },
          linkageTerms,
        }),
        sftpRelayUrl: "wss://relay.example.org/sftp",
      }),
    );
    const newer = runnableManagedExchangeOrRefuse({
      ...listed,
      sharedSecret: generateSharedSecret(),
    });
    app.render(createElement(SavedExchanges));
    await expect
      .element(page.getByRole("button", { name: "Import a file" }))
      .toBeInTheDocument();
    const replace = page.getByRole("button", { name: "Replace saved copy" });

    await chooseIn(LIST_IMPORT, backupOf(newer));
    await expect.element(replace).toBeInTheDocument();
    const edited = await updateManagedExchangeLocalFields(listed.id, {
      sftpSettings: { host: "new.example.org" },
    });
    await replace.click();
    await expect
      .element(
        page.getByText(
          "That exchange was deleted or changed after you were asked about it, so nothing was imported. Choose the backup file again.",
          { exact: true },
        ),
      )
      .toBeInTheDocument();
    expect(await getManagedExchange(listed.id)).toEqual(edited);

    await chooseIn(LIST_IMPORT, backupOf(newer));
    await replace.click();
    await expect
      .poll(async () => (await getManagedExchange(listed.id))?.sharedSecret)
      .toBe(newer.sharedSecret);
  });

  test("a yes after another tab saved a password the import removes asks again, naming it", async () => {
    const onServer = (host: string) =>
      composeManagedExchangeFile({
        connection: {
          channel: "sftp",
          server: { host, username: "riverbend" },
        },
        linkageTerms,
      });
    const listed = await createRunnableExchange(
      newExchange({
        exchangeFile: onServer("sftp.example.org"),
        sftpRelayUrl: "wss://relay.example.org/sftp",
      }),
    );
    const newer = runnableManagedExchangeOrRefuse({
      ...listed,
      exchangeFile: onServer("new.example.org"),
      sharedSecret: generateSharedSecret(),
    });
    app.render(createElement(SavedExchanges));
    await expect
      .element(page.getByRole("button", { name: "Import a file" }))
      .toBeInTheDocument();
    const replace = page.getByRole("button", { name: "Replace saved copy" });
    const removal = page.getByText("the SFTP sign-in saved for it", {
      exact: false,
    });

    await chooseIn(LIST_IMPORT, backupOf(newer));
    await expect.element(replace).toBeInTheDocument();
    expect(removal.query()).toBeNull();
    await rememberManagedSftpCredential(listed, {
      password: "hunter2 hunter2",
    });
    await replace.click();

    await expect.element(removal).toBeInTheDocument();
    expect(await getManagedExchange(listed.id)).toEqual(listed);
    expect(await readManagedSftpCredential(listed)).toMatchObject({
      kind: "held",
    });

    await replace.click();
    await expect
      .poll(async () => (await getManagedExchange(listed.id))?.sharedSecret)
      .toBe(newer.sharedSecret);
  });

  test("a copy rotated past the backup is named; keep imports nothing, add puts it beside", async () => {
    const listed = await createRunnableExchange(newExchange());
    const bytes = backupOf(listed);
    await persistManagedExchangeRotation(listed.id, listed.sharedSecret, {
      sharedSecret: generateSharedSecret(),
      expires: null,
    });
    const rotated = await getManagedExchange(listed.id);
    app.render(createElement(SavedExchanges));
    await expect
      .element(page.getByRole("button", { name: "Import a file" }))
      .toBeInTheDocument();

    await chooseIn(LIST_IMPORT, bytes);
    await expect
      .element(page.getByText(LIVE_COPY_IMPORT_TITLE, { exact: true }))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText('"Riverbend quarterly" has this backup\'s terms', {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    expect(await listManagedExchanges()).toEqual([rotated]);

    await page.getByRole("button", { name: "Keep saved copy" }).click();
    expect(
      page.getByText(LIVE_COPY_IMPORT_TITLE, { exact: true }).query(),
    ).toBeNull();
    expect(await listManagedExchanges()).toEqual([rotated]);

    await chooseIn(LIST_IMPORT, bytes);
    await page.getByRole("button", { name: LIVE_COPY_IMPORT_CONFIRM }).click();
    await expect
      .poll(async () => (await listManagedExchanges()).length)
      .toBe(2);
    expect(await getManagedExchange(listed.id)).toEqual(rotated);
  });

  test("two copies with the backup's terms are named together; one confirm adds it beside both", async () => {
    const listed = await createRunnableExchange(newExchange());
    const bytes = backupOf(listed);
    await persistManagedExchangeRotation(listed.id, listed.sharedSecret, {
      sharedSecret: generateSharedSecret(),
      expires: null,
    });
    const second = await createRunnableExchange(
      newExchange({ label: "Riverbend again" }),
    );
    const before = await listManagedExchanges();
    app.render(createElement(SavedExchanges));
    await expect
      .element(page.getByRole("button", { name: "Import a file" }))
      .toBeInTheDocument();

    await chooseIn(LIST_IMPORT, bytes);
    await expect
      .element(page.getByText(LIVE_COPY_IMPORT_TITLE, { exact: true }))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("2 saved exchanges", { exact: false }))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByRole("button", { name: 'Replace "Riverbend quarterly"' }),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: 'Replace "Riverbend again"' }))
      .toBeInTheDocument();

    await page.getByRole("button", { name: "Keep saved copies" }).click();
    expect(
      page.getByText(LIVE_COPY_IMPORT_TITLE, { exact: true }).query(),
    ).toBeNull();
    expect(await listManagedExchanges()).toEqual(before);

    await chooseIn(LIST_IMPORT, bytes);
    await page.getByRole("button", { name: LIVE_COPY_IMPORT_CONFIRM }).click();
    await expect
      .poll(async () => (await listManagedExchanges()).length)
      .toBe(3);
    expect(
      page.getByText(LIVE_COPY_IMPORT_TITLE, { exact: true }).query(),
    ).toBeNull();
    expect(await getManagedExchange(listed.id)).toEqual(
      before.find(({ id }) => id === listed.id),
    );
    expect(await getManagedExchange(second.id)).toEqual(second);
  });
});

describe("saved list route: an alcove.yaml imports with the .alcove.key beside it", () => {
  /** Choose `files` in the import control's file input, as one pick. */
  async function chooseFiles(
    files: Array<{ bytes: string; name: string }>,
  ): Promise<void> {
    await userEvent.upload(
      page.elementLocator(
        document.querySelector('input[type="file"][multiple]') as HTMLElement,
      ),
      files.map(({ bytes, name }) => new File([bytes], name)),
    );
  }

  /** The two files the app's own command-line export writes for a record that
   * is not stored here. */
  function exportedPair(): {
    configuration: string;
    key: string;
    sharedSecret: string;
  } {
    const record = runnableManagedExchangeOrRefuse(
      buildManagedExchangeRecord(
        newExchange({ label: "Exported", side: "acceptor" }),
      ),
    );
    const exported = composeManagedCronExport(record);
    return {
      configuration: exported.config.text,
      key: exported.key.text,
      sharedSecret: record.sharedSecret,
    };
  }

  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    fetchSpy = vi.spyOn(window, "fetch");
  });

  afterEach(() => {
    fetchSpy.mockRestore();
    importOverride = undefined;
  });

  /** Whether any request this page made held `secret` in its address or body. */
  function anyRequestHeld(secret: string): boolean {
    return fetchSpy.mock.calls.some((call: Array<unknown>) =>
      call.some((argument) => {
        if (typeof argument === "string") return argument.includes(secret);
        if (argument instanceof URL || argument instanceof Request)
          return argument.toString().includes(secret);
        const body = (argument as RequestInit | undefined)?.body;
        return typeof body === "string" && body.includes(secret);
      }),
    );
  }

  test("the pair lands as an exchange that runs here, and the page says so", async () => {
    await createRunnableExchange(newExchange());
    const { configuration, key, sharedSecret } = exportedPair();
    app.render(createElement(SavedExchanges));
    await expect
      .element(page.getByRole("button", { name: "Import a file" }))
      .toBeInTheDocument();

    await chooseFiles([
      { bytes: configuration, name: "alcove.yaml" },
      { bytes: key, name: ".alcove.key" },
    ]);

    await expect
      .element(page.getByText(PAIR_IMPORTED_NOTICE.title, { exact: true }))
      .toBeInTheDocument();
    const stored = await listManagedExchanges();
    const imported = stored.filter(
      (record) => record.sharedSecret === sharedSecret,
    );
    expect(imported).toHaveLength(1);
    expect(runnableManagedExchange(imported[0])).toBe(true);
    expect(document.body.innerHTML).not.toContain(sharedSecret);
    expect(anyRequestHeld(sharedSecret)).toBe(false);
  });

  test("a relay's long host is shown to its end, at every width", async () => {
    const { configuration, key } = exportedPair();
    const end = ".relay.example.org";
    app.render(createElement(SavedExchanges));
    await expect
      .element(page.getByRole("button", { name: "Import a file" }))
      .toBeInTheDocument();

    await chooseFiles([
      {
        bytes: configuration.replace(
          "connection:\n",
          `connection:\n  turn:\n    - url: turn:${"a".repeat(600)}${end}\n`,
        ),
        name: "alcove.yaml",
      },
      { bytes: key, name: ".alcove.key" },
    ]);

    const line = page.getByText(end);
    await expect.element(line).toBeInTheDocument();
    const alert = line.element().closest(".mantine-Alert-root");
    if (alert === null) throw new Error("the line is in no alert");
    await expectLayoutHolds(alert);
  });

  test("a key file with a misspelled expires is refused naming the fields and no value, and nothing is imported", async () => {
    await createRunnableExchange(newExchange());
    const { configuration, sharedSecret } = exportedPair();
    const misspelledBound = "2031-06-30T00:00:00.000Z";
    app.render(createElement(SavedExchanges));
    await expect
      .element(page.getByRole("button", { name: "Import a file" }))
      .toBeInTheDocument();

    await chooseFiles([
      { bytes: configuration, name: "alcove.yaml" },
      {
        bytes: JSON.stringify({
          sharedSecret,
          expiry: misspelledBound,
          expire: sharedSecret,
        }),
        name: ".alcove.key",
      },
    ]);

    await expect
      .element(
        page.getByText(
          'The key file has the fields "expiry", "expire", which this ' +
            "version of Alcove does not read",
          { exact: false },
        ),
      )
      .toBeInTheDocument();
    const imported = (await listManagedExchanges()).filter(
      (record) => record.sharedSecret === sharedSecret,
    );
    expect(imported).toHaveLength(0);
    expect(document.body.innerHTML).not.toContain(sharedSecret);
    expect(document.body.innerHTML).not.toContain(misspelledBound);
  });

  test.each([
    { path: "the pair", withKey: true },
    { path: "the configuration alone", withKey: false },
  ])(
    "while $path imports, the control is withheld and a second pick starts nothing",
    async ({ withKey }) => {
      await createRunnableExchange(newExchange());
      const { configuration, key } = exportedPair();
      let calls = 0;
      let settle: (() => void) | undefined;
      importOverride = () => {
        calls += 1;
        return new Promise<never>((_resolve, reject) => {
          settle = () => reject(new Error("held"));
        });
      };
      const files = [
        { bytes: configuration, name: "alcove.yaml" },
        ...(withKey ? [{ bytes: key, name: ".alcove.key" }] : []),
      ];
      app.render(createElement(SavedExchanges));
      const control = page.getByRole("button", {
        name: "Import a file",
      });
      await expect.element(control).toBeEnabled();

      await chooseFiles(files);
      await expect.poll(() => calls).toBe(1);
      await expect.element(control).toBeDisabled();

      await chooseFiles(files);
      expect(calls).toBe(1);

      settle?.();
      await expect.element(control).toBeEnabled();
      expect(calls).toBe(1);
    },
  );

  test("the configuration alone still lands as a configuration only", async () => {
    await createRunnableExchange(newExchange());
    const { configuration } = exportedPair();
    app.render(createElement(SavedExchanges));
    await expect
      .element(page.getByRole("button", { name: "Import a file" }))
      .toBeInTheDocument();

    await chooseFiles([{ bytes: configuration, name: "alcove.yaml" }]);

    await expect
      .poll(async () => (await listManagedExchanges()).length)
      .toBe(2);
    const imported = (await listManagedExchanges()).filter(
      (record) => record.sharedSecret === undefined,
    );
    expect(imported).toHaveLength(1);
    expect(page.getByText(PAIR_IMPORTED_NOTICE.title).query()).toBeNull();
  });

  test("a configuration alone with a fixed relay sign-in lands, and the notice names what was left out", async () => {
    const { configuration } = exportedPair();
    const credential = "fixed-credential-not-shown";
    app.render(createElement(SavedExchanges));
    await expect
      .element(page.getByRole("button", { name: "Import a file" }))
      .toBeInTheDocument();

    await chooseFiles([
      {
        bytes: configuration.replace(
          "connection:\n",
          "connection:\n  turn:\n    - url: turn:fixed.example.org\n" +
            `      username: operator\n      credential: ${credential}\n`,
        ),
        name: "alcove.yaml",
      },
    ]);

    await expect
      .element(page.getByText("entry 1 in connection.turn", { exact: false }))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Open this exchange" }))
      .toBeInTheDocument();
    const stored = await listManagedExchanges();
    expect(stored).toHaveLength(1);
    expect(JSON.stringify(stored)).not.toContain(credential);
    expect(document.body.innerHTML).not.toContain(credential);
  });

  test("a malformed key file is refused by what is wrong, showing and storing nothing of it", async () => {
    const listed = await createRunnableExchange(newExchange());
    const { configuration, sharedSecret } = exportedPair();
    app.render(createElement(SavedExchanges));
    await expect
      .element(page.getByRole("button", { name: "Import a file" }))
      .toBeInTheDocument();

    await chooseFiles([
      { bytes: configuration, name: "alcove.yaml" },
      {
        bytes: JSON.stringify({ sharedSecret, expires: sharedSecret }),
        name: ".alcove.key",
      },
    ]);

    await expect
      .element(
        page.getByText("its expires is not a date and time", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain(sharedSecret);
    expect((await listManagedExchanges()).map((entry) => entry.id)).toEqual([
      listed.id,
    ]);
    expect(anyRequestHeld(sharedSecret)).toBe(false);
  });

  test("a key file chosen alone is refused before it is read", async () => {
    const listed = await createRunnableExchange(newExchange());
    const { key, sharedSecret } = exportedPair();
    app.render(createElement(SavedExchanges));
    await expect
      .element(page.getByRole("button", { name: "Import a file" }))
      .toBeInTheDocument();

    await chooseFiles([{ bytes: key, name: ".alcove.key" }]);

    await expect
      .element(page.getByText(KEY_FILE_ALONE_REASON))
      .toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain(sharedSecret);
    expect((await listManagedExchanges()).map((entry) => entry.id)).toEqual([
      listed.id,
    ]);
  });

  test("a pair whose exchange already runs here is refused, naming it", async () => {
    const listed = await createRunnableExchange(
      newExchange({ label: "Riverbend quarterly" }),
    );
    const exported = composeManagedCronExport(listed);
    app.render(createElement(SavedExchanges));
    await expect
      .element(page.getByRole("button", { name: "Import a file" }))
      .toBeInTheDocument();

    await chooseFiles([
      { bytes: exported.config.text, name: "alcove.yaml" },
      { bytes: exported.key.text, name: "alcove.key" },
    ]);

    await expect
      .element(page.getByText(ALREADY_HELD_IMPORT_TITLE, { exact: true }))
      .toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain(listed.sharedSecret);
    expect(await listManagedExchanges()).toHaveLength(1);
  });

  test("a pair that may belong to a stored exchange asks first, as information", async () => {
    const listed = await createRunnableExchange(
      newExchange({ label: "Riverbend quarterly" }),
    );
    const exported = composeManagedCronExport(
      runnableManagedExchangeOrRefuse({
        ...listed,
        sharedSecret: generateSharedSecret(),
      }),
    );
    app.render(createElement(SavedExchanges));
    await expect
      .element(page.getByRole("button", { name: "Import a file" }))
      .toBeInTheDocument();

    await chooseFiles([
      { bytes: exported.config.text, name: "alcove.yaml" },
      { bytes: exported.key.text, name: "alcove.key" },
    ]);

    const title = page.getByText(STORED_COPY_IMPORT_TITLE, { exact: true });
    await expect.element(title).toBeInTheDocument();
    // Nothing is imported until it is answered, so the question is information.
    expect(alertStatus(title.element())).toBe("info");
    expect(await listManagedExchanges()).toEqual([listed]);
  });
});

describe("saved list route: what is spoken of an import that stops with a notice", () => {
  test("that it was imported, and the exchange's name", async () => {
    app.render(createElement(SavedExchanges));
    await expect
      .element(page.getByRole("button", { name: "Import a file" }))
      .toBeInTheDocument();
    const exported = composeManagedCronExport(
      runnableManagedExchangeOrRefuse(
        buildManagedExchangeRecord(newExchange()),
      ),
    );
    const status = listenForStatus();
    await userEvent.upload(
      page.elementLocator(
        document.querySelector('input[type="file"][multiple]') as HTMLElement,
      ),
      [
        new File([exported.config.text], "alcove.yaml"),
        new File([exported.key.text], ".alcove.key"),
      ],
    );
    const [imported] = await vi.waitFor(async () => {
      const records = await listManagedExchanges();
      expect(records).toHaveLength(1);
      return records;
    });
    await expect
      .poll(() => status.heard().join("\n"))
      .toContain(
        imported.label === ""
          ? "The exchange was imported."
          : `Imported "${imported.label}".`,
      );
    status.stop();
  });
});

describe("saved list route: a pair that signs asks for its signing identity", () => {
  const PARTNER_PIN = `${"P".repeat(42)}A`;

  afterEach(async () => {
    for (const entry of await listSigningIdentities())
      await deleteSigningIdentity(
        entry.kind === "usable"
          ? entry.identity.fingerprint
          : entry.storedUnder,
      );
  });

  /** The two files a command-line party signing as "County Health Dept"
   * holds, pinning {@link PARTNER_PIN}. */
  async function signingPair(): Promise<{
    configuration: string;
    key: string;
    sharedSecret: string;
  }> {
    const own = await generateSigningIdentity("County Health Dept");
    const record = runnableManagedExchangeOrRefuse(
      buildManagedExchangeRecord(
        newExchange({
          label: "Exported",
          side: "acceptor",
          exchangeFile: composeManagedExchangeFile({
            connection: { channel: "webrtc", host: "signaling.example.org" },
            linkageTerms,
            signing: { mode: "certificate", partnerFingerprint: PARTNER_PIN },
          }),
          signingIdentity: {
            kind: "browser",
            fingerprint: await computeCertificateFingerprint(own.certificate),
          },
        }),
      ),
    );
    const exported = composeManagedCronExport(record);
    return {
      configuration: exported.config.text,
      key: exported.key.text,
      sharedSecret: record.sharedSecret,
    };
  }

  async function choosePair(configuration: string, key: string) {
    await expect
      .element(page.getByRole("button", { name: "Import a file" }))
      .toBeInTheDocument();
    await userEvent.upload(
      page.elementLocator(
        document.querySelector('input[type="file"][multiple]') as HTMLElement,
      ),
      [
        new File([configuration], "alcove.yaml"),
        new File([key], ".alcove.key"),
      ],
    );
    await expect
      .element(page.getByText(SIGNING_IDENTITY_IMPORT_TITLE, { exact: true }))
      .toBeInTheDocument();
  }

  async function loadIdentityFile(name: string): Promise<string> {
    const identity = await generateSigningIdentity(name);
    await userEvent.upload(
      page.elementLocator(
        document.querySelector(
          'input[type="file"][accept="application/json,.json"]',
        ) as HTMLElement,
      ),
      new File([serializeSigningIdentity(identity)], "identity.json"),
    );
    return await computeCertificateFingerprint(identity.certificate);
  }

  test("loading the identity file lands the pair, signing with it under the configuration's pin", async () => {
    const { configuration, key, sharedSecret } = await signingPair();
    app.render(createElement(SavedExchanges));
    await choosePair(configuration, key);
    expect(await listManagedExchanges()).toHaveLength(0);

    const fingerprint = await loadIdentityFile("County Health Dept");

    await expect
      .element(page.getByText(PAIR_IMPORTED_NOTICE.title, { exact: true }))
      .toBeInTheDocument();
    await expect
      .element(page.getByText(fingerprint, { exact: false }))
      .toBeInTheDocument();
    const [stored] = await listManagedExchanges();
    expect(stored.sharedSecret).toBe(sharedSecret);
    expect(stored.signingIdentity).toEqual({ kind: "browser", fingerprint });
    expect(stored.exchangeFile.signing?.partnerFingerprint).toBe(PARTNER_PIN);
    expect(runnableManagedExchange(stored)).toBe(true);
  });

  test("an identity file for another party is refused, and nothing is imported or stored", async () => {
    const { configuration, key } = await signingPair();
    app.render(createElement(SavedExchanges));
    await choosePair(configuration, key);

    await loadIdentityFile("Riverbend Clinic");

    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent(
        'This file\'s key signs as "Riverbend Clinic", not "County ' +
          'Health Dept". Load the signing key file for "County Health Dept".',
      );
    await expect
      .element(page.getByText(SIGNING_IDENTITY_IMPORT_TITLE, { exact: true }))
      .toBeInTheDocument();
    expect(await listManagedExchanges()).toHaveLength(0);
    expect(await listSigningIdentities()).toEqual([]);
  });

  test("an identity this browser holds for the party is offered, and choosing it lands the pair", async () => {
    const { identity } = await loadSigningIdentityFile(
      serializeSigningIdentity(
        await generateSigningIdentity("County Health Dept"),
      ),
    );
    await loadSigningIdentityFile(
      serializeSigningIdentity(
        await generateSigningIdentity("Riverbend Clinic"),
      ),
    );
    const { configuration, key } = await signingPair();
    app.render(createElement(SavedExchanges));
    await choosePair(configuration, key);

    const offered = page.getByRole("button", { name: /^Use key / });
    await expect.element(offered).toBeInTheDocument();
    expect(offered.all()).toHaveLength(1);
    await userEvent.click(offered);

    await expect
      .element(page.getByText(PAIR_IMPORTED_NOTICE.title, { exact: true }))
      .toBeInTheDocument();
    const [stored] = await listManagedExchanges();
    expect(stored.signingIdentity).toEqual({
      kind: "browser",
      fingerprint: identity.fingerprint,
    });
  });
});

describe("saved list route: a pair over SFTP asks for its relay and side", () => {
  const FILE_RELAY = "wss://relay.example.org/sftp";
  const SETTING_RELAY = "wss://own-relay.example.org/sftp";

  afterEach(() => {
    writeSftpRelaySetting(undefined);
  });

  /** The two files a command-line party holds for an SFTP exchange whose
   * credential is a file on its own machine, the configuration naming
   * {@link FILE_RELAY} as its `sftp_relay` where `withRelay`. */
  function sftpPair(withRelay: boolean): {
    configuration: string;
    key: string;
  } {
    const record = runnableManagedExchangeOrRefuse(
      buildManagedExchangeRecord(
        newExchange({
          label: "Exported",
          side: "acceptor",
          exchangeFile: assembleExchangeSpec({
            connection: {
              channel: "sftp",
              server: {
                host: "sftp.example.org",
                path: "/exchange",
                username: "riverbend",
                privateKey: "@~/.ssh/id_alcove",
              },
            },
            linkageTerms,
          }),
          sftpRelayUrl: FILE_RELAY,
        }),
      ),
    );
    const exported = composeManagedCronExport(record);
    const configuration = exported.config.text;
    expect(configuration).toContain(`sftp_relay: ${FILE_RELAY}`);
    return {
      configuration: withRelay
        ? configuration
        : configuration.replace(/^ *sftp_relay: .*\n/m, ""),
      key: exported.key.text,
    };
  }

  async function choosePair(configuration: string, key: string) {
    await expect
      .element(page.getByRole("button", { name: "Import a file" }))
      .toBeInTheDocument();
    await userEvent.upload(
      page.elementLocator(
        document.querySelector('input[type="file"][multiple]') as HTMLElement,
      ),
      [
        new File([configuration], "alcove.yaml"),
        new File([key], ".alcove.key"),
      ],
    );
    await expect
      .element(page.getByText(SFTP_RELAY_IMPORT_TITLE, { exact: true }))
      .toBeInTheDocument();
  }

  const relayField = () => page.getByLabelText("SFTP relay url");

  test("pre-fills the file's relay, and the answer lands the pair over it as the side chosen", async () => {
    writeSftpRelaySetting(SETTING_RELAY);
    const { configuration, key } = sftpPair(true);
    app.render(createElement(SavedExchanges));
    await choosePair(configuration, key);
    expect(await listManagedExchanges()).toHaveLength(0);

    await expect.element(relayField()).toHaveValue(FILE_RELAY);
    await userEvent.click(page.getByLabelText(SIDE_LABELS.inviter));
    await userEvent.click(
      page.getByRole("button", { name: "Import exchange" }),
    );

    await expect
      .element(page.getByText(PAIR_IMPORTED_NOTICE.title, { exact: true }))
      .toBeInTheDocument();
    const [stored] = await listManagedExchanges();
    expect(stored.sftpRelayUrl).toBe(FILE_RELAY);
    expect(stored.side).toBe("inviter");
    expect(stored.exchangeFile.connection).toMatchObject({
      channel: "sftp",
      server: { privateKey: "@~/.ssh/id_alcove" },
    });
    expect(await storedSignIn(stored.id)).toBeUndefined();
  });

  test("pre-fills this browser's relay setting where the file names none", async () => {
    writeSftpRelaySetting(SETTING_RELAY);
    const { configuration, key } = sftpPair(false);
    app.render(createElement(SavedExchanges));
    await choosePair(configuration, key);

    await expect.element(relayField()).toHaveValue(SETTING_RELAY);
    await userEvent.click(page.getByLabelText(SIDE_LABELS.acceptor));
    await userEvent.click(
      page.getByRole("button", { name: "Import exchange" }),
    );

    await expect
      .element(page.getByText(PAIR_IMPORTED_NOTICE.title, { exact: true }))
      .toBeInTheDocument();
    const [stored] = await listManagedExchanges();
    expect(stored.sftpRelayUrl).toBe(SETTING_RELAY);
    expect(stored.side).toBe("acceptor");
  });

  test("with neither, does not finish without a relay and a side", async () => {
    const { configuration, key } = sftpPair(false);
    app.render(createElement(SavedExchanges));
    await choosePair(configuration, key);

    await expect.element(relayField()).toHaveValue("");
    await userEvent.click(
      page.getByRole("button", { name: "Import exchange" }),
    );

    await expect
      .element(page.getByText(SFTP_RELAY_BLANK_SAVE))
      .toBeInTheDocument();
    await expect
      .element(page.getByText(SFTP_SIDE_MISSING, { exact: true }))
      .toBeInTheDocument();
    await userEvent.fill(relayField(), "ws://relay.example.org/sftp");
    await userEvent.click(page.getByLabelText(SIDE_LABELS.inviter));
    await userEvent.click(
      page.getByRole("button", { name: "Import exchange" }),
    );
    await expect
      .element(page.getByText(/must start with wss:\/\//))
      .toBeInTheDocument();
    expect(await listManagedExchanges()).toHaveLength(0);
  });
});

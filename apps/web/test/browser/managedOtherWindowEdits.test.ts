/// <reference types="@vitest/browser-playwright/context" />
/// <reference types="vite/client" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import { page } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  TURN_PROVIDER_KEY_ID_LABEL,
  TURN_PROVIDER_TOKEN_LABEL,
} from "@psi/transport/providerTurn";
import {
  clearManagedExchanges,
  createManagedExchange,
  getManagedExchange,
  recordManagedExchangeLastRun,
  updateManagedExchangeLocalFields,
} from "@psi/managed/managedExchangeStore";
import { ManagedRunSurface } from "@recurring/ManagedRunSurface";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { managedAllowedRelays } from "@psi/managed/managedExchangeRecord";

import { createAppMount } from "./renderApp";
import { openSections } from "./savedExchangeSections";

import type * as ManagedExchangeStore from "@psi/managed/managedExchangeStore";
import type {
  ManagedExchangeRecord,
  ManagedExchangeSchedule,
} from "@psi/managed/managedExchangeRecord";
import type { ManagedExchangeLocalEdits } from "@psi/managed/managedRecordLocalEdits";

// The exchange's page left open while another window saves the same exchange:
// what a save here writes over what the other window stored.

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

// While `writesHeld` is set, a write of the page's waits for it, so a test can
// type while a save is running. `tokensSent` holds the API token each write was
// handed.
let writesHeld: Promise<void> | undefined;
const tokensSent: Array<string | undefined> = [];
vi.mock("@psi/managed/managedExchangeStore", async (importOriginal) => {
  const actual = await importOriginal<typeof ManagedExchangeStore>();
  const update: typeof updateManagedExchangeLocalFields = async (
    id,
    edits,
    turnProviderToken,
  ) => {
    tokensSent.push(turnProviderToken);
    await writesHeld;
    return actual.updateManagedExchangeLocalFields(
      id,
      edits,
      turnProviderToken,
    );
  };
  return { ...actual, updateManagedExchangeLocalFields: update };
});

const app = createAppMount();

beforeEach(clearManagedExchanges);

afterEach(async () => {
  app.unmount();
  await clearManagedExchanges();
});

const ANCHOR = new Date(2026, 7, 4, 9, 0, 0, 0).toISOString();
const daily: ManagedExchangeSchedule = {
  anchor: ANCHOR,
  intervalDays: 1,
  windowSeconds: 10_800,
  nextWindow: ANCHOR,
  consecutiveMisses: 0,
};
const TURN = "turn:own.example.org";
const STUN = "stun:own.example.org";

async function openPage(edits: ManagedExchangeLocalEdits = {}) {
  const { id } = await createManagedExchange({
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: {
        channel: "webrtc",
        host: "signaling.example.org",
        port: 3000,
        path: "/api/",
      },
      linkageTerms: getDefaultLinkageTerms("County Health Dept"),
      allowedRelays: ["relay.example.org"],
    }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
  });
  await updateManagedExchangeLocalFields(id, edits);
  app.render(createElement(ManagedRunSurface, { id }));
  await openSections(
    edits.schedule === undefined ? "Set up a schedule" : "Change the schedule",
    "Connection settings",
    "Local settings",
  );
  return id;
}

const textbox = (name: string) => page.getByRole("textbox", { name });
const every = () => page.getByLabelText("A window opens every (days)");
const wide = () => page.getByLabelText("Each window stays open (hours)");
const scheduleBox = () =>
  page.getByRole("checkbox", {
    name: "Run this exchange on an agreed schedule",
  });

/** Bring this window back to the front and wait for the page's new reading of
 * the store. */
async function returnHere(id: string): Promise<void> {
  await recordManagedExchangeLastRun(
    id,
    { at: new Date().toISOString(), outcome: "missed" },
    Date.now(),
  );
  window.dispatchEvent(new Event("focus"));
  await expect
    .element(page.getByText("Partner did not arrive").first())
    .toBeInTheDocument();
}

async function saveSettings(): Promise<void> {
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect.element(page.getByText("Settings saved.")).toBeInTheDocument();
}

async function saveSchedule(): Promise<void> {
  await page.getByRole("button", { name: "Save schedule" }).click();
  await expect.element(page.getByText("Schedule saved.")).toBeInTheDocument();
}

async function saveConnection(): Promise<void> {
  await page.getByRole("button", { name: "Save connection settings" }).click();
  await expect
    .element(page.getByText("Connection settings saved."))
    .toBeInTheDocument();
}

interface OtherWindowCase {
  /** What the exchange holds as the page opens. */
  before?: ManagedExchangeLocalEdits;
  /** What the other window saves. */
  elsewhere: ManagedExchangeLocalEdits;
  /** Type into another field here. */
  type: () => Promise<void>;
  save: () => Promise<void>;
  /** What the other window's save left, as the store holds it. */
  kept: (record: ManagedExchangeRecord) => unknown;
  value: unknown;
  /** What the save here wrote. */
  written: (record: ManagedExchangeRecord) => unknown;
  typed: unknown;
}

const typeLabel = {
  type: () => textbox("Label").fill("Riverbend monthly"),
  save: saveSettings,
  written: (record: ManagedExchangeRecord) => record.label,
  typed: "Riverbend monthly",
};
const typeStun = {
  type: async () => {
    await page.getByRole("button", { name: /^(Set a|Change) relay$/ }).click();
    await textbox("STUN server urls").fill(STUN);
  },
  save: saveConnection,
  written: (record: ManagedExchangeRecord) => record.ownRelay?.stun,
  typed: [STUN],
};
const server = (record: ManagedExchangeRecord) =>
  record.exchangeFile.connection.channel === "webrtc"
    ? record.exchangeFile.connection.server.host
    : undefined;

const CASES: Record<string, OtherWindowCase> = {
  "the label": {
    elsewhere: { label: "Lakeside" },
    type: () => textbox("Retention note").fill("Ours"),
    save: saveSettings,
    kept: (record) => record.label,
    value: "Lakeside",
    written: (record) => record.exchangeFile.retentionDisposition,
    typed: "Ours",
  },
  "a schedule turned on": {
    elsewhere: { schedule: daily },
    ...typeLabel,
    kept: (record) => record.schedule,
    value: daily,
  },
  "a schedule turned off": {
    before: { schedule: daily },
    elsewhere: { schedule: null },
    ...typeLabel,
    kept: (record) => record.schedule,
    value: undefined,
  },
  "a schedule turned off, over a cadence typed here": {
    before: { schedule: daily },
    elsewhere: { schedule: null },
    ...typeLabel,
    type: async () => {
      await typeLabel.type();
      await every().fill("14");
    },
    save: async () => {
      await saveSchedule();
      await saveSettings();
    },
    kept: (record) => record.schedule,
    value: undefined,
  },
  "the cadence": {
    before: { schedule: daily },
    elsewhere: { schedule: { ...daily, intervalDays: 7 } },
    ...typeLabel,
    kept: (record) => record.schedule?.intervalDays,
    value: 7,
  },
  "one field of the cadence, over another typed here": {
    before: { schedule: daily },
    elsewhere: { schedule: { ...daily, intervalDays: 7 } },
    type: () => wide().fill("5"),
    save: saveSchedule,
    kept: (record) => record.schedule?.intervalDays,
    value: 7,
    written: (record) => record.schedule?.windowSeconds,
    typed: 5 * 3600,
  },
  "the retention note": {
    elsewhere: { retentionDisposition: "Theirs" },
    ...typeLabel,
    kept: (record) => record.exchangeFile.retentionDisposition,
    value: "Theirs",
  },
  "the allowed relays": {
    elsewhere: { allowedRelays: ["other.example.org"] },
    ...typeLabel,
    kept: (record) => managedAllowedRelays(record.exchangeFile),
    value: ["other.example.org"],
  },
  "the token age": {
    elsewhere: { tokenMaxAgeDays: 30 },
    ...typeLabel,
    kept: (record) => record.tokenMaxAgeDays,
    value: 30,
  },
  "the coordination server": {
    elsewhere: {
      signalingServer: { host: "other.example.org", port: 9000, path: "/s/" },
    },
    ...typeStun,
    kept: server,
    value: "other.example.org",
  },
  "the relay addresses": {
    before: { ownRelay: { turn: ["turn:first.example.org"], stun: [] } },
    elsewhere: { ownRelay: { turn: [TURN], stun: [] } },
    ...typeStun,
    kept: (record) => record.ownRelay?.turn,
    value: [TURN],
  },
  "the relay addresses, over a server typed here": {
    elsewhere: { ownRelay: { turn: [TURN], stun: [] } },
    type: () =>
      textbox("Coordination server").fill(
        `${window.location.protocol === "https:" ? "wss" : "ws"}://typed.example.org/api/`,
      ),
    save: saveConnection,
    kept: (record) => record.ownRelay,
    value: { turn: [TURN], stun: [] },
    written: server,
    typed: "typed.example.org",
  },
};

describe("a save of another field here keeps what another window saved", () => {
  describe.each(Object.entries(CASES))("%s", (_name, change) => {
    async function saveHere(id: string): Promise<void> {
      await change.save();
      const record = await getManagedExchange(id);
      if (record === undefined) throw new Error("the exchange is gone");
      expect(change.kept(record)).toEqual(change.value);
      expect(change.written(record)).toEqual(change.typed);
    }

    test("before the page has read it", async () => {
      const id = await openPage(change.before);
      await change.type();
      await updateManagedExchangeLocalFields(id, change.elsewhere);
      await saveHere(id);
    });

    test("typed before the page reads it, saved after", async () => {
      const id = await openPage(change.before);
      await change.type();
      await updateManagedExchangeLocalFields(id, change.elsewhere);
      await returnHere(id);
      await saveHere(id);
    });

    if (!_name.includes("cadence"))
      test("typed after the page reads it", async () => {
        const id = await openPage(change.before);
        await updateManagedExchangeLocalFields(id, change.elsewhere);
        await returnHere(id);
        await change.type();
        await saveHere(id);
      });
  });
});

describe("a form nothing was changed in", () => {
  test("takes what another window saved", async () => {
    const id = await openPage({ schedule: daily });
    await textbox("Label").fill("Typed");
    await textbox("Label").fill("Riverbend quarterly");
    await updateManagedExchangeLocalFields(id, {
      label: "Lakeside",
      schedule: { ...daily, intervalDays: 7 },
      retentionDisposition: "Theirs",
      signalingServer: { host: "other.example.org", port: 9000, path: "/s/" },
    });
    await returnHere(id);

    await expect.element(textbox("Label")).toHaveValue("Lakeside");
    await expect.element(every()).toHaveValue("7");
    await expect.element(textbox("Retention note")).toHaveValue("Theirs");
    expect(
      (textbox("Coordination server").element() as HTMLInputElement).value,
    ).toContain("other.example.org:9000/s/");
  });

  test("takes a schedule another window turned on after a save here", async () => {
    const id = await openPage();
    await textbox("Label").fill("Riverbend monthly");
    await saveSettings();
    await expect.element(scheduleBox()).not.toBeChecked();
    await updateManagedExchangeLocalFields(id, { schedule: daily });
    await returnHere(id);

    await expect.element(scheduleBox()).toBeChecked();
    await expect.element(every()).toHaveValue("1");
  });
});

describe("a field both windows changed", () => {
  test("is the last save's", async () => {
    const id = await openPage({
      schedule: daily,
      ownRelay: { turn: [TURN], stun: ["stun:first.example.org"] },
    });
    await textbox("Label").fill("Riverbend monthly");
    await every().fill("14");
    await typeStun.type();
    await updateManagedExchangeLocalFields(id, {
      label: "Lakeside",
      schedule: { ...daily, intervalDays: 7 },
      ownRelay: { turn: [TURN], stun: ["stun:other.example.org"] },
    });
    await returnHere(id);
    await saveSettings();
    await saveSchedule();
    await saveConnection();

    expect(await getManagedExchange(id)).toMatchObject({
      label: "Riverbend monthly",
      schedule: { intervalDays: 14 },
      ownRelay: { turn: [TURN], stun: [STUN] },
    });
  });

  test("is this window's schedule where both turned it on", async () => {
    const id = await openPage();
    await scheduleBox().click();
    await every().fill("14");
    await updateManagedExchangeLocalFields(id, { schedule: daily });
    await returnHere(id);
    await saveSchedule();

    expect((await getManagedExchange(id))?.schedule?.intervalDays).toBe(14);
  });
});

describe("typing while a save runs", () => {
  const keyId = () => page.getByLabelText(TURN_PROVIDER_KEY_ID_LABEL);
  const token = () => page.getByLabelText(TURN_PROVIDER_TOKEN_LABEL);
  const TOKEN = "a".repeat(40);

  /** Save with `save`, `type` while the write is under way, then let it land. */
  async function typeDuring(
    save: () => Promise<void>,
    type: () => Promise<void>,
  ): Promise<void> {
    let land = (): void => undefined;
    writesHeld = new Promise((resolve) => {
      land = resolve;
    });
    const sent = tokensSent.length;
    try {
      const saved = save();
      await vi.waitFor(() => expect(tokensSent.length).toBeGreaterThan(sent));
      await type();
      land();
      await saved;
    } finally {
      land();
      writesHeld = undefined;
    }
  }

  test("a later save writes what was typed, and not again what the first saved", async () => {
    const id = await openPage({ schedule: daily });
    await textbox("Label").fill("Riverbend monthly");
    await every().fill("14");
    await typeDuring(saveSettings, () =>
      textbox("Retention note").fill("Ours"),
    );
    await typeDuring(saveSchedule, () => wide().fill("5"));
    await expect.element(textbox("Retention note")).toHaveValue("Ours");
    await expect.element(wide()).toHaveValue("5");

    await updateManagedExchangeLocalFields(id, {
      label: "Lakeside",
      schedule: { ...daily, intervalDays: 7 },
    });
    await saveSettings();
    await saveSchedule();
    await vi.waitFor(async () =>
      expect(await getManagedExchange(id)).toMatchObject({
        label: "Lakeside",
        schedule: { intervalDays: 7, windowSeconds: 5 * 3600 },
        exchangeFile: { retentionDisposition: "Ours" },
      }),
    );
  });

  test("a field typed back to its old value stays typed", async () => {
    const id = await openPage();
    await textbox("Label").fill("Riverbend monthly");
    await typeDuring(saveSettings, () =>
      textbox("Label").fill("Riverbend quarterly"),
    );
    await expect.element(textbox("Label")).toHaveValue("Riverbend quarterly");
    expect((await getManagedExchange(id))?.label).toBe("Riverbend monthly");

    await saveSettings();
    await vi.waitFor(async () =>
      expect((await getManagedExchange(id))?.label).toBe("Riverbend quarterly"),
    );
  });

  test("the saved API token leaves the form and is not sent again", async () => {
    await openPage();
    await page.getByRole("button", { name: "Set a relay" }).click();
    await keyId().fill("key-a");
    await token().fill(TOKEN);
    await typeDuring(saveConnection, () =>
      textbox("STUN server urls").fill(STUN),
    );
    await expect.element(token()).toHaveValue("");
    await expect.element(textbox("STUN server urls")).toHaveValue(STUN);
    expect(tokensSent.at(-1)).toBe(TOKEN);

    await typeDuring(saveConnection, () => Promise.resolve());
    expect(tokensSent.at(-1)).toBeUndefined();
  });

  test("an API token typed while the save runs stays in the form", async () => {
    await openPage();
    await page.getByRole("button", { name: "Set a relay" }).click();
    await keyId().fill("key-a");
    await token().fill(TOKEN);
    const later = "b".repeat(40);
    await typeDuring(saveConnection, () => token().fill(later));
    await expect.element(token()).toHaveValue(later);
  });
});

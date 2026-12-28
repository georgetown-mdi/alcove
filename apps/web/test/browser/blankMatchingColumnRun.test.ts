/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { createElement } from "react";

import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { inferMetadata } from "@alcove/linkage-terms/metadata";

import {
  LinkageTermsUnsatisfiableError,
  MatchingColumnBlankError,
} from "@alcove/errors/errors";
import {
  acceptorColumnsEditorState,
  acceptorInitialColumnsState,
  acceptorLaunchPayload,
} from "@exchange/acceptorColumnsModel";
import {
  browserScheduleTickSeams,
  raiseBetweenVisitNotice,
} from "@psi/managed/managedScheduleRuntime";
import {
  clearManagedExchanges,
  createManagedExchange,
  getManagedExchange,
  listReadableManagedExchanges,
  updateManagedExchangeLocalFields,
} from "@psi/managed/managedExchangeStore";
import { dialAsAcceptor, listenAsInviter } from "@psi/transport/rendezvous";
import { MANAGED_INPUT_FILE_NAME } from "@psi/managed/managedInputHandle";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { generateInvitation } from "@psi/invitation";
import { runManagedExchangeInBrowser } from "@psi/managed/managedRunDriver";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";
import { tickManagedSchedules } from "@psi/managed/managedScheduleRunner";
import { useWebAcceptorExchange } from "@web/useWebAcceptorExchange";
import { useWebInviterExchange } from "@web/useWebInviterExchange";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { acceptorTerms } from "./acceptFixtures";
import { expectConsole } from "./expectedConsole";

import type { AcceptorLaunch } from "@exchange/useAcceptorExchange";
import type { BetweenVisitNotice } from "@psi/managed/betweenVisitNotice";
import type { GeneratedInvitation } from "@psi/invitation";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { WebAcceptorExchange } from "@web/useWebAcceptorExchange";
import type { WebInviterExchange } from "@web/useWebInviterExchange";

// Every run this app makes stops before it contacts anyone where a column its
// keys match on is blank in every row, and connects once the column is allowed
// to be. Only the first contact is stubbed: the file is read, prepared, and
// recorded by the code the app runs.

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

const app = createAppMount();

const COLUMNS = ["first_name", "last_name", "dob", "ssn"];
const BLANK_SSN_CSV =
  "first_name,last_name,dob,ssn\n" +
  "Ann,Lee,12/10/1985,\n" +
  "Bo,Diaz,03/04/1971, \n";
const SSN_CLAUSE =
  'Column "\u2068ssn\u2069" produces no Social Security number in any row';
const BLANK_SSN = [{ name: "ssn", type: "ssn" }];

/** The first contact each seat makes, which a stopped run never reaches. */
const contacts = () => [
  ...vi.mocked(listenAsInviter).mock.calls,
  ...vi.mocked(dialAsAcceptor).mock.calls,
];

beforeEach(async () => {
  const unanswered = () => Promise.reject(new Error("contact reached"));
  vi.mocked(listenAsInviter).mockImplementation(unanswered);
  vi.mocked(dialAsAcceptor).mockImplementation(unanswered);
  await clearManagedExchanges();
});

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  vi.clearAllMocks();
  window.localStorage.clear();
  await clearManagedExchanges();
});

describe("a run that invites", () => {
  let current: WebInviterExchange;

  function Run({ invitation }: { invitation: GeneratedInvitation }) {
    current = useWebInviterExchange({
      invitation,
      inviterName: "Dana Okafor",
      channel: "browser",
      turnToken: { token: "typed", dropToken: () => undefined },
    });
    return null;
  }

  const invitationOver = (allowedBlankColumns?: Array<string>) =>
    generateInvitation({
      allowedRelays: undefined,
      inviterName: "Dana Okafor",
      file: new File([BLANK_SSN_CSV], "clients.csv", { type: "text/csv" }),
      ...(allowedBlankColumns !== undefined && { allowedBlankColumns }),
      location: {
        origin: window.location.origin,
        signaling: {
          host: window.location.hostname,
          port: 443,
          path: "/api/",
          secure: true,
        },
      },
    });

  test("stops before it listens, and names the column", async () => {
    expectConsole(
      "error",
      'MatchingColumnBlankError: Column "ssn" produces no Social Security number in any row, so ' +
        "it cannot be used for matching, and nothing was sent to your partner.",
    );
    app.render(createElement(Run, { invitation: await invitationOver() }));
    await vi.waitFor(() => expect(current.failure).toBeDefined());

    expect(contacts()).toEqual([]);
    expect(current.failure).toMatchObject({
      category: "config",
      title: "A column used for matching is blank",
      message:
        `${SSN_CLAUSE}, so it cannot be used for matching. Nothing was sent ` +
        "to your partner. Start over, then choose a corrected file, or tick " +
        '"May be blank" beside the column.',
      blankColumns: BLANK_SSN,
    });
  });

  test("listens where the column is allowed to be blank", async () => {
    expectConsole("error", "Error: contact reached");
    app.render(
      createElement(Run, { invitation: await invitationOver(["ssn"]) }),
    );
    await vi.waitFor(() => expect(contacts()).toHaveLength(1));
    await vi.waitFor(() => expect(current.failure).toBeDefined());
  });
});

describe("a run that accepts", () => {
  let current: WebAcceptorExchange;

  function Run({ launch }: { launch: AcceptorLaunch }) {
    current = useWebAcceptorExchange({
      launch,
      turnToken: { token: "typed", dropToken: () => undefined },
    });
    return null;
  }

  function launchOver(allowedBlankColumns?: Array<string>): AcceptorLaunch {
    const columns = ["first_name", "last_name"];
    const rows = [
      { first_name: "Ann", last_name: "" },
      { first_name: "Bo", last_name: " " },
    ];
    const endpoint = {
      channel: "webrtc" as const,
      host: "127.0.0.1",
      port: 3000,
      path: "/api/",
    };
    const token = {
      version: "1" as const,
      linkageTerms: acceptorTerms,
      expires: new Date(Date.now() + 3_600_000).toISOString(),
      sharedSecret: generateSharedSecret(),
      connectionEndpoint: endpoint,
    };
    return {
      invitation: {
        source: "decoded",
        token,
        encoded: "",
        terms: token,
        endpoint,
      },
      acceptorName: "Sam Alvarez",
      rawRows: rows,
      columns,
      ...acceptorLaunchPayload(
        acceptorColumnsEditorState(
          acceptorInitialColumnsState(columns),
          acceptorTerms,
          rows,
        ),
        allowedBlankColumns,
      ),
      deduplicate: false,
      allowedRelays: undefined,
      defaultRelayOn: false,
    };
  }

  test("stops before it dials, and names the column", async () => {
    expectConsole(
      "error",
      'MatchingColumnBlankError: Column "last_name" produces no last name in any row, so ' +
        "it cannot be used for matching, and nothing was sent to your partner.",
    );
    app.render(createElement(Run, { launch: launchOver() }));
    await vi.waitFor(() => expect(current.failure).toBeDefined());

    expect(contacts()).toEqual([]);
    expect(current.failure).toMatchObject({
      category: "config",
      message:
        'Column "\u2068last_name\u2069" produces no last name in any row, so ' +
        "it cannot be used for matching. Nothing was sent to your partner. " +
        'Choose a corrected file, or tick "May be blank" beside the column.',
      blankColumns: [{ name: "last_name", type: "last_name" }],
    });
  });

  test("dials where the column is allowed to be blank", async () => {
    expectConsole("error", "Error: contact reached");
    app.render(createElement(Run, { launch: launchOver(["last_name"]) }));
    await vi.waitFor(() => expect(contacts()).toHaveLength(1));
    await vi.waitFor(() => expect(current.failure).toBeDefined());
  });
});

describe("a run of a saved exchange", () => {
  /** A saved exchange whose folder's input file has a blank ssn column, with
   * its schedule's window open where `scheduled`. */
  async function savedExchange(
    scheduled: boolean,
  ): Promise<ManagedExchangeRecord> {
    const root = await navigator.storage.getDirectory();
    const folder = await root.getDirectoryHandle("blank-column-folder", {
      create: true,
    });
    const file = await folder.getFileHandle(MANAGED_INPUT_FILE_NAME, {
      create: true,
    });
    const writable = await file.createWritable();
    await writable.write(BLANK_SSN_CSV);
    await writable.close();
    const openedAt = new Date().toISOString();
    return await createManagedExchange({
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
          inferMetadata(COLUMNS, []),
        ),
      }),
      side: "inviter",
      sharedSecret: generateSharedSecret(),
      workingDirectoryHandle: folder,
      ...(scheduled && {
        schedule: {
          anchor: openedAt,
          intervalDays: 7,
          windowSeconds: 3600,
          nextWindow: openedAt,
          consecutiveMisses: 0,
        },
      }),
    });
  }

  async function stored(id: string): Promise<ManagedExchangeRecord> {
    const record = await getManagedExchange(id);
    if (record === undefined) throw new Error("the exchange is not stored");
    return record;
  }

  async function runByHand(id: string): Promise<unknown> {
    const record = await stored(id);
    const directory = record.workingDirectoryHandle;
    if (directory === undefined) throw new Error("no folder is stored");
    return await runManagedExchangeInBrowser({
      record: runnableManagedExchangeOrRefuse(record),
      source: { kind: "folder", directory, attendance: "unattended" },
      signal: new AbortController().signal,
      urls: { create: () => "blob:never", revoke: () => undefined },
    }).catch((error: unknown) => error);
  }

  const allowSsnBlank = (id: string) =>
    updateManagedExchangeLocalFields(id, { allowedBlankColumns: ["ssn"] });

  test("by hand, stops before it connects and records the column", async () => {
    const { id, sharedSecret } = await savedExchange(false);
    expect(await runByHand(id)).toBeInstanceOf(MatchingColumnBlankError);

    expect(contacts()).toEqual([]);
    const after = await stored(id);
    expect(after.lastRun).toMatchObject({
      outcome: "failed",
      failureKind: "matching-column-blank",
      blankColumns: BLANK_SSN,
    });
    expect(after.sharedSecret).toBe(sharedSecret);
  });

  test("by hand, connects once the column is allowed to be blank", async () => {
    const { id } = await savedExchange(false);
    await runByHand(id);
    await allowSsnBlank(id);
    await runByHand(id);
    expect(contacts()).toHaveLength(1);
  });

  test("on its schedule, makes one attempt that stops before it connects", async () => {
    const { id } = await savedExchange(true);
    const stop = new AbortController();
    const entries = await tickManagedSchedules(
      browserScheduleTickSeams(stop.signal),
    );

    expect(contacts()).toEqual([]);
    expect(entries).toMatchObject([{ id, attempts: 1, disposition: "failed" }]);
    const after = await stored(id);
    expect(after.lastRun).toMatchObject({
      failureKind: "matching-column-blank",
      blankColumns: BLANK_SSN,
    });
    expect(after.schedule?.consecutiveMisses).toBe(0);
    expect(Date.parse(after.schedule?.nextWindow ?? "")).toBeGreaterThan(
      Date.now(),
    );

    const shown: Array<BetweenVisitNotice> = [];
    await raiseBetweenVisitNotice(entries[0], new Map(), {
      now: Date.now,
      listRecords: listReadableManagedExchanges,
      listLocalState: () => Promise.resolve(new Map()),
      armed: () => true,
      show: (notice) => {
        shown.push(notice);
        return Promise.resolve();
      },
    });
    expect(shown).toHaveLength(1);
    expect(shown[0].body).toContain(
      "The run stopped before connecting: column " +
        '"\u2068ssn\u2069" produces no Social Security number in any row.',
    );
  });

  test("on its schedule, connects where the column is allowed to be blank", async () => {
    const { id } = await savedExchange(true);
    await allowSsnBlank(id);
    vi.mocked(listenAsInviter).mockImplementation(() =>
      Promise.reject(new LinkageTermsUnsatisfiableError("contact reached")),
    );
    await tickManagedSchedules(
      browserScheduleTickSeams(new AbortController().signal),
    );
    expect(contacts()).toHaveLength(1);
  });
});

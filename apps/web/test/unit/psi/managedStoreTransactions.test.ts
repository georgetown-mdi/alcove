import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  decodeInvitation,
  encodeInvitation,
} from "@alcove/exchange-file/invitation";
import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { inferMetadata } from "@alcove/linkage-terms/metadata";

import {
  MANAGED_EXCHANGE_DB_NAME,
  MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME,
  MANAGED_EXCHANGE_LOCAL_STORE_NAME,
  MANAGED_EXCHANGE_RESULTS_STORE_NAME,
  MANAGED_EXCHANGE_STORE_NAME,
  ManagedExchangeSecretChangedError,
  ManagedExchangeTermsNotShownError,
  ManagedReinviteTermsChangedError,
  clearManagedExchangeRelayRegistrationPending,
  clearManagedExchangeRotationInFlight,
  clearManagedExchangeStandingCondition,
  clearManagedExchanges,
  createManagedExchange,
  deleteManagedExchange,
  dropManagedExchangePreviousSecret,
  getManagedExchange,
  listManagedExchanges,
  listManagedExchangesDiagnostic,
  listReadableManagedExchanges,
  markManagedBackupIfCurrent,
  markManagedExchangeRotationInFlight,
  persistManagedExchangeAcceptedReinvite,
  persistManagedExchangeReinvite,
  persistManagedExchangeRelayRegistrar,
  persistManagedExchangeRotation,
  persistManagedExchangeScheduleAdvance,
  persistManagedExchangeSentColumns,
  persistManagedExchangeTermsChange,
  persistManagedExchangeWorkingDirectory,
  persistManagedRunColumnSettings,
  persistManagedRunPayloadReceiveFill,
  persistManagedRunTermsChange,
  putManagedExchange,
  readRecordAndMarkBackedUp,
  reconcileManagedBackupImport,
  reconcileManagedCommandLinePair,
  recordManagedExchangeLastRun,
  replaceManagedExchangeFromImport,
  updateManagedExchangeLocalFields,
} from "@psi/managed/managedExchangeStore";
import {
  ManagedTermsDecisionRefusedError,
  applyManagedTermsDecision,
  decideManagedTermsChange,
} from "@psi/managed/managedTermsDecision";
import {
  appendDisclosureRecordToStore,
  readDisclosureAccounting,
  resetDisclosureAccounting,
} from "@psi/disclosureAccountingStore";
import {
  applyManagedTermsProposal,
  declineManagedTermsProposal,
  managedTermsChangeHandler,
} from "@psi/managed/managedTermsProposal";
import {
  buildManagedDeposit,
  invitationHistoryEntry,
} from "@exchange/manageOfferModel";
import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedRecordBuild";
import {
  clearManagedExchangeTermsProposal,
  getManagedLocalState,
  listManagedLocalState,
  listReadableManagedLocalState,
  markManagedExchangeBackedUp,
  markManagedExchangeImported,
  markManagedExchangeKeyImported,
  recordManagedExchangeTermsProposal,
} from "@psi/managed/managedLocalState";
import {
  clearParkedResults,
  readParkedResults,
  recordParkedResultsRefusal,
} from "@psi/parkedResultsStore";
import {
  dropMayHaveSentRun,
  fileUnfiledDisclosures,
  noteMayHaveSentRun,
  noteUnfiledDisclosureRun,
  readUnfiledDisclosures,
} from "@psi/unfiledDisclosureStore";
import {
  managedRelayUrlHold,
  runnableManagedExchangeOrRefuse,
} from "@psi/managed/managedExchangeRecord";
import {
  savedExchangesForInvitation,
  takePartnerReinvite,
} from "@psi/managed/managedReinviteAcceptDriver";
import { ManagedRelayRegistrarStaleError } from "@psi/managed/managedRecordRelayRegistration";
import { ManagedTermsProposalNotStoredError } from "@psi/managed/managedLocalStateShape";
import { applyManagedExchangeTermsChange } from "@psi/managed/managedRecordTerms";
import { dateTimeLabel } from "@psi/formatting";
import { managedDateReads } from "@psi/managed/managedTermsFieldChoices";
import { managedReplaceTarget } from "@psi/managed/managedPairRecognition";
import { managedRunFailureFromRecord } from "@recurring/managedRunLaunchModel";
import { readManagedInputHeader } from "@psi/managed/managedInputHandle";
import { rerunFailureLastRun } from "@psi/managed/managedRun";
import { unfiledDisclosureKey } from "@psi/unfiledDisclosure";

import {
  PARTNER_REINVITE_TERMS_CHANGED,
  partnerReinviteFailedMessage,
  partnerReinviteTakenMessage,
} from "../../../src/recurring/partnerReinviteModel";
import { disclosureRecord, readEntry } from "../../utils/disclosureFixtures";
import { createFakeIndexedDb } from "../../utils/fakeIndexedDb";

import type {
  FakeIndexedDb,
  FakeRequestTarget,
} from "../../utils/fakeIndexedDb";
import type {
  ManagedExchangeRecord,
  RunnableManagedExchangeRecord,
} from "@psi/managed/managedExchangeRecord";
import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";
import type { RelayRegistrar } from "@alcove/connection-settings/connection";
import type { TermsChange } from "@alcove/exchange/protocolSetup";

/**
 * The transaction mechanics every managed and psi/ store function shares --
 * which error a failed request rejects with, the durability a readwrite
 * transaction asks for, the abort a throw makes, the connection each call
 * closes, and the point inside the transaction each secret refusal is made
 * at -- over the in-memory model in test/utils/fakeIndexedDb.ts. The browser
 * suite, test/browser/managedExchangeStore.test.ts, drives the same calls
 * against Chromium's IndexedDB.
 */

const linkageTerms = getDefaultLinkageTerms("County Health Dept");
const AT = "2026-03-07T14:00:00.000Z";

function newExchange(
  overrides: Partial<NewManagedExchange> = {},
): NewManagedExchange {
  return {
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: {
        channel: "webrtc",
        host: "signaling.example.org",
        port: 3000,
        path: "/api/",
      },
      linkageTerms,
    }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
    ...overrides,
  };
}

async function createRunnable(): Promise<RunnableManagedExchangeRecord> {
  return runnableManagedExchangeOrRefuse(
    await createManagedExchange(newExchange()),
  );
}

async function createSftpAcceptor(): Promise<RunnableManagedExchangeRecord> {
  return runnableManagedExchangeOrRefuse(
    await createManagedExchange(
      newExchange({
        side: "acceptor",
        exchangeFile: composeManagedExchangeFile({
          connection: {
            channel: "sftp",
            server: {
              host: "sftp.example.org",
              path: "/exchange",
              username: "riverbend",
            },
          },
          linkageTerms,
        }),
        sftpRelayUrl: "wss://relay.example.org/sftp",
      }),
    ),
  );
}

async function createConfigurationOnly(): Promise<ManagedExchangeRecord> {
  const { sharedSecret: _sharedSecret, ...fields } = newExchange();
  return createManagedExchange(fields);
}

const reinvite = (sharedSecret: string) => ({
  sharedSecret,
  expires: null,
  signalingServer: { host: "signaling.example.org" },
});

let fake: FakeIndexedDb;

beforeEach(() => {
  fake = createFakeIndexedDb();
  vi.stubGlobal("indexedDB", fake.factory);
  const local = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => local.get(key) ?? null,
    setItem: (key: string, value: string) => local.set(key, value),
    removeItem: (key: string) => local.delete(key),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function storedRecord(id: string): unknown {
  return fake.stored(MANAGED_EXCHANGE_DB_NAME, MANAGED_EXCHANGE_STORE_NAME, id);
}

function storedLocal(id: string): unknown {
  return fake.stored(
    MANAGED_EXCHANGE_DB_NAME,
    MANAGED_EXCHANGE_LOCAL_STORE_NAME,
    id,
  );
}

const on =
  (store: string, ...operations: Array<FakeRequestTarget["operation"]>) =>
  (target: FakeRequestTarget) =>
    target.store === store && operations.includes(target.operation);

const RECORDS = MANAGED_EXCHANGE_STORE_NAME;
const LOCAL = MANAGED_EXCHANGE_LOCAL_STORE_NAME;
const DISCLOSURES = MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME;
const RESULTS = MANAGED_EXCHANGE_RESULTS_STORE_NAME;

/** A store call, the request of it that is refused, and the arguments it is
 * called with over a stored runnable record. */
interface FailingSite {
  name: string;
  refused: (target: FakeRequestTarget) => boolean;
  /** What the record needs first, run before any request is refused. */
  prepare?: (record: RunnableManagedExchangeRecord) => Promise<unknown>;
  act: (record: RunnableManagedExchangeRecord) => Promise<unknown>;
}

/** Record a run whose handshake failed at `AT`, which raises a standing
 * condition with that `since`. */
function raiseStandingCondition(
  record: RunnableManagedExchangeRecord,
): Promise<ManagedExchangeRecord> {
  return recordManagedExchangeLastRun(
    record.id,
    { at: AT, outcome: "failed", failureKind: "auth" },
    Date.parse(AT),
  );
}

const FAILING_SITES: ReadonlyArray<FailingSite> = [
  {
    name: "putManagedExchange",
    refused: on(RECORDS, "put"),
    act: (record) => putManagedExchange(record),
  },
  {
    name: "getManagedExchange",
    refused: on(RECORDS, "get"),
    act: (record) => getManagedExchange(record.id),
  },
  {
    name: "listManagedExchanges",
    refused: on(RECORDS, "getAll"),
    act: () => listManagedExchanges(),
  },
  {
    name: "listReadableManagedExchanges",
    refused: on(RECORDS, "getAll"),
    act: () => listReadableManagedExchanges(),
  },
  {
    name: "listManagedExchangesDiagnostic",
    refused: on(LOCAL, "getAll"),
    act: () => listManagedExchangesDiagnostic(),
  },
  {
    name: "updateManagedExchangeLocalFields",
    refused: on(RECORDS, "put"),
    act: (record) =>
      updateManagedExchangeLocalFields(record.id, { label: "edited" }),
  },
  {
    name: "persistManagedExchangeRotation",
    refused: on(RECORDS, "put"),
    act: (record) =>
      persistManagedExchangeRotation(record.id, record.sharedSecret, {
        sharedSecret: generateSharedSecret(),
        expires: null,
      }),
  },
  {
    name: "persistManagedExchangeReinvite",
    refused: on(RECORDS, "put"),
    act: (record) =>
      persistManagedExchangeReinvite(
        runnableManagedExchangeOrRefuse(record),
        reinvite(generateSharedSecret()),
      ),
  },
  {
    name: "dropManagedExchangePreviousSecret",
    refused: on(RECORDS, "get"),
    act: (record) =>
      dropManagedExchangePreviousSecret(record.id, record.sharedSecret),
  },
  {
    name: "markManagedExchangeRotationInFlight",
    refused: on(RECORDS, "put"),
    act: (record) => markManagedExchangeRotationInFlight(record.id, AT),
  },
  {
    name: "clearManagedExchangeRotationInFlight",
    refused: on(RECORDS, "get"),
    act: (record) =>
      clearManagedExchangeRotationInFlight(record.id, record.sharedSecret),
  },
  {
    name: "persistManagedExchangeRelayRegistrar",
    refused: on(RECORDS, "put"),
    act: (record) => persistManagedExchangeRelayRegistrar(record.id, undefined),
  },
  {
    name: "clearManagedExchangeRelayRegistrationPending",
    refused: on(RECORDS, "put"),
    act: (record) =>
      clearManagedExchangeRelayRegistrationPending(
        record.id,
        record.sharedSecret,
      ),
  },
  {
    name: "persistManagedExchangeTermsChange",
    refused: on(RECORDS, "get"),
    act: (record) =>
      persistManagedExchangeTermsChange(record.id, {
        scope: "apply",
        partnerTerms: linkageTerms,
      }),
  },
  {
    name: "persistManagedRunTermsChange",
    refused: on(RECORDS, "get"),
    act: (record) =>
      persistManagedRunTermsChange(
        { id: record.id, linkageTerms: record.exchangeFile.linkageTerms },
        {
          scope: "run",
          adoptedTerms: linkageTerms,
          partnerTerms: linkageTerms,
        },
      ),
  },
  {
    name: "persistManagedExchangeSentColumns",
    refused: on(RECORDS, "get"),
    act: (record) => persistManagedExchangeSentColumns(record.id, new Map()),
  },
  {
    name: "recordManagedExchangeLastRun",
    refused: on(RECORDS, "put"),
    act: (record) =>
      recordManagedExchangeLastRun(
        record.id,
        { at: AT, outcome: "succeeded" },
        Date.parse(AT),
      ),
  },
  {
    name: "persistManagedRunColumnSettings",
    refused: on(RECORDS, "put"),
    act: (record) =>
      persistManagedRunColumnSettings(record.id, record.exchangeFile, {
        metadata: inferMetadata(["ssn"], []),
      }),
  },
  {
    name: "persistManagedRunPayloadReceiveFill",
    refused: on(RECORDS, "get"),
    act: (record) =>
      persistManagedRunPayloadReceiveFill(
        { id: record.id, linkageTerms: record.exchangeFile.linkageTerms },
        [],
      ),
  },
  {
    name: "clearManagedExchangeStandingCondition",
    refused: on(RECORDS, "put"),
    prepare: raiseStandingCondition,
    act: (record) => clearManagedExchangeStandingCondition(record.id, AT),
  },
  {
    name: "persistManagedExchangeScheduleAdvance",
    refused: on(RECORDS, "get"),
    act: (record) =>
      persistManagedExchangeScheduleAdvance(
        record.id,
        {} as Parameters<typeof persistManagedExchangeScheduleAdvance>[1],
      ),
  },
  {
    name: "persistManagedExchangeWorkingDirectory",
    refused: on(RECORDS, "put"),
    act: (record) => persistManagedExchangeWorkingDirectory(record.id, null),
  },
  {
    name: "readRecordAndMarkBackedUp",
    refused: on(LOCAL, "put"),
    act: (record) =>
      readRecordAndMarkBackedUp(record.id, AT, () => ({
        savedAs: { kind: "downloaded", fileName: "backup.alcove" },
      })),
  },
  {
    name: "markManagedBackupIfCurrent",
    refused: on(LOCAL, "put"),
    act: (record) =>
      markManagedBackupIfCurrent(record.id, record.sharedSecret, AT),
  },
  {
    name: "reconcileManagedBackupImport",
    refused: on(RECORDS, "getAll"),
    act: (record) => reconcileManagedBackupImport(record),
  },
  {
    name: "reconcileManagedCommandLinePair",
    refused: on(RECORDS, "getAll"),
    act: (record) => reconcileManagedCommandLinePair(record, AT),
  },
  {
    name: "replaceManagedExchangeFromImport",
    refused: on(RECORDS, "get"),
    act: (record) =>
      replaceManagedExchangeFromImport(
        managedReplaceTarget(record),
        AT,
        record,
        "backup",
      ),
  },
  {
    name: "deleteManagedExchange",
    refused: on(RECORDS, "delete"),
    act: (record) => deleteManagedExchange(record.id),
  },
  {
    name: "clearManagedExchanges",
    refused: on(RECORDS, "clear"),
    act: () => clearManagedExchanges(),
  },
  {
    name: "getManagedLocalState",
    refused: on(LOCAL, "get"),
    act: (record) => getManagedLocalState(record.id),
  },
  {
    name: "listManagedLocalState",
    refused: on(LOCAL, "getAll"),
    act: () => listManagedLocalState(),
  },
  {
    name: "listReadableManagedLocalState",
    refused: on(LOCAL, "getAll"),
    act: () => listReadableManagedLocalState(),
  },
  {
    name: "markManagedExchangeBackedUp",
    refused: on(LOCAL, "put"),
    act: (record) => markManagedExchangeBackedUp(record.id, AT),
  },
  {
    name: "markManagedExchangeImported",
    refused: on(LOCAL, "put"),
    act: (record) => markManagedExchangeImported(record.id, AT),
  },
  {
    name: "markManagedExchangeKeyImported",
    refused: on(LOCAL, "get"),
    act: (record) => markManagedExchangeKeyImported(record.id, AT),
  },
  {
    name: "clearManagedExchangeTermsProposal",
    refused: on(LOCAL, "get"),
    act: (record) => clearManagedExchangeTermsProposal(record.id),
  },
  {
    name: "recordParkedResultsRefusal",
    refused: on(RESULTS, "put"),
    act: (record) =>
      recordParkedResultsRefusal(record.id, {
        kind: "storage-refused",
        runAt: AT,
      }),
  },
  {
    name: "clearParkedResults",
    refused: on(RESULTS, "delete"),
    act: (record) => clearParkedResults(record.id),
  },
  {
    name: "appendDisclosureRecordToStore",
    refused: on(DISCLOSURES, "put"),
    act: async (record) =>
      appendDisclosureRecordToStore(record.id, await disclosureRecord()),
  },
  {
    name: "resetDisclosureAccounting",
    refused: on(DISCLOSURES, "delete"),
    act: (record) => resetDisclosureAccounting(record.id),
  },
  {
    name: "fileUnfiledDisclosures",
    refused: on(DISCLOSURES, "get"),
    act: (record) => fileUnfiledDisclosures(record.id),
  },
  {
    name: "noteMayHaveSentRun",
    refused: on(DISCLOSURES, "put"),
    act: (record) => noteMayHaveSentRun(record.id, AT),
  },
  {
    name: "dropMayHaveSentRun",
    refused: on(DISCLOSURES, "get"),
    act: (record) => dropMayHaveSentRun(record.id, AT),
  },
];

describe("a failed request rejects with that request's error", () => {
  test("a create over a key already stored rejects with the constraint error", async () => {
    const stored = await createRunnable();
    vi.spyOn(crypto, "randomUUID").mockReturnValue(
      stored.id as ReturnType<typeof crypto.randomUUID>,
    );

    const rejection = await createManagedExchange(newExchange()).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(rejection).toBeInstanceOf(DOMException);
    expect((rejection as DOMException).name).toBe("ConstraintError");
    expect(fake.openConnections()).toBe(0);
  });

  test.each(FAILING_SITES)("$name", async ({ refused, prepare, act }) => {
    const record = await createRunnable();
    await prepare?.(record);
    const quota = new DOMException("the disk is full", "QuotaExceededError");
    fake.failRequests(refused, quota);

    await expect(act(record)).rejects.toBe(quota);
    expect(fake.openConnections()).toBe(0);
  });
});

describe("clearing a standing condition clears only the one shown", () => {
  const refusePuts = () =>
    fake.failRequests(
      on(RECORDS, "put"),
      new DOMException("the disk is full", "QuotaExceededError"),
    );

  test("the condition raised at the instant shown is cleared", async () => {
    const record = await createRunnable();
    await raiseStandingCondition(record);

    const written = await clearManagedExchangeStandingCondition(record.id, AT);

    expect(written.standingCondition).toEqual({ kind: "none" });
    expect(storedRecord(record.id)).toEqual(written);
  });

  test("a condition raised at another instant is returned and left as stored", async () => {
    const record = await createRunnable();
    const stored = await raiseStandingCondition(record);
    refusePuts();

    await expect(
      clearManagedExchangeStandingCondition(
        record.id,
        "2026-03-06T14:00:00.000Z",
      ),
    ).resolves.toEqual(stored);
    expect(storedRecord(record.id)).toEqual(stored);
  });

  test("a record holding no condition is returned with nothing written", async () => {
    const record = await createRunnable();
    refusePuts();

    await expect(
      clearManagedExchangeStandingCondition(record.id, AT),
    ).resolves.toEqual(record);
  });
});

describe("every transaction asks the durability its mode needs and closes", () => {
  test("each readwrite transaction is strict, each readonly one asks nothing, and every connection closes", async () => {
    const record = await createRunnable();
    const configuration = await createConfigurationOnly();
    await putManagedExchange(record);
    await getManagedExchange(record.id);
    await listManagedExchanges();
    await listReadableManagedExchanges();
    await listManagedExchangesDiagnostic();
    await updateManagedExchangeLocalFields(record.id, { label: "edited" });
    await markManagedExchangeRotationInFlight(record.id, AT);
    await clearManagedExchangeRotationInFlight(record.id, record.sharedSecret);
    const rotated = generateSharedSecret();
    await persistManagedExchangeRotation(record.id, record.sharedSecret, {
      sharedSecret: rotated,
      expires: null,
    });
    await dropManagedExchangePreviousSecret(record.id, rotated);
    const reinvited = generateSharedSecret();
    await persistManagedExchangeReinvite(
      runnableManagedExchangeOrRefuse((await getManagedExchange(record.id))!),
      reinvite(reinvited),
    );
    await persistManagedExchangeRelayRegistrar(record.id, undefined);
    await clearManagedExchangeRelayRegistrationPending(record.id, reinvited);
    await recordManagedExchangeLastRun(
      record.id,
      { at: AT, outcome: "succeeded" },
      Date.parse(AT),
    );
    await clearManagedExchangeStandingCondition(record.id, AT);
    await persistManagedExchangeWorkingDirectory(record.id, null);
    await readRecordAndMarkBackedUp(record.id, AT, () => ({
      savedAs: { kind: "downloaded", fileName: "backup.alcove" },
    }));
    await markManagedBackupIfCurrent(record.id, reinvited, AT);
    await reconcileManagedBackupImport(
      buildManagedExchangeRecord(newExchange()),
    );
    await getManagedLocalState(record.id);
    await listManagedLocalState();
    await listReadableManagedLocalState();
    await markManagedExchangeBackedUp(configuration.id, AT);
    await markManagedExchangeImported(configuration.id, AT);
    await markManagedExchangeKeyImported(configuration.id, AT);
    await clearManagedExchangeTermsProposal(configuration.id);
    await recordParkedResultsRefusal(record.id, {
      kind: "storage-refused",
      runAt: AT,
    });
    await readParkedResults(record.id);
    await clearParkedResults(record.id);
    await appendDisclosureRecordToStore(record.id, await disclosureRecord());
    await readDisclosureAccounting(record.id);
    await resetDisclosureAccounting(record.id);
    await noteUnfiledDisclosureRun(record.id, await disclosureRecord(), AT);
    await readUnfiledDisclosures(record.id);
    await fileUnfiledDisclosures(record.id);
    await noteMayHaveSentRun(record.id, AT);
    await dropMayHaveSentRun(record.id, AT);
    await deleteManagedExchange(record.id);
    await clearManagedExchanges();

    // One transaction for each of the forty-two calls above.
    expect(fake.transactions).toHaveLength(42);
    for (const { mode, options, outcome, storeNames } of fake.transactions) {
      expect(outcome, storeNames.join()).toBe("complete");
      expect(options, `${mode} over ${storeNames.join()}`).toEqual(
        mode === "readwrite" ? { durability: "strict" } : undefined,
      );
    }
    expect(fake.openConnections()).toBe(0);
  });
});

describe("a throw inside a transaction aborts it", () => {
  test("a local edit the schema refuses aborts and leaves the record", async () => {
    const record = await createRunnable();
    const before = storedRecord(record.id);

    await expect(
      updateManagedExchangeLocalFields(record.id, { label: "x".repeat(5000) }),
    ).rejects.toThrow();

    expect(fake.transactions.at(-1)?.outcome).toBe("abort");
    expect(storedRecord(record.id)).toEqual(before);
    expect(fake.openConnections()).toBe(0);
  });

  test("a sent-column save aborts where the stored exchange does not declare a changed column", async () => {
    const { id } = await createManagedExchange(
      newExchange({
        exchangeFile: {
          ...newExchange().exchangeFile,
          metadata: inferMetadata(
            ["first_name", "last_name", "dob", "ssn"],
            [],
          ),
        },
      }),
    );
    const before = storedRecord(id);

    await expect(
      persistManagedExchangeSentColumns(id, new Map([["county", false]])),
    ).rejects.toThrow("a changed column is one this exchange does not declare");

    expect(fake.transactions.at(-1)?.outcome).toBe("abort");
    expect(storedRecord(id)).toEqual(before);
    expect(fake.openConnections()).toBe(0);
  });

  test("a removal of the previous secret that fails leaves the record whole, holding both secrets", async () => {
    const record = await createRunnable();
    const rotated = generateSharedSecret();
    await persistManagedExchangeRotation(record.id, record.sharedSecret, {
      sharedSecret: rotated,
      expires: null,
      previous: { sharedSecret: record.sharedSecret },
    });
    const before = structuredClone(storedRecord(record.id));
    expect(before).toMatchObject({
      sharedSecret: rotated,
      previousSharedSecret: record.sharedSecret,
    });
    const quota = new DOMException("the disk is full", "QuotaExceededError");
    fake.failRequests(on(RECORDS, "put"), quota);

    await expect(
      dropManagedExchangePreviousSecret(record.id, rotated),
    ).rejects.toBe(quota);

    expect(storedRecord(record.id)).toEqual(before);
    expect(fake.openConnections()).toBe(0);
  });

  test("a sent-column save with no column changed writes nothing", async () => {
    const record = await createRunnable();
    fake.failRequests(
      on(RECORDS, "put"),
      new DOMException("the disk is full", "QuotaExceededError"),
    );
    await expect(
      persistManagedExchangeSentColumns(record.id, new Map()),
    ).resolves.toEqual(record);
  });

  test("a rotation to a malformed secret aborts and clears no sibling entry", async () => {
    const record = await createRunnable();
    await markManagedExchangeBackedUp(record.id, AT);
    const before = storedRecord(record.id);

    await expect(
      persistManagedExchangeRotation(record.id, record.sharedSecret, {
        sharedSecret: "not-a-secret",
        expires: null,
      }),
    ).rejects.toThrow();

    expect(fake.transactions.at(-1)?.outcome).toBe("abort");
    expect(storedRecord(record.id)).toEqual(before);
    expect(storedLocal(record.id)).toBeDefined();
  });

  test("an export that refuses the record it read rejects with its own error and stamps no marker", async () => {
    const record = await createRunnable();
    const refusal = new Error("the export refused this record");

    await expect(
      readRecordAndMarkBackedUp(record.id, AT, () => {
        throw refusal;
      }),
    ).rejects.toBe(refusal);

    expect(fake.transactions.at(-1)?.outcome).toBe("abort");
    expect(storedLocal(record.id)).toBeUndefined();
    expect(fake.openConnections()).toBe(0);
  });

  test("a write to a missing record rejects naming it and aborts", async () => {
    await expect(
      clearManagedExchangeStandingCondition("no-such-id", AT),
    ).rejects.toThrow("no managed exchange with id no-such-id");
    expect(fake.transactions.at(-1)?.outcome).toBe("abort");
    expect(storedRecord("no-such-id")).toBeUndefined();
  });

  test("a disclosure record the reader refuses aborts the append", async () => {
    const record = await createRunnable();

    await expect(
      appendDisclosureRecordToStore(record.id, {
        ...(await disclosureRecord()),
        bindingNonce: 7,
      } as unknown as Awaited<ReturnType<typeof disclosureRecord>>),
    ).rejects.toThrow();

    expect(fake.transactions.at(-1)?.outcome).toBe("abort");
    expect(
      fake.stored(MANAGED_EXCHANGE_DB_NAME, DISCLOSURES, record.id),
    ).toBeUndefined();
  });
});

describe("dropping the entry a run left before it sent", () => {
  const OTHER_AT = "2026-02-07T14:00:00.000Z";
  const quota = new DOMException("the disk is full", "QuotaExceededError");

  const storedNote = (id: string) =>
    fake.stored(
      MANAGED_EXCHANGE_DB_NAME,
      DISCLOSURES,
      String(unfiledDisclosureKey(id)),
    );

  test("that fails leaves the record filed and the note as it was", async () => {
    const { id } = await createRunnable();
    const filed = await disclosureRecord();
    await noteMayHaveSentRun(id, OTHER_AT);
    await noteMayHaveSentRun(id, AT);
    const before = storedNote(id);
    await appendDisclosureRecordToStore(id, filed);
    fake.failRequests(on(DISCLOSURES, "put"), quota);

    await expect(dropMayHaveSentRun(id, AT)).rejects.toBe(quota);

    await expect(readDisclosureAccounting(id)).resolves.toMatchObject({
      kind: "accounting",
      accounting: { entries: [readEntry(filed)] },
    });
    expect(storedNote(id)).toEqual(before);
    expect(fake.openConnections()).toBe(0);
  });

  test("writes nothing where the note holds no entry of this run", async () => {
    const { id } = await createRunnable();
    await noteMayHaveSentRun(id, OTHER_AT);
    const written: Array<string> = [];
    fake.failRequests(({ operation }) => {
      if (operation === "put" || operation === "delete")
        written.push(operation);
      return false;
    }, quota);

    await dropMayHaveSentRun(id, AT);

    expect(written).toEqual([]);
  });
});

describe("the secret refusals are made inside the transaction, in their order", () => {
  test("a rotation narrows the record before it compares the secret", async () => {
    const configuration = await createConfigurationOnly();

    await expect(
      persistManagedExchangeRotation(configuration.id, generateSharedSecret(), {
        sharedSecret: generateSharedSecret(),
        expires: null,
      }),
    ).rejects.toThrow(/configuration only/);
    expect(storedRecord(configuration.id)).not.toHaveProperty("sharedSecret");
  });

  test("a rotation over a secret that moved refuses and writes nothing", async () => {
    const record = await createRunnable();
    const before = storedRecord(record.id);

    await expect(
      persistManagedExchangeRotation(record.id, generateSharedSecret(), {
        sharedSecret: generateSharedSecret(),
        expires: null,
      }),
    ).rejects.toBeInstanceOf(ManagedExchangeSecretChangedError);
    expect(storedRecord(record.id)).toEqual(before);
  });

  test("a re-invite narrows the record before it compares the secret", async () => {
    const configuration = await createConfigurationOnly();

    await expect(
      persistManagedExchangeReinvite(
        {
          ...configuration,
          side: "inviter",
          sharedSecret: generateSharedSecret(),
        },
        reinvite(generateSharedSecret()),
      ),
    ).rejects.toThrow(/configuration only/);
  });

  test("taking a partner's invitation over a secret that moved refuses and writes nothing", async () => {
    const record = await createSftpAcceptor();
    const before = storedRecord(record.id);

    await expect(
      persistManagedExchangeAcceptedReinvite(
        record.id,
        generateSharedSecret(),
        record.exchangeFile,
        { sharedSecret: generateSharedSecret(), expires: null },
      ),
    ).rejects.toBeInstanceOf(ManagedExchangeSecretChangedError);
    expect(storedRecord(record.id)).toEqual(before);
  });

  test("taking a partner's invitation writes the secret and leaves the connection", async () => {
    const record = await createSftpAcceptor();
    const fresh = generateSharedSecret();

    const taken = await persistManagedExchangeAcceptedReinvite(
      record.id,
      record.sharedSecret,
      record.exchangeFile,
      { sharedSecret: fresh, expires: null },
    );

    expect(taken.sharedSecret).toBe(fresh);
    expect(taken.exchangeFile).toEqual(record.exchangeFile);
    expect(taken.sftpRelayUrl).toBe(record.sftpRelayUrl);
    expect(storedRecord(record.id)).toMatchObject({ sharedSecret: fresh });
  });

  const SFTP_CONNECTION = {
    channel: "sftp",
    server: {
      host: "sftp.example.org",
      path: "/exchange",
      username: "riverbend",
    },
  } as const;
  const SFTP_RELAY = "wss://relay.example.org/sftp";
  const acceptedTerms = deriveAcceptedLinkageTerms(
    linkageTerms,
    "Riverbend Clinic",
  );

  async function createMatchingSftpAcceptor(
    overrides: Partial<NewManagedExchange> = {},
  ): Promise<RunnableManagedExchangeRecord> {
    return runnableManagedExchangeOrRefuse(
      await createManagedExchange(
        newExchange({
          side: "acceptor",
          exchangeFile: composeManagedExchangeFile({
            connection: SFTP_CONNECTION,
            linkageTerms: acceptedTerms,
          }),
          sftpRelayUrl: SFTP_RELAY,
          ...overrides,
        }),
      ),
    );
  }

  const invitationToken = (
    sharedSecret: string,
    expires = new Date(Date.now() + 3_600_000).toISOString(),
  ) => ({
    version: "1" as const,
    linkageTerms,
    sharedSecret,
    expires,
    connectionEndpoint: {
      channel: "sftp" as const,
      host: "sftp.example.org",
      path: "/exchange",
      relayUrl: SFTP_RELAY,
    },
  });

  const invitation = (sharedSecret: string, expires?: string) =>
    encodeInvitation(invitationToken(sharedSecret, expires));

  const take = (
    id: string,
    encoded: string,
    readRecord: typeof getManagedExchange = getManagedExchange,
  ) =>
    takePartnerReinvite(id, encoded, undefined, {
      withLock: <T>(_id: string, step: () => Promise<T>) => step(),
      readRecord,
      decode: decodeInvitation,
      persist: persistManagedExchangeAcceptedReinvite,
      registerRelayKey: (_replaced, written) => Promise.resolve(written),
      now: () => Date.now(),
      refuseDemoSiteLinks: () => false,
    });

  describe("a pasted invitation whose secret the record already used", () => {
    test("is in use while it is the current secret, and used before once replaced, writing nothing either way", async () => {
      const record = await createMatchingSftpAcceptor();
      const first = await invitation(generateSharedSecret());

      expect((await take(record.id, first)).kind).toBe("taken");
      const holdingFirst = storedRecord(record.id);
      expect(await take(record.id, first)).toEqual({ kind: "in-use" });
      expect(storedRecord(record.id)).toEqual(holdingFirst);

      expect(
        (await take(record.id, await invitation(generateSharedSecret()))).kind,
      ).toBe("taken");
      const holdingSecond = storedRecord(record.id);
      expect(await take(record.id, first)).toEqual({ kind: "used-before" });
      expect(storedRecord(record.id)).toEqual(holdingSecond);
    });

    test("does not stop a fresh invitation from being taken after it", async () => {
      const record = await createMatchingSftpAcceptor();
      const first = await invitation(generateSharedSecret());
      await take(record.id, first);
      await take(record.id, await invitation(generateSharedSecret()));
      expect(await take(record.id, first)).toEqual({ kind: "used-before" });

      const fresh = generateSharedSecret();
      expect((await take(record.id, await invitation(fresh))).kind).toBe(
        "taken",
      );
      expect(storedRecord(record.id)).toMatchObject({ sharedSecret: fresh });
    });

    test("is used before where it is the invitation the exchange was saved from", async () => {
      const token = invitationToken(generateSharedSecret());
      const record = runnableManagedExchangeOrRefuse(
        await createManagedExchange(
          buildManagedDeposit(
            {
              documentParts: { side: "acceptor", linkageTerms: acceptedTerms },
              connection: SFTP_CONNECTION,
              sftpRelayUrl: SFTP_RELAY,
              allowedRelays: undefined,
              rotatedSecret: generateSharedSecret(),
              retiredInvitationSecret: await invitationHistoryEntry(token),
              choices: { label: "Riverbend quarterly" },
            },
            Date.now(),
          ),
        ),
      );
      const saved = storedRecord(record.id);

      expect(await take(record.id, await encodeInvitation(token))).toEqual({
        kind: "used-before",
      });
      expect(storedRecord(record.id)).toEqual(saved);
    });
  });

  test("taking a partner's invitation refuses terms written between the read and the write, writing nothing", async () => {
    const record = await createMatchingSftpAcceptor();
    const before = storedRecord(record.id);
    let afterTermsWrite: unknown;
    const readThenWriteTerms = async (id: string) => {
      const read = await getManagedExchange(id);
      await persistManagedExchangeTermsChange(id, {
        scope: "apply",
        partnerTerms: { ...linkageTerms, algorithm: "psi-c" },
      });
      afterTermsWrite = storedRecord(id);
      return read;
    };

    const error: unknown = await take(
      record.id,
      await invitation(generateSharedSecret()),
      readThenWriteTerms,
    ).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(ManagedReinviteTermsChangedError);
    expect(afterTermsWrite).not.toEqual(before);
    expect(storedRecord(record.id)).toEqual(afterTermsWrite);
    expect(partnerReinviteFailedMessage(error)).toBe(
      PARTNER_REINVITE_TERMS_CHANGED,
    );
  });

  test("taking a partner's invitation refuses sent columns written between the read and the write, though the terms read the same", async () => {
    const staleTerms = {
      ...acceptedTerms,
      payload: { send: [{ name: "note" }] },
    };
    const record = await createMatchingSftpAcceptor({
      exchangeFile: composeManagedExchangeFile({
        connection: SFTP_CONNECTION,
        linkageTerms: staleTerms,
        metadata: [
          { name: "ssn", type: "ssn", role: "linkage", isPayload: false },
          { name: "note", type: "other", role: "ignored", isPayload: false },
        ],
      }),
    });
    const asksForNone = async () =>
      encodeInvitation({
        ...invitationToken(generateSharedSecret()),
        linkageTerms: { ...linkageTerms, payload: { receive: [] } },
      });
    let afterWrite: ReturnType<typeof storedRecord>;
    const readThenSendNote = async (id: string) => {
      const read = await getManagedExchange(id);
      await persistManagedExchangeSentColumns(id, new Map([["note", true]]));
      afterWrite = storedRecord(id);
      return read;
    };

    const error: unknown = await take(
      record.id,
      await asksForNone(),
      readThenSendNote,
    ).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(ManagedReinviteTermsChangedError);
    expect(storedRecord(record.id)).toEqual(afterWrite);
    expect(
      (await getManagedExchange(record.id))?.exchangeFile.linkageTerms,
    ).toEqual(staleTerms);
    expect(await take(record.id, await asksForNone())).toMatchObject({
      kind: "new-exchange",
      reason: "terms",
    });
  });

  test("the taken message names the stored bound where the max-age policy stamps one before the invitation's expiry", async () => {
    const record = await createMatchingSftpAcceptor({ tokenMaxAgeDays: 1 });
    const invitationExpires = new Date(
      Date.now() + 30 * 86_400_000,
    ).toISOString();

    const result = await take(
      record.id,
      await invitation(generateSharedSecret(), invitationExpires),
    );

    if (result.kind !== "taken") throw new Error(`not taken: ${result.kind}`);
    const { expires } = result.record;
    if (expires === undefined) throw new Error("no bound stored");
    expect(Date.parse(expires)).toBeLessThan(Date.parse(invitationExpires));
    expect(storedRecord(record.id)).toMatchObject({ expires });
    const message = partnerReinviteTakenMessage(result);
    expect(message).toContain(
      `before ${dateTimeLabel(new Date(expires))}, when this exchange's new secret expires.`,
    );
    expect(message).not.toContain(dateTimeLabel(new Date(invitationExpires)));
  });

  test("a registrar confirmed under another secret is refused after the narrowing", async () => {
    const record = await createRunnable();
    const configuration = await createConfigurationOnly();
    const before = storedRecord(record.id);
    const configurationBefore = storedRecord(configuration.id);
    const registrar: RelayRegistrar = {
      url: "https://relay.example.org/",
      exchangeId: "riverbend",
    };

    await expect(
      persistManagedExchangeRelayRegistrar(
        record.id,
        registrar,
        generateSharedSecret(),
      ),
    ).rejects.toBeInstanceOf(ManagedRelayRegistrarStaleError);
    await expect(
      persistManagedExchangeRelayRegistrar(
        configuration.id,
        registrar,
        generateSharedSecret(),
      ),
    ).rejects.toThrow(/configuration only/);
    expect(storedRecord(record.id)).toEqual(before);
    expect(storedRecord(configuration.id)).toEqual(configurationBefore);
  });

  test("a terms change checked under a secret that moved refuses", async () => {
    const record = await createRunnable();
    const before = storedRecord(record.id);

    await expect(
      persistManagedExchangeTermsChange(
        record.id,
        { scope: "apply", partnerTerms: linkageTerms },
        generateSharedSecret(),
      ),
    ).rejects.toBeInstanceOf(ManagedExchangeSecretChangedError);
    expect(storedRecord(record.id)).toEqual(before);
  });

  test("a terms change that would store another document than the one shown refuses, and the one shown is stored", async () => {
    const record = await createRunnable();
    const before = storedRecord(record.id);
    const write = { scope: "apply", partnerTerms: linkageTerms } as const;
    const shown = applyManagedExchangeTermsChange(record, write).exchangeFile;

    await expect(
      persistManagedExchangeTermsChange(record.id, write, record.sharedSecret, {
        ...shown,
        metadata: inferMetadata(["first_name"], []),
      }),
    ).rejects.toBeInstanceOf(ManagedExchangeTermsNotShownError);
    expect(storedRecord(record.id)).toEqual(before);

    const stored = await persistManagedExchangeTermsChange(
      record.id,
      write,
      record.sharedSecret,
      shown,
    );
    expect(storedRecord(record.id)).toEqual(stored);
  });

  describe("this party's own change to what is matched on", () => {
    const fileWith = (header: string) => ({
      kind: "file" as const,
      file: new File(
        [`${header}\nAda,Lovelace,1965-12-10,123456781,2025550143\n`],
        "input.csv",
      ),
    });
    const INPUT = fileWith("first_name,last_name,dob,ssn,phone");

    /** A saved exchange with a kept proposal, and its change to match on the
     * first key alone, as the page decided it over `INPUT`. */
    async function changeShown() {
      const { id } = await createRunnable();
      const { exchangeFile } = storedRecord(id) as ManagedExchangeRecord;
      await putManagedExchange({
        ...(storedRecord(id) as ManagedExchangeRecord),
        exchangeFile: {
          ...exchangeFile,
          metadata: inferMetadata(
            ["first_name", "last_name", "dob", "ssn"],
            [],
          ),
        },
      });
      await recordManagedExchangeTermsProposal(id, {
        proposedAt: AT,
        partnerTerms: linkageTerms,
        delta: { otherTerms: [] },
      });
      const record = runnableManagedExchangeOrRefuse(
        (await getManagedExchange(id))!,
      );
      const { linkageTerms: terms } = record.exchangeFile;
      const { linkageFields, linkageStrategy, deduplicate } = terms;
      const decision = decideManagedTermsChange(
        record,
        {
          scope: "own",
          before: record.exchangeFile,
          matching: {
            linkageFields,
            linkageStrategy,
            deduplicate,
            linkageKeys: terms.linkageKeys.slice(0, 1),
          },
        },
        await readManagedInputHeader(INPUT, record.exchangeFile, (header) =>
          managedDateReads(record.exchangeFile, terms, header),
        ),
      );
      return { record, decision };
    }

    test("is stored with nothing else of the exchange changed", async () => {
      const { record, decision } = await changeShown();
      const local = await getManagedLocalState(record.id);

      await applyManagedTermsDecision(
        record.id,
        decision,
        INPUT,
        record.sharedSecret,
      );
      const { linkageKeys } = record.exchangeFile.linkageTerms;
      expect(storedRecord(record.id)).toEqual({
        ...record,
        exchangeFile: {
          ...record.exchangeFile,
          linkageTerms: {
            ...record.exchangeFile.linkageTerms,
            linkageKeys: linkageKeys.slice(0, 1),
          },
        },
      });
      expect(local?.termsProposal?.proposedAt).toBe(AT);
      expect(await getManagedLocalState(record.id)).toEqual(local);
    });

    type Shown = Awaited<ReturnType<typeof changeShown>>;
    test.each<
      [
        string,
        new (...args: Array<never>) => Error,
        {
          meanwhile?: (shown: Shown) => ManagedExchangeRecord;
          decision?: Partial<Shown["decision"]>;
          source?: ReturnType<typeof fileWith>;
        },
      ]
    >([
      [
        "it may not be taken on",
        ManagedTermsDecisionRefusedError,
        { decision: { acceptable: false } },
      ],
      [
        "the input file has other columns",
        ManagedTermsDecisionRefusedError,
        { source: fileWith("first_name,last_name,dob,ssn,mobile") },
      ],
      [
        "the secret changed",
        ManagedExchangeSecretChangedError,
        {
          meanwhile: ({ record }) => ({
            ...record,
            sharedSecret: generateSharedSecret(),
          }),
        },
      ],
      [
        "the stored terms changed, though it would store what the page showed",
        ManagedExchangeTermsNotShownError,
        {
          meanwhile: ({ record, decision }) => ({
            ...record,
            exchangeFile: decision.exchangeFile,
          }),
        },
      ],
      [
        "the stored columns changed",
        ManagedExchangeTermsNotShownError,
        {
          meanwhile: ({ record }) => ({
            ...record,
            exchangeFile: {
              ...record.exchangeFile,
              metadata: record.exchangeFile.metadata!.map((column) =>
                column.name === "ssn"
                  ? { ...column, description: "SSN on file" }
                  : column,
              ),
            },
          }),
        },
      ],
    ])(
      "writes nothing where %s",
      async (_why, refusal, { meanwhile, decision, source = INPUT }) => {
        const shown = await changeShown();
        if (meanwhile !== undefined) await putManagedExchange(meanwhile(shown));
        const { id, sharedSecret } = shown.record;
        const before = storedRecord(id);
        const local = await getManagedLocalState(id);

        await expect(
          applyManagedTermsDecision(
            id,
            { ...shown.decision, ...decision },
            source,
            sharedSecret,
          ),
        ).rejects.toBeInstanceOf(refusal);
        expect(storedRecord(id)).toEqual(before);
        expect(await getManagedLocalState(id)).toEqual(local);
      },
    );
  });

  test("a run's own terms write that would store another document than the one shown writes nothing", async () => {
    const record = await createRunnable();
    const expected = {
      id: record.id,
      linkageTerms: record.exchangeFile.linkageTerms,
    };
    const write = { scope: "apply", partnerTerms: linkageTerms } as const;
    const shown = applyManagedExchangeTermsChange(record, write).exchangeFile;
    // Another tab changed this party's columns, and no terms, during the run.
    await putManagedExchange({
      ...record,
      exchangeFile: {
        ...record.exchangeFile,
        metadata: inferMetadata(["first_name"], []),
      },
    });
    const before = storedRecord(record.id);

    expect(
      await persistManagedRunTermsChange(expected, write, shown),
    ).toBeUndefined();
    expect(storedRecord(record.id)).toEqual(before);

    await putManagedExchange(record);
    const stored = await persistManagedRunTermsChange(expected, write, shown);
    expect(stored?.exchangeFile).toEqual(shown);
    expect(storedRecord(record.id)).toEqual(stored);
  });

  test("a change accepted after the stored columns moved is kept, and the page says to review it", async () => {
    const record = await createRunnable();
    const change = {
      delta: { otherTerms: ["linkageFields"] },
      partnerTerms: linkageTerms,
      adoptedTerms: linkageTerms,
      continuable: false,
    } as unknown as TermsChange;
    const moved = {
      ...record,
      exchangeFile: {
        ...record.exchangeFile,
        metadata: inferMetadata(["first_name"], []),
      },
    };
    const refused = await managedTermsChangeHandler(
      { id: record.id, linkageTerms: record.exchangeFile.linkageTerms },
      async () => {
        await putManagedExchange(moved);
        return true;
      },
      undefined,
      () => new Date(AT),
      () => ({
        record,
        header: { columns: ["first_name", "last_name", "dob", "ssn"] },
      }),
    )(change).catch((error: unknown) => error);

    const lastRun = rerunFailureLastRun(refused, Date.parse(AT), false, true);
    expect(lastRun?.failureKind).toBe("terms-change");
    expect((await getManagedExchange(record.id))?.exchangeFile).toEqual(
      moved.exchangeFile,
    );
    const local = await getManagedLocalState(record.id);
    expect(local?.termsProposal?.proposedAt).toBe(AT);
    const shown = managedRunFailureFromRecord(
      { ...record, lastRun },
      local,
      Date.parse(AT),
    );
    expect(shown?.message).toMatch(
      /this run did not take theirs on\. .*Review theirs on this exchange's page/,
    );
    expect(shown?.message).not.toMatch(/declined/);
  });

  test("a kept proposal is applied or declined only while it is the one stored, a newer one kept during the file read included", async () => {
    const record = await createRunnable();
    const proposalAt = (proposedAt: string) => ({
      proposedAt,
      partnerTerms: linkageTerms,
      delta: { otherTerms: [] },
    });
    const reviewed = proposalAt("2026-09-29T02:00:00.000Z");
    const newer = proposalAt("2026-09-30T02:00:00.000Z");
    await markManagedExchangeBackedUp(record.id, AT);
    await recordManagedExchangeTermsProposal(record.id, reviewed);

    const text = "first_name,last_name,dob,ssn\n";
    const file = new File([text], "input.csv");
    let duringRead = () => recordManagedExchangeTermsProposal(record.id, newer);
    const source = {
      kind: "folder",
      attendance: "unattended",
      directory: {
        name: "work",
        getFileHandle: async () => {
          await duringRead();
          return { getFile: () => Promise.resolve(file) };
        },
      } as unknown as FileSystemDirectoryHandle,
    } as const;
    const decision = decideManagedTermsChange(
      record,
      { scope: "apply", partnerTerms: linkageTerms },
      await readManagedInputHeader({ kind: "file", file }, record.exchangeFile),
    );
    const before = storedRecord(record.id);

    await expect(
      applyManagedTermsProposal(
        record.id,
        reviewed.proposedAt,
        decision,
        source,
      ),
    ).rejects.toBeInstanceOf(ManagedTermsProposalNotStoredError);
    await expect(
      declineManagedTermsProposal(record.id, reviewed.proposedAt),
    ).rejects.toBeInstanceOf(ManagedTermsProposalNotStoredError);
    expect(storedRecord(record.id)).toEqual(before);
    expect((await getManagedLocalState(record.id))?.termsProposal).toEqual(
      newer,
    );

    duringRead = () => Promise.resolve();
    const applied = await applyManagedTermsProposal(
      record.id,
      newer.proposedAt,
      decision,
      source,
    );
    expect(storedRecord(record.id)).toEqual(applied);
    expect(await getManagedLocalState(record.id)).toEqual({
      backup: { backedUpAt: AT },
    });
  });

  test("a run's outcome over a secret that moved is not stamped", async () => {
    const record = await createRunnable();
    const before = storedRecord(record.id);

    const read = await recordManagedExchangeLastRun(
      record.id,
      { at: AT, outcome: "succeeded" },
      Date.parse(AT),
      generateSharedSecret(),
    );

    expect(read).toEqual(before);
    expect(storedRecord(record.id)).toEqual(before);
  });

  test("dropping the previous secret under a secret that moved writes nothing", async () => {
    const record = await createRunnable();
    const before = storedRecord(record.id);

    await dropManagedExchangePreviousSecret(record.id, generateSharedSecret());

    expect(storedRecord(record.id)).toEqual(before);
  });
});

describe("a webrtc acceptor's saved exchange taking an opened invitation", () => {
  const acceptedTerms = deriveAcceptedLinkageTerms(
    linkageTerms,
    "Riverbend Clinic",
  );
  const LOCATOR = {
    channel: "webrtc",
    host: "signaling.example.org",
  } as const;

  const webrtcInvitation = (sharedSecret: string) => ({
    version: "1" as const,
    linkageTerms,
    sharedSecret,
    expires: new Date(Date.now() + 3_600_000).toISOString(),
    connectionEndpoint: LOCATOR,
  });

  const take = (
    id: string,
    encoded: string,
    registerRelayKey: (
      replaced: RunnableManagedExchangeRecord,
      written: RunnableManagedExchangeRecord,
    ) => Promise<RunnableManagedExchangeRecord> = (_replaced, written) =>
      Promise.resolve(written),
  ) =>
    takePartnerReinvite(id, encoded, undefined, {
      withLock: <T>(_id: string, step: () => Promise<T>) => step(),
      readRecord: getManagedExchange,
      decode: decodeInvitation,
      persist: persistManagedExchangeAcceptedReinvite,
      registerRelayKey,
      now: () => Date.now(),
      refuseDemoSiteLinks: () => false,
    });

  test("is not offered the invitation it was saved from, and offered a fresh one once, which a replay then leaves unwritten", async () => {
    const saved = webrtcInvitation(generateSharedSecret());
    const record = runnableManagedExchangeOrRefuse(
      await createManagedExchange(
        buildManagedDeposit(
          {
            documentParts: { side: "acceptor", linkageTerms: acceptedTerms },
            connection: LOCATOR,
            allowedRelays: undefined,
            rotatedSecret: generateSharedSecret(),
            retiredInvitationSecret: await invitationHistoryEntry(saved),
            choices: { label: "Riverbend quarterly" },
          },
          Date.now(),
        ),
      ),
    );

    expect(await savedExchangesForInvitation(saved)).toEqual([]);
    const before = storedRecord(record.id);
    expect(await take(record.id, await encodeInvitation(saved))).toEqual({
      kind: "used-before",
    });
    expect(storedRecord(record.id)).toEqual(before);

    const fresh = webrtcInvitation(generateSharedSecret());
    expect(await savedExchangesForInvitation(fresh)).toEqual([
      {
        id: record.id,
        label: "Riverbend quarterly",
        noRunText: "No run since you saved it",
        holdsPartnerPin: false,
        signs: false,
        partyName: record.exchangeFile.linkageTerms.identity,
      },
    ]);
    const encoded = await encodeInvitation(fresh);
    expect((await take(record.id, encoded)).kind).toBe("taken");
    const holding = storedRecord(record.id);
    expect(holding).toMatchObject({
      sharedSecret: fresh.sharedSecret,
      label: "Riverbend quarterly",
    });

    expect(await savedExchangesForInvitation(fresh)).toEqual([]);
    expect(await take(record.id, encoded)).toEqual({ kind: "in-use" });
    expect(storedRecord(record.id)).toEqual(holding);
  });

  test("held over a relay url of the partner's earlier invitation, runs once it takes a fresh one", async () => {
    const record = runnableManagedExchangeOrRefuse(
      await createManagedExchange(
        newExchange({
          side: "acceptor",
          exchangeFile: composeManagedExchangeFile({
            connection: LOCATOR,
            linkageTerms: acceptedTerms,
          }),
        }),
      ),
    );
    const stored = storedRecord(record.id) as {
      exchangeFile: { connection: object };
    };
    stored.exchangeFile.connection = {
      ...stored.exchangeFile.connection,
      invitationRelay: { turn: ["turn:relay.example.org:3478,"] },
    };
    const held = await getManagedExchange(record.id);
    expect(managedRelayUrlHold(held!)).toEqual({
      setting: "invitation-relay",
      kind: "turn",
      position: { entry: 1, url: 2 },
    });

    const fresh = webrtcInvitation(generateSharedSecret());
    expect((await take(record.id, await encodeInvitation(fresh))).kind).toBe(
      "taken",
    );
    const taken = await getManagedExchange(record.id);
    expect(managedRelayUrlHold(taken!)).toBeUndefined();
    expect(taken?.sharedSecret).toBe(fresh.sharedSecret);
  });

  test("on an exchange enrolled at a registrar, stores the registration as pending for the re-invite and registers the fresh key signed with the replaced secret", async () => {
    const registrar: RelayRegistrar = {
      url: "https://registrar.example.org",
      exchangeId: "riverbend",
    };
    const record = runnableManagedExchangeOrRefuse(
      await createManagedExchange(
        newExchange({
          side: "acceptor",
          exchangeFile: composeManagedExchangeFile({
            connection: LOCATOR,
            linkageTerms: acceptedTerms,
          }),
          relayRegistrar: registrar,
        }),
      ),
    );
    const fresh = generateSharedSecret();
    const register = vi.fn(
      (
        _replaced: RunnableManagedExchangeRecord,
        written: RunnableManagedExchangeRecord,
      ) => Promise.resolve(written),
    );

    const result = await take(
      record.id,
      await encodeInvitation(webrtcInvitation(fresh)),
      register,
    );

    expect(result.kind).toBe("taken");
    expect(storedRecord(record.id)).toMatchObject({
      sharedSecret: fresh,
      relayRegistrar: registrar,
      relayRegistrationPendingReason: "reinvite",
    });
    expect(register).toHaveBeenCalledTimes(1);
    expect(register).toHaveBeenCalledWith(
      expect.objectContaining({ sharedSecret: record.sharedSecret }),
      expect.objectContaining({ sharedSecret: fresh }),
    );
  });
});

describe("a stored record naming the session-derived signing mode", () => {
  test("lists beside an ordinary one with signing off, all else kept", async () => {
    const ordinary = await createRunnable();
    const { sharedSecret: _none, ...configurationOnly } = newExchange({
      label: "Imported configuration",
    });
    const imported = await createManagedExchange(configurationOnly);
    const signing = {
      partnerFingerprint: `${"P".repeat(42)}A`,
      identityFile: "identity.json",
    };
    const stored = storedRecord(imported.id) as {
      exchangeFile: Record<string, unknown>;
    };
    stored.exchangeFile.signing = { mode: "session-derived", ...signing };

    const listed = await listManagedExchanges();

    expect(listed).toHaveLength(2);
    expect(listed).toContainEqual(ordinary);
    expect(listed).toContainEqual({
      ...imported,
      exchangeFile: {
        ...imported.exchangeFile,
        signing: { mode: "none", ...signing },
      },
    });
    expect(stored.exchangeFile.signing).toMatchObject({
      mode: "session-derived",
    });
  });
});

describe("a stored record holding a relay url that is not valid", () => {
  const BAD_STUN = "stun:a.example.org,ftp:SECRET.example.org";

  test("lists and loads, held, and a corrected own relay lifts the hold, keeping its secret", async () => {
    const record = await createRunnable();
    const stored = storedRecord(record.id) as Record<string, unknown>;
    stored.ownRelay = { turn: [], stun: [BAD_STUN] };
    const connection = (stored.exchangeFile as { connection: object })
      .connection;
    (stored.exchangeFile as { connection: object }).connection = {
      ...connection,
      invitationRelay: { stun: [BAD_STUN] },
    };

    const entries = await listManagedExchangesDiagnostic();
    expect(entries).toEqual([
      expect.objectContaining({
        kind: "readable",
        essentials: expect.objectContaining({ id: record.id }),
      }),
    ]);
    expect((await listManagedExchanges()).map(({ id }) => id)).toEqual([
      record.id,
    ]);
    const loaded = await getManagedExchange(record.id);
    expect(loaded?.ownRelay?.stun).toEqual([BAD_STUN]);
    expect(managedRelayUrlHold(loaded!)?.setting).toBe("own-relay");

    const fixed = await updateManagedExchangeLocalFields(record.id, {
      ownRelay: { turn: [], stun: ["stun:a.example.org"] },
    });
    expect(managedRelayUrlHold(fixed)?.setting).toBe("invitation-relay");
    expect(fixed.sharedSecret).toBe(record.sharedSecret);
    expect(storedRecord(record.id)).toMatchObject({
      sharedSecret: record.sharedSecret,
      ownRelay: { stun: ["stun:a.example.org"] },
      exchangeFile: { connection: { invitationRelay: { stun: [BAD_STUN] } } },
    });
  });

  test("names no relay url for a record unreadable for another reason", async () => {
    const record = await createRunnable();
    (storedRecord(record.id) as Record<string, unknown>).label = 7;

    const [entry] = await listManagedExchangesDiagnostic();

    expect(entry).toEqual({
      kind: "unreadable",
      id: record.id,
      backedUp: false,
    });
  });
});

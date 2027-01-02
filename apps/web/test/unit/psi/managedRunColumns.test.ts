import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  inferMetadata,
  ownResultColumnNames,
} from "@alcove/linkage-terms/metadata";
import {
  runExchange,
  undeclaredColumnsForOwnResult,
} from "@alcove/exchange/exchange";
import { ConnectionError } from "@alcove/errors/errors";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { getDefaultStandardization } from "@alcove/standardization/builtInStandardization";
import { minimalExchangeResult } from "@alcove/exchange/testing/minimalExchange";
import { parseExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import { parseSensitiveYaml } from "@alcove/document-schema/sensitiveFile";

import {
  MANAGED_EXCHANGE_DB_NAME,
  MANAGED_EXCHANGE_STORE_NAME,
  createManagedExchange,
  deleteManagedExchange,
  getManagedExchange,
  putManagedExchange,
} from "@psi/managed/managedExchangeStore";
import {
  composeManagedBackup,
  parseManagedExchangeArtifact,
} from "@psi/managed/managedExchangeArtifact";
import {
  readParkedResults,
  recordRunColumnNotes,
} from "@psi/parkedResultsStore";
import { buildRunOutputs } from "@psi/runOutputs";
import { composeManagedCronExportConfig } from "@psi/managed/managedCronExport";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { prepareManagedRerunExchange } from "@psi/managed/managedPreparedExchange";
import { runManagedExchangeInBrowser } from "@psi/managed/managedRunDriver";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";
import { saveManagedRunColumns } from "@psi/managed/managedRunColumns";

import {
  MOCKED_NEXT_SECRET_INPUTS,
  storeRotationFirst,
} from "../../utils/rotationStoringRunExchange";
import { createFakeIndexedDb } from "../../utils/fakeIndexedDb";

import type * as ExchangeModule from "@alcove/exchange/exchange";
import type {
  LinkageField,
  LinkageKey,
  LinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { FakeIndexedDb } from "../../utils/fakeIndexedDb";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { PreparedExchange } from "@alcove/exchange/exchange";
import type { RunOutputs } from "@psi/runOutputs";

/**
 * What a completed run saves of the columns and cleaning it used, over the
 * in-memory model of the store: the input is read, prepared and saved by the
 * real code, and the connection, the exchange and its outputs are mocked.
 */

const beginKeyExchange = vi.hoisted(() => vi.fn(() => Promise.resolve()));

vi.mock("@psi/managed/managedRun", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  runManagedRerun: vi.fn(
    async (
      record: unknown,
      seams: {
        acquireInput: (current: unknown) => Promise<unknown>;
        handshake: (...args: Array<unknown>) => Promise<unknown>;
        dataExchange: (...args: Array<unknown>) => Promise<unknown>;
      },
    ) => {
      const input = await seams.acquireInput(record);
      const carried = await seams.handshake(input, beginKeyExchange, record);
      const exchange = await seams.dataExchange(
        carried,
        (sharedSecret: string) => Promise.resolve({ sharedSecret }),
        () => undefined,
        () => Promise.resolve(),
      );
      return { exchange, lastRun: { at: 0, outcome: "succeeded" } };
    },
  ),
}));
vi.mock("@psi/managed/managedRendezvous", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  assertManagedRendezvousPossible: vi.fn(),
  assertManagedProviderTurnTokenSaved: vi.fn(() => Promise.resolve()),
  beginManagedRendezvous: vi.fn(() =>
    Promise.resolve({ side: "acceptor", peer: {}, conn: {} }),
  ),
  managedRunRelayPlan: vi.fn(() =>
    Promise.resolve({ relaysLeftOut: [], websocketRelays: [] }),
  ),
}));
vi.mock("@psi/transport/runConnection", () => ({
  openPeerRunConnection: vi.fn(() => Promise.resolve(runConnection("webrtc"))),
}));
vi.mock("@psi/transport/relayFallback", () => ({
  openRunConnectionWithRelayFallback: vi.fn(() =>
    Promise.resolve(runConnection("webrtc")),
  ),
}));
vi.mock("@psi/managed/managedSftpRun", () => ({
  openManagedSftpRunConnection: vi.fn(() =>
    Promise.resolve(runConnection("sftp")),
  ),
}));
vi.mock("@psi/authenticateExchange", () => ({
  authenticateExchange: vi.fn((connection: MessageConnection) =>
    Promise.resolve({
      sessionKey: new Uint8Array(32),
      nextSecretInputs: MOCKED_NEXT_SECRET_INPUTS,
      applyEncryption: true,
      secretUsed: { local: "current", partner: "current" },
      negotiated: { kex: 3, protocol: 1, envelope: 1 },
      kexSuite: 3,
      connection,
    }),
  ),
}));
vi.mock("@psi/runOutputs", () => ({ buildRunOutputs: vi.fn() }));
vi.mock("@openmined/psi.js/psi_wasm_web", () => ({
  default: () => Promise.resolve({}),
}));
vi.mock("@alcove/psi/psiBackend", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadPsiBackend: vi.fn(() =>
    Promise.resolve({ library: {}, backend: "wasm" }),
  ),
}));
vi.mock("@alcove/exchange/exchange", async (importOriginal) => ({
  ...(await importOriginal<typeof ExchangeModule>()),
  runExchange: vi.fn(() => Promise.resolve(minimalExchangeResult())),
}));

const runConnection = vi.hoisted(() => (channel: "webrtc" | "sftp") => ({
  channel,
  handshakeRole: "initiator",
  connection: {
    close: () => Promise.resolve(),
    send: () => Promise.resolve(),
    receive: () => new Promise(() => undefined),
  },
  close: () => Promise.resolve(),
  release: () => undefined,
}));

const mockedRunExchange = vi.mocked(runExchange);
storeRotationFirst(mockedRunExchange);
const mockedBuildRunOutputs = vi.mocked(buildRunOutputs);

const matched = (count: number): RunOutputs => ({
  kind: "matched",
  resultsUrl: "blob:results",
  matchedRecordCount: count,
});

let fake: FakeIndexedDb;

beforeEach(() => {
  fake = createFakeIndexedDb();
  vi.stubGlobal("indexedDB", fake.factory);
  mockedBuildRunOutputs.mockReturnValue(matched(2));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const COLUMNS = ["client_id", "first_name", "last_name", "dob", "ssn"];
const ROWS = [
  ["c1", "Ada", "Lovelace", "12/25/1965", "531-24-7869"],
  ["c2", "Grace", "Hopper", "07/31/1966", "234-56-7891"],
];

const csvOf = (
  columns: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<string>>,
): File =>
  new File(
    [[columns, ...rows].map((cells) => `${cells.join(",")}\n`).join("")],
    "input.csv",
  );
const FILE = csvOf(COLUMNS, ROWS);

const linkageTerms = getDefaultLinkageTerms(
  "County Health Dept",
  inferMetadata(COLUMNS, []),
);

const CONNECTIONS = {
  webrtc: { channel: "webrtc", host: "signaling.example.org" },
  sftp: {
    channel: "sftp",
    server: {
      host: "sftp.example.org",
      path: "/exchange",
      username: "riverbend",
    },
  },
} as const;

/** An exchange saved with the blocks of `fields`, and its stored document. */
async function saved(
  fields: Partial<ExchangeSpec> = {},
  channel: keyof typeof CONNECTIONS = "webrtc",
) {
  const { linkageTerms: terms = linkageTerms, ...blocks } = fields;
  const record = runnableManagedExchangeOrRefuse(
    await createManagedExchange({
      label: "Riverbend quarterly",
      exchangeFile: {
        ...composeManagedExchangeFile({
          connection: CONNECTIONS[channel],
          linkageTerms: terms,
        }),
        ...blocks,
      },
      side: "acceptor",
      sharedSecret: generateSharedSecret(),
      ...(channel === "sftp" && {
        sftpRelayUrl: "wss://relay.example.org/sftp",
      }),
    }),
  );
  const stored = async () =>
    runnableManagedExchangeOrRefuse((await getManagedExchange(record.id))!);
  return { record, stored };
}

/** Run the exchange stored under `id` once over `file`. */
async function run(
  id: string,
  file: File = FILE,
  { signal = new AbortController().signal }: { signal?: AbortSignal } = {},
): Promise<{
  prepared: PreparedExchange | undefined;
  notices: Array<string>;
  columnNotes: Array<string>;
  warnings: Array<string>;
  failure: unknown;
}> {
  const notices: Array<string> = [];
  const columnNotes: Array<string> = [];
  const warnings: Array<string> = [];
  const record = runnableManagedExchangeOrRefuse(
    (await getManagedExchange(id))!,
  );
  mockedRunExchange.mockClear();
  const failure = await runManagedExchangeInBrowser({
    record,
    source: { kind: "file", file },
    signal,
    urls: { create: () => "blob:artifact", revoke: () => undefined },
    onWarning: (message) => warnings.push(message),
    onNotice: (message) => notices.push(message),
    onColumnsNote: (message) => columnNotes.push(message),
  }).then(
    () => undefined,
    (error: unknown) => error,
  );
  return {
    prepared: mockedRunExchange.mock.calls.at(0)?.[2],
    notices,
    columnNotes,
    warnings,
    failure,
  };
}

describe("a completed run of an exchange that states no columns or cleaning", () => {
  test.each(["webrtc", "sftp"] as const)(
    "over %s saves the ones it used",
    async (channel) => {
      const { record, stored } = await saved({}, channel);
      const { prepared, failure } = await run(record.id);
      expect(failure).toBeUndefined();

      const { metadata, standardization, ...rest } = (await stored())
        .exchangeFile;
      const {
        metadata: _m,
        standardization: _s,
        ...before
      } = record.exchangeFile;
      expect(rest).toEqual(before);
      expect(metadata?.map(({ name }) => name)).toEqual(COLUMNS);
      expect(standardization).toEqual(
        prepared!.columnSettingsUsed!.standardization,
      );
    },
  );
});

const FIELD = {
  email: { name: "email", type: "email_address" },
  born: { name: "born", type: "date_of_birth" },
} satisfies Record<string, LinkageField>;

/** Terms with a key on the email address for records with no date of birth. */
const emailWhereNoBirthDate: LinkageTerms = {
  ...linkageTerms,
  linkageFields: [FIELD.email, FIELD.born],
  linkageKeys: [
    {
      name: "EMAIL",
      elements: [{ field: "email" }],
      condition: { missingField: "born" },
    } satisfies LinkageKey,
  ],
};

describe("a date of birth the stored columns do not list", () => {
  test("is found by its name, so a key for records without one is not run for the others", async () => {
    const { record } = await saved({
      linkageTerms: emailWhereNoBirthDate,
      metadata: inferMetadata(["email"], []),
    });
    const { prepared, failure } = await run(
      record.id,
      csvOf(
        ["email", "dob"],
        [
          ["ada@example.org", "12/25/1965"],
          ["grace@example.org", ""],
        ],
      ),
    );
    expect(failure).toBeUndefined();
    expect(
      [0, 1].map((row) => prepared!.dataset.keyValues("born", row)),
    ).toEqual([["19651225"], []]);
  });
});

/** What a run of `prepared` matches on, row by row, and the label it gives
 * each row in the results. */
const readingOf = (prepared: PreparedExchange | undefined) => ({
  values: linkageTerms.linkageFields.map(({ name }) =>
    ROWS.map((_, row) => prepared!.dataset.keyValues(name, row)),
  ),
  rowLabel: prepared!.metadata.find(({ role }) => role === "identifier")?.name,
});

/** {@link FILE} with a column `name` holding `values` put first. */
const withFirst = (name: string, values: ReadonlyArray<string>): File =>
  csvOf(
    [name, ...COLUMNS],
    ROWS.map((row, at) => [values[at], ...row]),
  );

describe("the run after one that saved its columns", () => {
  test.each([
    ["a second birth date", "birth_date", ["01/02/1990", "03/04/1991"]],
    ["a second ID column", "case_id", ["x9", "x8"]],
  ])("reads the same with %s first in the file", async (_, name, values) => {
    const { record, stored } = await saved();
    const first = await run(record.id);
    const after = await stored();
    const second = await run(record.id, withFirst(name, values));
    expect(second.failure).toBeUndefined();
    expect(readingOf(second.prepared)).toEqual(readingOf(first.prepared));
    expect((await stored()).exchangeFile).toEqual(after.exchangeFile);
    expect(second.notices.join()).not.toContain("saved");

    // An exchange that saved nothing reads the added column.
    const { record: fresh } = await saved();
    const unsaved = await run(fresh.id, withFirst(name, values));
    expect(readingOf(unsaved.prepared)).not.toEqual(readingOf(first.prepared));
  });

  test("still returns every column of the input to one that asks for them all", async () => {
    const { record, stored } = await saved({ includeOwnColumns: "all" });
    const file = withFirst("notes", ["n1", "n2"]);
    const returned = async (): Promise<Array<string>> => {
      const { prepared } = await run(record.id, file);
      return ownResultColumnNames(
        prepared!.metadata,
        "all",
        undeclaredColumnsForOwnResult(prepared!),
      ).sort();
    };
    // The ID column is the rows' label, not one of these.
    const every = ["dob", "first_name", "last_name", "notes", "ssn"];
    expect(await returned()).toEqual(every);
    expect((await stored()).exchangeFile.metadata).toBeDefined();
    expect(await returned()).toEqual(every);
  });
});

test("terms that state a column this party does not send do not keep the columns from being saved", async () => {
  const { record, stored } = await saved({
    linkageTerms: { ...linkageTerms, payload: { send: [{ name: "notes" }] } },
  });
  const { failure, warnings } = await run(record.id);
  expect(failure).toBeUndefined();
  expect(warnings.join()).not.toContain("could not save");
  const { metadata } = (await stored()).exchangeFile;
  expect(metadata?.map(({ name }) => name)).toEqual(COLUMNS);
});

describe("an exchange that states one of the two", () => {
  test("gains the cleaning alone beside its columns", async () => {
    const metadata = inferMetadata(COLUMNS, []);
    const { record, stored } = await saved({ metadata });
    const { prepared, notices } = await run(record.id);
    const { exchangeFile } = await stored();
    expect(exchangeFile.metadata).toEqual(metadata);
    expect(exchangeFile.standardization).toEqual(
      prepared!.columnSettingsUsed!.standardization,
    );
    expect(notices).toContainEqual(
      expect.stringMatching(
        /^This run saved how it cleaned the columns it used: .*"dob"\. Later runs clean them the same way\. /,
      ),
    );
  });

  test("gains the columns alone beside its cleaning", async () => {
    const standardization = getDefaultStandardization(
      inferMetadata(COLUMNS, []),
      linkageTerms,
      { dateInputFormat: "MM/DD/YYYY" },
    );
    const { record, stored } = await saved({ standardization });
    const { notices } = await run(record.id);
    const { exchangeFile } = await stored();
    expect(exchangeFile.standardization).toEqual(standardization);
    expect(exchangeFile.metadata?.map(({ name }) => name)).toEqual(COLUMNS);
    expect(notices).toContainEqual(
      expect.stringMatching(
        /^This run saved the columns it used: .*"dob"\. Later runs use the same ones\. /,
      ),
    );
  });

  test("gains nothing where it states both", async () => {
    const metadata = inferMetadata(COLUMNS, []);
    const standardization = getDefaultStandardization(metadata, linkageTerms);
    const { record, stored } = await saved({ metadata, standardization });
    const { notices } = await run(record.id);
    expect((await stored()).exchangeFile).toEqual(record.exchangeFile);
    expect(notices.join()).not.toContain("columns it used");
  });
});

describe("a run that saves nothing", () => {
  /** Run over a fresh exchange and check that it holds no more than before. */
  const savesNothing = async (signal?: AbortSignal) => {
    const { record, stored } = await saved();
    const result = await run(record.id, FILE, { signal });
    expect((await stored()).exchangeFile).toEqual(record.exchangeFile);
    expect([...result.notices, ...result.warnings].join()).not.toContain(
      "This run saved",
    );
    return result;
  };

  test("failed during the exchange", async () => {
    mockedRunExchange.mockRejectedValueOnce(
      new ConnectionError("the data channel closed", "transport"),
    );
    expect((await savesNothing()).failure).toBeInstanceOf(ConnectionError);
  });

  test("was stopped during the exchange", async () => {
    const stop = new AbortController();
    mockedRunExchange.mockImplementationOnce(() => {
      stop.abort();
      return Promise.reject(new DOMException("stopped", "AbortError"));
    });
    expect((await savesNothing(stop.signal)).failure).toBeDefined();
  });

  test("was stopped as its results were built", async () => {
    const stop = new AbortController();
    mockedBuildRunOutputs.mockImplementationOnce(() => {
      stop.abort();
      return matched(2);
    });
    await savesNothing(stop.signal);
  });

  test.each<[string, RunOutputs]>([
    ["matched no record", matched(0)],
    [
      "counted no record",
      { kind: "counted", intersectionCount: 0, countReportedByPartner: false },
    ],
    [
      "was told that no record matched",
      { kind: "counted", intersectionCount: 0, countReportedByPartner: true },
    ],
  ])("%s", async (_, outputs) => {
    mockedBuildRunOutputs.mockReturnValueOnce(outputs);
    expect((await savesNothing()).failure).toBeUndefined();
  });
});

test("a run that gives this party neither a result nor a count saves its columns", async () => {
  mockedBuildRunOutputs.mockReturnValueOnce({ kind: "withheld" });
  const { record, stored } = await saved();
  await run(record.id);
  const { metadata, standardization } = (await stored()).exchangeFile;
  expect(metadata).toBeDefined();
  expect(standardization).toBeDefined();
});

describe("a change made to the exchange while it runs", () => {
  /** Store what `change` makes of the exchange during its run's exchange, and
   * return what is stored then and after the run. */
  async function changedDuringRun(
    change: (exchangeFile: ExchangeSpec) => ExchangeSpec,
    fields: Partial<ExchangeSpec> = {},
  ) {
    const { record, stored } = await saved(fields);
    let changed: ExchangeSpec | undefined;
    mockedRunExchange.mockImplementationOnce(async () => {
      const now = await stored();
      changed = change(now.exchangeFile);
      await putManagedExchange({ ...now, exchangeFile: changed });
      return minimalExchangeResult();
    });
    const { failure, notices } = await run(record.id);
    expect(failure).toBeUndefined();
    return { changed: changed!, after: (await stored()).exchangeFile, notices };
  }

  const chosen = inferMetadata(["client_id", "first_name"], []);

  test.each<[string, (exchangeFile: ExchangeSpec) => ExchangeSpec]>([
    ["columns", (file) => ({ ...file, metadata: chosen })],
    [
      "cleaning",
      (file) => ({
        ...file,
        standardization: getDefaultStandardization(chosen, file.linkageTerms),
      }),
    ],
    [
      "linkage keys",
      (file) => ({
        ...file,
        linkageTerms: {
          ...file.linkageTerms,
          linkageKeys: file.linkageTerms.linkageKeys.slice(1),
        },
      }),
    ],
    [
      "linkage fields",
      (file) => ({
        ...file,
        linkageTerms: {
          ...file.linkageTerms,
          linkageFields: file.linkageTerms.linkageFields.map((field) => ({
            ...field,
            ...(field.type === "last_name" && { constraints: {} }),
          })),
        },
      }),
    ],
    [
      "choice of its own columns",
      (file) => ({ ...file, includeOwnColumns: "all" }),
    ],
  ])("to its %s is kept, and nothing is saved", async (_, change) => {
    const { changed, after, notices } = await changedDuringRun(change);
    expect(after).toEqual(changed);
    expect(notices.join()).not.toContain("This run saved");
  });

  test("to a stored block keeps the other one from being saved", async () => {
    const { changed, after } = await changedDuringRun(
      (file) => ({ ...file, metadata: chosen }),
      { metadata: inferMetadata(COLUMNS, []) },
    );
    expect(after).toEqual(changed);
  });

  test("to something else is kept beside the columns saved", async () => {
    const { after } = await changedDuringRun((file) => ({
      ...file,
      csvDelimiter: ";",
    }));
    expect(after.csvDelimiter).toBe(";");
    expect(after.metadata?.map(({ name }) => name)).toEqual(COLUMNS);
  });

  test("that removes it stores nothing and says nothing of the columns", async () => {
    const { record } = await saved();
    await deleteManagedExchange(record.id);
    expect(
      await saveManagedRunColumns({
        id: record.id,
        read: record.exchangeFile,
        prepared: prepareManagedRerunExchange(
          record.exchangeFile,
          ROWS.map((row) =>
            Object.fromEntries(COLUMNS.map((name, at) => [name, row[at]])),
          ),
          COLUMNS,
        ),
        matchedRecords: 2,
      }),
    ).toEqual({ information: [], warnings: [] });
    expect(await getManagedExchange(record.id)).toBeUndefined();
  });
});

describe("dates that fit more than one layout", () => {
  const AMBIGUOUS = csvOf(COLUMNS, [
    ["c1", "Ada", "Lovelace", "01/02/1965", "531-24-7869"],
    ["c2", "Grace", "Hopper", "03/04/1966", "234-56-7891"],
  ]);

  test("keep the cleaning out until a later file settles them", async () => {
    const { record, stored } = await saved();
    const first = await run(record.id, AMBIGUOUS);
    const columnsOnly = (await stored()).exchangeFile;
    expect(columnsOnly.metadata?.map(({ name }) => name)).toEqual(COLUMNS);
    expect(columnsOnly.standardization).toBeUndefined();
    expect(first.notices).toContainEqual(
      expect.stringMatching(/^This run saved the columns it used: /),
    );
    expect(first.warnings).toContain(
      "This run did not save how it cleaned its columns. It read the dates in " +
        '"dob" as MM/DD/YYYY, and they do not show that this is right. If it ' +
        "is right, do nothing. If it is not, matches may be missing: write the " +
        "dates in your file as YYYY-MM-DD, then run the exchange again.",
    );

    const settled = await run(record.id);
    const both = (await stored()).exchangeFile;
    expect(both.metadata).toEqual(columnsOnly.metadata);
    expect(JSON.stringify(both.standardization)).toContain("MM/DD/YYYY");
    expect(settled.warnings.join()).not.toContain("did not save");
  });
});

test("the lines on the columns reach a scheduled run, which keeps them for the next visit", async () => {
  const { record } = await saved();
  const { notices, columnNotes } = await run(record.id);
  expect(columnNotes).toHaveLength(1);
  expect(notices).toEqual(expect.arrayContaining(columnNotes));

  const at = new Date();
  await recordRunColumnNotes(record.id, at.toISOString(), columnNotes);
  expect(await readParkedResults(record.id)).toMatchObject({
    kind: "parked",
    results: {
      entries: [{ kind: "column-notes", runAt: at.toISOString(), columnNotes }],
    },
  });
});

test("a save the browser refuses leaves the run complete, and says what was not saved", async () => {
  const { record, stored } = await saved();
  mockedBuildRunOutputs.mockImplementationOnce(() => {
    fake.failRequests(
      ({ store, operation }) =>
        store === MANAGED_EXCHANGE_STORE_NAME && operation === "put",
      new DOMException("the disk is full", "QuotaExceededError"),
    );
    return matched(2);
  });
  const { failure, warnings } = await run(record.id);
  expect(failure).toBeUndefined();
  expect(warnings).toContain(
    "This exchange is complete, but this browser could not save the columns " +
      "it used and how it cleaned them, so a later run may choose other " +
      "columns. Reason: this browser's storage is full. The next run tries " +
      "again.",
  );
  expect((await stored()).exchangeFile).toEqual(record.exchangeFile);
});

test("nothing of a column's values is stored", async () => {
  const { record } = await saved();
  await run(record.id);
  const stored = JSON.stringify(
    fake.stored(
      MANAGED_EXCHANGE_DB_NAME,
      MANAGED_EXCHANGE_STORE_NAME,
      record.id,
    ),
  );
  expect(stored).toContain('"dob"');
  // Short values can occur by chance in the exchange's id or secret.
  for (const value of ROWS.flat().filter(({ length }) => length > 5))
    expect(stored).not.toContain(value);
});

test("a backup and the command line's file hold the saved blocks", async () => {
  const { record, stored } = await saved();
  await run(record.id);
  const after = await stored();
  const { metadata, standardization } = after.exchangeFile;
  expect(metadata).toBeDefined();

  const backup = parseManagedExchangeArtifact(
    composeManagedBackup(after, undefined).serialized,
  ).exchangeDocument;
  const exported = composeManagedCronExportConfig(after).config.text;
  for (const text of [backup, exported])
    expect(
      parseExchangeSpec(parseSensitiveYaml(text, "alcove.yaml")),
    ).toMatchObject({ metadata, standardization });
});

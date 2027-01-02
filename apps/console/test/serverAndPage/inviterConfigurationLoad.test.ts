import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import {
  ExchangeSpecSchema,
  parseExchangeSpec,
} from "@alcove/exchange-file/exchangeSpec";
import {
  assertFanOutImplemented,
  assertStandardizationMatchesTerms,
} from "@alcove/standardization/linkageSatisfiability";
import {
  disclosedColumnNames,
  inferMetadataForEveryColumn,
} from "@alcove/linkage-terms/metadata";
import {
  snakeizeKey,
  snakeizeKeys,
} from "@alcove/document-schema/camelizeKeys";
import { LinkageTermsUnsatisfiableError } from "@alcove/errors/errors";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { prepareForExchange } from "@alcove/exchange/exchange";
import { termsUpdateFor } from "@alcove/exchange-file/termsUpdate";

import {
  CONNECTION_TUNING_DEFAULT,
  SFTP_CONNECTION_TUNING,
  withConnectionTuning,
} from "@console/connectionTuningModel";
import {
  EXCHANGE_FILES_DEFAULT,
  exchangeFilesOptions,
} from "@exchange/exchangeFilesModel";
import {
  RECEIPTS_DEFAULT,
  partnerFingerprintStatement,
  receiptsIntentFields,
  receiptsSummary,
} from "@psi/receiptsModel";

import {
  CONFIGURATION_LOAD_SEALED,
  MOUNTED_CONFIGURATION_UNREAD,
  editedTermsWarning,
  keysNotSuppliedNotice,
  mountedConfigurationNotices,
  mountedConfigurationOfferable,
  openedPartnerFingerprint,
  runWithheldReason,
  withTermsNotApplied,
} from "@console/mountedConfiguration";
import {
  HELD_TERMS_SETTINGS,
  canonicalPartnerBoundTerms,
  csvDelimiterFromDocument,
  editorWithLoadedTerms,
  termsSettingsStatedBy,
  termsSettingsWithNoControl,
} from "@console/loadedConfig";
import {
  INITIAL_CSV_DELIMITER_CHOICE,
  resolveCsvDelimiter,
} from "@components/csvDelimiterChoice";
import {
  configurationCheckClean,
  shownConfigurationProblems,
} from "@console/configurationCheck";
import {
  editorFromCsv,
  editorOffersUseBuiltInRules,
  editorWithAuthoredDraft,
  editorWithBuiltInKeys,
  editorWithColumnDisclosure,
  editorWithFieldCleaningSettings,
  editorWithFieldInput,
  editorWithFieldSteps,
  editorWithImportedTerms,
  editorWithIncludeMatchingKey,
  editorWithIncludeOwnColumns,
  editorWithKeyEnabled,
  editorWithKeyMoved,
  editorWithOutputDirection,
  editorWithPastedConfiguration,
  resetToRecommended,
} from "@psi/inviterEditor";
import {
  inviterCreateStatus,
  reviewValidation,
  spineProblems,
} from "@psi/inviterModel";
import { EMPTY_SFTP_FORM } from "@console/sftpConnectionForm";
import { configurationHandBack } from "@console/configurationHandBack";

import {
  addKey,
  buildAdvancedInvite,
  buildAdvancedTerms,
  commonIdsToBind,
  draftOffersBuiltInKeys,
  removeKey,
  updateElementAt,
} from "@psi/authoring/advancedInvite";

import {
  CONSOLE_INVITER_SCREEN_INITIAL as INVITER_SCREEN_INITIAL,
  consoleInviterScreenReducer as inviterScreenReducer,
  keysFromOpenedConfiguration,
  openedTermsSaved,
  openedTermsStanding,
} from "@console/consoleInviterScreenModel";
import { fileStepView, sectionToRestore } from "@exchange/inviterScreenModel";

import {
  TERMS_UPDATE_FILE_TERMS_NOTE,
  termsUpdateFileTermsNote,
} from "@console/termsUpdateModel";

import {
  JOB_FILE_NAMES,
  jobCreateIntentSchema,
} from "@alcove/console-job-api/intentSchemas";
import { JobManager } from "@jobs/jobManager";
import { composeSftpConfigSpec } from "@jobs/intentConfig";
import { intentFor } from "@psi/jobClient/serverJobExchangeDriver";
import { inviterServerJobConfig } from "@console/inviterServerJob";

import { disclosureOf, disclosureOptions } from "@psi/metadataEditing";
import { importLinkageTerms } from "@psi/linkageTermsIO";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import {
  referenceConfigurationYaml,
  referenceCsv,
  referenceMetadata,
} from "../../../web/test/utils/referenceFanOutConfiguration";

import {
  STUB_CLI_PATH,
  VALID_SHARED_SECRET,
  testSftpServerEntry,
} from "../utils/jobFixtures";
import type { z } from "zod";

import type { AcquiredCsv, InviterEditor } from "@psi/inviterEditor";
import type { ColumnMetadata, Metadata } from "@alcove/linkage-terms/metadata";
import type {
  JobInputSource,
  ServerJobExchangeTransport,
} from "@psi/jobClient/serverJobExchangeDriver";
import type { ConfigurationCheck } from "@psi/jobClient/configurationCheckClient";
import type { DisclosedExchangeDocument } from "@alcove/console-job-api/disclosedConfiguration";
import type { ConsoleInviterScreenState as InviterScreenState } from "@console/consoleInviterScreenModel";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { MountedConfigurationAnswer } from "@psi/jobClient/mountedConfigClient";
import type { OutputDirection } from "@psi/authoring/advancedInvite";
import type { ProfiledJobInput } from "@psi/jobClient/workInputClient";

// Opening a mounted configuration into the inviter console: which authoring step
// each block of the document fills, that a setting the file omits keeps the
// model's own default, and that a run started from a loaded configuration
// composes the same driver config a hand-authored one does. The defaults are
// asserted against the models' exported constants rather than restated here.

const FINGERPRINT = "SHA256:BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBA";
const PARTNER_FINGERPRINT = "CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCA";

/** An `alcove invite --save` sftp document: a host and pin, both cards' tuning,
 * a non-default delimiter, own columns, a signed receipt and a retention note. */
function sftpDocument(
  overrides: Partial<DisclosedExchangeDocument> = {},
): DisclosedExchangeDocument {
  return {
    channel: "sftp",
    server: {
      host: "sftp.partner.example",
      port: 2222,
      path: "/exchange",
      username: "county",
      hostKeyFingerprint: FINGERPRINT,
      keyboardInteractive: true,
      credentialMethod: "private_key",
    },
    options: {
      pollIntervalMs: 120_000,
      peerTimeoutMs: 3_600_000,
      maxReconnectAttempts: 7,
      connectionPerPoll: true,
      retainFiles: true,
      timestampInFilename: true,
      locklessRendezvous: true,
      peerId: "county",
      writeWithoutRenaming: true,
    },
    linkageTerms: getDefaultLinkageTerms("County Health"),
    includeOwnColumns: "all",
    includeMatchingKey: true,
    csvDelimiter: "|",
    retentionDisposition: "Filed with the 2026 cohort, kept seven years.",
    signing: { mode: "certificate", partnerFingerprint: PARTNER_FINGERPRINT },
    ...overrides,
  };
}

function loadedInto(
  state: InviterScreenState,
  document: DisclosedExchangeDocument,
  carriedThrough: Array<string> = [],
  warnings: Array<string> = [],
): InviterScreenState {
  const answer: MountedConfigurationAnswer = {
    kind: "opened",
    document,
    carriedThrough,
    warnings,
  };
  return inviterScreenReducer(state, {
    type: "mounted-configuration-read",
    answer,
  });
}

const COLUMNS = ["client_id", "first_name", "last_name", "dob", "program_code"];

function acquired(): AcquiredCsv {
  return {
    fileName: "clients.csv",
    sizeBytes: 4096,
    rawRows: [
      {
        client_id: "17",
        first_name: "Alice",
        last_name: "Smith",
        dob: "1990-01-02",
        program_code: "A7",
      },
    ],
    columns: COLUMNS,
    rowCount: 1,
  };
}

function profileOf(csv: AcquiredCsv): ProfiledJobInput {
  return {
    name: csv.fileName,
    sizeBytes: csv.sizeBytes,
    modifiedAt: 1_700_000_000_000,
    rowCount: csv.rowCount,
    columns: csv.columns,
    sanitizedColumnPositions: [],
    columnSamples: new Map(),
    dateInputFormats: new Map(),
  };
}

/** The delimiter the console's current choice reads a file by. */
function currentDelimiter(state: InviterScreenState): string | undefined {
  const resolved = resolveCsvDelimiter(state.delimiterChoice);
  return resolved.ok ? resolved.delimiter : undefined;
}

/** The box the file step shows over an opened configuration. */
const fileAlert = (state: InviterScreenState) =>
  fileStepView(state, { reading: false, keysFromFile: true }).alert;

/** The console's commit of a mounted input file, profiled by the current
 * delimiter: the draft is seeded from the file's own headers, as it is for a
 * console with no configuration open. */
function withFileCommitted(
  state: InviterScreenState,
  csv: AcquiredCsv,
): InviterScreenState {
  return inviterScreenReducer(state, {
    type: "console-file-seeded",
    source: profileOf(csv),
    delimiter: currentDelimiter(state),
    acquired: csv,
    editor: editorFromCsv("County Health", csv),
    sanitizedPositions: [],
  });
}

/** The screen's derivation of the draft from the open configuration and the
 * committed file: the import rebuilds each binding against that file's own
 * columns, and the reducer books what it could not apply. Runs at every commit
 * the configuration is open for, and is a no-op over a file it already
 * reached. */
function withLoadedTermsDerived(state: InviterScreenState): InviterScreenState {
  const open = state.loadedConfiguration;
  const csv = state.acquired;
  if (open === undefined || csv === undefined || state.editor === undefined)
    throw new Error("expected an open configuration over a committed file");
  if (state.loadedTermsFile === csv) return state;
  const applied = editorWithLoadedTerms(
    editorWithIncludeMatchingKey(
      editorWithIncludeOwnColumns(state.editor, open.ownColumns),
      open.matchingKey,
    ),
    csv,
    open,
  );
  return inviterScreenReducer(state, {
    type: "loaded-terms-applied",
    file: csv,
    editor: applied.editor,
    notApplied: applied.notApplied,
    notCovered: applied.notCovered,
    keysNotSupplied: applied.keysNotSupplied,
  });
}

/** A file committed with the open configuration's terms derived over it, the
 * pair the screen runs for every file while a configuration is open. */
function withFileRead(
  state: InviterScreenState,
  csv: AcquiredCsv = acquired(),
): InviterScreenState {
  return withLoadedTermsDerived(withFileCommitted(state, csv));
}

/** A configuration's `metadata` for this file: the roles inference gives each
 * header, the record identifier held back, and `program_code`, which inference
 * does not recognize and so leaves unsent, declared as sent. */
function documentColumns(columns: Array<string> = COLUMNS): Metadata {
  return inferMetadataForEveryColumn(columns, []).map((column) => {
    if (column.role === "identifier") return { ...column, isPayload: false };
    if (column.name === "program_code")
      return { ...column, role: "payload" as const, isPayload: true };
    return column;
  });
}

/** A document's own `metadata`: every column this file has, with `program_code`
 * stated as one this party keeps to itself. */
function statedColumns(): Metadata {
  return documentColumns().map((column) =>
    column.name === "program_code"
      ? { ...column, role: "ignored" as const, isPayload: false }
      : column,
  );
}

/** The same document stating four of the file's five columns: `program_code`,
 * the one column {@link documentColumns} sends to the partner, goes unnamed. */
function fourOfFiveColumns(): Metadata {
  return documentColumns(COLUMNS.slice(0, 4));
}

/** Whether the terms `editor` builds differ from the opened file's. */
function termsEditedSinceOpened(
  baseline: string | undefined,
  editor: InviterEditor,
): boolean {
  return (
    baseline !== undefined &&
    canonicalPartnerBoundTerms(buildAdvancedInvite(editor.draft)) !== baseline
  );
}

function columnRole(state: InviterScreenState, name: string) {
  return state.editor?.draft.metadata.find((column) => column.name === name);
}

/** {@link noticesOf} without the one naming matching keys: the default terms
 * most documents here state have keys over fields this file has no column for. */
function settingNoticesOf(state: InviterScreenState): Array<string> {
  return noticesOf(state).filter((text) => !text.includes("matching key"));
}

/** The notices the load control shows for a screen state, read the way the
 * screen reads them, warnings then information. */
function noticesOf(state: InviterScreenState): Array<string> {
  const { warnings, information } = mountedConfigurationNotices(
    state.mountedConfiguration,
    state.editor === undefined
      ? undefined
      : state.loadedTermsFile !== undefined &&
          state.loadedTermsFile === state.acquired
        ? {
            termsSettingsStated: termsSettingsStatedBy(state.editor),
            commonIdsWithoutColumn: commonIdsToBind(
              state.editor.draft,
            ).fields.map(({ name }) => name),
          }
        : {},
  );
  return [...warnings, ...information];
}

/** The screen with the matched results going where this direction sends them,
 * the choice the review step makes. */
function withOutputDirection(
  state: InviterScreenState,
  direction: OutputDirection,
): InviterScreenState {
  if (state.editor === undefined) throw new Error("expected a seated editor");
  return inviterScreenReducer(state, {
    type: "editor-applied",
    editor: editorWithOutputDirection(state.editor, direction),
  });
}

describe("every step the document covers is filled in", () => {
  const state = loadedInto(INVITER_SCREEN_INITIAL, sftpDocument());

  test("the connection step opens on the file's host, pin, and method", () => {
    expect(state.loadedSftpForm).toEqual({
      ...EMPTY_SFTP_FORM,
      host: "sftp.partner.example",
      port: "2222",
      username: "county",
      remoteDirectory: "/exchange",
      hostKeyFingerprint: FINGERPRINT,
      method: "private_key",
      keyboardInteractive: true,
    });
  });

  test("connection tuning reads the durations in their coarsest unit", () => {
    expect(state.connectionTuning).toEqual({
      ...CONNECTION_TUNING_DEFAULT,
      pollInterval: { magnitude: "2", unit: "m" },
      peerTimeout: { magnitude: "1", unit: "h" },
      maxReconnectAttempts: "7",
      connectionPerPoll: true,
    });
  });

  test("file handling reads retain mode and the toggles that travel with it", () => {
    expect(state.exchangeFiles).toEqual({
      retainFiles: true,
      timestampInFilename: "on",
      locklessRendezvous: "on",
      peerId: "county",
      writeWithoutRenaming: true,
    });
  });

  test("receipts read the signing mode and the retention note", () => {
    expect(state.receipts).toEqual({
      ...RECEIPTS_DEFAULT,
      mode: "certificate",
      retentionDisposition: "Filed with the 2026 cohort, kept seven years.",
    });
  });

  test("the delimiter control opens on the character the file states", () => {
    const choice = csvDelimiterFromDocument(sftpDocument().csvDelimiter);
    const resolved = resolveCsvDelimiter(choice);
    expect(resolved.ok && resolved.delimiter).toBe("|");
  });

  test("the terms, own-column and matched-key choices and transport are held while it is open", () => {
    expect(state.loadedConfiguration).toEqual({
      linkageTerms: sftpDocument().linkageTerms,
      ownColumns: "all",
      matchingKey: true,
      transport: "sftp",
    });
  });

  test("the notices beside the control report both lists", () => {
    const withLists = loadedInto(
      INVITER_SCREEN_INITIAL,
      sftpDocument(),
      ["added_setting"],
      ["connection.server.private_key"],
    );
    expect(withLists.mountedConfiguration).toEqual({
      status: "opened",
      channel: "sftp",
      carriedThrough: ["added_setting"],
      warnings: ["connection.server.private_key"],
      runsInPlace: true,
      sftpServer: sftpDocument().server,
      partnerFingerprint: PARTNER_FINGERPRINT,
    });
  });
});

/** The partner line the receipts card renders for this screen state, derived
 * as `ConsoleInviterScreen` derives it. */
function partnerLine(state: InviterScreenState): string | undefined {
  return partnerFingerprintStatement(
    state.receipts,
    openedPartnerFingerprint(state.mountedConfiguration),
  );
}

/** The card's closed summary for this screen state, derived the same way. */
function closedSummary(state: InviterScreenState): string {
  return receiptsSummary(
    state.receipts,
    openedPartnerFingerprint(state.mountedConfiguration),
  );
}

describe("the receipts card's partner line follows the opened configuration", () => {
  const FROM_FILE =
    `From alcove.yaml (signing.partner_fingerprint): ${PARTNER_FINGERPRINT}. ` +
    "The exchange accepts only this signing key from your partner.";
  const NONE_YET =
    "None yet. The first exchange accepts the signing key your " +
    "partner signs with and shows you its fingerprint.";
  const SAVED_SUMMARY =
    "Signed receipt, retention note, partner fingerprint set at first exchange";
  const noPin = (
    channel: "sftp" | "filedrop" | "webrtc",
  ): DisclosedExchangeDocument =>
    channel === "sftp"
      ? { ...sftpDocument(), signing: { mode: "certificate" } }
      : {
          channel,
          ...(channel === "webrtc"
            ? { signalingServer: "wss://signal.example.org/api/" }
            : {}),
          linkageTerms: getDefaultLinkageTerms("County Health"),
          retentionDisposition: "Filed with the 2026 cohort.",
          signing: { mode: "certificate" },
        };
  const opened = loadedInto(INVITER_SCREEN_INITIAL, sftpDocument());

  test("a run of the opened file states the file's fingerprint", () => {
    expect(partnerLine(opened)).toBe(FROM_FILE);
  });

  test("a run of an opened shared-folder file states the file's fingerprint", () => {
    const filedrop = loadedInto(INVITER_SCREEN_INITIAL, {
      ...noPin("filedrop"),
      signing: { mode: "certificate", partnerFingerprint: PARTNER_FINGERPRINT },
    });
    expect(partnerLine(filedrop)).toBe(FROM_FILE);
  });

  test("a run of an opened sftp file holding none says the first exchange sets it", () => {
    const file = loadedInto(INVITER_SCREEN_INITIAL, noPin("sftp"));
    expect(partnerLine(file)).toBe(NONE_YET);
    expect(closedSummary(file)).toBe(SAVED_SUMMARY);
  });

  test("a run of an opened shared-folder file holding none says the first exchange sets it", () => {
    const file = loadedInto(INVITER_SCREEN_INITIAL, noPin("filedrop"));
    expect(partnerLine(file)).toBe(NONE_YET);
    expect(closedSummary(file)).toBe(SAVED_SUMMARY);
  });

  test("a run of an opened webrtc file holding none says the first exchange sets it", () => {
    const file = loadedInto(INVITER_SCREEN_INITIAL, noPin("webrtc"));
    expect(partnerLine(file)).toBe(NONE_YET);
    expect(closedSummary(file)).toBe(SAVED_SUMMARY);
  });

  test("closing the file states none once signing is chosen again", () => {
    const closed = inviterScreenReducer(opened, {
      type: "loaded-configuration-discarded",
    });
    expect(partnerLine(closed)).toBeUndefined();
    expect(
      partnerLine(
        inviterScreenReducer(closed, {
          type: "receipts-chosen",
          draft: { ...closed.receipts, mode: "certificate" },
        }),
      ),
    ).toBe(NONE_YET);
  });

  test("opening another file states that file's fingerprint, or none", () => {
    const other = "D".repeat(42) + "A";
    const fileB = sftpDocument();
    expect(
      partnerLine(
        loadedInto(opened, {
          ...fileB,
          signing: { mode: "certificate", partnerFingerprint: other },
        }),
      ),
    ).toBe(FROM_FILE.replace(PARTNER_FINGERPRINT, other));
    expect(
      partnerLine(
        loadedInto(opened, { ...fileB, signing: { mode: "certificate" } }),
      ),
    ).toBe(NONE_YET);
  });

  test("a fingerprint the file keeps while signing is off is not shown", () => {
    const unsigned = loadedInto(INVITER_SCREEN_INITIAL, {
      ...sftpDocument(),
      signing: { mode: "none", partnerFingerprint: PARTNER_FINGERPRINT },
    });
    expect(partnerLine(unsigned)).toBeUndefined();
    expect(
      partnerLine(
        inviterScreenReducer(unsigned, {
          type: "receipts-chosen",
          draft: { ...unsigned.receipts, mode: "certificate" },
        }),
      ),
    ).toBe(FROM_FILE);
  });
});

describe("what the page says of the check once the file is rewritten", () => {
  const CLEAN: ConfigurationCheck = { status: "checked", problems: [] };
  const FOUND: ConfigurationCheck = {
    status: "checked",
    problems: [{ setting: "connection.path" }],
  };
  const FILES: Array<[string, DisclosedExchangeDocument]> = [
    [
      "filedrop",
      { channel: "filedrop", linkageTerms: getDefaultLinkageTerms("County") },
    ],
    [
      "webrtc",
      {
        channel: "webrtc",
        signalingServer: "wss://signal.example.org/api/",
        linkageTerms: getDefaultLinkageTerms("County"),
      },
    ],
  ];
  const checked = (state: InviterScreenState, check: ConfigurationCheck) =>
    inviterScreenReducer(state, {
      type: "opened-configuration-checked",
      check,
    });
  const rewritten = (state: InviterScreenState) =>
    inviterScreenReducer(state, { type: "opened-configuration-rewritten" });
  const said = (state: InviterScreenState) => {
    const context = {
      receipts: state.receipts,
      onReviewStep: false,
    };
    return {
      clean: configurationCheckClean(state.mountedConfiguration, context),
      problems: shownConfigurationProblems(state.mountedConfiguration, context)
        .length,
    };
  };
  const signedInCard = (state: InviterScreenState): InviterScreenState => ({
    ...state,
    receipts: { ...state.receipts, mode: "certificate" },
  });

  test.each(FILES)(
    "a %s file's clean check says nothing until the rewritten file's check answers",
    (_channel, document) => {
      const open = checked(loadedInto(INVITER_SCREEN_INITIAL, document), CLEAN);
      expect(said(open).clean).toBe(true);
      const after = rewritten(open);
      expect(after.mountedConfiguration).toMatchObject({ status: "opened" });
      expect(after.mountedConfiguration).toHaveProperty("check", undefined);
      expect(said(after)).toEqual({ clean: false, problems: 0 });
      expect(said(checked(after, CLEAN)).clean).toBe(true);
      expect(said(checked(after, FOUND))).toEqual({
        clean: false,
        problems: 1,
      });
    },
  );

  test.each(FILES)(
    "a %s file's problems stay until the rewritten file's check answers",
    (_channel, document) => {
      const after = rewritten(
        checked(loadedInto(INVITER_SCREEN_INITIAL, document), FOUND),
      );
      expect(said(after)).toEqual({ clean: false, problems: 1 });
      expect(said(checked(after, CLEAN))).toEqual({
        clean: true,
        problems: 0,
      });
    },
  );

  test.each(FILES)(
    "the default key of a %s file is judged once a signed run is saved and checked",
    (_channel, document) => {
      const open = signedInCard(
        checked(loadedInto(INVITER_SCREEN_INITIAL, document), CLEAN),
      );
      expect(said(open).clean).toBe(false);
      const after = rewritten(open);
      expect(said(after).clean).toBe(false);
      const signed = checked(after, {
        ...CLEAN,
        signing: { mode: "certificate" },
      });
      expect(said(signed).clean).toBe(true);
    },
  );

  test.each(FILES)(
    "a problem with the key a signed save of a %s file wrote into it is shown",
    (_channel, document) => {
      const after = rewritten(
        signedInCard(
          checked(loadedInto(INVITER_SCREEN_INITIAL, document), CLEAN),
        ),
      );
      const problems = [
        {
          setting: "signing.identity_file",
          found: {
            cause: "identityMalformed" as const,
            subject: "/work/.alcove-signing-identity.json",
            remedy: { kind: "runCommand" as const },
          },
        },
      ];
      const signing = {
        mode: "certificate" as const,
        identityFile: "/work/.alcove-signing-identity.json",
      };
      expect(
        said(checked(after, { status: "checked", problems, signing })),
      ).toEqual({ clean: false, problems: 1 });
      expect(said(checked(after, { ...CLEAN, signing })).clean).toBe(true);
    },
  );

  test("a write answering after the configuration was closed changes nothing", () => {
    const closed = inviterScreenReducer(
      loadedInto(INVITER_SCREEN_INITIAL, FILES[0][1]),
      { type: "loaded-configuration-discarded" },
    );
    expect(rewritten(closed).mountedConfiguration).toEqual(
      closed.mountedConfiguration,
    );
  });
});

describe("a shared-folder configuration", () => {
  const document: DisclosedExchangeDocument = {
    channel: "filedrop",
    options: { retainFiles: true },
    linkageTerms: getDefaultLinkageTerms("County Health"),
  };
  const state = loadedInto(INVITER_SCREEN_INITIAL, document);

  test("names no host, so the connection step keeps its empty form", () => {
    expect(state.loadedSftpForm).toBeUndefined();
  });

  test("still fills the file-handling step", () => {
    // Retain mode as the file states it; the two toggles it implies stay unset,
    // so the card leaves their keys off and the library applies its own.
    expect(state.exchangeFiles).toEqual({
      ...EXCHANGE_FILES_DEFAULT,
      retainFiles: true,
    });
  });

  test("holds the own settings it filled in as the baseline a save compares against", () => {
    expect(state.openedOwnSettings?.retainFiles).toBe(true);
    const saved = { ...state.openedOwnSettings!, peerId: "site-a" };
    expect(
      inviterScreenReducer(state, {
        type: "opened-settings-saved",
        settings: saved,
      }).openedOwnSettings,
    ).toBe(saved);
    expect(
      inviterScreenReducer(state, { type: "loaded-configuration-discarded" })
        .openedOwnSettings,
    ).toBeUndefined();
  });
});

describe("a setting the file omits keeps the authoring default", () => {
  const state = loadedInto(INVITER_SCREEN_INITIAL, {
    channel: "sftp",
    server: { host: "sftp.partner.example" },
    linkageTerms: getDefaultLinkageTerms("County Health"),
  });

  test("both option cards start where a fresh console starts them", () => {
    expect(state.connectionTuning).toEqual(CONNECTION_TUNING_DEFAULT);
    expect(state.exchangeFiles).toEqual(EXCHANGE_FILES_DEFAULT);
  });

  test("receipts stay at no receipt and no note", () => {
    expect(state.receipts).toEqual(RECEIPTS_DEFAULT);
  });

  test("the own-column choice held for the file step is the model's own", () => {
    expect(state.loadedConfiguration?.ownColumns).toBe("none");
  });

  test("the matched-key choice held for the file step is off", () => {
    expect(state.loadedConfiguration?.matchingKey).toBe(false);
  });
});

describe("a load that does not proceed changes no step", () => {
  test.each([
    ["a refusal", { kind: "refused", error: "runs over webrtc" }],
    ["an absent mount", { kind: "absent" }],
    ["a read that did not answer", { kind: "unavailable" }],
  ] as ReadonlyArray<[string, MountedConfigurationAnswer]>)(
    "%s leaves every card untouched",
    (_name, answer) => {
      const state = inviterScreenReducer(INVITER_SCREEN_INITIAL, {
        type: "mounted-configuration-read",
        answer,
      });
      expect(state.connectionTuning).toBe(
        INVITER_SCREEN_INITIAL.connectionTuning,
      );
      expect(state.exchangeFiles).toBe(INVITER_SCREEN_INITIAL.exchangeFiles);
      expect(state.receipts).toBe(INVITER_SCREEN_INITIAL.receipts);
      expect(state.loadedSftpForm).toBeUndefined();
      expect(state.loadedConfiguration).toBeUndefined();
    },
  );

  test("a refusal reaches the control in the route's own words", () => {
    const error =
      "The alcove.yaml in your working folder is not an Alcove exchange " +
      "configuration. Check the file, then open it again.";
    const state = inviterScreenReducer(INVITER_SCREEN_INITIAL, {
      type: "mounted-configuration-read",
      answer: { kind: "refused", error },
    });
    expect(state.mountedConfiguration).toEqual({ status: "refused", error });
  });
});

describe("a webrtc configuration stating a relay opens to run in place", () => {
  const state = inviterScreenReducer(INVITER_SCREEN_INITIAL, {
    type: "mounted-configuration-read",
    answer: {
      kind: "opened",
      document: {
        channel: "webrtc",
        signalingServer: "wss://signal.example.org/api/",
        relayTurnUrls: ["turns:relay.example.org:443?transport=tcp"],
        linkageTerms: getDefaultLinkageTerms("County Health"),
        csvDelimiter: "|",
        retentionDisposition: "Filed with the 2026 intake.",
      },
      carriedThrough: [],
      warnings: [],
    },
  });

  test("the steps start from it", () => {
    expect(state.delimiterChoice.option).toBe("|");
    expect(state.receipts.retentionDisposition).toBe(
      "Filed with the 2026 intake.",
    );
    expect(state.loadedConfiguration?.linkageTerms.identity).toBe(
      "County Health",
    );
    expect(state.loadedSftpForm).toBeUndefined();
  });

  test("it selects the WebRTC transport, names its relay, and withholds nothing", () => {
    expect(state.loadedConfiguration?.transport).toBe("webrtc");
    expect(state.mountedConfiguration).toMatchObject({
      status: "opened",
      runsInPlace: true,
      relayTurnUrls: ["turns:relay.example.org:443?transport=tcp"],
    });
    const reason = runWithheldReason(state.mountedConfiguration);
    expect(reason).toBeUndefined();
    const status = inviterCreateStatus({
      runWithheld: reason,
      configurationBusy: undefined,
      transportUnavailable: undefined,
      offlineBlocked: false,
      connectionIncomplete: false,
      hostedSftpHeld: undefined,
      coordinationServerHeld: undefined,
      connectionSettingsBlocked: false,
      allowedRelaysBlocked: false,
      splitDirectoryProblem: undefined,
      exchangeFilesProblems: [],
      connectionTuningProblems: [],
      runDiagnosticsProblems: [],
      receiptsProblems: [],
      otherSettingsBlocked: false,
      openedRelayBlocked: false,
      signingIdentityDivergence: undefined,
      problemCount: 0,
    });
    expect(status.ready).toBe(true);
  });
});

describe("a webrtc configuration stating no relay opens to run in place", () => {
  const state = inviterScreenReducer(INVITER_SCREEN_INITIAL, {
    type: "mounted-configuration-read",
    answer: {
      kind: "opened",
      document: {
        channel: "webrtc",
        signalingServer: "wss://signal.example.org/api/",
        linkageTerms: getDefaultLinkageTerms("County Health"),
      },
      carriedThrough: [],
      warnings: [],
    },
  });

  test("it selects the WebRTC transport and withholds nothing", () => {
    expect(state.loadedConfiguration?.transport).toBe("webrtc");
    expect(state.mountedConfiguration).toMatchObject({
      status: "opened",
      runsInPlace: true,
    });
    expect(state.mountedConfiguration).not.toHaveProperty("relayTurnUrls");
    expect(runWithheldReason(state.mountedConfiguration)).toBeUndefined();
  });

  test("opening it again clears a refused start's alert", () => {
    const refused = inviterScreenReducer(state, {
      type: "mint-failed",
      alert: { title: "t", message: "m", reopensConfiguration: true },
    });
    expect(refused.createAlert?.reopensConfiguration).toBe(true);
    expect(
      inviterScreenReducer(refused, { type: "mounted-configuration-reading" })
        .createAlert,
    ).toBeUndefined();
  });
});

// The open configuration is an input to the screen until the operator closes
// it, and the draft is derived from it and whichever file the file step holds.
// A file replaced, or voided by the delimiter change a load itself triggers,
// therefore takes the document's terms again rather than the headers' own
// inference -- the reading that decides what leaves the machine.
describe("the open configuration holds across the files it is derived over", () => {
  const sentProgramCode: DisclosedExchangeDocument["metadata"] = [
    { name: "program_code", type: "other", role: "payload", isPayload: true },
  ];

  test("applying the terms announces the import and books the file", () => {
    const applied = withFileRead(
      loadedInto(INVITER_SCREEN_INITIAL, sftpDocument()),
    );
    expect(applied.loadedConfiguration).toBeDefined();
    expect(applied.loadedTermsFile).toBe(applied.acquired);
    expect(applied.editorAnnouncement).toMatch(/matching terms/);
  });

  test("a voided file and the next one keep the document's own roles", () => {
    // program_code is not recognized, so the headers leave it unsent, and the
    // file states it as sent.
    const opened = loadedInto(
      INVITER_SCREEN_INITIAL,
      sftpDocument({ metadata: sentProgramCode }),
    );
    const voided = inviterScreenReducer(withFileRead(opened), {
      type: "console-file-voided",
      failed: false,
    });
    const again = withFileRead(voided);
    expect(columnRole(again, "program_code")).toMatchObject({
      role: "payload",
      isPayload: true,
    });
    expect(again.mountedConfiguration.status).toBe("opened");
  });

  test("a re-profile of the same file keeps the terms in force over it", () => {
    // The authored draft stands through a re-profile, so the terms it already
    // holds stand with it and nothing is derived a second time.
    const applied = withFileRead(
      loadedInto(
        INVITER_SCREEN_INITIAL,
        sftpDocument({ metadata: sentProgramCode }),
      ),
    );
    const editor = applied.editor;
    if (editor === undefined) throw new Error("expected a draft");
    const csv = acquired();
    const reprofiled = inviterScreenReducer(applied, {
      type: "console-file-reprofiled",
      source: profileOf(csv),
      delimiter: currentDelimiter(applied),
      acquired: csv,
      editor,
      sanitizedPositions: [],
      announcement: "Re-profiled with the file's current contents",
    });
    expect(reprofiled.loadedTermsFile).toBe(csv);
    expect(columnRole(reprofiled, "program_code")).toMatchObject({
      role: "payload",
    });
  });

  test("a draft rebuilt over a file the step no longer holds is not seated", () => {
    const opened = loadedInto(INVITER_SCREEN_INITIAL, sftpDocument());
    const committed = withFileCommitted(opened, acquired());
    const voided = inviterScreenReducer(committed, {
      type: "console-file-voided",
      failed: false,
    });
    const late = inviterScreenReducer(voided, {
      type: "loaded-terms-applied",
      file: committed.acquired as AcquiredCsv,
      editor: { sealed: false } as never,
    });
    expect(late).toBe(voided);
    expect(late.editor).toBeUndefined();
  });

  test("closing it leaves the file's own inference", () => {
    const applied = withFileRead(
      loadedInto(
        INVITER_SCREEN_INITIAL,
        sftpDocument({ metadata: sentProgramCode }),
      ),
    );
    expect(columnRole(applied, "program_code")).toMatchObject({
      role: "payload",
      isPayload: true,
    });
    const csv = applied.acquired as AcquiredCsv;
    const closed = inviterScreenReducer(applied, {
      type: "loaded-configuration-discarded",
      editor: editorFromCsv("County Health", csv),
    });
    expect(columnRole(closed, "program_code")).toMatchObject({
      role: "ignored",
      isPayload: false,
    });
    expect(closed.loadedConfiguration).toBeUndefined();
    expect(closed.loadedSftpForm).toBeUndefined();
    expect(noticesOf(closed)).toEqual([]);
  });
});

// An invitation minted from other terms seals the draft the load would fill, so
// the load has nothing it can do: the control is withheld and the read changes
// nothing.
describe("a sealed draft takes no configuration", () => {
  const sealed: InviterScreenState = {
    ...INVITER_SCREEN_INITIAL,
    editor: { sealed: true } as never,
  };

  test("the read leaves every step where the mint left it", () => {
    const state = inviterScreenReducer(sealed, {
      type: "mounted-configuration-read",
      answer: {
        kind: "opened",
        document: sftpDocument(),
        carriedThrough: [],
        warnings: [],
      },
    });
    expect(state).toBe(sealed);
    expect(state.loadedConfiguration).toBeUndefined();
    expect(state.loadedSftpForm).toBeUndefined();
  });

  test("a read that was in flight at the mint stops showing as in flight", () => {
    const reading = inviterScreenReducer(INVITER_SCREEN_INITIAL, {
      type: "mounted-configuration-reading",
    });
    const minted: InviterScreenState = {
      ...reading,
      editor: { sealed: true } as never,
    };
    const landed = loadedInto(minted, sftpDocument());
    expect(landed.mountedConfiguration).toEqual(MOUNTED_CONFIGURATION_UNREAD);
    expect(landed.loadedConfiguration).toBeUndefined();
    expect(landed.delimiterChoice).toBe(minted.delimiterChoice);
    expect(
      mountedConfigurationOfferable(landed.mountedConfiguration, true),
    ).toBe(false);
  });

  test("a close landing after the mint changes nothing", () => {
    const open = loadedInto(INVITER_SCREEN_INITIAL, sftpDocument());
    const minted: InviterScreenState = {
      ...open,
      editor: { sealed: true } as never,
    };
    const closed = inviterScreenReducer(minted, {
      type: "loaded-configuration-discarded",
    });
    expect(closed).toBe(minted);
    expect(closed.loadedConfiguration).toBeDefined();
  });

  test("the control is withheld, naming where a configuration can be opened", () => {
    expect(
      mountedConfigurationOfferable(MOUNTED_CONFIGURATION_UNREAD, true),
    ).toBe(false);
    expect(
      mountedConfigurationOfferable(MOUNTED_CONFIGURATION_UNREAD, false),
    ).toBe(true);
    expect(CONFIGURATION_LOAD_SEALED).toContain("new exchange");
  });
});

// A loaded configuration reaches the run through the console's own composition
// and nothing else: it fills the same drafts the cards fill, and the run reads
// those drafts. `inviterServerJobConfig` is the exported boundary the intent is
// built from (`intentFor` is a pure mapping of it), so equality here is equality
// of the intent the run POSTs -- and with it the same preflight, warnings, and
// refusals.
describe("a run started from a loaded configuration composes what a hand-authored one does", () => {
  const transport: ServerJobExchangeTransport = { channel: "sftp" };

  function driverConfigFor(
    state: InviterScreenState,
    inputSource: JobInputSource = { kind: "workFile", name: "cohort.csv" },
  ) {
    const choice = csvDelimiterFromDocument(sftpDocument().csvDelimiter);
    const resolved = resolveCsvDelimiter(choice);
    const options = withConnectionTuning(
      exchangeFilesOptions(state.exchangeFiles),
      state.connectionTuning,
      SFTP_CONNECTION_TUNING,
    );
    return inviterServerJobConfig({
      minted: {
        linkageTerms: getDefaultLinkageTerms("County Health"),
        sharedSecret: "a".repeat(43),
        includeOwnColumns: "all",
      },
      inputSource,
      transport,
      ...(resolved.ok ? { csvDelimiter: resolved.delimiter } : {}),
      ...(options !== undefined ? { options } : {}),
      receipts: receiptsIntentFields(state.receipts),
    });
  }

  /** The same settings typed into the cards by hand, so the two starting points
   * differ in nothing but how the values got there. */
  function authoredState(): InviterScreenState {
    let authored = inviterScreenReducer(INVITER_SCREEN_INITIAL, {
      type: "connection-tuning-chosen",
      draft: {
        ...CONNECTION_TUNING_DEFAULT,
        pollInterval: { magnitude: "2", unit: "m" },
        peerTimeout: { magnitude: "1", unit: "h" },
        maxReconnectAttempts: "7",
        connectionPerPoll: true,
      },
    });
    authored = inviterScreenReducer(authored, {
      type: "exchange-files-chosen",
      draft: {
        retainFiles: true,
        timestampInFilename: "on",
        locklessRendezvous: "on",
        peerId: "county",
        writeWithoutRenaming: true,
      },
    });
    return inviterScreenReducer(authored, {
      type: "receipts-chosen",
      draft: {
        ...RECEIPTS_DEFAULT,
        mode: "certificate",
        retentionDisposition: "Filed with the 2026 cohort, kept seven years.",
      },
    });
  }

  test("the same values, loaded or typed, compose the same config", () => {
    const loaded = loadedInto(INVITER_SCREEN_INITIAL, sftpDocument());
    expect(driverConfigFor(loaded)).toEqual(driverConfigFor(authoredState()));
  });

  // The create route parses the posted intent before anything runs, so a run
  // started over an input file the operator has since voided is refused there.
  // Driving that refusal from both starting points measures what the equality
  // above implies: the same run, and so the same refusal.
  test("a voided input file refuses the run the same way from either", () => {
    function refusalFor(state: InviterScreenState): Array<string> {
      const parsed = jobCreateIntentSchema.safeParse(
        intentFor(driverConfigFor(state, { kind: "workFile", name: "" })),
      );
      if (parsed.success) throw new Error("the create was expected to refuse");
      return parsed.error.issues.map((issue) => issue.message).sort();
    }
    const loaded = refusalFor(
      loadedInto(INVITER_SCREEN_INITIAL, sftpDocument()),
    );
    expect(loaded).toContain(
      "inputFile.name must be a single admissible path segment",
    );
    expect(loaded).toEqual(refusalFor(authoredState()));
  });
});

// The setting whose absence turns an enforcement off. The console has no control
// for it, so the page names it and sends nothing of it, and the run reads it from
// the operator's own file.
describe("an opened file's expected_partner_deduplicate stays with the file", () => {
  const { scratchDir, cleanup } = trackScratchDirs();
  const managers: Array<JobManager> = [];
  afterEach(async () => {
    for (const manager of managers.splice(0)) await manager.shutdown();
    cleanup();
  });

  test.each([true, false])(
    "the request leaves out a stated %s and is accepted, and the run reads the file unchanged",
    async (stated) => {
      const dataRoot = scratchDir("partner-deduplicate");
      const argvFile = path.join(scratchDir("partner-argv"), "argv.json");
      const configPath = path.join(dataRoot, JOB_FILE_NAMES.config);
      const written = stringifyYaml(
        snakeizeKeys({
          connection: { channel: "filedrop", path: scratchDir("partner-drop") },
          linkageTerms: getDefaultLinkageTerms("County Health"),
          expectedPartnerDeduplicate: stated,
        }),
      );
      fs.writeFileSync(configPath, written);
      fs.writeFileSync(
        path.join(dataRoot, JOB_FILE_NAMES.key),
        JSON.stringify({ sharedSecret: VALID_SHARED_SECRET }),
        { mode: 0o600 },
      );
      const manager = new JobManager({
        dataRoot,
        binaryPath: STUB_CLI_PATH,
        childEnv: { STUB_ARGV_FILE: argvFile },
      });
      managers.push(manager);

      const { document, carriedThrough, warnings } =
        manager.openMountedConfiguration();
      if (document === undefined)
        throw new Error("the load disclosed no document");
      const state = loadedInto(
        INVITER_SCREEN_INITIAL,
        document,
        carriedThrough,
        warnings,
      );
      expect(noticesOf(state)).toContain(
        "Kept unchanged, with no control here: expected_partner_deduplicate.",
      );

      const posted: unknown = JSON.parse(
        JSON.stringify(
          intentFor(
            inviterServerJobConfig({
              minted: { linkageTerms: document.linkageTerms },
              inputSource: { kind: "inline", csv: "first_name\nAlice\n" },
              transport: { channel: "filedrop" },
              receipts: receiptsIntentFields(state.receipts),
              mountedConfigurationOpened: true,
            }),
          ),
        ),
      );
      expect(JSON.stringify(posted)).not.toMatch(
        /expected_?partner_?deduplicate/i,
      );
      const id = await manager.createJob(jobCreateIntentSchema.parse(posted));
      await vi.waitFor(
        () => expect(manager.getJob(id)?.terminal).not.toBeNull(),
        { timeout: 20_000 },
      );

      const argv = JSON.parse(
        fs.readFileSync(argvFile, "utf8"),
      ) as Array<string>;
      const runFile = argv[argv.indexOf("--config-file") + 1];
      expect(runFile).toBe(configPath);
      const read = fs.readFileSync(runFile, "utf8");
      expect(read).toBe(written);
      expect(
        parseExchangeSpec(parseYaml(read)).expectedPartnerDeduplicate,
      ).toBe(stated);
    },
  );
});

// The file step reads a file, and the held terms go into the editor against the
// operator's own columns -- the screen's own sequence, as a value: the transport
// the file's channel names selects the review step's tab, and the document's own
// column roles and cleaning replace what the CSV headers alone would infer.
describe("a loaded configuration reaches the editor once a file is read", () => {
  test("an sftp document selects the SFTP transport, not the console default", () => {
    // Nothing is authored on this console and no rendezvous is mounted, so the
    // chooser's own default is the unconfigured SFTP card -- and the loaded
    // channel, not that default, is what the transport reads.
    const applied = withFileRead(
      loadedInto(INVITER_SCREEN_INITIAL, sftpDocument()),
    );
    expect(applied.editor?.transport).toBe("sftp");
  });

  test("a shared-folder document selects filedrop where the mount is there", () => {
    const mounted = inviterScreenReducer(INVITER_SCREEN_INITIAL, {
      type: "console-rendezvous-resolved",
      config: { configured: true },
    });
    const applied = withFileRead(
      loadedInto(mounted, {
        channel: "filedrop",
        linkageTerms: getDefaultLinkageTerms("County Health"),
      }),
    );
    expect(applied.editor?.transport).toBe("filedrop");
  });

  // The run uses the folders the file names, so the console's own mount is
  // not needed.
  test("a shared-folder document selects filedrop with no folder mounted, and says nothing of one", () => {
    const loaded = loadedInto(INVITER_SCREEN_INITIAL, {
      channel: "filedrop",
      linkageTerms: getDefaultLinkageTerms("County Health"),
    });
    expect(loaded.loadedConfiguration?.transport).toBe("filedrop");
    expect(
      noticesOf(loaded).some((notice) => notice.includes("shared folder")),
    ).toBe(false);
    expect(withFileRead(loaded).editor?.transport).toBe("filedrop");
  });

  test("the document's column roles replace what the headers infer", () => {
    // program_code is not recognized, so the headers leave it unsent; the file
    // states it as sent, and the editor opens on what the file states.
    const applied = withFileRead(
      loadedInto(
        INVITER_SCREEN_INITIAL,
        sftpDocument({ metadata: documentColumns() }),
      ),
    );
    expect(columnRole(applied, "program_code")).toMatchObject({
      role: "payload",
      isPayload: true,
    });
    expect(columnRole(applied, "first_name")?.role).toBe("linkage");
    expect(settingNoticesOf(applied)).toEqual([]);
  });

  test("the document's cleaning steps replace the recommended pipeline", () => {
    const steps = [{ function: "trim_whitespace" }];
    const applied = withFileRead(
      loadedInto(
        INVITER_SCREEN_INITIAL,
        sftpDocument({
          standardization: [
            { output: "first_name", input: "first_name", steps },
          ],
        }),
      ),
    );
    const cleaned = applied.editor?.draft.standardization.find(
      (transformation) => transformation.output === "first_name",
    );
    expect(cleaned?.input).toBe("first_name");
    expect(cleaned?.steps).toEqual(steps);
  });

  test("the document's limit and last-name rule load unchanged and hold across a step edit", () => {
    const transformation = {
      output: "first_name",
      input: "first_name",
      steps: [{ function: "trim_whitespace" }],
      maxPeoplePerValue: 3,
      nullIfLastName: { values: ["MARY"], lastNames: ["ROE", "DOE"] },
    };
    const applied = withFileRead(
      loadedInto(
        INVITER_SCREEN_INITIAL,
        sftpDocument({ standardization: [transformation] }),
      ),
    );
    if (applied.editor === undefined) throw new Error("expected an editor");
    const firstName = (editor: InviterEditor) =>
      editor.draft.standardization.find(
        (candidate) => candidate.output === "first_name",
      );
    expect(firstName(applied.editor)).toEqual(transformation);

    const restepped = editorWithFieldSteps(applied.editor, "first_name", []);
    expect(firstName(restepped)).toEqual({ ...transformation, steps: [] });

    const cleared = editorWithFieldCleaningSettings(
      applied.editor,
      "first_name",
      {},
    );
    expect(firstName(cleared)).toEqual({
      output: "first_name",
      input: "first_name",
      steps: transformation.steps,
    });
  });

  test("a field the document's cleaning does not name takes no last-name rule", () => {
    const applied = withFileRead(
      loadedInto(
        INVITER_SCREEN_INITIAL,
        sftpDocument({
          standardization: [
            { output: "last_name", input: "last_name", steps: [] },
          ],
        }),
      ),
    );
    expect(
      applied.editor?.draft.standardization.find(
        (transformation) => transformation.output === "first_name",
      ),
    ).toEqual({ output: "first_name", input: "first_name", steps: [] });
  });

  // The CLI cleans an ssn4 field from an ssn column with the configuration's
  // own steps, so the console opens it with those steps and no notice.
  function withSsnColumn(column: "ssn" | "ssn4"): AcquiredCsv {
    const csv = acquired();
    return {
      ...csv,
      rawRows: csv.rawRows.map((row) => ({ ...row, [column]: "078-05-1120" })),
      columns: [...csv.columns, column],
    };
  }

  test("an ssn4 field cleaned from an ssn column keeps the document's steps", () => {
    const steps = [{ function: "trim_whitespace" }];
    const applied = withFileRead(
      loadedInto(
        INVITER_SCREEN_INITIAL,
        sftpDocument({
          standardization: [{ output: "ssn4", input: "ssn", steps }],
        }),
      ),
      withSsnColumn("ssn"),
    );
    expect(
      applied.editor?.draft.standardization.find(
        (transformation) => transformation.output === "ssn4",
      ),
    ).toEqual({ output: "ssn4", input: "ssn", steps });
    expect(settingNoticesOf(applied)).toEqual([]);
  });

  test("an ssn field cleaned from an ssn4 column is named beside the load", () => {
    const applied = withFileRead(
      loadedInto(
        INVITER_SCREEN_INITIAL,
        sftpDocument({
          standardization: [{ output: "ssn", input: "ssn4", steps: [] }],
        }),
      ),
      withSsnColumn("ssn4"),
    );
    const notice = noticesOf(applied).find((text) =>
      text.includes("cannot supply"),
    );
    expect(notice).toContain("standardization");
  });

  test("a last-four-SSN field of another name cleaned from an ssn column is named beside the load", () => {
    const terms = getDefaultLinkageTerms("County Health");
    const applied = withFileRead(
      loadedInto(
        INVITER_SCREEN_INITIAL,
        sftpDocument({
          linkageTerms: {
            ...terms,
            linkageFields: [
              ...terms.linkageFields,
              { name: "x4", type: "ssn4", constraints: { validOnly: true } },
            ],
            linkageKeys: [
              ...terms.linkageKeys,
              {
                name: "x4 + DOB",
                elements: [{ field: "x4" }, { field: "date_of_birth" }],
              },
            ],
          },
          standardization: [
            {
              output: "x4",
              input: "ssn",
              steps: [{ function: "trim_whitespace" }],
            },
          ],
        }),
      ),
      withSsnColumn("ssn"),
    );
    const notice = noticesOf(applied).find((text) =>
      text.includes("cannot supply"),
    );
    expect(notice).toContain("standardization");
    if (applied.editor === undefined) throw new Error("expected an editor");
    expect(
      applied.editor.draft.keys.find((entry) => entry.key.name === "x4 + DOB")
        ?.enabled,
    ).toBe(false);
    expect(
      buildAdvancedTerms(applied.editor.draft).linkageFields.map(
        (field) => field.name,
      ),
    ).not.toContain("x4");
  });

  test("the description the document states rides each column", () => {
    const described = statedColumns().map((column) =>
      column.name === "program_code" || column.name === "dob"
        ? { ...column, description: `what ${column.name} holds` }
        : column,
    );
    const applied = withFileRead(
      loadedInto(INVITER_SCREEN_INITIAL, sftpDocument({ metadata: described })),
    );
    expect(columnRole(applied, "program_code")?.description).toBe(
      "what program_code holds",
    );
    expect(columnRole(applied, "dob")?.description).toBe("what dob holds");
    expect(columnRole(applied, "first_name")?.description).toBeUndefined();
    expect(settingNoticesOf(applied)).toEqual([
      "Kept unchanged, with no control here: metadata.description.",
    ]);
  });

  test("a second record identifier the columns rule demotes is named", () => {
    // The columns step admits one record identifier, so applying the second
    // sends the first to ignored: the run then diverges from the file it was
    // opened from, which is what the notice reports.
    const applied = withFileRead(
      loadedInto(
        INVITER_SCREEN_INITIAL,
        sftpDocument({
          metadata: [
            {
              name: "client_id",
              type: "identifier",
              role: "identifier",
              isPayload: false,
            },
            {
              name: "program_code",
              type: "identifier",
              role: "identifier",
              isPayload: false,
            },
          ],
        }),
      ),
    );
    expect(columnRole(applied, "client_id")).toMatchObject({ role: "ignored" });
    expect(columnRole(applied, "program_code")).toMatchObject({
      role: "identifier",
    });
    const notice = noticesOf(applied).find((text) =>
      text.includes("cannot supply"),
    );
    expect(notice).toContain("metadata");
  });

  test("what this file cannot supply is named beside the load, not dropped", () => {
    const applied = withFileRead(
      loadedInto(
        INVITER_SCREEN_INITIAL,
        sftpDocument({
          metadata: [
            {
              name: "household_id",
              type: "other",
              role: "ignored",
              isPayload: false,
            },
          ],
          standardization: [
            { output: "first_name", input: "household_id", steps: [] },
          ],
        }),
      ),
    );
    const notice = noticesOf(applied).find((text) =>
      text.includes("cannot supply"),
    );
    expect(notice).toContain("metadata, standardization");
    expect(columnRole(applied, "household_id")).toBeUndefined();
  });
});

/** The keys the run gate of `alcove exchange` refuses `document` over on
 * `csv`, none where it prepares the run. */
function keysTheRunRefuses(
  document: DisclosedExchangeDocument,
  csv: AcquiredCsv,
): Array<string> {
  const { linkageTerms, metadata, standardization } = document;
  try {
    prepareForExchange(
      { linkageTerms, metadata, standardization },
      "County Health",
      csv.rawRows,
      csv.columns,
      [],
    );
    return [];
  } catch (err) {
    if (!(err instanceof LinkageTermsUnsatisfiableError)) throw err;
    const prefix = /^linkage keys this input cannot produce \(\d+\): /;
    for (let cause = err.cause; cause instanceof Error; cause = cause.cause)
      if (prefix.test(cause.message))
        return cause.message.replace(prefix, "").split(", ");
    throw err;
  }
}

/** The notices naming matching keys the input cannot supply. */
function matchingKeyNotices(state: InviterScreenState): Array<string> {
  return mountedConfigurationNotices(
    state.mountedConfiguration,
  ).warnings.filter((text) => text.includes("your input file does not supply"));
}

describe("the matching keys named are those alcove exchange refuses on", () => {
  const csvOf = (columns: Array<string>): AcquiredCsv => ({
    ...acquired(),
    columns,
    rawRows: [
      Object.fromEntries(
        columns.map((column) => [
          column,
          column === "ssn" ? "078-05-1120" : "1990-01-02",
        ]),
      ),
    ],
  });
  const termsOver = (
    linkageFields: LinkageTerms["linkageFields"],
  ): LinkageTerms => ({
    ...getDefaultLinkageTerms("County Health"),
    linkageFields: [
      ...linkageFields,
      { name: "date_of_birth", type: "date_of_birth" },
    ],
    linkageKeys: [
      ...linkageFields.map(({ name }) => ({
        name: `${name} + DOB`,
        elements: [{ field: name }, { field: "date_of_birth" }],
      })),
      { name: "DOB alone", elements: [{ field: "date_of_birth" }] },
    ],
  });
  const withSsn: Metadata = [
    ...statedColumns(),
    { name: "ssn", type: "ssn", role: "linkage", isPayload: false },
  ];

  test.each<
    [string, Partial<DisclosedExchangeDocument>, Array<string>, Array<string>]
  >([
    [
      "a field cleaned from a column of another type",
      {
        linkageTerms: termsOver([{ name: "x4", type: "ssn4" }]),
        standardization: [{ output: "x4", input: "ssn", steps: [] }],
      },
      [...COLUMNS, "ssn"],
      [],
    ],
    [
      "no metadata block and a field cleaned from an unrecognized header",
      {
        linkageTerms: termsOver([{ name: "first_name", type: "first_name" }]),
        standardization: [
          { output: "first_name", input: "program_code", steps: [] },
        ],
      },
      ["client_id", "dob", "program_code"],
      [],
    ],
    [
      "an input lacking a column the file's metadata names",
      {
        linkageTerms: termsOver([{ name: "ssn", type: "ssn" }]),
        metadata: withSsn,
      },
      COLUMNS,
      ["ssn + DOB"],
    ],
    [
      "an input lacking a column the file cleans a field from",
      {
        linkageTerms: termsOver([{ name: "first_name", type: "first_name" }]),
        standardization: [{ output: "first_name", input: "given", steps: [] }],
      },
      COLUMNS,
      ["first_name + DOB"],
    ],
    [
      "a common ID key with no common ID column",
      {
        linkageTerms: termsOver([{ name: "member", type: "common_id" }]),
        metadata: statedColumns(),
      },
      COLUMNS,
      ["member + DOB"],
    ],
  ])("%s", (_case, overrides, columns, refused) => {
    const document = sftpDocument(overrides);
    const csv = csvOf(columns);
    const applied = withFileRead(
      loadedInto(INVITER_SCREEN_INITIAL, document),
      csv,
    );
    expect(keysTheRunRefuses(document, csv)).toEqual(refused);
    expect(matchingKeyNotices(applied)).toEqual(
      refused.length === 0 ? [] : [keysNotSuppliedNotice(refused)],
    );
  });

  test("a key's name is escaped, and the notice ends with a file that supplies it", () => {
    const terms = termsOver([{ name: "ssn", type: "ssn" }]);
    const [ssnKey, dobKey] = terms.linkageKeys;
    const document = sftpDocument({
      metadata: withSsn,
      linkageTerms: {
        ...terms,
        linkageKeys: [{ ...ssnKey, name: "SSN\u202e alone" }, dobKey],
      },
    });
    const applied = withFileRead(
      loadedInto(INVITER_SCREEN_INITIAL, document),
      csvOf(COLUMNS),
    );
    expect(matchingKeyNotices(applied)).toHaveLength(1);
    expect(matchingKeyNotices(applied)[0]).toContain("SSN\\u202e alone");
    expect(matchingKeyNotices(applied)[0]).not.toContain("DOB alone");

    const supplied = withFileRead(applied, csvOf([...COLUMNS, "ssn"]));
    expect(matchingKeyNotices(supplied)).toEqual([]);
  });
});

describe("an edit of an opened configuration's steps", () => {
  /** `document` opened, its keys those its own columns supply unless it
   * states others. */
  function openedOver(document: Partial<DisclosedExchangeDocument>) {
    return withFileRead(
      loadedInto(
        INVITER_SCREEN_INITIAL,
        sftpDocument({
          linkageTerms: getDefaultLinkageTerms(
            "County Health",
            document.metadata ?? documentColumns(),
          ),
          ...document,
        }),
      ),
    );
  }

  function edited(
    state: InviterScreenState,
    edit: (editor: InviterEditor, csv: AcquiredCsv) => InviterEditor,
  ): InviterScreenState {
    if (state.editor === undefined || state.acquired === undefined)
      throw new Error("expected an editor over a committed file");
    return inviterScreenReducer(state, {
      type: "editor-applied",
      editor: edit(state.editor, state.acquired),
    });
  }

  /** `program_code` sent, then set back to what the open left it as. */
  function sentAndSetBack(state: InviterScreenState): InviterScreenState {
    return (["payload", "ignored"] as const).reduce(
      (held, choice) =>
        edited(
          held,
          (editor, csv) =>
            editorWithColumnDisclosure(editor, csv, "program_code", choice)
              .editor,
        ),
      state,
    );
  }

  /** Whether a start would save terms the partner does not hold. */
  function warned(state: InviterScreenState): boolean {
    if (state.editor === undefined) throw new Error("expected an editor");
    return (
      openedTermsStanding(state) === undefined &&
      termsEditedSinceOpened(state.loadedTermsBaseline, state.editor)
    );
  }

  test("set back over steps that hold the file whole is no edit", () => {
    const opened = openedOver({ metadata: statedColumns() });
    const back = sentAndSetBack(opened);
    expect(openedTermsStanding(back)).toEqual(openedTermsStanding(opened));
    expect(warned(back)).toBe(false);
  });

  test("set back over steps that could not hold a sent identifier stays an edit, which the partner's terms differ from", () => {
    const opened = openedOver({
      metadata: statedColumns().map((column) =>
        column.name === "client_id"
          ? { ...column, isPayload: true }
          : column.name === "last_name"
            ? { ...column, type: "identifier", role: "identifier" }
            : column,
      ),
    });
    expect(columnRole(opened, "client_id")?.role).toBe("ignored");
    expect(openedTermsStanding(opened)).toBeDefined();
    expect(warned(opened)).toBe(false);

    const back = sentAndSetBack(opened);
    expect(openedTermsStanding(back)).toBeUndefined();
    expect(warned(back)).toBe(true);
    expect(
      warned(
        edited(
          back,
          (editor, csv) =>
            editorWithColumnDisclosure(editor, csv, "client_id", "payload")
              .editor,
        ),
      ),
    ).toBe(false);
  });

  test("a sent column the input lacks is missing from what a start saves after an edit, and the partner's terms differ", () => {
    const opened = openedOver({
      metadata: [
        ...statedColumns(),
        { name: "office", type: "other", role: "payload", isPayload: true },
      ],
    });
    expect(openedTermsStanding(opened)?.terms.metadata).toContainEqual(
      expect.objectContaining({ name: "office", isPayload: true }),
    );
    expect(warned(opened)).toBe(false);

    const back = sentAndSetBack(opened);
    expect(openedTermsStanding(back)).toBeUndefined();
    if (back.editor === undefined) throw new Error("expected an editor");
    const saved = buildAdvancedInvite(back.editor.draft);
    expect(saved.linkageTerms.payload?.send).toBeUndefined();
    expect(saved.metadata.map(({ name }) => name)).not.toContain("office");
    expect(warned(back)).toBe(true);
  });

  test("a linkage column the input lacks leaves its keys out of what a start saves after an edit, and the partner's terms differ", () => {
    const metadata: Metadata = [
      ...statedColumns(),
      { name: "ssn", type: "ssn", role: "linkage", isPayload: false },
    ];
    const linkageTerms = getDefaultLinkageTerms("County Health", metadata);
    const opened = openedOver({ metadata, linkageTerms });
    expect(warned(opened)).toBe(false);

    const back = sentAndSetBack(opened);
    if (back.editor === undefined) throw new Error("expected an editor");
    const review = reviewValidation(back.editor);
    expect(review.canGenerate).toBe(true);
    expect(review.terms?.linkageKeys.length).toBeLessThan(
      linkageTerms.linkageKeys.length,
    );
    expect(warned(back)).toBe(true);
  });

  test.each(
    (["sftp", "filedrop", "webrtc"] as const).flatMap((channel) =>
      [statedColumns(), documentColumns(), undefined].map(
        (metadata) => [channel, metadata] as const,
      ),
    ),
  )(
    "the steps of a %s file they hold whole build the terms it states",
    (channel, metadata) => {
      const opened = openedOver({
        channel,
        ...(channel === "sftp" ? {} : { server: undefined }),
        metadata,
      });
      if (opened.editor === undefined) throw new Error("expected an editor");
      expect(opened.loadedTermsBaseline).toBeDefined();
      expect(
        termsEditedSinceOpened(opened.loadedTermsBaseline, opened.editor),
      ).toBe(false);
    },
  );

  test("steps sending the file's columns in the input's own order send what the partner holds", () => {
    const [clientId, firstName, , dob] = statedColumns();
    const opened = openedOver({
      metadata: [
        {
          name: "program_code",
          type: "other",
          role: "payload",
          isPayload: true,
        },
        { ...clientId, isPayload: true, description: "The client's number" },
        firstName,
        dob,
        {
          name: "last_name",
          type: "identifier",
          role: "identifier",
          isPayload: false,
        },
      ],
    });
    expect(columnRole(opened, "client_id")?.role).toBe("ignored");
    const resent = edited(
      opened,
      (editor, csv) =>
        editorWithColumnDisclosure(editor, csv, "client_id", "payload").editor,
    );
    expect(openedTermsStanding(resent)).toBeUndefined();
    expect(warned(resent)).toBe(false);
  });

  test("set back over steps that could not hold the cleaning stays an edit, with the partner's terms unchanged", () => {
    const opened = openedOver({
      metadata: statedColumns(),
      standardization: [
        { output: "first_name", input: "household_id", steps: [] },
      ],
    });
    expect(openedTermsStanding(opened)).toBeDefined();
    const back = sentAndSetBack(opened);
    expect(openedTermsStanding(back)).toBeUndefined();
    expect(warned(back)).toBe(false);
  });
});

describe("a configuration that does not say which column holds a common ID", () => {
  const columns = ["CIN", "Medicaid ID", "last_name"];
  const csv: AcquiredCsv = {
    fileName: "clients.csv",
    sizeBytes: 1024,
    rawRows: [{ CIN: "A1", "Medicaid ID": "B2", last_name: "Lee" }],
    columns,
    rowCount: 1,
  };
  const opened = withFileRead(
    loadedInto(
      INVITER_SCREEN_INITIAL,
      sftpDocument({
        metadata: documentColumns(columns),
        linkageTerms: {
          ...getDefaultLinkageTerms("County Health"),
          linkageFields: [
            { name: "member number", type: "common_id" },
            { name: "case number", type: "common_id" },
          ],
          linkageKeys: [
            { name: "member", elements: [{ field: "member number" }] },
            { name: "case", elements: [{ field: "case number" }] },
          ],
        },
      }),
    ),
    csv,
  );
  const chooseFor = (name: string) =>
    `${name}: nothing says which of your columns holds this Common ID. ` +
    "Choose its column under Cleaning.";

  test("asks for each column, and says nothing the file states went unapplied", () => {
    expect(noticesOf(opened)).toEqual(
      expect.arrayContaining([
        chooseFor("member number"),
        chooseFor("case number"),
      ]),
    );
    expect(noticesOf(opened).join(" ")).not.toContain("cannot supply");
    expect(opened.mountedConfiguration).not.toHaveProperty(
      "notApplied",
      expect.anything(),
    );
    expect(
      termsUpdateFileTermsNote(opened.mountedConfiguration),
    ).toBeUndefined();
  });

  test("names both keys, as alcove exchange refuses them", () => {
    const loaded = opened.loadedConfiguration;
    if (loaded === undefined) throw new Error("expected a configuration");
    const refused = keysTheRunRefuses(sftpDocument(loaded), csv);
    expect(refused).toEqual(["member", "case"]);
    expect(matchingKeyNotices(opened)).toEqual([
      keysNotSuppliedNotice(refused),
    ]);
  });

  test("stops asking for one once its column is chosen", () => {
    if (opened.editor === undefined) throw new Error("expected an editor");
    const notices = noticesOf({
      ...opened,
      editor: editorWithFieldInput(opened.editor, "member number", "CIN"),
    });
    expect(notices).not.toContain(chooseFor("member number"));
    expect(notices).toContain(chooseFor("case number"));
  });

  test("loads both keys on", () => {
    expect(opened.editor?.draft.keys.map(({ enabled }) => enabled)).toEqual([
      true,
      true,
    ]);
  });
});

// the library reads a column's transmission from `is_payload` beside its role
// (`isDisclosedToPartner`), not from the role alone, so a configuration can
// state a pair the columns step's single choice cannot hold. What the merge
// keeps is what the document sends; the pair it could not hold whole is named
// beside the load rather than passed over.
describe("a column whose is_payload does not follow its role", () => {
  function mergedOver(column: ColumnMetadata) {
    const metadata: Metadata = statedColumns().map((own) =>
      own.name === column.name ? column : own,
    );
    const applied = withFileRead(
      loadedInto(INVITER_SCREEN_INITIAL, sftpDocument({ metadata })),
    );
    return {
      documentSends: disclosedColumnNames(metadata),
      draftSends: disclosedColumnNames(applied.editor?.draft.metadata ?? []),
      role: (name: string) => columnRole(applied, name)?.role,
      notApplied: noticesOf(applied).find((text) =>
        text.includes("cannot supply"),
      ),
    };
  }

  test("a payload column stated as not sent is not sent from here", () => {
    const merged = mergedOver({
      name: "program_code",
      type: "other",
      role: "payload",
      isPayload: false,
    });
    expect(merged.documentSends).toEqual([]);
    expect(merged.draftSends).toEqual(merged.documentSends);
    expect(merged.notApplied).toContain("metadata");
  });

  test("a record identifier stated as sent stays the identifier and is sent", () => {
    // Inference states this pair for an `id` column, so a configuration
    // written from it sends that column on the command line. The step holds
    // it as the identifier sent to the partner, so the run writes the file's
    // pair back unchanged and names nothing beside the load.
    const merged = mergedOver({
      name: "client_id",
      type: "identifier",
      role: "identifier",
      isPayload: true,
    });
    expect(merged.documentSends).toEqual(["client_id"]);
    expect(merged.draftSends).toEqual(merged.documentSends);
    expect(merged.role("client_id")).toBe("identifier");
    expect(merged.notApplied).toBeUndefined();
  });

  test.each([
    [false, "identifier"],
    [true, "identifier-sent"],
  ] as const)(
    "a common ID stated as the record identifier shows that choice (is_payload: %s)",
    (isPayload, choice) => {
      const stated: ColumnMetadata = {
        name: "client_id",
        type: "common_id",
        role: "identifier",
        isPayload,
      };
      const applied = withFileRead(
        loadedInto(
          INVITER_SCREEN_INITIAL,
          sftpDocument({
            metadata: statedColumns().map((own) =>
              own.name === stated.name ? stated : own,
            ),
          }),
        ),
      );
      const column = columnRole(applied, stated.name);
      if (column === undefined) throw new Error("expected the column");
      expect(column).toMatchObject(stated);
      expect(disclosureOf(column)).toBe(choice);
      expect(
        disclosureOptions(column, true).map(({ value }) => value),
      ).toContain(choice);
    },
  );

  test("a matching column stated as sent is matched on, sent, and written back as stated", () => {
    const stated: ColumnMetadata = {
      name: "dob",
      type: "date_of_birth",
      role: "linkage",
      isPayload: true,
    };
    const merged = mergedOver(stated);
    expect(merged.documentSends).toEqual(["dob"]);
    expect(merged.draftSends).toEqual(merged.documentSends);
    expect(merged.role("dob")).toBe("linkage");
    expect(merged.notApplied).toBeUndefined();

    const metadata: Metadata = statedColumns().map((own) =>
      own.name === stated.name ? stated : own,
    );
    const applied = withFileRead(
      loadedInto(INVITER_SCREEN_INITIAL, sftpDocument({ metadata })),
    );
    if (applied.editor === undefined) throw new Error("expected an editor");
    const handedBack = configurationHandBack({
      editor: applied.editor,
      csvDelimiter: undefined,
      receipts: RECEIPTS_DEFAULT,
    });
    expect(handedBack.metadata).toEqual(metadata);
  });

  // The pairs docs/spec/EXCHANGE_FILE.md, "Writing a configuration back",
  // names as not loaded, and the pair the console writes back for each.
  test.each([
    {
      stated: {
        name: "program_code",
        type: "other",
        role: "payload",
        isPayload: false,
      },
      written: { role: "ignored", isPayload: false },
    },
    {
      stated: {
        name: "program_code",
        type: "other",
        role: "ignored",
        isPayload: true,
      },
      written: { role: "ignored", isPayload: false },
    },
  ] satisfies Array<{
    stated: ColumnMetadata;
    written: Pick<ColumnMetadata, "role" | "isPayload">;
  }>)(
    "role $stated.role with is_payload $stated.isPayload is reported and written back as $written.role, $written.isPayload",
    ({ stated, written }) => {
      const metadata: Metadata = statedColumns().map((own) =>
        own.name === stated.name ? stated : own,
      );
      const applied = withFileRead(
        loadedInto(INVITER_SCREEN_INITIAL, sftpDocument({ metadata })),
      );
      if (applied.editor === undefined) throw new Error("expected an editor");
      const handedBack = configurationHandBack({
        editor: applied.editor,
        csvDelimiter: undefined,
        receipts: RECEIPTS_DEFAULT,
      });
      expect(
        noticesOf(applied).find((text) => text.includes("cannot supply")),
      ).toContain("metadata");
      expect(
        handedBack.metadata?.find((column) => column.name === stated.name),
      ).toEqual({ ...stated, ...written });
    },
  );
});

// A column of the identifier type the document states as sent or ignored is
// not a second record identifier, so loading it in either order leaves the
// document's own identifier where the document states it.
describe("a record identifier beside another identifier-typed column", () => {
  const cases = [true, false].flatMap((identifierSent) =>
    (
      [
        { role: "payload", isPayload: true },
        { role: "ignored", isPayload: false },
      ] as const
    ).flatMap((other) =>
      [true, false].map((identifierFirst) => ({
        identifierSent,
        otherRole: other.role,
        otherSent: other.isPayload,
        identifierFirst,
      })),
    ),
  );

  test.each(cases)(
    "identifier sent $identifierSent, program_code $otherRole/$otherSent, identifier first $identifierFirst",
    ({ identifierSent, otherRole, otherSent, identifierFirst }) => {
      const identifier: ColumnMetadata = {
        name: "client_id",
        type: "identifier",
        role: "identifier",
        isPayload: identifierSent,
      };
      const other: ColumnMetadata = {
        name: "program_code",
        type: "identifier",
        role: otherRole,
        isPayload: otherSent,
      };
      const rest = statedColumns().filter(
        (column) =>
          column.name !== identifier.name && column.name !== other.name,
      );
      const metadata: Metadata = identifierFirst
        ? [identifier, other, ...rest]
        : [other, identifier, ...rest];
      const applied = withFileRead(
        loadedInto(INVITER_SCREEN_INITIAL, sftpDocument({ metadata })),
      );
      if (applied.editor === undefined) throw new Error("expected an editor");
      const handedBack = configurationHandBack({
        editor: applied.editor,
        csvDelimiter: undefined,
        receipts: RECEIPTS_DEFAULT,
      });
      expect(
        noticesOf(applied).find((text) => text.includes("cannot supply")),
      ).toBeUndefined();
      for (const stated of metadata) {
        expect(
          handedBack.metadata?.find((column) => column.name === stated.name),
        ).toEqual(stated);
      }
    },
  );
});

// A document stating `metadata` states the column set whole, the way the command
// line reads it, so a column of this file the document does not name is held
// back.
describe("a column the configuration does not name is kept back", () => {
  const applied = withFileRead(
    loadedInto(
      INVITER_SCREEN_INITIAL,
      sftpDocument({ metadata: fourOfFiveColumns() }),
    ),
  );

  test("the unnamed column lands ignored rather than sent", () => {
    expect(columnRole(applied, "program_code")).toMatchObject({
      role: "ignored",
      isPayload: false,
    });
  });

  test("the columns the document does name are applied as it states them", () => {
    expect(columnRole(applied, "first_name")?.role).toBe("linkage");
  });

  test("the notice names the setting and says the file holds more", () => {
    const notice = noticesOf(applied).find((text) =>
      text.includes("does not state under"),
    );
    expect(notice).toContain("metadata");
    expect(notice).not.toContain("program_code");
  });

  test("a document naming every column fires no notice", () => {
    const whole = withFileRead(
      loadedInto(
        INVITER_SCREEN_INITIAL,
        sftpDocument({ metadata: statedColumns() }),
      ),
    );
    expect(settingNoticesOf(whole)).toEqual([]);
  });

  test("with no configuration open the same file lists the column unsent too", () => {
    const own = withFileCommitted(INVITER_SCREEN_INITIAL, acquired());
    expect(columnRole(own, "program_code")).toMatchObject({
      role: "ignored",
      isPayload: false,
    });
  });
});

// Opening a document fills the steps from it alone, so one stating no
// `metadata` takes the roles the file's headers infer, whatever the steps held.
describe("a document replaces the column roles the steps held", () => {
  function withProgramCodeSent(): InviterScreenState {
    const committed = withFileCommitted(INVITER_SCREEN_INITIAL, acquired());
    if (committed.editor === undefined || committed.acquired === undefined)
      throw new Error("expected a committed file");
    return inviterScreenReducer(committed, {
      type: "column-edited",
      editor: editorWithColumnDisclosure(
        committed.editor,
        committed.acquired,
        "program_code",
        "payload",
      ).editor,
      announcement: "",
      editorAnnouncement: "",
      problemsListed: [],
    });
  }

  test("a column the operator set sent is not sent by one stating no roles", () => {
    const opened = withLoadedTermsDerived(
      loadedInto(withProgramCodeSent(), sftpDocument()),
    );
    expect(columnRole(opened, "program_code")).toMatchObject({
      role: "ignored",
      isPayload: false,
    });
    expect(settingNoticesOf(opened)).toEqual([]);
  });

  test("nothing an earlier open filled is left by a barer document", () => {
    const terms = getDefaultLinkageTerms("County Health");
    const bare = sftpDocument({
      includeOwnColumns: undefined,
      includeMatchingKey: undefined,
    });
    const first = withFileRead(loadedInto(INVITER_SCREEN_INITIAL, bare));
    const full = withFileRead(
      loadedInto(
        INVITER_SCREEN_INITIAL,
        sftpDocument({
          linkageTerms: {
            ...terms,
            deduplicate: !terms.deduplicate,
            output: { expectsOutput: true, shareWithPartner: false },
            linkageKeys: terms.linkageKeys.slice(1),
            legalAgreement: { reference: "MOU-7" },
          },
          metadata: documentColumns(),
          standardization: (first.editor?.draft.standardization ?? []).map(
            (transformation) => ({ ...transformation, steps: [] }),
          ),
        }),
      ),
    );
    expect(columnRole(full, "program_code")?.isPayload).toBe(true);
    const again = withLoadedTermsDerived(loadedInto(full, bare));
    expect(again.editor?.draft).toEqual(first.editor?.draft);
    expect(openedTermsStanding(again)).toBeDefined();
    expect(openedTermsStanding(again)).toEqual(openedTermsStanding(first));
  });

  test("a document that states its roles replaces them", () => {
    const opened = withLoadedTermsDerived(
      loadedInto(
        withProgramCodeSent(),
        sftpDocument({ metadata: statedColumns() }),
      ),
    );
    expect(columnRole(opened, "program_code")).toMatchObject({
      role: "ignored",
      isPayload: false,
    });
  });
});

// Closing the configuration drops what it filled in, which is every card it
// seeded: each was derived from the document, so each returns to the default an
// operator who never opened one would author from (docs/CONSOLE.md, "Close it to
// author from scratch").
describe("closing the configuration returns every seeded card to its default", () => {
  const closed = inviterScreenReducer(
    loadedInto(INVITER_SCREEN_INITIAL, sftpDocument()),
    { type: "loaded-configuration-discarded" },
  );

  test("the option cards hold what a fresh console holds", () => {
    expect(closed.connectionTuning).toEqual(CONNECTION_TUNING_DEFAULT);
    expect(closed.exchangeFiles).toEqual(EXCHANGE_FILES_DEFAULT);
  });

  test("receipts hold no signing mode, no partner pin and no note", () => {
    expect(closed.receipts).toEqual(RECEIPTS_DEFAULT);
  });

  test("the delimiter returns to the one an unopened console reads by", () => {
    expect(closed.delimiterChoice).toEqual(INITIAL_CSV_DELIMITER_CHOICE);
  });
});

// The delimiter the document states is one more thing the load fills in, so the
// seal that refuses the read refuses it too: a read resolving after the
// invitation was minted cannot leave this party reading its file by a character
// the sealed terms were never authored over.
describe("the delimiter moves with the read the seal guards", () => {
  test("an open configuration's delimiter reaches the file step", () => {
    const opened = loadedInto(INVITER_SCREEN_INITIAL, sftpDocument());
    const resolved = resolveCsvDelimiter(opened.delimiterChoice);
    expect(resolved.ok && resolved.delimiter).toBe("|");
  });

  test("a read that lands after the mint leaves it where the mint left it", () => {
    const sealed: InviterScreenState = {
      ...INVITER_SCREEN_INITIAL,
      editor: { sealed: true } as never,
    };
    const late = loadedInto(sealed, sftpDocument());
    expect(late.delimiterChoice).toBe(INVITER_SCREEN_INITIAL.delimiterChoice);
  });
});

// The console profiles the committed file by the delimiter in effect, so a
// configuration read that lands a different one after the operator moved past
// the file step leaves those columns read by a delimiter the run will not use.
// No step past the file step may show them.
describe("a delimiter a late read lands under a committed file", () => {
  /** A file committed under the default comma, with the configuration read
   * still in flight when the operator moves on to `section`. */
  function advancedWhileReading(
    section: "columns" | "review" | "keys",
  ): InviterScreenState {
    const committed = withFileCommitted(INVITER_SCREEN_INITIAL, acquired());
    const reading = inviterScreenReducer(committed, {
      type: "mounted-configuration-reading",
    });
    return inviterScreenReducer(reading, { type: "section-shown", section });
  }

  test("a new delimiter drops the columns and returns to the file step", () => {
    const advanced = advancedWhileReading("columns");
    expect(advanced.section).toBe("columns");
    expect(advanced.acquired?.columns).toEqual(COLUMNS);

    const landed = loadedInto(advanced, sftpDocument({ csvDelimiter: "|" }));
    const resolved = resolveCsvDelimiter(landed.delimiterChoice);
    expect(resolved.ok && resolved.delimiter).toBe("|");
    expect(landed.section).toBe("file");
    expect(landed.lastSpineStep).toBe("file");
    expect(landed.consoleSource).toBeUndefined();
    expect(landed.acquired).toBeUndefined();
    expect(landed.editor).toBeUndefined();
    expect(fileAlert(landed)?.title).toBe("Choose your file again");
    // The configuration itself opened; only the columns went.
    expect(landed.mountedConfiguration.status).toBe("opened");
  });

  test("a Customize tab or the review step is left the same way", () => {
    for (const section of ["review", "keys"] as const) {
      const landed = loadedInto(
        advancedWhileReading(section),
        sftpDocument({ csvDelimiter: "|" }),
      );
      expect(landed.section).toBe("file");
      expect(landed.acquired).toBeUndefined();
    }
  });

  test("a file chosen again by the new delimiter reaches the columns step", () => {
    const landed = loadedInto(
      advancedWhileReading("columns"),
      sftpDocument({ csvDelimiter: "|" }),
    );
    const recommitted = withFileRead(landed);
    const columns = inviterScreenReducer(recommitted, {
      type: "section-shown",
      section: "columns",
    });
    expect(columns.section).toBe("columns");
    expect(columns.consoleSourceDelimiter).toBe("|");
    expect(columns.acquired?.columns).toEqual(COLUMNS);
  });

  test("the delimiter the columns were read by keeps the columns step", () => {
    const landed = loadedInto(
      advancedWhileReading("columns"),
      sftpDocument({ csvDelimiter: "," }),
    );
    expect(landed.section).toBe("columns");
    expect(landed.acquired?.columns).toEqual(COLUMNS);
  });

  test("a delimiter that does not resolve drops the columns with its own alert", () => {
    const landed = loadedInto(
      advancedWhileReading("columns"),
      sftpDocument({ csvDelimiter: "ab" }),
    );
    expect(resolveCsvDelimiter(landed.delimiterChoice).ok).toBe(false);
    expect(landed.section).toBe("file");
    expect(landed.consoleSource).toBeUndefined();
    expect(landed.acquired).toBeUndefined();
    expect(fileAlert(landed)?.title).toBe("Set a valid field delimiter");
  });

  test("on the file step the commit is left to the file picker", () => {
    const committed = withFileCommitted(INVITER_SCREEN_INITIAL, acquired());
    const landed = loadedInto(committed, sftpDocument({ csvDelimiter: "|" }));
    expect(landed.section).toBe("file");
    expect(landed.consoleSource).toBe(committed.consoleSource);
  });

  // The drop returns to the file step without moving the browser's history
  // cursor, so the entries pushed on the way to the review step still name
  // steps the dropped file backed.
  test("a Back or Forward to an entry past the file step stays on the file step", () => {
    const landed = loadedInto(
      advancedWhileReading("review"),
      sftpDocument({ csvDelimiter: "|" }),
    );
    for (const entry of ["columns", "review", "keys"] as const) {
      const settled = sectionToRestore(landed, entry, false);
      expect(settled).toBe("file");
      const restored = inviterScreenReducer(landed, {
        type: "section-shown",
        section: settled,
      });
      expect(restored.section).toBe("file");
      expect(fileAlert(restored)?.title).toBe("Choose your file again");
    }
  });

  test("once the file is chosen again the entry is restored as it names", () => {
    const landed = loadedInto(
      advancedWhileReading("review"),
      sftpDocument({ csvDelimiter: "|" }),
    );
    expect(sectionToRestore(withFileRead(landed), "review", false)).toBe(
      "review",
    );
  });
});

// A file the operator committed was read by their own delimiter choice, which
// closing the configuration it came from does not take back.
describe("closing the configuration under a committed file", () => {
  test("keeps the file, its step and the delimiter it was read by", () => {
    const opened = loadedInto(
      INVITER_SCREEN_INITIAL,
      sftpDocument({ csvDelimiter: "|" }),
    );
    const advanced = inviterScreenReducer(withFileRead(opened), {
      type: "section-shown",
      section: "columns",
    });
    const closed = inviterScreenReducer(advanced, {
      type: "loaded-configuration-discarded",
    });
    expect(closed.section).toBe("columns");
    expect(closed.consoleSource).toBe(advanced.consoleSource);
    expect(closed.acquired?.columns).toEqual(COLUMNS);
    expect(fileAlert(closed)).toBeUndefined();
    const resolved = resolveCsvDelimiter(closed.delimiterChoice);
    expect(resolved.ok && resolved.delimiter).toBe("|");
  });

  test("with no file committed returns the delimiter to the default", () => {
    const closed = inviterScreenReducer(
      loadedInto(INVITER_SCREEN_INITIAL, sftpDocument({ csvDelimiter: "|" })),
      { type: "loaded-configuration-discarded" },
    );
    expect(closed.delimiterChoice).toEqual(INITIAL_CSV_DELIMITER_CHOICE);
  });
});

// The linkage-terms settings the invitation editor has no control for: a
// field's own constraints, a sent column's description, and the columns this
// party expects back. Each is held as the file states it, so the run started
// here and the configuration saved back both state it unchanged, and the
// notice beside the load names it.
describe("terms settings with no control reach the run and the hand-back", () => {
  const constraints = {
    affixesAllowed: true,
    allowedCharacters: "A-Za-z '-",
    exclude: ["UNKNOWN"],
  };
  const description = "The program the client is enrolled in.";
  const columnDescription = "Program code, from the intake form.";
  const receive = [
    { name: "partner_program", description: "The partner's program." },
  ];

  /** Default terms with one field's constraints, one sent column's
   * description, and a receive list, none of which the editor offers a
   * control for. */
  function heldTerms() {
    const terms = getDefaultLinkageTerms("County Health");
    return {
      ...terms,
      linkageFields: terms.linkageFields.map((field) =>
        field.type === "first_name" ? { ...field, constraints } : field,
      ),
      payload: { send: [{ name: "program_code", description }], receive },
    };
  }

  function describedColumns(): Metadata {
    return documentColumns().map((column) =>
      column.name === "program_code"
        ? { ...column, description: columnDescription }
        : column,
    );
  }

  function openedAndRead(): InviterScreenState {
    return withFileRead(
      loadedInto(
        INVITER_SCREEN_INITIAL,
        sftpDocument({
          linkageTerms: heldTerms(),
          metadata: describedColumns(),
        }),
      ),
    );
  }

  function reviewedTerms(state: InviterScreenState) {
    if (state.editor === undefined) throw new Error("expected an editor");
    const terms = reviewValidation(state.editor).terms;
    if (terms === undefined)
      throw new Error("the loaded terms did not validate");
    return terms;
  }

  /** The terms the configuration composed for the run states: a mint embeds
   * the reviewed terms verbatim. */
  function composedTerms(state: InviterScreenState) {
    const intent = intentFor(
      inviterServerJobConfig({
        minted: {
          linkageTerms: reviewedTerms(state),
          sharedSecret: "a".repeat(43),
        },
        inputSource: { kind: "workFile", name: "cohort.csv" },
        transport: { channel: "sftp" },
      }),
    );
    if (intent.channel !== "sftp") throw new Error("expected an sftp intent");
    return composeSftpConfigSpec(intent, testSftpServerEntry()).linkageTerms;
  }

  function handedBack(state: InviterScreenState) {
    if (state.editor === undefined) throw new Error("expected an editor");
    return configurationHandBack({
      editor: state.editor,
      csvDelimiter: undefined,
      receipts: RECEIPTS_DEFAULT,
    });
  }

  function handedBackTerms(state: InviterScreenState) {
    return handedBack(state).linkageTerms;
  }

  function firstNameField(terms: LinkageTerms) {
    return terms.linkageFields.find((field) => field.type === "first_name");
  }

  test("a linkage field's own constraints", () => {
    const state = openedAndRead();
    expect(firstNameField(composedTerms(state))?.constraints).toEqual(
      constraints,
    );
    expect(firstNameField(handedBackTerms(state))?.constraints).toEqual(
      constraints,
    );
  });

  test("a sent column's description", () => {
    const state = openedAndRead();
    const sent = [{ name: "program_code", description }];
    expect(composedTerms(state).payload?.send).toEqual(sent);
    expect(handedBackTerms(state).payload?.send).toEqual(sent);
  });

  test("the columns expected back", () => {
    const state = openedAndRead();
    expect(composedTerms(state).payload?.receive).toEqual(receive);
    expect(handedBackTerms(state).payload?.receive).toEqual(receive);
  });

  test("a column's own description, through a change of how it is used", () => {
    const opened = openedAndRead();
    if (opened.editor === undefined) throw new Error("expected an editor");
    const kept = inviterScreenReducer(opened, {
      type: "editor-replaced",
      editor: editorWithColumnDisclosure(
        opened.editor,
        acquired(),
        "program_code",
        "ignored",
      ).editor,
      announcement: "",
    });
    for (const state of [opened, kept])
      expect(
        handedBack(state).metadata?.find(({ name }) => name === "program_code")
          ?.description,
      ).toBe(columnDescription);
    expect(noticesOf(kept).join(" ")).toContain("metadata.description");
  });

  test("the notice beside the load names each one", () => {
    const notice = noticesOf(openedAndRead()).find((text) =>
      text.startsWith("Kept unchanged, with no control here"),
    );
    for (const field of [
      "linkage_terms.linkage_fields.constraints",
      "linkage_terms.payload.send.description",
      "linkage_terms.payload.receive",
      "metadata.description",
    ])
      expect(notice).toContain(field);
  });

  test("the columns expected back are left out once this party takes no result", () => {
    const state = withOutputDirection(openedAndRead(), "partner");
    const terms = reviewedTerms(state);
    expect(terms.output.expectsOutput).toBe(false);
    expect(terms.payload?.receive).toBeUndefined();
    const notice = noticesOf(state).join(" ");
    expect(notice).not.toContain("linkage_terms.payload.receive");
    expect(notice).toContain("linkage_terms.payload.send.description");
  });

  test("a terms import from the keys tab replaces them, and the notice stops naming them", () => {
    const opened = openedAndRead();
    if (opened.editor === undefined || opened.acquired === undefined)
      throw new Error("expected an editor over a committed file");
    const imported = inviterScreenReducer(opened, {
      type: "editor-replaced",
      editor: editorWithImportedTerms(
        opened.editor,
        opened.acquired,
        getDefaultLinkageTerms("County Health"),
      ),
      announcement: "Imported. Review the loaded terms before creating.",
    });
    const composed = composedTerms(imported);
    expect(firstNameField(composed)?.constraints).not.toEqual(constraints);
    expect(
      composed.payload?.send?.some(
        (column) => column.description !== undefined,
      ),
    ).not.toBe(true);
    expect(composed.payload?.receive).toBeUndefined();
    expect(termsSettingsWithNoControl({ linkageTerms: composed })).toEqual([]);
    expect(termsSettingsWithNoControl(handedBack(imported))).toEqual([]);
    expect(noticesOf(imported).join(" ")).not.toMatch(
      /linkage_terms|metadata\.description/,
    );
  });

  test("a terms import stating empty constraints names no constraints", () => {
    const opened = openedAndRead();
    if (opened.editor === undefined || opened.acquired === undefined)
      throw new Error("expected an editor over a committed file");
    const defaults = getDefaultLinkageTerms("County Health");
    const importedTerms = {
      ...defaults,
      linkageFields: defaults.linkageFields.map((field) => ({
        ...field,
        constraints: {},
      })),
    };
    const imported = inviterScreenReducer(opened, {
      type: "editor-replaced",
      editor: editorWithImportedTerms(
        opened.editor,
        opened.acquired,
        importedTerms,
      ),
      announcement: "Imported. Review the loaded terms before creating.",
    });
    expect(firstNameField(composedTerms(imported))?.constraints).not.toEqual(
      constraints,
    );
    expect(noticesOf(imported).join(" ")).not.toContain(
      "linkage_terms.linkage_fields.constraints",
    );
  });

  test("closing the configuration stops holding them", () => {
    const closed = inviterScreenReducer(openedAndRead(), {
      type: "loaded-configuration-discarded",
      editor: editorFromCsv("County Health", acquired()),
    });
    expect(closed.editor?.draft.heldTermsSettings).toBeUndefined();
  });

  test("terms stating only what the editor writes name none of them", () => {
    const state = withFileRead(
      loadedInto(
        INVITER_SCREEN_INITIAL,
        sftpDocument({ metadata: documentColumns() }),
      ),
    );
    expect(noticesOf(state).join(" ")).not.toMatch(
      /linkage_terms|metadata\.description/,
    );
  });

  // Every setting inside the three blocks the steps edit, lists included, is
  // one of these or is named in the notice.
  const EDITED_ON_THE_STEPS = [
    "linkage_terms.algorithm",
    "linkage_terms.deduplicate",
    "linkage_terms.identity",
    "linkage_terms.legal_agreement.expiration_date",
    "linkage_terms.legal_agreement.purpose",
    "linkage_terms.legal_agreement.reference",
    "linkage_terms.linkage_fields.name",
    "linkage_terms.linkage_fields.type",
    "linkage_terms.linkage_keys.condition.missing_field",
    "linkage_terms.linkage_keys.elements.field",
    "linkage_terms.linkage_keys.elements.generate_fuzzy_comparisons",
    "linkage_terms.linkage_keys.elements.name",
    "linkage_terms.linkage_keys.elements.transform.function",
    "linkage_terms.linkage_keys.elements.transform.params",
    "linkage_terms.linkage_keys.name",
    "linkage_terms.linkage_keys.swap",
    "linkage_terms.linkage_strategy",
    "linkage_terms.output.expects_output",
    "linkage_terms.output.share_with_partner",
    "linkage_terms.payload.send.name",
    "metadata.is_payload",
    "metadata.name",
    "metadata.role",
    "metadata.type",
    "standardization.input",
    "standardization.max_people_per_value",
    "standardization.null_if_last_name.last_names",
    "standardization.null_if_last_name.values",
    "standardization.output",
    "standardization.steps.function",
    "standardization.steps.params",
  ];

  // The date is the one the terms were last changed on, which a save of
  // changed terms writes, and the retired version has no effect.
  const NOT_THE_OPERATORS = ["linkage_terms.date", "linkage_terms.version"];

  test("every other setting inside the blocks the steps edit is named", () => {
    const held: ReadonlyArray<string> = Object.values(HELD_TERMS_SETTINGS);
    const settings = termsBlockSettings();
    for (const name of held)
      expect(
        settings.some(
          (setting) => setting === name || setting.startsWith(`${name}.`),
        ),
      ).toBe(true);
    expect(
      settings
        .filter(
          (setting) =>
            !held.some(
              (name) => setting === name || setting.startsWith(`${name}.`),
            ),
        )
        .sort(),
    ).toEqual([...EDITED_ON_THE_STEPS, ...NOT_THE_OPERATORS].sort());
    expect(
      termsSettingsWithNoControl({
        linkageTerms: heldTerms(),
        metadata: describedColumns(),
      }).sort(),
    ).toEqual([...held].sort());
  });
});

/** The dotted name of every setting the exchange file's schema takes inside
 * the terms blocks, one inside a list named without its place in the list. Read
 * from the schema itself: its JSON Schema leaves out what a length-bounded list
 * holds. A list whose entries cannot be read is named as itself. */
function termsBlockSettings(): Array<string> {
  function under(schema: z.core.$ZodType, name: string): Array<string> {
    const { def } = (schema as z.core.$ZodTypes)._zod;
    switch (def.type) {
      case "object":
        return Object.entries(def.shape).flatMap(([key, value]) =>
          under(value, `${name}${name === "" ? "" : "."}${snakeizeKey(key)}`),
        );
      case "array":
        return under(def.element, name);
      case "optional":
      case "default":
        return under(def.innerType, name);
      case "union":
        return def.options.flatMap((option) => under(option, name));
      case "pipe":
        return [...under(def.in, name), ...under(def.out, name)];
      default:
        return [name];
    }
  }
  const names = [...new Set(under(ExchangeSpecSchema, ""))].filter((name) =>
    /^(linkage_terms|metadata|standardization)(\.|$)/.test(name),
  );
  return names.filter(
    (name) => !names.some((other) => other.startsWith(`${name}.`)),
  );
}

// The warning that the partner holds the opened terms is read off a comparison
// of the terms the draft builds against the ones the opened configuration built
// when it reached the file, so it follows the terms rather than the edits.
describe("the terms an opened configuration built are compared, not tracked", () => {
  function edited(state: InviterScreenState): boolean {
    if (state.editor === undefined) throw new Error("expected a seated editor");
    return termsEditedSinceOpened(state.loadedTermsBaseline, state.editor);
  }

  const applied = withFileRead(
    loadedInto(
      INVITER_SCREEN_INITIAL,
      sftpDocument({
        linkageTerms: getDefaultLinkageTerms(
          "County Health",
          documentColumns(),
        ),
      }),
    ),
  );
  const direction = applied.editor?.draft.outputDirection;
  const other: OutputDirection = direction === "both" ? "inviter" : "both";

  test("the opened terms as they reached the file are unchanged", () => {
    expect(applied.loadedTermsBaseline).toBeDefined();
    expect(edited(applied)).toBe(false);
  });

  test("a changed term reads as changed, and undoing it as unchanged", () => {
    const changed = withOutputDirection(applied, other);
    expect(edited(changed)).toBe(true);
    if (direction === undefined) throw new Error("expected a direction");
    expect(edited(withOutputDirection(changed, direction))).toBe(false);
  });

  test("a changed name is unchanged terms, since the partner does not bind it", () => {
    const renamed = inviterScreenReducer(applied, {
      type: "name-changed",
      name: "County Health, renamed",
    });
    expect(renamed.editor?.draft.identity).toBe("County Health, renamed");
    expect(edited(renamed)).toBe(false);
    expect(edited(withOutputDirection(renamed, other))).toBe(true);
  });

  test("the terms applied over the next file are the new comparison", () => {
    const changed = withOutputDirection(applied, other);
    const voided = inviterScreenReducer(changed, {
      type: "console-file-voided",
      failed: false,
    });
    expect(edited(withFileRead(voided))).toBe(false);
  });

  test("closing the configuration drops what is compared against", () => {
    const closed = inviterScreenReducer(withOutputDirection(applied, other), {
      type: "loaded-configuration-discarded",
      editor: editorFromCsv("County Health", applied.acquired as AcquiredCsv),
    });
    expect(closed.loadedTermsBaseline).toBeUndefined();
    expect(edited(closed)).toBe(false);
  });

  test("opening a configuration again drops the last one's", () => {
    const reopened = loadedInto(
      withOutputDirection(applied, other),
      sftpDocument(),
    );
    expect(reopened.loadedTermsBaseline).toBeUndefined();
  });
});

// The party name is this party's own, not a matching term: opening a file fills
// an empty field from it, and another name leaves the file's terms as opened.
describe("the party name over an opened configuration", () => {
  const document = sftpDocument({ metadata: statedColumns() });
  const typed = (state: InviterScreenState, name: string) =>
    inviterScreenReducer(state, { type: "name-changed", name });
  const closed = (state: InviterScreenState) =>
    inviterScreenReducer(state, { type: "loaded-configuration-discarded" });

  test("an empty field takes the file's name, and a typed one is kept", () => {
    expect(loadedInto(INVITER_SCREEN_INITIAL, document).name).toBe(
      "County Health",
    );
    const kept = withFileRead(
      loadedInto(typed(INVITER_SCREEN_INITIAL, "Dana Okafor"), document),
    );
    expect(kept.name).toBe("Dana Okafor");
    expect(kept.editor?.draft.identity).toBe("Dana Okafor");
  });

  test("a file naming nobody leaves the field empty", () => {
    const { identity: _identity, ...unnamed } = document.linkageTerms;
    const opened = loadedInto(INVITER_SCREEN_INITIAL, {
      ...document,
      linkageTerms: unnamed,
    });
    expect(opened.name).toBe("");
  });

  test("a filled name follows the file when it is opened again, and a typed one does not", () => {
    const renamedFile = {
      ...document,
      linkageTerms: { ...document.linkageTerms, identity: "Valley Clinic" },
    };
    const opened = withFileRead(loadedInto(INVITER_SCREEN_INITIAL, document));
    const again = loadedInto(opened, renamedFile);
    expect(again.name).toBe("Valley Clinic");
    expect(withLoadedTermsDerived(again).editor?.draft.identity).toBe(
      "Valley Clinic",
    );
    expect(loadedInto(typed(opened, "Dana Okafor"), renamedFile).name).toBe(
      "Dana Okafor",
    );
  });

  test("closing the configuration drops the name it filled in and keeps a typed one", () => {
    const opened = withFileRead(loadedInto(INVITER_SCREEN_INITIAL, document));
    expect(closed(opened).name).toBe("");
    expect(closed(opened).editor?.draft.identity).toBe("");
    const kept = closed(typed(opened, "Dana Okafor"));
    expect(kept.name).toBe("Dana Okafor");
    expect(kept.editor?.draft.identity).toBe("Dana Okafor");
  });

  test("another name leaves the file's blocks standing with only the name changed", () => {
    const opened = withFileRead(loadedInto(INVITER_SCREEN_INITIAL, document));
    expect(openedTermsStanding(opened)).toEqual({
      terms: {
        linkageTerms: document.linkageTerms,
        metadata: document.metadata,
      },
      renamed: false,
    });
    expect(openedTermsStanding(typed(opened, "Dana Okafor"))).toEqual({
      terms: {
        linkageTerms: { ...document.linkageTerms, identity: "Dana Okafor" },
        metadata: document.metadata,
      },
      renamed: true,
    });
    for (const name of ["", "  ", " County Health "])
      expect(openedTermsStanding(typed(opened, name))).toMatchObject({
        terms: { linkageTerms: document.linkageTerms },
        renamed: false,
      });
  });
});

describe("whether the opened terms stand", () => {
  const opened = withFileRead(
    loadedInto(
      INVITER_SCREEN_INITIAL,
      sftpDocument({ metadata: statedColumns() }),
    ),
  );
  const replaced = (
    state: InviterScreenState,
    edit: (editor: InviterEditor) => InviterEditor,
  ) => {
    if (state.editor === undefined) throw new Error("expected a draft");
    return inviterScreenReducer(state, {
      type: "editor-replaced",
      editor: edit(state.editor),
      announcement: "",
    });
  };

  const withoutFirstUsedKey = (editor: InviterEditor) =>
    editorWithKeyEnabled(
      editor,
      editor.draft.keys.findIndex(({ enabled }) => enabled),
      false,
    );

  test("a cleaning step, a column role and a term each end it", () => {
    const [cleaned] = opened.editor?.draft.standardization ?? [];
    for (const edit of [
      (editor: InviterEditor) =>
        editorWithFieldSteps(editor, cleaned.output, []),
      (editor: InviterEditor) =>
        editorWithColumnDisclosure(
          editor,
          acquired(),
          "program_code",
          "payload",
        ).editor,
      withoutFirstUsedKey,
    ])
      expect(openedTermsStanding(replaced(opened, edit))).toBeUndefined();
  });

  test("a column role set before a file stating none was opened does not end it", () => {
    const seeded = withFileCommitted(INVITER_SCREEN_INITIAL, acquired());
    const sent = replaced(
      seeded,
      (editor) =>
        editorWithColumnDisclosure(
          editor,
          acquired(),
          "program_code",
          "payload",
        ).editor,
    );
    const over = (state: InviterScreenState) =>
      openedTermsStanding(
        withLoadedTermsDerived(loadedInto(state, sftpDocument())),
      );
    expect(over(seeded)).toBeDefined();
    expect(over(sent)).toEqual(over(seeded));
  });

  test("a save that wrote the steps' terms makes them the file's", () => {
    const edited = replaced(opened, withoutFirstUsedKey);
    if (edited.editor === undefined) throw new Error("expected a draft");
    const terms = buildAdvancedInvite(edited.editor.draft);
    const action = openedTermsSaved(edited.editor, terms);
    if (action === undefined) throw new Error("expected a baseline");
    expect(openedTermsStanding(inviterScreenReducer(edited, action))).toEqual({
      terms,
      renamed: false,
    });
  });
});

// `alcove terms update` fills `linkage_terms.payload.send` from the metadata
// where the file states other columns, and the console opens the file again:
// the steps' terms must still be the file's, or the update would raise the
// edited-terms warning and withdraw its own offer.
describe("the terms after alcove terms update fills payload.send", () => {
  const metadata = documentColumns();
  const terms = getDefaultLinkageTerms("County Health", metadata);
  const before = withFileRead(
    loadedInto(
      INVITER_SCREEN_INITIAL,
      sftpDocument({ linkageTerms: terms, metadata }),
    ),
  );
  const filled = termsUpdateFor(terms, metadata).linkageTerms;

  test("the update states a send list the file did not", () => {
    expect(terms.payload?.send).toBeUndefined();
    expect(filled.payload?.send?.map(({ name }) => name)).toContain(
      "program_code",
    );
  });

  test("the file opened again builds the terms the steps already hold", () => {
    if (before.editor === undefined) throw new Error("expected an editor");
    const after = withFileRead(
      loadedInto(
        INVITER_SCREEN_INITIAL,
        sftpDocument({ linkageTerms: filled, metadata }),
      ),
    );
    expect(after.loadedTermsBaseline).toBeDefined();
    expect(after.loadedTermsBaseline).toBe(before.loadedTermsBaseline);
    expect(
      termsEditedSinceOpened(after.loadedTermsBaseline, before.editor),
    ).toBe(false);
  });
});

describe("an opened configuration that leaves payload.receive unset", () => {
  test("creates, leaving the list for the first run to fill", () => {
    const state = withFileRead(
      loadedInto(
        INVITER_SCREEN_INITIAL,
        sftpDocument({
          linkageTerms: getDefaultLinkageTerms("County Health"),
          metadata: documentColumns(),
        }),
      ),
    );
    if (state.editor === undefined) throw new Error("expected an editor");
    expect(buildAdvancedTerms(state.editor.draft).payload?.receive).toBe(
      undefined,
    );
    const status = inviterCreateStatus({
      runWithheld: undefined,
      configurationBusy: undefined,
      transportUnavailable: undefined,
      offlineBlocked: false,
      connectionIncomplete: false,
      hostedSftpHeld: undefined,
      coordinationServerHeld: undefined,
      connectionSettingsBlocked: false,
      allowedRelaysBlocked: false,
      splitDirectoryProblem: undefined,
      exchangeFilesProblems: [],
      connectionTuningProblems: [],
      runDiagnosticsProblems: [],
      receiptsProblems: [],
      otherSettingsBlocked: false,
      openedRelayBlocked: false,
      signingIdentityDivergence: undefined,
      problemCount: 0,
    });
    expect(status.ready).toBe(true);
  });
});

// A configuration whose cleaning splits last names on a hyphen, as the CLI runs
// it: the console opens it with the step in place, and nothing holds Create,
// Save or the hand-back, all three of which read the spine's problem list.
describe("a configuration whose cleaning splits a value", () => {
  const splitSteps = [
    { function: "split_on", params: { delimiter: "-", includeOriginal: true } },
  ];

  function openedAndRead(
    linkageStrategy: LinkageTerms["linkageStrategy"],
  ): InviterScreenState {
    return withFileRead(
      loadedInto(
        INVITER_SCREEN_INITIAL,
        sftpDocument({
          linkageTerms: {
            ...getDefaultLinkageTerms("County Health"),
            linkageStrategy,
          },
          standardization: [
            { output: "last_name", input: "last_name", steps: splitSteps },
          ],
        }),
      ),
    );
  }

  test.each(["cascade", "single-pass"] as const)(
    "opens, saves and runs under %s",
    (linkageStrategy) => {
      const state = openedAndRead(linkageStrategy);
      const editor = state.editor;
      if (editor === undefined) throw new Error("expected an editor");
      expect(
        editor.draft.standardization.find(
          (transformation) => transformation.output === "last_name",
        )?.steps,
      ).toEqual(splitSteps);
      expect(settingNoticesOf(state)).toEqual([]);

      expect(spineProblems(editor)).toEqual([]);
      const validation = reviewValidation(editor);
      expect(validation.canGenerate).toBe(true);
      const terms = validation.terms;
      if (terms === undefined) throw new Error("expected reviewed terms");

      const saved = configurationHandBack({
        editor,
        csvDelimiter: undefined,
        receipts: RECEIPTS_DEFAULT,
      });
      expect(
        saved.standardization?.find(
          (transformation) => transformation.output === "last_name",
        )?.steps,
      ).toEqual(splitSteps);

      const intent = intentFor(
        inviterServerJobConfig({
          minted: {
            linkageTerms: terms,
            sharedSecret: "a".repeat(43),
            standardization: saved.standardization,
          },
          inputSource: { kind: "workFile", name: "cohort.csv" },
          transport: { channel: "sftp" },
        }),
      );
      if (intent.channel !== "sftp") throw new Error("expected an sftp intent");
      const spec = composeSftpConfigSpec(intent, testSftpServerEntry());
      expect(spec.standardization).toEqual(saved.standardization);
      expect(() =>
        assertFanOutImplemented(spec.linkageTerms, spec.standardization),
      ).not.toThrow();
    },
  );
});

// docs/EXCHANGE_REFERENCE.md's own fan-out configuration, whose split field
// cleans from the column the plain last name already cleans from.
describe("the reference's fan-out configuration", () => {
  test("opens, saves and runs unchanged", () => {
    const imported = importLinkageTerms(referenceConfigurationYaml());
    if (!imported.success) throw new Error(imported.error);
    const authored = imported.standardization;
    if (authored === undefined) throw new Error("expected a standardization");
    const state = withFileRead(
      loadedInto(
        INVITER_SCREEN_INITIAL,
        sftpDocument({
          linkageTerms: imported.terms,
          standardization: authored,
          metadata: referenceMetadata(),
        }),
      ),
      referenceCsv(),
    );
    const editor = state.editor;
    if (editor === undefined) throw new Error("expected an editor");
    const byOutput = (
      standardization: ReadonlyArray<{ output: string }> | undefined,
    ) =>
      [...(standardization ?? [])].sort((a, b) =>
        a.output.localeCompare(b.output),
      );
    expect(byOutput(editor.draft.standardization)).toEqual(byOutput(authored));
    expect(noticesOf(state)).toEqual([]);
    expect(spineProblems(editor)).toEqual([]);

    const validation = reviewValidation(editor);
    expect(validation.canGenerate).toBe(true);
    const terms = validation.terms;
    if (terms === undefined) throw new Error("expected reviewed terms");
    expect(terms.linkageKeys.map((key) => key.name)).toEqual(
      imported.terms.linkageKeys.map((key) => key.name),
    );

    const saved = configurationHandBack({
      editor,
      csvDelimiter: undefined,
      receipts: RECEIPTS_DEFAULT,
    });
    expect(byOutput(saved.standardization)).toEqual(byOutput(authored));

    const intent = intentFor(
      inviterServerJobConfig({
        minted: {
          linkageTerms: terms,
          sharedSecret: "a".repeat(43),
          standardization: saved.standardization,
        },
        inputSource: { kind: "workFile", name: "clients.csv" },
        transport: { channel: "sftp" },
      }),
    );
    if (intent.channel !== "sftp") throw new Error("expected an sftp intent");
    const spec = composeSftpConfigSpec(intent, testSftpServerEntry());
    expect(spec.standardization).toEqual(saved.standardization);
    const specStandardization = spec.standardization;
    if (specStandardization === undefined)
      throw new Error("expected the composed standardization");
    expect(() =>
      assertStandardizationMatchesTerms(specStandardization, spec.linkageTerms),
    ).not.toThrow();
    expect(() =>
      assertFanOutImplemented(spec.linkageTerms, specStandardization),
    ).not.toThrow();
  });
});

// Matching keys treats the keys as the opened configuration's exactly while the
// session's keys and fields equal the ones the configuration loaded, whatever
// edits led there, and offers Use built-in rules wherever it withholds the
// built-in rule choice.
describe("keys from an opened configuration", () => {
  /** What Matching keys shows for the screen's session, read through the
   * functions InviterSteps and KeysTab read. */
  function keysView(state: InviterScreenState) {
    const editor = state.editor;
    if (editor === undefined) throw new Error("expected a seated editor");
    const fromConfiguration = keysFromOpenedConfiguration(state);
    return {
      keysFromOpenedConfiguration: fromConfiguration,
      guidedControls: editor.keysAuthored !== true && !fromConfiguration,
      useBuiltInRulesOffered: editorOffersUseBuiltInRules(
        editor,
        fromConfiguration,
      ),
    };
  }

  function applied(
    state: InviterScreenState,
    editor: (seated: ReturnType<typeof seatedEditor>) => InviterEditor,
  ): InviterScreenState {
    return inviterScreenReducer(state, {
      type: "editor-applied",
      editor: editor(seatedEditor(state)),
    });
  }

  /** The first of two adjacent keys that are both turned on, so swapping them
   * changes the terms: a key this file cannot supply arrives turned off. */
  function enabledPair(state: InviterScreenState): number {
    const keys = seatedEditor(state).editor.draft.keys;
    const index = keys.findIndex(
      (entry, at) => entry.enabled && keys[at + 1]?.enabled === true,
    );
    if (index < 0) throw new Error("expected two adjacent keys turned on");
    return index;
  }

  /** The guided list's reorder control, as InviterSteps applies it, moving
   * the {@link enabledPair}'s first key later. */
  function guidedMove(state: InviterScreenState) {
    const index = enabledPair(state);
    return replaced(state, ({ editor }) =>
      editorWithKeyMoved(editor, index, 1),
    );
  }

  /** The guided list's checkbox for the key at `index`, clicked. */
  function keyToggled(state: InviterScreenState, index: number) {
    return applied(state, ({ editor }) =>
      editorWithKeyEnabled(editor, index, !editor.draft.keys[index].enabled),
    );
  }

  function firstEnabled(state: InviterScreenState): number {
    return seatedEditor(state).editor.draft.keys.findIndex(
      (entry) => entry.enabled,
    );
  }

  /** Expert authoring's reorder control, which hands KeysTab a whole draft,
   * swapping the {@link enabledPair}'s two keys. */
  function expertSwap(state: InviterScreenState, index = enabledPair(state)) {
    return applied(state, ({ editor }) => {
      const keys = [...editor.draft.keys];
      [keys[index], keys[index + 1]] = [keys[index + 1], keys[index]];
      return editorWithAuthoredDraft(editor, { ...editor.draft, keys });
    });
  }

  /** Terms pasted into the import box, as InviterSteps loads them. */
  function pasted(
    state: InviterScreenState,
    terms: LinkageTerms,
  ): InviterScreenState {
    return replaced(
      state,
      ({ editor, csv }) =>
        editorWithPastedConfiguration(editor, csv, terms, undefined).editor,
    );
  }

  function configurationTerms(state: InviterScreenState): LinkageTerms {
    const terms = state.loadedConfiguration?.linkageTerms;
    if (terms === undefined) throw new Error("expected an open configuration");
    return terms;
  }

  function seatedEditor(state: InviterScreenState) {
    if (state.editor === undefined || state.acquired === undefined)
      throw new Error("expected an editor over a committed file");
    return { editor: state.editor, csv: state.acquired };
  }

  function replaced(
    state: InviterScreenState,
    editor: (seated: ReturnType<typeof seatedEditor>) => InviterEditor,
  ): InviterScreenState {
    return inviterScreenReducer(state, {
      type: "editor-replaced",
      editor: editor(seatedEditor(state)),
      announcement: "",
    });
  }

  /** An Expert authoring edit that adds a key, as KeysTab applies it. */
  function authored(state: InviterScreenState): InviterScreenState {
    const { editor } = seatedEditor(state);
    return inviterScreenReducer(state, {
      type: "editor-applied",
      editor: editorWithAuthoredDraft(
        editor,
        addKey(editor.draft, "first_name"),
      ),
    });
  }

  /** An Expert authoring edit that deletes the last key, as KeysTab applies
   * it: after {@link authored}, the key that edit added. */
  function lastKeyDeleted(state: InviterScreenState): InviterScreenState {
    const { editor } = seatedEditor(state);
    return inviterScreenReducer(state, {
      type: "editor-applied",
      editor: editorWithAuthoredDraft(
        editor,
        removeKey(editor.draft, editor.draft.keys.length - 1),
      ),
    });
  }

  /** Review & create's Reset to defaults, as InviterSteps applies it. */
  function reset(state: InviterScreenState): InviterScreenState {
    return replaced(state, ({ editor, csv }) =>
      resetToRecommended(editor, csv),
    );
  }

  const opened = () =>
    withFileRead(loadedInto(INVITER_SCREEN_INITIAL, sftpDocument()));
  const seeded = () => withFileCommitted(INVITER_SCREEN_INITIAL, acquired());

  /** A configuration whose keys are in another order than the ones a Reset to
   * defaults seeds for the file, which {@link opened}'s are. */
  const openedOnOtherKeys = () => {
    const terms = getDefaultLinkageTerms("County Health", documentColumns());
    return withFileRead(
      loadedInto(
        INVITER_SCREEN_INITIAL,
        sftpDocument({
          linkageTerms: {
            ...terms,
            linkageKeys: [...terms.linkageKeys].reverse(),
          },
        }),
      ),
    );
  };

  /** A pasted terms document whose keys are reordered. */
  function loadedDocument(): InviterScreenState {
    const state = seeded();
    return replaced(state, ({ editor, csv }) => {
      const terms = buildAdvancedTerms(editor.draft);
      return editorWithPastedConfiguration(
        editor,
        csv,
        { ...terms, linkageKeys: [...terms.linkageKeys].reverse() },
        undefined,
      ).editor;
    });
  }

  /** An unedited opened configuration's view: no built-in rule choice, and
   * Use built-in rules in its place. */
  const OPENED_VIEW: ReturnType<typeof keysView> = {
    keysFromOpenedConfiguration: true,
    guidedControls: false,
    useBuiltInRulesOffered: true,
  };

  const rows: Array<{
    state: string;
    build: () => InviterScreenState;
    expected: ReturnType<typeof keysView>;
  }> = [
    {
      state: "seeded",
      build: seeded,
      expected: {
        keysFromOpenedConfiguration: false,
        guidedControls: true,
        useBuiltInRulesOffered: false,
      },
    },
    {
      state: "authored",
      build: () => authored(seeded()),
      expected: {
        keysFromOpenedConfiguration: false,
        guidedControls: false,
        useBuiltInRulesOffered: true,
      },
    },
    {
      state: "loaded document",
      build: loadedDocument,
      expected: {
        keysFromOpenedConfiguration: false,
        guidedControls: false,
        useBuiltInRulesOffered: true,
      },
    },
    {
      state: "opened configuration",
      build: opened,
      expected: OPENED_VIEW,
    },
    {
      state: "opened then reset, keys equal to the configuration's",
      build: () => reset(opened()),
      expected: OPENED_VIEW,
    },
    {
      state: "opened then reset, keys other than the configuration's",
      build: () => reset(openedOnOtherKeys()),
      expected: {
        keysFromOpenedConfiguration: false,
        guidedControls: true,
        useBuiltInRulesOffered: false,
      },
    },
    {
      state: "opened then reset then authored",
      build: () => authored(reset(opened())),
      expected: {
        keysFromOpenedConfiguration: false,
        guidedControls: false,
        useBuiltInRulesOffered: true,
      },
    },
    {
      state: "opened then authored",
      build: () => authored(opened()),
      expected: {
        keysFromOpenedConfiguration: false,
        guidedControls: false,
        useBuiltInRulesOffered: true,
      },
    },
    {
      state: "opened, authored, then the added key deleted",
      build: () => lastKeyDeleted(authored(opened())),
      expected: OPENED_VIEW,
    },
    {
      state: "opened then a guided reorder",
      build: () => guidedMove(opened()),
      expected: {
        keysFromOpenedConfiguration: false,
        guidedControls: false,
        useBuiltInRulesOffered: true,
      },
    },
    {
      state: "opened, a guided reorder and back",
      build: () => {
        const state = opened();
        const moved = guidedMove(state);
        return replaced(moved, ({ editor }) =>
          editorWithKeyMoved(editor, enabledPair(state) + 1, -1),
        );
      },
      expected: OPENED_VIEW,
    },
    {
      state: "opened then a key turned off",
      build: () => {
        const state = opened();
        return keyToggled(state, firstEnabled(state));
      },
      expected: {
        keysFromOpenedConfiguration: false,
        guidedControls: false,
        useBuiltInRulesOffered: true,
      },
    },
    {
      state: "opened, a key turned off and on",
      build: () => {
        const state = opened();
        const index = firstEnabled(state);
        return keyToggled(keyToggled(state, index), index);
      },
      expected: OPENED_VIEW,
    },
    {
      state: "opened then an Expert move",
      build: () => expertSwap(opened()),
      expected: {
        keysFromOpenedConfiguration: false,
        guidedControls: false,
        useBuiltInRulesOffered: true,
      },
    },
    {
      state: "opened, an Expert move and back",
      build: () => {
        const state = opened();
        const index = enabledPair(state);
        return expertSwap(expertSwap(state, index), index);
      },
      expected: OPENED_VIEW,
    },
    {
      state: "opened then its own terms pasted",
      build: () => {
        const state = opened();
        return pasted(state, configurationTerms(state));
      },
      expected: OPENED_VIEW,
    },
    {
      state: "opened then other terms pasted",
      build: () => {
        const state = opened();
        const terms = configurationTerms(state);
        return pasted(state, {
          ...terms,
          linkageKeys: [...terms.linkageKeys].reverse(),
        });
      },
      expected: {
        keysFromOpenedConfiguration: false,
        guidedControls: false,
        useBuiltInRulesOffered: true,
      },
    },
    {
      state: "opened then an unrelated setting edited",
      build: () => {
        const state = opened();
        const direction = state.editor?.draft.outputDirection;
        return withOutputDirection(
          state,
          direction === "both" ? "inviter" : "both",
        );
      },
      expected: OPENED_VIEW,
    },
    {
      state: "opened then read again",
      build: () =>
        inviterScreenReducer(opened(), {
          type: "mounted-configuration-reading",
        }),
      expected: OPENED_VIEW,
    },
    {
      state: "opened then a read that failed",
      build: () =>
        inviterScreenReducer(
          inviterScreenReducer(opened(), {
            type: "mounted-configuration-reading",
          }),
          {
            type: "mounted-configuration-read",
            answer: { kind: "unavailable" },
          },
        ),
      expected: OPENED_VIEW,
    },
    {
      state: "opened then read again, before its terms reach the file",
      build: () => loadedInto(opened(), sftpDocument()),
      expected: OPENED_VIEW,
    },
    {
      state: "opened, authored, then read again",
      build: () =>
        inviterScreenReducer(authored(opened()), {
          type: "mounted-configuration-reading",
        }),
      expected: {
        keysFromOpenedConfiguration: false,
        guidedControls: false,
        useBuiltInRulesOffered: true,
      },
    },
  ];

  test.each(rows)(
    "$state: the offer stands in for the built-in rule choice",
    ({ build, expected }) => {
      const view = keysView(build());
      expect(view).toEqual(expected);
      if (view.keysFromOpenedConfiguration)
        expect(view.guidedControls).toBe(false);
      expect(view.useBuiltInRulesOffered).toBe(!view.guidedControls);
    },
  );

  test("open, reset and an Expert edit: the edit is offered the action", () => {
    const afterReset = reset(opened());
    expect(afterReset.loadedTermsFile).toBe(afterReset.acquired);
    expect(afterReset.editor?.keysAuthored).toBeUndefined();
    expect(keysView(afterReset)).toEqual(OPENED_VIEW);

    const edited = authored(afterReset);
    const { editor } = seatedEditor(edited);
    expect(draftOffersBuiltInKeys(editor.draft)).toBe(true);
    expect(keysView(edited)).toEqual({
      keysFromOpenedConfiguration: false,
      guidedControls: false,
      useBuiltInRulesOffered: true,
    });
  });

  test("Use built-in rules on an opened configuration draws the review step's warning", () => {
    const state = openedOnOtherKeys();
    expect(keysView(state).useBuiltInRulesOffered).toBe(true);
    const reviewWarning = (screen: InviterScreenState) =>
      editedTermsWarning(screen.mountedConfiguration, {
        termsEdited: termsEditedSinceOpened(
          screen.loadedTermsBaseline,
          seatedEditor(screen).editor,
        ),
        continuesOpenedExchange: true,
      });
    expect(reviewWarning(state)).toBeUndefined();

    const used = replaced(state, ({ editor, csv }) =>
      editorWithBuiltInKeys(editor, csv),
    );
    expect(seatedEditor(used).editor.keysAuthored).toBeUndefined();
    expect(keysView(used).keysFromOpenedConfiguration).toBe(false);
    expect(reviewWarning(used)?.message).toMatch(
      /^This page would save terms that differ from the ones your partner holds\. /,
    );
  });

  test("a written save of the edited terms clears the warning and keeps them as the file's", () => {
    const used = replaced(openedOnOtherKeys(), ({ editor, csv }) =>
      editorWithBuiltInKeys(editor, csv),
    );
    const { editor } = seatedEditor(used);
    const reviewed = reviewValidation(editor).terms;
    if (reviewed === undefined) throw new Error("expected reviewed terms");
    expect(termsEditedSinceOpened(used.loadedTermsBaseline, editor)).toBe(true);

    const action = openedTermsSaved(editor, buildAdvancedInvite(editor.draft));
    if (action === undefined) throw new Error("expected a baseline");
    const saved = inviterScreenReducer(used, action);
    expect(termsEditedSinceOpened(saved.loadedTermsBaseline, editor)).toBe(
      false,
    );
    expect(
      editedTermsWarning(saved.mountedConfiguration, {
        termsEdited: false,
        continuesOpenedExchange: true,
      }),
    ).toBeUndefined();
    expect(keysView(saved).keysFromOpenedConfiguration).toBe(true);
    expect(saved.loadedConfiguration?.linkageTerms).toEqual(reviewed);
    expect(saved.loadedConfiguration?.transport).toBe(
      used.loadedConfiguration?.transport,
    );
    expect(saved.loadedTermsFile).toBe(used.loadedTermsFile);
  });

  test("a written save of the edited terms drops the note that the update uses the file's terms", () => {
    const used = replaced(openedOnOtherKeys(), ({ editor, csv }) =>
      editorWithBuiltInKeys(editor, csv),
    );
    const notPlaced: InviterScreenState = {
      ...used,
      mountedConfiguration: withTermsNotApplied(
        used.mountedConfiguration,
        ["linkage_terms.linkage_fields.constraints"],
        ["metadata"],
        ["SSN"],
      ),
    };
    expect(termsUpdateFileTermsNote(notPlaced.mountedConfiguration)).toBe(
      TERMS_UPDATE_FILE_TERMS_NOTE,
    );
    const { editor } = seatedEditor(notPlaced);
    const reviewed = reviewValidation(editor).terms;
    if (reviewed === undefined) throw new Error("expected reviewed terms");
    const action = openedTermsSaved(editor, buildAdvancedInvite(editor.draft));
    if (action === undefined) throw new Error("expected a baseline");
    const saved = inviterScreenReducer(notPlaced, action);
    expect(
      termsUpdateFileTermsNote(saved.mountedConfiguration),
    ).toBeUndefined();
    expect(saved.mountedConfiguration).toMatchObject({
      status: "opened",
      notCovered: ["metadata"],
    });
    expect(
      saved.mountedConfiguration.status === "opened" &&
        saved.mountedConfiguration.notApplied,
    ).toBeUndefined();
    expect(noticesOf(saved).join(" ")).not.toContain("does not supply");
  });

  test("a save answered after the configuration was closed moves nothing", () => {
    const used = replaced(openedOnOtherKeys(), ({ editor, csv }) =>
      editorWithBuiltInKeys(editor, csv),
    );
    const { editor } = seatedEditor(used);
    const reviewed = reviewValidation(editor).terms;
    if (reviewed === undefined) throw new Error("expected reviewed terms");
    const action = openedTermsSaved(editor, buildAdvancedInvite(editor.draft));
    if (action === undefined) throw new Error("expected a baseline");
    const closed = inviterScreenReducer(used, {
      type: "loaded-configuration-discarded",
    });
    expect(inviterScreenReducer(closed, action)).toBe(closed);
  });

  test("Use built-in rules returns a loaded document to the guided list", () => {
    const document = loadedDocument();
    const guided = replaced(document, ({ editor, csv }) =>
      editorWithBuiltInKeys(editor, csv),
    );
    const { editor } = seatedEditor(guided);
    expect(editor.keysAuthored).toBeUndefined();
    expect(editor.draft.importedLinkageFields).toBeUndefined();
    expect(keysView(guided)).toEqual({
      keysFromOpenedConfiguration: false,
      guidedControls: true,
      useBuiltInRulesOffered: false,
    });
  });

  test("a read of changed terms is compared against once they reach the file", () => {
    const first = opened();
    const terms = configurationTerms(first);
    const reordered = {
      ...terms,
      linkageKeys: [...terms.linkageKeys].reverse(),
    };
    const reading = inviterScreenReducer(first, {
      type: "mounted-configuration-reading",
    });
    const read = loadedInto(reading, sftpDocument({ linkageTerms: reordered }));
    expect(keysView(read)).toEqual(OPENED_VIEW);

    const reached = withLoadedTermsDerived(read);
    expect(keysView(reached)).toEqual(OPENED_VIEW);
    expect(keysView(pasted(reached, terms)).keysFromOpenedConfiguration).toBe(
      false,
    );
    expect(keysView(pasted(reached, reordered))).toEqual(OPENED_VIEW);
  });

  test("closing the configuration drops its keys' standing", () => {
    const closed = inviterScreenReducer(opened(), {
      type: "loaded-configuration-discarded",
    });
    expect(keysView(closed).keysFromOpenedConfiguration).toBe(false);
  });
});

describe("a configuration holding a missing-field condition", () => {
  function conditionedTerms(): LinkageTerms {
    const terms = getDefaultLinkageTerms("County Health", documentColumns());
    return {
      ...terms,
      linkageKeys: [
        ...terms.linkageKeys,
        {
          name: "FN + LN, no date of birth",
          elements: [{ field: "first_name" }, { field: "last_name" }],
          condition: { missingField: "date_of_birth" },
        },
      ],
    };
  }

  test("opens, reviews and saves back its keys unchanged", () => {
    const document = conditionedTerms();
    expect(document.linkageFields.map((field) => field.name)).toContain(
      "date_of_birth",
    );
    const state = withFileRead(
      loadedInto(
        INVITER_SCREEN_INITIAL,
        sftpDocument({ linkageTerms: document, metadata: documentColumns() }),
      ),
    );
    const editor = state.editor;
    if (editor === undefined) throw new Error("expected an editor");
    expect(editor.draft.keys.every((entry) => entry.enabled)).toBe(true);
    expect(noticesOf(state)).toEqual([]);

    const validation = reviewValidation(editor);
    expect(validation.errors).toEqual({});
    const terms = validation.terms;
    if (terms === undefined) throw new Error("expected reviewed terms");
    expect(terms.linkageKeys).toEqual(document.linkageKeys);
    expect(terms.linkageFields).toEqual(document.linkageFields);
    expect(termsEditedSinceOpened(state.loadedTermsBaseline, editor)).toBe(
      false,
    );

    const saved = configurationHandBack({
      editor,
      csvDelimiter: undefined,
      receipts: RECEIPTS_DEFAULT,
    });
    expect(saved.linkageTerms.linkageKeys).toEqual(document.linkageKeys);
  });
});

describe("a configuration whose key element splits a value", () => {
  const SPLIT_KEY = "FN + split LN + DOB";
  const splitStep = {
    function: "split_on",
    params: { delimiter: "-", includeOriginal: true },
  };

  function splitKeyTerms(
    linkageStrategy: LinkageTerms["linkageStrategy"],
  ): LinkageTerms {
    const terms = getDefaultLinkageTerms("County Health", documentColumns());
    return {
      ...terms,
      linkageStrategy,
      linkageKeys: [
        ...terms.linkageKeys,
        {
          name: SPLIT_KEY,
          elements: [
            { field: "first_name" },
            {
              field: "last_name",
              transform: [{ function: "to_upper_case" }, splitStep],
            },
            { field: "date_of_birth" },
          ],
        },
      ],
    };
  }

  function opened(document: LinkageTerms): InviterScreenState {
    return withFileRead(
      loadedInto(
        INVITER_SCREEN_INITIAL,
        sftpDocument({ linkageTerms: document, metadata: documentColumns() }),
      ),
    );
  }

  /** The terms Save hands back for the screen's editor, once review passes. */
  function savedTerms(state: InviterScreenState): LinkageTerms {
    const editor = state.editor;
    if (editor === undefined) throw new Error("expected an editor");
    const validation = reviewValidation(editor);
    expect(validation.errors).toEqual({});
    const terms = validation.terms;
    if (terms === undefined) throw new Error("expected reviewed terms");
    return configurationHandBack({
      editor,
      csvDelimiter: undefined,
      receipts: RECEIPTS_DEFAULT,
    }).linkageTerms;
  }

  test.each(["cascade", "single-pass"] as const)(
    "opens, reviews and saves back its keys unchanged under %s",
    (linkageStrategy) => {
      const document = splitKeyTerms(linkageStrategy);
      const state = opened(document);
      const editor = state.editor;
      if (editor === undefined) throw new Error("expected an editor");
      expect(editor.draft.keys.every((entry) => entry.enabled)).toBe(true);
      expect(noticesOf(state)).toEqual([]);
      expect(termsEditedSinceOpened(state.loadedTermsBaseline, editor)).toBe(
        false,
      );

      const saved = savedTerms(state);
      expect(saved.linkageKeys).toEqual(document.linkageKeys);
      expect(saved.linkageStrategy).toBe(linkageStrategy);
    },
  );

  test.each(["cascade", "single-pass"] as const)(
    "an edit to the split's delimiter under %s saves that change alone",
    (linkageStrategy) => {
      const document = splitKeyTerms(linkageStrategy);
      const state = opened(document);
      const editor = state.editor;
      if (editor === undefined) throw new Error("expected an editor");
      const unedited = savedTerms(state);
      const keyIndex = editor.draft.keys.findIndex(
        (entry) => entry.key.name === SPLIT_KEY,
      );
      // The step list's delimiter edit, as KeysTab applies the element it emits.
      const edited = inviterScreenReducer(state, {
        type: "editor-applied",
        editor: editorWithAuthoredDraft(
          editor,
          updateElementAt(editor.draft, keyIndex, 1, (element) => ({
            ...element,
            transform: (element.transform ?? []).map((step) =>
              step.function === "split_on"
                ? { ...step, params: { ...step.params, delimiter: "[-\\s]" } }
                : step,
            ),
          })),
        ),
      });

      expect(savedTerms(edited)).toEqual({
        ...unedited,
        linkageKeys: unedited.linkageKeys.map((key) =>
          key.name === SPLIT_KEY
            ? {
                ...key,
                elements: key.elements.map((element, position) =>
                  position === 1
                    ? {
                        ...element,
                        transform: [
                          { function: "to_upper_case" },
                          {
                            ...splitStep,
                            params: {
                              ...splitStep.params,
                              delimiter: "[-\\s]",
                            },
                          },
                        ],
                      }
                    : element,
                ),
              }
            : key,
        ),
      });
    },
  );
});

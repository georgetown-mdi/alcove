import {
  INVITER_SCREEN_INITIAL,
  NO_FILE,
  inviterScreenReducer,
} from "@exchange/inviterScreenModel";
import {
  RUN_DIAGNOSTICS_DEFAULT,
  runDiagnosticsAfterRetarget,
} from "@psi/runDiagnosticsModel";
import { availableTransports, transportOffered } from "@psi/transportChooser";
import {
  editorFromCsv,
  editorReprofiled,
  editorWithIdentity,
  editorWithTransport,
} from "@psi/inviterEditor";
import { RECEIPTS_DEFAULT } from "@psi/receiptsModel";
import { isJobChannel } from "@alcove/console-job-api/intentSchemas";
import { matchingKeyField } from "@psi/matchingKeyModel";
import { normalizeLinkageTermsText } from "@psi/linkageTermsText";
import { ownColumnsField } from "@psi/ownColumnsModel";

import {
  INITIAL_CSV_DELIMITER_CHOICE,
  resolveCsvDelimiter,
} from "@components/csvDelimiterChoice";
import { EXCHANGE_FILES_DEFAULT } from "@exchange/exchangeFilesModel";

import {
  MOUNTED_CONFIGURATION_UNREAD,
  UNCONFIRMED_WRITE_ALERTS,
  configurationNotReopenedAlert,
  mountedConfigurationRead,
  openedSftpServer,
  opensInPlace,
  receiptsNamingOpenedIdentity,
  receiptsWithoutOpenedIdentity,
  termsPlacedInPart,
  withConfigurationCheck,
  withReopenedFile,
  withRewrittenFile,
  withSavedConnection,
  withSuppliedCredentials,
  withTermsNotApplied,
  withWrittenSftpEdit,
} from "./mountedConfiguration";
import {
  canonicalLinkageKeysAndFields,
  canonicalPartnerBoundTerms,
  sftpFormFromServerBlock,
  stepsTermsText,
} from "./loadedConfig";
import { CONNECTION_TUNING_DEFAULT } from "./connectionTuningModel";
import { openedOwnSettings } from "./configurationHandBack";
import { profiledCsv } from "./consoleAcquiredCsv";

import type { AcquiredCsv, InviterEditor } from "@psi/inviterEditor";
import type {
  CreateAlert,
  FileUnread,
  InviterScreenAction,
  InviterScreenState,
} from "@exchange/inviterScreenModel";
import type {
  JobRendezvousConfig,
  ProfiledJobInput,
} from "@psi/jobClient/workInputClient";
import type { ConfigurationCheck } from "@psi/jobClient/configurationCheckClient";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { MountedConfigurationAnswer } from "@psi/jobClient/mountedConfigClient";
import type { OwnColumnsChoice } from "@psi/ownColumnsModel";
import type { ReceiptsDraft } from "@psi/receiptsModel";
import type { RunDiagnosticsDraft } from "@psi/runDiagnosticsModel";
import type { SavedSftpConnection } from "@alcove/console-job-api/disclosedConfiguration";
import type { SftpConnectionInfo } from "@psi/jobClient/serverJobExchangeDriver";
import type { SftpConnectionProjection } from "@alcove/console-job-api/sftpConnection";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";
import type { Transport } from "@psi/transportChooser";

import type { ConfigurationTerms, OwnSettings } from "./configurationHandBack";
import type {
  ConfigurationWrite,
  MountedConfigurationState,
} from "./mountedConfiguration";
import type { ConnectionTuningDraft } from "./connectionTuningModel";
import type { EditedRun } from "./editedRunHandover";
import type { SftpConnectionFormValues } from "./sftpConnectionForm";

/**
 * The console's alert beside the start: of a refused mint, or of a write of the
 * opened configuration whose answer did not say whether it was made.
 *
 * `unconfirmedWrite` marks the second kind. While it stands, nothing is
 * started, saved, made or applied from these steps, the steps stay as they
 * are, and no other alert replaces it. It ends once a read begun after the
 * write opens the file, and with the configuration closed. `read` is where
 * opening the file again stands, unread until the operator asks for it;
 * `beforeWrite` marks a read begun before the answer was lost, which can hold
 * the file as it was.
 */
export interface ConsoleCreateAlert extends CreateAlert {
  unconfirmedWrite?: { read: MountedConfigurationState; beforeWrite?: true };
}

/** The console's create screen: the state both apps hold and its own. */
export interface ConsoleInviterScreenState extends InviterScreenState {
  /** The {@link name} an opened configuration filled in. While the field still
   * holds it, opening again takes the file's name anew and closing empties the
   * field. */
  nameFromConfiguration: string | undefined;
  /** The console profile behind the acquired shape: the console reads the file, so
   * the browser holds only the profile (name, size, mtime, columns, samples, date
   * format). It backs the mint (columns), the run (the mounted-file reference), the
   * coverage sweep, and the preview samples. */
  consoleSource: ProfiledJobInput | undefined;
  /** The field delimiter {@link consoleSource} was profiled by, held beside it
   * so its columns can be checked against the current {@link delimiterChoice}. */
  consoleSourceDelimiter: string | undefined;
  /** The file dropped from the step, with the draft as it was left: a read of
   * the same file goes on from it, until another file is read. */
  setAside: HeldConsoleFile | undefined;
  /** The line saying the console's `alcove invite` created the current
   * invitation from an `alcove.yaml` already in the working folder; undefined
   * for every other invitation. */
  keptFilesNotice: string | undefined;
  /** Whether the console's `alcove invite` created the current invitation
   * over an `alcove.yaml` already in the working folder, whose terms and
   * transport the share step then states from the token. */
  mintedOverKeptConfiguration: boolean;
  /** What the alert beside the start is about. */
  createAlert: ConsoleCreateAlert | undefined;
  /** The console's effective SFTP connection, fetched once on a console build and
   * updated when the operator authors or clears one. Undefined before it resolves;
   * its `connection` is null when none is authored, else the credential-free
   * locator, which gates the SFTP transport and is authored into an sftp
   * invitation's endpoint. */
  sftpInfo: SftpConnectionInfo | undefined;
  /** The console's rendezvous mount, fetched once on a console build. Undefined before
   * it resolves; `configured` gates the filedrop transport (offered iff a directory is
   * mounted), `locator` is the advisory locator minted into a filedrop invitation, and
   * `folderName` is the shared folder's own name, present only where the console has
   * one to show as the folder's name. */
  rendezvous: JobRendezvousConfig | undefined;
  /** The operator's connection-tuning choices for the same run (polling, timeouts,
   * the retry budget, and the SFTP session mode), held beside the file-handling
   * draft for the same reasons. */
  connectionTuning: ConnectionTuningDraft;
  /** The operator's per-run diagnostic and recovery choices for the same run, held
   * beside the two drafts above for the same reasons. */
  runDiagnostics: RunDiagnosticsDraft;
  /** The operator's receipt-signing and retention choices for the same run, held
   * beside the three drafts above for the same reasons. */
  receipts: ReceiptsDraft;
  /** The load of the configuration mounted beside the working directory: what
   * the offer shows, and the two notices it renders beside itself. */
  mountedConfiguration: MountedConfigurationState;
  /** The connection form a loaded configuration seeds, for the review step's
   * SFTP card. Undefined where no configuration is open or the open one names no
   * host, in which case the card starts from the empty form. */
  loadedSftpForm: SftpConnectionFormValues | undefined;
  /** The operator's edit of an opened sftp configuration's connection, which
   * the next save writes. A pasted credential in it is kept nowhere else.
   * Undefined where the connection is as the file states it. */
  openedSftpEdit: SftpConnectionFormValues | undefined;
  /** The terms the open configuration states, held for as long as it is open:
   * the import rebuilds each field's binding against the operator's own
   * columns, so it runs against whichever file the file step holds
   * (`editorWithImportedTerms`, `@psi/inviterEditor`) and runs again for the
   * next one. Undefined where no configuration is open. */
  loadedConfiguration: LoadedConfigurationTerms | undefined;
  /** The input file the open configuration's terms are in force over, held by
   * identity: a file the terms have not reached is one the screen applies them
   * to. Undefined before they reach a file, and while none is open. */
  loadedTermsFile: AcquiredCsv | undefined;
  /** The terms the open configuration states, the part the partner binds, in
   * canonical form (`canonicalPartnerBoundTerms`), what the input cannot
   * supply included: the draft's own terms are compared against it to warn of
   * an edit the partner does not hold. Set with {@link loadedTermsFile} and
   * dropped with the configuration. */
  loadedTermsBaseline: string | undefined;
  /** What the steps built when the open configuration filled them over
   * {@link loadedTermsFile} (`stepsTermsText`), or what they built when a save
   * wrote their terms into it: while they build it, the file's terms stand
   * ({@link openedTermsStanding}). Undefined before the terms reach a file,
   * and once the operator edits steps that could not hold all of the file's
   * ({@link stepsTextAfterEdit}). */
  loadedStepsText: string | undefined;
  /** The linkage keys and fields of the last opened configuration's terms when
   * they reached the input file, in canonical form
   * (`canonicalLinkageKeysAndFields`), read by
   * {@link keysFromOpenedConfiguration}. Unlike {@link loadedTermsBaseline}
   * it is kept through a read of the configuration until the read's terms
   * reach the file, and dropped with the configuration. */
  openedConfigurationKeys: string | undefined;
  /** The own settings the open of a configuration filled in, or its last
   * save wrote (`openedOwnSettings`): what the steps are compared against, by
   * an sftp or filedrop save too. Undefined while none is open. */
  openedOwnSettings: OwnSettings | undefined;
}

/** What the open configuration states about the terms, every part of it an
 * argument of the one import that rebuilds the draft against the operator's own
 * columns, so they move together. It is an input to the screen for as long as
 * the configuration is open: the draft the file step seeds is derived from it
 * and the file together, for whichever file the operator commits, and only
 * discarding the configuration drops it.
 *
 * `transport` is the transport the file's own channel runs over, present only
 * where this console offers it. `metadata` and
 * `standardization` are the document's own column roles and cleaning pipeline,
 * adopted over the inference the file's headers alone would give. */
export interface LoadedConfigurationTerms {
  linkageTerms: LinkageTerms;
  ownColumns: OwnColumnsChoice;
  /** The document's `include_matching_key`, false where it states none. */
  matchingKey: boolean;
  transport?: Transport;
  metadata?: Metadata;
  standardization?: Standardization;
}

/** The console's screen before the operator has done anything, every per-run
 * draft at its default. */
export const CONSOLE_INVITER_SCREEN_INITIAL: ConsoleInviterScreenState = {
  ...INVITER_SCREEN_INITIAL,
  nameFromConfiguration: undefined,
  consoleSource: undefined,
  consoleSourceDelimiter: undefined,
  setAside: undefined,
  keptFilesNotice: undefined,
  mintedOverKeptConfiguration: false,
  createAlert: undefined,
  sftpInfo: undefined,
  rendezvous: undefined,
  connectionTuning: CONNECTION_TUNING_DEFAULT,
  runDiagnostics: RUN_DIAGNOSTICS_DEFAULT,
  receipts: RECEIPTS_DEFAULT,
  mountedConfiguration: MOUNTED_CONFIGURATION_UNREAD,
  loadedSftpForm: undefined,
  openedSftpEdit: undefined,
  loadedConfiguration: undefined,
  loadedTermsFile: undefined,
  loadedTermsBaseline: undefined,
  loadedStepsText: undefined,
  openedConfigurationKeys: undefined,
  openedOwnSettings: undefined,
};

/** The action that takes `profile`, a mounted file the console read by
 * `delimiter`, as the acquired file, with the draft its columns give `name`. */
export function consoleFileSeeded({
  name,
  profile,
  delimiter,
}: {
  name: string;
  profile: ProfiledJobInput;
  delimiter: string | undefined;
}): Extract<ConsoleInviterScreenAction, { type: "console-file-seeded" }> {
  const acquired = profiledCsv(profile);
  const editor = editorFromCsv(name, acquired);
  return {
    type: "console-file-seeded",
    source: profile,
    delimiter,
    acquired,
    editor,
    sanitizedPositions: profile.sanitizedColumnPositions,
  };
}

/** The same file read again with its columns unchanged. Terms the person edited,
 * or an opened configuration states, stand; any others are derived again, so
 * their cleaning follows the values the file has. */
export function consoleFileReread({
  held,
  termsStated,
  name,
  profile,
  delimiter,
}: {
  held: HeldConsoleFile;
  termsStated: boolean;
  name: string;
  profile: ProfiledJobInput;
  delimiter: string | undefined;
}): Extract<ConsoleInviterScreenAction, { type: "console-file-reprofiled" }> {
  const acquired = profiledCsv(profile);
  const kept = termsStated || consoleTermsEdited(held);
  return {
    type: "console-file-reprofiled",
    source: profile,
    delimiter,
    acquired,
    editor: kept
      ? editorWithIdentity(editorReprofiled(held.editor, acquired), name)
      : {
          ...editorFromCsv(name, acquired),
          transport: held.editor.transport,
        },
    sanitizedPositions: profile.sanitizedColumnPositions,
    announcement: kept
      ? "The file was read again. Your changes to the terms are kept."
      : "The file was read again.",
  };
}

/** The console's create screen as it first shows: empty, or holding the file
 * and the opened configuration of a stopped accept. */
export function consoleInviterScreenStart(
  handedOver: EditedRun | undefined,
): ConsoleInviterScreenState {
  if (handedOver === undefined) return CONSOLE_INVITER_SCREEN_INITIAL;
  const { answer, file, delimiter } = handedOver;
  const resolution = resolveCsvDelimiter(delimiter);
  const actions: Array<ConsoleInviterScreenAction> = [
    { type: "delimiter-chosen", choice: delimiter },
    consoleFileSeeded({
      name: "",
      profile: file,
      delimiter: resolution.ok ? resolution.delimiter : undefined,
    }),
    { type: "mounted-configuration-read", answer },
  ];
  return actions.reduce(
    consoleInviterScreenReducer,
    CONSOLE_INVITER_SCREEN_INITIAL,
  );
}

/** Everything that moves the console's create screen. */
export type ConsoleInviterScreenAction =
  | Exclude<InviterScreenAction, { type: "invitation-minted" }>
  /** An invitation was minted, or a run of the opened configuration begun. */
  | (Extract<InviterScreenAction, { type: "invitation-minted" }> & {
      keptFilesNotice?: string;
      mintedOverKeptConfiguration?: boolean;
    })
  /** The console committed a mounted file, reseeding the draft from its profile,
   * which was read by `delimiter`. */
  | {
      type: "console-file-seeded";
      source: ProfiledJobInput;
      delimiter: string | undefined;
      acquired: AcquiredCsv;
      editor: InviterEditor;
      sanitizedPositions: ReadonlyArray<number>;
      /** What the live region says of the file; absent, it is cleared. */
      announcement?: string;
    }
  /** The file the console holds does not apply: its columns were read by a
   * delimiter since changed, or the file selected after it could not be read
   * (`failed`). It is set aside with its draft. */
  | { type: "console-file-voided"; failed: boolean }
  /** The console re-profiled the file it already holds, whose columns are
   * unchanged: the authored draft stands and only the profile-derived facts move. */
  | {
      type: "console-file-reprofiled";
      source: ProfiledJobInput;
      delimiter: string | undefined;
      acquired: AcquiredCsv;
      editor: InviterEditor;
      sanitizedPositions: ReadonlyArray<number>;
      announcement: string;
    }
  /** The terms are being checked for a save alone, which drops what an earlier
   * check or start reported. */
  | { type: "terms-check-started" }
  /** The console reported the SFTP connection it holds. */
  | { type: "console-sftp-resolved"; info: SftpConnectionInfo }
  /** The operator authored an SFTP connection in-console: the run mode flips to
   * server-job, and the fresh server is a different shared folder. */
  | { type: "sftp-connection-authored"; connection: SftpConnectionProjection }
  /** The authored connection was cleared, returning the card to its empty state. */
  | { type: "sftp-connection-cleared" }
  /** The console reported its rendezvous mount. */
  | { type: "console-rendezvous-resolved"; config: JobRendezvousConfig }
  /** A per-run authoring draft was edited. */
  | { type: "connection-tuning-chosen"; draft: ConnectionTuningDraft }
  | { type: "run-diagnostics-chosen"; draft: RunDiagnosticsDraft }
  | { type: "receipts-chosen"; draft: ReceiptsDraft }
  /** A read of the mounted configuration is in flight. */
  | { type: "mounted-configuration-reading" }
  /** The read answered. A configuration that opens fills every card the document
   * covers in one action, so no step is left showing a value from another
   * configuration; a refusal or an absent mount fills none. */
  | { type: "mounted-configuration-read"; answer: MountedConfigurationAnswer }
  /** `alcove check` answered for the open configuration. */
  | { type: "opened-configuration-checked"; check: ConfigurationCheck }
  /** The console may have rewritten the open configuration's file, and the
   * check of the file as it is has yet to answer. */
  | { type: "opened-configuration-rewritten" }
  /** A save wrote a setting no card edits, and the console opened the file
   * again: what the page shows of it follows, and no step is filled again. */
  | {
      type: "opened-configuration-reopened";
      answer: Extract<MountedConfigurationAnswer, { kind: "opened" }>;
    }
  /** The answer to `write`, sent for the open configuration, did not say
   * whether it was made. */
  | { type: "configuration-write-unconfirmed"; write: ConfigurationWrite }
  /** A settings save wrote these own settings into the open configuration,
   * and `sftpEdit`, the edit of its connection sent with them; `connection` is
   * the one the file then names, absent where the console could not open the
   * file again. */
  | {
      type: "opened-settings-saved";
      settings: OwnSettings;
      sftpEdit?: SftpConnectionFormValues;
      connection?: SavedSftpConnection;
    }
  /** The operator changed the opened sftp configuration's connection, or
   * undid the change. */
  | {
      type: "opened-sftp-edited";
      edited: SftpConnectionFormValues | undefined;
    }
  /** The console holds a credential for these fields of the open
   * configuration, for its next run. */
  | { type: "opened-credentials-supplied"; supplied: Array<string> }
  /** A save wrote the terms the steps held into the open configuration, and
   * the console opened it again: `terms` as the file now states them, and
   * `baseline`, `keys` and `stepsText` in the forms
   * {@link ConsoleInviterScreenState.loadedTermsBaseline},
   * {@link ConsoleInviterScreenState.openedConfigurationKeys} and
   * {@link ConsoleInviterScreenState.loadedStepsText} hold. */
  | {
      type: "opened-terms-saved";
      terms: Omit<LoadedConfigurationTerms, "transport">;
      baseline: string;
      keys: string;
      stepsText: string;
    }
  /** The open configuration's terms reached the file the import binds them
   * against, with the settings and keys that file's own columns could not supply named
   * for the notice beside the load control. The transport the loaded channel
   * selects rides those terms, so it goes on the editor the import rebuilt, and
   * the file they are now in force over is booked beside them. */
  | {
      type: "loaded-terms-applied";
      file: AcquiredCsv;
      editor: InviterEditor;
      notApplied?: ReadonlyArray<string>;
      notCovered?: ReadonlyArray<string>;
      keysNotSupplied?: ReadonlyArray<string>;
    }
  /** The operator closed the open configuration: it stops being an input, so
   * every card and draft it seeded returns to its own authoring default along
   * with the terms, the records, the connection form and the notices, and the
   * draft falls back to what the file's own headers infer. `editor` is that
   * inference, absent where the file step holds no file to infer from. */
  | { type: "loaded-configuration-discarded"; editor?: InviterEditor };

/** The alert of a write that is not confirmed, where one stands. */
type UnconfirmedWriteAlert = ConsoleCreateAlert &
  Required<Pick<ConsoleCreateAlert, "unconfirmedWrite">>;

/** The alert of `state`'s unconfirmed write, undefined where none stands. */
export function unconfirmedWriteAlert({
  createAlert,
}: Pick<ConsoleInviterScreenState, "createAlert">):
  UnconfirmedWriteAlert | undefined {
  return createAlert?.unconfirmedWrite === undefined
    ? undefined
    : { ...createAlert, unconfirmedWrite: createAlert.unconfirmedWrite };
}

/** The alert `state` keeps once its unconfirmed write no longer counts. */
function withoutUnconfirmedWrite(
  state: ConsoleInviterScreenState,
): ConsoleCreateAlert | undefined {
  return unconfirmedWriteAlert(state) === undefined
    ? state.createAlert
    : undefined;
}

/** What a read of the mounted configuration changes as it starts. While a
 * write is not confirmed, the configuration stays open under the read. */
function readingAgain(
  state: ConsoleInviterScreenState,
): Pick<ConsoleInviterScreenState, "mountedConfiguration" | "createAlert"> {
  const { mountedConfiguration } = state;
  const unconfirmed = unconfirmedWriteAlert(state);
  const createAlert = unconfirmed && {
    ...unconfirmed,
    unconfirmedWrite: {
      ...unconfirmed.unconfirmedWrite,
      read: { status: "reading" as const },
    },
  };
  if (mountedConfiguration.status === "reading")
    return { mountedConfiguration, createAlert };
  if (mountedConfiguration.status !== "opened")
    return { mountedConfiguration: { status: "reading" }, createAlert };
  return {
    mountedConfiguration:
      unconfirmed === undefined
        ? { status: "reading", reopened: mountedConfiguration }
        : mountedConfiguration,
    createAlert,
  };
}

/** The alert `state` keeps once a read opened the file. */
function alertOnceOpened(
  state: ConsoleInviterScreenState,
): ConsoleCreateAlert | undefined {
  const unconfirmed = unconfirmedWriteAlert(state);
  if (unconfirmed === undefined) return state.createAlert;
  const { read, beforeWrite } = unconfirmed.unconfirmedWrite;
  return read.status === "reading" && beforeWrite !== true
    ? undefined
    : {
        ...unconfirmed,
        unconfirmedWrite: { read: MOUNTED_CONFIGURATION_UNREAD },
      };
}

/** `state` once `write` was sent for the opened configuration and its answer
 * did not say whether it was made. Unchanged where the page holds no
 * configuration: none was opened, or it was closed since. One whose reopen
 * failed is still held, and one being read for the first time is until that
 * read opens no file. */
function withUnconfirmedWrite(
  state: ConsoleInviterScreenState,
  write: ConfigurationWrite,
): ConsoleInviterScreenState {
  const { mountedConfiguration } = state;
  const reading =
    mountedConfiguration.status === "reading" ||
    unconfirmedWriteAlert(state)?.unconfirmedWrite.read.status === "reading";
  const configuration =
    mountedConfiguration.status === "reading"
      ? (mountedConfiguration.reopened ?? mountedConfiguration)
      : mountedConfiguration;
  if (state.loadedConfiguration === undefined && !reading) return state;
  return {
    ...state,
    mountedConfiguration: withRewrittenFile(configuration),
    createAlert: {
      ...UNCONFIRMED_WRITE_ALERTS[write],
      reopensConfiguration: true,
      unconfirmedWrite: reading
        ? { read: { status: "reading" }, beforeWrite: true }
        : { read: MOUNTED_CONFIGURATION_UNREAD },
    },
  };
}

/**
 * The action a written save of `terms`, the terms `editor` built, dispatches
 * once the console opened the file again: the terms as the file now states
 * them, with the own-column and matched-key choices narrowed to them as the
 * save wrote them. Undefined where the encoding refuses the terms, which then
 * have no baseline to compare against.
 */
export function openedTermsSaved(
  editor: InviterEditor,
  terms: ConfigurationTerms,
):
  | Extract<ConsoleInviterScreenAction, { type: "opened-terms-saved" }>
  | undefined {
  const baseline = canonicalPartnerBoundTerms({
    metadata: editor.draft.metadata,
    ...terms,
  });
  const keys = canonicalLinkageKeysAndFields(editor);
  if (baseline === undefined || keys === undefined) return undefined;
  const { linkageTerms, metadata, standardization } = terms;
  return {
    type: "opened-terms-saved",
    terms: {
      linkageTerms,
      ownColumns:
        ownColumnsField(editor.draft.includeOwnColumns ?? "none", linkageTerms)
          .includeOwnColumns ?? "none",
      matchingKey:
        matchingKeyField(editor.draft.includeMatchingKey, linkageTerms)
          .includeMatchingKey === true,
      ...(metadata !== undefined ? { metadata } : {}),
      ...(standardization !== undefined ? { standardization } : {}),
    },
    baseline,
    keys,
    stepsText: stepsTermsText(editor),
  };
}

/** The opened configuration's terms, column roles and cleaning, where the
 * steps hold no edit of them. */
export interface OpenedTermsStanding {
  /** The file's own blocks, under the name the draft states. */
  terms: ConfigurationTerms;
  /** Whether that name is not the file's, so a start writes `terms` into it. */
  renamed: boolean;
}

/**
 * The opened configuration's terms where the steps build what it alone does:
 * the page checks none of them and restates them as the file does, since
 * `alcove exchange` judges the file. Undefined once the operator changed a
 * term, a column role or a cleaning step, and while the configuration is not
 * open, as after an open again that failed: a start then makes an invitation
 * from the steps. Another name is no such change; an empty one leaves the
 * file's.
 */
export function openedTermsStanding({
  acquired,
  editor,
  loadedConfiguration,
  loadedStepsText,
  loadedTermsFile,
  mountedConfiguration,
}: Pick<
  ConsoleInviterScreenState,
  | "acquired"
  | "editor"
  | "loadedConfiguration"
  | "loadedStepsText"
  | "loadedTermsFile"
  | "mountedConfiguration"
>): OpenedTermsStanding | undefined {
  if (
    mountedConfiguration.status !== "opened" ||
    editor === undefined ||
    loadedConfiguration === undefined ||
    loadedStepsText === undefined ||
    loadedTermsFile !== acquired ||
    stepsTermsText(editor) !== loadedStepsText
  )
    return undefined;
  const { linkageTerms, metadata, standardization } = loadedConfiguration;
  const identity = normalizeLinkageTermsText(editor.draft.identity);
  const renamed =
    identity !== "" &&
    identity !== normalizeLinkageTermsText(linkageTerms.identity ?? "");
  return {
    terms: {
      linkageTerms: renamed ? { ...linkageTerms, identity } : linkageTerms,
      ...(metadata !== undefined ? { metadata } : {}),
      ...(standardization !== undefined ? { standardization } : {}),
    },
    renamed,
  };
}

/**
 * Whether the session's keys are an opened configuration's, which the partner
 * agreed to: Matching keys then withholds the built-in rule choice and offers
 * Use built-in rules in its place. Decided from content:
 * the session's keys and fields equal those of
 * {@link ConsoleInviterScreenState.openedConfigurationKeys}, whatever edits led
 * there, authored keys or the guided list a Reset to defaults seeds alike.
 *
 * While the configuration is read again, or after a read that failed, the
 * last configuration's keys still count.
 */
export function keysFromOpenedConfiguration(
  state: Pick<ConsoleInviterScreenState, "editor" | "openedConfigurationKeys">,
): boolean {
  const { editor, openedConfigurationKeys } = state;
  if (editor === undefined || openedConfigurationKeys === undefined)
    return false;
  return canonicalLinkageKeysAndFields(editor) === openedConfigurationKeys;
}

/** The name field once a configuration stating `identity` is opened: filled
 * from the file where it is empty or holds what an open filled in, and left as
 * the operator typed it otherwise. The draft's identity moves with it. */
function namedFromConfiguration(
  state: ConsoleInviterScreenState,
  identity: string | undefined,
): Pick<
  ConsoleInviterScreenState,
  "name" | "nameFromConfiguration" | "editor"
> {
  const { name, nameFromConfiguration, editor } = state;
  if (name.trim() !== "" && name !== nameFromConfiguration)
    return { name, nameFromConfiguration: undefined, editor };
  const filled = identity ?? "";
  return {
    name: filled,
    nameFromConfiguration: identity,
    editor:
      editor === undefined ? undefined : editorWithIdentity(editor, filled),
  };
}

/** The name field and the draft once the open configuration is closed: a name
 * it filled in goes with it. `inferred` is the draft the file's own headers
 * give, where one is read. */
function namedAfterClose(
  state: ConsoleInviterScreenState,
  inferred: InviterEditor | undefined,
): Pick<
  ConsoleInviterScreenState,
  "name" | "nameFromConfiguration" | "editor"
> {
  const name = state.name === state.nameFromConfiguration ? "" : state.name;
  const editor = inferred ?? state.editor;
  return {
    name,
    nameFromConfiguration: undefined,
    editor: editor === undefined ? undefined : editorWithIdentity(editor, name),
  };
}

/**
 * What {@link ConsoleInviterScreenState.loadedStepsText} is once the operator
 * edits the draft to `editor`. Where the open could not place all of
 * the file's terms on the steps, setting an edit back gives what the steps
 * held and not what the file states, so the first edit counts from then on.
 */
function stepsTextAfterEdit(
  { mountedConfiguration, loadedStepsText }: ConsoleInviterScreenState,
  editor: InviterEditor,
): string | undefined {
  const counts =
    termsPlacedInPart(mountedConfiguration) &&
    stepsTermsText(editor) !== loadedStepsText;
  return counts ? undefined : loadedStepsText;
}

/** Why a committed console file's columns no longer apply, or undefined while
 * they do: they apply only while the current delimiter choice resolves and
 * equals the delimiter the file was read by. */
function consoleColumnsStale(
  state: ConsoleInviterScreenState,
): FileUnread | undefined {
  if (state.consoleSource === undefined) return undefined;
  const resolution = resolveCsvDelimiter(state.delimiterChoice);
  return resolution.ok && resolution.delimiter === state.consoleSourceDelimiter
    ? undefined
    : { kind: "separator", usable: resolution.ok };
}

/** A mounted file as the console read it, and the draft over it. */
interface HeldConsoleFile {
  source: ProfiledJobInput;
  acquired: AcquiredCsv;
  editor: InviterEditor;
}

/** The file the step holds, or the one set aside. Undefined over a sealed
 * draft, which no later read goes on from. */
export function consoleFileHeld({
  acquired,
  consoleSource: source,
  editor,
  setAside,
}: ConsoleInviterScreenState): HeldConsoleFile | undefined {
  if (source === undefined || acquired === undefined || editor === undefined)
    return setAside;
  return editor.sealed === true ? undefined : { source, acquired, editor };
}

/** Whether the draft over `held` is other than the one its columns give. */
export function consoleTermsEdited({
  acquired,
  editor,
}: HeldConsoleFile): boolean {
  const seeded = editorFromCsv(editor.draft.identity, acquired);
  return JSON.stringify(editor.draft) !== JSON.stringify(seeded.draft);
}

/** The state a discarded or voided read leaves the console: no file and no
 * profile of one. */
const NO_CONSOLE_FILE = {
  ...NO_FILE,
  consoleSource: undefined,
  consoleSourceDelimiter: undefined,
} as const;

/** Apply one action to the console's create screen. */
export function consoleInviterScreenReducer(
  state: ConsoleInviterScreenState,
  action: ConsoleInviterScreenAction,
): ConsoleInviterScreenState {
  return withColumnsReadByCurrentDelimiter(applyAction(state, action));
}

// On the file step the server file picker re-profiles the file on screen when
// the delimiter moves, voids the commit itself, and holds its gate closed on a
// delimiter that does not resolve. Past it no picker is mounted, so columns
// that no longer apply are dropped here and the operator is returned to that
// step. A sealed draft is an invitation already minted over its columns, which
// the seal's own guards keep in step.
function withColumnsReadByCurrentDelimiter(
  state: ConsoleInviterScreenState,
): ConsoleInviterScreenState {
  if (state.section === "file" || state.editor?.sealed === true) return state;
  const unread = consoleColumnsStale(state);
  if (unread === undefined) return state;
  return {
    ...state,
    ...NO_CONSOLE_FILE,
    setAside: consoleFileHeld(state),
    section: "file",
    lastSpineStep: "file",
    sanitizedPositions: [],
    unread,
  };
}

/** What both ways of taking a read file set. */
function consoleFileRead(
  action: Extract<
    ConsoleInviterScreenAction,
    { type: "console-file-seeded" | "console-file-reprofiled" }
  >,
) {
  return {
    consoleSource: action.source,
    consoleSourceDelimiter: action.delimiter,
    acquired: action.acquired,
    editor: action.editor,
    setAside: undefined,
    unread: undefined,
    sanitizedPositions: action.sanitizedPositions,
  };
}

function applyAction(
  state: ConsoleInviterScreenState,
  action: ConsoleInviterScreenAction,
): ConsoleInviterScreenState {
  switch (action.type) {
    case "read-discarded":
      return {
        ...inviterScreenReducer(state, action),
        ...NO_CONSOLE_FILE,
        setAside: consoleFileHeld(state),
      };
    case "editor-applied":
    case "editor-replaced":
    case "column-edited":
      return {
        ...inviterScreenReducer(state, action),
        loadedStepsText: stepsTextAfterEdit(state, action.editor),
      };
    case "transport-chosen":
      // A different transport is a different shared folder, so any sweep
      // confirmation is re-asked.
      return {
        ...inviterScreenReducer(state, action),
        runDiagnostics: runDiagnosticsAfterRetarget(state.runDiagnostics),
      };
    case "mint-started":
      return {
        ...inviterScreenReducer(state, action),
        createAlert: unconfirmedWriteAlert(state),
      };
    case "mint-failed":
      return {
        ...inviterScreenReducer(state, action),
        createAlert: unconfirmedWriteAlert(state) ?? action.alert,
      };
    case "invitation-minted":
      return {
        ...inviterScreenReducer(state, action),
        keptFilesNotice: action.keptFilesNotice,
        mintedOverKeptConfiguration:
          action.mintedOverKeptConfiguration === true,
      };
    case "started-over":
      return {
        ...inviterScreenReducer(state, action),
        keptFilesNotice: undefined,
        mintedOverKeptConfiguration: false,
      };
    case "console-file-seeded":
      return {
        ...state,
        ...consoleFileRead(action),
        editorAnnouncement: action.announcement ?? "",
      };
    case "console-file-voided":
      return {
        ...state,
        ...NO_CONSOLE_FILE,
        setAside: consoleFileHeld(state),
        unread: action.failed ? { kind: "explained" } : undefined,
        sanitizedPositions: [],
      };
    case "console-file-reprofiled":
      return {
        ...state,
        ...consoleFileRead(action),
        // The draft stands, so an open configuration's terms stand with it over
        // the re-profiled file and the screen re-derives nothing.
        loadedTermsFile:
          state.loadedTermsFile === consoleFileHeld(state)?.acquired
            ? action.acquired
            : state.loadedTermsFile,
        editorAnnouncement: action.announcement,
      };
    case "terms-check-started":
      return { ...state, createAlert: unconfirmedWriteAlert(state) };
    case "console-sftp-resolved":
      return { ...state, sftpInfo: action.info };
    case "sftp-connection-authored":
      return {
        ...state,
        sftpInfo: { connection: action.connection },
        runDiagnostics: runDiagnosticsAfterRetarget(state.runDiagnostics),
      };
    case "sftp-connection-cleared":
      return { ...state, sftpInfo: { connection: null } };
    case "console-rendezvous-resolved":
      return { ...state, rendezvous: action.config };
    case "connection-tuning-chosen":
      return { ...state, connectionTuning: action.draft };
    case "run-diagnostics-chosen":
      return { ...state, runDiagnostics: action.draft };
    case "receipts-chosen":
      return { ...state, receipts: action.draft };
    case "mounted-configuration-reading":
      if (state.editor?.sealed === true) return state;
      return {
        ...state,
        ...readingAgain(state),
        // Closing the configuration again is announced only as a change.
        editorAnnouncement: "",
      };
    case "mounted-configuration-read": {
      // A sealed draft is an invitation already minted from other terms: the
      // load would fill the cards and the records while leaving those terms
      // untouched, so the read only ends its own pending state.
      if (state.editor?.sealed === true)
        return state.mountedConfiguration.status === "reading"
          ? { ...state, mountedConfiguration: MOUNTED_CONFIGURATION_UNREAD }
          : state;
      const read = mountedConfigurationRead(action.answer);
      const loaded = read.loaded;
      const unconfirmed = unconfirmedWriteAlert(state);
      const receipts = receiptsNamingOpenedIdentity(state.receipts, read.state);
      if (loaded === undefined)
        return {
          ...state,
          receipts,
          ...(unconfirmed === undefined ||
          state.mountedConfiguration.status !== "opened"
            ? { mountedConfiguration: read.state }
            : {}),
          createAlert:
            state.loadedConfiguration === undefined
              ? withoutUnconfirmedWrite(state)
              : unconfirmed === undefined
                ? configurationNotReopenedAlert(read.state)
                : { ...unconfirmed, unconfirmedWrite: { read: read.state } },
        };
      // The file's own channel against the console's transport matrix -- the
      // build this offer is rendered on (`ConsoleInviterScreen`). An unresolved mount
      // reads as no mount, the same conservative reading the chooser itself
      // gives it, so the load never selects a transport this console has not
      // confirmed it can run. A webrtc file runs in place over webrtc; one with
      // relay settings selects none, and the read's own state already
      // withholds its run.
      const inPlace = opensInPlace(read.state);
      const conducted =
        isJobChannel(loaded.channel) || inPlace ? loaded.channel : undefined;
      const offeredTransport =
        conducted !== undefined &&
        transportOffered(
          availableTransports(
            true,
            state.sftpInfo?.connection != null,
            state.rendezvous?.configured === true,
            false,
            loaded.channel,
          ),
          conducted,
        )
          ? conducted
          : undefined;
      return {
        ...state,
        ...namedFromConfiguration(state, loaded.linkageTerms.identity),
        mountedConfiguration: read.state,
        createAlert: alertOnceOpened(state),
        connectionTuning: loaded.connectionTuning,
        exchangeFiles: loaded.exchangeFiles,
        receipts: {
          ...receipts,
          mode: loaded.receipts.mode,
          retentionDisposition: loaded.receipts.retentionDisposition,
          maxAgeEnabled: loaded.receipts.maxAgeEnabled,
          maxAgeDays: loaded.receipts.maxAgeDays,
        },
        delimiterChoice: loaded.csvDelimiter,
        loadedSftpForm: loaded.sftpForm,
        openedSftpEdit: undefined,
        loadedConfiguration: {
          linkageTerms: loaded.linkageTerms,
          ownColumns: loaded.ownColumns,
          matchingKey: loaded.matchingKey,
          ...(offeredTransport !== undefined
            ? { transport: offeredTransport }
            : {}),
          ...(loaded.metadata !== undefined
            ? { metadata: loaded.metadata }
            : {}),
          ...(loaded.standardization !== undefined
            ? { standardization: loaded.standardization }
            : {}),
        },
        loadedTermsFile: undefined,
        loadedTermsBaseline: undefined,
        loadedStepsText: undefined,
        openedOwnSettings: openedOwnSettings(loaded),
      };
    }
    case "opened-configuration-checked":
      return {
        ...state,
        mountedConfiguration: withConfigurationCheck(
          state.mountedConfiguration,
          action.check,
        ),
      };
    case "opened-configuration-rewritten":
      return {
        ...state,
        mountedConfiguration: withRewrittenFile(state.mountedConfiguration),
      };
    case "opened-configuration-reopened":
      return {
        ...state,
        mountedConfiguration: withReopenedFile(
          state.mountedConfiguration,
          action.answer,
        ),
      };
    case "configuration-write-unconfirmed":
      return withUnconfirmedWrite(state, action.write);
    case "opened-settings-saved": {
      if (state.openedOwnSettings === undefined) return state;
      const { connection, sftpEdit } = action;
      const mountedConfiguration =
        connection !== undefined
          ? withSavedConnection(state.mountedConfiguration, connection)
          : sftpEdit !== undefined
            ? withWrittenSftpEdit(state.mountedConfiguration, sftpEdit)
            : state.mountedConfiguration;
      const server =
        connection?.server ??
        (sftpEdit && openedSftpServer(mountedConfiguration));
      return {
        ...state,
        openedOwnSettings: action.settings,
        mountedConfiguration,
        ...(server !== undefined
          ? { loadedSftpForm: sftpFormFromServerBlock(server) }
          : {}),
        // An edit made while the save ran is still to be saved.
        ...(state.openedSftpEdit === action.sftpEdit
          ? { openedSftpEdit: undefined }
          : {}),
      };
    }
    case "opened-sftp-edited":
      return { ...state, openedSftpEdit: action.edited };
    case "opened-terms-saved": {
      const loaded = state.loadedConfiguration;
      if (loaded === undefined || state.loadedTermsBaseline === undefined)
        return state;
      return {
        ...state,
        loadedConfiguration: {
          ...action.terms,
          ...(loaded.transport !== undefined
            ? { transport: loaded.transport }
            : {}),
        },
        // The file states the steps' terms, so none of its terms is left
        // that the steps could not place.
        mountedConfiguration: withTermsNotApplied(
          state.mountedConfiguration,
          [],
          state.mountedConfiguration.status === "opened"
            ? (state.mountedConfiguration.notCovered ?? [])
            : [],
        ),
        loadedTermsBaseline: action.baseline,
        loadedStepsText: action.stepsText,
        openedConfigurationKeys: action.keys,
      };
    }
    case "loaded-terms-applied": {
      // The draft was rebuilt against the file the screen held when the import
      // ran. A commit or a void landing first leaves that file off the step, and
      // a draft built over a file the console no longer holds is not one to
      // seat -- the next file carries the terms instead.
      const loaded = state.loadedConfiguration;
      if (action.file !== state.acquired || loaded === undefined) return state;
      const { transport } = loaded;
      const named =
        state.name.trim() === ""
          ? action.editor
          : editorWithIdentity(action.editor, state.name);
      const seated =
        transport === undefined ? named : editorWithTransport(named, transport);
      return {
        ...state,
        editor: seated,
        mountedConfiguration: withTermsNotApplied(
          state.mountedConfiguration,
          action.notApplied ?? [],
          action.notCovered ?? [],
          action.keysNotSupplied ?? [],
        ),
        loadedTermsFile: action.file,
        loadedTermsBaseline: canonicalPartnerBoundTerms({
          metadata: seated.draft.metadata,
          ...loaded,
        }),
        loadedStepsText: stepsTermsText(seated),
        openedConfigurationKeys: canonicalLinkageKeysAndFields(seated),
        editorAnnouncement:
          "Loaded the configuration's matching terms. Review them before creating.",
      };
    }
    case "opened-credentials-supplied":
      return {
        ...state,
        mountedConfiguration: withSuppliedCredentials(
          state.mountedConfiguration,
          action.supplied,
        ),
      };
    case "loaded-configuration-discarded":
      // A sealed draft is an invitation already minted over the records the
      // load put on the run: dropping them here would compose a run whose
      // commitment about what this party discloses is gone, with nothing left
      // for the library to enforce at prepare time.
      if (state.editor?.sealed === true) return state;
      return {
        ...state,
        ...namedAfterClose(state, action.editor),
        mountedConfiguration: MOUNTED_CONFIGURATION_UNREAD,
        createAlert: withoutUnconfirmedWrite(state),
        loadedConfiguration: undefined,
        // A draft set aside holds the configuration's terms.
        setAside: undefined,
        loadedTermsFile: undefined,
        loadedTermsBaseline: undefined,
        loadedStepsText: undefined,
        openedConfigurationKeys: undefined,
        loadedSftpForm: undefined,
        openedSftpEdit: undefined,
        openedOwnSettings: undefined,
        connectionTuning: CONNECTION_TUNING_DEFAULT,
        exchangeFiles: EXCHANGE_FILES_DEFAULT,
        receipts: {
          ...receiptsWithoutOpenedIdentity(
            state.receipts,
            state.mountedConfiguration,
          ),
          mode: RECEIPTS_DEFAULT.mode,
          retentionDisposition: RECEIPTS_DEFAULT.retentionDisposition,
          maxAgeEnabled: RECEIPTS_DEFAULT.maxAgeEnabled,
          maxAgeDays: RECEIPTS_DEFAULT.maxAgeDays,
        },
        // A committed file was read by the operator's own delimiter, not the
        // configuration's, so closing the configuration keeps it.
        delimiterChoice:
          state.consoleSource === undefined
            ? INITIAL_CSV_DELIMITER_CHOICE
            : state.delimiterChoice,
        editorAnnouncement:
          "Closed the configuration. These terms come from your own file's columns.",
      };
    default:
      return inviterScreenReducer(state, action);
  }
}

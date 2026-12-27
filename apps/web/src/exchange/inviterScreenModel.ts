import {
  editorWithIdentity,
  editorWithTransport,
  sealEditor,
  unsealEditor,
} from "@psi/inviterEditor";

import {
  RUN_DIAGNOSTICS_DEFAULT,
  runDiagnosticsAfterRetarget,
} from "@psi/runDiagnosticsModel";
import { BROWSER_SIGNING_OFF } from "@psi/browserSigning";
import { RECEIPTS_DEFAULT } from "@psi/receiptsModel";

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
} from "@console/mountedConfiguration";

import { COMMON_ID_NEEDS_KEY_MESSAGE } from "@psi/authoring/advancedInviteValidation";
import { commonIdFields } from "@psi/authoring/advancedInvite";

import { availableTransports, transportOffered } from "@psi/transportChooser";
import { isJobChannel } from "@alcove/console-job-api/intentSchemas";

import {
  INITIAL_CSV_DELIMITER_CHOICE,
  resolveCsvDelimiter,
} from "@components/csvDelimiterChoice";
import {
  canonicalLinkageKeysAndFields,
  canonicalPartnerBoundTerms,
  sftpFormFromServerBlock,
  stepsTermsText,
} from "@console/loadedConfig";
import { CONNECTION_TUNING_DEFAULT } from "@console/connectionTuningModel";
import { EXCHANGE_FILES_DEFAULT } from "@console/exchangeFilesModel";
import { matchingKeyField } from "@psi/matchingKeyModel";
import { normalizeLinkageTermsText } from "@psi/linkageTermsText";
import { openedOwnSettings } from "@console/configurationHandBack";
import { ownColumnsField } from "@psi/ownColumnsModel";

import { EMPTY_SAVE_FIELDS } from "./saveExchangeModel";
import { MANAGE_OFFER_IDLE } from "./manageOfferModel";
import { restorableSection } from "./stepRestore";

import type { ManageOfferAction, ManageOfferState } from "./manageOfferModel";
import type { AcceptKitExchange } from "./acceptKit";
import type { SaveExchangeFields } from "./saveExchangeModel";
import type { SavedExchange } from "./SaveExchangeSection";
import type { Section } from "./stepRestore";

import type { AcquiredCsv, InviterEditor } from "@psi/inviterEditor";
import type {
  JobRendezvousConfig,
  ProfiledJobInput,
} from "@psi/jobClient/workInputClient";
import type { AdvancedInviteDraft } from "@psi/authoring/advancedInvite";
import type { BrowserSigningChoice } from "@psi/browserSigning";
import type { InviterRunBasis } from "@psi/invitation";
import type { ReceiptsDraft } from "@psi/receiptsModel";
import type { RunDiagnosticsDraft } from "@psi/runDiagnosticsModel";
import type { SftpConnectionInfo } from "@psi/jobClient/serverJobExchangeDriver";

import type {
  ConfigurationWrite,
  MountedConfigurationState,
} from "@console/mountedConfiguration";
import type { ConfigurationCheck } from "@psi/jobClient/configurationCheckClient";
import type { ConnectionTuningDraft } from "@console/connectionTuningModel";
import type { CsvDelimiterChoice } from "@components/csvDelimiterChoice";
import type { ExchangeFilesDraft } from "@console/exchangeFilesModel";

import type {
  ConfigurationTerms,
  OwnSettings,
} from "@console/configurationHandBack";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { MountedConfigurationAnswer } from "@psi/jobClient/mountedConfigClient";
import type { OwnColumnsChoice } from "@psi/ownColumnsModel";
import type { SftpConnectionFormValues } from "@console/sftpConnectionForm";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";
import type { Transport } from "@psi/transportChooser";

import type { AlertContent } from "@components/csvIntake";
import type { SavedSftpConnection } from "@alcove/console-job-api/disclosedConfiguration";
import type { SftpConnectionProjection } from "@alcove/console-job-api/sftpConnection";

/**
 * The inviter console's whole state and the transitions that move it: the step the
 * work column shows, the read file and the draft terms derived from it, the minted
 * invitation and the accept kit fixed beside it, the console's connection and
 * rendezvous, and the per-run authoring drafts. No rendering and no I/O -- the
 * parse, the mint, the save, and the console fetches run in the screen and report
 * their outcomes here as actions -- so the consent-and-mint path is one value that
 * can be read and tested without a browser.
 *
 * Fields that must agree move in one action rather than as separate writes: a name
 * edit carries the draft's identity with it, a mint seals the terms beside the
 * invitation it minted, and a discarded read drops the file, the draft, and the
 * sample marker together. No transition can leave the ledger describing a file, a
 * party, or an invitation the screen no longer holds.
 */

/** The three required steps the top bar walks, in the order it walks them. The
 * Customize tabs and the share and save surfaces are sections outside this spine. */
export type InviterSpineStep = "file" | "columns" | "review";

/** The spine order the top bar renders and the step-state derivation walks. */
export const INVITER_SPINE_ORDER: ReadonlyArray<InviterSpineStep> = [
  "file",
  "columns",
  "review",
];

/** Whether a section is one of the required spine steps, so the step it returns
 * to after a Customize tab is the step it came from. */
export function isInviterSpineStep(
  section: Section,
): section is InviterSpineStep {
  return (INVITER_SPINE_ORDER as ReadonlyArray<Section>).includes(section);
}

/**
 * The alert beside the start: of a refused mint, or of a write of the opened
 * configuration whose answer did not say whether it was made.
 * `reopensConfiguration` where opening the mounted configuration again is the
 * way on, which the alert then offers.
 *
 * `unconfirmedWrite` marks the second kind. While it stands, nothing is
 * started, saved, made or applied from these steps, the steps stay as they
 * are, and no other alert replaces it. It ends once a read begun after the
 * write opens the file, and with the configuration closed. `read` is where
 * opening the file again stands, unread until the operator asks for it;
 * `beforeWrite` marks a read begun before the answer was lost, which can hold
 * the file as it was.
 */
export interface CreateAlert extends AlertContent {
  reopensConfiguration?: true;
  unconfirmedWrite?: { read: MountedConfigurationState; beforeWrite?: true };
}

/** The alert of a write that is not confirmed, where one stands. */
type UnconfirmedWriteAlert = CreateAlert &
  Required<Pick<CreateAlert, "unconfirmedWrite">>;

/** The alert of `state`'s unconfirmed write, undefined where none stands. */
export function unconfirmedWriteAlert({
  createAlert,
}: Pick<InviterScreenState, "createAlert">): UnconfirmedWriteAlert | undefined {
  return createAlert?.unconfirmedWrite === undefined
    ? undefined
    : { ...createAlert, unconfirmedWrite: createAlert.unconfirmedWrite };
}

/** The alert `state` keeps once its unconfirmed write no longer counts. */
function withoutUnconfirmedWrite(
  state: InviterScreenState,
): CreateAlert | undefined {
  return unconfirmedWriteAlert(state) === undefined
    ? state.createAlert
    : undefined;
}

/** What a read of the mounted configuration changes as it starts. While a
 * write is not confirmed, the configuration stays open under the read. */
function readingAgain(
  state: InviterScreenState,
): Pick<InviterScreenState, "mountedConfiguration" | "createAlert"> {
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
function alertOnceOpened(state: InviterScreenState): CreateAlert | undefined {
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
  state: InviterScreenState,
  write: ConfigurationWrite,
): InviterScreenState {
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

/** The inviter console's whole state. */
export interface InviterScreenState {
  /** The inviter's own party name, held as the draft's identity: typed on step
   * 1, or filled in there from an opened configuration while the field is
   * empty. */
  name: string;
  /** The {@link name} an opened configuration filled in. While the field still
   * holds it, opening again takes the file's name anew and closing empties the
   * field. */
  nameFromConfiguration: string | undefined;
  /** The section the work column renders. */
  section: Section;
  /** The spine step a Customize tab was opened from, which stays navigable while
   * no spine step is current. */
  lastSpineStep: InviterSpineStep;
  /** The read file the terms derive from, and the file card's subject. */
  acquired: AcquiredCsv | undefined;
  /** The console profile behind the acquired shape: the console reads the file, so
   * the browser holds only the profile (name, size, mtime, columns, samples, date
   * format). It backs the mint (columns), the run (the mounted-file reference), the
   * coverage sweep, and the preview samples. Undefined on the hosted build, which
   * reads the file in the browser instead. */
  consoleSource: ProfiledJobInput | undefined;
  /** The field delimiter {@link consoleSource} was profiled by, held beside it
   * so its columns can be checked against the current {@link delimiterChoice}. */
  consoleSourceDelimiter: string | undefined;
  /** The retained browser File the mint re-parses at its fail-closed parse boundary. */
  sourceFile: File | undefined;
  /** The draft terms seeded from the file and edited by every step-2 and step-3
   * control; sealed once an invitation is minted from them. */
  editor: InviterEditor | undefined;
  /** The file step's refusal. */
  intakeAlert: AlertContent | undefined;
  /** The boundary's column-name sanitation, held apart from intakeAlert: it is an
   * advisory about the file just read, not a refusal, and both can apply at once. */
  sanitizedNotice: AlertContent | undefined;
  /** Whether a parse is in flight. */
  reading: boolean;
  /** The matching-and-sharing step's live region. */
  announcement: string;
  /** The minted invitation the partner accepts, and the value the live run
   * dials on; for a console run of the opened configuration, the checked
   * settings it runs, with no invitation. */
  invitation: InviterRunBasis | undefined;
  /** The current invitation as the mint fixed it for the partner's accept kit: the
   * token's own locator and the run's retain-mode choice, so the sheet cannot
   * describe a regime the authoring controls moved to after the mint. Set only
   * where an invitation is minted for a partner who accepts from the command line
   * (a console sftp/filedrop run); undefined for a WebRTC exchange and for the
   * hosted build, whose CLI transports route to the save surface and mint nothing
   * here. */
  acceptKitExchange: AcceptKitExchange | undefined;
  /** The line saying the console's `alcove invite` created the current
   * invitation from an `alcove.yaml` already in the working folder; undefined
   * for every other invitation. */
  keptFilesNotice: string | undefined;
  /** Whether the console's `alcove invite` created the current invitation
   * over an `alcove.yaml` already in the working folder, whose terms and
   * transport the share step then states from the token. */
  mintedOverKeptConfiguration: boolean;
  /** Whether a mint is in flight. */
  minting: boolean;
  /** What a refused mint was about. */
  createAlert: CreateAlert | undefined;
  /** The keys tab's expert authoring switch. */
  expertMode: boolean;
  /** The console's live region for edits that report what they changed. */
  editorAnnouncement: string;
  /** The save surface's authored rendezvous fields. */
  saveFields: SaveExchangeFields;
  /** The minted code and file name the save surface reports back, dropped
   * whenever the file or its profile changes: an exchange file saved for the
   * prior read no longer describes the terms. */
  savedExchange: SavedExchange | undefined;
  /** Whether a save-and-mint is in flight. */
  saving: boolean;
  /** What a refused save was about. */
  saveAlert: AlertContent | undefined;
  /** The console's effective SFTP connection, fetched once on a console build and
   * updated when the operator authors or clears one. Undefined before it resolves;
   * its `connection` is null when none is authored, else the credential-free
   * locator, which gates the SFTP transport and is authored into an sftp
   * invitation's endpoint. */
  sftpInfo: SftpConnectionInfo | undefined;
  /** The hosted operator's deliberate choice to run SFTP through their own
   * command-line tool (save-a-file) instead of in this tab. Reset on a new
   * file. */
  sftpSaveFilePreferred: boolean;
  /** The console's rendezvous mount, fetched once on a console build. Undefined before
   * it resolves; `configured` gates the filedrop transport (offered iff a directory is
   * mounted), `locator` is the advisory locator minted into a filedrop invitation, and
   * `folderName` is the shared folder's own name, present only where the console has
   * one to show as the folder's name. */
  rendezvous: JobRendezvousConfig | undefined;
  /** The operator's file-handling choices for a console server-job run (retain mode
   * and the toggles that travel with it). Held here, beside the transport, because
   * the review step authors them and the run hook consumes them. */
  exchangeFiles: ExchangeFilesDraft;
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
  /** Whether a browser run signs a receipt, and with which identity. */
  browserSigning: BrowserSigningChoice;
  /** The Allowed relays field in the review step's browser transport card, as
   * typed, one entry per line. It starts empty: nothing pre-fills it. Creating
   * the invitation commits its parse, which the minted invitation holds as
   * `allowedRelays` for the run and a save as a recurring exchange. */
  inviterAllowedRelays: string;
  /** Whether the Allowed relays field was edited, Remove included, which
   * keeps it offered so its line's action can take focus after Remove empties
   * it. */
  allowedRelaysEdited: boolean;
  /** How this party's own file is read and its own result file written. Held
   * here rather than beside the file step's controls because a loaded
   * configuration states it: a read that the seal refuses must leave it where
   * the sealed terms had it, which only the guard this reducer applies can
   * decide. */
  delimiterChoice: CsvDelimiterChoice;
  /** Whether the live spine holds the synthetic sample rather than a real file. */
  demoActive: boolean;
  /** The offer's progress and, for a failed deposit, what it was about when a
   * column name explains it. */
  manageOffer: ManageOfferState;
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
   * ({@link afterOperatorEdit}). */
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

/** The console before a visitor has done anything: step 1, no file, no draft, and
 * every per-run draft at its default. */
export const INVITER_SCREEN_INITIAL: InviterScreenState = {
  name: "",
  nameFromConfiguration: undefined,
  section: "file",
  lastSpineStep: "file",
  acquired: undefined,
  consoleSource: undefined,
  consoleSourceDelimiter: undefined,
  sourceFile: undefined,
  editor: undefined,
  intakeAlert: undefined,
  sanitizedNotice: undefined,
  reading: false,
  announcement: "",
  invitation: undefined,
  acceptKitExchange: undefined,
  keptFilesNotice: undefined,
  mintedOverKeptConfiguration: false,
  minting: false,
  createAlert: undefined,
  expertMode: false,
  editorAnnouncement: "",
  saveFields: EMPTY_SAVE_FIELDS,
  savedExchange: undefined,
  saving: false,
  saveAlert: undefined,
  sftpInfo: undefined,
  sftpSaveFilePreferred: false,
  rendezvous: undefined,
  exchangeFiles: EXCHANGE_FILES_DEFAULT,
  connectionTuning: CONNECTION_TUNING_DEFAULT,
  runDiagnostics: RUN_DIAGNOSTICS_DEFAULT,
  receipts: RECEIPTS_DEFAULT,
  browserSigning: BROWSER_SIGNING_OFF,
  inviterAllowedRelays: "",
  allowedRelaysEdited: false,
  delimiterChoice: INITIAL_CSV_DELIMITER_CHOICE,
  demoActive: false,
  manageOffer: MANAGE_OFFER_IDLE,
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

/** Everything that moves the inviter console. */
export type InviterScreenAction =
  /** The work column shows a section; a spine step also becomes the step a
   * Customize tab returns to. The browser's own history push is the screen's. */
  | { type: "section-shown"; section: Section }
  /** The operator typed a party name, which is also the draft's identity: the two
   * move together so the ledger cannot name a party the terms do not declare. */
  | { type: "name-changed"; name: string }
  /** A read began, over a dropped file or the sample seed (which names the party
   * it seeds, so step 1 lands complete). */
  | { type: "read-started"; seedName?: string }
  /** A read failed or was refused: the prior read goes with it, since the file
   * card, the recommended-terms callout, and the Continue gate all vouch for it. */
  | { type: "read-discarded"; alert: AlertContent; notice?: AlertContent }
  /** A read settled into a file and the draft terms seeded from it. */
  | {
      type: "file-acquired";
      acquired: AcquiredCsv;
      file: File;
      editor: InviterEditor;
      notice?: AlertContent;
      alert?: AlertContent;
      /** What the live region says of the file ({@link readFileAnnouncement});
       * absent, it is cleared. */
      announcement?: string;
    }
  /** The parse settled (or was refused); the file step's spinner stops. */
  | { type: "read-finished" }
  /** The console committed a mounted file, reseeding the draft from its profile,
   * which was read by `delimiter`. */
  | {
      type: "console-file-seeded";
      source: ProfiledJobInput;
      delimiter: string | undefined;
      acquired: AcquiredCsv;
      editor: InviterEditor;
      notice?: AlertContent;
      alert?: AlertContent;
      /** As for `file-acquired`. */
      announcement?: string;
    }
  /** The delimiter moved under the file the console holds: the commit and the
   * draft seeded from it go, since those columns were read by the previous
   * choice and the run would read the file by the new one. */
  | { type: "console-file-voided" }
  /** The console re-profiled the file it already holds, whose columns are
   * unchanged: the authored draft stands and only the profile-derived facts move. */
  | {
      type: "console-file-reprofiled";
      source: ProfiledJobInput;
      delimiter: string | undefined;
      acquired: AcquiredCsv;
      editor: InviterEditor;
      notice?: AlertContent;
      announcement: string;
    }
  /** The sample was cleared back to a fresh exchange. */
  | { type: "sample-cleared" }
  /** A step-2 or step-3 edit that announces nothing of its own. */
  | { type: "editor-applied"; editor: InviterEditor }
  /** An edit that reports what it changed (a reset, an import, a reordering). */
  | { type: "editor-replaced"; editor: InviterEditor; announcement: string }
  /** A control announced something without changing the draft. */
  | { type: "editor-announced"; announcement: string }
  /** A column's type or disclosure changed, with the demotion it forced and
   * what it did to the key list (`columnEditKeysAnnouncement` in
   * `@psi/inviterEditor`); or the matching method changed, with the columns
   * it stopped sending and the problems it raised
   * (`methodChangeAnnouncement` in `@psi/inviterModel`). */
  | {
      type: "column-edited";
      editor: InviterEditor;
      announcement: string;
      editorAnnouncement: string;
    }
  /** A transport was chosen: a different transport is a different shared
   * folder, so any sweep confirmation is re-asked. */
  | { type: "transport-chosen"; editor: InviterEditor }
  /** The mint began; the refusal a prior attempt left goes with it. */
  | { type: "mint-started" }
  /** The terms are being checked for a save alone, which drops what an earlier
   * check or start reported. */
  | { type: "terms-check-started" }
  /** An invitation was minted: the terms the mint BOUND TO seal beside it --
   * never whatever the draft moved to while the mint was in flight, which the
   * token does not declare -- and the accept kit holds what the mint fixed for a
   * partner accepting from the command line. */
  | {
      type: "invitation-minted";
      editor: InviterEditor;
      invitation: InviterRunBasis;
      acceptKitExchange?: AcceptKitExchange;
      keptFilesNotice?: string;
      mintedOverKeptConfiguration?: boolean;
    }
  /** The mint was refused, and settled either way. */
  | { type: "mint-failed"; alert: CreateAlert }
  | { type: "mint-finished" }
  /** The terms were sealed and routed to the save surface, which mints the code
   * and the config file together rather than minting here. Carries the editor
   * the seal bound to, the same way invitation-minted does, so this case never
   * has to read state.editor to know what it sealed. */
  | { type: "save-routed"; editor: InviterEditor }
  /** The operator left a finalized exchange for a fresh one: the seal lifts with
   * every input intact and the minted artifacts are discarded. */
  | { type: "started-over" }
  /** The save surface's rendezvous fields were edited. */
  | { type: "save-fields-changed"; fields: SaveExchangeFields }
  /** The save-and-mint began, landed with the code and file it wrote, was
   * refused, and settled either way. */
  | { type: "save-started" }
  | { type: "exchange-file-saved"; saved: SavedExchange }
  | { type: "save-failed"; alert: AlertContent }
  | { type: "save-finished" }
  /** The console reported the SFTP connection it holds. */
  | { type: "console-sftp-resolved"; info: SftpConnectionInfo }
  /** The operator authored an SFTP connection in-console: the run mode flips to
   * server-job, and the fresh server is a different shared folder. */
  | { type: "sftp-connection-authored"; connection: SftpConnectionProjection }
  /** The authored connection was cleared, returning the card to its empty state. */
  | { type: "sftp-connection-cleared" }
  /** The operator chose between authoring a connection here and saving a file for
   * their own command-line tool. */
  | { type: "sftp-save-file-preferred"; preferred: boolean }
  /** The console reported its rendezvous mount. */
  | { type: "console-rendezvous-resolved"; config: JobRendezvousConfig }
  /** A per-run authoring draft was edited. */
  | { type: "exchange-files-chosen"; draft: ExchangeFilesDraft }
  | { type: "connection-tuning-chosen"; draft: ConnectionTuningDraft }
  | { type: "run-diagnostics-chosen"; draft: RunDiagnosticsDraft }
  | { type: "receipts-chosen"; draft: ReceiptsDraft }
  /** The browser run's signed-receipt setting changed; a chosen identity
   * sets the party name to the one its certificate states. */
  | { type: "browser-signing-chosen"; choice: BrowserSigningChoice }
  /** The review step's Allowed relays field was typed in. */
  | { type: "allowed-relays-changed"; value: string }
  /** The field delimiter this party's file is read by was chosen. The screen
   * re-reads the file by it; nothing else here depends on the read. */
  | { type: "delimiter-chosen"; choice: CsvDelimiterChoice }
  /** The keys tab's expert authoring switch moved. */
  | { type: "expert-mode-chosen"; expertMode: boolean }
  /** The managed-exchange deposit began, landed, or failed. */
  | ManageOfferAction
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
   * {@link InviterScreenState.loadedTermsBaseline},
   * {@link InviterScreenState.openedConfigurationKeys} and
   * {@link InviterScreenState.loadedStepsText} hold. */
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
): Extract<InviterScreenAction, { type: "opened-terms-saved" }> | undefined {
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
  InviterScreenState,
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
 * {@link InviterScreenState.openedConfigurationKeys}, whatever edits led
 * there, authored keys or the guided list a Reset to defaults seeds alike.
 *
 * While the configuration is read again, or after a read that failed, the
 * last configuration's keys still count.
 */
export function keysFromOpenedConfiguration(
  state: Pick<InviterScreenState, "editor" | "openedConfigurationKeys">,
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
  state: InviterScreenState,
  identity: string | undefined,
): Pick<InviterScreenState, "name" | "nameFromConfiguration" | "editor"> {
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
  state: InviterScreenState,
  inferred: InviterEditor | undefined,
): Pick<InviterScreenState, "name" | "nameFromConfiguration" | "editor"> {
  const name = state.name === state.nameFromConfiguration ? "" : state.name;
  const editor = inferred ?? state.editor;
  return {
    name,
    nameFromConfiguration: undefined,
    editor: editor === undefined ? undefined : editorWithIdentity(editor, name),
  };
}

/** The state a discarded or cleared read leaves: no file, no profile, no draft,
 * and no sample marker, so nothing downstream vouches for a file that is gone. */
const NO_FILE = {
  acquired: undefined,
  consoleSource: undefined,
  consoleSourceDelimiter: undefined,
  sourceFile: undefined,
  editor: undefined,
  demoActive: false,
} as const;

/** The section a browser Back or Forward naming `requested` settles on, read
 * from the backing state `state` holds ({@link restorableSection}).
 * `isCliTransport` is the screen's effective transport, which it derives from
 * more than this state. */
export function sectionToRestore(
  state: InviterScreenState,
  requested: Section,
  isCliTransport: boolean,
): Section {
  return restorableSection(requested, {
    hasFile: state.acquired !== undefined && state.editor !== undefined,
    hasInvitation: state.invitation !== undefined,
    isCliTransport,
  });
}

/**
 * The draft an operator's edit leaves. Where the open could not place all of
 * the file's terms on the steps, setting an edit back gives what the steps
 * held and not what the file states, so the first edit counts from then on.
 */
function afterOperatorEdit(
  { mountedConfiguration, loadedStepsText }: InviterScreenState,
  editor: InviterEditor,
): Pick<InviterScreenState, "editor" | "loadedStepsText"> {
  const counts =
    termsPlacedInPart(mountedConfiguration) &&
    stepsTermsText(editor) !== loadedStepsText;
  return { editor, loadedStepsText: counts ? undefined : loadedStepsText };
}

/** Apply one action to the inviter console's state. */
export function inviterScreenReducer(
  state: InviterScreenState,
  action: InviterScreenAction,
): InviterScreenState {
  return withColumnsReadByCurrentDelimiter(applyAction(state, action));
}

/** Why a committed console file's columns no longer apply, or undefined while
 * they do: they apply only while the current delimiter choice resolves and
 * equals the delimiter the file was read by. */
function consoleColumnsStaleAlert(
  state: InviterScreenState,
): AlertContent | undefined {
  if (state.consoleSource === undefined) return undefined;
  const resolution = resolveCsvDelimiter(state.delimiterChoice);
  if (!resolution.ok)
    return {
      title: "Set a valid field delimiter",
      message:
        "The field delimiter setting is not valid, so your file's columns cannot be read by it. Fix the delimiter, then choose the file again.",
    };
  if (resolution.delimiter === state.consoleSourceDelimiter) return undefined;
  return {
    title: "Choose your file again",
    message:
      "The field delimiter changed after your file's columns were read, so those columns no longer apply. Choose the file again to read it by the new delimiter.",
  };
}

// On the file step the server file picker re-profiles the file on screen when
// the delimiter moves, voids the commit itself, and holds its gate closed on a
// delimiter that does not resolve. Past it no picker is mounted, so columns
// that no longer apply are dropped here and the operator is returned to that
// step. A sealed draft is an invitation already minted over its columns, which
// the seal's own guards keep in step.
function withColumnsReadByCurrentDelimiter(
  state: InviterScreenState,
): InviterScreenState {
  if (state.section === "file" || state.editor?.sealed === true) return state;
  const alert = consoleColumnsStaleAlert(state);
  if (alert === undefined) return state;
  return {
    ...state,
    ...NO_FILE,
    section: "file",
    lastSpineStep: "file",
    sanitizedNotice: undefined,
    savedExchange: undefined,
    intakeAlert: alert,
  };
}

function applyAction(
  state: InviterScreenState,
  action: InviterScreenAction,
): InviterScreenState {
  switch (action.type) {
    case "section-shown":
      return {
        ...state,
        section: action.section,
        ...(isInviterSpineStep(action.section)
          ? { lastSpineStep: action.section }
          : {}),
      };
    case "name-changed":
      return {
        ...state,
        name: action.name,
        editor:
          state.editor === undefined
            ? undefined
            : editorWithIdentity(state.editor, action.name),
      };
    case "read-started":
      return {
        ...state,
        // A real drop clears the sample marker; the sample seed sets it. Editing
        // the sample's terms never re-reads, so the marker survives edits.
        demoActive: action.seedName !== undefined,
        ...(action.seedName !== undefined ? { name: action.seedName } : {}),
        reading: true,
        intakeAlert: undefined,
        sanitizedNotice: undefined,
        // So the next file's announcement is spoken where it is the same.
        editorAnnouncement: "",
      };
    case "read-discarded":
      return {
        ...state,
        ...NO_FILE,
        sanitizedNotice: action.notice,
        intakeAlert: action.alert,
      };
    case "file-acquired":
      return {
        ...state,
        sanitizedNotice: action.notice,
        acquired: action.acquired,
        sourceFile: action.file,
        editor: action.editor,
        savedExchange: undefined,
        intakeAlert: action.alert,
        editorAnnouncement: action.announcement ?? "",
      };
    case "read-finished":
      return { ...state, reading: false };
    case "console-file-seeded":
      return {
        ...state,
        sanitizedNotice: action.notice,
        consoleSource: action.source,
        consoleSourceDelimiter: action.delimiter,
        acquired: action.acquired,
        editor: action.editor,
        savedExchange: undefined,
        intakeAlert: action.alert,
        editorAnnouncement: action.announcement ?? "",
      };
    case "console-file-voided":
      return {
        ...state,
        ...NO_FILE,
        intakeAlert: undefined,
        sanitizedNotice: undefined,
      };
    case "console-file-reprofiled":
      return {
        ...state,
        sanitizedNotice: action.notice,
        consoleSource: action.source,
        consoleSourceDelimiter: action.delimiter,
        acquired: action.acquired,
        editor: action.editor,
        // The draft stands, so an open configuration's terms stand with it over
        // the re-profiled file and the screen re-derives nothing.
        loadedTermsFile:
          state.loadedTermsFile === state.acquired
            ? action.acquired
            : state.loadedTermsFile,
        savedExchange: undefined,
        editorAnnouncement: action.announcement,
      };
    case "sample-cleared":
      return {
        ...state,
        ...NO_FILE,
        name: "",
        intakeAlert: undefined,
        sanitizedNotice: undefined,
        reading: false,
        savedExchange: undefined,
        invitation: undefined,
        acceptKitExchange: undefined,
        keptFilesNotice: undefined,
        mintedOverKeptConfiguration: false,
        manageOffer: MANAGE_OFFER_IDLE,
      };
    case "editor-applied":
      // Non-announcing edits clear the live region, so a stale notice never
      // lingers and a repeated identical notice re-announces.
      return {
        ...state,
        ...afterOperatorEdit(state, action.editor),
        editorAnnouncement: "",
      };
    case "editor-replaced":
      return {
        ...state,
        ...afterOperatorEdit(state, action.editor),
        editorAnnouncement: action.announcement,
      };
    case "editor-announced":
      return { ...state, editorAnnouncement: action.announcement };
    case "column-edited":
      return {
        ...state,
        ...afterOperatorEdit(state, action.editor),
        announcement: action.announcement,
        editorAnnouncement: action.editorAnnouncement,
      };
    case "transport-chosen":
      return {
        ...state,
        editor: action.editor,
        editorAnnouncement: "",
        runDiagnostics: runDiagnosticsAfterRetarget(state.runDiagnostics),
      };
    case "mint-started":
      return {
        ...state,
        minting: true,
        createAlert: unconfirmedWriteAlert(state),
      };
    case "terms-check-started":
      return { ...state, createAlert: unconfirmedWriteAlert(state) };
    case "save-routed":
      return {
        ...state,
        editor: sealEditor(action.editor),
        savedExchange: undefined,
        saveAlert: undefined,
      };
    case "invitation-minted":
      return {
        ...state,
        editor: sealEditor(action.editor),
        invitation: action.invitation,
        acceptKitExchange: action.acceptKitExchange,
        keptFilesNotice: action.keptFilesNotice,
        mintedOverKeptConfiguration:
          action.mintedOverKeptConfiguration === true,
        manageOffer: MANAGE_OFFER_IDLE,
      };
    case "mint-failed":
      return {
        ...state,
        createAlert: unconfirmedWriteAlert(state) ?? action.alert,
      };
    case "mint-finished":
      return { ...state, minting: false };
    case "started-over":
      return {
        ...state,
        editor:
          state.editor === undefined ? undefined : unsealEditor(state.editor),
        invitation: undefined,
        acceptKitExchange: undefined,
        keptFilesNotice: undefined,
        mintedOverKeptConfiguration: false,
        savedExchange: undefined,
        manageOffer: MANAGE_OFFER_IDLE,
      };
    case "save-fields-changed":
      return { ...state, saveFields: action.fields };
    case "save-started":
      return { ...state, saving: true, saveAlert: undefined };
    case "exchange-file-saved":
      return { ...state, savedExchange: action.saved };
    case "save-failed":
      return { ...state, saveAlert: action.alert };
    case "save-finished":
      return { ...state, saving: false };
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
    case "sftp-save-file-preferred":
      return { ...state, sftpSaveFilePreferred: action.preferred };
    case "console-rendezvous-resolved":
      return { ...state, rendezvous: action.config };
    case "exchange-files-chosen":
      return { ...state, exchangeFiles: action.draft };
    case "connection-tuning-chosen":
      return { ...state, connectionTuning: action.draft };
    case "run-diagnostics-chosen":
      return { ...state, runDiagnostics: action.draft };
    case "receipts-chosen":
      return { ...state, receipts: action.draft };
    case "browser-signing-chosen": {
      const signs = { ...state, browserSigning: action.choice };
      return action.choice.kind === "on" && action.choice.identity !== undefined
        ? applyAction(signs, {
            type: "name-changed",
            name: action.choice.identity.name,
          })
        : signs;
    }
    case "allowed-relays-changed":
      return {
        ...state,
        inviterAllowedRelays: action.value,
        allowedRelaysEdited: true,
      };
    case "delimiter-chosen":
      return { ...state, delimiterChoice: action.choice };
    case "expert-mode-chosen":
      return { ...state, expertMode: action.expertMode };
    case "manage-offer-started":
      return {
        ...state,
        manageOffer: {
          status: "depositing",
          ...(action.turnToken !== undefined && {
            turnToken: action.turnToken,
          }),
        },
      };
    case "manage-offer-deposited":
      return {
        ...state,
        manageOffer: {
          status: "deposited",
          ...(action.turnToken !== undefined && {
            turnToken: action.turnToken,
          }),
          ...(action.authorizedKeysLine !== undefined && {
            authorizedKeysLine: action.authorizedKeysLine,
          }),
        },
      };
    case "manage-offer-failed":
      return {
        ...state,
        manageOffer: {
          status: "error",
          ...(action.refusal !== undefined ? { refusal: action.refusal } : {}),
        },
      };
    case "mounted-configuration-reading":
      if (state.editor?.sealed === true) return state;
      return {
        ...state,
        ...readingAgain(state),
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
      // for core to enforce at prepare time.
      if (state.editor?.sealed === true) return state;
      return {
        ...state,
        ...namedAfterClose(state, action.editor),
        mountedConfiguration: MOUNTED_CONFIGURATION_UNREAD,
        createAlert: withoutUnconfirmedWrite(state),
        loadedConfiguration: undefined,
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
  }
}

/** Whether a read file can go past step 1: its columns build a matching key, or
 * hold a common ID, which only a key the inviter writes can use. */
export function draftCanBeMatched(draft: AdvancedInviteDraft): boolean {
  return draft.keys.length > 0 || commonIdFields(draft).length > 0;
}

/** What the live region says once a file is read into `draft`: `reseeded`, the
 * customizations the read reset, then that a Common ID needs a key, which the
 * Problems block above the heading shows without speaking. */
export function readFileAnnouncement(
  draft: AdvancedInviteDraft,
  reseeded?: string,
): string {
  const needsKey = draft.keys.length === 0 && draftCanBeMatched(draft);
  return [reseeded, needsKey ? COMMON_ID_NEEDS_KEY_MESSAGE : undefined]
    .filter((said) => said !== undefined)
    .join(" ");
}

/** A function, not a constant, because the focus effect that shows a refusal
 * keys on the alert's identity. */
export function unmatchableFileAlert(): AlertContent {
  return {
    title: "This file cannot be matched",
    message:
      "None of the matching keys can be built from this file's columns. Matching needs columns like name, date of birth, Social Security number, ZIP code, phone, or email.",
  };
}

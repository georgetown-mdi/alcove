/**
 * The pure derivation behind the managed exchange detail view (the per-partnership
 * home at `/saved/$id`): the read-only configuration a compliance user inspects
 * (the agreed terms, the channel and partner endpoint), this party's side label,
 * the agreed schedule's due-ness where one exists, the most-recent-run history
 * entry, and the accurate framing of the self-attested record view. No React, no
 * IndexedDB -- the derivations and copy are unit-testable in Node, and the
 * components stay thin over this model.
 *
 * The agreed terms (the persisted exchange-file document) are READ-ONLY here: a
 * change to them is a re-invite, not an in-place edit (see
 * docs/spec/MANAGED_EXCHANGE_RECORD.md, the `exchangeFile` row). Only the local
 * fields -- the label, the schedule, and the max-token-age policy -- edit in place,
 * through {@link ../psi/managed/managedExchangeStore.ts}'s local-fields path. This model
 * renders the terms; it never offers an edit control over them.
 */

import {
  displayText,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import { OWN_DUPLICATE_MATCHES } from "@alcove/consent/termsSettingLabels";
import { UNNAMED_PARTY_LABEL } from "@alcove/consent/partyIdentityDisplay";
import { disclosedColumnNames } from "@alcove/linkage-terms/metadata";
import { formatCount } from "@alcove/failure-causes/formatCount";
import { summarizeInvitation } from "@alcove/consent/invitationSummary";
import { turnServerEntries } from "@alcove/connection-settings/connection";

import {
  BLANK_COLUMN_UNNAMED_CLAUSE,
  MISSING_INPUT_CLAUSE,
  SINGLE_COLUMN_INPUT_CLAUSE,
  SINGLE_COLUMN_INPUT_STEP,
  recordedRelayStep,
} from "@psi/managed/managedFailureNotice";
import {
  MAX_RELAY_URL_LENGTH,
  RELAY_URL_FIELD_LABELS,
  WEBSOCKET_RELAY_URL_LABEL,
} from "@psi/transport/ownRelaySetting";
import {
  OVERSIZED_INPUT_CLAUSE,
  TERMS_MAY_BE_DISCLOSED,
  tooLargeFailureClause,
} from "@psi/managed/managedFailureCopy";
import { OWN_FOLDER_LABEL, PARTNER_FOLDER_LABEL } from "@psi/sftpServerFields";
import { builtInCleaningMatch, isBuiltInCleaning } from "@psi/builtInCleaning";
import { countedNoun, dateTimeLabel } from "@psi/formatting";
import { DUPLICATE_MATCHES_LABEL } from "@psi/deduplicateChoice";
import { blankColumnsClause } from "@psi/blankColumns";
import { defaultRelayRefusalReason } from "@psi/transport/defaultRelayRefusal";
import { fieldLabels } from "@psi/authoring/linkageFieldLabel";
import { matchedOnKeyText } from "@psi/keyFieldsLine";
import { recentRunsOf } from "@psi/managed/managedRecordLastRun";
import { recordedHealNote } from "@psi/managed/managedHealNote";
import { turnKeyFailureText } from "@psi/transport/providerTurn";

import {
  SCHEDULE_INPUT_RESELECTION_NOTE,
  partnerScheduleText,
  repeatedMissCoordination,
  scheduleAttendanceNote,
  scheduleCadenceLine,
  scheduleDueLine,
  scheduleDueness,
  unchangedInputNote,
} from "./scheduleSurfacingModel";
import {
  SECRET_EXPIRES_BEFORE_NEXT_RUN_TITLE,
  SECRET_EXPIRES_BETWEEN_RUNS_TITLE,
  cadenceAgainstTokenBound,
  nextWindowPastExpiry,
} from "./scheduleEntryModel";
import { matchedRecordPhrase } from "./parkedResultsModel";

import type {
  ManagedExchangeFailureKind,
  ManagedExchangeLastRun,
  ManagedExchangeRecord,
  ManagedExchangeSchedule,
  ManagedExchangeSide,
} from "@psi/managed/managedExchangeRecord";
import type { AppUpdateHolder } from "@utils/appUpdateHolder";
import type { ConfigRow } from "@components/ConfigRowList";
import type { DisclosureAccountingRead } from "@psi/disclosureAccountingStore";
import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { FileSyncOptions } from "@alcove/connection-settings/connection";
import type { LinkageField } from "@alcove/linkage-terms/linkageTermsSchema";
import type { RelayUrls } from "@psi/transport/ownRelaySetting";
import type { RepeatedMissCoordination } from "./scheduleSurfacingModel";
import type { SemanticType } from "@alcove/linkage-terms/semanticType";
import type { StandardizationTransformation } from "@alcove/linkage-terms/standardizationSchema";

/** The operator-facing name for each side of the partnership. */
export const SIDE_LABELS: Record<ManagedExchangeSide, string> = {
  inviter: "You set up this exchange (inviter)",
  acceptor: "Your partner set up this exchange (acceptor)",
};

/**
 * The read-only linkage-terms rows for the configuration view, derived from this
 * party's persisted exchange-file document: the matched-on keys, the cleaning,
 * the duplicate matches each side allows, what this party sends and receives,
 * and the legal agreement. A key that is not a built-in one has its name in
 * quotes, followed by the fields it matches on. Renders names and categories
 * only, never a row value, exactly as the document states (see
 * docs/spec/MANAGED_EXCHANGE_RECORD.md, the `exchangeFile` row).
 */
export function linkageTermsRows(exchangeFile: ExchangeSpec): Array<ConfigRow> {
  const terms = exchangeFile.linkageTerms;
  const sent =
    exchangeFile.metadata !== undefined
      ? disclosedColumnNames(exchangeFile.metadata)
      : [];
  const keys = summarizeInvitation({ linkageTerms: terms }).linkageKeys.map(
    (key) => matchedOnKeyText(key),
  );
  return [
    terms.identity === undefined
      ? { label: "Your identity", muted: UNNAMED_PARTY_LABEL }
      : { label: "Your identity", value: sanitizeForDisplay(terms.identity) },
    keys.length > 0
      ? {
          label: "Matched on",
          values: keys,
          valuesToggle: countedNoun(keys.length, "matching key"),
        }
      : { label: "Matched on", muted: "No keys" },
    cleaningRow(exchangeFile),
    ...duplicateMatchesRows(exchangeFile),
    sent.length > 0
      ? {
          label: "You send",
          values: sent.map((name) => sanitizeForDisplay(name)),
        }
      : { label: "You send", muted: "Nothing - matching only" },
    {
      label: "You receive the result",
      value: terms.output.expectsOutput ? displayText`Yes` : displayText`No`,
    },
    receivedColumnsRow(exchangeFile),
    terms.legalAgreement?.reference !== undefined &&
    terms.legalAgreement.reference !== ""
      ? {
          label: "Legal agreement",
          value: sanitizeForDisplay(terms.legalAgreement.reference),
        }
      : { label: "Legal agreement", muted: "None" },
  ];
}

/** The columns the document says the partner sends. A document that does not
 * say leaves them open: a run fills them in from what the partner declares. */
function receivedColumnsRow({ linkageTerms }: ExchangeSpec): ConfigRow {
  const label = "Columns you receive";
  if (!linkageTerms.output.expectsOutput || linkageTerms.algorithm === "psi-c")
    return { label, muted: "None" };
  const received = linkageTerms.payload?.receive;
  if (received === undefined)
    return { label, muted: "Whatever your partner sends in the next run" };
  return received.length > 0
    ? { label, values: received.map(({ name }) => sanitizeForDisplay(name)) }
    : { label, muted: "None" };
}

/** The date layout a field's own steps parse, where they parse one. */
function parsedDateLayout(
  steps: StandardizationTransformation["steps"],
): string | undefined {
  const layout = steps?.find((step) => step.function === "parse_date")?.params
    ?.inputFormat;
  return typeof layout === "string" ? layout : undefined;
}

const BUILT_IN_CLEANING = "Alcove's built-in cleaning";

/** A field's cleaning in words: that it is the built-in one, or how many steps
 * it has and what its two other settings do where they are not the built-in
 * ones. A field the terms do not declare, `type` undefined, has no built-in
 * cleaning. */
function cleaningText(
  cleaning: StandardizationTransformation,
  type: LinkageField["type"] | undefined,
  columnType: SemanticType | undefined,
): string {
  const { steps = [], maxPeoplePerValue: limit, nullIfLastName } = cleaning;
  const match =
    type === undefined
      ? undefined
      : builtInCleaningMatch(type, cleaning, {
          columnType,
          dateInputFormat: parsedDateLayout(steps),
        });
  if (match !== undefined && isBuiltInCleaning(match)) return BUILT_IN_CLEANING;
  const hasSteps = steps.length > 0;
  // A rule with one of its lists empty drops nothing.
  const dropsBesideLastName =
    nullIfLastName !== undefined &&
    nullIfLastName.values.length > 0 &&
    nullIfLastName.lastNames.length > 0;
  const parts: Array<string> = [];
  if (hasSteps)
    parts.push(
      match?.steps === true
        ? "the built-in steps"
        : `${countedNoun(steps.length, "step")}, not the built-in ones`,
    );
  if (limit !== undefined && !(hasSteps && match?.maxPeoplePerValue === true))
    parts.push(
      `drops a value shared by more than ${formatCount(limit)} ` +
        (limit === 1 ? "person" : "people"),
    );
  if (limit === undefined && hasSteps && match?.maxPeoplePerValue === false)
    parts.push("keeps a value however many people share it");
  if (dropsBesideLastName && !(hasSteps && match?.nullIfLastName === true))
    parts.push("drops certain values beside certain last names");
  if (!dropsBesideLastName && hasSteps && match?.nullIfLastName === false)
    parts.push("does not drop values beside certain last names");
  return parts.length === 0 ? "no cleaning" : parts.join("; ");
}

/** What cleaning a run applies to each field before matching: one line for all
 * of them where each has the built-in cleaning, and the column each is read
 * from. */
function cleaningRow({
  linkageTerms,
  metadata,
  standardization,
}: ExchangeSpec): ConfigRow {
  const label = "Cleaning";
  if (standardization === undefined)
    return { label, muted: "Filled in from your file at each run" };
  if (standardization.length === 0) return { label, muted: "None" };
  const names = fieldLabels(linkageTerms.linkageFields);
  const fields = standardization.map((cleaning) => {
    const { output, input } = cleaning;
    const fieldLabel = names.get(output);
    const field =
      fieldLabel === undefined
        ? sanitizeForDisplay(output)
        : sanitizeForDisplay(fieldLabel);
    return {
      source: displayText`${field}, from column ${sanitizeForDisplay(input)}`,
      applied: cleaningText(
        cleaning,
        linkageTerms.linkageFields.find(({ name }) => name === output)?.type,
        metadata?.find(({ name }) => name === input)?.type,
      ),
    };
  });
  return fields.length > 1 &&
    fields.every(({ applied }) => applied === BUILT_IN_CLEANING)
    ? {
        label,
        valuesLead: `${BUILT_IN_CLEANING} for each of these fields:`,
        values: fields.map(({ source }) => source),
      }
    : {
        label,
        values: fields.map(
          ({ source, applied }) =>
            displayText`${source}: ${sanitizeForDisplay(applied)}`,
        ),
      };
}

/** Whether several of one party's records can match one of the other's: this
 * party's side, and the partner's where the document holds what their
 * invitation declared. */
function duplicateMatchesRows({
  linkageTerms,
  expectedPartnerDeduplicate,
}: ExchangeSpec): Array<ConfigRow> {
  const own =
    OWN_DUPLICATE_MATCHES[linkageTerms.deduplicate ? "allowed" : "notAllowed"];
  return [
    { label: DUPLICATE_MATCHES_LABEL, value: sanitizeForDisplay(own) },
    ...(expectedPartnerDeduplicate === undefined
      ? []
      : [
          {
            label: "Your partner's duplicate matches",
            value: expectedPartnerDeduplicate
              ? displayText`Several of your partner's records can match one of yours`
              : displayText`No more than one of your partner's records matches one of yours`,
          },
        ]),
  ];
}

/** What stands beside the partner's name wherever it is shown. */
export const PARTNER_NAME_NOTE =
  "The name your partner gave in the last run here. Alcove has not verified it.";

/** The partner's name in the newest run of an exchange's accounting of
 * disclosures, safe to display, or `undefined` where that run holds none. */
export function lastRunPartnerName(
  read: DisclosureAccountingRead | undefined,
): Displayable | undefined {
  if (read?.kind !== "accounting") return undefined;
  const name = read.accounting.entries.at(-1)?.partnerIdentity;
  return name === undefined || name.trim() === ""
    ? undefined
    : sanitizeForDisplay(name);
}

/** A partner's name from the last run here, as it follows what it is about
 * where {@link PARTNER_NAME_NOTE} does not go with it: told from a label, which
 * the operator gave. */
export function withUnverifiedPartnerName(name: Displayable): string {
  return `with ${name}, a name not verified`;
}

/**
 * The partner's name row, from the newest run in the exchange's accounting of
 * disclosures: the exchange file names only this party, so nothing holds the
 * partner's name before a run here is on record.
 */
export function partnerNameRow(
  read: DisclosureAccountingRead | undefined,
): ConfigRow {
  const label = "Your partner";
  if (read === undefined) return { label, muted: "Reading the last run" };
  if (read.kind === "none")
    return { label, muted: "Shown after the next run in this browser" };
  if (read.kind !== "accounting")
    return { label, muted: "Not available: the last run could not be read" };
  const name = lastRunPartnerName(read);
  return name === undefined
    ? { label, muted: UNNAMED_PARTY_LABEL }
    : { label, value: name, note: PARTNER_NAME_NOTE };
}

/** What the configuration view calls each channel an exchange runs over. */
const CHANNEL_ROW_VALUES: Record<
  ExchangeSpec["connection"]["channel"],
  Displayable
> = {
  webrtc: displayText`Live (browser)`,
  sftp: displayText`SFTP server`,
  filedrop: displayText`Shared folder`,
};

/** The folder rows of a file-sync connection: the one shared folder, or the
 * split pair each party reads from and writes to. Each path crosses the
 * display boundary on its own. */
function folderRows(folders: {
  path?: string;
  inboundPath?: string;
  outboundPath?: string;
}): Array<ConfigRow> {
  return [
    ...(folders.path !== undefined
      ? [{ label: "Folder", value: sanitizeForDisplay(folders.path) }]
      : []),
    ...(folders.inboundPath !== undefined
      ? [
          {
            label: PARTNER_FOLDER_LABEL,
            value: sanitizeForDisplay(folders.inboundPath),
          },
        ]
      : []),
    ...(folders.outboundPath !== undefined
      ? [
          {
            label: OWN_FOLDER_LABEL,
            value: sanitizeForDisplay(folders.outboundPath),
          },
        ]
      : []),
  ];
}

/** The label of the row a file-sync exchange that keeps its files shows. */
export const EXCHANGE_FILES_ROW_LABEL = "Exchange files";

/** Whether a file-sync connection keeps the exchange files, stated only where
 * it does. */
function keptFilesRows(options: FileSyncOptions | undefined): Array<ConfigRow> {
  return options?.retainFiles === true
    ? [
        {
          label: EXCHANGE_FILES_ROW_LABEL,
          value: displayText`Kept after each run`,
        },
      ]
    : [];
}

/** The channel, as the closed configuration shows it beside its title. */
export function configurationSummary(exchangeFile: ExchangeSpec): string {
  return CHANNEL_ROW_VALUES[exchangeFile.connection.channel];
}

/**
 * The read-only connection rows for the configuration view: the channel and
 * where the exchange meets the partner, and whether it keeps the exchange
 * files: the fields of a credential-free
 * locator on its channel (see docs/spec/MANAGED_EXCHANGE_RECORD.md, "The
 * connection block"), so what is shown is an address and its folders, never a
 * credential. An sftp record's other connection settings -- credential
 * references included -- are held without being shown. An SFTP `username` is
 * the one identity field the locator holds, and it is shown.
 */
export function connectionRows(exchangeFile: ExchangeSpec): Array<ConfigRow> {
  const { connection } = exchangeFile;
  const rows: Array<ConfigRow> = [
    { label: "Channel", value: CHANNEL_ROW_VALUES[connection.channel] },
  ];
  if (connection.channel === "webrtc") {
    const { server } = connection;
    // Host and path cross the display boundary one at a time, then compose: each
    // is separately partner-authored and separately capped, so a padded host
    // cannot spend the whole row's budget and leave the path unread.
    const host = sanitizeForDisplay(server.host);
    const path = sanitizeForDisplay(server.path ?? "");
    rows.push({
      label: "Coordination server",
      value:
        server.port !== undefined
          ? displayText`${host}:${server.port}${path}`
          : displayText`${host}${path}`,
    });
  } else if (connection.channel === "sftp") {
    const { server } = connection;
    const host = sanitizeForDisplay(server.host);
    rows.push({
      label: "Server",
      value:
        server.port !== undefined
          ? displayText`${host}:${server.port}`
          : displayText`${host}`,
    });
    if (server.username !== undefined)
      rows.push({
        label: "Username",
        value: sanitizeForDisplay(server.username),
      });
    rows.push(...folderRows(server), ...keptFilesRows(connection.options));
  } else {
    rows.push(...folderRows(connection), ...keptFilesRows(connection.options));
  }
  return rows;
}

/** Upper bound on a relay url as shown. Each character of a url of at most
 * {@link MAX_RELAY_URL_LENGTH} shows as at most the six of `\uXXXX`, so none
 * is cut, and the end of its host, which says whose relay it is, is shown. */
const RELAY_URL_MAX_DISPLAY_LENGTH = 6 * MAX_RELAY_URL_LENGTH;

/** A relay's or a registrar's url, escaped and never cut. */
export function relayUrlForDisplay(url: string): Displayable {
  return sanitizeForDisplay(url, { maxLength: RELAY_URL_MAX_DISPLAY_LENGTH });
}

/** A relay's TURN, STUN, and WebSocket relay urls as rows labeled as the
 * Connection settings fields are, one for each kind it names. */
export function relayUrlRows(relay: RelayUrls): Array<ConfigRow> {
  const lists: ReadonlyArray<[string, ReadonlyArray<string>]> = [
    [RELAY_URL_FIELD_LABELS.turn, relay.turn ?? []],
    [RELAY_URL_FIELD_LABELS.stun, relay.stun ?? []],
    [
      WEBSOCKET_RELAY_URL_LABEL,
      relay.websocket === undefined ? [] : [relay.websocket],
    ],
  ];
  return lists
    .filter(([, urls]) => urls.length > 0)
    .map(([label, urls]) => ({
      label,
      values: urls.map(relayUrlForDisplay),
    }));
}

/** The relay urls a document's own `turn`, `stun`, and `websocket_relay`
 * name, for a configuration-only exchange: a command-line run uses them. */
export function documentRelayRows(
  exchangeFile: ExchangeSpec,
): Array<ConfigRow> {
  const { connection } = exchangeFile;
  if (connection.channel !== "webrtc") return [];
  return relayUrlRows({
    turn: turnServerEntries(connection.turn).map(({ url }) => url),
    stun: connection.stun,
    websocket: connection.websocketRelay,
  });
}

/** The partner fingerprint the exchange's runs check, for the configuration
 * view, where its signing block holds one. */
export function partnerFingerprintRows(
  exchangeFile: ExchangeSpec,
): Array<ConfigRow> {
  const fingerprint = exchangeFile.signing?.partnerFingerprint;
  return fingerprint === undefined
    ? []
    : [
        {
          label: "Your partner's fingerprint",
          value: sanitizeForDisplay(fingerprint),
        },
      ];
}

/** What the run schedule section says of an exchange with no schedule. */
export const NO_SCHEDULE_LINE =
  "This exchange has no schedule. It runs when you choose Run exchange.";

/**
 * The read-only run-schedule section: the agreed cadence, where the recurrence
 * stands right now, and the states this browser must represent accurately.
 * Derived at render time from the record's schedule and the instant read (see
 * {@link ./scheduleSurfacingModel.ts}); nothing is persisted, advanced, or
 * promised.
 *
 * This READS the schedule; the operator sets and clears it in the section's own
 * form (see {@link ./ManagedExchangeDetail.tsx}).
 */
interface ScheduleView {
  /** The agreed cadence in words. */
  cadence: string;
  /** Where the recurrence stands at the instant read: a window open now, or the
   * next one. */
  dueLine: string;
  /** That the saved schedule leaves the shared secret to expire before a run
   * renews it: its cadence against the saved max-age policy, or else its next
   * window against the expiry. */
  secretExpiryWarning?: { title: string; message: string };
  /** What THIS runtime does with a schedule, and what the operator does about it:
   * an installed app meets the windows itself, an ordinary tab never does.
   * Standing copy: it holds whether or not a window is open. */
  attendanceNote: string;
  /** The escalated coordination state, once the record's consecutive-miss count
   * has reached the threshold; absent below it. */
  coordination?: RepeatedMissCoordination;
  /** Present when this browser holds no usable working folder, which
   * is a standing bar to any run happening with nobody present. */
  inputReselectionNote?: string;
  /** Present when the input file has not been changed since the last successful
   * run, so the next run would link that run's data again. Advisory: it bars no
   * run and pauses no schedule. */
  unchangedInputNote?: string;
  /** The schedule as plain text for the partner, holding no secret and no
   * invitation (see {@link partnerScheduleText}). */
  partnerText: string;
}

/** The {@link ScheduleView.secretExpiryWarning} of a saved schedule, `upcoming`
 * its next window where none is open. The cadence's problem recurs at every
 * window, so it goes before the next window's. */
function secretExpiryWarning(
  record: Pick<ManagedExchangeRecord, "expires" | "tokenMaxAgeDays">,
  schedule: ManagedExchangeSchedule,
  upcoming: { opensAt: string; opensAtMs: number } | undefined,
  now: number,
): ScheduleView["secretExpiryWarning"] {
  const betweenRuns = cadenceAgainstTokenBound(
    schedule.intervalDays,
    record.tokenMaxAgeDays,
  );
  if (betweenRuns !== undefined)
    return { title: SECRET_EXPIRES_BETWEEN_RUNS_TITLE, message: betweenRuns };
  const beforeNextRun = nextWindowPastExpiry(record.expires, upcoming, now);
  return beforeNextRun === undefined
    ? undefined
    : { title: SECRET_EXPIRES_BEFORE_NEXT_RUN_TITLE, message: beforeNextRun };
}

/**
 * The run-schedule section for a record, or `undefined` for one with no agreed
 * schedule (an attended-only exchange), whose section says
 * {@link NO_SCHEDULE_LINE} instead.
 *
 * Every platform reading is the caller's, kept out of this model so the
 * derivation stays pure: `hasWorkingFolder` is a stored folder AND the File
 * System Access API to use it with; `installedRuntime` is whether this page is
 * the installed app the unattended runner starts in; `inputModifiedAtMs` is the
 * last-modified instant of the input file in that folder, absent wherever this
 * browser could not read one (see {@link ../psi/managed/managedInputHandle.ts}).
 *
 * @throws {RangeError} if the schedule's lattice is unusable (see
 *   {@link scheduleDueness}).
 */
export function scheduleView(
  record: Pick<
    ManagedExchangeRecord,
    "schedule" | "lastRun" | "exchangeFile" | "expires" | "tokenMaxAgeDays"
  >,
  hasWorkingFolder: boolean,
  installedRuntime: boolean,
  now: number,
  inputModifiedAtMs?: number,
): ScheduleView | undefined {
  const { schedule } = record;
  if (schedule === undefined) return undefined;
  const coordination = repeatedMissCoordination(schedule, record);
  const unchangedInput = unchangedInputNote(record.lastRun, inputModifiedAtMs);
  const dueness = scheduleDueness(schedule, now, record.lastRun);
  const expiryWarning = secretExpiryWarning(
    record,
    schedule,
    dueness.state === "upcoming" ? dueness : undefined,
    now,
  );
  return {
    cadence: scheduleCadenceLine(schedule),
    dueLine: scheduleDueLine(dueness),
    attendanceNote: scheduleAttendanceNote(installedRuntime),
    partnerText: partnerScheduleText(schedule, now),
    ...(coordination !== undefined ? { coordination } : {}),
    ...(expiryWarning !== undefined
      ? { secretExpiryWarning: expiryWarning }
      : {}),
    ...(hasWorkingFolder
      ? {}
      : { inputReselectionNote: SCHEDULE_INPUT_RESELECTION_NOTE }),
    ...(unchangedInput !== undefined
      ? { unchangedInputNote: unchangedInput }
      : {}),
  };
}

/**
 * One run-history entry: what a single run did, why it failed where it did, and
 * what it disclosed. A completed run's disclosure is not read from this
 * bookkeeping at all -- it is the run's own exchange record, filed in the
 * exchange's accounting of disclosures (see {@link ./disclosureAccountingModel.ts});
 * this entry covers the runs that accounting cannot, the ones that did not
 * complete.
 */
interface RunHistoryEntry {
  /** ISO 8601 UTC instant of the run. */
  at: string;
  /** The run instant phrased for display. */
  when: string;
  /** The outcome phrased for display, e.g. "Succeeded", "Partner did not arrive". */
  outcome: string;
  /** The recorded failure kind phrased for display; absent where the entry
   * records none, or has a `failureDetail`. */
  failure?: string;
  /** What stopped a run on its TURN key, and the step
   * ({@link turnKeyFailureText}). */
  failureDetail?: string;
  /** The plain, accurate disclosure line for this entry, as far as the run
   * bookkeeping shows it. Absent on a run that succeeded, whose line
   * ({@link SUCCEEDED_RUNS_DISCLOSURE}) is above the list. */
  disclosure?: string;
  /** How many records the run matched, where its output told this party, and
   * that the partner reported the count where it did. */
  matched?: string;
  /** The heal note of a completed run that healed a cut rotation
   * ({@link recordedHealNote}); absent otherwise. */
  healNote?: string;
}

/** The display outcome for each run outcome the bookkeeping records. The no-show
 * label names the partner rather than a window: the outcome is reached at an agreed
 * window and by an attended run whose own wait for the partner expired. */
const OUTCOME_LABELS: Record<ManagedExchangeLastRun["outcome"], string> = {
  succeeded: "Succeeded",
  failed: "Failed",
  desynced: "Out of sync",
  missed: "Partner did not arrive",
  skipped: "Skipped",
};

/** An entry's outcome, phrased for display. */
function outcomeLabel(entry: ManagedExchangeLastRun): string {
  return entry.outcome === "missed" && entry.appNotRunning === true
    ? "This app was not running during this window"
    : OUTCOME_LABELS[entry.outcome];
}

/** The display phrase for each recorded failure kind, completing a sentence
 * that starts with the outcome. */
const FAILURE_KIND_LABELS: Record<
  Exclude<ManagedExchangeFailureKind, "too-large">,
  string
> = {
  auth: "the handshake could not authenticate your partner",
  transport: "the connection failed",
  storage: "the new secret could not be saved in this browser",
  "custody-unreadable": "part of this exchange's stored copy could not be read",
  input:
    "your input file could not be used; check that it is a CSV file and, if " +
    "this exchange has a folder, that this app can open it",
  "terms-shortfall": "your input file does not cover every agreed key",
  "matching-column-blank": BLANK_COLUMN_UNNAMED_CLAUSE,
  "partner-set-too-large": "your partner's set is too large for this browser",
  "partner-refused-set": "your partner's run refused to send its set",
  "partner-storage": "your partner could not save the new secret",
  "partner-refused-terms": "your partner's run refused your linkage terms",
  "partner-refused-certificate":
    "your partner's run refused how this exchange signs receipts",
  "partner-channel-not-reliable":
    "your partner opened a data channel that can lose or reorder messages",
  "refused-partner-certificate":
    "your partner's signing certificate was refused",
  "partner-stopped-signing":
    "your partner's run did not sign, and this exchange signs receipts",
  "signing-identity-missing":
    "this browser could not sign with the exchange's signing key",
  "turn-provider-credential":
    "the TURN key's API token was not saved in this browser or was refused",
  "partner-protocol-refusal":
    "your partner's data did not follow the exchange protocol",
  "partner-data-unusable":
    "the exchange completed, but your partner's data could not be used",
  "partner-stop-at-matching-start": "your partner's run stopped",
  "partner-stopped-responding": "your partner stopped responding",
  "shard-stalled": "encrypting or matching the data made no progress",
  "shared-name": "the exchange folder holds a file with this side's name",
  "message-write-unconfirmed":
    "a message may or may not have reached your partner",
  "sftp-connections-refused":
    "the SFTP server was refusing connections from the SFTP relay's address " +
    "for a short time",
  "sftp-sessions-cut-off":
    "the SFTP server kept ending the connection; ask whoever runs it about " +
    "its limit on how long a connection may last",
  "sftp-server-sent-too-much":
    "the SFTP server made this browser hold more data at once than the " +
    "browser allows",
  "sftp-sign-in":
    "the sign-in to the SFTP server did not succeed; check the key or " +
    "password, and if it is wrong or this keeps happening, replace it under " +
    "SFTP sign-in or ask the server's administrator",
  "sftp-sign-in-key-unusable":
    "this browser could not sign with the exchange's SFTP sign-in key; " +
    "replace it under SFTP sign-in",
  "sftp-sign-in-missing":
    "the run had no key or password it could use for the SFTP server; give " +
    "one under SFTP sign-in",
  "sftp-server-key-changed":
    "the SFTP server presented a fingerprint other than the one saved with " +
    "this exchange",
  "other-run-files": "files from another run were in the exchange folder",
  "file-handling-mismatch":
    "your partner handles the exchange files differently",
  "no-direct-connection": "your networks did not allow a direct connection",
  "terms-change": "your partner's terms and yours differ",
  cancelled: "you stopped the run",
};

/** The failure kind an entry records, phrased for display, with what its relay
 * needs ({@link recordedRelayStep}). */
function failureLabel(entry: ManagedExchangeLastRun): string | undefined {
  const kind = entry.failureKind;
  if (kind === undefined) return undefined;
  if (kind === "input" && entry.oversizedInput === true)
    return OVERSIZED_INPUT_CLAUSE;
  if (kind === "input" && entry.missingInput === true)
    return MISSING_INPUT_CLAUSE;
  if (kind === "terms-shortfall" && entry.singleColumnInput === true)
    return `${SINGLE_COLUMN_INPUT_CLAUSE}; ${SINGLE_COLUMN_INPUT_STEP}`;
  if (kind === "matching-column-blank" && entry.blankColumns !== undefined)
    return blankColumnsClause(entry.blankColumns);
  if (kind === "too-large") return tooLargeFailureClause(entry);
  const relayStep = recordedRelayStep(entry);
  return relayStep === undefined
    ? FAILURE_KIND_LABELS[kind]
    : `${FAILURE_KIND_LABELS[kind]}; ${relayStep}`;
}

/** The disclosure line on the row of a completed run that did not succeed. */
export const SUCCEEDED_DISCLOSURE =
  "Disclosed the agreed terms; the accounting of disclosures below records exactly what this run sent.";

/** The disclosure line said once above the list, for every run that
 * succeeded. */
export const SUCCEEDED_RUNS_DISCLOSURE =
  "Each run that succeeded disclosed the agreed terms. The accounting of disclosures below records exactly what each one sent.";

/** The disclosure line for a run that provably stopped before the terms
 * exchange (a no-show, or a failure before connecting or at the handshake). */
const NOTHING_DISCLOSED =
  "Nothing was disclosed - the run stopped before any data was exchanged.";

/** The disclosure line for an agreed window the schedule skipped, or that
 * passed while this app was not running: no run began at all, so the sentence
 * above, which speaks of a run that stopped, would overstate what happened. */
const SKIPPED_DISCLOSURE =
  "Nothing was disclosed - no run was started, and this exchange's secret is unchanged.";

/**
 * What neither the run bookkeeping nor the accounting can say about a run that
 * could have sent: this browser records this party's own act of disclosure, never
 * the partner's receipt of it. Shared by the run history and the accounting's
 * empty state so both state that limit in the same words for the same run.
 */
export const DELIVERY_NOT_RECORDED =
  "Whether any data reached your partner is not recorded here";

/** The disclosure line for a run that failed after the handshake, where this
 * bookkeeping cannot prove whether data reached the partner. It asserts neither
 * way and points at the accounting of disclosures, where a run files its record
 * once it has sent. */
const OUTCOME_UNCERTAIN = `The run did not complete. ${DELIVERY_NOT_RECORDED}; check the accounting of disclosures below.`;

/**
 * What a failure kind proves about the run lifecycle: input guard, authenticated
 * handshake, terms exchange with its durable rotation persist, then the first
 * linkage key or payload to leave this party.
 *
 * - `"nothing-sent"` -- the kind is recorded only before the terms exchange.
 * - `"terms-may-be-sent"` -- the kind is recorded only at the terms exchange,
 *   which sends this party's terms and record count, except beside
 *   `refusedInRound`, where sets of this party's may have been sent.
 * - `"send-not-ruled-out"` -- the kind can be recorded after a linkage key or
 *   payload was sent.
 * - `"completed"` -- the kind is recorded only after the exchange completed,
 *   so everything this run had to send was sent.
 */
type FailureDisclosurePosition =
  "nothing-sent" | "terms-may-be-sent" | "send-not-ruled-out" | "completed";

/** The {@link FailureDisclosurePosition} of each kind. */
const FAILURE_DISCLOSURE_POSITIONS: Readonly<
  Record<ManagedExchangeFailureKind, FailureDisclosurePosition>
> = {
  // Before connecting.
  "custody-unreadable": "nothing-sent",
  input: "nothing-sent",
  "terms-shortfall": "nothing-sent",
  "matching-column-blank": "nothing-sent",
  "signing-identity-missing": "nothing-sent",
  "turn-provider-credential": "nothing-sent",
  // Recorded only before the data exchange begins (`rerunFailureLastRun`,
  // ../psi/managed/managedRun.ts).
  auth: "nothing-sent",
  "shared-name": "nothing-sent",
  "sftp-connections-refused": "nothing-sent",
  "sftp-sign-in": "nothing-sent",
  "sftp-sign-in-key-unusable": "nothing-sent",
  "sftp-sign-in-missing": "nothing-sent",
  // At the run's first connection; an entry of a later one says so
  // (`acceptedBefore`, {@link disclosurePosition}).
  "sftp-server-key-changed": "nothing-sent",
  "other-run-files": "nothing-sent",
  "file-handling-mismatch": "nothing-sent",
  "no-direct-connection": "nothing-sent",
  // As the partner's data channel opens, before any frame of the run on it.
  "partner-channel-not-reliable": "nothing-sent",
  // At the terms exchange, which includes the rotation persist.
  "terms-change": "terms-may-be-sent",
  "partner-refused-terms": "terms-may-be-sent",
  "refused-partner-certificate": "terms-may-be-sent",
  "partner-stopped-signing": "terms-may-be-sent",
  storage: "terms-may-be-sent",
  // At a set in a round, or in an entry an older version stored, at the terms
  // exchange.
  "partner-set-too-large": "terms-may-be-sent",
  // The partner's abort after the terms exchange, which can cross a set this
  // party sent.
  "partner-refused-set": "send-not-ruled-out",
  "partner-storage": "send-not-ruled-out",
  "partner-refused-certificate": "send-not-ruled-out",
  // Before connecting, or in a round after an earlier round's set was sent.
  "too-large": "send-not-ruled-out",
  // During matching.
  "partner-stop-at-matching-start": "send-not-ruled-out",
  "partner-stopped-responding": "send-not-ruled-out",
  "shard-stalled": "send-not-ruled-out",
  // At any point of the run, or recorded without regard to the point.
  "partner-protocol-refusal": "send-not-ruled-out",
  "message-write-unconfirmed": "send-not-ruled-out",
  "sftp-sessions-cut-off": "send-not-ruled-out",
  "sftp-server-sent-too-much": "send-not-ruled-out",
  transport: "send-not-ruled-out",
  cancelled: "send-not-ruled-out",
  // As the result is built, once the exchange completed.
  "partner-data-unusable": "completed",
};

/**
 * What the bookkeeping of a run not stamped `"succeeded"` proves about what this
 * party sent. A no-show and a rotation-desync both mean no handshake completed,
 * and a skipped window connected to nobody; a `"failed"` outcome defers to its
 * `failureKind` ({@link FAILURE_DISCLOSURE_POSITIONS}), and one with no kind
 * proves nothing.
 */
function disclosurePosition(
  lastRun: ManagedExchangeLastRun,
): FailureDisclosurePosition {
  if (
    lastRun.outcome === "missed" ||
    lastRun.outcome === "desynced" ||
    lastRun.outcome === "skipped"
  )
    return "nothing-sent";
  if (
    lastRun.failureKind === undefined ||
    lastRun.refusedInRound === true ||
    lastRun.changedServerKey?.acceptedBefore === true
  )
    return "send-not-ruled-out";
  if (lastRun.stoppedAtTerms === true) return "terms-may-be-sent";
  return FAILURE_DISCLOSURE_POSITIONS[lastRun.failureKind];
}

/** The disclosure line for a non-succeeded run at each
 * {@link disclosurePosition}. */
const NON_SUCCEEDED_DISCLOSURES: Readonly<
  Record<FailureDisclosurePosition, string>
> = {
  "nothing-sent": NOTHING_DISCLOSED,
  "terms-may-be-sent": TERMS_MAY_BE_DISCLOSED,
  "send-not-ruled-out": OUTCOME_UNCERTAIN,
  completed: SUCCEEDED_DISCLOSURE,
};

/**
 * The run-history entries for the detail view, newest first: one per outcome
 * the record keeps ({@link recentRunsOf}), and an empty list when no run has
 * been recorded (see {@link NON_SUCCEEDED_DISCLOSURES} for the disclosure line).
 * Every run that disclosed has its own record in the accounting of
 * disclosures, not here.
 */
export function runHistoryEntries(
  record: Pick<
    ManagedExchangeRecord,
    "lastRun" | "recentRuns" | "side" | "exchangeFile"
  >,
): Array<RunHistoryEntry> {
  return recentRunsOf(record).map((entry) => {
    const disclosure =
      entry.outcome === "succeeded"
        ? undefined
        : entry.outcome === "skipped" || entry.appNotRunning === true
          ? SKIPPED_DISCLOSURE
          : NON_SUCCEEDED_DISCLOSURES[disclosurePosition(entry)];
    const turnKey =
      entry.failureKind === "turn-provider-credential" &&
      entry.turnKeyFailure !== undefined
        ? turnKeyFailureText(entry.turnKeyFailure, "recorded")
        : undefined;
    const failure = turnKey === undefined ? failureLabel(entry) : undefined;
    const matched = matchedRecordPhrase(entry.matchedRecords?.count);
    return {
      at: entry.at,
      when: dateTimeLabel(new Date(entry.at)),
      outcome: outcomeLabel(entry),
      ...(failure !== undefined ? { failure } : {}),
      ...(turnKey !== undefined
        ? { failureDetail: `${turnKey.cause} ${turnKey.step}` }
        : {}),
      ...(disclosure !== undefined ? { disclosure } : {}),
      ...(matched !== undefined
        ? {
            matched:
              entry.matchedRecords?.reportedByPartner === true
                ? `${matched}, reported by your partner`
                : matched,
          }
        : {}),
      ...(entry.outcome === "succeeded" && entry.healedCutRotation === true
        ? { healNote: recordedHealNote(record) }
        : {}),
    };
  });
}

/** Why the update was held back, as the run history states it. */
const HELD_UPDATE_REASONS: Readonly<Record<AppUpdateHolder, string>> = {
  run: "an exchange was running",
  file: "a page had an invitation or a file open",
  results: "a run's outcome was on screen or its files were not downloaded",
  edits: "a change was not saved",
};

/**
 * The run history's line for a scheduled run that started on an earlier
 * version of the app because something held the waiting update back, or
 * `undefined` where the record holds none (docs/spec/MANAGED_EXCHANGE_RECORD.md,
 * the `heldAppUpdate` row).
 */
export function heldAppUpdateLine(
  record: Pick<ManagedExchangeRecord, "heldAppUpdate">,
): string | undefined {
  const held = record.heldAppUpdate;
  if (held.kind !== "held") return undefined;
  const reasons = new Intl.ListFormat("en", { type: "conjunction" }).format(
    held.holders.map((holder) => HELD_UPDATE_REASONS[holder]),
  );
  return (
    `The scheduled run on ${dateTimeLabel(new Date(held.at))} used an ` +
    `earlier version of Alcove because ${reasons}. Alcove updates before a ` +
    "later run once nothing holds it back."
  );
}

/**
 * The run history's line for a scheduled run that went ahead without the
 * site's relay server because its registrar did not enroll the exchange, or
 * `undefined` where the record holds none (docs/spec/MANAGED_EXCHANGE_RECORD.md,
 * the `defaultRelayRefusal` row).
 */
export function defaultRelayRefusalLine(
  record: Pick<ManagedExchangeRecord, "defaultRelayRefusal">,
): string | undefined {
  const refusal = record.defaultRelayRefusal;
  if (refusal.kind !== "refused") return undefined;
  const at = new Date(refusal.at);
  const wait =
    refusal.retryAfterSeconds === undefined
      ? []
      : [
          "It said to try again after " +
            `${dateTimeLabel(new Date(at.getTime() + refusal.retryAfterSeconds * 1000))}.`,
        ];
  return [
    `The scheduled run on ${dateTimeLabel(at)} went ahead without the site's ` +
      "relay server.",
    defaultRelayRefusalReason(refusal),
    ...wait,
    "Later runs try it again.",
  ].join(" ");
}

/**
 * Whether the record's own bookkeeping records a run that COMPLETED -- a run
 * that certainly filed an entry in the accounting of disclosures, whether it
 * succeeded or the partner's data could not then be used.
 *
 * The accounting view reads this to keep its empty state accurate: an empty
 * accounting is not evidence nothing was disclosed, since a reset clears stored
 * entries without touching the record, and export/import moves the exchange
 * without its accounting.
 *
 * ONE-WAY in two directions. It reads only the most recent run (see
 * docs/spec/MANAGED_EXCHANGE_RECORD.md, the `lastRun` row), so `false` means only
 * that the retained run is not a completed one. And a run that stopped after
 * sending its payload files an entry as well, which the bookkeeping stamps
 * `"failed"` and cannot tell from a run that stopped before sending -- so `false`
 * is not a claim that no entry was filed either.
 */
export function completedRunRecorded(
  record: Pick<ManagedExchangeRecord, "lastRun">,
): boolean {
  const { lastRun } = record;
  if (lastRun === undefined) return false;
  return (
    lastRun.outcome === "succeeded" ||
    disclosurePosition(lastRun) === "completed"
  );
}

/**
 * Whether the record's retained run leaves open that this party's payload was
 * sent -- the condition behind the run history's own uncertain disclosure line
 * ({@link disclosurePosition}), read by the accounting view so an empty accounting
 * states that same limit instead of denying the send.
 *
 * A completed run answers `true`: it certainly sent. The accounting view reads
 * {@link completedRunRecorded} first, so a completed run takes its own reading
 * there and never this one.
 *
 * ONE-WAY, as {@link completedRunRecorded} is: it reads only the most
 * recent run (see docs/spec/MANAGED_EXCHANGE_RECORD.md, the `lastRun` row), so
 * `false` speaks for the retained run alone.
 */
export function lastRunMayHaveSentPayload(
  record: Pick<ManagedExchangeRecord, "lastRun">,
): boolean {
  const { lastRun } = record;
  if (lastRun === undefined) return false;
  if (completedRunRecorded(record)) return true;
  return disclosurePosition(lastRun) === "send-not-ruled-out";
}

/**
 * Whether the exchange's page offers its relay registration section: where the
 * exchange's own relays name a TURN relay a run could relay through, or where
 * the record already holds an enrollment or a pending registration the
 * section states and acts on. Elsewhere the registrar form has nothing a run
 * would use, so it is not shown.
 */
export function relayRegistrationOffered(
  record: Pick<
    ManagedExchangeRecord,
    "relayRegistrar" | "relayRegistrationPendingSince" | "ownRelay"
  >,
): boolean {
  return (
    record.relayRegistrar !== undefined ||
    record.relayRegistrationPendingSince !== undefined ||
    (record.ownRelay?.turn.length ?? 0) > 0
  );
}

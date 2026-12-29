import { BIDI_CONTROL_PATTERN } from "@alcove/untrusted-text/nameControls";
import { TEXT_CONTROL_CHAR_PATTERN } from "@alcove/linkage-terms/linkageTermsSchema";
import { clipToRenderedCost } from "@alcove/untrusted-text/sanitizeForDisplay";
import { disclosedColumnNames } from "@alcove/linkage-terms/metadata";
import { displayPartyIdentity } from "@alcove/core/records/partyIdentityDisplay";
import { holdsPrivateKeyMaterial } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { summarizeInvitation } from "@alcove/core/consent/invitationSummary";

import { commitAcceptance } from "@psi/acceptConsent";

import { isolatedColumnName } from "@components/ColumnName";

import {
  COUNT_ONLY_RECEIVE_ROW_VALUE,
  NOTHING_SENT_BUT_MATCHING,
  ONLY_PARTNER_RECEIVES_COUNT,
  ONLY_PARTNER_RECEIVES_RESULTS,
  matchedSendValue,
  settledReceiveValue,
} from "@psi/ledger";
import { dateTimeLabel } from "@psi/formatting";
import { keyMatchedFields } from "@psi/keyFieldsLine";

import {
  TRANSPORT_LEDGER_LABELS,
  TRANSPORT_RAIL_NOTES,
} from "@psi/transportChooser";
import { acceptedSignalingServer } from "@console/signalingServerModel";

import { CONSOLE_MOUNT_POINTS } from "@alcove/printed-run-commands/containerMountPoints";

import { PARTNER_NAMED_KEYS_INFO } from "./ledgerHeadingInfo";
import { partnerResultOf } from "./trustFooter";

import type { InvitationSummary } from "@alcove/core/consent/invitationSummary";
import type { LedgerOutcome } from "@psi/ledger";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { PartnerResult } from "./trustFooter";

import type {
  AcceptableInvitation,
  AcceptedInvitationTerms,
} from "@psi/acceptInvitation";
import type { RailFact, RailStepState } from "@psi/rail";

/**
 * The pure model behind the acceptor console's three-step spine: the step
 * progression the top bar walks, the disclosure ledger built from the decoded
 * invitation's terms and the acceptor's own live metadata disclosure, the single
 * Customize fact, and the consent-gate helper the consent step submits through. No
 * rendering and no I/O -- the tested boundary for "the spine derives
 * done/current/pending", "the ledger names exactly what the acceptor sends", and
 * "the consent gate blocks until both the checkbox and a non-empty name are
 * supplied".
 *
 * The send rows state what actually leaves this browser, which is governed by the
 * acceptor's OWN metadata ({@link disclosedColumnNames}, the set core's
 * `preparePayload` transmits), never by the inviter's authored request. The
 * inviter's `payload.receive` mirrors only to a data-dictionary CLAIM on the
 * acceptor's `payload.send`, which core holds equal to the disclosed set (or the
 * run aborts) -- so the disclosed metadata is the one accurate source whenever
 * the inviter receives matched results; otherwise nothing is sent, whatever the
 * metadata holds. Before a file exists there is no metadata, so the send rows
 * use the invitation's forward-reference wording (the exact set is confirmed
 * after choosing a file), matching {@link InvitationTerms}, unless the invitation
 * requests no column at all. Partner-controlled strings
 * reach the ledger through {@link summarizeInvitation}, the one sanitizing
 * boundary; the acceptor's own column names take the isolation the
 * confirm-columns screen shows them with ({@link isolatedColumnName}) rather than
 * that escape.
 */

/** The acceptor's three spine steps, in order -- the steps the top bar walks. */
type AcceptorSpineStepName = "review" | "consent" | "columns";

/** The acceptor's working states: the three spine steps plus the terminal `launched`
 * state the columns step commits to, which drives the acceptor's run surface.
 * `launched` is not a spine step -- the top bar switches to the run timeline there. */
export type AcceptorStep = AcceptorSpineStepName | "launched";

/** The spine step labels shown in the top-bar stepper. */
const ACCEPTOR_STEP_LABELS: Record<AcceptorSpineStepName, string> = {
  review: "Review the terms",
  consent: "Consent & your file",
  columns: "Confirm your columns",
};

/** The spine order the top bar renders and the step-state derivation walks. */
const ACCEPTOR_STEP_ORDER: ReadonlyArray<AcceptorSpineStepName> = [
  "review",
  "consent",
  "columns",
];

/** One derived spine entry: the step's label, its position state, and whether it
 * is navigable back (a done step is, per the mockup's done-steps-are-links
 * rule). */
interface AcceptorSpineStep {
  step: AcceptorSpineStepName;
  label: string;
  state: RailStepState;
  navigable: boolean;
}

/**
 * Derive the spine's done/current/pending states for the step the acceptor is
 * on: steps before the current one are done (and navigable back), the current
 * one is current, and later ones are pending -- the inviterModel spine pattern,
 * over the acceptor's fixed three-step order. Only the spine steps are passed; the
 * terminal `launched` state swaps the top bar for the run timeline instead.
 */
export function acceptorSpine(
  current: AcceptorSpineStepName,
): Array<AcceptorSpineStep> {
  const currentPosition = ACCEPTOR_STEP_ORDER.indexOf(current);
  return ACCEPTOR_STEP_ORDER.map((step, position) => {
    const state: RailStepState =
      position < currentPosition
        ? "done"
        : position === currentPosition
          ? "current"
          : "pending";
    return {
      step,
      label: ACCEPTOR_STEP_LABELS[step],
      state,
      navigable: state === "done",
    };
  });
}

/** The acceptor's Cleaning fact while nothing calls for a review: cleaning
 * needs nothing before the exchange starts. */
export const ACCEPTOR_CLEANING_OPTIONAL = "Optional";

/** The Customize group's single fact: a Cleaning tab that reads
 * {@link ACCEPTOR_CLEANING_OPTIONAL} until the columns step raises a reason to
 * review cleaning (silent-empty fields, invalid steps, or coverage that could not
 * be checked), then an attention value naming it. Renders like the inviter's
 * quiet facts. `attention` is the derived fact string; its presence colors the
 * row as information. */
export function acceptorRailFacts(attention?: string): Array<RailFact> {
  return [
    {
      label: "Cleaning",
      fact: attention ?? ACCEPTOR_CLEANING_OPTIONAL,
      tone: attention === undefined ? undefined : "attention",
    },
  ];
}

/**
 * Result direction phrased from the ACCEPTOR's seat, read from the shared
 * invitation summary: `inviterReceivesOutput` is whether the inviter receives,
 * `inviterSharesResult` whether the acceptor (its partner) receives -- so from
 * the acceptor's side the two roles swap.
 */
function acceptorResultsGoTo(summary: InvitationSummary): string {
  const acceptorReceives = summary.inviterSharesResult;
  const inviterReceives = summary.inviterReceivesOutput;
  if (acceptorReceives && inviterReceives) return "You and your partner";
  if (acceptorReceives) return "Only you";
  if (inviterReceives) return "Only your partner";
  return "Neither party";
}

/** One row of the acceptor's disclosure ledger: the value renders in the data
 * voice, `muted` in the empty-state voice, `value` may be a multi-line list (the
 * per-key matched-on rows). `shareBar` marks the row as one of the headline
 * disclosure facts the narrow viewport's condensed "What you will share" bar
 * keeps -- declared here by the producer, so a relabel can never silently drop
 * a row from that trust surface. `info` is the row's own heading explanation,
 * where the shared one does not fit. */
interface AcceptorLedgerRow {
  label: string;
  value?: string | ReadonlyArray<string>;
  muted?: string;
  shareBar?: boolean;
  info?: string;
}

/** The forward-reference wording the pre-file send rows hold, before any file is
 * chosen and so before any metadata exists: the exact send set is not yet known,
 * so the row points ahead to the confirm-columns step rather than overclaiming a
 * count. Mirrors {@link InvitationTerms}'s pre-file outbound forward-reference. */
export const ACCEPTOR_SEND_FORWARD_REFERENCE =
  "Confirmed after you choose your file";

/** Whether the inviter receives the matched results, the one case in which the
 * acceptor's send row lists its row numbers for matched records and any
 * columns it marks to send. Otherwise the row reads as matching only: no
 * column is sent, whatever the acceptor's file holds, and the row numbers a
 * `psi` cascade, or a single-pass run whose inviter sends columns, still sends
 * the inviter count as matching (docs/spec/PROTOCOL.md). */
function inviterReceivesMatchedResults(summary: InvitationSummary): boolean {
  return summary.inviterReceivesOutput && summary.algorithm !== "psi-c";
}

/** The acceptor's outbound send row, keyed to the ledger's tense. `disclosure` is
 * the acceptor's OWN live disclosed column names ({@link disclosedColumnNames}
 * over its metadata) once a file exists -- the exact set core transmits -- each
 * isolated rather than escaped by {@link isolatedColumnName}: this row names the
 * same set the confirm-columns step's panel does, beside it on the one screen
 * where the operator decides what leaves the machine. Undefined before a file is
 * chosen (no metadata yet), where a run that sends columns holds the
 * invitation's forward-reference rather than a claim it cannot yet make. An
 * invitation declaring an empty `payload.receive` needs no file to state its
 * send: core refuses any column the acceptor states against it. */
function acceptorSendRow(
  label: string,
  summary: InvitationSummary,
  disclosure: ReadonlyArray<string> | undefined,
): AcceptorLedgerRow {
  // Whatever its tense, the outbound row is the share bar's headline fact --
  // what leaves (or left) this machine.
  if (!inviterReceivesMatchedResults(summary))
    return { label, muted: NOTHING_SENT_BUT_MATCHING, shareBar: true };
  const payload = summary.payload;
  if (
    disclosure === undefined &&
    payload?.receiveDeclared === true &&
    payload.receive.length === 0
  )
    return { label, value: matchedSendValue([]), shareBar: true };
  if (disclosure === undefined)
    return { label, muted: ACCEPTOR_SEND_FORWARD_REFERENCE, shareBar: true };
  return { label, value: matchedSendValue(disclosure), shareBar: true };
}

/** The step-3 ledger footer, swapped in on the columns step: local-only column
 * typing and cleaning, stated exactly as the mockup. */
export const ACCEPTOR_COLUMNS_LEDGER_FOOTER =
  "Column typing and cleaning stay on your device. Your partner sees matches, " +
  "never these settings.";

/** The ledger tag naming who proposed the terms, with the partner's
 * self-asserted name sanitized for display. */
export function acceptorLedgerTag(invitingParty: string): string {
  return `Proposed by ${invitingParty}`;
}

/** The acceptor's "You will receive" row, read from the invitation's result
 * direction and algorithm and from the inviter's send list. */
function acceptorReceiveRow(
  summary: InvitationSummary,
  received: ReadonlyArray<string>,
): AcceptorLedgerRow {
  const label = "You will receive";
  const countOnly = summary.algorithm === "psi-c";
  if (!summary.inviterSharesResult) {
    if (summary.inviterReceivesOutput)
      return {
        label,
        muted: countOnly
          ? ONLY_PARTNER_RECEIVES_COUNT
          : ONLY_PARTNER_RECEIVES_RESULTS,
      };
    return {
      label,
      muted: countOnly
        ? "Nothing - neither party receives the count"
        : "Nothing - neither party receives the matched results",
    };
  }
  if (countOnly) return { label, value: COUNT_ONLY_RECEIVE_ROW_VALUE };
  return {
    label,
    value:
      received.length > 0
        ? `Matched rows + ${received.join(", ")}`
        : "Matched rows",
  };
}

/**
 * The acceptor's disclosure ledger: the receive/matched-on/expiry/results/agreement/
 * transport rows read from the decoded invitation (every partner string sanitized by
 * {@link summarizeInvitation}), and the "You will send" row from the acceptor's OWN
 * metadata once a file exists. `metadata` is the acceptor's live column metadata from
 * the confirm-columns step onward; its disclosed set ({@link disclosedColumnNames}) is
 * exactly what core transmits, so the ledger cannot overclaim. Undefined on the
 * review/consent steps (no file yet), where the send row forward-references the
 * confirm-columns step unless the invitation requests no column. The proposal's non-send rows are read-only here, so they never
 * hold a spine-step reference.
 */
export function acceptorLedgerRows(
  terms: AcceptedInvitationTerms,
  howItRuns: string,
  metadata?: Metadata,
): Array<AcceptorLedgerRow> {
  const summary = summarizeInvitation(terms);
  // What the acceptor receives for matched records is the inviter's send set
  // (summary.payload.send), read from the terms' payload.send.
  const received = summary.payload?.send ?? [];
  const disclosure =
    metadata === undefined ? undefined : disclosedColumnNames(metadata);
  return [
    acceptorSendRow("You will send", summary, disclosure),
    acceptorReceiveRow(summary, received),
    acceptorMatchedOnRow(summary),
    {
      label: "Expires",
      value:
        summary.expires !== undefined
          ? dateTimeLabel(new Date(summary.expires))
          : "No expiry",
      shareBar: true,
    },
    {
      label: "Results go to",
      value: acceptorResultsGoTo(summary),
    },
    ...acceptorAgreementRows(summary),
    { label: "How it runs", value: howItRuns },
  ];
}

/** The most characters of a key's name the "Matched on" row shows, so names
 * the partner made long do not push the ledger's other rows away. The terms
 * panel shows each name to the summary's own bound. */
const LEDGER_KEY_NAME_MAX_LENGTH = 64;

/** One key of the "Matched on" row: its name, which the summary has already
 * made safe to display, then, unless the key is a built-in one, the fields it
 * matches on. The fields are never cut short: the partner wrote the name, and
 * only the fields say what the key uses. */
function matchedOnKeyText(key: InvitationSummary["linkageKeys"][number]) {
  const name = clipToRenderedCost(key.name, LEDGER_KEY_NAME_MAX_LENGTH);
  return key.builtIn ? name : `${name} (${keyMatchedFields(key)})`;
}

/** The per-key "Matched on" row. The number before each key is this page's. */
function acceptorMatchedOnRow(summary: InvitationSummary): AcceptorLedgerRow {
  return summary.linkageKeys.length > 0
    ? {
        label: "Matched on",
        value: summary.linkageKeys.map(
          (key, index) => `${index + 1}. ${matchedOnKeyText(key)}`,
        ),
        shareBar: true,
        info: PARTNER_NAMED_KEYS_INFO,
      }
    : { label: "Matched on", muted: "No keys", shareBar: true };
}

/** The Agreement row, present only when the invitation names an agreement. */
function acceptorAgreementRows(
  summary: InvitationSummary,
): Array<AcceptorLedgerRow> {
  return summary.legalAgreement !== undefined
    ? [{ label: "Agreement", value: summary.legalAgreement.reference }]
    : [];
}

/** What the invitation's terms give the inviter, the acceptor's partner, for
 * the settled ledger footer. */
export function acceptorPartnerResult(
  terms: AcceptedInvitationTerms,
): PartnerResult {
  return partnerResultOf({
    partnerReceives: terms.linkageTerms.output.expectsOutput,
    countOnly: terms.linkageTerms.algorithm === "psi-c",
  });
}

/** The invitation heading names the partner: the same sanitized identity the
 * ledger tag uses, so the two surfaces cannot disagree. An invitation whose terms
 * hold no identity displays as the absence marker rather than as a blank heading --
 * the inviter named nobody, which is a fact the acceptor is consenting under. */
export function invitingPartyName(terms: AcceptedInvitationTerms): string {
  return displayPartyIdentity(terms.linkageTerms.identity);
}

/** The settled ledger tag once the exchange completes, naming the partner it was
 * agreed with. The identity is already sanitized ({@link invitingPartyName}). */
export function acceptorDoneLedgerTag(invitingParty: string): string {
  return `Agreed with ${invitingParty}`;
}

/**
 * The acceptor's disclosure ledger after the exchange settles: the forward-looking
 * rows are relabelled past tense ("You sent", "You received", "Results went to"),
 * the expiry row drops (the invitation is consumed), and the receive row reports
 * what actually arrived -- the matched-row count, the size of the overlap a
 * count-only run reported, or that the terms withheld the result table. Every
 * partner string is sanitized by {@link summarizeInvitation}.
 *
 * `metadata` is the LAUNCHED metadata -- the frozen pair that actually ran -- so the
 * "You sent" row names the exact disclosed set ({@link disclosedColumnNames}) core
 * transmitted, isolated per name. A settled ledger always has a launched pair, so
 * unlike {@link acceptorLedgerRows} it is required here.
 */
export function acceptorDoneLedgerRows(
  terms: AcceptedInvitationTerms,
  outcome: LedgerOutcome,
  metadata: Metadata,
  howItRuns: string,
): Array<AcceptorLedgerRow> {
  const summary = summarizeInvitation(terms);
  const received = summary.payload?.send ?? [];
  const receivedSuffix = received.length > 0 ? ` + ${received.join(", ")}` : "";
  const receivedValue = settledReceiveValue(outcome, receivedSuffix);
  return [
    acceptorSendRow("You sent", summary, disclosedColumnNames(metadata)),
    // The expiry row is gone (the invitation is consumed), so the settled
    // condensed subset is what left, what arrived, and what matched.
    { label: "You received", value: receivedValue, shareBar: true },
    acceptorMatchedOnRow(summary),
    {
      label: "Results went to",
      value: acceptorResultsGoTo(summary),
    },
    ...acceptorAgreementRows(summary),
    { label: "How it runs", value: howItRuns },
  ];
}

/**
 * The consent gate the consent step submits through: {@link commitAcceptance}
 * returns the trimmed name to record only when the checkbox is checked AND a
 * non-empty name is given, else undefined. Never a reimplementation of that rule
 * -- the extensively-hardened gate stays the one authority, consulted here for
 * both the submit's disabled state and the handler's re-check.
 */
export function acceptorConsentName(input: {
  consented: boolean;
  name: string;
}): string | undefined {
  return commitAcceptance(input);
}

/** Whether the consent gate is satisfied -- the consent step's submit-disabled
 * predicate, derived from the same gate the handler re-checks. */
export function acceptorConsentReady(input: {
  consented: boolean;
  name: string;
}): boolean {
  return acceptorConsentName(input) !== undefined;
}

/**
 * What the consent step's name field says about a name the acceptance cannot
 * adopt: the field's own wording for the rule core holds the value to.
 */
export const ACCEPTOR_NAME_CONTROL_CHAR_PROBLEM =
  "Your name cannot contain control characters (a line break or a tab, for instance)";

/**
 * The same, for the second class core holds the value to: the nine Unicode
 * text-direction formatting characters. Its own wording, since the two rules
 * refuse different characters and an operator fixing one is not told about the
 * other.
 */
export const ACCEPTOR_NAME_TEXT_DIRECTION_PROBLEM =
  "Your name cannot contain text-direction characters (a right-to-left override, for instance)";

/**
 * The same, for the third class core holds the value to: private key material
 * ({@link holdsPrivateKeyMaterial}). Its own wording, for the reason the other
 * two have theirs -- and because the message must not echo any part of the
 * pasted value, naming the shape refused rather than quoting it back.
 */
export const ACCEPTOR_NAME_PRIVATE_KEY_PROBLEM =
  "Your name cannot contain a private key (a PEM key block, for instance)";

/**
 * The consent step's inline name problem, or undefined for a name this acceptance
 * can adopt. The committed name becomes the party `identity` of the terms the
 * acceptance derives, which are refused outright for a control character, a
 * text-direction character, and private key material (`deriveAcceptedLinkageTerms`),
 * so the field names it where the operator can still fix it rather than letting the
 * launch fail as an exchange the surface would attribute to the invitation or the
 * file.
 *
 * Read on the TRIMMED name, which is what the gate commits and what core sees. An
 * empty name is not reported here: that is the consent gate's own
 * refusal, raised at submit rather than at an operator who has not finished
 * typing.
 */
export function acceptorNameProblem(name: string): string | undefined {
  const trimmed = name.trim();
  if (TEXT_CONTROL_CHAR_PATTERN.test(trimmed))
    return ACCEPTOR_NAME_CONTROL_CHAR_PROBLEM;
  if (BIDI_CONTROL_PATTERN.test(trimmed))
    return ACCEPTOR_NAME_TEXT_DIRECTION_PROBLEM;
  if (holdsPrivateKeyMaterial(trimmed))
    return ACCEPTOR_NAME_PRIVATE_KEY_PROBLEM;
  return undefined;
}

/** The consent-step legal-agreement display: the three sanitized values plus
 * whether sanitization changed how any of them displays. */
export interface AcceptorLegalAgreementDisplay {
  /** Agreement identifier, sanitized for display. */
  reference: string;
  /** Stated purpose of the disclosure, sanitized for display; undefined when
   * the agreement states none. */
  purpose: string | undefined;
  /** Expiration date (ISO 8601, YYYY-MM-DD), sanitized for display; undefined
   * when the agreement states none. */
  expirationDate: string | undefined;
  /**
   * True when the displayed value does not match the authored value exactly:
   * sanitizeForDisplay escaped a code point outside plain ASCII or truncated a
   * long value in at least one of the three fields. The consent step then adds
   * a caveat so "check these against your signed agreement" does not overclaim
   * a visual match the escaping makes impossible.
   */
  alteredForDisplay: boolean;
}

/**
 * The legal-agreement values the consent step displays beside the attestation,
 * or undefined when the invitation attaches none. Display only -- no gate and no
 * comparison; the acceptor is invited to check the values against the signed
 * document, not to transcribe them. The three strings derive through
 * {@link summarizeInvitation}, the one sanitizing boundary, so they are
 * display-safe -- never the raw token values. `alteredForDisplay` compares each
 * against its raw counterpart, the one place the raw values are consulted, and
 * only for inequality -- no raw string is returned.
 */
export function acceptorLegalAgreementDisplay(
  terms: AcceptedInvitationTerms,
): AcceptorLegalAgreementDisplay | undefined {
  const sanitized = summarizeInvitation(terms).legalAgreement;
  const raw = terms.linkageTerms.legalAgreement;
  if (sanitized === undefined || raw === undefined) return undefined;
  return {
    reference: sanitized.reference,
    purpose: sanitized.purpose,
    expirationDate: sanitized.expirationDate,
    alteredForDisplay:
      sanitized.reference !== raw.reference ||
      sanitized.purpose !== raw.purpose ||
      sanitized.expirationDate !== raw.expirationDate,
  };
}

/** The connection endpoint an accepted invitation holds, narrowed from the token
 * by {@link prepareAcceptedInvitation}: a WebRTC signaling endpoint, or a file-drop
 * or SFTP endpoint on a console build. */
type AcceptEndpoint = AcceptableInvitation["endpoint"];

/** The accurate title for a console accept whose endpoint the console cannot run,
 * pointing the operator at where it CAN run. */
export const ACCEPT_UNSUPPORTED_TITLE = "This console cannot run this exchange";

/** The accurate unsupported-accept copy for a console build: a WebRTC accept
 * needs a coordination server address the console can hold, and a file-drop
 * accept needs a shared folder mounted on the console. */
interface AcceptUnsupported {
  title: string;
  message: string;
}

/** Whether a file-drop endpoint holds the split inbound/outbound pair rather than
 * a single shared directory, compared with the console's own provisioning. A
 * file-drop accept takes its directories from the console's mounts, already
 * oriented from THIS party's side, never from the partner's endpoint locator --
 * so a split accept needs no mirror swap, only two mounts to run over.
 *
 * An endpoint naming no directory at all is treated as the single-shared-folder
 * shape: the locator only decides which SHAPE the two sides agreed on, and no
 * named pair is a shared folder. */
function isSplitDirectoryFiledrop(endpoint: AcceptEndpoint): boolean {
  return endpoint.channel === "filedrop" && endpoint.inboundPath !== undefined;
}

/**
 * The console's rendezvous provisioning, as the accept gate reads it: whether a
 * mount resolves at all, whether it is a split pair, and the console's own reason
 * when a filedrop exchange cannot run as provisioned, and whether the console
 * runs on Windows, where no folder is mounted. The shape the browser client
 * reports, narrowed to what this decision needs.
 */
interface AcceptRendezvous {
  configured: boolean;
  split?: boolean;
  problem?: string;
  onWindows?: boolean;
}

/**
 * The unsupported-accept state for a console build, or undefined when the console
 * can run the accepted endpoint: a WebRTC endpoint whose coordination server the
 * console can reach, any SFTP endpoint, which the operator's own connection
 * runs, and a file-drop endpoint on a console with a shared folder mounted. The
 * caller consults this only on a console build; off the console every admitted
 * endpoint runs in the browser.
 *
 * A file-drop accept whose folders are not the kind the invitation names is not
 * refused here: {@link acceptFoldersMismatch} warns of it.
 */
export function acceptUnsupported(
  endpoint: AcceptEndpoint,
  rendezvous: AcceptRendezvous,
): AcceptUnsupported | undefined {
  if (endpoint.channel === "webrtc")
    return acceptedSignalingServer(endpoint, null) === undefined
      ? {
          title: ACCEPT_UNSUPPORTED_TITLE,
          message:
            "This invitation names a coordination server that is not at an " +
            "address this console can connect to. Ask your partner to send a " +
            "new invitation through a different coordination server, such as " +
            "the Alcove web app's.",
        }
      : undefined;
  // An SFTP accept runs on the connection the operator sets up, which the
  // invitation only pre-fills, so it needs no `JOB_RENDEZVOUS_DIR` and no
  // shape of the invitation's.
  if (endpoint.channel === "sftp") return undefined;
  const split = isSplitDirectoryFiledrop(endpoint);
  if (!rendezvous.configured)
    return {
      title: ACCEPT_UNSUPPORTED_TITLE,
      // The console's own reason wins where it has one: a pair of mounts the
      // console refuses reports itself unconfigured, and the generic
      // mount sentence would send an operator who already
      // mounted two folders to add a third.
      message:
        rendezvous.problem ??
        (split
          ? "This invitation runs over separate inbound and outbound folders, but " +
            "this console has no shared folders. Start the console again with " +
            "the folder your partner writes into mounted at " +
            `${CONSOLE_MOUNT_POINTS.sharedFolder} and the one you write into ` +
            `at ${CONSOLE_MOUNT_POINTS.outboundSharedFolder}.`
          : "This invitation runs over a shared folder, but this console has no " +
            "shared folder. Start the console again with a folder both parties " +
            `can reach mounted at ${CONSOLE_MOUNT_POINTS.sharedFolder}.`),
    };
  return undefined;
}

/** The title of {@link acceptFoldersMismatch}'s warning. */
export const ACCEPT_FOLDERS_MISMATCH_TITLE =
  "This console's folders cannot meet your partner's";

/**
 * The warning for a console file-drop accept whose mounted folders are not the
 * kind the invitation names, or undefined where they are: one shared folder
 * cannot meet a partner who reads from one folder and writes to another, nor
 * two folders a partner using one. The accept still runs on the console's own
 * folders; the warning names the mount or the invitation that would meet. Two
 * folders against one are refused by `alcove accept` unless the invitation
 * keeps its exchange files (`inviterRetainsFiles`), and the warning says so.
 */
export function acceptFoldersMismatch(
  endpoint: AcceptEndpoint,
  rendezvous: AcceptRendezvous,
  inviterRetainsFiles: boolean,
): AcceptUnsupported | undefined {
  if (endpoint.channel !== "filedrop" || !rendezvous.configured)
    return undefined;
  const split = isSplitDirectoryFiledrop(endpoint);
  if (split && rendezvous.split !== true)
    return {
      title: ACCEPT_FOLDERS_MISMATCH_TITLE,
      message:
        "Your partner reads from one folder and writes to another, and this " +
        "console has one shared folder. Start the console again with " +
        (rendezvous.onWindows === true
          ? "JOB_RENDEZVOUS_DIR set to the folder your partner writes into " +
            "and JOB_RENDEZVOUS_OUTBOUND_DIR set to the one you write into"
          : "the folder you write into mounted at " +
            CONSOLE_MOUNT_POINTS.outboundSharedFolder) +
        ", or ask your partner for an invitation over one shared folder.",
    };
  if (!split && rendezvous.split === true)
    return {
      title: ACCEPT_FOLDERS_MISMATCH_TITLE,
      message: inviterRetainsFiles
        ? "Your partner uses one folder for both directions, and this " +
          "console has separate inbound and outbound folders. Ask your " +
          "partner for an invitation over separate folders."
        : "Your partner uses one folder for both directions and does not " +
          "keep its exchange files, so starting on this console's separate " +
          "inbound and outbound folders will be refused. Start the console " +
          "again without " +
          (rendezvous.onWindows === true
            ? "JOB_RENDEZVOUS_OUTBOUND_DIR set"
            : "the outbound folder " +
              `(${CONSOLE_MOUNT_POINTS.outboundSharedFolder})`) +
          " to use one shared folder, or ask your partner for an invitation " +
          "over separate folders.",
    };
  return undefined;
}

/** Whether a console accept runs as a server job: a console build
 * accepting a file-drop endpoint (against the mounted shared directory), an SFTP
 * endpoint (against the operator-authored server) or a WebRTC endpoint (through
 * the invitation's coordination server) runs the exchange through the
 * command-line tool, not in the browser. Every other admitted accept runs the live
 * exchange in this browser. The switch has no default, so a widened channel union
 * fails to build here until it is vetted.
 *
 * @internal exported for the unit test */
export function acceptorRunsAsServerJob(
  endpoint: AcceptEndpoint,
  consoleBuild: boolean,
): boolean {
  if (!consoleBuild) return false;
  switch (endpoint.channel) {
    case "filedrop":
    case "sftp":
    case "webrtc":
      return true;
  }
}

/** The ledger's "How it runs" phrasing for an accepted endpoint. A console
 * accept runs in the command-line tool, against the shared directory, the
 * partner-named SFTP server, or the invitation's coordination server; every
 * other admitted accept runs the live exchange in this browser. */
export function acceptorHowItRunsLabel(
  endpoint: AcceptEndpoint,
  consoleBuild: boolean,
): string {
  if (!acceptorRunsAsServerJob(endpoint, consoleBuild))
    return TRANSPORT_LEDGER_LABELS.browser;
  return TRANSPORT_LEDGER_LABELS[endpoint.channel];
}

/**
 * The launched run's top-bar transport note for an accepted endpoint: the short
 * label naming where the exchange runs, reusing the inviter's share/save top-bar
 * terminology so the two seats read alike. A console server-job accept names its
 * transport ("SFTP", "Shared folder" or "WebRTC"); every browser-run accept
 * reads "Browser".
 */
export function acceptorTransportNote(
  endpoint: AcceptEndpoint,
  consoleBuild: boolean,
): string {
  if (!acceptorRunsAsServerJob(endpoint, consoleBuild))
    return TRANSPORT_RAIL_NOTES.browser;
  return TRANSPORT_RAIL_NOTES[endpoint.channel];
}

/**
 * What the console's accept page shows over an `alcove.yaml` kept in the
 * working folder: the CLI's own account, from its review line, of what
 * accepting would change in that file and which of its settings govern the
 * runs (docs/spec/CLI_STDOUT_LINES.md, The invitation review line). Read at render
 * from the reviewed invitation, so no copy of it can go stale; nothing here
 * works out a setting the CLI did not state.
 */

import {
  COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import { CONFIG_SETTING_PROBLEM_TEXT } from "@alcove/cli-contract";

import { keptSettingValue } from "./keptConfigurationSettingsModel";

import type {
  ReviewedKeptConfiguration,
  ReviewedKeptSetting,
  ReviewedRetainModeSetting,
} from "@alcove/cli-contract";
import type { AcceptableInvitation } from "@psi/acceptInvitation";
import type { WorkingFolderSettingsAnswer } from "@psi/jobClient/workingFolderSettingsClient";

/** A run of text, or a value the page shows as code: a fingerprint, a url,
 * a path, a column name, a setting's own name. */
export type KeptReviewSegment = string | { code: string };

/** One line of the account, its segments in order. */
export type KeptReviewLine = ReadonlyArray<KeptReviewSegment>;

/** The account: what accepting changes, and the settings of the kept file
 * that govern the runs over it. */
export interface KeptConfigurationReview {
  changes: ReadonlyArray<KeptReviewLine>;
  governing: ReadonlyArray<KeptReviewLine>;
}

/** Whether the CLI's review on the page is of the kept `alcove.yaml` as it
 * is: `current`; `asking` while the console reviews the invitation again,
 * after the page made a signing key; or `unanswered` where that review did
 * not complete. */
export type KeptFileReviewState = "current" | "asking" | "unanswered";

/** The CLI's account of the kept `alcove.yaml` an accepted `invitation`
 * would be taken into, or undefined where the working folder keeps none
 * and the page's own choices apply. */
export function keptConfigurationOf(
  invitation: AcceptableInvitation,
): ReviewedKeptConfiguration | undefined {
  return invitation.source === "reviewed"
    ? invitation.keptConfiguration
    : undefined;
}

/** Which of the accept page's own controls it offers for `invitation`: none
 * of those a kept `alcove.yaml` overrides, so no control is offered that the
 * run then ignores. */
export interface AcceptorOfferedControls {
  /** The consent step's name field, sent as `--identity`. */
  name: boolean;
  /** The terms' duplicate-matching control, sent as `--deduplicate`. */
  duplicateMatching: boolean;
  /** The column grid, its remap and reset, and the verdict over them. */
  columns: boolean;
  /** The cleaning tab. */
  cleaning: boolean;
  /** The review step's Allowed relays field and its marks on the terms. */
  allowedRelays: boolean;
  /** The file-handling card: retain mode and the toggles beside it. */
  fileHandling: boolean;
  /** The receipts and record-keeping card: signing mode and retention. */
  receipts: boolean;
}

/** The controls the accept page offers for `invitation`
 * ({@link AcceptorOfferedControls}). */
export function acceptorOfferedControls(
  invitation: AcceptableInvitation,
): AcceptorOfferedControls {
  const offered = keptConfigurationOf(invitation) === undefined;
  return {
    name: offered,
    duplicateMatching: offered,
    columns: offered,
    cleaning: offered,
    allowedRelays: offered,
    fileHandling: offered,
    receipts: offered,
  };
}

/** The name the console's `alcove accept` takes as `--identity` for
 * `invitation`: the committed `name` where the page offers the name field,
 * and none over a kept `alcove.yaml`, whose `linkage_terms.identity` the
 * CLI uses. */
export function acceptorSentIdentity(
  invitation: AcceptableInvitation,
  name: string,
): string | undefined {
  return acceptorOfferedControls(invitation).name ? name : undefined;
}

/** The heading over the account. */
export const KEPT_CONFIGURATION_TITLE =
  "Accepting uses the alcove.yaml in your working folder";

/** The account's opening, saying why the page offers fewer choices. */
export const KEPT_CONFIGURATION_INTRO =
  "Your working folder already holds an alcove.yaml. Accepting takes this " +
  "invitation into that file, and every run over it uses the file's own " +
  "settings, so this page does not offer choices for your name, duplicate " +
  "matching, columns, allowed relays, file handling, or record keeping. It " +
  "offers signed receipts only where your partner signs them and your " +
  "alcove.yaml does not.";

/** What the consent step shows in place of the name field. */
export const KEPT_CONFIGURATION_NAME_NOTE =
  "Your name in these terms is the one your alcove.yaml states, under " +
  "linkage_terms.identity.";

/** The consent step's lead-in where the kept file's identity was read, so the
 * key is not named twice. */
export const KEPT_CONFIGURATION_NAME_STATED =
  "Your name in these terms is the one your alcove.yaml states:";

const KEPT_IDENTITY_KEY = "linkage_terms.identity";
const KEPT_DEDUPLICATE_KEY = "linkage_terms.deduplicate";

function keptTermsLine(
  answer: WorkingFolderSettingsAnswer | undefined,
  key: string,
): KeptReviewLine | undefined {
  if (answer?.kind !== "shown") return undefined;
  const setting = answer.settings.find((entry) => entry.key === key);
  const problems = (setting?.problems ?? []).map(
    (problem) => `Problem: ${CONFIG_SETTING_PROBLEM_TEXT[problem]}`,
  );
  return [
    { code: key },
    ": ",
    { code: setting === undefined ? "not set" : keptSettingValue(setting) },
    ...(problems.length === 0 ? [] : [` ${problems.join(" ")}`]),
  ];
}

/**
 * The kept file's `linkage_terms.identity`, read-only, as `alcove config
 * show` lists it in `answer`: its name, its value, and any problem the
 * command found with it. Undefined where the page holds no listing of the
 * file.
 */
export function keptIdentityLine(
  answer: WorkingFolderSettingsAnswer | undefined,
): KeptReviewLine | undefined {
  return keptTermsLine(answer, KEPT_IDENTITY_KEY);
}

/** The kept file's `linkage_terms.identity` and `linkage_terms.deduplicate`
 * lines, as {@link keptIdentityLine} gives each; none where the page holds no
 * listing of the file. */
export function keptTermsLines(
  answer: WorkingFolderSettingsAnswer | undefined,
): Array<KeptReviewLine> {
  return [KEPT_IDENTITY_KEY, KEPT_DEDUPLICATE_KEY].flatMap((key) => {
    const line = keptTermsLine(answer, key);
    return line === undefined ? [] : [line];
  });
}

/** How to use the page's own choices instead. */
export const KEPT_CONFIGURATION_REMEDY =
  "To set these on this page instead, move alcove.yaml and .alcove.key out " +
  "of your working folder, then open the invitation again.";

/** The consent the page asks for over a kept `alcove.yaml`, which covers
 * the changes the account lists. */
export const KEPT_CONFIGURATION_CONSENT =
  "I have reviewed the terms my partner proposed and the changes to my " +
  "alcove.yaml, and I consent to this exchange";

const KEPT_SETTING_LABELS: Record<ReviewedKeptSetting["setting"], string> = {
  sftpServer: "SFTP server",
  folder: "Folder",
  sftpRelay: "SFTP relay",
  coordinationServer: "Coordination server",
};

function listed(values: ReadonlyArray<string>): Array<KeptReviewSegment> {
  return values.flatMap((value, index) =>
    index === 0 ? [{ code: value }] : [", ", { code: value }],
  );
}

function secretLine(kept: ReviewedKeptConfiguration): KeptReviewLine {
  const opening =
    kept.secret === "replaced"
      ? "The shared secret your key holds is replaced with this invitation's."
      : "This invitation's shared secret is saved as your key.";
  return kept.secretExpires === undefined
    ? [opening]
    : [`${opening} It expires `, { code: kept.secretExpires }, "."];
}

function retainModeLine(
  settings: ReadonlyArray<ReviewedRetainModeSetting>,
): KeptReviewLine {
  return [
    settings.length === 1
      ? "This file-handling setting is turned on, as the invitation asks: "
      : "These file-handling settings are turned on, as the invitation asks: ",
    ...listed(settings),
    ".",
  ];
}

function changeLines(kept: ReviewedKeptConfiguration): Array<KeptReviewLine> {
  const lines: Array<KeptReviewLine> = [secretLine(kept)];
  if (kept.partnerPinReplaced !== undefined)
    lines.push([
      "The partner signing fingerprint your alcove.yaml pins, ",
      { code: kept.partnerPinReplaced.pinned },
      ", is replaced with this invitation's, ",
      { code: kept.partnerPinReplaced.invitation },
      ".",
    ]);
  if (kept.partnerPinWritten !== undefined)
    lines.push([
      "Your alcove.yaml pins this invitation's partner signing fingerprint, ",
      { code: kept.partnerPinWritten },
      ".",
    ]);
  if (kept.setsCertificateSigning !== undefined)
    lines.push([
      "Signed receipts are turned on, with the signing key file ",
      { code: kept.setsCertificateSigning.identityFile },
      ".",
    ]);
  if (kept.invitationRelay === "set")
    lines.push(["The relay this invitation names is recorded in the file."]);
  if (kept.invitationRelay === "removed")
    lines.push([
      "The relay the file recorded from an earlier invitation is removed, " +
        "since this invitation names none.",
    ]);
  if (kept.retainModeSettings !== undefined && kept.retainModeSettings.length)
    lines.push(retainModeLine(kept.retainModeSettings));
  if (kept.recordsPartnerDeduplicate !== undefined)
    lines.push([
      "The file records the duplicate-matching setting this invitation states.",
    ]);
  return lines;
}

/** What follows a relay's url where the allowed relays leave it out. */
export const LEFT_OUT_BY_ALLOWED_RELAYS =
  " is left out by these allowed relays.";

function allowedRelayLines(
  kept: ReviewedKeptConfiguration,
): Array<KeptReviewLine> {
  if (kept.allowedRelays === undefined)
    return [
      ["Allowed relays: the file sets none, so a run may use any relay."],
    ];
  const lines: Array<KeptReviewLine> = [
    kept.allowedRelays.length === 0
      ? ["Allowed relays: the file's list is empty, so a run uses no relay."]
      : [
          "Allowed relays: ",
          ...listed(
            kept.allowedRelays.map((entry) => sanitizeForDisplay(entry)),
          ),
          ".",
        ],
  ];
  for (const relay of kept.relayAllowances ?? [])
    lines.push([
      "This invitation's relay ",
      { code: sanitizeForDisplay(relay.url) },
      relay.allowed
        ? " is kept by these allowed relays."
        : LEFT_OUT_BY_ALLOWED_RELAYS,
    ]);
  return lines;
}

/** The columns step's opening over a kept `alcove.yaml`. */
export const KEPT_COLUMNS_INTRO =
  "Your alcove.yaml decides what each column is, how it is cleaned, and " +
  "which columns are sent, as the review of this invitation showed.";

/** What the kept `alcove.yaml` sends, as the columns step shows it. */
export function keptColumnsReviewLine(
  kept: ReviewedKeptConfiguration,
): KeptReviewLine {
  return columnsLine(kept);
}

function columnsLine(kept: ReviewedKeptConfiguration): KeptReviewLine {
  if (kept.columnsSent === undefined)
    return [
      "Columns sent: the file declares no columns, so your data file decides them.",
    ];
  if (kept.columnsSent.length === 0)
    return ["Columns sent: none. Your columns are used only to find matches."];
  return [
    "Columns sent to your partner for each matched row: ",
    ...listed(kept.columnsSent),
    ".",
  ];
}

/** What the file does about receipts once the invitation is accepted. */
function signingLine(
  kept: ReviewedKeptConfiguration,
  state: KeptFileReviewState,
): KeptReviewLine {
  if (state !== "current")
    return ["Receipts: not checked since your signing key was made."];
  const signs =
    kept.setsCertificateSigning ??
    (kept.signing.mode === "certificate" ? kept.signing : undefined);
  if (signs === undefined)
    return ["Receipts: none, only the ordinary unsigned record."];
  return signs.identityFile === undefined
    ? ["Receipts: a signed receipt both parties and an auditor can check."]
    : [
        "Receipts: a signed receipt both parties and an auditor can " +
          "check, signed with the signing key file ",
        { code: signs.identityFile },
        ".",
      ];
}

function governingLines(
  kept: ReviewedKeptConfiguration,
  state: KeptFileReviewState,
): Array<KeptReviewLine> {
  return [
    ...allowedRelayLines(kept),
    columnsLine(kept),
    signingLine(kept, state),
    ...kept.keptSettings.map(
      ({ setting, invitation, kept: own }): KeptReviewLine => [
        `${KEPT_SETTING_LABELS[setting]}: the file keeps `,
        {
          code: sanitizeForDisplay(own, {
            maxLength: COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
          }),
        },
        " over this invitation's ",
        {
          code: sanitizeForDisplay(invitation, {
            maxLength: COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
          }),
        },
        ".",
      ],
    ),
  ];
}

/** The account the page shows of `kept`, line for line as the CLI stated
 * it, except what it stated of receipts where `state` is not `current`. The
 * CLI states an address or a folder unescaped, so each is escaped here. */
export function keptConfigurationReview(
  kept: ReviewedKeptConfiguration,
  state: KeptFileReviewState = "current",
): KeptConfigurationReview {
  return { changes: changeLines(kept), governing: governingLines(kept, state) };
}

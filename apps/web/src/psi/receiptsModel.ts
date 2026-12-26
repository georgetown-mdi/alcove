import {
  MAX_TEXT_LENGTH,
  reasonTermsCannotStateIdentity,
} from "@alcove/linkage-terms/linkageTermsSchema";
import {
  renderOperatorSuppliedText,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import { MAX_TOKEN_MAX_AGE_DAYS } from "@alcove/connection-settings/connection";
import { operatorSuppliedText } from "@alcove/untrusted-text/operatorSuppliedText";
import { redactAndDisplayPartyIdentity } from "@alcove/core/records/partyIdentityDisplay";

import {
  IDENTITY_NAME_PLACEHOLDER,
  SECRETS_FOLDER_PLACEHOLDER,
  SIGNING_FOLDER_PLACEHOLDER,
  WINDOWS_SECRETS_FOLDER_PLACEHOLDER,
  WINDOWS_SIGNING_FOLDER_PLACEHOLDER,
  buildImageReference,
  workingFolderCommand,
} from "@alcove/printed-run-commands/dockerRunCommand";
import {
  NOTE_CONTROL_CHAR_PATTERN,
  SIGNING_CERTIFICATE_FILE_NAME,
  SIGNING_IDENTITY_FILE_NAME,
} from "@alcove/console-job-api/intentSchemas";

import {
  powerShellJoinCommand,
  shellJoinCommand,
} from "@alcove/printed-run-commands/commandLineQuoting";
import { SIGNING_FOLDER_MOUNT_POINT } from "@alcove/printed-run-commands/containerMountPoints";

import { alcoveVersion } from "@utils/clientConfig";

import { OPT_IN_TOKEN_MAX_AGE_DAYS, maxAgeDaysError } from "./tokenMaxAge";

import type {
  JobRendezvousConfig,
  SigningFolderIdentity,
} from "./jobClient/workInputClient";
import type {
  JobSigningChoice,
  JobSigningIdentityLocation,
} from "@alcove/console-job-api/intentSchemas";
import type { SigningMode } from "@alcove/core/config/signing";
import type { WorkingFolderCommandLines } from "@alcove/printed-run-commands/dockerRunCommand";

/**
 * The pure model behind the console's "Receipts and record keeping" card:
 * whether this exchange signs a certificate receipt, whose fingerprint it
 * pins, the retention note filed with the exchange record, and how long the
 * shared secret the run keeps in its key file stays usable. No React and no
 * I/O.
 *
 * The fingerprint shape and note length ceiling are core's own constants; the
 * note's control-character refusal is the console's own job-intent rule
 * ({@link NOTE_CONTROL_CHAR_PATTERN}, `@alcove/console-job-api/intentSchemas`),
 * read from the same module as the server schema that enforces it.
 *
 * Regenerating the signing identity is a command-line action, not offered
 * here ({@link identityRegenerationNotice}). The identity is at the console's
 * default place, in the working folder or, where the console reports one, the
 * signing folder ({@link SigningFolderIdentity}); in a file the opened
 * `alcove.yaml` names in either; or in a file the operator picked in the
 * secrets mount. A signing identity bound to a
 * party name other than the one the agreed terms state is refused before the
 * launch, at the control that starts the exchange
 * ({@link signingIdentityDivergence}).
 */

/** The operator's authored receipt and record-keeping choices for one exchange. */
export interface ReceiptsDraft {
  mode: SigningMode;
  /**
   * This party's own fingerprint, once the console has created-or-loaded the
   * signing identity and reported it. Not an input: it is the value the
   * operator shares, held here so the card can show it and the run gate can
   * tell an identity that exists from one that does not.
   */
  ownFingerprint?: string;
  /**
   * The party name the resolved signing identity is bound to, as the console's
   * answer states it. Not an input either, and present only beside
   * {@link ownFingerprint}: a reused identity holds the name bound when it was
   * created, so this is the value the pre-launch divergence statement compares
   * with the run's agreed terms ({@link signingIdentityDivergence}).
   */
  boundIdentity?: string;
  /** The retention/disposition note as raw field text; blank means no note. */
  retentionDisposition: string;
  /** Whether the operator set a maximum age for the shared secret. */
  maxAgeEnabled: boolean;
  /** The maximum age in days as the number input reports it: a string when
   * cleared or mid-edit, so an invalid entry blocks the run rather than
   * turning into no bound ({@link maxAgeDaysError}). Read only while
   * {@link maxAgeEnabled} is on. */
  maxAgeDays: number | string;
  /**
   * Where this party's signing identity is kept, as a locator picked in the
   * console's secrets browse or taken from the opened `alcove.yaml`. Absent is
   * the console's default, created there on demand. A locator, never a path.
   */
  identityLocation?: JobSigningIdentityLocation;
}

/**
 * The partner fingerprint a run already holds, and where it comes from: the
 * inviter's fingerprint an accepted invitation states, which `alcove accept`
 * writes, or the `signing.partner_fingerprint` of the opened `alcove.yaml`
 * the run is composed from. Derived where the card renders, from that source,
 * never kept in the draft.
 */
export interface ReceiptsPartnerFingerprint {
  fingerprint: string;
  source: "invitation" | "configuration";
}

/** The partner fingerprint accepting an invitation puts in place: the
 * inviter's, where the invitation states one. */
export function invitationPartnerFingerprint(
  inviterSigningFingerprint: string | undefined,
): ReceiptsPartnerFingerprint | undefined {
  return inviterSigningFingerprint === undefined
    ? undefined
    : { fingerprint: inviterSigningFingerprint, source: "invitation" };
}

/**
 * The card's starting state: no receipt signed, no retention note, no maximum
 * age -- the behaviour an exchange has without the card. An untouched draft
 * composes the same config as an exchange that never used it.
 */
export const RECEIPTS_DEFAULT: ReceiptsDraft = {
  mode: "none",
  retentionDisposition: "",
  maxAgeEnabled: false,
  maxAgeDays: OPT_IN_TOKEN_MAX_AGE_DAYS,
};

/**
 * The draft with one field set. Clearing certificate mode also drops this
 * party's resolved fingerprint and the name it is bound to, so a later return
 * to certificate mode re-asks the console rather than showing a stale value --
 * the identity file lives in a mount the operator can edit between visits.
 * Changing the identity's LOCATION drops both for the same reason and a
 * sharper one: a fingerprint read at one location says nothing about the key at
 * another, and showing either beside the new location would misreport which key
 * signs and whose name it holds.
 */
export function receiptsWithField<TField extends keyof ReceiptsDraft>(
  draft: ReceiptsDraft,
  field: TField,
  value: ReceiptsDraft[TField],
): ReceiptsDraft {
  const changed: ReceiptsDraft = { ...draft, [field]: value };
  if (field !== "identityLocation" && changed.mode === "certificate")
    return changed;
  return receiptsWithoutResolvedIdentity(changed);
}

/** The draft as it stands before the console has read a signing key: no
 * fingerprint and no bound name. */
export function receiptsWithoutResolvedIdentity(
  draft: ReceiptsDraft,
): ReceiptsDraft {
  const { ownFingerprint: _fingerprint, boundIdentity: _name, ...rest } = draft;
  return rest;
}

/**
 * The draft with this party's resolved fingerprint and the name its identity is
 * bound to. Both come from one answer of the console and are set together, so
 * the name compared with the run is never one from an earlier answer.
 */
export function receiptsWithResolvedIdentity(
  draft: ReceiptsDraft,
  fingerprint: string,
  boundIdentity: string,
): ReceiptsDraft {
  return {
    ...receiptsWithField(draft, "ownFingerprint", fingerprint),
    boundIdentity,
  };
}

/** The heading of the receipts card's control for where the signing identity
 * is kept, as labelled. */
export const SIGNING_IDENTITY_LOCATION_HEADING =
  "Where your signing key is kept";

/**
 * The signing identity's location as the console names it to the operator: the
 * mount id and the segments they picked, joined for display, or the default
 * folder's own words. Never a container path -- the browser holds a locator and
 * shows exactly that.
 */
export const IDENTITY_DEFAULT_LOCATION_LABEL = "Your working folder (default)";

/** The folder of this party's default signing key as the console reports it,
 * for display: a path of the operator's own machine, so shown as it is. */
export function signingKeyFolderShown(folder: string): string {
  return renderOperatorSuppliedText(operatorSuppliedText(folder));
}

/** Where the default signing key is, outside the working folder: its file and
 * its folder. */
export function signingFolderKeyPlace({
  folder,
  fileName,
}: Pick<SigningFolderIdentity, "folder" | "fileName">): string {
  return `${sanitizeForDisplay(fileName)} in ${signingKeyFolderShown(folder)}`;
}

/** The working folder's own signing key file, as a sentence names it. */
export const WORKING_FOLDER_KEY_PLACE = `${SIGNING_IDENTITY_FILE_NAME} in your working folder`;

/**
 * The location in use as one displayable line, every part of a path escaped:
 * a segment is a name the mount browse admits, which can hold a text-direction
 * override. With no location, the default: `account` where the console reports
 * the key in the signing folder.
 */
export function identityLocationLabel(
  location: JobSigningIdentityLocation | undefined,
  account?: SigningFolderIdentity,
): string {
  if (location === undefined)
    return account === undefined
      ? IDENTITY_DEFAULT_LOCATION_LABEL
      : `${signingFolderKeyPlace(account)} (default)`;
  if (location.mount === "workingFolder") return WORKING_FOLDER_KEY_PLACE;
  if (location.mount === "signingFolder")
    return signingFolderKeyPlace({
      folder: account?.folder ?? SIGNING_FOLDER_MOUNT_POINT,
      fileName: location.subPath.join("/"),
    });
  return [location.mount, ...location.subPath]
    .map((segment) => sanitizeForDisplay(segment))
    .join(" / ");
}

/** The subset of a job intent this card contributes. Each field is present
 * only when the operator authored it, so an untouched draft emits the same
 * fields as an exchange that never used the card. */
export interface ReceiptsIntentFields {
  signing?: JobSigningChoice;
  retentionDisposition?: string;
  tokenMaxAgeDays?: number;
}

/**
 * The fields a draft contributes to a job intent.
 *
 * A `signing` block is emitted only for `certificate`: `none` is the absent
 * block the CLI already treats as "sign nothing".
 *
 * No partner fingerprint is emitted: one already in place stays where it is
 * ({@link ReceiptsPartnerFingerprint}). The retention note is trimmed and
 * dropped when blank, so a field the operator left alone contributes no key.
 * The maximum age is emitted only while it is on and valid; an invalid one is
 * a problem that blocks the run ({@link receiptsProblems}), never a run with
 * no bound.
 */
export function receiptsIntentFields(
  draft: ReceiptsDraft,
): ReceiptsIntentFields {
  const note = draft.retentionDisposition.trim();
  const maxAgeDays = draftMaxAgeDays(draft);
  return {
    ...(draft.mode === "certificate"
      ? {
          signing: {
            mode: "certificate" as const,
            ...(draft.identityLocation !== undefined
              ? { identityLocation: draft.identityLocation }
              : {}),
          },
        }
      : {}),
    ...(note !== "" ? { retentionDisposition: note } : {}),
    ...(maxAgeDays !== undefined ? { tokenMaxAgeDays: maxAgeDays } : {}),
  };
}

/** The draft's maximum age in days, or undefined when it is off or invalid. */
function draftMaxAgeDays(draft: ReceiptsDraft): number | undefined {
  if (!draft.maxAgeEnabled || typeof draft.maxAgeDays !== "number")
    return undefined;
  return maxAgeDaysError(draft.maxAgeDays) === undefined
    ? draft.maxAgeDays
    : undefined;
}

/**
 * What the card states about the partner fingerprint this run holds: the
 * fingerprint and where it comes from, or the first-contact state plainly
 * where it holds none. Shown under certificate mode only, where a partner
 * fingerprint decides anything. The value is escaped for display like every
 * value the card shows from a file or an invitation.
 */
export function partnerFingerprintStatement(
  draft: ReceiptsDraft,
  partner: ReceiptsPartnerFingerprint | undefined,
): string | undefined {
  if (draft.mode !== "certificate") return undefined;
  if (partner === undefined)
    return (
      "None yet. The first exchange accepts the signing key your " +
      "partner signs with and shows you its fingerprint."
    );
  const where =
    partner.source === "invitation"
      ? "From the invitation"
      : "From alcove.yaml (signing.partner_fingerprint)";
  return (
    `${where}: ${sanitizeForDisplay(partner.fingerprint)}. The exchange ` +
    "accepts only this signing key from your partner."
  );
}

/**
 * What a divergence costs this run, stated the same way on both branches of
 * {@link signingIdentityDivergence} so the remedy is the only thing that
 * differs between them. The CLI's own refusal states the same fact
 * (`assertIdentityMatchesAgreedTerms`,
 * `packages/party-files/src/signingIdentityDivergence.ts`).
 */
const DIVERGENCE_CONSEQUENCE =
  "Your partner checks a receipt against the name in the agreed terms and " +
  "rejects one signed under any other, so this run is refused before it " +
  "connects.";

/** The `alcove signing fingerprint` flags that write the identity file. */
const IDENTITY_WRITING_ARGS: ReadonlySet<string> = new Set([
  "--identity",
  "--force",
  "--upgrade",
]);

/** The placeholder a command names for the identity file the operator picked
 * in their secrets folder. */
const PICKED_IDENTITY_FILE_PLACEHOLDER = `${SECRETS_FOLDER_PLACEHOLDER}/FILE`;

/** Which signing identity a command or a sentence is about: `location`, or the
 * console's default where absent, which `account` places where the console
 * reports it in the signing folder. */
export interface SigningKeyInUse {
  location?: JobSigningIdentityLocation;
  account?: SigningFolderIdentity;
  onWindows: boolean;
}

/** The identity `draft` signs with on the console `report` describes. */
export function signingKeyInUse(
  { identityLocation }: Pick<ReceiptsDraft, "identityLocation">,
  report: JobRendezvousConfig | undefined,
): SigningKeyInUse {
  return {
    ...(identityLocation !== undefined ? { location: identityLocation } : {}),
    ...(report?.signingFolderIdentity !== undefined
      ? { account: report.signingFolderIdentity }
      : {}),
    onWindows: report?.onWindows === true,
  };
}

/** A command for an installed Alcove, as one line run from the working folder,
 * in PowerShell where `powerShell`. */
export interface InstalledCommandLine {
  installedCommand: string;
  powerShell: boolean;
}

/** A command on the signing identity as the card shows it. */
export type IdentityCommand = WorkingFolderCommandLines | InstalledCommandLine;

function fingerprintArgs(
  identityFile: string,
  args: ReadonlyArray<string>,
): Array<string> {
  return ["signing", "fingerprint", "--identity-file", identityFile, ...args];
}

function installedFingerprintCommand(
  identityFile: string,
  args: ReadonlyArray<string>,
  powerShell: boolean,
): InstalledCommandLine {
  const argv = ["alcove", ...fingerprintArgs(identityFile, args)];
  const quoted = (token: string) => token === IDENTITY_NAME_PLACEHOLDER;
  return {
    installedCommand: powerShell
      ? powerShellJoinCommand(argv, quoted)
      : shellJoinCommand(argv, () => false, quoted),
    powerShell,
  };
}

/** The image's command on the file at `identityFile` under the folder mounted
 * at `mount`: read-write for a command that creates or replaces the identity
 * ({@link IDENTITY_WRITING_ARGS}), read-only otherwise. */
function mountedFingerprintCommand(
  identityFile: string,
  args: ReadonlyArray<string>,
  mount: { path: string; hostPath?: string; windowsPath: string },
): WorkingFolderCommandLines {
  return workingFolderCommand(fingerprintArgs(identityFile, args), {
    bindPaths: [
      {
        ...mount,
        readOnly: !args.some((arg) => IDENTITY_WRITING_ARGS.has(arg)),
      },
    ],
    image: buildImageReference(alcoveVersion()),
  });
}

/** The image's command on the file FILE stands for in the secrets folder. */
function pickedFingerprintCommand(
  args: ReadonlyArray<string>,
  identityFile = PICKED_IDENTITY_FILE_PLACEHOLDER,
): WorkingFolderCommandLines {
  return mountedFingerprintCommand(identityFile, args, {
    path: SECRETS_FOLDER_PLACEHOLDER,
    windowsPath: WINDOWS_SECRETS_FOLDER_PLACEHOLDER,
  });
}

/** Whether a command can state `subPath` as it is: no segment holds a
 * character the card shows escaped ({@link identityLocationLabel}), nor a `!`,
 * which an interactive shell expands inside double quotes. */
function commandCanName(subPath: ReadonlyArray<string>): boolean {
  return subPath.every(
    (segment) =>
      sanitizeForDisplay(segment) === segment && !segment.includes("!"),
  );
}

/**
 * `alcove signing fingerprint` with `args` on `key`, naming its file and
 * mounting its folder where the command runs from the image. A file picked in
 * the secrets folder is named by FILE, which the sentence naming the command
 * says is that file, unless `namesPicked` and the command can state it.
 */
export function fingerprintCommand(
  { location, account, onWindows }: SigningKeyInUse,
  args: ReadonlyArray<string> = [],
  namesPicked = false,
): IdentityCommand {
  if (location?.mount === "secrets")
    return pickedFingerprintCommand(
      args,
      namesPicked && commandCanName(location.subPath)
        ? [SECRETS_FOLDER_PLACEHOLDER, ...location.subPath].join("/")
        : undefined,
    );
  const inSigningFolder =
    location === undefined
      ? account !== undefined
      : location.mount === "signingFolder";
  if (!inSigningFolder)
    return onWindows
      ? installedFingerprintCommand(SIGNING_IDENTITY_FILE_NAME, args, true)
      : workingFolderCommand(
          fingerprintArgs(SIGNING_IDENTITY_FILE_NAME, args),
          { image: buildImageReference(alcoveVersion()) },
        );
  const folder = account?.folder ?? SIGNING_FOLDER_MOUNT_POINT;
  const separator = onWindows ? "\\" : "/";
  const identityFile = [
    folder.endsWith(separator) ? folder.slice(0, -1) : folder,
    ...(location?.mount === "signingFolder"
      ? location.subPath
      : [account?.fileName ?? ""]),
  ].join(separator);
  if (onWindows || (account !== undefined && account.mountedInImage !== true))
    return installedFingerprintCommand(identityFile, args, onWindows);
  return mountedFingerprintCommand(identityFile, args, {
    path: folder,
    hostPath: SIGNING_FOLDER_PLACEHOLDER,
    windowsPath: WINDOWS_SIGNING_FOLDER_PLACEHOLDER,
  });
}

/** How a sentence names the {@link fingerprintCommand} under it, which differs
 * by system only where it runs from the image. */
export function commandBelow(key: SigningKeyInUse): string {
  return "installedCommand" in fingerprintCommand(key)
    ? "command below"
    : "command below for your system";
}

/** How a sentence names a file the console reads a key at and never makes one:
 * one picked in the secrets folder, or one the opened `alcove.yaml` names. */
export function readKeyFile(location: JobSigningIdentityLocation): string {
  return location.mount === "secrets"
    ? "the file you picked"
    : "the file your alcove.yaml names";
}

/** A sentence about the signing identity, and the command it points to. */
export interface IdentityCommandNotice {
  message: string;
  command: IdentityCommand;
}

/** The arguments that make a new identity under the name NAME stands for. */
export const NEW_IDENTITY_ARGS = ["--identity", IDENTITY_NAME_PLACEHOLDER];

/**
 * Where a divergence statement finds the re-key command: the card's note on
 * the signing identity ({@link identityRegenerationNotice}), which shows it for
 * each system. The statement sits beside the start control, where a block of
 * commands has no room.
 */
const REKEY_COMMAND_POINTER =
  "with the command under 'About your signing key' in Receipts and " +
  "record keeping, NAME being that name";

/** What a new identity costs: each partner who pinned the old one trusts the
 * new fingerprint on their side. */
const PARTNERS_REFUSE_UNTIL_REPINNED =
  "every partner who pinned the old one refuses it until they trust the new " +
  "one on their side, from their refusal of it";

/**
 * The two ways out of an ordinary divergence, in the order the CLI offers them:
 * the local edit first, because it is the cheaper of the two and a new key
 * invalidates every fingerprint a partner has pinned. Re-keying stays a
 * command-line action here as it does everywhere else on this card
 * ({@link identityRegenerationNotice}).
 */
const DIVERGENCE_RECONCILE_GUIDANCE =
  "Make the two match: set 'Your name or agency' for this exchange to the " +
  "name the key is bound to, or create a new signing key under " +
  `the name these terms state at the command line, ${REKEY_COMMAND_POINTER}. ` +
  `That gives you a new fingerprint, and ${PARTNERS_REFUSE_UNTIL_REPINNED}.`;

/**
 * The re-key remedy, for the two divergences the 'Your name or agency' edit cannot
 * reconcile. `boundTo` names what to bind the new identity to, the whole
 * difference between them; the rest is one action with one consequence.
 */
function rekeyGuidance(boundTo: string): string {
  return (
    `Create a new signing key ${boundTo} at the command line, ` +
    `${REKEY_COMMAND_POINTER}. Then send every partner who pinned the old ` +
    "fingerprint the new one before their verification works again."
  );
}

/**
 * The one exit left where the bound name is one no terms document may state
 * (`reasonTermsCannotStateIdentity` in `@alcove/core`): naming it in the terms
 * is closed to its holder, so a new identity is the only way out. Core's own
 * answer decides which names those are, read rather than restated so this
 * boundary and the run's cannot disagree.
 */
const DIVERGENCE_REKEY_UNDER_ADMITTED_NAME = "under a name the terms admit";

/**
 * The exit where the bound name is one 'Your name or agency' cannot be set to
 * ({@link reasonNameFieldCannotStateIdentity}). The new identity binds to the
 * name the terms state, the form of it this exchange runs under.
 */
const DIVERGENCE_REKEY_UNDER_TERMS_NAME = "under the name these terms state";

/**
 * Why 'Your name or agency' cannot be set to `bound`, phrased as a clause the statement
 * reads inside, or undefined when it can. What is typed there reaches the terms
 * trimmed and NFC-normalized (`normalizeLinkageTermsText`,
 * `@psi/linkageTermsText`), so the terms state another form of a bound name
 * holding either difference however carefully it is copied, and the local edit
 * the ordinary divergence offers first closes.
 *
 * The clause names the class rather than the name: both differences are
 * invisible where a name is shown, so quoting the two values would read as one
 * name differing from itself.
 */
function reasonNameFieldCannotStateIdentity(bound: string): string | undefined {
  if (bound.trim() !== bound) return "it holds surrounding space";
  if (bound.normalize("NFC") !== bound)
    return "it holds letters in a different Unicode form";
  return undefined;
}

/**
 * The one line the card shows about a divergence, where the identity itself is
 * displayed. The whole statement -- both names and both remedies -- is at the
 * control that starts the exchange, which is where the operator is when the
 * refusal applies to them ({@link signingIdentityDivergence}).
 */
export const SIGNING_IDENTITY_DIVERGENCE_POINTER =
  "This signing key is bound to a different name than the one this " +
  "exchange names you by, so the run is refused: both names and the two ways " +
  "to fix it are stated with the control that starts this exchange.";

/**
 * The pre-launch statement for a signed run whose signing identity is bound to
 * a party name other than the one the agreed terms state -- the names it may
 * quote and how to reconcile them -- or undefined when there is nothing to
 * state.
 *
 * A REFUSAL rather than an advisory, matching the CLI, which refuses such a run
 * at identity load before any connection, credential, or data leaves the
 * machine (`assertIdentityMatchesAgreedTerms`, whose wording this follows).
 * Warn-and-guide governs a choice the operator may legitimately make (CLAUDE.md,
 * Applications); this run cannot complete either way, so the console holds the
 * launch rather than spending the operator's press on it.
 *
 * Undefined in each of the two states that leave nothing to compare: no
 * certificate asked for, and no identity resolved yet -- a refusal is owed a
 * positive finding.
 *
 * The comparison is exact, over the terms identity as the run will state it
 * rather than a trimmed form of it, because that is the value the partner
 * authorizes the certificate against and the value the run's own refusal
 * compares (held to core's own predicate by
 * `apps/console/test/serverAndPage/consoleReceipts.unit.test.ts`).
 *
 * Both names are escaped here, the single escape site since neither value
 * becomes an `Error` on this path (CONTRIBUTING.md, Operator-facing escaping);
 * the bound one comes out of a file the operator's own command line may have
 * written, so it is display-escaped like any other value read from the mount. A
 * bound name no terms document may state is never named at all, for the reason
 * core's own answer gives, and neither is one 'Your name or agency' cannot be set to
 * ({@link reasonNameFieldCannotStateIdentity}).
 *
 * The remedy is the local name edit and a re-key together, except where the
 * field cannot reach the bound name at all: a name no terms document may state,
 * and a name the terms would state another form of. Those two state the re-key
 * alone, so the operator is not sent to a field that hands them back the same
 * refusal.
 */
export function signingIdentityDivergence(
  draft: ReceiptsDraft,
  identity: string,
): string | undefined {
  if (draft.mode !== "certificate") return undefined;
  const bound = draft.boundIdentity;
  // An unnamed exchange has nothing to diverge from, the same line the CLI's
  // divergesFromAgreedTerms draws.
  if (bound === undefined || identity.length === 0 || bound === identity)
    return undefined;
  const termsName = redactAndDisplayPartyIdentity(identity);
  const unstatable = reasonTermsCannotStateIdentity(bound);
  if (unstatable !== undefined)
    return (
      "Your signing key is bound to a name the agreed terms cannot " +
      `state - ${unstatable} - so it differs from the "${termsName}" this ` +
      "exchange names you by, and no change to 'Your name or agency' can bring the two " +
      `into agreement. ${DIVERGENCE_CONSEQUENCE} ` +
      rekeyGuidance(DIVERGENCE_REKEY_UNDER_ADMITTED_NAME)
    );
  const fieldCannotState = reasonNameFieldCannotStateIdentity(bound);
  if (fieldCannotState !== undefined)
    return (
      "Your signing key is bound to a name 'Your name or agency' cannot be set " +
      `to - ${fieldCannotState} - so it differs from the "${termsName}" ` +
      `this exchange names you by. ${DIVERGENCE_CONSEQUENCE} ` +
      rekeyGuidance(DIVERGENCE_REKEY_UNDER_TERMS_NAME)
    );
  return (
    `Your signing key is bound to "${redactAndDisplayPartyIdentity(
      bound,
    )}", and this exchange names you "${termsName}". ` +
    `${DIVERGENCE_CONSEQUENCE} ${DIVERGENCE_RECONCILE_GUIDANCE}`
  );
}

/**
 * Why the card withholds the fingerprint request while this exchange states
 * no identity: the console's boundary schema requires a non-empty label, and
 * a request made without one is a 400 the operator could not act on. The one
 * hard precondition on the card; everything else here only warns.
 */
export const IDENTITY_LABEL_REQUIRED_REASON =
  "Your signing key is bound to who you are, and this exchange states no " +
  "name yet. Fill in 'Your name or agency' for this exchange first: your " +
  "partner checks the key against it, and a later change does not rebind the " +
  "key.";

/**
 * Why a fingerprint cannot be asked for yet, or undefined when it can. Takes
 * the exchange's `linkage_terms.identity` as the operator has typed it so
 * far, the sole value the request holds.
 */
export function fingerprintRequestProblem(
  identity: string,
): string | undefined {
  return identity.trim() === "" ? IDENTITY_LABEL_REQUIRED_REASON : undefined;
}

/**
 * The problem certificate mode reports while this exchange names no party. A
 * block, matching core's own refusal (`assertCertificateModeNamesLocalParty`)
 * before any connection opens and the console's job schema at create time: a
 * receipt is trusted by the name in the agreed terms, so an unnamed party
 * leaves the partner nothing to check it against.
 *
 * Distinct from {@link IDENTITY_LABEL_REQUIRED_REASON}, which withholds the
 * fingerprint REQUEST for want of a name; this one holds the RUN, and is
 * reachable with a fingerprint already in hand (name entered, fingerprint
 * requested, then the name cleared). Authoring stays open; a draft asking
 * for no receipt needs no name.
 */
export const UNNAMED_PARTY_PROBLEM =
  "Fill in 'Your name or agency' for this exchange before signing receipts. A receipt " +
  "names both parties, and your partner trusts your signing key by the name " +
  "you used in the agreed terms - with none there, your partner has nothing " +
  "to check it against, and the exchange refuses to start. Name this party in " +
  "the terms above, or choose 'No receipt' to run unsigned, which asks for no " +
  "name at all.";

/** The problem certificate mode reports before this party's identity exists. */
export const IDENTITY_MISSING_PROBLEM =
  "Create or show your own fingerprint above before signing receipts. The " +
  "exchange refuses to start without a signing key to sign with.";

/** The problem an over-long retention note reports, stated in the ceiling core
 * puts on the record field the note is written into. */
export const RETENTION_NOTE_PROBLEM =
  `The retention note must be ${MAX_TEXT_LENGTH} characters or fewer. It is ` +
  "recorded verbatim in your exchange record, which caps it at that length.";

/** The problem a retention note containing a control character reports. A
 * tab, a line feed, or a carriage return is admissible -- the field is
 * authored in a textarea -- but any other control byte, a NUL or an ESC
 * among them, is refused: the console composes the note into the exchange
 * config and its own record verbatim, and neither is a place for a byte the
 * operator did not mean to write. */
export const RETENTION_NOTE_CONTROL_CHAR_PROBLEM =
  "The retention note must not contain a control character (a NUL or an ESC, " +
  "for instance). A tab, a line break, or a carriage return is fine - the " +
  "console refuses any other one before the run starts.";

/** The problem a maximum age that is on but not a usable day count reports.
 * The composed configuration's schema refuses the same value
 * (`authentication.token_max_age_days`). */
export const MAX_AGE_PROBLEM =
  "Days of inactivity must be a whole number from 1 to " +
  `${MAX_TOKEN_MAX_AGE_DAYS}. Correct it, or turn this setting off.`;

/**
 * Everything wrong with the draft, as messages to show beside the card --
 * empty when the draft is admissible. The run is blocked while this is
 * non-empty.
 *
 * `identity` is this exchange's `linkage_terms.identity` as authored
 * elsewhere on the page, read here because certificate mode over an unnamed
 * party is one of the refusals. It is a required argument so a caller cannot
 * forget to supply it and silently gate on less.
 *
 * Every entry mirrors a refusal the run itself would make, at the same
 * boundary that already enforces it (core, the console's job schema, or the
 * config schema); see each constant's own doc. A judgement the operator may
 * legitimately choose, rather than a refusal, belongs in
 * {@link receiptsAdvisories} instead.
 */
export function receiptsProblems(
  draft: ReceiptsDraft,
  identity: string,
): Array<string> {
  const problems: Array<string> = [];
  if (draft.mode === "certificate" && draft.ownFingerprint === undefined)
    problems.push(IDENTITY_MISSING_PROBLEM);
  if (draft.mode === "certificate" && identity.trim() === "")
    problems.push(UNNAMED_PARTY_PROBLEM);
  const note = draft.retentionDisposition.trim();
  if (note.length > MAX_TEXT_LENGTH) problems.push(RETENTION_NOTE_PROBLEM);
  if (NOTE_CONTROL_CHAR_PATTERN.test(note))
    problems.push(RETENTION_NOTE_CONTROL_CHAR_PROBLEM);
  if (draft.maxAgeEnabled && maxAgeDaysError(draft.maxAgeDays) !== undefined)
    problems.push(MAX_AGE_PROBLEM);
  return problems;
}

/**
 * What a draft with {@link receiptsProblems} holds the run on: the signing key
 * the card is making (`makingKey`), where its absence is the only problem, or
 * the card's settings. Undefined where nothing does.
 */
export function receiptsHold(
  draft: ReceiptsDraft,
  identity: string,
  makingKey: boolean,
): "settings" | "making-key" | undefined {
  const problems = receiptsProblems(draft, identity);
  if (problems.length === 0) return undefined;
  return makingKey &&
    problems.every((problem) => problem === IDENTITY_MISSING_PROBLEM)
    ? "making-key"
    : "settings";
}

/**
 * What the console says about where the signing identity lands under the
 * DEFAULT location, before the operator asks for one: the console's one mounted
 * working directory, because the key must outlive the job.
 *
 * True on every layout the default is in force on, so raised on every one, and
 * an `info` rather than a warning ({@link ReceiptsAdvisorySeverity}) -- it poses
 * no hazard this run makes live. Where the folder is, or may be, shared, that
 * is said above it ({@link sharedKeyFolderAdvisory}). A picked location takes
 * {@link IDENTITY_PICKED_LOCATION_NOTICE} instead.
 */
export const IDENTITY_AT_REST_NOTICE =
  "Your signing key is written into your working folder, beside this " +
  "exchange's other files, because it has to outlive the run and be a file you " +
  "still have afterwards. Treat that folder like the results themselves: keep " +
  "it readable only by you, and do not put it on shared storage. To keep the " +
  `key apart from them, mount a folder of its own at ${SIGNING_FOLDER_MOUNT_POINT} ` +
  "and start the console again. A key already in your working folder stays in " +
  "use until you move it there, renamed to alcove-signing-identity.json.";

/** {@link IDENTITY_AT_REST_NOTICE} for a console on Windows, which keeps a key
 * in the working folder only where one is there already. */
export const WINDOWS_IDENTITY_AT_REST_NOTICE =
  "The console signs with the signing key already in your working folder, " +
  "beside this exchange's other files. Keep that folder readable only by you, " +
  "and do not put it on shared storage.";

/** {@link IDENTITY_AT_REST_NOTICE} for a default key outside the working
 * folder. */
export function signingFolderIdentityAtRestNotice(
  account: SigningFolderIdentity,
): string {
  return (
    `The console keeps your signing key as ${signingFolderKeyPlace(account)}, ` +
    "apart from this exchange's files. Keep that folder readable only by you, " +
    "and do not put it on shared storage. To keep the key somewhere else, " +
    "change where your signing key is kept above and pick a file in your " +
    "secrets folder."
  );
}

/**
 * What the console says once the operator picked a location of their own: the
 * console reads that file rather than creating one, so the identity is theirs
 * to create and to look after. The one write the spec accepts there is the
 * fingerprint request's -- its presence check and the child's load are two
 * steps, so a file removed between them is created by that child at the picked
 * path (`docs/spec/SERVER_JOB_CONNECTIONS.md`) -- and it is stated with the
 * read-only mount that closes it. The exchange run creates nothing anywhere: it
 * refuses when nothing is at the identity file (`resolveSigningPersist` in
 * `apps/cli`).
 */
const IDENTITY_PICKED_LOCATION_READ_NOTICE = pickedLocationReadNotice(
  ", and mount the folder read-only afterwards, which closes that case too",
);

/** {@link IDENTITY_PICKED_LOCATION_READ_NOTICE} for a console on Windows. */
const WINDOWS_IDENTITY_PICKED_LOCATION_READ_NOTICE =
  pickedLocationReadNotice("");

/** The picked-location notice, with what follows creating the key. */
function pickedLocationReadNotice(afterwards: string): string {
  return (
    "Your signing key is read from the file in use in your secrets folder, " +
    "and the console creates no key there, with one exception: showing your " +
    "fingerprint checks that the file is there and then reads it, so a file " +
    "removed between those two steps is created again at that path. Create it " +
    "once at the command line with the command below for your system, with " +
    `NAME your name and FILE the file you picked${afterwards}. Keep it out of ` +
    "every folder your partner syncs."
  );
}

/** The command the picked-location notice names, creating the identity at the
 * picked file ({@link IDENTITY_PICKED_LOCATION_READ_NOTICE}). */
export const PICKED_IDENTITY_CREATE_COMMAND =
  pickedFingerprintCommand(NEW_IDENTITY_ARGS);

/**
 * What the console says about a key created earlier at the console's default
 * path: picking a location moves the option and not the file.
 *
 * Raised as a `warning` of its own where the console's shared folder counts for
 * the run ({@link consoleSharedFolderCounts}) and its report says the folder is
 * shared or cannot rule it out, and on a run over an opened file's own shared
 * folders. Otherwise this stays a line inside
 * {@link IDENTITY_PICKED_LOCATION_NOTICE}.
 */
export const IDENTITY_DEFAULT_PATH_LEFTOVER_CAVEAT = defaultPathLeftoverCaveat(
  "in your working folder",
);

/** {@link IDENTITY_DEFAULT_PATH_LEFTOVER_CAVEAT} for a default key outside the
 * working folder. */
export function signingFolderIdentityLeftoverCaveat(
  account: SigningFolderIdentity,
): string {
  return defaultPathLeftoverCaveat(`as ${signingFolderKeyPlace(account)}`);
}

/** The leftover-key caveat, with the `place` the key stays. */
function defaultPathLeftoverCaveat(place: string): string {
  return (
    "Picking a location does not move a key you already have: one created " +
    `earlier at the console's default path stays ${place}. If your partner ` +
    "syncs that folder, they can read that key and sign as you. Move that " +
    "file to the location you picked, or remove it if that key is not one you " +
    "use, knowing that a replacement has a new fingerprint, and " +
    `${PARTNERS_REFUSE_UNTIL_REPINNED}.`
  );
}

/**
 * The whole picked-location notice: what the console does at the picked file,
 * then the caveat about a key left at the default path. The `info` raised where
 * the caveat is not a warning of its own
 * ({@link IDENTITY_DEFAULT_PATH_LEFTOVER_CAVEAT}); where it is, the read half is
 * raised alone.
 */
export const IDENTITY_PICKED_LOCATION_NOTICE = `${IDENTITY_PICKED_LOCATION_READ_NOTICE} ${IDENTITY_DEFAULT_PATH_LEFTOVER_CAVEAT}`;

/** What gives a new default key a place the partner does not sync, as a
 * sentence without its end: the folder the image names, mounted, or the setting
 * naming one for an installed console. */
export function signingFolderRemedy(onWindows: boolean): string {
  return onWindows
    ? `Start the console again with ALCOVE_SIGNING_DIR set to a folder ` +
        "of its own that your partner does not sync"
    : "Mount a folder of its own, one your partner does not sync, at " +
        `${SIGNING_FOLDER_MOUNT_POINT}, and start the console again`;
}

/** The folder of the default signing key, as a sentence names it. */
export function defaultKeyFolderPlace(
  account: SigningFolderIdentity | undefined,
): string {
  return account === undefined
    ? "your working folder"
    : signingKeyFolderShown(account.folder);
}

/** Why the console writes no key in `folder` while another exchange that shares
 * it is open, and how to close that one, as sentences without an end. */
export function openExchangeSharesKeyFolder(folder: string): string {
  return (
    "Another exchange is still open on this console, and it shares " +
    `${folder} with your partner, who could read the key and sign as you. ` +
    "Wait for that exchange to finish and discard it"
  );
}

/** How surely a folder shared with the partner holds the default key's:
 * `exchange`, one this exchange shares; `console`, the console's own shared
 * folder where this exchange does not sync it; `opened`, one the opened
 * `alcove.yaml` names, which holds it or may; `unread`, not established. */
type SharedKeyFolderCase = "exchange" | "console" | "opened" | "unread";

/** What the console says of a default key place the partner reads, or may: that
 * the console makes no key there for a shared-folder exchange, and where a key
 * goes instead. */
export function sharedKeyFolderAdvisory(
  sharedBy: SharedKeyFolderCase,
  { account, onWindows }: Pick<SigningKeyInUse, "account" | "onWindows">,
): string {
  const goes = `${defaultKeyFolderPlace(account)}, where your signing key goes,`;
  const lead = {
    exchange:
      `This exchange shares ${goes} with your partner, so the console makes ` +
      "no key there.",
    console:
      `The shared folder this console was started with holds ${goes} so ` +
      `${PARTNER_SIGNS_AS_YOU}.`,
    opened:
      `The shared folder alcove.yaml names holds, or may hold, ${goes} and ` +
      "the console makes no key in a folder your partner reads. If a key is " +
      `there, ${PARTNER_SIGNS_AS_YOU}.`,
    unread:
      `The console could not tell whether ${goes} is shared with your ` +
      `partner. If it is, ${PARTNER_SIGNS_AS_YOU}.`,
  }[sharedBy];
  return `${lead} ${signingFolderRemedy(onWindows)}.`;
}

const PARTNER_SIGNS_AS_YOU = "your partner can read the key and sign as you";

/** What the console says of a signing key file the opened `alcove.yaml` names
 * in the signing folder or the working folder, where that is not the default. */
export const IDENTITY_NAMED_IN_FILE_NOTICE =
  "Your alcove.yaml names this signing key file, so it signs. The console " +
  "reads it and creates no key there.";

/** What the console says where both the signing folder and the working folder
 * hold a signing key: which signs, and that the other is there. */
export function otherSigningKeyNotice({
  location,
  account,
}: Pick<SigningKeyInUse, "location" | "account">): string | undefined {
  if (account?.alsoInWorkingFolder !== true) return undefined;
  if (location?.mount === "workingFolder")
    return (
      `The console signs with ${WORKING_FOLDER_KEY_PLACE}, because your ` +
      `alcove.yaml names it. Another signing key file, ` +
      `${signingFolderKeyPlace(account)}, does not sign this exchange.`
    );
  const signs =
    location === undefined
      ? signingFolderKeyPlace(account)
      : `the key in ${readKeyFile(location)}`;
  return (
    `The console signs with ${signs}. Another signing key file, ` +
    `${WORKING_FOLDER_KEY_PLACE}, does not sign this exchange. If you do not ` +
    "use it, move it out of your working folder."
  );
}

/**
 * What the console says about re-keying, so the operator learns it before a
 * partner's verification starts failing. Named, not offered: the console
 * has no one-click way to invalidate every pin a partner holds, and the
 * command line -- where the flag is explicit and the run is the operator's
 * own -- stays open.
 */
export function identityRegenerationNotice(
  key: SigningKeyInUse,
): IdentityCommandNotice {
  return {
    message:
      "Your signing key is long-lived: the same key signs every " +
      "exchange with every partner. Replacing it is a command-line action, " +
      `with the ${commandBelow(key)} and NAME your name` +
      (key.location?.mount === "secrets"
        ? " and FILE the file you picked"
        : "") +
      ", because the new key has a new fingerprint, and " +
      `${PARTNERS_REFUSE_UNTIL_REPINNED}.`,
    command: fingerprintCommand(key, ["--force", ...NEW_IDENTITY_ARGS]),
  };
}

/**
 * What the console says of an identity without an ML-DSA-87 key where the
 * upgrade can run. At the default location the card offers the upgrade, which
 * the console runs; any other is one the console reads, so there the card names
 * the command, with the file's folder mounted writable. The command names FILE
 * where it cannot state a picked file ({@link commandCanName}), so the command
 * shown is the command copied.
 */
export function identityUpgradeNotice(key: SigningKeyInUse): {
  message: string;
  command?: IdentityCommand;
} {
  const condition =
    "Your signing key does not sign with ML-DSA-87. Upgrading it " +
    "adds that and gives it a new fingerprint, which a partner who pinned the current one " +
    "accepts on its next exchange with you.";
  const { location } = key;
  if (location === undefined) return { message: condition };
  const usesPlaceholder =
    location.mount === "secrets" && !commandCanName(location.subPath);
  return {
    message:
      `${condition} Upgrade it at the command line with the ` +
      `${commandBelow(key)}${usesPlaceholder ? ", with FILE the file you picked" : ""}, ` +
      "then show your fingerprint again.",
    command: fingerprintCommand(key, ["--upgrade"], true),
  };
}

/** What the console says once an upgrade replaced the identity, as the CLI
 * reports it: both fingerprints, what partners do, and the copies to delete. */
export function identityUpgradedStatement(
  replacedFingerprint: string,
  newFingerprint: string,
): string {
  return (
    "Your signing key was upgraded and signs with ECDSA P-256 and " +
    `ML-DSA-87. Replaced fingerprint: ${replacedFingerprint}. New ` +
    `fingerprint: ${newFingerprint}. A partner who pinned the replaced ` +
    "fingerprint accepts the new one on its next exchange with you. Delete " +
    "every other copy of the replaced signing key file: its " +
    "key can still move your partners' pins."
  );
}

/**
 * The `alcove signing fingerprint --upgrade` command the console ran at its
 * default location, with the certificate export where one was asked for.
 */
export function upgradeIdentityCommand(
  exportCertificate: boolean,
  key: SigningKeyInUse,
): IdentityCommand {
  return fingerprintCommand(key, [
    "--upgrade",
    ...(exportCertificate
      ? ["--export-certificate", SIGNING_CERTIFICATE_FILE_NAME]
      : []),
  ]);
}

/** What the console adds to {@link identityUpgradedStatement} where the
 * upgrade replaced the identity and the certificate export it was asked for
 * did not happen, with the command that writes the certificate of the identity
 * at the default location without changing the identity. */
export function certificateNotExportedNotice(
  key: SigningKeyInUse,
): IdentityCommandNotice {
  return {
    message:
      "Your public certificate was not exported. Export it with the " +
      `${commandBelow(key)}.`,
    command: fingerprintCommand(key, [
      "--export-certificate",
      SIGNING_CERTIFICATE_FILE_NAME,
    ]),
  };
}

/**
 * Where the signed receipt lands, and what removes it. Written with this
 * run's files, not the mounted folder's top level, since it belongs to one
 * exchange -- so discarding the run discards it too. Stated before the run,
 * since by the time an operator misses the file the run is gone.
 *
 * Offered on any settled run, not only a successful one
 * ({@link ./ReceiptDownload}): the receipt is written at the signature swap,
 * before this run's own writes, so a failed run may be the only artifact
 * left holding it.
 */
export const RECEIPT_LOCATION_NOTICE =
  "The signed receipt is written with this run's files in your working folder, " +
  "as alcove-receipt-<time>.json, named for the time of the run, inside the " +
  "run's own folder, and the run screen offers " +
  "it as a download once the run finishes or fails. Discarding the run removes " +
  "it along with the results, so keep a copy of your own if you mean to keep " +
  "it - it is the artifact an auditor checks, and neither party can recreate " +
  "it afterwards.";

/** What the console says about the certificate export, so an operator who
 * ticks it knows what leaves the console. It lands in the mounted working
 * directory wherever the identity itself is kept: that is the one folder the
 * console writes to. */
export const CERTIFICATE_EXPORT_NOTICE =
  "The export is the public certificate only - never your private key - and " +
  "it lands in your working folder, there even when your signing key " +
  "is kept elsewhere. Your partner needs only your fingerprint; the " +
  "certificate file is for an auditor who wants to check a " +
  "receipt without either party's help.";

/** The retention note field's label, on every surface that authors it. */
export const RETENTION_NOTE_LABEL = "Retention note";

/** The retention note field's example, on every surface that authors it. */
export const RETENTION_NOTE_PLACEHOLDER =
  "Filed in our data warehouse; kept six years under our records schedule, then deleted.";

/** Where the console keeps the retention note: the exchange record and the
 * configuration it composes. */
export const RETENTION_NOTE_NOTICE =
  "It is never sent to your partner, but it is saved with your exchange " +
  "records and configuration.";

/** Where the web app keeps the retention note: the stored exchange record,
 * every backup file, and every exported configuration. */
export const RETENTION_NOTE_NOTICE_WEB =
  "It is never sent to your partner, but it is saved with your exchange " +
  "records, backup files, and configurations.";

/** The label of the control that opts in to the shared secret's time limit,
 * on every surface that authors it. */
export const MAX_AGE_LABEL = "Shared secret expires after inactivity";

/** The day-count field's label under {@link MAX_AGE_LABEL}. */
export const MAX_AGE_DAYS_LABEL = "Days of inactivity";

/** The day-count field's name as its step buttons say it ("One more day of
 * inactivity"). */
export const MAX_AGE_FIELD_NAME = "inactivity";

/** What a time limit of `days` commits the operator to, on every surface that
 * authors one. */
export function inactivityCadenceNote(days: number): string {
  return `This exchange must run within ${dayCount(days)}, or its shared secret expires and you re-invite your partner.`;
}

/**
 * What a maximum age commits the operator to, shown under the control while
 * it holds a usable value, or undefined when there is no bound to state.
 */
export function maxAgeCadenceNote(draft: ReceiptsDraft): string | undefined {
  const days = draftMaxAgeDays(draft);
  if (days === undefined) return undefined;
  return inactivityCadenceNote(days);
}

/**
 * The weight the card shows one advisory at. Both are warn-and-guide and
 * neither blocks the run: a `warning` is what this run costs the operator
 * if started as authored; an `info` states where a file lands and how to
 * look after it. Held here, not the card, since it follows from what the
 * advisory says.
 */
type ReceiptsAdvisorySeverity = "warning" | "info";

/** One non-blocking advisory, with the weight it is shown at and the command
 * its message points to, where it names one. */
interface ReceiptsAdvisory {
  message: string;
  severity: ReceiptsAdvisorySeverity;
  command?: WorkingFolderCommandLines;
}

/**
 * Whether the console's shared folder counts for this run: whether a key inside
 * it is warned of and not made on the choice. A `filedrop` run
 * (`runSyncsSharedFolder`) always counts it. A run over any other channel counts
 * it only where the report says one was set or mounted (`hasOwnSharedFolder`),
 * since the operator syncs that folder whatever exchange runs, or states a
 * `problem`, which only a console with a shared folder set does; a working folder
 * standing in for a shared folder is not known to be synced by anyone then, and
 * neither is a folder the report does not answer for.
 */
function consoleSharedFolderCounts(
  consoleRendezvous: JobRendezvousConfig | undefined,
  runSyncsSharedFolder: boolean,
): boolean {
  return (
    runSyncsSharedFolder ||
    consoleRendezvous?.hasOwnSharedFolder === true ||
    consoleRendezvous?.problem !== undefined
  );
}

/**
 * How the default signing key's folder stands to the folders a partner syncs:
 * inside one (`shared`), outside them all (`apart`), or not established
 * (`unread`).
 *
 * `openedFolderHoldsKeyFolder` is stated for a run over the shared folders an
 * opened configuration names: whether one of them holds that folder. True
 * decides it. False decides it for a key in the working folder; a key the
 * console reports outside it ({@link SigningFolderIdentity}) is then judged by
 * that report too, as it is for any other run. The console's shared folder is
 * weighed only where it counts for the run ({@link consoleSharedFolderCounts}).
 */
function defaultKeySharing(
  consoleRendezvous: JobRendezvousConfig | undefined,
  openedFolderHoldsKeyFolder: boolean | undefined,
  runSyncsSharedFolder: boolean,
): "shared" | "apart" | "unread" {
  const account = consoleRendezvous?.signingFolderIdentity;
  if (openedFolderHoldsKeyFolder === true) return "shared";
  if (account === undefined && openedFolderHoldsKeyFolder === false)
    return "apart";
  if (!consoleSharedFolderCounts(consoleRendezvous, runSyncsSharedFolder))
    return "apart";
  if (account !== undefined) {
    if (!account.inSharedFolder) return "apart";
    return account.inSharedFolderUncertain ? "unread" : "shared";
  }
  if (consoleRendezvous?.configured !== true) return "unread";
  if (consoleRendezvous.sharesDataRoot === false) return "apart";
  return consoleRendezvous.sharesDataRoot === true &&
    consoleRendezvous.sharesDataRootUncertain === false
    ? "shared"
    : "unread";
}

/**
 * Whether a synced shared folder is established to hold the folder a key made
 * at the default location lands in ({@link defaultKeySharing}).
 */
export function sharedFolderHoldsDefaultKey(
  consoleRendezvous: JobRendezvousConfig | undefined,
  openedFolderHoldsKeyFolder: boolean | undefined,
  runSyncsSharedFolder = true,
): boolean {
  return (
    defaultKeySharing(
      consoleRendezvous,
      openedFolderHoldsKeyFolder,
      runSyncsSharedFolder,
    ) === "shared"
  );
}

/**
 * Whether the console's shared folders are set wrongly, so its report cannot
 * say whether one of them holds the folder a key made at the default location
 * lands in ({@link defaultKeySharing}).
 */
export function sharedFolderProblemHidesDefaultKey(
  consoleRendezvous: JobRendezvousConfig | undefined,
  openedFolderHoldsKeyFolder: boolean | undefined,
  runSyncsSharedFolder = true,
): boolean {
  return (
    consoleRendezvous?.problem !== undefined &&
    defaultKeySharing(
      consoleRendezvous,
      openedFolderHoldsKeyFolder,
      runSyncsSharedFolder,
    ) === "unread"
  );
}

/**
 * Whether the page makes no key at the default location by itself, because that
 * place is, or for all the console's report can say may be, in a folder shared
 * with the partner ({@link sharedFolderHoldsDefaultKey},
 * {@link sharedFolderProblemHidesDefaultKey}).
 */
export function defaultKeyFolderMayBeShared(
  consoleRendezvous: JobRendezvousConfig | undefined,
  openedFolderHoldsKeyFolder: boolean | undefined,
  runSyncsSharedFolder: boolean,
): boolean {
  return [sharedFolderHoldsDefaultKey, sharedFolderProblemHidesDefaultKey].some(
    (withholds) =>
      withholds(
        consoleRendezvous,
        openedFolderHoldsKeyFolder,
        runSyncsSharedFolder,
      ),
  );
}

/** Whether the console's report on its shared folders, which alone says where a
 * key at the default location lands, has not arrived. */
export function sharedFolderReportAwaited(
  consoleRendezvous: JobRendezvousConfig | undefined,
): boolean {
  return consoleRendezvous === undefined || consoleRendezvous.noAnswer === true;
}

/**
 * The non-blocking advisories the draft draws. Warn and guide, never a
 * block: every one is a legitimate run the command line accepts too.
 * Grouped by severity; the order here is the order within a group.
 *
 * `consoleRendezvous` is the console's own report, deciding the one advisory
 * about the DEPLOYMENT rather than the draft ({@link sharedKeyFolderAdvisory}).
 * A report that positively puts the default key's folder outside every shared
 * folder raises none: a warning on the layout with no hazard live is what
 * leaves an operator unable to tell the two states apart. A key already in a
 * shared folder is the business of the warning beside the control that starts
 * the exchange (`SharedSigningKeyWarning`).
 *
 * `openedFolderHoldsKeyFolder` is stated for a run of an opened
 * configuration over the shared folders its own file names, which the
 * console's report does not describe. `runSyncsSharedFolder` is false for a run
 * over any channel but `filedrop`. How the three decide:
 * {@link defaultKeySharing}.
 *
 * A picked location withdraws the shared-folder advisory and takes
 * {@link IDENTITY_PICKED_LOCATION_NOTICE}, whose caveat about a key left at the
 * default path is raised as a warning of its own on the same layouts.
 *
 * A draft the run itself would refuse belongs in {@link receiptsProblems},
 * not here.
 */
export function receiptsAdvisories(
  draft: ReceiptsDraft,
  consoleRendezvous: JobRendezvousConfig | undefined,
  openedFolderHoldsKeyFolder?: boolean,
  runSyncsSharedFolder = true,
): Array<ReceiptsAdvisory> {
  if (draft.mode !== "certificate") return [];
  const key = signingKeyInUse(draft, consoleRendezvous);
  const { location, account, onWindows } = key;
  const sharing = defaultKeySharing(
    consoleRendezvous,
    openedFolderHoldsKeyFolder,
    runSyncsSharedFolder,
  );
  const otherKey = otherSigningKeyNotice(key);
  const alwaysSaid = [
    ...(otherKey !== undefined
      ? [{ message: otherKey, severity: "info" as const }]
      : []),
    { message: RECEIPT_LOCATION_NOTICE, severity: "info" as const },
  ];
  if (location !== undefined && location.mount !== "secrets")
    return [
      { message: IDENTITY_NAMED_IN_FILE_NOTICE, severity: "info" },
      ...alwaysSaid,
    ];
  if (location !== undefined) {
    const sharedFoldersFromFile =
      account === undefined && openedFolderHoldsKeyFolder !== undefined;
    const leftoverCaveat =
      account === undefined
        ? IDENTITY_DEFAULT_PATH_LEFTOVER_CAVEAT
        : signingFolderIdentityLeftoverCaveat(account);
    const leftoverApartFromSync = !sharedFoldersFromFile && sharing === "apart";
    const readNotice = onWindows
      ? WINDOWS_IDENTITY_PICKED_LOCATION_READ_NOTICE
      : IDENTITY_PICKED_LOCATION_READ_NOTICE;
    return [
      ...(leftoverApartFromSync
        ? []
        : [{ message: leftoverCaveat, severity: "warning" as const }]),
      {
        message: leftoverApartFromSync
          ? `${readNotice} ${leftoverCaveat}`
          : readNotice,
        severity: "info",
        command: PICKED_IDENTITY_CREATE_COMMAND,
      },
      ...alwaysSaid,
    ];
  }
  const sharedBy: SharedKeyFolderCase | undefined = {
    shared:
      openedFolderHoldsKeyFolder === true
        ? ("opened" as const)
        : runSyncsSharedFolder
          ? ("exchange" as const)
          : ("console" as const),
    unread: "unread" as const,
    apart: undefined,
  }[sharing];
  return [
    ...(sharedBy === undefined
      ? []
      : [
          {
            message: sharedKeyFolderAdvisory(sharedBy, key),
            severity: "warning" as const,
          },
        ]),
    {
      message:
        account !== undefined
          ? signingFolderIdentityAtRestNotice(account)
          : onWindows
            ? WINDOWS_IDENTITY_AT_REST_NOTICE
            : IDENTITY_AT_REST_NOTICE,
      severity: "info",
    },
    ...alwaysSaid,
  ];
}

/**
 * The card's collapsed summary: what this exchange will produce beyond the
 * ordinary record, shown even while the card is closed. Lives with the
 * model rather than the card because which fields count is the emission
 * rule ({@link receiptsIntentFields}), not a presentation choice.
 *
 * A signed run holding no partner fingerprint states that here as well as
 * inside the card, since the only other statement of it
 * ({@link partnerFingerprintStatement}) is behind the disclosure.
 */
export function receiptsSummary(
  draft: ReceiptsDraft,
  partner: ReceiptsPartnerFingerprint | undefined,
): string {
  const fields = receiptsIntentFields(draft);
  const days = fields.tokenMaxAgeDays;
  const maxAge =
    days === undefined
      ? ""
      : `; shared secret expires after ${dayCount(days)} of inactivity`;
  const record = receiptsRecordSummary(fields, partner !== undefined);
  return `${record}${maxAge}`;
}

/** A day count as the card's sentences state it. */
function dayCount(days: number): string {
  return days === 1 ? "1 day" : `${days} days`;
}

/** The part of {@link receiptsSummary} about the receipt and the note. */
function receiptsRecordSummary(
  fields: ReceiptsIntentFields,
  partnerKnown: boolean,
): string {
  const signed = fields.signing !== undefined;
  const noted = fields.retentionDisposition !== undefined;
  const firstContact =
    signed && !partnerKnown
      ? ", partner fingerprint set at first exchange"
      : "";
  if (signed && noted) return `Signed receipt, retention note${firstContact}`;
  if (signed) return `Signed receipt${firstContact}`;
  if (noted) return "Retention note";
  return "Unsigned record only";
}

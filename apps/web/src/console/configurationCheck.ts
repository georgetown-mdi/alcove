import {
  COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import {
  EXPIRED_KEY_STEP,
  LOCAL_CHECK_CAUSE_SENTENCES,
  NEW_SHARED_SECRET_STEP,
  UPDATE_ALCOVE_STEP,
  changeSettingStep,
  grantAccessStep,
  mountFolderStep,
  mountPointStep,
  signInToShareStep,
  unfinishedRunSentences,
} from "@alcove/failure-causes/checkProblem";
import { HANDOFF_SIGNING_IDENTITY_PLACEHOLDER } from "@alcove/printed-run-commands/handoffBindPaths";
import { redactAndSanitizeForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import {
  KEY_FILE_SETTING,
  inPlaceSigningIdentityShown,
  withholdsTheRun,
} from "./mountedConfiguration";
import { cliMessageSentence } from "./consoleInvitationModel";

import type { CheckCauseKind, CheckRelayCauseKind } from "@alcove/cli-contract";
import type {
  ConfigurationCheck,
  ConfigurationProblem,
} from "@psi/jobClient/configurationCheckClient";
import type { MountedConfigurationState } from "./mountedConfiguration";
import type { ReceiptsDraft } from "@psi/receiptsModel";

/**
 * What the page says of the check of an opened configuration: the CLI's
 * problems in the CLI's words (`@alcove/failure-causes/checkProblem`), with a
 * remedy naming the page's own control where the page has one. The key-file
 * causes that withhold the run are left to
 * {@link ./mountedConfiguration.keyFileNotice}.
 */

const IDENTITY_SETTING = "signing.identity_file";

/** The sentence of every cause a check without `--relay` can name. */
const CAUSE_SENTENCES: Readonly<
  Record<
    Exclude<CheckCauseKind, CheckRelayCauseKind | "relaysNotAsked">,
    (shown: string) => string
  >
> = LOCAL_CHECK_CAUSE_SENTENCES;

/** What the card says while the check has not answered. */
export const CONFIGURATION_CHECK_RUNNING =
  "Checking the files and folders this configuration names.";

/** What the card says once the check found nothing. */
export const CONFIGURATION_CHECK_CLEAN =
  "Checked the files and folders this configuration names, and found no " +
  "problem.";

/** What the page says where the check did not run. */
export const CONFIGURATION_CHECK_NOT_RUN =
  "The console could not check the files and folders this configuration " +
  "names.";

const MAKE_SIGNING_KEY_STEP =
  "make or choose your signing key under Receipts and record keeping on the " +
  "Review & create step.";

const REPLACE_SIGNING_KEY_STEP =
  "replace your signing key as About your signing key describes, under " +
  "Receipts and record keeping on the Review & create step.";

const CHOOSE_CREDENTIAL_STEP =
  "choose the credential for this run on the Review & create step.";

/** One problem as the page shows it. */
export interface ShownConfigurationProblem {
  text: string;
  remedy?: string;
}

/** What the page holds that settles a problem without the file changing. */
export interface ConfigurationCheckContext {
  receipts: Pick<ReceiptsDraft, "mode" | "identityLocation" | "ownFingerprint">;
  /** The step shown: the review step asks for a credential itself. */
  onReviewStep: boolean;
}

/** Whether the signing key file the configuration names is at the default place,
 * where the card makes a key and which a file naming none stands for. The card
 * only reads one anywhere else. */
function cardMakesSigningKey(
  state: Extract<MountedConfigurationState, { status: "opened" }>,
): boolean {
  const named = state.inPlaceSigningIdentity;
  return named === undefined || named.consoleLocation.mount === "folder";
}

function remedyStep(
  { setting, found }: Required<ConfigurationProblem>,
  newInvitation: boolean,
  credentialAsked: boolean,
  cardMakesKey: boolean,
): string {
  const { cause, remedy } = found;
  if (credentialAsked) return CHOOSE_CREDENTIAL_STEP;
  if (setting === IDENTITY_SETTING && cause === "fileMissing") {
    if (cardMakesKey) return MAKE_SIGNING_KEY_STEP;
    if (remedy.kind !== "mountFolder")
      return `put your signing key file at ${shownPath(found.subject)}, then open the configuration again.`;
  }
  switch (remedy.kind) {
    case "changeSetting":
      return changeSettingStep(
        cause,
        sanitizeForDisplay(remedy.setting),
        newInvitation,
      );
    case "mountFolder":
      if (remedy.mountPoint !== undefined)
        return mountPointStep(
          shownPath(remedy.folder),
          shownPath(remedy.mountPoint),
          sanitizeForDisplay(setting),
        );
      return mountFolderStep(
        cause,
        shownPath(remedy.folder),
        setting === KEY_FILE_SETTING,
      );
    case "grantAccess":
      return grantAccessStep(cause, shownPath(remedy.path));
    case "signInToShare":
      return signInToShareStep(shownPath(remedy.path));
    case "updateAlcove":
      return UPDATE_ALCOVE_STEP;
    case "newInvitation":
      return cause === "keyExpired" ? EXPIRED_KEY_STEP : NEW_SHARED_SECRET_STEP;
    case "runCommand":
    case "nameIdentity":
      return REPLACE_SIGNING_KEY_STEP;
  }
}

function shownPath(path: string): string {
  return redactAndSanitizeForDisplay(path, {
    maxLength: COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
  });
}

/** Whether the check judged the key the run signs with: where the file it
 * checked asks for a signed run, without which the check reads no key, the one
 * that file names, or the default, which the check and the console find by one
 * rule. A file naming the hand-off's placeholder path had that
 * path checked, which the console ignores on a run. The receipts card reads
 * any other key the run signs with. */
function checkJudgedRunKey(
  { signing }: Extract<ConfigurationCheck, { status: "checked" }>,
  { receipts }: ConfigurationCheckContext,
): boolean {
  if (signing?.mode !== "certificate") return false;
  return signing.identityFile !== undefined
    ? signing.identityFile !== HANDOFF_SIGNING_IDENTITY_PLACEHOLDER
    : receipts.identityLocation === undefined;
}

/** Whether the receipts card has read the key a signed run signs with: it
 * holds a key, and the file names no other. */
function cardReadRunKey(
  state: MountedConfigurationState,
  receipts: ConfigurationCheckContext["receipts"],
): boolean {
  return (
    receipts.ownFingerprint !== undefined &&
    inPlaceSigningIdentityShown(state, receipts)?.kind !== "file"
  );
}

/** The problems the check of the opened configuration found, as the page
 * shows them: without the key-file causes that withhold the run, a credential
 * the operator chose or the review step asks for, a missing signing key where
 * the card holds the key the file names, and any signing key of a run whose
 * key the check did not judge or that no longer signs. */
export function shownConfigurationProblems(
  state: MountedConfigurationState,
  context: ConfigurationCheckContext,
): Array<ShownConfigurationProblem> {
  const { receipts, onReviewStep } = context;
  if (state.status !== "opened" || state.check?.status !== "checked") return [];
  const { check } = state;
  const { problems } = check;
  const newInvitation = problems.some(
    ({ found }) => found?.remedy.kind === "newInvitation",
  );
  const unreadable = state.unreadableCredentials ?? [];
  const supplied = state.suppliedCredentials ?? [];
  const settled = (problem: ConfigurationProblem): boolean => {
    const { setting, found } = problem;
    if (withholdsTheRun(problem)) return true;
    if (unreadable.includes(setting))
      return onReviewStep || supplied.includes(setting);
    if (setting !== IDENTITY_SETTING) return false;
    if (receipts.mode !== "certificate" || !checkJudgedRunKey(check, context))
      return true;
    return found?.cause === "fileMissing" && cardReadRunKey(state, receipts);
  };
  return problems
    .filter((problem) => !settled(problem))
    .map(({ setting, found }) => {
      const named = sanitizeForDisplay(setting);
      if (found === undefined)
        return {
          text: `${named}: alcove check found a problem with this setting.`,
        };
      const subject = shownPath(found.subject);
      return {
        text: `${named}: ${CAUSE_SENTENCES[found.cause](subject)}`,
        remedy: `To fix, ${remedyStep(
          { setting, found },
          newInvitation,
          unreadable.includes(setting),
          cardMakesSigningKey(state),
        )}`,
      };
    });
}

/** Whether the page can say that the check found no problem. Where the check
 * did not judge the key a signed run uses, it can once the receipts card has
 * read that key. */
export function configurationCheckClean(
  state: MountedConfigurationState,
  context: ConfigurationCheckContext,
): boolean {
  if (state.status !== "opened" || state.check?.status !== "checked")
    return false;
  const { receipts } = context;
  return (
    state.check.problems.length === 0 &&
    (receipts.mode !== "certificate" ||
      cardReadRunKey(state, receipts) ||
      checkJudgedRunKey(state.check, context))
  );
}

/** What the page says of an earlier run that may have sent data with no record
 * saved, in the CLI's words; undefined where the check reports none. */
export function configurationCheckUnfinishedRun(
  state: MountedConfigurationState,
): string | undefined {
  if (state.status !== "opened" || state.check?.status !== "checked")
    return undefined;
  const { unfinishedRun } = state.check;
  if (unfinishedRun === undefined) return undefined;
  const { path, startedAt } = unfinishedRun;
  return unfinishedRunSentences(
    shownPath(path),
    startedAt === undefined ? undefined : sanitizeForDisplay(startedAt),
    "check",
  );
}

/** What the page says of each setting of the file a run does not use, in the
 * CLI's words: as the last check named them, also after the console wrote the
 * file and until the next check answers. */
export function configurationCheckWarnings(
  state: MountedConfigurationState,
): Array<string> {
  if (state.status !== "opened") return [];
  const { check, warningsBeforeWrite } = state;
  const warnings =
    check?.status === "checked" ? check.warnings : warningsBeforeWrite;
  return (warnings ?? []).map(({ message }) =>
    redactAndSanitizeForDisplay(message, {
      maxLength: COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
    }),
  );
}

/** The heading over `count` problems. */
export function configurationProblemsTitle(count: number): string {
  return count === 1
    ? "alcove check found a problem with this configuration"
    : `alcove check found ${count} problems with this configuration`;
}

/** Why the check of the opened configuration did not run, with the CLI's own
 * reason where it gave one; undefined for any other state. */
export function configurationCheckNotRun(
  state: MountedConfigurationState,
): string | undefined {
  if (state.status !== "opened" || state.check?.status !== "not-run")
    return undefined;
  const { cliMessage } = state.check;
  return typeof cliMessage === "string"
    ? `${CONFIGURATION_CHECK_NOT_RUN} ${cliMessageSentence(cliMessage)}`
    : CONFIGURATION_CHECK_NOT_RUN;
}

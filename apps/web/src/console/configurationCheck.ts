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
} from "@alcove/failure-causes/checkProblem";
import { redactAndSanitizeForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import { KEY_FILE_SETTING, withholdsTheRun } from "./mountedConfiguration";
import { cliMessageSentence } from "./consoleInvitationModel";

import type { CheckCauseKind, CheckRelayCauseKind } from "@alcove/cli-contract";
import type { ConfigurationProblem } from "@psi/jobClient/configurationCheckClient";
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
  "names. You can still start the exchange.";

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
  receipts: Pick<ReceiptsDraft, "mode" | "ownFingerprint">;
  /** The step shown: the review step asks for a credential itself. */
  onReviewStep: boolean;
}

function remedyStep(
  { setting, found }: Required<ConfigurationProblem>,
  newInvitation: boolean,
  credentialAsked: boolean,
): string {
  const { cause, remedy } = found;
  if (credentialAsked) return CHOOSE_CREDENTIAL_STEP;
  if (setting === IDENTITY_SETTING && cause === "fileMissing")
    return MAKE_SIGNING_KEY_STEP;
  switch (remedy.kind) {
    case "changeSetting":
      return changeSettingStep(
        cause,
        sanitizeForDisplay(remedy.setting),
        newInvitation,
      );
    case "mountFolder":
      return mountFolderStep(
        cause,
        shownPath(remedy.folder),
        setting === KEY_FILE_SETTING,
      );
    case "grantAccess":
      return grantAccessStep(cause, shownPath(remedy.path));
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

/** The problems the check of the opened configuration found, as the page
 * shows them: without the key-file causes that withhold the run, a credential
 * the operator chose or the review step asks for, and a signing key that is
 * made or that the run no longer uses. */
export function shownConfigurationProblems(
  state: MountedConfigurationState,
  { receipts, onReviewStep }: ConfigurationCheckContext,
): Array<ShownConfigurationProblem> {
  if (state.status !== "opened" || state.check?.status !== "checked") return [];
  const { problems } = state.check;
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
    return (
      setting === IDENTITY_SETTING &&
      (receipts.mode !== "certificate" ||
        (found?.cause === "fileMissing" &&
          receipts.ownFingerprint !== undefined))
    );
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
        )}`,
      };
    });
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

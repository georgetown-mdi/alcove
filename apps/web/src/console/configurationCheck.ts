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
} from "@alcove/failure-causes/checkProblem";
import { SIGNING_IDENTITY_FILE_NAME } from "@alcove/console-job-api/intentSchemas";
import { redactAndSanitizeForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import {
  KEY_FILE_SETTING,
  inPlaceSigningIdentityShown,
  withholdsTheRun,
} from "./mountedConfiguration";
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
  /** Whether the console runs on Windows, where its default signing key is the
   * file the check looks at. */
  onWindows: boolean;
}

/** Where the signing key file the configuration names is: `default`, where the
 * card makes a key and which a file naming none stands for; `secrets`, where
 * the card only reads one; or `elsewhere`, which the card cannot reach. */
type SigningKeyPlace = "default" | "secrets" | "elsewhere";

function signingKeyPlace(
  state: Extract<MountedConfigurationState, { status: "opened" }>,
): SigningKeyPlace {
  const named = state.inPlaceSigningIdentity;
  if (named === undefined || named.consoleLocation?.mount === "folder")
    return "default";
  return named.consoleLocation === undefined ? "elsewhere" : "secrets";
}

/** The step for a signing key file to put at, or replace at, the path `shown`,
 * where the card cannot. */
function signingKeyFileStep(verb: "put" | "replace", shown: string): string {
  return `${verb} your signing key file at ${shown}, then open the configuration again.`;
}

function remedyStep(
  { setting, found }: Required<ConfigurationProblem>,
  newInvitation: boolean,
  credentialAsked: boolean,
  keyPlace: SigningKeyPlace,
): string {
  const { cause, remedy } = found;
  if (credentialAsked) return CHOOSE_CREDENTIAL_STEP;
  if (setting === IDENTITY_SETTING && cause === "fileMissing") {
    if (keyPlace === "default") return MAKE_SIGNING_KEY_STEP;
    if (remedy.kind !== "mountFolder")
      return signingKeyFileStep("put", shownPath(found.subject));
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
    case "updateAlcove":
      return UPDATE_ALCOVE_STEP;
    case "newInvitation":
      return cause === "keyExpired" ? EXPIRED_KEY_STEP : NEW_SHARED_SECRET_STEP;
    case "runCommand":
    case "nameIdentity":
      return keyPlace === "elsewhere"
        ? signingKeyFileStep("replace", shownPath(found.subject))
        : REPLACE_SIGNING_KEY_STEP;
  }
}

function shownPath(path: string): string {
  return redactAndSanitizeForDisplay(path, {
    maxLength: COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
  });
}

/**
 * Whether the signing key the check found at `subject` is not the one the run
 * signs with, for a file that names none. The two are told apart by file name:
 * the signing folder's key has another name than the working folder's. A
 * picked key is compared too, since a save can write it into the file before
 * the page reads the file again.
 */
function isAnotherSigningKey(
  state: Extract<MountedConfigurationState, { status: "opened" }>,
  subject: string,
  { receipts, onWindows }: ConfigurationCheckContext,
): boolean {
  if (state.inPlaceSigningIdentity !== undefined) return false;
  const picked = receipts.identityLocation?.subPath.at(-1);
  if (picked === undefined && onWindows) return false;
  return (
    subject.split(/[\\/]/).at(-1) !== (picked ?? SIGNING_IDENTITY_FILE_NAME)
  );
}

/** The problems the check of the opened configuration found, as the page
 * shows them: without the key-file causes that withhold the run, a credential
 * the operator chose or the review step asks for, a missing signing key where
 * the card holds the key the file names, a signing key the run does not sign
 * with, and any signing key of a run that no longer signs. */
export function shownConfigurationProblems(
  state: MountedConfigurationState,
  context: ConfigurationCheckContext,
): Array<ShownConfigurationProblem> {
  const { receipts, onReviewStep } = context;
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
    if (setting !== IDENTITY_SETTING) return false;
    if (receipts.mode !== "certificate") return true;
    if (found === undefined) return false;
    return (
      isAnotherSigningKey(state, found.subject, context) ||
      (found.cause === "fileMissing" &&
        receipts.ownFingerprint !== undefined &&
        inPlaceSigningIdentityShown(state, receipts)?.kind !== "file")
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
          signingKeyPlace(state),
        )}`,
      };
    });
}

/** Whether the page can say that the check found no problem. It cannot for a
 * file that names no signing key while the receipts card has none for the run,
 * since the check can have looked at another key. */
export function configurationCheckClean(
  state: MountedConfigurationState,
  receipts: ConfigurationCheckContext["receipts"],
): boolean {
  if (state.status !== "opened" || state.check?.status !== "checked")
    return false;
  const runKeyMissing =
    state.inPlaceSigningIdentity === undefined &&
    receipts.mode === "certificate" &&
    receipts.ownFingerprint === undefined;
  return state.check.problems.length === 0 && !runKeyMissing;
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

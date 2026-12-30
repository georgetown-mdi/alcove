/**
 * What the create screen says when an invitation, or the exchange file saved
 * with one, could not be made.
 */

import { InvitationFileError, NoSignalingAddressError } from "@psi/invitation";
import { overlongColumnsAlert, unnameableColumnsAlert } from "@psi/columnNames";
import { ConsoleInvitationMintError } from "@psi/jobClient/consoleInvitationClient";
import { UnusableInvitationError } from "@alcove/exchange-file/unusableInvitation";
import { consoleInvitationMintAlert } from "@console/consoleInvitationModel";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { transformRefusalIn } from "@alcove/standardization/linkageSatisfiability";
import { unlinkableFileAlert } from "@components/UnlinkableFileAlert";
import { whenDiagnostic } from "@utils/diagnostics";

import { fileReadFailureMessage } from "./fileReadFailure";

import type { AlertContent } from "@components/csvIntake";
import type { CreateAlert } from "./inviterScreenModel";
import type { InvitationFileFailure } from "@psi/invitation";
import type { TransformRefusal } from "@alcove/standardization/linkageSatisfiability";

/**
 * The alert for a mint that refused this file. The mint re-parses the retained file
 * and re-checks it, so it fails in the same user-actionable ways the file step gates
 * on; both mint surfaces (create and save) render this one composition, so they
 * cannot state the same refusal in different words. Exhaustive over
 * {@link InvitationFileFailure}, so a new refusal reason cannot reach either surface
 * as the generic "something went wrong".
 */
function invitationFileAlert(failure: InvitationFileFailure): AlertContent {
  switch (failure.kind) {
    case "unreadable":
      return {
        title: "Could not read your file",
        message: fileReadFailureMessage(
          failure.cause,
          "Go back to Your file and choose it again.",
        ),
      };
    case "unnameable":
      return unnameableColumnsAlert(
        failure.positions,
        failure.sanitizedPositions,
      );
    case "overlong":
      return overlongColumnsAlert(failure.positions);
    case "unlinkable":
      return unlinkableFileAlert(failure.refusal);
  }
}

/**
 * The alert for a mint the transform check refused. Both mint surfaces render this
 * one composition, as they do {@link invitationFileAlert}, and it is exhaustive over
 * {@link TransformRefusal}, so a refusal added there cannot reach either
 * surface as the generic "something went wrong".
 *
 * The words are this app's own and interpolate only what the library narrowed
 * for it -- a step label that is a build literal, and two counts -- so an
 * imported terms document, which a partner may have authored, cannot echo a
 * byte of itself here.
 */
function transformRefusalAlert(refusal: TransformRefusal): AlertContent {
  switch (refusal.reason) {
    case "uncompilable-step":
      return {
        title: "A transform step cannot be built",
        message:
          `One transform step (${refusal.stepLabel}) cannot be built from the ` +
          "settings it declares, so the exchange would stop before it matched " +
          "anything. Open that step in your linkage keys or cleaning steps and " +
          "correct its settings, or remove the step.",
      };
    case "too-many-steps":
      return {
        title: "These terms declare too many transform steps",
        message:
          `Your linkage keys and cleaning steps declare ${refusal.declaredSteps} ` +
          `transform steps together, more than the limit of ${refusal.maxSteps}. ` +
          "Reduce the number of linkage keys, key elements, or transform steps " +
          "they declare.",
      };
  }
}

/** What was being made when a mint failed: an invitation, or the exchange file
 * saved with its invitation code. */
type MintAttempt = "create" | "save";

const ATTEMPT_WORDS: Readonly<
  Record<MintAttempt, AlertContent & { logged: string }>
> = {
  create: {
    title: "Could not create the invitation",
    message:
      "Something went wrong while creating the invitation. Your terms are unchanged - try again.",
    logged: "invitation creation failed",
  },
  save: {
    title: "Could not save the exchange file",
    message:
      "Something went wrong while saving. Your terms are unchanged - try again.",
    logged: "exchange file save failed",
  },
};

/** The alert for an invitation or an exchange file that could not be made. */
export function mintFailureAlert(
  error: unknown,
  attempt: MintAttempt,
): AlertContent {
  const { title, message, logged } = ATTEMPT_WORDS[attempt];
  // The mint re-parses the retained file, so it can fail in the same
  // user-actionable ways step 1 gates on (the file changed on disk, or its
  // satisfiability shifted with the edited terms); show the same shared
  // alerts rather than a generic failure.
  if (error instanceof InvitationFileError)
    return invitationFileAlert(error.failure);
  if (error instanceof UnusableInvitationError)
    return { title, message: sanitizeErrorForDisplay(error) };
  // The tag is read after the class tests rather than before them: the read
  // walks `.cause` links, and an accessor that throws there propagates out
  // of this function, which must not cost a file error its alert.
  const transformRefusal = transformRefusalIn(error);
  // A document the transform check refused: the operator holds the terms and
  // the remedy is an edit, so retrying the same click cannot clear it.
  if (transformRefusal !== undefined)
    return transformRefusalAlert(transformRefusal);
  // Internal and non-user-actionable: a fixed message avoids echoing
  // internals into a secret-bearing flow, the default log states only the
  // error type, and the detail reaches the console only under diagnostic
  // mode.
  console.error(
    `${logged}:`,
    error instanceof Error ? error.name : typeof error,
  );
  whenDiagnostic(() => console.error(`${logged} (detail):`, error));
  return { title, message };
}

/**
 * What the review step says of an invitation, or of the checks of edited
 * terms, that failed. Beyond {@link mintFailureAlert} it covers what a save
 * cannot meet: the console's own mint, and a page with no signaling address.
 */
export function createFailureAlert(error: unknown): CreateAlert {
  if (error instanceof ConsoleInvitationMintError)
    return consoleInvitationMintAlert(error.refusal);
  if (error instanceof NoSignalingAddressError)
    return { title: ATTEMPT_WORDS.create.title, message: error.message };
  return mintFailureAlert(error, "create");
}

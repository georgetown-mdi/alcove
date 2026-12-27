import { useMemo } from "react";

import { buildAdvancedInvite } from "@psi/authoring/advancedInvite";
import { openedTermsStated } from "@psi/inviterModel";

import { canonicalPartnerBoundTerms } from "./loadedConfig";
import { openedTermsStanding } from "./consoleInviterScreenModel";

import type { ConfigurationTerms } from "./configurationHandBack";
import type { InviterScreenState } from "@exchange/inviterScreenModel";
import type { OpenedTermsStanding } from "./consoleInviterScreenModel";

/** The opened configuration's terms beside those the steps hold. */
export interface OpenedTerms {
  /** The opened configuration's own terms, while the steps hold no edit of
   * them. The run then runs the file as written: a save sends none of them
   * unless the operator gave another name, the page checks none of them and
   * shows them in place of the steps' draft, and the CLI judges them against
   * the input. */
  standing: OpenedTermsStanding | undefined;
  /** The terms of {@link standing} as the page states them. */
  shown: ReturnType<typeof openedTermsStated> | undefined;
  /** Whether the steps hold the file's terms over the input file read now. */
  fileHeld: boolean;
  /** The steps' terms, as two of them are compared. */
  steps: string | undefined;
  /** Whether a start would save terms the partner does not hold. While the
   * steps are as the file filled them, none are saved, though they can differ
   * from a file the open could place only in part. */
  edited: boolean;
}

/** The terms of the configuration open in `state` ({@link OpenedTerms}). */
export function useOpenedTerms({
  acquired,
  editor,
  loadedConfiguration,
  loadedStepsText,
  loadedTermsBaseline,
  loadedTermsFile,
  mountedConfiguration,
}: InviterScreenState): OpenedTerms {
  const standing = useMemo(
    () =>
      openedTermsStanding({
        acquired,
        editor,
        loadedConfiguration,
        loadedStepsText,
        loadedTermsFile,
        mountedConfiguration,
      }),
    [
      acquired,
      editor,
      loadedConfiguration,
      loadedStepsText,
      loadedTermsFile,
      mountedConfiguration,
    ],
  );
  const unedited: ConfigurationTerms | undefined = standing?.terms;
  const shown = useMemo(
    () =>
      unedited === undefined || editor === undefined
        ? undefined
        : openedTermsStated(unedited, editor),
    [unedited, editor],
  );
  const steps = useMemo(
    () =>
      editor === undefined
        ? undefined
        : canonicalPartnerBoundTerms(buildAdvancedInvite(editor.draft)),
    [editor],
  );
  const fileHeld =
    loadedTermsFile !== undefined && loadedTermsFile === acquired;
  return {
    standing,
    shown,
    fileHeld,
    steps,
    edited:
      editor !== undefined &&
      fileHeld &&
      standing === undefined &&
      loadedTermsBaseline !== undefined &&
      steps !== loadedTermsBaseline,
  };
}

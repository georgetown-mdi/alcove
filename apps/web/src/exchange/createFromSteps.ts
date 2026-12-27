/**
 * What pressing Create reads from the steps in both apps: whether their terms
 * can be sent, and the settings an invitation takes from them.
 */

import { reviewValidation, spineProblems } from "@psi/inviterModel";

import type { InviterEditor } from "@psi/inviterEditor";
import type { InviterSettingsInput } from "@psi/invitation";
import type { SpineProblem } from "@psi/inviterModel";

/** The file an invitation is made over: the browser's, read again as the
 * invitation is made, or the console's by the columns it profiled. */
export type InvitationFile =
  { file: File } | { profiledColumns: Array<string> };

/**
 * Whether the steps' terms hold the create. The Create button is disabled on
 * any open problem; the start asks again because `spineProblems` covers the
 * identifier conflict and `coverageProblems` a field no row fills, neither of
 * which `canGenerate` alone captures.
 */
export function termsHoldCreate(
  editor: InviterEditor,
  coverageProblems: ReadonlyArray<SpineProblem>,
): boolean {
  return (
    spineProblems(editor).length > 0 ||
    coverageProblems.length > 0 ||
    !reviewValidation(editor).canGenerate
  );
}

/** The settings of the steps, the terms and connection apart, that an
 * invitation is made from. */
export function stepsSettings(
  editor: InviterEditor,
  file: InvitationFile,
  csvDelimiter: string | undefined,
): Omit<InviterSettingsInput, "allowedRelays"> {
  return {
    inviterName: editor.draft.identity,
    ...file,
    includeOwnColumns: editor.draft.includeOwnColumns ?? "none",
    includeMatchingKey: editor.draft.includeMatchingKey === true,
    ...(csvDelimiter !== undefined ? { csvDelimiter } : {}),
  };
}

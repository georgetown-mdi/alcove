/**
 * Name-shape rules for mounted work inputs ({@link isAdmissibleInputName}, used by
 * {@link apps/console/src/jobs/workInputs.ts} and the job intent's `inputFile`)
 * and mount browsing ({@link browseSegment}, used by
 * {@link apps/console/src/jobs/mountBrowse.ts}). Both are the library's
 * folder-name rule ({@link isBareFolderName}), the one an invitation's shared
 * folder name takes. These bound only a name's shape: every by-name file
 * operation re-resolves the name under the mount.
 */

import {
  MAX_FOLDER_NAME_LENGTH,
  isBareFolderName,
} from "@alcove/exchange-file/folderName";

/** The maximum length of an admissible input file name (a single path segment). */
export const MAX_INPUT_NAME_LENGTH = MAX_FOLDER_NAME_LENGTH;

/**
 * Whether `name` is an admissible input file name: a single folder name with
 * no leading dot, so a `.alcove.key`-shaped file is excluded by construction.
 */
export function isAdmissibleInputName(name: string): boolean {
  return isBareFolderName(name) && !name.startsWith(".");
}

/**
 * Whether `name` is an admissible mount-browse segment: a single folder name
 * with no leading-dot ban, since SSH key material lives under names like
 * `.ssh`.
 */
export function browseSegment(name: string): boolean {
  return isBareFolderName(name);
}

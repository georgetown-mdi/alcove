/** The label of the action making a terms update, in the web app's managed
 * exchange and on the console's review step. */
export const MAKE_TERMS_UPDATE_LABEL = "Make a terms update";

/** The label of a made terms update's copy row, wherever one is made. */
export const TERMS_UPDATE_COPY_LABEL = "Terms update";

/** How the console says to change an opened configuration's terms with the
 * partner: `edit`, the change to make in the file, then the review step's
 * action. */
export function changeTermsInFile(edit: string): string {
  return `${edit}, open it again, and choose ${MAKE_TERMS_UPDATE_LABEL}.`;
}

/** {@link changeTermsInFile} for any edit of the file's terms. */
export const CHANGE_TERMS_IN_FILE = changeTermsInFile("edit alcove.yaml");

/** The label of a saved exchange's choice of the columns this party sends. */
export const SENT_COLUMNS_LABEL = "Columns you send";

/** The label of the action that opens a saved exchange's change of the columns
 * it reads and the linkage keys it matches on. */
export const CHANGE_MATCHING_LABEL = "Change columns and keys";

/** The label of the action making a terms update, in the web app's managed
 * exchange and on the console's review step. */
export const MAKE_TERMS_UPDATE_LABEL = "Make a terms update";

/** The label of a made terms update's copy row, wherever one is made. */
export const TERMS_UPDATE_COPY_LABEL = "Terms update";

/** The label of the console's action that saves the terms on its steps to
 * alcove.yaml and then makes a terms update from it. */
export const SAVE_AND_MAKE_TERMS_UPDATE_LABEL = "Save and make a terms update";

/** How the console says to change an opened configuration's terms with the
 * partner once the steps hold the new terms. */
export const SAVE_AND_MAKE_TERMS_UPDATE_STEP =
  `choose ${SAVE_AND_MAKE_TERMS_UPDATE_LABEL}, then send the update to ` +
  "your partner.";

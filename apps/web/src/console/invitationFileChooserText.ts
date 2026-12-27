import type { WorkingFolderFileChooserText } from "./workingFolderFileChooserModel";

/** The folder the console's start page lists, as its sentences name it. */
const WORKING_FOLDER_PHRASE = "your working folder";

/** Everything the start page's invitation file chooser says. */
export const INVITATION_FILE_CHOOSER_TEXT: WorkingFolderFileChooserText = {
  label: "Or choose the invitation file your partner sent",
  hint:
    `The files in ${WORKING_FOLDER_PHRASE}. Save the file there, then ` +
    "refresh. Folders and dot-prefixed files are not listed.",
  folderPhrase: WORKING_FOLDER_PHRASE,
  listing: {
    loading: `Loading the files in ${WORKING_FOLDER_PHRASE}...`,
    disabled: `list ${WORKING_FOLDER_PHRASE}`,
    error: {
      title: `Could not list ${WORKING_FOLDER_PHRASE}`,
      body:
        "The console did not return a list of files. Refresh to try again, " +
        "or paste the invitation above.",
    },
    unreadable: {
      title: `Could not read ${WORKING_FOLDER_PHRASE}`,
      body:
        "Check that it is there and that the console has permission to read " +
        "it, then refresh. Or paste the invitation above.",
    },
    empty: {
      title: `No files in ${WORKING_FOLDER_PHRASE}`,
      body:
        `Save the file your partner sent in ${WORKING_FOLDER_PHRASE}, then ` +
        "refresh. Or paste the invitation above.",
    },
  },
};

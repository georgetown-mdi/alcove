import type { SecretsEntriesResult } from "@psi/jobClient/sftpAuthoringClient";

/** What a working-folder file chooser says: its label and hint, the folder
 * as its sentences name it, and a title and what to do for each listing that
 * offers no file. */
export interface WorkingFolderFileChooserText {
  label: string;
  hint: string;
  folderPhrase: string;
  listing: {
    loading: string;
    /** What the console cannot do without a folder, as a verb phrase. */
    disabled: string;
    error: { title: string; body: string };
    unreadable: { title: string; body: string };
    empty: { title: string; body: string };
  };
}

/** The label of the action that chooses a listed file, by its shown name. */
export function workingFolderFileUseLabel(displayName: string): string {
  return `Use ${displayName}`;
}

/** What a file chooser's status region announces once a listing
 * resolves. */
export function workingFolderFileListingAnnouncement(
  listing: SecretsEntriesResult | "loading",
  text: WorkingFolderFileChooserText,
): string {
  if (listing === "loading") return "";
  if (listing.kind === "disabled")
    return "This console was started without a folder.";
  if (listing.kind === "error") return text.listing.error.title;
  if (!listing.readable) return text.listing.unreadable.title;
  if (listing.entries.length === 0) return text.listing.empty.title;
  const count = listing.entries.length;
  return `Listed ${count} ${count === 1 ? "file" : "files"} in ${text.folderPhrase}.`;
}

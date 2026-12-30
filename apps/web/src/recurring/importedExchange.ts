/** The exchange an import has opened, until its page says so. */
let importedId: string | undefined;

/** Has the page of the exchange `id`, about to open, say that it was
 * imported. */
export function noteImported(id: string): void {
  importedId = id;
}

/** Whether an import has just opened the page of the exchange `id`. */
export function justImported(id: string): boolean {
  return importedId === id;
}

/** Drop what {@link noteImported} kept, so that a later visit says nothing. */
export function forgetImported(): void {
  importedId = undefined;
}

/** What is spoken of an import that is done. */
export function importedSentence(label: string): string {
  return label === "" ? "The exchange was imported." : `Imported "${label}".`;
}

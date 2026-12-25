/** The name of the document `<meta>` listing the build's on-demand files. */
export const ON_DEMAND_FILES_META_NAME = "alcove-on-demand-files";

/**
 * The value of that `<meta>`: the output file names, separated by spaces and
 * with no leading slash. The app-shell worker stores every `/assets/...` path
 * it reads in a document, at install and again for each route, and these are
 * stored once, when the page asks.
 */
export function onDemandFilesMetaContent(
  fileNames: ReadonlyArray<string>,
): string {
  return fileNames.join(" ");
}

/**
 * The paths of the files `page`'s own build loads only when they are used: the
 * matching engine, the workers, and the code behind a dynamic import. The build
 * lists them in every document it writes (`apps/web/hosted/routeDocuments.ts`).
 * Empty for a document that lists none. Read it before the first render, which
 * replaces the document's head.
 */
export function onDemandFilePaths(
  page: Pick<Document, "querySelector">,
): Array<string> {
  const content =
    page
      .querySelector(`meta[name="${ON_DEMAND_FILES_META_NAME}"]`)
      ?.getAttribute("content") ?? "";
  return content
    .split(" ")
    .filter((fileName) => fileName !== "")
    .map((fileName) => `/${fileName}`);
}

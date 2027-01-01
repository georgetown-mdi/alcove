/** The search parameter the "Set up a recurring exchange" entries add to the
 * invite flow's URL, so the flow can say where saving happens. */
const RECURRING_SETUP_PARAM = "recurring";

/** The search of the "Set up a recurring exchange" entries' router links to
 * `/exchange`. A number, which the router writes unquoted: the invite flow reads
 * the parameter from the page's own URL on mount. */
export const RECURRING_SETUP_SEARCH = { [RECURRING_SETUP_PARAM]: 1 } as const;

/** The invite flow's opening line for a visitor who came to set up a
 * recurring exchange. */
export const RECURRING_SETUP_NOTE =
  "You can save this exchange to run again once it finishes.";

/** Whether the URL's query string marks an arrival from a "Set up a recurring
 * exchange" entry. */
export function arrivedForRecurringSetup(search: string): boolean {
  return new URLSearchParams(search).get(RECURRING_SETUP_PARAM) === "1";
}

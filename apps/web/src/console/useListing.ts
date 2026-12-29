import { useCallback, useEffect, useRef, useState } from "react";

import { afterRegionEmptied } from "@components/useDeferredAnnouncement";

/**
 * What a picker lists, read from the console. `read` replaces the picker with
 * its loading line until `fetchListing` answers. `readAgain` is a refresh: what
 * is listed, if anything is, stays on the page, `refreshing` holds the Refresh
 * button, and the answer is held long enough for a status region emptied while
 * `refreshing` to speak it, even where it is the same as the last one.
 *
 * A later read drops the answer of an earlier one, and so does the picker
 * leaving the page. A `fetchListing` that answers undefined lists nothing:
 * another read follows it.
 */
export function useListing<TListing>() {
  const [listing, setListing] = useState<TListing | "loading">("loading");
  const [refreshing, setRefreshing] = useState(false);
  const listed = useRef(false);
  const latest = useRef(0);
  useEffect(
    () => () => {
      latest.current += 1;
    },
    [],
  );

  const settle = useCallback(
    async (answer: Promise<TListing | undefined>): Promise<void> => {
      const id = ++latest.current;
      const result = await answer;
      if (id !== latest.current || result === undefined) return;
      listed.current = true;
      setListing(result);
      setRefreshing(false);
    },
    [],
  );
  const read = useCallback(
    (fetchListing: () => Promise<TListing | undefined>): Promise<void> => {
      listed.current = false;
      setListing("loading");
      setRefreshing(false);
      return settle(fetchListing());
    },
    [settle],
  );
  const readAgain = useCallback(
    (fetchListing: () => Promise<TListing | undefined>): Promise<void> => {
      if (!listed.current) return read(fetchListing);
      setRefreshing(true);
      return settle(afterRegionEmptied(fetchListing()));
    },
    [read, settle],
  );
  return { listing, refreshing, read, readAgain };
}

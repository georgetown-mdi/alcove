import { useEffect, useState } from "react";

import { ARRIVAL_DELAY_MS } from "./useDeferredAnnouncement";

import type { ReactNode } from "react";

/**
 * A polite live region around text the page also shows. Keep it on the page and
 * change what it holds: NVDA spoke such a change each time, and a text that
 * arrived together with its region in 3 of 12 tries. Text there at the mount is
 * therefore shown beside the empty region, in the same place, and moves into it
 * after {@link ARRIVAL_DELAY_MS}. The move replaces its elements, so it holds
 * text alone, never a control that can have the focus.
 */
export function StatusRegion({ children }: { children: ReactNode }) {
  const [arrived, setArrived] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setArrived(true), ARRIVAL_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div>
      <div role="status">{arrived && children}</div>
      {!arrived && children}
    </div>
  );
}

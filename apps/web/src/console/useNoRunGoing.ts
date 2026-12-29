import { useEffect, useState } from "react";

import {
  createFetchJobApiClient,
  fetchSlotOccupancy,
} from "@psi/jobClient/serverJobExchangeDriver";

const ASK_AGAIN_MS = 2_000;

/**
 * Whether the console holds no run that has not ended: false until it first
 * answers, and asked again while a run is going. Asked anew each time
 * `askedFor` changes, and not at all while it is undefined.
 */
export function useNoRunGoing(askedFor: object | undefined): boolean {
  const [noRunGoing, setNoRunGoing] = useState(false);
  useEffect(() => {
    if (askedFor === undefined) return;
    const controller = new AbortController();
    const client = createFetchJobApiClient();
    let timer: number | undefined;
    const ask = async () => {
      const slot = await fetchSlotOccupancy(controller.signal);
      const probe = slot.occupied
        ? await client.fetchJobStatus(slot.id, controller.signal)
        : undefined;
      if (controller.signal.aborted) return;
      const going =
        probe?.kind === "unreachable" ||
        (probe?.kind === "live" && probe.status === "running");
      setNoRunGoing(!going);
      if (going) timer = window.setTimeout(() => void ask(), ASK_AGAIN_MS);
    };
    void ask();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [askedFor]);
  return noRunGoing;
}

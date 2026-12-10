import { useSyncExternalStore } from "react";

import {
  isOnline,
  isOnlineByRequests,
  subscribeOnlineByRequests,
  subscribeOnlineStatus,
} from "@utils/networkStatus";

/**
 * Whether the browser reports a usable network interface, re-rendering on the
 * `online`/`offline` events. Server rendering returns `true`, and the client
 * corrects it on hydration.
 *
 * Only `false` is a reliable answer -- see `apps/web/src/utils/networkStatus.ts`
 * -- so a caller gates on the offline case and never treats `true` as a
 * guarantee that a partner is reachable.
 */
export function useOnlineStatus(): boolean {
  return useSyncExternalStore(subscribeOnlineStatus, isOnline, () => true);
}

/**
 * {@link useOnlineStatus}, also `false` once a request from this page has
 * failed with a network error and none has reached the network since
 * (`isOnlineByRequests` in `apps/web/src/utils/networkStatus.ts`): the offline
 * signal of a browser whose `navigator.onLine` stays true with the network off.
 */
export function useOnlineStatusByRequests(): boolean {
  return useSyncExternalStore(
    subscribeOnlineByRequests,
    isOnlineByRequests,
    () => true,
  );
}

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import {
  isOnline,
  isOnlineByRequests,
  ownOriginAllowsRun,
  subscribeOnlineByRequests,
  subscribeOnlineStatus,
  watchOwnOrigin,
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
 * While mounted it keeps that status current with `watchOwnOrigin`'s requests.
 */
export function useOnlineStatusByRequests(): boolean {
  useEffect(() => watchOwnOrigin(), []);
  return useSyncExternalStore(
    subscribeOnlineByRequests,
    isOnlineByRequests,
    () => true,
  );
}

/**
 * `action`, started only once `ownOriginAllowsRun` in
 * `apps/web/src/utils/networkStatus.ts` lets it: `start` makes that request
 * and `checking` is true while it is out. Nothing starts after unmount.
 */
export function useActionAfterNetworkCheck(action: () => void): {
  start: () => void;
  checking: boolean;
} {
  const [checking, setChecking] = useState(false);
  const latestAction = useRef(action);
  const checkingRef = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    latestAction.current = action;
  });
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const start = useCallback(() => {
    if (checkingRef.current) return;
    checkingRef.current = true;
    setChecking(true);
    void ownOriginAllowsRun().then((allowed) => {
      checkingRef.current = false;
      if (!mounted.current) return;
      setChecking(false);
      if (allowed) latestAction.current();
    });
  }, []);
  return { start, checking };
}

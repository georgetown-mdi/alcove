import { useEffect, useRef, useState } from "react";

/**
 * An action that waits for a step before it, `prepare`. `act` runs as the last
 * render gave it, where `prepare` answers true and the control is still on the
 * page.
 */
export function usePreparedAction(act: () => void): {
  preparing: boolean;
  prepareThenAct: (prepare: () => Promise<boolean>) => Promise<void>;
} {
  const [preparing, setPreparing] = useState(false);
  const latest = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    latest.current = act;
    return () => {
      latest.current = undefined;
    };
  });
  async function prepareThenAct(
    prepare: () => Promise<boolean>,
  ): Promise<void> {
    setPreparing(true);
    const ready = await prepare();
    if (latest.current === undefined) return;
    setPreparing(false);
    if (ready) latest.current();
  }
  return { preparing, prepareThenAct };
}
